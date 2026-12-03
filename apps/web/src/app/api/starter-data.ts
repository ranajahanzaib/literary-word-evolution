import { readFile, stat } from "node:fs/promises";
import { corpusDataPath } from "./data-path";

export type CatalogAuthor = {
  id: string;
  name: string;
  role: string;
  catalog_role: string;
};
export type StarterBook = {
  id: string;
  title: string;
  year: number;
  split: string;
  source_url: string;
  sha256: string;
  tokens: number;
  gutenberg_title?: string;
  gutenberg_issued?: string;
  authors?: CatalogAuthor[];
  languages?: string[];
  subjects?: string[];
  library_of_congress_classes?: string[];
  bookshelves?: string[];
  mattr_1000?: number | null;
};
export type StarterData = {
  dataset: {
    name: string;
    profile: string;
    source: string;
    metadata_sha256: string;
    bibliographic_metadata_sha256?: string;
    bibliographic_metadata_source?: string;
    dataset_fingerprint: string;
    generated_at: string;
    sample_rule: string;
    date_note: string;
    book_count: number;
    token_count: number;
    frequency_period_width_years?: number;
    requested_year_range?: { from: number | null; to: number | null };
    observed_date_range?: { from: number; to: number };
    books: StarterBook[];
  };
  periods: { period: string; tokens: number; books: number }[];
  analyses: Record<
    string,
    {
      counts?: Record<string, { count: number; books_containing: number }>;
      passages?: unknown[];
    }
  >;
  document_counts: Record<string, number[]>;
};

let cached: StarterData | undefined;
let cachedMtime = -1;

export async function loadStarter(): Promise<StarterData> {
  const path = corpusDataPath("processed", "starter.json");
  const file = await stat(path);
  if (!cached || file.mtimeMs !== cachedMtime) {
    cached = JSON.parse(await readFile(path, "utf8")) as StarterData;
    cachedMtime = file.mtimeMs;
  }
  return cached;
}
