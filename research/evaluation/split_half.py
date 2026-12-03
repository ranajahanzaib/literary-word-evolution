#!/usr/bin/env python3
"""Measure embedding sensitivity to deterministic within-book sentence splits."""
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
from gensim.models.word2vec import LineSentence
from scipy.linalg import orthogonal_procrustes
from scipy.stats import spearmanr

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from research.embeddings.backend import validate_gensim_dot_backend
from research.embeddings.periods import aggregate_frequency, period_definitions, period_for_year

MODEL_ROOT = Path(os.environ.get("LEXICON_MODEL_ROOT", ROOT / "data/models/pg19-starter")).resolve()
DATASET_PATH = ROOT / "data/processed/starter.json"
OUT = Path(os.environ.get("LEXICON_EVALUATION_OUT", ROOT / "data/processed/semantic-split-half-stability.json"))
CORPUS_ROOT = ROOT / "data/intermediate/split-half-sentences"
STOPWORDS = set("a an and are as at be been but by for from had has have he her hers him his i in is it its me my of on or our she that the their them there this to was we were what when where which who will with you your said shall would then upon".split())


def partition_sentence_indices(book_id: str, sentence_count: int, repetition: int) -> tuple[set[int], set[int]]:
    """Return deterministic balanced halves without splitting a source sentence."""
    ordered = sorted(
        range(sentence_count),
        key=lambda index: hashlib.sha256(f"lexicon-atlas-split-half-v1:{repetition}:{book_id}:{index}".encode()).digest(),
    )
    return set(ordered[::2]), set(ordered[1::2])


def summarize(values: list[float]) -> dict:
    if not values:
        return {"count": 0, "mean": None, "sample_sd": None, "minimum": None, "maximum": None}
    return {
        "count": len(values), "mean": statistics.fmean(values),
        "sample_sd": statistics.stdev(values) if len(values) > 1 else None,
        "minimum": min(values), "maximum": max(values),
    }


def unit_rows(vectors: np.ndarray) -> np.ndarray:
    norms = np.linalg.norm(vectors, axis=1, keepdims=True)
    return vectors / np.maximum(norms, 1e-12)


def prepare_split_corpora(dataset: dict, periods: list[str], repetitions: int,
                          definitions: list[dict]) -> tuple[dict, list[dict]]:
    from scripts.build_starter import clean_source_text, sentences, tokenize

    output_paths: dict[tuple[int, str, str], Path] = {}
    for repetition in range(repetitions):
        for half in ("a", "b"):
            for period in periods:
                path = CORPUS_ROOT / f"split-{repetition:02d}" / half / f"{period}.txt"
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("", encoding="utf-8")
                output_paths[(repetition, half, period)] = path

    diagnostics = [{
        "split": repetition,
        "books": {"a": 0, "b": 0},
        "sentences": {"a": 0, "b": 0},
        "tokens": {"a": 0, "b": 0},
        "period_support": {period: {
            "books": {"a": 0, "b": 0},
            "sentences": {"a": 0, "b": 0},
            "tokens": {"a": 0, "b": 0},
        } for period in periods},
    } for repetition in range(repetitions)]
    for book in dataset["dataset"]["books"]:
        period = period_for_year(book["year"], definitions)
        if period not in periods:
            continue
        source = ROOT / "data/raw/pg19" / book["split"] / f"{book['id']}.txt"
        text = clean_source_text(source.read_text(encoding="utf-8", errors="replace"))
        tokenized = [tokenize(sentence) for sentence in sentences(text)]
        tokenized = [sentence for sentence in tokenized if sentence]
        for repetition in range(repetitions):
            side_a, side_b = partition_sentence_indices(book["id"], len(tokenized), repetition)
            for half, indices in (("a", side_a), ("b", side_b)):
                chosen = [tokenized[index] for index in sorted(indices)]
                with output_paths[(repetition, half, period)].open("a", encoding="utf-8") as output:
                    output.writelines(" ".join(sentence) + "\n" for sentence in chosen)
                diagnostics[repetition]["books"][half] += 1
                diagnostics[repetition]["sentences"][half] += len(chosen)
                token_count = sum(map(len, chosen))
                diagnostics[repetition]["tokens"][half] += token_count
                diagnostics[repetition]["period_support"][period]["books"][half] += 1
                diagnostics[repetition]["period_support"][period]["sentences"][half] += len(chosen)
                diagnostics[repetition]["period_support"][period]["tokens"][half] += token_count
    return {key: path for key, path in output_paths.items()}, diagnostics


