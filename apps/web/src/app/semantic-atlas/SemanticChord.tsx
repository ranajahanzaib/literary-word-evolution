"use client";

import { useEffect, useMemo, useState } from "react";

type Evidence = { book_id: string; title: string; source_url: string; text: string };
type Edge = {
  source: string; target: string; weight: number;
  kind: "semantic" | "collocation";
  shared_neighbors?: number; shared_words?: string[];
  cooccurrence_sentences?: number; books?: number;
  status?: string; evidence?: Evidence[];
};
type HistoricalEdge = Pick<Edge, "source" | "target" | "weight" | "cooccurrence_sentences" | "status">;
type History = { period: string; sentences: number; groups: string[][]; edges: HistoricalEdge[] };
type ChordData = {
  word: string; period: string; top_k: number; nodes: string[]; explorable_nodes: string[];
  edges: Omit<Edge, "kind">[]; collocation_edges: Omit<Edge, "kind">[];
  history: History[]; definition: string; history_definition: string;
};
type Selection = { kind: "node"; name: string } | { kind: "edge"; edge: Edge } | { kind: "group"; nodes: string[] } | null;
const edgeKey = (edge: Pick<Edge, "source" | "target" | "kind">) => `${edge.kind}:${edge.source}:${edge.target}`;
const pairMatches = (edge: Pick<Edge, "source" | "target">, a: string, b: string) =>
  (edge.source === a && edge.target === b) || (edge.source === b && edge.target === a);

function layout(nodes: string[]) {
  const points = nodes.map((name, index) => {
    const angle = -Math.PI / 2 + 2 * Math.PI * index / nodes.length;
    return { name, x: 390 + 160 * Math.cos(angle), y: 240 + 160 * Math.sin(angle), labelY: 0 };
  });
  for (const side of [false, true]) {
    const column = points.filter((point) => (point.x >= 390) === side).sort((a, b) => a.y - b.y);
    column.forEach((point, index) => {
      point.labelY = column.length === 1 ? 240 : 40 + index * 400 / (column.length - 1);
    });
  }
  return points;
}

