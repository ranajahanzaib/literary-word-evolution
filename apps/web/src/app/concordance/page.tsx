import ConcordanceExplorer from "./ConcordanceExplorer";

export const instant = false;

type SearchParameters = { q?: string | string[]; period?: string | string[] };

export default async function ConcordancePage({
  searchParams,
}: {
  searchParams: Promise<SearchParameters>;
}) {
  const params = await searchParams;
  const query = Array.isArray(params.q) ? params.q[0] : params.q;
  const period = Array.isArray(params.period)
    ? params.period[0]
    : params.period;
  return (
    <ConcordanceExplorer
      initialQuery={query?.trim() || "love"}
      initialPeriod={period ?? ""}
    />
  );
}
