/**
 * Records the README feature-tour video (docs/media/tour-raw.webm), then rebuild the GIF/MP4 with ffmpeg:
 *   DEMO_VIDEO=1 npx playwright test e2e/demo-tour-video.spec.ts --workers=1
 * Skipped unless DEMO_VIDEO=1 so normal runs do not record.
 */
import { test, expect } from "./fixtures";
import { openDemoWorkspace, setE2eFlags } from "./helpers";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MEDIA = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "docs", "media");

test.use({ viewport: { width: 1280, height: 800 }, video: { mode: "on", size: { width: 1280, height: 800 } } });
test.skip(!process.env.DEMO_VIDEO, "set DEMO_VIDEO=1 to record");

test("record feature tour", async ({ page }) => {
  test.setTimeout(180_000);
  const beat = (ms = 1500) => page.waitForTimeout(ms);

  await page.goto("/");
  await expect(page.getByTestId("home-root")).toBeVisible();
  await beat(2000);

  await openDemoWorkspace(page);
  await page.getByTestId("schema-open-users").click();
  await expect(page.getByTestId("result-grid")).toBeVisible();
  await beat(2000);

  // JSON column: hover button → searchable modal
  await page.getByTestId("schema-open-prefs").click();
  const jsonBtn = page.getByTestId("json-cell-btn").first();
  await jsonBtn.locator("xpath=ancestor::td").hover();
  await beat(800);
  await jsonBtn.click();
  await expect(page.getByTestId("json-cell-dialog")).toBeVisible();
  await beat(2500);
  await page.keyboard.press("Escape");
  await beat(600);

  // Visual Query Builder: graph → click a relation box → SQL
  await setE2eFlags(page, { vqb: true });
  await page.getByTestId("menubar-tools").click();
  await page.getByRole("menuitem", { name: /Visual Query Builder/i }).click();
  await expect(page.getByTestId("visual-query-builder")).toBeVisible();
  await page.getByTestId("vqb-root-table").selectOption("demo.users");
  await beat(1500);
  await page.getByTestId("vqb-graph").locator('[data-kind="ghost"]', { hasText: /orders/ }).first().click();
  await beat(2500);
  await expect(async () => {
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("visual-query-builder")).toHaveCount(0, { timeout: 500 });
  }).toPass();

  // Visualize Data: SQL → aggregate → chart
  await page.getByTestId("menubar-tools").click();
  await page.getByRole("menuitem", { name: /Visualize Data/i }).click();
  await page.getByTestId("visualize-source-sql").click();
  await page.getByTestId("visualize-sql").fill("SELECT region, total FROM orders");
  await beat(1200);
  await page.getByTestId("visualize-run-sql").click();
  await beat(1200);
  await page.getByTestId("visualize-agg-fn").selectOption("sum");
  await page.getByTestId("visualize-agg-sort").selectOption("y-desc");
  await beat(1200);
  await page.getByRole("button", { name: /3\.\s*Preview/i }).click();
  await expect(page.getByTestId("visualize-chart-host").locator("canvas")).toBeVisible();
  await beat(3000);
  await page.keyboard.press("Escape").catch(() => {});

  // MCP server
  await page.getByTestId("menubar-tools").click();
  await page.getByRole("menuitem", { name: /MCP/ }).click();
  await expect(page.getByTestId("mcp-dialog")).toBeVisible();
  await beat(2500);

  const video = page.video()!;
  await page.close();
  fs.copyFileSync(await video.path(), path.join(MEDIA, "tour-raw.webm"));
});
