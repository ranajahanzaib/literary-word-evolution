import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

test("word workspace synchronizes research views and source evidence", async ({ page, request }) => {
  const root = process.env.LEXICON_DATA_DIR;
  if (!root) throw new Error("Corpus directory is required.");
  const starter = JSON.parse(await readFile(join(root, "processed", "starter.json"), "utf8"));
  const response = await request.get("/api/word-observatory?word=love");
  expect(response.ok()).toBeTruthy();
  const record = await response.json();
  expect(record.totals.count).toBe(starter.document_counts.love.reduce((a: number, b: number) => a + b, 0));
  expect(record.periods.reduce((sum: number, item: { count: number }) => sum + item.count, 0)).toBe(record.totals.count);
  expect((await request.get("/api/word-observatory?word=two%20words")).status()).toBe(400);
  expect((await request.get("/api/word-observatory?word=notanindexedwordxyz")).status()).toBe(404);

  await page.goto("/word/love?period=1800s");
  await expect(page.getByRole("heading", { name: "love", exact: true })).toBeVisible();
  const tabs = page.getByRole("tablist", { name: "Word research views" });
  await expect(tabs.getByRole("tab")).toHaveCount(7);
  await expect(tabs.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
  const period = page.getByLabel("Historical period");
  await expect(period).toHaveValue("1800s");
  await expect(page.getByRole("complementary", { name: "Contextual evidence inspector" }).getByText("1800s", { exact: false }).first()).toBeVisible();
  await tabs.getByRole("tab", { name: "Frequency" }).click();
  await expect(page.getByRole("tabpanel").getByRole("heading", { name: "Historical frequency" })).toBeVisible();
  await period.selectOption("1900s");
  await expect(page).toHaveURL(/period=1900s/);
  await tabs.getByRole("tab", { name: "Neighborhoods" }).click();
  await expect(page.getByRole("tabpanel").getByRole("heading", { name: "Semantic neighbors · 1900s" })).toBeVisible();
  await expect(page.getByRole("tabpanel").getByRole("link").first()).toHaveAttribute("href", /\/word\//);
  await tabs.getByRole("tab", { name: "Semantic evolution" }).click();
  await expect(page.getByRole("tabpanel").getByRole("heading", { name: "Semantic trajectory" })).toBeVisible();
  await tabs.getByRole("tab", { name: "Authors" }).click();
  await expect(page.getByRole("tabpanel").getByRole("heading", { name: "Catalog authors · 1900s" })).toBeVisible();
  await tabs.getByRole("tab", { name: "Source evidence" }).click();
  await expect(page.getByRole("tabpanel").getByRole("link", { name: "Open source book" }).first()).toBeVisible();
  await page.goBack();
  await expect(tabs.getByRole("tab", { name: "Authors" })).toHaveAttribute("aria-selected", "true");
  await tabs.getByRole("tab", { name: "Contexts" }).click();
  await expect(page.getByRole("tabpanel").getByRole("heading", { name: "Contextual associations · 1900s" })).toBeVisible();
  await expect(page.getByRole("tabpanel").locator("details").first()).toBeVisible();
});

test("small screens expose the evidence inspector as a dialog", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/word/king?period=1500s&tab=frequency");
  await expect(page.getByRole("tabpanel").getByRole("heading", { name: "Historical frequency" })).toBeVisible();
  await page.getByRole("button", { name: "Open evidence inspector" }).click();
  const dialog = page.getByRole("dialog", { name: "Contextual evidence inspector" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("link", { name: "Open source book" }).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole("button", { name: "Open evidence inspector" })).toBeFocused();
});
