import { test, expect } from "./fixtures";
import {
  clearInvokes,
  lastInvokes,
  openDemoWorkspace,
  openRestrictedWorkspace,
  openTableMenu,
  setE2eFlags,
} from "./helpers";

async function sqls(page: import("@playwright/test").Page): Promise<string[]> {
  return (await lastInvokes(page)).filter((i) => i.cmd === "run_sql").map((i) => String(i.args.sql));
}

async function openWizard(page: import("@playwright/test").Page) {
  await openDemoWorkspace(page);
  await openTableMenu(page, "users");
  await page.getByRole("menuitem", { name: "Import data…" }).click();
  await expect(page.getByTestId("import-dialog")).toBeVisible();
  await page.getByTestId("import-browse").click();
  await expect(page.getByTestId("import-preview")).toContainText("Linus");
}

test("sidebar Import data: preview, mapping, import runs batched INSERT in a transaction", async ({ page }) => {
  await openWizard(page);
  await page.getByTestId("import-next").click();
  await expect(page.getByTestId("import-map-id")).toHaveValue("id");
  await expect(page.getByTestId("import-map-name")).toHaveValue("name");
  await page.getByTestId("import-next").click();
  await expect(page.getByTestId("import-validation")).toContainText("2 rows");
  await clearInvokes(page);
  await page.getByTestId("import-run").click();
  await expect(page.getByTestId("import-summary")).toContainText("Processed 2");
  await expect(page.getByTestId("import-progress")).toBeVisible();
  const s = await sqls(page);
  expect(s[0]).toMatch(/^BEGIN/);
  const ins = s.find((q) => q.includes("INSERT INTO"))!;
  expect(ins).toContain("Linus");
  expect(ins).toContain("Ken");
  expect(s[s.length - 1]).toBe("COMMIT");
  await expect(page.getByTestId("workspace-status")).toContainText(/Imported 2 rows into (demo\.)?users/);
});

test("upsert mode generates ON DUPLICATE KEY UPDATE", async ({ page }) => {
  await openWizard(page);
  await page.getByTestId("import-next").click();
  await page.getByTestId("import-conflict").selectOption("upsert");
  await page.getByTestId("import-next").click();
  await clearInvokes(page);
  await page.getByTestId("import-run").click();
  await expect(page.getByTestId("import-summary")).toBeVisible();
  expect((await sqls(page)).some((q) => /ON DUPLICATE KEY UPDATE/i.test(q))).toBe(true);
});

test("dry run rolls back", async ({ page }) => {
  await openWizard(page);
  await page.getByTestId("import-next").click();
  await page.getByTestId("import-next").click();
  await page.getByTestId("import-dry-run").click();
  await clearInvokes(page);
  await page.getByTestId("import-run").click();
  await expect(page.getByTestId("import-summary")).toContainText("Dry run");
  const s = await sqls(page);
  expect(s[s.length - 1]).toBe("ROLLBACK");
  expect(s).not.toContain("COMMIT");
});

test("failed batch shows an error", async ({ page }) => {
  await openWizard(page);
  await page.getByTestId("import-next").click();
  await page.getByTestId("import-next").click();
  await setE2eFlags(page, { failRunSql: true });
  await page.getByTestId("import-run").click();
  await expect(page.getByTestId("import-dialog").getByRole("alert")).toContainText(/run_sql failed/);
});

test("gear menu has Import data and no old CSV/JSON items", async ({ page }) => {
  await openDemoWorkspace(page);
  await page.getByTestId("schema-open-users").click();
  await expect(page.getByTestId("result-grid")).toContainText("Ada");
  await page.getByRole("button", { name: "Table actions" }).last().click();
  await expect(page.getByRole("menuitem", { name: "Import data…" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Import CSV (append)" })).toHaveCount(0);
});

test("restricted connection: Import data is disabled", async ({ page }) => {
  await openRestrictedWorkspace(page);
  await openTableMenu(page, "users");
  await expect(page.getByRole("menuitem", { name: "Import data…" })).toBeDisabled();
});
