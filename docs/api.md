# API

The read-only Go service serves the locally generated corpus and semantic artifacts. Its OpenAPI 3.1 contract is [apps/api/openapi.yaml](../apps/api/openapi.yaml).

Run it from the repository root with `make dev-api`; it listens on `127.0.0.1:8080` by default. Set `ATLAS_API_ADDR` to change the bind address and `LEXICON_DATA_DIR` to select the data directory. Build the PG-19 profile first with `make data-sample`. The Next.js app can use the Go service by setting `LEXICON_API_URL=http://127.0.0.1:8080` before starting the web process; without this setting, its routes read the same on-disk artifacts directly.

The API allows 120 requests per minute per remote IP by default. Set `ATLAS_API_RATE_LIMIT_PER_MINUTE` to change the limit; `0` disables it. The API returns `429` with `Retry-After` and `RateLimit-*` headers when a client exceeds its window. The limiter keys on the socket peer address and does not trust forwarded-IP headers. Set `ATLAS_API_CORS_ORIGINS` to a comma-separated allowlist of browser origins, such as `https://atlas.example,https://research.example`; leave it unset to omit cross-origin access headers. An explicit `*` allows any origin, and credentials are not enabled. Configured allowlists reject unlisted origins.

Handlers have a 30-second deadline by default; set `ATLAS_API_REQUEST_TIMEOUT` using Go duration syntax from `1ms` to `5m`. A timed-out request returns a structured `503` and cancels its context. Concordance checks cancellation while scanning indexed candidates; phrase lookup and collocation scans check between source sentences. The API also caps request targets at 2,048 bytes, prefix-search queries at 100 bytes, word and phrase path values at 100 bytes, and collocation targets at 80 bytes. Pagination, result counts, and collocation windows have per-endpoint upper bounds documented in the OpenAPI contract.

Successful JSON `GET` responses other than `/healthz` include a strong ETag containing the active dataset fingerprint and a hash of the response body. Responses up to 2 MiB can be cached for 60 seconds and revalidated with `If-None-Match`; a matching validator returns `304 Not Modified`. Error responses and larger representations remain `no-store`.

## Implemented endpoints