def train_model(corpus_path: Path, config: dict, seed: int) -> Word2Vec:
    return Word2Vec(
        sentences=LineSentence(str(corpus_path)), vector_size=int(config["dimensions"]),
        window=int(config["window"]), min_count=int(config["min_count"]), sg=1,
        negative=int(config["negative_samples"]), sample=float(config["subsampling"]),
        workers=int(config["workers"]), seed=seed, epochs=int(config["epochs"]),
        shrink_windows=False,
    )


def align_half(models: dict[str, Word2Vec], periods: list[str], minimum_anchor_count: int, maximum_anchors: int) -> dict:
    shared = set.intersection(*(set(models[period].wv.key_to_index) for period in periods))
    anchors = [word for word in shared if word.isalpha() and word not in STOPWORDS and all(
        models[period].wv.get_vecattr(word, "count") >= minimum_anchor_count for period in periods
    )]
    anchors.sort(key=lambda word: min(models[period].wv.get_vecattr(word, "count") for period in periods), reverse=True)
    anchors = anchors[:maximum_anchors]
    dimensions = int(models[periods[0]].vector_size)
    if len(anchors) <= dimensions:
        return {"anchors": anchors, "rotations": {}, "residuals": {}, "insufficient_anchor_count": len(anchors)}

    reference = periods[-1]
    reference_vectors = unit_rows(np.stack([models[reference].wv.get_vector(word) for word in anchors]))
    rotations = {}
    residuals = {}
    for period in periods:
        source = unit_rows(np.stack([models[period].wv.get_vector(word) for word in anchors]))
        rotation, _ = orthogonal_procrustes(source, reference_vectors)
        rotations[period] = rotation
        residuals[period] = float(np.sqrt(np.mean(np.sum((source @ rotation - reference_vectors) ** 2, axis=1))))
    return {"anchors": anchors, "rotations": rotations, "residuals": residuals}


def aligned_target_vectors(target: str, models: dict[str, Word2Vec], alignment: dict, periods: list[str]) -> dict[str, np.ndarray] | None:
    anchors = [word for word in alignment["anchors"] if word != target]
    dimensions = int(models[periods[0]].vector_size)
    if len(anchors) < dimensions:
        return None
    reference = periods[-1]
    reference_vectors = unit_rows(np.stack([models[reference].wv.get_vector(word) for word in anchors]))
    result = {}
    for period in periods:
        source = unit_rows(np.stack([models[period].wv.get_vector(word) for word in anchors]))
        rotation, _ = orthogonal_procrustes(source, reference_vectors)
        vector = models[period].wv.get_vector(target).reshape(1, -1) @ rotation
        result[period] = unit_rows(vector)[0]
    return result


def neighbors(model: Word2Vec, target: str, limit: int) -> set[str]:
    return {word for word, _ in model.wv.most_similar(target, topn=limit + 20)
            if word != target and word.isalpha() and word not in STOPWORDS}


