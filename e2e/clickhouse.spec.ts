import { test, expect } from "./fixtures";
import { CLICKHOUSE_CONNECTION } from "./fixtures/tauriMock";

test("ClickHouse form defaults to port 8123 and 8443 with a clickhouses:// URL", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("btn-new-connection").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByTestId("conn-engine").selectOption("clickhouse");
  const port = dialog.locator('input[type="number"]').first();
  await expect(port).toHaveValue("8123");
  const url = dialog.locator("#conn-url");
  await url.fill("clickhouses://default@127.0.0.1/app_demo");
  await url.press("Enter");
  await expect(port).toHaveValue("8443");
  await dialog.getByTestId("tls-section").click();
  await expect(dialog.getByTestId("ssl-mode")).toHaveValue("require");
});

test("ClickHouse workspace: explain text, unordered hint, no DDL/transactions", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId(`btn-open-connection-${CLICKHOUSE_CONNECTION.id}`).click();
  await expect(page.getByTestId("workspace-root")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Begin" })).toHaveCount(0);
  await page.getByRole("button", { name: "New object" }).click();
  await expect(page.getByRole("menuitem", { name: "New table", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Explain" }).click();
  await expect(page.getByTestId("result-grid")).toContainText("ReadFromMergeTree");
  await page.getByTestId("schema-open-users").click();
  await expect(page.getByTestId("ch-unordered-hint")).toBeVisible();
});
