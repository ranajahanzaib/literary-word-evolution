#!/usr/bin/env python3
"""Train period-specific Word2Vec SGNS, CBOW, and FastText models from local PG-19 texts."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from gensim.models import FastText, Word2Vec
from gensim.models.word2vec import LineSentence

from scripts.build_starter import clean_source_text, sentences, tokenize
from research.embeddings.backend import validate_gensim_dot_backend

DATASET = Path(os.environ.get("LEXICON_TRAINING_DATASET", ROOT / "data/processed/starter.json")).resolve()
OUT = Path(os.environ.get("LEXICON_MODEL_ROOT", ROOT / "data/models/pg19-starter")).resolve()
CORPUS_DIR = Path(os.environ.get("LEXICON_EMBEDDING_CORPUS_DIR", ROOT / "data/intermediate/embedding-sentences")).resolve()


def adaptive_periods(dataset: dict, minimum_books: int, minimum_tokens: int) -> list[dict]:
    """Group adjacent century slices until each model period has adequate support."""
    centuries: dict[int, dict] = {}
    for book in dataset["dataset"]["books"]:
        start = book["year"] // 100 * 100
        item = centuries.setdefault(start, {"books": [], "tokens": 0})
        item["books"].append(book)
        item["tokens"] += int(book["tokens"])
    groups: list[dict] = []
    pending: list[tuple[int, dict]] = []
    for start, item in sorted(centuries.items()):
        pending.append((start, item))
        if sum(len(value["books"]) for _, value in pending) >= minimum_books and sum(value["tokens"] for _, value in pending) >= minimum_tokens:
            groups.append(_period_group(pending))
            pending = []
    if pending:
        if groups:
            previous = groups.pop()
            previous_starts = previous["source_centuries"]
            prior = [(start, centuries[start]) for start in previous_starts]
            groups.append(_period_group(prior + pending))
        else:
            groups.append(_period_group(pending))
    return groups


def _period_group(items: list[tuple[int, dict]]) -> dict:
    first, last = items[0][0], items[-1][0]
    return {"period": f"{first}-{last + 99}", "source_centuries": [start for start, _ in items],
            "books": [book for _, item in items for book in item["books"]],
            "book_count": sum(len(item["books"]) for _, item in items),
            "tokens": sum(item["tokens"] for _, item in items)}


def write_period_corpora(dataset: dict, strategy: str = "adaptive", minimum_books: int = 3,
                         minimum_tokens: int = 150_000) -> tuple[dict[str, dict], list[dict]]:
    CORPUS_DIR.mkdir(parents=True, exist_ok=True)
    periods: dict[str, dict] = {}
    if strategy == "adaptive":
        groups = adaptive_periods(dataset, minimum_books, minimum_tokens)
    else:
        groups = [{"period": f"{start}-{start + 99}", "source_centuries": [start], "books": item["books"],
                   "book_count": len(item["books"]), "tokens": item["tokens"]}
                  for start, item in sorted(_century_groups(dataset).items())]
    book_period = {book["id"]: group["period"] for group in groups for book in group["books"]}
    for book in dataset["dataset"]["books"]:
        period = book_period[book["id"]]
        source = ROOT / "data/raw/pg19" / book["split"] / f"{book['id']}.txt"
        source_bytes = source.read_bytes()
        if dataset["dataset"]["profile"] == "full-corpus":
            digest = hashlib.sha256(source_bytes).hexdigest()
            if digest != book.get("sha256"):
                raise ValueError(f"full-corpus source checksum differs from its statistics artifact: {book['id']}")
        text = clean_source_text(source_bytes.decode("utf-8", errors="replace"))
        corpus_path = CORPUS_DIR / f"{period}.txt"
        with corpus_path.open("a", encoding="utf-8") as output:
            for sentence in sentences(text):
                words = tokenize(sentence)
                if words:
                    output.write(" ".join(words) + "\n")
        item = periods.setdefault(period, {"books": 0, "tokens": 0, "corpus": str(corpus_path)})
        item["books"] += 1
        item["tokens"] += book["tokens"]
    return periods, groups


def _century_groups(dataset: dict) -> dict[int, dict]:
    result: dict[int, dict] = {}
    for book in dataset["dataset"]["books"]:
        start = book["year"] // 100 * 100
        item = result.setdefault(start, {"books": [], "tokens": 0})
        item["books"].append(book)
        item["tokens"] += int(book["tokens"])
    return result


def write_manifest(path: Path, manifest: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".part")
    temporary.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


def train(config: argparse.Namespace) -> dict:
    if not DATASET.exists():
        raise FileNotFoundError("Build the configured real-data PG-19 training profile first.")
    backend = validate_gensim_dot_backend()
    # Remove previous derived sentence files so re-runs never append duplicate books.
    CORPUS_DIR.mkdir(parents=True, exist_ok=True)
    for path in CORPUS_DIR.glob("*.txt"):
        path.unlink()
    dataset = json.loads(DATASET.read_text(encoding="utf-8"))
    if dataset["dataset"]["profile"] == "full-corpus" and dataset["dataset"].get("complete") is not True:
        raise ValueError("full-corpus embedding training requires a profile derived from complete full statistics")
    periods, period_groups = write_period_corpora(dataset, config.period_strategy,
                                                   config.minimum_period_books, config.minimum_period_tokens)
    configuration = {
        "dimensions": config.dimensions, "window": config.window, "min_count": config.min_count,
        "negative_samples": config.negative, "subsampling": config.sample,
        "epochs": config.epochs, "workers": config.workers, "seed": config.seed,
        "fasttext_bucket": config.bucket, "period_strategy": config.period_strategy,
        "minimum_period_books": config.minimum_period_books,
        "minimum_period_tokens": config.minimum_period_tokens,
        "max_vocab_size": config.max_vocab_size,
    }
    manifest_path = OUT / "training-manifest.json"
    periods_manifest = [{"period": group["period"], "source_centuries": group["source_centuries"],
                         "books": group["book_count"], "tokens": group["tokens"]} for group in period_groups]
    runs: list[dict] = []
    if config.resume and manifest_path.is_file():
        previous = json.loads(manifest_path.read_text(encoding="utf-8"))
        if previous.get("dataset_fingerprint") != dataset["dataset"]["dataset_fingerprint"]:
            raise ValueError("cannot resume: the existing training manifest uses a different dataset fingerprint")
        if previous.get("configuration") != configuration or previous.get("embedding_periods") != periods_manifest:
            raise ValueError("cannot resume: model settings or period definitions differ from the existing training manifest")
        if previous.get("numerical_backend_check") != backend:
            raise ValueError("cannot resume: numerical backend differs from the existing training manifest")
        runs = previous.get("runs", [])
        if not isinstance(runs, list):
            raise ValueError("cannot resume: training manifest has an invalid runs list")
        valid_pairs = {(name, period) for period in periods for name in
                       ("word2vec-skipgram", "word2vec-cbow", "fasttext-skipgram")}
        retained = []
        for run in runs:
            if not isinstance(run, dict) or (run.get("model"), run.get("period")) not in valid_pairs:
                continue
            artifact = Path(run.get("artifact", ""))
            if not artifact.is_absolute():
                artifact = ROOT / artifact
            if run.get("status", "complete") == "complete" and artifact.is_file():
                retained.append(run)
        runs = retained
    completed = {(run.get("model"), run.get("period")): run for run in runs
                 if isinstance(run, dict) and run.get("status", "complete") == "complete"}
    expected_runs = len(periods) * 3
    manifest = {
        "dataset": dataset["dataset"]["name"], "profile": dataset["dataset"]["profile"],
        "metadata_sha256": dataset["dataset"]["metadata_sha256"],
        "dataset_fingerprint": dataset["dataset"]["dataset_fingerprint"],
        "frequency_period_width_years": dataset["dataset"].get("frequency_period_width_years", 100),
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "training_status": "incomplete", "expected_runs": expected_runs,
        "configuration": configuration, "embedding_periods": periods_manifest,
        "numerical_backend_check": backend,
        "reproducibility": "Gensim documents deterministic runs with workers=1; environment and native-library differences can still affect results.",
        "runs": runs,
    }
    OUT.mkdir(parents=True, exist_ok=True)
    write_manifest(manifest_path, manifest)
    for period, coverage in sorted(periods.items()):
        corpus_path = Path(coverage["corpus"])
        models = [
            ("word2vec-skipgram", lambda: Word2Vec(
                sentences=LineSentence(str(corpus_path)), vector_size=config.dimensions,
                window=config.window, min_count=config.min_count, sg=1, negative=config.negative,
                sample=config.sample, workers=config.workers, seed=config.seed, epochs=config.epochs,
                max_vocab_size=config.max_vocab_size, shrink_windows=False,
            )),
            ("word2vec-cbow", lambda: Word2Vec(
                sentences=LineSentence(str(corpus_path)), vector_size=config.dimensions,
                window=config.window, min_count=config.min_count, sg=0, negative=config.negative,
                sample=config.sample, workers=config.workers, seed=config.seed, epochs=config.epochs,
                max_vocab_size=config.max_vocab_size, shrink_windows=False,
            )),
            ("fasttext-skipgram", lambda: FastText(
                sentences=LineSentence(str(corpus_path)), vector_size=config.dimensions,
                window=config.window, min_count=config.min_count, sg=1, negative=config.negative,
                sample=config.sample, workers=config.workers, seed=config.seed, epochs=config.epochs,
                bucket=config.bucket, min_n=3, max_n=6, shrink_windows=False,
                max_vocab_size=config.max_vocab_size,
            )),
        ]
        for name, factory in models:
            existing = completed.get((name, period))
            destination = OUT / name / f"{period}.model"
            existing_artifact = Path(existing.get("artifact", "")) if existing else Path()
            if existing and not existing_artifact.is_absolute():
                existing_artifact = ROOT / existing_artifact
            if existing and existing_artifact.resolve() == destination.resolve() and destination.is_file():
                print(f"resume: keeping {name} {period}", flush=True)
                continue
            started = time.monotonic()
            model = factory()
            destination.parent.mkdir(parents=True, exist_ok=True)
            model.save(str(destination))
            runs.append({
                "model": name, "period": period, "books": coverage["books"],
                "tokens": coverage["tokens"], "vocabulary_size": len(model.wv),
                "training_seconds": round(time.monotonic() - started, 3),
                "artifact": str(destination.relative_to(ROOT)),
            })
            manifest["runs"] = runs
            manifest["completed_runs"] = len(completed) + sum(
                1 for run in runs if (run.get("model"), run.get("period")) not in completed
            )
            write_manifest(manifest_path, manifest)
            completed[(name, period)] = runs[-1]
            print(f"trained {name} {period}: {len(model.wv):,} terms in {runs[-1]['training_seconds']} s", flush=True)
            del model
    manifest["runs"] = runs
    manifest["completed_runs"] = len(completed)
    manifest["training_status"] = "complete" if len(completed) == expected_runs else "incomplete"
    write_manifest(manifest_path, manifest)
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dimensions", type=int, default=100)
    parser.add_argument("--window", type=int, default=5)
    parser.add_argument("--min-count", type=int, default=5)
    parser.add_argument("--negative", type=int, default=5)
    parser.add_argument("--sample", type=float, default=1e-3)
    parser.add_argument("--epochs", type=int, default=5)
    parser.add_argument("--workers", type=int, default=1)
    parser.add_argument("--seed", type=int, default=17)
    parser.add_argument("--bucket", type=int, default=200_000, help="FastText character n-gram bucket count")
    parser.add_argument("--period-strategy", choices=("adaptive", "century"), default="century",
                        help="adaptive merges adjacent century slices until both support thresholds are met")
    parser.add_argument("--minimum-period-books", type=int, default=3)
    parser.add_argument("--minimum-period-tokens", type=int, default=150_000)
    parser.add_argument("--max-vocab-size", type=int,
                        help="optional Gensim vocabulary-build memory cap; limits temporary vocabulary growth")
    parser.add_argument("--resume", action="store_true",
                        help="reuse completed model/period pairs when dataset, settings, and period definitions match")
    config = parser.parse_args()
    if min(config.dimensions, config.window, config.min_count, config.negative, config.epochs, config.workers,
           config.bucket, config.minimum_period_books, config.minimum_period_tokens) < 1:
        parser.error("integer model settings must be positive")
    if config.max_vocab_size is not None and config.max_vocab_size < 1:
        parser.error("--max-vocab-size must be positive")
    if not 0 <= config.sample < 1:
        parser.error("--sample must be between 0 and 1")
    print(json.dumps(train(config)["configuration"], indent=2))


if __name__ == "__main__":
    main()
