#!/usr/bin/env python3
"""Measure semantic displacement sensitivity to omitting one book at a time."""
from __future__ import annotations

import argparse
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
from research.evaluation.balanced_resampling import prepare_book_corpora, unit_rows

MODEL_ROOT = Path(os.environ.get("LEXICON_MODEL_ROOT", ROOT / "data/models/pg19-starter")).resolve()
DATASET_PATH = ROOT / "data/processed/starter.json"
BASELINE_PATH = Path(os.environ.get("LEXICON_SEMANTIC_ATLAS_OUT", ROOT / "data/processed/semantic-atlas.json"))
OUT = Path(os.environ.get("LEXICON_EVALUATION_OUT", ROOT / "data/processed/semantic-held-out-documents.json"))
CORPUS_ROOT = ROOT / "data/intermediate/held-out-documents"
STOPWORDS = set("a an and are as at be been but by for from had has have he her hers him his i in is it its me my of on or our she that the their them there this to was we were what when where which who will with you your said shall would then upon".split())


def summarize(values: list[float], minimum_support: int) -> dict:
    if len(values) < minimum_support:
        return {"count": len(values), "status": "below-reliability-threshold" if values else "no-support",
                "mean": None, "sample_sd": None, "minimum": None, "maximum": None, "q10": None, "q90": None}
    return {"count": len(values), "status": "supported", "mean": statistics.fmean(values),
            "sample_sd": statistics.stdev(values) if len(values) > 1 else None,
            "minimum": min(values), "maximum": max(values),
            "q10": float(np.quantile(values, 0.1)), "q90": float(np.quantile(values, 0.9))}


