# Semantic alignment

Independent period-specific embedding models have arbitrary rotations. `research/alignment/align.py` intersects their vocabularies, selects alphabetic shared anchors with a minimum occurrence count in every period, excludes a small function-word list, ranks anchors by their minimum period count, normalizes rows, and fits an orthogonal Procrustes rotation to the selected reference period.

Each alignment manifest records the exact anchor list, threshold, reference period, anchor count, Procrustes scale, aligned vocabulary size, and per-period anchor RMSE. RMSE diagnoses anchor fit; it does not validate semantic stability. The anchor list can be inspected and the run can be repeated against a different reference period.

`research/semantic_change/compute.py` excludes each target from the global anchor list before refitting rotations for that target. It measures cosine displacement between adjacent periods and Jaccard neighbor turnover, and produces a PCA projection local to that target and its nearest neighbors. Projection coordinates are not comparable between different target words.

`make projections-sample` fits one shared PCA and one seeded UMAP over the selected targets and their period-specific semantic neighbors. By default it selects the 100 most frequent target words from the saved semantic atlas. Repeat `--word` to select targets, or set `--method pca` or `--method umap` when running `uv run python research/projections/build.py` directly. The builder writes the two coordinate sets to `data/processed/projections/` with stable method-specific projection IDs. The cache key includes the dataset fingerprint, aligned-vector and alignment-manifest hashes, targets, periods, neighbors, projection settings, and library versions. Repeating the same build reuses the cached coordinates. These two-dimensional coordinates support shared display only. Compute drift from the original aligned vectors.

With sparse sample coverage, high turnover and displacement can reflect model instability, genre composition, or frequency imbalance. The current artifact explicitly labels those observations exploratory.

```sh
make align-sample
make semantic-sample
```
