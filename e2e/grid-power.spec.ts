import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";
import { clearInvokes, lastInvokes, openDemoWorkspace } from "./helpers";

const cell = (page: Page, row: number, col: number) =>
  page.locator(`[data-row="${row}"][data-col="${col}"]`);

async function openUsers(page: Page) {
  await openDemoWorkspace(page);
  await page.getByTestId("schema-open-users").click();
  await expect(page.getByTestId("result-grid")).toContainText("Grace");
}

test("click selects a cell, shift-click extends the range", async ({ page }) => {
  await openUsers(page);
  await cell(page, 0, 1).click();
  await expect(cell(page, 0, 1)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("grid-sel")).toContainText("1×1");
  await cell(page, 1, 1).click({ modifiers: ["Shift"] });
  await expect(page.getByTestId("grid-sel")).toContainText("2×1");
  await expect(page.getByTestId("grid-agg-count")).toContainText("2");
});

test("# column click selects the whole row", async ({ page }) => {
  await openUsers(page);
  await page.getByTestId("row-header-1").click();
  await expect(page.getByTestId("row-header-1")).toHaveClass(/bg-primary/);
});

test("arrow keys move the active cell", async ({ page }) => {
  await openUsers(page);
  await cell(page, 0, 0).click();
  await expect(page.getByTestId("grid-sel")).toContainText("1×1");
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, 1, 0)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowRight");
  await expect(cell(page, 1, 1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Shift+ArrowUp");
  await expect(page.getByTestId("grid-sel")).toContainText("2×1");
});

test("record panel shows the active row and navigates", async ({ page }) => {
  await openUsers(page);
  await cell(page, 0, 1).click();
  await page.getByTestId("btn-grid-record").click();
  const panel = page.getByTestId("record-panel");
  await expect(panel).toBeVisible();
  await expect(page.getByTestId("record-field-name")).toHaveValue("Ada");
  await page.getByTestId("record-next").click();
  await expect(page.getByTestId("record-field-name")).toHaveValue("Grace");
  await page.getByTestId("record-prev").click();
  await expect(page.getByTestId("record-field-name")).toHaveValue("Ada");
});

test("value panel shows the active cell and opens from the context menu", async ({ page }) => {
  await openUsers(page);
  await cell(page, 0, 1).click();
  await page.getByTestId("btn-grid-value").click();
  await expect(page.getByTestId("value-panel")).toBeVisible();
  await expect(page.getByTestId("value-text")).toHaveValue("Ada");
  await page.getByTestId("grid-panel-close").click();
  await expect(page.getByTestId("value-panel")).toHaveCount(0);
  await cell(page, 1, 1).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open in value panel" }).click();
  await expect(page.getByTestId("value-text")).toHaveValue("Grace");
});

test("Ctrl+C copies the selected range as TSV", async ({ page }) => {
  await openUsers(page);
  await clearInvokes(page);
  await cell(page, 0, 0).click();
  await cell(page, 1, 1).click({ modifiers: ["Shift"] });
  await page.keyboard.press("Control+C");
  await expect
    .poll(async () => {
      const calls = (await lastInvokes(page)).filter((c) => c.cmd === "write_clipboard");
      return String(calls[calls.length - 1]?.args.text ?? "");
    })
    .toContain("Ada");
  const calls = (await lastInvokes(page)).filter((c) => c.cmd === "write_clipboard");
  const text = String(calls[calls.length - 1].args.text);
  expect(text).toContain("\t");
  expect(text).toContain("Grace");
});
