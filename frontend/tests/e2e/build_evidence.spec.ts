import { expect, test } from "@playwright/test";

test("reopens two revisions from history and only shows verified repricing", async ({ page }) => {
  test.setTimeout(60000);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  const build = async () => {
    const pending = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/build-runs"),
    );
    await button("Build & Validate").click();
    const response = await pending;
    expect(response.status()).toBe(202);
    const { id } = await response.json();
    await expect(page.getByText(`Build ${id.slice(0, 8)} finished SUCCEEDED.`)).toBeVisible({
      timeout: 15000,
    });
    await tab("Runs").click();
    return id;
  };
  await page.goto("/curves");
  await button("Load USD example").click();
  const first = await build();
  await button("Pin as baseline").click();
  await tab("Build").click();
  await tab("Normalized").click();
  await page.getByLabel("Quote 4", { exact: true }).fill("0.0351");
  await expect(tab("Normalized")).toBeDisabled();
  await expect(tab("Raw quotes")).toHaveAttribute("aria-selected", "true");
  await expect(button("Build curve")).toBeDisabled();
  const second = await build();
  await button("Zero rates").click();
  const href = await page.getByRole("link", { name: "Open saved run" }).getAttribute("href");
  expect(href).toBe(`/curves/build-runs/${second}?base=${first}&view=zero`);
  await page.reload();
  await tab("Runs").click();
  await expect(page.getByRole("link", { name: second.slice(0, 10) })).toBeVisible();
  await page.goto(href as string);
  await expect(button("Zero rates")).toHaveAttribute("aria-pressed", "true");
  await button("Show build history").click();
  await expect(page.getByRole("link", { name: "Use as baseline" })).toHaveAttribute(
    "href",
    `/curves/build-runs/${second}?base=${first}`,
  );
  if (process.env.DAL_PLAYWRIGHT_TEST_BACKEND === "1") {
    await expect(page.getByText(/solver returned no instrument diagnostics/i)).toBeVisible();
    await expect(button("Export fit CSV")).toHaveCount(0);
  } else {
    await expect(page.getByText("7 / 7 within tolerance")).toBeVisible();
    await expect(page.getByText("+1.000000", { exact: true })).toBeVisible();
    await expect(page.getByText("+0.974124", { exact: true })).toBeVisible();
    await button("Exceptions only").click();
    await expect(page.getByText("No exceptions.")).toBeVisible();
    const download = page.waitForEvent("download");
    await button("Export fit CSV").click();
    const file = await download;
    expect(file.suggestedFilename()).toBe(`${second}-fit.csv`);
    const stream = await file.createReadStream();
    let content = "";
    for await (const chunk of stream) content += chunk.toString();
    expect(content.split("\r\n")).toHaveLength(8);
    expect(content.split("\r\n")[4].split(",")[6]).toBe("0.0351");
  }
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
