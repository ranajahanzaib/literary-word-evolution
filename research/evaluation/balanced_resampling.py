#!/usr/bin/env python3
"""Measure semantic estimates under stratified book resampling within periods."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import statistics
import sys
import time
from collections import defaultdict
from pathlib import Path

import numpy as np
from gensim.models import Word2Vec
from gensim.models.word2vec import LineSentence
from scipy.linalg import orthogonal_procrustes

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from research.embeddings.backend import validate_gensim_dot_backend
from research.embeddings.periods import aggregate_frequency, period_definitions, period_for_year

MODEL_ROOT = Path(os.environ.get("LEXICON_MODEL_ROOT", ROOT / "data/models/pg19-starter")).resolve()
DATASET_PATH = ROOT / "data/processed/starter.json"
OUT = Path(os.environ.get("LEXICON_EVALUATION_OUT", ROOT / "data/processed/semantic-balanced-resampling.json"))
CORPUS_ROOT = ROOT / "data/intermediate/balanced-resampling"
STOPWORDS = set("a an and are as at be been but by for from had has have he her hers him his i in is it its me my of on or our she that the their them there this to was we were what when where which who will with you your said shall would then upon".split())


def stratified_book_resample(period_books: dict[str, list[str]], repetition: int) -> dict[str, list[str]]:
    """Draw each period's observed number of books with replacement, deterministically."""
    output = {}
    for period, books in sorted(period_books.items()):
        if not books:
            raise ValueError(f"period {period} has no books to resample")
        seed = int.from_bytes(hashlib.sha256(f"lexicon-atlas-book-bootstrap-v1:{repetition}:{period}".encode()).digest()[:8], "big")
        rng = np.random.default_rng(seed)
        output[period] = rng.choice(np.array(sorted(books)), size=len(books), replace=True).tolist()
    return output


def unit_rows(vectors: np.ndarray) -> np.ndarray:
    norms = np.linalg.norm(vectors, axis=1, keepdims=True)
    return vectors / np.maximum(norms, 1e-12)


def summarize(values: list[float], minimum_support: int = 2) -> dict:
    if not values:
        return {"count": 0, "status": "no-support", "mean": None, "sample_sd": None, "minimum": None, "maximum": None, "q10": None, "q90": None}
    if len(values) < minimum_support:
        return {"count": len(values), "status": "below-reliability-threshold", "mean": None, "sample_sd": None, "minimum": None, "maximum": None, "q10": None, "q90": None}
    return {"count": len(values), "mean": statistics.fmean(values),
            "status": "supported",
            "sample_sd": statistics.stdev(values) if len(values) > 1 else None,
            "minimum": min(values), "maximum": max(values),
            "q10": float(np.quantile(values, 0.1)), "q90": float(np.quantile(values, 0.9))}


def prepare_book_corpora(dataset: dict, definitions: list[dict]) -> tuple[dict[str, Path], dict[str, dict]]:
    from scripts.build_starter import clean_source_text, sentences, tokenize

    paths, book_by_period = {}, defaultdict(list)
    CORPUS_ROOT.mkdir(parents=True, exist_ok=True)
    for book in dataset["dataset"]["books"]:
        book_id = str(book["id"])
        period = period_for_year(book["year"], definitions)
        source = ROOT / "data/raw/pg19" / book["split"] / f"{book_id}.txt"
        content = clean_source_text(source.read_text(encoding="utf-8", errors="replace"))
        tokenized = [tokenize(sentence) for sentence in sentences(content)]
        tokenized = [row for row in tokenized if row]
        path = CORPUS_ROOT / f"{book_id}.txt"
        path.write_text("".join(" ".join(row) + "\n" for row in tokenized), encoding="utf-8")
        paths[book_id] = path
        book_by_period[period].append({"id": book_id, "tokens": sum(map(len, tokenized))})
    return paths, dict(book_by_period)


def train_period(path: Path, config: dict, seed: int) -> Word2Vec:
    return Word2Vec(sentences=LineSentence(str(path)), vector_size=int(config["dimensions"]),
                    window=int(config["window"]), min_count=int(config["min_count"]), sg=1,
                    negative=int(config["negative_samples"]), sample=float(config["subsampling"]),
                    workers=int(config["workers"]), seed=seed, epochs=int(config["epochs"]),
                    shrink_windows=False)


