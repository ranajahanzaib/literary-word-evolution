import { NextResponse } from "next/server";
import { readFile, stat } from "node:fs/promises";
import { corpusDataPath } from "../data-path";

type Book = { id: string; title: string; year: number; tokens: number };
type Period = { period: string; tokens: number; books: number };
type Starter = {
  dataset: { books: Book[]; dataset_fingerprint?: string; profile?: string };
  periods: Period[];
  document_counts?: Record<string, number[]>;
};
let cache: Starter | undefined;
let cachedMtime = -1;

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const words = [
      ...new Set(
        [...params.getAll("word"), ...params.getAll("compare")]
          .map((word) => word.trim().toLocaleLowerCase())
          .filter(Boolean),
      ),
    ];
    if (words.length < 2 || words.length > 5)
      return NextResponse.json(
        {
          error:
            "Book-level distribution comparisons require two to five distinct words.",
        },
        { status: 400 },
      );
    if (words.some((word) => word.length > 80))
      return NextResponse.json(
        { error: "Words must be 80 characters or fewer." },
        { status: 400 },
      );
    const path = corpusDataPath("processed", "starter.json");
    const file = await stat(path);
    if (!cache || file.mtimeMs !== cachedMtime) {
      cache = JSON.parse(await readFile(path, "utf8")) as Starter;
      cachedMtime = file.mtimeMs;
    }
    if (cache.dataset.books.length > 500)
      return NextResponse.json(
        {
          error:
            "Book-level ridgeline views are limited to starter profiles containing at most 500 books.",
        },
        { status: 413 },
      );
    const from = params.get("from");
    const to = params.get("to");
    const startIndex = from
      ? cache.periods.findIndex((item) => item.period === from)
      : 0;
    const endIndex = to
      ? cache.periods.findIndex((item) => item.period === to)
      : cache.periods.length - 1;
    if (startIndex < 0 || endIndex < 0 || startIndex > endIndex)
      return NextResponse.json(
        {
          error:
            "Choose a valid, ordered period range from this corpus profile.",
        },
        { status: 400 },
      );
    const selectedPeriods = cache.periods.slice(startIndex, endIndex + 1);
    const unavailable = words.filter((word) => !cache!.document_counts?.[word]);
    if (unavailable.length)
      return NextResponse.json(
        {
          error: `Per-book counts are unavailable for: ${unavailable.join(", ")}.`,
        },
        { status: 404 },
      );
    const distributions = Object.fromEntries(
      words.map((word) => [
        word,
        selectedPeriods.map((period) => {
          const counts = cache!.document_counts![word];
          const books = cache!.dataset.books.flatMap((book, index) =>
            `${Math.floor(book.year / 100) * 100}s` === period.period &&
            book.tokens > 0
              ? [
                  {
                    book_id: book.id,
                    title: book.title,
                    year: book.year,
                    tokens: book.tokens,
                    count: counts[index] ?? 0,
                    per_million:
                      ((counts[index] ?? 0) / book.tokens) * 1_000_000,
                  },
                ]
              : [],
          );
          return {
            period: period.period,
            books_in_sample: period.books,
            eligible_tokens: period.tokens,
            observations: books,
          };
        }),
      ]),
    );
    return NextResponse.json(
      {
        dataset: "PG-19",
        profile: cache.dataset.profile ?? "starter",
        dataset_fingerprint: cache.dataset.dataset_fingerprint ?? null,
        method:
          "Per-book case-folded occurrence counts divided by each book's eligible token count, multiplied by one million. Density shapes are descriptive kernel estimates; no book is resampled.",
        density_minimum_books: 5,
        periods: selectedPeriods.map((item) => item.period),
        words,
        distributions,
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      {
        error:
          "Book-level frequency data is unavailable. Build the PG-19 starter profile first.",
      },
      { status: 503 },
    );
  }
}
