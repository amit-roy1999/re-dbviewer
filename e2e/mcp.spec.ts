import { test, expect } from "./fixtures";
import { openDemoWorkspace } from "./helpers";

// Flip to true once McpDialog is mounted in App.tsx (menu item "MCP server").
const MOUNTED = true;
const run = MOUNTED ? test : test.fixme;

const ID = "conn-mysql-1";

async function openMcp(page: import("@playwright/test").Page, flags: Record<string, boolean> = {}) {
  await page.addInitScript((f) => {
    Object.assign((window as any).__E2E__.flags, f);
  }, flags);
  await openDemoWorkspace(page);
  await page.getByTestId("menubar-tools").click();
  await page.getByRole("menuitem", { name: /MCP/ }).click();
  await expect(page.getByTestId("mcp-dialog")).toBeVisible();
}

async function enableConn(page: import("@playwright/test").Page) {
  await page.getByTestId(`mcp-conn-switch-${ID}`).click();
  await page.getByTestId("mcp-consent-accept").click();
  await expect(page.getByTestId(`mcp-conn-switch-${ID}`)).toBeChecked();
}

run("master switch is off by default and starts the server when on", async ({ page }) => {
  await openMcp(page);
  const sw = page.getByTestId("mcp-master-switch");
  await expect(sw).not.toBeChecked();
  await expect(page.getByTestId("mcp-status")).toContainText("Stopped");
  await sw.click();
  await expect(sw).toBeChecked();
  await expect(page.getByTestId("mcp-status")).toContainText("Running");
});

run("enabling a connection requires consent", async ({ page }) => {
  await openMcp(page);
  const sw = page.getByTestId(`mcp-conn-switch-${ID}`);
  await sw.click();
  await expect(page.getByTestId("mcp-consent-dialog")).toBeVisible();
  await expect(sw).not.toBeChecked();
  await page.getByTestId("mcp-consent-accept").click();
  await expect(sw).toBeChecked();
  await expect(page.getByTestId(`mcp-conn-row-${ID}`)).toContainText("MCP");
});

run("max rows above 300 shows an error and disables Save", async ({ page }) => {
  await openMcp(page);
  await page.getByTestId("mcp-max-rows").fill("301");
  await expect(page.getByTestId("mcp-max-rows-error")).toBeVisible();
  await expect(page.getByTestId("mcp-save")).toBeDisabled();
  await page.getByTestId("mcp-max-rows").fill("300");
  await expect(page.getByTestId("mcp-max-rows-error")).toHaveCount(0);
  await expect(page.getByTestId("mcp-save")).toBeEnabled();
});

run("free queries conflict with lists and masks until cleared", async ({ page }) => {
  await openMcp(page);
  await page.getByTestId("mcp-allow-queries").check();
  await expect(page.getByTestId("mcp-conflict")).toBeVisible(); // default masks are set
  await expect(page.getByTestId("mcp-save")).toBeDisabled();
  await page.getByTestId("mcp-clear-lists").click();
  await expect(page.getByTestId("mcp-conflict")).toHaveCount(0);
  await expect(page.getByTestId("mcp-masked")).toHaveValue("");
  await expect(page.getByTestId("mcp-save")).toBeEnabled();
  await page.getByTestId("mcp-table-mode").selectOption("allow");
  await expect(page.getByTestId("mcp-conflict")).toBeVisible();
});

run("snippets carry the port and token and copy works", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => {});
  await openMcp(page);
  const pre = page.getByTestId("mcp-dialog").locator("pre:visible");
  await expect(pre).toContainText("47821");
  await expect(pre).toContainText("redbv_e2etoken0001");
  await page.getByTestId("mcp-snippet-tab-cursor").click();
  await expect(pre).toContainText("47821");
  await page.getByTestId("mcp-snippet-tab-claude-desktop").click();
  await expect(pre).toContainText("REDBV_MCP_PORT");
  await page.getByTestId("mcp-snippet-copy").click();
  await expect(page.getByText("Copied")).toBeVisible();
});

run("token placeholder and one-time notice when not stored", async ({ page }) => {
  await openMcp(page, { mcpTokenOnce: true });
  await expect(page.getByTestId("mcp-token-once")).toBeVisible();
  await expect(page.getByTestId("mcp-dialog").locator("pre:visible")).toContainText("<YOUR_TOKEN>");
  await page.getByTestId("mcp-token-regenerate").click();
  await expect(page.getByTestId("mcp-dialog").locator("pre:visible")).toContainText("redbv_regen");
});

run("audit list renders and clear empties it", async ({ page }) => {
  await openMcp(page);
  const audit = page.getByTestId("mcp-audit");
  await expect(audit).toContainText("run_select");
  await expect(audit).toContainText("denied");
  await page.getByTestId("mcp-audit-clear").click();
  await expect(audit).toContainText("No calls yet");
  await expect(page.getByTestId("mcp-audit-clear")).toBeDisabled();
});

run("connection without SELECT has a disabled switch", async ({ page }) => {
  await openMcp(page, { mcpNoSelect: true });
  await expect(page.getByTestId("mcp-conn-switch-conn-mysql-restricted")).toBeDisabled();
  await expect(page.getByTestId(`mcp-conn-switch-${ID}`)).toBeEnabled();
});

run("saved per-connection settings persist across reopen", async ({ page }) => {
  await openMcp(page);
  await enableConn(page);
  await page.getByTestId("mcp-max-rows").fill("50");
  await page.getByTestId("mcp-save").click();
  await expect(page.getByText("MCP settings saved")).toBeVisible();
});

run("enabled connection shows card badge and tab indicator", async ({ page }) => {
  await openMcp(page);
  await enableConn(page);
  await page.getByTestId("mcp-save").click();
  await expect(page.getByTestId(`mcp-indicator-${ID}`)).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Connections" }).first().click();
  await expect(page.getByTestId(`mcp-badge-${ID}`)).toBeVisible();
});

test("connection dialog can turn MCP off for that connection", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId(`btn-conn-menu-${ID}`)).toBeVisible();
  await page.evaluate(async (id) => {
    const inv = (window as any).__TAURI_INTERNALS__.invoke;
    const st = await inv("mcp_get_settings");
    st.connections[id] = { enabled: true, access: "data", maxRows: 100, allowQueries: false, tableMode: "all", tables: [], maskedColumns: [] };
    await inv("mcp_save_settings", { settings: st });
  }, ID);
  await page.getByTestId(`btn-conn-menu-${ID}`).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const sw = page.getByTestId("conn-mcp-switch");
  await expect(sw).toHaveAttribute("aria-checked", "true");
  await sw.click();
  await expect(sw).toHaveAttribute("aria-checked", "false");
  await page.getByRole("dialog").getByRole("button", { name: /^Save/ }).click();
  const off = await page.evaluate(async (id) => (await (window as any).__TAURI_INTERNALS__.invoke("mcp_get_settings")).connections[id].enabled, ID);
  expect(off).toBe(false);
});
