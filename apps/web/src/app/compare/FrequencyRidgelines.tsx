"use client";

import { CSSProperties, useEffect, useMemo, useState } from "react";

type Observation = {
  book_id: string;
  title: string;
  year: number;
  tokens: number;
  count: number;
  per_million: number;
};
type Period = {
  period: string;
  books_in_sample: number;
  eligible_tokens: number;
  observations: Observation[];
};
type Distribution = {
  dataset: string;
  profile: string;
  dataset_fingerprint: string | null;
  method: string;
  density_minimum_books: number;
  periods: string[];
  words: string[];
  distributions: Record<string, Period[]>;
  error?: string;
};
type Ridge = {
  x: number;
  y: number;
  width: number;
  height: number;
  density?: string;
  points: Observation[];
  domain: number;
  period: string;
  sampled: number;
};

function makeRidge(
  points: Observation[],
  period: string,
  y: number,
  width: number,
  height: number,
  domain: number,
  minBooks: number,
): Ridge {
  const x = (value: number) => 126 + (value / domain) * width;
  const result: Ridge = {
    x: 126,
    y,
    width,
    height,
    points,
    domain,
    period,
    sampled: points.length,
  };
  if (points.length < minBooks || domain <= 0) return result;
  const values = points.map((item) => item.per_million);
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance =
    values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  const bandwidth = Math.max(
    domain / 80,
    1.06 * Math.sqrt(variance) * values.length ** -0.2,
  );
  const samples = Array.from(
    { length: 72 },
    (_, index) => (domain * index) / 71,
  );
  const density = samples.map(
    (value) =>
      values.reduce(
        (sum, sample) =>
          sum + Math.exp(-0.5 * ((value - sample) / bandwidth) ** 2),
        0,
      ) /
      (values.length * bandwidth * Math.sqrt(2 * Math.PI)),
  );
  const peak = Math.max(...density, Number.EPSILON);
  const ridgeHeight = height * 0.72;
  const upper = samples
    .map(
      (value, index) =>
        `${index ? "L" : "M"} ${x(value).toFixed(1)} ${(y - (density[index] / peak) * ridgeHeight).toFixed(1)}`,
    )
    .join(" ");
  result.density = `${upper} L ${x(domain).toFixed(1)} ${y} L ${x(0)} ${y} Z`;
  return result;
}

