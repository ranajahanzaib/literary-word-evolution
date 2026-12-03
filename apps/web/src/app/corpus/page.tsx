"use client";

import { ArrowLeft, ArrowRight, ExternalLink, Globe2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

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
};
type Period = { period: string; tokens: number; books: number };
type Profile = {
  dataset: {
    name: string;
    profile: string;
    source: string;
    metadata_sha256: string;
    dataset_fingerprint: string;
    generated_at: string;
    sample_rule: string;
    date_note: string;
    book_count: number;
    token_count: number;
    frequency_period_width_years?: number;
  };
  source_inventory: {
    status: string;
    metadata_record_count: number | null;
    local_file_count: number | null;
    valid_local_file_count: number | null;
    metadata_ids_without_local_text_count: number | null;
  };
  selected_book_count: number;
  eligible_book_count: number;
  indexed_unigram_count: number;
  split_counts: Record<string, number>;
  metadata_completeness: { field: string; complete: number; total: number }[];
  author_metadata:
    | string
    | {
        source: string;
        matched_books: number;
        total_books: number;
        role_note: string;
        distribution: { id: string; name: string; book_count: number }[];
      };
  language_metadata:
    | string
    | {
        source: string;
        matched_books: number;
        total_books: number;
        distribution: { language: string; book_count: number }[];
      };
  duplicate_detection: {
    method: string;
    duplicate_groups: number;
    affected_books: number;
    near_duplicate_detection: string;
  };
};
type Catalog = {
  books: Book[];
  total: number;
  periods: Period[];
  profile: Profile;
  error?: string;
};
type Model = {
  model: string;
  periods: {
    period: string;
    books: number;
    tokens: number;
    vocabulary_size: number;
  }[];
  alignment: {
    status: "complete" | "stale" | "not-built";
    diagnostics: { period: string }[];
  };
};
type Research = {
  training: { status: string; models: Model[] };
  error?: string;
};
type TreemapRect = {
  book: Book;
  x: number;
  y: number;
  width: number;
  height: number;
};
const format = new Intl.NumberFormat("en-US");

function metadataSummary(
  value: Profile["author_metadata"] | Profile["language_metadata"],
): string {
  if (typeof value === "string") return value;
  return `${value.matched_books} of ${value.total_books} sampled books have catalog metadata.`;
}
const numberOrDash = (value: number | null | undefined) =>
  value == null ? "—" : format.format(value);
const modelLabels: Record<string, string> = {
  "word2vec-skipgram": "Word2Vec · skip-gram",
  "word2vec-cbow": "Word2Vec · CBOW",
  "fasttext-skipgram": "FastText · skip-gram",
};
const centuryColors = [
  "#bd896d",
  "#c29c62",
  "#819476",
  "#648b83",
  "#718ba0",
  "#987b9d",
];

function periodForYear(year: number, width: number): string {
  const safeWidth = width > 0 ? width : 100;
  const start = Math.floor(year / safeWidth) * safeWidth;
  if (safeWidth === 1) return String(start);
  if (safeWidth === 10 || safeWidth === 100) return `${start}s`;
  return `${start}-${start + safeWidth - 1}`;
}

function layoutTreemap(
  books: Book[],
  width: number,
  height: number,
): TreemapRect[] {
  const total = books.reduce((sum, book) => sum + book.tokens, 0);
  if (!total) return [];
  const remaining = books
    .map((book) => ({ book, area: (book.tokens / total) * width * height }))
    .sort((a, b) => b.area - a.area);
  const output: TreemapRect[] = [];
  let bounds = { x: 0, y: 0, width, height };
  const worst = (areas: number[], side: number) => {
    if (!areas.length || side <= 0) return Infinity;
    const sum = areas.reduce((value, area) => value + area, 0);
    const smallest = Math.min(...areas),
      largest = Math.max(...areas);
    return Math.max(
      (side * side * largest) / (sum * sum),
      (sum * sum) / (side * side * smallest),
    );
  };
  while (remaining.length && bounds.width > 0 && bounds.height > 0) {
    const side = Math.min(bounds.width, bounds.height);
    const row: typeof remaining = [];
    while (remaining.length) {
      const candidate = [...row, remaining[0]].map((item) => item.area);
      if (
        row.length &&
        worst(candidate, side) >
          worst(
            row.map((item) => item.area),
            side,
          )
      )
        break;
      row.push(remaining.shift()!);
    }
    const area = row.reduce((sum, item) => sum + item.area, 0);
    if (bounds.width >= bounds.height) {
      const bandHeight = area / bounds.width;
      let x = bounds.x;
      for (const item of row) {
        const tileWidth = item.area / bandHeight;
        output.push({
          book: item.book,
          x,
          y: bounds.y,
          width: tileWidth,
          height: bandHeight,
        });
        x += tileWidth;
      }
      bounds = {
        ...bounds,
        y: bounds.y + bandHeight,
        height: bounds.height - bandHeight,
      };
    } else {
      const bandWidth = area / bounds.height;
      let y = bounds.y;
      for (const item of row) {
        const tileHeight = item.area / bandWidth;
        output.push({
          book: item.book,
          x: bounds.x,
          y,
          width: bandWidth,
          height: tileHeight,
        });
        y += tileHeight;
      }
      bounds = {
        ...bounds,
        x: bounds.x + bandWidth,
        width: bounds.width - bandWidth,
      };
    }
  }
  return output;
}

