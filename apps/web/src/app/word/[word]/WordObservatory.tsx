"use client";

import { ArrowLeft, ArrowRight, BookOpen, PanelRightOpen } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

type Author = { id: string; name: string; count: number; books: number };
type Period = {
  period: string; from: number | null; to: number | null; tokens: number; count: number;
  books: number; books_containing: number; per_million: number | null;
  unattributed_count: number; authors: Author[];
};
type WordData = {
  word: string; periods: Period[];
  totals: { count: number; books_containing: number; books: number; tokens: number; first_year: number | null; last_year: number | null };
  provenance: { fingerprint: string; sample_rule: string; date_note: string; author_metadata: boolean };
};
type Neighbor = { word: string; cosine_similarity: number; count: number };
type Semantic = {
  analysis: {
    neighborhoods: { period: string; neighbors: Neighbor[]; trajectory: { x: number; y: number } }[];
    drift: { from: string; to: string; cosine_displacement: number; neighbor_turnover: number | null; shared_neighbors: number }[];
    target_excluded_anchor_rmse_mean: number;
  } | null;
  projection: string; limitations: string; model: string;
};
type Passage = { passage_id: string; book_id: string; title: string; year: number; text: string; context_left?: string; match_text?: string; context_right?: string };
type Concordance = { results: Passage[]; has_more: boolean };
type Collocations = { periods: { period: string; word_sentences: number; collocations: {
  word: string; cooccurrence_sentences: number; normalized_pmi: number;
  books_containing: number; evidence: { book_id: string; title: string; text: string }[];
}[] }[]; metric: string };

const tabs = [
  ["overview", "Overview"], ["frequency", "Frequency"], ["semantic-evolution", "Semantic evolution"],
  ["neighborhoods", "Neighborhoods"], ["contexts", "Contexts"], ["authors", "Authors"],
  ["source-evidence", "Source evidence"],
] as const;
type Tab = typeof tabs[number][0];
const validTab = (value: string): Tab => tabs.some(([key]) => key === value) ? value as Tab : "overview";
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

function useResource<T>(url: string | null) {
  const [state, setState] = useState<{ url: string; data?: T; error?: string } | null>(null);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    fetch(url, { signal: controller.signal })
      .then(async (response) => {
        const body = await response.json() as T & { error?: string };
        if (!response.ok) throw new Error(body.error ?? "Data is unavailable.");
        if (!controller.signal.aborted) setState({ url, data: body });
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setState({ url, error: reason instanceof Error ? reason.message : "Data is unavailable." });
      });
    return () => controller.abort();
  }, [url]);
  return state?.url === url ? state : null;
}

function Frequency({ periods, selected, onSelect }: {
  periods: Period[]; selected: string; onSelect: (period: string) => void;
}) {
  const max = Math.max(1, ...periods.map((item) => item.per_million ?? 0));
  const x = (index: number) => 50 + index * 640 / Math.max(1, periods.length - 1);
  const y = (value: number) => 210 - value / max * 175;
  const path = periods.map((item, index) => `${index ? "L" : "M"}${x(index)},${y(item.per_million ?? 0)}`).join(" ");
  return <section className="word-research-card">
    <h2>Historical frequency</h2>
    <p>Occurrences per million eligible tokens in each sampled period.</p>
    <svg viewBox="0 0 730 255" role="group" aria-label="Historical word frequency" className="word-chart">
      {[0, .5, 1].map((fraction) => <g key={fraction}>
        <line x1="50" x2="690" y1={y(max * fraction)} y2={y(max * fraction)} className="word-grid-line"/>
        <text x="43" y={y(max * fraction) + 4} textAnchor="end">{number.format(max * fraction)}</text>
      </g>)}
      <path d={path} className="word-chart-path"/>
      {periods.map((item, index) => <g key={item.period} role="button" tabIndex={0}
        aria-label={`${item.period}: ${number.format(item.per_million ?? 0)} per million`}
        aria-pressed={selected === item.period} className={selected === item.period ? "word-point active" : "word-point"}
        onClick={() => onSelect(item.period)} onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(item.period); }
        }}>
        <circle cx={x(index)} cy={y(item.per_million ?? 0)} r="12" fill="transparent"/>
        <circle cx={x(index)} cy={y(item.per_million ?? 0)} r="5"/>
        <text x={x(index)} y="241" textAnchor="middle">{item.period}</text>
      </g>)}
    </svg>
    <details className="word-details"><summary>Frequency data</summary>
      <div className="drift-table-wrap"><table className="drift-table">
        <thead><tr><th>Period</th><th>Occurrences</th><th>Books containing</th><th>Tokens</th><th>Per million</th></tr></thead>
        <tbody>{periods.map((item) => <tr key={item.period}><th scope="row">{item.period}</th>
          <td>{number.format(item.count)}</td><td>{item.books_containing}/{item.books}</td>
          <td>{number.format(item.tokens)}</td><td>{item.per_million?.toFixed(2) ?? "—"}</td></tr>)}</tbody>
      </table></div>
    </details>
  </section>;
}

