"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";

type Author = { id: string; name: string };
type Evidence = { book_id: string; title: string; source_url: string; text: string };
type Result = {
  word: string;
  period: string | null;
  authors: (Author & {
    books: number; tokens: number; count: number; books_containing: number;
    per_million: number | null; sentences: number; target_sentences: number;
    collocations: {
      word: string; normalized_pmi: number; relative_log2_rate: number | null; cooccurrence_sentences: number;
      books_containing: number; evidence: Evidence[];
    }[];
  })[];
  provenance: { method: string; scope: string };
  error?: string;
};
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

export default function AuthorComparison({
  authors, periods,
}: { authors: Author[]; periods: string[] }) {
  const [word, setWord] = useState("love");
  const [period, setPeriod] = useState("");
  const [submitted, setSubmitted] = useState<{ word: string; period: string } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const ids = authors.map((author) => author.id).join(",");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const initial = params.get("term");
    if (initial) {
      const initialPeriod = params.get("period") ?? "";
      queueMicrotask(() => {
        setWord(initial);
        setPeriod(initialPeriod);
        setSubmitted({ word: initial, period: initialPeriod });
      });
    }
  }, []);

  useEffect(() => {
    if (!submitted || !ids) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ word: submitted.word });
    for (const id of ids.split(",")) params.append("author", id);
    if (submitted.period) params.set("period", submitted.period);
    async function analyze() {
      await Promise.resolve();
      if (controller.signal.aborted) return;
      setLoading(true);
      setError("");
      setResult(null);
      return fetch(`/api/author-comparison?${params}`, { signal: controller.signal });
    }
    analyze()
      .then(async (response) => {
        if (!response) return;
        const body = (await response.json()) as Result;
        if (!response.ok) throw new Error(body.error ?? "Comparison is unavailable.");
        setResult(body);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setError(reason instanceof Error ? reason.message : "Comparison is unavailable.");
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [ids, submitted]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const term = word.trim().toLocaleLowerCase();
    if (!term) return;
    const params = new URLSearchParams(window.location.search);
    params.set("term", term);
    if (period) params.set("period", period);
    else params.delete("period");
    window.history.replaceState(null, "", `${window.location.pathname}?${params}`);
    setSubmitted({ word: term, period });
  }

  return (
    <section className="author-panel author-analysis" aria-label="Author word analysis">
      <div className="authors-section-title">
        <div><span>AUTHOR-STRATIFIED ANALYSIS</span><h2>Word frequencies and collocations</h2></div>
      </div>
      <p className="author-section-note">
        Compare rates per million eligible tokens and collocations within each author’s sampled books.
        Differences may also reflect genre, period and book selection.
      </p>
      <form className="author-analysis-form" onSubmit={submit}>
        <label>Target word
          <input value={word} onChange={(event) => setWord(event.target.value)} required maxLength={100} />
        </label>
        <label>Publication period
          <select value={period} onChange={(event) => setPeriod(event.target.value)}>
            <option value="">All periods</option>
            {[...new Set([...periods, ...(period && !periods.includes(period) ? [period] : [])])].sort().map((item) =>
              <option key={item} value={item}>{item}</option>)}
          </select>
        </label>
        <button type="submit">Analyze word</button>
      </form>
      {loading && <p role="status">Analyzing sampled books…</p>}
      {error && <p className="archive-error" role="alert">{error}</p>}
      {result && (
        <>
          <p className="author-section-note">{result.provenance.method} {result.provenance.scope}</p>
          <div className="author-analysis-grid">
            {result.authors.map((author) => (
              <article key={author.id} className="author-analysis-column">
                <h3><Link href={`/authors/${author.id}`}>{author.name}</Link></h3>
                <strong>{author.per_million === null ? "—" : number.format(author.per_million)}</strong>
                <span>“{result.word}” per million tokens</span>
                <p>{number.format(author.count)} occurrences · {number.format(author.tokens)} tokens · {author.books_containing}/{author.books} books</p>
                <h4>Collocations</h4>
                <p>Ranked by sentence-level normalized PMI · {number.format(author.target_sentences)} target sentences</p>
                {author.collocations.length ? (
                  <ol className="author-collocation-list">
                    {author.collocations.map((item) => (
                      <li key={item.word}>
                        <div><Link href={`/word/${encodeURIComponent(item.word)}`}>{item.word}</Link>
                          <strong>{item.normalized_pmi.toFixed(3)}</strong></div>
                        <small>{item.cooccurrence_sentences} sentences · {item.books_containing} books
                          {item.relative_log2_rate !== null && ` · ${item.relative_log2_rate.toFixed(2)} log₂ rate ratio vs others`}
                        </small>
                        <details><summary>Source evidence</summary>
                          {item.evidence.map((entry, index) => (
                            <blockquote key={`${entry.book_id}-${index}`}>
                              <p>{entry.text}</p><a href={entry.source_url} target="_blank" rel="noreferrer">{entry.title}</a>
                            </blockquote>
                          ))}
                        </details>
                      </li>
                    ))}
                  </ol>
                ) : <p>No collocations meet the two-sentence minimum in this sample.</p>}
              </article>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
