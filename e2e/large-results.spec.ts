import { test, expect } from "./fixtures";
import { lastInvokes, openDemoWorkspace, setE2eFlags } from "./helpers";

async function setSql(page: import("@playwright/test").Page, sql: string) {
  await page.getByTestId("sql-editor").locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(sql);
}

async function scrollGridToEnd(page: import("@playwright/test").Page) {
  await page.getByTestId("result-grid").evaluate((root) => {
    for (const el of root.querySelectorAll<HTMLElement>("*")) {
      if (el.scrollHeight > el.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(el).overflowY)) el.scrollTop = 1e9;
    }
  });
}

const rowsSel = "[data-testid=result-grid] tbody tr";

async function enableStream(page: import("@playwright/test").Page, cap?: number) {
  await page.evaluate((c) => {
    const k = "re-dbviewer:preferences";
    const cur = JSON.parse(localStorage.getItem(k) || "{}");
    localStorage.setItem(k, JSON.stringify({ ...cur, streamResults: true, ...(c ? { resultRowCap: c } : {}) }));
  }, cap);
}

test("Preferences toggle for streaming exists", async ({ page }) => {
  await openDemoWorkspace(page);
  await page.getByTestId("menubar-file").click();
  await page.getByRole("menuitem", { name: /Preferences/i }).click();
  await expect(page.locator("#pref-stream-results")).toBeVisible();
  await expect(page.locator("#pref-result-row-cap")).toBeVisible();
});

test("streamed big result is virtualized and scrolls to the end", async ({ page }) => {
  await openDemoWorkspace(page);
  await enableStream(page);
  await setE2eFlags(page, { bigRows: 50000 });
  await setSql(page, "SELECT * FROM big");
  await page.getByTestId("btn-run-query").click();
  await expect(page.getByTestId("result-grid")).toContainText("name1");
  await expect(page.getByTestId("workspace-status")).toContainText(/50,?000 rows/, { timeout: 20000 });
  expect(await page.locator(rowsSel).count()).toBeLessThan(150);
  await scrollGridToEnd(page);
  await expect(page.getByTestId("result-grid")).toContainText("name50000");
});

test("row cap shows the limit banner", async ({ page }) => {
  await openDemoWorkspace(page);
  await enableStream(page, 10000);
  await setE2eFlags(page, { bigRows: 50000 });
  await setSql(page, "SELECT * FROM big");
  await page.getByTestId("btn-run-query").click();
  await expect(page.getByText("Showing first 10,000 rows (row limit reached)")).toBeVisible({ timeout: 20000 });
});

test("Stop during a slow stream shows the stopped banner", async ({ page }) => {
  await openDemoWorkspace(page);
  await enableStream(page);
  await setE2eFlags(page, { bigRows: 50000, slowStream: 300 });
  await setSql(page, "SELECT * FROM big");
  await page.getByTestId("btn-run-query").click();
  await expect(page.getByRole("status").filter({ hasText: "Streaming" })).toBeVisible({ timeout: 10000 });
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Stopped — [\d,]+ rows loaded/ })).toBeVisible({ timeout: 10000 });
  expect((await lastInvokes(page)).some((i) => i.cmd === "cancel_query")).toBe(true);
});

test("data tab Load more appends pages", async ({ page }) => {
  await openDemoWorkspace(page);
  await setE2eFlags(page, { bigPreview: 300 });
  await page.getByTestId("schema-open-users").click();
  await expect(page.getByTestId("result-grid")).toContainText("row1");
  await expect(async () => {
    await scrollGridToEnd(page);
    await expect(page.getByTestId("result-grid")).toContainText("row300", { timeout: 1000 });
  }).toPass({ timeout: 10000 });
});
