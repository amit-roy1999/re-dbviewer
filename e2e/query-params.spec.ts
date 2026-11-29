import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { clearInvokes, lastInvokes, openDemoWorkspace } from "./helpers";

async function setSql(page: Page, sql: string) {
  const editor = page.getByTestId("sql-editor").locator(".cm-content");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(sql);
}

async function runSqls(page: Page): Promise<string[]> {
  return (await lastInvokes(page))
    .filter((i) => i.cmd === "run_sql")
    .map((i) => String(i.args.sql));
}

test("parameter dialog substitutes the typed value and runs", async ({ page }) => {
  await openDemoWorkspace(page);
  await setSql(page, "SELECT * FROM users WHERE id = :id");
  await clearInvokes(page);
  await page.getByTestId("btn-run-query").click();
  await expect(page.getByTestId("query-params-dialog")).toBeVisible();
  await page.getByTestId("param-value-id").fill("2");
  await page.getByTestId("param-submit").click();
  await expect(page.getByTestId("query-params-dialog")).toHaveCount(0);
  await expect.poll(() => runSqls(page)).toContain("SELECT * FROM users WHERE id = 2");
});

test("Esc cancels and nothing runs", async ({ page }) => {
  await openDemoWorkspace(page);
  await setSql(page, "SELECT * FROM users WHERE id = :id");
  await clearInvokes(page);
  await page.getByTestId("btn-run-query").click();
  await expect(page.getByTestId("query-params-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("query-params-dialog")).toHaveCount(0);
  await expect(page.getByTestId("workspace-status")).toContainText("Cancelled");
  expect(await runSqls(page)).toEqual([]);
});

test("SQL without parameters runs with no dialog", async ({ page }) => {
  await openDemoWorkspace(page);
  await setSql(page, "SELECT ':x', a::text FROM t");
  await clearInvokes(page);
  await page.getByTestId("btn-run-query").click();
  await expect.poll(() => runSqls(page)).toContain("SELECT ':x', a::text FROM t");
  await expect(page.getByTestId("query-params-dialog")).toHaveCount(0);
});

test("preference off disables detection", async ({ page }) => {
  await openDemoWorkspace(page);
  await page.evaluate(() => {
    const k = "re-dbviewer:preferences";
    const cur = JSON.parse(localStorage.getItem(k) ?? "{}");
    localStorage.setItem(k, JSON.stringify({ ...cur, queryParams: false }));
  });
  await setSql(page, "SELECT * FROM users WHERE id = :id");
  await clearInvokes(page);
  await page.getByTestId("btn-run-query").click();
  await expect.poll(() => runSqls(page)).toContain("SELECT * FROM users WHERE id = :id");
  await expect(page.getByTestId("query-params-dialog")).toHaveCount(0);
});

test("NULL switch substitutes NULL", async ({ page }) => {
  await openDemoWorkspace(page);
  await setSql(page, "SELECT * FROM users WHERE id = :id");
  await clearInvokes(page);
  await page.getByTestId("btn-run-query").click();
  await page.getByTestId("param-null-id").click();
  await page.getByTestId("param-submit").click();
  await expect.poll(() => runSqls(page)).toContain("SELECT * FROM users WHERE id = NULL");
});
