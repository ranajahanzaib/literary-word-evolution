"use client";

import { ArrowLeft, ArrowRight, CircleHelp, Waypoints } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import AtlasWorkspace from "./AtlasWorkspace";
import { readAtlasUrl, updateAtlasUrl } from "./atlas-url";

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
  const request = useRef<AbortController | null>(null);
  const loadWord = async (value?: string, writeUrl = true, initialPeriod = "") => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    const target = value?.trim().toLowerCase();
    const suffix = target ? `?word=${encodeURIComponent(target)}` : "";
    try {
      const [response, distributionalResponse, seedResponse] = await Promise.all([
        fetch(`/api/semantic${suffix}`, { signal: controller.signal }),
        fetch(`/api/distributional${suffix}`, { signal: controller.signal }),
        fetch(`/api/seed-stability${suffix}`, { signal: controller.signal }),
      ]);
      const [result, distributionalResult, seedResult] = await Promise.all([
        response.json() as Promise<AtlasResponse>, distributionalResponse.json() as Promise<DistributionalResponse>,
        seedResponse.json() as Promise<SeedStabilityResponse>,
      ]);
      if (!response.ok) throw new Error(result.error ?? "Unable to load semantic artifacts.");
      if (controller.signal.aborted) return;
      setData(result); setWord(result.word); setError(""); setQuery(""); setPeriod(initialPeriod);
      setDistributional(distributionalResponse.ok ? distributionalResult : null);
      setSeedStability(seedResponse.ok ? seedResult : null);
      if (writeUrl) updateAtlasUrl({ word: result.word, inspect: null });
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Unable to load semantic artifacts.");
    } finally { if (!controller.signal.aborted) setLoading(false); }
  };
  useEffect(() => {
    const sync = () => {
      const state = readAtlasUrl();
      void loadWord(state.word, false, state.period);
    };
    sync();
    window.addEventListener("popstate", sync);
    return () => { request.current?.abort(); window.removeEventListener("popstate", sync); };
    // The URL is the source of truth on initial load and history navigation.
  }, []);
  const analysis = data?.analysis;
  const selectedContext = distributional?.analysis?.profiles.find((item) => item.period.startsWith(period.slice(0, 4)) && Boolean(period))
    ?? distributional?.analysis?.profiles.at(-1);
  const selectPeriod = (next: string, replace = false) => { setPeriod(next); updateAtlasUrl({ period: next }, replace); };

  return <main className="semantic-page atlas-page" id="top">
    <header className="semantic-top"><Link href="/" className="back-link"><ArrowLeft size={15}/> Return to the observatory</Link>
      <span>LEXICON ATLAS · SEMANTIC LABORATORY</span>
      <Link href="/methodology#embeddings" className="method-shortcut">How to read this <ArrowRight size={13}/></Link>
    </header>
    {error && <div className="semantic-empty" role="alert"><CircleHelp size={18}/><p>{error}</p><Link href="/">Open word observatory</Link></div>}
    {loading && !data && <p role="status">Loading semantic workspace…</p>}
    {analysis && data && <>
      <div className="atlas-title"><Waypoints size={20}/><div><h1>Semantic Atlas</h1><p>Historical associations · {data.model} · {data.profile}</p></div>
        <div className="semantic-word-head"><h2>{word}</h2></div></div>
      <AtlasWorkspace word={word} analysis={analysis} period={period}
        onWord={(next, writeUrl = true) => void loadWord(next, writeUrl)}
        onPeriod={selectPeriod} search={query} setSearch={setQuery}/>
      <details className="atlas-diagnostics"><summary>Research diagnostics and methods</summary>
        <div className="semantic-warning"><CircleHelp size={17}/><div><strong>Exploratory displacement</strong><p>{data.limitations}</p></div></div>
              <section className="drift-section"><div className="semantic-panel-head"><div><span>05 / NON-EMBEDDING BASELINE</span><h3>Observed context distribution</h3><p>Sentence-bounded token-window co-occurrences with positive PMI profiles and Jensen–Shannon divergence.</p></div></div>{distributional?.analysis ? <><div className="drift-table-wrap"><table className="drift-table"><thead><tr><th>Transition</th><th>Jensen–Shannon divergence</th><th>Context pairs</th><th>Shared context types</th></tr></thead><tbody>{distributional.analysis.transitions.map((item)=><tr key={item.from}><th scope="row">{item.from} <ArrowRight size={12}/> {item.to}</th><td>{item.jensen_shannon_divergence?.toFixed(3) ?? "Insufficient support"}</td><td>{item.from_context_pairs.toLocaleString()} → {item.to_context_pairs.toLocaleString()}</td><td>{item.shared_context_types.toLocaleString()}</td></tr>)}</tbody></table></div><div className="collocation-list">{selectedContext?.contexts.map((item, index)=><details className="collocation-item" key={item.word}><summary><span className="collocation-rank">{String(index + 1).padStart(2, "0")}</span><strong>{item.word}</strong><span className="collocation-bar"><i style={{ width: `${Math.max(3, Math.min(100, item.positive_pmi * 12))}%` }} /></span><span className="collocation-score">{item.positive_pmi.toFixed(2)}</span><span className="collocation-count">PPMI · {item.cooccurrences} pairs</span></summary>{item.evidence && <div className="collocation-evidence"><div><p>{item.evidence.text}</p><span>{item.evidence.year} · {item.evidence.title}</span><a href={item.evidence.source_url} target="_blank" rel="noreferrer">Open PG-19 source <ArrowRight size={11}/></a></div></div>}</details>)}</div><div className="drift-caution">{distributional.limitations} Context profile: {selectedContext?.period}; {selectedContext?.target_occurrences.toLocaleString()} observed target tokens, {selectedContext?.books_containing} books, {selectedContext?.context_pair_count.toLocaleString()} context pairs.</div></> : <div className="drift-caution">No comparable context profile is available for this word at the current support threshold.</div>}</section>
        <section className="drift-section"><div className="semantic-panel-head"><div><span>06 / TRAINING SEED SENSITIVITY</span><h3>Variation across model initializations</h3><p>{seedStability?.seeds.length ? `Same corpus and configuration · seeds ${seedStability.seeds.join(", ")}` : "Three independently seeded models on the same corpus"}</p></div></div>{seedStability?.analysis ? <><div className="drift-table-wrap"><table className="drift-table"><thead><tr><th>Transition</th><th>Cosine displacement mean ± sample SD</th><th>Neighbor turnover mean ± sample SD</th><th>Seeds</th></tr></thead><tbody>{seedStability.analysis.transitions.map((item)=><tr key={item.from}><th scope="row">{item.from} <ArrowRight size={12}/> {item.to}</th><td>{item.cosine_displacement.mean?.toFixed(3) ?? "—"} ± {item.cosine_displacement.sample_sd?.toFixed(3) ?? "—"}</td><td>{item.neighbor_turnover.mean?.toFixed(3) ?? "—"} ± {item.neighbor_turnover.sample_sd?.toFixed(3) ?? "—"}</td><td>{item.cosine_displacement.seed_count}</td></tr>)}</tbody></table></div><details className="chart-data"><summary>View measurements by seed</summary><div className="drift-table-wrap"><table className="drift-table"><thead><tr><th>Transition</th><th>Seed</th><th>Cosine displacement</th><th>Neighbor turnover</th></tr></thead><tbody>{seedStability.analysis.transitions.flatMap((transition)=>transition.raw_by_seed.map((item)=><tr key={`${transition.from}-${item.seed}`}><th scope="row">{transition.from} <ArrowRight size={12}/> {transition.to}</th><td>{item.seed}</td><td>{item.cosine_displacement.toFixed(4)}</td><td>{item.neighbor_turnover.toFixed(4)}</td></tr>))}</tbody></table></div></details><div className="drift-caution">{seedStability.interpretation}</div></> : <div className="drift-caution">Seed sensitivity was computed for the 100 most frequent eligible terms. This word is outside that sensitivity subset; no spread is inferred for it.</div>}</section>
        <section className="drift-section"><div className="semantic-panel-head"><div><span>07 / FREQUENCY MATCHED CONTROLS</span><h3>Displacement among similarly frequent words</h3><p>Controls are selected by their six-period frequency profile within the eligible candidate pool.</p></div></div>{analysis.frequency_matched_controls ? <><div className="drift-table-wrap"><table className="drift-table"><thead><tr><th>Transition</th><th>Target displacement</th><th>Control median</th><th>Control middle 50%</th><th>Matched</th></tr></thead><tbody>{analysis.frequency_matched_controls.transitions.map((item)=><tr key={item.from}><th scope="row">{item.from} <ArrowRight size={12}/> {item.to}</th><td>{item.target_cosine_displacement.toFixed(3)}</td><td>{item.control_median?.toFixed(3) ?? "—"}</td><td>{item.control_q25?.toFixed(3) ?? "—"}–{item.control_q75?.toFixed(3) ?? "—"}</td><td>{item.control_count}</td></tr>)}</tbody></table></div><details className="chart-data"><summary>Inspect matched control words ({analysis.frequency_matched_controls.matched_words.length})</summary><p>{analysis.frequency_matched_controls.matched_words.map((item)=>`${item.word} (${item.frequency_profile_rmse.toFixed(3)})`).join(" · ")}</p></details><div className="drift-caution">{analysis.frequency_matched_controls.method} {analysis.frequency_matched_controls.status}. Matching within the analyzed vocabulary is descriptive and does not control for author, genre, or corpus composition.</div></> : <div className="drift-caution">Frequency-matched control results are not present in this artifact. Rebuild the semantic atlas.</div>}</section>
        <div className="semantic-source"><span>DATASET {data.dataset} · PROFILE {data.profile} · GENERATED {data.generated_at}</span><Link href="/methodology#embeddings">Read model and alignment methods <ArrowRight size={13}/></Link></div>
      </details>
    </>}
  </main>;
}
