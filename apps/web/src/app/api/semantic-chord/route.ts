import { readFile, stat } from "node:fs/promises";
import { NextResponse } from "next/server";
import { chordCollocations, chordGroups } from "../chord-collocations";
import { corpusDataPath } from "../data-path";
import { loadStarter } from "../starter-data";

type Neighbor = { word: string; cosine_similarity: number; count: number };
type Atlas = {
  dataset_fingerprint: string;
  words: Record<string, { neighborhoods: { period: string; neighbors: Neighbor[] }[] }>;
};
let atlasCache: Atlas | undefined;
let atlasMtime = -1;

function response(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const word = (params.get("word") ?? "").trim().toLocaleLowerCase();
  const period = params.get("period") ?? "1900-1999";
  const topK = Number(params.get("topK") ?? 10);
  if (![5, 10, 15].includes(topK)) return response({ error: "Top connections must be 5, 10 or 15." }, 400);
  try {
    const path = corpusDataPath("processed", "semantic-atlas.json");
    const [file, starter] = await Promise.all([stat(path), loadStarter()]);
    if (!atlasCache || file.mtimeMs !== atlasMtime) {
      atlasCache = JSON.parse(await readFile(path, "utf8")) as Atlas;
      atlasMtime = file.mtimeMs;
    }
    if (atlasCache.dataset_fingerprint !== starter.dataset.dataset_fingerprint)
      return response({ error: "Semantic results are stale for the current PG-19 sample." }, 503);
    if (!Object.hasOwn(atlasCache.words, word))
      return response({ error: "Choose a word with an aligned semantic trajectory." }, 404);
    const target = atlasCache.words[word];
    const neighborhood = target.neighborhoods.find((item) => item.period === period);
    if (!neighborhood) return response({ error: "This semantic period is unavailable." }, 400);
    // Rank a bounded historical candidate set by observed support, keeping nodes fixed across periods.
    const ranks = new Map<string, number>();
    for (const entry of target.neighborhoods) {
      entry.neighbors.slice(0, topK).forEach((neighbor, index) => {
        if (neighbor.word !== word) ranks.set(neighbor.word, (ranks.get(neighbor.word) ?? 0) + 1 / (index + 1));
      });
    }
    const candidates = [word, ...ranks.keys()];
    const measured = await chordCollocations(starter, candidates, request.signal);
    const support = new Map<string, number>();
    for (const entry of measured) for (const edge of entry.edges) {
      const neighbor = edge.source === word ? edge.target : edge.target === word ? edge.source : null;
      if (neighbor) support.set(neighbor, (support.get(neighbor) ?? 0) + edge.cooccurrence_sentences);
    }
    const ranked = [...ranks].sort(([a, scoreA], [b, scoreB]) =>
      Number(Object.hasOwn(atlasCache!.words, b)) - Number(Object.hasOwn(atlasCache!.words, a)) ||
      (support.get(b) ?? 0) - (support.get(a) ?? 0) || scoreB - scoreA || a.localeCompare(b));
    const nodes = [word, ...ranked.slice(0, topK).map(([name]) => name)];
    const nodeSet = new Set(nodes);
    const sets = new Map(nodes.map((name) => [
      name,
      new Set((atlasCache!.words[name]?.neighborhoods.find((item) => item.period === period)?.neighbors ?? [])
        .map((item) => item.word)),
    ]));
    const edges = [];
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const left = sets.get(nodes[i])!;
        const right = sets.get(nodes[j])!;
        const shared = [...left].filter((item) => right.has(item));
        const union = new Set([...left, ...right]).size;
        if (shared.length && union) edges.push({
          source: nodes[i], target: nodes[j], weight: shared.length / union,
          shared_neighbors: shared.length, shared_words: shared,
        });
      }
    }
    const history = measured.map((entry) => {
      const edges = entry.edges.filter((edge) => nodeSet.has(edge.source) && nodeSet.has(edge.target));
      return { ...entry, edges, groups: chordGroups(nodes, edges) };
    });
    const width = starter.dataset.frequency_period_width_years ?? 100;
    const normalizedHistory = history.map((item) => {
      const start = Number.parseInt(item.period, 10);
      return { ...item, period: `${start}-${start + width - 1}` };
    });
    const current = normalizedHistory.find((item) => item.period === period);
    if (!current) return response({ error: "The semantic period has no matching source sample." }, 400);
    return response({
      word, period, top_k: topK, nodes, edges,
      explorable_nodes: nodes.filter((node) => Object.hasOwn(atlasCache!.words, node)),
      collocation_edges: current.edges,
      history: normalizedHistory.map((item) => ({
        period: item.period, sentences: item.sentences, groups: item.groups,
        edges: item.edges.map(({ source, target, weight, cooccurrence_sentences, status }) =>
          ({ source, target, weight, cooccurrence_sentences, status })),
      })),
      definition: "Historical neighbor candidates with indexed trajectories are preferred, then ranked by supported co-occurrence counts with the target and summed reciprocal neighbor rank. Semantic links use Jaccard overlap of model-neighbor sets in the selected period. Collocation links use sentence-level normalized PMI within four tokens, with at least two co-occurrence sentences.",
      history_definition: "Persistent links meet the two-sentence threshold in consecutive periods. Emerging links meet it now but not in the previous period, where both words were observed. Other links lack comparable prior support. Groups are connected components of positive collocation links.",
      fingerprint: starter.dataset.dataset_fingerprint,
    });
  } catch {
    return response({ error: "Semantic chord source data is unavailable or failed verification." }, 503);
  }
}