export default function CorpusPage() {
  const [data, setData] = useState<Catalog | null>(null);
  const [research, setResearch] = useState<Research | null>(null);
  const [period, setPeriod] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      fetch("/api/books?limit=100", { signal: controller.signal }),
      fetch("/api/research", { signal: controller.signal }),
    ])
      .then(async ([catalogResponse, researchResponse]) => {
        const catalog = (await catalogResponse.json()) as Catalog;
        if (!catalogResponse.ok)
          throw new Error(catalog.error ?? "Corpus profile is unavailable.");
        setData(catalog);
        if (researchResponse.ok)
          setResearch((await researchResponse.json()) as Research);
        else setResearch(null);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : "Corpus profile is unavailable.",
          );
      });
    return () => controller.abort();
  }, []);

  const profile = data?.profile;
  const frequencyPeriodWidth =
    profile?.dataset.frequency_period_width_years ?? 100;
  const books = useMemo(
    () =>
      [...(data?.books ?? [])]
        .filter(
          (book) =>
            !period ||
            periodForYear(book.year, frequencyPeriodWidth) === period,
        )
        .sort((a, b) => a.year - b.year || a.id.localeCompare(b.id)),
    [data, period, frequencyPeriodWidth],
  );
  const publicationYears = useMemo(() => {
    const bins = new Map<number, { books: number; tokens: number }>();
    for (const book of data?.books ?? []) {
      const year = book.year;
      const current = bins.get(year) ?? { books: 0, tokens: 0 };
      current.books += 1;
      current.tokens += book.tokens;
      bins.set(year, current);
    }
    if (bins.size === 0) return [];
    const firstYear = Math.min(...bins.keys());
    const lastYear = Math.max(...bins.keys());
    return Array.from({ length: lastYear - firstYear + 1 }, (_, index) => {
      const year = firstYear + index;
      return { year, ...(bins.get(year) ?? { books: 0, tokens: 0 }) };
    });
  }, [data]);
  const historicalCoverage = useMemo(
    () =>
      (data?.periods ?? []).map((period) => {
        if (frequencyPeriodWidth !== 100) {
          const from = Number.parseInt(period.period, 10);
          return {
            period: period.period,
            decades: [
              {
                decade: 0,
                from,
                to: from + frequencyPeriodWidth - 1,
                books: period.books,
                tokens: period.tokens,
              },
            ],
          };
        }
        const centuryStart = Number.parseInt(period.period, 10);
        return {
          period: period.period,
          decades: Array.from({ length: 10 }, (_, decade) => {
            const from = centuryStart + decade * 10;
            const decadeBooks = (data?.books ?? []).filter(
              (book) => book.year >= from && book.year < from + 10,
            );
            return {
              decade,
              from,
              to: from + 9,
              books: decadeBooks.length,
              tokens: decadeBooks.reduce((sum, book) => sum + book.tokens, 0),
            };
          }),
        };
      }),
    [data, frequencyPeriodWidth],
  );
  const historicalColumns = frequencyPeriodWidth === 100 ? 10 : 1;
  const tokenBins = useMemo(() => {
    const bands = [
      { label: "Under 20k", low: 0, high: 20_000 },
      { label: "20k–49k", low: 20_000, high: 50_000 },
      { label: "50k–99k", low: 50_000, high: 100_000 },
      { label: "100k–249k", low: 100_000, high: 250_000 },
      { label: "250k+", low: 250_000, high: Infinity },
    ];
    return bands.map((band) => ({
      ...band,
      count: (data?.books ?? []).filter(
        (book) => book.tokens >= band.low && book.tokens < band.high,
      ).length,
    }));
  }, [data]);
  const maxYearBooks = Math.max(
    1,
    ...publicationYears.map((item) => item.books),
  );
  const maxYearTokens = Math.max(
    1,
    ...publicationYears.map((item) => item.tokens),
  );
  const maxHistoricalCell = Math.max(
    1,
    ...historicalCoverage.flatMap((century) =>
      century.decades.map((decade) => decade.books),
    ),
  );
  const maxPeriodTokens = Math.max(
    1,
    ...(data?.periods.map((item) => item.tokens) ?? []),
  );
  const maxLengthBin = Math.max(1, ...tokenBins.map((item) => item.count));
  const treemap = useMemo(
    () => layoutTreemap(data?.books ?? [], 960, 420),
    [data],
  );
  const totalBookTokens = (data?.books ?? []).reduce(
    (sum, book) => sum + book.tokens,
    0,
  );
  const years = (data?.books ?? []).map((book) => book.year);
  const yearBounds = years.length
    ? `${Math.min(...years)}–${Math.max(...years)}`
    : "—";
  const expectedPeriods = new Set(
    data?.periods.map((item) => item.period) ?? [],
  );

  return (
    <main className="archive-page corpus-page" id="top">
      <header className="archive-top">
        <Link href="/" className="back-link">
          <ArrowLeft size={15} /> Return to the observatory
        </Link>
        <span>
          LEXICON ATLAS <i>·</i> CORPUS OBSERVATORY
        </span>
        <Link href="/books">
          Book library <ArrowRight size={13} />
        </Link>
      </header>
      <div className="archive-content">
        <p className="archive-eyebrow">
          DATASET PROFILE · {profile?.dataset.profile ?? "LOADING"}
        </p>
        <h1>
          The shape of the <em>record.</em>
        </h1>
        <p className="archive-deck">
          An inspectable view of the books, dates, text coverage, and metadata
          represented in this PG-19 starter sample.
        </p>
        {error && (
          <div className="archive-error" role="alert">
            {error}
          </div>
        )}
        {data && profile && (
          <>
            <section
              className="corpus-summary"
              aria-label="Corpus profile summary"
            >
              <div>
                <span>SAMPLED BOOKS</span>
                <strong>{format.format(profile.selected_book_count)}</strong>
              </div>
              <div>
                <span>ELIGIBLE TEXTS</span>
                <strong>{format.format(profile.eligible_book_count)}</strong>
              </div>
              <div>
                <span>ANALYZED TOKENS</span>
                <strong>{format.format(profile.dataset.token_count)}</strong>
              </div>
              <div>
                <span>INDEXED UNIGRAMS</span>
                <strong>{format.format(profile.indexed_unigram_count)}</strong>
              </div>
              <div>
                <span>OBSERVED YEARS</span>
                <strong>{yearBounds}</strong>
              </div>
              <div>
                <span>ARTIFACT BUILT</span>
                <strong>
                  {new Date(profile.dataset.generated_at).toLocaleDateString(
                    "en-US",
                    {
                      year: "numeric",
                      month: "short",
                      day: "numeric",
                      timeZone: "UTC",
                    },
                  )}
                </strong>
              </div>
            </section>

            <section
              className="corpus-evidence-section"
              aria-labelledby="corpus-inventory-title"
            >
              <div className="corpus-section-heading">
                <span>LOCAL SOURCE INVENTORY</span>
                <h2 id="corpus-inventory-title">
                  Metadata catalog and downloaded text
                </h2>
                <p>
                  The catalog counts come from the official PG-19 metadata file;
                  file counts come from the local ingestion manifest.
                </p>
              </div>
              {profile.source_inventory.status === "current" ? (
                <div className="corpus-integrity-metrics corpus-inventory-metrics">
                  <div>
                    <strong>
                      {numberOrDash(
                        profile.source_inventory.metadata_record_count,
                      )}
                    </strong>
                    <span>PG-19 metadata records</span>
                  </div>
                  <div>
                    <strong>
                      {numberOrDash(
                        profile.source_inventory.valid_local_file_count,
                      )}
                    </strong>
                    <span>Valid raw text files stored locally</span>
                  </div>
                  <div>
                    <strong>
                      {numberOrDash(
                        profile.source_inventory
                          .metadata_ids_without_local_text_count,
                      )}
                    </strong>
                    <span>Metadata IDs without local text</span>
                  </div>
                </div>
              ) : (
                <p className="corpus-caveat-inline">
                  Local ingestion inventory is {profile.source_inventory.status}
                  ; catalog and downloaded-text counts are unavailable.
                </p>
              )}
              <p className="corpus-caveat-inline">
                A metadata ID without a local text file means its text is not
                present in this checkout; it is not counted as excluded from
                PG-19. Full-corpus download, token eligibility, and exclusion
                auditing have not been completed.
              </p>
            </section>

            <section
              className="corpus-evidence-section"
              aria-labelledby="corpus-timeline-title"
            >
              <div className="corpus-section-heading">
                <span>01 / TEMPORAL COVERAGE</span>
                <h2 id="corpus-timeline-title">
                  When the sampled books were published
                </h2>
                <p>
                  Each bar counts books for one source-reported publication
                  year. Empty years have no bar; this sample does not imply
                  continuous coverage.
                </p>
              </div>
              <div className="corpus-chart-scroll">
                <div
                  className="corpus-decade-chart"
                  role="img"
                  aria-label={`Sampled books by publication year from ${yearBounds}`}
                >
                  {publicationYears.map((item, index) => (
                    <div
                      className="corpus-decade-column"
                      key={item.year}
                      title={`${item.year}: ${item.books} books, ${format.format(item.tokens)} tokens`}
                    >
                      <span
                        style={{
                          height: `${item.books ? Math.max(5, (item.books / maxYearBooks) * 100) : 0}%`,
                        }}
                      />
                      <small>
                        {index === 0 ||
                        index === publicationYears.length - 1 ||
                        item.year % 10 === 0
                          ? item.year
                          : ""}
                      </small>
                    </div>
                  ))}
                </div>
              </div>
              <div className="corpus-chart-caption">
                <span>
                  {format.format(profile.selected_book_count)} sampled books
                  across {publicationYears.length} represented publication years
                </span>
                <span>
                  Years are source-reported, not verified composition dates.
                </span>
              </div>
            </section>

            <section
              className="corpus-evidence-section"
              aria-labelledby="corpus-heatmap-title"
            >
              <div className="corpus-section-heading">
                <span>01A / HISTORICAL COVERAGE</span>
                <h2 id="corpus-heatmap-title">Where the sample has books</h2>
                <p>
                  {frequencyPeriodWidth === 100
                    ? "Each cell is one publication decade within a century."
                    : `Each row is one configured ${frequencyPeriodWidth}-year frequency period.`}{" "}
                  Empty cells mean no sampled book is recorded there; select a
                  populated cell to filter the inventory.
                </p>
              </div>
              <div className="corpus-heatmap-scroll">
                <table className="corpus-coverage-heatmap">
                  <caption>
                    Sampled book counts and eligible tokens by configured
                    historical period
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Period</th>
                      {Array.from(
                        { length: historicalColumns },
                        (_, decade) => (
                          <th scope="col" key={decade}>
                            {frequencyPeriodWidth === 100
                              ? `${String(decade * 10).padStart(2, "0")}s`
                              : "Books · tokens"}
                          </th>
                        ),
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {historicalCoverage.map((century) => (
                      <tr key={century.period}>
                        <th scope="row">{century.period}</th>
                        {century.decades.map((cell) => {
                          const intensity = cell.books / maxHistoricalCell;
                          return (
                            <td key={cell.decade}>
                              <button
                                type="button"
                                disabled={cell.books === 0}
                                aria-pressed={period === century.period}
                                aria-label={
                                  cell.from +
                                  "–" +
                                  cell.to +
                                  ": " +
                                  cell.books +
                                  " sampled books, " +
                                  format.format(cell.tokens) +
                                  " eligible tokens" +
                                  (cell.books
                                    ? "; filter " + century.period
                                    : "; no sampled books")
                                }
                                title={
                                  cell.from +
                                  "–" +
                                  cell.to +
                                  ": " +
                                  cell.books +
                                  " books · " +
                                  format.format(cell.tokens) +
                                  " tokens"
                                }
                                onClick={() =>
                                  setPeriod(
                                    period === century.period
                                      ? ""
                                      : century.period,
                                  )
                                }
                                style={{
                                  backgroundColor: cell.books
                                    ? `rgba(100, 139, 131, ${0.14 + intensity * 0.7})`
                                    : "transparent",
                                }}
                              >
                                {frequencyPeriodWidth === 100
                                  ? cell.books || "—"
                                  : `${cell.books} · ${format.format(cell.tokens)}`}
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="corpus-chart-caption">
                <span>
                  Scale: sampled books per{" "}
                  {frequencyPeriodWidth === 100
                    ? "decade"
                    : `${frequencyPeriodWidth}-year period`}
                  ; darkest cell has {maxHistoricalCell}{" "}
                  {maxHistoricalCell === 1 ? "book" : "books"}.
                </span>
                <span>Publication dates are source-reported.</span>
              </div>
            </section>

            <section
              className="corpus-evidence-section"
              aria-labelledby="corpus-composition-title"
            >
              <div className="corpus-section-heading">
                <span>01B / CORPUS COMPOSITION</span>
                <h2 id="corpus-composition-title">
                  How much text each book contributes
                </h2>
                <p>
                  Each tile is one sampled book; area represents eligible
                  tokens. Fill color marks publication century, and the label
                  gives the source split. This view describes only the selected
                  sample.
                </p>
              </div>
              <div
                className="corpus-treemap-legend"
                aria-label="Treemap legend"
              >
                {(data.periods ?? []).map((item, index) => (
                  <span key={item.period}>
                    <i
                      style={{
                        background: centuryColors[index % centuryColors.length],
                      }}
                    />
                    {item.period}
                  </span>
                ))}
              </div>
              <div className="corpus-treemap-wrap">
                <svg
                  className="corpus-treemap"
                  viewBox="0 0 960 420"
                  role="img"
                  aria-labelledby="corpus-treemap-svg-title corpus-treemap-svg-desc"
                >
                  <title id="corpus-treemap-svg-title">
                    Sampled book composition by eligible token volume
                  </title>
                  <desc id="corpus-treemap-svg-desc">
                    Twenty-seven book tiles sized by eligible tokens, colored by
                    publication century, with source split in each title.
                  </desc>
                  {treemap.map((tile) => {
                    const colorIndex =
                      Math.floor(tile.book.year / 100) % centuryColors.length;
                    const x = tile.x + 2,
                      y = tile.y + 2,
                      width = Math.max(0, tile.width - 4),
                      height = Math.max(0, tile.height - 4);
                    return (
                      <g
                        key={tile.book.id}
                        className={`corpus-treemap-tile split-${tile.book.split}`}
                        role="img"
                        aria-label={`${tile.book.title}, ${tile.book.year}, ${tile.book.split} split, ${format.format(tile.book.tokens)} eligible tokens`}
                      >
                        <title>
                          {tile.book.title} · {tile.book.year} ·{" "}
                          {tile.book.split} split ·{" "}
                          {format.format(tile.book.tokens)} eligible tokens (
                          {((tile.book.tokens / totalBookTokens) * 100).toFixed(
                            1,
                          )}
                          % of sample tokens)
                        </title>
                        <rect
                          x={x}
                          y={y}
                          width={width}
                          height={height}
                          rx="2"
                          fill={
                            centuryColors[
                              Math.max(0, colorIndex) % centuryColors.length
                            ]
                          }
                        />
                        {width >= 92 && height >= 40 && (
                          <text x={x + 8} y={y + 17}>
                            <tspan>
                              {tile.book.year} · {tile.book.split}
                            </tspan>
                            <tspan x={x + 8} dy="14">
                              {tile.book.title.slice(
                                0,
                                Math.max(12, Math.floor((width - 16) / 6)),
                              )}
                            </tspan>
                            <tspan x={x + 8} dy="13">
                              {format.format(tile.book.tokens)} tokens
                            </tspan>
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
              </div>
              <details className="corpus-treemap-details">
                <summary>Inspect all book contributions</summary>
                <div className="corpus-model-table-wrap">
                  <table className="corpus-model-table">
                    <caption>
                      Each sampled book&apos;s share of eligible tokens
                    </caption>
                    <thead>
                      <tr>
                        <th>Book</th>
                        <th>Year</th>
                        <th>Split</th>
                        <th>Eligible tokens</th>
                        <th>Sample share</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...(data.books ?? [])]
                        .sort(
                          (a, b) => a.year - b.year || a.id.localeCompare(b.id),
                        )
                        .map((book) => (
                          <tr key={book.id}>
                            <th scope="row">{book.title}</th>
                            <td>{book.year}</td>
                            <td>{book.split}</td>
                            <td>{format.format(book.tokens)}</td>
                            <td>
                              {totalBookTokens
                                ? (
                                    (book.tokens / totalBookTokens) *
                                    100
                                  ).toFixed(2)
                                : "0.00"}
                              %
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </details>
              <div className="corpus-chart-caption">
                <span>
                  {format.format(totalBookTokens)} eligible tokens across{" "}
                  {treemap.length} sampled books
                </span>
                <span>
                  Small tiles may omit labels; the table provides exact values.
                </span>
              </div>
              <p className="corpus-caveat-inline">
                The 1400s period contains only two sampled books; each can
                strongly influence that period&apos;s observed vocabulary.
              </p>
            </section>

            <div className="corpus-viz-grid">
              <section
                className="corpus-evidence-section"
                aria-labelledby="corpus-token-timeline-title"
              >
                <div className="corpus-section-heading">
                  <span>02 / TOKEN COVERAGE</span>
                  <h2 id="corpus-token-timeline-title">
                    Analyzed text by publication year
                  </h2>
                  <p>
                    Token totals are aggregated from each sampled book&apos;s
                    validated count.
                  </p>
                </div>
                <div className="corpus-chart-scroll">
                  <div
                    className="corpus-decade-chart corpus-token-chart"
                    role="img"
                    aria-label={`Analyzed tokens by publication year from ${yearBounds}`}
                  >
                    {publicationYears.map((item, index) => (
                      <div
                        className="corpus-decade-column"
                        key={item.year}
                        title={`${item.year}: ${format.format(item.tokens)} tokens`}
                      >
                        <span
                          style={{
                            height: `${item.tokens ? Math.max(5, (item.tokens / maxYearTokens) * 100) : 0}%`,
                          }}
                        />
                        <small>
                          {index === 0 ||
                          index === publicationYears.length - 1 ||
                          item.year % 10 === 0
                            ? item.year
                            : ""}
                        </small>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="corpus-chart-caption">
                  <span>
                    {format.format(profile.dataset.token_count)} total analyzed
                    tokens
                  </span>
                  <span>Bar heights are scaled within this sample.</span>
                </div>
              </section>
              <section
                className="corpus-evidence-section"
                aria-labelledby="corpus-length-title"
              >
                <div className="corpus-section-heading">
                  <span>03 / DOCUMENT LENGTH</span>
                  <h2 id="corpus-length-title">Book size distribution</h2>
                  <p>Books grouped by their computed eligible-token count.</p>
                </div>
                <div
                  className="corpus-length-chart"
                  role="list"
                  aria-label="Sampled books by token-count range"
                >
                  {tokenBins.map((bin) => (
                    <div
                      className="corpus-length-row"
                      role="listitem"
                      key={bin.label}
                    >
                      <span>{bin.label}</span>
                      <div>
                        <i
                          style={{
                            width: `${(bin.count / maxLengthBin) * 100}%`,
                          }}
                        />
                      </div>
                      <strong>{bin.count}</strong>
                    </div>
                  ))}
                </div>
                <div className="corpus-chart-caption">
                  <span>
                    {format.format(profile.selected_book_count)} books grouped
                    by length
                  </span>
                  <span>
                    Long texts contribute more tokens to pooled frequency.
                  </span>
                </div>
              </section>
            </div>

            <section className="corpus-periods">
              <div className="archive-controls">
                <span>04 / PERIOD SUPPORT</span>
                <button onClick={() => setPeriod("")}>
                  Show all centuries
                </button>
              </div>
              <p className="corpus-section-intro">
                Select a century to filter the source-book inventory. Sparse
                bins remain visible so the uneven coverage is clear.
              </p>
              <div className="corpus-period-grid">
                {data.periods.map((item) => (
                  <button
                    key={item.period}
                    className={period === item.period ? "active" : ""}
                    onClick={() =>
                      setPeriod(period === item.period ? "" : item.period)
                    }
                    aria-pressed={period === item.period}
                  >
                    <span className="corpus-bar">
                      <i
                        style={{
                          height: `${Math.max(4, (item.tokens / maxPeriodTokens) * 100)}%`,
                        }}
                      />
                    </span>
                    <strong>{item.period}</strong>
                    <small>
                      {item.books} books · {format.format(item.tokens)} tokens
                    </small>
                  </button>
                ))}
              </div>
            </section>

            <div className="corpus-viz-grid corpus-metadata-grid">
              <section
                className="corpus-evidence-section"
                aria-labelledby="corpus-metadata-title"
              >
                <div className="corpus-section-heading">
                  <span>05 / METADATA COMPLETENESS</span>
                  <h2 id="corpus-metadata-title">
                    Fields available in the sample
                  </h2>
                  <p>
                    Counts are calculated from the selected book records in the
                    starter artifact.
                  </p>
                </div>
                <div className="corpus-metadata-matrix" role="list">
                  {profile.metadata_completeness.map((item) => (
                    <div
                      className="corpus-metadata-row"
                      role="listitem"
                      key={item.field}
                    >
                      <span>{item.field}</span>
                      <div>
                        <i
                          style={{
                            width: `${item.total ? (item.complete / item.total) * 100 : 0}%`,
                          }}
                        />
                      </div>
                      <strong>
                        {item.complete}/{item.total}
                      </strong>
                    </div>
                  ))}
                </div>
                <p className="corpus-caveat-inline">
                  {metadataSummary(profile.author_metadata)}{" "}
                  {metadataSummary(profile.language_metadata)}{" "}
                  <Link href="/authors">Explore author profiles</Link>.
                </p>
                {typeof profile.author_metadata !== "string" &&
                  typeof profile.language_metadata !== "string" && (
                    <div className="corpus-catalog-summary">
                      <div>
                        <h3>Most represented catalog authors</h3>
                        <ul>
                          {profile.author_metadata.distribution
                            .slice(0, 6)
                            .map((author) => (
                              <li key={author.id}>
                                <Link href={`/authors/${author.id}`}>
                                  {author.name}
                                </Link>
                                <span>{author.book_count} books</span>
                              </li>
                            ))}
                        </ul>
                      </div>
                      <div>
                        <h3>Catalog language codes</h3>
                        <ul>
                          {profile.language_metadata.distribution.map(
                            (item) => (
                              <li key={item.language}>
                                <span>{item.language}</span>
                                <span>{item.book_count} books</span>
                              </li>
                            ),
                          )}
                        </ul>
                      </div>
                    </div>
                  )}
              </section>
              <section
                className="corpus-evidence-section"
                aria-labelledby="corpus-integrity-title"
              >
                <div className="corpus-section-heading">
                  <span>06 / SOURCE INTEGRITY</span>
                  <h2 id="corpus-integrity-title">
                    Duplicate and split checks
                  </h2>
                  <p>
                    Integrity indicators describe only this selected sample.
                  </p>
                </div>
                <div className="corpus-integrity-metrics">
                  <div>
                    <strong>
                      {profile.duplicate_detection.duplicate_groups}
                    </strong>
                    <span>Exact duplicate hash groups</span>
                  </div>
                  <div>
                    <strong>
                      {profile.duplicate_detection.affected_books}
                    </strong>
                    <span>Books in duplicate groups</span>
                  </div>
                </div>
                <p className="corpus-caveat-inline">
                  Duplicate check: {profile.duplicate_detection.method}.
                  Near-duplicate detection is{" "}
                  {profile.duplicate_detection.near_duplicate_detection}. A
                  matching hash is not an edition-level analysis.
                </p>
                <div className="corpus-split-list">
                  <span>OFFICIAL SOURCE SPLIT</span>
                  {Object.entries(profile.split_counts).map(
                    ([split, count]) => (
                      <div key={split}>
                        <span>{split}</span>
                        <strong>{count} books</strong>
                      </div>
                    ),
                  )}
                </div>
              </section>
            </div>

            <section
              className="corpus-evidence-section corpus-model-section"
              aria-labelledby="corpus-model-title"
            >
              <div className="corpus-section-heading">
                <span>07 / EMBEDDING SUPPORT</span>
                <h2 id="corpus-model-title">Trained period models</h2>
                <p>
                  Availability is read from the local training and alignment
                  manifests; a trained model does not imply adequate evidence
                  for inference.
                </p>
              </div>
              {research?.training.models?.length ? (
                <div className="corpus-model-table-wrap">
                  <table className="corpus-model-table">
                    <thead>
                      <tr>
                        <th>Model family</th>
                        <th>Period</th>
                        <th>Books</th>
                        <th>Tokens</th>
                        <th>Training vocabulary</th>
                        <th>Alignment manifest</th>
                      </tr>
                    </thead>
                    <tbody>
                      {research.training.models.flatMap((model) =>
                        data.periods.map((item) => {
                          const run = model.periods.find(
                            (entry) => entry.period === item.period,
                          );
                          const aligned =
                            model.alignment.status === "complete" &&
                            model.alignment.diagnostics.some(
                              (entry) => entry.period === item.period,
                            );
                          return (
                            <tr key={`${model.model}-${item.period}`}>
                              <th scope="row">
                                {modelLabels[model.model] ?? model.model}
                              </th>
                              <td>{item.period}</td>
                              <td>{numberOrDash(run?.books)}</td>
                              <td>{numberOrDash(run?.tokens)}</td>
                              <td>{numberOrDash(run?.vocabulary_size)}</td>
                              <td>
                                {run
                                  ? aligned
                                    ? "Aligned"
                                    : model.alignment.status === "stale"
                                      ? "Stale"
                                      : "Not aligned"
                                  : "Not trained"}
                              </td>
                            </tr>
                          );
                        }),
                      )}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="corpus-caveat-inline">
                  {research?.error ??
                    "Training manifest unavailable; model support cannot be verified."}
                </p>
              )}
            </section>

            <section className="corpus-books">
              <div className="archive-controls">
                <span>{books.length} SOURCE BOOKS</span>
                <span>FILTER: {period || "ALL OBSERVED PERIODS"}</span>
              </div>
              {books.map((book) => (
                <article className="corpus-book" key={book.id}>
                  <div className="archive-result-date">
                    {book.year}
                    <small>{book.split}</small>
                  </div>
                  <div>
                    <h2>{book.title}</h2>
                    <p>
                      {format.format(book.tokens)} analyzed tokens · Gutenberg
                      ID {book.id}
                    </p>
                    <div className="corpus-checksum">
                      <code>SHA-256 {book.sha256}</code>
                      <a
                        href={book.source_url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Bibliographic record <ExternalLink size={11} />
                      </a>
                    </div>
                  </div>
                </article>
              ))}
            </section>
            <aside className="corpus-provenance">
              <Globe2 size={16} />
              <div>
                <strong>Sample provenance</strong>
                <p>
                  {profile.dataset.sample_rule} {profile.dataset.date_note}
                </p>
                <code>
                  Metadata SHA-256 · {profile.dataset.metadata_sha256}
                </code>
                <br />
                <code>
                  Dataset fingerprint · {profile.dataset.dataset_fingerprint}
                </code>
              </div>
            </aside>
            <p className="archive-caution">
              This profile reports only the selected PG-19 sample. Full-corpus
              imported, eligible, and excluded counts remain unavailable until
              complete intake and processing. Near-duplicate results are not
              implemented. Catalog authors and languages describe only editions
              represented in this starter sample. The sample is not
              representative of historical English usage; source-reported
              publication years may differ from composition dates.
            </p>
          </>
        )}
        {data && research && (
          <p className="corpus-data-status">
            Indexed periods available: {[...expectedPeriods].join(" · ")} ·
            Training manifest{" "}
            {research.training.status === "complete"
              ? "matches the active sample"
              : research.training.status}
            .
          </p>
        )}
        <footer className="corpus-page-footer">
          <Link href="/methodology">
            Read the methodology <ArrowRight size={13} />
          </Link>
          <Link href="/research">
            Inspect research artifacts <ArrowRight size={13} />
          </Link>
        </footer>
      </div>
    </main>
  );
}
