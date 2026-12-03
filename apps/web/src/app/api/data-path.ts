import { resolve } from "node:path";

/** Resolve corpus files from the runtime data mount without tracing raw texts into the web bundle. */
export function corpusDataPath(...segments: string[]): string {
  const root = process.env.LEXICON_DATA_DIR;
  if (!root)
    throw new Error("Set LEXICON_DATA_DIR to the corpus artifact directory.");
  return resolve(root, ...segments);
}
