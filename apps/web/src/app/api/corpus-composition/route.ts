import { readFile, readdir } from "node:fs/promises";
import { NextResponse } from "next/server";
import { corpusComposition } from "../corpus-composition";
import { corpusDataPath } from "../data-path";
import { loadStarter } from "../starter-data";

type Training = {
  dataset_fingerprint: string;
  configuration: {
    period_strategy?: string;
    minimum_period_books?: number;
    minimum_period_tokens?: number;
  };
  runs: { period: string; model: string }[];
};
type Statistics = {
  profile: string;
  complete: boolean;
  metadata_sha256: string;
  dataset_fingerprint: string;
  generated_at: string;
  configuration?: { analysis_year_range?: { from: number; to: number } };
  summary: {
    metadata_identifier_count: number;
    ingestion_checked_identifier_count: number;
    imported_book_count: number;
    eligible_book_count: number;
    excluded_record_count: number;
    error_count: number;
  };
  excluded_records: { reason: string }[];
};

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

async function statisticsReport(metadataHash: string) {
  try {
    const root = corpusDataPath("processed", "full-statistics");
    const directories = await readdir(root, { withFileTypes: true });
    const candidates = await Promise.all(directories
      .filter((entry) => entry.isDirectory() && /^(full|partial)-corpus-[a-f0-9]{64}$/.test(entry.name))
      .map((entry) => readJson<Statistics>(corpusDataPath("processed", "full-statistics", entry.name, "manifest.json"))));
    const current = candidates.filter((item): item is Statistics =>
      Boolean(item && item.metadata_sha256 === metadataHash && item.summary &&
        Array.isArray(item.excluded_records) &&
        (item.profile === "full-corpus" || item.profile === "partial-corpus")));
    current.sort((a, b) => Number(b.complete) - Number(a.complete) || b.generated_at.localeCompare(a.generated_at));
    const selected = current[0];
    if (!selected) return null;
    const reasons = new Map<string, number>();
    for (const record of selected.excluded_records) {
      reasons.set(record.reason, (reasons.get(record.reason) ?? 0) + 1);
    }
    return {
      profile: selected.profile,
      complete: selected.complete,
      fingerprint: selected.dataset_fingerprint,
      generated_at: selected.generated_at,
      year_range: selected.configuration?.analysis_year_range ?? null,
      ...selected.summary,
      reasons: [...reasons].map(([reason, count]) => ({ reason, count }))
        .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)),
    };
  } catch {
    return null;
  }
}

export async function GET() {
  try {
    const data = await loadStarter();
    const [training, statistics] = await Promise.all([
      readJson<Training>(corpusDataPath("models", "pg19-starter", "training-manifest.json")),
      statisticsReport(data.dataset.metadata_sha256),
    ]);
    const composition = corpusComposition(data.dataset.books);
    const currentTraining = training?.dataset_fingerprint === data.dataset.dataset_fingerprint
      ? training : null;
    const config = currentTraining?.configuration;
    const trainingPeriods = composition.centuries.map((century) => {
      const trainedPeriods = [...new Set((currentTraining?.runs ?? []).map((run) => run.period))]
        .filter((period) => {
          const match = /^(\d+)-(\d+)$/.exec(period);
          return match && Number(match[1]) <= century.year && Number(match[2]) >= century.year;
        });
      const minBooks = config?.minimum_period_books;
      const minTokens = config?.minimum_period_tokens;
      return {
        year: century.year,
        books: century.books,
        tokens: century.tokens,
        meets_thresholds: typeof minBooks === "number" && typeof minTokens === "number"
          ? century.books >= minBooks && century.tokens >= minTokens : null,
        trained_periods: trainedPeriods,
      };
    });
    return NextResponse.json({
      ...composition,
      training: currentTraining ? {
        strategy: config?.period_strategy ?? null,
        minimum_books: config?.minimum_period_books ?? null,
        minimum_tokens: config?.minimum_period_tokens ?? null,
        periods: trainingPeriods,
      } : null,
      statistics,
      fingerprint: data.dataset.dataset_fingerprint,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Corpus composition data is unavailable." }, { status: 503 });
  }
}
