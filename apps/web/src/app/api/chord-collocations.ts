import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { splitCorpusSentences } from "./author-collocations";
import { corpusDataPath } from "./data-path";
import type { StarterData } from "./starter-data";

type Evidence = { book_id: string; title: string; source_url: string; text: string };
type Pair = { count: number; books: Set<string>; evidence: Evidence[] };
type Period = { period: string; sentences: number; marginals: number[]; pairs: Map<string, Pair> };
const tokens = /[\p{L}]+(?:['’][\p{L}]+)*(?:-[\p{L}]+)*/gu;
const keyFor = (a: number, b: number) => a < b ? `${a}:${b}` : `${b}:${a}`;
const cache = new Map<string, Promise<Period[]>>();

async function scan(data: StarterData, nodes: string[], signal: AbortSignal): Promise<Period[]> {
  const periods: Period[] = data.periods.map(({ period }) => ({
    period, sentences: 0, marginals: nodes.map(() => 0), pairs: new Map(),
  }));
  const nodeIndexes = new Map(nodes.map((word, index) => [word, index]));
  const width = data.dataset.frequency_period_width_years ?? 100;
  const periodForBook = (year: number) => {
    const start = Math.floor(year / width) * width;
    return width === 1 ? String(start) : width === 10 || width === 100 ? `${start}s` : `${start}-${start + width - 1}`;
  };
  for (const book of data.dataset.books) {
    if (signal.aborted) throw new Error("Request cancelled.");
    const period = periods.find((item) => item.period === periodForBook(book.year));
    if (!period) continue;
    const raw = await readFile(corpusDataPath("raw", "pg19", book.split, `${book.id}.txt`));
    if (createHash("sha256").update(raw).digest("hex") !== book.sha256)
      throw new Error("Source checksum mismatch.");
    for (const sentence of splitCorpusSentences(raw.toString("utf8"))) {
      const words = [...sentence.matchAll(tokens)].map((match) => match[0].toLocaleLowerCase());
      if (!words.length) continue;
      period.sentences++;
      const present = new Set<number>();
      const pairs = new Set<string>();
      for (let i = 0; i < words.length; i++) {
        const a = nodeIndexes.get(words[i]);
        if (a === undefined) continue;
        present.add(a);
        for (let j = i + 1; j < Math.min(words.length, i + 5); j++) {
          const b = nodeIndexes.get(words[j]);
          if (b !== undefined && a !== b) pairs.add(keyFor(a, b));
        }
      }
      for (const index of present) period.marginals[index]++;
      for (const key of pairs) {
        const pair = period.pairs.get(key) ?? { count: 0, books: new Set<string>(), evidence: [] };
        pair.count++;
        pair.books.add(book.id);
        if (pair.evidence.length < 2) pair.evidence.push({
          book_id: book.id, title: book.title, source_url: book.source_url,
          text: sentence.replace(/\s+/g, " ").slice(0, 320),
        });
        period.pairs.set(key, pair);
      }
    }
  }
  return periods;
}

export async function chordCollocations(data: StarterData, nodes: string[], signal: AbortSignal) {
  const cacheKey = `${data.dataset.dataset_fingerprint}:${nodes.join(",")}`;
  let task = cache.get(cacheKey);
  if (!task) {
    // A shared scan must survive cancellation of any individual request.
    task = scan(data, nodes, new AbortController().signal);
    if (cache.size >= 8) cache.delete(cache.keys().next().value!);
    cache.set(cacheKey, task);
    task.catch(() => { if (cache.get(cacheKey) === task) cache.delete(cacheKey); });
  }
  const periods = await task;
  if (signal.aborted) throw new Error("Request cancelled.");
  return periods.map((period, index) => {
    const previous = periods[index - 1];
    const edges = [...period.pairs].flatMap(([key, pair]) => {
      if (pair.count < 2) return [];
      const [a, b] = key.split(":").map(Number);
      const probability = pair.count / period.sentences;
      const pmi = Math.log2(pair.count * period.sentences / (period.marginals[a] * period.marginals[b]));
      const weight = probability === 1 ? 1 : pmi / -Math.log2(probability);
      const previousCount = previous?.pairs.get(key)?.count ?? 0;
      const previousObserved = Boolean(previous?.marginals[a] && previous?.marginals[b]);
      const status = previousObserved
        ? previousCount >= 2 ? "persistent" : "emerging"
        : "unclassified";
      return [{
        source: nodes[a], target: nodes[b], weight,
        cooccurrence_sentences: pair.count, books: pair.books.size,
        status, evidence: pair.evidence,
      }];
    });
    return { period: period.period, sentences: period.sentences, edges };
  });
}

export function chordGroups(nodes: string[], edges: { source: string; target: string; weight: number }[]) {
  const groups: string[][] = [];
  const adjacency = new Map<string, Set<string>>();
  for (const edge of edges.filter((edge) => edge.weight > 0)) {
    if (!adjacency.has(edge.source)) adjacency.set(edge.source, new Set());
    if (!adjacency.has(edge.target)) adjacency.set(edge.target, new Set());
    adjacency.get(edge.source)!.add(edge.target);
    adjacency.get(edge.target)!.add(edge.source);
  }
  const visited = new Set<string>();
  for (const node of nodes) {
    if (visited.has(node) || !adjacency.has(node)) continue;
    const group: string[] = [];
    const pending = [node];
    while (pending.length) {
      const current = pending.pop()!;
      if (visited.has(current)) continue;
      visited.add(current);
      group.push(current);
      pending.push(...(adjacency.get(current) ?? []));
    }
    groups.push(group.sort((a, b) => nodes.indexOf(a) - nodes.indexOf(b)));
  }
  return groups;
}
