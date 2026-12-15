import { expect, test } from "@playwright/test";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

test("corpus composition reports sample coverage and training support", async ({ page, request }) => {
  const root = process.env.LEXICON_DATA_DIR;
  if (!root) throw new Error("Corpus directory is required.");
  const starter = JSON.parse(await readFile(join(root, "processed", "starter.json"), "utf8"));
  const response = await request.get("/api/corpus-composition");
  expect(response.ok()).toBeTruthy();
  const data = await response.json();
  expect(data.total_books).toBe(starter.dataset.books.length);
  expect(data.density.reduce((sum: number, item: { books: number }) => sum + item.books, 0)).toBe(data.total_books);
  expect(data.centuries.reduce((sum: number, item: { books: number }) => sum + item.books, 0)).toBe(data.total_books);
  for (const century of data.centuries) {
    const books = starter.dataset.books.filter((book: { year: number }) => Math.floor(book.year / 100) * 100 === century.year);
    expect(century.books).toBe(books.length);
    for (const field of century.fields) {
      expect(field.complete).toBeGreaterThanOrEqual(0);
      expect(field.complete).toBeLessThanOrEqual(century.books);
    }
  }
  if (data.training) {
    for (const period of data.training.periods) {
      expect(period.meets_thresholds).toBe(
        period.books >= data.training.minimum_books && period.tokens >= data.training.minimum_tokens,
      );
    }
  }
  const statisticsRoot = join(root, "processed", "full-statistics");
  const directories = await readdir(statisticsRoot).catch(() => []);
  if (data.statistics) {
    const manifestPath = directories.find((name) => name.endsWith(data.statistics.fingerprint));
    expect(manifestPath).toBeTruthy();
    const manifest = JSON.parse(await readFile(join(statisticsRoot, manifestPath!, "manifest.json"), "utf8"));
    expect(manifest.metadata_sha256).toBe(starter.dataset.metadata_sha256);
    expect(data.statistics.complete).toBe(manifest.complete);
    expect(data.statistics.excluded_record_count).toBe(manifest.summary.excluded_record_count);
    expect(data.statistics.reasons.reduce((sum: number, item: { count: number }) => sum + item.count, 0))
      .toBe(manifest.excluded_records.length);
  }

  await page.goto("/corpus");
  for (const name of [
    "Books per publication decade", "Books by catalog author", "Catalog language codes",
    "Field coverage by century", "Training-period eligibility", "Full-corpus exclusion reporting",
  ]) {
    await expect(page.getByRole("heading", { name, level: 2 })).toBeVisible();
  }
  await page.getByText("Exact decade counts").click();
  await expect(page.getByRole("columnheader", { name: "Decade" })).toBeVisible();
  if (data.statistics) {
    await expect(page.getByText(/Statistics fingerprint:/)).toBeVisible();
  } else {
    await expect(page.getByText(/Full-corpus exclusions are unknown/)).toBeVisible();
  }
});
