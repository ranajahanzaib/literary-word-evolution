# Lexicon Atlas

**Every word has a history.**

Lexicon Atlas is a digital humanities research application for studying corpus-observed word frequency, semantic drift, and historical passage evidence from PG-19. The real-data starter downloads a deterministic, century-stratified sample from the official PG-19 public bucket, computes frequencies from the source texts, and indexes linked sentence passages.

> PG-19 is a historically selected literary corpus, not a representative sample of language use. A change in frequency does not establish a change in meaning.

![Lexicon Atlas Word Observatory](docs/screenshots/overview.png)

## Showcase

| Multi-word comparison                                                                                            | Semantic Atlas                                                                              |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| ![Multi-word frequency comparison](docs/screenshots/compare.png)                                                 | ![Semantic Atlas PCA trajectory and neighbors](docs/screenshots/semantic-atlas.png)         |
| _Compare 2–5 terms across sampled centuries with document-bootstrap intervals and corpus coverage denominators._ | _Explore per-word PCA trajectories and nearest aligned embedding neighbors across periods._ |

| Historical Concordance (KWIC)                                                                      | Source Book Reader                                                                      |
| -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| ![Historical Concordance search](docs/screenshots/concordance.png)                                 | ![Source Book Reader](docs/screenshots/book-reader.png)                                 |
| _Search exact words, phrases, or prefixes with byte-range provenance and Project Gutenberg links._ | _Inspect catalog metadata, lexical diversity (MATTR), and paginated source paragraphs._ |

| Research Register                                                                         |
| ----------------------------------------------------------------------------------------- |
| ![Research Register](docs/screenshots/research.png)                                       |
| _Inspect completed local training runs, alignment diagnostics, and dataset fingerprints._ |

## Start locally

Requirements: Node.js 22 or newer, pnpm, stable Rust with Cargo, Python 3.12 or newer, and uv.

