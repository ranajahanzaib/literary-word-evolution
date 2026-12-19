export const modes = ["trajectories", "neighborhoods", "radial", "chord", "projection", "contexts"] as const;
export type AtlasMode = typeof modes[number];

export function updateAtlasUrl(values: Record<string, string | null>, replace = false) {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(values)) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  window.history[replace ? "replaceState" : "pushState"](null, "", url);
}

export function readAtlasUrl() {
  const params = new URLSearchParams(window.location.search);
  const requestedMode = params.get("mode") as AtlasMode;
  return {
    word: params.get("word")?.trim().toLowerCase() || undefined,
    period: params.get("period") || "",
    inspect: params.get("inspect") || "",
    from: params.get("from") || "",
    to: params.get("to") || "",
    mode: modes.includes(requestedMode) ? requestedMode : "trajectories" as AtlasMode,
    method: params.get("projection") === "umap" ? "umap" as const : "pca" as const,
    compare: [...new Set((params.get("compare") || "").split(",").map((word) => word.trim().toLowerCase()).filter(Boolean))].slice(0, 4),
  };
}
