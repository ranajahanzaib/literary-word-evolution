"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import ContextualTimeline from "./ContextualTimeline";

type Passage = { id: string; text: string; title?: string; year?: number; book_id?: string; source_url?: string };
type Cluster = {
  id: string; generated_label: string; label: string; label_source: string; annotation: string;
  representative_words: string[]; occurrences: number;
  periods: Record<string, { count: number; prevalence: number | null }>;
  passages: Record<string, Passage[]>;
};
type Period = { period: string; occurrences: number; books: number; supported: boolean };
type Result = {
  available: boolean; configuration?: { backend: string; model?: string; minimum_occurrences: number; minimum_books: number };
  data?: { status: string; clusters: Cluster[]; periods: Period[]; diversity: Record<string, number>;
    comparisons?: { from: string; to: string; js_divergence: number }[] };
};
type Annotation = { label: string; note: string };
const colors = ["#d3785c", "#79a9be", "#a5b87b", "#b493c7", "#c5a45e", "#71a99c"];

export default function ContextualUsage({ word, period, onPeriod }: {
  word: string; period: string; onPeriod: (period: string) => void;
}) {
  const query = useQuery({
    queryKey: ["contextual-usage", word],
    queryFn: async ({ signal }) => {
      const response = await fetch(`/api/contextual-usage?${new URLSearchParams({ word })}`, { signal });
      if (!response.ok) throw new Error("Contextual usage is unavailable.");
      return await response.json() as Result;
    },
  });
  if (query.isPending) return <p role="status">Checking contextual clusters…</p>;
  if (!query.data?.available || !query.data.data || query.data.data.status !== "clustered") {
    return <ContextualTimeline word={word} period={period} onPeriod={onPeriod}/>;
  }
  return <ClusterStream key={word} word={word} period={period} onPeriod={onPeriod} result={query.data}/>;
}

