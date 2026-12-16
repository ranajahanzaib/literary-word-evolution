"use client";

import { ArrowLeft, ArrowRight, Download, ExternalLink } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  FormEvent,
  PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  getEmptyArraySnapshot,
  getSavedComparisonSetsSnapshot,
  removeComparisonSet,
  saveComparisonSet,
  subscribePreferences,
} from "../preferences";
import CollocationComparison from "./CollocationComparison";
import FrequencyRidgelines from "./FrequencyRidgelines";
import SemanticOverlapMatrix from "./SemanticOverlapMatrix";

type Frequency = {
  period: string;
  count: number;
  tokens: number;
  books_containing: number;
  per_million: number | null;
  books_sampled?: number;
  book_balanced_per_million?: number | null;
  bootstrap_95_low?: number | null;
  bootstrap_95_high?: number | null;
  uncertainty_status?: string;
};
type Metric = "per_million" | "count";
type Scale = "linear" | "log";
type ChartLayout = "overlay" | "small-multiples" | "stacked-counts";
type Passage = { book_id: string; title: string; year: number; text: string };
type Analysis = { frequency: Frequency[]; passages: Passage[] };
type Response = {
  dataset: {
    name?: string;
    profile: string;
    source?: string;
    sample_rule?: string;
    date_note?: string;
    generated_at?: string;
    dataset_fingerprint?: string;
    book_count: number;
    token_count: number;
  };
  periods: { period: string; tokens: number; books: number }[];
  analyses: Record<string, Analysis>;
  error?: string;
};
type ConcordanceResponse = { results: Passage[]; error?: string };
const number = new Intl.NumberFormat("en-US");
const colors = ["#b84e35", "#4b668e", "#71865d", "#a37c39", "#88668d"];
const frequencyValue = (metric: Metric, point: Frequency) =>
  metric === "count" ? point.count : point.per_million;

