import { NextResponse } from "next/server";
import { readFile, stat } from "node:fs/promises";
import { corpusDataPath } from "../data-path";

type SeedSummary = {
  seed_count: number;
  mean: number | null;
  sample_sd: number | null;
  minimum: number | null;
  maximum: number | null;
};
type SeedTransition = {
  from: string;
  to: string;
  cosine_displacement: SeedSummary;
  neighbor_turnover: SeedSummary;
  raw_by_seed: {
    seed: number;
    cosine_displacement: number;
    neighbor_turnover: number;
  }[];
};
type SeedStability = { transitions: SeedTransition[] };
type SeedStabilityArtifact = {
  model: string;
  dataset_fingerprint: string;
  reference_period: string;
  generated_at: string;
  configuration: { seeds: number[]; candidate_limit: number };
  interpretation: string;
  words: Record<string, SeedStability>;
};
let cached: SeedStabilityArtifact | undefined;
let cachedMtime = -1;

export async function GET(request: Request) {
  try {
    const path = corpusDataPath("processed", "semantic-seed-stability.json");
    const starterPath = corpusDataPath("processed", "starter.json");
    const starter = JSON.parse(await readFile(starterPath, "utf8")) as {
      dataset?: { dataset_fingerprint?: string };
    };
    const file = await stat(path);
    if (!cached || cachedMtime !== file.mtimeMs) {
      cached = JSON.parse(
        await readFile(path, "utf8"),
      ) as SeedStabilityArtifact;
      cachedMtime = file.mtimeMs;
    }
    const artifact = cached;
    if (artifact.dataset_fingerprint !== starter.dataset?.dataset_fingerprint) {
      return NextResponse.json(
        {
          error:
            "Seed sensitivity is stale for the current PG-19 sample. Run `make semantic-stability-sample`.",
        },
        { status: 503 },
      );
    }
    const requested = new URL(request.url).searchParams
      .get("word")
      ?.trim()
      .toLocaleLowerCase();
    const suggestions = Object.keys(artifact.words).slice(0, 8);
    const word = requested ?? suggestions[0] ?? "";
    if (!word || !artifact.words[word]) {
      return NextResponse.json(
        {
          error: `“${word}” was outside the ${artifact.configuration.candidate_limit}-word seed sensitivity set.`,
        },
        { status: 404 },
      );
    }
    return NextResponse.json(
      {
        model: artifact.model,
        reference_period: artifact.reference_period,
        generated_at: artifact.generated_at,
        seeds: artifact.configuration.seeds,
        interpretation: artifact.interpretation,
        word,
        analysis: artifact.words[word],
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      {
        error:
          "Seed sensitivity has not been built. Run `make semantic-stability-sample`.",
      },
      { status: 503 },
    );
  }
}