def evaluate(candidate_limit: int = 100, minimum_anchor_count: int = 10) -> dict:
    dataset = json.loads(DATASET_PATH.read_text(encoding="utf-8"))
    training = json.loads((MODEL_ROOT / "training-manifest.json").read_text(encoding="utf-8"))
    if training.get("dataset_fingerprint") != dataset["dataset"].get("dataset_fingerprint"):
        raise ValueError("embedding models and starter artifact use different PG-19 dataset fingerprints")
    backend_check = validate_gensim_dot_backend()
    if training.get("numerical_backend_check") != backend_check:
        raise ValueError("baseline embedding artifacts have not passed the current numerical-backend check; retrain with `make train-sample`")
    alignment_path = MODEL_ROOT / "word2vec-skipgram/alignment-manifest.json"
    alignment = json.loads(alignment_path.read_text(encoding="utf-8"))
    baseline_atlas = json.loads(BASELINE_PATH.read_text(encoding="utf-8"))
    periods = sorted(item["period"] for item in alignment["diagnostics"])
    definitions = period_definitions(training)
    reference = alignment["reference_period"]
    config = training["configuration"]
    base_models = {period: Word2Vec.load(str(MODEL_ROOT / "word2vec-skipgram" / f"{period}.model")) for period in periods}
    candidates = []
    for word, record in dataset["analyses"].items():
        if not word.isalpha() or word in STOPWORDS or word not in baseline_atlas["words"]:
            continue
        counts = {period: aggregate_frequency(record, period, definitions)["count"] for period in periods}
        if all(counts[period] >= 5 and word in base_models[period].wv for period in periods):
            candidates.append((min(counts.values()), word))
    candidates.sort(key=lambda row: (row[0], row[1]), reverse=True)
    candidates = [word for _, word in candidates[:candidate_limit]]

    book_paths, books_by_period = prepare_book_corpora(dataset, definitions)
    ordered_books = [book for period in periods for book in books_by_period.get(period, [])]
    observed: dict[tuple[str, str, str], list[dict]] = defaultdict(list)
    fold_diagnostics = []
    for fold, held_out in enumerate(ordered_books):
        book_id = str(held_out["id"])
        held_out_book = next(book for book in dataset['dataset']['books'] if str(book['id']) == book_id)
        period = period_for_year(held_out_book["year"], definitions)
        if len(books_by_period[period]) < 2:
            fold_diagnostics.append({"fold": fold, "held_out_book_id": book_id, "period": period, "status": "no-training-documents-remain"})
            continue
        corpus_path = CORPUS_ROOT / f"without-{book_id}-{period}.txt"
        corpus_path.parent.mkdir(parents=True, exist_ok=True)
        token_total = 0
        with corpus_path.open("w", encoding="utf-8") as output:
            for book in books_by_period[period]:
                if str(book["id"]) == book_id:
                    continue
                content = book_paths[str(book["id"])].read_text(encoding="utf-8")
                output.write(content)
                token_total += sum(len(line.split()) for line in content.splitlines())
        held_out_model = Word2Vec(
            sentences=LineSentence(str(corpus_path)), vector_size=int(config["dimensions"]),
            window=int(config["window"]), min_count=int(config["min_count"]), sg=1,
            negative=int(config["negative_samples"]), sample=float(config["subsampling"]),
            workers=int(config["workers"]), seed=int(config["seed"]), epochs=int(config["epochs"]),
            shrink_windows=False,
        )
        models = dict(base_models)
        models[period] = held_out_model
        shared = set.intersection(*(set(models[p].wv.key_to_index) for p in periods))
        anchors = [word for word in shared if word.isalpha() and word not in STOPWORDS and
                   all(models[p].wv.get_vecattr(word, "count") >= minimum_anchor_count for p in periods)]
        anchors.sort(key=lambda word: min(models[p].wv.get_vecattr(word, "count") for p in periods), reverse=True)
        anchors = anchors[:10_000]
        dimensions = int(config["dimensions"])
        if len(anchors) <= dimensions:
            fold_diagnostics.append({"fold": fold, "held_out_book_id": book_id, "period": period,
                                     "status": "insufficient-anchors", "anchor_count": len(anchors), "tokens_retained": token_total})
            print(f"held out book {book_id} · skipped, {len(anchors)} shared anchors", flush=True)
            continue
        ref_vectors = unit_rows(np.stack([models[reference].wv.get_vector(word) for word in anchors]))
        residuals = {}
        for model_period in periods:
            source_vectors = unit_rows(np.stack([models[model_period].wv.get_vector(word) for word in anchors]))
            rotation, _ = orthogonal_procrustes(source_vectors, ref_vectors)
            residuals[model_period] = float(np.sqrt(np.mean(np.sum((source_vectors @ rotation - ref_vectors) ** 2, axis=1))))

        evaluated = 0
        for target in candidates:
            if not all(target in models[p].wv and models[p].wv.get_vecattr(target, "count") >= int(config["min_count"]) for p in periods):
                continue
            vectors = {}
            neighbor_sets = {}
            for model_period in periods:
                target_anchors = [word for word in anchors if word != target]
                source = unit_rows(np.stack([models[model_period].wv.get_vector(word) for word in target_anchors]))
                target_ref = unit_rows(np.stack([models[reference].wv.get_vector(word) for word in target_anchors]))
                rotation, _ = orthogonal_procrustes(source, target_ref)
                vectors[model_period] = unit_rows(models[model_period].wv.get_vector(target).reshape(1, -1) @ rotation)[0]
                neighbor_sets[model_period] = set([word for word, _ in models[model_period].wv.most_similar(target, topn=32)
                                                   if word != target and word.isalpha() and word not in STOPWORDS][:12])
            evaluated += 1
            for left, right in zip(periods, periods[1:]):
                baseline = next((item["cosine_displacement"] for item in baseline_atlas["words"][target]["drift"]
                                 if item["from"] == left and item["to"] == right), None)
                if baseline is None:
                    continue
                displacement = float(1 - np.clip(np.dot(vectors[left], vectors[right]), -1, 1))
                left_neighbors, right_neighbors = neighbor_sets[left], neighbor_sets[right]
                union = left_neighbors | right_neighbors
                turnover = float(1 - len(left_neighbors & right_neighbors) / len(union)) if union else 0.0
                observed[(target, left, right)].append({
                    "fold": fold, "held_out_book_id": book_id, "held_out_period": period,
                    "baseline_displacement": baseline, "held_out_displacement": displacement,
                    "signed_delta": displacement - baseline, "absolute_delta": abs(displacement - baseline),
                    "neighbor_turnover": turnover,
                })
        fold_diagnostics.append({"fold": fold, "held_out_book_id": book_id, "held_out_period": period,
                                 "status": "complete", "held_out_split": next(book["split"] for book in dataset["dataset"]["books"] if str(book["id"]) == book_id),
                                 "tokens_retained_in_period": token_total, "anchor_count": len(anchors),
                                 "alignment_rmse_by_period": residuals, "evaluated_targets": evaluated})
        print(f"held out book {book_id} ({period}) · {evaluated} targets", flush=True)

    minimum_support = max(2, math.ceil(len(ordered_books) * 0.8))
    words = {}
    for (target, left, right), rows in sorted(observed.items()):
        words.setdefault(target, {"transitions": []})["transitions"].append({
            "from": left, "to": right,
            "held_out_displacement": summarize([row["held_out_displacement"] for row in rows], minimum_support),
            "signed_delta": summarize([row["signed_delta"] for row in rows], minimum_support),
            "absolute_delta": summarize([row["absolute_delta"] for row in rows], minimum_support),
            "neighbor_turnover": summarize([row["neighbor_turnover"] for row in rows], minimum_support),
            "raw_by_held_out_book": rows,
        })
    result = {
        "dataset": dataset["dataset"]["name"], "profile": dataset["dataset"]["profile"],
        "metadata_sha256": dataset["dataset"].get("metadata_sha256"), "dataset_fingerprint": dataset["dataset"].get("dataset_fingerprint"), "model": "word2vec-skipgram",
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "reference_period": reference,
        "configuration": {"fold_method": "leave-one-book-out; retrain only the held-out book's period and reuse unchanged-period models",
                          "fold_count": len(ordered_books), "candidate_limit": candidate_limit,
                          "neighbors_per_period": 12,
                          "minimum_anchor_frequency": minimum_anchor_count, "minimum_replicate_support": minimum_support,
                          "training_seed_held_fixed": int(config["seed"]), "metadata_sha256": dataset["dataset"].get("metadata_sha256"), "dataset_fingerprint": dataset["dataset"].get("dataset_fingerprint")},
        "candidate_words": candidates, "fold_diagnostics": fold_diagnostics, "words": words,
        "interpretation": "Each fold omits one sampled book from its period's training text, refits that period embedding, and measures changes from the full-sample baseline. The observed ranges describe sensitivity to these 27 books only; they are not confidence intervals or a held-out predictive test. Official train/validation splits are recorded but this starter includes both. Results do not establish author-level generalization or historical meaning change.",
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({"output": str(OUT), "candidate_words": len(candidates), "supported_words": len(words), "folds": len(fold_diagnostics)}, indent=2))
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--candidate-limit", type=int, default=100)
    parser.add_argument("--minimum-anchor-count", type=int, default=10)
    args = parser.parse_args()
    evaluate(args.candidate_limit, args.minimum_anchor_count)


if __name__ == "__main__":
    main()