def evaluate(repetitions: int = 10, candidate_limit: int = 100, minimum_anchor_count: int = 10) -> dict:
    if repetitions < 2 or candidate_limit < 1 or minimum_anchor_count < 1:
        raise ValueError("repetitions must be >= 2 and limits must be positive")
    dataset = json.loads(DATASET_PATH.read_text(encoding="utf-8"))
    training = json.loads((MODEL_ROOT / "training-manifest.json").read_text(encoding="utf-8"))
    if training.get("dataset_fingerprint") != dataset["dataset"].get("dataset_fingerprint"):
        raise ValueError("embedding models and starter artifact use different PG-19 dataset fingerprints")
    backend_check = validate_gensim_dot_backend()
    if training.get("numerical_backend_check") != backend_check:
        raise ValueError("baseline embedding artifacts have not passed the current numerical-backend check; retrain with `make train-sample`")
    config = training["configuration"]
    baseline_alignment = json.loads((MODEL_ROOT / "word2vec-skipgram/alignment-manifest.json").read_text(encoding="utf-8"))
    periods = sorted(item["period"] for item in baseline_alignment["diagnostics"])
    definitions = period_definitions(training)
    baseline_models = {period: Word2Vec.load(str(MODEL_ROOT / "word2vec-skipgram" / f"{period}.model")) for period in periods}
    candidates = []
    for word, record in dataset["analyses"].items():
        if not word.isalpha() or word in STOPWORDS or not all(word in baseline_models[p].wv for p in periods):
            continue
        counts = {period: aggregate_frequency(record, period, definitions)["count"] for period in periods}
        if all(counts[period] >= 5 for period in periods):
            candidates.append((min(counts.values()), word))
    candidates.sort(key=lambda row: (row[0], row[1]), reverse=True)
    candidates = [word for _, word in candidates[:candidate_limit]]

    book_paths, books_by_period = prepare_book_corpora(dataset, definitions)
    book_ids = {period: [book["id"] for book in books] for period, books in books_by_period.items()}
    observed: dict[tuple[str, str, str], list[float]] = defaultdict(list)
    raw: dict[tuple[str, str, str], list[dict]] = defaultdict(list)
    repeat_diagnostics, target_support = [], defaultdict(int)
    minimum_replicate_support = max(2, int(np.ceil(repetitions * 0.8)))
    reference = periods[-1]
    for repetition in range(repetitions):
        selected = stratified_book_resample(book_ids, repetition)
        sampled_book_support = {}
        corpus_paths = {}
        for period in periods:
            path = CORPUS_ROOT / f"rep-{repetition:02d}-{period}.txt"
            token_total = 0
            with path.open("w", encoding="utf-8") as output:
                for book_id in selected[period]:
                    content = book_paths[book_id].read_text(encoding="utf-8")
                    output.write(content)
                    token_total += sum(len(line.split()) for line in content.splitlines())
            corpus_paths[period] = path
            sampled_book_support[period] = {"sampled_books": selected[period], "unique_books": len(set(selected[period])), "tokens": token_total}
        models = {period: train_period(corpus_paths[period], config, int(config["seed"])) for period in periods}
        shared = set.intersection(*(set(models[p].wv.key_to_index) for p in periods))
        anchors = [word for word in shared if word.isalpha() and word not in STOPWORDS and
                   all(models[p].wv.get_vecattr(word, "count") >= minimum_anchor_count for p in periods)]
        anchors.sort(key=lambda word: min(models[p].wv.get_vecattr(word, "count") for p in periods), reverse=True)
        anchors = anchors[:10_000]
        dimensions = int(config["dimensions"])
        if len(anchors) <= dimensions:
            raise ValueError(f"resample {repetition} has only {len(anchors)} shared anchors; need more than {dimensions}")
        rmse_by_period = {}
        ref = unit_rows(np.stack([models[reference].wv.get_vector(word) for word in anchors]))
        for period in periods:
            source = unit_rows(np.stack([models[period].wv.get_vector(word) for word in anchors]))
            rotation, _ = orthogonal_procrustes(source, ref)
            rmse_by_period[period] = float(np.sqrt(np.mean(np.sum((source @ rotation - ref) ** 2, axis=1))))

        evaluated = 0
        for target in candidates:
            if not all(target in models[p].wv and models[p].wv.get_vecattr(target, "count") >= int(config["min_count"]) for p in periods):
                continue
            target_vectors = {}
            for period in periods:
                target_anchors = [word for word in anchors if word != target]
                source = unit_rows(np.stack([models[period].wv.get_vector(word) for word in target_anchors]))
                ref_source = unit_rows(np.stack([models[reference].wv.get_vector(word) for word in target_anchors]))
                rotation, _ = orthogonal_procrustes(source, ref_source)
                target_vectors[period] = unit_rows(models[period].wv.get_vector(target).reshape(1, -1) @ rotation)[0]
            evaluated += 1
            target_support[target] += 1
            for left, right in zip(periods, periods[1:]):
                pair = (target, left, right)
                displacement = float(1 - np.clip(np.dot(target_vectors[left], target_vectors[right]), -1, 1))
                left_neighbors = [word for word, _ in models[left].wv.most_similar(target, topn=32) if word != target and word.isalpha() and word not in STOPWORDS][:12]
                right_neighbors = [word for word, _ in models[right].wv.most_similar(target, topn=32) if word != target and word.isalpha() and word not in STOPWORDS][:12]
                left_neighbor_set, right_neighbor_set = set(left_neighbors), set(right_neighbors)
                union = left_neighbor_set | right_neighbor_set
                turnover = float(1 - len(left_neighbor_set & right_neighbor_set) / len(union)) if union else 0.0
                observed[pair].append(displacement)
                raw[pair].append({"replicate": repetition, "cosine_displacement": displacement, "neighbor_turnover": turnover})
        repeat_diagnostics.append({"replicate": repetition, "sampled_book_support": sampled_book_support,
                                  "anchor_count": len(anchors), "alignment_rmse_by_period": rmse_by_period,
                                  "evaluated_targets": evaluated})
        print(f"completed balanced book resample {repetition + 1}/{repetitions} · {evaluated} targets", flush=True)

    words = {}
    for (target, left, right), values in sorted(observed.items()):
        words.setdefault(target, {"transitions": []})["transitions"].append({
            "from": left, "to": right, "cosine_displacement": summarize(values, minimum_replicate_support),
            "neighbor_turnover": summarize([item["neighbor_turnover"] for item in raw[(target, left, right)]], minimum_replicate_support),
            "raw_by_replicate": raw[(target, left, right)],
        })
    result = {
        "dataset": dataset["dataset"]["name"], "profile": dataset["dataset"]["profile"],
        "metadata_sha256": dataset["dataset"].get("metadata_sha256"), "dataset_fingerprint": dataset["dataset"].get("dataset_fingerprint"), "model": "word2vec-skipgram",
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "reference_period": reference, "periods": periods,
        "configuration": {"resampling_unit": "book", "stratified_within_period": True,
                          "sampling": "with replacement; each replicate draws each period's observed book count",
                          "repetitions": repetitions, "candidate_limit": candidate_limit,
                          "training_seed_held_fixed": int(config["seed"]), "minimum_anchor_frequency": minimum_anchor_count,
                          "minimum_replicate_support": minimum_replicate_support,
                          "neighbors_per_period": 12,
                          "metadata_sha256": dataset["dataset"].get("metadata_sha256"), "dataset_fingerprint": dataset["dataset"].get("dataset_fingerprint")},
        "candidate_words": candidates, "replicate_support_count_by_target": dict(target_support),
        "replicate_diagnostics": repeat_diagnostics, "words": words,
        "interpretation": "Variation is estimated by resampling books with replacement within each observed period, while holding the training seed and model configuration fixed. With two to five books per period and ten replicates, these are coarse empirical resampling distributions, not well-calibrated confidence intervals or significance tests. They do not provide author-balanced or held-out-book validation.",
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({"output": str(OUT), "candidate_words": len(candidates), "supported_words": len(words)}, indent=2))
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repetitions", type=int, default=10)
    parser.add_argument("--candidate-limit", type=int, default=100)
    parser.add_argument("--minimum-anchor-count", type=int, default=10)
    args = parser.parse_args()
    evaluate(args.repetitions, args.candidate_limit, args.minimum_anchor_count)


if __name__ == "__main__":
    main()
