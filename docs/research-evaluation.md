# Research CLI and calibrated drift evaluation

Run the unified entrypoint with the project environment.

```sh
uv run python -m research.cli --help
uv run python -m research.cli embeddings train --help
uv run python -m research.cli embeddings align --help
uv run python -m research.cli embeddings evaluate --help
uv run python -m research.cli semantic-change compute --help
uv run python -m research.cli semantic-change validate --help
uv run python -m research.cli projections build --help
uv run python -m research.cli contexts encode --help
```

The commands retain the options and artifact locations of their underlying workflows. Run
`make data-sample` before validating the starter corpus. Embedding commands also require
the relevant training and alignment artifacts. The evaluation command measures seed
stability and can retrain models.

## Calibrated context drift

```sh
uv run python -m research.cli semantic-change validate \
  --word king --word queen --period 1700s --period 1800s \
  --permutations 999 --min-authors 2 --min-context 20
```

The validator reads the starter metadata and raw PG-19 texts. Override these with
`--dataset` and `--raw-root`, and choose a destination with `--output`. Supply
chronological century labels and repeat `--word` for each target. The default output
is `data/processed/semantic-calibrated.json`.

For each target and adjacent period pair, the method pools context tokens by author,
normalizes each author independently, and calculates Jensen-Shannon divergence between
the equally weighted author distributions. It also reports the token-weighted divergence
and the difference from the author-balanced estimate. Books without exactly one identified
author are excluded. Authors appearing in both compared periods are excluded from that
pair's permutation test. The output records the remaining author counts and withholds
tests below the requested support thresholds.

The Monte Carlo test permutes author labels with fixed group sizes. Its p-value includes
the observed arrangement in the numerator and denominator. Benjamini-Hochberg adjustment
is applied across all tested word-period pairs in the invocation. The output records the
minimum attainable p-value, adjusted q-values and decisions at `--alpha`. Increase
`--permutations` when the attainable resolution is too coarse for the test family.

The test assumes independent, exchangeable authors under the null. Genre, publication
dates, unequal text coverage and corpus selection can violate that assumption. The
adjustment relies on the usual conditions for Benjamini-Hochberg control. The result
measures contextual association differences and does not establish a change in meaning
or significance of an embedding displacement.

The same command performs leave-one-author-out period prediction. Each fold excludes all
periods of the held-out author, builds equal-author training centroids, and predicts
using Jensen-Shannon distance. It reports fold predictions, balanced accuracy and a
training-majority baseline. Unsupported folds are omitted. This measures generalization
within the selected corpus and does not establish generalization to unseen genres.

## Context workflow

The bundled context baseline uses TF-IDF and shared per-word K-means clusters. It accepts
JSONL records with nonempty `word`, `period` and `text` fields. It records representative
contexts and period counts. The evaluation reports cosine silhouette when defined.

```sh
uv run python -m research.cli contexts encode --input contexts.jsonl --output encoded.json
uv run python -m research.cli contexts cluster --input encoded.json --output clustered.json --clusters 2
uv run python -m research.cli contexts evaluate --input clustered.json --output evaluation.json
```

The clusters are exploratory and their generated labels are prominent terms. Silhouette
does not validate linguistic senses. These commands do not require pretrained weights.
