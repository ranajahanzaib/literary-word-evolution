import { NextResponse } from "next/server";
import { readFile, stat } from "node:fs/promises";
import { authorPrevalenceForTerm, periodForYear } from "../author-analysis";
import { corpusDataPath } from "../data-path";
import type { StarterData } from "../starter-data";

type BookCount = { count: number; books_containing: number };
type Starter = Omit<StarterData, "analyses"> & {
  analyses: Record<string, { counts: Record<string, BookCount> }>;
};
type View =
  | "increasing"
  | "decreasing"
  | "frequent"
  | "rare"
  | "newly-observed"
  | "period-distinctive";
let cached: Starter | undefined;
let cachedMtime = -1;
const stopwords = new Set(
  "a an and are as at be been but by for from had has have he her hers him his i in is it its me my of on or our she that the their them there they this to was we were what when where which who will with you your shall would could should".split(
    " ",
  ),
);
const views = new Set<View>([
  "increasing",
  "decreasing",
  "frequent",
  "rare",
  "newly-observed",
  "period-distinctive",
]);

function integer(
  params: URLSearchParams,
  key: string,
  fallback: number,
  min: number,
  max: number,
) {
  const value = Number(params.get(key) ?? fallback);
  return Number.isInteger(value) && value >= min && value <= max ? value : null;
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const view = (params.get("view") ??
    (params.get("direction") === "decreasing"
      ? "decreasing"
      : "increasing")) as View;
  const limit = integer(params, "limit", 30, 1, 100);
  const minFrequency = integer(params, "min_frequency", 5, 1, 1_000_000_000);
  const minPrevalence = integer(params, "min_prevalence", 1, 1, 500);
  const minPeriods = integer(params, "min_periods", 1, 1, 100);
  const minLength = integer(params, "min_length", 3, 1, 80);
  const includeStopwords = params.get("include_stopwords") === "true";
  if (!views.has(view))
    return NextResponse.json(
      { error: "view is not supported" },
      { status: 400 },
    );
  if (
    [limit, minFrequency, minPrevalence, minPeriods, minLength].some(
      (value) => value === null,
    )
  )
    return NextResponse.json(
      {
        error:
          "limit and vocabulary filters must be within their supported integer ranges",
      },
      { status: 400 },
    );
  try {
    const upstream = process.env.LEXICON_API_URL?.replace(/\/$/, "");
    if (upstream) {
      const url = new URL(`${upstream}/api/v1/vocabulary`);
      params.forEach((value, key) => url.searchParams.set(key, value));
      url.searchParams.set("view", view);
      url.searchParams.set("limit", String(limit));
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
    const path = corpusDataPath("processed", "starter.json");
    const info = await stat(path);
    if (!cached || cachedMtime !== info.mtimeMs) {
      cached = JSON.parse(await readFile(path, "utf8")) as Starter;
      cachedMtime = info.mtimeMs;
    }
    const starter = cached;
    const documentVectors = Object.values(starter.document_counts ?? {});
    if (
      !starter.dataset.books?.length ||
      !documentVectors.length ||
      documentVectors.some(
        (counts) => counts.length !== starter.dataset.books.length,
      )
    ) {
      return NextResponse.json(
        {
          error:
            "Per-book vocabulary counts are unavailable or inconsistent in this corpus profile.",
        },
        { status: 422 },
      );
    }
    const from = params.get("from") ?? starter.periods[0]?.period;
    const to = params.get("to") ?? starter.periods.at(-1)?.period;
    const startIndex = starter.periods.findIndex(
      (period) => period.period === from,
    );
    const endIndex = starter.periods.findIndex(
      (period) => period.period === to,
    );
    if (startIndex < 0 || endIndex < startIndex)
      return NextResponse.json(
        {
          error:
            "from and to must select an ordered range of available periods",
        },
        { status: 400 },
      );
    const selectedPeriods = starter.periods.slice(startIndex, endIndex + 1);
    if (view === "period-distinctive" && selectedPeriods.length < 2)
      return NextResponse.json(
        {
          error:
            "Period-distinctive ranking requires at least two selected periods.",
        },
        { status: 422 },
      );
    const selectedPeriodIndexes = new Set(
      selectedPeriods.map((period) => period.period),
    );
    const frequencyWidth = starter.dataset.frequency_period_width_years ?? 100;
    const bookIndexes = starter.dataset.books.flatMap((book, index) => {
      const bookPeriod = periodForYear(book.year, frequencyWidth);
      return selectedPeriodIndexes.has(bookPeriod) ? [index] : [];
    });
    const candidates = Object.entries(starter.analyses).flatMap(
      ([word, analysis]) => {
        if (
          word.includes(" ") ||
          word.length < minLength! ||
          (!includeStopwords && stopwords.has(word))
        )
          return [];
        const frequency = selectedPeriods.map((period) => {
          const observation = analysis.counts[period.period];
          const count = observation?.count ?? 0;
          return {
            period: period.period,
            count,
            books_containing: observation?.books_containing ?? 0,
            tokens: period.tokens,
            per_million: period.tokens
              ? (count / period.tokens) * 1_000_000
              : null,
          };
        });
        const documentCounts = starter.document_counts[word] ?? [];
        const documentPrevalence = bookIndexes.reduce(
          (sum, index) => sum + Number((documentCounts[index] ?? 0) > 0),
          0,
        );
        const totalCount = frequency.reduce((sum, item) => sum + item.count, 0);
        const supported = frequency.filter((item) => item.count > 0);
        if (
          totalCount < minFrequency! ||
          documentPrevalence < minPrevalence! ||
          supported.length < minPeriods!
        )
          return [];
        const first = supported[0],
          last = supported.at(-1)!;
        const firstRate = first.per_million ?? 0;
        const lastRate = last.per_million ?? 0;
        const deltaPerMillion = lastRate - firstRate;
        const rates = frequency.map((item) => item.per_million ?? 0);
        const peak = Math.max(...rates);
        const peakIndex = rates.indexOf(peak);
        const otherMean =
          rates.length > 1
            ? (rates.reduce((sum, value) => sum + value, 0) - peak) /
              (rates.length - 1)
            : 0;
        const distinctiveness = peak / Math.max(0.5, otherMean);
        return [
          {
            word,
            frequency,
            total_count: totalCount,
            document_prevalence: documentPrevalence,
            supported_periods: supported.length,
            first_period: first.period,
            last_period: last.period,
            peak_period: frequency[peakIndex]?.period ?? first.period,
            first_per_million: firstRate,
            last_per_million: lastRate,
            delta_per_million: deltaPerMillion,
            distinctiveness,
          },
        ];
      },
    );
    candidates.sort((a, b) => {
      switch (view) {
        case "increasing":
          return b.delta_per_million - a.delta_per_million;
        case "decreasing":
          return a.delta_per_million - b.delta_per_million;
        case "frequent":
          return b.total_count - a.total_count;
        case "rare":
          return a.total_count - b.total_count;
        case "newly-observed":
          return (
            starter.periods.findIndex(
              (period) => period.period === b.first_period,
            ) -
              starter.periods.findIndex(
                (period) => period.period === a.first_period,
              ) || b.total_count - a.total_count
          );
        case "period-distinctive":
          return b.distinctiveness - a.distinctiveness;
      }
    });
    return NextResponse.json(
      {
        dataset: starter.dataset,
        periods: selectedPeriods,
        available_periods: starter.periods,
        view,
        comparison:
          view === "period-distinctive"
            ? "peak period rate divided by mean rate in the other selected periods; 0.5 per-million pseudocount floor"
            : "frequency values are occurrences per million eligible period tokens",
        selection:
          "single-token vocabulary from the sampled corpus; first/last observed periods refer only to this corpus sample",
        filters: {
          from,
          to,
          min_frequency: minFrequency,
          min_prevalence: minPrevalence,
          min_periods: minPeriods,
          min_length: minLength,
          include_stopwords: includeStopwords,
          available_book_filters: false,
          available_author_filters: false,
        },
        results: candidates.slice(0, limit!).map((candidate) => ({
          ...candidate,
          author_prevalence: authorPrevalenceForTerm(
            starter,
            candidate.word,
            selectedPeriods.map((period) => period.period),
          ),
        })),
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
