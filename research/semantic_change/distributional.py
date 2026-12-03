#!/usr/bin/env python3
"""Build a sentence-window co-occurrence baseline for diachronic context change."""
from __future__ import annotations

import argparse
import json
import math
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path
from typing import Mapping

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from scripts.temporal_periods import period_label
DATASET_PATH = ROOT / "data/processed/starter.json"
OUT = ROOT / "data/processed/distributional-atlas.json"
STOPWORDS = set("a an and are as at be been but by for from had has have he her hers him his i in is it its me my of on or our she that the their them there this to was we were what when where which who will with you your said shall would then upon".split())


def jensen_shannon_divergence(left: Mapping[str, int], right: Mapping[str, int]) -> float | None:
    """Return base-2 JSD for count maps, bounded by 0 and 1."""
    left_total, right_total = sum(left.values()), sum(right.values())
    if left_total <= 0 or right_total <= 0:
        return None
    keys = set(left) | set(right)
    divergence = 0.0
    for key in keys:
        p = left.get(key, 0) / left_total
        q = right.get(key, 0) / right_total
        midpoint = (p + q) / 2
        if p:
            divergence += 0.5 * p * math.log2(p / midpoint)
        if q:
            divergence += 0.5 * q * math.log2(q / midpoint)
    return min(1.0, max(0.0, divergence))


def positive_pmi(cooccurrence: int, target_pairs: int, context_pairs: int, total_pairs: int) -> float:
    if min(cooccurrence, target_pairs, context_pairs, total_pairs) <= 0:
        return 0.0
    return max(0.0, math.log2(cooccurrence * total_pairs / (target_pairs * context_pairs)))


def context_counts_for_tokens(tokens: list[str], vocabulary: set[str], window: int,
                              output: dict[str, Counter[str]], context_marginal: Counter[str]) -> None:
    for index, target in enumerate(tokens):
        if target in STOPWORDS:
            continue
        start, end = max(0, index - window), min(len(tokens), index + window + 1)
        for neighbor_index in range(start, end):
            context = tokens[neighbor_index]
            if neighbor_index != index and context != target and context not in STOPWORDS:
                context_marginal[context] += 1
                if target in vocabulary:
                    output.setdefault(target, Counter())[context] += 1


