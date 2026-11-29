import { test, expect } from "./fixtures";
import { MONGO_CONNECTION } from "./fixtures/tauriMock";
import { clearInvokes, lastInvokes, setE2eFlags } from "./helpers";
import type { Page } from "@playwright/test";

async function openMongo(page: Page) {
  await page.goto("/");
  await page.getByTestId(`btn-open-connection-${MONGO_CONNECTION.id}`).click();
  await expect(page.getByTestId("mongo-workspace")).toBeVisible();
}

async function openBucket(page: Page) {
  await openMongo(page);
  await page.getByTestId("mongo-bucket-shop.fs").click();
  const tab = page.getByTestId("gridfs-tab");
  await expect(tab.getByTestId("gridfs-row")).toHaveCount(2);
  return tab;
}

test("GridFS bucket is grouped in the sidebar and lists files with a filter", async ({ page }) => {
  await openMongo(page);
  await expect(page.getByTestId("mongo-buckets-shop")).toBeVisible();
  await expect(page.getByTestId("mongo-coll-shop.fs.files")).toHaveCount(0);
  await page.getByTestId("mongo-bucket-shop.fs").click();
  const tab = page.getByTestId("gridfs-tab");
  await expect(tab.getByTestId("gridfs-row")).toHaveCount(2);
  await expect(tab).toContainText("logo.png");
  await tab.getByTestId("gridfs-filter").fill("report");
  await expect(tab.getByTestId("gridfs-row")).toHaveCount(1);
  await expect(tab).toContainText("report.pdf");
});

test("GridFS rename and delete confirm in safe mode", async ({ page }) => {
  const tab = await openBucket(page);
  await clearInvokes(page);
  await tab.getByTestId("gridfs-rename").first().click();
  await tab.getByTestId("gridfs-rename-input").fill("brand.png");
  await tab.getByTestId("gridfs-rename-input").press("Enter");
  await expect(tab).toContainText("brand.png");
  let inv = await lastInvokes(page);
  expect(inv.some((i) => i.cmd.startsWith("plugin:dialog|"))).toBe(true);
  expect(inv.find((i) => i.cmd === "mongo_gridfs_rename")?.args.newName).toBe("brand.png");

  await clearInvokes(page);
  await tab.getByTestId("gridfs-delete").first().click();
  await expect(tab.getByTestId("gridfs-row")).toHaveCount(1);
  inv = await lastInvokes(page);
  expect(inv.some((i) => i.cmd.startsWith("plugin:dialog|"))).toBe(true);
  expect(inv.some((i) => i.cmd === "mongo_gridfs_delete")).toBe(true);
});

test("GridFS upload shows progress then the new file", async ({ page }) => {
  const tab = await openBucket(page);
  await setE2eFlags(page, { slowTransfer: 150 });
  await tab.getByTestId("gridfs-upload").click();
  await expect(tab.getByTestId("gridfs-progress")).toBeVisible();
  await expect(tab.getByTestId("gridfs-progress")).toContainText("%");
  await expect(tab.getByTestId("gridfs-row")).toHaveCount(3, { timeout: 10_000 });
  await expect(tab).toContainText("e2e-import.csv");
  await expect(tab.getByTestId("gridfs-progress")).toHaveCount(0);
});

test("GridFS upload can be cancelled", async ({ page }) => {
  const tab = await openBucket(page);
  await setE2eFlags(page, { slowTransfer: 400 });
  await tab.getByTestId("gridfs-upload").click();
  await expect(tab.getByTestId("gridfs-progress")).toBeVisible();
  await clearInvokes(page);
  await tab.getByTestId("gridfs-cancel").click();
  await expect(tab.getByTestId("gridfs-progress")).toHaveCount(0, { timeout: 10_000 });
  await expect(tab.getByTestId("gridfs-row")).toHaveCount(2);
  expect((await lastInvokes(page)).some((i) => i.cmd === "mongo_transfer_cancel")).toBe(true);
});

async function openWatch(page: Page) {
  await openMongo(page);
  await page.getByTestId("mongo-coll-shop.users").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Watch changes" }).click();
  const tab = page.getByTestId("watch-tab");
  await expect(tab).toBeVisible();
  return tab;
}

test("Watch shows change events, pauses, clears and stops", async ({ page }) => {
  const tab = await openWatch(page);
  await tab.getByTestId("watch-start").click();
  await expect(tab.getByTestId("watch-row")).toHaveCount(3);
  await tab.getByTestId("watch-row").nth(1).click();
  await expect(tab.getByTestId("watch-detail")).toContainText('"operationType": "update"');
  await tab.getByTestId("watch-pause").click();
  await expect(tab.getByTestId("watch-count")).toContainText("paused");
  await tab.getByTestId("watch-pause").click();
  await tab.getByTestId("watch-stop").click();
  await expect(tab.getByTestId("watch-start")).toBeVisible();
  await tab.getByTestId("watch-clear").click();
  await expect(tab.getByTestId("watch-row")).toHaveCount(0);
});

test("Watch on a standalone server shows the replica set message", async ({ page }) => {
  const tab = await openWatch(page);
  await setE2eFlags(page, { watchStandalone: true });
  await tab.getByTestId("watch-start").click();
  await expect(tab.getByTestId("watch-error")).toContainText("replica set");
  await expect(tab.getByTestId("watch-start")).toBeVisible();
});

test("creates a capped collection through the dialog and shows its options", async ({ page }) => {
  await openMongo(page);
  await page.getByTestId("mongo-db-shop").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Create collection…" }).click();
  const dlg = page.getByTestId("mongo-create-coll");
  await dlg.getByTestId("cc-name").fill("logs");
  await dlg.getByTestId("cc-kind").selectOption("capped");
  await dlg.getByTestId("cc-size").fill("100");
  await expect(dlg.getByTestId("cc-create")).toBeDisabled();
  await dlg.getByTestId("cc-size").fill("8192");
  await dlg.getByTestId("cc-max").fill("50");
  await clearInvokes(page);
  await dlg.getByTestId("cc-create").click();
  await expect(page.getByTestId("mongo-coll-shop.logs")).toBeVisible();
  const create = (await lastInvokes(page)).find((i) => i.cmd === "mongo_create_collection");
  expect(create?.args.options).toEqual({ kind: "capped", sizeBytes: 8192, maxDocs: 50 });

  await page.getByTestId("mongo-coll-shop.logs").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Stats" }).click();
  await expect(page.getByTestId("mongo-stats-options")).toContainText("8,192");
});

test("explain suggests an index and creates it", async ({ page }) => {
  await openMongo(page);
  await page.getByTestId("mongo-coll-shop.users").click();
  const tab = page.getByTestId("mongo-collection-tab");
  await tab.getByTestId("mongo-filter").fill("{ age: { $gt: 30 } }");
  await tab.getByTestId("mongo-explain-btn").click();
  const sug = page.getByTestId("mongo-explain-suggestion");
  await expect(sug).toContainText("age");
  await clearInvokes(page);
  await page.getByTestId("mongo-explain-create-index").click();
  await expect
    .poll(async () => (await lastInvokes(page)).find((i) => i.cmd === "mongo_create_index")?.args.spec)
    .toMatchObject({ keys: { age: 1 } });
});

test("index list shows $indexStats usage", async ({ page }) => {
  await openMongo(page);
  await page.getByTestId("mongo-coll-shop.users").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Indexes" }).click();
  await expect(page.getByTestId("mongo-index-usage-_id_")).toContainText("42 ops");
});
