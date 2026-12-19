"""Encode and cluster lexical contexts with a shared, transparent TF-IDF baseline."""
from __future__ import annotations

import argparse
from collections import Counter
import json
from pathlib import Path

import numpy as np
from scipy.sparse import csr_matrix
from sklearn.cluster import KMeans
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics import silhouette_score


def encode(records: list[dict], max_features: int) -> dict:
    if not records or max_features < 1:
        raise ValueError("records and a positive feature limit are required")
    if any(not all(isinstance(r.get(k), str) and r[k].strip() for k in ("word", "period", "text")) for r in records):
        raise ValueError("each record needs nonempty word, period and text strings")
    vectorizer = TfidfVectorizer(max_features=max_features, token_pattern=r"(?u)\b\w+\b")
    matrix = vectorizer.fit_transform([r["text"] for r in records]).tocsr()
    return {"schema_version": 1, "method": "tf-idf", "features": vectorizer.get_feature_names_out().tolist(),
            "records": records, "matrix": {"data": matrix.data.tolist(), "indices": matrix.indices.tolist(),
            "indptr": matrix.indptr.tolist(), "shape": list(matrix.shape)}}


def matrix_from(artifact: dict) -> csr_matrix:
    m = artifact["matrix"]
    return csr_matrix((m["data"], m["indices"], m["indptr"]), shape=m["shape"])


def cluster(artifact: dict, clusters: int, seed: int) -> dict:
    matrix = matrix_from(artifact)
    if clusters < 1:
        raise ValueError("clusters must be positive")
    labels = [-1] * matrix.shape[0]
    summaries = {}
    for word in sorted({r["word"] for r in artifact["records"]}):
        indices = [i for i, r in enumerate(artifact["records"]) if r["word"] == word]
        subset = matrix[indices]
        distinct = {(tuple(subset.getrow(i).indices), tuple(subset.getrow(i).data)) for i in range(len(indices))}
        if clusters > len(indices) or clusters > len(distinct):
            raise ValueError(f"too few distinct contexts for {word}")
        model = KMeans(n_clusters=clusters, random_state=seed, n_init=10).fit(subset)
        for i, label in zip(indices, model.labels_):
            labels[i] = int(label)
        entries = []
        for label in range(clusters):
            members = [i for i in indices if labels[i] == label]
            center = model.cluster_centers_[label]
            ranked = sorted(members, key=lambda i: (-float(matrix.getrow(i).dot(center)[0]), i))
            terms = [artifact["features"][i] for i in np.argsort(-center)[:5] if center[i] > 0]
            entries.append({"id": label, "label": ", ".join(terms),
                            "prevalence": dict(Counter(artifact["records"][i]["period"] for i in members)),
                            "representatives": [artifact["records"][i] for i in ranked[:3]]})
        summaries[word] = entries
    return {**artifact, "clustering": {"method": "kmeans", "seed": seed, "clusters": clusters,
                                        "labels": labels, "words": summaries}}


def evaluate(artifact: dict) -> dict:
    matrix = matrix_from(artifact)
    labels = artifact["clustering"]["labels"]
    results = {}
    for word in sorted({r["word"] for r in artifact["records"]}):
        indices = [i for i, r in enumerate(artifact["records"]) if r["word"] == word]
        assigned = [labels[i] for i in indices]
        score = float(silhouette_score(matrix[indices], assigned, metric="cosine")) if 1 < len(set(assigned)) < len(indices) else None
        results[word] = {"contexts": len(indices), "silhouette_cosine": score}
    return {"words": results, "interpretation": "Silhouette measures separation in the encoded contexts, not historical sense validity."}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    enc = sub.add_parser("encode")
    enc.add_argument("--input", type=Path, required=True, help="JSONL records with word, period and text")
    enc.add_argument("--max-features", type=int, default=10000)
    clu = sub.add_parser("cluster")
    clu.add_argument("--input", type=Path, required=True)
    clu.add_argument("--clusters", type=int, default=2)
    clu.add_argument("--seed", type=int, default=17)
    ev = sub.add_parser("evaluate")
    ev.add_argument("--input", type=Path, required=True)
    for command in (enc, clu, ev):
        command.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    try:
        if args.command == "encode":
            records = [json.loads(line) for line in args.input.read_text(encoding="utf-8").splitlines() if line.strip()]
            result = encode(records, args.max_features)
        else:
            artifact = json.loads(args.input.read_text(encoding="utf-8"))
            result = cluster(artifact, args.clusters, args.seed) if args.command == "cluster" else evaluate(artifact)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(result, ensure_ascii=False, allow_nan=False), encoding="utf-8")
    except (ValueError, KeyError, OSError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
