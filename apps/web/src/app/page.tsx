import HomeExplorer from "./HomeExplorer";

export const instant = false;

type SearchParameters = {
  word?: string | string[];
  compare?: string | string[];
  period?: string | string[];
};
const first = (value?: string | string[]) =>
  Array.isArray(value) ? value[0] : value;

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<SearchParameters>;
}) {
  const params = await searchParams;
  return (
    <HomeExplorer
      initialWord={first(params.word)}
      initialCompare={first(params.compare)}
      initialPeriod={first(params.period)}
    />
  );
}
