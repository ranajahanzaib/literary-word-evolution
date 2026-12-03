import CompareLab from "./CompareLab";

export const instant = false;

type SearchParameters = {
  word?: string | string[];
  compare?: string | string[];
  period?: string | string[];
};
const values = (value?: string | string[]) =>
  value ? (Array.isArray(value) ? value : [value]) : [];

export default async function ComparePage({
  searchParams,
}: {
  searchParams: Promise<SearchParameters>;
}) {
  const params = await searchParams;
  const words = [
    ...new Set(
      [...values(params.word), ...values(params.compare)]
        .map((word) => word.trim().toLocaleLowerCase())
        .filter(Boolean),
    ),
  ];
  const initialWords =
    words.length >= 2
      ? words
      : words.length === 1
        ? [words[0], words[0] === "nature" ? "love" : "nature"]
        : ["love", "nature"];
  const period = values(params.period)[0] ?? "";
  return (
    <CompareLab
      key={`${initialWords.join("|")}|${period}`}
      initialWords={initialWords}
      initialPeriod={period}
    />
  );
}
