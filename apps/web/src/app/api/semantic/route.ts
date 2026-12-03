import { NextResponse } from "next/server";
import { readFile, stat } from "node:fs/promises";
import { corpusDataPath } from "../data-path";

type SemanticWord = {
  frequency: unknown[];
  neighborhoods: unknown[];
  drift: { cosine_displacement: number; neighbor_turnover: number | null }[];
  target_excluded_anchor_rmse_mean: number;
  inference_status: string;
};
type SemanticAtlas = {
  dataset: string;
  profile: string;
  model: string;
  dataset_fingerprint: string;
  reference_period: string;
  generated_at: string;
  configuration: Record<string, unknown>;
  projection: string;
  limitations: string;
  words: Record<string, SemanticWord>;
};
let cachedAtlas: SemanticAtlas | undefined;
let cachedMtime = -1;

export async function GET(request: Request) {
  try {
    const trainingPath = corpusDataPath(
      "models",
      "pg19-starter",
      "training-manifest.json",
    );
    const starterPath = corpusDataPath("processed", "starter.json");
    const [training, starter] = await Promise.all([
      readFile(trainingPath, "utf8").then(
        (value) =>
          JSON.parse(value) as {
            dataset_fingerprint?: string;
            numerical_backend_check?: { negative_one_dot_product?: string };
          },
      ),
      readFile(starterPath, "utf8").then(
        (value) =>
          JSON.parse(value) as { dataset?: { dataset_fingerprint?: string } },
      ),
    ]);
    if (training.dataset_fingerprint !== starter.dataset?.dataset_fingerprint) {
      return NextResponse.json(
        {
          error:
            "Semantic analysis is unavailable because its model does not match this corpus sample.",
        },
        { status: 503 },
      );
    }
    if (
      training.numerical_backend_check?.negative_one_dot_product !== "passed"
    ) {
      return NextResponse.json(
        {
          error:
            "Semantic analysis is unavailable because the model did not pass validation for this corpus sample.",
        },
        { status: 503 },
      );
    }
    const path = corpusDataPath("processed", "semantic-atlas.json");
    const file = await stat(path);
    if (!cachedAtlas || cachedMtime !== file.mtimeMs) {
      cachedAtlas = JSON.parse(await readFile(path, "utf8")) as SemanticAtlas;
      cachedMtime = file.mtimeMs;
    }
    const atlas = cachedAtlas;
    if (atlas.dataset_fingerprint !== starter.dataset?.dataset_fingerprint) {
      return NextResponse.json(
        {
          error:
            "Semantic analysis is unavailable because its results do not match this corpus sample.",
        },
        { status: 503 },
      );
    }
    const requested = new URL(request.url).searchParams
      .get("word")
      ?.trim()
      .toLocaleLowerCase();
    const suggestions = Object.entries(atlas.words)
      .map(([word, value]) => ({
        word,
        score: value.drift.reduce(
          (sum, pair) => sum + pair.cosine_displacement,
          0,
        ),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map(({ word }) => word);
    if (requested && !atlas.words[requested])
      return NextResponse.json(
        {
          error: `“${requested}” does not have an aligned trajectory in this starter profile.`,
        },
        { status: 404 },
      );
    return NextResponse.json(
      {
        dataset: atlas.dataset,
        profile: atlas.profile,
        model: atlas.model,
        dataset_fingerprint: atlas.dataset_fingerprint,
        reference_period: atlas.reference_period,
        generated_at: atlas.generated_at,
        configuration: atlas.configuration,
        projection: atlas.projection,
        limitations: atlas.limitations,
        suggestions,
        word: requested ?? suggestions[0] ?? "",
        analysis: requested
          ? atlas.words[requested]
          : (atlas.words[suggestions[0]] ?? null),
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      {
        error:
          "Semantic analysis is temporarily unavailable for this corpus sample.",
      },
      { status: 503 },
    );
  }
}
