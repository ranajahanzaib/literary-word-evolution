import { describe, expect, it, vi } from "vitest";
import { createAtlasClient } from "./index";

describe("typed API client", () => {
  it("encodes path and query parameters and returns the response", async () => {
    const fetcher = vi.fn(async (request: Request) => {
      const url = new URL(request.url);
      expect(url.pathname).toBe("/api/v1/words/king/collocations");
      expect(url.searchParams.get("sort")).toBe("frequency");
      expect(url.searchParams.get("window")).toBe("4");
      return Response.json({ word: "king", periods: [] });
    });
    const client = createAtlasClient("https://example.org", fetcher);
    const result = await client.GET("/api/v1/words/{word}/collocations", {
      params: { path: { word: "king" }, query: { sort: "frequency", window: 4 } },
    });
    expect(result.data?.word).toBe("king");
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("returns structured error responses", async () => {
    const client = createAtlasClient("https://example.org", async () =>
      Response.json({ error: "missing" }, { status: 404 }));
    const result = await client.GET("/api/v1/words/{word}/collocations", {
      params: { path: { word: "missing" } },
    });
    expect(result.response.status).toBe(404);
    expect(result.error).toEqual({ error: "missing" });
  });
});
