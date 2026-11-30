import { test, expect } from "./fixtures";

async function engines(page: import("@playwright/test").Page, flags: Record<string, boolean>) {
  await page.addInitScript((f) => Object.assign((window as unknown as { __E2E__: { flags: object } }).__E2E__.flags, f), flags);
  await page.goto("/");
  await page.getByTestId("btn-new-connection").click();
  const sel = page.getByTestId("conn-engine");
  await expect(sel).toBeVisible();
  return sel.locator("option").allTextContents();
}

test("DuckDB is offered when the build includes it", async ({ page }) => {
  expect(await engines(page, {})).toContain("DuckDB");
});

test("DuckDB is hidden when the build lacks the optional feature", async ({ page }) => {
  const list = await engines(page, { noDuckdb: true });
  expect(list).not.toContain("DuckDB");
  expect(list).toContain("SQLite");
});
