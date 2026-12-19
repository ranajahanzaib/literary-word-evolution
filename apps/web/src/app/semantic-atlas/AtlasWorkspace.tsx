"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { exportAtlasSvg } from "./atlas-export";
import { modes, readAtlasUrl, updateAtlasUrl, type AtlasMode } from "./atlas-url";
import ContextualTimeline from "./ContextualTimeline";
import SemanticChord from "./SemanticChord";
import SemanticConstellation from "./SemanticConstellation";
import SemanticDriftTimeline from "./SemanticDriftTimeline";

type Neighbor = { word: string; cosine_similarity: number; count: number; position: { x: number; y: number } };
type Neighborhood = { period: string; neighbors: Neighbor[]; trajectory: { x: number; y: number } };
type Drift = { from: string; to: string; cosine_displacement: number; neighbor_turnover: number | null; shared_neighbors: number };
type Support = { period: string; count: number; books_containing: number; books_in_sample: number; tokens: number; per_million: number };
type Analysis = { neighborhoods: Neighborhood[]; drift: Drift[]; frequency: Support[]; target_excluded_anchor_rmse_mean: number };
type Point = { period: string; word: string; x: number; y: number; target: boolean };
type Projection = { projection_id: string; method: "pca" | "umap"; points: Point[]; available_words: string[] };
type Evidence = { passage_id: string; book_id: string; title: string; year: number; text: string };

const labels: Record<AtlasMode, string> = {
  trajectories: "Semantic trajectories", neighborhoods: "Semantic neighborhoods", radial: "Radial relationships",
  chord: "Historical chord", projection: "Shared projection", contexts: "Contextual usage",
};
const colors = ["#df896d", "#78b8ce", "#b5c987", "#bd9ad0", "#d6b56d"];

