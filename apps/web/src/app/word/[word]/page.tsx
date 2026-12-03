import { redirect } from "next/navigation";

export const instant = false;

export default async function WordPage({
  params,
}: {
  params: Promise<{ word: string }>;
}) {
  const { word } = await params;
  redirect(`/?word=${encodeURIComponent(word)}`);
}
