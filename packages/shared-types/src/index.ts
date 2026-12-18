export type { components, paths, operations } from "./generated";

export type BookCoverData = { id: string; title: string; year: number };
export type SourceEvidence = {
  passage_id: string;
  book_id: string;
  title: string;
  year: number;
  text: string;
};