def evaluate(repetitions: int = 5, minimum_anchor_count: int = 5, maximum_anchors: int = 10_000,
             candidate_limit: int = 100, neighbor_count: int = 12) -> dict:
    if repetitions < 2:
        raise ValueError("at least two split repetitions are required to summarize variability")
    if not DATASET_PATH.exists():
        raise FileNotFoundError("Build the PG-19 starter first with `make data-sample`.")
    backend_check = validate_gensim_dot_backend()
    dataset = json.loads(DATASET_PATH.read_text(encoding="utf-8"))
    training_path = MODEL_ROOT / "training-manifest.json"
    training = json.loads(training_path.read_text(encoding="utf-8"))
    if training.get("dataset_fingerprint") != dataset["dataset"].get("dataset_fingerprint"):
        raise ValueError("embedding models and starter artifact use different PG-19 dataset fingerprints")
    config = training["configuration"]
    model_name = "word2vec-skipgram"
    periods = sorted({run["period"] for run in training["runs"] if run["model"] == model_name})
    definitions = period_definitions(training)
    corpus_paths, split_diagnostics = prepare_split_corpora(dataset, periods, repetitions, definitions)

    fitted: dict[int, dict[str, dict[str, Word2Vec]]] = {}
    alignment_diagnostics = []
    for repetition in range(repetitions):
        fitted[repetition] = {}
        for half in ("a", "b"):
            models = {period: train_model(corpus_paths[(repetition, half, period)], config, int(config["seed"])) for period in periods}
            alignment = align_half(models, periods, minimum_anchor_count, maximum_anchors)
            if "insufficient_anchor_count" in alignment:
                alignment_diagnostics.append({"split": repetition, "half": half, "anchor_count": alignment["insufficient_anchor_count"], "status": "insufficient-anchors"})
                fitted[repetition][half] = {"models": models, "alignment": alignment}
                continue
            alignment_diagnostics.append({"split": repetition, "half": half, "anchor_count": len(alignment["anchors"]), "alignment_rmse_by_period": alignment["residuals"], "status": "aligned"})
            fitted[repetition][half] = {"models": models, "alignment": alignment}

    eligible = []
    for word, record in dataset["analyses"].items():
        if not word.isalpha() or word in STOPWORDS:
            continue
        counts = {period: aggregate_frequency(record, period, definitions)["count"] for period in periods}
        if not all(counts[period] >= int(config["min_count"]) for period in periods):
            continue
        if all(
            "insufficient_anchor_count" not in fitted[repetition][half]["alignment"]
            and all(word in fitted[repetition][half]["models"][period].wv for period in periods)
            and all(fitted[repetition][half]["models"][period].wv.get_vecattr(word, "count") >= int(config["min_count"]) for period in periods)
            for repetition in range(repetitions) for half in ("a", "b")
        ):
            support = min(counts.values())
            eligible.append((support, word))
    eligible.sort(reverse=True)
    candidates = [word for _, word in eligible[:candidate_limit]]

    transitions = {(left, right): {"half_a": [], "half_b": [], "absolute_difference": [], "spearman_rho_by_split": []}
                   for left, right in zip(periods, periods[1:])}
    neighbor_agreement = []
    evaluated_by_split = []
    for repetition in range(repetitions):
        split_scores = {pair: {"a": [], "b": []} for pair in transitions}
        split_neighbor_scores = []
        for target in candidates:
            vectors_by_half = {}
            neighbors_by_half = {}
            for half in ("a", "b"):
                model_set = fitted[repetition][half]
                vectors = aligned_target_vectors(target, model_set["models"], model_set["alignment"], periods)
                if vectors is None:
                    continue
                vectors_by_half[half] = vectors
                neighbors_by_half[half] = {period: neighbors(model_set["models"][period], target, neighbor_count) for period in periods}
            if len(vectors_by_half) != 2:
                continue
            for left, right in transitions:
                distance_a = float(1 - np.clip(np.dot(vectors_by_half["a"][left], vectors_by_half["a"][right]), -1, 1))
                distance_b = float(1 - np.clip(np.dot(vectors_by_half["b"][left], vectors_by_half["b"][right]), -1, 1))
                split_scores[(left, right)]["a"].append(distance_a)
                split_scores[(left, right)]["b"].append(distance_b)
                transitions[(left, right)]["half_a"].append(distance_a)
                transitions[(left, right)]["half_b"].append(distance_b)
                transitions[(left, right)]["absolute_difference"].append(abs(distance_a - distance_b))
            for period in periods:
                set_a, set_b = neighbors_by_half["a"][period], neighbors_by_half["b"][period]
                union = set_a | set_b
                if union:
                    score = len(set_a & set_b) / len(union)
                    split_neighbor_scores.append(score)
                    neighbor_agreement.append(score)
        for pair, values in split_scores.items():
            if len(values["a"]) >= 2:
                rho = float(spearmanr(values["a"], values["b"]).statistic)
                if np.isfinite(rho):
                    transitions[pair]["spearman_rho_by_split"].append(rho)
        evaluated_by_split.append({"split": repetition, "evaluated_targets": min((len(v["a"]) for v in split_scores.values()), default=0), "mean_neighbor_jaccard": statistics.fmean(split_neighbor_scores) if split_neighbor_scores else None})

    transition_results = []
    for (left, right), values in transitions.items():
        transition_results.append({
            "from": left, "to": right,
            "half_a_displacement": summarize(values["half_a"]),
            "half_b_displacement": summarize(values["half_b"]),
            "absolute_difference": summarize(values["absolute_difference"]),
            "cross_half_spearman_rho": summarize(values["spearman_rho_by_split"]),
        })
    return {
        "dataset": dataset["dataset"]["name"], "profile": dataset["dataset"]["profile"],
        "metadata_sha256": dataset["dataset"].get("metadata_sha256"),
        "dataset_fingerprint": dataset["dataset"].get("dataset_fingerprint"),
        "model": model_name, "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "configuration": {
            "split_repetitions": repetitions, "training": config, "training_seed_held_fixed": int(config["seed"]),
            "minimum_anchor_count_each_period": minimum_anchor_count, "maximum_anchors": maximum_anchors,
            "candidate_limit": candidate_limit, "minimum_count_each_half_period": int(config["min_count"]),
            "neighbors_per_period": neighbor_count, "reference_period": periods[-1],
            "split_method": "Within each book, sentence indices are ranked by SHA-256 of lexicon-atlas-split-half-v1:{repetition}:{book_id}:{sentence_index}; alternating ranks go to halves A and B. Every repetition preserves every book in both halves.",
            "book_and_token_support": split_diagnostics,
        },
        "numerical_backend_check": backend_check,
        "candidate_words": candidates,
        "alignment_diagnostics": alignment_diagnostics,
        "split_diagnostics": evaluated_by_split,
        "neighbor_jaccard_across_halves": summarize(neighbor_agreement),
        "transitions": transition_results,
        "interpretation": "The paired halves contain disjoint sentences but retain every source book in each half. The fixed training seed isolates sensitivity to sentence partitioning under this selected book mix. This is not held-out-book or held-out-author generalization, corpus-selection uncertainty, a confidence interval, or a significance test. The 27-book starter remains too sparse for semantic-change inference.",
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repetitions", type=int, default=5)
    parser.add_argument("--minimum-anchor-count", type=int, default=5)
    parser.add_argument("--maximum-anchors", type=int, default=10_000)
    parser.add_argument("--candidate-limit", type=int, default=100)
    parser.add_argument("--neighbors", type=int, default=12)
    args = parser.parse_args()
    if min(args.repetitions, args.minimum_anchor_count, args.maximum_anchors, args.candidate_limit, args.neighbors) < 1:
        parser.error("configuration values must be positive")
    try:
        result = evaluate(args.repetitions, args.minimum_anchor_count, args.maximum_anchors, args.candidate_limit, args.neighbors)
    except (FileNotFoundError, ValueError, RuntimeError) as error:
        parser.error(str(error))
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({"output": str(OUT), "repetitions": args.repetitions, "eligible_words": len(result["candidate_words"]), "transition_count": len(result["transitions"])}, indent=2))


if __name__ == "__main__":
    main()
