import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

type Corpus = {
  dataset: {
    books: {
      tokens: number; year: number;
      authors: { id: string; name: string; role: string }[];
    }[];
  };
  document_counts: Record<string, number[]>;
};

test("compare author rates and inspect stratified collocation evidence", async ({ page, request }) => {
  const root = process.env.LEXICON_DATA_DIR;
  if (!root) throw new Error("Corpus directory is required for this test.");
  const data = JSON.parse(await readFile(join(root, "processed", "starter.json"), "utf8")) as Corpus;
  const authors = ["Chaucer, Geoffrey", "Malory, Thomas"].map((name) => {
    const author = data.dataset.books.flatMap((book) => book.authors)
      .find((entry) => entry.role === "author" && entry.name.startsWith(name));
    if (!author) throw new Error(`Missing sampled author: ${name}`);
    return author;
  });
  const params = new URLSearchParams({ word: "love" });
  authors.forEach((author) => params.append("author", author.id));
  const response = await request.get(`/api/author-comparison?${params}`);
  expect(response.ok()).toBeTruthy();
  const result = await response.json();
  expect(result.authors).toHaveLength(2);
  for (const row of result.authors) {
    const indexes = data.dataset.books.flatMap((book, index) =>
      book.authors.some((author) => author.id === row.id && author.role === "author") ? [index] : []);
    const tokens = indexes.reduce((sum, index) => sum + data.dataset.books[index].tokens, 0);
    const count = indexes.reduce((sum, index) => sum + data.document_counts.love[index], 0);
    expect(row.tokens).toBe(tokens);
    expect(row.count).toBe(count);
    expect(row.per_million).toBeCloseTo(count * 1_000_000 / tokens);
    expect(row.collocations.length).toBeGreaterThan(0);
    for (const item of row.collocations) {
      expect(item.cooccurrence_sentences).toBeGreaterThanOrEqual(2);
      expect(Number.isFinite(item.normalized_pmi)).toBeTruthy();
      expect(Number.isFinite(item.relative_log2_rate)).toBeTruthy();
      expect(item.evidence.length).toBeGreaterThan(0);
      expect(item.evidence[0].source_url).toContain("gutenberg.org/ebooks/");
    }
  }

  const filtered = new URLSearchParams(params);
  filtered.set("period", "1400s");
  const periodResponse = await request.get(`/api/author-comparison?${filtered}`);
  expect(periodResponse.ok()).toBeTruthy();
  const periodResult = await periodResponse.json();
  for (const row of periodResult.authors) {
    const indexes = data.dataset.books.flatMap((book, index) =>
      book.year >= 1400 && book.year < 1500 &&
      book.authors.some((author) => author.id === row.id && author.role === "author") ? [index] : []);
    expect(row.tokens).toBe(indexes.reduce((sum, index) => sum + data.dataset.books[index].tokens, 0));
    expect(row.count).toBe(indexes.reduce((sum, index) => sum + data.document_counts.love[index], 0));
  }

  await page.goto(`/authors?compare=${authors.map((author) => author.id).join(",")}`);
  await expect(page.getByRole("heading", { name: "Word frequencies and collocations" })).toBeVisible();
  await page.getByRole("button", { name: "Analyze word" }).click();
  const analysis = page.getByRole("region", { name: "Author word analysis" });
  await expect(analysis.getByText("“love” per million tokens")).toHaveCount(2);
  await analysis.getByText("Source evidence").first().click();
  await expect(analysis.locator("blockquote a").first()).toBeVisible();
  await expect(page).toHaveURL(/term=love/);
  await page.reload();
  await expect(analysis.getByText("“love” per million tokens")).toHaveCount(2);
  await analysis.getByRole("textbox", { name: "Target word" }).fill("notanindexedwordxyz");
  await analysis.getByRole("button", { name: "Analyze word" }).click();
  await expect(analysis.getByRole("alert")).toContainText("not indexed");
});

test("validate author comparison parameters and support individual profiles", async ({ page, request }) => {
  const authorsResponse = await request.get("/api/authors");
  const { authors } = await authorsResponse.json();
  const id = authors[0].id as string;
  for (const query of [
    "word=love", `word=love&author=${id}&author=${id}`,
    `word=two%20words&author=${id}`, `word=love&author=${id}&window=0`,
    `word=love&author=${id}&limit=51`, `word=love&author=${id}&period=unknown`,
  ]) {
    expect((await request.get(`/api/author-comparison?${query}`)).status()).toBe(400);
  }
  expect((await request.get("/api/author-comparison?word=love&author=author-0000000000000000")).status()).toBe(404);
  await page.goto(`/authors/${id}`);
  await expect(page.getByRole("heading", { name: "Word frequencies and collocations" })).toBeVisible();
  await page.getByRole("button", { name: "Analyze word" }).click();
  await expect(page.getByText("“love” per million tokens")).toBeVisible();
});
