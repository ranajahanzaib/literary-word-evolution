import { NextResponse } from "next/server";
import { readFile, stat } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { corpusDataPath } from "../data-path";

type Book = { id: string; title: string; year: number; split: string };
type Starter = {
  dataset: {
    books: Book[];
    name?: string;
    profile?: string;
    source?: string;
    generated_at?: string;
    dataset_fingerprint?: string;
    sample_rule?: string;
    date_note?: string;
  };
  periods: { period: string }[];
};
type Passage = {
  passage_id: string;
  book_id: string;
  title: string;
  year: number;
  text: string;
  context_left?: string;
  match_text?: string;
  context_right?: string;
  original_start_byte: number;
  original_end_byte: number;
};
type ConcordanceIndex = {
  schema_version: number;
  dataset_fingerprint: string;
  passages: Passage[];
  tokens: Record<string, number[]>;
};
let cached: Starter | undefined;
let cachedMtime = -1;
let cachedIndex: ConcordanceIndex | undefined;
let cachedIndexMtime = -1;

function kwic(
  sentence: string,
  matcher: RegExp,
  contextWidth: number,
): {
  text: string;
  context_left: string;
  match_text: string;
  context_right: string;
} {
  const compact = sentence.replace(/\s+/g, " ");
  const match = matcher.exec(compact);
  if (!match || match.index === undefined)
    return {
      text: compact,
      context_left: "",
      match_text: compact,
      context_right: "",
    };
  const start = Math.max(0, match.index - contextWidth);
  const end = Math.min(
    compact.length,
    match.index + match[0].length + contextWidth,
  );
  const context_left =
    (start ? "…" : "") + compact.slice(start, match.index).trim();
  const match_text = match[0];
  const context_right =
    compact.slice(match.index + match[0].length, end).trim() +
    (end < compact.length ? "…" : "");
  return {
    text: [context_left, match_text, context_right].filter(Boolean).join(" "),
    context_left,
    match_text,
    context_right,
  };
}

function parseYear(params: URLSearchParams, key: string): number | undefined {
  const value = params.get(key);
  return value === null || value === "" ? undefined : Number(value);
}

