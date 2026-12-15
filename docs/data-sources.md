# Data sources

## PG-19

PG-19 is the primary source. The builder retrieves `metadata.csv` and book text objects directly from the official public Google Cloud Storage bucket documented by [google-deepmind/pg19](https://github.com/google-deepmind/pg19). Metadata fields used here are the book identifier, short title, source-reported publication date, and Project Gutenberg book link. Text objects are selected from the official `train`, `validation`, or `test` prefixes; the chosen split is retained in the manifest.

The starter profile is descriptive. It uses a deterministic sample across the official splits and does not claim held-out predictive evaluation. A completed sample build selected 27 books and analyzed 1,781,310 tokens; the selection allows up to five available books per publication century, and the 1400s bin contained only two. Counts can change if source metadata or public objects change.

PG-19 documents removal of Gutenberg boilerplate and replacement of some offensive discriminatory vocabulary with placeholder tokens. Lexicon Atlas preserves the downloaded source object and excludes angle-bracket placeholder strings identified by the builder's placeholder rule from ordinary tokenization. Placeholder handling has not been exhaustively verified against the complete corpus because the full corpus is not processed by this profile.

## Project Gutenberg

Passage links point to the Gutenberg ebook identifier carried in PG-19 metadata. No additional biographical or subject metadata is inferred in the starter profile. Source publication dates are retained as reported and may not be the date when a passage was first written.

The PG-19 repository code and metadata are distributed under the [Apache License 2.0](https://github.com/google-deepmind/pg19/blob/master/LICENSE). This does not grant rights to the underlying books, whose status can vary by jurisdiction and title. Downloaded texts are therefore kept out of Git; consult source records before redistributing text.

## External corpora

No other corpus is mixed into the initial profile. Corpus integrations record each source's version, date convention, sampling frame, and denominator separately.

See [External corpus adapters](external-corpus-adapters.md) for the optional
source contracts, provenance requirements, and rules for keeping denominators
separate.
