import { NextResponse } from "next/server";
import { readdir, readFile } from "node:fs/promises";
import { corpusDataPath } from "../data-path";

type Point = { period: string; word: string; x: number; y: number; target: boolean };
type Projection = {
  generated_at: string;
  configuration: { dataset_fingerprint: string; model: string };
  projection_ids: Record<string, string>;
  targets: Record<string, Record<string, string[]>>;
  projections: Record<string, Point[]>;
};

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const words = [...new Set((params.get("words") ?? "").split(",").map((word) => word.trim().toLowerCase()).filter(Boolean))];
  const method = params.get("method") ?? "pca";
  if (!words.length || words.length > 5 || words.some((word) => word.length > 80 || !/^[\p{L}]+(?:['’\-][\p{L}]+)*$/u.test(word)) ||
      !["pca", "umap"].includes(method)) {
    return NextResponse.json({ error: "Select up to five words and a supported projection method." }, { status: 400 });
  }
  try {
    const starter = JSON.parse(await readFile(corpusDataPath("processed", "starter.json"), "utf8")) as {
      dataset: { dataset_fingerprint: string };
    };
    const atlas = JSON.parse(await readFile(corpusDataPath("processed", "semantic-atlas.json"), "utf8")) as {
      dataset_fingerprint: string; model: string;
    };
    if (atlas.dataset_fingerprint !== starter.dataset.dataset_fingerprint) {
      return NextResponse.json({ error: "The semantic atlas does not match the current corpus." }, { status: 503 });
    }
    const directory = corpusDataPath("processed", "projections");
    const files = (await readdir(directory)).filter((file) => /^projection-[a-f0-9]+\.json$/.test(file));
    const candidates = await Promise.all(files.map(async (file) =>
      JSON.parse(await readFile(corpusDataPath("processed", "projections", file), "utf8")) as Projection));
    const selected = candidates.filter((item) =>
      item.configuration.dataset_fingerprint === starter.dataset.dataset_fingerprint &&
      item.configuration.model === atlas.model && item.projections[method] && words.every((word) => Object.hasOwn(item.targets, word)))
      .sort((a, b) => b.generated_at.localeCompare(a.generated_at))[0];
    if (!selected) return NextResponse.json({
      error: "No shared projection covers this selection. Choose words from the cached projection targets.",
    }, { status: 404 });
    const wanted = new Set<string>();
    for (const word of words) {
      for (const [period, neighbors] of Object.entries(selected.targets[word])) {
        for (const term of [word, ...neighbors]) wanted.add(`${period}\0${term}`);
      }
    }
    return NextResponse.json({
      method, projection_id: selected.projection_ids[method],
      dataset_fingerprint: selected.configuration.dataset_fingerprint,
      words, targets: Object.fromEntries(words.map((word) => [word, selected.targets[word]])),
      points: selected.projections[method].filter((point) => wanted.has(`${point.period}\0${point.word}`)),
      available_words: Object.keys(selected.targets).sort(),
    }, { headers: { "cache-control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Shared projection artifacts are unavailable." }, { status: 503 });
  }
}
