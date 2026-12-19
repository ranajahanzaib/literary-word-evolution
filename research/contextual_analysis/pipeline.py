"""Sample, encode and cluster contextual occurrences in a shared space per word."""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import hashlib
import heapq
import json
import math
from pathlib import Path
import re
import sys

import numpy as np
from sklearn.cluster import KMeans
from sklearn.feature_extraction.text import ENGLISH_STOP_WORDS
from sklearn.metrics import silhouette_score
from sklearn.preprocessing import normalize
from scipy.special import rel_entr

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))


def digest(value: object) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def sample_book(text: str, book: dict, words: list[str], limit: int, seed: int) -> list[dict]:
    from scripts.source_text import source_sentences
    if limit < 1:
        raise ValueError("per-book limit must be positive")
    heaps = defaultdict(list)
    patterns = {word: re.compile(r"(?<!\w)" + re.escape(word) + r"(?!\w)", re.IGNORECASE) for word in words}
    for sentence, byte_start, byte_end in source_sentences(text):
        for word, pattern in patterns.items():
            for match in pattern.finditer(sentence):
                identity = [str(book["id"]), byte_start, byte_end, match.start(), match.end(), word]
                identifier = digest(identity)
                priority = int(digest([seed, identifier]), 16)
                record = {"id": identifier, "word": word, "period": f"{book['year'] // 100 * 100}s",
                          "text": sentence, "start": match.start(), "end": match.end(),
                          "book_id": str(book["id"]), "title": book["title"], "year": book["year"],
                          "source_url": book.get("source_url"), "original_start_byte": byte_start,
                          "original_end_byte": byte_end}
                heap = heaps[word]
                item = (-priority, identifier, record)
                if len(heap) < limit:
                    heapq.heappush(heap, item)
                elif item[:2] > heap[0][:2]:
                    heapq.heapreplace(heap, item)
    return [entry[2] for word in sorted(heaps) for entry in sorted(heaps[word], reverse=True)]


def sample_dataset(dataset: Path, raw_root: Path, words: list[str], limit: int, seed: int) -> tuple[list[dict], dict]:
    data = json.loads(dataset.read_text(encoding="utf-8"))["dataset"]
    records = []
    for book in sorted(data["books"], key=lambda b: str(b["id"])):
        path = raw_root / book["split"] / f"{book['id']}.txt"
        raw = path.read_bytes()
        if book.get("sha256") and hashlib.sha256(raw).hexdigest() != book["sha256"]:
            raise ValueError(f"source checksum mismatch for book {book['id']}")
        records.extend(sample_book(raw.decode("utf-8"), book, words, limit, seed))
    return records, {"dataset_fingerprint": data["dataset_fingerprint"],
                     "periods": sorted({f"{book['year'] // 100 * 100}s" for book in data["books"]}),
                     "sampling": {"seed": seed, "per_book": limit, "words": words}}


def validate_records(records: list[dict], require_offsets: bool = True) -> None:
    if not records:
        raise ValueError("no contexts were sampled")
    ids = set()
    for row in records:
        if not all(isinstance(row.get(k), str) and row[k].strip() for k in ("word", "period", "text")):
            raise ValueError("each context requires word, period and text")
        start, end = row.get("start"), row.get("end")
        if require_offsets or start is not None or end is not None:
            if not isinstance(start, int) or not isinstance(end, int) or not 0 <= start < end <= len(row["text"]):
                raise ValueError("each context requires valid target character offsets")
            if row["text"][start:end].casefold() != row["word"].casefold():
                raise ValueError("target offsets do not match the word")
        row.setdefault("id", digest([row["word"], row["period"], row["text"], start, end, row.get("book_id")]))
        if row["id"] in ids:
            raise ValueError("duplicate context identifiers")
        ids.add(row["id"])


