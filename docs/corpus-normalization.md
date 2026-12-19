# Corpus normalization and duplicate review

The Rust CLI preserves source text and uses half-open UTF-8 byte offsets. Build it
with `make rust-build`. The commands below read local files.

## Segment a book

```sh
target/release/lexicon text segment --path data/raw/pg19/train/123.txt --book-id 123 > /tmp/book.json
```

The output contains the original text, NFC normalized text, a byte offset map, and
chapter, paragraph, sentence and token records. IDs include the book and source
byte range. Chapter headings are detected where recognizable. Paragraphs use blank
lines and chapter boundaries. Sentence boundaries use punctuation heuristics and
can split abbreviations. Source offsets refer to the original file, including
Gutenberg framing.

Recognized Gutenberg start and end markers bound the analyzed body. Placeholder
tags are replaced with whitespace and their source ranges are reported. OCR
candidates include replacement characters, unusual symbol runs and line break
hyphenation. Language detection reports a code and confidence where available.
These are estimates of the text content, independent of catalog language metadata.

Case folding is enabled by default. Pass `--case-sensitive` to retain case in the
analysis form. Optional mappings accept UTF-8 TSV files with two columns, the
observed form and its analysis form. Empty lines and lines beginning with `#` are
ignored. Duplicate keys are rejected.

```sh
target/release/lexicon text segment --path book.txt --book-id 123 \
  --variants variants.tsv --lemmas lemmas.tsv > /tmp/book.json
```

For example, a variant mapping can group `colour` with `color`. Lemma mappings
are applied after variant mappings. Each token retains its normalized form and
source range. Mapping decisions are explicit and depend on the supplied lexicon.

## Review duplicate candidates

```sh
target/release/lexicon corpus deduplicate --root data/raw/pg19 \
  --near-threshold 0.85 --shingle-size 5 --passage-min 8 > /tmp/duplicates.json
```

The report includes source checksums, exact matches, near matches, possible repeated
editions with matching normalized titles, and suggested exclusions. Near matching
uses deterministic MinHash bands to find candidates and verifies their token
shingle Jaccard similarity. Candidate selection can miss matches. Passage reports
identify repeated normalized sentences within source lines and include byte ranges.
Passage reporting is optional and can require substantial memory on large corpora.

Review the suggestions before use. Remove unwanted entries from
`suggested_exclusions` in a copy of the report. Every retained suggestion must point
to a directly matched representative. Source files are never removed.

```sh
make statistics-full STATISTICS_ARGS="--duplicate-report /tmp/reviewed-duplicates.json"
make concordance-full CONCORDANCE_ARGS="--duplicate-report /tmp/reviewed-duplicates.json"
```

These builders require their normal ingestion manifest. The report must match its
metadata checksum and each selected source checksum. A suggestion is applied only
when its representative is also in the selected analysis. The report checksum
is included in the artifact configuration and fingerprint. Existing options for
exact duplicate exclusion remain available.
