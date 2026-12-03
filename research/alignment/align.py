#!/usr/bin/env python3
"""Align period Word2Vec/FastText spaces with normalized shared-word Procrustes anchors."""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

import numpy as np
from gensim.models import Word2Vec
from scipy.linalg import orthogonal_procrustes

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
MODEL_ROOT = Path(os.environ.get("LEXICON_MODEL_ROOT", ROOT / "data/models/pg19-starter"))
TRAINING_DATASET = Path(os.environ.get("LEXICON_TRAINING_DATASET", ROOT / "data/processed/starter.json")).resolve()
from research.embeddings.backend import validate_gensim_dot_backend
STOPWORDS = set("a an and are as at be been but by for from had has have he her hers him his i in is it its me my of on or our she that the their them there they this to was we were what when where which who will with you your".split())


def unit_rows(vectors: np.ndarray) -> np.ndarray:
    norms = np.linalg.norm(vectors, axis=1, keepdims=True)
    return vectors / np.maximum(norms, 1e-12)


def align(model_name: str, reference: str | None, minimum_count: int, maximum_anchors: int) -> dict:
    run_path = MODEL_ROOT / "training-manifest.json"
    if not run_path.exists():
        raise FileNotFoundError("Train period models first with `uv run python research/embeddings/train.py`.")
    training = json.loads(run_path.read_text(encoding="utf-8"))
    if training.get("training_status", "complete") != "complete":
        raise ValueError("embedding training is incomplete; finish or resume training before alignment")
    dataset = json.loads(TRAINING_DATASET.read_text(encoding="utf-8"))
    if training.get("dataset_fingerprint") != dataset["dataset"].get("dataset_fingerprint"):
        raise ValueError("embedding models and starter artifact use different PG-19 dataset fingerprints")
    backend_check = validate_gensim_dot_backend()
    if training.get("numerical_backend_check") != backend_check:
        raise ValueError("baseline embedding artifacts have not passed the current numerical-backend check; retrain with `make train-sample`")
    periods = sorted({run["period"] for run in training["runs"] if run["model"] == model_name})
    if len(periods) < 2:
        raise ValueError(f"at least two trained periods are required for {model_name}")
    reference = reference or periods[-1]
    if reference not in periods:
        raise ValueError(f"reference period {reference} is not trained for {model_name}")

    models = {}
    for period in periods:
        path = MODEL_ROOT / model_name / f"{period}.model"
        models[period] = Word2Vec.load(str(path))
    shared = set.intersection(*(set(model.wv.key_to_index) for model in models.values()))
    eligible = [word for word in shared if word.isalpha() and word.casefold() not in STOPWORDS
                and all(model.wv.get_vecattr(word, "count") >= minimum_count for model in models.values())]
    eligible.sort(key=lambda word: min(model.wv.get_vecattr(word, "count") for model in models.values()), reverse=True)
    anchors = eligible[:maximum_anchors]
    dimensions = models[reference].vector_size
    if len(anchors) < max(dimensions, 20):
        raise ValueError(f"only {len(anchors)} shared stable-frequency anchors; need at least {max(dimensions, 20)}")

    reference_vectors = unit_rows(np.stack([models[reference].wv.get_vector(word) for word in anchors]))
    diagnostics = []
    out_dir = MODEL_ROOT / model_name / "aligned"
    out_dir.mkdir(parents=True, exist_ok=True)
    for period, model in models.items():
        source_vectors = unit_rows(np.stack([model.wv.get_vector(word) for word in anchors]))
        rotation, scale = orthogonal_procrustes(source_vectors, reference_vectors)
        residual = float(np.sqrt(np.mean(np.sum((source_vectors @ rotation - reference_vectors) ** 2, axis=1))))
        vocabulary = np.asarray(model.wv.index_to_key, dtype=str)
        vectors = unit_rows(np.asarray(model.wv.vectors, dtype=np.float32)) @ rotation.astype(np.float32)
        np.savez_compressed(out_dir / f"{period}.npz", vocabulary=vocabulary, vectors=vectors.astype(np.float32))
        diagnostics.append({
            "period": period, "anchor_count": len(anchors), "anchor_min_frequency": minimum_count,
            "alignment_rmse": residual, "procrustes_scale": float(scale),
            "aligned_vocabulary_size": len(vocabulary), "reference": period == reference,
        })
        print(f"aligned {model_name} {period}: {len(anchors):,} anchors, RMSE {residual:.4f}", flush=True)

    manifest = {
        "model": model_name, "reference_period": reference,
        "dataset_fingerprint": training["dataset_fingerprint"],
        "numerical_backend_check": backend_check,
        "anchor_rule": f"Words shared across all periods, alphabetic, not in the bundled function-word exclusion list, and count >= {minimum_count} in every period; ranked by minimum period count.",
        "anchor_words": anchors, "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "diagnostics": diagnostics,
        "interpretation": "Alignment residual measures anchor fit, not semantic validity. Frequent shared words may be unstable or genre-sensitive; inspect sensitivity before interpreting displacement.",
    }
    destination = MODEL_ROOT / model_name / "alignment-manifest.json"
    destination.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", choices=("word2vec-skipgram", "word2vec-cbow", "fasttext-skipgram"), default="word2vec-skipgram")
    parser.add_argument("--reference", help="reference period label, e.g. 1900s; defaults to the latest trained period")
    parser.add_argument("--minimum-count", type=int, default=10)
    parser.add_argument("--maximum-anchors", type=int, default=10_000)
    args = parser.parse_args()
    if min(args.minimum_count, args.maximum_anchors) < 1:
        parser.error("anchor limits must be positive")
    align(args.model, args.reference, args.minimum_count, args.maximum_anchors)


if __name__ == "__main__":
    main()