def transformer_vectors(records: list[dict], model_name: str, revision: str | None,
                        local_only: bool, max_length: int) -> tuple[list, dict]:
    try:
        import torch
        from transformers import AutoModel, AutoTokenizer
    except ImportError as error:
        raise ValueError("install the contextual extra with uv sync --extra contextual") from error
    options = {"revision": revision, "local_files_only": local_only, "trust_remote_code": False}
    tokenizer = AutoTokenizer.from_pretrained(model_name, use_fast=True, **options)
    if not tokenizer.is_fast:
        raise ValueError("a fast tokenizer with character offsets is required")
    model = AutoModel.from_pretrained(model_name, **options)
    model.eval()
    vectors = []
    with torch.inference_mode():
        for row in records:
            encoded = tokenizer(row["text"], return_offsets_mapping=True, truncation=True,
                                max_length=max_length, return_tensors="pt")
            offsets = encoded.pop("offset_mapping")[0].tolist()
            positions = [i for i, (start, end) in enumerate(offsets)
                         if end > start and start < row["end"] and end > row["start"]]
            if not positions or offsets[positions[0]][0] > row["start"] or offsets[positions[-1]][1] < row["end"]:
                raise ValueError(f"target truncated or unrepresentable in context {row['id']}")
            hidden = model(**encoded).last_hidden_state[0, positions].mean(dim=0)
            vectors.append(hidden.cpu().numpy().tolist())
    return vectors, {"backend": "transformer", "model": model_name, "revision": revision,
                     "resolved_revision": getattr(model.config, "_commit_hash", None),
                     "pooling": "mean of target subword final-layer vectors", "max_length": max_length}


def encode(records: list[dict], backend: str, model: str | None = None, revision: str | None = None,
           local_only: bool = False, max_length: int = 256, metadata: dict | None = None) -> dict:
    validate_records(records, backend == "transformer")
    if max_length < 2:
        raise ValueError("maximum length must be at least two")
    if backend == "transformer":
        if not model:
            raise ValueError("a pretrained model name or local directory is required")
        vectors, config = transformer_vectors(records, model, revision, local_only, max_length)
    elif backend == "tf-idf":
        from research.contexts.usage import encode as tfidf_encode, matrix_from
        artifact = tfidf_encode(records, 10000)
        vectors = matrix_from(artifact).toarray().tolist()
        config = {"backend": "tf-idf", "features": artifact["features"]}
    else:
        raise ValueError("unknown encoding backend")
    return {"schema_version": 1, "method": backend, "configuration": config, "metadata": metadata or {},
            "records": records, "vectors": vectors}


def js(left: np.ndarray, right: np.ndarray) -> float:
    midpoint = (left + right) / 2
    return max(0., float((rel_entr(left, midpoint).sum() + rel_entr(right, midpoint).sum()) / (2 * math.log(2))))


