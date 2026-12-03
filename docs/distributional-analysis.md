# Distributional context baseline

Run `make distributional-sample` after building the PG-19 starter. It writes the ignored `data/processed/distributional-atlas.json` artifact used by the Semantic Atlas.

For each sampled book, Gutenberg framing is removed and sentences are tokenized with the same Rust-matched starter tokenizer. Within each sentence, the pipeline counts symmetric four-token windows for all observed non-function-word targets. Target profiles are retained only when the word occurs at least five times in every observed period. Context self-pairs and a bundled English function-word list are excluded; displayed contexts require at least two co-occurrences.

Positive PMI is calculated from the target-context count, the target's total context-pair count, the context's corpus-wide marginal across all eligible target tokens in that period, and the corpus-wide total number of eligible target-context pairs. Displayed contexts require at least two token pairs, retain the highest positive scores, and include period/book support plus one authentic source sentence containing the target-context window. Selecting a context row expands that passage and its PG-19 source link.

Adjacent-period Jensen–Shannon divergence uses base-2 logarithms and the full observed context count distributions for the target. Its values are bounded from zero to one. A missing context distribution returns no score rather than a fabricated zero. This is a descriptive comparison for the selected sample; it has no inferential interval and does not prove that a word's meaning changed. Date uncertainty, book selection, genre/author composition, and small period coverage remain material limitations.

## Frequency-matched semantic controls

The embedding atlas selects up to 20 control words for each target from the same 300-word eligible vocabulary. It ranks other words by root mean squared difference between `log1p(per-million frequency)` across all six periods, then reports the control median and 25th–75th percentile cosine displacement for each adjacent transition. The target itself is excluded. This nearest-profile comparison is descriptive: the candidate pool is frequency selected, controls can overlap between targets, and matching does not address author, genre, book composition, model randomness, or corpus sampling. The quantiles describe this finite control set; they are not confidence intervals or significance tests.

## Semantic target document coverage

The embedding Semantic Atlas requires each target to occur in at least two distinct sampled books in every modeled period, as well as meeting the existing per-period token-frequency and trained-vocabulary checks. This prevents a single book from supplying all observed support for a displayed target. The default threshold is recorded in the semantic artifact configuration and shown in the interface; the measure is still document prevalence, not independent author or genre coverage.
