"use client";

import { ArrowLeft, ArrowRight, BookOpen, Search } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import AbstractBookCover from "./AbstractBookCover";

type Book = {
  id: string;
  title: string;
  year: number;
  split: string;
  source_url: string;
  sha256: string;
  tokens: number;
  authors?: { id: string; name: string; role: string }[];
  languages?: string[];
  gutenberg_issued?: string;
};
type Catalog = {
  books: Book[];
  total: number;
  periods: { period: string }[];
  authors: { id: string; name: string; book_count: number }[];
  languages: string[];
  error?: string;
};
const number = new Intl.NumberFormat("en-US");

export default function BooksPage() {
  const [data, setData] = useState<Catalog | null>(null);
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [period, setPeriod] = useState("");
  const [minimum, setMinimum] = useState("");
  const [author, setAuthor] = useState("");
  const [language, setLanguage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const params = new URLSearchParams({ limit: "100", q: submitted });
    if (period) params.set("period", period);
    if (minimum) params.set("min_tokens", minimum);
    if (author) params.set("author", author);
    if (language) params.set("language", language);
    const controller = new AbortController();
    fetch(`/api/books?${params}`, { signal: controller.signal })
      .then(async (response) => {
        const body = (await response.json()) as Catalog;
        if (!response.ok)
          throw new Error(body.error ?? "Book catalog is unavailable.");
        setData(body);
        setError("");
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : "Book catalog is unavailable.",
          );
      });
    return () => controller.abort();
  }, [submitted, period, minimum, author, language]);
  return (
    <main className="archive-page corpus-page" id="top">
      <header className="archive-top">
        <Link href="/corpus" className="back-link">
          <ArrowLeft size={15} /> Corpus observatory
        </Link>
        <span>
          LEXICON ATLAS <i>·</i> HISTORICAL BOOK LIBRARY
        </span>
        <Link href="/concordance">
          Find a passage <ArrowRight size={13} />
        </Link>
      </header>
      <div className="archive-content">
        <p className="archive-eyebrow">PG-19 · SOURCE EDITIONS</p>
        <h1>
          Books in the <em>record.</em>
        </h1>
        <p className="archive-deck">
          Search sampled editions, inspect verified catalog metadata, and read
          the source text. Gutenberg issue dates refer to ebook release dates,
          not original print publication.{" "}
          <Link href="/authors">Explore author profiles</Link>.
        </p>
        <form
          className="archive-search"
          onSubmit={(event) => {
            event.preventDefault();
            setSubmitted(query.trim());
          }}
        >
          <label htmlFor="book-query">
            Title, author, Gutenberg ID, or year
          </label>
          <div>
            <Search size={17} />
            <input
              id="book-query"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              maxLength={100}
              placeholder="Search sampled editions"
            />
            <button type="submit" aria-label="Search books">
              <ArrowRight size={17} />
            </button>
          </div>
        </form>
        <div className="archive-controls book-catalog-controls">
          <label>
            PERIOD{" "}
            <select
              value={period}
              onChange={(event) => setPeriod(event.target.value)}
            >
              <option value="">All sampled periods</option>
              {data?.periods.map((item) => (
                <option key={item.period}>{item.period}</option>
              ))}
            </select>
          </label>
          <label>
            AUTHOR{" "}
            <select
              value={author}
              onChange={(event) => setAuthor(event.target.value)}
            >
              <option value="">All cataloged authors</option>
              {data?.authors.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.name} ({item.book_count})
                </option>
              ))}
            </select>
          </label>
          <label>
            LANGUAGE{" "}
            <select
              value={language}
              onChange={(event) => setLanguage(event.target.value)}
            >
              <option value="">All languages</option>
              {data?.languages.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>
          <label>
            MINIMUM TOKENS{" "}
            <select
              value={minimum}
              onChange={(event) => setMinimum(event.target.value)}
            >
              <option value="">Any length</option>
              <option value="10000">10,000</option>
              <option value="50000">50,000</option>
              <option value="100000">100,000</option>
            </select>
          </label>
          <span>{data ? `${data.total} BOOKS` : "LOADING"}</span>
        </div>
        {error && (
          <div className="archive-error" role="alert">
            {error}
          </div>
        )}
        <section className="corpus-books" aria-label="Filtered source books">
          {data?.books.map((book) => {
            const authors = (book.authors ?? []).filter(
              (entry) => entry.role === "author",
            );
            return (
              <article className="corpus-book book-library-entry" key={book.id}>
                <div className="archive-result-date">
                  {book.year}
                  <small>{book.split}</small>
                </div>
                <AbstractBookCover book={book} />
                <div className="book-library-copy">
                  <h2>
                    <Link href={`/books/${book.id}`}>{book.title}</Link>
                  </h2>
                  <p>
                    {number.format(book.tokens)} analyzed tokens · Gutenberg ID{" "}
                    {book.id}
                  </p>
                  {authors.length > 0 && (
                    <p className="book-author-list">
                      {authors.map((entry, index) => (
                        <span key={entry.id}>
                          {index > 0 ? "; " : ""}
                          <Link href={`/authors/${entry.id}`}>
                            {entry.name}
                          </Link>
                        </span>
                      ))}
                    </p>
                  )}
                  <div className="corpus-checksum">
                    <code>SHA-256 {book.sha256}</code>
                    <Link href={`/books/${book.id}`}>
                      Read edition <BookOpen size={11} />
                    </Link>
                  </div>
                </div>
              </article>
            );
          })}
        </section>
        {data?.books.length === 0 && (
          <div className="archive-empty">
            No sampled books match these filters.
          </div>
        )}
        {data && data.total > data.books.length && (
          <p className="archive-caution">
            Showing the first {data.books.length} matching editions of{" "}
            {data.total}; narrow the filters to explore the rest.
          </p>
        )}
        <p className="archive-caution">
          The corpus profile contains {data?.total ?? "the sampled"} source
          editions. The sample is not a representative bibliography of
          historical English literature.
        </p>
      </div>
    </main>
  );
}
