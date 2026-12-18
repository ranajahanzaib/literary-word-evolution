import createClient from "openapi-fetch";
import type { paths } from "@lexicon/shared-types";

export function createAtlasClient(baseUrl: string, fetcher?: typeof fetch) {
  return createClient<paths>({ baseUrl, ...(fetcher ? { fetch: fetcher } : {}) });
}
