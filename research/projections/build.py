#!/usr/bin/env python3
"""Build cached shared projections from aligned diachronic word vectors."""
from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import os
import time
from pathlib import Path

import numpy as np
from sklearn.decomposition import PCA

ROOT = Path(__file__).resolve().parents[2]
MODEL_ROOT = Path(os.environ.get("LEXICON_MODEL_ROOT", ROOT / "data/models/pg19-starter"))
ATLAS_PATH = Path(os.environ.get("LEXICON_SEMANTIC_ATLAS", ROOT / "data/processed/semantic-atlas.json"))
OUTPUT_ROOT = Path(os.environ.get("LEXICON_PROJECTION_ROOT", ROOT / "data/processed/projections"))


def projection_id(configuration: dict) -> str:
    """Hash every input that defines a coordinate space."""
    payload = json.dumps(configuration, sort_keys=True, separators=(",", ":"))
    return "projection-" + hashlib.sha256(payload.encode("utf-8")).hexdigest()[:24]


def stable_pca(matrix: np.ndarray) -> np.ndarray:
    if matrix.ndim != 2 or matrix.shape[0] < 2 or matrix.shape[1] < 2:
        raise ValueError("PCA requires at least two vectors with two dimensions")
    coordinates = PCA(n_components=2, svd_solver="full").fit_transform(matrix)
    # Eigenvector signs are mathematically arbitrary. Fix them for reproducible exports.
    for column in range(coordinates.shape[1]):
        pivot = int(np.argmax(np.abs(coordinates[:, column])))
        if coordinates[pivot, column] < 0:
            coordinates[:, column] *= -1
    return coordinates


def normalize(coordinates: np.ndarray) -> np.ndarray:
    center = coordinates.mean(axis=0, keepdims=True)
    centered = coordinates - center
    scale = max(float(np.max(np.abs(centered))), 1e-12)
    return centered / scale


def load_vectors(model: str, periods: list[str], requested: set[str]) -> dict[tuple[str, str], np.ndarray]:
    points: dict[tuple[str, str], np.ndarray] = {}
    for period in periods:
        path = MODEL_ROOT / model / "aligned" / f"{period}.npz"
        with np.load(path) as artifact:
            words = artifact["vocabulary"]
            vectors = artifact["vectors"]
            for index, word in enumerate(words):
                text = str(word)
                if text in requested:
                    points[(period, text)] = vectors[index].astype(np.float64, copy=True)
    return points


