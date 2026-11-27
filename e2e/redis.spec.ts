import { test, expect } from "./fixtures";
import { REDIS_CONNECTION } from "./fixtures/tauriMock";

test("opens Redis, reads a key, and runs PING", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId(`btn-open-connection-${REDIS_CONNECTION.id}`).click();
  const ws = page.getByTestId("redis-workspace");
  await expect(ws).toBeVisible();
  await expect(ws.getByRole("button", { name: "user:1" })).toBeVisible();
  await ws.getByRole("button", { name: "user:1" }).click();
  await expect(ws.getByTestId("redis-value")).toHaveValue("ada");
  await ws.getByRole("button", { name: "Run" }).click();
  await expect(ws.getByTestId("redis-output")).toHaveText("PONG");
  await page.getByTestId("menubar-tools").click();
  await expect(page.getByRole("menuitem", { name: /EER Diagram/ })).toHaveCount(0);
});