export default function FrequencyRidgelines({
  words,
  fromPeriod,
  toPeriod,
}: {
  words: string[];
  fromPeriod: string;
  toPeriod: string;
}) {
  const key = `${words.join("|")}:${fromPeriod}:${toPeriod}`;
  const [loaded, setLoaded] = useState<{
    key: string;
    data?: Distribution;
    error?: string;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ from: fromPeriod, to: toPeriod });
    words.forEach((word, index) =>
      query.append(index === 0 ? "word" : "compare", word),
    );
    fetch(`/api/book-frequency-distribution?${query}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        const body = (await response.json()) as Distribution;
        if (!response.ok)
          throw new Error(
            body.error ?? "Per-book frequency distributions are unavailable.",
          );
        return body;
      })
      .then((data) => {
        if (!controller.signal.aborted) setLoaded({ key, data });
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setLoaded({
            key,
            error:
              reason instanceof Error
                ? reason.message
                : "Per-book frequency distributions are unavailable.",
          });
      });
    return () => controller.abort();
  }, [key, words, fromPeriod, toPeriod]);

  const data = loaded?.key === key ? loaded.data : undefined;
  const error = loaded?.key === key ? loaded.error : undefined;
  const ridges = useMemo(() => {
    if (!data) return {} as Record<string, Ridge[]>;
    return Object.fromEntries(
      words.map((word) => {
        const periods = data.distributions[word] ?? [];
        const maxRate = Math.max(
          1,
          ...periods.flatMap((period) =>
            period.observations.map((item) => item.per_million),
          ),
        );
        const domain = maxRate * 1.05;
        const rowHeight = 54;
        return [
          word,
          periods.map((period, index) =>
            makeRidge(
              period.observations,
              period.period,
              39 + index * rowHeight,
              714,
              34,
              domain,
              data.density_minimum_books,
            ),
          ),
        ];
      }),
    );
  }, [data, words]);

  return (
    <section
      className="compare-lab-table frequency-ridgeline-section"
      aria-labelledby="frequency-ridgeline-heading"
    >
      <div className="compare-lab-heading">
        <div>
          <p className="archive-eyebrow">
            BETWEEN-BOOK DISTRIBUTIONS · {fromPeriod}–{toPeriod}
          </p>
          <h2 id="frequency-ridgeline-heading">
            Rates across <em>books.</em>
          </h2>
        </div>
      </div>
      <p className="compare-chart-note">
        Each ridge summarizes sampled books’ individual occurrences per million
        eligible book tokens. The x scale is independent for each word and
        shared across that word’s periods. Kernel densities are drawn only with
        at least {data?.density_minimum_books ?? 5} sampled books; smaller bins
        show observed book marks without a fitted density.
      </p>
      {error ? (
        <p className="archive-error" role="status">
          {error}
        </p>
      ) : !data ? (
        <p className="archive-empty" role="status">
          Loading per-book frequency observations…
        </p>
      ) : (
        <>
          <div className="frequency-ridgeline-grid">
            {words.map((word, index) => (
              <figure className="frequency-ridgeline-word" key={word}>
                <figcaption>
                  <i
                    style={{
                      background: [
                        "#b84e35",
                        "#4b668e",
                        "#71865d",
                        "#a37c39",
                        "#88668d",
                      ][index],
                    }}
                  />
                  {word}
                  <span>
                    Occurrences per million eligible book tokens · word-specific
                    shared scale
                  </span>
                </figcaption>
                <svg
                  role="img"
                  aria-label={`${word} per-book historical frequency ridgelines in ${fromPeriod} through ${toPeriod}`}
                  viewBox={`0 0 900 ${Math.max(90, (ridges[word]?.length ?? 0) * 54 + 28)}`}
                >
                  {(ridges[word] ?? []).map((ridge) => (
                    <g key={ridge.period} className="frequency-ridge-row">
                      <line
                        x1="126"
                        x2="840"
                        y1={ridge.y}
                        y2={ridge.y}
                        className="frequency-ridge-baseline"
                      />
                      <text
                        x="116"
                        y={ridge.y + 3}
                        textAnchor="end"
                        className="frequency-ridge-period"
                      >
                        {ridge.period}
                      </text>
                      {ridge.density && (
                        <path
                          d={ridge.density}
                          className="frequency-ridge-density"
                          style={
                            {
                              "--ridge-color": [
                                "#b84e35",
                                "#4b668e",
                                "#71865d",
                                "#a37c39",
                                "#88668d",
                              ][index],
                            } as CSSProperties
                          }
                        />
                      )}
                      {ridge.points.map((point, pointIndex) => (
                        <g key={`${point.book_id}-${pointIndex}`}>
                          <line
                            x1={
                              ridge.x +
                              (point.per_million / ridge.domain) * ridge.width
                            }
                            x2={
                              ridge.x +
                              (point.per_million / ridge.domain) * ridge.width
                            }
                            y1={ridge.y - 4}
                            y2={ridge.y + 4}
                            className="frequency-ridge-observation"
                          />
                          <title>
                            {point.title} ({point.year}): {point.count}{" "}
                            occurrences / {point.tokens} tokens ={" "}
                            {point.per_million.toFixed(2)} per million
                          </title>
                        </g>
                      ))}
                      <text
                        x="850"
                        y={ridge.y + 3}
                        className="frequency-ridge-support"
                      >
                        {ridge.sampled} books
                        {ridge.sampled < data.density_minimum_books
                          ? " · density withheld"
                          : ""}
                      </text>
                    </g>
                  ))}
                  {ridges[word]?.[0]
                    ? [0, 0.5, 1].map((fraction) => (
                        <g key={fraction}>
                          <line
                            x1={126 + fraction * 714}
                            x2={126 + fraction * 714}
                            y1="18"
                            y2={22 + (ridges[word]?.length ?? 0) * 54}
                            className="frequency-ridge-axis"
                          />
                          <text
                            x={126 + fraction * 714}
                            y={14 + (ridges[word]?.length ?? 0) * 54}
                            textAnchor="middle"
                            className="frequency-ridge-tick"
                          >
                            {(ridges[word][0].domain * fraction).toFixed(
                              ridges[word][0].domain > 20 ? 0 : 1,
                            )}
                          </text>
                        </g>
                      ))
                    : null}
                </svg>
              </figure>
            ))}
          </div>
          <details className="frequency-ridgeline-data">
            <summary>Inspect the per-book counts and rates</summary>
            {words.map((word) => (
              <div className="compare-table-scroll" key={word}>
                <h3>{word}</h3>
                <table>
                  <caption>
                    {word} per-book observations in {fromPeriod}–{toPeriod}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Period</th>
                      <th scope="col">Book</th>
                      <th scope="col">Year</th>
                      <th scope="col">Occurrences</th>
                      <th scope="col">Eligible tokens</th>
                      <th scope="col">Per million</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(data.distributions[word] ?? []).flatMap((period) =>
                      period.observations.map((item) => (
                        <tr key={`${period.period}-${item.book_id}`}>
                          <th scope="row">{period.period}</th>
                          <td>
                            <a
                              href={`https://www.gutenberg.org/ebooks/${item.book_id}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {item.title}
                            </a>
                          </td>
                          <td>{item.year}</td>
                          <td>{item.count}</td>
                          <td>{item.tokens.toLocaleString()}</td>
                          <td>{item.per_million.toFixed(2)}</td>
                        </tr>
                      )),
                    )}
                  </tbody>
                </table>
              </div>
            ))}
          </details>
          <p className="drift-caution">
            {data.method} · Dataset fingerprint:{" "}
            {data.dataset_fingerprint ?? "not recorded"}. The PG-19 sample is
            small and historically selected; these ridges describe between-book
            variation within this sample, not a representative population
            distribution or a confidence interval.
          </p>
        </>
      )}
    </section>
  );
}
