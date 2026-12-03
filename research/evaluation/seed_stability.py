#!/usr/bin/env python3
"""Measure how period embedding drift changes across independently trained seeds."""
from __future__ import annotations

import argparse
import json
import os
import statistics
import sys
import time
from pathlib import Path

import numpy as np
from gensim.models import FastText, Word2Vec
from gensim.models.word2vec import LineSentence
from scipy.linalg import orthogonal_procrustes

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from research.embeddings.backend import validate_gensim_dot_backend
from research.embeddings.periods import aggregate_frequency, period_definitions, period_for_year
MODEL_ROOT = Path(os.environ.get("LEXICON_MODEL_ROOT", ROOT / "data/models/pg19-starter")).resolve()
DATASET_PATH = ROOT / "data/processed/starter.json"
OUT = Path(os.environ.get("LEXICON_EVALUATION_OUT", ROOT / "data/processed/semantic-seed-stability.json"))
STOPWORDS = set("a an and are as at be been but by for from had has have he her hers him his i in is it its me my of on or our she that the their them there this to was we were what when where which who will with you your said shall would then upon".split())


def unit_rows(vectors: np.ndarray) -> np.ndarray:
    norms = np.linalg.norm(vectors, axis=1, keepdims=True)
    return vectors / np.maximum(norms, 1e-12)


def summarize_seed_values(values: list[float]) -> dict:
    if not values:
        return {"seed_count": 0, "mean": None, "sample_sd": None, "minimum": None, "maximum": None}
    return {
        "seed_count": len(values),
        "mean": statistics.fmean(values),
        "sample_sd": statistics.stdev(values) if len(values) > 1 else None,
        "minimum": min(values),
        "maximum": max(values),
    }


def ensure_period_corpora(dataset: dict, periods: list[str], definitions: list[dict]) -> dict[str, Path]:
    from scripts.build_starter import clean_source_text, sentences, tokenize

    corpus_dir = ROOT / "data/intermediate/seed-stability-sentences"
    corpus_dir.mkdir(parents=True, exist_ok=True)
    paths = {period: corpus_dir / f"{period}.txt" for period in periods}
    for path in paths.values():
        path.unlink(missing_ok=True)
    for book in dataset["dataset"]["books"]:
        period = period_for_year(book["year"], definitions)
        source = ROOT / "data/raw/pg19" / book["split"] / f"{book['id']}.txt"
        text = clean_source_text(source.read_text(encoding="utf-8", errors="replace"))
        with paths[period].open("a", encoding="utf-8") as output:
            for sentence in sentences(text):
                words = tokenize(sentence)
                if words:
                    output.write(" ".join(words) + "\n")
    return paths


def train_model(model_name: str, corpus_path: Path, config: dict, seed: int):
    common = {
        "sentences": LineSentence(str(corpus_path)),
        "vector_size": int(config["dimensions"]),
        "window": int(config["window"]),
        "min_count": int(config["min_count"]),
        "sg": 0 if model_name == "word2vec-cbow" else 1,
        "negative": int(config["negative_samples"]),
        "sample": float(config["subsampling"]),
        "workers": int(config["workers"]),
        "seed": seed,
        "epochs": int(config["epochs"]),
        "shrink_windows": False,
    }
    if model_name == "fasttext-skipgram":
        return FastText(**common, bucket=int(config["fasttext_bucket"]), min_n=3, max_n=6)
    return Word2Vec(**common)


