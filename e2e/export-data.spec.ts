import { test, expect } from "./fixtures";
import { clearInvokes, lastInvokes, openDemoWorkspace, openTableMenu } from "./helpers";

async function openDialog(page: import("@playwright/test").Page) {
  await openDemoWorkspace(page);
  await openTableMenu(page, "users");
  await page.getByRole("menuitem", { name: "Export data…" }).click();
  await expect(page.getByTestId("export-data-dialog")).toBeVisible();
}

test("sidebar Export data shows generated SQL and column checkboxes", async ({ page }) => {
  await openDialog(page);
  await expect(page.getByTestId("export-sql")).toContainText("users");
  await expect(page.getByTestId("export-col-id")).toBeVisible();
  await expect(page.getByTestId("export-col-name")).toBeVisible();
});

test("unchecking a column updates the SQL", async ({ page }) => {
  await openDialog(page);
  await page.getByTestId("export-col-name").click();
  await expect(page.getByTestId("export-sql")).not.toContainText("name");
});

test("format options and SQL dump availability", async ({ page }) => {
  await openDialog(page);
  await expect(page.getByTestId("export-format-sqldump")).toBeEnabled();
  await page.getByTestId("export-format-json").click();
  await expect(page.getByTestId("export-data-dialog")).toContainText(/JSON/);
  await page.getByTestId("export-col-name").click();
  await expect(page.getByTestId("export-format-sqldump")).toBeDisabled();
});

test("editing the SQL marks a custom query and previews rows", async ({ page }) => {
  await openDialog(page);
  await page.getByTestId("export-edit-query").click();
  await page.getByTestId("export-sql").fill("SELECT id, name FROM users WHERE id > 0");
  await expect(page.getByTestId("export-data-dialog")).toContainText("Custom query");
  await page.getByTestId("export-refresh").click();
  await expect(page.getByTestId("export-preview")).toContainText("Ada");
});

test("running a CSV export writes the file", async ({ page }) => {
  await openDialog(page);
  await clearInvokes(page);
  await page.getByTestId("export-run").click();
  await expect.poll(async () => (await lastInvokes(page)).some((i) => i.cmd === "write_text_file")).toBe(true);
  const w = (await lastInvokes(page)).find((i) => i.cmd === "write_text_file")!;
  expect(String(w.args.contents).startsWith("id,name")).toBe(true);
  expect(w.args.path).toBe("/tmp/e2e-export.sql");
});

test("gear menu offers Export data only", async ({ page }) => {
  await openDemoWorkspace(page);
  await page.getByTestId("schema-open-users").click();
  await expect(page.getByTestId("result-grid")).toContainText("Grace");
  // the footer (gear) menu is the last "Table actions" button; the sidebar rows come first
  await page.getByRole("button", { name: "Table actions" }).last().click();
  await expect(page.getByRole("menuitem", { name: "Export data…" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Export whole table" })).toHaveCount(0);
});

test("query result dropdown has Export data", async ({ page }) => {
  await openDemoWorkspace(page);
  await page.getByTestId("btn-run-query").click();
  await page.getByRole("button", { name: "Export / copy result" }).click();
  await expect(page.getByRole("menuitem", { name: "Export data…" })).toBeVisible();
});
