import { expect, test } from "@playwright/test";

test("guided exploration shares word and period selections with research views", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Guided exploration" }).click();
  await expect(page).toHaveURL(/\/explore$/);
  await expect(page.getByRole("heading", { name: "Explore the historical record." })).toBeVisible();
  await page.getByLabel("Word or phrase", { exact: true }).fill("king");
  await page.getByLabel("Historical period").selectOption("1500s");
  await page.getByRole("button", { name: "Explore" }).click();
  await expect(page).toHaveURL(/word=king&period=1500s/);
  await expect(page.getByRole("heading", { name: "king in the record" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Word observatory/ })).toHaveAttribute(
    "href", "/?word=king&period=1500s",
  );
  await expect(page.getByRole("link", { name: /Concordance explorer/ })).toHaveAttribute(
    "href", "/concordance?q=king&period=1500s",
  );
  await page.reload();
  await expect(page.getByLabel("Historical period")).toHaveValue("1500s");
  await page.getByRole("link", { name: /1600s/ }).click();
  await expect(page).toHaveURL(/word=king&period=1600s/);
});

test("unknown words and periods are reported", async ({ page }) => {
  await page.goto("/explore?word=zzzzunindexed&period=unknown");
  await expect(page.getByText(/No indexed observations/)).toBeVisible();
  await expect(page.getByText(/That period is unavailable/)).toBeVisible();
  await page.getByRole("link", { name: "nature", exact: true }).click();
  await expect(page.getByRole("heading", { name: "nature in the record" })).toBeVisible();
});
