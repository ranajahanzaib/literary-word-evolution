import WordObservatory from "./WordObservatory";

export const instant = false;

export default async function WordPage({
  params, searchParams,
}: {
  params: Promise<{ word: string }>;
  searchParams: Promise<{ period?: string | string[]; tab?: string | string[] }>;
}) {
  const [{ word }, query] = await Promise.all([params, searchParams]);
  const first = (value?: string | string[]) => Array.isArray(value) ? value[0] : value;
  return <WordObservatory key={word} word={word.toLocaleLowerCase()}
    initialPeriod={first(query.period) ?? ""} initialTab={first(query.tab) ?? "overview"} />;
}