```sh
pnpm install
uv sync --locked
python3 scripts/build_starter.py
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000). The starter builder obtains official metadata and raw text objects from the [PG-19 repository and public bucket](https://github.com/google-deepmind/pg19). Its deterministic sample selects up to five books per publication century across available official splits; early centuries may have fewer available titles. The Corpus page reports the exact coverage of the built profile. Downloads are resumable; generated files are kept outside Git. By default, frequency bins are calendar centuries. Choose annual, decade, 25-year, 50-year, or century bins and an optional publication-year range independently of embedding periods with, for example, `make data-sample STARTER_ARGS="--period-width-years 10 --year-from 1450 --year-to 1919"`. The built artifact records configured frequency width, requested range, and observed date range. The build writes corpus statistics to `data/processed/starter.json` and a compressed, fingerprint-matched sentence/token concordance index to `data/indexes/concordance.json.gz`. `/books` provides a searchable inventory of sampled editions with verified author and language filters; `/books/{id}` reads paginated source paragraphs with text search, match highlighting, paragraph navigation, and adjustable reading size. `/authors` and `/authors/{id}` compare sample-scoped vocabulary, book coverage, and moving-average type-token ratio for cataloged authors.

For a broader, explicitly incomplete statistics profile, run `make statistics-full STATISTICS_ARGS="--allow-incomplete"`. This builds unigram counts from verified PG-19 source texts and writes a fingerprinted SQLite checkpoint plus Parquet exports under `data/processed/full-statistics/`. The current local run covers 28,751 of 28,752 metadata records (1.97 billion tokens); one source object contains invalid NUL bytes and is excluded. The API can query this profile with `GET /api/v1/words/{word}/frequency?profile=partial-corpus`; each response labels the profile incomplete, includes its source fingerprint and denominators, and reports exclusions. This profile provides frequency counts only: it does not include the full-corpus concordance or semantic models. See [implementation status](docs/implementation-status.md) for verified scope and remaining work.

To build the starter analysis, run `make data-sample`. Set up and run the web app with `make setup` and `make dev`.

Export the observed word and phrase frequency table as compressed Parquet with `make export-parquet`. The default output is `data/exports/word-period-frequencies.parquet`, which stays outside Git. Use `UV_CACHE_DIR=/path/to/cache make export-parquet` if the default local cache directory is not writable. Add repeated `--period` or `--term` options to `scripts/export_parquet.py` to select represented periods or exact indexed terms.

Train the three period-specific embedding families with `make train-sample`; this compatibility profile keeps century slices. To merge neighboring slices until each training period reaches the configured corpus support, run `make train-adaptive-sample`, followed by `make semantic-adaptive-sample`. Adaptive models and the derived semantic atlas are stored separately at `data/models/pg19-adaptive-starter/` and `data/processed/semantic-atlas-adaptive.json`; they do not replace the century artifacts used by existing sensitivity workflows. The training manifest records each adaptive period's source centuries, book count, and token count. Adaptive frequency counts are aggregated over those same source centuries; frequency bin settings remain independent. The existing `make align-sample` and `make semantic-sample` commands continue to use the century-based models. Model artifacts remain local under `data/models/`.

The semantic sensitivity scripts can also use adaptive models. Set `LEXICON_MODEL_ROOT=data/models/pg19-adaptive-starter`; for analyses that compare against the saved semantic atlas, also set `LEXICON_SEMANTIC_ATLAS_OUT=data/processed/semantic-atlas-adaptive.json`. Set `LEXICON_EVALUATION_OUT` to save results under a profile-specific filename. For example:

```sh
LEXICON_MODEL_ROOT=data/models/pg19-adaptive-starter \
LEXICON_SEMANTIC_ATLAS_OUT=data/processed/semantic-atlas-adaptive.json \
LEXICON_EVALUATION_OUT=data/processed/semantic-held-out-documents-adaptive.json \
uv run python research/evaluation/held_out_documents.py --candidate-limit 100
```

Build the separate sentence-window PPMI and Jensen–Shannon context baseline with `make distributional-sample`; it appears in the Semantic Atlas beside embedding displacement. See [the distributional method](docs/distributional-analysis.md) for its support thresholds and limitations.

Build cached PCA and seeded UMAP coordinate spaces shared across multiple target words and their period-specific neighbors with `make projections-sample`. By default this uses the 100 most frequent words in the saved semantic atlas and stores a fingerprinted artifact under `data/processed/projections/`. Pass repeated `--word` options or choose one method with `--method pca` or `--method umap` when running `uv run python research/projections/build.py` directly. These display coordinates are exploratory; semantic displacement remains measured in the original aligned vectors.

Measure embedding sensitivity to training randomness with `make semantic-stability-sample`. It reuses the saved seed and trains two additional seeds under the saved configuration; the output reports between-seed spread, not corpus uncertainty or statistical significance.

Measure sentence-partition sensitivity with `make semantic-split-half-sample`. It creates five deterministic, balanced sentence partitions within every book, holds the model seed fixed, and compares aligned drift plus same-period neighbor overlap across the halves. This tests sentence-sample sensitivity while retaining the book mix; it is not held-out-book or author generalization.

Measure sensitivity to shared-space alignment anchors with `make semantic-alignment-sensitivity-sample`. It refits target-excluded alignments over 10 deterministic subsets containing 80% of the shared anchors and records per-target displacement variation.

Measure semantic estimate sensitivity to the sampled books with `make semantic-balanced-resampling-sample`. It resamples the observed number of books with replacement within each century bin, holds training configuration and seed fixed, and rebuilds the period embeddings and alignments for 10 replicates. Because bins have only two to five books and the run uses 10 replicates, these are coarse empirical resampling distributions, not calibrated confidence intervals. Details are in [the balanced resampling method](docs/balanced-resampling.md).

Measure leave-one-book-out omission sensitivity with `make semantic-held-out-documents-sample`. It omits each of the 27 sampled books from its period's training corpus in turn, retrains that period embedding, and compares target displacement with the full-sample baseline. This records document influence; it is not a predictive held-out test, and the starter includes PG-19 train and validation split documents.

Measure period-size sensitivity with `make semantic-period-size-sample`. It trains on nested deterministic 25%, 50%, and 75% sentence samples within each sampled book, keeping the book mix, training seed, and model settings fixed. Scales without enough shared alignment anchors are reported as not estimable.

To evaluate a separate external benchmark, run `make semeval-2020-data` to fetch and verify the [official SemEval-2020 English test package](https://www.ims.uni-stuttgart.de/en/research/resources/corpora/sem-eval-ulscd/), then run `make semeval-2020-sample`. The fetcher checks the archive SHA-256 and writes a local provenance manifest. This reports an unsupervised context-distribution baseline against the official graded annotations. The dataset is available for non-commercial research and remains local; its score is not combined with PG-19 results. See [docs/evaluation.md](docs/evaluation.md) for benchmark periods, method, and limits.

## Current research profile

- Corpus source, official split, source URL, publication year, byte checksum, and token totals are retained for each sampled book.
- Frequencies are case-folded token counts normalized per million tokens within each represented century.
- Concordance snippets come from the sampled source text and link to the corresponding Gutenberg book record.
- The concordance exports currently loaded, period-filtered passage references as CSV or JSON, with stable IDs, original byte ranges, source links, and dataset provenance; exports state when more matches remain to load.
- `/compare` plots two to five supported words over the same sampled periods. Switch between raw counts and token-normalized rates; the chart shows document-bootstrap 95% intervals when five or more books support resampling, and the table reports denominators, prevalence, and period-filtered source passages. Word and period choices are shareable in the URL; CSV, JSON configuration, standalone SVG, and 2× PNG exports include corpus provenance.
- Empty periods are omitted. No smoothing is applied.
- The Methodology page describes preprocessing and the limits of the starter profile. Book reader paragraph positions are ordinal offsets in the cleaned plain text; page numbers are not supplied or inferred.
- Chart calculations, encodings, accessible alternatives, and unimplemented visualization modes are documented in [the visualization methodology](docs/visualization-methodology.md).
- Sentence-window collocations report normalized PMI by period and let readers inspect the sampled source sentences behind each association.
- The `/research` register reports completed local model and analysis artifacts, configurations, alignment diagnostics, and dataset fingerprint status. It does not represent a job queue or hosted run manager. `/settings` stores the selected theme and reduced-motion preference in the current browser; dark mode is the default.
- The Semantic Atlas includes a period-aware constellation for current, compared, persistent, gained, and lost model neighbors. Similarity weights its links; select a term to inspect its model scores, a source passage, and its own trajectory. Trajectory points are keyboard-selectable. The table view exposes the same relationships without requiring the SVG interaction.
- The research register exports its visible artifact catalog and dataset provenance as a JSON manifest; exported run records omit command lines and error text.

The starter includes trained period embeddings, shared-vocabulary alignment, and an exploratory semantic atlas generated from the sampled corpus. Semantic Atlas targets must occur in at least two distinct sampled books in every period; 300 target words currently meet that rule and model coverage. Frequency estimates include token-weighted and book-balanced rates; document-bootstrap bounds are computed only for periods with at least five books, so the 1400s interval is withheld. Semantic measurements include three-seed, sentence-split-half, anchor-subset, book-resampling, leave-one-book-out, and period-size sensitivity diagnostics, plus frequency-matched controls. The book-resampling results use 10 coarse replicates; some smaller period-size runs remain unestimable under the current 100-dimensional alignment requirement. Author-level uncertainty and predictive held-out-book evaluation remain unavailable. Semantic outputs are explicitly marked exploratory.

## Architecture

```text
Official PG-19 metadata + split text objects
                 │
                 ▼
       scripts/build_starter.py → Rust lexicon tokenizer
   resumable raw files → lexical counts
                 │
                 ▼
     data/processed/starter.json
          │              │
          ▼              ▼
    Go API :8080    Next.js routes
          │              │
          └──────┬───────┘
                 ▼
      evidence-linked research UI
                 ▲
                 │
   Gensim models → Procrustes alignment
                 │
                 ▼
 data/processed/semantic-atlas.json
