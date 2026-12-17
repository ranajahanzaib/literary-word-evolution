"use client";

import {
  ArrowDownRight,
  ArrowUpRight,
  BookOpen,
  Bookmark,
  Check,
  ChevronDown,
  CircleHelp,
  Compass,
  Download,
  ExternalLink,
  Globe2,
  Layers3,
  LibraryBig,
  Moon,
  Search,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Sprout,
  Sun,
  UserRound,
  Waypoints,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  getBookmarkedWordsSnapshot,
  getEmptyArraySnapshot,
  getRecentSearchesSnapshot,
  getServerThemeSnapshot,
  getThemeSnapshot,
  recordRecentSearch,
  setThemePreference,
  subscribePreferences,
  toggleBookmarkedWord,
} from "./preferences";

type Point = {
  period: string;
  count: number;
  tokens: number;
  books_containing: number;
  per_million: number | null;
  books_sampled?: number;
  book_balanced_per_million?: number | null;
  bootstrap_95_low?: number | null;
  bootstrap_95_high?: number | null;
  uncertainty_status?: string;
};
type Passage = { book_id: string; title: string; year: number; text: string };
type Analysis = { frequency: Point[]; passages: Passage[] };
type CollocationItem = {
  word: string;
  cooccurrence_sentences: number;
  normalized_pmi: number;
  positive_pmi: number;
  books_containing: number;
  evidence: Passage[];
};
type CollocationPeriod = {
  period: string;
  window_tokens: number;
  sentence_count: number;
  word_sentences: number;
  collocations: CollocationItem[];
};
type CollocationResponse = {
  word: string;
  metric: string;
  periods: CollocationPeriod[];
  error?: string;
};
type Book = {
  id: string;
  title: string;
  year: number;
  split: string;
  source_url: string;
  sha256: string;
  tokens: number;
};
type Atlas = {
  dataset: {
    name: string;
    profile: string;
    source: string;
    revision: string;
    generated_at: string;
    sample_rule: string;
    date_note: string;
    book_count: number;
    token_count: number;
    books: Book[];
  };
  periods: { period: string; tokens: number; books: number }[];
  analyses: Record<string, Analysis>;
  suggestions: string[];
};

const fmt = new Intl.NumberFormat("en-US");
const pretty = (value: number) =>
  value >= 1_000_000
    ? `${(value / 1_000_000).toFixed(1)}m`
    : value >= 1_000
      ? `${(value / 1_000).toFixed(1)}k`
      : fmt.format(value);

