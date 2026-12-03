import { NextResponse } from "next/server";
import { readFile, stat } from "node:fs/promises";
import { corpusDataPath } from "../../data-path";

type Book = {
  id: string;
  title: string;
  year: number;
  split: string;
  source_url: string;
  sha256: string;
  tokens: number;
};
type Starter = { dataset: { books: Book[] } };
let cached: Starter | undefined;
let cachedMtime = -1;

async function loadStarter() {
  const path = corpusDataPath("processed", "starter.json");
  const file = await stat(path);
  if (!cached || file.mtimeMs !== cachedMtime) {
    cached = JSON.parse(await readFile(path, "utf8")) as Starter;
    cachedMtime = file.mtimeMs;
  }
  return cached;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!/^\d+$/.test(id))
    return NextResponse.json({ error: "Book was not found." }, { status: 404 });
  const params = new URL(request.url).searchParams;
  const query = (params.get("q") ?? "").trim();
  const offset = Number(params.get("offset") ?? "0");
  const limit = Number(params.get("limit") ?? "20");
  if (
    query.length > 100 ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50
  )
    return NextResponse.json(
      { error: "Invalid reader pagination or search query." },
      { status: 400 },
    );
  try {
    const data = await loadStarter();
    const book = data.dataset.books.find((item) => item.id === id);
    if (!book)
      return NextResponse.json(
        { error: "Book was not found in the active corpus sample." },
        { status: 404 },
      );
    const sourcePath = corpusDataPath(
      "raw",
      "pg19",
      book.split,
      `${book.id}.txt`,
    );
    let source = await readFile(sourcePath, "utf8");
    const sourceLower = source.toLocaleLowerCase();
    const start = sourceLower.indexOf("*** start of");
    if (start >= 0) {
      const newline = source.indexOf("\n", start);
      source = newline >= 0 ? source.slice(newline + 1) : source;
    } else {
      const lines = source.split(/\r?\n/);
      const legacyDisclaimerEnd = lines.findIndex((line) =>
        /\bEND\*THE SMALL PRINT\b/i.test(line),
      );
      if (legacyDisclaimerEnd >= 0) {
        const bodyLines = lines.slice(legacyDisclaimerEnd + 1);
        const structuralStart = bodyLines.findIndex((line) =>
          /^\s*(?:table of )?contents\s*:?\s*$/i.test(line),
        );
        source = bodyLines
          .slice(structuralStart >= 0 ? structuralStart : 0)
          .join("\n");
      }
      // Older Project Gutenberg exports may predate the START OF marker. When
      // the official metadata title appears as a complete line, use it to drop
      // a leading Gutenberg header when no standard disclaimer marker exists.
      const normalizeTitle = (value: string) =>
        value
          .replace(/\s+by\s+.*/i, "")
          .replace(/^(?:the|a|an)\s+/i, "")
          .replace(/[^\p{L}\p{N}]+/gu, " ")
          .trim()
          .toLocaleLowerCase();
      if (legacyDisclaimerEnd < 0) {
        const titleWords = new Set(
          normalizeTitle(book.title)
            .split(/\s+/)
            .filter(
              (word) =>
                word.length > 2 && !["and", "the", "other"].includes(word),
            ),
        );
        const titleLine = source.split(/\r?\n/).findIndex((line) => {
          const normalizedLine = normalizeTitle(line);
          if (normalizedLine === normalizeTitle(book.title)) return true;
          if (titleWords.size === 0) return false;
          const lineWords = normalizedLine.split(/\s+/);
          const matchingWords = [...titleWords].filter((word) =>
            lineWords.some(
              (candidate) =>
                candidate === word ||
                (word.length >= 4 && candidate.startsWith(word)) ||
                (candidate.length >= 4 && word.startsWith(candidate)),
            ),
          );
          return matchingWords.length / titleWords.size >= 0.5;
        });
        if (titleLine > 0)
          source = source.split(/\r?\n/).slice(titleLine).join("\n");
      }
    }
    const end = source.toLocaleLowerCase().indexOf("*** end of");
    if (end >= 0) source = source.slice(0, end);
    const paragraphs = source
      .split(/\r?\n\s*\r?\n/)
      .map((text) => text.replace(/\s+/g, " ").trim())
      .filter((text) => text.length > 0);
    const searchResults = query
      ? paragraphs
          .map((text, index) => ({ text, index }))
          .filter((item) =>
            item.text.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
          )
      : paragraphs.map((text, index) => ({ text, index }));
    return NextResponse.json(
      {
        book,
        paragraphs: searchResults.slice(offset, offset + limit),
        total: searchResults.length,
        offset,
        limit,
        query,
        has_more: offset + limit < searchResults.length,
        source_offsets:
          "Paragraph positions are ordinal offsets in this cleaned plain-text edition; page numbers are not available.",
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { error: "The source text for this book is unavailable." },
      { status: 503 },
    );
  }
}
