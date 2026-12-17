"use client";

import { Download } from "lucide-react";
import { CSSProperties, useEffect, useMemo, useState } from "react";

type Neighbor = { word: string };
type SemanticResponse = {
  word: string;
  model: string;
  dataset_fingerprint: string;
  analysis: {
    neighborhoods: { period: string; neighbors: Neighbor[] }[];
  } | null;
  error?: string;
};
type Cell = {
  left: string;
  right: string;
  shared: string[];
  union: number;
  score: number;
};

export default function SemanticOverlapMatrix({
  words,
  period,
  onPeriodChange,
}: {
  words: string[];
  period: string;
  onPeriodChange: (period: string) => void;
}) {
  const [loaded, setLoaded] = useState<{
    key: string;
    responses?: SemanticResponse[];
    error?: string;
  } | null>(null);
  const [selectedPair, setSelectedPair] = useState("");
  const key = words.join("|");
  useEffect(() => {
    const controller = new AbortController();
    Promise.all(
      words.map(async (word) => {
        const response = await fetch(
          `/api/semantic?word=${encodeURIComponent(word)}`,
          { signal: controller.signal },
        );
        const body = (await response.json()) as SemanticResponse;
        if (!response.ok || !body.analysis)
          throw new Error(
            body.error ??
              `No aligned semantic trajectory is available for “${word}”.`,
          );
        return body;
      }),
    )
      .then((responses) => {
        if (
          new Set(
            responses.map(
              (response) => `${response.model}:${response.dataset_fingerprint}`,
            ),
          ).size !== 1
        )
          throw new Error(
            "The compared terms do not share the same aligned model and dataset version.",
          );
        setLoaded({ key, responses });
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setLoaded({
            key,
            error:
              reason instanceof Error
                ? reason.message
                : "Semantic overlap could not be computed.",
          });
      });
    return () => controller.abort();
  }, [key, words]);

  const response = loaded?.key === key ? loaded.responses : undefined;
  const error = loaded?.key === key ? loaded.error : undefined;
  const availablePeriods =
    response?.[0]?.analysis?.neighborhoods.map((item) => item.period) ?? [];
  const cells = useMemo(() => {
    if (!response) return [] as Cell[];
    const sets = response.map(
      (item) =>
        new Set(
          item.analysis?.neighborhoods
            .find((entry) => entry.period === period)
            ?.neighbors.map((neighbor) => neighbor.word) ?? [],
        ),
    );
    return words.flatMap((left, row) =>
      words.slice(row).map((right, offset) => {
        const column = row + offset;
        const shared = [...sets[row]]
          .filter((neighbor) => sets[column].has(neighbor))
          .sort();
        const union = new Set([...sets[row], ...sets[column]]).size;
        return {
          left,
          right,
          shared,
          union,
          score: row === column ? 1 : union ? shared.length / union : 0,
        };
      }),
    );
  }, [response, words, period]);
  const lookup = (left: string, right: string) =>
    cells.find((cell) => cell.left === left && cell.right === right) ??
    cells.find((cell) => cell.left === right && cell.right === left);
  const selected = cells.find(
    (cell) => `${cell.left}|${cell.right}` === selectedPair,
  );

  const exportCsv = () => {
    if (!response) return;
    const lines = [
      [
        "word_a",
        "word_b",
        "period",
        "measure",
        "shared_neighbors",
        "union_size",
        "jaccard_similarity",
        "shared_neighbor_terms",
        "model",
        "dataset_fingerprint",
      ],
    ];
    for (const cell of cells)
      lines.push([
        cell.left,
        cell.right,
        period,
        "top-neighborhood Jaccard",
        String(cell.shared.length),
        String(cell.union),
        cell.score.toFixed(6),
        cell.shared.join("|"),
        response[0].model,
        response[0].dataset_fingerprint,
      ]);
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
    anchor.download = `${words.join("-")}-${period}-semantic-overlap.csv`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <section
      className="compare-lab-table semantic-overlap-section"
      aria-labelledby="semantic-overlap-heading"
    >
      <div className="compare-lab-heading">
        <div>
          <p className="archive-eyebrow">
            ALIGNED MODEL · NEIGHBOR SET SIMILARITY
          </p>
          <h2 id="semantic-overlap-heading">
            Shared <em>associations.</em>
          </h2>
        </div>
        <div className="overlap-controls">
          {availablePeriods.length > 0 && (
            <label className="compare-period-select">
              Embedding period
              <select
                aria-label="Semantic overlap period"
                value={
                  availablePeriods.includes(period)
                    ? period
                    : availablePeriods.at(-1)
                }
                onChange={(event) => onPeriodChange(event.target.value)}
              >
                {availablePeriods.map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </label>
          )}
          <button type="button" onClick={exportCsv} disabled={!response}>
            <Download size={14} /> Export overlap CSV
          </button>
        </div>
      </div>
      <p className="compare-chart-note">
        Each cell is Jaccard similarity between the words’ top model-neighbor
        sets in the selected period: shared neighbor terms divided by the union
        of both sets. This compares distributional associations; it is not a
        synonym score.
      </p>
      {error ? (
        <div className="archive-error" role="status">
          {error}
        </div>
      ) : !response ? (
        <p className="archive-empty" role="status">
          Loading aligned neighborhoods for {words.join(", ")}…
        </p>
      ) : (
        <>
          <div className="overlap-matrix-wrap">
            <table className="overlap-matrix">
              <caption>
                Jaccard similarity of top model-neighbor sets in {period} ·{" "}
                {response[0].model}
              </caption>
              <thead>
                <tr>
                  <th scope="col">Word</th>
                  {words.map((word) => (
                    <th scope="col" key={word}>
                      {word}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {words.map((row) => (
                  <tr key={row}>
                    <th scope="row">{row}</th>
                    {words.map((column) => {
                      const cell = lookup(row, column)!;
                      const intensity = row === column ? 0.12 : cell.score;
                      return (
                        <td key={column}>
                          <button
                            type="button"
                            title={`${cell.shared.length} shared of ${cell.union} unique neighbors`}
                            aria-label={`${row} and ${column}: Jaccard ${cell.score.toFixed(3)}, displayed as ${cell.score.toFixed(2)}, ${cell.shared.length} shared neighbors`}
                            style={
                              {
                                "--heat": `${intensity * 100}%`,
                              } as CSSProperties
                            }
                            onClick={() =>
                              setSelectedPair(`${cell.left}|${cell.right}`)
                            }
                          >
                            {cell.score.toFixed(2)}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {selected && (
            <div className="overlap-detail" aria-live="polite">
              <strong>
                {selected.left} ↔ {selected.right} · Jaccard{" "}
                {selected.score.toFixed(3)}
              </strong>
              <p>
                {selected.left === selected.right
                  ? "Diagonal cells compare a neighborhood with itself."
                  : `${selected.shared.length} shared terms across a union of ${selected.union} distinct neighbors.`}
              </p>
              {selected.left !== selected.right && (
                <p>
                  Shared model neighbors:{" "}
                  {selected.shared.length
                    ? selected.shared.join(", ")
                    : "none in the current top-neighbor lists"}
                </p>
              )}
              <button type="button" onClick={() => setSelectedPair("")}>
                Clear selection
              </button>
            </div>
          )}
          <p className="compare-chart-note">
            Model: {response[0].model} · dataset fingerprint:{" "}
            {response[0].dataset_fingerprint}. Neighborhoods are the artifact’s
            bounded top-neighbor lists; overlap depends on that list size and
            the PG-19 starter sample.
          </p>
        </>
      )}
    </section>
  );
}