export default function AtlasWorkspace({ word, analysis, period, onWord, onPeriod, search, setSearch }: {
  word: string; analysis: Analysis; period: string; onWord: (word: string, writeUrl?: boolean) => void;
  onPeriod: (period: string, replace?: boolean) => void; search: string; setSearch: (value: string) => void;
}) {
  const [mode, setMode] = useState<AtlasMode>("trajectories");
  const [method, setMethod] = useState<"pca" | "umap">("pca");
  const [compare, setCompare] = useState<string[]>([]);
  const [adding, setAdding] = useState("");
  const [notice, setNotice] = useState("");
  const [inspected, setInspected] = useState<{ target: string; term: string } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [range, setRange] = useState<[string, string]>(["", ""]);
  const [plotLabels, setLabels] = useState<"targets" | "all" | "none">("targets");
  const [fullscreen, setFullscreen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const visual = useRef<HTMLDivElement>(null);
  const periods = analysis.neighborhoods.map((item) => item.period);
  const start = Math.max(0, periods.indexOf(range[0]));
  const end = range[1] && periods.includes(range[1]) ? Math.max(start, periods.indexOf(range[1])) : periods.length - 1;
  const visiblePeriods = periods.slice(start, end + 1);
  const activePeriod = visiblePeriods.includes(period) ? period : visiblePeriods.at(-1) ?? "";
  const inspectTerm = (term: string) => {
    setInspected({ target: word, term });
    updateAtlasUrl({ inspect: term }, true);
  };
  const words = [word, ...compare.filter((item) => item !== word)].slice(0, 5);
  const inspectWord = inspected?.target === word ? inspected.term : word;

  useEffect(() => {
    const sync = () => {
      const state = readAtlasUrl();
      setMode(state.mode); setMethod(state.method); setCompare(state.compare);
      setRange([state.from, state.to]);
      setPlaying(false); setInspected(state.inspect ? { target: state.word || word, term: state.inspect } : null);
    };
    sync();
    window.addEventListener("popstate", sync);
    const full = () => setFullscreen(document.fullscreenElement === root.current);
    document.addEventListener("fullscreenchange", full);
    return () => { window.removeEventListener("popstate", sync); document.removeEventListener("fullscreenchange", full); };
  }, [word]);
  useEffect(() => {
    if (!playing || !visiblePeriods.length) return;
    const timer = window.setInterval(() => {
      const next = visiblePeriods[(visiblePeriods.indexOf(activePeriod) + 1) % visiblePeriods.length];
      onPeriod(next, true);
    }, 2000 / speed);
    return () => window.clearInterval(timer);
  }, [playing, speed, activePeriod, visiblePeriods, onPeriod]);

  const projection = useQuery({
    queryKey: ["atlas-projection", words.join(","), method],
    enabled: mode === "trajectories" || mode === "projection",
    queryFn: async ({ signal }) => {
      const response = await fetch(`/api/atlas-projection?${new URLSearchParams({ words: words.join(","), method })}`, { signal });
      const result = await response.json() as Projection & { error?: string };
      if (!response.ok) throw new Error(result.error || "Shared projection is unavailable.");
      return result;
    },
  });
  const evidence = useQuery({
    queryKey: ["atlas-evidence", inspectWord, activePeriod],
    enabled: Boolean(inspectWord && activePeriod),
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ q: inspectWord, limit: "1" });
      const years = /^(\d{4})-(\d{4})$/.exec(activePeriod);
      if (years) { params.set("year_from", years[1]); params.set("year_to", years[2]); }
      else params.set("period", activePeriod);
      const response = await fetch(`/api/concordance?${params}`, { signal });
      if (!response.ok) throw new Error("Source evidence is unavailable.");
      const result = await response.json() as { results: Evidence[] };
      return result.results[0] ?? null;
    },
  });
  const changeMode = (next: AtlasMode) => { setMode(next); setPlaying(false); setNotice(""); updateAtlasUrl({ mode: next }); };
  const changeMethod = (next: "pca" | "umap") => { setMethod(next); updateAtlasUrl({ projection: next }); };
  const changeCompare = (next: string[]) => { setCompare(next); updateAtlasUrl({ compare: next.join(",") || null }); };
  const changeRange = (next: [string, string]) => {
    if (next[0] && next[1] && periods.indexOf(next[0]) > periods.indexOf(next[1])) return;
    setRange(next);
    updateAtlasUrl({ from: next[0] || null, to: next[1] || null });
    const subset = periods.slice(Math.max(0, periods.indexOf(next[0])),
      next[1] && periods.includes(next[1]) ? periods.indexOf(next[1]) + 1 : periods.length);
    if (subset.length && !subset.includes(activePeriod)) onPeriod(subset.at(-1)!, true);
  };
  const selectPrimary = async (next: string) => {
    if (next === word) return;
    try {
      const response = await fetch(`/api/semantic?word=${encodeURIComponent(next)}`);
      if (!response.ok) { setNotice("This word has no aligned trajectory in the current sample."); return; }
    } catch { setNotice("Could not check this word."); return; }
    const nextCompare = (compare.includes(next)
      ? [word, ...compare.filter((item) => item !== next && item !== word)]
      : compare.filter((item) => item !== next && item !== word)).slice(0, 4);
    setCompare(nextCompare); setInspected(null);
    updateAtlasUrl({ word: next, compare: nextCompare.join(",") || null, inspect: null });
    onWord(next, false);
  };
  const addWord = async (event: React.FormEvent) => {
    event.preventDefault();
    const next = adding.trim().toLowerCase();
    if (!next || words.includes(next) || words.length >= 5) return;
    try {
      const response = await fetch(`/api/semantic?word=${encodeURIComponent(next)}`);
      if (!response.ok) { setNotice("This word has no aligned trajectory in the current sample."); return; }
      changeCompare([...compare.filter((item) => item !== word), next].slice(0, 4));
      setAdding(""); setNotice("");
    } catch { setNotice("Could not check this word."); }
  };
  const exportView = async (format: "svg" | "png") => {
    const svgs = [...(visual.current?.querySelectorAll("svg") ?? [])];
    const svg = svgs.sort((a, b) => b.getBoundingClientRect().width * b.getBoundingClientRect().height -
      a.getBoundingClientRect().width * a.getBoundingClientRect().height)[0];
    if (!svg || svg.getBoundingClientRect().width < 100) { setNotice("Load a visualization before exporting."); return; }
    try { await exportAtlasSvg(svg, format, `semantic-${word}-${mode}`); setNotice(""); }
    catch { setNotice("The visualization could not be exported."); }
  };
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (root.current?.requestFullscreen) await root.current.requestFullscreen();
      else setNotice("Fullscreen is unavailable in this browser.");
    } catch { setNotice("Fullscreen is unavailable in this browser."); }
  };
  const selected = analysis.neighborhoods.find((item) => item.period === activePeriod);
  return <div className="atlas-workspace" ref={root}>
    <aside className="atlas-controls" aria-label="Atlas controls">
      <h2>Workspace controls</h2>
      <form className="atlas-form" onSubmit={(event) => { event.preventDefault(); if (search.trim()) onWord(search.trim().toLowerCase()); }}>
        <label htmlFor="atlas-search">Target word</label>
        <input id="atlas-search" aria-label="Search aligned semantic vocabulary" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={word}/>
        <button aria-label="Search semantic word" type="submit">Search</button>
      </form>
      <fieldset className="atlas-modes"><legend>Visualization</legend>
        {modes.map((item) => <button type="button" key={item} aria-pressed={mode === item} onClick={() => changeMode(item)}>{labels[item]}</button>)}
      </fieldset>
      <div className="atlas-set"><h3>Comparison set</h3>
        {words.map((item, index) => <div className="atlas-chip" key={item}>
          <button type="button" aria-pressed={item === word} onClick={() => void selectPrimary(item)}><i style={{ background: colors[index] }}/>{item}</button>
          {item !== word && <button type="button" aria-label={`Remove ${item}`} onClick={() => changeCompare(compare.filter((entry) => entry !== item))}>×</button>}
        </div>)}
        <form className="atlas-form" onSubmit={(event) => void addWord(event)}>
          <label htmlFor="atlas-add">Add comparison word</label>
          <input id="atlas-add" value={adding} onChange={(event) => setAdding(event.target.value)} disabled={words.length >= 5}/>
          <button disabled={words.length >= 5}>Add word</button>
        </form>
      </div>
      <label className="atlas-field">Selected period
        <select value={activePeriod} onChange={(event) => onPeriod(event.target.value)}>
          {visiblePeriods.map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
      </label>
      <label className="atlas-field">Projection method
        <select value={method} onChange={(event) => changeMethod(event.target.value as "pca" | "umap")}>
          <option value="pca">PCA</option><option value="umap">UMAP</option>
        </select>
      </label>
      <label className="atlas-field">Range start
        <select value={range[0]} onChange={(event) => changeRange([event.target.value, range[1]])}>
          <option value="">First period</option>
          {periods.map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
      </label>
      <label className="atlas-field">Range end
        <select value={range[1]} onChange={(event) => changeRange([range[0], event.target.value])}>
          <option value="">Last period</option>
          {periods.map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
      </label>
      {(mode === "trajectories" || mode === "projection") && <label className="atlas-field">Plot labels
        <select value={plotLabels} onChange={(event) => setLabels(event.target.value as typeof plotLabels)}>
          <option value="targets">Targets</option><option value="all">All points</option><option value="none">None</option>
        </select>
      </label>}
      <button type="button" onClick={() => void toggleFullscreen()}>{fullscreen ? "Exit fullscreen" : "Enter fullscreen"}</button>
    </aside>
    <section className="atlas-center" aria-label="Semantic visualization">
      <header className="atlas-view-head"><div><span>Semantic Atlas</span><h2>{labels[mode]}</h2></div>
        <div className="atlas-exports"><button onClick={() => void exportView("svg")}>SVG</button><button onClick={() => void exportView("png")}>PNG</button></div>
      </header>
      {notice && <p role="status" className="atlas-notice">{notice}</p>}
      <div ref={visual} className="atlas-visual">
        {(mode === "trajectories" || mode === "projection") && <>
          {projection.isPending && <p role="status">Loading shared projection…</p>}
          {projection.isError && <p role="status">{projection.error.message}</p>}
          {projection.isError && mode === "trajectories" && words.length === 1 &&
            <LocalTrajectory word={word} neighborhoods={analysis.neighborhoods} period={activePeriod} onPeriod={onPeriod}/>}
          {projection.data && <SharedPlot data={projection.data} words={words} period={activePeriod}
            trajectory={mode === "trajectories"} onPeriod={onPeriod} onInspect={inspectTerm} periods={visiblePeriods} labels={plotLabels}/>}
        </>}
        {mode === "neighborhoods" && <section>
          <h3>{word} · {activePeriod}</h3><p>Nearest neighbors ranked by cosine similarity.</p>
          <svg viewBox="0 0 620 460" role="group" aria-label="Semantic neighborhood chart">
            {selected?.neighbors.slice(0, 12).map((item, index) => <g key={item.word} role="button" tabIndex={0}
              aria-label={`Inspect ${item.word}`} onClick={() => inspectTerm(item.word)}
              onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); inspectTerm(item.word); } }}>
              <text x="8" y={index * 36 + 25} fill="currentColor">{item.word}</text>
              <rect x="150" y={index * 36 + 9} width={Math.max(1, item.cosine_similarity * 380)} height="19" rx="3" fill={colors[0]}/>
              <text x="550" y={index * 36 + 25} fill="currentColor">{item.cosine_similarity.toFixed(3)}</text>
            </g>)}
          </svg>
          <div className="atlas-neighbor-list">{selected?.neighbors.map((item) => <button key={item.word}
            onClick={() => inspectTerm(item.word)}>{item.word} · {item.cosine_similarity.toFixed(3)}</button>)}</div>
        </section>}
        {mode === "radial" && <SemanticConstellation word={word} neighborhoods={analysis.neighborhoods.filter((item) => visiblePeriods.includes(item.period))}
          selectedPeriod={activePeriod} onSelectPeriod={onPeriod} onSelectWord={onWord} onInspectWord={inspectTerm}/>}
        {mode === "chord" && <SemanticChord word={word} periods={visiblePeriods} selectedPeriod={activePeriod}
          onSelectPeriod={onPeriod} onSelectWord={onWord} onInspectWord={inspectTerm}/>}
        {mode === "contexts" && <ContextualTimeline key={word} word={word} period={activePeriod} onPeriod={onPeriod}/>}
      </div>
      {mode === "trajectories" && <details className="atlas-research-details">
        <summary>Displacement and alignment details</summary>
        <SemanticDriftTimeline word={word} neighborhoods={analysis.neighborhoods} transitions={analysis.drift}
          support={analysis.frequency} alignmentRmse={analysis.target_excluded_anchor_rmse_mean}/>
      </details>}
    </section>
    <aside className="atlas-inspector" aria-label="Source evidence inspector">
      <h2>Evidence inspector</h2><span>{activePeriod}</span><h3>{inspectWord}</h3>
      {evidence.isPending && <p role="status">Finding source passage…</p>}
      {evidence.isError && <p role="status">Source evidence is unavailable.</p>}
      {evidence.data && <><blockquote>{evidence.data.text}</blockquote>
        <p>{evidence.data.title} · {evidence.data.year}</p><small>{evidence.data.passage_id}</small>
        <a href={`https://www.gutenberg.org/ebooks/${evidence.data.book_id}`} target="_blank" rel="noreferrer">Open source book</a></>}
      {!evidence.isPending && !evidence.isError && !evidence.data && <p>No indexed passage for this period.</p>}
      {inspectWord !== word && <button onClick={() => void selectPrimary(inspectWord)}>Explore {inspectWord}</button>}
      <p className="atlas-caveat">Associations describe the sampled corpus. Projection distances do not measure semantic change.</p>
    </aside>
    <footer className="atlas-timeline" aria-label="Historical playback timeline">
      <button type="button" onClick={() => setPlaying(!playing)}>{playing ? "Pause" : "Play"} timeline</button>
      <label>Speed <select value={speed} onChange={(event) => setSpeed(Number(event.target.value))}>
        <option value={0.5}>0.5×</option><option value={1}>1×</option><option value={2}>2×</option>
      </select></label>
      {visiblePeriods.map((item) => <button key={item} aria-pressed={activePeriod === item}
        className={activePeriod === item ? "active" : ""} onClick={() => { setPlaying(false); onPeriod(item); }}>{item}</button>)}
    </footer>
  </div>;
}

