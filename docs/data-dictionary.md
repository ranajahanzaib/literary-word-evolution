# Starter data dictionary

The generated `data/processed/starter.json` contains three top-level keys.

## `dataset`

| Field                       | Meaning                                                                                                                                                                                                |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`, `profile`, `source` | Dataset identity, execution profile, and source repository.                                                                                                                                            |
| `revision`                  | Source snapshot and checksum policy.                                                                                                                                                                   |
| `metadata_sha256`           | SHA-256 of the exact downloaded metadata file.                                                                                                                                                         |
| `dataset_fingerprint`       | SHA-256 of the metadata revision, sampling limit, tokenizer pipeline, and selected book identifiers, dates, splits, and source-text hashes. Used to detect stale derived model and analysis artifacts. |
| `generated_at`              | UTC time when this artifact was built.                                                                                                                                                                 |
| `sample_rule`               | Deterministic selection rule and configured per-century limit.                                                                                                                                         |
| `processing`                | Token-count pipeline identifier, cache schema, and software versions used by the builder.                                                                                                              |
| `date_note`                 | Warning about source-reported dates and sample representativeness.                                                                                                                                     |
| `book_count`, `token_count` | Measured documents and analyzed unigram tokens.                                                                                                                                                        |
| `books[]`                   | Selected source document metadata and checksum.                                                                                                                                                        |

Each book includes `id`, `title`, `year`, official `split`, Gutenberg `source_url`, text `sha256`, and measured `tokens`.

## `periods[]`

Each observed publication-century bucket has a label, eligible unigram token denominator, and number of sampled books. A century without an eligible sampled document is not emitted.

## `analyses`

Keys are case-folded unigrams or contiguous two- and three-token phrases. Phrase entries are retained when they occur at least five times in the selected sample. Each value contains a sparse `counts` mapping from period to raw `count` and `books_containing`, plus bounded `passages`. Missing period keys are expanded to observed zeros in the API. The API adds the period token denominator and frequency per million.

Phrase passages are found on demand from raw source files. A missing passage is not evidence that a phrase was absent from the corpus.
