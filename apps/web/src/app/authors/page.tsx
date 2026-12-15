"use client";

import AuthorComparison from "./AuthorComparison";
import { ArrowLeft, ArrowRight, Search, Users } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

type Author = {
  id: string;
  name: string;
  book_count: number;
  total_observed_tokens: number;
  vocabulary_size: number;
  mattr_1000: number | null;
  publication_distribution: { period: string; books: number; tokens: number }[];
};
type Response = {
  authors: Author[];
  provenance: { interpretation: string; lexical_diversity: string };
  error?: string;
};
const number = new Intl.NumberFormat("en-US");

export default function AuthorsPage() {
  const [data, setData] = useState<Response | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    fetch("/api/authors")
      .then(async (response) => {
        const body = (await response.json()) as Response;
        if (!response.ok)
          throw new Error(body.error ?? "Author profiles are unavailable.");
        setData(body);
        const params = new URLSearchParams(window.location.search);
        setSelected(
          (params.get("compare") ?? "").split(",").filter(Boolean).slice(0, 4),
        );
      })
      .catch((reason: unknown) =>
        setError(
          reason instanceof Error
            ? reason.message
            : "Author profiles are unavailable.",
        ),
      );
  }, []);
  const visible = useMemo(
    () =>
      (data?.authors ?? []).filter((author) =>
        author.name
          .toLocaleLowerCase()
          .includes(query.trim().toLocaleLowerCase()),
      ),
    [data, query],
  );
  function toggle(id: string) {
    const next = selected.includes(id)
      ? selected.filter((value) => value !== id)
      : selected.length < 4
        ? [...selected, id]
        : selected;
    setSelected(next);
    const params = new URLSearchParams(window.location.search);
    if (next.length) params.set("compare", next.join(","));
    else params.delete("compare");
    const suffix = params.size ? `?${params}` : "";
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${suffix}`,
    );
  }
  const comparison = (data?.authors ?? []).filter((author) =>
    selected.includes(author.id),
  );
  return (
    <main className="authors-page" id="top">
      <header className="archive-top">
        <Link href="/corpus" className="back-link">
          <ArrowLeft size={15} /> Corpus observatory
        </Link>
        <span>
          LEXICON ATLAS <i>·</i> AUTHOR INDEX
        </span>
        <Link href="/books">
          Source library <ArrowRight size={13} />
        </Link>
      </header>
      <div className="authors-content">
        <div className="authors-heading">
          <div>
            <p className="archive-eyebrow">
              BIBLIOGRAPHIC RECORD · PG-19 SAMPLE
            </p>
            <h1>
              Authors in the <em>corpus.</em>
            </h1>
            <p className="authors-deck">
              Explore the people named in Project Gutenberg’s catalog and the
              language observed in their sampled books.
            </p>
          </div>
          <div className="authors-count">
            <Users size={17} />
            <strong>{data?.authors.length ?? "—"}</strong>
            <span>CATALOGED AUTHORS</span>
          </div>
        </div>
        <div className="authors-notice">
          <strong>Sample scope</strong>
          <p>
            {data?.provenance.interpretation ??
              "Profiles are computed from the current PG-19 starter sample."}
          </p>
        </div>
        {error && (
          <div className="archive-error" role="alert">
            {error}
          </div>
        )}
        <div className="authors-toolbar">
          <label htmlFor="author-search">FILTER AUTHORS</label>
          <div>
            <Search size={16} />
            <input
              id="author-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search catalog names"
            />
          </div>
          <span>Select up to four to compare</span>
        </div>
        {comparison.length > 1 && (
          <section className="authors-compare">
            <div className="authors-section-title">
              <div>
                <span>COMPARATIVE SUMMARY</span>
                <h2>Observed vocabulary across the sample</h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelected([]);
                  const params = new URLSearchParams(window.location.search);
                  params.delete("compare");
                  window.history.replaceState(
                    null,
                    "",
                    `${window.location.pathname}${params.size ? `?${params}` : ""}`,
                  );
                }}
              >
                Clear selection
              </button>
            </div>
            <div className="authors-compare-grid">
              {comparison.map((author) => (
                <article key={author.id}>
                  <Link href={`/authors/${author.id}`}>{author.name}</Link>
                  <strong>{number.format(author.total_observed_tokens)}</strong>
                  <span>tokens observed</span>
                  <strong>{number.format(author.vocabulary_size)}</strong>
                  <span>indexed vocabulary</span>
                  <strong>
                    {author.mattr_1000 === null
                      ? "—"
                      : author.mattr_1000.toFixed(3)}
                  </strong>
                  <span>mean book MATTR</span>
                </article>
              ))}
            </div>
          </section>
        )}
        {comparison.length > 1 && (
          <AuthorComparison
            authors={comparison}
            periods={comparison.flatMap((author) => author.publication_distribution.map((entry) => entry.period))}
          />
        )}
        <section className="authors-grid" aria-label="Author profiles">
          {visible.map((author) => (
            <article className="author-card" key={author.id}>
              <div className="author-card-top">
                <label>
                  <input
                    type="checkbox"
                    aria-label={`Compare ${author.name}`}
                    checked={selected.includes(author.id)}
                    onChange={() => toggle(author.id)}
                    disabled={
                      !selected.includes(author.id) && selected.length >= 4
                    }
                  />
                  <span aria-hidden="true">COMPARE</span>
                </label>
                <span>
                  {author.book_count}{" "}
                  {author.book_count === 1 ? "BOOK" : "BOOKS"}
                </span>
              </div>
              <h2>
                <Link href={`/authors/${author.id}`}>{author.name}</Link>
              </h2>
              <div className="author-card-metrics">
                <div>
                  <strong>{number.format(author.total_observed_tokens)}</strong>
                  <span>tokens observed</span>
                </div>
                <div>
                  <strong>{number.format(author.vocabulary_size)}</strong>
                  <span>indexed vocabulary</span>
                </div>
                <div>
                  <strong>
                    {author.mattr_1000 === null
                      ? "—"
                      : author.mattr_1000.toFixed(3)}
                  </strong>
                  <span>mean MATTR</span>
                </div>
              </div>
              <div className="author-periods" aria-label="Publication periods">
                {author.publication_distribution.map((period) => (
                  <span
                    key={period.period}
                    title={`${period.books} sampled books`}
                  >
                    {period.period}
                  </span>
                ))}
              </div>
              <Link className="author-card-link" href={`/authors/${author.id}`}>
                Open profile <ArrowRight size={14} aria-hidden="true" />
              </Link>
            </article>
          ))}
        </section>
        {!visible.length && !error && (
          <div className="archive-empty">
            No cataloged authors match this search.
          </div>
        )}
        <p className="authors-method">
          Lexical diversity is the mean per-book moving-average type-token ratio
          (MATTR), using 1,000-token windows advanced by 100 tokens. Books
          shorter than 1,000 tokens use the full sequence. Vocabulary size
          covers indexed unigrams in the sampled data. Shared-author works are
          counted for each listed author, so author totals do not sum to corpus
          totals.
        </p>
      </div>
    </main>
  );
}