function SharedPlot({ data, words, period, trajectory, onPeriod, onInspect, periods, labels }: {
  data: Projection; words: string[]; period: string; trajectory: boolean; periods: string[];
  labels: "targets" | "all" | "none";
  onPeriod: (period: string) => void; onInspect: (term: string) => void;
}) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const points = trajectory ? data.points.filter((point) => words.includes(point.word) && periods.includes(point.period))
    : data.points.filter((point) => point.period === period);
  const maxX = Math.max(1e-6, ...data.points.map((p) => p.x)), minX = Math.min(0, ...data.points.map((p) => p.x));
  const maxY = Math.max(1e-6, ...data.points.map((p) => p.y)), minY = Math.min(0, ...data.points.map((p) => p.y));
  const x = (n: number) => 50 + (n - minX) / (maxX - minX) * 590;
  const y = (n: number) => 390 - (n - minY) / (maxY - minY) * 340;
  return <div className="atlas-plot">
    <div className="atlas-plot-tools">
      <button onClick={() => setZoom((value) => Math.min(4, value * 1.4))}>Zoom in</button>
      <button onClick={() => setZoom((value) => Math.max(1, value / 1.4))}>Zoom out</button>
      <button onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}>Reset view</button>
      <span>Drag the background to pan.</span>
    </div>
    <svg viewBox="0 0 700 440" role="group" aria-label={trajectory ? "Shared semantic trajectories" : "Shared semantic space"}
      onPointerDown={(event) => {
        if ((event.target as Element).closest("[role=button]")) return;
        drag.current = { x: event.clientX, y: event.clientY, px: pan.x, py: pan.y };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        const ratio = 700 / event.currentTarget.getBoundingClientRect().width;
        setPan({ x: drag.current.px + (event.clientX - drag.current.x) * ratio,
          y: drag.current.py + (event.clientY - drag.current.y) * ratio });
      }}
      onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
      <g transform={`translate(${350 + pan.x} ${220 + pan.y}) scale(${zoom}) translate(-350 -220)`}>
      <path d="M50 25 V390 H660" fill="none" stroke="currentColor" opacity=".3"/>
      {trajectory && words.map((word, index) => {
        const series = points.filter((p) => p.word === word).sort((a, b) => a.period.localeCompare(b.period));
        return <polyline key={word} points={series.map((p) => `${x(p.x)},${y(p.y)}`).join(" ")}
          stroke={colors[index]} strokeWidth="2.5" fill="none"/>;
      })}
      {points.map((point) => {
        const index = words.indexOf(point.word), color = colors[index] ?? "#8e9ba7";
        const activate = () => { onPeriod(point.period); onInspect(point.word); };
        return <g key={`${point.period}:${point.word}`} role="button" tabIndex={0}
          aria-label={`Inspect ${point.word} in ${point.period}`} onClick={activate}
          onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(); } }}>
          <circle cx={x(point.x)} cy={y(point.y)} r={point.period === period ? 7 : 5} fill={color}
            stroke={point.period === period ? "currentColor" : "none"} strokeWidth="2"/>
          <title>{point.word} · {point.period}</title>
          {labels !== "none" && (labels === "all" || index >= 0) && <text x={x(point.x) + 9} y={y(point.y) - 8} fill="currentColor" fontSize="12">
            {trajectory ? point.period.slice(0, 4) : point.word}</text>}
        </g>;
      })}
      </g>
    </svg>
    <p>{data.method.toUpperCase()} · {data.projection_id} · {trajectory ? "Points are discrete historical periods." : "Selected period and neighboring terms."}</p>
    <div className="atlas-plot-legend">{words.map((word, index) => <span key={word}><i style={{ background: colors[index] }}/>{word}</span>)}</div>
  </div>;
}

function LocalTrajectory({ word, neighborhoods, period, onPeriod }: {
  word: string; neighborhoods: Neighborhood[]; period: string; onPeriod: (period: string) => void;
}) {
  const points = neighborhoods.map((item) => ({
    period: item.period, x: 350 + item.trajectory.x * 280, y: 220 - item.trajectory.y * 165,
  }));
  return <div className="atlas-plot">
    <svg viewBox="0 0 700 440" role="group" aria-label={`Local trajectory of ${word}`}>
      <polyline points={points.map((point) => `${point.x},${point.y}`).join(" ")} fill="none" stroke={colors[0]} strokeWidth="3"/>
      {points.map((point) => <g key={point.period} role="button" tabIndex={0}
        aria-label={`Select ${point.period} neighborhood`} onClick={() => onPeriod(point.period)}
        onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onPeriod(point.period); } }}>
        <circle cx={point.x} cy={point.y} r={period === point.period ? 8 : 5} fill={colors[0]}/>
        <text x={point.x + 8} y={point.y - 10} fill="currentColor" fontSize="13">{point.period}</text>
      </g>)}
    </svg>
    <p>Word-local projection for {word}. Coordinates cannot be compared with other words.</p>
  </div>;
}