```

Raw and generated corpus artifacts live under `data/` and are git-ignored. Re-run the builder to create them locally. The server route returns an explicit setup error if the artifact is missing.

## Data source and citation

PG-19 is derived from Project Gutenberg and includes train, validation, and test partitions with book metadata. This starter selects examples across official partitions for descriptive exploration; it does not use them for predictive evaluation. Read the [PG-19 documentation](https://github.com/google-deepmind/pg19), [TensorFlow Datasets catalog](https://www.tensorflow.org/datasets/catalog/pg19), and the app's `/methodology` page before interpreting results.

## Development

```sh
pnpm lint
pnpm build
```

The generated `data/processed/starter.json` is needed at runtime for corpus-backed observations. It is intentionally not checked in.

Run `pnpm e2e` to exercise the real-data browser workflow in Chromium. It requires the starter corpus and trained/aligned semantic artifacts; build them with `make data-sample`, `make train-sample`, `make semantic-sample`, and `make distributional-sample` first. The CI browser job creates these artifacts before running the workflow.

The Rust CLI provides direct corpus import, statistics, concordance, and collocation index builds. See the [corpus processing guide](docs/corpus-processing.md) for commands and options. It downloads official GCS objects and validates the local raw snapshot and starter artifact as part of `make data-sample`; Rayon counts book documents concurrently. Inspect or validate source files separately with `make corpus-inspect` and `make corpus-validate`; these write ignored manifests under `data/manifests/`. Use `make artifact-validate` to rerun the generated-artifact checks.

Use `make preprocess` for the starter corpus pipeline, `make analyze` for sample embeddings and semantic/distributional analyses, `make demo` to prepare the starter data and web production build, and `make test` for Rust, Python-data, and Go API tests. The research workspace includes a `Ctrl/Cmd+K` command palette, local recent-search history, persistent word bookmarks, and saved comparison sets; these preferences remain in the browser. The starter commands do not imply full PG-19 coverage.

Run `make data-full` to sequence full raw acquisition, resumable unigram statistics, the sentence concordance index, and creation of a checksum-bound full-corpus embedding profile. The ingester reuses a local object only when its manifest SHA-256, byte count, and UTF-8 validation still match; pass `INGEST_ARGS="--refresh"` to re-fetch cached objects, or `INGEST_ARGS="--ids 41859"` to retry selected identifiers. Downstream full-corpus stages require a complete ingestion manifest by default. For explicitly labeled partial statistics, run `make statistics-full STATISTICS_ARGS="--allow-incomplete"`; a partial artifact must not be presented as complete PG-19 coverage. Use `make train-full` to train adaptive period models from a complete profile; completed model/period pairs are checkpointed and can be reused with matching inputs. `FULL_TRAINING_ARGS` exposes model settings, including the default one-million-word vocabulary-build cap. Full training can require substantial disk space, memory, and runtime; it is not needed to launch the starter app. Build the optional all-target collocation index with `make collocations-index`; contextual analyses remain separate. For resumable associations on selected words, run `make collocations-full COLLOCATION_TARGET=love`. The concordance page offers the starter sample by default and a full-corpus profile when a complete local SQLite index is present; the Go API validates index provenance and source checksums while serving results. See [the corpus processing guide](docs/corpus-processing.md) for scope, worker limits, and completion semantics.

Run `make train-sample` to train period-specific embeddings, then `make semantic-sample` to align all three model families and write the exploratory semantic atlas. The web app reads that generated artifact at `/semantic-atlas`. To run the Go API, use `make dev-api`; it listens on `127.0.0.1:8080` by default. The Next.js API routes can proxy to it when `LEXICON_API_URL=http://127.0.0.1:8080` is set. Run Python and Go checks with `make test-data` and `make test-api`.

