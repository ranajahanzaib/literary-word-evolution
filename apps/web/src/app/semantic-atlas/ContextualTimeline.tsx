"use client";

import { ArrowRight, BookOpen, CircleHelp } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

type Evidence = { book_id: string; title: string; year: number; text: string };
type Collocation = { word: string; cooccurrence_sentences: number; word_sentences: number; context_word_sentences: number; normalized_pmi: number; books_containing: number; evidence: Evidence[] };
type Period = { period: string; window_tokens: number; sentence_count: number; word_sentences: number; collocations: Collocation[] };
type Response = { word: string; metric: string; minimum_cooccurrence_sentences: number; periods: Period[]; error?: string };

const colors = ["#d3785c", "#9db5c2", "#b7c38e", "#c0a0cf", "#d0b274", "#78a99c"];

export default function ContextualTimeline({ word, period, onPeriod }: {
  word: string; period: string; onPeriod: (period: string) => void;
}) {
  const [result, setResult] = useState<Response | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [selectedContext, setSelectedContext] = useState("");
  const selectedPeriod = period.slice(0, 4) + "s";
  const setSelectedPeriod = (next: string) => onPeriod(period.includes("-")
    ? `${next.slice(0, 4)}-${Number(next.slice(0, 4)) + 99}` : next);
  const controller = useRef<AbortController | null>(null);
  const current = result?.word === word ? result : null;

  useEffect(() => () => controller.current?.abort(), [word]);

  const load = async () => {
    controller.current?.abort();
    const nextController = new AbortController();
    controller.current = nextController;
    setLoading(true);
    setError("");
    setResult(null);
    setSelectedContext("");

    try {
      const params = new URLSearchParams({ word, window: "4", limit: "30" });
      const response = await fetch(`/api/collocations?${params}`, { signal: nextController.signal });
      const body = await response.json() as Response;
      if (!response.ok) throw new Error(body.error ?? "The contextual timeline could not be calculated.");
      if (!nextController.signal.aborted) {
        setResult(body);

      }
    } catch (reason) {
      if (!nextController.signal.aborted) setError(reason instanceof Error ? reason.message : "The contextual timeline could not be calculated.");
    } finally {
      if (!nextController.signal.aborted) setLoading(false);
    }
  };

  const contexts = useMemo(() => {
    if (!current) return [];
    const totals = new Map<string, number>();
    for (const period of current.periods) for (const item of period.collocations) {
      totals.set(item.word, (totals.get(item.word) ?? 0) + item.cooccurrence_sentences);
    }
    return [...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 6).map(([context]) => context);
  }, [current]);

  const chart = useMemo(() => {
    if (!current) return null;
    const width = 760, height = 230, left = 44, right = 20, top = 18, bottom = 38;
    const x = (index: number) => left + index * (width - left - right) / Math.max(1, current.periods.length - 1);
    const values = contexts.flatMap((context) => current.periods.flatMap((period) => {
      const item = period.collocations.find((entry) => entry.word === context);
      return item && item.word_sentences > 0 ? [item.cooccurrence_sentences / item.word_sentences * 100] : [];
    }));
    const maxValue = Math.max(1, ...values);
    const y = (value: number) => height - bottom - value / maxValue * (height - top - bottom);
    const lines = contexts.map((context) => {
      let path = "", open = false;
      current.periods.forEach((period, index) => {
        const item = period.collocations.find((entry) => entry.word === context);
        if (!item || item.word_sentences <= 0) { open = false; return; }
        path += `${open ? "L" : "M"}${x(index)},${y(item.cooccurrence_sentences / item.word_sentences * 100)} `;
        open = true;
      });
      return path.trim();
    });
    return { width, height, x, y, lines, maxValue };
  }, [contexts, current]);

  const selected = current?.periods.find((period) => period.period === selectedPeriod);
  const selectedAssociation = selected?.collocations.find((item) => item.word === selectedContext);

  return <section className="drift-section contextual-timeline" aria-labelledby="contextual-timeline-heading">
    <div className="semantic-panel-head"><div><span>07 / CONTEXTUAL USAGE · COLLOCATION FALLBACK</span><h3 id="contextual-timeline-heading">Associations through the sample</h3><p>Sentence-window co-occurrence rates for <em>{word}</em>. This view does not assign sense clusters.</p></div></div>
    {!current && <div className="context-timeline-intro"><p>Calculate the top supported context words in each represented century, then compare their prevalence among sentences containing the target. Each period is computed from its sampled source books.</p><button type="button" className="context-timeline-load" onClick={() => void load()} disabled={loading}>{loading ? "Scanning sampled sentences…" : `Calculate timeline for “${word}”`} <ArrowRight size={14}/></button>{error && <p className="context-timeline-error" role="alert">{error}</p>}</div>}
    {loading && <p className="context-timeline-status" role="status">Scanning source sentences across represented periods. This can take a moment.</p>}
    {current && chart && <>
      <div className="context-timeline-legend" aria-label="Select a context word">{contexts.map((context, index) => <button key={context} type="button" className={selectedContext === context ? "active" : ""} onClick={() => setSelectedContext(context)}><i style={{ background: colors[index] }}/>{context}</button>)}</div>
      {contexts.length ? <div className="context-timeline-chart-wrap"><svg className="context-timeline-chart" viewBox={`0 0 ${chart.width} ${chart.height}`} role="img" aria-label={`Sentence prevalence of the six most frequent ranked context words for ${word} across sampled periods`}>
        {[0, .5, 1].map((fraction) => <g key={fraction}><line x1="44" x2={chart.width - 20} y1={chart.y(chart.maxValue * fraction)} y2={chart.y(chart.maxValue * fraction)} stroke="var(--line)" strokeDasharray={fraction ? "4 6" : undefined}/><text x="38" y={chart.y(chart.maxValue * fraction) + 4} textAnchor="end">{(chart.maxValue * fraction).toFixed(1)}%</text></g>)}
        {chart.lines.map((path, index) => <path key={contexts[index]} d={path} fill="none" stroke={colors[index]} strokeWidth={contexts[index] === selectedContext ? 3 : 2} strokeLinecap="round" strokeLinejoin="round" opacity={selectedContext && contexts[index] !== selectedContext ? .38 : 1}/>)}
        {current.periods.map((period, index) => <g key={period.period}><line x1={chart.x(index)} x2={chart.x(index)} y1="18" y2={chart.height - 38} stroke="transparent" strokeWidth="28"/><text x={chart.x(index)} y={chart.height - 14} textAnchor="middle">{period.period}</text>{contexts.map((context, contextIndex) => { const item = period.collocations.find((entry) => entry.word === context); if (!item || !item.word_sentences) return null; return <circle key={context} cx={chart.x(index)} cy={chart.y(item.cooccurrence_sentences / item.word_sentences * 100)} r={context === selectedContext ? 5 : 3.5} fill={colors[contextIndex]}/>; })}</g>)}
      </svg></div> : <p className="context-timeline-status">No context word met the minimum support threshold in the represented periods.</p>}
      {contexts.length > 0 && <details className="chart-data"><summary>View contextual prevalence values</summary><div className="drift-table-wrap"><table className="drift-table"><caption>Percent of target-bearing sentences with each context word. A dash means the association was not ranked or did not meet support in that period.</caption><thead><tr><th scope="col">Context word</th>{current.periods.map((period) => <th scope="col" key={period.period}>{period.period}</th>)}</tr></thead><tbody>{contexts.map((context) => <tr key={context}><th scope="row">{context}</th>{current.periods.map((period) => { const item = period.collocations.find((entry) => entry.word === context); return item && item.word_sentences > 0 ? <td key={period.period} title={`${item.cooccurrence_sentences} co-occurrence sentences · ${item.books_containing} books`}>{(item.cooccurrence_sentences / item.word_sentences * 100).toFixed(2)}%</td> : <td key={period.period} aria-label="Not ranked or below support">—</td>; })}</tr>)}</tbody></table></div></details>}
      <p className="context-timeline-note"><CircleHelp size={13}/> Rate = sentences containing both terms ÷ sentences containing “{word}”. Lines break where a context was not among that period’s top 30 associations or did not meet the two-sentence threshold; gaps are not zeros and are not interpolated.</p>
      <div className="context-period-picker" aria-label="Inspect period">{current.periods.map((period) => <button key={period.period} type="button" className={selectedPeriod === period.period ? "active" : ""} onClick={() => setSelectedPeriod(period.period)}>{period.period}</button>)}</div>
      {selected && <div className="context-period-detail"><div><span>{selected.period} · {selected.word_sentences.toLocaleString()} target sentences</span><p>Top 30 associations; at least {current.minimum_cooccurrence_sentences} co-occurrence sentences.</p></div>{selectedAssociation ? <><strong>{(selectedAssociation.cooccurrence_sentences / selectedAssociation.word_sentences * 100).toFixed(2)}% <small>of target sentences</small></strong><span>{selectedAssociation.cooccurrence_sentences} sentences · {selectedAssociation.books_containing} books · nPMI {selectedAssociation.normalized_pmi.toFixed(3)}</span></> : selectedContext ? <span>No ranked association for “{selectedContext}” in this period. This is not evidence of zero use.</span> : <span>Select a context word to inspect its period-specific support.</span>}</div>}
      {selectedAssociation?.evidence.length ? <div className="context-timeline-evidence"><h4><BookOpen size={14}/> Source sentences · {selectedContext} · {selectedPeriod}</h4><div>{selectedAssociation.evidence.map((item) => <article key={`${item.book_id}-${item.year}-${item.text}`}><p>{item.text}</p><span>{item.year} · {item.title}</span><a href={`https://www.gutenberg.org/ebooks/${item.book_id}`} target="_blank" rel="noreferrer">Open source book <ArrowRight size={11}/></a></article>)}</div></div> : null}
      <p className="context-timeline-caveat">Ranked sentence associations are candidate contextual patterns, not sense labels, synonyms, or evidence that meaning changed. A rank change can reflect sampling, period composition, or support thresholds.</p>
    </>}
  </section>;
}
