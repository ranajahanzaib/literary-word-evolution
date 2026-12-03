import { NextResponse } from "next/server";
import { authorDetail } from "../../author-analysis";
import { loadStarter } from "../../starter-data";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!/^author-[a-f0-9]{16}$/.test(id))
    return NextResponse.json(
      { error: "Invalid author identifier." },
      { status: 400 },
    );
  try {
    const data = await loadStarter();
    if (!data.dataset.bibliographic_metadata_sha256) {
      return NextResponse.json(
        {
          error:
            "Project Gutenberg bibliographic metadata has not been added to this corpus profile.",
        },
        { status: 503 },
      );
    }
    const result = authorDetail(data, id);
    if (!result)
      return NextResponse.json(
        { error: "Author is not represented in this corpus profile." },
        { status: 404 },
      );
    return NextResponse.json({
      ...result,
      provenance: {
        catalog_source: data.dataset.bibliographic_metadata_source,
        catalog_sha256: data.dataset.bibliographic_metadata_sha256,
        dataset_fingerprint: data.dataset.dataset_fingerprint,
        sample_rule: data.dataset.sample_rule,
      },
    });
  } catch {
    return NextResponse.json(
      {
        error:
          "Corpus artifacts are unavailable. Build the PG-19 starter profile first.",
      },
      { status: 503 },
    );
  }
}
