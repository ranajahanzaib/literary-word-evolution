#!/usr/bin/env python3
"""Build reproducible sentence and token-window associations for selected PG-19 words."""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import math
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

import polars as pl

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from build_starter import (
    TOKEN_COUNT_PIPELINE,
    tokenize,
)
from source_text import source_sentences

DEFAULT_RAW = ROOT / "data/raw/pg19"
DEFAULT_MANIFEST = ROOT / "data/manifests/pg19-full-ingestion.json"
PIPELINE_VERSION = "pg19-targeted-sentence-collocations-v1"
STOPWORDS = set("a an and are as at be been but by for from had has have he her hers him his i in is it its me my of on or our she that the their them there they this to was we were what when where which who will with you your shall would could should".split())


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def signed_log_likelihood(a: int, target_sentences: int, context_sentences: int,
                          sentence_count: int) -> float:
    b = target_sentences - a
    c = context_sentences - a
    d = sentence_count - a - b - c
    columns = (context_sentences, sentence_count - context_sentences)
    observed = (a, b, c, d)
    row_totals = (target_sentences, sentence_count - target_sentences)
    value = 0.0
    for row in range(2):
        for column in range(2):
            count = observed[row * 2 + column]
            expected = row_totals[row] * columns[column] / sentence_count if sentence_count else 0
            if count and expected:
                value += 2 * count * math.log(count / expected)
    expected_a = target_sentences * context_sentences / sentence_count if sentence_count else 0
    return math.copysign(value, a - expected_a) if value else 0.0


def association_metrics(cooccurrence: int, target_sentences: int,
                        context_sentences: int, sentence_count: int) -> tuple[float, float, float, float]:
    if min(cooccurrence, target_sentences, context_sentences, sentence_count) <= 0:
        return 0.0, 0.0, 0.0, 0.0
    pmi = math.log2(cooccurrence * sentence_count / (target_sentences * context_sentences))
    probability = cooccurrence / sentence_count
    npmi = 1.0 if probability >= 1 else pmi / -math.log2(probability)
    ppmi = max(0.0, pmi)
    return pmi, ppmi, npmi, signed_log_likelihood(
        cooccurrence, target_sentences, context_sentences, sentence_count
    )


def scan_book(book: dict, targets: list[str], window: int, stopwords: set[str]) -> dict:
    source_text = book["path"].read_bytes().decode("utf-8")
    state = {"sentence_count": 0, "context_sentences": Counter(),
             "target_sentences": Counter(), "cooccurrences": {target: Counter() for target in targets},
             "left_pairs": {target: Counter() for target in targets},
             "right_pairs": {target: Counter() for target in targets},
             "book_pairs": {target: set() for target in targets},
             "evidence": {target: defaultdict(lambda: defaultdict(list)) for target in targets}}
    for sentence, start_byte, end_byte in source_sentences(source_text):
        tokens = tokenize(sentence)
        if not tokens:
            continue
        state["sentence_count"] += 1
        for word in set(tokens):
            if word not in stopwords:
                state["context_sentences"][word] += 1
        positions_by_target = defaultdict(list)
        for index, token in enumerate(tokens):
            if token in targets:
                positions_by_target[token].append(index)
        for target, positions in positions_by_target.items():
            state["target_sentences"][target] += 1
            sentence_contexts = set()
            directional_pairs = Counter()
            for position in positions:
                left = max(0, position - window)
                right = min(len(tokens), position + window + 1)
                for neighbor in range(left, position):
                    word = tokens[neighbor]
                    if word != target and word not in stopwords:
                        directional_pairs[(word, "left")] += 1
                        sentence_contexts.add(word)
                for neighbor in range(position + 1, right):
                    word = tokens[neighbor]
                    if word != target and word not in stopwords:
                        directional_pairs[(word, "right")] += 1
                        sentence_contexts.add(word)
            state["cooccurrences"][target].update(sentence_contexts)
            for (word, side), count in directional_pairs.items():
                state[f"{side}_pairs"][target][word] += count
                state["book_pairs"][target].add((word, side))
                evidence = state["evidence"][target][word][side]
                if len(evidence) < 2:
                    example = " ".join(sentence.split())
                    if len(example) > 320:
                        example = example[:317] + "…"
                    evidence.append({
                        "passage_id": f"pg19:{book['id']}:{start_byte}-{end_byte}",
                        "book_id": book["id"], "title": book.get("title", ""),
                        "year": book["reported_year"], "split": book["split"],
                        "source_url": book.get("source_url"), "text": example,
                        "original_start_byte": start_byte, "original_end_byte": end_byte,
                    })
    state["context_sentences"] = dict(state["context_sentences"])
    state["target_sentences"] = dict(state["target_sentences"])
    for key in ("cooccurrences", "left_pairs", "right_pairs"):
        state[key] = {target: dict(counts) for target, counts in state[key].items()}
    state["book_pairs"] = {target: [list(pair) for pair in sorted(pairs)]
                            for target, pairs in state["book_pairs"].items()}
    state["evidence"] = {target: {word: dict(sides) for word, sides in contexts.items()}
                         for target, contexts in state["evidence"].items()}
    return state


