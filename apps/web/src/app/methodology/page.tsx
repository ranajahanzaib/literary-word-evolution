import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CircleHelp,
  FileText,
  Layers3,
  Search,
} from "lucide-react";
import Link from "next/link";

export const metadata = {
  title: "Methodology — Lexicon Atlas",
  description:
    "How Lexicon Atlas prepares and interprets the PG-19 literary corpus.",
};

export default function Methodology() {
  return (
    <main className="method-page" id="top">
      <header className="method-top">
        <Link href="/" className="back-link">
          <ArrowLeft size={15} /> Return to the atlas
        </Link>
        <span>
          LEXICON ATLAS <i>·</i> RESEARCH NOTES
        </span>
      </header>
      <article className="method-article">
        <p className="method-eyebrow">
          METHODS NOTE <span>01</span>
        </p>
        <h1>
          Reading the record
          <br />
          <em>with care.</em>
        </h1>
        <p className="method-deck">
          An account of the corpus, calculations, and limits behind the Lexicon
          Atlas starter profile.
        </p>
        <div className="method-meta">
          <span>
            DATASET <b>PG-19</b>
          </span>
          <span>
            PROFILE <b>REAL-DATA STARTER</b>
          </span>
          <span>
            UPDATED <b>WITH EACH BUILD</b>
          </span>
        </div>
        <div className="method-rule" />
        <div className="method-layout">
          <aside className="method-toc">
            <span>IN THIS NOTE</span>
            <a href="#source">01 &nbsp;Source and sample</a>
            <a href="#frequency">02 &nbsp;Frequency estimates</a>
            <a href="#evidence">03 &nbsp;Text evidence</a>
            <a href="#embeddings">04 &nbsp;Semantic models</a>
            <a href="#limitations">05 &nbsp;Reading limitations</a>
          </aside>
          <div className="method-copy">
            <section id="source">
              <div className="method-section-icon">
                <BookOpen size={17} />
              </div>
              <h2>Source and sample</h2>
              <p>
                The starter profile uses the official{" "}
                <a
                  href="https://github.com/google-deepmind/pg19"
                  target="_blank"
                  rel="noreferrer"
                >
                  PG-19 corpus
                </a>
                , a collection of books from Project Gutenberg published before
                1919. PG-19 supplies book identifiers, titles, source-reported
                publication dates and official train, validation, and test text
                objects.
              </p>
              <p>
                The builder downloads PG-19 metadata and selects up to five
                books per publication century by sorting a stable SHA-256 digest
                of each book identifier. It checks the official split folders to
                locate each text and records the split, source link, token
                count, and text SHA-256. Existing raw files are reused so
                interrupted downloads can resume. The current starter profile
                contains 27 books (two from the 1400s bin) and 1,781,310 tokens.
                The selection rule can be reproduced against the source objects
                currently available from PG-19.
              </p>
              <div className="method-callout">
                <CircleHelp size={17} />
                <p>
                  <strong>What the sample means.</strong> This small,
                  date-stratified starter sample is useful for exercising the
                  workflow. It is not a representative sample of historical
                  language, and century-level estimates may be unstable.
                </p>
              </div>
            </section>
            <section id="frequency">
              <div className="method-section-icon">
                <Layers3 size={17} />
              </div>
              <h2>Frequency estimates</h2>
              <p>
                Text is decoded as UTF-8 with replacement for malformed byte
                sequences. Gutenberg start and end license markers are excluded
                where present. A Unicode-aware token pattern retains internal
                apostrophes and hyphens. Tokens are case-folded for search and
                counting; historical spellings are not modernized. PG-19
                replacement placeholders are excluded from ordinary counts. The
                starter indexes contiguous two- and three-token phrases when
                they occur at least five times in the selected corpus.
              </p>
              <div className="formula">
                frequency per million = token count ÷ eligible tokens in period
                × 1,000,000
              </div>
              <p>
                The visible series reports token-weighted frequency within each
                configured frequency period. The default is centuries; annual,
                decade, 25-year, and 50-year bins and a publication-year range
                can be selected when building the starter. Periods without
                sampled books do not appear. The API also reports an unweighted
                mean of book-level rates within each selected period. When at
                least five sampled books support a period, it estimates a
                deterministic 95% percentile interval by resampling whole books
                2,000 times with replacement; smaller samples withhold that
                interval. In the default sample, the interval is withheld for
                the 1400s, which contains two books. Document resampling
                reflects between-book variation in this sample, not
                corpus-selection bias, publication-date error, or
                population-level uncertainty.
              </p>
            </section>
            <section id="evidence">
              <div className="method-section-icon">
                <Search size={17} />
              </div>
              <h2>Text evidence</h2>
              <p>
                Concordance sentences are extracted directly from each
                downloaded PG-19 source text, after excluding the Gutenberg
                license framing. Search matches are case-insensitive and point
                back to the Gutenberg book identifier. Page numbers are not
                supplied because plain-text editions do not provide stable
                pagination.
              </p>
              <p>
                The unigram passage index is bounded to at most one sentence per
                word per book, with up to four books per word. Phrase evidence
                is searched in the selected raw texts on demand. This is a
                reading aid, not a complete concordance. Raw source texts and
                the generated search artifact remain local and are not committed
                to the repository.
              </p>
              <h3>Sentence-window associations</h3>
              <p>
                For a selected unigram and period, the collocation endpoint
                scans the sampled source sentences and counts a context word
                once per sentence when it falls within four tokens of the target
                (configurable from one to twenty). PMI and normalized PMI use
                sentences as the sample space. Results require at least two
                co-occurrence sentences and include source sentences from the
                books counted. This minimum is an exploration threshold, not an
                inferential reliability criterion.
              </p>
            </section>
            <section id="embeddings">
              <div className="method-section-icon">
                <FileText size={17} />
              </div>
              <h2>Semantic models and context baseline</h2>
              <p>
                The default starter trains separate Word2Vec skip-gram, Word2Vec
                CBOW, and FastText skip-gram models for each observed
                publication century. An opt-in adaptive strategy merges adjacent
                observed centuries until configured book and token support
                thresholds are reached. Frequency bins are configured
                independently. Each run records dimensions, context window,
                minimum count, negative samples, subsampling, epochs, worker
                count, random seed, training duration, vocabulary size, source
                metadata checksum, and artifact path. The experiment register
                summarizes current local runs and alignment diagnostics at{" "}
                <a href="/research">/research</a>.
              </p>
              <p>
                Shared words meeting a minimum frequency in every period form
                the Procrustes anchor set. Row-normalized vectors are aligned to
                a reference period by an orthogonal rotation. For each displayed
                target, the semantic-change pipeline removes that target from
                the anchor set and refits the period rotations. It then computes
                target cosine displacement, nearest-neighbor turnover, and a
                per-word PCA projection of the target and its neighbors.
              </p>
              <p>
                The separate non-embedding baseline counts symmetric four-token
                windows inside sentences. It ranks each target&apos;s contexts
                with positive PMI using corpus-wide context marginals, and
                compares adjacent-period context distributions with base-2
                Jensen–Shannon divergence (bounded from zero to one). Target
                terms must occur at least five times in each represented period;
                displayed contexts need at least two token pairs and expand to a
                real sentence and source-book link.
              </p>
              <p>
                The current 27-book starter has two books in the 1400s and five
                books per later century. Embedding measurements and
                context-distribution divergence are descriptive sample
                comparisons, not reliable semantic-change findings or
                significance tests. Between-seed and sentence-split measurements
                are available for 100 eligible words; they measure model and
                partition sensitivity under this corpus, not corpus-sampling
                uncertainty or confidence intervals. Frequency-matched controls
                and anchor-subset sensitivity are also available as descriptive
                diagnostics. A projection is a visualization of the aligned
                vectors, not a semantic measurement in itself.
              </p>
            </section>
            <section id="limitations">
              <div className="method-section-icon">
                <CircleHelp size={17} />
              </div>
              <h2>Reading limitations</h2>
              <p>
                PG-19 is a historically selected literary corpus, not a census
                of speech or writing. Book survival, digitization, genre mix,
                author concentration, translation, historical spelling,
                source-reported dates, and repeated editions can shape what is
                observed. A publication date is not necessarily the date a
                passage was written.
              </p>
              <p>
                Corpus frequency change does not by itself establish semantic
                change. Absence in a sample does not establish absence from
                historical use, and the first observation in this corpus is not
                a first-use claim. Interpret each chart alongside its
                denominators, coverage, and source evidence.
              </p>
            </section>
            <div className="method-sources">
              <h3>Sources and reproducibility</h3>
              <ul>
                <li>
                  <a
                    href="https://github.com/google-deepmind/pg19"
                    target="_blank"
                    rel="noreferrer"
                  >
                    PG-19 source repository <ArrowRight size={12} />
                  </a>
                </li>
                <li>
                  <a
                    href="https://www.tensorflow.org/datasets/catalog/pg19"
                    target="_blank"
                    rel="noreferrer"
                  >
                    TensorFlow Datasets catalog <ArrowRight size={12} />
                  </a>
                </li>
                <li>
                  <a
                    href="https://www.gutenberg.org/"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Project Gutenberg <ArrowRight size={12} />
                  </a>
                </li>
              </ul>
              <code>python3 scripts/build_starter.py</code>
            </div>
          </div>
        </div>
        <footer className="method-footer">
          <Link href="/">
            <ArrowLeft size={13} /> Back to the word observatory
          </Link>
          <span>Every word has a history. Every result has a source.</span>
        </footer>
      </article>
    </main>
  );
}
