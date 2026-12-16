import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const author = "author-77eefb2bdd9645f9";
const routes = [
  "/", "/explore?word=love", "/word/love", "/compare?word=love&compare=nature",
  "/semantic-atlas?word=love", "/vocabulary?view=frequent", "/concordance?q=love",
  "/authors", `/authors/${author}`, "/books", "/books/2383", "/corpus",
  "/research", "/methodology", "/settings",
];
const widths = [390, 768, 1024, 1440, 1920];

test("primary routes meet WCAG 2.2 AA automated checks", async ({ page }) => {
  test.setTimeout(600_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const violations: string[] = [];
  for (const route of routes) {
    await page.goto(route);
    await expect(page.locator("main").first()).toBeVisible();
    await page.waitForLoadState("networkidle").catch(() => undefined);
    for (const theme of ["dark", "light"]) {
      await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
      await page.waitForTimeout(400); // Allow theme color transitions to finish.
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      for (const violation of results.violations) {
        violations.push(`${route} (${theme}) [${violation.impact ?? "unknown"}] ${violation.id}: ${violation.help}\n${violation.nodes.map((node) => `  ${node.target.join(", ")} ${node.html} ${node.failureSummary ?? ""}`).join("\n")}`);
      }
    }
  }
  expect(violations.length, violations.join("\n")).toBe(0);
});

test("primary routes fit the representative viewport matrix", async ({ page }) => {
  test.setTimeout(600_000);
  const overflows: string[] = [];
  for (const route of routes) {
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(route);
      await expect(page.locator("main").first()).toBeVisible();
      await page.waitForLoadState("networkidle").catch(() => undefined);
      for (const theme of ["dark", "light"]) {
        const dimensions = await page.evaluate(async (value) => {
          document.documentElement.dataset.theme = value;
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          await Promise.all(document.getAnimations()
            .filter((animation) => animation instanceof CSSTransition)
            .map((animation) => animation.finished.catch(() => undefined)));
          return {
            viewport: document.documentElement.clientWidth,
            page: document.documentElement.scrollWidth,
            leaks: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
              ? Array.from(document.querySelectorAll("main *"))
                .filter((el): el is HTMLElement => el instanceof HTMLElement && el.clientWidth > 0 && getComputedStyle(el).overflowX === "visible" && el.scrollWidth > el.clientWidth + 1)
                .slice(0, 12).map((el) => `${el.tagName}.${el.className}: ${el.clientWidth}/${el.scrollWidth}`)
              : [],
          };
        }, theme);
        if (dimensions.page > dimensions.viewport + 1) {
          overflows.push(`${route} (${theme}) at ${width}px: ${dimensions.page}px ${dimensions.leaks.join(", ")}`);
        }
      }
    }
  }
  expect(overflows, overflows.join("\n")).toEqual([]);
});

test("keyboard access to navigation, search and chart data", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/");
  const skip = page.getByRole("link", { name: "Skip to main content" });
  await page.keyboard.press("Tab");
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#top$/);
  const menu = page.getByRole("button", { name: "Open navigation" });
  await menu.focus();
  await page.keyboard.press("Enter");
  const explore = page.getByRole("link", { name: "Guided exploration" });
  await expect(explore).toBeVisible();
  await explore.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/explore/);
  await page.goto("/");
  await expect(page.getByRole("combobox", { name: "Search a word or phrase" })).toBeVisible();
  const values = page.getByText("View frequency values", { exact: true });
  await values.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("table", { name: /Observed frequency of love by period/ })).toBeVisible();
});
