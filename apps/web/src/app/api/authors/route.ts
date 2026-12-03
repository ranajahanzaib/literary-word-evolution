import { NextResponse } from "next/server";
import { authorSummaries } from "../author-analysis";
import { loadStarter } from "../starter-data";

export async function GET() {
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
    const authors = authorSummaries(data);
    return NextResponse.json({
      authors,
      total: authors.length,
      provenance: {
        catalog_source: data.dataset.bibliographic_metadata_source,
        catalog_sha256: data.dataset.bibliographic_metadata_sha256,
        dataset_fingerprint: data.dataset.dataset_fingerprint,
        sample_rule: data.dataset.sample_rule,
        interpretation:
          "These profiles describe cataloged author entries represented in this PG-19 sample. Co-authored books contribute their full observed volume to each listed author; counts are not lifetime output.",
        lexical_diversity:
          "Mean of per-book MATTR using 1,000-token windows advanced by 100 tokens. Shorter books use their full token sequence.",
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
