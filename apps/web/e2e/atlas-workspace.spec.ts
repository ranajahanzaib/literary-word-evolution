import { expect, test } from "@playwright/test";

test("shared projection validates selections and uses matching coordinates", async ({ request }) => {
  const response = await request.get("/api/atlas-projection?words=king,love&method=umap");
  expect(response.ok()).toBeTruthy();
  const body = await response.json();
  expect(body.method).toBe("umap");
  expect(body.projection_id).toBeTruthy();
  expect(body.points.some((point: { word: string }) => point.word === "king")).toBeTruthy();
  expect(body.points.some((point: { word: string }) => point.word === "love")).toBeTruthy();
  expect((await request.get("/api/atlas-projection?words=king&method=bad")).status()).toBe(400);
  expect((await request.get("/api/atlas-projection?words=missingword")).status()).toBe(404);
});

test("atlas modes, comparison, playback and exports share URL state", async ({ page }) => {
  await page.goto("/semantic-atlas?word=king&mode=projection&projection=umap&period=1800-1899");
  await expect(page.getByRole("group", { name: "Shared semantic space" })).toBeVisible();
  await page.getByLabel("Add comparison word").fill("love");
  await page.getByRole("button", { name: "Add word", exact: true }).click();
  await expect(page).toHaveURL(/compare=love/);
  await page.getByRole("button", { name: "Semantic trajectories", exact: true }).click();
  await expect(page.getByRole("group", { name: "Shared semantic trajectories" })).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "SVG", exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/\.svg$/);
  const png = page.waitForEvent("download");
  await page.getByRole("button", { name: "PNG", exact: true }).click();
  expect((await png).suggestedFilename()).toMatch(/\.png$/);
  await page.getByLabel("Range start").selectOption("1700-1799");
  await expect(page.getByRole("button", { name: "1400-1499", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Play timeline" }).click();
  await expect(page.getByRole("button", { name: "Pause timeline" })).toBeVisible();
  await page.getByRole("button", { name: "Pause timeline" }).click();
  await page.getByRole("button", { name: "Contextual usage", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Associations through the sample" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Semantic trajectories" })).toBeVisible();
});