export default function CompareLab({
  initialWords,
  initialPeriod,
}: {
  initialWords: string[];
  initialPeriod: string;
}) {
  const router = useRouter();
  const [words, setWords] = useState(initialWords);
  const [draft, setDraft] = useState(initialWords.join(", "));
  const [data, setData] = useState<Response | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [selectedPeriod, setSelectedPeriod] = useState(initialPeriod);
  const [metric, setMetric] = useState<Metric>("per_million");
  const [scale, setScale] = useState<Scale>("linear");
  const [chartLayout, setChartLayout] = useState<ChartLayout>("overlay");
  const [periodRange, setPeriodRange] = useState<[number, number] | null>(null);
  const [brushAnchor, setBrushAnchor] = useState<number | null>(null);
  const [showSmoothed, setShowSmoothed] = useState(true);
  const [showCoverage, setShowCoverage] = useState(true);
  const [evidence, setEvidence] = useState<Record<string, Passage[]>>({});
  const savedSets = JSON.parse(
    useSyncExternalStore(
      subscribePreferences,
      getSavedComparisonSetsSnapshot,
      getEmptyArraySnapshot,
    ),
  ) as { id: string; words: string[]; saved_at: string }[];
  const [selectedSavedSet, setSelectedSavedSet] = useState("");
  const activeSmoothing = showSmoothed && chartLayout !== "stacked-counts";
  const periods = data?.periods ?? [];
  const selected = periods.some((period) => period.period === selectedPeriod)
    ? selectedPeriod
    : periods.at(-1)?.period || "";
  const rangeStart = Math.min(
    periodRange?.[0] ?? 0,
    Math.max(0, periods.length - 1),
  );
  const rangeEnd = Math.max(
    rangeStart,
    Math.min(
      periodRange?.[1] ?? Math.max(0, periods.length - 1),
      Math.max(0, periods.length - 1),
    ),
  );
  const updateRange = (start: number, end: number) =>
    setPeriodRange([Math.min(start, end), Math.max(start, end)]);
  const series = words.map((word) => data?.analyses[word]?.frequency ?? []);
  const brushIndex = (event: ReactPointerEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const viewX = ((event.clientX - bounds.left) / bounds.width) * 900;
    const index = Math.round(
      ((viewX - 56) / (900 - 80)) * Math.max(0, periods.length - 1),
    );
    return Math.max(0, Math.min(periods.length - 1, index));
  };

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams();
    words.forEach((word, index) =>
      query.append(index === 0 ? "word" : "compare", word),
    );
    fetch(`/api/atlas?${query}`, { signal: controller.signal })
      .then(async (response) => {
        const body = (await response.json()) as Response;
        if (!response.ok)
          throw new Error(body.error ?? "The comparison could not be loaded.");
        return body;
      })
      .then((body) => {
        setData(body);
        setError("");
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : "The comparison could not be loaded.",
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [words]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    Promise.all(
      words.map(async (word) => {
        const query = new URLSearchParams({
          q: word,
          period: selected,
          limit: "3",
        });
        const response = await fetch(`/api/concordance?${query}`, {
          signal: controller.signal,
        });
        const body = (await response.json()) as ConcordanceResponse;
        if (!response.ok)
          throw new Error(
            body.error ?? `Evidence for “${word}” could not be loaded.`,
          );
        return [word, body.results] as const;
      }),
    )
      .then((results) => setEvidence(Object.fromEntries(results)))
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : "Source passages could not be loaded.",
          );
      });
    return () => controller.abort();
  }, [words, selected]);

  const observedMax = Math.max(
    1,
    ...series
      .flatMap((points) => points.map((point) => frequencyValue(metric, point)))
      .filter((value): value is number => value != null),
  );
  const maxStack = Math.max(
    1,
    ...periods.map((_, index) =>
      series.reduce((sum, points) => sum + (points[index]?.count ?? 0), 0),
    ),
  );
  const maxValue =
    chartLayout === "stacked-counts" && metric === "count"
      ? maxStack
      : observedMax;
  const chart = useMemo(() => {
    const width = 900,
      height = 330,
      left = 56,
      right = 24,
      top = 24,
      bottom = 48;
    const x = (index: number) =>
      left + (index * (width - left - right)) / Math.max(1, periods.length - 1);
    const transform = (value: number) =>
      scale === "log" ? Math.log1p(Math.max(0, value)) : value;
    const transformedMax = transform(maxValue) || 1;
    const y = (value: number) =>
      height -
      bottom -
      (transform(value) / transformedMax) * (height - top - bottom);
    const rawPath = (points: Frequency[]) => {
      let active = false;
      return points
        .map((point, index) => {
          if (index < rangeStart || index > rangeEnd) {
            active = false;
            return "";
          }
          const value = frequencyValue(metric, point);
          if (value == null) {
            active = false;
            return "";
          }
          const command = active ? "L" : "M";
          active = true;
          return `${command} ${x(index)} ${y(value)}`;
        })
        .filter(Boolean)
        .join(" ");
    };
    const smoothPath = (points: Frequency[]) => {
      const valid = points.map((point, index) => ({
        index,
        value: frequencyValue(metric, point),
      }));
      let active = false;
      return valid
        .map((item, index) => {
          if (index < rangeStart || index > rangeEnd) {
            active = false;
            return "";
          }
          if (item.value == null) {
            active = false;
            return "";
          }
          const window = valid
            .slice(Math.max(0, index - 1), Math.min(valid.length, index + 2))
            .filter((candidate) => candidate.value != null);
          const mean =
            window.reduce((sum, candidate) => sum + (candidate.value ?? 0), 0) /
            window.length;
          const command = active ? "L" : "M";
          active = true;
          return `${command} ${x(item.index)} ${y(mean)}`;
        })
        .filter(Boolean)
        .join(" ");
    };
    const intervals = series.flatMap((points, seriesIndex) =>
      points.flatMap((point, index) => {
        if (
          index < rangeStart ||
          index > rangeEnd ||
          point.bootstrap_95_low == null ||
          point.bootstrap_95_high == null
        )
          return [];
        const scale = metric === "count" ? point.tokens / 1_000_000 : 1;
        return [
          {
            x: x(index),
            low: y(point.bootstrap_95_low * scale),
            high: y(point.bootstrap_95_high * scale),
            color: colors[seriesIndex],
          },
        ];
      }),
    );
    const stacked = series.map((points, seriesIndex) => {
      const visible = points.flatMap((point, index) =>
        index < rangeStart || index > rangeEnd
          ? []
          : [
              {
                index,
                top: series
                  .slice(0, seriesIndex + 1)
                  .reduce(
                    (sum, current) => sum + (current[index]?.count ?? 0),
                    0,
                  ),
                bottom: series
                  .slice(0, seriesIndex)
                  .reduce(
                    (sum, current) => sum + (current[index]?.count ?? 0),
                    0,
                  ),
              },
            ],
      );
      if (!visible.length) return "";
      const upper = visible
        .map(
          (point, index) =>
            `${index ? "L" : "M"} ${x(point.index)} ${y(point.top)}`,
        )
        .join(" ");
      const lower = [...visible]
        .reverse()
        .map((point) => `L ${x(point.index)} ${y(point.bottom)}`)
        .join(" ");
      return `${upper} ${lower} Z`;
    });
    const cumulative = series.map((points, seriesIndex) =>
      points.map((_, index) =>
        series
          .slice(0, seriesIndex + 1)
          .reduce((sum, current) => sum + (current[index]?.count ?? 0), 0),
      ),
    );
    return {
      width,
      height,
      x,
      y,
      ticks: [0, 0.25, 0.5, 0.75, 1].map((fraction) =>
        scale === "log"
          ? Math.expm1(transformedMax * fraction)
          : maxValue * fraction,
      ),
      lines: series.map(rawPath),
      smoothLines: series.map(smoothPath),
      intervals,
      stacked,
      cumulative,
    };
  }, [periods.length, maxValue, series, metric, scale, rangeStart, rangeEnd]);

  const smallCharts = useMemo(
    () =>
      series.map((points, seriesIndex) => {
        const width = 900,
          height = 190,
          left = 56,
          right = 24,
          top = 16,
          bottom = 34;
        const localMax = maxValue;
        const transform = (value: number) =>
          scale === "log" ? Math.log1p(Math.max(0, value)) : value;
        const transformedMax = transform(localMax) || 1;
        const x = (index: number) =>
          left +
          (index * (width - left - right)) / Math.max(1, periods.length - 1);
        const y = (value: number) =>
          height -
          bottom -
          (transform(value) / transformedMax) * (height - top - bottom);
        const rawPath = (smooth: boolean) => {
          let active = false;
          return points
            .map((point, index) => {
              if (index < rangeStart || index > rangeEnd) {
                active = false;
                return "";
              }
              const value = frequencyValue(metric, point);
              if (value == null) {
                active = false;
                return "";
              }
              const window = points
                .slice(
                  Math.max(0, index - 1),
                  Math.min(points.length, index + 2),
                )
                .map((item) => frequencyValue(metric, item))
                .filter((candidate): candidate is number => candidate != null);
              const plotted = smooth
                ? window.reduce((sum, item) => sum + item, 0) / window.length
                : value;
              const command = active ? "L" : "M";
              active = true;
              return `${command} ${x(index)} ${y(plotted)}`;
            })
            .filter(Boolean)
            .join(" ");
        };
        const intervals = points.flatMap((point, index) => {
          if (
            index < rangeStart ||
            index > rangeEnd ||
            point.bootstrap_95_low == null ||
            point.bootstrap_95_high == null
          )
            return [];
          const factor = metric === "count" ? point.tokens / 1_000_000 : 1;
          return [
            {
              x: x(index),
              low: y(point.bootstrap_95_low * factor),
              high: y(point.bootstrap_95_high * factor),
            },
          ];
        });
        const ticks = [0, 0.5, 1].map((fraction) =>
          scale === "log"
            ? Math.expm1(transformedMax * fraction)
            : localMax * fraction,
        );
        return {
          word: words[seriesIndex],
          color: colors[seriesIndex],
          width,
          height,
          x,
          y,
          ticks,
          raw: rawPath(false),
          smooth: rawPath(true),
          intervals,
          points,
        };
      }),
    [
      series,
      words,
      metric,
      scale,
      periods.length,
      maxValue,
      rangeStart,
      rangeEnd,
    ],
  );

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next = draft
      .split(",")
      .map((word) => word.trim().toLocaleLowerCase());
    if (next.some((word) => !word)) {
      setError("Remove empty entries from the comparison.");
      return;
    }
    if (next.length < 2 || next.length > 5) {
      setError("Compare between two and five words.");
      return;
    }
    if (new Set(next).size !== next.length) {
      setError("Each word or phrase must be different.");
      return;
    }
    setLoading(true);
    setSelectedPeriod("");
    setSelectedSavedSet("");
    setWords(next);
    const params = new URLSearchParams();
    next.forEach((word, index) =>
      params.append(index === 0 ? "word" : "compare", word),
    );
    router.replace(`/compare?${params}`, { scroll: false });
  };
  const loadSavedSet = (id: string) => {
    const saved = savedSets.find((item) => item.id === id);
    if (!saved) return;
    setSelectedSavedSet(id);
    setDraft(saved.words.join(", "));
    setSelectedPeriod("");
    setLoading(true);
    setWords(saved.words);
    const params = new URLSearchParams();
    saved.words.forEach((word, index) =>
      params.append(index === 0 ? "word" : "compare", word),
    );
    router.replace(`/compare?${params}`, { scroll: false });
  };
  const saveCurrentSet = () => {
    saveComparisonSet(words);
    const saved = JSON.parse(getSavedComparisonSetsSnapshot()) as {
      id: string;
      words: string[];
    }[];
    setSelectedSavedSet(
      saved.find((item) => JSON.stringify(item.words) === JSON.stringify(words))
        ?.id ?? "",
    );
  };
  const deleteSelectedSet = () => {
    if (!selectedSavedSet) return;
    removeComparisonSet(selectedSavedSet);
    setSelectedSavedSet("");
  };
  const choosePeriod = (period: string) => {
    setSelectedPeriod(period);
    const params = new URLSearchParams();
    words.forEach((word, index) =>
      params.append(index === 0 ? "word" : "compare", word),
    );
    params.set("period", period);
    router.replace(`/compare?${params}`, { scroll: false });
  };

  const comparisonTitle =
    words.length === 2
      ? `${words[0]} and ${words[1]}`
      : `${words.slice(0, -1).join(", ")}, and ${words.at(-1)}`;

  const exportCsv = () => {
    if (!data) return;
    const rows: string[][] = [
      [
        "record_type",
        "field",
        "value",
        "word",
        "period",
        "raw_count",
        "eligible_tokens",
        "token_weighted_per_million",
        "books_containing",
        "books_sampled",
        "book_balanced_per_million",
        "bootstrap_95_low",
        "bootstrap_95_high",
        "uncertainty_status",
      ],
    ];
    const provenance = (field: string, value: string) =>
      rows.push(["provenance", field, value, ...Array(11).fill("")]);
    provenance("dataset", data.dataset.name ?? "");
    provenance("profile", data.dataset.profile);
    provenance("source", data.dataset.source ?? "");
    provenance("sample_rule", data.dataset.sample_rule ?? "");
    provenance("dataset_fingerprint", data.dataset.dataset_fingerprint ?? "");
    provenance("generated_at", data.dataset.generated_at ?? "");
    provenance("date_note", data.dataset.date_note ?? "");
    provenance(
      "normalization",
      "raw occurrences divided by eligible period tokens, multiplied by 1,000,000",
    );
    words.forEach((word, index) =>
      series[index].forEach((point) =>
        rows.push([
          "frequency",
          "",
          "",
          word,
          point.period,
          String(point.count),
          String(point.tokens),
          String(point.per_million ?? ""),
          String(point.books_containing),
          String(point.books_sampled ?? ""),
          String(point.book_balanced_per_million ?? ""),
          String(point.bootstrap_95_low ?? ""),
          String(point.bootstrap_95_high ?? ""),
          point.uncertainty_status ?? "",
        ]),
      ),
    );
    const csv = rows
      .map((row) =>
        row.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(","),
      )
      .join("\n");
    const url = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8" }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${words.join("-vs-")}-pg19-frequency.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const createChartSvg = () => {
    if (!data) return null;
    const smallSources =
      chartLayout === "small-multiples"
        ? Array.from(
            document.querySelectorAll<SVGSVGElement>(
              ".compare-small-chart svg",
            ),
          )
        : [];
    const source =
      smallSources[0] ??
      document.querySelector<SVGSVGElement>(".compare-lab-svg-wrap svg");
    if (!source) return null;
    const exported = source.cloneNode(
      chartLayout !== "small-multiples",
    ) as SVGSVGElement;
    exported.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    exported.setAttribute("width", String(chart.width));
    const frequencyHeight =
      chartLayout === "small-multiples"
        ? smallCharts.length * (smallCharts[0]?.height ?? 190)
        : chart.height;
    const coverageHeight = showCoverage ? 108 : 0;
    const exportHeight = frequencyHeight + coverageHeight;
    if (chartLayout === "small-multiples")
      exported.setAttribute("viewBox", `0 0 ${chart.width} ${exportHeight}`);
    const panelInk = () =>
      getComputedStyle(source.closest(".compare-lab-chart") ?? source).color ||
      "#514e45";
    exported.setAttribute("height", String(exportHeight));
    if (chartLayout === "small-multiples") {
      smallSources.forEach((smallSource, index) => {
        const group = document.createElementNS(
          "http://www.w3.org/2000/svg",
          "g",
        );
        group.setAttribute("class", "exported-small-panel");
        group.setAttribute(
          "transform",
          `translate(0 ${index * (smallCharts[0]?.height ?? 190)})`,
        );
        const panelLabel = document.createElementNS(
          "http://www.w3.org/2000/svg",
          "text",
        );
        panelLabel.setAttribute("class", "exported-panel-label");
        panelLabel.setAttribute("x", "58");
        panelLabel.setAttribute("y", "18");
        panelLabel.setAttribute(
          "fill",
          getComputedStyle(source.closest(".compare-lab-chart") ?? source)
            .color || "#514e45",
        );
        panelLabel.setAttribute("font-family", "Georgia, serif");
        panelLabel.setAttribute("font-size", "14");
        panelLabel.textContent = `${words[index]} · ${metric === "count" ? "raw occurrences" : "occurrences per million tokens"}`;
        group.append(panelLabel);
        Array.from(smallSource.childNodes).forEach((node) =>
          group.append(node.cloneNode(true)),
        );
        exported.append(group);
      });
    }
    if (coverageHeight) {
      exported.setAttribute("viewBox", `0 0 ${chart.width} ${exportHeight}`);
      const coverageGroup = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "g",
      );
      coverageGroup.setAttribute("class", "exported-coverage-panel");
      coverageGroup.setAttribute(
        "transform",
        `translate(0 ${frequencyHeight})`,
      );
      const label = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "text",
      );
      label.setAttribute("x", "56");
      label.setAttribute("y", "18");
      label.setAttribute("fill", panelInk());
      label.setAttribute("font-family", "Georgia, serif");
      label.setAttribute("font-size", "14");
      label.textContent = "Corpus coverage by period · eligible books";
      coverageGroup.append(label);
      const maximumBooks = Math.max(1, ...periods.map((item) => item.books));
      periods.forEach((point, index) => {
        const x = chart.x(index),
          barHeight = (point.books / maximumBooks) * 32;
        const bar = document.createElementNS(
          "http://www.w3.org/2000/svg",
          "rect",
        );
        bar.setAttribute("class", "exported-coverage-bar");
        bar.setAttribute("x", String(x - 13));
        bar.setAttribute("y", String(78 - barHeight));
        bar.setAttribute("width", "26");
        bar.setAttribute("height", String(barHeight));
        bar.setAttribute("rx", "3");
        bar.setAttribute("fill", "#b84e35");
        bar.setAttribute("fill-opacity", "0.6");
        const periodLabel = document.createElementNS(
          "http://www.w3.org/2000/svg",
          "text",
        );
        periodLabel.setAttribute("x", String(x));
        periodLabel.setAttribute("y", "101");
        periodLabel.setAttribute("text-anchor", "middle");
        periodLabel.setAttribute("fill", panelInk());
        periodLabel.setAttribute("font-family", "monospace");
        periodLabel.setAttribute("font-size", "14");
        periodLabel.textContent = point.period;
        const countLabel = document.createElementNS(
          "http://www.w3.org/2000/svg",
          "text",
        );
        countLabel.setAttribute("x", String(x));
        countLabel.setAttribute("y", String(Math.max(36, 73 - barHeight)));
        countLabel.setAttribute("text-anchor", "middle");
        countLabel.setAttribute("fill", panelInk());
        countLabel.setAttribute("font-family", "monospace");
        countLabel.setAttribute("font-size", "14");
        countLabel.textContent = String(point.books);
        coverageGroup.append(bar, countLabel, periodLabel);
      });
      exported.append(coverageGroup);
    }
    const panel = getComputedStyle(
      source.closest(".compare-lab-chart") ?? source,
    );
    const canvas = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "rect",
    );
    canvas.setAttribute("width", "100%");
    canvas.setAttribute("height", "100%");
    canvas.setAttribute("fill", panel.backgroundColor || "#171717");
    exported.prepend(canvas);
    const title = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "title",
    );
    title.textContent = `${comparisonTitle}: ${chartLayout === "small-multiples" ? "small multiple charts, one per word" : "observed comparison"} · ${metric === "count" ? "raw occurrences" : "frequency per million"} · ${periods[rangeStart]?.period}–${periods[rangeEnd]?.period}`;
    const desc = document.createElementNS("http://www.w3.org/2000/svg", "desc");
    const support = periods
      .map((period) => {
        const values = words
          .map((word, index) => {
            const point = series[index].find(
              (item) => item.period === period.period,
            );
            return `${word}: ${point ? `${point.count} occurrences in ${number.format(point.tokens)} tokens; ${point.books_containing} of ${period.books} books` : "no estimate"}`;
          })
          .join("; ");
        return `${period.period} (${number.format(period.tokens)} eligible tokens, ${period.books} sampled books): ${values}`;
      })
      .join(". ");
    desc.textContent = `${metric === "count" ? "Raw observed occurrences" : "Token-weighted raw occurrence rates per million"} in the sampled PG-19 corpus, displayed on a ${scale} scale${activeSmoothing ? " with a three-period centered mean trend" : ""}${chartLayout === "stacked-counts" ? "; stacked areas sum selected-word occurrence counts and do not have joint bootstrap intervals" : ""}${showCoverage ? ". A separate aligned panel shows eligible book coverage by period; exact token support is listed below." : ""}. Document-bootstrap 95% intervals are shown only where at least five sampled books support resampling. ${support}. Dataset: ${data.dataset.name ?? "PG-19 starter"}; profile: ${data.dataset.profile}; source: ${data.dataset.source ?? "not recorded"}; sample rule: ${data.dataset.sample_rule ?? "not recorded"}; dataset fingerprint: ${data.dataset.dataset_fingerprint ?? "not recorded"}; generated: ${data.dataset.generated_at ?? "not recorded"}. A sampled zero does not establish historical absence.`;
    exported.prepend(desc);
    exported.prepend(title);
    const originals = smallSources.length
      ? smallSources.flatMap((item) =>
          Array.from(item.querySelectorAll<SVGElement>("*")),
        )
      : Array.from(source.querySelectorAll<SVGElement>("*"));
    const copies = Array.from(exported.querySelectorAll<SVGElement>("*"))
      .slice(3)
      .filter(
        (element) =>
          !element.classList.contains("exported-small-panel") &&
          !element.classList.contains("exported-panel-label"),
      );
    originals.forEach((element, index) => {
      const copy = copies[index];
      if (!copy) return;
      const style = getComputedStyle(element);
      for (const property of [
        "fill",
        "stroke",
        "stroke-width",
        "stroke-dasharray",
        "stroke-linecap",
        "stroke-linejoin",
        "font-family",
        "font-size",
        "font-weight",
        "text-anchor",
      ]) {
        const value = style.getPropertyValue(property);
        if (value) copy.style.setProperty(property, value);
      }
    });
    return new Blob([new XMLSerializer().serializeToString(exported)], {
      type: "image/svg+xml;charset=utf-8",
    });
  };

  const saveBlob = (
    blob: Blob,
    extension: string,
    stem = `${words.join("-vs-")}-pg19-frequency`,
  ) => {
    const blobUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = blobUrl;
    anchor.download = `${stem}.${extension}`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  };

  const exportSvg = () => {
    const svg = createChartSvg();
    if (svg) saveBlob(svg, "svg");
  };

  const exportPng = () => {
    const svg = createChartSvg();
    if (!svg) return;
    const objectUrl = URL.createObjectURL(svg);
    const image = new Image();
    image.onload = () => {
      const exportHeight =
        chartLayout === "small-multiples"
          ? smallCharts.length * (smallCharts[0]?.height ?? 190)
          : chart.height;
      const canvas = document.createElement("canvas");
      canvas.width = chart.width * 2;
      canvas.height = exportHeight * 2;
      const context = canvas.getContext("2d");
      if (!context) {
        setError("PNG export is unavailable in this browser.");
        URL.revokeObjectURL(objectUrl);
        return;
      }
      context.scale(2, 2);
      context.drawImage(image, 0, 0, chart.width, exportHeight);
      canvas.toBlob((blob) => {
        URL.revokeObjectURL(objectUrl);
        if (blob) saveBlob(blob, "png");
        else setError("The chart could not be encoded as PNG.");
      }, "image/png");
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      setError("The chart could not be rendered as PNG.");
    };
    image.src = objectUrl;
  };

  const exportConfiguration = () => {
    if (!data) return;
    const configuration = {
      format: "lexicon-atlas-comparison-configuration",
      schema_version: 1,
      generated_at: new Date().toISOString(),
      words,
      selected_period: selected || null,
      scale,
      chart_layout: chartLayout,
      period_range: {
        start: periods[rangeStart]?.period ?? null,
        end: periods[rangeEnd]?.period ?? null,
      },
      smoothed_trend: activeSmoothing
        ? "three-period centered arithmetic mean, within supported contiguous periods"
        : null,
      stacked_total:
        chartLayout === "stacked-counts"
          ? "sum of raw occurrences across the selected words; phrase terms may overlap"
          : null,
      observed_periods: periods.map(({ period, tokens, books }) => ({
        period,
        eligible_tokens: tokens,
        sampled_books: books,
      })),
      metric:
        metric === "count"
          ? "raw case-folded occurrence count"
          : "raw case-folded occurrence count per 1,000,000 eligible tokens",
      displayed_unit:
        metric === "count"
          ? "occurrences per sampled period"
          : "occurrences per million eligible tokens",
      frequency_denominator: "all eligible tokens in the sampled period",
      semantic_overlap_measure:
        "Jaccard similarity of aligned model top-neighbor sets for the selected period",
      collocation_analysis: {
        method: "sentence-window PMI and normalized PMI",
        window_tokens: 4,
        top_contexts_per_word: 12,
        minimum_cooccurrence_sentences: 2,
        sample_space: "sentences",
      },
      corpus: {
        name: data.dataset.name ?? "PG-19",
        profile: data.dataset.profile,
        source: data.dataset.source ?? "google-deepmind/pg19",
        sample_rule: data.dataset.sample_rule ?? null,
        date_note: data.dataset.date_note ?? null,
        dataset_fingerprint: data.dataset.dataset_fingerprint ?? null,
      },
      citation: {
        title: "PG-19: a large dataset for long-term language modeling",
        source_url: "https://github.com/google-deepmind/pg19",
        retrieved_corpus_link: "https://www.gutenberg.org/",
      },
      share_url: typeof window === "undefined" ? null : window.location.href,
      interpretation:
        "Descriptive frequency in a deterministic sample of historical literary books; this does not measure semantic change or represent language-wide use.",
    };
    saveBlob(
      new Blob([JSON.stringify(configuration, null, 2)], {
        type: "application/json;charset=utf-8",
      }),
      "json",
      `${words.join("-vs-")}-pg19-comparison`,
    );
  };

  return (
    <main className="archive-page compare-lab" id="top">
      <header className="archive-top">
        <Link href="/" className="back-link">
          <ArrowLeft size={15} /> Return to the observatory
        </Link>
        <span>
          LEXICON ATLAS <i>·</i> WORD COMPARISON
        </span>
        <Link href="/research">
          Research record <ArrowRight size={13} />
        </Link>
      </header>
      <div className="archive-content">
        <p className="archive-eyebrow">CORPUS OBSERVATIONS · PG-19 STARTER</p>
        <h1>
          Words against the <em>record.</em>
        </h1>
        <p className="archive-deck">
          Compare observed textual frequency across the same sampled periods.
          Switch between raw occurrence counts and rates per million eligible
          tokens; this view does not imply semantic similarity or language-wide
          change.
        </p>
        <form className="compare-lab-form" onSubmit={submit}>
          <label>
            WORDS TO COMPARE
            <input
              aria-label="Words to compare"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="king, love, nature"
            />
            <small>
              Enter 2–5 distinct words or phrases, separated by commas.
            </small>
          </label>
          <button type="submit">
            Compare <ArrowRight size={15} />
          </button>
        </form>
        <div className="saved-comparison-actions">
          <button type="button" onClick={saveCurrentSet} disabled={!data}>
            Save this comparison
          </button>
          {savedSets.length > 0 && (
            <label>
              Saved sets
              <select
                aria-label="Load saved comparison"
                value={selectedSavedSet}
                onChange={(event) => loadSavedSet(event.target.value)}
              >
                <option value="">Choose a saved set…</option>
                {savedSets.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.words.join(" · ")}
                  </option>
                ))}
              </select>
            </label>
          )}
          {selectedSavedSet && (
            <button
              type="button"
              className="remove-saved-comparison"
              onClick={deleteSelectedSet}
            >
              Remove saved set
            </button>
          )}
        </div>
        {error && (
          <div className="archive-error" role="alert">
            {error}
          </div>
        )}
        {loading && (
          <div className="archive-empty" role="status">
            Loading corpus comparison…
          </div>
        )}
        {data && (
          <>
            <div className="compare-lab-tools">
              <span>
                {data.dataset.book_count} books ·{" "}
                {number.format(data.dataset.token_count)} tokens ·{" "}
                {periods.length} observed periods
              </span>
              <div>
                <button onClick={exportCsv}>
                  <Download size={14} /> Export CSV
                </button>
                <button onClick={exportConfiguration}>
                  <Download size={14} /> Export config
                </button>
                <button onClick={exportSvg}>
                  <Download size={14} /> Export SVG
                </button>
                <button onClick={exportPng}>
                  <Download size={14} /> Export PNG
                </button>
              </div>
            </div>
            <section
              className="compare-lab-chart"
              aria-labelledby="compare-heading"
            >
              <div className="compare-lab-heading">
                <div>
                  <p className="archive-eyebrow">
                    {chartLayout === "stacked-counts"
                      ? "STACKED · RAW OBSERVED OCCURRENCES"
                      : metric === "count"
                        ? "RAW OBSERVED OCCURRENCES"
                        : "TOKEN WEIGHTED · PER MILLION"}
                  </p>
                  <h2 id="compare-heading">{comparisonTitle}</h2>
                </div>
                <div className="compare-chart-controls">
                  <label className="compare-period-select">
                    DISPLAY UNITS
                    <select
                      aria-label="Frequency display units"
                      value={metric}
                      onChange={(event) => {
                        const next = event.target.value as Metric;
                        setMetric(next);
                        if (
                          next === "per_million" &&
                          chartLayout === "stacked-counts"
                        )
                          setChartLayout("overlay");
                      }}
                    >
                      <option value="per_million">Per million tokens</option>
                      <option value="count">Raw counts</option>
                    </select>
                  </label>
                  <label className="compare-period-select">
                    Y AXIS
                    <select
                      aria-label="Frequency chart scale"
                      value={scale}
                      onChange={(event) =>
                        setScale(event.target.value as Scale)
                      }
                    >
                      <option value="linear">Linear</option>
                      <option value="log">Logarithmic</option>
                    </select>
                  </label>
                  <label className="compare-period-select">
                    CHART LAYOUT
                    <select
                      aria-label="Frequency chart layout"
                      value={chartLayout}
                      onChange={(event) =>
                        setChartLayout(event.target.value as ChartLayout)
                      }
                    >
                      <option value="overlay">Overlay</option>
                      <option value="small-multiples">Small multiples</option>
                      <option
                        value="stacked-counts"
                        disabled={metric !== "count"}
                      >
                        Stacked raw counts
                      </option>
                    </select>
                  </label>
                  <label className="compare-trend-toggle">
                    <input
                      type="checkbox"
                      checked={showSmoothed}
                      disabled={chartLayout === "stacked-counts"}
                      onChange={(event) =>
                        setShowSmoothed(event.target.checked)
                      }
                    />{" "}
                    Smoothed trend
                  </label>
                  <label className="compare-trend-toggle">
                    <input
                      aria-label="Show corpus coverage overlay"
                      type="checkbox"
                      checked={showCoverage}
                      onChange={(event) =>
                        setShowCoverage(event.target.checked)
                      }
                    />{" "}
                    Corpus coverage
                  </label>
                  <div className="compare-lab-legend">
                    {words.map((word, index) => (
                      <span key={word}>
                        <i style={{ background: colors[index] }} />
                        {word}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
              <div className="compare-lab-svg-wrap">
                {chartLayout !== "small-multiples" && (
                  <svg
                    role="group"
                    aria-label={`${chartLayout === "stacked-counts" ? "Stacked raw occurrence count" : `Historical ${metric === "count" ? "raw count" : "frequency per million"}`} comparison for ${words.join(", ")} on a ${scale} scale`}
                    viewBox={`0 0 ${chart.width} ${chart.height}`}
                  >
                    {chart.ticks.map((tick, index) => (
                      <g key={index}>
                        <line
                          x1="56"
                          x2={chart.width - 24}
                          y1={chart.y(tick)}
                          y2={chart.y(tick)}
                          stroke="var(--line)"
                          strokeDasharray={index ? "4 6" : undefined}
                        />
                        <text x="46" y={chart.y(tick) + 4} textAnchor="end">
                          {metric === "count"
                            ? number.format(Math.round(tick))
                            : tick.toFixed(maxValue > 20 ? 0 : 1)}
                        </text>
                      </g>
                    ))}
                    {chartLayout === "stacked-counts"
                      ? chart.stacked.map((path, index) => (
                          <path
                            key={words[index]}
                            className="compare-stacked-area"
                            aria-label={`${words[index]} raw occurrences`}
                            d={path}
                            fill={colors[index]}
                            fillOpacity=".46"
                            stroke={colors[index]}
                            strokeWidth="1.5"
                          />
                        ))
                      : chart.lines.map((path, index) => (
                          <path
                            key={words[index]}
                            d={path}
                            fill="none"
                            stroke={colors[index]}
                            strokeWidth="3"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        ))}
                    {chartLayout !== "stacked-counts" &&
                      showSmoothed &&
                      chart.smoothLines.map((path, index) => (
                        <path
                          key={`${words[index]}-smoothed`}
                          className="compare-smoothed-trend"
                          d={path}
                          fill="none"
                          stroke={colors[index]}
                          strokeWidth="2"
                          strokeDasharray="6 5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          opacity=".72"
                        />
                      ))}
                    {chartLayout !== "stacked-counts" && (
                      <g
                        className="compare-confidence-interval"
                        aria-hidden="true"
                      >
                        {chart.intervals.map((interval, index) => (
                          <g key={`${index}-${interval.x}`}>
                            <line
                              x1={interval.x}
                              x2={interval.x}
                              y1={interval.high}
                              y2={interval.low}
                              stroke={interval.color}
                              strokeWidth="1.5"
                              opacity=".8"
                            />
                            <line
                              x1={interval.x - 4}
                              x2={interval.x + 4}
                              y1={interval.high}
                              y2={interval.high}
                              stroke={interval.color}
                              strokeWidth="1.5"
                            />
                            <line
                              x1={interval.x - 4}
                              x2={interval.x + 4}
                              y1={interval.low}
                              y2={interval.low}
                              stroke={interval.color}
                              strokeWidth="1.5"
                            />
                          </g>
                        ))}
                      </g>
                    )}
                    {periods.map((point, index) => (
                      <g
                        key={point.period}
                        className={`compare-period-point ${index < rangeStart || index > rangeEnd ? "outside-range" : ""}`}
                        tabIndex={0}
                        role="button"
                        aria-label={`Select ${point.period}`}
                        onClick={() => choosePeriod(point.period)}
                        onKeyDown={(event) =>
                          (event.key === "Enter" || event.key === " ") &&
                          choosePeriod(point.period)
                        }
                      >
                        <rect
                          x={chart.x(index) - 26}
                          y="12"
                          width="52"
                          height={chart.height - 20}
                          fill="transparent"
                        />
                        <text
                          x={chart.x(index)}
                          y={chart.height - 12}
                          textAnchor="middle"
                        >
                          {point.period}
                        </text>
                        {series.map((points, seriesIndex) => {
                          const value =
                            chartLayout === "stacked-counts"
                              ? chart.cumulative[seriesIndex][index]
                              : points[index]
                                ? frequencyValue(metric, points[index])
                                : null;
                          return value == null ? null : (
                            <circle
                              key={words[seriesIndex]}
                              cx={chart.x(index)}
                              cy={chart.y(value)}
                              r={selected === point.period ? 6 : 4}
                              fill={colors[seriesIndex]}
                              stroke="var(--paper2)"
                              strokeWidth="2"
                            />
                          );
                        })}
                      </g>
                    ))}
                  </svg>
                )}
                {chartLayout === "small-multiples" && (
                  <div
                    className="compare-small-multiples"
                    aria-label="Separate frequency charts sharing the selected units, scale, and historical periods"
                  >
                    {smallCharts.map((small) => (
                      <figure className="compare-small-chart" key={small.word}>
                        <figcaption>
                          <i style={{ background: small.color }} />
                          {small.word}{" "}
                          <span>
                            {metric === "count"
                              ? "raw occurrences"
                              : "occurrences per million tokens"}{" "}
                            · {scale} scale
                          </span>
                        </figcaption>
                        <svg
                          role="img"
                          aria-label={`${small.word} historical ${metric === "count" ? "raw count" : "frequency per million"} in small multiples`}
                          viewBox={`0 0 ${small.width} ${small.height}`}
                        >
                          {small.ticks.map((tick, index) => (
                            <g key={index}>
                              <line
                                x1="56"
                                x2={small.width - 24}
                                y1={small.y(tick)}
                                y2={small.y(tick)}
                                stroke="var(--line)"
                                strokeDasharray={index ? "4 6" : undefined}
                              />
                              <text
                                x="46"
                                y={small.y(tick) + 4}
                                textAnchor="end"
                              >
                                {metric === "count"
                                  ? number.format(Math.round(tick))
                                  : tick.toFixed(maxValue > 20 ? 0 : 1)}
                              </text>
                            </g>
                          ))}
                          <path
                            d={small.raw}
                            fill="none"
                            stroke={small.color}
                            strokeWidth="2.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                          {showSmoothed && (
                            <path
                              d={small.smooth}
                              fill="none"
                              stroke={small.color}
                              strokeWidth="1.5"
                              strokeDasharray="5 4"
                              opacity=".7"
                            />
                          )}
                          <g aria-hidden="true">
                            {small.intervals.map((interval, index) => (
                              <g key={index}>
                                <line
                                  x1={interval.x}
                                  x2={interval.x}
                                  y1={interval.high}
                                  y2={interval.low}
                                  stroke={small.color}
                                  opacity=".7"
                                />
                                <line
                                  x1={interval.x - 3}
                                  x2={interval.x + 3}
                                  y1={interval.high}
                                  y2={interval.high}
                                  stroke={small.color}
                                />
                                <line
                                  x1={interval.x - 3}
                                  x2={interval.x + 3}
                                  y1={interval.low}
                                  y2={interval.low}
                                  stroke={small.color}
                                />
                              </g>
                            ))}
                          </g>
                          {periods.map((point, index) => (
                            <g
                              key={point.period}
                              className={`compare-period-point ${index < rangeStart || index > rangeEnd ? "outside-range" : ""}`}
                              role="button"
                              tabIndex={0}
                              aria-label={`Select ${point.period}`}
                              onClick={() => choosePeriod(point.period)}
                              onKeyDown={(event) => {
                                if (
                                  event.key === "Enter" ||
                                  event.key === " "
                                ) {
                                  event.preventDefault();
                                  choosePeriod(point.period);
                                }
                              }}
                            >
                              <rect
                                x={small.x(index) - 28}
                                y="4"
                                width="56"
                                height={small.height - 8}
                                fill="transparent"
                              />
                              <text
                                x={small.x(index)}
                                y={small.height - 8}
                                textAnchor="middle"
                              >
                                {point.period}
                              </text>
                              {small.points[index] &&
                                frequencyValue(metric, small.points[index]) !=
                                  null && (
                                  <circle
                                    cx={small.x(index)}
                                    cy={small.y(
                                      frequencyValue(
                                        metric,
                                        small.points[index],
                                      )!,
                                    )}
                                    r={selected === point.period ? 5 : 3.5}
                                    fill={small.color}
                                    stroke="var(--paper2)"
                                    strokeWidth="2"
                                  />
                                )}
                            </g>
                          ))}
                        </svg>
                      </figure>
                    ))}
                  </div>
                )}
              </div>
              {showCoverage && (
                <figure
                  className="frequency-coverage"
                  aria-labelledby="frequency-coverage-title"
                  tabIndex={0}
                >
                  <figcaption id="frequency-coverage-title">
                    Corpus coverage by period{" "}
                    <span>
                      Eligible books · bar height is relative to the largest
                      observed period
                    </span>
                  </figcaption>
                  <svg
                    role="img"
                    aria-label="Sampled book and token coverage by historical period, aligned to the frequency chart"
                    viewBox="0 0 900 86"
                  >
                    {periods.map((point, index) => {
                      const x = chart.x(index);
                      const barHeight =
                        (point.books /
                          Math.max(1, ...periods.map((item) => item.books))) *
                        42;
                      return (
                        <g
                          key={point.period}
                          className={
                            index < rangeStart || index > rangeEnd
                              ? "outside-range"
                              : ""
                          }
                        >
                          <title>
                            {point.period}: {point.books} eligible books,{" "}
                            {number.format(point.tokens)} eligible tokens
                          </title>
                          <rect
                            className="frequency-coverage-bar"
                            x={x - 13}
                            y={48 - barHeight}
                            width="26"
                            height={barHeight}
                            rx="3"
                          />
                          <text x={x} y="65" textAnchor="middle">
                            {point.period}
                          </text>
                          <text
                            className="frequency-coverage-count"
                            x={x}
                            y={42 - barHeight}
                            textAnchor="middle"
                          >
                            {point.books}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                  <p>
                    Coverage is shown on its own scale. Bars count eligible
                    books; each period’s token total is available on focus or
                    hover.
                  </p>
                </figure>
              )}
              <div className="frequency-brush-controls">
                <div className="frequency-brush-inputs">
                  <label>
                    From period
                    <select
                      aria-label="Brush start period"
                      value={rangeStart}
                      onChange={(event) => {
                        const next = Number(event.target.value);
                        updateRange(next, Math.max(next, rangeEnd));
                      }}
                    >
                      {periods.map((item, index) => (
                        <option key={item.period} value={index}>
                          {item.period}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    To period
                    <select
                      aria-label="Brush end period"
                      value={rangeEnd}
                      onChange={(event) => {
                        const next = Number(event.target.value);
                        updateRange(Math.min(rangeStart, next), next);
                      }}
                    >
                      {periods.map((item, index) => (
                        <option key={item.period} value={index}>
                          {item.period}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    onClick={() => setPeriodRange(null)}
                    disabled={!periodRange}
                  >
                    Reset period range
                  </button>
                </div>
                <svg
                  className="frequency-period-brush"
                  viewBox="0 0 900 52"
                  aria-label="Drag across the period brush to select a historical range"
                  onPointerDown={(event) => {
                    const index = brushIndex(event);
                    event.currentTarget.setPointerCapture(event.pointerId);
                    setBrushAnchor(index);
                    updateRange(index, index);
                  }}
                  onPointerMove={(event) => {
                    if (brushAnchor !== null)
                      updateRange(brushAnchor, brushIndex(event));
                  }}
                  onPointerUp={(event) => {
                    if (brushAnchor !== null) {
                      updateRange(brushAnchor, brushIndex(event));
                      setBrushAnchor(null);
                    }
                  }}
                  onPointerCancel={() => setBrushAnchor(null)}
                >
                  <title>Historical period range selector</title>
                  <line
                    x1="56"
                    x2="876"
                    y1="20"
                    y2="20"
                    className="brush-track"
                  />
                  <rect
                    x={chart.x(rangeStart)}
                    y="12"
                    width={Math.max(
                      14,
                      chart.x(rangeEnd) - chart.x(rangeStart),
                    )}
                    height="16"
                    rx="7"
                    className="brush-selection"
                  />
                  {periods.map((item, index) => (
                    <g key={item.period} className="brush-period-mark">
                      <circle cx={chart.x(index)} cy="20" r="4" />
                      <text x={chart.x(index)} y="46" textAnchor="middle">
                        {item.period}
                      </text>
                    </g>
                  ))}
                </svg>
                <p className="frequency-brush-support" aria-live="polite">
                  Selected range: {periods[rangeStart]?.period}–
                  {periods[rangeEnd]?.period} ·{" "}
                  {number.format(
                    periods
                      .slice(rangeStart, rangeEnd + 1)
                      .reduce((sum, item) => sum + item.tokens, 0),
                  )}{" "}
                  eligible tokens ·{" "}
                  {periods
                    .slice(rangeStart, rangeEnd + 1)
                    .reduce((sum, item) => sum + item.books, 0)}{" "}
                  book-period observations. Drag the brush or choose endpoint
                  periods; gaps remain unobserved.
                </p>
              </div>
              <p className="compare-chart-note">
                {chartLayout === "stacked-counts"
                  ? "Stacked areas sum raw occurrence counts for the selected terms. Phrase and word queries can overlap, so the total can count the same text more than once. Aggregate bootstrap whiskers are withheld because the current artifacts do not provide joint resamples for this sum."
                  : "Solid lines show observed period values; dashed lines show a centered three-period mean over supported adjacent periods."}{" "}
                Choose overlay, small multiples, or raw-count stacking, with a
                shared y scale, or switch between linear and log1p display
                scales. Select a period to inspect counts, book prevalence, and
                source passages. Whiskers show document-bootstrap 95% intervals
                only where at least five sampled books support resampling;
                unsupported periods are left blank.
              </p>
            </section>
            <FrequencyRidgelines
              words={words}
              fromPeriod={periods[rangeStart]?.period ?? ""}
              toPeriod={periods[rangeEnd]?.period ?? ""}
            />
            <SemanticOverlapMatrix
              words={words}
              period={selected}
              onPeriodChange={choosePeriod}
            />
            <CollocationComparison
              words={words}
              period={selected}
              datasetFingerprint={data.dataset.dataset_fingerprint ?? ""}
            />
            <section className="compare-lab-table frequency-support-table">
              <div className="compare-lab-heading">
                <div>
                  <p className="archive-eyebrow">PERIOD SUPPORT</p>
                  <h2>
                    Counts behind the <em>lines.</em>
                  </h2>
                </div>
                <label className="compare-period-select">
                  Inspect period
                  <select
                    value={selected}
                    onChange={(event) => choosePeriod(event.target.value)}
                  >
                    {periods.map((period) => (
                      <option key={period.period}>{period.period}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="compare-table-scroll" tabIndex={0} role="region" aria-label="Scrollable frequency support table">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Word</th>
                      <th scope="col">Occurrences</th>
                      <th scope="col">Tokens in period</th>
                      <th scope="col">Token weighted /M</th>
                      <th scope="col">Books containing</th>
                      <th scope="col">Book balanced /M</th>
                      <th scope="col">Bootstrap interval</th>
                    </tr>
                  </thead>
                  <tbody>
                    {words.map((word, index) => {
                      const point = series[index].find(
                        (item) => item.period === selected,
                      );
                      return (
                        <tr key={word}>
                          <th scope="row">
                            <i style={{ background: colors[index] }} />
                            {word}
                          </th>
                          <td>{point ? number.format(point.count) : "—"}</td>
                          <td>{point ? number.format(point.tokens) : "—"}</td>
                          <td>{point?.per_million?.toFixed(2) ?? "—"}</td>
                          <td>
                            {point
                              ? `${point.books_containing} / ${periods.find((item) => item.period === selected)?.books ?? "—"}`
                              : "—"}
                          </td>
                          <td>
                            {point?.book_balanced_per_million?.toFixed(2) ??
                              "—"}
                          </td>
                          <td title={point?.uncertainty_status}>
                            {point?.bootstrap_95_low != null &&
                            point.bootstrap_95_high != null
                              ? `${point.bootstrap_95_low.toFixed(2)}–${point.bootstrap_95_high.toFixed(2)}`
                              : "Withheld"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <p className="compare-chart-note">
                Document-bootstrap intervals are shown only where five sampled
                books support resampling. They do not account for corpus
                selection, author mix, or date uncertainty.
              </p>
            </section>
            <section className="compare-lab-evidence">
              <div className="compare-lab-heading">
                <div>
                  <p className="archive-eyebrow">SOURCE TEXT · {selected}</p>
                  <h2>
                    Passages from the <em>sample.</em>
                  </h2>
                </div>
                <Link href={`/concordance?q=${encodeURIComponent(words[0])}`}>
                  Open concordance <ArrowRight size={13} />
                </Link>
              </div>
              <div className="compare-evidence-grid">
                {words.map((word, index) => (
                  <article key={word}>
                    <h3>
                      <i style={{ background: colors[index] }} />
                      {word}
                    </h3>
                    {(evidence[word] ?? []).map((passage) => (
                      <div
                        className="compare-evidence-item"
                        key={`${passage.book_id}-${passage.year}`}
                      >
                        <p>{passage.text}</p>
                        <span>
                          {passage.year} · {passage.title}
                        </span>
                        <a
                          href={`https://www.gutenberg.org/ebooks/${passage.book_id}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Source book <ExternalLink size={11} />
                        </a>
                      </div>
                    ))}
                    {!evidence[word]?.length && (
                      <p className="compare-no-evidence">
                        No passage excerpt is available in this selected period
                        for this word.
                      </p>
                    )}
                  </article>
                ))}
              </div>
            </section>
            <p className="archive-caution">
              These measurements describe the local PG-19 starter sample. A
              sampled zero does not establish historical absence. Frequency
              differences do not establish differences in meaning.
            </p>
          </>
        )}
      </div>
    </main>
  );
}
