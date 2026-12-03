"use client";

import { ArrowLeft, ArrowRight, CircleHelp, Search, Waypoints } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import ContextualTimeline from "./ContextualTimeline";
import SemanticChord from "./SemanticChord";
import SemanticConstellation from "./SemanticConstellation";
import SemanticDriftTimeline from "./SemanticDriftTimeline";

type Neighbor = { word: string; cosine_similarity: number; count: number; position: { x: number; y: number } };
type Neighborhood = { period: string; neighbors: Neighbor[]; trajectory: { x: number; y: number } };
type Drift = { from: string; to: string; cosine_displacement: number; neighbor_turnover: number | null; shared_neighbors: number };
type Analysis = { frequency: { period: string; count: number; books_containing: number; books_in_sample: number; tokens: number; per_million: number }[]; neighborhoods: Neighborhood[]; drift: Drift[]; target_excluded_anchor_rmse_mean: number; inference_status: string; frequency_matched_controls?: { method: string; candidate_pool_size: number; requested_controls: number; matched_words: { word: string; frequency_profile_rmse: number }[]; transitions: { from: string; to: string; target_cosine_displacement: number; control_median: number | null; control_q25: number | null; control_q75: number | null; control_count: number }[]; status: string } };
type AtlasResponse = { dataset: string; profile: string; model: string; reference_period: string; generated_at: string; configuration: Record<string, unknown> & { minimum_books_containing_each_period?: number }; projection: string; limitations: string; suggestions: string[]; word: string; analysis: Analysis | null; error?: string };
type DistributionalProfile = { period: string; target_occurrences: number; books_containing: number; context_pair_count: number; contexts: { word: string; positive_pmi: number; cooccurrences: number; evidence: { book_id: string; title: string; year: number; source_url: string; text: string } | null }[] };
type DistributionalResponse = { word: string; method: string; limitations: string; analysis: { profiles: DistributionalProfile[]; transitions: { from: string; to: string; jensen_shannon_divergence: number | null; from_context_pairs: number; to_context_pairs: number; shared_context_types: number }[] } | null; error?: string };
type SeedMetric = { seed_count: number; mean: number | null; sample_sd: number | null; minimum: number | null; maximum: number | null };
type SeedStabilityResponse = { word: string; seeds: number[]; interpretation: string; analysis: { transitions: { from: string; to: string; cosine_displacement: SeedMetric; neighbor_turnover: SeedMetric; raw_by_seed: { seed: number; cosine_displacement: number; neighbor_turnover: number }[] }[] } | null; error?: string };

