"""Author-balanced context drift inference and leave-one-author-out prediction."""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import hashlib
import json
import math
from pathlib import Path
import sys

import numpy as np
from scipy.special import rel_entr

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))


def benjamini_hochberg(values: list[float]) -> list[float]:
    if any(not math.isfinite(p) or not 0 <= p <= 1 for p in values):
        raise ValueError("p-values must be finite and in [0, 1]")
    order = sorted(range(len(values)), key=values.__getitem__)
    adjusted = [0.0] * len(values)
    bound = 1.0
    for rank in range(len(order), 0, -1):
        index = order[rank - 1]
        bound = min(bound, values[index] * len(values) / rank)
        adjusted[index] = bound
    return adjusted


def distribution(counts: Counter, vocabulary: list[str]) -> np.ndarray:
    row = np.array([counts.get(word, 0) for word in vocabulary], dtype=float)
    # Preserve mass outside the training vocabulary in an explicit unknown bin.
    row = np.append(row, max(0, sum(counts.values()) - row.sum()))
    return row / row.sum() if row.sum() else row


def divergence(left: np.ndarray, right: np.ndarray) -> float:
    midpoint = (left + right) / 2
    return max(0.0, float((rel_entr(left, midpoint).sum() + rel_entr(right, midpoint).sum()) / (2 * math.log(2))))


def permutation_test(left: np.ndarray, right: np.ndarray, permutations: int, seed: int) -> dict:
    if permutations < 1 or len(left) < 2 or len(right) < 2:
        raise ValueError("need at least two authors per group and one permutation")
    rows = np.concatenate((left, right))
    observed = divergence(left.mean(axis=0), right.mean(axis=0))
    rng = np.random.default_rng(seed)
    exceed = 0
    for _ in range(permutations):
        indices = rng.permutation(len(rows))
        statistic = divergence(rows[indices[:len(left)]].mean(axis=0),
                               rows[indices[len(left):]].mean(axis=0))
        exceed += statistic >= observed - 1e-12
    return {"js_divergence": observed, "p_value": (exceed + 1) / (permutations + 1),
            "null_exceedances": int(exceed)}


def author_period_counts(records: list[dict], targets: set[str], window: int) -> dict:
    """Each record has one author, a period and tokenized sentences."""
    if window < 1:
        raise ValueError("window must be positive")
    counts = defaultdict(Counter)
    for record in records:
        for tokens in record["sentences"]:
            for i, target in enumerate(tokens):
                if target not in targets:
                    continue
                context = tokens[max(0, i-window):i] + tokens[i+1:i+window+1]
                counts[(target, record["period"], record["author"])].update(context)
    return dict(counts)


def held_out_prediction(groups: dict[tuple[str, str], Counter], min_context: int) -> dict:
    """Predict periods for unseen authors using equal-author JS centroids."""
    usable = {key: counts for key, counts in groups.items() if sum(counts.values()) >= min_context}
    authors = sorted({author for _, author in usable})
    folds = []
    for author in authors:
        train = {key: counts for key, counts in usable.items() if key[1] != author}
        periods = sorted({period for period, _ in train})
        if len(periods) < 2:
            continue
        vocabulary = sorted(set().union(*(set(counts) for counts in train.values())))
        centroids = {period: np.mean([distribution(counts, vocabulary) for (p, _), counts in train.items()
                                      if p == period], axis=0) for period in periods}
        majority = min(periods, key=lambda p: (-sum(key[0] == p for key in train), p))
        for (period, owner), counts in sorted(usable.items()):
            if owner != author or period not in periods:
                continue
            vector = distribution(counts, vocabulary)
            distances = {p: divergence(vector, centroids[p]) for p in periods}
            predicted = min(periods, key=lambda p: (distances[p], p))
            folds.append({"author": author, "period": period, "predicted_period": predicted,
                          "baseline_period": majority, "distances": distances})
    def balanced_accuracy(field: str) -> float | None:
        labels = sorted({row["period"] for row in folds})
        if not labels:
            return None
        return float(np.mean([sum(row[field] == label for row in folds if row["period"] == label) /
                              sum(row["period"] == label for row in folds) for label in labels]))
    return {"folds": folds, "balanced_accuracy": balanced_accuracy("predicted_period"),
            "majority_baseline_balanced_accuracy": balanced_accuracy("baseline_period"),
            "evaluated_author_periods": len(folds)}


