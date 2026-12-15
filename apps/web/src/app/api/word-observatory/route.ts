import { NextResponse } from "next/server";
import { periodForYear } from "../author-analysis";
import { loadStarter } from "../starter-data";

export async function GET(request: Request) {
  const word = (new URL(request.url).searchParams.get("word") ?? "").trim().toLocaleLowerCase();
  if (!/^[\p{L}]+(?:['’][\p{L}]+)*(?:-[\p{L}]+)*$/u.test(word) || word.length > 80) {
    return NextResponse.json({ error: "Enter a single word of up to 80 characters." }, { status: 400 });
  }
  try {
    const data = await loadStarter();
    if (!Object.hasOwn(data.document_counts, word)) {
      return NextResponse.json({ error: "This word is not indexed in the current sample." }, { status: 404 });
    }
    const counts = data.document_counts[word];
    if (!Array.isArray(counts) || counts.length !== data.dataset.books.length) {
      return NextResponse.json({ error: "Per-book counts are unavailable." }, { status: 503 });
    }
    const width = data.dataset.frequency_period_width_years ?? 100;
    const periods = data.periods.map(({ period }) => {
      const indexes = data.dataset.books.flatMap((book, index) =>
        periodForYear(book.year, width) === period ? [index] : []);
      const books = indexes.map((index) => data.dataset.books[index]);
      const from = books.length ? Math.floor(books[0].year / width) * width : null;
      const tokens = books.reduce((sum, book) => sum + book.tokens, 0);
      const count = indexes.reduce((sum, index) => sum + counts[index], 0);
      const authors = new Map<string, { id: string; name: string; count: number; books: number }>();
      let unattributed = 0;
      for (const index of indexes) {
        if (!counts[index]) continue;
        const entries = new Map((data.dataset.books[index].authors ?? [])
          .filter((entry) => entry.role === "author").map((entry) => [entry.id, entry]));
        if (!entries.size) unattributed += counts[index];
        for (const entry of entries.values()) {
          const row = authors.get(entry.id) ?? { id: entry.id, name: entry.name, count: 0, books: 0 };
          row.count += counts[index];
          row.books++;
          authors.set(entry.id, row);
        }
      }
      return {
        period, from, to: from === null ? null : from + width - 1,
        tokens, count, books: books.length,
        books_containing: indexes.filter((index) => counts[index] > 0).length,
        per_million: tokens ? count * 1_000_000 / tokens : null,
        unattributed_count: unattributed,
        authors: [...authors.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
      };
    });
    const containing = data.dataset.books.filter((_, index) => counts[index] > 0);
    return NextResponse.json({
      word, periods,
      totals: {
        count: counts.reduce((sum, count) => sum + count, 0),
        books_containing: containing.length, books: data.dataset.books.length,
        tokens: data.dataset.token_count,
        first_year: containing.length ? Math.min(...containing.map((book) => book.year)) : null,
        last_year: containing.length ? Math.max(...containing.map((book) => book.year)) : null,
      },
      provenance: {
        fingerprint: data.dataset.dataset_fingerprint,
        sample_rule: data.dataset.sample_rule, date_note: data.dataset.date_note,
        author_metadata: Boolean(data.dataset.bibliographic_metadata_sha256),
      },
    }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Word data is unavailable. Build the starter corpus first." }, { status: 503 });
  }
}
