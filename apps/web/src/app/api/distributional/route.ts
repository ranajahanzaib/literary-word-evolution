import { NextResponse } from "next/server";
import { readFile, stat } from "node:fs/promises";
import { corpusDataPath } from "../data-path";

type DistributionalWord = {
  profiles: {
    period: string;
    target_occurrences: number;
    books_containing: number;
    context_pair_count: number;
    contexts: {
      word: string;
      positive_pmi: number;
      cooccurrences: number;
      evidence: {
        book_id: string;
        title: string;
        year: number;
        source_url: string;
        text: string;
      } | null;
    }[];
  }[];
  transitions: {
    from: string;
    to: string;
    jensen_shannon_divergence: number | null;
    from_context_pairs: number;
    to_context_pairs: number;
    shared_context_types: number;
  }[];
};
type DistributionalAtlas = {
  dataset: string;
  profile: string;
  dataset_fingerprint: string;
  generated_at: string;
  method: string;
  limitations: string;
  configuration: Record<string, unknown>;
  words: Record<string, DistributionalWord>;
};
let cachedAtlas: DistributionalAtlas | undefined;
let cachedMtime = -1;

export async function GET(request: Request) {
  try {
    const path = corpusDataPath("processed", "distributional-atlas.json");
    const starterPath = corpusDataPath("processed", "starter.json");
    const starter = JSON.parse(await readFile(starterPath, "utf8")) as {
      dataset?: { dataset_fingerprint?: string };
    };
    const file = await stat(path);
    if (!cachedAtlas || cachedMtime !== file.mtimeMs) {
      cachedAtlas = JSON.parse(
        await readFile(path, "utf8"),
      ) as DistributionalAtlas;
      cachedMtime = file.mtimeMs;
    }
    const atlas = cachedAtlas;
    if (atlas.dataset_fingerprint !== starter.dataset?.dataset_fingerprint) {
      return NextResponse.json(
        {
          error:
            "Distributional results are stale for the current PG-19 sample. Run `make distributional-sample`.",
        },
        { status: 503 },
      );
    }
    const requested = new URL(request.url).searchParams
      .get("word")
      ?.trim()
      .toLocaleLowerCase();
    const suggestions = Object.entries(atlas.words)
      .map(([word, record]) => ({
        word,
        support: record.profiles.reduce(
          (sum, item) => sum + item.target_occurrences,
          0,
        ),
      }))
      .sort((left, right) => right.support - left.support)
      .slice(0, 8)
      .map(({ word }) => word);
    const word = requested ?? suggestions[0] ?? "";
    if (!word || !atlas.words[word]) {
      return NextResponse.json(
        {
          error: `“${word}” has no supported context distribution in this sample.`,
        },
        { status: 404 },
      );
    }
    return NextResponse.json(
      {
        dataset: atlas.dataset,
        profile: atlas.profile,
        generated_at: atlas.generated_at,
        method: atlas.method,
        limitations: atlas.limitations,
        configuration: atlas.configuration,
        suggestions,
        word,
        analysis: atlas.words[word],
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      {
        error:
          "Distributional context artifact is not built. Run `make distributional-sample`.",
      },
      { status: 503 },
    );
  }
}
