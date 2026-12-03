"use client";

import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Minus,
  Plus,
  Search,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type CSSProperties } from "react";
import AbstractBookCover from "../AbstractBookCover";

type ReaderResponse = {
  book: {
    id: string;
    title: string;
    year: number;
    split: string;
    source_url: string;
    sha256: string;
    tokens: number;
    gutenberg_issued?: string;
    authors?: {
      id: string;
      name: string;
      role: string;
      catalog_role: string;
    }[];
    languages?: string[];
    subjects?: string[];
    bookshelves?: string[];
    mattr_1000?: number | null;
  };
  paragraphs: { text: string; index: number }[];
  total: number;
  has_more: boolean;
  source_offsets: string;
  error?: string;
};
const number = new Intl.NumberFormat("en-US");

export default function BookReader({ id }: { id: string }) {
  const [data, setData] = useState<ReaderResponse | null>(null);
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [offset, setOffset] = useState(0);
  const [fontSize, setFontSize] = useState(17);
  const [error, setError] = useState("");
  useEffect(() => {
    const params = new URLSearchParams({ offset: String(offset), limit: "20" });
    if (submitted) params.set("q", submitted);
    const controller = new AbortController();
    fetch(`/api/books/${encodeURIComponent(id)}?${params}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        const body = (await response.json()) as ReaderResponse;
        if (!response.ok)
          throw new Error(body.error ?? "Source text could not be loaded.");
        setData(body);
        setError("");
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : "Source text could not be loaded.",
          );
      });
    return () => controller.abort();
  }, [id, offset, submitted]);
  return (
    <main className="archive-page corpus-page" id="top">
      <header className="archive-top">
        <Link href="/books" className="back-link">
          <ArrowLeft size={15} /> Book library
        </Link>
        <span>
          LEXICON ATLAS <i>·</i> SOURCE READER
        </span>
        <Link href={`/concordance?q=${encodeURIComponent(submitted || "")}`}>
          Concordance <ArrowRight size={13} />
        </Link>
      </header>
      <div className="archive-content">
        {data ? (
          <div className="book-reader-heading">
            <AbstractBookCover book={data.book} />
            <div>
              <p className="archive-eyebrow">
                {data.book.year} · PG-19 {data.book.split.toUpperCase()}
              </p>
              <h1>{data.book.title}</h1>
              <p className="archive-deck">
                {number.format(data.book.tokens)} analyzed tokens · Gutenberg ID{" "}
                {data.book.id}. Publication year is source-reported metadata.
              </p>
            </div>
          </div>
        ) : (
          <>
            <p className="archive-eyebrow">SOURCE EDITION</p>
            <h1>{error ? "Source unavailable." : "Opening the book…"}</h1>
          </>
        )}
        {data && (
          <>
            <dl
              className="book-bibliography"
              aria-label="Bibliographic metadata"
            >
              {(data.book.authors?.length ?? 0) > 0 && (
                <div>
                  <dt>Catalog contributors</dt>
                  <dd>
                    {data.book.authors!.map((entry) => (
                      <span key={`${entry.id}-${entry.role}`}>
                        {entry.name} <small>({entry.catalog_role})</small>
                      </span>
                    ))}
                  </dd>
                </div>
              )}
              {(data.book.languages?.length ?? 0) > 0 && (
                <div>
                  <dt>Catalog language</dt>
                  <dd>{data.book.languages!.join(", ")}</dd>
                </div>
              )}
              {data.book.gutenberg_issued && (
                <div>
                  <dt>Project Gutenberg ebook issued</dt>
                  <dd>
                    {data.book.gutenberg_issued}{" "}
                    <span className="bibliography-caveat">
                      This is the digital release date, not an original print
                      date.
                    </span>
                  </dd>
                </div>
              )}
              {(data.book.subjects?.length ?? 0) > 0 && (
                <div>
                  <dt>Catalog subjects</dt>
                  <dd>{data.book.subjects!.join(" · ")}</dd>
                </div>
              )}
              {typeof data.book.mattr_1000 === "number" && (
                <div>
                  <dt>Book lexical diversity</dt>
                  <dd>
                    MATTR {data.book.mattr_1000.toFixed(3)}{" "}
                    <span className="bibliography-caveat">
                      1,000-token windows, 100-token stride
                    </span>
                  </dd>
                </div>
              )}
            </dl>
            <div className="corpus-provenance">
              <div>
                <strong>Edition provenance</strong>
                <p>{data.source_offsets}</p>
                <code>SHA-256 · {data.book.sha256}</code>
              </div>
              <a href={data.book.source_url} target="_blank" rel="noreferrer">
                Gutenberg record <ExternalLink size={12} />
              </a>
            </div>
            <form
              className="archive-search"
              onSubmit={(event) => {
                event.preventDefault();
                setOffset(0);
                setSubmitted(query.trim());
              }}
            >
              <label htmlFor="reader-query">Find text in this book</label>
              <div>
                <Search size={17} />
                <input
                  id="reader-query"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  maxLength={100}
                  placeholder="Search source text"
                />
                <button type="submit" aria-label="Search this book">
                  <ArrowRight size={17} />
                </button>
              </div>
            </form>
            <div className="archive-controls">
              <span>
                {submitted
                  ? `${data.total} MATCHING PARAGRAPHS`
                  : `${data.total} PARAGRAPHS`}
              </span>
              <span>
                {submitted ? `SEARCH: ${submitted}` : "SOURCE TEXT READER"}
              </span>
            </div>
            <div className="book-reading-tools">
              <label htmlFor="reader-font-size">Text size</label>
              <button
                type="button"
                aria-label="Decrease text size"
                onClick={() => setFontSize((size) => Math.max(14, size - 1))}
                disabled={fontSize <= 14}
              >
                <Minus size={13} />
              </button>
              <input
                id="reader-font-size"
                type="range"
                min="14"
                max="24"
                value={fontSize}
                onChange={(event) => setFontSize(Number(event.target.value))}
              />
              <button
                type="button"
                aria-label="Increase text size"
                onClick={() => setFontSize((size) => Math.min(24, size + 1))}
                disabled={fontSize >= 24}
              >
                <Plus size={13} />
              </button>
              <output htmlFor="reader-font-size">{fontSize}px</output>
            </div>
            <section
              className="book-reading"
              aria-label="Book text"
              style={
                { "--book-reader-font-size": `${fontSize}px` } as CSSProperties
              }
            >
              {data.paragraphs.map((paragraph) => (
                <article
                  key={paragraph.index}
                  id={`paragraph-${paragraph.index}`}
                >
                  <span>¶ {paragraph.index + 1}</span>
                  <p>
                    {submitted
                      ? highlight(paragraph.text, submitted)
                      : paragraph.text}
                  </p>
                </article>
              ))}
            </section>
            {data.paragraphs.length === 0 && (
              <div className="archive-empty">
                No paragraphs match this search.
              </div>
            )}
            <nav
              className="book-pagination"
              aria-label="Book reader pagination"
            >
              <button
                onClick={() => setOffset(Math.max(0, offset - 20))}
                disabled={offset === 0}
              >
                <ArrowLeft size={14} /> Previous
              </button>
              <span>
                {data.total
                  ? `${offset + 1}–${Math.min(offset + data.paragraphs.length, data.total)} of ${data.total}`
                  : "0 results"}
              </span>
              <button
                onClick={() => setOffset(offset + 20)}
                disabled={!data.has_more}
              >
                Next <ArrowRight size={14} />
              </button>
            </nav>
          </>
        )}
        {error && (
          <div className="archive-error" role="alert">
            {error}
          </div>
        )}
      </div>
    </main>
  );
}

function highlight(text: string, query: string) {
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text
    .split(new RegExp(`(${escaped})`, "gi"))
    .map((part, index) =>
      part.toLocaleLowerCase() === query.toLocaleLowerCase() ? (
        <mark key={index}>{part}</mark>
      ) : (
        part
      ),
    );
}