def evaluate(model_name: str, seeds: list[int], minimum_count: int = 5,
             minimum_anchor_count: int = 10, maximum_anchors: int = 10_000,
             neighbor_count: int = 12, candidate_limit: int = 100) -> dict:
    if len(seeds) < 2 or len(set(seeds)) != len(seeds):
        raise ValueError("at least two distinct random seeds are required")
    if not DATASET_PATH.exists():
        raise FileNotFoundError("Build the PG-19 starter first with `make data-sample`.")
    backend_check = validate_gensim_dot_backend()
    dataset = json.loads(DATASET_PATH.read_text(encoding="utf-8"))
    training_path = MODEL_ROOT / "training-manifest.json"
    if not training_path.exists():
        raise FileNotFoundError("Train baseline models first with `make train-sample`.")
    training = json.loads(training_path.read_text(encoding="utf-8"))
    if training.get("dataset_fingerprint") != dataset["dataset"].get("dataset_fingerprint"):
        raise ValueError("embedding models and starter artifact use different PG-19 dataset fingerprints")
    config = training["configuration"]
    periods = sorted({run["period"] for run in training["runs"] if run["model"] == model_name})
    definitions = period_definitions(training)
    if len(periods) < 2:
        raise ValueError(f"at least two trained periods are required for {model_name}")
    base_seed = int(config["seed"])
    base_models_present = all((MODEL_ROOT / model_name / f"{period}.model").is_file() for period in periods)
    corpus_paths = ensure_period_corpora(dataset, periods, definitions)

    models_by_seed: dict[int, dict[str, Word2Vec]] = {}
    for seed in seeds:
        models_by_seed[seed] = {}
        for period in periods:
            if seed == base_seed and base_models_present:
                model = Word2Vec.load(str(MODEL_ROOT / model_name / f"{period}.model"))
            else:
                model = train_model(model_name, corpus_paths[period], config, seed)
            models_by_seed[seed][period] = model

    candidates = []
    for word, record in dataset["analyses"].items():
        if not word.isalpha() or word in STOPWORDS or " " in word:
            continue
        counts = {period: aggregate_frequency(record, period, definitions)["count"] for period in periods}
        if all(counts[period] >= minimum_count for period in periods):
            if all(all(word in models_by_seed[seed][period].wv for period in periods) for seed in seeds):
                support = min(counts.values())
                candidates.append((support, word))
    candidates.sort(reverse=True)
    candidates = candidates[:candidate_limit]

    observed: dict[tuple[str, str, str], dict[str, list[float]]] = {}
    reference = periods[-1]
    seed_diagnostics = []
    for seed in seeds:
        models = models_by_seed[seed]
        shared = set.intersection(*(set(model.wv.key_to_index) for model in models.values()))
        anchors = [word for word in shared if word.isalpha() and word not in STOPWORDS
                   and all(model.wv.get_vecattr(word, "count") >= minimum_anchor_count for model in models.values())]
        anchors.sort(key=lambda word: min(model.wv.get_vecattr(word, "count") for model in models.values()), reverse=True)
        anchors = anchors[:maximum_anchors]
        if len(anchors) < max(int(config["dimensions"]), 20):
            raise ValueError(f"seed {seed} has only {len(anchors)} shared anchors")
        reference_vectors = unit_rows(np.stack([models[reference].wv.get_vector(word) for word in anchors]))
        residuals = {}
        for period, model in models.items():
            source_vectors = unit_rows(np.stack([model.wv.get_vector(word) for word in anchors]))
            rotation, _ = orthogonal_procrustes(source_vectors, reference_vectors)
            residuals[period] = float(np.sqrt(np.mean(np.sum((source_vectors @ rotation - reference_vectors) ** 2, axis=1))))

        seed_target_count = 0
        for _, target in candidates:
            target_vectors = {}
            neighbor_sets = {}
            for period, model in models.items():
                target_anchors = [word for word in anchors if word != target]
                if len(target_anchors) < max(int(config["dimensions"]), 20):
                    continue
                source = unit_rows(np.stack([model.wv.get_vector(word) for word in target_anchors]))
                reference_source = unit_rows(np.stack([models[reference].wv.get_vector(word) for word in target_anchors]))
                rotation, _ = orthogonal_procrustes(source, reference_source)
                target_vectors[period] = unit_rows(model.wv.get_vector(target).reshape(1, -1))[0] @ rotation
                neighbors = [word for word, _ in model.wv.most_similar(target, topn=neighbor_count + 16)
                             if word != target and word.isalpha() and word not in STOPWORDS][:neighbor_count]
                neighbor_sets[period] = set(neighbors)
            if len(target_vectors) != len(periods):
                continue
            seed_target_count += 1
            for left, right in zip(periods, periods[1:]):
                displacement = float(1 - np.clip(np.dot(target_vectors[left], target_vectors[right]), -1, 1))
                left_neighbors, right_neighbors = neighbor_sets[left], neighbor_sets[right]
                union = left_neighbors | right_neighbors
                turnover = 1 - len(left_neighbors & right_neighbors) / len(union) if union else 0.0
                observed.setdefault((target, left, right), {"cosine_displacement": [], "neighbor_turnover": []})
                observed[(target, left, right)]["cosine_displacement"].append(displacement)
                observed[(target, left, right)]["neighbor_turnover"].append(float(turnover))
        seed_diagnostics.append({
            "seed": seed,
            "anchor_count": len(anchors),
            "alignment_rmse_by_period": residuals,
            "evaluated_targets": seed_target_count,
            "used_saved_baseline_model": seed == base_seed and base_models_present,
        })

    words: dict[str, dict] = {}
    for (target, left, right), metrics in sorted(observed.items()):
        words.setdefault(target, {"transitions": []})["transitions"].append({
            "from": left, "to": right,
            "cosine_displacement": summarize_seed_values(metrics["cosine_displacement"]),
            "neighbor_turnover": summarize_seed_values(metrics["neighbor_turnover"]),
            "raw_by_seed": [
                {"seed": seed, "cosine_displacement": metrics["cosine_displacement"][index],
                 "neighbor_turnover": metrics["neighbor_turnover"][index]}
                for index, seed in enumerate(seeds)
            ],
        })

    return {
        "dataset": dataset["dataset"]["name"], "profile": dataset["dataset"]["profile"],
        "dataset_fingerprint": dataset["dataset"]["dataset_fingerprint"],
        "model": model_name, "reference_period": reference,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "configuration": {
            "seeds": seeds, "model_training": config, "minimum_target_frequency_each_period": minimum_count,
            "minimum_anchor_frequency_each_period": minimum_anchor_count, "maximum_anchors": maximum_anchors,
            "neighbors_per_period": neighbor_count, "candidate_limit": candidate_limit,
            "candidate_rule": "Top terms by minimum raw count across every modeled period after minimum-frequency and shared-vocabulary eligibility.",
            "metadata_sha256": dataset["dataset"]["metadata_sha256"],
            "dataset_fingerprint": dataset["dataset"]["dataset_fingerprint"],
        },
        "numerical_backend_check": backend_check,
        "seed_diagnostics": seed_diagnostics,
        "interpretation": "Between-seed sample standard deviation measures sensitivity to model initialization and training randomness under this fixed corpus and configuration. It is not corpus-sampling uncertainty, a confidence interval, or a significance test. The 27-book PG-19 starter is too sparse for reliable semantic-change inference.",
        "words": words,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", choices=("word2vec-skipgram", "word2vec-cbow", "fasttext-skipgram"), default="word2vec-skipgram")
    parser.add_argument("--seeds", help="comma-separated distinct seeds; defaults to the saved seed and two additional seeds")
    parser.add_argument("--minimum-count", type=int, default=5)
    parser.add_argument("--minimum-anchor-count", type=int, default=10)
    parser.add_argument("--maximum-anchors", type=int, default=10_000)
    parser.add_argument("--neighbors", type=int, default=12)
    parser.add_argument("--candidate-limit", type=int, default=100)
    args = parser.parse_args()
    training = json.loads((MODEL_ROOT / "training-manifest.json").read_text(encoding="utf-8"))
    saved_seed = int(training["configuration"]["seed"])
    try:
        seeds = [int(value) for value in args.seeds.split(",")] if args.seeds else [saved_seed, saved_seed + 12, saved_seed + 24]
    except ValueError:
        parser.error("--seeds must be comma-separated integers")
    if min(args.minimum_count, args.minimum_anchor_count, args.maximum_anchors, args.neighbors, args.candidate_limit) < 1:
        parser.error("count, anchor, neighbor, and candidate limits must be positive")
    try:
        result = evaluate(args.model, seeds, args.minimum_count, args.minimum_anchor_count,
                          args.maximum_anchors, args.neighbors, args.candidate_limit)
    except (ValueError, OSError, KeyError) as error:
        parser.error(str(error))
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({"output": str(OUT), "seeds": seeds, "words": len(result["words"]), "periods": len(result["seed_diagnostics"][0]["alignment_rmse_by_period"])}, indent=2))


if __name__ == "__main__":
    main()