def merge_book(state: dict, cached: dict, targets: list[str]) -> None:
    state["sentence_count"] += cached["sentence_count"]
    state["context_sentences"].update(cached["context_sentences"])
    state["target_sentences"].update(cached["target_sentences"])
    for target in targets:
        state["cooccurrences"][target].update(cached["cooccurrences"][target])
        state["left_pairs"][target].update(cached["left_pairs"][target])
        state["right_pairs"][target].update(cached["right_pairs"][target])
        for word, side in cached["book_pairs"][target]:
            state["book_support"][target][(word, side)] += 1
        for word, sides in cached["evidence"][target].items():
            for side, passages in sides.items():
                evidence = state["evidence"][target][(word, side)]
                evidence.extend(passages[:max(0, 2 - len(evidence))])


def load_book_checkpoint(path: Path, source_sha256: str, config_fingerprint: str) -> dict | None:
    try:
        with gzip.open(path, "rt", encoding="utf-8") as checkpoint:
            value = json.load(checkpoint)
        if value.get("source_sha256") == source_sha256 and value.get("config_fingerprint") == config_fingerprint:
            return value["statistics"]
    except (OSError, EOFError, json.JSONDecodeError, KeyError, TypeError):
        pass
    return None


def save_book_checkpoint(path: Path, statistics: dict, source_sha256: str,
                         config_fingerprint: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".part")
    payload = {"source_sha256": source_sha256, "config_fingerprint": config_fingerprint,
               "statistics": statistics}
    with temporary.open("wb") as raw, gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0) as zipped:
        zipped.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    temporary.replace(path)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", action="append", required=True,
                        help="one lexical token per option; repeat to analyze multiple words")
    parser.add_argument("--raw-dir", type=Path, default=DEFAULT_RAW)
    parser.add_argument("--ingestion-manifest", type=Path, default=DEFAULT_MANIFEST)
    parser.add_argument("--output-root", type=Path, default=ROOT / "data/processed/collocations")
    parser.add_argument("--checkpoint-root", type=Path, default=ROOT / "data/intermediate/collocations")
    parser.add_argument("--window", type=int, default=5, help="token positions on either side, 1–25")
    parser.add_argument("--min-sentence-count", type=int, default=2)
    parser.add_argument("--limit", type=int, default=100, help="maximum associations per target and period")
    parser.add_argument("--allow-incomplete", action="store_true",
                        help="create a labeled partial-corpus artifact")
    parser.add_argument("--exclude-exact-duplicates", action="store_true",
                        help="keep one deterministic representative per byte-identical source group")
    parser.add_argument("--include-stopwords", action="store_true")
    args = parser.parse_args()
    if not 1 <= args.window <= 25:
        parser.error("--window must be between 1 and 25")
    if args.min_sentence_count < 1 or args.limit < 1:
        parser.error("minimum sentence count and result limit must be positive")
    if len(args.target) > 50:
        parser.error("analyze at most 50 targets per run")
    targets = []
    for supplied in args.target:
        tokens = tokenize(supplied)
        if len(tokens) != 1:
            parser.error(f"target must normalize to one token: {supplied!r}")
        if tokens[0] not in targets:
            targets.append(tokens[0])
    if not args.ingestion_manifest.is_file():
        print(f"ingestion manifest not found: {args.ingestion_manifest}", file=sys.stderr)
        return 2
    ingestion = json.loads(args.ingestion_manifest.read_text(encoding="utf-8"))
    ingestion_summary = ingestion.get("summary", {})
    ingestion_complete = ingestion_summary.get("complete") is True
    if not ingestion_complete and not args.allow_incomplete:
        print("collocation analysis requires a complete ingestion manifest; use --allow-incomplete for partial data",
              file=sys.stderr)
        return 2
    records = ingestion.get("records")
    metadata_sha256 = ingestion.get("metadata", {}).get("sha256")
    if not isinstance(records, dict) or not isinstance(metadata_sha256, str):
        print("ingestion manifest is missing records or the metadata checksum", file=sys.stderr)
        return 2

    eligible = []
    excluded = []
    for book_id, record in records.items():
        if not isinstance(record, dict) or record.get("status") != "downloaded":
            excluded.append({"id": book_id, "reason": "source object was not downloaded"})
            continue
        year = record.get("reported_year")
        split = record.get("split")
        if not isinstance(year, int) or not 1400 <= year <= 1919:
            excluded.append({"id": book_id, "reason": "source-reported year missing or outside 1400–1919"})
            continue
        if split not in {"train", "validation", "test"}:
            excluded.append({"id": book_id, "reason": "invalid official split"})
            continue
        path = args.raw_dir / split / f"{book_id}.txt"
        try:
            valid_source = path.is_file() and sha256_file(path) == record.get("sha256")
        except OSError:
            valid_source = False
        if not valid_source:
            print(f"source checksum mismatch or missing file: {book_id}", file=sys.stderr)
            return 2
        eligible.append({**record, "id": book_id, "path": path,
                         "period": f"{year // 100 * 100}s"})
    if not eligible:
        print("no checksum-verified, date-eligible books are available", file=sys.stderr)
        return 2

    hashes: dict[str, list[dict]] = defaultdict(list)
    for book in eligible:
        hashes[book["sha256"]].append(book)
    exact_duplicate_groups = []
    for digest, group in sorted(hashes.items()):
        if len(group) < 2:
            continue
        group.sort(key=lambda item: (item["reported_year"], int(item["id"])))
        exact_duplicate_groups.append({"sha256": digest, "book_ids": [book["id"] for book in group]})
        if args.exclude_exact_duplicates:
            excluded.extend({"id": book["id"], "reason": "exact byte-identical source duplicate",
                             "duplicate_of": group[0]["id"]} for book in group[1:])
    if args.exclude_exact_duplicates:
        excluded_ids = {item["id"] for item in excluded}
        eligible = [book for book in eligible if book["id"] not in excluded_ids]

    source_payload = [{"id": row["id"], "year": row["reported_year"], "split": row["split"],
                       "sha256": row["sha256"]} for row in sorted(eligible, key=lambda item: int(item["id"]))]
    config = {"pipeline": PIPELINE_VERSION, "tokenizer": TOKEN_COUNT_PIPELINE,
              "targets": targets, "window": args.window,
              "min_sentence_count": args.min_sentence_count, "include_stopwords": args.include_stopwords,
              "exclude_exact_duplicates": args.exclude_exact_duplicates,
              "metadata_sha256": metadata_sha256, "sources": source_payload}
    fingerprint = hashlib.sha256(json.dumps(config, ensure_ascii=False, sort_keys=True,
                                           separators=(",", ":")).encode()).hexdigest()
    profile = "full-corpus" if ingestion_complete else "partial-corpus"
    scan_config = {"pipeline": PIPELINE_VERSION, "tokenizer": TOKEN_COUNT_PIPELINE,
                   "targets": targets, "window": args.window,
                   "include_stopwords": args.include_stopwords,
                   "exclude_exact_duplicates": args.exclude_exact_duplicates,
                   "metadata_sha256": metadata_sha256}
    scan_fingerprint = hashlib.sha256(json.dumps(
        scan_config, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode()).hexdigest()
    output = args.output_root / f"{profile}-{fingerprint}"
    temporary_output = output.with_name(output.name + ".part")
    if output.exists():
        try:
            existing = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
            expected = [output / entry["directory"] / "collocations.json" for entry in existing["targets"]]
            expected.extend(output / entry["directory"] / "collocations.parquet" for entry in existing["targets"])
        except (OSError, KeyError, TypeError, json.JSONDecodeError) as error:
            raise ValueError(f"existing collocation artifact is incomplete: {output}: {error}") from error
        if existing.get("dataset_fingerprint") != fingerprint or not all(path.is_file() for path in expected):
            raise ValueError(f"refusing to reuse an incomplete or mismatched collocation artifact: {output}")
        print(json.dumps({"output": str(output), "dataset_fingerprint": fingerprint,
                          "profile": profile, "reused": True,
                          **existing.get("summary", {})}, indent=2))
        return 0
    if temporary_output.exists():
        import shutil
        shutil.rmtree(temporary_output)
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary_output.mkdir(parents=True)

    stopwords = set() if args.include_stopwords else STOPWORDS
    period_state = {}
    for period in sorted({row["period"] for row in eligible}):
        period_state[period] = {
            "sentence_count": 0,
            "context_sentences": Counter(),
            "target_sentences": Counter(),
            "cooccurrences": {target: Counter() for target in targets},
            "left_pairs": {target: Counter() for target in targets},
            "right_pairs": {target: Counter() for target in targets},
            "book_support": {target: Counter() for target in targets},
            "evidence": {target: defaultdict(list) for target in targets},
        }

    for book_index, book in enumerate(sorted(eligible, key=lambda item: (item["reported_year"], int(item["id"]))), 1):
        state = period_state[book["period"]]
        checkpoint_path = args.checkpoint_root / scan_fingerprint / f"{book['id']}.json.gz"
        cached = load_book_checkpoint(checkpoint_path, book["sha256"], scan_fingerprint)
        if cached is None:
            try:
                cached = scan_book(book, targets, args.window, stopwords)
            except (OSError, UnicodeError) as error:
                print(f"cannot process source book {book['id']}: {error}", file=sys.stderr)
                return 2
            save_book_checkpoint(checkpoint_path, cached, book["sha256"], scan_fingerprint)
        merge_book(state, cached, targets)
        if book_index % 100 == 0 or book_index == len(eligible):
            print(f"processed {book_index:,}/{len(eligible):,} books", file=sys.stderr, flush=True)

    target_artifacts = []
    for target in targets:
        rows = []
        periods = []
        for period in sorted(period_state):
            state = period_state[period]
            target_sentences = state["target_sentences"][target]
            period_collocations = []
            words = set(state["left_pairs"][target]) | set(state["right_pairs"][target])
            for word in words:
                sentence_count = state["cooccurrences"][target][word]
                if sentence_count < args.min_sentence_count:
                    continue
                context_sentences = state["context_sentences"][word]
                pmi, ppmi, npmi, log_likelihood = association_metrics(
                    sentence_count, target_sentences, context_sentences, state["sentence_count"]
                )
                for side in ("left", "right"):
                    token_pairs = state[f"{side}_pairs"][target][word]
                    if token_pairs == 0:
                        continue
                    row = {
                        "target": target, "period": period, "context": word,
                        "side": side, "window_tokens": args.window,
                        "token_cooccurrence_count": token_pairs,
                        "sentence_cooccurrence_count": sentence_count,
                        "target_sentence_count": target_sentences,
                        "context_sentence_count": context_sentences,
                        "period_sentence_count": state["sentence_count"],
                        "books_containing": state["book_support"][target][(word, side)],
                        "pmi": pmi, "positive_pmi": ppmi,
                        "normalized_pmi": npmi, "log_likelihood": log_likelihood,
                        "evidence": state["evidence"][target][(word, side)],
                    }
                    period_collocations.append(row)
            period_collocations.sort(key=lambda row: (-row["normalized_pmi"],
                                                        -row["sentence_cooccurrence_count"],
                                                        row["context"], row["side"]))
            period_collocations = period_collocations[:args.limit]
            rows.extend(period_collocations)
            periods.append({"period": period, "sentence_count": state["sentence_count"],
                            "target_sentence_count": target_sentences,
                            "collocations": period_collocations})
        target_key = hashlib.sha256(target.encode("utf-8")).hexdigest()[:16]
        target_dir = temporary_output / f"target-{target_key}"
        target_dir.mkdir()
        json_path = target_dir / "collocations.json"
        json_path.write_text(json.dumps({"target": target, "periods": periods},
                                        ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        schema = {
            "target": pl.String, "period": pl.String, "context": pl.String, "side": pl.String,
            "window_tokens": pl.Int64, "token_cooccurrence_count": pl.Int64,
            "sentence_cooccurrence_count": pl.Int64, "target_sentence_count": pl.Int64,
            "context_sentence_count": pl.Int64, "period_sentence_count": pl.Int64,
            "books_containing": pl.Int64, "pmi": pl.Float64, "positive_pmi": pl.Float64,
            "normalized_pmi": pl.Float64, "log_likelihood": pl.Float64, "evidence_json": pl.String,
        }
        parquet_rows = [
            {**{key: row[key] for key in schema if key != "evidence_json"},
             "evidence_json": json.dumps(row["evidence"], ensure_ascii=False)}
            for row in rows
        ]
        if parquet_rows:
            pl.DataFrame(parquet_rows, schema=schema).write_parquet(target_dir / "collocations.parquet",
                                                                    compression="zstd")
        else:
            pl.DataFrame(schema=schema).write_parquet(target_dir / "collocations.parquet", compression="zstd")
        target_artifacts.append({"target": target, "directory": target_dir.name,
                                 "rows": len(rows), "periods": len(periods)})

    try:
        checkpoint_display_path = (args.checkpoint_root / scan_fingerprint).relative_to(ROOT).as_posix()
    except ValueError:
        checkpoint_display_path = str(args.checkpoint_root / scan_fingerprint)
    artifact_manifest = {
        "schema_version": 1, "dataset": "PG-19", "profile": profile,
        "complete": ingestion_complete, "dataset_fingerprint": fingerprint,
        "source_metadata_sha256": metadata_sha256, "pipeline": PIPELINE_VERSION,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "configuration": {"targets": targets, "window_tokens_each_side": args.window,
                          "minimum_sentence_count": args.min_sentence_count,
                          "include_stopwords": args.include_stopwords,
                          "exclude_exact_duplicates": args.exclude_exact_duplicates,
                          "maximum_rows_per_target_period": args.limit},
        "summary": {"metadata_identifier_count": ingestion_summary.get("listed_identifier_count"),
                    "eligible_book_count": len(eligible), "excluded_record_count": len(excluded),
                    "target_count": len(targets), "period_count": len(period_state),
                    "result_row_count": sum(item["rows"] for item in target_artifacts),
                    "exact_duplicate_group_count": len(exact_duplicate_groups),
                    "exact_duplicate_book_count": sum(len(group["book_ids"]) for group in exact_duplicate_groups),
                    "excluded_exact_duplicate_count": sum(1 for item in excluded
                                                           if item.get("reason") == "exact byte-identical source duplicate")},
        "exact_duplicate_groups": exact_duplicate_groups,
        "excluded_records": excluded,
        "targets": target_artifacts,
        "book_checkpoint_fingerprint": scan_fingerprint,
        "book_checkpoints": checkpoint_display_path,
        "association_method": "Sentence-level PMI/PPMI/NPMI and signed log-likelihood; left/right token-window counts are directional raw pair counts. Sentence events are bounded within a single sentence.",
        "evidence_offsets": "Half-open UTF-8 byte offsets into the original raw PG-19 object.",
        "limitations": ["Only requested single-token targets are analyzed.",
                        "Associations are corpus descriptions, not verified senses or proof of semantic change.",
                        "A partial-corpus profile must not be presented as full PG-19 coverage."],
    }
    (temporary_output / "manifest.json").write_text(
        json.dumps(artifact_manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary_output.rename(output)
    print(json.dumps({"output": str(output), "dataset_fingerprint": fingerprint,
                      "profile": profile, "complete": ingestion_complete,
                      **artifact_manifest["summary"]}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
