import { NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import { corpusDataPath } from "../data-path";

type JsonRecord = Record<string, unknown>;
type TrainingRun = {
  model: string;
  period: string;
  books: number;
  tokens: number;
  vocabulary_size: number;
  training_seconds: number;
};
type AlignmentDiagnostic = {
  period: string;
  anchor_count: number;
  alignment_rmse: number;
  aligned_vocabulary_size: number;
  reference: boolean;
};
type TrainingArtifact = {
  generated_at: string;
  configuration: Record<string, unknown>;
  metadata_sha256: string;
  dataset_fingerprint: string;
  numerical_backend_check?: {
    gensim_version?: string;
    source_revision?: string;
    negative_one_dot_product?: string;
  };
  runs: TrainingRun[];
};
type AlignmentArtifact = {
  model: string;
  dataset_fingerprint?: string;
  generated_at: string;
  reference_period: string;
  anchor_words: string[];
  diagnostics: AlignmentDiagnostic[];
};
type RunEvent = {
  run_id: string;
  experiment_id: string;
  label: string;
  command: string[];
  status: "running" | "completed" | "failed" | "interrupted";
  event: "started" | "finished";
  started_at: string;
  ended_at?: string;
  exit_code?: number;
  error?: string;
};

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

async function readRunHistory(): Promise<RunEvent[]> {
  try {
    const contents = await readFile(
      corpusDataPath("manifests", "research-runs.jsonl"),
      "utf8",
    );
    const runs = new Map<string, RunEvent>();
    for (const line of contents.split("\n")) {
      if (!line.trim()) continue;
      try {
        const event = JSON.parse(line) as RunEvent;
        if (
          event.run_id &&
          ["running", "completed", "failed", "interrupted"].includes(
            event.status,
          )
        )
          runs.set(event.run_id, event);
      } catch {
        /* Skip only a truncated journal line; later complete events remain readable. */
      }
    }
    return [...runs.values()]
      .sort((left, right) => right.started_at.localeCompare(left.started_at))
      .slice(0, 30);
  } catch {
    return [];
  }
}

function summarizeAlignment(
  artifact: AlignmentArtifact | null,
  datasetFingerprint: unknown,
) {
  if (!artifact)
    return {
      status: "not-built" as const,
      generated_at: null,
      reference_period: null,
      anchor_count: null,
      diagnostics: [],
    };
  if (artifact.dataset_fingerprint !== datasetFingerprint)
    return {
      status: "stale" as const,
      generated_at: artifact.generated_at,
      reference_period: artifact.reference_period,
      anchor_count: artifact.anchor_words.length,
      diagnostics: [],
    };
  return {
    status: "complete" as const,
    generated_at: artifact.generated_at,
    reference_period: artifact.reference_period,
    anchor_count: artifact.anchor_words.length,
    diagnostics: artifact.diagnostics.map((item) => ({
      ...item,
      alignment_rmse: Number(item.alignment_rmse.toFixed(4)),
    })),
  };
}

export async function GET() {
  const [
    dataset,
    training,
    semantic,
    distributional,
    seedStability,
    splitHalf,
    alignmentSensitivity,
    balancedResampling,
    heldOutDocuments,
    periodSize,
    semeval,
    runs,
  ] = await Promise.all([
    readJson<JsonRecord>(corpusDataPath("processed", "starter.json")),
    readJson<TrainingArtifact>(
      corpusDataPath("models", "pg19-starter", "training-manifest.json"),
    ),
    readJson<JsonRecord>(corpusDataPath("processed", "semantic-atlas.json")),
    readJson<JsonRecord>(
      corpusDataPath("processed", "distributional-atlas.json"),
    ),
    readJson<JsonRecord>(
      corpusDataPath("processed", "semantic-seed-stability.json"),
    ),
    readJson<JsonRecord>(
      corpusDataPath("processed", "semantic-split-half-stability.json"),
    ),
    readJson<JsonRecord>(
      corpusDataPath("processed", "semantic-alignment-sensitivity.json"),
    ),
    readJson<JsonRecord>(
      corpusDataPath("processed", "semantic-balanced-resampling.json"),
    ),
    readJson<JsonRecord>(
      corpusDataPath("processed", "semantic-held-out-documents.json"),
    ),
    readJson<JsonRecord>(
      corpusDataPath("processed", "semantic-period-size-sensitivity.json"),
    ),
    readJson<JsonRecord>(
      corpusDataPath("processed", "semeval-2020-evaluation.json"),
    ),
    readRunHistory(),
  ]);

  if (!dataset || !training) {
    return NextResponse.json(
      {
        error:
          "The local PG-19 starter and training manifest are required. Run `make data-sample` and `make train-sample`.",
      },
      { status: 503 },
    );
  }

  const datasetInfo = dataset.dataset as JsonRecord;
  const datasetFingerprint = datasetInfo.dataset_fingerprint;

  const models = await Promise.all(
    ["word2vec-skipgram", "word2vec-cbow", "fasttext-skipgram"].map(
      async (model) => {
        const alignment = await readJson<AlignmentArtifact>(
          corpusDataPath(
            "models",
            "pg19-starter",
            model,
            "alignment-manifest.json",
          ),
        );
        const runs = training.runs.filter((run) => run.model === model);
        return {
          model,
          periods: runs.map(
            ({ period, books, tokens, vocabulary_size, training_seconds }) => ({
              period,
              books,
              tokens,
              vocabulary_size,
              training_seconds,
            }),
          ),
          training_seconds: Number(
            runs
              .reduce((total, run) => total + run.training_seconds, 0)
              .toFixed(2),
          ),
          alignment: summarizeAlignment(alignment, datasetFingerprint),
        };
      },
    ),
  );

  const wordCount = (value: JsonRecord | null) =>
    value && typeof value.words === "object" && value.words !== null
      ? Object.keys(value.words).length
      : null;
  const artifactStatus = (value: JsonRecord | null) => {
    if (!value) return "not-built" as const;
    const configuration = value.configuration as JsonRecord | undefined;
    const fingerprint =
      value.dataset_fingerprint ?? configuration?.dataset_fingerprint;
    if (fingerprint === undefined || fingerprint === null)
      return "version-unverified" as const;
    return fingerprint === datasetFingerprint
      ? ("complete" as const)
      : ("stale" as const);
  };
  const periods = dataset.periods as {
    period: string;
    books: number;
    tokens: number;
  }[];

  return NextResponse.json(
    {
      dataset: {
        name: datasetInfo.name,
        profile: datasetInfo.profile,
        source: datasetInfo.source,
        revision: datasetInfo.revision,
        sample_rule: datasetInfo.sample_rule,
        date_note: datasetInfo.date_note,
        generated_at: datasetInfo.generated_at,
        metadata_sha256: datasetInfo.metadata_sha256,
        dataset_fingerprint: datasetFingerprint,
        book_count: datasetInfo.book_count,
        token_count: datasetInfo.token_count,
        periods,
      },
      training: {
        status:
          training.dataset_fingerprint === datasetFingerprint
            ? "complete"
            : "stale",
        generated_at: training.generated_at,
        metadata_sha256: training.metadata_sha256,
        dataset_fingerprint: training.dataset_fingerprint,
        configuration: training.configuration,
        numerical_backend_check: training.numerical_backend_check ?? null,
        models,
      },
      semeval_2020: semeval
        ? {
            benchmark: semeval.benchmark,
            generated_at: semeval.generated_at,
            corpus_periods: semeval.corpus_periods,
            target_count: semeval.target_count,
            configuration: semeval.configuration,
            metrics: semeval.metrics,
            dataset_archive_sha256: semeval.dataset_archive_sha256 ?? null,
            interpretation: semeval.interpretation,
          }
        : null,
      runs,
      split_half: splitHalf
        ? {
            generated_at: splitHalf.generated_at,
            candidate_count: Array.isArray(splitHalf.candidate_words)
              ? splitHalf.candidate_words.length
              : 0,
            configuration: splitHalf.configuration,
            transitions: splitHalf.transitions,
            split_diagnostics: splitHalf.split_diagnostics,
            alignment_diagnostics: splitHalf.alignment_diagnostics,
            neighbor_jaccard_across_halves:
              splitHalf.neighbor_jaccard_across_halves,
            interpretation: splitHalf.interpretation,
          }
        : null,
      alignment_sensitivity: alignmentSensitivity
        ? {
            generated_at: alignmentSensitivity.generated_at,
            model: alignmentSensitivity.model,
            configuration: alignmentSensitivity.configuration,
            words: alignmentSensitivity.words,
            interpretation: alignmentSensitivity.interpretation,
          }
        : null,
      balanced_resampling: balancedResampling
        ? {
            generated_at: balancedResampling.generated_at,
            model: balancedResampling.model,
            configuration: balancedResampling.configuration,
            candidate_words: balancedResampling.candidate_words,
            replicate_support_count_by_target:
              balancedResampling.replicate_support_count_by_target,
            replicate_diagnostics: balancedResampling.replicate_diagnostics,
            words: balancedResampling.words,
            interpretation: balancedResampling.interpretation,
          }
        : null,
      held_out_documents: heldOutDocuments
        ? {
            generated_at: heldOutDocuments.generated_at,
            model: heldOutDocuments.model,
            configuration: heldOutDocuments.configuration,
            candidate_words: heldOutDocuments.candidate_words,
            fold_diagnostics: heldOutDocuments.fold_diagnostics,
            words: heldOutDocuments.words,
            interpretation: heldOutDocuments.interpretation,
          }
        : null,
      period_size: periodSize
        ? {
            generated_at: periodSize.generated_at,
            model: periodSize.model,
            configuration: periodSize.configuration,
            candidate_words: periodSize.candidate_words,
            run_diagnostics: periodSize.run_diagnostics,
            words: periodSize.words,
            interpretation: periodSize.interpretation,
          }
        : null,
      analyses: [
        {
          id: "semantic-atlas",
          label: "Aligned semantic atlas",
          status: artifactStatus(semantic),
          generated_at: semantic?.generated_at ?? null,
          model: semantic?.model ?? null,
          supported_words: wordCount(semantic),
          limitations:
            semantic?.limitations ??
            "Run `make semantic-sample` to build this artifact.",
        },
        {
          id: "distributional-atlas",
          label: "PPMI context distributions",
          status: artifactStatus(distributional),
          generated_at: distributional?.generated_at ?? null,
          model: "Sentence-window co-occurrence",
          supported_words: wordCount(distributional),
          limitations:
            distributional?.limitations ??
            "Run `make distributional-sample` to build this artifact.",
        },
        {
          id: "seed-stability",
          label: "Training seed sensitivity",
          status: artifactStatus(seedStability),
          generated_at: seedStability?.generated_at ?? null,
          model: seedStability?.model ?? null,
          supported_words: wordCount(seedStability),
          seeds:
            (seedStability?.configuration as JsonRecord | undefined)?.seeds ??
            null,
          limitations:
            seedStability?.interpretation ??
            "Run `make semantic-stability-sample` to build this artifact.",
        },
        {
          id: "split-half-stability",
          label: "Within-book split-half stability",
          status: artifactStatus(splitHalf),
          generated_at: splitHalf?.generated_at ?? null,
          model: splitHalf?.model ?? null,
          supported_words: Array.isArray(splitHalf?.candidate_words)
            ? splitHalf.candidate_words.length
            : null,
          repetitions:
            (splitHalf?.configuration as JsonRecord | undefined)
              ?.split_repetitions ?? null,
          transitions: splitHalf?.transitions ?? [],
          limitations:
            splitHalf?.interpretation ??
            "Run `make semantic-split-half-sample` to build this artifact.",
        },
        {
          id: "alignment-sensitivity",
          label: "Alignment anchor sensitivity",
          status: artifactStatus(alignmentSensitivity),
          generated_at: alignmentSensitivity?.generated_at ?? null,
          model: alignmentSensitivity?.model ?? null,
          supported_words:
            alignmentSensitivity &&
            typeof alignmentSensitivity.words === "object" &&
            alignmentSensitivity.words !== null
              ? Object.keys(alignmentSensitivity.words).length
              : null,
          repetitions:
            (alignmentSensitivity?.configuration as JsonRecord | undefined)
              ?.repetitions ?? null,
          limitations:
            alignmentSensitivity?.interpretation ??
            "Run `make semantic-alignment-sensitivity-sample` to build this artifact.",
        },
        {
          id: "balanced-resampling",
          label: "Balanced book resampling",
          status: artifactStatus(balancedResampling),
          generated_at: balancedResampling?.generated_at ?? null,
          model: balancedResampling?.model ?? null,
          supported_words:
            balancedResampling &&
            typeof balancedResampling.words === "object" &&
            balancedResampling.words !== null
              ? Object.keys(balancedResampling.words).length
              : null,
          repetitions:
            (balancedResampling?.configuration as JsonRecord | undefined)
              ?.repetitions ?? null,
          limitations:
            balancedResampling?.interpretation ??
            "Run `make semantic-balanced-resampling-sample` to build this artifact.",
        },
        {
          id: "held-out-documents",
          label: "Leave-one-book-out sensitivity",
          status: artifactStatus(heldOutDocuments),
          generated_at: heldOutDocuments?.generated_at ?? null,
          model: heldOutDocuments?.model ?? null,
          supported_words:
            heldOutDocuments &&
            typeof heldOutDocuments.words === "object" &&
            heldOutDocuments.words !== null
              ? Object.keys(heldOutDocuments.words).length
              : null,
          repetitions:
            (heldOutDocuments?.configuration as JsonRecord | undefined)
              ?.fold_count ?? null,
          limitations:
            heldOutDocuments?.interpretation ??
            "Run `make semantic-held-out-documents-sample` to build this artifact.",
        },
        {
          id: "period-size-sensitivity",
          label: "Semantic period-size sensitivity",
          status: artifactStatus(periodSize),
          generated_at: periodSize?.generated_at ?? null,
          model: periodSize?.model ?? null,
          supported_words:
            periodSize &&
            typeof periodSize.words === "object" &&
            periodSize.words !== null
              ? Object.keys(periodSize.words).length
              : null,
          repetitions:
            (periodSize?.configuration as JsonRecord | undefined)
              ?.repetitions_per_fraction ?? null,
          limitations:
            periodSize?.interpretation ??
            "Run `make semantic-period-size-sample` to build this artifact.",
        },
      ],
      caveat:
        "Artifacts are marked complete only when their recorded PG-19 metadata fingerprint matches the current starter. Version-unverified means an older artifact omitted that fingerprint. Local completion does not establish research validity, semantic change, or a hosted run state.",
    },
    { headers: { "cache-control": "no-store" } },
  );
}