def cluster(artifact: dict, clusters: int, seed: int, min_occurrences: int, min_books: int,
            annotations: dict | None = None) -> dict:
    if min(clusters, min_occurrences, min_books) < 1:
        raise ValueError("cluster and support thresholds must be positive")
    records = artifact["records"]
    vectors = normalize(np.asarray(artifact["vectors"], dtype=float))
    if vectors.ndim != 2 or len(vectors) != len(records) or not np.isfinite(vectors).all():
        raise ValueError("invalid vector matrix")
    annotations = annotations or {}
    words = {}
    for word in sorted({row["word"] for row in records}):
        indices = sorted((i for i, row in enumerate(records) if row["word"] == word), key=lambda i: records[i]["id"])
        subset = vectors[indices]
        if len(indices) < clusters or len(np.unique(subset, axis=0)) < clusters:
            words[word] = {"status": "insufficient-distinct-contexts", "clusters": [], "periods": [], "diversity": None}
            continue
        model = KMeans(n_clusters=clusters, random_state=seed, n_init=10).fit(subset)
        periods = sorted(set(artifact.get("metadata", {}).get("periods", [])) | {records[i]["period"] for i in indices})
        totals = Counter(records[i]["period"] for i in indices)
        book_counts = {p: len({records[i].get("book_id", records[i]["id"]) for i in indices if records[i]["period"] == p}) for p in periods}
        supported = {p: totals[p] >= min_occurrences and book_counts[p] >= min_books for p in periods}
        entries = []
        for label in range(clusters):
            members = [indices[j] for j, assigned in enumerate(model.labels_) if assigned == label]
            center = model.cluster_centers_[label]
            ranked = sorted(members, key=lambda i: (float(np.linalg.norm(vectors[i] - center)), records[i]["id"]))
            identifier = digest([word, artifact["configuration"], seed, sorted(records[i]["id"] for i in members)])[:16]
            annotation = annotations.get(identifier, {})
            if not isinstance(annotation, dict):
                raise ValueError("annotations must map cluster IDs to objects")
            terms = Counter(token.casefold() for i in members for token in re.findall(r"[^\W\d_]+", records[i]["text"], re.UNICODE)
                            if token.casefold() != word.casefold() and token.casefold() not in ENGLISH_STOP_WORDS)
            counts = Counter(records[i]["period"] for i in members)
            entries.append({"id": identifier, "generated_label": ", ".join(t for t, _ in sorted(terms.items(), key=lambda x: (-x[1], x[0]))[:5]),
                            "label_source": "human" if annotation.get("label") else "machine-generated",
                            "label": str(annotation.get("label") or ""), "annotation": str(annotation.get("note") or ""),
                            "representative_words": [t for t, _ in sorted(terms.items(), key=lambda x: (-x[1], x[0]))[:5]],
                            "occurrences": len(members),
                            "periods": {p: {"count": counts[p], "prevalence": counts[p] / totals[p] if supported[p] else None}
                                        for p in periods},
                            "passages": {p: [records[i] for i in ranked if records[i]["period"] == p][:3] for p in periods}})
        entries.sort(key=lambda item: item["id"])
        period_rows = [{"period": p, "occurrences": totals[p], "books": book_counts[p], "supported": supported[p]} for p in periods]
        proportions = {p: np.array([e["periods"][p]["count"] / totals[p] for e in entries]) for p in periods if supported[p]}
        diversity = {p: float(-sum(v * math.log(v) for v in row if v > 0)) for p, row in proportions.items()}
        comparisons = [{"from": a, "to": b, "js_divergence": js(proportions[a], proportions[b])}
                       for a, b in zip(periods, periods[1:]) if a in proportions and b in proportions]
        score = float(silhouette_score(subset, model.labels_, metric="cosine")) if 1 < clusters < len(indices) else None
        words[word] = {"status": "clustered", "clusters": entries, "periods": period_rows,
                       "diversity": diversity, "comparisons": comparisons, "silhouette_cosine": score}
    return {"schema_version": 1, "configuration": {**artifact["configuration"], "clusters": clusters,
            "seed": seed, "minimum_occurrences": min_occurrences, "minimum_books": min_books},
            "metadata": artifact.get("metadata", {}), "words": words,
            "interpretation": "Shared clusters are candidate usage groups, not verified senses."}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    enc = sub.add_parser("encode")
    source = enc.add_mutually_exclusive_group(required=True)
    source.add_argument("--input", type=Path, help="JSONL contexts with target character offsets")
    source.add_argument("--dataset", type=Path, help="starter metadata; sample raw source books")
    enc.add_argument("--raw-root", type=Path, default=ROOT / "data/raw/pg19")
    enc.add_argument("--word", action="append", default=[])
    enc.add_argument("--per-book", type=int, default=50)
    enc.add_argument("--seed", type=int, default=17)
    enc.add_argument("--backend", choices=("tf-idf", "transformer"), default="tf-idf")
    enc.add_argument("--model")
    enc.add_argument("--revision")
    enc.add_argument("--local-only", action="store_true")
    enc.add_argument("--max-length", type=int, default=256)
    clu = sub.add_parser("cluster")
    clu.add_argument("--input", type=Path, required=True)
    clu.add_argument("--clusters", type=int, default=2)
    clu.add_argument("--seed", type=int, default=17)
    clu.add_argument("--min-occurrences", type=int, default=5)
    clu.add_argument("--min-books", type=int, default=2)
    clu.add_argument("--annotations", type=Path, help="JSON object keyed by cluster ID with label and note")
    ev = sub.add_parser("evaluate")
    ev.add_argument("--input", type=Path, required=True)
    for command in (enc, clu, ev):
        command.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    try:
        if args.command == "encode":
            metadata = {}
            if args.dataset:
                if not args.word or args.per_book < 1:
                    raise ValueError("dataset sampling requires words and a positive per-book limit")
                records, metadata = sample_dataset(args.dataset, args.raw_root, sorted(set(args.word)), args.per_book, args.seed)
            else:
                records = [json.loads(line) for line in args.input.read_text(encoding="utf-8").splitlines() if line.strip()]
            result = encode(records, args.backend, args.model, args.revision, args.local_only, args.max_length, metadata)
        else:
            artifact = json.loads(args.input.read_text(encoding="utf-8"))
            if args.command == "cluster":
                annotations = json.loads(args.annotations.read_text(encoding="utf-8")) if args.annotations else {}
                result = cluster(artifact, args.clusters, args.seed, args.min_occurrences, args.min_books, annotations)
            else:
                result = {"configuration": artifact["configuration"], "metadata": artifact["metadata"],
                          "words": {word: {key: row.get(key) for key in ("status", "periods", "diversity", "comparisons", "silhouette_cosine")}
                                    for word, row in artifact["words"].items()},
                          "interpretation": "Silhouette measures cluster separation, not sense validity."}
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(result, ensure_ascii=False, allow_nan=False), encoding="utf-8")
    except (ValueError, KeyError, OSError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
