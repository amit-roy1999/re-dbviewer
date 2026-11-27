import { test, expect } from "./fixtures";
import { clearInvokes, lastInvokes, openDemoWorkspace } from "./helpers";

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

const nameHeader = (page: import("@playwright/test").Page) =>
  page.getByRole("columnheader", { name: /name/i }).first();

test("column header menu lists sort, layout, hide, filter and whole-table copy", async ({ page }) => {
  await openNameMenu(page);
  for (const name of [
    "Sort ascending",
    "Sort descending",
    "Reset layout",
    'Hide "name"',
    "Filter by this column",
    "Copy all values in table…",
  ]) {
    await expect(page.getByRole("menuitem", { name })).toBeVisible();
  }
});

test("sort ascending reloads the table sorted", async ({ page }) => {
  await openNameMenu(page);
  await clearInvokes(page);
  await page.getByRole("menuitem", { name: "Sort ascending" }).click();
  await expect
    .poll(async () => (await lastInvokes(page)).filter((i) => i.cmd === "preview_table").pop()?.args.sort)
    .toEqual({ column: "name", desc: false });
});

test("hide column and show all columns", async ({ page }) => {
  await openNameMenu(page);
  await page.getByRole("menuitem", { name: 'Hide "name"' }).click();
  await expect(nameHeader(page)).toHaveCount(0);
  await page.getByRole("columnheader", { name: /id/i }).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Show all columns (1 hidden)" }).click();
  await expect(nameHeader(page)).toBeVisible();
});

test("filter by this column focuses the value input", async ({ page }) => {
  await openNameMenu(page);
  await page.getByRole("menuitem", { name: "Filter by this column" }).click();
  await expect(page.getByPlaceholder("Enter Value")).toBeFocused();
  await expect(page.getByRole("combobox").filter({ has: page.locator('option[value="name"]') }).first()).toHaveValue("name");
});

test("resize all columns to fixed width", async ({ page }) => {
  await openNameMenu(page);
  await page.getByRole("menuitem", { name: "Resize all columns to fixed width" }).click();
  await expect
    .poll(async () => (await nameHeader(page).boundingBox())?.width ?? 0)
    .toBeGreaterThan(158);
  expect((await nameHeader(page).boundingBox())!.width).toBeLessThan(162);
});

test("copy all values in table opens the whole-table dialog with export", async ({ page }) => {
  await openNameMenu(page);
  await page.getByRole("menuitem", { name: "Copy all values in table…" }).click();
  const dialog = page.getByTestId("column-copy-dialog");
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("copy-source-all")).toHaveAttribute("aria-pressed", "true");
  await expect(dialog).toContainText("3 values");
  for (const id of ["text", "csv", "xlsx"]) {
    await expect(page.getByTestId(`column-export-${id}`)).toBeVisible();
  }
});

test("Set as NULL issues an UPDATE ... = NULL", async ({ page }) => {
  await openDemoWorkspace(page);
  await page.getByTestId("schema-open-users").click();
  await expect(page.getByTestId("result-grid")).toContainText("Grace");
  await page.getByRole("cell", { name: "Grace" }).click({ button: "right" });
  await clearInvokes(page);
  await page.getByRole("menuitem", { name: "Set as NULL" }).click();
  await expect
    .poll(async () =>
      (await lastInvokes(page)).some(
        (i) => i.cmd === "run_sql" && /^UPDATE .* SET .*name.* = NULL WHERE/i.test(String(i.args.sql)),
      ),
    )
    .toBe(true);
});
