import { expect, test } from "@playwright/test";

test("historical chord links semantic overlap and source-backed collocations", async ({ page, request }) => {
  const response = await request.get("/api/semantic-chord?word=time&period=1900-1999&topK=10");
  expect(response.ok()).toBeTruthy();
  const data = await response.json();
  expect(data.nodes).toHaveLength(11);
  expect(data.history.length).toBeGreaterThan(1);
  expect(data.edges.length).toBeGreaterThan(0);
  expect(data.collocation_edges.length).toBeGreaterThan(0);
  for (const edge of data.edges) {
    expect(edge.shared_words.length).toBe(edge.shared_neighbors);
    expect(edge.weight).toBeGreaterThan(0);
  }
  for (const edge of data.collocation_edges) {
    expect(edge.cooccurrence_sentences).toBeGreaterThanOrEqual(2);
    expect(edge.evidence.length).toBeGreaterThan(0);
    expect(edge.evidence[0].source_url).toContain("gutenberg.org/ebooks/");
  }
  expect(data.history.some((item: { groups: string[][] }) => item.groups.length > 0)).toBeTruthy();
  const earlierResponse = await request.get("/api/semantic-chord?word=time&period=1800-1899&topK=10");
  expect(earlierResponse.ok()).toBeTruthy();
  expect((await earlierResponse.json()).nodes).toEqual(data.nodes);
  for (let index = 1; index < data.history.length; index++) {
    const previous = data.history[index - 1];
    for (const edge of data.history[index].edges) {
      const prior = previous.edges.find((item: { source: string; target: string }) =>
        item.source === edge.source && item.target === edge.target);
      if (edge.status === "persistent") expect(prior?.cooccurrence_sentences).toBeGreaterThanOrEqual(2);
      if (edge.status === "emerging") expect(prior).toBeUndefined();
    }
  }
  for (const query of ["word=time&period=unknown", "word=time&topK=100"]) {
    expect((await request.get(`/api/semantic-chord?${query}`)).status()).toBe(400);
  }

  await page.goto("/semantic-atlas");
  await page.getByRole("textbox", { name: "Search aligned semantic vocabulary" }).fill("time");
  await page.getByRole("button", { name: "Search semantic word" }).click();
  await expect(page.locator(".semantic-word-head h2")).toHaveText("time");
  await page.getByRole("button", { name: "Historical chord", exact: true }).click();
  const chord = page.getByRole("region", { name: "Historical semantic chord" });
  await expect(chord.getByText("Historical contextual groups")).toBeVisible();
  await chord.getByLabel("Relationship type").selectOption("collocation");
  await chord.getByLabel("Association history").selectOption("persistent");
  await chord.getByLabel("Association history").selectOption("all");
  await chord.getByText(/Relationship data table/).click();
  await chord.getByRole("button", { name: "Inspect", exact: true }).first().click();
  await expect(chord.getByRole("complementary", { name: "Relationship evidence inspector" })).toBeVisible();
  await expect(chord.locator(".chord-inspector blockquote a").first()).toBeVisible();
  await chord.getByLabel("Chord period").selectOption("1800-1899");
  await expect(chord.getByLabel("Chord period")).toHaveValue("1800-1899");
  await expect(chord.getByText("Historical contextual groups")).toBeVisible();
});
