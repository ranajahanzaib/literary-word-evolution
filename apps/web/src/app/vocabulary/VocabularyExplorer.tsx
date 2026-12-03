"use client";

import {
  ArrowDownRight,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Download,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, useEffect, useState } from "react";

type View =
  | "increasing"
  | "decreasing"
  | "frequent"
  | "rare"
  | "newly-observed"
  | "period-distinctive";
type Frequency = {
  period: string;
  count: number;
  books_containing: number;
  tokens: number;
  per_million: number | null;
};
type Candidate = {
  word: string;
  frequency: Frequency[];
  total_count: number;
  document_prevalence: number;
  supported_periods: number;
  first_period: string;
  last_period: string;
  peak_period: string;
  first_per_million: number;
  last_per_million: number;
  delta_per_million: number;
  distinctiveness: number;
  author_prevalence: {
    authors_containing: number;
    authors_sampled: number;
    proportion: number | null;
    status: string;
  };
};
type Filters = {
  from: string;
  to: string;
  min_frequency: number;
  min_prevalence: number;
  min_periods: number;
  min_length: number;
  include_stopwords: boolean;
};
type Response = {
  dataset: {
    name?: string;
    profile: string;
    generated_at: string;
    date_note: string;
    dataset_fingerprint?: string;
  };
  periods: { period: string; tokens: number; books: number }[];
  available_periods: { period: string; tokens: number; books: number }[];
  view: View;
  comparison: string;
  selection: string;
  filters: Filters;
  results: Candidate[];
  error?: string;
};
const format = new Intl.NumberFormat("en-US");
const titles: Record<View, string> = {
  increasing: "Rising frequency",
  decreasing: "Declining frequency",
  frequent: "Most frequent",
  rare: "Rare in this sample",
  "newly-observed": "Newly observed in this corpus",
  "period-distinctive": "Period-distinctive",
};

function Sparkline({ candidate }: { candidate: Candidate }) {
  const values = candidate.frequency.map((point) => point.per_million ?? 0);
  const maximum = Math.max(1, ...values);
  const points = values.map(
    (value, index) =>
      `${18 + index * (184 / Math.max(1, values.length - 1))},${62 - (value / maximum) * 48}`,
  );
  return (
    <svg
      className="vocab-spark"
      viewBox="0 0 220 76"
      role="img"
      aria-label={`Corpus-observed frequency of ${candidate.word} from ${candidate.first_period} to ${candidate.last_period}`}
    >
      <line x1="18" x2="202" y1="62" y2="62" />
      <polyline points={points.join(" ")} />
      {points.map((point, index) => {
        const [x, y] = point.split(",");
        return (
          <circle
            key={candidate.frequency[index].period}
            cx={x}
            cy={y}
            r="2.5"
          />
        );
      })}
      <text x="18" y="73">
        {candidate.frequency[0]?.period}
      </text>
      <text x="202" y="73" textAnchor="end">
        {candidate.frequency.at(-1)?.period}
      </text>
    </svg>
  );
}