| Endpoint                                                                                                                        | Purpose                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`                                                                                                                  | API process health.                                                                                                                                                                                                                                                                                   |
| `GET /api/v1/corpus`                                                                                                            | Dataset provenance and observed period denominators.                                                                                                                                                                                                                                                  |
| `GET /api/v1/corpus/periods`                                                                                                    | Publication-century periods represented in the sample, with book and token support. Empty centuries are omitted.                                                                                                                                                                                      |
| `GET /api/v1/corpus/coverage`                                                                                                   | Year-level sample coverage and metadata-hash-matched local source-file inventory. Full-corpus exclusions are explicitly reported as uncomputed.                                                                                                                                                       |
| `GET /api/v1/models`                                                                                                            | Local training and alignment manifests with model coverage, configuration, diagnostics, and fingerprint compatibility status. Model binaries are not served.                                                                                                                                          |
| `GET /api/v1/experiments?limit=20&offset=0`                                                                                     | Paginated latest run statuses from the local research journal. Command arguments and process details are omitted.                                                                                                                                                                                     |
| `GET /api/v1/experiments/{id}`                                                                                                  | Latest recorded state of one UUID-identified local run, with dataset provenance and no command arguments or process details.                                                                                                                                                                          |
| `GET /api/v1/suggestions`                                                                                                       | Up to six frequent indexed words with precomputed passage evidence.                                                                                                                                                                                                                                   |
| `GET /api/v1/books?q=...&period=...&split=...&limit=...&offset=...`                                                             | Paginated catalog of sampled books with year, split, text-length, and title/identifier filters.                                                                                                                                                                                                       |
| `GET /api/v1/books/{id}`                                                                                                        | Metadata and dataset provenance for one sampled book.                                                                                                                                                                                                                                                 |
| `GET /api/v1/books/{id}/passages?q=...&limit=...&offset=...`                                                                    | Paginated source sentences for a sampled book, optionally searched by text; passages include stable IDs and original UTF-8 byte ranges.                                                                                                                                                               |
| `GET /api/v1/search?q=...`                                                                                                      | Sorted, bounded prefix search of indexed unigrams and phrases.                                                                                                                                                                                                                                        |
| `GET /api/v1/vocabulary?view=increasing&from=1500s&to=1900s&min_prevalence=2`                                                   | Rank unigrams by frequency change, total frequency, sample-observed start, or period distinctiveness. Filters include period range, occurrences, distinct-book prevalence, supported periods, token length, and stopword inclusion. `direction` remains an alias for the increasing/decreasing views. |
| `GET /api/v1/words?q=...&type=all&period=...&min_count=1&limit=50&offset=0`                                                     | Paginated catalog of indexed unigrams or phrases with corpus-derived frequency series and period support.                                                                                                                                                                                             |
| `GET /api/v1/concordance?q=...&profile=starter&mode=word&case_sensitive=false&context=80&year_from=...&year_to=...&book_id=...` | Search the starter sentence/token index, or select `profile=full-corpus` when a complete local SQLite index is present. Both modes verify candidate sentences against checksum-verified original text and return stable passage IDs, source byte ranges, filters, and bounded pagination.             |
| `GET /api/v1/words/{word}`                                                                                                      | Corpus frequency, document prevalence, and passages; phrase passages are read from local source text.                                                                                                                                                                                                 |
| `GET /api/v1/words/{word}/frequency?period=...`                                                                                 | Frequency series, denominators, document support, and uncertainty without passage payloads. Periods with no occurrence remain explicit zeros.                                                                                                                                                         |
| `GET /api/v1/words/{word}/collocations`                                                                                         | Sentence-window PMI/nPMI associations with book-linked evidence. Accepts `period`, `window` (1–20, default 4), and `limit` (1–50, default 12).                                                                                                                                                        |
| `GET /api/v1/words/{word}/neighbors?period=...&limit=12`                                                                        | Bounded model neighbors by represented century, with dataset compatibility status.                                                                                                                                                                                                                    |
| `GET /api/v1/words/{word}/trajectory`                                                                                           | Target-local projected positions by period; coordinates are not comparable between target words.                                                                                                                                                                                                      |
| `GET /api/v1/words/{word}/drift`                                                                                                | Exploratory cosine displacement and neighbor-turnover diagnostics with inferential status.                                                                                                                                                                                                            |
| `GET /api/v1/words/{word}/reliability`                                                                                          | Anchor-fit and frequency-matched control diagnostics with explicit limits on inference.                                                                                                                                                                                                               |
| `GET /api/v1/semantic/words/{word}`                                                                                             | One word's exploratory semantic artifact record.                                                                                                                                                                                                                                                      |
| `POST /api/v1/compare`                                                                                                          | Compare two to four indexed words over shared publication centuries; accepts an optional period selection and returns aligned frequency/support series without passages.                                                                                                                              |

Collocations count a context word at most once per sentence if it occurs within the configured token window of the target. PMI and normalized PMI use sentences as the sample space. Results require at least two co-occurrence sentences and are sorted by normalized PMI. They are descriptive sample associations; scores are not synonymy or semantic-change findings. The handler reads the selected local source books on demand, so response time grows with the selected period's source-text volume.

Word frequency points include token-weighted and book-balanced rates. A deterministic document bootstrap resamples whole books 2,000 times when at least five sampled books are available in a period; the 95% percentile bounds are omitted below that support threshold. This quantifies between-book resampling variation in the selected sample and does not correct sample selection or publication-date error.

Semantic routes require the Gensim numerical-backend check and reject model or semantic artifacts with fingerprints that conflict with the active starter. Artifacts without a fingerprint are labeled `version-unverified`. Reliability sensitivity records carry per-artifact statuses; several analyses cover only a limited candidate-word set, so unsupported targets are reported without substitute estimates. Neighbor similarities describe model associations, projected coordinates are target-local, and drift or reliability diagnostics are not calibrated evidence of historical meaning change.

Requests return structured JSON errors for invalid input, oversized request targets, absent vocabulary, missing artifacts, timeouts, disallowed origins, or rate-limit violations. The current starter service is read-only. Word, book catalog, passage, and experiment results are paginated with bounded `limit` and `offset` values. Model manifests are marked stale when their dataset fingerprint does not match the active starter; version-unverified artifacts remain labeled as such. Experiment history reports local runs and does not represent a hosted job manager. Author endpoints and a generated TypeScript client are not implemented.

## Web book-library routes

The Next.js app also provides `GET /api/books?q=...&period=...&min_tokens=...&offset=...&limit=...` and `GET /api/books/{id}?q=...&offset=...&limit=...` for its sampled-book catalog and source reader. The catalog supports title, Gutenberg identifier, year, period, and text-length filters. The reader returns source paragraphs from local PG-19 objects; `q` searches paragraphs within the selected book. Reader offsets are paragraph ordinals in the cleaned plain text, not page numbers. The reader includes search highlighting, previous/next paragraph-page navigation, and an adjustable 14–24 px reading size. These frontend routes read the generated starter artifact and local source objects directly, regardless of whether corpus and word queries proxy through Go.

## Additional web analysis route

The frontend `GET /api/concordance?q=...&mode=word&case_sensitive=false&context=80&period=...&year_from=...&year_to=...&book_id=...&limit=50&offset=0` response includes the selected dataset provenance with each filtered page. `context` controls the number of characters retained on either side of the first match in each sentence (20–160; default 80). Each result also separates `context_left`, `match_text`, and `context_right` for aligned KWIC display. Passage IDs and byte ranges refer to the full source sentence, while result text may be shortened for display. The concordance page can export its currently loaded passages as CSV or JSON; exports preserve search settings, source URLs, stable passage IDs, original UTF-8 byte ranges, and indicate if additional matches remain. Author and language filters are unavailable because the starter catalog does not provide verified metadata for them.

The `/research` page exports its currently loaded artifact catalog as a JSON research manifest. It includes dataset, model, alignment, sensitivity, benchmark, and run-status records while omitting local command lines and error text from exported run entries.

The `/compare` page can export its selected words and period as a JSON configuration. It records observed period denominators, metric and display units, linear/log1p scale, chart layout, optional smoothing definition, brushed historical range, stacked-count total definition when selected, collocation method and thresholds, corpus subset, dataset fingerprint, share URL, and citation links. Stacked mode is limited to raw counts; it sums selected term occurrences, can double-count overlapping word/phrase matches, and omits aggregate bootstrap whiskers because joint word-level resamples are not present in the artifacts.

`GET /api/semantic?word=...` returns aligned semantic neighborhoods with the model identifier and dataset fingerprint. The comparison laboratory requests this route for each selected word and computes period-specific Jaccard overlap of the model artifact's bounded top-neighbor sets; it refuses to combine responses with different model or dataset fingerprints. The heatmap's CSV export contains the pair scores, shared neighbor terms, period, model, and fingerprint.

The comparison laboratory also requests `GET /api/collocations?word=...&period=...&window=4&limit=12` once per compared word. It aligns the returned sentence-window context terms in a table, includes source passages for a selected term, and exports PMI/nPMI, support, evidence, and the active starter dataset fingerprint to CSV. Missing cells mean a context was not in a word's returned top 12 or did not meet the two-sentence support threshold; they are not zero observations. This work reads each selected word's corpus evidence independently and may take longer than frequency comparisons.

`GET /api/semantic-chord?word=...&period=...&topK=...` builds a bounded relationship matrix for the selected word and its top semantic neighbors. Edge weights are Jaccard similarities between the words' top model-neighbor sets in that period. `topK` is capped at 15. This frontend route reads the version-checked semantic artifact directly; it does not yet include sentence-collocation relations.

`GET /api/book-frequency-distribution?word=...&compare=...&from=...&to=...` returns per-book case-folded counts and rates per million eligible book tokens for two to five words across the selected period range. It reads the starter's document-count vectors and omits book text. The response is bounded to profiles of at most 500 books. The comparison UI fits descriptive kernel density ridges only when a period has at least five sampled books; smaller bins retain their empirical book observations without a fitted density. These are within-sample distributions, not confidence intervals.

`GET /api/collocations?word=...&window=4&limit=12&period=...` computes sentence-window associations for one word from the local sampled source texts. `window` accepts 1–20 tokens and `limit` accepts 1–50 associations. Omitting `period` requests each represented century; specifying it restricts the scan to one represented period. Results include sentence support, normalized PMI, book support, and source sentences. The Semantic Atlas uses this route for its collocation-based contextual timeline when clusters are unavailable. Gaps indicate a context did not rank in the returned top 30 or fell below the two-sentence threshold; they are not zero-frequency observations. The request can be cancelled by the browser when its target changes.

## Word contexts, authors, and exports

`GET /api/v1/health` reports process liveness, like `/healthz`. It does not
require a built corpus.

`GET /api/v1/words/{word}/contexts` uses the starter concordance index and
returns source URLs, passage IDs, and original byte offsets. Optional query
parameters are `period`, `context` (20–160 characters), `limit` (1–100), and
`offset` (0–10000). Words and phrases are limited to 80 bytes.

`GET /api/v1/words/{word}/authors` ranks cataloged authors by observed term
count. It accepts `period`, `limit`, and `offset` with the same pagination
bounds. Rates use all sampled tokens attributed to each author in the selected
period. Coauthored books contribute to each listed author. Per-book counts
must be available for the term, and catalog metadata must be present.

`POST /api/v1/exports` returns a downloadable response without writing files
on the server. Provide `kind` as `frequency`, `contexts`, `authors`, or
`comparison` and `format` as `json` or `csv`. Supply `word` for a single-term
export or `words` with two to four distinct terms for comparison. An optional
`period` selects one observed period. Context and author exports accept
`limit` and `offset`, and context exports also accept `context`. Requests
are limited to 4096 bytes.

```sh
curl -X POST http://127.0.0.1:8080/api/v1/exports \
  -H 'Content-Type: application/json' \
  -d '{"kind":"contexts","format":"json","word":"love","period":"1800s","limit":10}'
