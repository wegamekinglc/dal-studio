import { expect, test } from "@playwright/test";

test("a lost build response is retried against one snapshot with a reusable review ZIP", async ({
  page,
}) => {
  test.setTimeout(90000);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const keys: string[] = [];
  let runId = "",
    draftId = "";
  await page.route("**/api/curve-lab/drafts/*/build-runs", async (route) => {
    keys.push(route.request().headers()["idempotency-key"]);
    const received = await route.fetch();
    const run = await received.json();
    expect(received.status()).toBe(202);
    if (keys.length === 1) {
      runId = run.id;
      draftId = run.draft_id;
      await route.abort("connectionreset");
    } else {
      expect(run.id).toBe(runId);
      await route.fulfill({ response: received });
    }
  });
  await page.goto("/curves");
  await button("Load USD example").click();
  await button("Build & Validate").click();
  await button("Retry submission").click();
  await expect(page.getByText(/finished SUCCEEDED/)).toBeVisible({ timeout: 25000 });
  expect(keys.length).toBe(2);
  expect(keys[0]).toMatch(/^[a-f0-9]{32}$/);
  expect(keys[1]).toBe(keys[0]);
  const history = await (
    await page.request.get(`/api/curve-lab/build-runs?draft_id=${draftId}`)
  ).json();
  expect(history.items).toHaveLength(1);
  expect(history.items[0].draft_revision).toBe(1);
  await page.getByRole("tab", { name: "Runs", exact: true }).click();
  const event = page.waitForEvent("download");
  await button("Download review ZIP").click();
  const zip = await event;
  expect(zip.suggestedFilename()).toBe(`${runId}-review.zip`);
  const bytes = [];
  for await (const chunk of await zip.createReadStream()) bytes.push(chunk);
  const data = Buffer.concat(bytes);
  expect(data.subarray(0, 2).toString()).toBe("PK");
  expect(data.includes(Buffer.from("manifest.json"))).toBeTruthy();
});

test("synthetic xVA supports margin, input validation and a complete export", async ({ page }) => {
  await page.goto("/portfolios?tool=xva");
  const table = page.getByRole("table", { name: "Exposure by date" });
  await expect(table.locator("tbody tr")).toHaveCount(5);
  await expect(page.getByText("-78.54", { exact: true })).toBeVisible();
  const calculate = page.getByRole("button", { name: "Calculate xVA" });
  await page.getByLabel(/Cash margin threshold/).fill("0");
  await expect(table).toHaveCount(0);
  await calculate.click();
  await expect(table.locator("tbody tr").first().locator("td").last()).toHaveText("0.00");
  const event = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export inputs & results" }).click();
  let json = "";
  for await (const chunk of await (await event).createReadStream()) json += chunk.toString();
  const saved = JSON.parse(json);
  expect(saved.result.totals.total).toBe(0);
  expect(saved.input.csv_text).toContain("DEMO");
  expect(saved.result.source).toBe("SYNTHETIC");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  const csv = page.getByLabel("Scenario data");
  const text = await csv.inputValue();
  await csv.fill(`${text}\n${text.split("\n")[1]}`);
  await calculate.click();
  await expect(page.getByRole("alert")).toContainText("Duplicate trade");
  await expect(table).toHaveCount(0);
});

for (const mode of ["Staged XCCY", "Joint XCCY"]) {
  test(`reopens ${mode} spreads from a native solve`, async ({ page }) => {
    test.skip(
      process.env.DAL_PLAYWRIGHT_TEST_BACKEND === "1",
      "Requires native cross-currency calibration",
    );
    await page.goto("/curves");
    await page.getByRole("tab", { name: mode }).click();
    await page.getByRole("button", { name: "Build & Validate" }).click();
    await expect(page.getByText(/finished SUCCEEDED/)).toBeVisible({ timeout: 20000 });
    await page.getByRole("tab", { name: "Runs", exact: true }).click();
    await expect(page.getByText("3 / 3 within tolerance")).toBeVisible();
    await page.getByLabel("Result component").selectOption("clab/v1/local/basis/USD-EUR");
    const link = await page.getByRole("link", { name: "Open saved run" }).getAttribute("href");
    await page.goto(link as string);
    const fit = page.getByRole("table", { name: "Repricing by instrument" });
    await expect(fit.locator("tbody tr")).toHaveCount(1);
    await expect(fit).toContainText("XCCY");
  });
}

test("freezes a book and rejects an outdated scenario template after a trade edit", async ({
  page,
}) => {
  test.setTimeout(80000);
  const create = async (path: string, data: object) => {
    const result = await page.request.post(`/api/${path}`, { data });
    expect(result.ok()).toBeTruthy();
    return (await result.json()).id as string;
  };
  const rows = [
    { date_kind: "date", date: "2025-09-15", event: "call pays MAX(spot() - 120.0, 0.0)" },
  ];
  const prod = await create("products", { name: "Exposure example", rows });
  const model = await create("models", {
    name: "Model for exposure",
    kind: "BSModelData_",
    bs: { spot: 100, vol: 0.2, rate: 0, div: 0 },
  });
  const trade = await create("trades", {
    name: "Exposure trade",
    product_id: prod,
    model_id: model,
    counterparty: "Example Bank",
    quantity: 3,
    notional: 500,
  });
  const book = await create("portfolios", { name: `Exposure ${trade}` });
  try {
    const response = await page.request.post(`/api/portfolios/${book}/trades/${trade}`);
    expect(response.ok()).toBeTruthy();
    await page.goto("/portfolios");
    await page
      .getByRole("row")
      .filter({ hasText: `Exposure ${trade}` })
      .getByRole("button", { name: "Open" })
      .click();
    await page.getByRole("link", { name: "xVA for selected book" }).click();
    await page.getByRole("checkbox", { name: /Exposure trade/ }).check();
    await page.getByRole("button", { name: "Freeze selected trades" }).click();
    await page.getByLabel("Netting set name").fill("Agreement 001");
    await page.getByLabel("As of", { exact: true }).fill("2022-09-15");
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download template" }).click();
    let csv = "";
    for await (const data of await (await download).createReadStream()) csv += data.toString();
    expect(csv).toContain(trade);
    await page.getByLabel("Scenario CSV").setInputFiles({
      name: "position.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(`${csv.trim().replace("YYYY-MM-DD", "2023-09-15")}100`),
    });
    const calculate = page.getByRole("button", { name: "Calculate xVA" });
    await calculate.click();
    const table = page.getByRole("table", { name: "Exposure by date" });
    await expect(table.locator("tbody tr td").last()).toHaveText("100.00");
    await page.getByText("Frozen trades, products and models").click();
    await page.getByText(`Exposure trade · ${trade}`, { exact: true }).click();
    await expect(page.locator(".xva-results pre")).toContainText("spot()");
    expect(
      (await page.request.put(`/api/trades/${trade}`, { data: { quantity: 4 } })).ok(),
    ).toBeTruthy();
    await calculate.click();
    await expect(page.getByRole("alert")).toContainText("trade snapshot");
    await expect(table).toHaveCount(0);
  } finally {
    for (const resource of [
      `portfolios/${book}`,
      `trades/${trade}`,
      `models/${model}`,
      `products/${prod}`,
    ]) {
      await page.request.delete(`/api/${resource}`);
    }
  }
});
