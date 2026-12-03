"use client";

import {
  ArrowLeft,
  ArrowRight,
  CircleCheck,
  CircleHelp,
  CircleX,
  Clock3,
  Download,
  FlaskConical,
  LoaderCircle,
  RefreshCw,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

type Alignment = {
  status: "complete" | "stale" | "not-built";
  generated_at: string | null;
  reference_period: string | null;
  anchor_count: number | null;
  diagnostics: {
    period: string;
    anchor_count: number;
    alignment_rmse: number;
    aligned_vocabulary_size: number;
    reference: boolean;
  }[];
};
type Model = {
  model: string;
  periods: {
    period: string;
    books: number;
    tokens: number;
    vocabulary_size: number;
    training_seconds: number;
  }[];
  training_seconds: number;
  alignment: Alignment;
};
type SplitSummary = {
  count: number;
  mean: number | null;
  sample_sd: number | null;
  minimum: number | null;
  maximum: number | null;
};
type ResamplingSummary = SplitSummary & {
  q10: number | null;
  q90: number | null;
  status: "supported" | "below-reliability-threshold" | "no-support";
};
type SplitTransition = {
  from: string;
  to: string;
  half_a_displacement: SplitSummary;
  half_b_displacement: SplitSummary;
  absolute_difference: SplitSummary;
  cross_half_spearman_rho: SplitSummary;
};
type Catalog = {
  dataset: {
    name: string;
    profile: string;
    source: string;
    revision: string;
    sample_rule: string;
    date_note: string;
    generated_at: string;
    metadata_sha256: string;
    dataset_fingerprint: string;
    book_count: number;
    token_count: number;
    periods: { period: string; books: number; tokens: number }[];
  };
  training: {
    status: string;
    generated_at: string;
    metadata_sha256: string;
    dataset_fingerprint: string;
    configuration: Record<string, number | string>;
    numerical_backend_check: {
      gensim_version: string;
      source_revision: string;
      negative_one_dot_product: string;
    } | null;
    models: Model[];
  };
  analyses: {
    id: string;
    label: string;
    status: string;
    generated_at: string | null;
    model: string | null;
    supported_words: number | null;
    seeds?: number[] | null;
    limitations: string;
  }[];
  semeval_2020: {
    benchmark: string;
    generated_at: string;
    corpus_periods: string[];
    target_count: number;
    configuration: { method: string; window_tokens_each_side: number };
    metrics: { subtask_2_spearman_rho: number; subtask_2_n: number };
    dataset_archive_sha256: string | null;
    interpretation: string;
  } | null;
  alignment_sensitivity: {
    generated_at: string;
    model: string;
    configuration: {
      repetitions: number;
      anchor_fraction_without_replacement: number;
      anchor_pool_size: number;
      subset_size: number;
    };
    words: Record<string, Record<string, SplitSummary>>;
    interpretation: string;
  } | null;
  balanced_resampling: {
    generated_at: string;
    model: string;
    configuration: {
      resampling_unit: string;
      sampling: string;
      repetitions: number;
      minimum_replicate_support: number;
      training_seed_held_fixed: number;
      neighbors_per_period: number;
    };
    candidate_words: string[];
    replicate_support_count_by_target: Record<string, number>;
    replicate_diagnostics: {
      replicate: number;
      sampled_book_support: Record<
        string,
        { sampled_books: string[]; unique_books: number; tokens: number }
      >;
      anchor_count: number;
      alignment_rmse_by_period: Record<string, number>;
      evaluated_targets: number;
    }[];
    words: Record<
      string,
      {
        transitions: {
          from: string;
          to: string;
          cosine_displacement: ResamplingSummary;
          neighbor_turnover: ResamplingSummary;
          raw_by_replicate: {
            replicate: number;
            cosine_displacement: number;
            neighbor_turnover: number;
          }[];
        }[];
      }
    >;
    interpretation: string;
  } | null;
  held_out_documents: {
    generated_at: string;
    model: string;
    configuration: {
      fold_method: string;
      fold_count: number;
      candidate_limit: number;
      minimum_anchor_frequency: number;
      minimum_replicate_support: number;
      training_seed_held_fixed: number;
    };
    candidate_words: string[];
    fold_diagnostics: {
      fold: number;
      held_out_book_id: string;
      period?: string;
      held_out_period?: string;
      held_out_split?: string;
      status: string;
      tokens_retained_in_period?: number;
      anchor_count?: number;
      alignment_rmse_by_period?: Record<string, number>;
      evaluated_targets?: number;
    }[];
    words: Record<
      string,
      {
        transitions: {
          from: string;
          to: string;
          held_out_displacement: ResamplingSummary;
          signed_delta: ResamplingSummary;
          absolute_delta: ResamplingSummary;
          neighbor_turnover: ResamplingSummary;
          raw_by_held_out_book: {
            fold: number;
            held_out_book_id: string;
            held_out_period: string;
            baseline_displacement: number;
            held_out_displacement: number;
            signed_delta: number;
            absolute_delta: number;
            neighbor_turnover: number;
          }[];
        }[];
      }
    >;
    interpretation: string;
  } | null;
  period_size: {
    generated_at: string;
    model: string;
    configuration: {
      fractions_of_each_book_sentences: number[];
      repetitions_per_fraction: number;
      minimum_replicate_support: number;
      training_seed_held_fixed: number;
      vector_dimensions: number;
    };
    candidate_words: string[];
    run_diagnostics: {
      fraction: number;
      repetition: number;
      status: string;
      anchor_count?: number;
      alignment_rmse_by_period?: Record<string, number>;
      period_support: Record<
        string,
        {
          books_in_sample: number;
          books_retained: number;
          sentences: number;
          tokens: number;
        }
      >;
      evaluated_targets?: number;
    }[];
    words: Record<
      string,
      {
        fractions: Record<
          string,
          {
            transitions: {
              from: string;
              to: string;
              sampled_displacement: ResamplingSummary;
              absolute_delta_from_full_sample: ResamplingSummary;
              raw_by_repetition: {
                repetition: number;
                baseline_displacement: number;
                sampled_displacement: number;
                absolute_delta: number;
              }[];
            }[];
          }
        >;
      }
    >;
    interpretation: string;
  } | null;
  split_half: {
    generated_at: string;
    candidate_count: number;
    configuration: {
      split_repetitions: number;
      training_seed_held_fixed: number;
      book_and_token_support: {
        split: number;
        books: { a: number; b: number };
        sentences: { a: number; b: number };
        tokens: { a: number; b: number };
        period_support: Record<
          string,
          {
            books: { a: number; b: number };
            sentences: { a: number; b: number };
            tokens: { a: number; b: number };
          }
        >;
      }[];
    };
    transitions: SplitTransition[];
    split_diagnostics: {
      split: number;
      evaluated_targets: number;
      mean_neighbor_jaccard: number | null;
    }[];
    alignment_diagnostics: {
      split: number;
      half: string;
      anchor_count: number;
      status: string;
      alignment_rmse_by_period?: Record<string, number>;
    }[];
    neighbor_jaccard_across_halves: SplitSummary;
    interpretation: string;
  } | null;
  runs: {
    run_id: string;
    experiment_id: string;
    label: string;
    command: string[];
    status: "running" | "completed" | "failed" | "interrupted";
    started_at: string;
    ended_at?: string;
    exit_code?: number;
    error?: string;
  }[];
  caveat: string;
};

function date(value: string | null | undefined) {
  if (!value) return "Not recorded";
  return (
    new Intl.DateTimeFormat("en", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "UTC",
    }).format(new Date(value)) + " UTC"
  );
}

