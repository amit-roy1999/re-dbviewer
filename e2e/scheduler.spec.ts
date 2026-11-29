import { test, expect } from "./fixtures";
import { openDemoWorkspace } from "./helpers";

async function openScheduler(page: import("@playwright/test").Page) {
  await openDemoWorkspace(page);
  await page.getByTestId("menubar-tools").click();
  await page.getByRole("menuitem", { name: /Scheduler/ }).click();
  await expect(page.getByTestId("scheduler-dialog")).toBeVisible();
}

test("create interval export job, run now, history and toast", async ({ page }) => {
  await openScheduler(page);
  await expect(page.getByTestId("sched-banner")).toContainText("only while");
  await page.getByTestId("sched-new").click();
  await page.getByTestId("sched-name").fill("Nightly export");
  await page.getByTestId("sched-kind").selectOption("export");
  await page.getByTestId("sched-when").selectOption("interval");
  await page.getByTestId("sched-minutes").fill("30");
  await page.getByTestId("sched-output-dir").fill("/tmp/out");
  await page.getByTestId("sched-sql").fill("select * from users");
  await page.getByTestId("sched-save").click();
  await expect(page.locator('[data-testid^="sched-job-row-"]')).toContainText("Nightly export");
  await expect(page.locator('[data-testid^="sched-job-row-"]')).toContainText("30");
  await page.getByTestId("sched-run-now").click();
  await expect(page.locator('li[data-testid^="sched-run-"]').first()).toContainText("ok");
  await expect(page.getByText(/Scheduled job finished/)).toBeVisible();
});

test("weekly schedule text", async ({ page }) => {
  await openScheduler(page);
  await page.getByTestId("sched-new").click();
  await page.getByTestId("sched-name").fill("Weekly dump");
  await page.getByTestId("sched-when").selectOption("weekly");
  await page.getByTestId("sched-day-2").click();
  await page.getByTestId("sched-save").click();
  await expect(page.locator('[data-testid^="sched-job-row-"]')).toContainText(/Mon.*Wed|Wed/);
});

test("write queries need confirmation, SQL edit resets it", async ({ page }) => {
  await openScheduler(page);
  await page.getByTestId("sched-new").click();
  await page.getByTestId("sched-name").fill("Cleanup");
  await page.getByTestId("sched-kind").selectOption("query");
  await page.getByTestId("sched-sql").fill("delete from t");
  await page.getByTestId("sched-allow-writes").click();
  await expect(page.getByTestId("sched-confirm-writes")).toBeDisabled();
  await page.getByTestId("sched-save").click();
  await expect(page.getByTestId("sched-confirm-state")).toHaveText("Not confirmed");
  await page.getByTestId("sched-confirm-writes").click();
  await expect(page.getByTestId("sched-confirm-state")).toHaveText("Confirmed");
  await page.getByTestId("sched-sql").fill("delete from t where 1=1");
  await expect(page.getByTestId("sched-confirm-state")).toHaveText("Not confirmed");
});
