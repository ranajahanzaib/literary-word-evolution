# Analytical storage

The exporter creates a versioned collection of Zstandard Parquet tables and a DuckDB database with the same rows. The SQL definitions live in [analytical_schema.py](../scripts/analytical_schema.py). The database is intended for local analytical queries.

## Build and query

```sh
uv run --locked python scripts/export_analytical.py --output data/exports/analytical-starter
uv run --locked python scripts/query_analytical.py data/exports/analytical-starter/analytics.duckdb \
  "SELECT period, raw_count, per_million FROM word_frequencies WHERE term = 'love' ORDER BY period"
```

The default input is the starter artifact. Use `--statistics PATH` to select a versioned full-statistics directory, including a clearly labeled partial-corpus directory. This reads its book and frequency shards. The exporter preserves the input profile and fingerprint. An existing output directory is never overwritten. Large exports require space for staging, Parquet and the database.

For a matching starter profile, optionally supply `--semantic PATH`, `--models MODEL_ROOT`, and `--projection PATH` to include semantic neighbors, drift, aligned vectors, alignment diagnostics and projection points. Their dataset fingerprints must match the primary source. `--runs PATH` reads the research journal as events without exporting command arguments. `--collocations PATH` reads the all-target SQLite index. Its independent fingerprint is retained on each collocation row, so its counts must not be assumed to describe the primary dataset.

`--concordance PATH` imports the sentence passages from a SQLite concordance index after verifying every indexed book checksum against the primary source. When provided, these passages replace the starter excerpts.

The query command opens the database read-only, disables external file access, accepts one SELECT statement and bounds returned rows with `--limit`. Python callers can use `scripts.query_analytical.query`.

## Tables

| Table | Contents |
| --- | --- |
| books | Source book identifiers, titles, reported years, checksums and token counts |
| authors | Catalog contributor identifiers and roles |
| book_authors | Book-to-contributor links and roles |
| documents | Source document identities and processing status |
| passages | Source-linked excerpts and half-open UTF-8 byte offsets |
| vocabulary | Normalized terms and term types; original forms remain null when unavailable |
| periods | Period token and book denominators |
| corpus_statistics | Corpus support by period |
| word_frequencies | Counts, book support and rates per million eligible tokens |
| document_frequencies | Nonzero document-level term counts when available |
| collocations | Window counts, association metrics, support and source evidence |
| embeddings | Aligned vectors with model and reference period |
| alignment_runs | Alignment diagnostics by model and period |
| semantic_neighbors | Ranked cosine neighbors |
| semantic_drift | Adjacent-period displacement and turnover |
| projection_points | Coordinates by projection and method |
| context_clusters | Context group labels, prevalence, evidence and annotations |
| author_statistics | Author-period book and token totals, vocabulary size and mean book MATTR |
| research_runs | Research journal events |
| dataset_manifests | Dataset provenance and table availability |

Each table has a Parquet directory under `parquet/`. Large period-based tables are partitioned by period. Read partitioned files with Hive partitioning enabled. Empty tables retain their declared schema. The manifest reports availability and row counts; an unavailable table does not imply a measured zero. Full-statistics input currently supplies book and aggregate counts, without document-level term counts or catalog authors.

An optional `--supplement DIRECTORY` imports missing tables such as context clusters. Its `manifest.json` must contain `schema_version`, the matching `dataset_fingerprint`, and a `tables` list. Each listed table must have a `TABLE/data.parquet` file with exactly the declared columns. Existing populated tables cannot be replaced.
