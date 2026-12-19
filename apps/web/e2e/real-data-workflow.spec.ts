import { expect, test } from "@playwright/test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Semantic = {
  word: string;
  suggestions: string[];
  analysis: {
    neighborhoods: { period: string; neighbors: { word: string }[] }[];
  };
};

test("search, inspect source evidence and a semantic neighbor, compare periods, and export filtered results", async ({
  page,
  request,
}) => {
  await page.goto("/?word=nature");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(
    page.getByRole("heading", { name: "Frequency and context for nature" }),
  ).toBeVisible();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", {
    name: "Research command palette",
  });
  await expect(palette).toBeVisible();
  await page
    .getByRole("textbox", { name: "Search or navigate" })
    .fill("in the");
  await page
    .getByRole("textbox", { name: "Search or navigate" })
    .press("Enter");
  await expect(page).toHaveURL(
    /\/concordance\?q=in%20the&mode=phrase/,
  );
  await expect(page.locator(".archive-result").first()).toContainText(
    "in the",
  );
  await page.goto("/?word=nature");
  await expect(
    page.getByRole("heading", { name: "Frequency and context for nature" }),
  ).toBeVisible();
  const overLimit = await request.get(
    "/api/atlas?word=king&compare=love&compare=nature&compare=light&compare=river&compare=moon",
    { maxRetries: 3 },
  );
  expect(overLimit.status()).toBe(400);

  await page
    .getByRole("combobox", { name: "Search a word or phrase" })
    .fill("king");
  await page.getByRole("button", { name: "Search word" }).click();
  await expect(
    page.getByRole("heading", { name: "Frequency and context for king" }),
  ).toBeVisible();
  await expect(page).toHaveURL(/word=king/);
  await page.getByRole("button", { name: "Bookmark current word" }).click();
  await expect.poll(() =>
    page.evaluate(() => localStorage.getItem("lexicon-atlas-bookmarked-words")),
  ).toBe('["king"]');
  await expect(
    page.getByRole("button", { name: "Remove bookmark for current word" }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Remove bookmark for current word" }),
  ).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(
    page.getByRole("option", { name: "king Recent search" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("group", {
      name: "Corpus-observed frequency of king by century",
    }),
  ).toBeVisible();
  const periodPoint = page.getByRole("button", { name: /^1500s:/ });
  await expect(periodPoint).toBeVisible();
  await periodPoint.focus();
  await periodPoint.press("Enter");
  await expect(page).toHaveURL(/period=1500s/);

  await page.getByRole("link", { name: "Open concordance" }).click();
  await expect(page).toHaveURL(/\/concordance\?q=king&period=1500s/);
  const firstPassage = page.locator(".archive-result").first();
  await expect(firstPassage.locator(".concordance-kwic mark")).toBeVisible();
  await expect(firstPassage.locator(".kwic-left")).toBeVisible();
  await expect(firstPassage.locator(".kwic-right")).toBeVisible();
  await expect(firstPassage).toContainText("Open source");
  await expect(
    firstPassage.locator(".archive-passage-reference"),
  ).toContainText("pg19:");
  await expect(
    firstPassage.getByRole("link", { name: "Open source" }),
  ).toHaveAttribute("href", /gutenberg\.org\/ebooks\//);
  const prefixResponse = await request.get(
    "/api/concordance?q=nat&mode=prefix&context=20&year_from=1500&year_to=1599",
    { maxRetries: 3 },
  );
  expect(prefixResponse.ok()).toBeTruthy();
  const prefixBody = (await prefixResponse.json()) as {
    mode: string;
    context: number;
    year_from: number;
    year_to: number;
    results: { year: number; text: string }[];
  };
  expect(prefixBody.mode).toBe("prefix");
  expect(prefixBody.context).toBe(20);
  expect(prefixBody.results.length).toBeGreaterThan(0);
  expect(
    prefixBody.results.every(
      (result) =>
        result.year >= 1500 &&
        result.year <= 1599 &&
        /\bnat\w*/i.test(result.text),
    ),
  ).toBeTruthy();
  await page.getByLabel("Context width in characters").fill("20");
  await expect(firstPassage.locator("p")).toContainText("king", {
    ignoreCase: true,
  });

  const temporary = await mkdtemp(join(tmpdir(), "lexicon-atlas-e2e-"));
  try {
    const downloadEvent = page.waitForEvent("download");
    await page.getByRole("button", { name: "JSON", exact: true }).click();
    const download = await downloadEvent;
    const destination = join(temporary, download.suggestedFilename());
    await download.saveAs(destination);
    const searchExport = JSON.parse(await readFile(destination, "utf8")) as {
      query: string;
      period: string;
      context_characters: number;
      dataset: { dataset_fingerprint: string };
      results: { passage_id: string; book_id: string }[];
    };
    expect(searchExport.query).toBe("king");
    expect(searchExport.period).toBe("1500s");
    expect(searchExport.context_characters).toBe(20);
    expect(searchExport.dataset.dataset_fingerprint).toBeTruthy();
    expect(searchExport.results[0].passage_id).toMatch(/^pg19:/);

    await page.goto("/compare?word=king&compare=love&period=1500s");
    await expect(
      page.getByRole("heading", { name: "king and love" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Save this comparison" }).click();
    await expect(
      page.getByRole("combobox", { name: "Load saved comparison" }),
    ).toContainText("king · love");
    await page.reload();
    const savedComparison = page.getByRole("combobox", {
      name: "Load saved comparison",
    });
    await expect(savedComparison).toContainText("king · love");
    await savedComparison.selectOption({ label: "king · love" });
    await expect(page).toHaveURL(/\/compare\?word=king&compare=love/);
    await page.getByRole("button", { name: "Remove saved set" }).click();
    await expect(
      page.getByRole("combobox", { name: "Load saved comparison" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("img", {
        name: /Sampled book and token coverage by historical period/,
      }),
    ).toBeVisible();
    await page.getByLabel("Show corpus coverage overlay").uncheck();
    await expect(page.locator(".frequency-coverage")).toHaveCount(0);
    await page.getByLabel("Show corpus coverage overlay").check();
    await expect(page.locator(".frequency-coverage-bar")).toHaveCount(6);
    await expect(page.locator(".frequency-ridgeline-word")).toHaveCount(2);
    await expect(
      page.locator(".frequency-ridge-support", {
        hasText: "2 books · density withheld",
      }),
    ).toHaveCount(2);
    await expect(page.locator(".frequency-ridge-density")).toHaveCount(10);
    await page.getByText("Inspect the per-book counts and rates").click();
    await expect(
      page.locator(".frequency-ridgeline-data table tbody tr"),
    ).toHaveCount(54);
    await expect(page.locator(".overlap-matrix tbody tr")).toHaveCount(2);
    await page.getByRole("button", { name: /king and love: Jaccard/ }).click();
    await expect(page.locator(".overlap-detail")).toContainText("shared terms");
    await expect(
      page.getByRole("heading", { name: "Words in context." }),
    ).toBeVisible();
    await expect(
      page.locator(".collocation-comparison-table tbody tr").first(),
    ).toBeVisible({ timeout: 30_000 });
    await page.locator(".collocation-context-button").first().click();
    await expect(page.locator(".collocation-evidence-compare")).toBeVisible();
    await expect(
      page
        .locator(".collocation-evidence-compare .compare-evidence-item")
        .first(),
    ).toBeVisible();
    const collocationDownloadEvent = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export collocation CSV" }).click();
    const collocationDownload = await collocationDownloadEvent;
    const collocationPath = join(
      temporary,
      collocationDownload.suggestedFilename(),
    );
    await collocationDownload.saveAs(collocationPath);
    const collocationCsv = await readFile(collocationPath, "utf8");
    expect(collocationCsv).toContain("normalized_pmi");
    expect(collocationCsv).toContain("dataset_fingerprint");
    const overlapDownloadEvent = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export overlap CSV" }).click();
    const overlapDownload = await overlapDownloadEvent;
    const overlapPath = join(temporary, overlapDownload.suggestedFilename());
    await overlapDownload.saveAs(overlapPath);
    const overlapCsv = await readFile(overlapPath, "utf8");
    expect(overlapCsv).toContain("top-neighborhood Jaccard");
    expect(overlapCsv).toContain("dataset_fingerprint");
    await expect(page.locator(".frequency-support-table tbody tr")).toHaveCount(
      2,
    );
    await page.getByLabel("Words to compare").fill("king, love, nature");
    await page.getByRole("button", { name: /Compare/ }).click();
    await expect(
      page.getByRole("heading", { name: "king, love, and nature" }),
    ).toBeVisible();
    await expect(page.locator(".frequency-support-table tbody tr")).toHaveCount(
      3,
    );
    await expect(page.locator(".overlap-matrix tbody tr")).toHaveCount(3);
    await expect(page).toHaveURL(/compare=nature/);
    await page.getByLabel("Frequency display units").selectOption("count");
    await expect(
      page.getByRole("group", { name: /raw count comparison/ }),
    ).toBeVisible();
    expect(
      await page.locator(".compare-confidence-interval line").count(),
    ).toBeGreaterThan(0);
    await page
      .getByLabel("Frequency chart layout")
      .selectOption("stacked-counts");
    await expect(page.locator(".compare-stacked-area")).toHaveCount(3);
    await expect(
      page.getByRole("group", { name: /Stacked raw occurrence count/ }),
    ).toBeVisible();
    expect(
      await page.locator(".compare-confidence-interval line").count(),
    ).toBe(0);
    await expect(page.locator(".compare-chart-note").first()).toContainText(
      "Phrase and word queries can overlap",
    );
    await expect(page.getByLabel("Smoothed trend")).toBeDisabled();
    const stackedConfigEvent = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export config" }).click();
    const stackedConfigDownload = await stackedConfigEvent;
    const stackedConfigPath = join(
      temporary,
      stackedConfigDownload.suggestedFilename(),
    );
    await stackedConfigDownload.saveAs(stackedConfigPath);
    const stackedConfig = JSON.parse(
      await readFile(stackedConfigPath, "utf8"),
    ) as {
      chart_layout: string;
      stacked_total: string | null;
      smoothed_trend: string | null;
    };
    expect(stackedConfig.chart_layout).toBe("stacked-counts");
    expect(stackedConfig.stacked_total).toContain("overlap");
    expect(stackedConfig.smoothed_trend).toBeNull();
    const stackedSvgEvent = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export SVG" }).click();
    const stackedSvgDownload = await stackedSvgEvent;
    const stackedSvgPath = join(
      temporary,
      stackedSvgDownload.suggestedFilename(),
    );
    await stackedSvgDownload.saveAs(stackedSvgPath);
    const stackedSvg = await readFile(stackedSvgPath, "utf8");
    expect(stackedSvg.match(/class="compare-stacked-area"/g)).toHaveLength(3);
    await page.getByLabel("Frequency chart layout").selectOption("overlay");
    await expect(page.locator(".compare-smoothed-trend")).toHaveCount(3);
    await page.getByLabel("Smoothed trend").uncheck();
    await expect(page.locator(".compare-smoothed-trend")).toHaveCount(0);
    await page.getByLabel("Smoothed trend").check();
    await page.getByLabel("Frequency chart scale").selectOption("log");
    await expect(
      page.getByRole("group", { name: /on a log scale/ }),
    ).toBeVisible();
    await page.getByLabel("Frequency chart scale").selectOption("linear");
    await page
      .getByLabel("Frequency chart layout")
      .selectOption("small-multiples");
    await expect(page.locator(".compare-small-chart svg")).toHaveCount(3);
    const smallMultiplesSvgEvent = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export SVG" }).click();
    const smallMultiplesSvgDownload = await smallMultiplesSvgEvent;
    const smallMultiplesSvgPath = join(
      temporary,
      smallMultiplesSvgDownload.suggestedFilename(),
    );
    await smallMultiplesSvgDownload.saveAs(smallMultiplesSvgPath);
    const smallMultiplesSvg = await readFile(smallMultiplesSvgPath, "utf8");
    expect(
      smallMultiplesSvg.match(/class="exported-small-panel"/g),
    ).toHaveLength(3);
    expect(smallMultiplesSvg).toContain('class="exported-coverage-panel"');
    expect(
      smallMultiplesSvg.match(/class="exported-coverage-bar"/g),
    ).toHaveLength(6);
    await page.getByLabel("Frequency chart layout").selectOption("overlay");
    await page
      .getByLabel("Brush start period")
      .selectOption({ label: "1500s" });
    await page.getByLabel("Brush end period").selectOption({ label: "1700s" });
    await expect(page.locator(".frequency-brush-support")).toContainText(
      "1500s–1700s",
    );
    await page.getByRole("button", { name: "Reset period range" }).click();
    await expect(page.locator(".frequency-brush-support")).toContainText(
      "1400s–1900s",
    );
    const brush = page.locator(".frequency-period-brush");
    const brushBounds = await brush.boundingBox();
    expect(brushBounds).not.toBeNull();
    const brushPoint = (index: number) => ({
      x: brushBounds!.x + (brushBounds!.width * (56 + index * (820 / 5))) / 900,
      y: brushBounds!.y + brushBounds!.height / 2,
    });
    const brushStart = brushPoint(1),
      brushEnd = brushPoint(4);
    await page.mouse.move(brushStart.x, brushStart.y);
    await page.mouse.down();
    await page.mouse.move(brushEnd.x, brushEnd.y, { steps: 5 });
    await page.mouse.up();
    await expect(page.locator(".frequency-brush-support")).toContainText(
      "1500s–1800s",
    );
    await page.getByRole("button", { name: "Reset period range" }).click();
    await page
      .getByLabel("Frequency display units")
      .selectOption("per_million");
    await page
      .getByRole("combobox", { name: "Inspect period" })
      .selectOption("1500s");
    await expect(
      page.getByRole("combobox", { name: "Inspect period" }),
    ).toHaveValue("1500s");
    await expect(
      page
        .locator(".frequency-support-table tbody tr")
        .filter({ hasText: "king" }),
    ).toBeVisible();
    await page
      .getByRole("combobox", { name: "Inspect period" })
      .selectOption("1800s");
    await expect(page).toHaveURL(/period=1800s/);
    const configEvent = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export config" }).click();
    const configDownload = await configEvent;
    const configPath = join(temporary, configDownload.suggestedFilename());
    await configDownload.saveAs(configPath);
    const configuration = JSON.parse(await readFile(configPath, "utf8")) as {
      words: string[];
      selected_period: string;
      metric: string;
      corpus: { dataset_fingerprint: string };
      observed_periods: { period: string; eligible_tokens: number }[];
    };
    expect(configuration.words).toEqual(["king", "love", "nature"]);
    expect(configuration.selected_period).toBe("1800s");
    expect(configuration.metric).toContain("per 1,000,000");
    expect(configuration.corpus.dataset_fingerprint).toBeTruthy();
    expect(
      configuration.observed_periods.find((period) => period.period === "1800s")
        ?.eligible_tokens,
    ).toBeGreaterThan(0);

    const semanticResponse = await request.get("/api/semantic", { maxRetries: 3 });
    expect(semanticResponse.ok()).toBeTruthy();
    const semantic = (await semanticResponse.json()) as Semantic;
    const candidates =
      semantic.analysis.neighborhoods.find((item) =>
        item.period.startsWith("1500-"),
      )
        ?.neighbors ?? [];
    let supportedNeighbor = "";
    for (const candidate of candidates) {
      if (candidate.word === semantic.word) continue;
      const response = await request.get(
        `/api/semantic?word=${encodeURIComponent(candidate.word)}`,
        { maxRetries: 3 },
      );
      if (response.ok()) {
        supportedNeighbor = candidate.word;
        break;
      }
    }
    expect(
      supportedNeighbor,
      "the selected model neighborhood contains at least one independently supported target",
    ).not.toBe("");

    await page.goto("/semantic-atlas");
    await expect(page.locator(".semantic-word-head h2")).toContainText(
      semantic.word,
    );
    await page.getByText("Displacement and alignment details").click();
    await expect(
      page.getByRole("heading", { name: "Estimated displacement across periods" }),
    ).toBeVisible();
    await page.locator(".drift-transition-button").first().click();
    await expect(page.locator(".drift-detail-grid")).toContainText("Gained in");
    await expect(page.locator(".drift-evidence-pair article")).toHaveCount(2);
    await expect(page.locator(".drift-evidence-pair")).toContainText(
      "Open source book",
    );
    await page
      .getByRole("button", { name: "1500-1599", exact: true })
      .click();
    const trajectory = page.getByRole("group", { name: /Shared semantic trajectories|Local trajectory/ });
    await expect(trajectory).toBeVisible();
    await page.getByRole("button", { name: "Radial relationships", exact: true }).click();
    await page
      .getByRole("button", { name: "1500-1599", exact: true })
      .click();
    await page.getByLabel("Relationship view").selectOption("compare");
    await page
      .getByLabel("Maximum constellation connections")
      .selectOption("12");
    const constellationNode = page
      .locator(".constellation-svg [role=button]")
      .first();
    await constellationNode.focus();
    await constellationNode.press("Enter");
    await expect(
      page.locator(".constellation-panel .constellation-selection"),
    ).toContainText("Inspect trajectory");
    await expect(page.locator(".constellation-evidence a")).toHaveAttribute(
      "href",
      /gutenberg\.org\/ebooks\//,
    );
    await page.getByText("View the same relationships as a table").click();
    await expect(
      page.getByRole("table", {
        name: "Model associations displayed in the semantic constellation",
      }),
    ).toBeVisible();
    await page
      .getByLabel("Selected constellation period")
      .selectOption("1400-1499");
    await expect(page.getByLabel("Selected constellation period")).toHaveValue(
      "1400-1499",
    );
    await page
      .getByRole("button", { name: "1500-1599", exact: true })
      .click();
    await page.getByRole("button", { name: "Semantic neighborhoods", exact: true }).click();
    await page.locator(".atlas-neighbor-list button").filter({ hasText: supportedNeighbor }).first().click();
    await page.getByRole("button", { name: `Explore ${supportedNeighbor}`, exact: true }).click();
    await expect(page.locator(".semantic-word-head h2")).toContainText(supportedNeighbor);
    await page.getByRole("button", { name: "Semantic trajectories", exact: true }).click();
    await expect(page.getByRole("group", { name: /Shared semantic trajectories|Local trajectory/ })).toBeVisible();

    const vocabularyResponse = await request.get(
      "/api/vocabulary?view=newly-observed&from=1500s&to=1900s&min_frequency=1&min_prevalence=1",
      { maxRetries: 3 },
    );
    expect(vocabularyResponse.ok()).toBeTruthy();
    const vocabulary = (await vocabularyResponse.json()) as {
      available_periods: { period: string }[];
      periods: { period: string }[];
      results: { first_period: string; document_prevalence: number }[];
    };
    expect(vocabulary.available_periods).toHaveLength(6);
    expect(vocabulary.periods.map((period) => period.period)).toEqual([
      "1500s",
      "1600s",
      "1700s",
      "1800s",
      "1900s",
    ]);
    expect(vocabulary.results.length).toBeGreaterThan(0);
    expect(vocabulary.results[0].document_prevalence).toBeGreaterThan(0);
    await page.goto("/vocabulary");
    await expect(
      page.getByRole("heading", { name: "Words move through the record." }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("group", { name: "Vocabulary discovery view" })
        .getByRole("button"),
    ).toHaveCount(10);
    await page.getByRole("button", { name: "Period-distinctive" }).click();
    await expect(page.locator(".vocab-card").first()).toBeVisible();
    await expect(page.locator(".vocab-distinctive-note").first()).toBeVisible();
    await page.getByLabel("Minimum books").fill("2");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await expect(page).toHaveURL(/min_prevalence=2/);
    await expect.poll(async () => {
      const labels = await page.locator(".vocab-main > p").allTextContents();
      return labels.length > 0 && labels.every(
        (label) => Number(label.match(/(\d+) books?/)?.[1] ?? 0) >= 2,
      );
    }).toBeTruthy();
    const vocabularyCsvEvent = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export CSV" }).click();
    const vocabularyCsvDownload = await vocabularyCsvEvent;
    const vocabularyCsvPath = join(
      temporary,
      vocabularyCsvDownload.suggestedFilename(),
    );
    await vocabularyCsvDownload.saveAs(vocabularyCsvPath);
    expect(await readFile(vocabularyCsvPath, "utf8")).toContain(
      "unique_books_in_range",
    );
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Period-distinctive" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByLabel("Minimum books")).toHaveValue("2");
    await expect(page.locator(".vocab-card").first()).toBeVisible();
    await expect(page.locator(".vocab-heatmap tbody tr")).toHaveCount(18);
    await expect(page.locator(".vocab-heatmap thead th")).toHaveCount(7);

    await page.goto("/corpus");
    await expect(
      page.getByRole("heading", { name: "Where the sample has books" }),
    ).toBeVisible();
    await expect(page.locator(".corpus-coverage-heatmap tbody tr")).toHaveCount(
      6,
    );
    await expect(
      page.getByRole("heading", {
        name: "How much text each book contributes",
      }),
    ).toBeVisible();
    await expect(page.locator(".corpus-treemap-tile")).toHaveCount(27);
    await page.getByText("Inspect all book contributions").click();
    await expect(page.locator(".corpus-treemap-details tbody tr")).toHaveCount(
      27,
    );
    const sampleShares = await page
      .locator(".corpus-treemap-details tbody tr td:last-child")
      .allTextContents();
    const shareTotal = sampleShares.reduce(
      (sum, value) => sum + Number.parseFloat(value),
      0,
    );
    expect(shareTotal).toBeGreaterThan(99.9);
    expect(shareTotal).toBeLessThan(100.1);
    await expect(
      page
        .locator(".corpus-coverage-heatmap tbody tr")
        .first()
        .locator("button:not(:disabled)"),
    ).not.toHaveCount(0);
    await page
      .locator(".corpus-coverage-heatmap tbody tr")
      .first()
      .locator("button:not(:disabled)")
      .first()
      .click();
    await expect(
      page.locator(".corpus-books > .archive-controls"),
    ).toContainText("FILTER: 1400s");
    await expect(page.locator(".corpus-book")).toHaveCount(2);

    await page.goto("/books");
    const abstractCovers = page.getByRole("img", {
      name: /Abstract typographic cover.*not the original edition cover/,
    });
    await expect(abstractCovers).toHaveCount(27);
    await page.getByRole("link", { name: "Read edition" }).first().click();
    await expect(page.getByRole("region", { name: "Book text" })).toBeVisible();
    await expect(
      page.getByRole("img", {
        name: /Abstract typographic cover.*not the original edition cover/,
      }),
    ).toBeVisible();
    const textSize = page.getByRole("slider", { name: "Text size" });
    await textSize.focus();
    await textSize.press("ArrowRight");
    await expect(page.locator(".book-reading-tools output")).toHaveText("18px");
    await expect(page.locator(".book-reading article p").first()).toHaveCSS(
      "font-size",
      "18px",
    );
    await expect(page.getByRole("button", { name: "Next" })).toBeEnabled();
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
