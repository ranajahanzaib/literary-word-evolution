# Contextual usage timeline

The Semantic Atlas includes a collocation-based timeline for words when aligned contextual clusters are unavailable. It is an exploratory view of sentence associations from the selected PG-19 starter sample; it does not assign senses or claim semantic change.

## Calculation

For each represented configured frequency period, the application scans the sampled source sentences and calculates sentence-window normalized PMI for a target word and candidate context words. The default starter bins are centuries; annual, decade, 25-year, and 50-year frequency bins are also supported. A context word is counted at most once in a sentence, even if it appears more than once or occurs near multiple instances of the target. Stopwords, single-character tokens, common detached contraction suffixes, and the target itself are excluded from context candidates. Associations require at least two co-occurrence sentences and are ranked by normalized PMI; the web route returns at most the top 30 per period.

The plotted rate is:

```text
sentences containing both target and context
÷ sentences containing the target
× 100
```

The timeline shows up to six context words, selected by their combined co-occurrence sentence count among the returned top-30 associations. It reports contextual prevalence in target-bearing sentences; it is not a probability distribution over all possible uses.

## Missing observations and evidence

A line is drawn only in periods where the context appears among the returned top 30 and meets the support threshold. Gaps indicate that the association is unranked or insufficiently supported. They are not observed zeros, and the chart does not interpolate across them. Period controls expose target sentence support, co-occurrence sentence counts, book support, normalized PMI, and available source sentences. Evidence links identify the sampled Project Gutenberg book.

The scan reads local source texts when requested, so response time depends on the selected sample and disk. Requests can be cancelled when the target changes or the view is unmounted.

## Interpretation

A change in rank or sentence prevalence can reflect the small sample, genre and book composition, source-reported dates, or the minimum support and ranking thresholds. Sentence associations are not synonyms, dictionary senses, contextual clusters, or evidence that meaning changed. The timeline does not provide author-level, population-level, or inferential uncertainty estimates. See [the project limitations](limitations.md) and [the Semantic Atlas](../apps/web/src/app/semantic-atlas/page.tsx).