```

JSON includes the request configuration, dataset provenance, and selected
data. CSV includes a provenance record and data records, with the configuration
and provenance repeated on each row. These exports describe lexical observations
and do not include model or alignment results.

## Author comparison

`GET /api/author-comparison` accepts one to four distinct `author` catalog IDs
(repeat the parameter), a single indexed `word`, and an optional sample
`period` such as `1500s`. Optional `window` (1–20, default 4) and `limit`
(1–50, default 12) control the token distance and number of collocations.

The response reports counts and rates per million eligible tokens for each
author. Collocations are ranked by sentence-level normalized PMI within the
author's books, requiring at least two co-occurrence sentences. Each entry
includes source evidence. When multiple authors are selected, the response
also gives a smoothed log₂ sentence-rate ratio against the other selected
authors pooled together. Co-authored books contribute fully to each listed
author, so these comparisons can overlap. Rates adjust for volume and do not
control for genre, publication period, or sample selection. Source texts are
verified against the sample checksums before analysis.

## Corpus composition

`GET /api/corpus-composition` returns decade publication counts, century
coverage and metadata completeness, catalog author and language distributions,
and training support for the active starter sample. Co-authored and
multilingual books can appear in multiple distribution rows. Training
thresholds and actual trained periods come from the matching training manifest.

When a statistics manifest matches the starter's source metadata checksum, the
response also reports its profile, completeness, analysis years, imported and
eligible books, excluded records by reason, and processing errors. Partial
profiles remain labeled incomplete. Without a matching manifest, statistics
are unavailable. The statistics fingerprint is separate from the starter
fingerprint.

## Historical semantic chord

`GET /api/semantic-chord?word=love&period=1900-1999&topK=10` combines
model-neighbor Jaccard overlap with source-backed collocations. `topK` accepts
5, 10, or 15. Historical neighbor candidates with indexed trajectories are
preferred, then ranked by supported co-occurrence counts with the target and
summed reciprocal neighbor rank. The node set remains fixed when the period changes.

Collocations use a four-token window within a sentence, with at least two
co-occurrence sentences. Scores are normalized PMI over sentences. Persistent
links meet the support threshold in consecutive periods. Emerging links meet it
in the current period after falling below it in the previous period, where both
words were observed. Other links are unclassified. Contextual groups are
connected components of positive collocation links. These descriptive
categories do not establish semantic change. The response includes source
excerpts for current collocations and group and association history.

## Word Observatory

`GET /api/word-observatory?word=love` returns per-period counts, eligible-token
rates, book prevalence, and catalog-author attribution for an indexed unigram
in the starter sample. Co-authored books contribute to each listed author.
The response includes the dataset fingerprint and sample limitations.

The `/word/[word]` workspace accepts `period` and `tab` query parameters.
Its semantic and contextual views use the corresponding local artifacts and
report unavailable data when a word lacks support. Source passages come from
the concordance index.

## Vocabulary research views

`GET /api/vocabulary` supports `contextual-displacement`, `stable-contexts`,
`author-distinctive`, and `spelling-variants` in addition to frequency views.
The first two require a matching distributional artifact and at least two
selected periods. Displacement averages adjacent-period Jensen–Shannon
divergence. Stability averages Jaccard overlap of the top ten context words
in supported adjacent periods. Context examples link to source passages.

For author-distinctive rankings, pass a catalog `author` ID. Counts and token
rates describe that author's attributed books. The score compares those books
with the other selected books using smoothed log odds and a 1,000-token prior.
At least five occurrences are required. Co-authored books belong to the
selected author's sample.

Spelling pairs come from a curated list of regional and older alternatives.
Both forms must be indexed. Counts and author prevalence combine both forms
without double-counting books or authors. The pairs do not establish that one
form replaced another.

The explorer provides frequency/displacement scatter data, a descriptive
continuous-observation cohort curve, and a hierarchy of ranked terms grouped
by their dominant catalog bookshelf. A word is assigned to one bookshelf by
its occurrence count across selected books. Scatter data is limited to 100
supported terms across all selected books, including in author and spelling views. The cohort curve uses the filtered candidate set and reports
the number of words with enough observable follow-up at each lag.