export default function SemanticAtlas() {
  const [data, setData] = useState<AtlasResponse | null>(null);
  const [distributional, setDistributional] = useState<DistributionalResponse | null>(null);
  const [seedStability, setSeedStability] = useState<SeedStabilityResponse | null>(null);
  const [word, setWord] = useState("");
  const [query, setQuery] = useState("");
  const [period, setPeriod] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const loadWord = async (value?: string) => {
    setLoading(true);
    const url = value ? `/api/semantic?word=${encodeURIComponent(value.trim().toLowerCase())}` : "/api/semantic";
    try {
      const requestedWord = value?.trim().toLowerCase() || word;
      const [response, distributionalResponse, seedResponse] = await Promise.all([
        fetch(url), fetch(`/api/distributional?word=${encodeURIComponent(requestedWord)}`),
        fetch(`/api/seed-stability?word=${encodeURIComponent(requestedWord)}`),
      ]);
      const [result, distributionalResult, seedResult] = await Promise.all([
        response.json() as Promise<AtlasResponse>, distributionalResponse.json() as Promise<DistributionalResponse>,
        seedResponse.json() as Promise<SeedStabilityResponse>,
      ]);
      if (!response.ok) throw new Error(result.error ?? "Unable to load semantic artifacts.");
      setData(result); setWord(result.word); setError(""); setPeriod("");
      setDistributional(distributionalResponse.ok ? distributionalResult : null);
      setSeedStability(seedResponse.ok ? seedResult : null);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to load semantic artifacts."); }
    finally { setLoading(false); }
  };
  useEffect(() => {
    let active = true;
    Promise.all([fetch("/api/semantic"), fetch("/api/distributional"), fetch("/api/seed-stability")]).then(async ([response, distributionalResponse, seedResponse]) => {
      const [result, distributionalResult, seedResult] = await Promise.all([
        response.json() as Promise<AtlasResponse>, distributionalResponse.json() as Promise<DistributionalResponse>,
        seedResponse.json() as Promise<SeedStabilityResponse>,
      ]);
      if (!response.ok) throw new Error(result.error ?? "Unable to load semantic artifacts.");
      if (active) { setData(result); setWord(result.word); setError(""); setDistributional(distributionalResponse.ok ? distributionalResult : null); setSeedStability(seedResponse.ok ? seedResult : null); }
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "Unable to load semantic artifacts.");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);
  const analysis = data?.analysis;
  const selected = analysis?.neighborhoods.find((item) => item.period === period) ?? analysis?.neighborhoods.at(-1);
  const selectedContext = distributional?.analysis?.profiles.find((item) => item.period === (period || selected?.period)) ?? distributional?.analysis?.profiles.at(-1);
  const trajectoryPath = useMemo(() => {
    if (!analysis) return "";
    return analysis.neighborhoods.map((point, index) => `${index ? "L" : "M"}${60 + (point.trajectory.x + 1) * 330},${190 - point.trajectory.y * 130}`).join(" ");
  }, [analysis]);
  const submit = (event: React.FormEvent) => { event.preventDefault(); if (query.trim()) void loadWord(query); };

  return <main className="semantic-page" id="top">
    <header className="semantic-top"><Link href="/" className="back-link"><ArrowLeft size={15}/> Return to the observatory</Link><span>LEXICON ATLAS <i>·</i> SEMANTIC LABORATORY</span><Link href="/methodology#embeddings" className="method-shortcut">How to read this <CircleHelp size={13}/></Link></header>
    <div className="semantic-wrap">
      <div className="semantic-kicker"><Waypoints size={15}/><span>HISTORICAL EMBEDDING EXPLORER</span><i>MODEL-BASED · EXPLORATORY</i></div>
      <h1>Meaning leaves <em>traces.</em></h1>
      <p className="semantic-deck">Compare a word’s learned neighborhood through time. Each path is a model estimate, measured against a small and uneven literary sample.</p>
      <form className="semantic-search" onSubmit={submit}><Search size={17}/><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={`Search a trained word${word ? ` · current: ${word}` : ""}`} aria-label="Search aligned semantic vocabulary"/><button type="submit" aria-label="Search semantic word"><ArrowRight size={17}/></button></form>
      {error && <div className="semantic-empty"><CircleHelp size={18}/><p>{error}</p><p>Train and align the local PG-19 starter profile to produce this view. The frequency observatory remains available.</p><Link href="/">Open word observatory <ArrowRight size={13}/></Link></div>}
      {loading && !data && <div className="loading-state"><span className="loading-orbit"/><p>Aligning the record…</p></div>}
      {analysis && data && <>
        <div className="semantic-warning"><CircleHelp size={17}/><div><strong>Exploratory displacement · insufficient evidence for inference</strong><p>{data.limitations} Atlas targets must appear in at least {data.configuration.minimum_books_containing_each_period ?? "the configured number of"} sampled books in every period. Alignment fit is reported below; it does not establish that a word changed meaning.</p></div></div>
        <div className="semantic-word-head"><div><span className="semantic-label">TARGET WORD</span><h2><em>{word}</em></h2></div><div className="semantic-provenance"><span>{data.model}</span><span>REFERENCE {data.reference_period}</span><span>{analysis.frequency.reduce((sum, point) => sum + point.books_in_sample, 0)} book-period observations</span></div></div>
        <div className="semantic-grid">
          <section className="semantic-panel trajectory-panel"><div className="semantic-panel-head"><div><span>01 / SHARED PROJECTION</span><h3>Trajectory through the model space</h3><p>{data.projection}</p></div></div>
            <svg viewBox="0 0 780 230" role="group" aria-label={`Exploratory semantic trajectory of ${word} across sampled historical periods`} className="trajectory-svg"><line x1="60" x2="720" y1="190" y2="190"/><line x1="390" x2="390" y1="24" y2="190"/><path d={trajectoryPath} className="trajectory-line"/>{analysis.neighborhoods.map((point) => { const x=60+(point.trajectory.x+1)*330, y=190-point.trajectory.y*130; return <g key={point.period} className={period===point.period?"selected-trajectory-point":""}><circle cx={x} cy={y} r="13" className="trajectory-hit"/><circle cx={x} cy={y} r={period===point.period?"6":"4"} className="trajectory-point"/><text x={x} y={y-13} textAnchor="middle">{point.period}</text><rect x={x-32} y={y-28} width="64" height="55" fill="transparent" onClick={()=>setPeriod(point.period)} onKeyDown={(event)=>{if(event.key==="Enter"||event.key===" "){event.preventDefault();setPeriod(point.period);}}} tabIndex={0} role="button" aria-label={`Select ${point.period} neighborhood`}/></g>; })}</svg>
            <div className="trajectory-foot"><span><i/> {word} · each point is one sampled century</span><span>Coordinates are local to this word</span></div>
            <details className="chart-data"><summary>View trajectory and corpus values</summary><table><caption>Observed target frequency and projection by period</caption><thead><tr><th>Period</th><th>Occurrences</th><th>Books with term</th><th>Per million</th><th>X</th><th>Y</th></tr></thead><tbody>{analysis.frequency.map((point, index)=><tr key={point.period}><th scope="row">{point.period}</th><td>{point.count}</td><td>{point.books_containing}/{point.books_in_sample}</td><td>{point.per_million.toFixed(2)}</td><td>{analysis.neighborhoods[index].trajectory.x.toFixed(3)}</td><td>{analysis.neighborhoods[index].trajectory.y.toFixed(3)}</td></tr>)}</tbody></table></details>
          </section>
          <section className="semantic-panel neighbors-panel"><div className="semantic-panel-head"><div><span>03 / NEIGHBORHOOD</span><h3>{selected?.period ?? "Period"} associations</h3><p>Nearest model neighbors · cosine similarity</p></div></div><div className="period-pills">{analysis.neighborhoods.map((item)=><button key={item.period} onClick={()=>setPeriod(item.period)} className={selected?.period===item.period?"active":""}>{item.period}</button>)}</div><div className="neighbor-list">{selected?.neighbors.map((item,index)=><button type="button" key={item.word} className="neighbor-row" aria-label={`Inspect trajectory for ${item.word}`} onClick={()=>void loadWord(item.word)}><span>{String(index+1).padStart(2,"0")}</span><strong>{item.word}</strong><div><i style={{width:`${Math.max(2,item.cosine_similarity*100)}%`}}/></div><small>{item.cosine_similarity.toFixed(3)}</small></button>)}</div><div className="neighbor-caption">Neighbors are distributional associations in the trained sample, not synonyms or dictionary senses. Select a term to inspect its trajectory and source evidence.</div></section>
        </div>
        <SemanticConstellation word={word} neighborhoods={analysis.neighborhoods} selectedPeriod={selected?.period ?? ""} onSelectPeriod={setPeriod} onSelectWord={(value) => void loadWord(value)}/>
        <SemanticChord word={word} periods={analysis.neighborhoods.map((item) => item.period)} selectedPeriod={selected?.period ?? analysis.neighborhoods.at(-1)?.period ?? ""} onSelectPeriod={(value) => setPeriod(value)} onSelectWord={(value) => void loadWord(value)}/>
        <SemanticDriftTimeline word={word} neighborhoods={analysis.neighborhoods} transitions={analysis.drift} support={analysis.frequency} alignmentRmse={analysis.target_excluded_anchor_rmse_mean}/>
        <section className="drift-section"><div className="semantic-panel-head"><div><span>05 / NON-EMBEDDING BASELINE</span><h3>Observed context distribution</h3><p>Sentence-bounded token-window co-occurrences with positive PMI profiles and Jensen–Shannon divergence.</p></div></div>{distributional?.analysis ? <><div className="drift-table-wrap"><table className="drift-table"><thead><tr><th>Transition</th><th>Jensen–Shannon divergence</th><th>Context pairs</th><th>Shared context types</th></tr></thead><tbody>{distributional.analysis.transitions.map((item)=><tr key={item.from}><th scope="row">{item.from} <ArrowRight size={12}/> {item.to}</th><td>{item.jensen_shannon_divergence?.toFixed(3) ?? "Insufficient support"}</td><td>{item.from_context_pairs.toLocaleString()} → {item.to_context_pairs.toLocaleString()}</td><td>{item.shared_context_types.toLocaleString()}</td></tr>)}</tbody></table></div><div className="collocation-list">{selectedContext?.contexts.map((item, index)=><details className="collocation-item" key={item.word}><summary><span className="collocation-rank">{String(index + 1).padStart(2, "0")}</span><strong>{item.word}</strong><span className="collocation-bar"><i style={{ width: `${Math.max(3, Math.min(100, item.positive_pmi * 12))}%` }} /></span><span className="collocation-score">{item.positive_pmi.toFixed(2)}</span><span className="collocation-count">PPMI · {item.cooccurrences} pairs</span></summary>{item.evidence && <div className="collocation-evidence"><div><p>{item.evidence.text}</p><span>{item.evidence.year} · {item.evidence.title}</span><a href={item.evidence.source_url} target="_blank" rel="noreferrer">Open PG-19 source <ArrowRight size={11}/></a></div></div>}</details>)}</div><div className="drift-caution">{distributional.limitations} Context profile: {selectedContext?.period}; {selectedContext?.target_occurrences.toLocaleString()} observed target tokens, {selectedContext?.books_containing} books, {selectedContext?.context_pair_count.toLocaleString()} context pairs.</div></> : <div className="drift-caution">No comparable context profile is available for this word at the current support threshold.</div>}</section>
        <ContextualTimeline word={word}/>
        <section className="drift-section"><div className="semantic-panel-head"><div><span>06 / TRAINING SEED SENSITIVITY</span><h3>Variation across model initializations</h3><p>{seedStability?.seeds.length ? `Same corpus and configuration · seeds ${seedStability.seeds.join(", ")}` : "Three independently seeded models on the same corpus"}</p></div></div>{seedStability?.analysis ? <><div className="drift-table-wrap"><table className="drift-table"><thead><tr><th>Transition</th><th>Cosine displacement mean ± sample SD</th><th>Neighbor turnover mean ± sample SD</th><th>Seeds</th></tr></thead><tbody>{seedStability.analysis.transitions.map((item)=><tr key={item.from}><th scope="row">{item.from} <ArrowRight size={12}/> {item.to}</th><td>{item.cosine_displacement.mean?.toFixed(3) ?? "—"} ± {item.cosine_displacement.sample_sd?.toFixed(3) ?? "—"}</td><td>{item.neighbor_turnover.mean?.toFixed(3) ?? "—"} ± {item.neighbor_turnover.sample_sd?.toFixed(3) ?? "—"}</td><td>{item.cosine_displacement.seed_count}</td></tr>)}</tbody></table></div><details className="chart-data"><summary>View measurements by seed</summary><div className="drift-table-wrap"><table className="drift-table"><thead><tr><th>Transition</th><th>Seed</th><th>Cosine displacement</th><th>Neighbor turnover</th></tr></thead><tbody>{seedStability.analysis.transitions.flatMap((transition)=>transition.raw_by_seed.map((item)=><tr key={`${transition.from}-${item.seed}`}><th scope="row">{transition.from} <ArrowRight size={12}/> {transition.to}</th><td>{item.seed}</td><td>{item.cosine_displacement.toFixed(4)}</td><td>{item.neighbor_turnover.toFixed(4)}</td></tr>))}</tbody></table></div></details><div className="drift-caution">{seedStability.interpretation}</div></> : <div className="drift-caution">Seed sensitivity was computed for the 100 most frequent eligible terms. This word is outside that sensitivity subset; no spread is inferred for it.</div>}</section>
        <section className="drift-section"><div className="semantic-panel-head"><div><span>07 / FREQUENCY MATCHED CONTROLS</span><h3>Displacement among similarly frequent words</h3><p>Controls are selected by their six-period frequency profile within the eligible candidate pool.</p></div></div>{analysis.frequency_matched_controls ? <><div className="drift-table-wrap"><table className="drift-table"><thead><tr><th>Transition</th><th>Target displacement</th><th>Control median</th><th>Control middle 50%</th><th>Matched</th></tr></thead><tbody>{analysis.frequency_matched_controls.transitions.map((item)=><tr key={item.from}><th scope="row">{item.from} <ArrowRight size={12}/> {item.to}</th><td>{item.target_cosine_displacement.toFixed(3)}</td><td>{item.control_median?.toFixed(3) ?? "—"}</td><td>{item.control_q25?.toFixed(3) ?? "—"}–{item.control_q75?.toFixed(3) ?? "—"}</td><td>{item.control_count}</td></tr>)}</tbody></table></div><details className="chart-data"><summary>Inspect matched control words ({analysis.frequency_matched_controls.matched_words.length})</summary><p>{analysis.frequency_matched_controls.matched_words.map((item)=>`${item.word} (${item.frequency_profile_rmse.toFixed(3)})`).join(" · ")}</p></details><div className="drift-caution">{analysis.frequency_matched_controls.method} {analysis.frequency_matched_controls.status}. Matching within the analyzed vocabulary is descriptive and does not control for author, genre, or corpus composition.</div></> : <div className="drift-caution">Frequency-matched control results are not present in this artifact. Rebuild the semantic atlas.</div>}</section>
        <div className="semantic-source"><span>DATASET {data.dataset} · PROFILE {data.profile} · GENERATED {data.generated_at}</span><Link href="/methodology#embeddings">Read model and alignment methods <ArrowRight size={13}/></Link></div>
      </>}
    </div>
  </main>;
}
