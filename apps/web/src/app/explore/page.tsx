import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChartNoAxesCombined,
  Compass,
  GitCompareArrows,
  LibraryBig,
  Search,
} from "lucide-react";
import Link from "next/link";
import { loadStarter } from "../api/starter-data";

export const instant = false;

type SearchParameters = { word?: string | string[]; period?: string | string[] };
const first = (value?: string | string[]) =>
  Array.isArray(value) ? value[0] : value;
const suggestions = ["nature", "love", "king", "science", "liberty", "machine"];
const number = new Intl.NumberFormat("en-US");

function exploreUrl(word: string, period = "") {
  const params = new URLSearchParams({ word });
  if (period) params.set("period", period);
  return `/explore?${params}`;
}

export default async function ExplorePage({
  searchParams,
}: {
  searchParams: Promise<SearchParameters>;
}) {
  const params = await searchParams;
  const requestedPeriod = first(params.period) ?? "";
  let starter: Awaited<ReturnType<typeof loadStarter>> | undefined;
  try {
    starter = await loadStarter();
  } catch {
    // The navigation remains useful when the corpus has not been built.
  }

  const periods = starter?.periods ?? [];
  const defaultWord = starter && !Object.hasOwn(starter.analyses, "nature")
    ? suggestions.find((item) => Object.hasOwn(starter.analyses, item)) ?? "nature"
    : "nature";
  const word = (first(params.word) ?? defaultWord).trim().toLocaleLowerCase();
  const period = periods.some((item) => item.period === requestedPeriod)
    ? requestedPeriod
    : "";
  const analysis = starter && Object.hasOwn(starter.analyses, word)
    ? starter.analyses[word]
    : undefined;
  const available = starter
    ? suggestions.filter((item) => Object.hasOwn(starter.analyses, item))
    : [];
  const points = analysis
    ? periods.map((item) => {
        const count = analysis.counts?.[item.period];
        return {
          ...item,
          count: count?.count ?? 0,
          booksContaining: count?.books_containing ?? 0,
          rate: item.tokens ? ((count?.count ?? 0) / item.tokens) * 1_000_000 : null,
        };
      })
    : [];
  const selected = period ? points.filter((item) => item.period === period) : points;
  const total = selected.reduce((sum, item) => sum + item.count, 0);
  const tokens = selected.reduce((sum, item) => sum + item.tokens, 0);
  const maxRate = Math.max(0, ...points.map((item) => item.rate ?? 0));
  const wordParams = new URLSearchParams({ word });
  if (period) wordParams.set("period", period);
  const concordanceParams = new URLSearchParams({ q: word });
  if (period) concordanceParams.set("period", period);
  const compareParams = new URLSearchParams(wordParams);
  const paths = [
    {
      title: "Word observatory",
      description: "Inspect frequency, period support, and source evidence for the selected word.",
      href: analysis ? `/word/${encodeURIComponent(word)}${period ? `?period=${encodeURIComponent(period)}` : ""}` : "/word/love",
      icon: ChartNoAxesCombined,
    },
    {
      title: "Concordance explorer",
      description: "Read matching passages in their original book context.",
      href: analysis ? `/concordance?${concordanceParams}` : "/concordance",
      icon: BookOpen,
    },
    {
      title: "Compare words",
      description: "Compare the selected word with another across the sampled periods.",
      href: analysis ? `/compare?${compareParams}` : "/compare",
      icon: GitCompareArrows,
    },
    {
      title: "Corpus observatory",
      description: "Review the books, coverage, and limitations behind the measurements.",
      href: "/corpus",
      icon: LibraryBig,
    },
  ];

  return (
    <main className="archive-page explore-page" id="top">
      <header className="archive-top">
        <Link href="/" className="back-link"><ArrowLeft size={15} /> Return to the observatory</Link>
        <span>LEXICON ATLAS <i>·</i> EXPLORE</span>
        <Link href="/methodology">Methodology <ArrowRight size={13} /></Link>
      </header>
      <div className="archive-content explore-content">
        <p className="archive-eyebrow">GUIDED RESEARCH · PG-19</p>
        <h1>Explore the <em>historical record.</em></h1>
        <p className="archive-deck">
          Start with a word, inspect its observed frequency, and follow the evidence
          into the corpus.
        </p>

        <section className="explore-selection" aria-labelledby="explore-selection-title">
          <div className="explore-section-heading">
            <Compass size={19} aria-hidden="true" />
            <div>
              <p className="archive-eyebrow">01 / SELECT A SUBJECT</p>
              <h2 id="explore-selection-title">Choose a word and period</h2>
            </div>
          </div>
          <form className="explore-form" action="/explore" method="get">
            <label>
              Word or phrase
              <input name="word" defaultValue={word} maxLength={80} required />
            </label>
            <label>
              Historical period
              <select name="period" defaultValue={period}>
                <option value="">All sampled periods</option>
                {periods.map((item) => <option key={item.period} value={item.period}>{item.period}</option>)}
              </select>
            </label>
            <button type="submit"><Search size={16} /> Explore</button>
          </form>
          {available.length > 0 && (
            <div className="explore-suggestions" aria-label="Suggested words">
              <span>Try a word</span>
              {available.map((item) => (
                <Link key={item} href={exploreUrl(item, period)} aria-current={word === item ? "true" : undefined}>
                  {item}
                </Link>
              ))}
            </div>
          )}
          {requestedPeriod && !period && starter && (
            <p role="status">That period is unavailable. Showing all sampled periods.</p>
          )}
          {!starter && <p role="status">The corpus profile is unavailable. Build the starter profile to explore observed counts.</p>}
          {starter && !analysis && (
            <p role="status">No indexed observations for “{word}” in this sample. Try a suggested word.</p>
          )}
        </section>

        {analysis && (
          <section className="explore-record" aria-labelledby="explore-record-title">
            <div className="explore-record-head">
              <div>
                <p className="archive-eyebrow">02 / OBSERVED FREQUENCY</p>
                <h2 id="explore-record-title"><em>{word}</em> in the record</h2>
              </div>
              <div className="explore-metrics">
                <span><strong>{number.format(total)}</strong> occurrences</span>
                <span><strong>{tokens ? ((total / tokens) * 1_000_000).toFixed(2) : "—"}</strong> per million tokens</span>
              </div>
            </div>
            <ul className="explore-periods" aria-label="Frequency by sampled period">
              {points.map((item) => (
                <li key={item.period}>
                  <Link href={exploreUrl(word, item.period)} aria-current={period === item.period ? "true" : undefined}>
                    <span>{item.period}</span>
                    <span className="explore-bar-track" aria-hidden="true">
                      <span style={{ width: `${maxRate ? ((item.rate ?? 0) / maxRate) * 100 : 0}%` }} />
                    </span>
                    <span>{item.rate?.toFixed(2) ?? "—"} / million</span>
                    <small>{item.booksContaining}/{item.books} books</small>
                  </Link>
                </li>
              ))}
            </ul>
            <p className="explore-note">
              Rates use eligible tokens in each sampled period. Book support shows
              how many sampled books contain the term. These observations describe
              the sample and may not represent historical usage as a whole.
            </p>
          </section>
        )}

        <section className="explore-paths" aria-labelledby="explore-paths-title">
          <p className="archive-eyebrow">03 / CONTINUE THE INVESTIGATION</p>
          <h2 id="explore-paths-title">Choose a research view</h2>
          <div className="explore-path-list">
            {paths.map(({ title, description, href, icon: Icon }) => (
              <Link href={href} key={title}>
                <Icon size={20} aria-hidden="true" />
                <span><strong>{title}</strong><small>{description}</small></span>
                <ArrowRight size={17} aria-hidden="true" />
              </Link>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}
