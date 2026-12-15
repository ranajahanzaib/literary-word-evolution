import { readFile, stat } from "node:fs/promises";
import { corpusDataPath } from "./data-path";
import type { StarterData } from "./starter-data";

type ContextProfile = {
  period: string;
  contexts: { word: string; evidence?: { title: string; source_url: string; text: string } | null }[];
};
type Distributional = {
  dataset_fingerprint: string;
  words: Record<string, {
    profiles: ContextProfile[];
    transitions: { from: string; to: string; jensen_shannon_divergence: number | null }[];
  }>;
};
let cached: Distributional | undefined;
let modified = -1;

export async function loadVocabularyContexts(fingerprint: string): Promise<Distributional | null> {
  try {
    const path = corpusDataPath("processed", "distributional-atlas.json");
    const file = await stat(path);
    if (!cached || modified !== file.mtimeMs) {
      cached = JSON.parse(await readFile(path, "utf8")) as Distributional;
      modified = file.mtimeMs;
    }
    return cached.dataset_fingerprint === fingerprint ? cached : null;
  } catch {
    return null;
  }
}

export function contextMeasures(atlas: Distributional | null, word: string, periods: string[]) {
  const record = atlas && Object.hasOwn(atlas.words, word) ? atlas.words[word] : null;
  if (!record) return null;
  const selected = new Set(periods);
  const transitions = record.transitions.filter((item) =>
    selected.has(item.from) && selected.has(item.to) && item.jensen_shannon_divergence !== null);
  const overlaps = transitions.flatMap((item) => {
    const left = record.profiles.find((profile) => profile.period === item.from)?.contexts.slice(0, 10) ?? [];
    const right = record.profiles.find((profile) => profile.period === item.to)?.contexts.slice(0, 10) ?? [];
    if (!left.length || !right.length) return [];
    const a = new Set(left.map((entry) => entry.word));
    const b = new Set(right.map((entry) => entry.word));
    const shared = [...a].filter((entry) => b.has(entry)).length;
    return [shared / new Set([...a, ...b]).size];
  });
  if (!transitions.length || !overlaps.length) return null;
  return {
    displacement: transitions.reduce((sum, item) => sum + (item.jensen_shannon_divergence ?? 0), 0) / transitions.length,
    stability: overlaps.reduce((sum, value) => sum + value, 0) / overlaps.length,
    transitions: transitions.length,
  };
}

// Curated spelling alternatives include regional conventions and older forms.
// Pair membership is a reading aid and does not establish historical replacement.
export const spellingPairs: [string, string][] = [
  ["color", "colour"], ["honor", "honour"], ["favor", "favour"],
  ["labor", "labour"], ["neighbor", "neighbour"], ["center", "centre"],
  ["defense", "defence"], ["traveler", "traveller"], ["judgment", "judgement"],
  ["civilization", "civilisation"], ["theater", "theatre"], ["behavior", "behaviour"],
  ["colorful", "colourful"], ["honorable", "honourable"], ["favorite", "favourite"],
  ["harbor", "harbour"], ["rumor", "rumour"], ["endeavor", "endeavour"],
  ["catalog", "catalogue"], ["dialog", "dialogue"], ["program", "programme"],
  ["gaol", "jail"], ["publick", "public"], ["musick", "music"], ["shew", "show"],
];

export function dominantBookshelf(data: StarterData, indexes: number[], words: string[]) {
  const scores = new Map<string, number>();
  for (const index of indexes) {
    const book = data.dataset.books[index];
    const shelves = [...new Set(book.bookshelves ?? [])];
    if (!shelves.length) continue;
    const count = words.reduce((sum, word) => sum + (data.document_counts[word]?.[index] ?? 0), 0);
    if (!count) continue;
    for (const shelf of shelves) scores.set(shelf, (scores.get(shelf) ?? 0) + count);
  }
  return [...scores].sort(([a, x], [b, y]) => y - x || a.localeCompare(b))[0]?.[0] ?? "Uncategorized";
}

export function contextExamples(atlas: Distributional | null, word: string, periods: string[]) {
  if (!atlas || !Object.hasOwn(atlas.words, word)) return [];
  const selected = new Set(periods);
  return atlas.words[word].profiles.filter((profile) => selected.has(profile.period))
    .map((profile) => ({
      period: profile.period,
      contexts: profile.contexts.slice(0, 5).map((entry) => ({
        word: entry.word, evidence: entry.evidence ?? null,
      })),
    }));
}

export function variantAuthorPrevalence(data: StarterData, indexes: number[], words: string[]) {
  if (!data.dataset.bibliographic_metadata_sha256) return {
    authors_containing: 0, authors_sampled: 0, proportion: null, status: "Catalog author metadata unavailable.",
  };
  const authors = new Map<string, boolean>();
  for (const index of indexes) {
    const present = words.some((word) => (data.document_counts[word]?.[index] ?? 0) > 0);
    for (const author of data.dataset.books[index].authors ?? []) {
      if (author.role === "author") authors.set(author.id, Boolean(authors.get(author.id)) || present);
    }
  }
  const containing = [...authors.values()].filter(Boolean).length;
  return {
    authors_containing: containing, authors_sampled: authors.size,
    proportion: authors.size ? containing / authors.size : null,
    status: "Distinct catalog authors containing either spelling in the selected periods.",
  };
}
