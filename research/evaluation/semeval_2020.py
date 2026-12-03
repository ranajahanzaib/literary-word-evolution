#!/usr/bin/env python3
"""Evaluate an unsupervised context-distribution baseline on SemEval-2020 Task 1 English."""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import math
import time
from collections import Counter
from pathlib import Path

from scipy.stats import spearmanr

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_DATA = ROOT / "data/raw/semeval-2020-english/semeval2020_ulscd_eng"
DEFAULT_OUT = ROOT / "data/processed/semeval-2020-evaluation.json"


def read_scores(path: Path) -> dict[str, float]:
    scores: dict[str, float] = {}
    for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        fields = line.split()
        if len(fields) != 2:
            raise ValueError(f"{path}:{line_number}: expected target and score")
        target, raw_score = fields
        if target in scores:
            raise ValueError(f"{path}:{line_number}: duplicate target {target}")
        scores[target] = float(raw_score)
    return scores


def jensen_shannon_divergence(left: Counter[str], right: Counter[str]) -> float | None:
    """Base-2 JSD of two context count distributions, bounded by 0 and 1."""
    left_total, right_total = sum(left.values()), sum(right.values())
    if not left_total or not right_total:
        return None
    divergence = 0.0
    for context in left.keys() | right.keys():
        p, q = left.get(context, 0) / left_total, right.get(context, 0) / right_total
        midpoint = (p + q) / 2
        if p:
            divergence += 0.5 * p * math.log2(p / midpoint)
        if q:
            divergence += 0.5 * q * math.log2(q / midpoint)
    return min(1.0, max(0.0, divergence))


def corpus_contexts(path: Path, targets: set[str], window: int) -> tuple[dict[str, Counter[str]], Counter[str]]:
    """Collect target-centered context counts from the released lemma sentences."""
    contexts = {target: Counter() for target in targets}
    occurrences = Counter()
    with gzip.open(path, "rt", encoding="utf-8") as corpus:
        for line in corpus:
            tokens = line.split()
            for index, token in enumerate(tokens):
                if token not in targets:
                    continue
                occurrences[token] += 1
                start, end = max(0, index - window), min(len(tokens), index + window + 1)
                for neighbor_index in range(start, end):
                    context = tokens[neighbor_index]
                    if neighbor_index != index:
                        contexts[token][context] += 1
    return contexts, occurrences


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def evaluate(data_dir: Path, window: int = 4) -> dict:
    targets = (data_dir / "targets.txt").read_text(encoding="utf-8").split()
    if len(targets) != len(set(targets)):
        raise ValueError("target list contains duplicates")
    graded, binary = read_scores(data_dir / "truth/graded.txt"), read_scores(data_dir / "truth/binary.txt")
    target_set = set(targets)
    if set(graded) != target_set or set(binary) != target_set:
        raise ValueError("targets.txt and both gold files must contain exactly the same targets")

    corpora = {}
    for period, filename in (("1810–1860", "corpus1/lemma/ccoha1.txt.gz"), ("1960–2010", "corpus2/lemma/ccoha2.txt.gz")):
        path = data_dir / filename
        if not path.is_file():
            raise FileNotFoundError(f"Missing official benchmark corpus: {path}")
        corpora[period] = corpus_contexts(path, target_set, window)

    early, late = corpora.values()
    words = {}
    for target in targets:
        score = jensen_shannon_divergence(early[0][target], late[0][target])
        words[target] = {
            "context_jsd": score,
            "corpus1_occurrences": early[1][target],
            "corpus2_occurrences": late[1][target],
            "graded_gold": graded[target],
            "binary_gold": int(binary[target]),
        }

    missing = [target for target, item in words.items() if item["context_jsd"] is None]
    if missing:
        raise ValueError(f"Targets lack context support in one period: {', '.join(missing)}")
    predictions = [words[target]["context_jsd"] for target in targets]
    gold = [graded[target] for target in targets]
    rho = float(spearmanr(predictions, gold).statistic)
    # No binary decision threshold is defined by the shared task. Do not invent
    # one from the test labels; this baseline reports the official ranking task.
    archive = data_dir.parent / "semeval2020_ulscd_eng.zip"
    return {
        "benchmark": "SemEval-2020 Task 1 English test set",
        "source": "https://www.ims.uni-stuttgart.de/en/research/resources/corpora/sem-eval-ulscd/",
        "task_reference": "https://aclanthology.org/2020.semeval-1.1/",
        "dataset_archive_sha256": file_sha256(archive) if archive.is_file() else None,
        "corpus_periods": ["1810–1860", "1960–2010"],
        "target_count": len(targets),
        "configuration": {"method": "Jensen–Shannon divergence of target-centered lemma context counts", "window_tokens_each_side": window,
                          "sentence_boundary": "one released corpus line", "pos_handling": "match the released target_pos token exactly",
                          "gold_used_for_model_selection_or_threshold": False},
        "metrics": {"subtask_2_spearman_rho": rho, "subtask_2_n": len(targets)},
        "interpretation": "One unsupervised baseline score on the official English test set; no hyperparameter selection was performed on its gold labels. It is not a PG-19 result and is not directly comparable with systems using different preprocessing or settings.",
        "words": words,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, default=DEFAULT_DATA)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--window", type=int, default=4)
    args = parser.parse_args()
    if args.window < 1:
        parser.error("--window must be positive")
    report = evaluate(args.data_dir, args.window)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"output": str(args.output), **report["metrics"], "targets": report["target_count"]}, indent=2))


if __name__ == "__main__":
    main()
