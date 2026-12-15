"use client";

import Link from "next/link";
import { useState } from "react";

type Charts = {
  scatter: { word: string; frequency: number; displacement: number; transitions: number }[];
  survival: { lag: number; eligible: number; sustained: number; proportion: number | null }[];
  candidate_count: number; scatter_note: string; survival_note: string;
};
type Term = { word: string; total_count: number; category: string };
type Rect<T> = { item: T; x: number; y: number; width: number; height: number };

function tiles<T>(items: T[], weight: (item: T) => number, x: number, y: number, width: number, height: number): Rect<T>[] {
  if (!items.length || width <= 0 || height <= 0) return [];
  if (items.length === 1) return [{ item: items[0], x, y, width, height }];
  const total = items.reduce((sum, item) => sum + weight(item), 0);
  let split = 1, left = weight(items[0]);
  while (split < items.length - 1 && Math.abs(left + weight(items[split]) - total / 2) < Math.abs(left - total / 2)) {
    left += weight(items[split++]);
  }
  const fraction = total ? left / total : 0.5;
  return width >= height
    ? [...tiles(items.slice(0, split), weight, x, y, width * fraction, height),
       ...tiles(items.slice(split), weight, x + width * fraction, y, width * (1 - fraction), height)]
    : [...tiles(items.slice(0, split), weight, x, y, width, height * fraction),
       ...tiles(items.slice(split), weight, x, y + height * fraction, width, height * (1 - fraction))];
}
const colors = ["#648b83", "#a66d58", "#778ca2", "#a18c63", "#8c7796", "#78936e"];

