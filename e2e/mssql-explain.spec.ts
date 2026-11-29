import { test, expect } from "./fixtures";
import { MSSQL_CONNECTION } from "./fixtures/tauriMock";

test("SQL Server Explain shows plan tree and missing-index note", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId(`btn-open-connection-${MSSQL_CONNECTION.id}`).click();
  await expect(page.getByTestId("workspace-root")).toBeVisible();
  const editor = page.getByTestId("sql-editor").locator(".cm-content");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("SELECT id, total FROM dbo.orders WHERE status = 1");
  await page.getByRole("button", { name: "Explain" }).click();
  await page.getByRole("button", { name: "Visual" }).click();
  await expect(page.getByText("Clustered Index Scan").first()).toBeAttached();
  const note = page.getByTestId("mssql-missing-index");
  await expect(note).toContainText("Missing index suggestions (1)");
  await expect(note).toContainText("orders");
  await note.getByRole("button", { name: /Insert in editor/ }).click();
  await expect(page.getByTestId("sql-editor")).toContainText("CREATE");
  await expect(page.getByTestId("sql-editor")).toContainText("INDEX");
});
