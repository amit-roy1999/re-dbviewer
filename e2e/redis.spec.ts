import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";
import { REDIS_CONNECTION } from "./fixtures/tauriMock";

async function openRedis(page: Page) {
  await page.goto("/");
  await page.getByTestId(`btn-open-connection-${REDIS_CONNECTION.id}`).click();
  const ws = page.getByTestId("redis-workspace");
  await expect(ws).toBeVisible();
  return ws;
}

test("opens Redis, reads a key, and runs PING", async ({ page }) => {
  const ws = await openRedis(page);
  await ws.getByRole("button", { name: "user:1" }).click();
  await expect(ws.getByTestId("redis-string-value")).toHaveValue("ada");
  await ws.getByRole("button", { name: "Run" }).click();
  await expect(ws.getByTestId("redis-output")).toHaveText("PONG");
  await page.getByTestId("menubar-tools").click();
  await expect(page.getByRole("menuitem", { name: /EER Diagram/ })).toHaveCount(0);
});

test("tree toggle: open a hash key and edit a field", async ({ page }) => {
  const ws = await openRedis(page);
  await ws.getByRole("button", { name: "Tree" }).click();
  await ws.getByRole("treeitem", { name: /^user/ }).click();
  await ws.getByRole("treeitem", { name: "2", exact: true }).click();
  await expect(ws.getByRole("cell", { name: "Grace" })).toBeVisible();
  await ws.getByRole("button", { name: "Edit name" }).click();
  await ws.getByLabel("Edit value").fill("Ada");
  await ws.getByLabel("Edit value").press("Enter");
  await expect(ws.getByRole("cell", { name: "Ada" })).toBeVisible();
});

test("safe mode confirm can refuse a member edit", async ({ page }) => {
  const ws = await openRedis(page);
  await page.evaluate(() => {
    (window as unknown as { __E2E__: { dialogConfirm: boolean } }).__E2E__.dialogConfirm = false;
  });
  await ws.getByRole("button", { name: "user:2" }).click();
  await ws.getByRole("button", { name: "Edit name" }).click();
  await ws.getByLabel("Edit value").fill("Nope");
  await ws.getByLabel("Edit value").press("Enter");
  await expect(ws.getByLabel("Edit value")).toBeVisible();
  await ws.getByRole("button", { name: "Cancel edit" }).click();
  await expect(ws.getByRole("cell", { name: "Grace" })).toBeVisible();
});

test("add a list member and a TTL round trip", async ({ page }) => {
  const ws = await openRedis(page);
  await ws.getByRole("button", { name: "queue:jobs" }).click();
  await ws.getByLabel("New member").fill("job-b");
  await ws.getByRole("button", { name: "Add" }).last().click();
  await expect(ws.getByRole("cell", { name: "job-b" })).toBeVisible();

  await ws.getByRole("button", { name: "Set TTL" }).click();
  await page.getByLabel("TTL seconds").fill("60");
  await page.getByRole("button", { name: "Set", exact: true }).click();
  await expect(ws.getByText("ttl 60s")).toBeVisible();
  await ws.getByRole("button", { name: "Set TTL" }).click();
  await page.getByRole("button", { name: "Persist" }).click();
  await expect(ws.getByText("no ttl")).toBeVisible();
});

test("stream groups, info panel and console refusal", async ({ page }) => {
  const ws = await openRedis(page);
  await ws.getByRole("button", { name: "events:orders" }).click();
  await ws.getByRole("button", { name: "Groups" }).click();
  await expect(ws.getByText("g1")).toBeVisible();

  const box = ws.getByTestId("redis-console");
  await box.fill("MONITOR");
  await ws.getByRole("button", { name: "Run" }).click();
  await expect(ws.getByTestId("redis-output")).toContainText("Profiler");

  await ws.getByRole("tab", { name: /info/i }).click();
  await expect(ws.getByText("ops/s")).toBeVisible();
  await expect(ws.getByText("42", { exact: true })).toBeVisible();
  await expect(ws.getByRole("cell", { name: "db0" })).toBeVisible();
});

test("bulk dry run then apply delete", async ({ page }) => {
  const ws = await openRedis(page);
  await ws.getByRole("tab", { name: /bulk/i }).click();
  await ws.getByLabel("Key pattern").fill("user:*");
  await expect(ws.getByRole("button", { name: "Delete", exact: true })).toBeDisabled();
  await ws.getByRole("button", { name: "Dry run" }).click();
  await expect(ws.getByRole("status")).toContainText("2 key(s) match");
  await ws.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("Delete: 2 of 2 key(s)").first()).toBeVisible();
});