export default function VocabularyCharts({ data }: { data: { charts: Charts; results: Term[] } }) {
  const [selected, setSelected] = useState("");
  const { scatter, survival } = data.charts;
  const maxFrequency = Math.max(1, ...scatter.map((item) => item.frequency));
  const sx = (value: number) => 62 + Math.log1p(value) / Math.log1p(maxFrequency) * 620;
  const sy = (value: number) => 212 - Math.max(0, Math.min(1, value)) * 180;
  const maxLag = Math.max(1, survival.length - 1);
  const lx = (lag: number) => 62 + lag / maxLag * 620;
  const ly = (value: number) => 212 - value * 180;
  const points = survival.filter((item) => item.proportion !== null);
  const groups = [...new Set(data.results.map((item) => item.category))].map((name) => {
    const words = data.results.filter((item) => item.category === name).sort((a, b) => b.total_count - a.total_count);
    return { name, words, count: words.reduce((sum, item) => sum + item.total_count, 0) };
  }).sort((a, b) => b.count - a.count);
  const groupTiles = tiles(groups, (group) => group.count, 0, 0, 730, 350);
  const selectedScatter = scatter.find((item) => item.word === selected);
  return <div className="vocab-charts">
    <section className="vocab-heatmap-section" aria-labelledby="vocab-scatter-title">
      <p className="archive-eyebrow">FREQUENCY × CONTEXT</p>
      <h2 id="vocab-scatter-title">Frequency versus contextual displacement</h2>
      <p>{data.charts.scatter_note}</p>
      {scatter.length ? <>
        <svg className="vocab-chart-svg" viewBox="0 0 730 260" role="group" aria-label="Frequency versus contextual displacement">
          {[0, .5, 1].map((v) => <g key={v}>
            <line x1="62" x2="682" y1={sy(v)} y2={sy(v)} className="vocab-grid-line"/>
            <text x="53" y={sy(v) + 4} textAnchor="end">{v.toFixed(1)}</text>
          </g>)}
          {[0, .5, 1].map((v) => {
            const value = Math.expm1(Math.log1p(maxFrequency) * v);
            return <text key={v} x={sx(value)} y="232" textAnchor="middle">{value.toFixed(0)}</text>;
          })}
          {scatter.map((item) => <g key={item.word} role="button" tabIndex={0}
            aria-label={`${item.word}: ${item.frequency.toFixed(2)} per million, JSD ${item.displacement.toFixed(3)}`}
            onClick={() => setSelected(item.word)} onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setSelected(item.word); }
            }}>
            <circle cx={sx(item.frequency)} cy={sy(item.displacement)} r={selected === item.word ? 6 : 4}
              className={selected === item.word ? "vocab-chart-point active" : "vocab-chart-point"}/>
            <title>{item.word}</title>
          </g>)}
          <text x="372" y="252" textAnchor="middle">Occurrences per million · log scale</text>
        </svg>
        <p>Vertical axis: mean adjacent-period Jensen–Shannon divergence.</p>
        <details><summary>Scatter data</summary><div className="drift-table-wrap"><table className="drift-table">
          <thead><tr><th>Word</th><th>Per million</th><th>Mean JSD</th><th>Transitions</th></tr></thead>
          <tbody>{scatter.map((item) => <tr key={item.word}><th scope="row">
            <button type="button" onClick={() => setSelected(item.word)}>{item.word}</button>
          </th><td>{item.frequency.toFixed(2)}</td><td>{item.displacement.toFixed(3)}</td><td>{item.transitions}</td></tr>)}</tbody>
        </table></div></details>
      </> : <p>No supported context profiles in the current result scope.</p>}
      {selectedScatter && <p className="vocab-chart-selection">
        <Link href={`/word/${encodeURIComponent(selectedScatter.word)}`}>{selectedScatter.word}</Link>
        {" "}· {selectedScatter.frequency.toFixed(2)} per million · JSD {selectedScatter.displacement.toFixed(3)}
      </p>}
    </section>
    <section className="vocab-heatmap-section" aria-labelledby="vocab-survival-title">
      <p className="archive-eyebrow">COHORT OBSERVATION</p>
      <h2 id="vocab-survival-title">Vocabulary persistence across periods</h2>
      <p>{data.charts.survival_note} Cohorts contain {data.charts.candidate_count.toLocaleString()} eligible terms.</p>
      <svg className="vocab-chart-svg" viewBox="0 0 730 260" role="img" aria-label="Descriptive vocabulary persistence by period lag">
        {[0, .5, 1].map((v) => <g key={v}><line x1="62" x2="682" y1={ly(v)} y2={ly(v)} className="vocab-grid-line"/>
          <text x="53" y={ly(v) + 4} textAnchor="end">{Math.round(v * 100)}%</text></g>)}
        <polyline points={points.map((item) => `${lx(item.lag)},${ly(item.proportion!)}`).join(" ")} className="vocab-survival-line"/>
        {points.map((item) => <g key={item.lag}><circle cx={lx(item.lag)} cy={ly(item.proportion!)} r="4" className="vocab-chart-point"/>
          <text x={lx(item.lag)} y="232" textAnchor="middle">{item.lag}</text></g>)}
        <text x="372" y="252" textAnchor="middle">Periods after first observation</text>
      </svg>
      <details><summary>Persistence data</summary><table className="drift-table">
        <thead><tr><th>Lag</th><th>Eligible</th><th>Sustained</th><th>Share</th></tr></thead>
        <tbody>{survival.map((item) => <tr key={item.lag}><th scope="row">{item.lag}</th><td>{item.eligible}</td>
          <td>{item.sustained}</td><td>{item.proportion === null ? "—" : `${(item.proportion * 100).toFixed(1)}%`}</td></tr>)}</tbody>
      </table></details>
    </section>
    <section className="vocab-heatmap-section" aria-labelledby="vocab-tree-title">
      <p className="archive-eyebrow">CATALOG HIERARCHY</p>
      <h2 id="vocab-tree-title">Vocabulary by dominant bookshelf</h2>
      <p>Tile area represents occurrences among ranked results. Each word is assigned to the catalog bookshelf contributing its most occurrences; books can list multiple shelves.</p>
      {groups.length > 0 && <svg className="vocab-chart-svg vocab-tree" viewBox="0 0 730 350" role="group" aria-label="Interactive vocabulary treemap">
        {groupTiles.map((group, index) => {
          const { x, y, width, height, item } = group;
          const wordTiles = tiles(item.words, (word) => word.total_count, x + 2, y + 22, Math.max(0, width - 4), Math.max(0, height - 24));
          return <g key={item.name}>
            <rect x={x} y={y} width={width} height={height} fill={colors[index % colors.length]} opacity=".3"/>
            {width > 50 && height > 22 && <text x={x + 5} y={y + 15}>{item.name.slice(0, Math.floor(width / 8))}</text>}
            {wordTiles.map((tile) => <g key={tile.item.word} role="button" tabIndex={0}
              aria-label={`${tile.item.word}, ${tile.item.total_count} occurrences`}
              onClick={() => setSelected(tile.item.word)} onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setSelected(tile.item.word); }
              }}>
              <rect x={tile.x + 1} y={tile.y + 1} width={Math.max(0, tile.width - 2)} height={Math.max(0, tile.height - 2)}
                fill={colors[index % colors.length]} stroke={selected === tile.item.word ? "var(--ink)" : "none"} strokeWidth="2"/>
              {tile.width > 48 && tile.height > 20 && <text x={tile.x + 5} y={tile.y + 15} fill="#fff">
                {tile.item.word.slice(0, Math.floor(tile.width / 8))}
              </text>}
              <title>{tile.item.word} · {tile.item.total_count}</title>
            </g>)}
          </g>;
        })}
      </svg>}
      {selected && <p className="vocab-chart-selection">Selected term · <Link href={`/word/${encodeURIComponent(selected)}`}>{selected}</Link></p>}
      <details><summary>Bookshelf hierarchy data</summary>
        {groups.map((group) => <div key={group.name}><h3>{group.name}</h3><ul>
          {group.words.map((word) => <li key={word.word}><button type="button" onClick={() => setSelected(word.word)}>{word.word}</button> · {word.total_count}</li>)}
        </ul></div>)}
      </details>
    </section>
  </div>;
}
