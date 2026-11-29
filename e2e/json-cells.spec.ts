import { test, expect } from "./fixtures";
import { clearInvokes, lastInvokes, openDemoWorkspace, setE2eFlags } from "./helpers";

async function openPrefs(page: import("@playwright/test").Page) {
  await openDemoWorkspace(page);
  await page.getByTestId("schema-open-prefs").click();
  await expect(page.getByTestId("json-cell-btn").first()).toBeVisible();
}

test("table view: JSON column is fixed width with an open button, modal folds big blocks", async ({ page }) => {
  await openPrefs(page);
  const btn = page.getByTestId("json-cell-btn").first();
  const hdr = page.getByRole("columnheader", { name: /prefs/ });
  const box = await hdr.boundingBox();
  expect(box!.width).toBeLessThan(260);

  await expect(btn).toHaveCSS("opacity", "0");
  await btn.locator("xpath=ancestor::td").hover();
  await expect(btn).toHaveCSS("opacity", "1");
  await btn.click();
  const dlg = page.getByTestId("json-cell-dialog");
  await expect(dlg).toBeVisible();
  const ed = page.getByTestId("json-cell-editor");
  await expect(ed).toContainText('"theme": "dark"');
  await expect(ed).not.toContainText("deep-item-30");
  await expect(ed.locator(".cm-foldPlaceholder").first()).toBeVisible();

  await page.getByTestId("json-cell-expand").click();
  await expect(ed).toContainText("deep-item-0");
  await page.getByTestId("json-cell-collapse").click();
  await expect(ed).not.toContainText("deep-item-0");

  await clearInvokes(page);
  await page.getByTestId("json-cell-copy").click();
  await expect.poll(async () =>
    JSON.stringify((await lastInvokes(page)).filter((c) => c.cmd === "write_clipboard")),
  ).toContain("deep-item-59");
});

test("JSON view: JSON cell is a nested object and the big block is collapsed", async ({ page }) => {
  await openPrefs(page);
  await page.getByRole("button", { name: "JSON", exact: true }).click();
  const v = page.getByTestId("json-result-view");
  await expect(v).toContainText('"theme": "light"');
  await expect(v).not.toContainText('\\"theme\\"');
  await expect(v).not.toContainText("deep-item-30");
  await expect(v.locator(".cm-foldPlaceholder").first()).toBeVisible();
});

test("modal search reveals a match inside a collapsed block", async ({ page }) => {
  await openPrefs(page);
  const btn = page.getByTestId("json-cell-btn").first();
  await btn.locator("xpath=ancestor::td").hover();
  await btn.click();
  const ed = page.getByTestId("json-cell-editor");
  await expect(ed).not.toContainText("deep-item-45");
  await page.getByTestId("json-cell-search").fill("deep-item-45");
  await expect(page.getByTestId("json-cell-search-count")).toContainText("1 / 1");
  await expect(ed).toContainText("deep-item-45");
  await page.getByTestId("json-cell-search").press("Escape");
  await expect(page.getByTestId("json-cell-search")).toHaveValue("");
  await expect(page.getByTestId("json-cell-dialog")).toBeVisible();
});

test("modal search stays responsive on a ~2MB document", async ({ page }) => {
  await openDemoWorkspace(page);
  await setE2eFlags(page, { hugePrefs: true });
  await page.getByTestId("schema-open-prefs").click();
  const btn = page.getByTestId("json-cell-btn").first();
  await btn.locator("xpath=ancestor::td").hover();
  const t0 = Date.now();
  await btn.click();
  await expect(page.getByTestId("json-cell-editor")).toContainText("rows");
  const tOpen = Date.now() - t0;
  const t1 = Date.now();
  await page.getByTestId("json-cell-search").fill("a");
  await expect(page.getByTestId("json-cell-search-count")).toContainText("10,000+");
  const tSearch = Date.now() - t1;
  const t2 = Date.now();
  for (let i = 0; i < 5; i++) {
    await page.getByTestId("json-cell-search-next").click();
    await page.getByTestId("json-cell-search-prev").click();
  }
  const tNav = Date.now() - t2;
  console.log("2MB search ms: open", tOpen, "type+count", tSearch, "10x nav", tNav);
  expect(tSearch).toBeLessThan(5000);
  expect(tNav).toBeLessThan(10000);
});