def build(model: str = "word2vec-skipgram", words: list[str] | None = None,
          target_limit: int = 100, neighbors: int = 12, methods: tuple[str, ...] = ("pca", "umap"),
          output_root: Path = OUTPUT_ROOT) -> dict:
    if target_limit < 1 or neighbors < 1:
        raise ValueError("target and neighbor limits must be positive")
    atlas = json.loads(ATLAS_PATH.read_text(encoding="utf-8"))
    alignment_path = MODEL_ROOT / model / "alignment-manifest.json"
    alignment = json.loads(alignment_path.read_text(encoding="utf-8"))
    if atlas.get("dataset_fingerprint") != alignment.get("dataset_fingerprint"):
        raise ValueError("semantic atlas and aligned vectors have different dataset fingerprints")
    available = atlas.get("words", {})
    targets = sorted(set(words or [])) if words else sorted(
        available,
        key=lambda word: (-sum(item.get("count", 0) for item in available[word].get("frequency", [])), word),
    )[:target_limit]
    missing = sorted(set(targets) - set(available))
    if missing:
        raise ValueError(f"targets are absent from the semantic atlas: {', '.join(missing)}")
    periods = sorted(item["period"] for item in alignment["diagnostics"])
    selected: dict[str, dict[str, list[str]]] = {}
    requested: set[str] = set()
    for target in targets:
        target_periods: dict[str, list[str]] = {}
        for item in available[target].get("neighborhoods", []):
            period = item["period"]
            if period not in periods:
                continue
            neighbors_here = [entry["word"] for entry in item.get("neighbors", [])[:neighbors]]
            target_periods[period] = neighbors_here
            requested.add(target)
            requested.update(neighbors_here)
        selected[target] = target_periods
    vectors = load_vectors(model, periods, requested)
    labels = sorted(vectors)
    if len(labels) < 3:
        raise ValueError("fewer than three aligned historical vectors are available")
    matrix = np.stack([vectors[label] for label in labels])
    manifest_hash = hashlib.sha256(alignment_path.read_bytes()).hexdigest()
    vector_hashes = {
        f"{period}.npz": hashlib.sha256((MODEL_ROOT / model / "aligned" / f"{period}.npz").read_bytes()).hexdigest()
        for period in periods
    }
    configuration = {
        "schema_version": 1, "dataset_fingerprint": alignment["dataset_fingerprint"],
        "alignment_manifest_sha256": manifest_hash, "aligned_vector_sha256": vector_hashes, "model": model,
        "targets": targets, "neighbors_per_target_period": neighbors,
        "period_neighbors": selected,
        "periods": periods, "methods": sorted(methods),
        "umap": {"n_components": 2, "n_neighbors": min(15, len(labels) - 1),
                 "min_dist": 0.1, "metric": "cosine", "random_state": 42, "n_jobs": 1,
                 "compatibility_layout": True},
        "versions": {"scikit_learn": importlib.metadata.version("scikit-learn"),
                     "umap_learn": importlib.metadata.version("umap-learn"),
                     "numpy": importlib.metadata.version("numpy"),
                     "scipy": importlib.metadata.version("scipy")},
    }
    identifier = projection_id(configuration)
    method_ids = {
        method: projection_id({**configuration, "methods": None, "method": method})
        for method in methods
    }
    output_root.mkdir(parents=True, exist_ok=True)
    cache_path = output_root / f"{identifier}.json"
    if cache_path.exists():
        cached = json.loads(cache_path.read_text(encoding="utf-8"))
        if cached.get("configuration") == configuration:
            return cached

    projections = {}
    for method in methods:
        if method == "pca":
            coordinates = normalize(stable_pca(matrix))
        elif method == "umap":
            import umap
            reducer = umap.UMAP(**configuration["umap"])
            coordinates = normalize(reducer.fit_transform(matrix))
        else:
            raise ValueError(f"unsupported projection method: {method}")
        projections[method] = [
            {"period": period, "word": word, "x": round(float(x), 8), "y": round(float(y), 8),
             "target": word in targets}
            for (period, word), (x, y) in zip(labels, coordinates, strict=True)
        ]
    result = {
        "projection_id": identifier, "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "projection_ids": method_ids,
        "configuration": configuration,
        "method_notes": {
            "pca": "One PCA fit across all selected target and neighbor vectors from every aligned period.",
            "umap": "One seeded UMAP fit across the same aligned vectors; exploratory distances are not semantic drift estimates.",
        },
        "targets": selected, "projections": projections,
    }
    temporary = cache_path.with_name(f"{cache_path.name}.{os.getpid()}.part")
    temporary.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    temporary.replace(cache_path)
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", default="word2vec-skipgram")
    parser.add_argument("--word", action="append", help="target word; repeat to select multiple words")
    parser.add_argument("--target-limit", type=int, default=100, help="targets when --word is omitted")
    parser.add_argument("--neighbors", type=int, default=12, help="neighbors per target and period")
    parser.add_argument("--method", choices=("pca", "umap", "both"), default="both")
    parser.add_argument("--output-root", type=Path, default=OUTPUT_ROOT)
    args = parser.parse_args()
    methods = ("pca", "umap") if args.method == "both" else (args.method,)
    result = build(args.model, args.word, args.target_limit, args.neighbors, methods, args.output_root)
    print(json.dumps({"projection_id": result["projection_id"],
                      "projection_ids": result["projection_ids"],
                      "methods": sorted(result["projections"]),
                      "points": len(next(iter(result["projections"].values()))),
                      "cached_at": str(args.output_root / f"{result['projection_id']}.json")}, indent=2))


if __name__ == "__main__":
    main()