function SemanticView({ semantic, selected, onSelect }: {
  semantic: Semantic | undefined; selected: string; onSelect: (period: string) => void;
}) {
  const analysis = semantic?.analysis;
  if (!analysis?.neighborhoods.length) return <section className="word-research-card">
    <h2>Semantic trajectory</h2><p>No aligned trajectory is available for this word in the current sample.</p>
    <Link href="/semantic-atlas">Open semantic atlas <ArrowRight size={13}/></Link>
  </section>;
  const px = (x: number) => 350 + x * 265;
  const py = (y: number) => 135 - y * 100;
  const path = analysis.neighborhoods.map((item, index) =>
    `${index ? "L" : "M"}${px(item.trajectory.x)},${py(item.trajectory.y)}`).join(" ");
  const index = analysis.neighborhoods.findIndex((item) => item.period === selected);
  const transition = analysis.drift.find((item) => item.to === selected);
  const from = analysis.neighborhoods.find((item) => item.period === transition?.from);
  const to = analysis.neighborhoods.find((item) => item.period === transition?.to);
  const gained = (to?.neighbors ?? []).filter((item) => !from?.neighbors.some((prior) => prior.word === item.word));
  const lost = (from?.neighbors ?? []).filter((item) => !to?.neighbors.some((next) => next.word === item.word));
  return <>
    <section className="word-research-card">
      <h2>Semantic trajectory</h2><p>{semantic?.projection}</p>
      <svg viewBox="0 0 700 270" role="group" aria-label="Projected semantic trajectory" className="word-chart">
        <line x1="40" x2="660" y1="135" y2="135" className="word-grid-line"/>
        <path d={path} className="word-chart-path"/>
        {analysis.neighborhoods.map((item) => <g key={item.period} className={item.period === selected ? "word-point active" : "word-point"}
          role="button" tabIndex={0} aria-label={`Select ${item.period} trajectory`} aria-pressed={item.period === selected}
          onClick={() => onSelect(item.period)} onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(item.period); }
          }}>
          <circle cx={px(item.trajectory.x)} cy={py(item.trajectory.y)} r="12" fill="transparent"/>
          <circle cx={px(item.trajectory.x)} cy={py(item.trajectory.y)} r="5"/>
          <title>{item.period}</title>
        </g>)}
      </svg>
      <p className="word-note">{index >= 0 ? `Selected: ${selected}. ` : ""}Projection coordinates are local to this word.</p>
    </section>
    <section className="word-research-card">
      <h2>Neighbor changes</h2>
      {transition ? <>
        <p>{transition.from} → {transition.to} · cosine displacement {transition.cosine_displacement.toFixed(3)} · turnover {transition.neighbor_turnover?.toFixed(3) ?? "—"}</p>
        <div className="word-split"><div><h3>Gained</h3><WordLinks words={gained.map((item) => item.word)}/></div>
          <div><h3>Lost</h3><WordLinks words={lost.map((item) => item.word)}/></div></div>
      </> : <p>No adjacent transition is available.</p>}
      <p className="word-note">Mean target-excluded alignment error: {analysis.target_excluded_anchor_rmse_mean.toFixed(3)}. Displacement does not establish a change in meaning.</p>
    </section>
  </>;
}

