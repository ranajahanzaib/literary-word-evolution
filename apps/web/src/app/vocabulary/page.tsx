import VocabularyExplorer from "./VocabularyExplorer";

export const instant = false;

type SearchParameters = Partial<
  Record<keyof Filters | "view", string | string[]>
>;
type Filters = {
  from: string;
  to: string;
  min_frequency: number;
  min_prevalence: number;
  min_periods: number;
  min_length: number;
  include_stopwords: boolean;
  author: string;
};
type View =
  | "increasing"
  | "decreasing"
  | "frequent"
  | "rare"
  | "newly-observed"
  | "period-distinctive"
  | "contextual-displacement" | "stable-contexts" | "author-distinctive" | "spelling-variants";
const views = new Set<View>([
  "increasing",
  "decreasing",
  "frequent",
  "rare",
  "newly-observed",
  "period-distinctive", "contextual-displacement", "stable-contexts", "author-distinctive", "spelling-variants",
]);
const first = (value?: string | string[]) =>
  Array.isArray(value) ? value[0] : value;
const integer = (
  value: string | undefined,
  fallback: number,
  maximum: number,
) =>
  value && /^\d+$/.test(value)
    ? Math.max(1, Math.min(maximum, Number(value)))
    : fallback;

export default async function VocabularyPage({
  searchParams,
}: {
  searchParams: Promise<SearchParameters>;
}) {
  const params = await searchParams;
  const rawView = first(params.view) as View | undefined;
  const view = rawView && views.has(rawView) ? rawView : "increasing";
  const filters: Filters = {
    from: first(params.from) ?? "",
    to: first(params.to) ?? "",
    min_frequency: integer(first(params.min_frequency), 5, 1_000_000_000),
    min_prevalence: integer(first(params.min_prevalence), 1, 500),
    min_periods: integer(first(params.min_periods), 1, 100),
    min_length: integer(first(params.min_length), 3, 80),
    include_stopwords: first(params.include_stopwords) === "true",
    author: first(params.author) ?? "",
  };
  return (
    <VocabularyExplorer
      initialView={view}
      initialFilters={filters}
    />
  );
}
