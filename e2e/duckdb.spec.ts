import { test, expect } from "./fixtures";
import { DUCKDB_CONNECTION } from "./fixtures/tauriMock";

async function openDuck(page: import("@playwright/test").Page) {
  await page.goto("/");
  await page.getByTestId(`btn-open-connection-${DUCKDB_CONNECTION.id}`).click();
  await expect(page.getByTestId("workspace-root")).toBeVisible({ timeout: 30_000 });
}

test("new DuckDB connection shows in-memory hint and path field", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("btn-new-connection").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByTestId("conn-engine").selectOption("duckdb");
  await expect(dialog.getByTestId("conn-path")).toBeVisible();
  await expect(dialog.getByTestId("duckdb-memory-hint")).toBeVisible();
  await dialog.getByTestId("conn-path").fill("/tmp/x.duckdb");
  await expect(dialog.getByTestId("duckdb-memory-hint")).toHaveCount(0);
});

test("DuckDB workspace runs a query and explains in text", async ({ page }) => {
  await openDuck(page);
  await expect(page.getByTestId("schema-row-users")).toBeVisible();
  await page.getByTestId("btn-run-query").click();
  await expect(page.getByTestId("result-grid")).toContainText("ok");
  await page.getByRole("button", { name: "Explain" }).click();
  await expect(page.getByTestId("result-grid")).toContainText("SEQ_SCAN");
});

test("DuckDB: Query a file inserts read_parquet SQL", async ({ page }) => {
  await openDuck(page);
  await page.evaluate(() => {
    (window as unknown as { __E2E__: { dialogOpenResult: string } }).__E2E__.dialogOpenResult = "/data/orders.parquet";
  });
  await page.keyboard.press("Control+k");
  await page.getByTestId("command-palette-input").fill("DuckDB");
  await page.getByTestId("command-item-duckdb.query-file").click();
  await expect(page.getByTestId("sql-editor")).toContainText("read_parquet('/data/orders.parquet')");
});
