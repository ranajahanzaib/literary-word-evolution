#!/usr/bin/env python3
"""Measure embedding drift as sentence-level training volume changes by period."""
from __future__ import annotations

import argparse
import hashlib
import json
import math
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
BASELINE_PATH = Path(os.environ.get("LEXICON_SEMANTIC_ATLAS_OUT", ROOT / "data/processed/semantic-atlas.json"))
OUT = Path(os.environ.get("LEXICON_EVALUATION_OUT", ROOT / "data/processed/semantic-period-size-sensitivity.json"))
CORPUS_ROOT = ROOT / "data/intermediate/period-size-sensitivity"
STOPWORDS = set("a an and are as at be been but by for from had has have he her hers him his i in is it its me my of on or our she that the their them there this to was we were what when where which who will with you your said shall would then upon".split())


def include_sentence(book_id: str, sentence_index: int, fraction: float, repetition: int) -> bool:
    key = f"lexicon-atlas-period-size-v1:{repetition}:{book_id}:{sentence_index}".encode()
    score = int.from_bytes(hashlib.sha256(key).digest()[:8], "big") / 2**64
    return score < fraction


def unit_rows(vectors: np.ndarray) -> np.ndarray:
    norms = np.linalg.norm(vectors, axis=1, keepdims=True)
    return vectors / np.maximum(norms, 1e-12)


def summarize(values: list[float], minimum_support: int) -> dict:
    if not values or len(values) < minimum_support:
        return {"count": len(values), "status": "below-reliability-threshold" if values else "no-support",
                "mean": None, "sample_sd": None, "minimum": None, "maximum": None, "q10": None, "q90": None}
    return {"count": len(values), "status": "supported", "mean": statistics.fmean(values),
            "sample_sd": statistics.stdev(values) if len(values) > 1 else None,
            "minimum": min(values), "maximum": max(values),
            "q10": float(np.quantile(values, 0.1)), "q90": float(np.quantile(values, 0.9))}


def train_period(path: Path, config: dict, seed: int) -> Word2Vec:
    return Word2Vec(sentences=LineSentence(str(path)), vector_size=int(config["dimensions"]),
                    window=int(config["window"]), min_count=int(config["min_count"]), sg=1,
                    negative=int(config["negative_samples"]), sample=float(config["subsampling"]),
                    workers=int(config["workers"]), seed=seed, epochs=int(config["epochs"]),
                    shrink_windows=False)


