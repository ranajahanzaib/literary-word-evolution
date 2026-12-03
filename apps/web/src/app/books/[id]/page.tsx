import BookReader from "./reader";

export const instant = false;

export default async function BookDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <BookReader id={id} />;
}
