import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { corpusDataPath } from "../data-path";

type SourceBook = {
  id: string;
  title: string;
  year: number;
  split: string;
  tokens: number;
};
type Period = { period: string; tokens: number; books: number };
type FrequencyStatistics = {
  books_sampled: number;
  book_balanced_per_million: number | null;
  bootstrap_95_low: number | null;
  bootstrap_95_high: number | null;
  uncertainty_status: string;
};
type RawAnalysis = {
  counts: Record<string, { count: number; books_containing: number }>;
  passages: { book_id: string; title: string; year: number; text: string }[];
  frequency_statistics?: Record<string, FrequencyStatistics>;
};
type Starter = {
  dataset: { books: SourceBook[] } & Record<string, unknown>;
  periods: Period[];
  analyses: Record<string, RawAnalysis>;
  document_counts?: Record<string, number[]>;
};
let cachedStarter: Starter | undefined;
let cachedMtime = -1;

async function loadStarter(path: string): Promise<Starter> {
  const file = await stat(path);
  if (!cachedStarter || cachedMtime !== file.mtimeMs) {
    cachedStarter = JSON.parse(await readFile(path, "utf8")) as Starter;
    cachedMtime = file.mtimeMs;
  }
  return cachedStarter;
}

async function findPhrasePassages(phrase: string, books: SourceBook[]) {
  const escaped = phrase
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\s+/g, "\\s+");
  const matcher = new RegExp(
    `(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`,
    "iu",
  );
  const passages: {
    book_id: string;
    title: string;
    year: number;
    text: string;
  }[] = [];
  for (const book of books) {
    if (passages.length >= 4) break;
    try {
      let text = await readFile(
        corpusDataPath("raw", "pg19", book.split, `${book.id}.txt`),
        "utf8",
      );
      const lower = text.toLocaleLowerCase();
      const start = lower.indexOf("*** start of");
      if (start >= 0) {
        const newline = text.indexOf("\n", start);
        text = newline >= 0 ? text.slice(newline + 1) : text;
      }
      const end = text.toLocaleLowerCase().indexOf("*** end of");
      if (end >= 0) text = text.slice(0, end);
      const sentences = text
        .split(/\r?\n/)
        .flatMap((line) => line.match(/[^.!?]+(?:[.!?]+['"’”)]*|$)/g) ?? []);
      for (const sentence of sentences) {
        if (!matcher.test(sentence)) continue;
        const compact = sentence.replace(/\s+/g, " ").trim();
        const center = compact
          .toLocaleLowerCase()
          .indexOf(phrase.toLocaleLowerCase());
        const left = Math.max(0, center - 100);
        const right = Math.min(compact.length, left + 260);
        passages.push({
          book_id: book.id,
          title: book.title,
          year: book.year,
          text: `${left ? "…" : ""}${compact.slice(left, right)}${right < compact.length ? "…" : ""}`,
        });
        break;
      }
    } catch {
      /* An unavailable source file cannot provide evidence. */
    }
  }
  return passages;
}

function documentFrequencyStatistics(
  word: string,
  period: string,
  books: SourceBook[],
  documentCounts?: number[],
) {
  if (!documentCounts)
    return {
      uncertainty_status:
        "unavailable: document-level count artifact is missing",
    };
  const observations = books.flatMap((book, index) =>
    `${Math.floor(book.year / 100) * 100}s` === period && book.tokens > 0
      ? [{ count: documentCounts[index] ?? 0, tokens: book.tokens }]
      : [],
  );
  if (!observations.length)
    return { uncertainty_status: "unavailable: no sampled books in period" };
  const rates = observations.map(
    ({ count, tokens }) => (count / tokens) * 1_000_000,
  );
  const bookBalanced =
    rates.reduce((total, rate) => total + rate, 0) / rates.length;
  const stats = {
    books_sampled: observations.length,
    book_balanced_per_million: bookBalanced,
  };
  if (observations.length < 5)
    return {
      ...stats,
      uncertainty_status: `withheld: document bootstrap requires at least 5 books; n=${observations.length}`,
    };
  const seed = createHash("sha256")
    .update(`lexicon-atlas-document-bootstrap-v1:${period}:${word}`)
    .digest()
    .readUInt32BE(0);
  let state = seed || 0x6d2b79f5;
  const nextIndex = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state % observations.length;
  };
  const estimates: number[] = [];
  for (let replicate = 0; replicate < 2000; replicate += 1) {
    let count = 0,
      tokens = 0;
    for (let draw = 0; draw < observations.length; draw += 1) {
      const sampled = observations[nextIndex()];
      count += sampled.count;
      tokens += sampled.tokens;
    }
    if (tokens) estimates.push((count / tokens) * 1_000_000);
  }
  estimates.sort((a, b) => a - b);
  const percentile = (probability: number) => {
    const position = probability * (estimates.length - 1),
      lower = Math.floor(position),
      upper = Math.min(lower + 1, estimates.length - 1),
      weight = position - lower;
    return estimates[lower] * (1 - weight) + estimates[upper] * weight;
  };
  return {
    ...stats,
    bootstrap_95_low: percentile(0.025),
    bootstrap_95_high: percentile(0.975),
    uncertainty_status:
      "document bootstrap percentile interval (2,000 replicates; deterministic word-period seed)",
  };
}

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const requested = [
      ...new Set(
        [...params.getAll("word"), ...params.getAll("compare")]
          .map((value) => value.trim().toLocaleLowerCase())
          .filter(Boolean),
      ),
    ];
    if (requested.length > 5)
      return NextResponse.json(
        { error: "Compare up to five distinct words at a time." },
        { status: 400 },
      );
    if (requested.some((word) => word.length > 80))
      return NextResponse.json(
        { error: "Words and phrases must be 80 characters or fewer." },
        { status: 400 },
      );
    const upstream = process.env.LEXICON_API_URL?.replace(/\/$/, "");
    if (upstream) {
      const words = requested.length ? requested : ["love"];
      const [corpusResponse, suggestionsResponse, ...wordResponses] =
        await Promise.all([
          fetch(`${upstream}/api/v1/corpus`, { cache: "no-store" }),
          fetch(`${upstream}/api/v1/suggestions`, { cache: "no-store" }),
          ...words.map((word) =>
            fetch(`${upstream}/api/v1/words/${encodeURIComponent(word)}`, {
              cache: "no-store",
            }),
          ),
        ]);
      if (!corpusResponse.ok || !suggestionsResponse.ok)
        return NextResponse.json(
          { error: "The PG-19 Go API is unavailable." },
          { status: 503 },
        );
      const corpus = (await corpusResponse.json()) as {
        dataset: Record<string, unknown>;
        periods: unknown[];
      };
      const suggestionBody = (await suggestionsResponse.json()) as {
        suggestions: { word: string }[];
      };
      const analyses: Record<string, unknown> = {};
      for (let index = 0; index < words.length; index += 1) {
        if (!wordResponses[index].ok) {
          const missingWord = words[index];
          return NextResponse.json(
            {
              error: `“${missingWord}” has no indexed occurrence in this PG-19 starter sample.`,
            },
            { status: wordResponses[index].status },
          );
        }
        const body = (await wordResponses[index].json()) as {
          word: string;
          frequency: unknown[];
          passages: unknown[];
        };
        analyses[body.word] = {
          frequency: body.frequency,
          passages: body.passages,
        };
      }
      return NextResponse.json(
        {
          dataset: corpus.dataset,
          periods: corpus.periods,
          analyses,
          suggestions: suggestionBody.suggestions.map((item) => item.word),
        },
        { headers: { "cache-control": "no-store" } },
      );
    }
    const path = corpusDataPath("processed", "starter.json");
    const body = await loadStarter(path);
    const fallback = Object.keys(body.analyses).find(
      (word) => body.analyses[word].passages.length > 0,
    );
    const words = requested.length
      ? requested
      : "love" in body.analyses
        ? ["love"]
        : fallback
          ? [fallback]
          : [];
    const analyses = Object.fromEntries(
      await Promise.all(
        words
          .filter((word) => word in body.analyses)
          .map(async (word) => {
            const raw = body.analyses[word];
            const passages = word.includes(" ")
              ? await findPhrasePassages(word, body.dataset.books)
              : raw.passages;
            const frequency = body.periods.map(({ period, tokens }) => {
              const value = raw.counts[period];
              const count = value?.count ?? 0;
              const statistics = documentFrequencyStatistics(
                word,
                period,
                body.dataset.books,
                body.document_counts?.[word],
              );
              return {
                period,
                count,
                tokens,
                books_containing: value?.books_containing ?? 0,
                per_million: tokens ? (count / tokens) * 1_000_000 : null,
                ...statistics,
              };
            });
            return [word, { frequency, passages }];
          }),
      ),
    );
    const commonWords = new Set(
      "a an and are as at be been but by for from had has have he her hers him his i in is it its me my of on or our she that the their them there they this to was we were what when where which who will with you your".split(
        " ",
      ),
    );
    const suggestions = Object.entries(body.analyses)
      .filter(
        ([word, value]) =>
          !word.includes(" ") &&
          !commonWords.has(word) &&
          word.length > 3 &&
          value.passages.length > 0,
      )
      .sort(
        (a, b) =>
          Object.values(b[1].counts).reduce(
            (sum, point) => sum + point.count,
            0,
          ) -
          Object.values(a[1].counts).reduce(
            (sum, point) => sum + point.count,
            0,
          ),
      )
      .slice(0, 6)
      .map(([word]) => word);
    const payload = {
      dataset: body.dataset,
      periods: body.periods,
      analyses,
      suggestions,
    };
    return new NextResponse(JSON.stringify(payload), {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  } catch {
    return NextResponse.json(
      {
        error:
          "PG-19 starter data is not built yet. Run `python3 scripts/build_starter.py` from the repository root.",
      },
      { status: 503 },
    );
  }
}
