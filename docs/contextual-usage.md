# Contextual usage lab

The lab samples authentic source sentences and clusters target occurrences in one shared
space per word across all periods. It reports sampled prevalence, contextual entropy,
adjacent-period Jensen-Shannon divergence, representative passages and cosine silhouette.
Groups are candidate usages and require human interpretation.

## Build an artifact

The default TF-IDF baseline runs with the standard project dependencies. For contextual
representations, install the optional extra and choose a pretrained model with a fast
tokenizer. Model weights are downloaded only when this command is explicitly run.

```sh
uv sync --locked --extra contextual
uv run --extra contextual python -m research.cli contexts encode \
  --dataset data/processed/starter.json --word king --per-book 50 --seed 17 \
  --backend transformer --model bert-base-uncased --output data/intermediate/king-contexts.json
uv run --extra contextual python -m research.cli contexts cluster \
  --input data/intermediate/king-contexts.json --clusters 2 --seed 17 \
  --min-occurrences 5 --min-books 2 --output data/processed/contextual-usage.json
uv run --extra contextual python -m research.cli contexts evaluate \
  --input data/processed/contextual-usage.json --output data/processed/contextual-evaluation.json
```

For reproducibility, pass `--revision` with a model revision and use `--local-only`
to prohibit network downloads. Local model directories are supported. The encoder pools
the final-layer vectors of the target subwords using character offsets. It rejects
truncated targets. The sampled source checksum is checked against the dataset metadata.

Repeat `--word` to include more targets. Sampling is deterministic and capped per word
per book. Each record retains the source book, sentence byte range and target character
offsets within the normalized sentence. The input can also be JSONL with `word`,
`period`, `text`, `start` and `end` fields. Transformer input requires target offsets.

## Inspect and annotate

Open Semantic Atlas, select the word and choose Contextual usage. The stream connects
supported periods and provides source passages for each group. Unsupported periods remain
gaps. Without a matching artifact the collocation timeline remains available.

Generated labels are marked and can be edited in the browser. Edits are stored locally
and can be exported as JSON. Pass that file to `contexts cluster --annotations` to
include human labels and notes in a published artifact. Cluster IDs are deterministic
for the same encoded data and configuration. Changing the sample or model can change IDs.

Prevalence describes the sampled occurrences, not the entire corpus. Book caps and
corpus composition affect estimates. Silhouette measures separation in the encoded space
and does not establish dictionary senses. The web view checks the dataset fingerprint
before using an artifact.

## Collocation fallback

The Semantic Atlas includes a collocation-based timeline for words when aligned contextual clusters are unavailable. It is an exploratory view of sentence associations from the selected PG-19 starter sample; it does not assign senses or claim semantic change.

### Calculation

For each represented configured frequency period, the application scans the sampled source sentences and calculates sentence-window normalized PMI for a target word and candidate context words. The default starter bins are centuries; annual, decade, 25-year, and 50-year frequency bins are also supported. A context word is counted at most once in a sentence, even if it appears more than once or occurs near multiple instances of the target. Stopwords, single-character tokens, common detached contraction suffixes, and the target itself are excluded from context candidates. Associations require at least two co-occurrence sentences and are ranked by normalized PMI; the web route returns at most the top 30 per period.

The plotted rate is:

```text
sentences containing both target and context
÷ sentences containing the target
× 100
```

The timeline shows up to six context words, selected by their combined co-occurrence sentence count among the returned top-30 associations. It reports contextual prevalence in target-bearing sentences; it is not a probability distribution over all possible uses.

### Missing observations and evidence

A line is drawn only in periods where the context appears among the returned top 30 and meets the support threshold. Gaps indicate that the association is unranked or insufficiently supported. They are not observed zeros, and the chart does not interpolate across them. Period controls expose target sentence support, co-occurrence sentence counts, book support, normalized PMI, and available source sentences. Evidence links identify the sampled Project Gutenberg book.

The scan reads local source texts when requested, so response time depends on the selected sample and disk. Requests can be cancelled when the target changes or the view is unmounted.

### Interpretation

A change in rank or sentence prevalence can reflect the small sample, genre and book composition, source-reported dates, or the minimum support and ranking thresholds. Sentence associations are not synonyms, dictionary senses, contextual clusters, or evidence that meaning changed. The timeline does not provide author-level, population-level, or inferential uncertainty estimates. See [the project limitations](limitations.md) and [the Semantic Atlas](../apps/web/src/app/semantic-atlas/page.tsx).
