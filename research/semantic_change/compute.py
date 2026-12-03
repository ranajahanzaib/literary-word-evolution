#!/usr/bin/env python3
"""Compute exploratory target-excluded diachronic neighborhoods from aligned PG-19 models."""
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
from research.embeddings.backend import validate_gensim_dot_backend
from research.embeddings.periods import aggregate_frequency, period_definitions
MODEL_ROOT = Path(os.environ.get("LEXICON_MODEL_ROOT", ROOT / "data/models/pg19-starter"))
DATASET_PATH = ROOT / "data/processed/starter.json"
STOPWORDS = set("a an and are as at be been but by for from had has have he her hers him his i in is it its me my of on or our she that the their them there they this to was we were what when where which who will with you your said shall well would then upon".split())


def has_minimum_document_coverage(record: dict, periods: list[str], minimum_books: int) -> bool:
    """Check period coverage for callers using the starter's native frequency bins."""
    return all(record.get("counts", {}).get(period, {}).get("books_containing", 0) >= minimum_books for period in periods)


def unit(vector: np.ndarray) -> np.ndarray:
    return vector / max(float(np.linalg.norm(vector)), 1e-12)


def local_projection(points: dict[tuple[str, str], np.ndarray]) -> dict[tuple[str, str], tuple[float, float]]:
    keys = list(points)
    matrix = np.stack([points[key] for key in keys]).astype(np.float64)
    centered = matrix - matrix.mean(axis=0, keepdims=True)
    _, _, components = np.linalg.svd(centered, full_matrices=False)
    coords = centered @ components[:2].T
    radius = max(float(np.max(np.abs(coords))), 1e-12)
    return {key: (float(x / radius), float(y / radius)) for key, (x, y) in zip(keys, coords, strict=True)}


