import type { StarterBook } from "./starter-data";

const fields: [string, (book: StarterBook) => boolean][] = [
  ["Title", (book) => Boolean(book.title)],
  ["Source-reported year", (book) => Number.isInteger(book.year) && book.year > 0],
  ["Official split", (book) => Boolean(book.split)],
  ["Source link", (book) => Boolean(book.source_url)],
  ["Source checksum", (book) => /^[a-f0-9]{64}$/i.test(book.sha256)],
  ["Positive token count", (book) => Number.isInteger(book.tokens) && book.tokens > 0],
  ["Catalog author", (book) => (book.authors ?? []).some((author) => author.role === "author")],
  ["Catalog language", (book) => Boolean(book.languages?.length)],
];

export function corpusComposition(books: StarterBook[]) {
  const authors = new Map<string, { id: string; name: string; books: number }>();
  const languages = new Map<string, number>();
  const decades = new Map<number, number>();
  const centuries = new Map<number, StarterBook[]>();
  let missingAuthors = 0;
  let missingLanguages = 0;
  for (const book of books) {
    const bookAuthors = new Map(
      (book.authors ?? []).filter((author) => author.role === "author")
        .map((author) => [author.id, author]),
    );
    if (!bookAuthors.size) missingAuthors++;
    for (const author of bookAuthors.values()) {
      const entry = authors.get(author.id) ?? { id: author.id, name: author.name, books: 0 };
      entry.books++;
      authors.set(author.id, entry);
    }
    const codes = new Set((book.languages ?? []).map((code) => code.toLowerCase()).filter(Boolean));
    if (!codes.size) missingLanguages++;
    for (const code of codes) languages.set(code, (languages.get(code) ?? 0) + 1);
    if (Number.isInteger(book.year) && book.year > 0) {
      const decade = Math.floor(book.year / 10) * 10;
      decades.set(decade, (decades.get(decade) ?? 0) + 1);
      const century = Math.floor(book.year / 100) * 100;
      const group = centuries.get(century) ?? [];
      group.push(book);
      centuries.set(century, group);
    }
  }
  const starts = [...decades.keys()].sort((a, b) => a - b);
  const density = starts.length
    ? Array.from({ length: (starts[starts.length - 1] - starts[0]) / 10 + 1 }, (_, index) => {
        const year = starts[0] + index * 10;
        return { year, books: decades.get(year) ?? 0 };
      })
    : [];
  const coverage = [...centuries].sort(([a], [b]) => a - b).map(([year, group]) => ({
    year,
    books: group.length,
    tokens: group.reduce((sum, book) => sum + book.tokens, 0),
    fields: fields.map(([name, present]) => ({ name, complete: group.filter(present).length })),
  }));
  return {
    total_books: books.length,
    density,
    centuries: coverage,
    authors: [...authors.values()].sort((a, b) => b.books - a.books || a.name.localeCompare(b.name)),
    languages: [...languages].map(([code, count]) => ({ code, books: count }))
      .sort((a, b) => b.books - a.books || a.code.localeCompare(b.code)),
    missing_authors: missingAuthors,
    missing_languages: missingLanguages,
  };
}
