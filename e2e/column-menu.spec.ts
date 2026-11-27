import { test, expect } from "./fixtures";
import { openDemoWorkspace } from "./helpers";

async function openNameMenu(page: import("@playwright/test").Page) {
  await openDemoWorkspace(page);
  await page.getByTestId("schema-open-users").click();
  await expect(page.getByTestId("result-grid")).toContainText("Grace");
  await page.getByRole("columnheader", { name: /name/i }).first().click({ button: "right" });
}

test("column header menu lists copy and unique actions", async ({ page }) => {
  await openNameMenu(page);
  for (const name of ["Copy values", "Copy as statement", "Custom copy…", "Show unique values…"]) {
    await expect(page.getByRole("menuitem", { name })).toBeVisible();
  }
});

test("custom copy dialog preview changes with preset", async ({ page }) => {
  await openNameMenu(page);
  await page.getByRole("menuitem", { name: "Custom copy…" }).click();
  await expect(page.getByTestId("column-copy-dialog")).toBeVisible();
  const preview = page.getByTestId("column-copy-preview");
  const before = await preview.innerText();
  await page.getByRole("button", { name: "Comma separated", exact: true }).click();
  await expect(preview).not.toHaveText(before);
});

test("unique values dialog lists counts, searches and adds a filter", async ({ page }) => {
  await openNameMenu(page);
  await page.getByRole("menuitem", { name: "Show unique values…" }).click();
  const rows = page.getByTestId("unique-value-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("Ada");
  await expect(rows.first()).toContainText("3");
  await page.getByTestId("unique-values-search").fill("Gra");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Grace");
  await rows.first().getByRole("button", { name: /add as filter/i }).click();
  await expect(rows).toHaveCount(0);
  await expect(page.getByPlaceholder("Enter Value")).toHaveValue("Grace");
});
