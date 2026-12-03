# Alignment anchor sensitivity

Run `make semantic-alignment-sensitivity-sample` after building the PG-19 starter, training embeddings, and creating the skip-gram alignment manifest. The target-excluded Procrustes fit is repeated over 10 deterministic subsets sampled without replacement, each containing 80% of the 369 shared anchors in the completed starter run (295 anchors, greater than the 100 vector dimensions).

The analysis evaluates the 100 most frequency-supported words present in every period. For each word and adjacent-period pair, it records mean cosine displacement, sample standard deviation, and observed minimum and maximum across anchor subsets. The `/research` page shows per-transition medians across targets and exposes every target-level result. The generated JSON is local and ignored by Git; the research API checks its PG-19 metadata fingerprint.

These statistics describe variation caused by selecting different anchor subsets while holding corpus, trained vectors, target set, and configuration fixed. The sample standard deviation and observed range are not corpus-sampling uncertainty, confidence intervals, significance tests, or historical evidence of meaning change. The analysis does not vary anchor definitions, corpus composition, model family, or training randomness.