function saveCsv(results: Candidate[], data: Response) {
  const rows = [
    [
      "word",
      "period",
      "occurrences",
      "eligible_tokens",
      "per_million",
      "unique_books_in_range",
      "unique_catalog_authors_containing_in_range",
      "catalog_authors_in_range",
      "author_prevalence",
      "supported_periods",
      "first_observed_period",
      "last_observed_period",
      "peak_period",
      "period_distinctiveness",
      "dataset_fingerprint",
    ],
  ];
  results.forEach((candidate) =>
    candidate.frequency.forEach((point) =>
      rows.push([
        candidate.word,
        point.period,
        String(point.count),
        String(point.tokens),
        String(point.per_million ?? ""),
        String(candidate.document_prevalence),
        String(candidate.author_prevalence.authors_containing),
        String(candidate.author_prevalence.authors_sampled),
        String(candidate.author_prevalence.proportion ?? ""),
        String(candidate.supported_periods),
        candidate.first_period,
        candidate.last_period,
        candidate.peak_period,
        candidate.distinctiveness.toFixed(3),
        data.dataset.dataset_fingerprint ?? "",
      ]),
    ),
  );
  const csv = rows
    .map((row) =>
      row.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(","),
    )
    .join("\n");
  const url = URL.createObjectURL(
    new Blob([csv], { type: "text/csv;charset=utf-8" }),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `pg19-vocabulary-${data.view}.csv`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export default function VocabularyExplorer({
  initialView,
  initialFilters,
}: {
  initialView: View;
  initialFilters: Filters;
}) {
  const router = useRouter();
  const [view, setView] = useState<View>(initialView);
  const [draftFilters, setDraftFilters] = useState<Filters>(initialFilters);
  const [appliedFilters, setAppliedFilters] = useState<Filters>(initialFilters);
  const [data, setData] = useState<Response | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({
      view,
      limit: "30",
      min_frequency: String(appliedFilters.min_frequency),
      min_prevalence: String(appliedFilters.min_prevalence),
      min_periods: String(appliedFilters.min_periods),
      min_length: String(appliedFilters.min_length),
      include_stopwords: String(appliedFilters.include_stopwords),
    });
    if (appliedFilters.from) params.set("from", appliedFilters.from);
    if (appliedFilters.to) params.set("to", appliedFilters.to);
    fetch(`/api/vocabulary?${params}`, { signal: controller.signal })
      .then(async (response) => {
        const body = (await response.json()) as Response;
        if (!response.ok)
          throw new Error(
            body.error ?? "Vocabulary discovery could not be calculated.",
          );
        setData(body);
        setError("");
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : "Vocabulary discovery could not be calculated.",
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [view, appliedFilters]);

  const updateFilter = <K extends keyof Filters>(key: K, value: Filters[K]) =>
    setDraftFilters((current) => ({ ...current, [key]: value }));
  const applyFilters = (event: FormEvent) => {
    event.preventDefault();
    const next = { ...draftFilters };
    setLoading(true);
    setAppliedFilters(next);
    const params = new URLSearchParams({
      view,
      min_frequency: String(next.min_frequency),
      min_prevalence: String(next.min_prevalence),
      min_periods: String(next.min_periods),
      min_length: String(next.min_length),
      include_stopwords: String(next.include_stopwords),
    });
    if (next.from) params.set("from", next.from);
    if (next.to) params.set("to", next.to);
    params.set("view", view);
    router.replace(`/vocabulary?${params}`, { scroll: false });
  };
  const chooseView = (next: View) => {
    setLoading(true);
    setView(next);
    const params = new URLSearchParams({
      view: next,
      min_frequency: String(appliedFilters.min_frequency),
      min_prevalence: String(appliedFilters.min_prevalence),
      min_periods: String(appliedFilters.min_periods),
      min_length: String(appliedFilters.min_length),
      include_stopwords: String(appliedFilters.include_stopwords),
    });
    if (appliedFilters.from) params.set("from", appliedFilters.from);
    if (appliedFilters.to) params.set("to", appliedFilters.to);
    router.replace(`/vocabulary?${params}`, { scroll: false });
  };
  const heatmapCandidates = data?.results.slice(0, 18) ?? [];
  const heatmapMaximum = Math.max(
    1,
    ...heatmapCandidates.flatMap((candidate) =>
      candidate.frequency.map((point) => point.per_million ?? 0),
    ),
  );

  return (
    <main className="archive-page vocabulary-page" id="top">
      <header className="archive-top">
        <Link href="/" className="back-link">
          <ArrowLeft size={15} /> Return to the observatory
        </Link>
        <span>
          LEXICON ATLAS <i>·</i> VOCABULARY EVOLUTION
        </span>
        <Link href="/corpus">
          Corpus record <ArrowRight size={13} />
        </Link>
      </header>
      <div className="archive-content">
        <p className="archive-eyebrow">
          OBSERVED LEXICAL FREQUENCY · PG-19 STARTER
        </p>
        <h1>
          Words move through the <em>record.</em>
        </h1>
        <p className="archive-deck">
          Explore word counts, token-normalized change, and document prevalence
          in the sampled books. “Newly observed” means the first period found in
          this sample, not a word’s historical origin.
        </p>
        <div
          className="vocab-view-grid"
          role="group"
          aria-label="Vocabulary discovery view"
        >
          {(Object.keys(titles) as View[]).map((item) => (
            <button
              type="button"
              key={item}
              aria-pressed={view === item}
              className={view === item ? "active" : ""}
              onClick={() => chooseView(item)}
            >
              {item === "increasing" ? (
                <TrendingUp size={14} />
              ) : item === "decreasing" ? (
                <TrendingDown size={14} />
              ) : null}
              {titles[item]}
            </button>
          ))}
        </div>
        <form className="vocab-filters" onSubmit={applyFilters}>
          <label>
            From period
            <select
              aria-label="Vocabulary start period"
              value={
                draftFilters.from || data?.available_periods[0]?.period || ""
              }
              onChange={(event) => updateFilter("from", event.target.value)}
            >
              {data?.available_periods.map((period) => (
                <option key={period.period}>{period.period}</option>
              ))}
            </select>
          </label>
          <label>
            To period
            <select
              aria-label="Vocabulary end period"
              value={
                draftFilters.to || data?.available_periods.at(-1)?.period || ""
              }
              onChange={(event) => updateFilter("to", event.target.value)}
            >
              {data?.available_periods.map((period) => (
                <option key={period.period}>{period.period}</option>
              ))}
            </select>
          </label>
          <label>
            Minimum occurrences
            <input
              aria-label="Minimum occurrences"
              type="number"
              min="1"
              max="1000000000"
              value={draftFilters.min_frequency}
              onChange={(event) =>
                updateFilter("min_frequency", Number(event.target.value))
              }
            />
          </label>
          <label>
            Minimum books
            <input
              aria-label="Minimum books"
              type="number"
              min="1"
              max="500"
              value={draftFilters.min_prevalence}
              onChange={(event) =>
                updateFilter("min_prevalence", Number(event.target.value))
              }
            />
          </label>
          <label>
            Supported periods
            <input
              aria-label="Minimum supported periods"
              type="number"
              min="1"
              max="100"
              value={draftFilters.min_periods}
              onChange={(event) =>
                updateFilter("min_periods", Number(event.target.value))
              }
            />
          </label>
          <label>
            Minimum word length
            <input
              aria-label="Minimum word length"
              type="number"
              min="1"
              max="80"
              value={draftFilters.min_length}
              onChange={(event) =>
                updateFilter("min_length", Number(event.target.value))
              }
            />
          </label>
          <label className="vocab-stopword-filter">
            <input
              type="checkbox"
              checked={draftFilters.include_stopwords}
              onChange={(event) =>
                updateFilter("include_stopwords", event.target.checked)
              }
            />{" "}
            Include stopwords
          </label>
          <button type="submit">
            Apply filters <ArrowRight size={14} />
          </button>
        </form>
        {data && (
          <div className="vocab-method">
            <span>
              {data.periods[0]?.period} → {data.periods.at(-1)?.period}
            </span>
            <span>{data.comparison}</span>
            <span>
              {data.results.length} results · prevalence counts distinct books
              and cataloged author roles
            </span>
            <button type="button" onClick={() => saveCsv(data.results, data)}>
              <Download size={13} /> Export CSV
            </button>
          </div>
        )}
        {error && (
          <div className="archive-error" role="alert">
            {error}
          </div>
        )}
        {loading && (
          <div className="archive-empty" role="status">
            Calculating vocabulary results…
          </div>
        )}
        {data && (
          <div className="vocab-list" aria-live="polite">
            {data.results.map((candidate, index) => (
              <article className="vocab-card" key={candidate.word}>
                <div className="vocab-rank">
                  {String(index + 1).padStart(2, "0")}
                </div>
                <div className="vocab-main">
                  <h2>
                    <Link
                      href={`/concordance?q=${encodeURIComponent(candidate.word)}`}
                    >
                      {candidate.word}
                    </Link>
                  </h2>
                  <p>
                    {format.format(candidate.total_count)} occurrences ·{" "}
                    {candidate.document_prevalence} books ·{" "}
                    {candidate.supported_periods} supported periods ·{" "}
                    {candidate.author_prevalence.proportion === null
                      ? "author coverage unavailable"
                      : `${candidate.author_prevalence.authors_containing} of ${candidate.author_prevalence.authors_sampled} cataloged authors`}
                  </p>
                  <div className="vocab-card-foot">
                    <span>
                      {candidate.first_period}{" "}
                      <b>{candidate.first_per_million.toFixed(2)}</b> / million
                    </span>
                    <ArrowRight size={12} />
                    <span>
                      {candidate.last_period}{" "}
                      <b>{candidate.last_per_million.toFixed(2)}</b> / million
                    </span>
                    <a
                      href={`/concordance?q=${encodeURIComponent(candidate.word)}`}
                    >
                      <BookOpen size={12} /> Inspect evidence
                    </a>
                  </div>
                  {view === "period-distinctive" && (
                    <small className="vocab-distinctive-note">
                      Peak: {candidate.peak_period} · peak/other-period mean{" "}
                      {candidate.distinctiveness.toFixed(2)}×
                    </small>
                  )}
                </div>
                <Sparkline candidate={candidate} />
                {view === "increasing" || view === "decreasing" ? (
                  <strong
                    className={`vocab-delta ${candidate.delta_per_million >= 0 ? "up" : "down"}`}
                  >
                    {candidate.delta_per_million >= 0 ? (
                      <ArrowUpRight size={15} />
                    ) : (
                      <ArrowDownRight size={15} />
                    )}{" "}
                    {Math.abs(candidate.delta_per_million).toFixed(2)}
                    <small>/M</small>
                  </strong>
                ) : (
                  <strong className="vocab-delta">
                    {view === "frequent" || view === "rare"
                      ? format.format(candidate.total_count)
                      : view === "newly-observed"
                        ? candidate.first_period
                        : `${candidate.distinctiveness.toFixed(1)}×`}
                  </strong>
                )}
              </article>
            ))}
          </div>
        )}
        {data && heatmapCandidates.length > 0 && (
          <section
            className="vocab-heatmap-section"
            aria-labelledby="vocab-heatmap-title"
          >
            <div className="vocab-heatmap-heading">
              <div>
                <p className="archive-eyebrow">PERIOD × WORD</p>
                <h2 id="vocab-heatmap-title">
                  Frequency across the <em>sample.</em>
                </h2>
              </div>
              <p>
                Top {heatmapCandidates.length} ranked terms · occurrences per
                million eligible tokens
              </p>
            </div>
            <div className="vocab-heatmap-scroll">
              <table className="vocab-heatmap">
                <caption>
                  Token-normalized frequency for the first{" "}
                  {heatmapCandidates.length} results in the current ranking and
                  filter selection
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Word</th>
                    {data.periods.map((period) => (
                      <th scope="col" key={period.period}>
                        {period.period}
                        <small>{period.books} books</small>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {heatmapCandidates.map((candidate) => (
                    <tr key={candidate.word}>
                      <th scope="row">
                        <Link
                          href={`/concordance?q=${encodeURIComponent(candidate.word)}`}
                        >
                          {candidate.word}
                        </Link>
                      </th>
                      {candidate.frequency.map((point) => {
                        const value = point.per_million ?? 0;
                        const intensity =
                          Math.log1p(value) / Math.log1p(heatmapMaximum);
                        return (
                          <td
                            key={point.period}
                            title={`${point.period}: ${format.format(point.count)} occurrences in ${format.format(point.tokens)} tokens`}
                            style={{
                              backgroundColor: intensity
                                ? `rgba(184, 78, 53, ${0.1 + intensity * 0.62})`
                                : "transparent",
                              color: intensity > 0.56 ? "#fff" : "var(--ink)",
                            }}
                          >
                            {value.toFixed(value >= 100 ? 0 : 1)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="compare-chart-note">
              Cell shading uses log1p frequency scaled to this result set. Zero
              means no occurrence in the sampled books for that period, not
              historical absence.
            </p>
          </section>
        )}
        {data?.results.length === 0 && !loading && (
          <div className="archive-empty">
            No terms meet these filters in the selected periods.
          </div>
        )}
        <p className="archive-caution">
          Frequency rankings are unadjusted for author, genre, spelling
          variation, or evaluation uncertainty. Author prevalence counts
          distinct catalog author roles whose books contain a term within the
          selected periods; coauthored books count for each listed author.
          Author filters are not applied to frequency ranks. A sampled zero is
          not proof of historical absence. Every rate uses eligible period
          tokens as its denominator.
        </p>
      </div>
    </main>
  );
}