function modelLabel(value: string) {
  return value
    .replaceAll("-", " ")
    .replace("word2vec", "Word2Vec")
    .replace("fasttext", "FastText")
    .replace("skipgram", "skip-gram")
    .replace("cbow", "CBOW");
}

function median(values: number[]) {
  if (!values.length) return null;
  const ordered = [...values].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2
    ? ordered[middle]
    : (ordered[middle - 1] + ordered[middle]) / 2;
}

function runStatus(status: Catalog["runs"][number]["status"]) {
  if (status === "completed")
    return {
      icon: <CircleCheck size={13} />,
      label: "Completed",
      className: "is-complete",
    };
  if (status === "failed")
    return {
      icon: <CircleX size={13} />,
      label: "Failed",
      className: "is-failed",
    };
  if (status === "interrupted")
    return {
      icon: <CircleHelp size={13} />,
      label: "Interrupted",
      className: "is-interrupted",
    };
  return {
    icon: <LoaderCircle size={13} />,
    label: "Running",
    className: "is-running",
  };
}

export default function ResearchPage() {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const exportManifest = () => {
    if (!catalog) return;
    const manifest = {
      format: "lexicon-atlas-research-manifest",
      schema_version: 1,
      exported_at: new Date().toISOString(),
      ...catalog,
      runs: catalog.runs.map(
        ({
          run_id,
          experiment_id,
          label,
          status,
          started_at,
          ended_at,
          exit_code,
        }) => ({
          run_id,
          experiment_id,
          label,
          status,
          started_at,
          ended_at: ended_at ?? null,
          exit_code: exit_code ?? null,
        }),
      ),
    };
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(manifest, null, 2)], {
        type: "application/json;charset=utf-8",
      }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `lexicon-atlas-research-${catalog.dataset.dataset_fingerprint.slice(0, 12)}.json`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  useEffect(() => {
    let active = true;
    fetch("/api/research", { cache: "no-store" })
      .then(async (response) => {
        const result = (await response.json()) as Catalog & { error?: string };
        if (!response.ok)
          throw new Error(
            result.error ?? "The research catalog could not be loaded.",
          );
        if (active) setCatalog(result);
      })
      .catch((reason: unknown) => {
        if (active)
          setError(
            reason instanceof Error
              ? reason.message
              : "The research catalog could not be loaded.",
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const alignmentTransitions = catalog?.alignment_sensitivity
    ? Object.keys(
        Object.values(catalog.alignment_sensitivity.words)[0] ?? {},
      ).map((transition) => {
        const summaries = Object.values(catalog.alignment_sensitivity!.words)
          .map((word) => word[transition])
          .filter((item): item is SplitSummary => Boolean(item));
        return {
          transition,
          targets: summaries.length,
          medianDisplacement: median(
            summaries.flatMap((item) =>
              item.mean === null ? [] : [item.mean],
            ),
          ),
          medianAnchorSd: median(
            summaries.flatMap((item) =>
              item.sample_sd === null ? [] : [item.sample_sd],
            ),
          ),
        };
      })
    : [];
  const resamplingTransitions = catalog?.balanced_resampling
    ? (
        Object.values(catalog.balanced_resampling.words)[0]?.transitions ?? []
      ).map((firstTransition) => {
        const estimates = Object.values(
          catalog.balanced_resampling!.words,
        ).flatMap((word) =>
          word.transitions.filter(
            (item) =>
              item.from === firstTransition.from &&
              item.to === firstTransition.to,
          ),
        );
        return {
          from: firstTransition.from,
          to: firstTransition.to,
          targets: estimates.filter(
            (item) => item.cosine_displacement.status === "supported",
          ).length,
          medianMean: median(
            estimates.flatMap((item) =>
              item.cosine_displacement.mean === null
                ? []
                : [item.cosine_displacement.mean],
            ),
          ),
          medianSd: median(
            estimates.flatMap((item) =>
              item.cosine_displacement.sample_sd === null
                ? []
                : [item.cosine_displacement.sample_sd],
            ),
          ),
          medianTurnoverSd: median(
            estimates.flatMap((item) =>
              item.neighbor_turnover.sample_sd === null
                ? []
                : [item.neighbor_turnover.sample_sd],
            ),
          ),
        };
      })
    : [];
  const heldOutTransitions = catalog?.held_out_documents
    ? (
        Object.values(catalog.held_out_documents.words)[0]?.transitions ?? []
      ).map((firstTransition) => {
        const estimates = Object.values(
          catalog.held_out_documents!.words,
        ).flatMap((word) =>
          word.transitions.filter(
            (item) =>
              item.from === firstTransition.from &&
              item.to === firstTransition.to,
          ),
        );
        return {
          from: firstTransition.from,
          to: firstTransition.to,
          targets: estimates.filter(
            (item) => item.absolute_delta.status === "supported",
          ).length,
          medianAbsDelta: median(
            estimates.flatMap((item) =>
              item.absolute_delta.mean === null
                ? []
                : [item.absolute_delta.mean],
            ),
          ),
          medianSd: median(
            estimates.flatMap((item) =>
              item.absolute_delta.sample_sd === null
                ? []
                : [item.absolute_delta.sample_sd],
            ),
          ),
        };
      })
    : [];
  const periodSizeCurves = catalog?.period_size
    ? catalog.period_size.configuration.fractions_of_each_book_sentences.flatMap(
        (fraction) => {
          const fractionKey = String(fraction);
          const transitions =
            Object.values(catalog.period_size!.words)[0]?.fractions[fractionKey]
              ?.transitions ?? [];
          return transitions.map((firstTransition) => {
            const estimates = Object.values(catalog.period_size!.words).flatMap(
              (word) =>
                word.fractions[fractionKey]?.transitions.filter(
                  (item) =>
                    item.from === firstTransition.from &&
                    item.to === firstTransition.to,
                ) ?? [],
            );
            return {
              fraction,
              from: firstTransition.from,
              to: firstTransition.to,
              targets: estimates.filter(
                (item) =>
                  item.absolute_delta_from_full_sample.status === "supported",
              ).length,
              medianDisplacement: median(
                estimates.flatMap((item) =>
                  item.sampled_displacement.mean === null
                    ? []
                    : [item.sampled_displacement.mean],
                ),
              ),
              medianDelta: median(
                estimates.flatMap((item) =>
                  item.absolute_delta_from_full_sample.mean === null
                    ? []
                    : [item.absolute_delta_from_full_sample.mean],
                ),
              ),
              medianSd: median(
                estimates.flatMap((item) =>
                  item.absolute_delta_from_full_sample.sample_sd === null
                    ? []
                    : [item.absolute_delta_from_full_sample.sample_sd],
                ),
              ),
            };
          });
        },
      )
    : [];
  const periodSizeSupport = catalog?.period_size
    ? catalog.period_size.configuration.fractions_of_each_book_sentences.map(
        (fraction) => {
          const runs = catalog.period_size!.run_diagnostics.filter(
            (run) => run.fraction === fraction,
          );
          const counts = runs.map((run) => run.anchor_count ?? 0);
          return {
            fraction,
            aligned: runs.filter((run) => run.status === "complete").length,
            total: runs.length,
            minimumAnchors: counts.length ? Math.min(...counts) : 0,
            maximumAnchors: counts.length ? Math.max(...counts) : 0,
          };
        },
      )
    : [];

  return (
    <main className="research-page" id="top">
      <header className="research-top">
        <Link href="/" className="back-link">
          <ArrowLeft size={15} /> Return to the observatory
        </Link>
        <span>
          LEXICON ATLAS <i>·</i> EXPERIMENT REGISTER
        </span>
        <Link href="/methodology#embeddings" className="research-method">
          Methods <ArrowRight size={13} />
        </Link>
      </header>
      <div className="research-wrap">
        <div className="research-kicker">
          <FlaskConical size={15} />
          <span>LOCAL RESEARCH RUNS</span>
          <i>ARTIFACT CATALOG</i>
        </div>
        <h1>
          Models, methods,
          <br />
          <em>and their record.</em>
        </h1>
        <p className="research-deck">
          A transparent register of the model and analysis outputs available in
          this workspace, with their configurations, coverage, and alignment
          diagnostics.
        </p>
        {catalog && (
          <button
            type="button"
            className="research-manifest-export"
            onClick={exportManifest}
          >
            <Download size={14} /> Export research manifest
          </button>
        )}
        {loading && (
          <div className="research-state">
            <RefreshCw size={16} /> Reading local experiment artifacts…
          </div>
        )}
        {error && (
          <div className="research-state research-error">
            <CircleHelp size={17} />
            <div>
              <strong>Research artifacts unavailable</strong>
              <p>{error}</p>
              <p>
                Build the local corpus and models with the commands in the
                README.
              </p>
            </div>
          </div>
        )}
        {catalog && (
          <>
            <section className="research-section dataset-strip">
              <div>
                <span className="research-eyebrow">DATASET VERSION</span>
                <h2>
                  {catalog.dataset.name} <i>·</i> {catalog.dataset.profile}
                </h2>
                <p>Artifact built {date(catalog.dataset.generated_at)}</p>
              </div>
              <div className="dataset-metrics">
                <div>
                  <strong>{catalog.dataset.book_count.toLocaleString()}</strong>
                  <span>books</span>
                </div>
                <div>
                  <strong>
                    {catalog.dataset.token_count.toLocaleString()}
                  </strong>
                  <span>tokens</span>
                </div>
                <div>
                  <strong>{catalog.dataset.periods.length}</strong>
                  <span>periods</span>
                </div>
              </div>
              <details className="research-hash">
                <summary>View dataset fingerprints</summary>
                <span>Metadata source</span>
                <code>{catalog.dataset.metadata_sha256}</code>
                <span>Selected sample and processing</span>
                <code>{catalog.dataset.dataset_fingerprint}</code>
              </details>
            </section>

            <section className="research-section">
              <div className="research-section-head">
                <div>
                  <span className="research-eyebrow">
                    01 / COMPLETED TRAINING
                  </span>
                  <h2>Period embedding models</h2>
                  <p>
                    Training manifest · {date(catalog.training.generated_at)} ·{" "}
                    {catalog.training.status} for current dataset
                  </p>
                </div>
                <Link href="/semantic-atlas">
                  Open semantic atlas <ArrowRight size={13} />
                </Link>
              </div>
              <div className="research-config">
                <span>
                  DIMENSIONS <b>{catalog.training.configuration.dimensions}</b>
                </span>
                <span>
                  WINDOW <b>{catalog.training.configuration.window}</b>
                </span>
                <span>
                  MIN COUNT <b>{catalog.training.configuration.min_count}</b>
                </span>
                <span>
                  EPOCHS <b>{catalog.training.configuration.epochs}</b>
                </span>
                <span>
                  WORKERS <b>{catalog.training.configuration.workers}</b>
                </span>
                <span>
                  SEED <b>{catalog.training.configuration.seed}</b>
                </span>
                <span>
                  NEGATIVE SAMPLES{" "}
                  <b>{catalog.training.configuration.negative_samples}</b>
                </span>
              </div>
              <div className="research-model-grid">
                {catalog.training.models.map((model) => (
                  <article className="research-model" key={model.model}>
                    <div className="research-model-title">
                      <div>
                        <span className="research-eyebrow">
                          EMBEDDING FAMILY
                        </span>
                        <h3>{modelLabel(model.model)}</h3>
                      </div>
                      <span className="research-state-pill">
                        {model.periods.length} periods
                      </span>
                    </div>
                    <div className="research-model-stats">
                      <div>
                        <strong>
                          {model.periods
                            .reduce(
                              (sum, item) => sum + item.vocabulary_size,
                              0,
                            )
                            .toLocaleString()}
                        </strong>
                        <span>period vocabulary sum</span>
                      </div>
                      <div>
                        <strong>{model.training_seconds.toFixed(1)}s</strong>
                        <span>total training time</span>
                      </div>
                      <div>
                        <strong>
                          {model.alignment.anchor_count?.toLocaleString() ??
                            "—"}
                        </strong>
                        <span>shared anchors</span>
                      </div>
                    </div>
                    <details className="research-diagnostics">
                      <summary>
                        {model.alignment.status === "complete"
                          ? `Alignment diagnostics · reference ${model.alignment.reference_period}`
                          : model.alignment.status === "stale"
                            ? "Alignment stale · sample changed"
                            : "Alignment not built"}
                      </summary>
                      {model.alignment.status === "complete" ? (
                        <div className="research-table-wrap">
                          <table>
                            <thead>
                              <tr>
                                <th>Period</th>
                                <th>Books</th>
                                <th>Tokens</th>
                                <th>Vocabulary</th>
                                <th>Anchors</th>
                                <th>Alignment RMSE</th>
                              </tr>
                            </thead>
                            <tbody>
                              {model.periods.map((period) => {
                                const diagnostic =
                                  model.alignment.diagnostics.find(
                                    (entry) => entry.period === period.period,
                                  );
                                return (
                                  <tr key={period.period}>
                                    <th scope="row">
                                      {period.period}
                                      {diagnostic?.reference
                                        ? " · reference"
                                        : ""}
                                    </th>
                                    <td>{period.books}</td>
                                    <td>{period.tokens.toLocaleString()}</td>
                                    <td>
                                      {period.vocabulary_size.toLocaleString()}
                                    </td>
                                    <td>{diagnostic?.anchor_count ?? "—"}</td>
                                    <td>
                                      {diagnostic?.alignment_rmse.toFixed(4) ??
                                        "—"}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <p>
                          {model.alignment.status === "stale"
                            ? "Run `make semantic-sample` to rebuild alignments for the current dataset fingerprint."
                            : "Run semantic alignment for this model family to create its diagnostics."}
                        </p>
                      )}
                    </details>
                  </article>
                ))}
              </div>
            </section>

            <section className="research-section">
              <div className="research-section-head">
                <div>
                  <span className="research-eyebrow">
                    02 / EXECUTION HISTORY
                  </span>
                  <h2>Pipeline runs</h2>
                  <p>
                    Make-target executions recorded by the local pipeline
                    wrapper.
                  </p>
                </div>
                <span className="research-run-count">
                  {catalog.runs.length} recent runs
                </span>
              </div>
              {catalog.runs.length ? (
                <div className="research-run-list">
                  {catalog.runs.map((run) => {
                    const status = runStatus(run.status);
                    return (
                      <article className="research-run" key={run.run_id}>
                        <div
                          className={`research-run-status ${status.className}`}
                        >
                          {status.icon}
                          <span>{status.label}</span>
                        </div>
                        <div className="research-run-main">
                          <h3>{run.label}</h3>
                          <span>
                            {run.experiment_id} · started {date(run.started_at)}
                            {run.ended_at
                              ? ` · finished ${date(run.ended_at)}`
                              : ""}
                          </span>
                          <code>{run.command.join(" ")}</code>
                          {run.error && <p>{run.error}</p>}
                        </div>
                        {run.exit_code !== undefined && (
                          <span className="research-run-exit">
                            EXIT {run.exit_code}
                          </span>
                        )}
                      </article>
                    );
                  })}
                </div>
              ) : (
                <p className="research-empty-runs">
                  <Clock3 size={14} /> No tracked Make-target executions yet.
                  Existing artifacts remain listed below; new runs will appear
                  here.
                </p>
              )}
            </section>

            <section className="research-section">
              <div className="research-section-head">
                <div>
                  <span className="research-eyebrow">
                    03 / ANALYSIS ARTIFACTS
                  </span>
                  <h2>Analysis outputs</h2>
                  <p>
                    Current outputs are version-checked against the selected
                    PG-19 metadata when the artifact records its fingerprint.
                  </p>
                </div>
              </div>
              <div className="research-analysis-grid">
                {catalog.analyses.map((analysis) => (
                  <article className="research-analysis" key={analysis.id}>
                    <div className="research-analysis-top">
                      <span
                        className={`research-state-pill ${analysis.status === "complete" ? "is-complete" : ""}`}
                      >
                        {analysis.status === "complete"
                          ? "Ready · version matched"
                          : analysis.status === "stale"
                            ? "Stale · rebuild required"
                            : analysis.status === "version-unverified"
                              ? "Version unverified"
                              : "Not built"}
                      </span>
                      <span className="research-eyebrow">
                        {analysis.model ?? "ANALYSIS"}
                      </span>
                    </div>
                    <h3>{analysis.label}</h3>
                    <div className="research-analysis-meta">
                      <span>
                        {analysis.supported_words?.toLocaleString() ?? "—"}{" "}
                        supported words
                      </span>
                      <span>{date(analysis.generated_at)}</span>
                      {analysis.seeds && (
                        <span>Seeds {analysis.seeds.join(", ")}</span>
                      )}
                    </div>
                    <p>{analysis.limitations}</p>
                    {analysis.id === "semantic-atlas" && (
                      <Link href="/semantic-atlas">
                        Inspect semantic results <ArrowRight size={12} />
                      </Link>
                    )}
                    {analysis.id === "distributional-atlas" && (
                      <Link href="/semantic-atlas">
                        Compare context distributions <ArrowRight size={12} />
                      </Link>
                    )}
                  </article>
                ))}
              </div>
            </section>

            <section className="research-section">
              <div className="research-section-head">
                <div>
                  <span className="research-eyebrow">
                    EXTERNAL BENCHMARK · KEPT SEPARATE
                  </span>
                  <h2>SemEval-2020 Task 1 · English</h2>
                  <p>
                    {catalog.semeval_2020
                      ? `Local evaluation built ${date(catalog.semeval_2020.generated_at)} · ${catalog.semeval_2020.target_count} annotated targets · ${catalog.semeval_2020.corpus_periods.join(" and ")}`
                      : "No local SemEval artifact. Obtain the official English package, then run `make semeval-2020-sample`."}
                  </p>
                </div>
                {catalog.semeval_2020 && (
                  <a
                    href="https://aclanthology.org/2020.semeval-1.1/"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Task paper <ArrowRight size={13} />
                  </a>
                )}
              </div>
              {catalog.semeval_2020 && (
                <>
                  <div className="research-split-summary">
                    <div>
                      <strong>
                        {catalog.semeval_2020.metrics.subtask_2_spearman_rho.toFixed(
                          3,
                        )}
                      </strong>
                      <span>
                        Subtask 2 Spearman ρ · n=
                        {catalog.semeval_2020.metrics.subtask_2_n}
                      </span>
                    </div>
                    <div>
                      <strong>
                        {
                          catalog.semeval_2020.configuration
                            .window_tokens_each_side
                        }
                      </strong>
                      <span>tokens per side in symmetric context window</span>
                    </div>
                    <div>
                      <strong>JSD</strong>
                      <span>target-centered lemma context counts</span>
                    </div>
                  </div>
                  <p className="research-split-caveat">
                    {catalog.semeval_2020.interpretation} This external
                    CCOHA-derived benchmark is not combined with PG-19 findings.{" "}
                    <a
                      href="https://www.ims.uni-stuttgart.de/en/research/resources/corpora/sem-eval-ulscd/"
                      target="_blank"
                      rel="noreferrer"
                    >
                      Official dataset and access terms
                    </a>
                    . Archive SHA-256:{" "}
                    <code>
                      {catalog.semeval_2020.dataset_archive_sha256 ??
                        "not recorded"}
                    </code>
                  </p>
                </>
              )}
            </section>

            <section className="research-section research-repro">
              <div>
                <span className="research-eyebrow">
                  04 / NUMERICAL AND PROVENANCE CHECK
                </span>
                <h2>Reproducibility record</h2>
                <p>
                  Backend guard{" "}
                  {catalog.training.numerical_backend_check
                    ?.negative_one_dot_product === "passed"
                    ? "passed"
                    : "not passed"}
                  . Gensim{" "}
                  {catalog.training.numerical_backend_check?.gensim_version ??
                    "unknown"}{" "}
                  · source revision{" "}
                  {catalog.training.numerical_backend_check?.source_revision ??
                    "not recorded"}
                </p>
                <p>
                  Training and selected-sample fingerprints{" "}
                  {catalog.training.dataset_fingerprint ===
                  catalog.dataset.dataset_fingerprint
                    ? "match"
                    : "do not match"}
                  . Each artifact remains local to this workspace.
                </p>
              </div>
              <div className="research-caveat">
                <CircleHelp size={16} />
                <p>{catalog.caveat}</p>
              </div>
            </section>
            {catalog.split_half && (
              <section className="research-section">
                <div className="research-section-head">
                  <div>
                    <span className="research-eyebrow">
                      05 / SPLIT-HALF CORPUS SENSITIVITY
                    </span>
                    <h2>Does the sentence partition change the estimate?</h2>
                    <p>
                      {catalog.split_half.candidate_count} eligible words ·{" "}
                      {catalog.split_half.configuration.split_repetitions}{" "}
                      deterministic partitions · fixed training seed{" "}
                      {
                        catalog.split_half.configuration
                          .training_seed_held_fixed
                      }{" "}
                      · built {date(catalog.split_half.generated_at)}
                    </p>
                  </div>
                </div>
                <div className="research-split-summary">
                  <div>
                    <strong>
                      {catalog.split_half.neighbor_jaccard_across_halves.mean?.toFixed(
                        3,
                      ) ?? "—"}
                    </strong>
                    <span>mean top-neighbor Jaccard across halves</span>
                  </div>
                  <div>
                    <strong>
                      {catalog.split_half.neighbor_jaccard_across_halves.count.toLocaleString()}
                    </strong>
                    <span>word-period comparisons</span>
                  </div>
                  <div>
                    <strong>
                      {catalog.split_half.split_diagnostics.length}
                    </strong>
                    <span>completed split repetitions</span>
                  </div>
                </div>
                <div className="research-table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Transition</th>
                        <th>Half A drift</th>
                        <th>Half B drift</th>
                        <th>Absolute difference</th>
                        <th>Cross-half Spearman ρ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {catalog.split_half.transitions.map((item) => (
                        <tr key={item.from}>
                          <th scope="row">
                            {item.from} → {item.to}
                          </th>
                          <td>
                            {item.half_a_displacement.mean?.toFixed(3) ?? "—"} ±{" "}
                            {item.half_a_displacement.sample_sd?.toFixed(3) ??
                              "—"}
                          </td>
                          <td>
                            {item.half_b_displacement.mean?.toFixed(3) ?? "—"} ±{" "}
                            {item.half_b_displacement.sample_sd?.toFixed(3) ??
                              "—"}
                          </td>
                          <td>
                            {item.absolute_difference.mean?.toFixed(3) ?? "—"} ±{" "}
                            {item.absolute_difference.sample_sd?.toFixed(3) ??
                              "—"}
                          </td>
                          <td>
                            {item.cross_half_spearman_rho.mean?.toFixed(3) ??
                              "—"}{" "}
                            ±{" "}
                            {item.cross_half_spearman_rho.sample_sd?.toFixed(
                              3,
                            ) ?? "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <details className="research-diagnostics research-split-counts">
                  <summary>
                    Inspect sentence and token balance by partition
                  </summary>
                  <div className="research-table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Split</th>
                          <th>Books in A / B</th>
                          <th>Sentences in A / B</th>
                          <th>Tokens in A / B</th>
                          <th>Words scored</th>
                          <th>Neighbor Jaccard</th>
                        </tr>
                      </thead>
                      <tbody>
                        {catalog.split_half.configuration.book_and_token_support.map(
                          (item, index) => (
                            <tr key={item.split}>
                              <th scope="row">{item.split + 1}</th>
                              <td>
                                {item.books.a} / {item.books.b}
                              </td>
                              <td>
                                {item.sentences.a.toLocaleString()} /{" "}
                                {item.sentences.b.toLocaleString()}
                              </td>
                              <td>
                                {item.tokens.a.toLocaleString()} /{" "}
                                {item.tokens.b.toLocaleString()}
                              </td>
                              <td>
                                {catalog.split_half?.split_diagnostics[index]
                                  ?.evaluated_targets ?? 0}
                              </td>
                              <td>
                                {catalog.split_half?.split_diagnostics[
                                  index
                                ]?.mean_neighbor_jaccard?.toFixed(3) ?? "—"}
                              </td>
                            </tr>
                          ),
                        )}
                      </tbody>
                    </table>
                  </div>
                </details>
                <details className="research-diagnostics research-split-counts">
                  <summary>Inspect support by period</summary>
                  <div className="research-table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Split</th>
                          <th>Period</th>
                          <th>Books A / B</th>
                          <th>Sentences A / B</th>
                          <th>Tokens A / B</th>
                        </tr>
                      </thead>
                      <tbody>
                        {catalog.split_half.configuration.book_and_token_support.flatMap(
                          (split) =>
                            Object.entries(split.period_support).map(
                              ([period, support]) => (
                                <tr key={`${split.split}-${period}`}>
                                  <th scope="row">{split.split + 1}</th>
                                  <td>{period}</td>
                                  <td>
                                    {support.books.a} / {support.books.b}
                                  </td>
                                  <td>
                                    {support.sentences.a.toLocaleString()} /{" "}
                                    {support.sentences.b.toLocaleString()}
                                  </td>
                                  <td>
                                    {support.tokens.a.toLocaleString()} /{" "}
                                    {support.tokens.b.toLocaleString()}
                                  </td>
                                </tr>
                              ),
                            ),
                        )}
                      </tbody>
                    </table>
                  </div>
                </details>
                <details className="research-diagnostics research-split-counts">
                  <summary>
                    Inspect alignment anchors and residuals by half
                  </summary>
                  <div className="research-table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Split</th>
                          <th>Half</th>
                          <th>Anchors</th>
                          <th>Status</th>
                          <th>Mean alignment RMSE</th>
                        </tr>
                      </thead>
                      <tbody>
                        {catalog.split_half.alignment_diagnostics.map(
                          (item) => {
                            const residuals = Object.values(
                              item.alignment_rmse_by_period ?? {},
                            );
                            const meanResidual = residuals.length
                              ? residuals.reduce(
                                  (sum, value) => sum + value,
                                  0,
                                ) / residuals.length
                              : null;
                            return (
                              <tr key={`${item.split}-${item.half}`}>
                                <th scope="row">{item.split + 1}</th>
                                <td>{item.half.toUpperCase()}</td>
                                <td>{item.anchor_count.toLocaleString()}</td>
                                <td>{item.status}</td>
                                <td>{meanResidual?.toFixed(4) ?? "—"}</td>
                              </tr>
                            );
                          },
                        )}
                      </tbody>
                    </table>
                  </div>
                </details>
                <p className="research-split-caveat">
                  {catalog.split_half.interpretation}
                </p>
              </section>
            )}
            {catalog.alignment_sensitivity && (
              <section className="research-section">
                <div className="research-section-head">
                  <div>
                    <span className="research-eyebrow">
                      06 / ALIGNMENT ANCHOR SENSITIVITY
                    </span>
                    <h2>How much do selected anchors matter?</h2>
                    <p>
                      {Object.keys(catalog.alignment_sensitivity.words).length}{" "}
                      eligible targets ·{" "}
                      {catalog.alignment_sensitivity.configuration.repetitions}{" "}
                      deterministic subsets of{" "}
                      {catalog.alignment_sensitivity.configuration.subset_size}{" "}
                      /{" "}
                      {
                        catalog.alignment_sensitivity.configuration
                          .anchor_pool_size
                      }{" "}
                      shared anchors · built{" "}
                      {date(catalog.alignment_sensitivity.generated_at)}
                    </p>
                  </div>
                </div>
                <div className="research-table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Transition</th>
                        <th>Median target displacement</th>
                        <th>Median across-target anchor subset SD</th>
                        <th>Targets</th>
                      </tr>
                    </thead>
                    <tbody>
                      {alignmentTransitions.map((item) => (
                        <tr key={item.transition}>
                          <th scope="row">
                            {item.transition.replace("->", " → ")}
                          </th>
                          <td>{item.medianDisplacement?.toFixed(3) ?? "—"}</td>
                          <td>{item.medianAnchorSd?.toFixed(4) ?? "—"}</td>
                          <td>{item.targets}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <details className="research-diagnostics">
                  <summary>Inspect target-level alignment sensitivity</summary>
                  <div className="research-table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Target</th>
                          <th>Transition</th>
                          <th>Mean displacement</th>
                          <th>Sample SD across anchor subsets</th>
                          <th>Observed range</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(
                          catalog.alignment_sensitivity.words,
                        ).flatMap(([word, transitions]) =>
                          Object.entries(transitions).map(
                            ([transition, score]) => (
                              <tr key={`${word}-${transition}`}>
                                <th scope="row">{word}</th>
                                <td>{transition.replace("->", " → ")}</td>
                                <td>{score.mean?.toFixed(4) ?? "—"}</td>
                                <td>{score.sample_sd?.toFixed(4) ?? "—"}</td>
                                <td>
                                  {score.minimum?.toFixed(4) ?? "—"}–
                                  {score.maximum?.toFixed(4) ?? "—"}
                                </td>
                              </tr>
                            ),
                          ),
                        )}
                      </tbody>
                    </table>
                  </div>
                </details>
                <p className="research-split-caveat">
                  {catalog.alignment_sensitivity.interpretation}
                </p>
              </section>
            )}
            {catalog.balanced_resampling && (
              <section className="research-section">
                <div className="research-section-head">
                  <div>
                    <span className="research-eyebrow">
                      07 / BALANCED BOOK RESAMPLING
                    </span>
                    <h2>
                      How much does the selected book sample change the
                      estimate?
                    </h2>
                    <p>
                      {catalog.balanced_resampling.candidate_words.length}{" "}
                      baseline candidates ·{" "}
                      {catalog.balanced_resampling.configuration.repetitions}{" "}
                      stratified book resamples · summaries require{" "}
                      {
                        catalog.balanced_resampling.configuration
                          .minimum_replicate_support
                      }{" "}
                      supported replicates · fixed training seed{" "}
                      {
                        catalog.balanced_resampling.configuration
                          .training_seed_held_fixed
                      }{" "}
                      · built {date(catalog.balanced_resampling.generated_at)}
                    </p>
                  </div>
                </div>
                <div className="research-table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Transition</th>
                        <th>Median target displacement</th>
                        <th>Median across-target resample SD</th>
                        <th>Median turnover SD</th>
                        <th>Targets</th>
                      </tr>
                    </thead>
                    <tbody>
                      {resamplingTransitions.map((item) => (
                        <tr key={item.from}>
                          <th scope="row">
                            {item.from} → {item.to}
                          </th>
                          <td>{item.medianMean?.toFixed(3) ?? "—"}</td>
                          <td>{item.medianSd?.toFixed(3) ?? "—"}</td>
                          <td>{item.medianTurnoverSd?.toFixed(3) ?? "—"}</td>
                          <td>{item.targets}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <details className="research-diagnostics">
                  <summary>
                    Inspect book draws, period support, and alignment fit
                  </summary>
                  <div className="research-table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Replicate</th>
                          <th>Period</th>
                          <th>Books sampled</th>
                          <th>Unique books</th>
                          <th>Tokens</th>
                          <th>Anchors</th>
                          <th>Alignment RMSE</th>
                          <th>Supported targets</th>
                        </tr>
                      </thead>
                      <tbody>
                        {catalog.balanced_resampling.replicate_diagnostics.flatMap(
                          (replicate) =>
                            Object.entries(replicate.sampled_book_support).map(
                              ([period, support]) => (
                                <tr key={`${replicate.replicate}-${period}`}>
                                  <th scope="row">{replicate.replicate + 1}</th>
                                  <td>{period}</td>
                                  <td>{support.sampled_books.join(", ")}</td>
                                  <td>{support.unique_books}</td>
                                  <td>{support.tokens.toLocaleString()}</td>
                                  <td>{replicate.anchor_count}</td>
                                  <td>
                                    {replicate.alignment_rmse_by_period[
                                      period
                                    ]?.toFixed(4) ?? "—"}
                                  </td>
                                  <td>{replicate.evaluated_targets}</td>
                                </tr>
                              ),
                            ),
                        )}
                      </tbody>
                    </table>
                  </div>
                </details>
                <details className="research-diagnostics">
                  <summary>
                    Inspect target-level displacement and support
                  </summary>
                  <div className="research-table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Target</th>
                          <th>Transition</th>
                          <th>Replicates</th>
                          <th>Summary status</th>
                          <th>Mean displacement</th>
                          <th>Empirical 10th–90th percentile</th>
                          <th>Sample SD</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(
                          catalog.balanced_resampling.words,
                        ).flatMap(([word, value]) =>
                          value.transitions.map((item) => (
                            <tr key={`${word}-${item.from}`}>
                              <th scope="row">{word}</th>
                              <td>
                                {item.from} → {item.to}
                              </td>
                              <td>
                                {item.cosine_displacement.count}/
                                {
                                  catalog.balanced_resampling?.configuration
                                    .repetitions
                                }
                              </td>
                              <td>{item.cosine_displacement.status}</td>
                              <td>
                                {item.cosine_displacement.mean?.toFixed(4) ??
                                  "—"}
                              </td>
                              <td>
                                {item.cosine_displacement.q10?.toFixed(4) ??
                                  "—"}
                                –
                                {item.cosine_displacement.q90?.toFixed(4) ??
                                  "—"}
                              </td>
                              <td>
                                {item.cosine_displacement.sample_sd?.toFixed(
                                  4,
                                ) ?? "—"}
                              </td>
                            </tr>
                          )),
                        )}
                      </tbody>
                    </table>
                  </div>
                </details>
                <p className="research-split-caveat">
                  {catalog.balanced_resampling.configuration.sampling}. Results
                  below the replicate-support threshold retain raw measurements
                  but withhold summaries. These are coarse empirical resampling
                  distributions, not calibrated confidence intervals or
                  significance tests.{" "}
                  {catalog.balanced_resampling.interpretation}
                </p>
              </section>
            )}
            {catalog.held_out_documents && (
              <section className="research-section">
                <div className="research-section-head">
                  <div>
                    <span className="research-eyebrow">
                      08 / HELD-OUT DOCUMENT SENSITIVITY
                    </span>
                    <h2>What changes when one book is omitted?</h2>
                    <p>
                      {catalog.held_out_documents.candidate_words.length}{" "}
                      baseline candidates ·{" "}
                      {catalog.held_out_documents.configuration.fold_count}{" "}
                      leave-one-book-out folds · fixed training seed{" "}
                      {
                        catalog.held_out_documents.configuration
                          .training_seed_held_fixed
                      }{" "}
                      · summaries require{" "}
                      {
                        catalog.held_out_documents.configuration
                          .minimum_replicate_support
                      }{" "}
                      folds · built{" "}
                      {date(catalog.held_out_documents.generated_at)}
                    </p>
                  </div>
                </div>
                <div className="research-table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Transition</th>
                        <th>Median absolute displacement change</th>
                        <th>Median across-target fold SD</th>
                        <th>Targets meeting support</th>
                      </tr>
                    </thead>
                    <tbody>
                      {heldOutTransitions.map((item) => (
                        <tr key={item.from}>
                          <th scope="row">
                            {item.from} → {item.to}
                          </th>
                          <td>{item.medianAbsDelta?.toFixed(3) ?? "—"}</td>
                          <td>{item.medianSd?.toFixed(3) ?? "—"}</td>
                          <td>{item.targets}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <details className="research-diagnostics">
                  <summary>
                    Inspect held-out books, retained tokens, and alignment fit
                  </summary>
                  <div className="research-table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Fold</th>
                          <th>Book ID</th>
                          <th>Held-out period</th>
                          <th>Official split</th>
                          <th>Status</th>
                          <th>Tokens retained</th>
                          <th>Anchors</th>
                          <th>Mean alignment RMSE</th>
                          <th>Targets</th>
                        </tr>
                      </thead>
                      <tbody>
                        {catalog.held_out_documents.fold_diagnostics.map(
                          (fold) => {
                            const residuals = Object.values(
                              fold.alignment_rmse_by_period ?? {},
                            );
                            const meanResidual = residuals.length
                              ? residuals.reduce(
                                  (sum, value) => sum + value,
                                  0,
                                ) / residuals.length
                              : null;
                            return (
                              <tr key={fold.fold}>
                                <th scope="row">{fold.fold + 1}</th>
                                <td>{fold.held_out_book_id}</td>
                                <td>
                                  {fold.held_out_period ?? fold.period ?? "—"}
                                </td>
                                <td>{fold.held_out_split ?? "—"}</td>
                                <td>{fold.status}</td>
                                <td>
                                  {fold.tokens_retained_in_period?.toLocaleString() ??
                                    "—"}
                                </td>
                                <td>
                                  {fold.anchor_count?.toLocaleString() ?? "—"}
                                </td>
                                <td>{meanResidual?.toFixed(4) ?? "—"}</td>
                                <td>{fold.evaluated_targets ?? 0}</td>
                              </tr>
                            );
                          },
                        )}
                      </tbody>
                    </table>
                  </div>
                </details>
                <details className="research-diagnostics">
                  <summary>
                    Inspect target-level held-out estimates and support
                  </summary>
                  <div className="research-table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Target</th>
                          <th>Transition</th>
                          <th>Held-out folds</th>
                          <th>Summary status</th>
                          <th>Median abs. change</th>
                          <th>Empirical 10th–90th percentile</th>
                          <th>Sample SD</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(
                          catalog.held_out_documents.words,
                        ).flatMap(([word, value]) =>
                          value.transitions.map((item) => (
                            <tr key={`${word}-${item.from}`}>
                              <th scope="row">{word}</th>
                              <td>
                                {item.from} → {item.to}
                              </td>
                              <td>
                                {item.absolute_delta.count}/
                                {
                                  catalog.held_out_documents?.configuration
                                    .fold_count
                                }
                              </td>
                              <td>{item.absolute_delta.status}</td>
                              <td>
                                {item.absolute_delta.mean?.toFixed(4) ?? "—"}
                              </td>
                              <td>
                                {item.absolute_delta.q10?.toFixed(4) ?? "—"}–
                                {item.absolute_delta.q90?.toFixed(4) ?? "—"}
                              </td>
                              <td>
                                {item.absolute_delta.sample_sd?.toFixed(4) ??
                                  "—"}
                              </td>
                            </tr>
                          )),
                        )}
                      </tbody>
                    </table>
                  </div>
                </details>
                <p className="research-split-caveat">
                  Each fold removes one book from its own period and retrains
                  only that period model. This is omission sensitivity, not a
                  predictive held-out test.{" "}
                  {catalog.held_out_documents.interpretation}
                </p>
              </section>
            )}
            {catalog.period_size && (
              <section className="research-section">
                <div className="research-section-head">
                  <div>
                    <span className="research-eyebrow">
                      09 / PERIOD-SIZE SENSITIVITY
                    </span>
                    <h2>How does training volume affect displacement?</h2>
                    <p>
                      {catalog.period_size.candidate_words.length} baseline
                      candidates ·{" "}
                      {catalog.period_size.configuration.fractions_of_each_book_sentences
                        .map((value) => `${Math.round(value * 100)}%`)
                        .join(" · ")}{" "}
                      sentence-volume levels ·{" "}
                      {
                        catalog.period_size.configuration
                          .repetitions_per_fraction
                      }{" "}
                      repetitions each · fixed seed{" "}
                      {
                        catalog.period_size.configuration
                          .training_seed_held_fixed
                      }
                    </p>
                  </div>
                </div>
                <div className="research-split-summary">
                  {periodSizeSupport.map((item) => (
                    <div key={item.fraction}>
                      <strong>
                        {item.aligned}/{item.total}
                      </strong>
                      <span>
                        {Math.round(item.fraction * 100)}% runs aligned ·{" "}
                        {item.minimumAnchors}–{item.maximumAnchors} anchors
                        (need{" "}
                        {catalog.period_size!.configuration.vector_dimensions +
                          1}
                        )
                      </span>
                    </div>
                  ))}
                </div>
                <div className="research-table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Sampled volume</th>
                        <th>Transition</th>
                        <th>Median displacement</th>
                        <th>Median absolute change from full sample</th>
                        <th>Targets meeting support</th>
                      </tr>
                    </thead>
                    <tbody>
                      {periodSizeCurves.map((item) => (
                        <tr key={`${item.fraction}-${item.from}`}>
                          <th scope="row">
                            {Math.round(item.fraction * 100)}%
                          </th>
                          <td>
                            {item.from} → {item.to}
                          </td>
                          <td>{item.medianDisplacement?.toFixed(3) ?? "—"}</td>
                          <td>{item.medianDelta?.toFixed(3) ?? "—"}</td>
                          <td>{item.targets}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <details className="research-diagnostics">
                  <summary>
                    Inspect sentence, token, book, and alignment support
                  </summary>
                  <div className="research-table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Sample</th>
                          <th>Repeat</th>
                          <th>Period</th>
                          <th>Books retained / sampled</th>
                          <th>Sentences</th>
                          <th>Tokens</th>
                          <th>Anchors</th>
                          <th>Alignment RMSE</th>
                          <th>Targets</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {catalog.period_size.run_diagnostics.flatMap((run) =>
                          Object.entries(run.period_support).map(
                            ([period, support]) => (
                              <tr
                                key={`${run.fraction}-${run.repetition}-${period}`}
                              >
                                <th scope="row">
                                  {Math.round(run.fraction * 100)}%
                                </th>
                                <td>{run.repetition + 1}</td>
                                <td>{period}</td>
                                <td>
                                  {support.books_retained}/
                                  {support.books_in_sample}
                                </td>
                                <td>{support.sentences.toLocaleString()}</td>
                                <td>{support.tokens.toLocaleString()}</td>
                                <td>
                                  {run.anchor_count?.toLocaleString() ?? "—"}
                                </td>
                                <td>
                                  {run.alignment_rmse_by_period?.[
                                    period
                                  ]?.toFixed(4) ?? "—"}
                                </td>
                                <td>{run.evaluated_targets ?? 0}</td>
                                <td>{run.status}</td>
                              </tr>
                            ),
                          ),
                        )}
                      </tbody>
                    </table>
                  </div>
                </details>
                <details className="research-diagnostics">
                  <summary>Inspect target-level volume sensitivity</summary>
                  <div className="research-table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Target</th>
                          <th>Volume</th>
                          <th>Transition</th>
                          <th>Replicates</th>
                          <th>Status</th>
                          <th>Median absolute change</th>
                          <th>Empirical 10th–90th percentile</th>
                          <th>Sample SD</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(catalog.period_size.words).flatMap(
                          ([word, analysis]) =>
                            Object.entries(analysis.fractions).flatMap(
                              ([fraction, result]) =>
                                result.transitions.map((item) => (
                                  <tr key={`${word}-${fraction}-${item.from}`}>
                                    <th scope="row">{word}</th>
                                    <td>
                                      {Math.round(Number(fraction) * 100)}%
                                    </td>
                                    <td>
                                      {item.from} → {item.to}
                                    </td>
                                    <td>
                                      {
                                        item.absolute_delta_from_full_sample
                                          .count
                                      }
                                      /
                                      {
                                        catalog.period_size?.configuration
                                          .repetitions_per_fraction
                                      }
                                    </td>
                                    <td>
                                      {
                                        item.absolute_delta_from_full_sample
                                          .status
                                      }
                                    </td>
                                    <td>
                                      {item.absolute_delta_from_full_sample.mean?.toFixed(
                                        4,
                                      ) ?? "—"}
                                    </td>
                                    <td>
                                      {item.absolute_delta_from_full_sample.q10?.toFixed(
                                        4,
                                      ) ?? "—"}
                                      –
                                      {item.absolute_delta_from_full_sample.q90?.toFixed(
                                        4,
                                      ) ?? "—"}
                                    </td>
                                    <td>
                                      {item.absolute_delta_from_full_sample.sample_sd?.toFixed(
                                        4,
                                      ) ?? "—"}
                                    </td>
                                  </tr>
                                )),
                            ),
                        )}
                      </tbody>
                    </table>
                  </div>
                </details>
                <p className="research-split-caveat">
                  Each scale uses deterministic nested sentence samples within
                  each book and holds the book mix, seed, and model settings
                  fixed where coverage permits. The empirical spread across
                  three repetitions is coarse and is not a calibrated interval.{" "}
                  {catalog.period_size.interpretation}
                </p>
              </section>
            )}
          </>
        )}
        <footer className="research-footer">
          <Link href="/">
            <ArrowLeft size={13} /> Back to the word observatory
          </Link>
          <span>Local artifacts · no hosted run state is implied</span>
        </footer>
      </div>
    </main>
  );
}
