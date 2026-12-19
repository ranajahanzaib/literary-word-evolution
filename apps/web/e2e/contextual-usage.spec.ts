import { expect, test } from "@playwright/test";

test("shared contextual groups expose passages and editable annotations", async ({ page }) => {
  await page.route("**/api/contextual-usage?*", async (route) => {
    const cluster = (id: string, label: string, first: number, second: number) => ({
      id, generated_label: label, label: "", label_source: "machine-generated", annotation: "",
      representative_words: [label], occurrences: first + second,
      periods: { "1700s": { count: first, prevalence: first / 10 }, "1800s": { count: second, prevalence: second / 10 } },
      passages: { "1700s": [{ id: `${id}-a`, text: "The king spoke to the court.", title: "Source book", year: 1750, book_id: "12" }],
        "1800s": [{ id: `${id}-b`, text: "The king returned home.", title: "Another book", year: 1850, book_id: "13" }] },
    });
    await route.fulfill({ json: { available: true, configuration: { backend: "transformer", model: "local-model",
      minimum_occurrences: 5, minimum_books: 2 }, data: { status: "clustered",
      periods: [{ period: "1700s", occurrences: 10, books: 2, supported: true },
        { period: "1800s", occurrences: 10, books: 3, supported: true }],
      clusters: [cluster("group-a", "court", 7, 3), cluster("group-b", "home", 3, 7)], diversity: {} } } });
  });
  await page.goto("/semantic-atlas?word=king&mode=contexts&period=1700-1799");
  await expect(page.getByRole("heading", { name: "Candidate usage groups" })).toBeVisible();
  await expect(page.getByRole("img", { name: /Stacked relative prevalence/ })).toBeVisible();
  await expect(page.getByText("The king spoke to the court.")).toBeVisible();
  await page.getByText("Edit group label and annotation").click();
  await page.getByLabel("Human label").fill("Royal court");
  await page.getByLabel("Annotation", { exact: true }).fill("Review source");
  await expect(page.getByRole("button", { name: "Royal court" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Royal court" })).toBeVisible();
  await page.getByRole("button", { name: "1800s", exact: true }).click();
  await expect(page.getByText("The king returned home.")).toBeVisible();
});
