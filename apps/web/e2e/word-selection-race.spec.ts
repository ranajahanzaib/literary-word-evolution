import { expect, test } from "@playwright/test";
import type { Request } from "@playwright/test";

test("an earlier page load cannot replace a selected word or its bookmark", async ({
  page,
}) => {
  let requestStarted!: () => void;
  let releaseRequest!: () => void;
  const started = new Promise<void>((resolve) => {
    requestStarted = resolve;
  });
  const release = new Promise<void>((resolve) => {
    releaseRequest = resolve;
  });
  const settled = new Promise<void>((resolve) => {
    const onSettled = (request: Request) => {
      const url = new URL(request.url());
      if (url.pathname === "/api/atlas" && url.searchParams.get("word") === "nature") {
        page.off("requestfinished", onSettled);
        page.off("requestfailed", onSettled);
        resolve();
      }
    };
    page.on("requestfinished", onSettled);
    page.on("requestfailed", onSettled);
  });

  await page.route("**/api/atlas?**", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("word") !== "nature") {
      await route.continue();
      return;
    }
    requestStarted();
    await release;
    // The selection may have already canceled the request.
    await route.continue().catch(() => {});
  });

  try {
    await page.goto("/?word=nature");
    await started;
    await page
      .getByRole("combobox", { name: "Search a word or phrase" })
      .fill("king");
    await page.getByRole("button", { name: "Search word" }).click();
    await expect(
      page.getByRole("heading", { name: "Frequency and context for king" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Bookmark current word" }).click();
    await expect(
      page.getByRole("button", { name: "Remove bookmark for current word" }),
    ).toBeVisible();
    await expect(page).toHaveURL(/word=king/);
  } finally {
    releaseRequest();
  }

  await settled;
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
  await expect(
    page.getByRole("heading", { name: "Frequency and context for king" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Remove bookmark for current word" }),
  ).toBeVisible();
});