function FrequencyChart({
  points,
  word,
  onSelect,
}: {
  points: Point[];
  word: string;
  onSelect: (period: string) => void;
}) {
  const width = 760,
    height = 272,
    pad = { left: 44, right: 18, top: 18, bottom: 38 };
  const values = points.map((p) => p.per_million ?? 0),
    max = Math.max(1, ...values);
  const x = (i: number) =>
    pad.left +
    i * ((width - pad.left - pad.right) / Math.max(1, points.length - 1));
  const y = (v: number) =>
    height - pad.bottom - (v / max) * (height - pad.top - pad.bottom);
  const path = points
    .map((p, i) => `${i ? "L" : "M"}${x(i)},${y(p.per_million ?? 0)}`)
    .join(" ");
  return (
    <div className="chart-wrap">
      <svg
        role="group"
        aria-label={`Corpus-observed frequency of ${word} by century`}
        viewBox={`0 0 ${width} ${height}`}
        className="frequency-chart"
      >
        <defs>
          <linearGradient id="area" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="var(--rust)" stopOpacity=".19" />
            <stop offset="100%" stopColor="var(--rust)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <g key={f}>
            <line
              x1={pad.left}
              x2={width - pad.right}
              y1={y(max * f)}
              y2={y(max * f)}
              stroke="var(--line)"
              strokeDasharray={f ? "3 5" : undefined}
            />
            <text
              x={pad.left - 9}
              y={y(max * f) + 4}
              textAnchor="end"
              className="axis-label"
            >
              {(max * f).toFixed(max > 10 ? 0 : 1)}
            </text>
          </g>
        ))}
        <path
          d={`${path} L${x(points.length - 1)},${height - pad.bottom} L${x(0)},${height - pad.bottom} Z`}
          fill="url(#area)"
        />
        <path
          d={path}
          fill="none"
          stroke="var(--rust)"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {points.map((p, i) => (
          <g
            key={p.period}
            className="chart-point"
            onClick={() => onSelect(p.period)}
            tabIndex={0}
            role="button"
            aria-label={`${p.period}: ${p.per_million?.toFixed(2) ?? "no data"} per million`}
            onKeyDown={(e) =>
              (e.key === "Enter" || e.key === " ") && onSelect(p.period)
            }
          >
            <circle
              cx={x(i)}
              cy={y(p.per_million ?? 0)}
              r="11"
              fill="transparent"
            />
            <circle
              cx={x(i)}
              cy={y(p.per_million ?? 0)}
              r="4"
              fill="var(--paper2)"
              stroke="var(--rust)"
              strokeWidth="2"
            />
            <text
              x={x(i)}
              y={height - 12}
              textAnchor="middle"
              className="axis-label"
            >
              {p.period}
            </text>
          </g>
        ))}
      </svg>
      <div className="chart-caption">
        <span>
          <i className="legend-dot" /> Per million eligible tokens
        </span>
        <span>Click a period to inspect its evidence</span>
      </div>
      <details className="chart-data">
        <summary>View frequency values</summary>
        <table>
          <caption>Observed frequency of {word} by period</caption>
          <thead>
            <tr>
              <th scope="col">Period</th>
              <th scope="col">Count</th>
              <th scope="col">Eligible tokens</th>
              <th scope="col">Token-weighted /M</th>
              <th scope="col">Book-balanced /M</th>
              <th scope="col">Document bootstrap 95% interval</th>
            </tr>
          </thead>
          <tbody>
            {points.map((point) => (
              <tr key={point.period}>
                <th scope="row">{point.period}</th>
                <td>{fmt.format(point.count)}</td>
                <td>{fmt.format(point.tokens)}</td>
                <td>{point.per_million?.toFixed(2) ?? "—"}</td>
                <td>
                  {point.book_balanced_per_million?.toFixed(2) ?? "—"}{" "}
                  <small>n={point.books_sampled ?? "—"}</small>
                </td>
                <td title={point.uncertainty_status}>
                  {point.bootstrap_95_low != null &&
                  point.bootstrap_95_high != null
                    ? `${point.bootstrap_95_low.toFixed(2)}–${point.bootstrap_95_high.toFixed(2)}`
                    : "Not estimated"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="frequency-uncertainty-note">
          The interval resamples books, not individual word tokens. It is
          withheld below five sampled books and does not account for corpus
          selection or publication-date uncertainty.
        </p>
      </details>
    </div>
  );
}

export default function Home({
  initialWord = "love",
  initialCompare = "",
  initialPeriod = "",
}: {
  initialWord?: string;
  initialCompare?: string;
  initialPeriod?: string;
}) {
  const router = useRouter();
  const [data, setData] = useState<Atlas | null>(null);
  const [error, setError] = useState("");
  const [word, setWord] = useState(initialWord);
  const [query, setQuery] = useState("");
  const [compareQuery, setCompareQuery] = useState("");
  const [compareWord, setCompareWord] = useState(initialCompare);
  const [period, setPeriod] = useState(initialPeriod);
  const [menuOpen, setMenuOpen] = useState(false);
  const initialRequest = useRef<AbortController | null>(null);
  const savedWordsSnapshot = useSyncExternalStore(
    subscribePreferences,
    getBookmarkedWordsSnapshot,
    getEmptyArraySnapshot,
  );
  const saved = (JSON.parse(savedWordsSnapshot) as string[]).includes(word);
  const recentSearches = JSON.parse(
    useSyncExternalStore(
      subscribePreferences,
      getRecentSearchesSnapshot,
      getEmptyArraySnapshot,
    ),
  ) as string[];
  const bookmarkedWords = JSON.parse(savedWordsSnapshot) as string[];
  const theme = useSyncExternalStore(
    subscribePreferences,
    getThemeSnapshot,
    getServerThemeSnapshot,
  );
  const [collocationData, setCollocationData] =
    useState<CollocationResponse | null>(null);
  const [collocationError, setCollocationError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    initialRequest.current = controller;
    const params = new URLSearchParams({ word: initialWord });
    if (initialCompare) params.set("compare", initialCompare);
    fetch(`/api/atlas?${params}`, { signal: controller.signal })
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.error);
        return body as Atlas;
      })
      .then((body) => {
        if (controller.signal.aborted) return;
        setData(body);
        setWord(
          body.analyses[initialWord]
            ? initialWord
            : (Object.keys(body.analyses)[0] ?? ""),
        );
        if (!body.analyses[initialCompare]) setCompareWord("");
      })
      .catch((e: Error) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [initialWord, initialCompare]);
  const analysis = data?.analyses[word];
  const comparison = compareWord ? data?.analyses[compareWord] : undefined;
  const selectedPoint =
    analysis?.frequency.find((p) => p.period === period) ??
    analysis?.frequency.at(-1);
  const selectedCollocations = collocationData?.periods.find(
    (p) => p.period === (period || selectedPoint?.period),
  );
  const evidence = useMemo(() => {
    if (!analysis) return [];
    return analysis.passages
      .filter((p) =>
        period ? `${Math.floor(p.year / 100) * 100}s` === period : true,
      )
      .slice(0, 4);
  }, [analysis, period]);
  useEffect(() => {
    if (!word || !analysis) return;
    const params = new URLSearchParams({ word, limit: "10" });
    params.set("period", period || selectedPoint?.period || "");
    const controller = new AbortController();
    fetch(`/api/collocations?${params}`, { signal: controller.signal })
      .then(async (response) => {
        const result = (await response.json()) as CollocationResponse;
        if (!response.ok)
          throw new Error(
            result.error ?? "Unable to calculate contextual associations.",
          );
        setCollocationData(result);
        setCollocationError("");
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setCollocationData(null);
        setCollocationError(
          reason instanceof Error
            ? reason.message
            : "Unable to calculate contextual associations.",
        );
      });
    return () => controller.abort();
  }, [word, period, analysis, selectedPoint?.period]);
  const updateUrl = (
    nextWord: string,
    nextCompare = compareWord,
    nextPeriod = period,
  ) => {
    const params = new URLSearchParams({ word: nextWord });
    if (nextCompare) params.set("compare", nextCompare);
    if (nextPeriod) params.set("period", nextPeriod);
    // The selected data is already loaded in this component. Keep the URL
    // shareable without starting a second server navigation.
    window.history.replaceState(null, "", `/?${params}`);
  };
  const selectPeriod = (value: string) => {
    setPeriod(value);
    updateUrl(word, compareWord, value);
  };
  const submitWord = async (value: string, setter: (word: string) => void) => {
    const normalized = value.trim().toLocaleLowerCase();
    if (!normalized) return;
    if (/\s/.test(normalized)) {
      recordRecentSearch(normalized);
      router.push(
        `/concordance?q=${encodeURIComponent(normalized)}&mode=phrase`,
      );
      return;
    }
    const params = new URLSearchParams({ word: normalized });
    if (compareWord) params.set("compare", compareWord);
    const response = await fetch(`/api/atlas?${params}`);
    const body = (await response.json()) as Atlas | { error: string };
    if (!response.ok) {
      setError("error" in body ? body.error : "Unable to read corpus data.");
      return;
    }
    const result = body as Atlas;
    if (!result.analyses[normalized]) {
      setError(
        `“${normalized}” has no indexed occurrence in this PG-19 starter sample.`,
      );
      return;
    }
    // An earlier page load must not replace a successfully selected word.
    initialRequest.current?.abort();
    recordRecentSearch(normalized);
    setData(result);
    setError("");
    setter(normalized);
    setQuery("");
    setCompareQuery("");
    updateUrl(normalized, compareWord, period);
  };
  const submitComparison = async (value: string) => {
    const normalized = value.trim().toLocaleLowerCase();
    if (!normalized) return;
    const params = new URLSearchParams({ word, compare: normalized });
    const response = await fetch(`/api/atlas?${params}`);
    const body = (await response.json()) as Atlas | { error: string };
    if (!response.ok) {
      setError("error" in body ? body.error : "Unable to read corpus data.");
      return;
    }
    const result = body as Atlas;
    if (!result.analyses[normalized]) {
      setError(
        `“${normalized}” has no indexed occurrence in this PG-19 starter sample.`,
      );
      return;
    }
    initialRequest.current?.abort();
    setData(result);
    setCompareWord(normalized);
    setCompareQuery("");
    setError("");
    updateUrl(word, normalized, period);
  };
  const exportCsv = () => {
    if (!analysis) return;
    const rows = [
      [
        "record_type",
        "field",
        "value",
        "word",
        "period",
        "raw_count",
        "eligible_tokens",
        "token_weighted_per_million",
        "books_containing",
        "books_sampled",
        "book_balanced_per_million",
        "bootstrap_95_low",
        "bootstrap_95_high",
        "uncertainty_status",
      ],
    ];
    const provenance = (field: string, value: string) =>
      rows.push(["provenance", field, value, ...Array(11).fill("")]);
    provenance("dataset", data?.dataset.name ?? "");
    provenance("profile", data?.dataset.profile ?? "");
    provenance("source", data?.dataset.source ?? "");
    provenance("sample_rule", data?.dataset.sample_rule ?? "");
    provenance("generated_at", data?.dataset.generated_at ?? "");
    provenance("date_note", data?.dataset.date_note ?? "");
    const points = analysis.frequency.filter(
      (point) => !period || point.period === period,
    );
    rows.push(
      ...points.map((p) => [
        "frequency",
        "",
        "",
        word,
        p.period,
        String(p.count),
        String(p.tokens),
        String(p.per_million ?? ""),
        String(p.books_containing),
        String(p.books_sampled ?? ""),
        String(p.book_balanced_per_million ?? ""),
        String(p.bootstrap_95_low ?? ""),
        String(p.bootstrap_95_high ?? ""),
        p.uncertainty_status ?? "",
      ]),
    );
    const blob = new Blob(
      [
        rows
          .map((row) =>
            row
              .map((cell) => `"${String(cell).replaceAll('"', '""')}"`)
              .join(","),
          )
          .join("\n"),
      ],
      { type: "text/csv;charset=utf-8" },
    );
    const url = URL.createObjectURL(blob),
      anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${word}-pg19-frequency.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };
  const toggleTheme = () =>
    setThemePreference(theme === "light" ? "dark" : "light");
  const suggestionWords = data?.suggestions ?? [];

  return (
    <div className="app-shell">
      <aside className={`sidebar ${menuOpen ? "sidebar-open" : ""}`}>
        <a href="#top" className="brand">
          <span className="brand-mark">
            <Sprout size={20} />
          </span>
          <span>
            <strong>Lexicon Atlas</strong>
            <small>HISTORICAL CORPUS</small>
          </span>
        </a>
        <div className="nav-label">WORKSPACE</div>
        <nav className="nav-list" aria-label="Research sections">
          <Link className="nav-item" href="/explore">
            <Compass size={17} />
            <span>Guided exploration</span>
          </Link>
          <a className="nav-item active" href="#observatory">
            <Waypoints size={17} />
            <span>Word observatory</span>
            <span className="nav-index">01</span>
          </a>
          <a className="nav-item" href="#frequency">
            <Layers3 size={17} />
            <span>Frequency through time</span>
          </a>
          <a className="nav-item" href="/concordance">
            <BookOpen size={17} />
            <span>Concordance explorer</span>
          </a>
          <a
            className="nav-item"
            href={`/compare?word=${encodeURIComponent(word)}${compareWord ? `&compare=${encodeURIComponent(compareWord)}` : ""}${period ? `&period=${encodeURIComponent(period)}` : ""}`}
          >
            <SlidersHorizontal size={17} />
            <span>Compare words</span>
          </a>
          <a className="nav-item" href="/semantic-atlas">
            <Waypoints size={17} />
            <span>Semantic atlas</span>
          </a>
          <Link className="nav-item" href="/authors">
            <UserRound size={17} />
            <span>Author profiles</span>
          </Link>
          <a className="nav-item" href="/vocabulary">
            <Sparkles size={17} />
            <span>Vocabulary shifts</span>
          </a>
        </nav>
        <div className="nav-label nav-label-space">DATA & METHODS</div>
        <nav className="nav-list">
          <a className="nav-item" href="/corpus">
            <Globe2 size={17} />
            <span>Corpus observatory</span>
          </a>
          <Link className="nav-item" href="/books">
            <BookOpen size={17} />
            <span>Historical book library</span>
          </Link>
          <Link className="nav-item" href="/research">
            <Waypoints size={17} />
            <span>Research register</span>
          </Link>
          <a className="nav-item" href="/methodology">
            <LibraryBig size={17} />
            <span>Methodology</span>
          </a>
          <Link className="nav-item" href="/settings">
            <Settings2 size={17} />
            <span>Settings</span>
          </Link>
        </nav>
        <div className="sidebar-bottom">
          <div className="corpus-badge">
            <span className="pulse" />
            <span>{data ? "Corpus connected" : "Connecting to corpus"}</span>
            <CircleHelp size={14} />
          </div>
          <p>
            Historical English literature
            <br />
            {data
              ? `· ${data.dataset.book_count} books in this sample`
              : "· PG-19 starter sample"}
          </p>
          <a
            className="source-link"
            href="https://github.com/google-deepmind/pg19"
            target="_blank"
            rel="noreferrer"
          >
            PG-19 source <ExternalLink size={12} />
          </a>
        </div>
      </aside>
      {menuOpen && (
        <button
          className="mobile-scrim"
          onClick={() => setMenuOpen(false)}
          aria-label="Close menu"
        />
      )}
      <main className="main-content" id="top">
        <header className="topbar">
          <button
            className="mobile-menu"
            aria-label="Open navigation"
            onClick={() => setMenuOpen(true)}
          >
            <span />
            <span />
          </button>
          <div className="breadcrumb">
            <span>ANALYTICS</span>
            <span className="crumb-slash">/</span>
            <b>WORD OBSERVATORY</b>
          </div>
          <div className="top-actions">
            <span className="data-status">
              <span className="status-dot" />
              {data ? "Corpus data available" : "Loading corpus"}
            </span>
            <button
              className="command-trigger"
              onClick={(event) =>
                window.dispatchEvent(
                  new CustomEvent("lexicon-atlas-open-command-palette", {
                    detail: { trigger: event.currentTarget },
                  }),
                )
              }
            >
              <Search size={15} />
              <span>Search or jump</span>
              <kbd>⌘ K</kbd>
            </button>
            <button
              className="icon-button"
              aria-label={`Switch to ${theme === "light" ? "dark" : "light"} theme`}
              onClick={toggleTheme}
            >
              {theme === "light" ? <Moon size={16} /> : <Sun size={16} />}
            </button>
            <button
              className={`icon-button ${saved ? "saved" : ""}`}
              aria-label={
                saved
                  ? "Remove bookmark for current word"
                  : "Bookmark current word"
              }
              onClick={() => toggleBookmarkedWord(word)}
            >
              {saved ? <Check size={17} /> : <Bookmark size={17} />}
            </button>
            <span className="workspace-label">PG-19 STARTER</span>
          </div>
        </header>
        <div className="page-wrap">
          <section className="intro-row">
            <div>
              <p className="eyebrow">
                <span>PG-19 · REAL-DATA STARTER</span>
                <span className="eyebrow-line" />
              </p>
              <h1>Historical word observatory</h1>
              <p className="intro-copy">
                Explore frequency, context, and change across the sampled
                literary record.
              </p>
            </div>
          </section>
          <section className="search-band" aria-label="Search corpus">
            <div className="search-icon">
              <Search size={18} />
            </div>
            <form
              className="search-form"
              onSubmit={(e) => {
                e.preventDefault();
                void submitWord(query, setWord);
              }}
            >
              <label htmlFor="word-search">Search a word or phrase</label>
              <input
                id="word-search"
                list="word-search-suggestions"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Try “love”, “nature”, or “science”…"
              />
              <datalist id="word-search-suggestions">
                {[...new Set([...recentSearches, ...bookmarkedWords])].map(
                  (item) => (
                    <option key={item} value={item} />
                  ),
                )}
              </datalist>
              <button
                type="submit"
                className="search-submit"
                aria-label="Search word"
              >
                <Search size={17} />
              </button>
            </form>
            <div className="search-hint">
              {data ? "On-demand corpus lookup" : "Corpus index"}
              <span>·</span> {data ? "PG-19 starter" : "awaiting data"}
            </div>
          </section>
          {error && (
            <div className="data-alert">
              <CircleHelp size={17} />
              <span>{error}</span>
            </div>
          )}
          <section className="research-heading" id="observatory">
            <div>
              <div className="section-kicker">
                <span>WORD ANALYSIS</span>
                <span>·</span>
                <span>{data?.dataset.book_count ?? "—"} SOURCE BOOKS</span>
              </div>
              <h2>
                Frequency and context for <em>{word}</em>
              </h2>
            </div>
            <div className="heading-actions">
              <span className="evidence-tag">
                <span className="tiny-check">✓</span> EVIDENCE LINKED
              </span>
              <Link className="text-button" href={`/word/${encodeURIComponent(word)}${period ? `?period=${encodeURIComponent(period)}` : ""}`}>
                Open word workspace <ArrowUpRight size={15} />
              </Link>
              <button className="text-button" onClick={exportCsv}>
                <Download size={15} /> Export data
              </button>
            </div>
          </section>
          {analysis && (
            <>
              <section className="stat-row" aria-label={`Summary for ${word}`}>
                <div className="stat-card stat-primary">
                  <span className="stat-label">
                    OBSERVED FREQUENCY <CircleHelp size={13} />
                  </span>
                  <strong>
                    {selectedPoint?.per_million?.toFixed(2) ?? "—"}
                    <small> / million</small>
                  </strong>
                  <span className="stat-foot">
                    {selectedPoint
                      ? `${fmt.format(selectedPoint.count)} occurrences in ${selectedPoint.period}`
                      : "No eligible observations"}
                  </span>
                </div>
                <div className="stat-card">
                  <span className="stat-label">BOOKS WITH THE WORD</span>
                  <strong>
                    {selectedPoint
                      ? fmt.format(selectedPoint.books_containing)
                      : "—"}
                    <small> books</small>
                  </strong>
                  <span className="stat-foot">
                    Source documents containing the form
                  </span>
                </div>
                <div className="stat-card">
                  <span className="stat-label">CORPUS COVERAGE</span>
                  <strong>
                    {data?.dataset.book_count ?? 0}
                    <small> books</small>
                  </strong>
                  <span className="stat-foot">
                    {pretty(data?.dataset.token_count ?? 0)} analyzed tokens
                  </span>
                </div>
                <div className="stat-card stat-change">
                  <span className="stat-label">CHANGE IN THIS SAMPLE</span>
                  <strong>
                    {analysis.frequency.length > 1 &&
                    analysis.frequency[0].per_million !== 0
                      ? `${(((analysis.frequency.at(-1)?.per_million ?? 0) / (analysis.frequency[0].per_million ?? 1) - 1) * 100).toFixed(0)}%`
                      : "—"}
                    {(analysis.frequency.at(-1)?.per_million ?? 0) >=
                    (analysis.frequency[0]?.per_million ?? 0) ? (
                      <ArrowUpRight size={18} />
                    ) : (
                      <ArrowDownRight size={18} />
                    )}
                  </strong>
                  <span className="stat-foot">
                    First to last sampled period
                  </span>
                </div>
              </section>
              <section className="analysis-grid" id="frequency">
                <article className="panel frequency-panel">
                  <div className="panel-head">
                    <div>
                      <div className="panel-overline">FREQUENCY TREND</div>
                      <h3>Frequency through time</h3>
                      <p>
                        How often <em>{word}</em> appears in this sample
                      </p>
                    </div>
                    <label className="period-select">
                      <span className="sr-only">Filter by period</span>
                      <select
                        value={period}
                        onChange={(event) => selectPeriod(event.target.value)}
                      >
                        <option value="">All periods</option>
                        {analysis.frequency.map((point) => (
                          <option key={point.period} value={point.period}>
                            {point.period}
                          </option>
                        ))}
                      </select>
                      <ChevronDown size={14} />
                    </label>
                  </div>
                  <FrequencyChart
                    points={analysis.frequency}
                    word={word}
                    onSelect={selectPeriod}
                  />
                  <div className="method-note">
                    <span className="note-mark">i</span>
                    <p>
                      Counts are normalized by eligible tokens in each sampled
                      period. A period with no books is omitted rather than
                      interpolated.
                    </p>
                    <button
                      onClick={() => router.push("/methodology#frequency")}
                      aria-label="Read frequency method"
                    >
                      <BookOpen size={14} />
                    </button>
                  </div>
                </article>
                <article className="panel context-panel">
                  <div className="panel-head">
                    <div>
                      <div className="panel-overline">PASSAGE CONTEXT</div>
                      <h3>Read the word in context</h3>
                    </div>
                    <span className="mini-count">
                      {evidence.length} PASSAGES
                    </span>
                  </div>
                  {evidence.length ? (
                    <div className="passage-list">
                      {evidence.slice(0, 3).map((item, i) => (
                        <div className="passage" key={`${item.book_id}-${i}`}>
                          <div className="passage-meta">
                            <span>{item.year}</span>
                            <span className="meta-divider">·</span>
                            <span>{item.title}</span>
                            <a
                              href={`https://www.gutenberg.org/ebooks/${item.book_id}`}
                              target="_blank"
                              rel="noreferrer"
                              aria-label={`Open source book ${item.book_id}`}
                            >
                              <ExternalLink size={12} />
                            </a>
                          </div>
                          <p>{highlight(item.text, word)}</p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="empty-evidence">
                      <BookOpen size={22} />
                      <p>No sampled passage for this period.</p>
                      <button onClick={() => selectPeriod("")}>
                        View all periods
                      </button>
                    </div>
                  )}
                  <a
                    className="panel-footer-link"
                    href={`/concordance?q=${encodeURIComponent(word)}${period ? `&period=${encodeURIComponent(period)}` : ""}`}
                  >
                    Open concordance
                  </a>
                </article>
              </section>
              <section className="lower-grid">
                <article className="panel compare-panel" id="compare">
                  <div className="panel-head">
                    <div>
                      <div className="panel-overline">WORD COMPARISON</div>
                      <h3>Compare frequency</h3>
                      <p>Corpus-observed rate by period</p>
                    </div>
                    <span className="compare-symbol">↔</span>
                  </div>
                  <form
                    className="compare-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void submitComparison(compareQuery);
                    }}
                  >
                    <div className="compare-word selected-word">
                      <span className="compare-dot rust" />
                      {word}
                    </div>
                    <span className="compare-vs">WITH</span>
                    <input
                      value={compareQuery}
                      onChange={(e) => setCompareQuery(e.target.value)}
                      placeholder={compareWord || "Add another word"}
                      aria-label="Word to compare"
                    />
                    <button aria-label="Compare word" type="submit">
                      <Search size={15} />
                    </button>
                  </form>
                  {compareWord && comparison ? (
                    <div className="compare-result">
                      <div className="compare-legend">
                        <span>
                          <i className="legend-dot" />
                          {word}
                        </span>
                        <span>
                          <i className="legend-dot blue-dot" />
                          {compareWord}
                        </span>
                      </div>
                      <div className="compare-bars">
                        {analysis.frequency.map((p) => {
                          const q = comparison.frequency.find(
                            (x) => x.period === p.period,
                          );
                          const max = Math.max(
                            1,
                            p.per_million ?? 0,
                            q?.per_million ?? 0,
                          );
                          return (
                            <div key={p.period} className="compare-bar-row">
                              <span>{p.period}</span>
                              <div>
                                <i
                                  style={{
                                    width: `${((p.per_million ?? 0) / max) * 100}%`,
                                  }}
                                />
                                <b
                                  style={{
                                    width: `${((q?.per_million ?? 0) / max) * 100}%`,
                                  }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      <button
                        className="clear-compare"
                        onClick={() => {
                          setCompareWord("");
                          updateUrl(word, "", period);
                        }}
                      >
                        Clear comparison <X size={12} />
                      </button>
                    </div>
                  ) : (
                    <div className="compare-empty">
                      <span>+</span>
                      <p>
                        Choose another word to see its frequency alongside{" "}
                        <em>{word}</em>.
                      </p>
                    </div>
                  )}
                </article>
                <article className="panel coverage-panel" id="coverage">
                  <div className="panel-head">
                    <div>
                      <div className="panel-overline">SAMPLE COVERAGE</div>
                      <h3>Corpus coverage</h3>
                    </div>
                    <Globe2 size={18} className="muted-icon" />
                  </div>
                  <div className="coverage-numbers">
                    <div>
                      <strong>{data?.dataset.book_count ?? 0}</strong>
                      <span>books</span>
                    </div>
                    <div>
                      <strong>{pretty(data?.dataset.token_count ?? 0)}</strong>
                      <span>tokens</span>
                    </div>
                    <div>
                      <strong>{data?.periods.length ?? 0}</strong>
                      <span>periods</span>
                    </div>
                  </div>
                  <div className="period-strip">
                    {data?.periods.map((p) => (
                      <button
                        key={p.period}
                        onClick={() => selectPeriod(p.period)}
                        title={`${p.books} books · ${fmt.format(p.tokens)} tokens`}
                        className={period === p.period ? "period-active" : ""}
                      >
                        <span
                          style={{
                            height: `${Math.max(12, Math.sqrt(p.tokens / Math.max(1, ...data.periods.map((x) => x.tokens))) * 42)}px`,
                          }}
                        />
                        <small>{p.period}</small>
                      </button>
                    ))}
                  </div>
                  <p className="coverage-note">{data?.dataset.date_note}</p>
                  <details className="chart-data coverage-data">
                    <summary>View corpus coverage values</summary>
                    <table>
                      <caption>Sample coverage by period</caption>
                      <thead><tr><th scope="col">Period</th><th scope="col">Books</th><th scope="col">Eligible tokens</th></tr></thead>
                      <tbody>{data?.periods.map((item) => (
                        <tr key={item.period}><th scope="row">{item.period}</th><td>{fmt.format(item.books)}</td><td>{fmt.format(item.tokens)}</td></tr>
                      ))}</tbody>
                    </table>
                  </details>
                </article>
              </section>
              <section
                className="panel collocation-panel"
                aria-labelledby="collocation-heading"
              >
                <div className="panel-head">
                  <div>
                    <div className="panel-overline">
                      CONTEXTUAL ASSOCIATIONS
                    </div>
                    <h3 id="collocation-heading">Words found nearby</h3>
                    <p>
                      {selectedCollocations
                        ? `${selectedCollocations.period} · ±${selectedCollocations.window_tokens} tokens · ${fmt.format(selectedCollocations.sentence_count)} sampled sentences`
                        : "Sentence-window neighbors in the source texts"}
                    </p>
                  </div>
                  <CircleHelp size={17} className="muted-icon" />
                </div>
                <p className="collocation-method">
                  Ranks use normalized PMI over sentence co-occurrence. Each
                  association requires at least two sentences; expand a row to
                  inspect the passages counted.
                </p>
                {collocationError ? (
                  <div className="collocation-empty">{collocationError}</div>
                ) : !selectedCollocations ? (
                  <div className="collocation-empty">
                    Calculating associations from the sampled books…
                  </div>
                ) : selectedCollocations.collocations.length ? (
                  <div className="collocation-list">
                    {selectedCollocations.collocations.map((item, index) => (
                      <details className="collocation-item" key={item.word}>
                        <summary>
                          <span className="collocation-rank">
                            {String(index + 1).padStart(2, "0")}
                          </span>
                          <strong>{item.word}</strong>
                          <span className="collocation-bar">
                            <i
                              style={{
                                width: `${Math.max(3, Math.min(100, item.normalized_pmi * 100))}%`,
                              }}
                            />
                          </span>
                          <span className="collocation-score">
                            {item.normalized_pmi.toFixed(2)}
                          </span>
                          <span className="collocation-count">
                            {item.cooccurrence_sentences} sentences
                          </span>
                        </summary>
                        <div className="collocation-evidence">
                          {item.evidence.map((passage) => (
                            <div key={passage.book_id}>
                              <p>
                                {highlight(passage.text, word)}{" "}
                                <b>· {item.word}</b>
                              </p>
                              <span>
                                {passage.year} · {passage.title}
                              </span>
                              <a
                                href={`https://www.gutenberg.org/ebooks/${passage.book_id}`}
                                target="_blank"
                                rel="noreferrer"
                              >
                                Source <ExternalLink size={11} />
                              </a>
                            </div>
                          ))}
                        </div>
                      </details>
                    ))}
                  </div>
                ) : (
                  <div className="collocation-empty">
                    No contextual association met the minimum support threshold
                    for this period.
                  </div>
                )}
                <div className="collocation-foot">
                  PMI is a descriptive association measure, not embedding
                  similarity, synonymy, or evidence of semantic change.
                </div>
              </section>
              <section className="concordance-section" id="evidence">
                <div className="section-header">
                  <div>
                    <div className="section-kicker">
                      <span>PASSAGE EVIDENCE</span>
                    </div>
                    <h2>Concordance</h2>
                    <p>
                      Original PG-19 passages containing <em>{word}</em>.
                    </p>
                  </div>
                  <label className="concordance-filter">
                    <span className="sr-only">Filter passages by period</span>
                    <select
                      value={period}
                      onChange={(event) => selectPeriod(event.target.value)}
                    >
                      <option value="">All periods</option>
                      {analysis.frequency.map((point) => (
                        <option key={point.period} value={point.period}>
                          {point.period}
                        </option>
                      ))}
                    </select>
                    <ChevronDown size={14} />
                  </label>
                </div>
                <div className="concordance-list">
                  {analysis.passages
                    .filter(
                      (p) =>
                        !period ||
                        `${Math.floor(p.year / 100) * 100}s` === period,
                    )
                    .slice(0, 4)
                    .map((p, i) => (
                      <article
                        className="concordance-item"
                        key={`${p.book_id}-${i}`}
                      >
                        <div className="concordance-year">
                          {p.year}
                          <span>PG-19</span>
                        </div>
                        <div className="concordance-body">
                          <p>{highlight(p.text, word)}</p>
                          <div className="concordance-source">
                            <BookOpen size={13} />
                            <span>{p.title}</span>
                            <a
                              href={`https://www.gutenberg.org/ebooks/${p.book_id}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              Source text <ExternalLink size={11} />
                            </a>
                          </div>
                        </div>
                      </article>
                    ))}
                  {analysis.passages.length === 0 && (
                    <div className="no-results">
                      No concordance entries were found for this word in the
                      starter sample.
                    </div>
                  )}
                </div>
              </section>
              <section className="suggestions">
                <div className="suggestion-title">
                  <Sparkles size={16} />
                  <span>FOLLOW ANOTHER THREAD</span>
                </div>
                {suggestionWords.map((candidate) => (
                  <button
                    key={candidate}
                    onClick={() => {
                      void submitWord(candidate, setWord);
                      setPeriod("");
                      document
                        .querySelector("#observatory")
                        ?.scrollIntoView({ behavior: "smooth" });
                    }}
                  >
                    {candidate}
                    <ArrowUpRight size={13} />
                  </button>
                ))}
              </section>
              <footer className="footer">
                <div>
                  <span>LEXICON ATLAS</span>
                  <span>·</span>
                  <span>PG-19 · REAL-DATA STARTER</span>
                </div>
                <p>
                  Corpus observations describe this sample of surviving books.
                  They do not represent language use across a population.
                </p>
                <a href="/methodology">Read the methodology</a>
              </footer>
            </>
          )}
          {!analysis && !error && (
            <div className="loading-state">
              <span className="loading-orbit" />
              <p>Opening the archive…</p>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

function highlight(text: string, word: string) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "gi"));
  return parts.map((part, i) =>
    part.toLowerCase() === word.toLowerCase() ? (
      <mark key={i}>{part}</mark>
    ) : (
      part
    ),
  );
}
