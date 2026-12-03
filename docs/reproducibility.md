# Reproducibility

## Build the starter profile

```sh
pnpm install --frozen-lockfile
python3 scripts/build_starter.py
```

The default sample limit is five books per publication century; it can be changed with `python3 scripts/build_starter.py --sample-per-century N`. The book identifier is sorted by the SHA-256 digest of `lexicon-atlas-pg19-v1:{book_id}` within each publication-century bin. The builder checks the three official split prefixes to find each source object, verifies the downloaded size and Google Cloud Storage ETag when available, and records the SHA-256 of every selected text and the exact metadata file. A separate dataset fingerprint covers that metadata hash, the sample limit, tokenizer pipeline, and exact selected book IDs, dates, splits, and raw-text hashes so changing the sample invalidates derived artifacts even when the metadata CSV is unchanged.

Frequency bins and publication-year bounds are independently configurable with `--period-width-years`, `--year-from`, and `--year-to`. The built artifact records the configured width, requested range, and observed book-year range. These analysis settings are separate from the source-data fingerprint; model periods are configured independently as century or adaptive groups.

Downloads are written to `data/raw/pg19/` via temporary `.part` files and reused only when their size and ETag match the current object. The output artifact is regenerated under `data/processed/`. Per-book unigram counts are cached under `data/intermediate/pg19-token-counts/`, keyed by raw source SHA-256 and the explicit `TOKEN_COUNT_PIPELINE` identifier in the builder. A source or tokenizer-pipeline change invalidates that book's cached counts. The artifact records the pipeline identifier and tokenizer crate version. Derived phrases, passages, and aggregate statistics are rebuilt each run. These generated directories are excluded from Git.

The Make targets for starter ingestion, embedding training and alignment, semantic analysis, PPMI analysis, and seed sensitivity wrap their child commands with `scripts/run_experiment.py`. The wrapper appends a start event and a terminal exit status to `data/manifests/research-runs.jsonl`. The `/research` page reads this append-only journal and the model/data manifests. Direct script invocations are not included in the execution history. Generated run history stays local with other artifacts.

## Frequency calculation

Unigrams and contiguous phrases are case-folded. For each observed century, token-weighted frequency per million is:

```text
word or phrase count / eligible unigram token count * 1,000,000
```

The denominator is the full eligible unigram token count in that century's selected books, regardless of whether the target is a unigram or phrase. Book prevalence counts source documents containing the target. Periods with books but no occurrence are zero; periods with no sampled book are absent.

For unigrams, the artifact keeps per-book token counts aligned to `dataset.books`. The book-balanced rate is the arithmetic mean of each sampled book's per-million rate, so a short book has equal weight to a long book. Where at least five books are present, the API estimates a 95% percentile interval from 2,000 whole-book bootstrap resamples (replacement within the period). The PRNG seed is the first four big-endian bytes of SHA-256 over `lexicon-atlas-document-bootstrap-v1:{period}:{word}`; a zero seed uses `0x6D2B79F5`. Resampling uses xorshift32 and linear interpolation between sorted quantiles. With fewer than five books the API withholds bounds. This interval describes between-book resampling variation in the selected sample only; it is not a population confidence interval and does not model sample selection or date uncertainty.

## Provenance in the application

The exported frequency CSV carries the dataset name, profile, source, sample rule, generation time, and date note beside the selected series, along with token-weighted and book-balanced rates, book support, any estimated interval, and its status. Each passage links to its PG-19 Gutenberg book identifier. The local artifact includes the source checksum manifest.
