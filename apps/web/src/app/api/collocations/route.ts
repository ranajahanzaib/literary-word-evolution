import { NextResponse } from "next/server";
import { createAtlasClient } from "@lexicon/api-client";
import { readFile } from "node:fs/promises";
import { corpusDataPath } from "../data-path";

type SourceBook = { id: string; title: string; year: number; split: string };
type Period = { period: string; tokens: number; books: number };
type Starter = {
  dataset: { books: SourceBook[] } & Record<string, unknown>;
  periods: Period[];
  analyses: Record<string, unknown>;
};
type Evidence = { book_id: string; title: string; year: number; text: string };
type Collocation = {
  word: string;
  cooccurrence_sentences: number;
  word_sentences: number;
  context_word_sentences: number;
  pmi: number;
  positive_pmi: number;
  normalized_pmi: number;
  books_containing: number;
  evidence: Evidence[];
};
const stopwords = new Set(
  "a an and are as at be been but by for from had has have he her hers him his i in is it its me my of on or our she that the their them there they this to was we were what when where which who will with you your shall would could should s t d ll ve re m".split(
    " ",
  ),
);
const tokenPattern = /[\p{L}]+(?:['’][\p{L}]+)*(?:-[\p{L}]+)*/gu;
const sentencePattern = /[^.!?]+(?:[.!?]+['"’”)]*|$)/g;
const placeholderPattern =
  /<[^>]*(?:offensive|discriminatory|censored|placeholder)[^>]*>/gi;

function splitSentences(raw: string) {
  let text = raw;
  const lower = text.toLocaleLowerCase();
  const start = lower.indexOf("*** start of");
  if (start >= 0) {
    const newline = text.indexOf("\n", start);
    text = newline >= 0 ? text.slice(newline + 1) : "";
  }
  const end = text.toLocaleLowerCase().indexOf("*** end of");
  if (end >= 0) text = text.slice(0, end);
  text = text.replace(placeholderPattern, " ");
  return text
    .split(/\r?\n/)
    .flatMap((line) =>
      [...line.matchAll(sentencePattern)]
        .map((match) => match[0].trim())
        .filter(Boolean),
    );
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const word = params.get("word")?.trim().toLocaleLowerCase() ?? "";
  if (!word || word.includes(" "))
    return NextResponse.json(
      { error: "A single-word target is required." },
      { status: 400 },
    );
  const order = params.get("sort") ?? "npmi";
  if (order !== "npmi" && order !== "frequency")
    return NextResponse.json(
      { error: "Sort must be npmi or frequency." },
      { status: 400 },
    );
  const windowTokens = Number(params.get("window") ?? "4");
  const limit = Number(params.get("limit") ?? "12");
  if (
    !Number.isInteger(windowTokens) ||
    windowTokens < 1 ||
    windowTokens > 20 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50
  ) {
    return NextResponse.json(
      { error: "Window must be 1–20 tokens and limit must be 1–50." },
      { status: 400 },
    );
  }
  try {
    const upstream = process.env.LEXICON_API_URL?.replace(/\/$/, "");
    if (upstream) {
      const client = createAtlasClient(upstream);
      const { data, error, response } = await client.GET("/api/v1/words/{word}/collocations", {
        params: {
          path: { word },
          query: { window: windowTokens, limit, sort: order, ...(params.get("period") ? { period: params.get("period")! } : {}) },
        },
        cache: "no-store",
        signal: request.signal,
      });
      return NextResponse.json(data ?? error, {
        status: response.status,
        headers: { "cache-control": "no-store" },
      });
    }
    const artifact = corpusDataPath("processed", "starter.json");
    const starter = JSON.parse(await readFile(artifact, "utf8")) as Starter;
    if (!starter.analyses[word])
      return NextResponse.json(
        {
          error: `“${word}” has no indexed occurrence in this PG-19 starter sample.`,
        },
        { status: 404 },
      );
    const wantedPeriod = params.get("period");
    const results = [];
    for (const period of starter.periods) {
      if (wantedPeriod && wantedPeriod !== period.period) continue;
      const byContext = new Map<
        string,
        {
          pairs: number;
          contextSentences: number;
          books: Set<string>;
          evidence: Evidence[];
        }
      >();
      let sentenceCount = 0,
        wordSentences = 0;
      for (const book of starter.dataset.books.filter(
        (item) => `${Math.floor(item.year / 100) * 100}s` === period.period,
      )) {
        if (request.signal.aborted) return new Response(null, { status: 499 });
        const sourcePath = corpusDataPath(
          "raw",
          "pg19",
          book.split,
          `${book.id}.txt`,
        );
        const source = await readFile(sourcePath, "utf8");
        for (const sentence of splitSentences(source)) {
          const tokens = [...sentence.matchAll(tokenPattern)].map((match) =>
            match[0].toLocaleLowerCase(),
          );
          const positions = tokens.flatMap((token, index) =>
            token === word ? [index] : [],
          );
          const unique = new Set(tokens);
          sentenceCount += 1;
          for (const context of unique) {
            if (
              context.length < 2 ||
              stopwords.has(context) ||
              context === word
            )
              continue;
            const entry = byContext.get(context) ?? {
              pairs: 0,
              contextSentences: 0,
              books: new Set<string>(),
              evidence: [],
            };
            entry.contextSentences += 1;
            byContext.set(context, entry);
          }
          if (!positions.length) continue;
          wordSentences += 1;
          const nearby = new Set<string>();
          for (const position of positions)
            for (
              let index = Math.max(0, position - windowTokens);
              index < Math.min(tokens.length, position + windowTokens + 1);
              index += 1
            ) {
              const context = tokens[index];
              if (
                index !== position &&
                context.length >= 2 &&
                context !== word &&
                !stopwords.has(context)
              )
                nearby.add(context);
            }
          for (const context of nearby) {
            const entry = byContext.get(context) ?? {
              pairs: 0,
              contextSentences: 0,
              books: new Set<string>(),
              evidence: [],
            };
            entry.pairs += 1;
            entry.books.add(book.id);
            if (entry.evidence.length < 2)
              entry.evidence.push({
                book_id: book.id,
                title: book.title,
                year: book.year,
                text: sentence.replace(/\s+/g, " ").slice(0, 320),
              });
            byContext.set(context, entry);
          }
        }
      }
      const collocations: Collocation[] = [...byContext.entries()]
        .flatMap(([context, entry]) => {
          if (
            entry.pairs < 2 ||
            !entry.contextSentences ||
            !wordSentences ||
            !sentenceCount
          )
            return [];
          const pmi = Math.log2(
            (entry.pairs * sentenceCount) /
              (wordSentences * entry.contextSentences),
          );
          const probability = entry.pairs / sentenceCount;
          const npmi =
            probability >= 1
              ? 1
              : probability > 0
                ? pmi / -Math.log2(probability)
                : 0;
          return [
            {
              word: context,
              cooccurrence_sentences: entry.pairs,
              word_sentences: wordSentences,
              context_word_sentences: entry.contextSentences,
              pmi,
              positive_pmi: Math.max(0, pmi),
              normalized_pmi: npmi,
              books_containing: entry.books.size,
              evidence: entry.evidence,
            },
          ];
        })
        .sort(
          (a, b) =>
            (order === "npmi" ? b.normalized_pmi - a.normalized_pmi : 0) ||
            b.cooccurrence_sentences - a.cooccurrence_sentences ||
            a.word.localeCompare(b.word),
        )
        .slice(0, limit);
      results.push({
        period: period.period,
        window_tokens: windowTokens,
        sentence_count: sentenceCount,
        word_sentences: wordSentences,
        collocations,
      });
    }
    if (wantedPeriod && !results.length)
      return NextResponse.json(
        { error: "Period is not present in this starter profile." },
        { status: 400 },
      );
    return NextResponse.json(
      {
        word,
        metric:
          "sentence-window PMI; normalized PMI uses sentences as the sample space",
        minimum_cooccurrence_sentences: 2,
        periods: results,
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
