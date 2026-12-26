import { expect, test } from "@playwright/test";

test("previews exact quote edits, rejects bad rows, builds and reopens quote risk", async ({
  page,
}) => {
  test.setTimeout(120000);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  await page.goto("/curves");
  await button("Load USD example").click();
  await button("Check inputs").click();
  await expect(page.getByText("7 included", { exact: true })).toBeVisible();
  const created = page.waitForResponse(
    (r) => r.url().endsWith("/curve-lab/drafts") && r.request().method() === "POST",
  );
  await button("Create draft").click();
  const draft = await (await created).json();
  const path = `/api/curve-lab/drafts/${draft.id}`;
  const download = page.waitForEvent("download");
  await button("Download CSV").click();
  const stream = await (await download).createReadStream();
  let csv = "";
  for await (const data of stream) csv += data.toString();
  const [header, , , , row] = csv.split("\r\n");
  expect(row).toContain("2027-01-16,DECIMAL,0.035,true");
  const changed = row.replace("DECIMAL,0.035", "PERCENT,3.51");
  const upload = async (text: string) =>
    page.getByLabel("Quote CSV").setInputFiles({
      name: "quotes.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(text),
    });
  await upload([header, changed, changed].join("\n"));
  await expect(page.getByText("2 invalid")).toBeVisible();
  await expect(button("Apply to editor")).toBeDisabled();
  await expect(button("Build & Validate")).toBeDisabled();
  await expect(button("Reload saved")).toBeDisabled();
  await button("Cancel preview").click();
  await page.getByLabel("Bump target").selectOption("3");
  await button("+1 bp").click();
  await expect(page.getByRole("table", { name: "Quote changes" })).toContainText("0.0351");
  await button("Cancel preview").click();
  const quote = page.getByLabel("Quote 4", { exact: true });
  await expect(quote).toHaveValue("0.035");
  await upload([header, changed].join("\n"));
  await expect(page.getByText("6 unchanged")).toBeVisible();
  await button("Apply to editor").click();
  await expect(quote).toHaveValue("0.0351");
  await expect(button("Preview CSV")).toBeDisabled();
  expect((await (await page.request.get(path)).json()).revision).toBe(1);
  const buildRequest = page.waitForResponse(
    (r) => r.url().endsWith("/build-runs") && r.request().method() === "POST",
  );
  await button("Build & Validate").click();
  const admitted = await buildRequest;
  expect(admitted.request().headers()["if-match"]).toBe('"2"');
  const { id } = await admitted.json();
  await expect(page.getByText(`Build ${id.slice(0, 8)} finished SUCCEEDED.`)).toBeVisible({
    timeout: 30000,
  });
  await page.getByLabel("Version name").fill(`CSV build ${id.slice(0, 8)}`);
  await button("Publish version").click();
  await expect(page.getByText(`Published CSV build ${id.slice(0, 8)}`)).toBeVisible();
  await tab("Pricing & Risk").click();
  await button("Run pricing & risk").click();
  const saved = page.getByRole("link", { name: "Open saved risk" });
  await expect(saved).toBeVisible({ timeout: 30000 });
  const url = await saved.getAttribute("href");
  await page.goto(url as string);
  const table = page.getByRole("table", { name: "Quote contributions" });
  await expect(table.locator("tbody tr")).toHaveCount(7);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.setViewportSize({ width: 1280, height: 720 });
  const source = await table.getByRole("link", { name: "View quote" }).nth(3).getAttribute("href");
  expect(source).toBe(
    `/curves/build-runs/${id}?quote=${draft.document.instruments[3].instrument_id}`,
  );
  await page.goto(source as string);
  if (process.env.DAL_PLAYWRIGHT_TEST_BACKEND !== "1")
    await expect(page.getByRole("row", { name: /OIS · Selected/ })).toBeVisible();
  const details = page.getByRole("region", { name: "Saved quote details" });
  await expect(details).toContainText("Raw 0.0351 DECIMAL");
  await details.getByText("Terms and dependencies").click();
  await expect(details).toContainText("USD-SOFR");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.setViewportSize({ width: 1280, height: 720 });
  for (const kind of ["quotes", "nodes"]) {
    const downloading = page.waitForEvent("download");
    await button(`Export ${kind} CSV`).click();
    const file = await downloading;
    expect(file.suggestedFilename()).toBe(`${id}-${kind}.csv`);
    let content = "";
    for await (const chunk of await file.createReadStream()) content += chunk.toString();
    const lines = content.split("\r\n").slice(1);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((row) => row.startsWith(`${id},`))).toBeTruthy();
    if (kind === "quotes") {
      expect(lines).toHaveLength(7);
      expect(lines[3]).toContain("0.0351,DECIMAL");
    } else {
      expect(content).toContain("zero_decimal,one_day_forward_decimal");
    }
  }
  const latest = await page.getByRole("link", { name: "Open latest draft" }).getAttribute("href");
  await page.goto(latest as string);
  await expect(quote).toHaveValue("0.0351");
  await expect(button("Download CSV")).toBeEnabled();
});

test("keeps a separate fit and node view for each native USD curve", async ({ page }) => {
  test.skip(process.env.DAL_PLAYWRIGHT_TEST_BACKEND === "1", "Requires native bundle diagnostics");
  await page.goto("/curves");
  await page.getByRole("tab", { name: "Multi-Curve" }).click();
  await page.getByRole("button", { name: "Build & Validate" }).click();
  await expect(page.getByText(/finished SUCCEEDED/)).toBeVisible({ timeout: 15000 });
  await page.getByRole("tab", { name: "Runs" }).click();
  await expect(page.getByText("2 / 2 within tolerance")).toBeVisible();
  const projection = "clab/v1/local/projection/USD/3M";
  await page.getByLabel("Result component").selectOption(projection);
  const fit = page.getByRole("table", { name: "Repricing by instrument" });
  await expect(fit.locator("tbody tr")).toHaveCount(1);
  await expect(fit).toContainText(projection);
  const href = await page.getByRole("link", { name: "Open saved run" }).getAttribute("href");
  await page.goto(href as string);
  await expect(page.getByLabel("Result component")).toHaveValue(projection);
  await expect(fit).not.toContainText("discount/USD");
  await expect(page.getByRole("table", { name: "Discount factors curve values" })).toContainText(
    projection,
  );
});
