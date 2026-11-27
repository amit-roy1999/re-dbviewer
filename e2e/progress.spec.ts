import { test, expect } from "./fixtures";
import { openDemoWorkspace, setE2eFlags } from "./helpers";

test("busy bar and elapsed status show while a query runs", async ({ page }) => {
  await openDemoWorkspace(page);
  await setE2eFlags(page, { slowRunSql: 1500 });
  await page.getByTestId("btn-run-query").click();
  await expect(page.getByTestId("busy-bar")).toBeVisible();
  await expect(page.getByTestId("workspace-status")).toContainText(/Working|Running/);
  await expect(page.getByTestId("busy-bar")).toHaveCount(0, { timeout: 8000 });
});
