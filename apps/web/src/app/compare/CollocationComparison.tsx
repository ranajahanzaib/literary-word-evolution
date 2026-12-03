"use client";

import { useEffect, useMemo, useState } from "react";

type Evidence = { book_id: string; title: string; year: number; text: string };
type Collocation = {
  word: string;
  cooccurrence_sentences: number;
  word_sentences: number;
  context_word_sentences: number;
  pmi: number;
  positive_pmi: number;
  normalized_pmi: number;
  books_containing: number;
  evidence: Evidence[];
};
type PeriodResult = {
  period: string;
  window_tokens: number;
  sentence_count: number;
  word_sentences: number;
  collocations: Collocation[];
};
type Response = {
  word: string;
  metric: string;
  minimum_cooccurrence_sentences: number;
  periods: PeriodResult[];
  error?: string;
};

export default function CollocationComparison({
  words,
  period,
  datasetFingerprint,
}: {
  words: string[];
  period: string;
  datasetFingerprint: string;
}) {
  const key = `${words.join("|")}:${period}`;
  const [loaded, setLoaded] = useState<{
    key: string;
    results?: (Response | null)[];
    error?: string;
  } | null>(null);
  const [selectedContext, setSelectedContext] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    Promise.all(
      words.map(async (word) => {
        try {
          const query = new URLSearchParams({
            word,
            period,
            window: "4",
            limit: "12",
          });
          const response = await fetch(`/api/collocations?${query}`, {
            signal: controller.signal,
          });
          const body = (await response.json()) as Response;
          if (!response.ok) return null;
          return body;
        } catch (reason) {
          if (controller.signal.aborted) throw reason;
          return null;
        }
      }),
    )
      .then((results) => {
        if (!controller.signal.aborted) setLoaded({ key, results });
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setLoaded({
            key,
            error:
              reason instanceof Error
                ? reason.message
                : "Collocation comparisons are unavailable.",
          });
      });
    return () => controller.abort();
  }, [key, words, period]);

  const results = loaded?.key === key ? loaded.results : undefined;
  const error = loaded?.key === key ? loaded.error : undefined;
  const rows = useMemo(() => {
    if (!results)
      return [] as { context: string; byWord: Map<string, Collocation> }[];
    const byContext = new Map<string, Map<string, Collocation>>();
    for (const result of results) {
      if (!result) continue;
      for (const item of result.periods[0]?.collocations ?? []) {
        const map = byContext.get(item.word) ?? new Map<string, Collocation>();
        map.set(result.word, item);
        byContext.set(item.word, map);
      }
    }
    return [...byContext.entries()]
      .map(([context, byWord]) => ({ context, byWord }))
      .sort(
        (left, right) =>
          right.byWord.size - left.byWord.size ||
          Math.max(
            ...[...right.byWord.values()].map((item) => item.normalized_pmi),
          ) -
            Math.max(
              ...[...left.byWord.values()].map((item) => item.normalized_pmi),
            ) ||
          left.context.localeCompare(right.context),
      );
  }, [results]);
  const sharedCount = rows.filter((row) => row.byWord.size > 1).length;
  const selected = rows.find((row) => row.context === selectedContext);
  const anyUnavailable = results?.some((item) => !item);
  const exportCsv = () => {
    if (!results) return;
    const lines = [
      [
        "word",
        "context_term",
        "period",
        "window_tokens",
        "metric",
        "cooccurrence_sentences",
        "target_sentences",
        "context_sentences",
        "pmi",
        "positive_pmi",
        "normalized_pmi",
        "books_containing",
        "evidence",
        "dataset_fingerprint",
      ],
    ];
    for (const result of results)
      for (const item of result?.periods[0]?.collocations ?? []) {
        const evidence = item.evidence
          .map(
            (passage) =>
              `${passage.year} · ${passage.title} · ${passage.book_id}: ${passage.text}`,
          )
          .join(" || ");
        lines.push([
          result!.word,
          item.word,
          period,
          "4",
          result!.metric,
          String(item.cooccurrence_sentences),
          String(item.word_sentences),
          String(item.context_word_sentences),
          String(item.pmi),
          String(item.positive_pmi),
          String(item.normalized_pmi),
          String(item.books_containing),
          evidence,
          datasetFingerprint,
        ]);
      }
    const csv = lines
      .map((row) =>
        row.map((value) => `"${value.replaceAll('"', '""')}"`).join(","),
      )
      .join("\n");
    const url = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8" }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${words.join("-")}-${period}-collocations.csv`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <section
      className="compare-lab-table collocation-comparison"
      aria-labelledby="collocation-comparison-title"
    >
      <div className="compare-lab-heading">
        <div>
          <p className="archive-eyebrow">
            SENTENCE-WINDOW ASSOCIATIONS · {period}
          </p>
          <h2 id="collocation-comparison-title">
            Words in <em>context.</em>
          </h2>
        </div>
        <div className="collocation-comparison-actions">
          <span className="collocation-comparison-meta">
            4-token window · top 12 contexts · minimum support: 2 sentences
          </span>
          <button
            type="button"
            onClick={exportCsv}
            disabled={!results?.some(Boolean)}
          >
            Export collocation CSV
          </button>
        </div>
      </div>
      <p className="compare-chart-note">
        PMI and normalized PMI use sentences as the sample space. Terms below
        are contextual associations, not sense labels or synonyms. A blank cell
        means the context was outside that word’s returned top 12 or below the
        support threshold; it does not mean zero co-occurrence.
      </p>
      {error ? (
        <div role="status" className="archive-error">
          {error}
        </div>
      ) : !results ? (
        <p role="status" className="archive-empty">
          Comparing sentence associations in {period}…
        </p>
      ) : (
        <>
          {anyUnavailable && (
            <p role="status" className="collocation-comparison-warning">
              Some words have no collocation result in this period; their cells
              are unavailable.
            </p>
          )}
          <div className="compare-table-scroll">
            <table className="collocation-comparison-table">
              <caption>
                Returned sentence-window collocations in {period}; {sharedCount}{" "}
                contexts occur in the top list for more than one compared word
              </caption>
              <thead>
                <tr>
                  <th scope="col">Context term</th>
                  {words.map((word) => (
                    <th scope="col" key={word}>
                      {word}
                      <span className="collocation-column-support">
                        {results.find((item) => item?.word === word)?.periods[0]
                          ?.word_sentences ?? "—"}{" "}
                        target sentences
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={row.context}
                    className={
                      selectedContext === row.context ? "is-active-row" : ""
                    }
                  >
                    <th scope="row">
                      <button
                        type="button"
                        className="collocation-context-button"
                        aria-label={`Inspect source evidence for ${row.context}`}
                        onClick={() =>
                          setSelectedContext(
                            selectedContext === row.context ? "" : row.context,
                          )
                        }
                      >
                        {row.context}
                      </button>
                    </th>
                    {words.map((word) => (
                      <td key={word}>
                        {row.byWord.has(word) ? (
                          <button
                            type="button"
                            className="collocation-cell"
                            aria-label={`${word} and ${row.context}: normalized PMI ${row.byWord.get(word)!.normalized_pmi.toFixed(3)}, ${row.byWord.get(word)!.cooccurrence_sentences} sentences`}
                            onClick={() => setSelectedContext(row.context)}
                          >
                            <strong>
                              nPMI{" "}
                              {row.byWord.get(word)!.normalized_pmi.toFixed(2)}
                            </strong>
                            <span>
                              {row.byWord.get(word)!.cooccurrence_sentences}{" "}
                              sentences ·{" "}
                              {row.byWord.get(word)!.books_containing} books
                            </span>
                          </button>
                        ) : (
                          <span
                            className="collocation-absent"
                            aria-label={`${row.context} not in returned top list for ${word}`}
                          >
                            —
                          </span>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {selected && (
            <div className="collocation-evidence-compare" aria-live="polite">
              <div className="collocation-evidence-compare-head">
                <h3>“{selected.context}” · source passages</h3>
                <button type="button" onClick={() => setSelectedContext("")}>
                  Close
                </button>
              </div>
              <div className="collocation-evidence-columns">
                {words.map((word) => {
                  const item = selected.byWord.get(word);
                  return (
                    <article key={word}>
                      <h4>{word}</h4>
                      {item?.evidence.length ? (
                        item.evidence.map((passage, index) => (
                          <div
                            className="compare-evidence-item"
                            key={`${passage.book_id}-${index}`}
                          >
                            <p>{passage.text}</p>
                            <span>
                              {passage.year} · {passage.title} ·{" "}
                              {item.cooccurrence_sentences} co-occurrence
                              sentences
                            </span>
                            <a
                              href={`https://www.gutenberg.org/ebooks/${passage.book_id}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              Open source book
                            </a>
                          </div>
                        ))
                      ) : (
                        <p className="compare-no-evidence">
                          No returned association or passage for this context.
                        </p>
                      )}
                    </article>
                  );
                })}
              </div>
            </div>
          )}
          <p className="compare-chart-note">
            {results.filter(Boolean).length} of {words.length} words returned a
            result. {sharedCount} context terms appeared in multiple top-12
            lists. Results scan only the selected starter period and use the
            same four-token sentence window.
          </p>
        </>
      )}
    </section>
  );
}