def evaluate(fractions: list[float] | None = None, repetitions: int = 3,
             candidate_limit: int = 100, minimum_anchor_count: int = 10) -> dict:
    fractions = fractions or [0.25, 0.5, 0.75]
    if repetitions < 2 or candidate_limit < 1 or minimum_anchor_count < 1 or any(not 0 < value < 1 for value in fractions):
        raise ValueError("fractions must be between 0 and 1, repetitions >= 2, and limits positive")
    dataset = json.loads(DATASET_PATH.read_text(encoding="utf-8"))
    training = json.loads((MODEL_ROOT / "training-manifest.json").read_text(encoding="utf-8"))
    if training.get("dataset_fingerprint") != dataset["dataset"].get("dataset_fingerprint"):
        raise ValueError("embedding models and starter artifact use different PG-19 dataset fingerprints")
    backend_check = validate_gensim_dot_backend()
    if training.get("numerical_backend_check") != backend_check:
        raise ValueError("baseline embedding artifacts have not passed the current numerical-backend check; retrain with `make train-sample`")
    config = training["configuration"]
    alignment = json.loads((MODEL_ROOT / "word2vec-skipgram/alignment-manifest.json").read_text(encoding="utf-8"))
    baseline = json.loads(BASELINE_PATH.read_text(encoding="utf-8"))
    periods = sorted(item["period"] for item in alignment["diagnostics"])
    definitions = period_definitions(training)
    reference = alignment["reference_period"]
    models_full = {period: Word2Vec.load(str(MODEL_ROOT / "word2vec-skipgram" / f"{period}.model")) for period in periods}
    candidates = []
    for word, record in dataset["analyses"].items():
        if not word.isalpha() or word in STOPWORDS or word not in baseline["words"]:
            continue
        counts = {period: aggregate_frequency(record, period, definitions)["count"] for period in periods}
        if all(counts[period] >= 5 and word in models_full[period].wv for period in periods):
            candidates.append((min(counts.values()), word))
    candidates.sort(key=lambda row: (row[0], row[1]), reverse=True)
    candidates = [word for _, word in candidates[:candidate_limit]]

    from scripts.build_starter import clean_source_text, sentences, tokenize

    tokenized_books = defaultdict(list)
    book_support = defaultdict(list)
    for book in dataset["dataset"]["books"]:
        book_id = str(book["id"])
        period = period_for_year(book["year"], definitions)
        source = ROOT / "data/raw/pg19" / book["split"] / f"{book_id}.txt"
        text = clean_source_text(source.read_text(encoding="utf-8", errors="replace"))
        rows = [tokenize(sentence) for sentence in sentences(text)]
        tokenized_books[period].append((book_id, [row for row in rows if row]))
        book_support[period].append(book_id)

    observed: dict[tuple[float, str, str, str], list[dict]] = defaultdict(list)
    run_diagnostics = []
    minimum_support = max(2, math.ceil(repetitions * 0.8))
    for fraction in sorted(fractions):
        for repetition in range(repetitions):
            CORPUS_ROOT.mkdir(parents=True, exist_ok=True)
            corpus_paths, support = {}, {}
            for period in periods:
                path = CORPUS_ROOT / f"fraction-{fraction:.2f}-rep-{repetition:02d}-{period}.txt"
                selected_sentences, token_count, books_retained = 0, 0, 0
                with path.open("w", encoding="utf-8") as output:
                    for book_id, book_sentences in tokenized_books[period]:
                        selected = [row for index, row in enumerate(book_sentences) if include_sentence(book_id, index, fraction, repetition)]
                        if selected:
                            books_retained += 1
                        selected_sentences += len(selected)
                        for row in selected:
                            output.write(" ".join(row) + "\n")
                            token_count += len(row)
                corpus_paths[period] = path
                support[period] = {"books_in_sample": len(book_support[period]), "books_retained": books_retained,
                                   "sentences": selected_sentences, "tokens": token_count}
            models = {period: train_period(corpus_paths[period], config, int(config["seed"])) for period in periods}
            shared = set.intersection(*(set(models[period].wv.key_to_index) for period in periods))
            anchors = [word for word in shared if word.isalpha() and word not in STOPWORDS and
                       all(models[period].wv.get_vecattr(word, "count") >= minimum_anchor_count for period in periods)]
            anchors.sort(key=lambda word: min(models[period].wv.get_vecattr(word, "count") for period in periods), reverse=True)
            anchors = anchors[:10_000]
            if len(anchors) <= int(config["dimensions"]):
                run_diagnostics.append({"fraction": fraction, "repetition": repetition,
                                        "status": "insufficient-anchors", "anchor_count": len(anchors),
                                        "period_support": support})
                print(f"period-size sample {fraction:.0%} repetition {repetition + 1}/{repetitions} · insufficient anchors ({len(anchors)})", flush=True)
                continue
            ref = unit_rows(np.stack([models[reference].wv.get_vector(word) for word in anchors]))
            rmse_by_period = {}
            for period in periods:
                src = unit_rows(np.stack([models[period].wv.get_vector(word) for word in anchors]))
                rotation, _ = orthogonal_procrustes(src, ref)
                rmse_by_period[period] = float(np.sqrt(np.mean(np.sum((src @ rotation - ref) ** 2, axis=1))))
            evaluated = 0
            for target in candidates:
                if not all(target in models[period].wv and models[period].wv.get_vecattr(target, "count") >= int(config["min_count"]) for period in periods):
                    continue
                vectors = {}
                for period in periods:
                    target_anchors = [word for word in anchors if word != target]
                    src = unit_rows(np.stack([models[period].wv.get_vector(word) for word in target_anchors]))
                    ref_src = unit_rows(np.stack([models[reference].wv.get_vector(word) for word in target_anchors]))
                    rotation, _ = orthogonal_procrustes(src, ref_src)
                    vectors[period] = unit_rows(models[period].wv.get_vector(target).reshape(1, -1) @ rotation)[0]
                evaluated += 1
                for left, right in zip(periods, periods[1:]):
                    baseline_item = next(item for item in baseline["words"][target]["drift"] if item["from"] == left and item["to"] == right)
                    displacement = float(1 - np.clip(np.dot(vectors[left], vectors[right]), -1, 1))
                    observed[(fraction, target, left, right)].append({
                        "repetition": repetition, "baseline_displacement": baseline_item["cosine_displacement"],
                        "sampled_displacement": displacement,
                        "absolute_delta": abs(displacement - baseline_item["cosine_displacement"]),
                    })
            run_diagnostics.append({"fraction": fraction, "repetition": repetition, "status": "complete",
                                    "anchor_count": len(anchors), "alignment_rmse_by_period": rmse_by_period,
                                    "period_support": support, "evaluated_targets": evaluated})
            print(f"period-size sample {fraction:.0%} repetition {repetition + 1}/{repetitions} · {evaluated} targets", flush=True)

    words = {}
    fractions_used = sorted(fractions)
    for (fraction, target, left, right), rows in sorted(observed.items()):
        words.setdefault(target, {"fractions": {}})["fractions"].setdefault(str(fraction), {"transitions": []})["transitions"].append({
            "from": left, "to": right,
            "sampled_displacement": summarize([row["sampled_displacement"] for row in rows], minimum_support),
            "absolute_delta_from_full_sample": summarize([row["absolute_delta"] for row in rows], minimum_support),
            "raw_by_repetition": rows,
        })
    result = {
        "dataset": dataset["dataset"]["name"], "profile": dataset["dataset"]["profile"],
        "metadata_sha256": dataset["dataset"].get("metadata_sha256"), "dataset_fingerprint": dataset["dataset"].get("dataset_fingerprint"), "model": "word2vec-skipgram",
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "reference_period": reference, "periods": periods,
        "configuration": {"resampling_unit": "sentence within every book", "fractions_of_each_book_sentences": fractions_used,
                          "repetitions_per_fraction": repetitions, "minimum_replicate_support": minimum_support,
                          "training_seed_held_fixed": int(config["seed"]), "minimum_anchor_frequency": minimum_anchor_count,
                          "vector_dimensions": int(config["dimensions"]),
                          "candidate_limit": candidate_limit, "metadata_sha256": dataset["dataset"].get("metadata_sha256"), "dataset_fingerprint": dataset["dataset"].get("dataset_fingerprint")},
        "candidate_words": candidates, "run_diagnostics": run_diagnostics, "words": words,
        "interpretation": "Period-size curves subsample nested deterministic sentence sets within each sampled book, preserving the book mix where books retain sentences. Models use a fixed seed and configuration; reduced-volume estimates are compared with the full-sample baseline. Three repetitions provide a coarse description of sentence-subsample sensitivity, not calibrated confidence intervals, author-balanced evidence, or proof of meaning change. Runs below anchor or candidate support thresholds are explicitly withheld.",
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({"output": str(OUT), "candidate_words": len(candidates), "supported_words": len(words),
                      "completed_runs": sum(row["status"] == "complete" for row in run_diagnostics)}, indent=2))
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fractions", default="0.25,0.5,0.75")
    parser.add_argument("--repetitions", type=int, default=3)
    parser.add_argument("--candidate-limit", type=int, default=100)
    parser.add_argument("--minimum-anchor-count", type=int, default=10)
    args = parser.parse_args()
    try:
        fractions = [float(value) for value in args.fractions.split(",")]
    except ValueError as error:
        parser.error(f"invalid fraction list: {error}")
    evaluate(fractions, args.repetitions, args.candidate_limit, args.minimum_anchor_count)


if __name__ == "__main__":
    main()
