"use client";

import { ArrowRight } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

type Neighbor = { word: string; cosine_similarity: number; count: number };
type Neighborhood = { period: string; neighbors: Neighbor[] };
type Transition = {
  from: string;
  to: string;
  cosine_displacement: number;
  neighbor_turnover: number | null;
  shared_neighbors: number;
};
type Support = {
  period: string;
  books_containing: number;
  books_in_sample: number;
  count: number;
};
type Passage = {
  passage_id: string;
  book_id: string;
  title: string;
  year: number;
  text: string;
};

export default function SemanticDriftTimeline({
  word,
  neighborhoods,
  transitions,
  support,
  alignmentRmse,
}: {
  word: string;
  neighborhoods: Neighborhood[];
  transitions: Transition[];
  support: Support[];
  alignmentRmse: number;
}) {
  const [selectedKey, setSelectedKey] = useState("");
  const [evidenceWord, setEvidenceWord] = useState(word);
  const [evidence, setEvidence] = useState<{
    key: string;
    from?: Passage;
    to?: Passage;
    error?: string;
  } | null>(null);
  const selected =
    transitions.find((item) => `${item.from}:${item.to}` === selectedKey) ??
    transitions[0];
  const fromNeighborhood = neighborhoods.find(
    (item) => item.period === selected?.from,
  );
  const toNeighborhood = neighborhoods.find(
    (item) => item.period === selected?.to,
  );
  const selectedFrom = selected?.from;
  const selectedTo = selected?.to;
  const gained = useMemo(
    () =>
      (toNeighborhood?.neighbors ?? []).filter(
        (item) =>
          !(fromNeighborhood?.neighbors ?? []).some(
            (prior) => prior.word === item.word,
          ),
      ),
    [fromNeighborhood, toNeighborhood],
  );
  const lost = useMemo(
    () =>
      (fromNeighborhood?.neighbors ?? []).filter(
        (item) =>
          !(toNeighborhood?.neighbors ?? []).some(
            (next) => next.word === item.word,
          ),
      ),
    [fromNeighborhood, toNeighborhood],
  );
  const max = Math.max(
    ...transitions.map((item) => item.cosine_displacement),
    0.001,
  );

  useEffect(() => {
    if (!selectedFrom || !selectedTo || !evidenceWord) return;
    const controller = new AbortController();
    const load = async (period: string) => {
      const query = new URLSearchParams({ q: evidenceWord, limit: "1" });
      const yearRange = /^(\d{4})-(\d{4})$/.exec(period);
      if (yearRange) {
        query.set("year_from", yearRange[1]);
        query.set("year_to", yearRange[2]);
      } else {
        query.set("period", period);
      }
      const response = await fetch(`/api/concordance?${query}`, {
        signal: controller.signal,
      });
      const result = (await response.json()) as {
        results?: Passage[];
        error?: string;
      };
      if (!response.ok)
        throw new Error(result.error ?? "Source passage is unavailable.");
      return result.results?.[0];
    };
    const key = `${evidenceWord}:${selectedFrom}:${selectedTo}`;
    Promise.all([load(selectedFrom), load(selectedTo)])
      .then(([from, to]) => setEvidence({ key, from, to }))
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setEvidence({
            key,
            error:
              reason instanceof Error
                ? reason.message
                : "Source passage is unavailable.",
          });
      });
    return () => controller.abort();
  }, [evidenceWord, selectedFrom, selectedTo]);

  if (!selected)
    return (
      <section className="drift-section">
        <h3>Semantic drift timeline</h3>
        <p>No adjacent period transitions are available.</p>
      </section>
    );
  const fromSupport = support.find((item) => item.period === selected.from);
  const toSupport = support.find((item) => item.period === selected.to);
  const terms = [
    ...new Set([
      word,
      ...gained.map((item) => item.word),
      ...lost.map((item) => item.word),
    ]),
  ];
  const evidenceKey = `${evidenceWord}:${selected.from}:${selected.to}`;
  const currentEvidence = evidence?.key === evidenceKey ? evidence : null;
  return (
    <section
      className="drift-section semantic-drift-section"
      aria-labelledby="drift-timeline-title"
    >
      <div className="semantic-panel-head">
        <div>
          <span>04 / SEMANTIC DRIFT TIMELINE</span>
          <h3 id="drift-timeline-title">
            Estimated displacement across periods
          </h3>
          <p>
            Select a transition to inspect neighbor turnover, sample support,
            and source passages.
          </p>
        </div>
      </div>
      <svg
        className="drift-timeline-svg"
        viewBox="0 0 720 170"
        role="group"
        aria-label={`Cosine displacement of ${word} between adjacent historical periods`}
      >
        <line x1="40" y1="132" x2="680" y2="132" className="drift-axis" />
        <polyline
          points={transitions
            .map(
              (item, index) =>
                `${70 + index * (580 / Math.max(1, transitions.length - 1))},${126 - (item.cosine_displacement / max) * 88}`,
            )
            .join(" ")}
          className="drift-line"
        />
        {transitions.map((item, index) => {
          const x = 70 + index * (580 / Math.max(1, transitions.length - 1));
          const y = 126 - (item.cosine_displacement / max) * 88;
          const active = item.from === selected.from && item.to === selected.to;
          return (
            <g
              key={`${item.from}:${item.to}`}
              role="button"
              tabIndex={0}
              aria-label={`Select ${item.from} to ${item.to}, cosine displacement ${item.cosine_displacement.toFixed(3)}`}
              onClick={() => setSelectedKey(`${item.from}:${item.to}`)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  setSelectedKey(`${item.from}:${item.to}`);
                }
              }}
              className={`drift-point ${active ? "is-selected" : ""}`}
            >
              <circle cx={x} cy={y} r={active ? 8 : 6} />
              <text x={x} y="151" textAnchor="middle">
                {item.from}
              </text>
            </g>
          );
        })}
      </svg>
      <p className="drift-chart-caption">
        Cosine displacement in the aligned model space · one observation per
        adjacent period pair. Line segments guide the eye between discrete bins.
      </p>
      <div className="drift-table-wrap">
        <table className="drift-table">
          <caption>Semantic displacement transition measurements</caption>
          <thead>
            <tr>
              <th scope="col">Transition</th>
              <th scope="col">Cosine displacement</th>
              <th scope="col">Neighbor turnover</th>
              <th scope="col">Shared neighbors</th>
              <th scope="col">Target-excluded alignment RMSE</th>
            </tr>
          </thead>
          <tbody>
            {transitions.map((item) => (
              <tr
                key={item.from}
                className={
                  item.from === selected.from && item.to === selected.to
                    ? "is-active-row"
                    : ""
                }
              >
                <th scope="row">
                  <button
                    type="button"
                    className="drift-transition-button"
                    onClick={() => setSelectedKey(`${item.from}:${item.to}`)}
                  >
                    {item.from} <ArrowRight size={12} /> {item.to}
                  </button>
                </th>
                <td>{item.cosine_displacement.toFixed(3)}</td>
                <td>{item.neighbor_turnover?.toFixed(3) ?? "—"}</td>
                <td>{item.shared_neighbors}</td>
                <td>{alignmentRmse.toFixed(3)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="drift-detail-grid">
        <section>
          <h4>
            {selected.from} → {selected.to} · changed top neighbors
          </h4>
          <div className="drift-delta-columns">
            <div>
              <strong>Gained in {selected.to}</strong>
              {gained.length ? (
                gained.map((item) => (
                  <button
                    key={item.word}
                    type="button"
                    onClick={() => setEvidenceWord(item.word)}
                    className={evidenceWord === item.word ? "active" : ""}
                  >
                    {item.word}
                    <span>
                      cosine {item.cosine_similarity.toFixed(3)} · {item.count}{" "}
                      occurrences
                    </span>
                  </button>
                ))
              ) : (
                <p>No gained terms within the available top-neighbor lists.</p>
              )}
            </div>
            <div>
              <strong>Lost after {selected.from}</strong>
              {lost.length ? (
                lost.map((item) => (
                  <button
                    key={item.word}
                    type="button"
                    onClick={() => setEvidenceWord(item.word)}
                    className={evidenceWord === item.word ? "active" : ""}
                  >
                    {item.word}
                    <span>
                      cosine {item.cosine_similarity.toFixed(3)} · {item.count}{" "}
                      occurrences
                    </span>
                  </button>
                ))
              ) : (
                <p>No lost terms within the available top-neighbor lists.</p>
              )}
            </div>
          </div>
        </section>
        <section>
          <h4>Corpus support and source evidence</h4>
          <p className="drift-support">
            {selected.from}: {fromSupport?.books_containing ?? 0}/
            {fromSupport?.books_in_sample ?? 0} books ·{" "}
            {fromSupport?.count ?? 0} occurrences
            <br />
            {selected.to}: {toSupport?.books_containing ?? 0}/
            {toSupport?.books_in_sample ?? 0} books · {toSupport?.count ?? 0}{" "}
            occurrences
          </p>
          <label className="drift-evidence-select">
            Evidence term
            <select
              aria-label="Evidence term"
              value={evidenceWord}
              onChange={(event) => setEvidenceWord(event.target.value)}
            >
              {terms.map((term) => (
                <option key={term}>{term}</option>
              ))}
            </select>
          </label>
          {!currentEvidence && <p>Finding source passages…</p>}
          {currentEvidence?.error && (
            <p role="status">{currentEvidence.error}</p>
          )}
          <div className="drift-evidence-pair">
            {(
              [
                [selected.from, currentEvidence?.from],
                [selected.to, currentEvidence?.to],
              ] as [string, Passage | undefined][]
            ).map(([period, passage]) => (
              <article key={period}>
                <strong>{period}</strong>
                {passage ? (
                  <>
                    <blockquote>{passage.text}</blockquote>
                    <span>
                      {passage.year} · {passage.title} · {passage.passage_id}
                    </span>
                    <a
                      href={`https://www.gutenberg.org/ebooks/${passage.book_id}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Open source book ↗
                    </a>
                  </>
                ) : currentEvidence ? (
                  <p>
                    No indexed occurrence was found for “{evidenceWord}” in this
                    period.
                  </p>
                ) : (
                  <p>Finding a source passage…</p>
                )}
              </article>
            ))}
          </div>
        </section>
      </div>
      <p className="drift-caution">
        These model and neighborhood measurements describe the selected sample;
        they do not prove a meaning change. Support differs by period, and the
        alignment RMSE is a model-fit diagnostic rather than a confidence
        interval.
      </p>
    </section>
  );
}
