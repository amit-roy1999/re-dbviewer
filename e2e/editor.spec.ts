import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { openDemoWorkspace } from "./helpers";

async function setSql(page: Page, sql: string) {
  const editor = page.getByTestId("sql-editor").locator(".cm-content");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(sql);
}

test("failed run shows banner and inline marker; valid run clears it", async ({ page }) => {
  await openDemoWorkspace(page);
  await setSql(page, "SELECT * FORM users");
  await page.getByTestId("btn-run-query").click();
  await expect(page.getByTestId("workspace-status")).toContainText(/syntax/i);
  await expect(page.locator(".cm-lintRange-error").first()).toBeVisible();
  await setSql(page, "SELECT * FROM users");
  await page.getByTestId("btn-run-query").click();
  await expect(page.getByTestId("result-grid")).toBeVisible();
  await expect(page.locator(".cm-lintRange-error")).toHaveCount(0);
});

test("results orientation toggle changes layout and persists", async ({ page }) => {
  await openDemoWorkspace(page);
  await page.getByTestId("btn-run-query").click();
  await expect(page.getByTestId("result-grid")).toBeVisible();
  const placed = async () => {
    const e = await page.getByTestId("sql-editor").boundingBox();
    const g = await page.getByTestId("result-grid").boundingBox();
    return { e: e!, g: g! };
  };
  let p = await placed();
  expect(p.g.y).toBeGreaterThanOrEqual(p.e.y + p.e.height - 1);
  await page.getByTestId("results-orientation-toggle").first().click();
  await expect
    .poll(async () => {
      const q = await placed();
      return q.g.x >= q.e.x + q.e.width - 1;
    })
    .toBe(true);
  expect(await page.evaluate(() => localStorage.getItem("re-dbviewer:results-orientation"))).toBe("right");
  await openDemoWorkspace(page);
  await page.getByTestId("btn-run-query").click();
  await expect(page.getByTestId("result-grid")).toBeVisible();
  p = await placed();
  expect(p.g.x).toBeGreaterThanOrEqual(p.e.x + p.e.width - 1);
});

test("pinned result compares side by side", async ({ page }) => {
  await openDemoWorkspace(page);
  await setSql(page, "SELECT * FROM users");
  await page.getByTestId("btn-run-query").click();
  await expect(page.getByTestId("result-grid")).toBeVisible();
  await page.getByRole("button", { name: "Pin result" }).click();
  await page.getByRole("button", { name: "Compare side by side" }).click();
  await expect(page.getByTestId("pinned-pane")).toContainText("SELECT * FROM users");
  await page.getByTestId("pinned-pane-close").click();
  await expect(page.getByTestId("pinned-pane")).toHaveCount(0);
});

test("typed query text is restored after reload", async ({ page }) => {
  await openDemoWorkspace(page);
  const text = "SELECT 'restore_me' AS x";
  await setSql(page, text);
  await expect
    .poll(() =>
      page.evaluate(() =>
        Object.keys(localStorage)
          .filter((k) => k.startsWith("re-dbviewer.query-tabs.v2."))
          .map((k) => localStorage.getItem(k))
          .join(""),
      ),
    )
    .toContain("restore_me");
  await page.reload();
  await openDemoWorkspace(page);
  await expect(page.getByTestId("sql-editor").locator(".cm-content")).toContainText("restore_me");
});

test("autocomplete suggests tables", async ({ page }) => {
  await openDemoWorkspace(page);
  const editor = page.getByTestId("sql-editor").locator(".cm-content");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Delete");
  await page.keyboard.type("SELECT * FROM us");
  await expect(
    page.locator(".cm-tooltip-autocomplete [role=option]", { hasText: "users" }).first(),
  ).toBeVisible();
});

test("preferences has the live syntax check switch", async ({ page }) => {
  await openDemoWorkspace(page);
  await page.keyboard.press("ControlOrMeta+,");
  await expect(page.getByText("Live SQL syntax check")).toBeVisible();
});
