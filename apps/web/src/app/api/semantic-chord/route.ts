import { NextResponse } from "next/server";
import { readFile, stat } from "node:fs/promises";
import { corpusDataPath } from "../data-path";

type Neighbor = { word: string; cosine_similarity: number; count: number };
type Atlas = {
  dataset_fingerprint: string;
  words: Record<
    string,
    { neighborhoods: { period: string; neighbors: Neighbor[] }[] }
  >;
};
let atlasCache: Atlas | undefined;
let atlasMtime = -1;

export async function GET(request: Request) {
  try {
    const path = corpusDataPath("processed", "semantic-atlas.json");
    const [file, starterRaw] = await Promise.all([
      stat(path),
      readFile(corpusDataPath("processed", "starter.json"), "utf8"),
    ]);
    const starter = JSON.parse(starterRaw) as {
      dataset?: { dataset_fingerprint?: string };
    };
    if (!atlasCache || file.mtimeMs !== atlasMtime) {
      atlasCache = JSON.parse(await readFile(path, "utf8")) as Atlas;
      atlasMtime = file.mtimeMs;
    }
    if (atlasCache.dataset_fingerprint !== starter.dataset?.dataset_fingerprint)
      return NextResponse.json(
        { error: "Semantic results are stale for the current PG-19 sample." },
        { status: 503 },
      );
    const params = new URL(request.url).searchParams;
    const word = params.get("word")?.trim().toLowerCase() ?? "";
    const period = params.get("period") ?? "1900s";
    const topK = Math.max(5, Math.min(15, Number(params.get("topK")) || 10));
    const target = atlasCache.words[word];
    if (!target)
      return NextResponse.json(
        { error: "Choose a word with an aligned semantic trajectory." },
        { status: 404 },
      );
    const targetNeighborhood =
      target.neighborhoods.find((item) => item.period === period)?.neighbors ??
      [];
    const nodes = [
      word,
      ...targetNeighborhood.slice(0, topK).map((item) => item.word),
    ];
    const sets = new Map(
      nodes.map((name) => [
        name,
        new Set(
          (
            atlasCache!.words[name]?.neighborhoods.find(
              (item) => item.period === period,
            )?.neighbors ?? []
          ).map((item) => item.word),
        ),
      ]),
    );
    const edges: {
      source: string;
      target: string;
      weight: number;
      shared_neighbors: number;
    }[] = [];
    for (let i = 0; i < nodes.length; i++)
      for (let j = i + 1; j < nodes.length; j++) {
        const left = sets.get(nodes[i])!,
          right = sets.get(nodes[j])!;
        const overlap = [...left].filter((item) => right.has(item)).length;
        const union = new Set([...left, ...right]).size;
        if (union && overlap > 0)
          edges.push({
            source: nodes[i],
            target: nodes[j],
            weight: overlap / union,
            shared_neighbors: overlap,
          });
      }
    return NextResponse.json({
      word,
      period,
      top_k: topK,
      weight_definition:
        "Jaccard similarity of each word's top model-neighbor sets in the selected period: shared neighbors divided by the union of neighbor sets.",
      nodes,
      edges,
      unavailable_relations: [
        "Collocation links are not included: the current corpus API computes one-word queries and does not provide a bounded batch relation matrix.",
      ],
    });
  } catch {
    return NextResponse.json(
      {
        error:
          "Semantic chord data is unavailable. Build the starter corpus and semantic atlas artifacts.",
      },
      { status: 503 },
    );
  }
}
