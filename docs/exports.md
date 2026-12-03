# Exports

## Comparison and research exports

The `/compare` page exports the current frequency series as CSV, the selected words and period as a JSON configuration, and the visible chart as SVG or 2× PNG. The JSON configuration records metric definition, period token denominators, dataset fingerprint, sample limitations, share URL, and PG-19 source citation.

The `/concordance` page exports currently loaded search results as CSV or JSON. Both formats include the active query and period filter, source-book links, stable passage IDs, original UTF-8 byte offsets, and the dataset fingerprint. The JSON also records the loaded result count and whether additional pages are available. Load further pages before exporting them if they should be included.

The `/research` page exports its current artifact catalog as JSON. It records dataset version, model and alignment coverage, available sensitivity and benchmark results, and recent run status. Exported run entries omit local command lines and error text.

## Parquet frequency table

Run `make export-parquet` after building the starter. The command writes a Zstandard-compressed Parquet table to `data/exports/word-period-frequencies.parquet`. Each row is an observed term-period frequency from the current local starter, with raw count, eligible-token denominator, token-weighted rate, book support, observed source-year range, dataset hashes, processing/sample provenance, metric definition, and source citation.

The default export contains only term-period rows present in the starter's observed counts; it does not create zero rows for missing terms or periods. To select periods or exact indexed terms, run for example:

```sh
uv run --locked python scripts/export_parquet.py --period 1800s --term love --term nature
```

Use `--input` and `--output` to select different artifact and destination paths. Exports are generated from the local starter, not downloaded or uploaded by the app.