function ClusterStream({ word, period, onPeriod, result }: {
  word: string; period: string; onPeriod: (period: string) => void; result: Result;
}) {
  const [selectedId, setSelectedId] = useState("");
  const [annotations, setAnnotations] = useState<Record<string, Annotation>>({});
  const [loaded, setLoaded] = useState(false);
  const data = result.data!;
  const clusters = data.clusters;
  const periods = data.periods;
  const requested = period.slice(0, 4) + "s";
  const active = periods.find((p) => p.period === requested) ?? periods.at(-1);
  const selected = clusters.find((c) => c.id === selectedId) ?? clusters[0];
  const storageKey = `context-annotations:${word}:${clusters.map((c) => c.id).join("-")}`;
  const loadAnnotations = () => {
    if (loaded) return;
    try { setAnnotations(JSON.parse(localStorage.getItem(storageKey) || "{}") as Record<string, Annotation>); } catch { /* Storage may be unavailable. */ }
    setLoaded(true);
  };
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try { setAnnotations(JSON.parse(localStorage.getItem(storageKey) || "{}") as Record<string, Annotation>); } catch { /* Storage may be unavailable. */ }
      setLoaded(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [storageKey]);
  const annotation = selected ? annotations[selected.id] ?? { label: selected.label, note: selected.annotation } : { label: "", note: "" };
  const save = (value: Annotation) => {
    if (!selected) return;
    const next = { ...annotations, [selected.id]: value };
    setAnnotations(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Storage may be unavailable. */ }
  };
  const exportAnnotations = () => {
    const values = Object.fromEntries(clusters.map((c) => [c.id, annotations[c.id] ?? { label: c.label, note: c.annotation }]));
    const url = URL.createObjectURL(new Blob([JSON.stringify(values, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `context-annotations-${word}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };
  const choosePeriod = (p: string) => onPeriod(period.includes("-") ? `${p.slice(0, 4)}-${Number(p.slice(0, 4)) + 99}` : p);
  const x = (i: number) => 42 + i * 700 / Math.max(1, periods.length - 1);
  const y = (v: number) => 205 - v * 175;
  const cumulative = (index: number, upto: number) => clusters.slice(0, upto).reduce((sum, c) => sum + (c.periods[periods[index].period]?.prevalence ?? 0), 0);
  const label = (c: Cluster) => annotations[c.id]?.label || c.label || c.generated_label;
  return <section className="drift-section contextual-timeline" aria-labelledby="cluster-stream-heading" onFocus={loadAnnotations}>
    <div className="semantic-panel-head"><div><span>07 / CONTEXTUAL USAGE</span><h3 id="cluster-stream-heading">Candidate usage groups</h3>
      <p>Shared clusters for <em>{word}</em> · {result.configuration?.backend}{result.configuration?.model ? ` · ${result.configuration.model}` : ""}</p></div></div>
    <div className="context-timeline-legend" aria-label="Select a usage group">{clusters.map((c, i) =>
      <button key={c.id} type="button" aria-pressed={selected?.id === c.id} onClick={() => { loadAnnotations(); setSelectedId(c.id); }}>
        <i style={{ background: colors[i % colors.length] }}/>{label(c)} · {annotations[c.id]?.label || c.label ? "Human" : "Generated"}
      </button>)}</div>
    <div className="context-timeline-chart-wrap"><svg className="context-timeline-chart" viewBox="0 0 760 245" role="img" aria-label="Stacked relative prevalence of candidate usage groups across supported periods">
      {[0, .5, 1].map((v) => <g key={v}><line x1="42" x2="742" y1={y(v)} y2={y(v)} stroke="var(--line)" strokeDasharray="4 6"/><text x="36" y={y(v) + 4} textAnchor="end">{v * 100}%</text></g>)}
      {clusters.map((c, ci) => periods.slice(1).map((p, i) => periods[i].supported && p.supported ?
        <polygon key={`${c.id}-${p.period}`} fill={colors[ci % colors.length]} opacity={selected?.id === c.id ? .95 : .68}
          points={`${x(i)},${y(cumulative(i, ci))} ${x(i+1)},${y(cumulative(i+1, ci))} ${x(i+1)},${y(cumulative(i+1, ci+1))} ${x(i)},${y(cumulative(i, ci+1))}`}
          onClick={() => setSelectedId(c.id)}/> : null))}
      {periods.map((p, i) => <g key={p.period}>{p.supported && clusters.map((c, ci) => <line key={c.id} x1={x(i)} x2={x(i)}
        y1={y(cumulative(i, ci))} y2={y(cumulative(i, ci+1))} stroke={colors[ci % colors.length]} strokeWidth="4"/>)}
        <text x={x(i)} y="231" textAnchor="middle">{p.period}</text></g>)}
    </svg></div>
    <p className="context-timeline-note">Only supported periods are connected. Support requires {result.configuration?.minimum_occurrences} sampled occurrences and {result.configuration?.minimum_books} books. Groups are exploratory, and generated labels are editable.</p>
    <div className="context-period-picker" aria-label="Inspect cluster period">{periods.map((p) =>
      <button key={p.period} type="button" aria-pressed={active?.period === p.period} onClick={() => choosePeriod(p.period)}>{p.period}</button>)}</div>
    {selected && active && <div className="context-period-detail">
      <div><span>Group {selected.id} · {active.period}</span><p>{annotations[selected.id]?.label || selected.label ? "Human label" : "Machine-generated label"} · {label(selected)}</p></div>
      <strong>{active.supported ? `${((selected.periods[active.period]?.prevalence ?? 0) * 100).toFixed(1)}%` : "Insufficient support"}</strong>
      <span>{selected.periods[active.period]?.count ?? 0} occurrences · {active.books} sampled books · {active.occurrences} target occurrences</span>
    </div>}
    {selected && active && <div className="context-timeline-evidence"><h4>Representative passages · {active.period}</h4><div>
      {(selected.passages[active.period] ?? []).map((p) => <article key={p.id}><p>{p.text}</p><span>{p.year} · {p.title}</span>
        {p.book_id && <a href={`https://www.gutenberg.org/ebooks/${encodeURIComponent(p.book_id)}`} target="_blank" rel="noreferrer">Open source book</a>}</article>)}
      {!selected.passages[active.period]?.length && <p>No sampled passage for this group in this period.</p>}
    </div></div>}
    <details className="chart-data"><summary>Context diversity and period comparisons</summary>
      {active && <p>Context entropy for {active.period} · {data.diversity[active.period]?.toFixed(3) ?? "Insufficient support"}</p>}
      {(data.comparisons ?? []).map((comparison) => <p key={`${comparison.from}-${comparison.to}`}>
        {comparison.from} → {comparison.to} · Jensen-Shannon divergence {comparison.js_divergence.toFixed(3)}
      </p>)}
    </details>
    {selected && <details className="chart-data" onToggle={loadAnnotations}><summary>Edit group label and annotation</summary>
      <p>Generated terms · {selected.representative_words.join(", ")}. Edits are stored in this browser.</p>
      <label>Human label <input placeholder={selected.generated_label} value={annotation.label} onChange={(e) => save({ ...annotation, label: e.target.value })}/></label>
      <label>Annotation <textarea value={annotation.note} onChange={(e) => save({ ...annotation, note: e.target.value })}/></label>
      <button type="button" onClick={exportAnnotations}>Export annotations</button>
    </details>}
  </section>;
}
