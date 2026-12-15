import { NextResponse } from "next/server";
import { authorPrevalenceForTerm, periodForYear } from "../author-analysis";
import { loadStarter } from "../starter-data";
import {
  contextExamples, contextMeasures, dominantBookshelf, loadVocabularyContexts, spellingPairs, variantAuthorPrevalence,
} from "../vocabulary-research";

type View = "increasing" | "decreasing" | "frequent" | "rare" | "newly-observed" |
  "period-distinctive" | "contextual-displacement" | "stable-contexts" |
  "author-distinctive" | "spelling-variants";
const views = new Set<View>([
  "increasing", "decreasing", "frequent", "rare", "newly-observed", "period-distinctive",
  "contextual-displacement", "stable-contexts", "author-distinctive", "spelling-variants",
]);
const stopwords = new Set(
  "a an and are as at be been but by for from had has have he her hers him his i in is it its me my of on or our she that the their them there they this to was we were what when where which who will with you your shall would could should".split(" "),
);
function integer(params: URLSearchParams, key: string, fallback: number, min: number, max: number) {
  const value = Number(params.get(key) ?? fallback);
  return Number.isInteger(value) && value >= min && value <= max ? value : null;
}
function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const view = (params.get("view") ?? (params.get("direction") === "decreasing" ? "decreasing" : "increasing")) as View;
  const limit = integer(params, "limit", 30, 1, 100);
  const minFrequency = integer(params, "min_frequency", 5, 1, 1_000_000_000);
  const minPrevalence = integer(params, "min_prevalence", 1, 1, 500);
  const minPeriods = integer(params, "min_periods", 1, 1, 100);
  const minLength = integer(params, "min_length", 3, 1, 80);
  const includeStopwords = params.get("include_stopwords") === "true";
  if (!views.has(view)) return reply({ error: "view is not supported" }, 400);
  if ([limit, minFrequency, minPrevalence, minPeriods, minLength].some((value) => value === null))
    return reply({ error: "Vocabulary filters must be within their supported integer ranges." }, 400);
  try {
    const upstream = process.env.LEXICON_API_URL?.replace(/\/$/, "");
    const extended = ["contextual-displacement", "stable-contexts", "author-distinctive", "spelling-variants"].includes(view);
    if (upstream && !extended && params.get("charts") !== "true") {
      const url = new URL(`${upstream}/api/v1/vocabulary`);
      params.forEach((value, key) => url.searchParams.set(key, value));
      url.searchParams.set("view", view);
      const response = await fetch(url, { cache: "no-store", signal: request.signal });
      return new NextResponse(await response.text(), {
        status: response.status, headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    }
    const starter = await loadStarter();
    const from = params.get("from") ?? starter.periods[0]?.period;
    const to = params.get("to") ?? starter.periods.at(-1)?.period;
    const start = starter.periods.findIndex((item) => item.period === from);
    const end = starter.periods.findIndex((item) => item.period === to);
    if (start < 0 || end < start) return reply({ error: "Select an ordered range of available periods." }, 400);
    const periods = starter.periods.slice(start, end + 1);
    if (["period-distinctive", "contextual-displacement", "stable-contexts"].includes(view) && periods.length < 2)
      return reply({ error: "This view requires at least two selected periods." }, 422);
    if (!starter.dataset.books.length || !Object.keys(starter.document_counts ?? {}).length)
      return reply({ error: "Per-book vocabulary counts are unavailable." }, 422);
    const width = starter.dataset.frequency_period_width_years ?? 100;
    const periodIndexes = periods.map(({ period }) => starter.dataset.books.flatMap((book, index) =>
      periodForYear(book.year, width) === period ? [index] : []));
    const allIndexes = periodIndexes.flat();
    const authors = new Map<string, { id: string; name: string; indexes: number[] }>();
    if (starter.dataset.bibliographic_metadata_sha256) {
      for (const index of allIndexes) for (const entry of starter.dataset.books[index].authors ?? []) {
        if (entry.role !== "author") continue;
        const author = authors.get(entry.id) ?? { id: entry.id, name: entry.name, indexes: [] };
        if (!author.indexes.includes(index)) author.indexes.push(index);
        authors.set(entry.id, author);
      }
    }
    const availableAuthors = [...authors.values()].sort((a, b) => a.name.localeCompare(b.name));
    const author = view === "author-distinctive"
      ? (params.get("author") ? authors.get(params.get("author")!) : availableAuthors[0]) : undefined;
    if (view === "author-distinctive" && !author)
      return reply({ error: "Select a catalog author represented in the selected periods." }, 422);
    const own = new Set(author?.indexes ?? []);
    const scopeIndexes = author ? periodIndexes.map((indexes) => indexes.filter((index) => own.has(index))) : periodIndexes;
    const indexes = scopeIndexes.flat();
    const scopedPeriods = periods.map((period, index) => ({
      period: period.period, books: scopeIndexes[index].length,
      tokens: scopeIndexes[index].reduce((sum, i) => sum + starter.dataset.books[i].tokens, 0),
    }));
    const ownTokens = indexes.reduce((sum, index) => sum + starter.dataset.books[index].tokens, 0);
    const otherIndexes = author ? allIndexes.filter((index) => !own.has(index)) : [];
    const otherTokens = otherIndexes.reduce((sum, index) => sum + starter.dataset.books[index].tokens, 0);
    if (author && !otherTokens) return reply({ error: "No comparison books remain for this author and period range." }, 422);
    const contexts = await loadVocabularyContexts(starter.dataset.dataset_fingerprint);
    if (["contextual-displacement", "stable-contexts"].includes(view) && !contexts)
      return reply({ error: "A matching distributional context artifact is unavailable." }, 503);
    const selectedPeriods = periods.map((period) => period.period);
    const candidates = [];
    const wordSets: [string, string?][] = view === "spelling-variants"
      ? spellingPairs.filter(([a, b]) => Object.hasOwn(starter.document_counts, a) && Object.hasOwn(starter.document_counts, b))
      : Object.keys(starter.document_counts).map((word) => [word]);
    const survival = Array.from({ length: periods.length }, () => ({ eligible: 0, sustained: 0 }));
    for (const [word, variant] of wordSets) {
      if (word.includes(" ") || word.length < minLength! || (!includeStopwords && stopwords.has(word))) continue;
      const words = variant ? [word, variant] : [word];
      const vectors = words.map((term) => starter.document_counts[term]);
      if (vectors.some((vector) => vector.length !== starter.dataset.books.length)) continue;
      const countAt = (index: number) => vectors.reduce((sum, vector) => sum + vector[index], 0);
      const frequency = scopedPeriods.map((period, index) => {
        const count = scopeIndexes[index].reduce((sum, i) => sum + countAt(i), 0);
        return { period: period.period, count, tokens: period.tokens,
          books_containing: scopeIndexes[index].filter((i) => countAt(i) > 0).length,
          per_million: period.tokens ? count * 1_000_000 / period.tokens : null };
      });
      const totalCount = frequency.reduce((sum, item) => sum + item.count, 0);
      const prevalence = frequency.reduce((sum, item) => sum + item.books_containing, 0);
      const supported = frequency.filter((item) => item.count > 0);
      if (totalCount < minFrequency! || prevalence < minPrevalence! || supported.length < minPeriods!) continue;
      const measures = ["contextual-displacement", "stable-contexts"].includes(view)
        ? contextMeasures(contexts, word, selectedPeriods) : null;
      if (["contextual-displacement", "stable-contexts"].includes(view) && !measures) continue;
      let authorScore: number | null = null;
      if (author) {
        if (totalCount < 5) continue;
        const otherCount = otherIndexes.reduce((sum, index) => sum + countAt(index), 0);
        const alpha = 1000 * (totalCount + otherCount) / (ownTokens + otherTokens);
        const delta = Math.log((totalCount + alpha) / (ownTokens - totalCount + 1000 - alpha)) -
          Math.log((otherCount + alpha) / (otherTokens - otherCount + 1000 - alpha));
        authorScore = delta / Math.sqrt(1 / (totalCount + alpha) + 1 / (otherCount + alpha));
      }
      const first = supported[0], last = supported.at(-1)!;
      const rates = frequency.map((item) => item.per_million ?? 0);
      const peak = Math.max(...rates);
      const distinctiveness = peak / Math.max(0.5, rates.length > 1
        ? (rates.reduce((sum, rate) => sum + rate, 0) - peak) / (rates.length - 1) : 0);
      const firstIndex = frequency.findIndex((item) => item.count > 0);
      let continuous = true;
      for (let lag = 0; firstIndex + lag < frequency.length; lag++) {
        survival[lag].eligible++;
        continuous = continuous && frequency[firstIndex + lag].count > 0;
        if (continuous) survival[lag].sustained++;
      }
      candidates.push({
        word, frequency, total_count: totalCount, document_prevalence: prevalence,
        supported_periods: supported.length, first_period: first.period, last_period: last.period,
        peak_period: frequency[rates.indexOf(peak)].period,
        first_per_million: first.per_million ?? 0, last_per_million: last.per_million ?? 0,
        delta_per_million: (last.per_million ?? 0) - (first.per_million ?? 0),
        distinctiveness, context: measures, author_score: authorScore,
        variants: variant ? words.map((term) => ({
          word: term, total_count: indexes.reduce((sum, index) => sum + starter.document_counts[term][index], 0),
          counts: scopeIndexes.map((group) => group.reduce((sum, index) => sum + starter.document_counts[term][index], 0)),
        })) : null,
      });
    }
    candidates.sort((a, b) => {
      let difference = 0;
      switch (view) {
        case "increasing": difference = b.delta_per_million - a.delta_per_million; break;
        case "decreasing": difference = a.delta_per_million - b.delta_per_million; break;
        case "frequent": case "spelling-variants": difference = b.total_count - a.total_count; break;
        case "rare": difference = a.total_count - b.total_count; break;
        case "newly-observed": difference = selectedPeriods.indexOf(b.first_period) - selectedPeriods.indexOf(a.first_period); break;
        case "period-distinctive": difference = b.distinctiveness - a.distinctiveness; break;
        case "contextual-displacement": difference = (b.context?.displacement ?? 0) - (a.context?.displacement ?? 0); break;
        case "stable-contexts": difference = (b.context?.stability ?? 0) - (a.context?.stability ?? 0); break;
        case "author-distinctive": difference = (b.author_score ?? 0) - (a.author_score ?? 0); break;
      }
      return difference || b.total_count - a.total_count || a.word.localeCompare(b.word);
    });
    // Context distributions describe the whole corpus, including in author and variant views.
    const corpusTokens = allIndexes.reduce((sum, index) => sum + starter.dataset.books[index].tokens, 0);
    const scatter = Object.keys(contexts?.words ?? {}).flatMap((word) => {
      const vector = Object.hasOwn(starter.document_counts, word) ? starter.document_counts[word] : null;
      if (!vector || word.length < minLength! || (!includeStopwords && stopwords.has(word))) return [];
      const counts = periodIndexes.map((group) => group.reduce((sum, index) => sum + (vector[index] ?? 0), 0));
      const count = counts.reduce((sum, value) => sum + value, 0);
      const books = allIndexes.filter((index) => (vector[index] ?? 0) > 0).length;
      if (count < minFrequency! || books < minPrevalence! || counts.filter(Boolean).length < minPeriods!) return [];
      const measures = contextMeasures(contexts, word, selectedPeriods);
      return measures ? [{ word, count, frequency: corpusTokens ? count * 1_000_000 / corpusTokens : 0,
        displacement: measures.displacement, transitions: measures.transitions }] : [];
    }).sort((a, b) => b.count - a.count || a.word.localeCompare(b.word))
      .slice(0, 100).map(({ word, frequency, displacement, transitions }) => ({ word, frequency, displacement, transitions }));
    const results = candidates.slice(0, limit!).map((candidate) => ({
      ...candidate,
      category: dominantBookshelf(starter, indexes, candidate.variants?.map((item) => item.word) ?? [candidate.word]),
      context_profiles: ["contextual-displacement", "stable-contexts"].includes(view)
        ? contextExamples(contexts, candidate.word, selectedPeriods) : [],
      author_prevalence: candidate.variants
        ? variantAuthorPrevalence(starter, indexes, candidate.variants.map((item) => item.word))
        : authorPrevalenceForTerm(starter, candidate.word, selectedPeriods),
    }));
    const methods: Partial<Record<View, string>> = {
      "period-distinctive": "Peak period rate divided by mean other-period rate, with a 0.5 per-million floor.",
      "contextual-displacement": "Mean adjacent-period Jensen–Shannon divergence of observed context distributions.",
      "stable-contexts": "Mean Jaccard overlap of the top ten context words in adjacent supported periods.",
      "author-distinctive": "Smoothed log-odds z-score against other books, with a 1,000-token prior and at least five author occurrences.",
      "spelling-variants": "Curated spelling alternatives ranked by combined occurrences. Regional and older forms may coexist.",
    };
    return reply({
      dataset: { name: starter.dataset.name, profile: starter.dataset.profile,
        generated_at: starter.dataset.generated_at, date_note: starter.dataset.date_note,
        dataset_fingerprint: starter.dataset.dataset_fingerprint },
      periods: scopedPeriods, available_periods: starter.periods, view,
      comparison: methods[view] ?? "Frequency values are occurrences per million eligible period tokens.",
      selection: "Observed single-token vocabulary in the sampled corpus.",
      filters: { from, to, min_frequency: minFrequency, min_prevalence: minPrevalence,
        min_periods: minPeriods, min_length: minLength, include_stopwords: includeStopwords },
      available_authors: availableAuthors.map(({ id, name }) => ({ id, name })),
      selected_author: author ? { id: author.id, name: author.name } : null,
      results,
      charts: {
        scatter,
        survival: survival.map((item, lag) => ({ lag, ...item, proportion: item.eligible ? item.sustained / item.eligible : null })),
        candidate_count: candidates.length,
        scatter_note: "Up to 100 frequency-supported terms with context profiles across all selected books, regardless of author or spelling view. Frequency is per million and displacement is mean adjacent Jensen–Shannon divergence.",
        survival_note: "For each lag, the denominator contains words with that many observable periods after their first occurrence in the selected range. Sustained words appear in every intervening period. This is a descriptive cohort curve.",
      },
    });
  } catch {
    return reply({ error: "Corpus artifacts are unavailable. Build the PG-19 starter profile first." }, 503);
  }
}