The Go API contract is in [apps/api/openapi.yaml](apps/api/openapi.yaml), with usage and formula notes in [docs/api.md](docs/api.md). [docs/implementation-status.md](docs/implementation-status.md) summarizes supported features and current limitations.

Use the [pipeline configuration guide](docs/pipeline-config.md) for versioned starter and full-corpus presets.

For a containerized app and API using prebuilt local artifacts, follow [the deployment guide](docs/deployment.md). Compose keeps the dataset on the host and mounts it read-only into both services; it does not download the corpus or train models at startup.

## Data Rights

PG-19 texts, Project Gutenberg records, SemEval benchmark data, and third-party dependencies have separate terms. Corpus and benchmark files are not included in this repository; obtain and use them according to their source licenses and terms. Public-domain status may vary by title and jurisdiction.

## License & Custom Work

[![Hire me](https://img.shields.io/badge/Open%20to%20work-work%40withrana.com-brightgreen)](mailto:work@withrana.com) [![LinkedIn](https://img.shields.io/badge/LinkedIn-workwithrana-0A66C2?style=flat&logo=linkedin&logoColor=white)](https://www.linkedin.com/in/workwithrana)
[![Upwork](https://img.shields.io/badge/Upwork-Hire%20Me-14A800?style=flat&logo=upwork&logoColor=white)](https://www.upwork.com/freelancers/~01bbcf6edb91a8df5f)
[![Contra](https://img.shields.io/badge/Contra-Hire%20Me-000000?style=flat)](https://contra.com/ranajahanzaib/)

**License:** MIT, see [LICENSE](LICENSE). Free for personal, academic, and commercial use.

**Author:** Rana Jahanzaib

**Need this built for your stack?** Email me what you're working on: work@withrana.com

### Analytical storage

Export and query the versioned Parquet and DuckDB tables using the [analytical storage guide](docs/analytical-storage.md).

See [Research CLI and calibrated drift evaluation](docs/research-evaluation.md) for evaluation commands and limitations.

See [Contextual usage lab](docs/contextual-usage.md) for optional encoding and annotation workflows.

See [Corpus normalization and duplicate review](docs/corpus-normalization.md) for source mapping and optional analysis exclusions.
