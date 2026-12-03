"use client";

import { useEffect, useState } from "react";

export type ConstellationNeighbor = {
  word: string;
  cosine_similarity: number;
  count: number;
};

export type ConstellationPeriod = {
  period: string;
  neighbors: ConstellationNeighbor[];
};

type Mode = "current" | "compare" | "persistent" | "gained" | "lost";

type Props = {
  word: string;
  neighborhoods: ConstellationPeriod[];
  selectedPeriod: string;
  onSelectPeriod: (period: string) => void;
  onSelectWord: (word: string) => void;
};

type Connection = {
  word: string;
  current?: ConstellationNeighbor;
  comparison?: ConstellationNeighbor;
};

type Evidence = {
  passage_id: string;
  book_id: string;
  title: string;
  year: number;
  text: string;
};

const modes: { value: Mode; label: string }[] = [
  { value: "current", label: "One period" },
  { value: "compare", label: "Compare periods" },
  { value: "persistent", label: "Persistent" },
  { value: "gained", label: "Gained" },
  { value: "lost", label: "Lost" },
];

export default function SemanticConstellation({
  word,
  neighborhoods,
  selectedPeriod,
  onSelectPeriod,
  onSelectWord,
}: Props) {
  const periods = neighborhoods.map((item) => item.period);
  const currentPeriod = periods.includes(selectedPeriod)
    ? selectedPeriod
    : (periods.at(-1) ?? "");
  const currentIndex = periods.indexOf(currentPeriod);
  const [comparisonPeriod, setComparisonPeriod] = useState(
    () => periods[Math.max(0, currentIndex - 1)] ?? "",
  );
  const [mode, setMode] = useState<Mode>("current");
  const [topK, setTopK] = useState(8);
  const [selectedWord, setSelectedWord] = useState("");
  const [evidenceResult, setEvidenceResult] = useState<{
    key: string;
    passage?: Evidence;
    status: "ready" | "empty" | "error";
    message?: string;
  } | null>(null);

  const activeComparison =
    periods.includes(comparisonPeriod) && comparisonPeriod !== currentPeriod
      ? comparisonPeriod
      : (periods.find((period) => period !== currentPeriod) ?? currentPeriod);
  const current =
    neighborhoods.find((item) => item.period === currentPeriod)?.neighbors ??
    [];
  const comparison =
    neighborhoods.find((item) => item.period === activeComparison)?.neighbors ??
    [];
  const currentTop = current.slice(0, topK);
  const comparisonTop = comparison.slice(0, topK);
  const currentByWord = new Map(currentTop.map((item) => [item.word, item]));
  const comparisonByWord = new Map(
    comparisonTop.map((item) => [item.word, item]),
  );

  const names =
    mode === "current"
      ? currentTop.map((item) => item.word)
      : mode === "compare"
        ? [
            ...new Set(
              [...currentTop, ...comparisonTop].map((item) => item.word),
            ),
          ]
            .sort(
              (left, right) =>
                Math.max(
                  currentByWord.get(right)?.cosine_similarity ?? 0,
                  comparisonByWord.get(right)?.cosine_similarity ?? 0,
                ) -
                Math.max(
                  currentByWord.get(left)?.cosine_similarity ?? 0,
                  comparisonByWord.get(left)?.cosine_similarity ?? 0,
                ),
            )
            .slice(0, topK)
        : mode === "persistent"
          ? currentTop
              .filter((item) => comparisonByWord.has(item.word))
              .map((item) => item.word)
          : mode === "gained"
            ? currentTop
                .filter((item) => !comparisonByWord.has(item.word))
                .map((item) => item.word)
            : comparisonTop
                .filter((item) => !currentByWord.has(item.word))
                .map((item) => item.word);
  const connections: Connection[] = names.map((name) => ({
    word: name,
    current: currentByWord.get(name),
    comparison: comparisonByWord.get(name),
  }));

  const positions = connections.map((item, index) => {
    const angle =
      -Math.PI / 2 + (2 * Math.PI * index) / Math.max(1, connections.length);
    return {
      ...item,
      x: 280 + Math.cos(angle) * 178,
      y: 204 + Math.sin(angle) * 145,
    };
  });
  const selected = positions.find((item) => item.word === selectedWord);

  useEffect(() => {
    if (!selectedWord) return;
    const controller = new AbortController();
    const key = `${currentPeriod}:${selectedWord}`;
    const params = new URLSearchParams({ q: selectedWord, limit: "1" });
    const yearRange = /^(\d{4})-(\d{4})$/.exec(currentPeriod);
    if (yearRange) {
      params.set("year_from", yearRange[1]);
      params.set("year_to", yearRange[2]);
    } else {
      params.set("period", currentPeriod);
    }
    fetch(`/api/concordance?${params}`, { signal: controller.signal })
      .then(async (response) => {
        const result = (await response.json()) as { results?: Evidence[] };
        if (!response.ok)
          throw new Error(
            response.status === 429
              ? "The API rate limit paused this lookup. Try again after its retry window."
              : "Source evidence is unavailable.",
          );
        const passage = result.results?.[0] ?? null;
        setEvidenceResult({
          key,
          passage: passage ?? undefined,
          status: passage ? "ready" : "empty",
        });
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setEvidenceResult({
            key,
            status: "error",
            message:
              reason instanceof Error
                ? reason.message
                : "Source evidence is unavailable.",
          });
      });
    return () => controller.abort();
  }, [selectedWord, currentPeriod]);

  const currentEvidence =
    evidenceResult?.key === `${currentPeriod}:${selectedWord}`
      ? evidenceResult
      : null;

  const relation = (item: Connection) => {
    if (mode === "current") return `Observed in ${currentPeriod}`;
    if (mode === "persistent")
      return `In both ${activeComparison} and ${currentPeriod}`;
    if (mode === "gained")
      return `In ${currentPeriod}, absent from the selected top-${topK} of ${activeComparison}`;
    if (mode === "lost")
      return `In ${activeComparison}, absent from the selected top-${topK} of ${currentPeriod}`;
    return item.current && item.comparison
      ? `Shared across ${activeComparison} and ${currentPeriod}`
      : `Observed in ${item.current ? currentPeriod : activeComparison}`;
  };

  return (
    <section
      className="semantic-panel constellation-panel"
      aria-labelledby="constellation-heading"
    >
      <div className="semantic-panel-head">
        <div>
          <span>02 / RELATIONSHIP MAP</span>
          <h3 id="constellation-heading">Semantic constellation</h3>
          <p>
            Edges represent cosine similarity to the target in each aligned
            period model. Position is arranged for legibility, not a 2D semantic
            projection.
          </p>
        </div>
      </div>
      <div className="constellation-controls">
        <label>
          View
          <select
            aria-label="Relationship view"
            value={mode}
            onChange={(event) => setMode(event.target.value as Mode)}
          >
            {modes.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Selected period
          <select
            aria-label="Selected constellation period"
            value={currentPeriod}
            onChange={(event) => {
              setSelectedWord("");
              onSelectPeriod(event.target.value);
            }}
          >
            {periods.map((period) => (
              <option key={period}>{period}</option>
            ))}
          </select>
        </label>
        {mode !== "current" && (
          <label>
            Compare with
            <select
              aria-label="Comparison constellation period"
              value={activeComparison}
              onChange={(event) => {
                setComparisonPeriod(event.target.value);
                setSelectedWord("");
              }}
            >
              {periods
                .filter((period) => period !== currentPeriod)
                .map((period) => (
                  <option key={period}>{period}</option>
                ))}
            </select>
          </label>
        )}
        <label>
          Connections
          <select
            aria-label="Maximum constellation connections"
            value={topK}
            onChange={(event) => setTopK(Number(event.target.value))}
          >
            <option value={5}>Top 5</option>
            <option value={8}>Top 8</option>
            <option value={12}>Top 12</option>
            <option value={15}>Top 15</option>
          </select>
        </label>
      </div>
      <div className="constellation-legend" aria-label="Relationship legend">
        {mode === "current" ? (
          <span>
            <i className="constellation-current-key" /> {currentPeriod}
          </span>
        ) : (
          <>
            <span>
              <i className="constellation-current-key" /> {currentPeriod}
            </span>
            <span>
              <i className="constellation-comparison-key" /> {activeComparison}
            </span>
          </>
        )}
        <span>
          Similarity is encoded by edge weight; nodes can be selected to inspect
          their measured score.
        </span>
      </div>
      {connections.length ? (
        <svg
          className="constellation-svg"
          viewBox="0 0 560 410"
          role="group"
          aria-label={`${mode} semantic associations for ${word}`}
        >
          {positions.map((item) => {
            const dx = item.x - 280,
              dy = item.y - 204,
              distance = Math.hypot(dx, dy) || 1;
            const offset = mode === "compare" ? 3 : 0;
            const normalX = (-dy / distance) * offset,
              normalY = (dx / distance) * offset;
            return (
              <g key={`${item.word}-edges`} aria-hidden="true">
                {item.comparison && mode !== "current" && (
                  <line
                    x1="280"
                    y1="204"
                    x2={item.x + normalX}
                    y2={item.y + normalY}
                    className="constellation-edge constellation-edge-comparison"
                    strokeWidth={1 + item.comparison.cosine_similarity * 3}
                  />
                )}
                {item.current && mode !== "lost" && (
                  <line
                    x1="280"
                    y1="204"
                    x2={item.x - normalX}
                    y2={item.y - normalY}
                    className="constellation-edge constellation-edge-current"
                    strokeWidth={1 + item.current.cosine_similarity * 3}
                  />
                )}
              </g>
            );
          })}
          <g className="constellation-target">
            <circle cx="280" cy="204" r="42" />
            <text x="280" y="208" textAnchor="middle">
              {word}
            </text>
          </g>
          {positions.map((item) => {
            const nodeStatus =
              mode === "gained"
                ? "gained"
                : mode === "lost"
                  ? "lost"
                  : item.current && item.comparison
                    ? "persistent"
                    : item.current
                      ? "current"
                      : "comparison";
            return (
              <g
                key={item.word}
                className={`constellation-node status-${nodeStatus} ${selectedWord === item.word ? "is-selected" : ""}`}
                role="button"
                tabIndex={0}
                aria-label={`${item.word}. ${relation(item)}. ${item.current ? `${currentPeriod} cosine similarity ${item.current.cosine_similarity.toFixed(3)}` : ""}${item.comparison ? ` ${activeComparison} cosine similarity ${item.comparison.cosine_similarity.toFixed(3)}` : ""}. Select to inspect.`}
                onClick={() => setSelectedWord(item.word)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    setSelectedWord(item.word);
                  }
                }}
              >
                <circle cx={item.x} cy={item.y} r="27" />
                <text
                  x={item.x}
                  y={item.y + 3}
                  textAnchor="middle"
                  textLength={Math.min(
                    70,
                    Math.max(30, item.word.length * 5.5),
                  )}
                  lengthAdjust="spacingAndGlyphs"
                >
                  {item.word}
                </text>
              </g>
            );
          })}
        </svg>
      ) : (
        <p className="constellation-empty">
          No terms meet this view in the selected top-{topK} neighborhoods.
        </p>
      )}
      <p className="constellation-selection" aria-live="polite">
        {selected ? (
          <>
            {selected.word} · {relation(selected)}
            {selected.current && (
              <>
                {" "}
                · {currentPeriod} cosine{" "}
                {selected.current.cosine_similarity.toFixed(3)} (
                {selected.current.count} model occurrences)
              </>
            )}
            {selected.comparison && (
              <>
                {" "}
                · {activeComparison} cosine{" "}
                {selected.comparison.cosine_similarity.toFixed(3)} (
                {selected.comparison.count} model occurrences)
              </>
            )}{" "}
            <button type="button" onClick={() => onSelectWord(selected.word)}>
              Inspect trajectory <span aria-hidden="true">→</span>
            </button>
          </>
        ) : (
          "Select a node to inspect its measured association."
        )}
      </p>
      {selected && (
        <div className="constellation-evidence" aria-live="polite">
          <strong>Source evidence · {currentPeriod}</strong>
          {!currentEvidence && <p>Finding a sampled passage…</p>}
          {currentEvidence?.status === "error" && (
            <p>
              {currentEvidence.message} The model association remains available
              above.
            </p>
          )}
          {currentEvidence?.status === "empty" && (
            <p>No passage was indexed for this term in the selected period.</p>
          )}
          {currentEvidence?.passage && (
            <>
              <blockquote>{currentEvidence.passage.text}</blockquote>
              <span>
                {currentEvidence.passage.year} · {currentEvidence.passage.title}{" "}
                · {currentEvidence.passage.passage_id}
              </span>
              <a
                href={`https://www.gutenberg.org/ebooks/${currentEvidence.passage.book_id}`}
                target="_blank"
                rel="noreferrer"
              >
                Open source book <span aria-hidden="true">↗</span>
              </a>
            </>
          )}
        </div>
      )}
      <details className="constellation-data">
        <summary>View the same relationships as a table</summary>
        <div className="drift-table-wrap">
          <table className="drift-table">
            <caption>
              Model associations displayed in the semantic constellation
            </caption>
            <thead>
              <tr>
                <th scope="col">Word</th>
                <th scope="col">Relationship</th>
                <th scope="col">Period</th>
                <th scope="col">Cosine similarity</th>
                <th scope="col">Model occurrences</th>
              </tr>
            </thead>
            <tbody>
              {positions.flatMap((item) =>
                [
                  ...(item.current && mode !== "lost"
                    ? [{ period: currentPeriod, observation: item.current }]
                    : []),
                  ...(item.comparison && mode !== "current"
                    ? [
                        {
                          period: activeComparison,
                          observation: item.comparison,
                        },
                      ]
                    : []),
                ].map(({ period, observation }) => (
                  <tr key={`${item.word}-${period}`}>
                    <th scope="row">
                      <button
                        type="button"
                        className="constellation-table-word"
                        onClick={() => onSelectWord(item.word)}
                      >
                        {item.word}
                      </button>
                    </th>
                    <td>{relation(item)}</td>
                    <td>{period}</td>
                    <td>{observation.cosine_similarity.toFixed(3)}</td>
                    <td>{observation.count}</td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
