"use client";

import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Download,
  Search,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

type Passage = {
  passage_id?: string;
  book_id: string;
  title: string;
  year: number;
  text: string;
  context_left?: string;
  match_text?: string;
  context_right?: string;
  original_start_byte?: number;
  original_end_byte?: number;
};
type ConcordanceResult = {
  query: string;
  mode?: "word" | "phrase" | "prefix";
  profile?: string;
  period: string;
  year_from?: number | null;
  year_to?: number | null;
  book_id?: string;
  limit: number;
  offset: number;
  results: Passage[];
  has_more: boolean;
  available_periods?: { period: string }[];
  source?: string;
  dataset?: {
    name?: string;
    profile?: string;
    source?: string;
    generated_at?: string;
    dataset_fingerprint?: string;
    sample_rule?: string;
    date_note?: string;
  };
  error?: string;
};
type Book = { id: string; title: string; year: number };

export default function ConcordancePage({
  initialQuery = "love",
  initialPeriod = "",
}: {
  initialQuery?: string;
  initialPeriod?: string;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [submittedQuery, setSubmittedQuery] = useState(initialQuery);
  const [mode, setMode] = useState<"word" | "phrase" | "prefix">(
    /\s/.test(initialQuery) ? "phrase" : "word",
  );
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [contextWidth, setContextWidth] = useState("80");
  const [yearFrom, setYearFrom] = useState("");
  const [yearTo, setYearTo] = useState("");
  const [bookId, setBookId] = useState("");
  const [profile, setProfile] = useState<"starter" | "full-corpus">("starter");
  const [books, setBooks] = useState<Book[]>([]);
  const [period, setPeriod] = useState(initialPeriod);
  const [periods, setPeriods] = useState<string[]>([]);
  const [results, setResults] = useState<Passage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [provenance, setProvenance] = useState<ConcordanceResult["dataset"]>();
  const [source, setSource] = useState("PG-19 starter concordance index");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    Promise.all([
      fetch("/api/atlas?word=love"),
      fetch("/api/books?limit=100"),
    ]).then(async ([periodResponse, bookResponse]) => {
      const [periodBody, bookBody] = await Promise.all([
        periodResponse.json() as Promise<{ periods?: { period: string }[] }>,
        bookResponse.json() as Promise<{ books?: Book[] }>,
      ]);
      setPeriods(periodBody.periods?.map((item) => item.period) ?? []);
      setBooks(bookBody.books ?? []);
    });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({
      q: submittedQuery,
      mode,
      case_sensitive: String(caseSensitive),
      context: contextWidth,
      profile,
      limit: "50",
      offset: "0",
    });
    if (period) params.set("period", period);
    if (yearFrom) params.set("year_from", yearFrom);
    if (yearTo) params.set("year_to", yearTo);
    if (bookId) params.set("book_id", bookId);
    fetch(`/api/concordance?${params}`, { signal: controller.signal })
      .then(async (response) => {
        const body = (await response.json()) as ConcordanceResult;
        if (!response.ok)
          throw new Error(body.error ?? "The concordance search failed.");
        setResults(body.results);
        setHasMore(body.has_more);
        setProvenance(body.dataset);
        setSource(body.source ?? "PG-19 concordance source");
        if (body.available_periods?.length)
          setPeriods(body.available_periods.map((item) => item.period));
        setError("");
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setResults([]);
          setHasMore(false);
          setError(
            reason instanceof Error
              ? reason.message
              : "The concordance search failed.",
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [
    revision,
    period,
    submittedQuery,
    mode,
    caseSensitive,
    contextWidth,
    yearFrom,
    yearTo,
    bookId,
    profile,
  ]);

  const search = (event: React.FormEvent) => {
    event.preventDefault();
    if (query.trim()) {
      setLoading(true);
      setSubmittedQuery(query.trim());
      setRevision((value) => value + 1);
    }
  };
  const loadMore = async () => {
    setLoading(true);
    const params = new URLSearchParams({
      q: submittedQuery,
      mode,
      case_sensitive: String(caseSensitive),
      context: contextWidth,
      profile,
      limit: "50",
      offset: String(results.length),
    });
    if (period) params.set("period", period);
    if (yearFrom) params.set("year_from", yearFrom);
    if (yearTo) params.set("year_to", yearTo);
    if (bookId) params.set("book_id", bookId);
    try {
      const response = await fetch(`/api/concordance?${params}`);
      const body = (await response.json()) as ConcordanceResult;
      if (!response.ok)
        throw new Error(body.error ?? "Could not load the next page.");
      setResults((current) => [...current, ...body.results]);
      setHasMore(body.has_more);
      setError("");
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not load the next page.",
      );
    } finally {
      setLoading(false);
    }
  };
  const exportResults = (format: "json" | "csv") => {
    const payload = {
      query: submittedQuery,
      mode,
      case_sensitive: caseSensitive,
      context_characters: Number(contextWidth),
      period: period || "all sampled centuries",
      year_from: yearFrom || null,
      year_to: yearTo || null,
      book_id: bookId || null,
      exported_at: new Date().toISOString(),
      loaded_result_count: results.length,
      has_more: hasMore,
      next_offset: hasMore ? results.length : null,
      source,
      dataset: provenance ?? null,
      results: results.map((passage) => ({
        ...passage,
        source_url: `https://www.gutenberg.org/ebooks/${passage.book_id}`,
      })),
    };
    let contents: string;
    if (format === "json") contents = JSON.stringify(payload, null, 2);
    else {
      const columns = [
        "query",
        "mode",
        "case_sensitive",
        "context_characters",
        "period",
        "year_from",
        "year_to",
        "book_filter",
        "source",
        "dataset_name",
        "dataset_profile",
        "dataset_fingerprint",
        "sample_rule",
        "dataset_generated_at",
        "dataset_date_note",
        "has_more",
        "passage_id",
        "book_id",
        "title",
        "year",
        "original_start_byte",
        "original_end_byte",
        "text",
        "source_url",
      ];
      const rows = results.map((passage) => [
        submittedQuery,
        mode,
        String(caseSensitive),
        contextWidth,
        period || "all sampled centuries",
        yearFrom,
        yearTo,
        bookId,
        source,
        provenance?.name ?? "",
        provenance?.profile ?? "",
        provenance?.dataset_fingerprint ?? "",
        provenance?.sample_rule ?? "",
        provenance?.generated_at ?? "",
        provenance?.date_note ?? "",
        String(hasMore),
        passage.passage_id ?? "",
        passage.book_id,
        passage.title,
        String(passage.year),
        String(passage.original_start_byte ?? ""),
        String(passage.original_end_byte ?? ""),
        passage.text,
        `https://www.gutenberg.org/ebooks/${passage.book_id}`,
      ]);
      contents = [columns, ...rows]
        .map((row) =>
          row.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(","),
        )
        .join("\n");
    }
    const url = URL.createObjectURL(
      new Blob([contents], {
        type:
          format === "json"
            ? "application/json;charset=utf-8"
            : "text/csv;charset=utf-8",
      }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `pg19-concordance-${
      submittedQuery
        .toLocaleLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "search"
    }.${format}`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <main className="archive-page" id="top">
      <header className="archive-top">
        <Link href="/" className="back-link">
          <ArrowLeft size={15} /> Return to the observatory
        </Link>
        <span>
          LEXICON ATLAS <i>·</i> HISTORICAL CONCORDANCE
        </span>
        <Link href="/corpus">
          Corpus record <ArrowRight size={13} />
        </Link>
      </header>
      <div className="archive-content">
        <p className="archive-eyebrow">PG-19 · SOURCE TEXT SEARCH</p>
        <h1>
          Back to the <em>page.</em>
        </h1>
        <p className="archive-deck">
          Search real sentences from the locally sampled books. Every result
          keeps its source title, reported year, stable passage ID, and byte
          range in the original downloaded text.
        </p>
        <form className="archive-search" onSubmit={search}>
          <label htmlFor="concordance-query">Word, phrase, or prefix</label>
          <div>
            <Search size={17} />
            <input
              id="concordance-query"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              maxLength={80}
              placeholder="Try love, nat, or natural philosophy"
            />
            <button type="submit" aria-label="Search source sentences">
              <ArrowRight size={17} />
            </button>
          </div>
        </form>
        <div className="concordance-search-options">
          <label>
            Corpus profile
            <select
              aria-label="Concordance corpus profile"
              value={profile}
              onChange={(event) => {
                const next = event.target.value as "starter" | "full-corpus";
                setLoading(true);
                setProfile(next);
                setPeriod("");
                setBookId("");
              }}
            >
              <option value="starter">Starter sample</option>
              <option value="full-corpus">Full corpus (local)</option>
            </select>
          </label>
          <label>
            Match type
            <select
              aria-label="Concordance match type"
              value={mode}
              onChange={(event) => {
                setLoading(true);
                setMode(event.target.value as "word" | "phrase" | "prefix");
              }}
            >
              <option value="word">Exact word</option>
              <option value="phrase">Contiguous phrase</option>
              <option value="prefix">Word prefix</option>
            </select>
          </label>
          <label className="concordance-case-toggle">
            <input
              aria-label="Case sensitive search"
              type="checkbox"
              checked={caseSensitive}
              onChange={(event) => {
                setLoading(true);
                setCaseSensitive(event.target.checked);
              }}
            />{" "}
            Case sensitive
          </label>
          <label>
            Context
            <input
              aria-label="Context width in characters"
              type="number"
              min="20"
              max="160"
              step="20"
              value={contextWidth}
              onChange={(event) => {
                setLoading(true);
                setContextWidth(event.target.value);
              }}
            />
          </label>
          <label>
            From year
            <input
              aria-label="Publication year from"
              type="number"
              min="1000"
              max="3000"
              value={yearFrom}
              onChange={(event) => {
                setLoading(true);
                setYearFrom(event.target.value);
              }}
            />
          </label>
          <label>
            To year
            <input
              aria-label="Publication year to"
              type="number"
              min="1000"
              max="3000"
              value={yearTo}
              onChange={(event) => {
                setLoading(true);
                setYearTo(event.target.value);
              }}
            />
          </label>
          <label>
            Source book
            <select
              aria-label="Filter by source book"
              value={bookId}
              disabled={profile === "full-corpus"}
              onChange={(event) => {
                setLoading(true);
                setBookId(event.target.value);
              }}
            >
              <option value="">
                All {profile === "starter" ? "sampled " : ""}books
              </option>
              {profile === "starter" &&
                books.map((book) => (
                  <option key={book.id} value={book.id}>
                    {book.year} · {book.title}
                  </option>
                ))}
            </select>
          </label>
        </div>
        <div className="archive-controls">
          <span>
            {loading
              ? "SEARCHING SOURCE TEXTS"
              : `${results.length}${hasMore ? "+" : ""} SOURCE PASSAGES`}
          </span>
          <div className="concordance-actions">
            <label>
              PERIOD{" "}
              <select
                value={period}
                onChange={(event) => {
                  setPeriod(event.target.value);
                  setLoading(true);
                }}
              >
                <option value="">All sampled centuries</option>
                {periods.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => exportResults("csv")}
              disabled={loading || !results.length}
            >
              <Download size={13} /> CSV
            </button>
            <button
              type="button"
              onClick={() => exportResults("json")}
              disabled={loading || !results.length}
            >
              <Download size={13} /> JSON
            </button>
          </div>
        </div>
        {error && (
          <div className="archive-error" role="alert">
            {error}
          </div>
        )}
        {!error && !loading && results.length === 0 && (
          <div className="archive-empty">
            No matching sentences were found in the sampled PG-19 concordance
            index.
          </div>
        )}
        <div className="archive-results" aria-live="polite">
          {results.map((passage, index) => (
            <article
              className="archive-result"
              key={passage.passage_id ?? `${passage.book_id}-${index}`}
            >
              <div className="archive-result-date">
                {passage.year}
                <small>PG-19</small>
              </div>
              <div>
                <p className="concordance-kwic">
                  <span className="kwic-left">
                    {passage.context_left ?? ""}
                  </span>
                  <mark>{passage.match_text ?? submittedQuery}</mark>
                  <span className="kwic-right">
                    {passage.context_right ?? passage.text}
                  </span>
                </p>
                <div className="archive-source">
                  <BookOpen size={13} />
                  <span>{passage.title}</span>
                  <a
                    href={`https://www.gutenberg.org/ebooks/${passage.book_id}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open source <ArrowRight size={11} />
                  </a>
                </div>
                <small className="archive-passage-reference">
                  {passage.passage_id ?? `PG-19:${passage.book_id}`} · original
                  UTF-8 bytes {passage.original_start_byte ?? "?"}–
                  {passage.original_end_byte ?? "?"}
                </small>
              </div>
            </article>
          ))}
        </div>
        {loading && results.length === 0 && (
          <div className="archive-empty">
            Searching the sampled PG-19 concordance index…
          </div>
        )}
        {hasMore && (
          <button
            className="archive-more"
            onClick={() => void loadMore()}
            disabled={loading}
          >
            {loading ? "Loading…" : "Load 50 more passages"}{" "}
            <ArrowRight size={14} />
          </button>
        )}
        <p className="archive-caution">
          {profile === "starter"
            ? "These passages come from the sampled books only. Search results do not indicate a phrase’s first use or prevalence outside this sample."
            : "Full-corpus results are served only from a complete local index with verified source checksums. Dates and eligibility follow the PG-19 metadata; inspect the corpus record for exclusions."}
        </p>
      </div>
    </main>
  );
}