def compute(model_name: str, minimum_count: int, neighbor_count: int, candidate_limit: int, minimum_books: int) -> dict:
    dataset = json.loads(DATASET_PATH.read_text(encoding="utf-8"))
    training = json.loads((MODEL_ROOT / "training-manifest.json").read_text(encoding="utf-8"))
    backend_check = validate_gensim_dot_backend()
    if training.get("numerical_backend_check") != backend_check:
        raise ValueError("baseline embedding artifacts have not passed the current numerical-backend check; retrain with `make train-sample`")
    alignment_path = MODEL_ROOT / model_name / "alignment-manifest.json"
    if not alignment_path.exists():
        raise FileNotFoundError(f"run research/alignment/align.py --model {model_name} first")
    alignment = json.loads(alignment_path.read_text(encoding="utf-8"))
    periods = sorted(item["period"] for item in alignment["diagnostics"])
    reference = alignment["reference_period"]
    models = {period: Word2Vec.load(str(MODEL_ROOT / model_name / f"{period}.model")) for period in periods}
    anchors = alignment["anchor_words"]
    reference_model = models[reference]
    frequency_data = dataset["analyses"]
    definitions = period_definitions(training)
    embedding_periods = {item["period"]: item for item in training.get("embedding_periods", [])}
    period_corpus = {}
    for definition in definitions:
        period = definition["period"]
        if period in embedding_periods:
            period_corpus[period] = {"books": embedding_periods[period]["books"],
                                     "tokens": embedding_periods[period]["tokens"]}
        else:
            source_centuries = set(definition["source_centuries"])
            supporting_bins = []
            for item in dataset["periods"]:
                label = item["period"]
                start_year = int(label[:-1]) if label.endswith("s") else int(label.split("-", 1)[0])
                if start_year // 100 * 100 in source_centuries:
                    supporting_bins.append(item)
            period_corpus[period] = {"books": sum(item["books"] for item in supporting_bins),
                                     "tokens": sum(item["tokens"] for item in supporting_bins)}

    def period_frequency(record: dict, period: str) -> dict:
        return aggregate_frequency(record, period, definitions)

    candidates = []
    for word, record in frequency_data.items():
        if " " in word or word in STOPWORDS or not word.isalpha():
            continue
        points = {period: period_frequency(record, period) for period in periods}
        if (all(points[period]["count"] >= minimum_count and word in models[period].wv for period in periods)
                and all(points[period]["books_containing"] >= minimum_books for period in periods)):
            candidates.append((min(points[period]["count"] for period in periods), word))
    candidates.sort(reverse=True)
    candidates = candidates[:candidate_limit]
    output_words = {}
    for _, target in candidates:
        target_points: dict[tuple[str, str], np.ndarray] = {}
        target_vectors: dict[str, np.ndarray] = {}
        neighborhoods = []
        alignment_residuals = []
        neighbor_sets = {}
        for period in periods:
            model = models[period]
            period_anchors = [word for word in anchors if word != target and word in model.wv and word in reference_model.wv]
            if len(period_anchors) < max(model.vector_size, 20):
                continue
            source = np.stack([unit(model.wv.get_vector(word)) for word in period_anchors])
            target_anchors = np.stack([unit(reference_model.wv.get_vector(word)) for word in period_anchors])
            rotation, _ = orthogonal_procrustes(source, target_anchors)
            residual = float(np.sqrt(np.mean(np.sum((source @ rotation - target_anchors) ** 2, axis=1))))
            alignment_residuals.append(residual)
            target_vector = unit(model.wv.get_vector(target)) @ rotation
            target_vectors[period] = target_vector
            target_points[(period, target)] = target_vector
            neighbors = [(word, score) for word, score in model.wv.most_similar(target, topn=neighbor_count + 8)
                         if word != target and word not in STOPWORDS and word.isalpha()][:neighbor_count]
            neighbor_sets[period] = {word for word, _ in neighbors}
            neighbor_items = []
            for word, score in neighbors:
                vector = unit(model.wv.get_vector(word)) @ rotation
                target_points[(period, word)] = vector
                neighbor_items.append({"word": word, "cosine_similarity": float(score), "count": int(model.wv.get_vecattr(word, "count"))})
            neighborhoods.append({"period": period, "neighbors": neighbor_items})

        if len(target_vectors) != len(periods):
            continue
        positions = local_projection(target_points)
        for item in neighborhoods:
            item["trajectory"] = dict(zip(("x", "y"), positions[(item["period"], target)], strict=True))
            for neighbor in item["neighbors"]:
                neighbor["position"] = dict(zip(("x", "y"), positions[(item["period"], neighbor["word"])], strict=True))
        drift = []
        for left, right in zip(periods, periods[1:]):
            left_set, right_set = neighbor_sets[left], neighbor_sets[right]
            union = left_set | right_set
            drift.append({
                "from": left, "to": right,
                "cosine_displacement": float(1 - np.clip(np.dot(target_vectors[left], target_vectors[right]), -1, 1)),
                "neighbor_turnover": float(1 - len(left_set & right_set) / len(union)) if union else None,
                "shared_neighbors": len(left_set & right_set),
            })
        word_frequencies = []
        for period in periods:
            frequency = period_frequency(frequency_data[target], period)
            word_frequencies.append({
                "period": period, "count": frequency["count"],
                "books_containing": frequency["books_containing"],
                "books_in_sample": period_corpus[period]["books"],
                "tokens": period_corpus[period]["tokens"],
                "per_million": frequency["count"] / period_corpus[period]["tokens"] * 1_000_000,
            })
        output_words[target] = {
            "frequency": word_frequencies, "neighborhoods": neighborhoods,
            "drift": drift, "target_excluded_anchor_rmse_mean": float(np.mean(alignment_residuals)),
            "inference_status": "insufficient historical evidence for an inferential semantic-change claim",
        }
        if len(output_words) % 25 == 0:
            print(f"computed {len(output_words)} target words", flush=True)

    # Match each target to the closest available candidate frequency profile.
    # Rates are normalized by period token totals before log scaling, so corpus
    # size changes do not dominate the match. These remain descriptive controls.
    control_count = min(20, max(0, len(output_words) - 1))
    for target, analysis in output_words.items():
        target_profile = np.log1p(np.array([point["per_million"] for point in analysis["frequency"]], dtype=np.float64))
        ranked_controls = []
        for control, control_analysis in output_words.items():
            if control == target:
                continue
            control_profile = np.log1p(np.array([point["per_million"] for point in control_analysis["frequency"]], dtype=np.float64))
            if control_profile.shape != target_profile.shape:
                continue
            distance = float(np.sqrt(np.mean((target_profile - control_profile) ** 2)))
            ranked_controls.append((distance, control))
        ranked_controls.sort(key=lambda item: (item[0], item[1]))
        matched = ranked_controls[:control_count]
        comparisons = []
        for transition_index, drift_item in enumerate(analysis["drift"]):
            control_values = [output_words[word]["drift"][transition_index]["cosine_displacement"] for _, word in matched]
            comparisons.append({
                "from": drift_item["from"], "to": drift_item["to"],
                "target_cosine_displacement": drift_item["cosine_displacement"],
                "control_median": float(np.median(control_values)) if control_values else None,
                "control_q25": float(np.quantile(control_values, 0.25)) if control_values else None,
                "control_q75": float(np.quantile(control_values, 0.75)) if control_values else None,
                "control_count": len(control_values),
            })
        analysis["frequency_matched_controls"] = {
            "method": "Nearest candidate words by RMSE of log1p(per-million frequency) across all observed periods; the target is excluded.",
            "candidate_pool_size": len(output_words), "requested_controls": control_count,
            "matched_words": [{"word": word, "frequency_profile_rmse": distance} for distance, word in matched],
            "transitions": comparisons,
            "status": "descriptive comparison; candidate-pool matching is not a significance test or corpus-sampling interval",
        }

    result = {
        "dataset": dataset["dataset"]["name"], "profile": dataset["dataset"]["profile"],
        "metadata_sha256": dataset["dataset"].get("metadata_sha256"),
        "dataset_fingerprint": dataset["dataset"].get("dataset_fingerprint"),
        "model": model_name, "reference_period": reference,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "configuration": {"minimum_count_each_period": minimum_count, "minimum_books_containing_each_period": minimum_books,
                          "neighbors_per_period": neighbor_count, "candidate_limit": candidate_limit},
        "numerical_backend_check": backend_check,
        "projection": "Per-word PCA over that target and its computed neighbors across the aligned periods; coordinates are local to each target and are not comparable between words.",
        "limitations": "The 27-book starter is too sparse for reliable semantic-change inference. Displacement and neighbor turnover are exploratory model measurements, not findings. Frequency-matched controls are nearest words within this candidate pool and provide descriptive context only, not inferential controls. Three-seed sensitivity estimates are available only for the top 100 frequency-supported words; they measure training randomness, not corpus sampling. A separate SemEval-2020 English benchmark baseline has been evaluated on CCOHA-derived data; it does not validate PG-19 measurements or provide PG-19 ground truth.",
        "words": output_words,
    }
    destination = Path(os.environ.get("LEXICON_SEMANTIC_ATLAS_OUT", ROOT / "data/processed/semantic-atlas.json"))
    destination.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({"output": str(destination), "candidate_words": len(output_words)}, indent=2))
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", choices=("word2vec-skipgram", "word2vec-cbow", "fasttext-skipgram"), default="word2vec-skipgram")
    parser.add_argument("--minimum-count", type=int, default=5)
    parser.add_argument("--neighbors", type=int, default=12)
    parser.add_argument("--candidate-limit", type=int, default=300)
    parser.add_argument("--minimum-books", type=int, default=2, help="minimum sampled books containing each target in every period")
    args = parser.parse_args()
    if min(args.minimum_count, args.neighbors, args.candidate_limit, args.minimum_books) < 1:
        parser.error("count, neighbor, candidate, and minimum-book limits must be positive")
    compute(args.model, args.minimum_count, args.neighbors, args.candidate_limit, args.minimum_books)


if __name__ == "__main__":
    main()
