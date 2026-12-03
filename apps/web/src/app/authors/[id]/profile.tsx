"use client";

import { ArrowLeft, ArrowRight, ExternalLink } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

type Book = {
  id: string;
  title: string;
  year: number;
  tokens: number;
  source_url: string;
  split: string;
  mattr_1000?: number | null;
  gutenberg_issued?: string;
  languages?: string[];
  subjects?: string[];
  bookshelves?: string[];
};
type Author = {
  id: string;
  name: string;
  books: Book[];
  book_count: number;
  total_observed_tokens: number;
  vocabulary_size: number;
  mattr_1000: number | null;
  publication_distribution: { period: string; books: number; tokens: number }[];
};
type Detail = {
  author: Author;
  distinctive_vocabulary: {
    word: string;
    count: number;
    book_support: number;
    per_million: number;
    log_odds_z: number;
  }[];
  distinctive_method: string;
  shared_authors: {
    id: string;
    name: string;
    shared_vocabulary_size: number;
    jaccard: number;
  }[];
  collocations: { status: string; note: string };
  provenance: {
    catalog_source: string;
    catalog_sha256: string;
    dataset_fingerprint: string;
    sample_rule: string;
  };
  error?: string;
};
const number = new Intl.NumberFormat("en-US");

export default function AuthorProfile({ id }: { id: string }) {
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    fetch(`/api/authors/${encodeURIComponent(id)}`)
      .then(async (response) => {
        const body = (await response.json()) as Detail;
        if (!response.ok)
          throw new Error(body.error ?? "Author profile is unavailable.");
        setData(body);
      })
      .catch((reason: unknown) =>
        setError(
          reason instanceof Error
            ? reason.message
            : "Author profile is unavailable.",
        ),
      );
  }, [id]);
  if (error)
    return (
      <main className="authors-page" id="top">
        <header className="archive-top">
          <Link href="/authors" className="back-link">
            <ArrowLeft size={15} /> Author index
          </Link>
          <span>
            LEXICON ATLAS <i>·</i> AUTHOR PROFILE
          </span>
          <Link href="/books">
            Source library <ArrowRight size={13} />
          </Link>
        </header>
        <div className="authors-content">
          <h1>Author profile unavailable</h1>
          <div className="archive-error" role="alert">
            {error}
          </div>
        </div>
      </main>
    );
  const author = data?.author;
  return (
    <main className="authors-page" id="top">
      <header className="archive-top">
        <Link href="/authors" className="back-link">
          <ArrowLeft size={15} /> Author index
        </Link>
        <span>
          LEXICON ATLAS <i>·</i> OBSERVED VOCABULARY
        </span>
        <Link href="/books">
          Source library <ArrowRight size={13} />
        </Link>
      </header>
      <div className="authors-content">
        <p className="archive-eyebrow">
          PROJECT GUTENBERG CATALOG · PG-19 SAMPLE
        </p>
        <h1>{author?.name ?? "Loading author…"}</h1>
        <p className="authors-deck">
          A profile of the books attributed to this catalog entry in the
          selected PG-19 sample. It describes observed text only, not the
          author’s complete works or language across a lifetime.
        </p>
        {author && (
          <>
            <div className="author-profile-metrics">
              <article>
                <span>SAMPLED BOOKS</span>
                <strong>{author.book_count}</strong>
              </article>
              <article>
                <span>OBSERVED TOKENS</span>
                <strong>{number.format(author.total_observed_tokens)}</strong>
              </article>
              <article>
                <span>INDEXED VOCABULARY</span>
                <strong>{number.format(author.vocabulary_size)}</strong>
              </article>
              <article>
                <span>MEAN BOOK MATTR</span>
                <strong>{author.mattr_1000?.toFixed(3) ?? "—"}</strong>
              </article>
            </div>
            <div className="authors-notice">
              <strong>Attribution and sample scope</strong>
              <p>
                Catalog entries explicitly labeled as authors are included. A
                co-authored work contributes its full text volume to each listed
                author. These measurements do not support authorship
                attribution.
              </p>
            </div>
            <div className="author-profile-columns">
              <section className="author-panel">
                <div className="authors-section-title">
                  <div>
                    <span>CHARACTERISTIC VOCABULARY</span>
                    <h2>Words distinctive in this sample</h2>
                  </div>
                </div>
                <p className="author-section-note">
                  {data?.distinctive_method}
                </p>
                <div className="author-table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Word</th>
                        <th>Count</th>
                        <th>Books</th>
                        <th>Per million</th>
                        <th>Log-odds z</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data?.distinctive_vocabulary.map((term) => (
                        <tr key={term.word}>
                          <th scope="row">
                            <Link
                              href={`/word/${encodeURIComponent(term.word)}`}
                            >
                              {term.word}
                            </Link>
                          </th>
                          <td>{number.format(term.count)}</td>
                          <td>{term.book_support}</td>
                          <td>{term.per_million.toFixed(2)}</td>
                          <td>{term.log_odds_z.toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {!data?.distinctive_vocabulary.length && (
                  <p className="author-section-note">
                    There is not enough multi-book support to rank distinctive
                    words for this author in the current sample.
                  </p>
                )}
              </section>
              <section className="author-panel">
                <div className="authors-section-title">
                  <div>
                    <span>SHARED VOCABULARY</span>
                    <h2>Nearest sampled authors</h2>
                  </div>
                </div>
                <p className="author-section-note">
                  Jaccard overlap between indexed unigram vocabularies. Shared
                  terms reflect this sample’s token inventory.
                </p>
                <div className="shared-author-list">
                  {data?.shared_authors.map((other) => (
                    <Link key={other.id} href={`/authors/${other.id}`}>
                      <span>
                        {other.name}
                        <small>
                          {number.format(other.shared_vocabulary_size)} shared
                          terms
                        </small>
                      </span>
                      <strong>{other.jaccard.toFixed(3)}</strong>
                    </Link>
                  ))}
                </div>
              </section>
            </div>
            <div className="author-profile-columns author-profile-lower">
              <section className="author-panel">
                <div className="authors-section-title">
                  <div>
                    <span>PERIOD COVERAGE</span>
                    <h2>Books represented</h2>
                  </div>
                </div>
                <div className="author-period-list">
                  {author.publication_distribution.map((period) => (
                    <div key={period.period}>
                      <strong>{period.period}</strong>
                      <span>
                        {period.books} books · {number.format(period.tokens)}{" "}
                        tokens
                      </span>
                    </div>
                  ))}
                </div>
              </section>
              <section className="author-panel">
                <div className="authors-section-title">
                  <div>
                    <span>COLLOCATIONS</span>
                    <h2>Contextual phrases</h2>
                  </div>
                </div>
                <p className="author-section-note">{data?.collocations.note}</p>
              </section>
            </div>
            <section className="author-panel author-books-panel">
              <div className="authors-section-title">
                <div>
                  <span>SOURCE EDITIONS</span>
                  <h2>Books in the sample</h2>
                </div>
              </div>
              <div className="author-books-list">
                {author.books.map((book) => (
                  <article key={book.id}>
                    <div className="author-book-year">
                      {book.year}
                      <small>{book.split}</small>
                    </div>
                    <div>
                      <h3>{book.title}</h3>
                      <p>
                        {number.format(book.tokens)} analyzed tokens
                        {book.mattr_1000 === null ||
                        book.mattr_1000 === undefined
                          ? ""
                          : ` · MATTR ${book.mattr_1000.toFixed(3)}`}
                        {book.languages?.length
                          ? ` · ${book.languages.join(", ")}`
                          : ""}
                      </p>
                      {book.subjects?.length ? (
                        <p className="author-book-subjects">
                          {book.subjects.slice(0, 4).join(" · ")}
                        </p>
                      ) : null}
                    </div>
                    <a href={book.source_url} target="_blank" rel="noreferrer">
                      Record <ExternalLink size={12} />
                    </a>
                  </article>
                ))}
              </div>
            </section>
            {data && (
              <p className="authors-method">
                Source:{" "}
                <a
                  href={data.provenance.catalog_source}
                  target="_blank"
                  rel="noreferrer"
                >
                  Project Gutenberg machine-readable catalog
                </a>
                . Gutenberg issue dates refer to ebook release, not original
                print publication. Sample: {data.provenance.sample_rule}
              </p>
            )}
          </>
        )}
      </div>
    </main>
  );
}