def evaluate(counts: dict, periods: list[str], permutations: int = 999, seed: int = 17,
             min_authors: int = 2, min_context: int = 20, alpha: float = 0.05) -> dict:
    if (min_authors < 2 or min_context < 1 or permutations < 1 or len(periods) < 2
            or not 0 < alpha < 1 or len(set(periods)) != len(periods) or periods != sorted(periods)):
        raise ValueError("invalid evaluation thresholds")
    words = sorted({word for word, _, _ in counts})
    tests, predictions = [], {}
    for word in words:
        groups = {(period, author): c for (w, period, author), c in counts.items()
                  if w == word and sum(c.values()) >= min_context}
        predictions[word] = held_out_prediction(groups, min_context)
        for left, right in zip(periods, periods[1:]):
            a = {author for period, author in groups if period == left}
            b = {author for period, author in groups if period == right}
            # Shared authors violate independent-group exchangeability.
            left_authors, right_authors = sorted(a - b), sorted(b - a)
            row = {"word": word, "from": left, "to": right,
                   "author_counts": [len(left_authors), len(right_authors)],
                   "excluded_shared_authors": len(a & b)}
            if min(len(left_authors), len(right_authors)) < min_authors:
                row.update(status="insufficient-authors", p_value=None, q_value=None, rejected=None)
            else:
                vocabulary = sorted(set().union(*(set(groups[(p, author)])
                    for p, authors in ((left, left_authors), (right, right_authors)) for author in authors)))
                vectors = lambda p, authors: np.stack([distribution(groups[(p, a)], vocabulary) for a in authors])
                digest = hashlib.sha256(f"{seed}:{word}:{left}:{right}".encode()).digest()
                row.update(permutation_test(vectors(left, left_authors), vectors(right, right_authors),
                                            permutations, int.from_bytes(digest[:8], "big")))
                pooled_left = sum((groups[(left, a)] for a in left_authors), Counter())
                pooled_right = sum((groups[(right, a)] for a in right_authors), Counter())
                pooled = divergence(distribution(pooled_left, vocabulary), distribution(pooled_right, vocabulary))
                row.update(token_weighted_js_divergence=pooled,
                           author_balancing_delta=row["js_divergence"] - pooled)
                row["status"] = "tested"
            tests.append(row)
    eligible = [row for row in tests if row["p_value"] is not None]
    for row, q in zip(eligible, benjamini_hochberg([r["p_value"] for r in eligible])):
        row["q_value"] = q
        row["rejected"] = q <= alpha
    return {"configuration": {"permutations": permutations, "seed": seed, "minimum_authors": min_authors,
                              "minimum_context_tokens": min_context, "alpha": alpha,
                              "minimum_attainable_p_value": 1 / (permutations + 1),
                              "correction": "Benjamini-Hochberg across all tested word-period pairs"},
            "tests": tests, "held_out_author_prediction": predictions,
            "interpretation": "Context Jensen-Shannon divergence uses equally weighted author distributions. Permutations assume exchangeable independent authors; authors shared across compared periods are excluded. Adjusted values control the tested family under the assumptions of BH. Period prediction leaves each author out and compares against a training-majority baseline. Neither result establishes meaning change."}


def load_corpus(dataset: dict, targets: set[str], periods: list[str], window: int, raw_root: Path) -> dict:
    from scripts.build_starter import clean_source_text, sentences, tokenize
    from research.embeddings.periods import period_definitions, period_for_year
    definitions = period_definitions({"runs": [{"period": p} for p in periods]})
    counts = defaultdict(Counter)
    excluded = 0
    for book in dataset["dataset"]["books"]:
        authors = {str(a["id"]) for a in book.get("authors", []) if a.get("role") == "author" and a.get("id")}
        if len(authors) != 1:
            excluded += 1
            continue
        if book["year"] // 100 * 100 not in {c for d in definitions for c in d["source_centuries"]}:
            continue
        period = period_for_year(book["year"], definitions)
        path = raw_root / book["split"] / f"{book['id']}.txt"
        content = clean_source_text(path.read_text(encoding="utf-8", errors="replace"))
        record = {"author": next(iter(authors)), "period": period,
                  "sentences": (tokenize(sentence) for sentence in sentences(content))}
        for key, value in author_period_counts([record], targets, window).items():
            counts[key].update(value)
    return dict(counts), excluded


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, default=ROOT / "data/processed/starter.json")
    parser.add_argument("--raw-root", type=Path, default=ROOT / "data/raw/pg19")
    parser.add_argument("--output", type=Path, default=ROOT / "data/processed/semantic-calibrated.json")
    parser.add_argument("--word", action="append", required=True)
    parser.add_argument("--period", action="append", required=True, help="ordered century labels, e.g. 1700s")
    parser.add_argument("--window", type=int, default=5)
    parser.add_argument("--permutations", type=int, default=999)
    parser.add_argument("--seed", type=int, default=17)
    parser.add_argument("--min-authors", type=int, default=2)
    parser.add_argument("--min-context", type=int, default=20)
    parser.add_argument("--alpha", type=float, default=0.05)
    args = parser.parse_args()
    if (len(args.period) < 2 or len(set(args.period)) != len(args.period) or args.period != sorted(args.period)
            or args.window < 1 or args.permutations < 1 or args.min_authors < 2
            or args.min_context < 1 or not 0 < args.alpha < 1):
        parser.error("provide at least two ordered unique periods and valid positive thresholds")
    dataset = json.loads(args.dataset.read_text(encoding="utf-8"))
    counts, excluded = load_corpus(dataset, set(args.word), args.period, args.window, args.raw_root)
    result = evaluate(counts, args.period, args.permutations, args.seed, args.min_authors, args.min_context, args.alpha)
    result.update(dataset_fingerprint=dataset["dataset"].get("dataset_fingerprint"),
                  excluded_ambiguous_author_books=excluded, window=args.window)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2, allow_nan=False), encoding="utf-8")
    print(args.output)


if __name__ == "__main__":
    main()
