# Optional external corpus adapters

PG-19 remains the primary corpus and the default for ingestion, training, and
serving. An external collection can be studied independently through the
contracts in `scripts/external_corpus.py`. Potential sources include COHA,
Google Books Ngrams, English Historical Books, Standard Ebooks, and additional
Gutenberg collections. Each integration requires its own access and rights
review. No external source is downloaded or enabled by the default workflow.

## Contract

Every adapter implements `manifest()` and returns an immutable
`CorpusManifest`. Record the following before exposing observations.

| Field | Meaning |
| --- | --- |
| `source_id`, `revision` | Stable source identity and the release or snapshot revision. |
| `snapshot_sha256` | Lowercase SHA-256 of the exact source snapshot or a canonical inventory of its files. Document the inventory format if used. |
| `date_basis` | Publication, edition, translation, digitization, or unknown. Preserve the source's reported date and avoid inferring missing years. |
| `sampling_frame` | Included collections, exclusions, selection rules, and known coverage gaps. |
| `counting_method` | Tokenization, case handling, count definition, and n-gram length where applicable. |
| `license_reference`, `access_notes` | Source terms or a record of the applicable agreement and access conditions. Keep credentials and private agreement contents outside the manifest. |
| `redistribution` | Permitted, restricted, or unknown for the intended material. Review terms before exporting data. |

The manifest fingerprint covers all fields, including the snapshot digest.
Adapters must verify the snapshot against the declared digest before yielding
records. The contract checks digest format and compares manifests; it does not
fetch sources, verify rights, or enforce access controls.

Implement either or both of these capabilities.

- `DocumentAdapter.iter_documents()` yields `Document` records with a stable
  source-local ID, text, reported date, optional year, and optional source URL.
  Unknown values are `None`. Preserve source IDs and retain original metadata
  alongside any derived artifacts. Validate ID uniqueness during ingestion.
- `FrequencyAdapter.iter_frequencies()` yields `Frequency` records with a term,
  inclusive year range, integer count, positive denominator, and denominator
  kind. Token counts use eligible tokens, document counts use documents
  containing the term over eligible documents, and n-gram counts use eligible
  opportunities for the declared n-gram length. Use a separate stream for each
  counting method. A source providing only normalized rates cannot be converted
  to counts without its original denominators.

Pass frequency streams through `validate_frequencies` to reject duplicate
term-period pairs and inconsistent denominators within a period. Missing rows
are unknown unless the source explicitly guarantees complete coverage and
defines omitted rows as zero. The validator retains keys in memory, so large
adapters may need an equivalent disk-backed validation step.

## Isolation and comparison

Store artifacts under a source ID and manifest fingerprint, separately from
PG-19 artifacts. Carry the manifest with every export and derived result.
`require_same_corpus` rejects different fingerprints for operations requiring
one corpus. It also rejects different releases of the same source.

For cross-source research, compute each series independently and display its
date basis, sampling frame, count definition, and denominator alongside it.
Review differences before interpreting a comparison. Do not pool counts or
average rates across sources without an explicit, documented harmonization
method and a new derived manifest identifying every input. Document-level
predictive evaluation also needs independent, leakage-resistant partitions.

## Example and integration

Run the synthetic example locally.

```sh
python3 -m scripts.external_corpus_example
python3 -m unittest discover -s tests -p 'test_external_corpus.py'
```

The example implements both capabilities from two invented documents. For a
real source, implement the applicable protocol, verify the source snapshot,
validate records, and write source-specific artifacts with their manifest.
Test missing dates, duplicate IDs or terms, denominator changes, and rights
restrictions before enabling a consumer. Aggregate-only sources cannot supply
passages or train text embeddings. The existing PG-19 builders and API do not
automatically ingest these adapters.