export default function SemanticChord({
  word, periods, selectedPeriod, onSelectPeriod, onSelectWord, onInspectWord,
}: {
  word: string; periods: string[]; selectedPeriod: string;
  onSelectPeriod: (period: string) => void; onSelectWord: (word: string) => void;
  onInspectWord?: (word: string) => void;
}) {
  const [topK, setTopK] = useState(10);
  const [degree, setDegree] = useState(5);
  const [threshold, setThreshold] = useState(0);
  const [relation, setRelation] = useState("all");
  const [association, setAssociation] = useState("all");
  const [data, setData] = useState<ChordData | null>(null);
  const [error, setError] = useState("");
  const [selection, setSelection] = useState<Selection>(null);
  const [hover, setHover] = useState("");
  const chooseSelection = (next: Exclude<Selection, null>) => {
    setSelection(next);
    if (next.kind === "node") onInspectWord?.(next.name);
    if (next.kind === "edge") onInspectWord?.(next.edge.target === word ? next.edge.source : next.edge.target);
    if (next.kind === "group" && next.nodes.length) onInspectWord?.(next.nodes[0]);
  };
  const current = data?.word === word && data.period === selectedPeriod && data.top_k === topK ? data : null;
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ word, period: selectedPeriod, topK: String(topK) });
    fetch(`/api/semantic-chord?${query}`, { signal: controller.signal })
      .then(async (response) => {
        const body = await response.json() as ChordData & { error?: string };
        if (!response.ok) throw new Error(body.error ?? "Relationships are unavailable.");
        setData(body);
        setError("");
        setSelection(null);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Relationships are unavailable.");
      });
    return () => controller.abort();
  }, [word, selectedPeriod, topK]);

  const nodes = useMemo(() => layout(current?.nodes ?? []), [current]);
  const coords = new Map(nodes.map((node) => [node.name, node]));
  const history = current?.history.find((item) => item.period === selectedPeriod);
  const allEdges: Edge[] = [
    ...(current?.edges ?? []).map((edge) => ({ ...edge, kind: "semantic" as const })),
    ...(current?.collocation_edges ?? []).map((edge) => ({ ...edge, kind: "collocation" as const })),
  ];
  const candidates = allEdges.filter((edge) =>
    edge.weight >= threshold && (relation === "all" || edge.kind === relation) &&
    (edge.kind !== "collocation" || association === "all" || edge.status === association));
  // Limit each node's degree independently for each relationship type.
  const degrees = new Map<string, number>();
  const visible = candidates.sort((a, b) => b.weight - a.weight || edgeKey(a).localeCompare(edgeKey(b))).filter((edge) => {
    const a = `${edge.kind}:${edge.source}`, b = `${edge.kind}:${edge.target}`;
    if ((degrees.get(a) ?? 0) >= degree || (degrees.get(b) ?? 0) >= degree) return false;
    degrees.set(a, (degrees.get(a) ?? 0) + 1);
    degrees.set(b, (degrees.get(b) ?? 0) + 1);
    return true;
  });
  const focusedNode = hover || (selection?.kind === "node" ? selection.name : "");
  const group = selection?.kind === "group" ? new Set(selection.nodes) : null;
  function focused(edge: Edge) {
    if (focusedNode) return edge.source === focusedNode || edge.target === focusedNode;
    if (group) return group.has(edge.source) && group.has(edge.target);
    if (selection?.kind === "edge") return edgeKey(edge) === edgeKey(selection.edge);
    return true;
  }
  const selectedEdge = selection?.kind === "edge" ? selection.edge : null;
  const selectedHistory = selectedEdge?.kind === "collocation" ? current?.history.map((item) => ({
    period: item.period,
    edge: item.edges.find((edge) => pairMatches(edge, selectedEdge.source, selectedEdge.target)),
  })) : null;

  return (
    <section className="semantic-panel chord-panel" aria-labelledby="chord-heading">
      <div className="semantic-panel-head">
        <div><span>03 / HISTORICAL RELATIONSHIPS</span>
          <h3 id="chord-heading">Historical semantic chord</h3>
          <p>Inspect model-neighbor overlap and observed collocations among the selected words.</p>
        </div>
      </div>
      <div className="constellation-controls chord-controls">
        <label>Period
          <select aria-label="Chord period" value={selectedPeriod} onChange={(event) => {
            setError(""); setSelection(null); onSelectPeriod(event.target.value);
          }}>{periods.map((period) => <option key={period}>{period}</option>)}</select>
        </label>
        <label>Neighborhood
          <select aria-label="Chord top connections" value={topK} onChange={(event) => {
            setError(""); setSelection(null); setTopK(Number(event.target.value));
          }}>{[5, 10, 15].map((value) => <option key={value} value={value}>Top {value} historical neighbors</option>)}</select>
        </label>
        <label>Links per node
          <select aria-label="Maximum links per node" value={degree} onChange={(event) => setDegree(Number(event.target.value))}>
            {[3, 5, 10].map((value) => <option key={value}>{value}</option>)}
          </select>
        </label>
        <label>Relationship
          <select aria-label="Relationship type" value={relation} onChange={(event) => { setRelation(event.target.value); setSelection(null); }}>
            <option value="all">Both types</option><option value="semantic">Semantic overlap</option><option value="collocation">Collocations</option>
          </select>
        </label>
        <label>Association history
          <select aria-label="Association history" value={association} onChange={(event) => { setAssociation(event.target.value); setSelection(null); }}>
            <option value="all">All associations</option><option value="persistent">Persistent</option><option value="emerging">Emerging</option>
          </select>
        </label>
        <label>Minimum score
          <input aria-label="Minimum relationship score" type="range" min="0" max="1" step="0.05" value={threshold}
            onChange={(event) => { setThreshold(Number(event.target.value)); setSelection(null); }} />
          <span>{threshold.toFixed(2)}</span>
        </label>
      </div>
      {error && !current ? <p className="constellation-empty" role="alert">{error}</p> : !current ? <p role="status">Calculating relationships…</p> : <>
        <p className="chord-definition">{current.definition} The history filter applies to collocations. Scores use different measures.</p>
        <div className="chord-legend"><span><i className="semantic"/> Semantic overlap</span><span><i className="collocation"/> Collocation</span></div>
        {!visible.length && <p role="status">No links meet the current filters in this period.</p>}
        <div className="chord-workspace">
          <svg className="semantic-chord-svg" viewBox="0 0 780 480" role="group" aria-label={`Historical relationships for ${word} in ${selectedPeriod}`}>
            {visible.map((edge) => {
              const a = coords.get(edge.source)!, b = coords.get(edge.target)!;
              const choose = () => chooseSelection({ kind: "edge", edge });
              return <g key={edgeKey(edge)} className={`chord-edge ${edge.kind}`} opacity={focused(edge) ? 0.25 + edge.weight * 0.7 : 0.07}
                role="button" tabIndex={0} aria-label={`${edge.source} and ${edge.target}, ${edge.kind}, score ${edge.weight.toFixed(3)}`}
                onClick={choose} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); choose(); } }}>
                <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} strokeWidth={1 + edge.weight * 8}/>
                <line className="chord-hit" x1={a.x} y1={a.y} x2={b.x} y2={b.y} strokeWidth="14"/>
              </g>;
            })}
            {nodes.map((node) => {
              const right = node.x >= 390;
              const choose = () => chooseSelection({ kind: "node", name: node.name });
              return <g key={node.name} className={`chord-node ${node.name === word ? "is-target" : ""} ${focusedNode === node.name || group?.has(node.name) ? "is-selected" : ""}`}
                role="button" tabIndex={0} onMouseEnter={() => setHover(node.name)}
                onMouseLeave={() => setHover("")} onFocus={() => setHover(node.name)} onBlur={() => setHover("")}
                onClick={choose} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); choose(); } }}>
                <line className="chord-leader" x1={node.x} y1={node.y} x2={right ? 570 : 210} y2={node.labelY}/>
                <circle cx={node.x} cy={node.y} r={node.name === word ? 9 : 6}/>
                <text x={right ? 578 : 202} y={node.labelY + 4} textAnchor={right ? "start" : "end"}>
                  {node.name.length > 23 ? `${node.name.slice(0, 22)}…` : node.name}
                </text><title>{node.name}</title>
              </g>;
            })}
          </svg>
          <aside className="chord-inspector" aria-label="Relationship evidence inspector">
            <h4>Evidence inspector</h4>
            {!selection && <p>Select a node, link, or contextual group to inspect its evidence.</p>}
            {selection && <button type="button" onClick={() => setSelection(null)}>Clear selection</button>}
            {selection?.kind === "node" && <>
              <h5>{selection.name}</h5>
              {current.explorable_nodes.includes(selection.name) && <button type="button" onClick={() => onSelectWord(selection.name)}>Explore word trajectory</button>}
              <ul>{visible.filter((edge) => edge.source === selection.name || edge.target === selection.name).map((edge) =>
                <li key={edgeKey(edge)}><button type="button" onClick={() => chooseSelection({ kind: "edge", edge })}>
                  {edge.source === selection.name ? edge.target : edge.source} · {edge.kind}
                </button></li>)}</ul>
            </>}
            {selectedEdge && <>
              <h5>{selectedEdge.source} · {selectedEdge.target}</h5>
              <p>{selectedEdge.kind === "semantic" ? "Semantic overlap" : "Collocation"} · score {selectedEdge.weight.toFixed(3)}</p>
              {selectedEdge.kind === "semantic" ? <p>Shared model neighbors ({selectedEdge.shared_neighbors}): {selectedEdge.shared_words?.join(", ") || "None"}</p> : <>
                <p>{selectedEdge.cooccurrence_sentences} co-occurrence sentences · {selectedEdge.books} books · {selectedEdge.status}</p>
                {selectedEdge.evidence?.map((entry, index) => <blockquote key={`${entry.book_id}-${index}`}>
                  <p>{entry.text}</p><a href={entry.source_url} target="_blank" rel="noreferrer">{entry.title}</a>
                </blockquote>)}
                <details><summary>Association history</summary><ul>{selectedHistory?.map((item) =>
                  <li key={item.period}>{item.period} · {item.edge ? `${item.edge.cooccurrence_sentences} sentences · ${item.edge.status}` : "Below support threshold"}</li>)}</ul></details>
              </>}
            </>}
            {selection?.kind === "group" && <><h5>Contextual group</h5><p>{selection.nodes.join(", ")}</p></>}
          </aside>
        </div>
        <div className="chord-groups">
          <h4>Historical contextual groups</h4>
          <div className="period-pills">{current.history.map((item) =>
            <button key={item.period} type="button" className={item.period === selectedPeriod ? "active" : ""}
              onClick={() => { setError(""); setSelection(null); onSelectPeriod(item.period); }}>
              {item.period} · {item.groups.length} groups
            </button>)}</div>
          {history?.groups.length ? <div className="period-pills">{history.groups.map((group) =>
            <button key={group.join(",")} type="button" onClick={() => chooseSelection({ kind: "group", nodes: group })}>
              {group.join(" · ")}
            </button>)}</div> : <p>No supported contextual groups in this period.</p>}
          <p className="chord-definition">{current.history_definition}</p>
        </div>
        <details className="constellation-data">
          <summary>Relationship data table ({visible.length} links)</summary>
          <div className="drift-table-wrap"><table className="drift-table">
            <caption>Visible relationships in {selectedPeriod}</caption>
            <thead><tr><th>Words</th><th>Type</th><th>Score</th><th>History</th><th>Evidence</th></tr></thead>
            <tbody>{visible.map((edge) => <tr key={edgeKey(edge)}>
              <th scope="row">{edge.source} · {edge.target}</th><td>{edge.kind}</td><td>{edge.weight.toFixed(3)}</td>
              <td>{edge.status ?? "—"}</td><td><button type="button" onClick={() => chooseSelection({ kind: "edge", edge })}>Inspect</button></td>
            </tr>)}</tbody>
          </table></div>
        </details>
        <p className="drift-caution">Associations describe the sampled texts and model neighborhoods. They do not establish changes in meaning.</p>
      </>}
    </section>
  );
}
