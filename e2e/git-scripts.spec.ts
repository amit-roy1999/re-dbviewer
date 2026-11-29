import { test, expect } from "./fixtures";
import { openDemoWorkspace } from "./helpers";

async function openGit(page: import("@playwright/test").Page, flags = "{}") {
  await page.addInitScript(() => {
    localStorage.setItem("re-dbviewer:preferences", JSON.stringify({ scriptsFolder: "/tmp/scripts" }));
  });
  await openDemoWorkspace(page);
  await page.evaluate((f) => {
    (window as any).__E2E__.flags = JSON.parse(f);
  }, flags);
  await page.getByTestId("menubar-tools").click();
  await page.getByRole("menuitem", { name: /Git: Scripts/ }).click();
  await expect(page.getByTestId("git-panel")).toBeVisible();
}

test("status list, stage, diff, commit", async ({ page }) => {
  await openGit(page);
  await expect(page.getByTestId("git-file-reports/a.sql")).toBeVisible();
  await expect(page.getByTestId("git-ahead-behind")).toContainText("1");
  await page.getByTestId("git-file-reports/a.sql").click();
  await expect(page.getByTestId("git-diff")).toContainText("+select 2;");
  await expect(page.getByTestId("git-commit")).toBeDisabled();
  await page.getByTestId("git-stage-reports/a.sql").click();
  await page.getByTestId("git-commit-msg").fill("update report");
  await page.getByTestId("git-commit").click();
  await expect(page.getByText(/Committed abc1234/)).toBeVisible();
  await expect(page.getByTestId("git-file-reports/a.sql")).toHaveCount(0);
});

test("init for non-repo", async ({ page }) => {
  await openGit(page, '{"gitNotRepo":true}');
  await page.getByTestId("git-init").click();
  await expect(page.getByText("No changes.")).toBeVisible();
});
