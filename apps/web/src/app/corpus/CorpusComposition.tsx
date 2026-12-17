"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

type Composition = {
  total_books: number;
  density: { year: number; books: number }[];
  centuries: { year: number; books: number; tokens: number; fields: { name: string; complete: number }[] }[];
  authors: { id: string; name: string; books: number }[];
  languages: { code: string; books: number }[];
  missing_authors: number;
  missing_languages: number;
  training: {
    strategy: string | null;
    minimum_books: number | null;
    minimum_tokens: number | null;
    periods: { year: number; books: number; tokens: number; meets_thresholds: boolean | null; trained_periods: string[] }[];
  } | null;
  statistics: {
    profile: string; complete: boolean; fingerprint: string; generated_at: string;
    year_range: { from: number; to: number } | null;
    metadata_identifier_count: number; ingestion_checked_identifier_count: number;
    imported_book_count: number; eligible_book_count: number; excluded_record_count: number;
    error_count: number; reasons: { reason: string; count: number }[];
  } | null;
  fingerprint: string;
  error?: string;
};
const number = new Intl.NumberFormat("en-US");

export default function CorpusComposition() {
  const [data, setData] = useState<Composition | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/corpus-composition", { signal: controller.signal })
      .then(async (response) => {
        const body = (await response.json()) as Composition;
        if (!response.ok) throw new Error(body.error ?? "Composition data is unavailable.");
        setData(body);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Composition data is unavailable.");
      });
    return () => controller.abort();
  }, []);
  if (error) return <p className="archive-error" role="alert">{error}</p>;
  if (!data) return null;
  const maxDensity = Math.max(1, ...data.density.map((item) => item.books));
  const maxAuthors = Math.max(1, ...data.authors.map((item) => item.books));
  const maxLanguages = Math.max(1, ...data.languages.map((item) => item.books));
  const sparse = data.centuries.filter((item) => item.books <= 2);
  const stats = data.statistics;

  return (
    <>
      <section className="corpus-evidence-section" aria-labelledby="density-title">
        <div className="corpus-section-heading">
          <span>PUBLICATION DENSITY</span>
          <h2 id="density-title">Books per publication decade</h2>
          <p>Each bar counts sampled books in a ten-year interval. Empty intervals are included.</p>
        </div>
        <div className="composition-density-scroll" tabIndex={0} role="region" aria-label="Scrollable publication density chart">
          <div className="composition-density" role="img" aria-label="Publication density by decade">
            {data.density.map((item, index) => (
              <div key={item.year} title={`${item.year}s: ${item.books} books`}>
                <i style={{ height: `${item.books / maxDensity * 100}%` }} />
                <small>{index % 5 === 0 ? item.year : ""}</small>
              </div>
            ))}
          </div>
        </div>
        <details className="composition-details">
          <summary>Exact decade counts</summary>
          <table className="corpus-model-table">
            <thead><tr><th>Decade</th><th>Books</th></tr></thead>
            <tbody>{data.density.map((item) => <tr key={item.year}><th scope="row">{item.year}s</th><td>{item.books}</td></tr>)}</tbody>
          </table>
        </details>
        {sparse.length > 0 && <p className="corpus-caveat-inline">
          Sparse coverage: {sparse.map((item) => `${item.year}s (${item.books} ${item.books === 1 ? "book" : "books"})`).join(", ")}.
          Individual books can strongly influence these periods.
        </p>}
      </section>

      <div className="corpus-viz-grid">
        <section className="corpus-evidence-section" aria-labelledby="author-concentration-title">
          <div className="corpus-section-heading">
            <span>AUTHOR CONCENTRATION</span>
            <h2 id="author-concentration-title">Books by catalog author</h2>
            <p>Each co-author receives one book attribution. Bars show the most represented authors.</p>
          </div>
          {data.authors.length ? (
            <>
              <div className="composition-bars">
                {data.authors.slice(0, 8).map((author) => (
                  <div key={author.id}>
                    <Link href={`/authors/${author.id}`}>{author.name}</Link>
                    <span><i style={{ width: `${author.books / maxAuthors * 100}%` }} /></span>
                    <strong>{author.books}</strong>
                  </div>
                ))}
              </div>
              {data.authors.length > 8 && <details className="composition-details"><summary>All catalog authors</summary>
                <ul>{data.authors.map((author) => <li key={author.id}><Link href={`/authors/${author.id}`}>{author.name}</Link> · {author.books} books</li>)}</ul>
              </details>}
            </>
          ) : <p>No catalog author entries are available.</p>}
          <p className="corpus-caveat-inline">{data.missing_authors} of {data.total_books} books lack a catalog author.</p>
        </section>
        <section className="corpus-evidence-section" aria-labelledby="language-distribution-title">
          <div className="corpus-section-heading">
            <span>LANGUAGE DISTRIBUTION</span>
            <h2 id="language-distribution-title">Catalog language codes</h2>
            <p>Books can have more than one catalog language, so counts may overlap.</p>
          </div>
          {data.languages.length ? <div className="composition-bars">
            {data.languages.map((language) => (
              <div key={language.code}>
                <span>{language.code}</span>
                <span><i style={{ width: `${language.books / maxLanguages * 100}%` }} /></span>
                <strong>{language.books}</strong>
              </div>
            ))}
          </div> : <p>No catalog language codes are available.</p>}
          <p className="corpus-caveat-inline">{data.missing_languages} of {data.total_books} books lack a catalog language.</p>
        </section>
      </div>

      <section className="corpus-evidence-section" aria-labelledby="completeness-period-title">
        <div className="corpus-section-heading">
          <span>METADATA COMPLETENESS</span>
          <h2 id="completeness-period-title">Field coverage by century</h2>
          <p>Cells show complete records out of sampled books in each century. Darker cells indicate a higher proportion.</p>
        </div>
        <div className="corpus-model-table-wrap">
          <table className="corpus-model-table composition-matrix">
            <thead><tr><th>Field</th>{data.centuries.map((item) => <th key={item.year}>{item.year}s</th>)}</tr></thead>
            <tbody>{(data.centuries[0]?.fields ?? []).map((field, index) => (
              <tr key={field.name}><th scope="row">{field.name}</th>
                {data.centuries.map((item) => {
                  const complete = item.fields[index].complete;
                  return <td key={item.year} style={{ backgroundColor: `rgba(100, 139, 131, ${complete / item.books * 0.35})` }}>{complete}/{item.books}</td>;
                })}
              </tr>
            ))}</tbody>
          </table>
        </div>
      </section>

      <section className="corpus-evidence-section" aria-labelledby="training-eligibility-title">
        <div className="corpus-section-heading">
          <span>TRAINING SUPPORT</span>
          <h2 id="training-eligibility-title">Training-period eligibility</h2>
          <p>Compare century support against the matching training configuration. Actual trained periods may combine centuries.</p>
        </div>
        {data.training ? (
          <>
            <p className="corpus-caveat-inline">
              Strategy: {data.training.strategy ?? "unknown"} · minimum {data.training.minimum_books ?? "—"} books and {data.training.minimum_tokens == null ? "—" : number.format(data.training.minimum_tokens)} tokens per period.
              Thresholds describe individual centuries here; the century strategy can train below them.
            </p>
            <div className="corpus-model-table-wrap">
              <table className="corpus-model-table">
                <thead><tr><th>Century</th><th>Books</th><th>Tokens</th><th>Thresholds</th><th>Trained periods</th></tr></thead>
                <tbody>{data.training.periods.map((item) => (
                  <tr key={item.year}><th scope="row">{item.year}s</th><td>{item.books}</td><td>{number.format(item.tokens)}</td>
                    <td><span className={`composition-status ${item.meets_thresholds ? "meets" : ""}`}>
                      {item.meets_thresholds == null ? "Unknown" : item.meets_thresholds ? "Met" : "Below threshold"}
                    </span></td>
                    <td>{item.trained_periods.join(", ") || "None recorded"}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </>
        ) : <p className="corpus-caveat-inline">A matching training manifest is unavailable. Eligibility cannot be verified.</p>}
      </section>

      <section className="corpus-evidence-section" aria-labelledby="exclusion-title">
        <div className="corpus-section-heading">
          <span>WIDER CORPUS AUDIT</span>
          <h2 id="exclusion-title">Full-corpus exclusion reporting</h2>
          <p>Statistics profiles are separate from the starter charts. Excluded records are counted by the processing manifest, including ingestion and date exclusions.</p>
        </div>
        {stats ? (
          <>
            <p className="corpus-caveat-inline">
              {stats.complete ? "Complete" : "Incomplete"} statistics profile · {stats.profile} · built {stats.generated_at}.
              {stats.year_range && ` Analysis years ${stats.year_range.from}–${stats.year_range.to}.`}
            </p>
            <div className="corpus-integrity-metrics">
              {[
                ["Metadata records", stats.metadata_identifier_count],
                ["Identifiers checked", stats.ingestion_checked_identifier_count],
                ["Imported books", stats.imported_book_count],
                ["Eligible books", stats.eligible_book_count],
                ["Excluded records", stats.excluded_record_count],
                ["Processing errors", stats.error_count],
              ].map(([label, value]) => <div key={label}><strong>{number.format(Number(value))}</strong><span>{label}</span></div>)}
            </div>
            {stats.reasons.length ? <ul className="composition-reasons">
              {stats.reasons.map((item) => <li key={item.reason}>{item.reason} · {number.format(item.count)}</li>)}
            </ul> : <p>No exclusions recorded in this profile.</p>}
            <p className="corpus-caveat-inline">Statistics fingerprint: <code>{stats.fingerprint}</code></p>
          </>
        ) : <p className="corpus-caveat-inline">No matching full or partial statistics manifest is available. Full-corpus exclusions are unknown.</p>}
        <p className="corpus-caveat-inline">Starter fingerprint: <code>{data.fingerprint}</code></p>
      </section>
    </>
  );
}
