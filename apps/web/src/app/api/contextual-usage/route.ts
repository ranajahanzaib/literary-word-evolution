import { readFile } from "node:fs/promises";
import { NextResponse } from "next/server";
import { corpusDataPath } from "../data-path";

export async function GET(request: Request) {
  const word = new URL(request.url).searchParams.get("word")?.trim().toLowerCase() ?? "";
  if (!/^[\p{L}]+(?:['’\-][\p{L}]+)*$/u.test(word) || word.length > 80) {
    return NextResponse.json({ error: "A single word is required." }, { status: 400 });
  }
  try {
    const [starter, artifact] = await Promise.all([
      readFile(corpusDataPath("processed", "starter.json"), "utf8").then(JSON.parse) as Promise<{ dataset: { dataset_fingerprint: string } }>,
      readFile(corpusDataPath("processed", "contextual-usage.json"), "utf8").then(JSON.parse) as Promise<{
        schema_version: number; metadata: { dataset_fingerprint?: string }; configuration: unknown; words: Record<string, unknown>;
      }>,
    ]);
    if (artifact.schema_version !== 1 || artifact.metadata.dataset_fingerprint !== starter.dataset.dataset_fingerprint ||
        !Object.hasOwn(artifact.words, word)) {
      return NextResponse.json({ available: false });
    }
    return NextResponse.json({ available: true, configuration: artifact.configuration, data: artifact.words[word] },
      { headers: { "cache-control": "no-store" } });
  } catch {
    return NextResponse.json({ available: false });
  }
}