function candidateIndexes(
  index: { passages: Passage[]; tokens: Record<string, number[]> },
  query: string,
  mode: string,
): number[] {
  const terms =
    query
      .match(/[\p{L}]+(?:['’][\p{L}]+)*(?:-[\p{L}]+)*/gu)
      ?.map((term) => term.toLowerCase()) ?? [];
  if (!terms.length) return [];
  if (mode === "prefix") {
    const found = new Set<number>();
    for (const [token, indexes] of Object.entries(index.tokens))
      if (token.startsWith(terms[0]))
        for (const value of indexes) found.add(value);
    return [...found].sort((a, b) => a - b);
  }
  const candidates = new Set(index.tokens[terms[0]] ?? []);
  for (const term of terms.slice(1)) {
    const next = new Set(index.tokens[term] ?? []);
    for (const value of candidates)
      if (!next.has(value)) candidates.delete(value);
  }
  return [...candidates].sort((a, b) => a - b);
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const query = params.get("q")?.trim() ?? "";
  if (!query || query.length > 80)
    return NextResponse.json(
      { error: "Search for a word or phrase up to 80 characters." },
      { status: 400 },
    );
  const mode = params.get("mode") ?? (/\s/.test(query) ? "phrase" : "word");
  if (!["word", "phrase", "prefix"].includes(mode))
    return NextResponse.json(
      { error: "Mode must be word, phrase, or prefix." },
      { status: 400 },
    );
  if (mode !== "phrase" && /\s/.test(query))
    return NextResponse.json(
      {
        error:
          "Word and prefix modes accept one token; use phrase mode for multiple words.",
      },
      { status: 400 },
    );
  const caseValue = params.get("case_sensitive") ?? "false";
  if (caseValue !== "true" && caseValue !== "false")
    return NextResponse.json(
      { error: "Case sensitivity must be true or false." },
      { status: 400 },
    );
  const caseSensitive = caseValue === "true";
  const contextWidth = Number(params.get("context") ?? "80");
  if (
    !Number.isInteger(contextWidth) ||
    contextWidth < 20 ||
    contextWidth > 160
  )
    return NextResponse.json(
      { error: "Context must be 20–160 characters." },
      { status: 400 },
    );
  const limit = Number(params.get("limit") ?? "50");
  const offset = Number(params.get("offset") ?? "0");
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    offset > 10000
  ) {
    return NextResponse.json(
      { error: "Limit must be 1–100 and offset must be 0–10000." },
      { status: 400 },
    );
  }
  try {
    const profile = params.get("profile") ?? "starter";
    if (profile !== "starter" && profile !== "full-corpus")
      return NextResponse.json(
        { error: "Profile must be starter or full-corpus." },
        { status: 400 },
      );
    const upstream = process.env.LEXICON_API_URL?.replace(/\/$/, "");
    if (upstream) {
      const url = new URL(upstream + "/api/v1/concordance");
      for (const key of [
        "q",
        "mode",
        "case_sensitive",
        "context",
        "profile",
        "period",
        "year_from",
        "year_to",
        "book_id",
        "limit",
        "offset",
      ])
        if (params.has(key)) url.searchParams.set(key, params.get(key)!);
      if (!params.has("mode")) url.searchParams.set("mode", mode);
      if (!params.has("case_sensitive"))
        url.searchParams.set("case_sensitive", "false");
      const response = await fetch(url, {
        cache: "no-store",
        signal: request.signal,
      });
      return new NextResponse(await response.text(), {
        status: response.status,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
        },
      });
    }
    if (profile === "full-corpus")
      return NextResponse.json(
        {
          error:
            "Full-corpus concordance requires the Go API. Start it with make dev-api and set LEXICON_API_URL.",
        },
        { status: 503 },
      );
    const path = corpusDataPath("processed", "starter.json");
    const info = await stat(path);
    if (!cached || info.mtimeMs !== cachedMtime) {
      cached = JSON.parse(await readFile(path, "utf8")) as Starter;
      cachedMtime = info.mtimeMs;
    }
    const starter = cached;
    const period = params.get("period") ?? "";
    if (period && !starter.periods.some((item) => item.period === period))
      return NextResponse.json(
        { error: "Period is not present in this starter profile." },
        { status: 400 },
      );
    const yearFrom = parseYear(params, "year_from"),
      yearTo = parseYear(params, "year_to");
    if (
      (yearFrom !== undefined &&
        (!Number.isInteger(yearFrom) || yearFrom < 1000 || yearFrom > 3000)) ||
      (yearTo !== undefined &&
        (!Number.isInteger(yearTo) || yearTo < 1000 || yearTo > 3000)) ||
      (yearFrom !== undefined && yearTo !== undefined && yearFrom > yearTo)
    ) {
      return NextResponse.json(
        {
          error:
            "Publication years must be ordered integers from 1000 to 3000.",
        },
        { status: 400 },
      );
    }
    const bookId = params.get("book_id") ?? "";
    if (bookId && !starter.dataset.books.some((book) => book.id === bookId))
      return NextResponse.json(
        { error: "Book ID is not present in this starter profile." },
        { status: 400 },
      );
    const indexPath = corpusDataPath("indexes", "concordance.json.gz");
    const indexInfo = await stat(indexPath);
    if (!cachedIndex || indexInfo.mtimeMs !== cachedIndexMtime) {
      cachedIndex = JSON.parse(
        gunzipSync(await readFile(indexPath)).toString("utf8"),
      ) as ConcordanceIndex;
      cachedIndexMtime = indexInfo.mtimeMs;
    }
    const index = cachedIndex;
    if (
      index.schema_version !== 1 ||
      index.dataset_fingerprint !== starter.dataset.dataset_fingerprint ||
      !index.passages?.length ||
      !index.tokens
    )
      return NextResponse.json(
        {
          error:
            "Concordance index is unavailable or does not match the starter profile. Rebuild the PG-19 starter profile.",
        },
        { status: 503 },
      );
    const escaped = query
      .trim()
      .split(/\s+/)
      .map((part) => part.replace(/[.*+?^$()|[\]\\]/g, "\\$&"))
      .join("\\s+");
    const prefix = mode === "prefix" ? "[\\p{L}\\p{N}_'’\\-]*" : "";
    const matcher = new RegExp(
      "(?<![\\p{L}\\p{N}_'’\\-])" +
        escaped +
        prefix +
        "(?![\\p{L}\\p{N}_'’\\-])",
      caseSensitive ? "u" : "iu",
    );
    const results: Passage[] = [];
    let matched = 0;
    let hasMore = false;
    const books = new Map(starter.dataset.books.map((book) => [book.id, book]));
    for (const candidate of candidateIndexes(index, query, mode)) {
      if (request.signal.aborted) return new Response(null, { status: 499 });
      const passage = index.passages[candidate];
      const book = books.get(passage.book_id);
      if (
        !book ||
        (bookId && passage.book_id !== bookId) ||
        (yearFrom !== undefined && book.year < yearFrom) ||
        (yearTo !== undefined && book.year > yearTo) ||
        (period && Math.floor(book.year / 100) * 100 + "s" !== period)
      )
        continue;
      if (!matcher.test(passage.text)) continue;
      if (matched >= offset) {
        results.push({
          ...passage,
          title: book.title,
          year: book.year,
          ...kwic(passage.text, matcher, contextWidth),
        });
        if (results.length > limit) {
          hasMore = true;
          break;
        }
      }
      matched += 1;
    }
    if (hasMore) results.pop();
    return NextResponse.json(
      {
        query,
        mode,
        case_sensitive: caseSensitive,
        context: contextWidth,
        period,
        year_from: yearFrom ?? null,
        year_to: yearTo ?? null,
        book_id: bookId,
        limit,
        offset,
        results,
        has_more: hasMore,
        source: "PG-19 starter concordance index",
        dataset: {
          name: starter.dataset.name,
          profile: starter.dataset.profile,
          source: starter.dataset.source,
          generated_at: starter.dataset.generated_at,
          dataset_fingerprint: starter.dataset.dataset_fingerprint,
          sample_rule: starter.dataset.sample_rule,
          date_note: starter.dataset.date_note,
        },
      },
      { headers: { "cache-control": "no-store" } },
    );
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
