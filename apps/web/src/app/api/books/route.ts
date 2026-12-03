import { NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import { corpusDataPath } from "../data-path";
import { loadStarter, type StarterBook as Book } from "../starter-data";
type IngestionManifest = {
  metadata?: { book_rows?: number; sha256?: string };
  summary?: {
    metadata_book_count?: number;
    file_count?: number;
    valid_file_count?: number;
    metadata_ids_without_local_text_count?: number;
  };
};
function periodForYear(year: number, width: number): string {
  const safeWidth = width > 0 ? width : 100;
  const start = Math.floor(year / safeWidth) * safeWidth;
  if (safeWidth === 1) return String(start);
  if (safeWidth === 10 || safeWidth === 100) return `${start}s`;
  return `${start}-${start + safeWidth - 1}`;
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const query = (params.get("q") ?? "").trim().toLocaleLowerCase();
  const period = params.get("period") ?? "";
  const author = params.get("author") ?? "";
  const language = (params.get("language") ?? "").trim().toLowerCase();
  const minTokens = Number(params.get("min_tokens") ?? "0");
  const maxTokens = Number(params.get("max_tokens") ?? "0");
  const offset = Number(params.get("offset") ?? "0");
  const limit = Number(params.get("limit") ?? "50");
  if (
    query.length > 100 ||
    author.length > 80 ||
    language.length > 20 ||
    !Number.isSafeInteger(minTokens) ||
    minTokens < 0 ||
    !Number.isSafeInteger(maxTokens) ||
    maxTokens < 0 ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  ) {
    return NextResponse.json(
      { error: "Invalid book catalog filters." },
      { status: 400 },
    );
  }
  try {
    const data = await loadStarter();
    const ingestion = await readFile(
      corpusDataPath("manifests", "pg19-ingestion.json"),
      "utf8",
    )
      .then((contents) => JSON.parse(contents) as IngestionManifest)
      .catch(() => null);
    const ingestionSummary = ingestion?.summary;
    const sourceInventory =
      ingestion?.metadata?.sha256 === data.dataset.metadata_sha256 &&
      ingestionSummary
        ? {
            status: "current",
            metadata_record_count:
              ingestionSummary.metadata_book_count ??
              ingestion.metadata?.book_rows ??
              null,
            local_file_count: ingestionSummary.file_count ?? null,
            valid_local_file_count: ingestionSummary.valid_file_count ?? null,
            metadata_ids_without_local_text_count:
              ingestionSummary.metadata_ids_without_local_text_count ?? null,
          }
        : {
            status: ingestion ? "stale" : "unavailable",
            metadata_record_count: null,
            local_file_count: null,
            valid_local_file_count: null,
            metadata_ids_without_local_text_count: null,
          };
    const booksInSample = data.dataset.books;
    const exactHashGroups = new Map<string, string[]>();
    for (const book of booksInSample)
      exactHashGroups.set(book.sha256, [
        ...(exactHashGroups.get(book.sha256) ?? []),
        book.id,
      ]);
    const exactDuplicateGroups = [...exactHashGroups.entries()].filter(
      ([, ids]) => ids.length > 1,
    );
    const metadataFields = [
      ["title", (book: Book) => Boolean(book.title)],
      [
        "source-reported year",
        (book: Book) => Number.isInteger(book.year) && book.year > 0,
      ],
      ["official split", (book: Book) => Boolean(book.split)],
      ["source link", (book: Book) => Boolean(book.source_url)],
      [
        "source text SHA-256",
        (book: Book) => /^[a-f0-9]{64}$/i.test(book.sha256),
      ],
      [
        "token count",
        (book: Book) => Number.isInteger(book.tokens) && book.tokens > 0,
      ],
      [
        "verified author catalog entries",
        (book: Book) =>
          (book.authors ?? []).some((entry) => entry.role === "author"),
      ],
      ["catalog language", (book: Book) => Boolean(book.languages?.length)],
    ] as const;
    const indexedUnigrams = Object.keys(data.analyses ?? {}).filter(
      (term) => !term.includes(" "),
    ).length;
    const splitCounts = Object.fromEntries(
      [...new Set(booksInSample.map((book) => book.split))]
        .sort()
        .map((split) => [
          split,
          booksInSample.filter((book) => book.split === split).length,
        ]),
    );
    const books = data.dataset.books
      .filter((book) => {
        const bookPeriod = periodForYear(
          book.year,
          data.dataset.frequency_period_width_years ?? 100,
        );
        const hasAuthor = (book.authors ?? []).some(
          (entry) => entry.id === author && entry.role === "author",
        );
        const hasLanguage = (book.languages ?? []).some(
          (code) => code.toLowerCase() === language,
        );
        const searchable =
          `${book.title} ${book.gutenberg_title ?? ""} ${book.id} ${book.year} ${(book.authors ?? []).map((entry) => entry.name).join(" ")}`.toLocaleLowerCase();
        return (
          (!period || period === bookPeriod) &&
          (!author || hasAuthor) &&
          (!language || hasLanguage) &&
          (!query || searchable.includes(query)) &&
          book.tokens >= minTokens &&
          (!maxTokens || book.tokens <= maxTokens)
        );
      })
      .sort((a, b) => a.year - b.year || a.title.localeCompare(b.title));
    const authorOptions = new Map<
      string,
      { id: string; name: string; book_count: number }
    >();
    for (const book of booksInSample)
      for (const entry of book.authors ?? []) {
        if (entry.role !== "author") continue;
        const current = authorOptions.get(entry.id);
        authorOptions.set(entry.id, {
          id: entry.id,
          name: entry.name,
          book_count: (current?.book_count ?? 0) + 1,
        });
      }
    const languageOptions = [
      ...new Set(booksInSample.flatMap((book) => book.languages ?? [])),
    ].sort();
    const languageCounts = new Map<string, number>();
    for (const book of booksInSample)
      for (const code of new Set(book.languages ?? []))
        languageCounts.set(code, (languageCounts.get(code) ?? 0) + 1);
    const authorDistribution = [...authorOptions.values()].sort(
      (a, b) => b.book_count - a.book_count || a.name.localeCompare(b.name),
    );
    return NextResponse.json({
      books: books.slice(offset, offset + limit),
      total: books.length,
      offset,
      limit,
      periods: data.periods,
      authors: [...authorOptions.values()].sort((a, b) =>
        a.name.localeCompare(b.name),
      ),
      languages: languageOptions,
      profile: {
        dataset: {
          name: data.dataset.name,
          profile: data.dataset.profile,
          source: data.dataset.source,
          generated_at: data.dataset.generated_at,
          metadata_sha256: data.dataset.metadata_sha256,
          bibliographic_metadata_sha256:
            data.dataset.bibliographic_metadata_sha256,
          bibliographic_metadata_source:
            data.dataset.bibliographic_metadata_source,
          dataset_fingerprint: data.dataset.dataset_fingerprint,
          sample_rule: data.dataset.sample_rule,
          date_note: data.dataset.date_note,
          book_count: data.dataset.book_count,
          token_count: data.dataset.token_count,
          frequency_period_width_years:
            data.dataset.frequency_period_width_years ?? 100,
          requested_year_range: data.dataset.requested_year_range,
          observed_date_range: data.dataset.observed_date_range,
        },
        source_inventory: sourceInventory,
        selected_book_count: booksInSample.length,
        eligible_book_count: booksInSample.filter(
          (book) =>
            Number.isInteger(book.year) && book.year > 0 && book.tokens > 0,
        ).length,
        indexed_unigram_count: indexedUnigrams,
        split_counts: splitCounts,
        metadata_completeness: metadataFields.map(([field, present]) => ({
          field,
          complete: booksInSample.filter(present).length,
          total: booksInSample.length,
        })),
        author_metadata: data.dataset.bibliographic_metadata_sha256
          ? {
              source: data.dataset.bibliographic_metadata_source,
              matched_books: booksInSample.filter((book) =>
                (book.authors ?? []).some((entry) => entry.role === "author"),
              ).length,
              total_books: booksInSample.length,
              role_note:
                "Only catalog entries explicitly labeled as authors are included in author analysis; editors and translators remain contributors.",
              distribution: authorDistribution.slice(0, 12),
            }
          : "unavailable: Project Gutenberg catalog enrichment has not been built",
        language_metadata: data.dataset.bibliographic_metadata_sha256
          ? {
              source: data.dataset.bibliographic_metadata_source,
              matched_books: booksInSample.filter(
                (book) => book.languages?.length,
              ).length,
              total_books: booksInSample.length,
              distribution: [...languageCounts]
                .map(([language, book_count]) => ({ language, book_count }))
                .sort(
                  (a, b) =>
                    b.book_count - a.book_count ||
                    a.language.localeCompare(b.language),
                ),
            }
          : "unavailable: Project Gutenberg catalog enrichment has not been built",
        duplicate_detection: {
          method: "exact source-text SHA-256 equality",
          duplicate_groups: exactDuplicateGroups.length,
          affected_books: exactDuplicateGroups.reduce(
            (count, [, ids]) => count + ids.length,
            0,
          ),
          near_duplicate_detection: "not implemented",
        },
      },
      filters: {
        q: query,
        period,
        author,
        language,
        min_tokens: minTokens,
        max_tokens: maxTokens,
      },
    });
  } catch {
    return NextResponse.json(
      {
        error:
          "Corpus artifacts are unavailable. Build the PG-19 starter profile first.",
      },
      { status: 503 },
    );
  }
}
