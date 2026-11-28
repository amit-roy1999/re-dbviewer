import { test, expect } from "./fixtures";
import { MSSQL_CONNECTION, PG_CONNECTION } from "./fixtures/tauriMock";
import { setE2eFlags } from "./helpers";

async function openAdmin(page: import("@playwright/test").Page, id: string, view: string) {
  await page.goto("/");
  await page.getByTestId(`btn-open-connection-${id}`).click();
  await expect(page.getByTestId("workspace-root")).toBeVisible({ timeout: 20000 });
  await page.getByTestId("btn-workspace-mode").click();
  await expect(page.getByTestId("admin-nav")).toBeVisible();
  await page.getByTestId(`admin-view-${view}`).click();
}

test("PG Maintenance run shows progress then results", async ({ page }) => {
  await openAdmin(page, PG_CONNECTION.id, "maintenance");
  await expect(page.getByTestId("maintenance-view")).toContainText("public.users");
  await page.getByLabel("Select all tables").check();
  await setE2eFlags(page, { slowRunSql: 400 });
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByText("/ 3").first()).toBeVisible();
  await expect(page.getByRole("list", { name: "Results" })).toContainText("OK public.items");
});

test("PG RLS lists policies and previews policy SQL", async ({ page }) => {
  await openAdmin(page, PG_CONNECTION.id, "rls");
  await expect(page.getByTestId("policy-row")).toHaveCount(1);
  await page.getByRole("button", { name: "Edit own_rows" }).click();
  await expect(page.getByTestId("policy-preview")).toContainText("ALTER POLICY");
  await expect(page.getByTestId("policy-preview")).toContainText("own_rows");
});

test("PG Locks shows blocker tree", async ({ page }) => {
  await openAdmin(page, PG_CONNECTION.id, "locks");
  const rows = page.getByTestId("lock-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveAttribute("data-depth", "0");
  await expect(rows.nth(1)).toHaveAttribute("data-depth", "1");
});

test("PG Top Queries hints when pg_stat_statements is missing", async ({ page }) => {
  await openAdmin(page, PG_CONNECTION.id, "topQueries");
  await expect(page.getByTestId("top-queries")).toContainText("pg_stat_statements not installed");
});

test("PG Grant wizard previews SQL", async ({ page }) => {
  await openAdmin(page, PG_CONNECTION.id, "users");
  await page.getByRole("button", { name: "Grant…" }).click();
  await page.getByLabel("Role").fill("reader");
  await page.getByLabel(/Table names/).fill("users");
  await page.getByLabel("SELECT", { exact: true }).check();
  await expect(page.getByTestId("grant-preview")).toContainText('GRANT SELECT ON TABLE "public"."users" TO "reader"');
});

test("MSSQL admin nav lists its views and renders them", async ({ page }) => {
  await openAdmin(page, MSSQL_CONNECTION.id, "locks");
  await expect(page.getByTestId("admin-view-mssqlJobs")).toBeVisible();
  await expect(page.getByTestId("admin-view-pgCatalog")).toHaveCount(0);
  await expect(page.getByTestId("mssql-admin-locks")).toBeVisible();
  await expect(page.getByTestId("mssql-admin-locks")).toContainText("101");
  await page.getByTestId("admin-view-connections").click();
  await expect(page.getByTestId("mssql-admin-connections")).toContainText("e2e-host");
});
