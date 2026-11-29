import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { clearInvokes, lastInvokes, openDemoWorkspace } from "./helpers";

async function openViz(page: Page) {
  await openDemoWorkspace(page);
  await page.getByTestId("menubar-tools").click();
  await page.getByRole("menuitem", { name: /Visualize Data/i }).click();
  await expect(page.getByTestId("visualize-data")).toBeVisible();
}

async function runSql(page: Page, sql = "SELECT region, total FROM orders") {
  await page.getByTestId("visualize-source-sql").click();
  await page.getByTestId("visualize-sql").fill(sql);
  await page.getByTestId("visualize-run-sql").click();
  await expect(page.getByTestId("visualize-agg")).toBeVisible();
}

const sqls = async (page: Page) => (await lastInvokes(page)).filter((c) => c.cmd === "run_sql").map((c) => String(c.args.sql));

test("SQL source: aggregate with sort and top N runs GROUP BY in the database", async ({ page }) => {
  await openViz(page);
  await runSql(page);
  await page.getByTestId("visualize-agg-fn").selectOption("sum");
  await page.getByTestId("visualize-agg-sort").selectOption("y-desc");
  await page.getByTestId("visualize-agg-topn").fill("2");
  await clearInvokes(page);
  await page.getByRole("button", { name: /3\.\s*Preview/i }).click();
  await expect(page.getByTestId("visualize-chart-host")).toBeVisible();
  await expect.poll(async () => (await sqls(page)).some((s) => /GROUP BY/.test(s) && /SUM\(/.test(s) && /DESC/.test(s) && /LIMIT 2/.test(s))).toBe(true);
  const agg = (await sqls(page)).find((s) => /GROUP BY/.test(s))!;
  expect(agg).toContain("FROM (\nSELECT region, total FROM orders\n) AS _v");
});

test("histogram asks for min/max first and buckets with FLOOR", async ({ page }) => {
  await openViz(page);
  await runSql(page, "SELECT total FROM orders");
  await page.getByTestId("visualize-agg-fn").selectOption("count");
  await page.getByTestId("visualize-agg-bucket").selectOption("bin");
  await clearInvokes(page);
  await page.getByRole("button", { name: /3\.\s*Preview/i }).click();
  await expect.poll(async () => (await sqls(page)).some((s) => /FLOOR\(/.test(s))).toBe(true);
  expect((await sqls(page)).some((s) => /^SELECT MIN\(/.test(s))).toBe(true);
});

test("only SELECT queries can be charted", async ({ page }) => {
  await openViz(page);
  await page.getByTestId("visualize-source-sql").click();
  await page.getByTestId("visualize-sql").fill("DELETE FROM orders");
  await page.getByTestId("visualize-run-sql").click();
  await expect(page.getByText(/only select/i)).toBeVisible();
});

test("chart options, PNG / SVG / CSV export and auto refresh", async ({ page }) => {
  await openViz(page);
  await runSql(page);
  await page.getByTestId("visualize-agg-fn").selectOption("sum");
  await page.getByTestId("visualize-options").locator("summary").click();
  await page.getByTestId("visualize-opt-title").fill("Sales");
  await page.getByRole("button", { name: /3\.\s*Preview/i }).click();
  await expect(page.getByTestId("visualize-chart-host").locator("canvas")).toBeVisible();
  await clearInvokes(page);
  await page.getByTestId("visualize-export-png").click();
  await expect.poll(async () => (await lastInvokes(page)).some((c) => c.cmd === "write_bytes_file")).toBe(true);
  await page.getByTestId("visualize-export-svg").click();
  await expect.poll(async () => (await lastInvokes(page)).some((c) => c.cmd === "write_text_file" && /<svg/.test(String(c.args.contents)))).toBe(true);
  await page.getByTestId("visualize-export-csv").click();
  await expect.poll(async () => (await lastInvokes(page)).some((c) => c.cmd === "write_text_file" && /^[^,\n]+,sum\(/.test(String(c.args.contents)))).toBe(true);
  await clearInvokes(page);
  await page.getByTestId("visualize-auto-refresh").selectOption("10");
  await page.getByTestId("visualize-refresh").click();
  await expect.poll(async () => (await sqls(page)).length).toBeGreaterThan(1);
});

test("Visual Query Builder → Visualize opens a chart tab with its SQL", async ({ page }) => {
  await openDemoWorkspace(page);
  await page.getByTestId("menubar-tools").click();
  await page.getByRole("menuitem", { name: /Visual Query Builder/i }).click();
  await expect(page.getByTestId("vqb-sql")).toContainText("SELECT");
  await clearInvokes(page);
  await page.getByTestId("vqb-visualize").click();
  await expect(page.getByTestId("visualize-tab-pane")).toBeVisible();
  await expect(page.getByTestId("visualize-agg")).toBeVisible();
  expect((await sqls(page)).some((s) => /_rdbviz_src/.test(s))).toBe(true);
});
