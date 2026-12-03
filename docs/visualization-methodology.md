# Visualization methodology

This guide describes what the charts in Lexicon Atlas encode, how to read them, and which views are available in the local PG-19 starter. Every displayed result describes the selected corpus artifact and its recorded fingerprint. A visualization is not a substitute for the supporting counts, source passages, or methodological limitations.

## Frequency views

### Historical frequency and comparison charts

The default measure is occurrences per million eligible tokens:

```text
frequency per million = term occurrences / eligible period tokens × 1,000,000
```

The denominator includes all eligible tokens in the selected period. Raw occurrence counts are available as a separate measure. Periods with no represented books are omitted; a missing period is not a zero-frequency observation.

The comparison chart supports linear and `log1p` display scales. The logarithmic option changes only the vertical display transform; exported and tabular values retain their original units. An optional centered moving mean averages the available value at a period and its immediately adjacent periods. It remains alongside the unsmoothed observations and is not a fitted trend or forecast.

The aligned small-multiple view uses the same units, period selection, and y-axis scale for each word. The stacked view is restricted to raw counts: band height shows the sum of the selected words' counts in each period. Since occurrences of different words can be in the same book or sentence, a stacked total is not a count of distinct text or mutually exclusive categories. The interface withholds aggregate bootstrap intervals in this view because joint resampling for stacked totals is not implemented.

When at least five books contribute to a period, the frequency API can estimate a deterministic 95% percentile interval by resampling whole books with replacement. It uses 2,000 replicates. The interval describes between-book variation in the selected sample. It does not represent uncertainty from corpus selection, dating, digitization, or historical language use. Smaller periods do not display an interval.

The comparison period brush selects the same inclusive range for the compared words. Its From and To controls provide keyboard-accessible range selection, and the pointer brush provides direct manipulation. When enabled, the corpus overlay reports eligible book counts on its own scale; it does not share the frequency axis.

### Per-book ridgelines

The ridgeline view plots each book's occurrences per million eligible tokens by period. Density estimates are shown only when at least five books support that word-period; below that threshold the chart uses empirical marks and the table retains each book's exact count, denominator, year, and rate. Each word has its own frequency scale, so ridgelines should not be compared vertically across words unless their displayed scales match.

### Vocabulary heatmap and sparklines

Vocabulary results use the selected frequency periods and filters. The period-by-word heatmap uses token-normalized frequency and a log color scale to keep high and low rates visible together. Color intensity is a display aid; the period values and source support remain available in the result details. Rising, declining, frequent, rare, newly observed, and period-distinctive lists are corpus-sample rankings. “Newly observed” means first present in the selected corpus periods, not first historical use.

## Semantic model views

### Trajectory and constellation

Period embedding models are aligned to a reference model with orthogonal Procrustes rotation using shared vocabulary anchors. For a displayed target, the semantic-change calculation removes that target from the anchor set and refits the alignment before comparing its normalized period vectors.

The displacement between adjacent periods is cosine distance:

```text
cosine displacement = 1 − cosine similarity between aligned target vectors
```

Neighbor turnover is one minus the Jaccard similarity between the periods' selected top-neighbor sets. The shared-neighbor count is shown alongside it. Neither value names a dictionary sense or establishes that meaning changed.

The Semantic Constellation links the target to its nearest model neighbors; link weight represents cosine similarity in that period's aligned model. Its circular arrangement and node positions are for legibility, not a 2D semantic projection. Selecting a neighbor opens its own analysis and source evidence.

The per-target trajectory projection is calculated locally from that target and its computed neighbors across periods. Coordinates are normalized within that target's projection and are not comparable between different target words. The projection supports visual inspection; the displacement metric is calculated in the model space, not from 2D screen distance.

### Neighborhood chord and overlap matrix

The chord view compares each pair of words' bounded top-neighbor sets in one period. Link weight is Jaccard similarity:

```text
Jaccard = shared neighbors / distinct neighbors in the union
```

The top-neighbor limit and overlap threshold affect which relationships are available or visible. The accessible relationship table lists the underlying shared-neighbor count and Jaccard value. The comparison matrix uses the same measure for the compared words and allows inspection of the shared terms.