def build(window: int = 4, minimum_count: int = 5, context_limit: int = 12,
          minimum_context_count: int = 2) -> dict:
    if not DATASET_PATH.exists():
        raise FileNotFoundError("Build the PG-19 starter first with `python3 scripts/build_starter.py`.")
    from scripts.build_starter import clean_source_text, sentences, tokenize
    from scripts.build_starter import excerpt

    dataset = json.loads(DATASET_PATH.read_text(encoding="utf-8"))
    frequency_period_width = dataset["dataset"].get("frequency_period_width_years", 100)
    corpus_periods = {period["period"]: period for period in dataset["periods"]}
    terms = {
        word for word, item in dataset["analyses"].items()
        if " " not in word and word.isalpha() and word not in STOPWORDS
        and all(item["counts"].get(period, {}).get("count", 0) >= minimum_count
                                   for period in corpus_periods)
    }
    if not terms:
        raise ValueError("No words meet the minimum frequency in every observed period")

    by_period: dict[str, dict[str, Counter[str]]] = {
        period: defaultdict(Counter) for period in corpus_periods
    }
    context_marginals: dict[str, Counter[str]] = {period: Counter() for period in corpus_periods}
    for book in dataset["dataset"]["books"]:
        period = period_label(book["year"], frequency_period_width)
        source = ROOT / "data/raw/pg19" / book["split"] / f"{book['id']}.txt"
        text = clean_source_text(source.read_text(encoding="utf-8", errors="replace"))
        output = by_period[period]
        for sentence in sentences(text):
            context_counts_for_tokens(tokenize(sentence), terms, window, output, context_marginals[period])

    total_pairs = {period: sum(marginals.values()) for period, marginals in context_marginals.items()}

    result_words = {}
    ordered_periods = sorted(corpus_periods)
    evidence_requests: dict[str, dict[str, dict[str, dict]]] = {
        period: defaultdict(dict) for period in ordered_periods
    }
    for word in sorted(terms):
        profiles = []
        for period in ordered_periods:
            counts = by_period[period].get(word, Counter())
            target_pairs = sum(counts.values())
            marginals, period_pair_total = context_marginals[period], total_pairs[period]
            ranked = sorted(
                ((context, score, count)
                 for context, count in counts.items()
                 if count >= minimum_context_count
                 for score in [positive_pmi(count, target_pairs, marginals[context], period_pair_total)]
                 if score > 0),
                key=lambda item: (item[1], item[2], item[0]), reverse=True,
            )[:context_limit]
            context_rows = [{"word": context, "positive_pmi": score, "cooccurrences": count,
                             "evidence": None}
                            for context, score, count in ranked]
            for context_row in context_rows:
                evidence_requests[period][word][context_row["word"]] = context_row
            profiles.append({
                "period": period,
                "target_occurrences": dataset["analyses"][word]["counts"][period]["count"],
                "books_containing": dataset["analyses"][word]["counts"][period]["books_containing"],
                "context_pair_count": target_pairs,
                "contexts": context_rows,
            })
        transitions = []
        for left, right in zip(ordered_periods, ordered_periods[1:]):
            left_counts = by_period[left].get(word, Counter())
            right_counts = by_period[right].get(word, Counter())
            transitions.append({
                "from": left,
                "to": right,
                "jensen_shannon_divergence": jensen_shannon_divergence(left_counts, right_counts),
                "from_context_pairs": sum(left_counts.values()),
                "to_context_pairs": sum(right_counts.values()),
                "shared_context_types": len(set(left_counts) & set(right_counts)),
            })
        result_words[word] = {"profiles": profiles, "transitions": transitions}

    # Keep one authentic source sentence for each displayed target-context pair.
    for book in dataset["dataset"]["books"]:
        period = period_label(book["year"], frequency_period_width)
        requests = evidence_requests[period]
        if not requests:
            continue
        source = ROOT / "data/raw/pg19" / book["split"] / f"{book['id']}.txt"
        text = clean_source_text(source.read_text(encoding="utf-8", errors="replace"))
        for sentence in sentences(text):
            tokens = tokenize(sentence)
            for index, target in enumerate(tokens):
                target_requests = requests.get(target)
                if not target_requests:
                    continue
                start, end = max(0, index - window), min(len(tokens), index + window + 1)
                for context in tokens[start:end]:
                    row = target_requests.get(context)
                    if row is not None and row["evidence"] is None:
                        row["evidence"] = {
                            "book_id": book["id"], "title": book["title"],
                            "year": book["year"], "source_url": book["source_url"],
                            "text": excerpt(sentence, target),
                        }

    return {
        "dataset": dataset["dataset"]["name"],
        "profile": dataset["dataset"]["profile"],
        "metadata_sha256": dataset["dataset"].get("metadata_sha256"),
        "dataset_fingerprint": dataset["dataset"].get("dataset_fingerprint"),
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "method": "Sentence-bounded symmetric token windows. PPMI marginals are calculated from all non-function-word target-context token pairs in the period, while target distributions are retained for words meeting the frequency threshold. Self-context and bundled function words are excluded.",
        "configuration": {"window_tokens_each_side": window, "minimum_target_count_each_period": minimum_count,
                          "minimum_context_cooccurrences": minimum_context_count,
                          "contexts_per_period": context_limit, "stopword_list": "bundled-English-function-words-v1"},
        "periods": ordered_periods,
        "total_target_context_pairs_by_period": total_pairs,
        "limitations": "Jensen-Shannon divergence compares observed context distributions in this convenience sample. It is descriptive, not a significance test or proof of semantic change; the small PG-19 starter and source-reported dates limit interpretation. Positive PMI context profiles are association scores, not synonymy.",
        "words": result_words,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--window", type=int, default=4)
    parser.add_argument("--minimum-count", type=int, default=5)
    parser.add_argument("--contexts", type=int, default=12)
    parser.add_argument("--minimum-context-count", type=int, default=2)
    args = parser.parse_args()
    if min(args.window, args.minimum_count, args.contexts, args.minimum_context_count) < 1:
        parser.error("window, minimum count, and context limit must be positive")
    result = build(args.window, args.minimum_count, args.contexts, args.minimum_context_count)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({"output": str(OUT), "words": len(result["words"]), "periods": len(result["periods"])}, indent=2))


if __name__ == "__main__":
    main()