function WordLinks({ words }: { words: string[] }) {
  return words.length ? <div className="word-links">{words.slice(0, 15).map((word) =>
    <Link key={word} href={`/word/${encodeURIComponent(word)}`}>{word}</Link>)}</div> : <p>No entries for this transition.</p>;
}

function Passages({ resource, word, period }: {
  resource: { data?: Concordance; error?: string } | null; word: string; period: string;
}) {
  if (resource?.error) return <p role="alert">{resource.error}</p>;
  if (!resource?.data) return <p role="status">Loading source passages…</p>;
  if (!resource.data.results.length) return <p>No indexed passages in this period.</p>;
  const query = new URLSearchParams({ q: word, mode: "word" });
  if (period) query.set("period", period);
  return <>
    <div className="word-passages">{resource.data.results.map((passage) =>
      <article key={passage.passage_id}>
        <p>{passage.context_left !== undefined ? <>
          {passage.context_left} <mark>{passage.match_text}</mark> {passage.context_right}
        </> : passage.text}</p>
        <span>{passage.year} · {passage.title}</span>
        <a href={`https://www.gutenberg.org/ebooks/${passage.book_id}`} target="_blank" rel="noreferrer">Open source book</a>
      </article>)}</div>
    <Link href={`/concordance?${query}`}>Open concordance <ArrowRight size={13}/></Link>
  </>;
}