These are similarities between model neighborhoods. They do not mean that linked terms are synonyms, related in every period, or part of a verified lexical category.

### Semantic drift timeline

The timeline plots adjacent-period cosine displacement. Selecting a transition reveals the change in top neighbors, the observed book and token support, alignment fit, and source-linked passages from both periods where available. Neighbor gains and losses refer to membership in the model's bounded top-neighbor lists. An absent neighbor may have fallen below that list's cutoff; it does not prove that the term was absent from the corpus.

Frequency-matched controls and sensitivity panels are descriptive comparisons over the available candidate pool. They are not significance tests, calibrated confidence intervals, or held-out author validation. The starter explicitly reports when evidence is insufficient for an inferential semantic-change claim.

### Context-distribution baseline

The non-embedding context baseline counts non-stopword terms in symmetric four-token windows within sentence boundaries. Positive PMI ranks target-context associations. Base-2 Jensen–Shannon divergence compares normalized adjacent-period context distributions and is bounded between zero and one. It is a separate descriptive measure from embedding displacement; it is not a sense inventory or proof of semantic change.

## Sentence-context timeline

When contextual clusters are unavailable, the Semantic Atlas provides a sentence-window association timeline. For a selected target and period, its rate is:

```text
sentence prevalence = sentences containing target and context / sentences containing target
```

The current timeline selects from the period's ranked associations, requires at least two co-occurrence sentences, and shows a gap when an association is unranked or below support. Gaps are not zeros and are not interpolated. Selecting a context displays its support, normalized PMI, book count, and authentic source sentences. The view describes observed sentence contexts; it does not cluster or label senses.

## Corpus coverage views

The year timeline counts sampled books by their source-reported publication year. It does not imply continuous coverage between observed years or that publication year equals composition year.

The coverage heatmap reports sampled book counts and eligible tokens in calendar bins. Selecting a populated cell filters the book inventory to its represented century. Empty cells remain explicit. The period support bars show book and token totals on an independent scale.

The composition treemap sizes each book tile by its eligible token count and colors it by publication century. The accompanying accessible table reports exact token counts and sample shares. Small tiles may omit labels, and the chart is a view of corpus composition rather than historical prevalence.

## Evidence, accessible alternatives, and exports

Charts that contain analytical data have text summaries or tabular alternatives. The constellation and chord interactions are keyboard accessible; the chord and comparison views expose relationship or observation tables. Corpus composition has an exact book table. Source passages link to their PG-19 book records and retain stable passage identifiers and source byte offsets where available.

CSV, JSON, SVG, and PNG exports are generated from the current selected comparison or analysis. Data exports include the dataset fingerprint and relevant measure definitions and denominators. SVG and PNG exports preserve the visible chart but may not reproduce interactive controls or the full accessible table; use the corresponding CSV or table for exact observations.

## Views not yet implemented

The historical frequency visualization is implemented in the word-comparison workspace rather than as a separate route. It supports multiple words, raw observations, centered smoothing, document-bootstrap intervals where supported, linear and log1p scales, overlay and aligned small multiples, additive raw-count stacking, a selectable period range, and an independent corpus-coverage overlay. Stacking is restricted to raw counts and carries an overlap caveat; stacked intervals are withheld because joint resamples are unavailable. A clustered contextual usage stream remains unavailable. Its current replacement is the explicitly labeled collocation-based sentence-context timeline, not a contextual clustering result. Full-corpus charting is unavailable until complete, validated full-corpus analytical artifacts are built and integrated.

## Interpretation

PG-19 is a selected literary corpus, and the current 27-book starter is smaller still. Book choice, surviving texts, publication practice, genre and author concentration, translation, historical spelling, source metadata, and digitization affect the measurements. Corpus frequency change does not by itself establish semantic change. Model displacement and contextual association are exploratory descriptions, not causal claims or dictionary definitions. See [the limitations](limitations.md), [the methodological account in the application](/methodology), and [the reproducibility guide](reproducibility.md) before interpreting results.
