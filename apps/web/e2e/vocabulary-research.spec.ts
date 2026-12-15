import { expect, test } from "@playwright/test";

test("vocabulary research views return supported measures and charts", async ({ request }) => {
  for (const view of ["contextual-displacement", "stable-contexts"]) {
    const response = await request.get(`/api/vocabulary?view=${view}&limit=10`);
    expect(response.ok()).toBeTruthy();
    const data = await response.json();
    expect(data.results.length).toBeGreaterThan(0);
    expect(data.charts.scatter.length).toBeGreaterThan(0);
    expect(data.charts.survival[0].proportion).toBe(1);
    for (const result of data.results) {
      expect(result.context.transitions).toBeGreaterThan(0);
      expect(result.context_profiles.length).toBeGreaterThan(0);
      expect(result.context.displacement).toBeGreaterThanOrEqual(0);
      expect(result.context.stability).toBeGreaterThanOrEqual(0);
      expect(result.context.stability).toBeLessThanOrEqual(1);
    }
    const metric = view === "stable-contexts" ? "stability" : "displacement";
    for (let i = 1; i < data.results.length; i++) {
      expect(data.results[i - 1].context[metric]).toBeGreaterThanOrEqual(data.results[i].context[metric]);
    }
  }
  const authorResponse = await request.get("/api/vocabulary?view=author-distinctive&limit=10");
  expect(authorResponse.ok()).toBeTruthy();
  const authorData = await authorResponse.json();
  const author = authorData.available_authors.find((item: { name: string }) => item.name.startsWith("Chaucer"));
  expect(author).toBeTruthy();
  const selected = await request.get(`/api/vocabulary?view=author-distinctive&author=${author.id}&limit=10`);
  const selectedData = await selected.json();
  expect(selectedData.selected_author.id).toBe(author.id);
  expect(selectedData.results.length).toBeGreaterThan(0);
  expect(selectedData.results[0].total_count).toBeGreaterThanOrEqual(5);
  expect(Number.isFinite(selectedData.results[0].author_score)).toBeTruthy();
  expect(selectedData.charts.scatter.length).toBeGreaterThan(0);
  expect((await request.get("/api/vocabulary?view=author-distinctive&author=missing")).status()).toBe(422);

  const spelling = await request.get("/api/vocabulary?view=spelling-variants&limit=100");
  expect(spelling.ok()).toBeTruthy();
  const variants = await spelling.json();
  const color = variants.results.find((item: { word: string }) => item.word === "color");
  expect(color.variants.map((item: { word: string }) => item.word)).toEqual(["color", "colour"]);
  expect(color.variants.reduce((sum: number, item: { total_count: number }) => sum + item.total_count, 0)).toBe(color.total_count);
  expect(color.category).toBeTruthy();
  expect(variants.charts.scatter.length).toBeGreaterThan(0);
  expect(variants.charts.survival.every((point: { sustained: number; eligible: number }) =>
    point.sustained <= point.eligible)).toBeTruthy();
  expect((await request.get("/api/vocabulary?view=stable-contexts&from=1900s&to=1900s")).status()).toBe(422);
});

test("explore vocabulary views and interactive charts", async ({ page }) => {
  await page.goto("/vocabulary?view=spelling-variants");
  await expect(page.getByRole("button", { name: "Historical spelling variants" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".vocab-variants").first()).toBeVisible();
  await expect(page.locator(".vocab-ranking-track").first()).toBeVisible();
  await page.getByText("Variant counts by period").first().click();
  await expect(page.locator(".vocab-variants details").first()).toHaveAttribute("open", "");
  await expect(page.getByRole("heading", { name: "Frequency versus contextual displacement" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Vocabulary persistence across periods" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Vocabulary by dominant bookshelf" })).toBeVisible();
  await page.getByText("Bookshelf hierarchy data").click();
  await page.locator(".vocab-tree [role=button]").first().click();
  await expect(page.locator(".vocab-chart-selection").last()).toBeVisible();
  await page.getByRole("button", { name: "High contextual displacement" }).click();
  await expect(page.locator(".vocab-context-details").first()).toBeVisible();
  await page.getByRole("button", { name: "Stable contextual associations" }).click();
  await expect(page.locator(".vocab-context-details").first()).toBeVisible();
  await page.getByRole("button", { name: "Author-distinctive vocabulary" }).click();
  const author = page.getByLabel("Vocabulary author");
  await expect(author).toBeVisible();
  await expect(page.locator(".vocab-distinctive-note").first()).toContainText("Log-odds z");
  const option = await author.locator("option").last().getAttribute("value");
  await author.selectOption(option!);
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(new RegExp(`author=${option}`));
  await expect(page.locator(".vocab-distinctive-note").first()).toContainText("Log-odds z");
});