export default function WordObservatory({ word, initialPeriod, initialTab }: {
  word: string; initialPeriod: string; initialTab: string;
}) {
  const [tab, setTab] = useState<Tab>(validTab(initialTab));
  const [period, setPeriod] = useState(initialPeriod);
  const dialog = useRef<HTMLDialogElement>(null);
  const result = useResource<WordData>(`/api/word-observatory?word=${encodeURIComponent(word)}`);
  const data = result?.data;
  const selected = data?.periods.find((item) => item.period === period) ??
    [...(data?.periods ?? [])].reverse().find((item) => item.count > 0) ?? data?.periods.at(-1);
  const selectedPeriod = selected?.period ?? "";
  const semanticPeriod = selected?.from != null && selected.to != null
    ? `${selected.from}-${selected.to}` : selectedPeriod;
  const selectSemanticPeriod = (value: string) => {
    const match = data?.periods.find((item) => item.period === value ||
      (item.from != null && item.to != null && `${item.from}-${item.to}` === value));
    if (match) selectPeriod(match.period);
  };
  const semantic = useResource<Semantic>(data ? `/api/semantic?word=${encodeURIComponent(word)}` : null);
  const passageQuery = new URLSearchParams({ q: word, mode: "word", limit: "4", context: "100" });
  if (selected?.from != null && selected.to != null) {
    passageQuery.set("year_from", String(selected.from));
    passageQuery.set("year_to", String(selected.to));
  }
  const passages = useResource<Concordance>(selected ? `/api/concordance?${passageQuery}` : null);
  const collocations = useResource<Collocations>(selected && tab === "contexts"
    ? `/api/collocations?word=${encodeURIComponent(word)}&period=${encodeURIComponent(selectedPeriod)}` : null);

  useEffect(() => {
    const restore = () => {
      const params = new URLSearchParams(window.location.search);
      setTab(validTab(params.get("tab") ?? "overview"));
      setPeriod(params.get("period") ?? "");
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);

  function navigate(nextTab: Tab, nextPeriod: string) {
    setTab(nextTab);
    setPeriod(nextPeriod);
    const params = new URLSearchParams();
    if (nextTab !== "overview") params.set("tab", nextTab);
    if (nextPeriod) params.set("period", nextPeriod);
    const url = window.location.pathname + (params.size ? `?${params}` : "");
    if (url !== window.location.pathname + window.location.search) window.history.pushState(null, "", url);
  }
  const selectPeriod = (value: string) => navigate(tab, value);
  function tabKeys(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next = index;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") next = (index + 1) % tabs.length;
    else if (event.key === "ArrowUp" || event.key === "ArrowLeft") next = (index + tabs.length - 1) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    else return;
    event.preventDefault();
    navigate(tabs[next][0], selectedPeriod);
    document.getElementById(`word-tab-${tabs[next][0]}`)?.focus();
  }
  const neighborhood = semantic?.data?.analysis?.neighborhoods.find((item) => item.period === semanticPeriod);
  const inspector = <><h2>Source evidence</h2><p className="word-note">{word} · {selectedPeriod || "Selected period"}</p>
    <Passages resource={passages} word={word} period={selectedPeriod}/></>;
  const semanticContent = !semantic
    ? <section className="word-research-card"><h2>Semantic trajectory</h2><p role="status">Loading semantic record…</p></section>
    : <SemanticView semantic={semantic.data} selected={semanticPeriod} onSelect={selectSemanticPeriod}/>;

  let content: ReactNode;
  if (tab === "frequency") content = <Frequency periods={data?.periods ?? []} selected={selectedPeriod} onSelect={selectPeriod}/>;
  else if (tab === "semantic-evolution") content = <>
    {semanticContent}
    {semantic?.data?.analysis?.drift.length ? <section className="word-research-card"><h2>Period transitions</h2>
      <div className="drift-table-wrap"><table className="drift-table"><thead><tr><th>Transition</th><th>Displacement</th><th>Turnover</th></tr></thead>
        <tbody>{semantic.data.analysis.drift.map((item) => <tr key={item.to}><th scope="row">
          <button type="button" onClick={() => selectSemanticPeriod(item.to)}>{item.from} → {item.to}</button>
        </th><td>{item.cosine_displacement.toFixed(3)}</td><td>{item.neighbor_turnover?.toFixed(3) ?? "—"}</td></tr>)}</tbody>
      </table></div></section> : null}
  </>;
  else if (tab === "neighborhoods") content = <section className="word-research-card">
    <h2>Semantic neighbors · {selectedPeriod}</h2>
    <p>Model-neighbor cosine similarities for the selected period.</p>
    {neighborhood?.neighbors.length ? <div className="word-neighbor-list">{neighborhood.neighbors.map((item) =>
      <div key={item.word}><Link href={`/word/${encodeURIComponent(item.word)}`}>{item.word}</Link><span>{item.cosine_similarity.toFixed(3)}</span></div>)}</div>
      : <p>No aligned neighborhood is available for this period.</p>}
  </section>;
  else if (tab === "contexts") content = <section className="word-research-card">
    <h2>Contextual associations · {selectedPeriod}</h2><p>Sentence-window collocations in the selected sample.</p>
    {collocations?.error ? <p role="alert">{collocations.error}</p> : !collocations?.data ? <p role="status">Calculating associations…</p> :
      collocations.data.periods[0]?.collocations.length ? <>
        <p className="word-note">{collocations.data.metric} · {collocations.data.periods[0].word_sentences} target sentences</p>
        {collocations.data.periods[0].collocations.map((item) => <details className="word-details" key={item.word}>
          <summary>{item.word} · nPMI {item.normalized_pmi.toFixed(3)} · {item.cooccurrence_sentences} sentences</summary>
          {item.evidence.map((entry) => <blockquote key={entry.book_id}><p>{entry.text}</p>
            <a href={`https://www.gutenberg.org/ebooks/${entry.book_id}`} target="_blank" rel="noreferrer">{entry.title}</a></blockquote>)}
        </details>)}
      </> : <p>No associations meet the two-sentence support threshold.</p>}
  </section>;
  else if (tab === "authors") content = <section className="word-research-card">
    <h2>Catalog authors · {selectedPeriod}</h2>
    <p>Occurrences in attributed books. Co-authored books count in full for each listed author.</p>
    {!data?.provenance.author_metadata ? <p>Catalog author metadata is unavailable.</p> :
      selected?.authors.length ? <div className="word-neighbor-list">{selected.authors.map((author) =>
        <div key={author.id}><Link href={`/authors/${author.id}`}>{author.name}</Link>
          <span>{number.format(author.count)} occurrences · {author.books} books</span></div>)}</div> : <p>No attributed occurrences in this period.</p>}
    {!!selected?.unattributed_count && <p className="word-note">{number.format(selected.unattributed_count)} occurrences lack a catalog author.</p>}
  </section>;
  else if (tab === "source-evidence") content = <section className="word-research-card">{inspector}</section>;
  else content = <>
    {semanticContent}
    <Frequency periods={data?.periods ?? []} selected={selectedPeriod} onSelect={selectPeriod}/>
    <section className="word-research-card"><h2>Selected period support</h2>
      <p>{number.format(selected?.count ?? 0)} occurrences · {selected?.books_containing ?? 0} of {selected?.books ?? 0} books · {number.format(selected?.tokens ?? 0)} tokens</p>
      <button type="button" onClick={() => navigate("neighborhoods", selectedPeriod)}>Inspect neighborhood <ArrowRight size={13}/></button>
      <h3>Selected passages</h3><Passages resource={passages} word={word} period={selectedPeriod}/>
    </section>
  </>;

  return <main className="word-observatory" id="top">
    <header className="archive-top">
      <Link href="/" className="back-link"><ArrowLeft size={15}/> Observatory home</Link>
      <span>LEXICON ATLAS <i>·</i> WORD OBSERVATORY</span>
      <Link href={`/concordance?q=${encodeURIComponent(word)}`}>Concordance <ArrowRight size={13}/></Link>
    </header>
    <div className="word-workspace">
      <aside className="word-rail">
        <p className="archive-eyebrow">RESEARCH VIEWS</p>
        <nav role="tablist" aria-label="Word research views" aria-orientation="vertical">
          {tabs.map(([key, label], index) => <button type="button" key={key} id={`word-tab-${key}`} role="tab"
            aria-selected={tab === key} aria-controls="word-panel" tabIndex={tab === key ? 0 : -1}
            onClick={() => navigate(key, selectedPeriod)} onKeyDown={(event) => tabKeys(event, index)}>{label}</button>)}
        </nav>
        <label className="word-period-control">Historical period
          <select value={selectedPeriod} onChange={(event) => selectPeriod(event.target.value)}>
            {data?.periods.map((item) => <option key={item.period} value={item.period}>{item.period}</option>)}
          </select>
        </label>
      </aside>
      <div className="word-canvas">
        <header className="word-title"><p className="archive-eyebrow">PG-19 · OBSERVED WORD RECORD</p><h1>{word}</h1>
          {data && <>
            <p>{data.totals.first_year ?? "—"}–{data.totals.last_year ?? "—"} · {number.format(data.totals.count)} occurrences · {data.totals.books_containing}/{data.totals.books} books</p>
            <p className="word-note">Document prevalence: {data.totals.books ? (100 * data.totals.books_containing / data.totals.books).toFixed(1) : "—"}% ·
              {" "}Embedding periods: {semantic?.data?.analysis?.neighborhoods.map((item) => item.period).join(", ") || "unavailable or loading"}</p>
            <p className="word-note">Sample-based observations. Semantic displacement is exploratory and does not establish a change in meaning.</p>
          </>}
        </header>
        <button className="word-drawer-trigger" type="button" onClick={() => dialog.current?.showModal()}>
          <PanelRightOpen size={16}/> Open evidence inspector
        </button>
        {result?.error ? <p role="alert">{result.error}</p> : !data ? <p role="status">Loading word record…</p> :
          <div id="word-panel" role="tabpanel" aria-labelledby={`word-tab-${tab}`} className="word-panel">
            {content}
            <p className="word-note">{data.provenance.sample_rule}. {data.provenance.date_note}</p>
            {semantic?.error && (tab === "overview" || tab === "semantic-evolution" || tab === "neighborhoods") &&
              <p className="word-note">Semantic data unavailable: {semantic.error}</p>}
          </div>}
      </div>
      <aside className="word-inspector" aria-label="Contextual evidence inspector"><BookOpen size={16}/>{inspector}</aside>
    </div>
    <dialog ref={dialog} className="word-evidence-dialog" aria-label="Contextual evidence inspector">
      <form method="dialog"><button type="submit">Close inspector</button></form>{inspector}
    </dialog>
  </main>;
}
