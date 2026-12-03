"use client";

import { useEffect, useMemo, useState } from "react";

type ChordData = {
  word: string;
  period: string;
  weight_definition: string;
  nodes: string[];
  edges: {
    source: string;
    target: string;
    weight: number;
    shared_neighbors: number;
  }[];
  unavailable_relations: string[];
};

export default function SemanticChord({
  word,
  periods,
  selectedPeriod,
  onSelectPeriod,
  onSelectWord,
}: {
  word: string;
  periods: string[];
  selectedPeriod: string;
  onSelectPeriod: (period: string) => void;
  onSelectWord: (word: string) => void;
}) {
  const [topK, setTopK] = useState(10);
  const [threshold, setThreshold] = useState(0);
  const [data, setData] = useState<ChordData | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({
      word,
      period: selectedPeriod,
      topK: String(topK),
    });
    fetch(`/api/semantic-chord?${query}`, { signal: controller.signal })
      .then(async (response) => {
        const body = (await response.json()) as ChordData & { error?: string };
        if (!response.ok)
          throw new Error(
            body.error ?? "Semantic relationships are unavailable.",
          );
        setData(body);
        setSelected("");
        setError("");
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : "Semantic relationships are unavailable.",
          );
      });
    return () => controller.abort();
  }, [word, selectedPeriod, topK]);

  const nodes = useMemo(
    () =>
      (data?.nodes ?? []).map((name, index, all) => {
        const angle = -Math.PI / 2 + (2 * Math.PI * index) / all.length;
        return {
          name,
          x: 270 + 205 * Math.cos(angle),
          y: 225 + 165 * Math.sin(angle),
        };
      }),
    [data],
  );
  const coords = new Map(nodes.map((node) => [node.name, node]));
  const edges = (data?.edges ?? []).filter((edge) => edge.weight >= threshold);
  const visibleEdges = edges.filter(
    (edge) => !selected || edge.source === selected || edge.target === selected,
  );
  const selectNode = (name: string) => {
    if (name === word) {
      onSelectWord(word);
      return;
    }
    setSelected(name);
    onSelectWord(name);
  };

  return (
    <section
      className="semantic-panel chord-panel"
      aria-labelledby="chord-heading"
    >
      <div className="semantic-panel-head">
        <div>
          <span>03 / HISTORICAL RELATIONSHIPS</span>
          <h3 id="chord-heading">Semantic neighborhood chord</h3>
          <p>
            Each link measures how much two words share their model-neighbor
            sets in one period.
          </p>
        </div>
      </div>
      <div className="constellation-controls">
        <label>
          Period
          <select
            aria-label="Chord period"
            value={selectedPeriod}
            onChange={(event) => onSelectPeriod(event.target.value)}
          >
            {periods.map((period) => (
              <option key={period}>{period}</option>
            ))}
          </select>
        </label>
        <label>
          Connections
          <select
            aria-label="Chord top connections"
            value={topK}
            onChange={(event) => setTopK(Number(event.target.value))}
          >
            <option value={5}>Top 5 target neighbors</option>
            <option value={10}>Top 10 target neighbors</option>
            <option value={15}>Top 15 target neighbors</option>
          </select>
        </label>
        <label>
          Minimum overlap
          <input
            aria-label="Minimum neighborhood overlap"
            type="range"
            min="0"
            max="0.5"
            step="0.05"
            value={threshold}
            onChange={(event) => setThreshold(Number(event.target.value))}
          />
          <span>{threshold.toFixed(2)}</span>
        </label>
      </div>
      {error ? (
        <p className="constellation-empty" role="status">
          {error}
        </p>
      ) : (
        <>
          <p className="chord-definition">
            {data?.weight_definition ??
              "Loading measured semantic relationships…"}
          </p>
          <svg
            className="semantic-chord-svg"
            viewBox="0 0 540 450"
            role="group"
            aria-label={`Semantic neighborhood overlap for ${word} in ${selectedPeriod}`}
          >
            {visibleEdges.map((edge) => {
              const a = coords.get(edge.source)!,
                b = coords.get(edge.target)!;
              return (
                <line
                  key={`${edge.source}:${edge.target}`}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  strokeWidth={1 + edge.weight * 10}
                  className={`chord-link ${selected && (edge.source === selected || edge.target === selected) ? "is-focused" : ""}`}
                  opacity={0.15 + edge.weight * 0.85}
                  onClick={() =>
                    setSelected(
                      edge.source === word ? edge.target : edge.source,
                    )
                  }
                  role="button"
                  tabIndex={0}
                  aria-label={`${edge.source} and ${edge.target}: ${edge.shared_neighbors} shared neighbors, Jaccard ${edge.weight.toFixed(3)}. Select relation.`}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      setSelected(
                        edge.source === word ? edge.target : edge.source,
                      );
                    }
                  }}
                />
              );
            })}
            {nodes.map((node) => (
              <g
                key={node.name}
                className={`chord-node ${node.name === word ? "is-target" : ""} ${node.name === selected ? "is-selected" : ""}`}
                role="button"
                tabIndex={0}
                aria-label={`${node.name}${node.name === word ? ", selected word" : ", semantic neighbor"}. Select to inspect.`}
                onClick={() => selectNode(node.name)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    selectNode(node.name);
                  }
                }}
              >
                <circle
                  cx={node.x}
                  cy={node.y}
                  r={node.name === word ? 24 : 19}
                />
                <text x={node.x} y={node.y + 4} textAnchor="middle">
                  {node.name}
                </text>
              </g>
            ))}
          </svg>
          <p className="constellation-selection" aria-live="polite">
            {selected ? (
              <>
                Selected {selected}. Related edges are highlighted.{" "}
                <button type="button" onClick={() => setSelected("")}>
                  Clear selection
                </button>
              </>
            ) : (
              "Select a word or link to isolate its relationships."
            )}
          </p>
          <details className="constellation-data" open>
            <summary>
              Relationship data table ({visibleEdges.length} links)
            </summary>
            <div className="drift-table-wrap">
              <table className="drift-table">
                <caption>
                  Jaccard overlap of model neighborhoods in {selectedPeriod}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Word A</th>
                    <th scope="col">Word B</th>
                    <th scope="col">Shared neighbors</th>
                    <th scope="col">Jaccard similarity</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleEdges.map((edge) => (
                    <tr key={`${edge.source}:${edge.target}`}>
                      <th scope="row">{edge.source}</th>
                      <td>{edge.target}</td>
                      <td>{edge.shared_neighbors}</td>
                      <td>{edge.weight.toFixed(3)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
          <p className="drift-caution">
            {data?.unavailable_relations.join(" ")} This exploratory
            relationship measure does not establish historical meaning change.
          </p>
        </>
      )}
    </section>
  );
}
