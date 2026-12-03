#!/usr/bin/env python3
"""Measure target displacement sensitivity to which shared anchors are aligned."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import statistics
import sys
import time
from pathlib import Path

import numpy as np
from gensim.models import Word2Vec
from scipy.linalg import orthogonal_procrustes

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from research.embeddings.backend import validate_gensim_dot_backend
from research.embeddings.periods import aggregate_frequency, period_definitions

MODEL_ROOT = Path(os.environ.get("LEXICON_MODEL_ROOT", ROOT / "data/models/pg19-starter")).resolve()
DATASET_PATH = ROOT / "data/processed/starter.json"
OUT = Path(os.environ.get("LEXICON_EVALUATION_OUT", ROOT / "data/processed/semantic-alignment-sensitivity.json"))
STOPWORDS = set("a an and are as at be been but by for from had has have he her hers him his i in is it its me my of on or our she that the their them there this to was we were what when where which who will with you your said shall would then upon".split())


def unit_rows(vectors: np.ndarray) -> np.ndarray:
    norms = np.linalg.norm(vectors, axis=1, keepdims=True)
    return vectors / np.maximum(norms, 1e-12)


def anchor_subset(anchors: list[str], fraction: float, repetition: int) -> list[str]:
    """Return a reproducible without-replacement anchor subset."""
    seed = int.from_bytes(hashlib.sha256(f"lexicon-atlas-anchor-sensitivity-v1:{repetition}".encode()).digest()[:8], "big")
    rng = np.random.default_rng(seed)
    count = max(1, int(len(anchors) * fraction))
    return sorted(rng.choice(np.array(anchors), size=count, replace=False).tolist())


def summarize(values: list[float]) -> dict:
    if not values:
        return {"count": 0, "mean": None, "sample_sd": None, "minimum": None, "maximum": None}
    return {"count": len(values), "mean": statistics.fmean(values),
            "sample_sd": statistics.stdev(values) if len(values) > 1 else None,
            "minimum": min(values), "maximum": max(values)}


def evaluate(model_name: str = "word2vec-skipgram", repetitions: int = 10,
             anchor_fraction: float = 0.8, candidate_limit: int = 100) -> dict:
    if repetitions < 2 or not 0 < anchor_fraction <= 1 or candidate_limit < 1:
        raise ValueError("repetitions must be >= 2, anchor fraction in (0, 1], and candidate limit positive")
    dataset = json.loads(DATASET_PATH.read_text(encoding="utf-8"))
    training = json.loads((MODEL_ROOT / "training-manifest.json").read_text(encoding="utf-8"))
    if training.get("dataset_fingerprint") != dataset["dataset"].get("dataset_fingerprint"):
        raise ValueError("embedding models and starter artifact use different PG-19 dataset fingerprints")
    backend_check = validate_gensim_dot_backend()
    if training.get("numerical_backend_check") != backend_check:
        raise ValueError("baseline embedding artifacts have not passed the current numerical-backend check; retrain with `make train-sample`")
    alignment = json.loads((MODEL_ROOT / model_name / "alignment-manifest.json").read_text(encoding="utf-8"))
    periods = sorted(item["period"] for item in alignment["diagnostics"])
    definitions = period_definitions(training)
    models = {period: Word2Vec.load(str(MODEL_ROOT / model_name / f"{period}.model")) for period in periods}
    reference = alignment["reference_period"]
    dimensions = int(models[reference].vector_size)
    anchors = [word for word in alignment["anchor_words"] if all(word in models[p].wv for p in periods)]
    subset_size = int(len(anchors) * anchor_fraction)
    if subset_size <= dimensions:
        raise ValueError(f"anchor subset size {subset_size} must exceed vector dimension {dimensions}")

    eligible = []
    for word, record in dataset["analyses"].items():
        if not word.isalpha() or word in STOPWORDS or not all(word in models[p].wv for p in periods):
            continue
        counts = {period: aggregate_frequency(record, period, definitions)["count"] for period in periods}
        if all(counts[period] >= 5 for period in periods):
            eligible.append((min(counts.values()), word))
    eligible.sort(key=lambda item: (item[0], item[1]), reverse=True)
    targets = [word for _, word in eligible[:candidate_limit]]

    observed: dict[tuple[str, str, str], list[float]] = {}
    diagnostics = []
    for repetition in range(repetitions):
        selected = anchor_subset(anchors, anchor_fraction, repetition)
        period_vectors: dict[str, dict[str, np.ndarray]] = {target: {} for target in targets}
        residuals = {}
        for period in periods:
            period_anchors = [word for word in selected if word != ""]
            source = unit_rows(np.stack([models[period].wv.get_vector(word) for word in period_anchors]))
            reference_vectors = unit_rows(np.stack([models[reference].wv.get_vector(word) for word in period_anchors]))
            rotation, _ = orthogonal_procrustes(source, reference_vectors)
            residuals[period] = float(np.sqrt(np.mean(np.sum((source @ rotation - reference_vectors) ** 2, axis=1))))
            # Target exclusion is preserved by refitting when a target is an anchor.
            for target in targets:
                if target in period_anchors:
                    target_anchors = [word for word in period_anchors if word != target]
                    target_source = unit_rows(np.stack([models[period].wv.get_vector(word) for word in target_anchors]))
                    target_reference = unit_rows(np.stack([models[reference].wv.get_vector(word) for word in target_anchors]))
                    target_rotation, _ = orthogonal_procrustes(target_source, target_reference)
                else:
                    target_rotation = rotation
                vector = models[period].wv.get_vector(target).reshape(1, -1) @ target_rotation
                period_vectors[target][period] = unit_rows(vector)[0]
        for target in targets:
            for left, right in zip(periods, periods[1:]):
                score = float(1 - np.clip(np.dot(period_vectors[target][left], period_vectors[target][right]), -1, 1))
                observed.setdefault((target, left, right), []).append(score)
        diagnostics.append({"repetition": repetition, "anchor_count": len(selected), "alignment_rmse_by_period": residuals})
        if (repetition + 1) % 2 == 0:
            print(f"completed anchor subset {repetition + 1}/{repetitions}", flush=True)

    words = {}
    for (target, left, right), values in observed.items():
        words.setdefault(target, {})[f"{left}->{right}"] = summarize(values)
    result = {
        "dataset": dataset["dataset"]["name"], "profile": dataset["dataset"]["profile"],
        "metadata_sha256": dataset["dataset"].get("metadata_sha256"), "dataset_fingerprint": dataset["dataset"].get("dataset_fingerprint"), "model": model_name,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "configuration": {"repetitions": repetitions, "anchor_fraction_without_replacement": anchor_fraction,
                          "candidate_limit": candidate_limit, "anchor_pool_size": len(anchors),
                          "subset_size": subset_size, "vector_dimensions": dimensions,
                          "target_excluded_alignment": True},
        "reference_period": reference, "periods": periods, "anchor_diagnostics": diagnostics,
        "words": words,
        "interpretation": "Across repeated 80% subsets of the existing shared anchor vocabulary, reported ranges and sample SD describe alignment-anchor sensitivity for these fitted models only. They are not corpus-sampling intervals, significance tests, or evidence that meaning changed.",
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({"output": str(OUT), "targets": len(words), "repetitions": repetitions}, indent=2))
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", choices=("word2vec-skipgram", "word2vec-cbow", "fasttext-skipgram"), default="word2vec-skipgram")
    parser.add_argument("--repetitions", type=int, default=10)
    parser.add_argument("--anchor-fraction", type=float, default=0.8)
    parser.add_argument("--candidate-limit", type=int, default=100)
    args = parser.parse_args()
    evaluate(args.model, args.repetitions, args.anchor_fraction, args.candidate_limit)


if __name__ == "__main__":
    main()
