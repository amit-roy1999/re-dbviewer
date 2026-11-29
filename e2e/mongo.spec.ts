import { test, expect } from "./fixtures";
import { DEMO_CONNECTION, MONGO_CONNECTION } from "./fixtures/tauriMock";
import { clearInvokes, lastInvokes } from "./helpers";
import type { Page } from "@playwright/test";

async function openMongo(page: Page) {
  await page.goto("/");
  await page.getByTestId(`btn-open-connection-${MONGO_CONNECTION.id}`).click();
  await expect(page.getByTestId("mongo-workspace")).toBeVisible();
}

async function openUsers(page: Page) {
  await page.getByTestId("mongo-coll-shop.users").click();
  const tab = page.getByTestId("mongo-collection-tab");
  await expect(tab).toBeVisible();
  await expect(tab.getByTestId("mongo-json-view")).toContainText("Ada"); // JSON is the default view
  await tab.getByTestId("mongo-view-table").click();
  await expect(tab.getByTestId("result-grid")).toContainText("Ada");
  return tab;
}

test("opens the Mongo workspace with databases and collections", async ({ page }) => {
  await openMongo(page);
  await expect(page.getByTestId("mongo-db-shop")).toBeVisible();
  await expect(page.getByTestId("mongo-coll-shop.users")).toContainText("3");
  await expect(page.getByTestId("mongo-console")).toBeVisible();
  await expect(page.getByTestId("mongo-workspace")).toContainText("MongoDB 7.0.e2e");
  // SQL-only menu items are hidden
  await page.getByTestId("menubar-tools").click();
  await expect(page.getByRole("menuitem", { name: /Aggregation Pipeline Builder/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /EER Diagram/ })).toHaveCount(0);
});

test("a freshly opened collection shows the JSON view first", async ({ page }) => {
  await openMongo(page);
  await page.getByTestId("mongo-coll-shop.users").click();
  const tab = page.getByTestId("mongo-collection-tab");
  await expect(tab.getByTestId("mongo-json-view")).toContainText("Ada");
  await expect(tab.getByTestId("result-grid")).toHaveCount(0);
});

test("browses a collection, filters it, and toggles the JSON view", async ({ page }) => {
  await openMongo(page);
  const tab = await openUsers(page);
  await expect(tab.getByTestId("mongo-pager")).toContainText("of 3");
  await tab.getByTestId("mongo-filter").fill("{ age: { $gt: 40 } }");
  await tab.getByTestId("mongo-filter").press("Enter");
  await expect(tab.getByTestId("mongo-pager")).toContainText("of 2");
  await expect(tab.getByTestId("result-grid")).not.toContainText("Ada");
  await tab.getByTestId("mongo-view-json").click();
  await expect(tab.getByTestId("mongo-json-view")).toContainText('ObjectId("65a1b2c3d4e5f60718293a02")');
});

test("edits a document through the editor", async ({ page }) => {
  await openMongo(page);
  const tab = await openUsers(page);
  await tab.getByTestId("mongo-view-json").click();
  const card = tab.getByTestId("mongo-json-view").locator("div.group").first();
  await card.hover();
  await card.getByLabel("Edit", { exact: true }).click();
  const editor = page.getByTestId("mongo-doc-editor-text").locator(".cm-content");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText('{ _id: ObjectId("65a1b2c3d4e5f60718293a01"), name: "Ada L.", age: 37 }');
  await clearInvokes(page);
  await page.getByTestId("mongo-doc-save").click();
  await expect(page.getByTestId("mongo-doc-editor")).toBeHidden();
  const update = (await lastInvokes(page)).find((i) => i.cmd === "mongo_update_one");
  expect(update?.args.doc).toEqual({ _id: { $oid: "65a1b2c3d4e5f60718293a01" }, name: "Ada L.", age: 37 });
  await expect(tab.getByTestId("mongo-json-view")).toContainText("Ada L.");
});

test("runs a console query", async ({ page }) => {
  await openMongo(page);
  const editor = page.getByTestId("mongo-console-editor").locator(".cm-content");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("db.users.find({ age: { $gt: 40 } }).limit(5)");
  await page.getByTestId("mongo-console-run").click();
  await expect(page.getByTestId("mongo-console-status")).toContainText("2 document(s)");
  await expect(page.getByTestId("mongo-console")).toContainText("Grace");
  const cmd = (await lastInvokes(page)).find((i) => i.cmd === "mongo_command");
  expect(cmd?.args.req).toMatchObject({ db: "shop", coll: "users", op: "find", limit: 5 });
});

test("aggregation builder previews a stage", async ({ page }) => {
  await openMongo(page);
  await page.getByTestId("mongo-coll-shop.users").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Aggregate…" }).click();
  await expect(page.getByTestId("mongo-aggregation")).toBeVisible();
  await page.getByLabel("Stage 1 body").fill('{ name: "Grace" }');
  await page.getByTestId("mongo-stage-preview-0").click();
  await expect(page.getByTestId("mongo-agg-info")).toContainText("Preview after stage 1: 1 document(s)");
  await page.getByTestId("mongo-agg-add").click();
  await page.getByLabel("Stage 2 body").fill("{ name: 1, _id: 0 }");
  await page.getByTestId("mongo-agg-run").click();
  await expect(page.getByTestId("mongo-agg-info")).toContainText("Pipeline: 1 document(s)");
  await expect(page.getByTestId("mongo-aggregation")).toContainText('name: "Grace"');
});

test("structure tab shows the sampled schema", async ({ page }) => {
  await openMongo(page);
  await page.getByTestId("mongo-coll-shop.users").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Schema" }).click();
  await expect(page.getByTestId("mongo-schema")).toContainText("city");
  await expect(page.getByTestId("mongo-schema")).toContainText("objectId");
  await page.getByTestId("mongo-structure-indexes").click();
  await expect(page.getByTestId("mongo-indexes")).toContainText("_id_");
});

function shown(page: Page, testId: string) {
  return page.locator(`[data-testid="${testId}"]:visible`);
}

test("collection query bar sorts, projects, pages, and explains", async ({ page }) => {
  await openMongo(page);
  const tab = await openUsers(page);
  await tab.getByTestId("mongo-sort").fill("{ age: -1 }");
  await tab.getByTestId("mongo-project").fill("{ name: 1, _id: 0 }");
  await tab.getByTestId("mongo-find").click();
  await expect(tab.getByTestId("result-grid").getByRole("row").nth(1)).toContainText("Grace");
  await expect(tab.getByTestId("result-grid")).not.toContainText("36");

  await tab.getByLabel("Reset", { exact: true }).click();
  await expect(tab.getByTestId("mongo-sort")).toHaveValue("");
  await expect(tab.getByTestId("result-grid")).toContainText("36");

  await tab.getByTestId("mongo-filter").fill("{ age:");
  await tab.getByTestId("mongo-filter").press("Enter");
  await expect(tab.getByRole("alert")).toBeVisible();
  await tab.getByLabel("Reset", { exact: true }).click();
  await expect(tab.getByRole("alert")).toHaveCount(0);

  await tab.getByRole("spinbutton", { name: "Limit" }).fill("1");
  await tab.getByTestId("mongo-find").click();
  await expect(tab.getByTestId("mongo-pager")).toContainText("1–1 of 3");
  await expect(tab.getByRole("button", { name: "Previous page" })).toBeDisabled();
  await tab.getByRole("button", { name: "Next page" }).click();
  await expect(tab.getByTestId("mongo-pager")).toContainText("2–2 of 3");
  await tab.getByRole("button", { name: "Previous page" }).click();
  await expect(tab.getByTestId("mongo-pager")).toContainText("1–1 of 3");

  await tab.getByTestId("mongo-explain-btn").click();
  const explain = page.getByTestId("mongo-explain");
  await expect(explain).toContainText("COLLSCAN");
  await expect(explain).toContainText("no index used");
  await expect(explain).toContainText("Returned");
  await page.keyboard.press("Escape");
  await expect(explain).toBeHidden();
});

test("inserts, edits, clones, and deletes documents", async ({ page }) => {
  await openMongo(page);
  const tab = await openUsers(page);
  // A real double-click re-renders the selected row between the two clicks, so the
  // second click is not a dblclick. Dispatch the event the cell listens for.
  await tab.getByRole("cell", { name: "Ada", exact: true }).dispatchEvent("dblclick");
  const input = tab.getByTestId("result-grid").locator("input");
  await expect(input).toBeVisible();
  await input.fill("Ada E");
  await input.press("Enter");
  await expect(tab.getByTestId("result-grid")).toContainText("Ada E");

  await tab.getByRole("row", { name: /Ada E/ }).click();
  await tab.getByRole("button", { name: "Edit" }).click();
  await expect(page.getByRole("dialog")).toContainText("Edit document");
  await page.keyboard.press("Escape");

  await tab.getByRole("row", { name: /Ada E/ }).click();
  await tab.getByRole("button", { name: "Clone" }).click();
  await expect(page.getByRole("dialog")).toContainText("Clone document");
  await page.getByTestId("mongo-doc-save").click();
  await expect(page.getByTestId("mongo-doc-editor")).toBeHidden();
  await expect(tab.getByTestId("mongo-pager")).toContainText("of 4");

  await tab.getByRole("row", { name: /Ada E/ }).first().click();
  await tab.getByRole("button", { name: "Delete" }).click();
  await expect(tab.getByTestId("mongo-pager")).toContainText("of 3");

  await tab.getByTestId("mongo-view-json").click();
  const card = tab.getByTestId("mongo-json-view").locator("div.group").first();
  await card.hover();
  await clearInvokes(page);
  await card.getByLabel("Copy", { exact: true }).click();
  expect((await lastInvokes(page)).some((i) => i.cmd === "write_clipboard")).toBe(true);
  await card.getByLabel("Delete", { exact: true }).click();

  await tab.getByTestId("mongo-insert").click();
  await expect(page.getByRole("dialog")).toContainText("Insert document");
  const editor = page.getByTestId("mongo-doc-editor-text").locator(".cm-content");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText('{ name: "Lin", age: 20 }');
  await page.getByTestId("mongo-doc-save").click();
  await expect(tab.getByTestId("mongo-json-view")).toContainText("Lin");
  await expect(tab.getByTestId("mongo-json-view")).toContainText("Grace");
});

test("console snippets, history, explain, and database commands", async ({ page }) => {
  await openMongo(page);
  const consoleBox = page.getByTestId("mongo-console");
  const editor = consoleBox.locator(".cm-content");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await consoleBox.getByRole("button", { name: "Snippets" }).click();
  await page.getByRole("menuitem", { name: "count" }).click();
  await expect(editor).toContainText("countDocuments");
  await consoleBox.getByTestId("mongo-console-run").click();
  await expect(consoleBox.getByTestId("mongo-console-status")).toContainText("countDocuments ok");
  await expect(consoleBox.getByTestId("mongo-console-summary")).toContainText("count");

  await consoleBox.getByText(/Output \/ History/).click();
  await consoleBox.getByTitle("Insert into editor").click();
  await expect(editor).toContainText("countDocuments");

  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("show dbs");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(consoleBox.getByTestId("mongo-console-status")).toContainText("2 database");
  await expect(consoleBox).toContainText("shop");

  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("use admin");
  await consoleBox.getByTestId("mongo-console-run").click();
  await expect(consoleBox.getByTestId("mongo-console-status")).toContainText("switched to db admin");
  await expect(consoleBox).toContainText("db: admin");

  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText('db.getSiblingDB("shop").users.find({})');
  await consoleBox.getByTestId("mongo-console-run").click();
  await expect(consoleBox.getByTestId("mongo-console-status")).toContainText("3 document");
  await consoleBox.getByRole("button", { name: "Explain" }).click();
  await expect(page.getByTestId("mongo-explain")).toContainText("COLLSCAN");
  await page.keyboard.press("Escape");
  await consoleBox.getByTestId("mongo-view-table").click();
  await expect(consoleBox.getByTestId("result-grid")).toContainText("Ada");
});

test("console confirms a write", async ({ page }) => {
  await openMongo(page);
  const consoleBox = page.getByTestId("mongo-console");
  const editor = consoleBox.locator(".cm-content");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText('db.users.insertOne({ name: "Lin" })');
  await clearInvokes(page);
  await consoleBox.getByTestId("mongo-console-run").click();
  await expect(consoleBox.getByTestId("mongo-console-status")).toContainText("insertOne ok");
  const invokes = await lastInvokes(page);
  expect(invokes.some((i) => i.cmd === "plugin:dialog|message")).toBe(true);
  expect(invokes.find((i) => i.cmd === "mongo_command")?.args.req).toMatchObject({ op: "insertOne", coll: "users" });
});

test("aggregation builder edits stages and opens them in the console", async ({ page }) => {
  await openMongo(page);
  await page.getByTestId("menubar-tools").click();
  await page.getByRole("menuitem", { name: /Aggregation Pipeline Builder/ }).click();
  const agg = shown(page, "mongo-aggregation");
  await agg.getByLabel("Stage 1 body").fill('{ name: "Grace" }');
  await agg.getByTestId("mongo-agg-add").click();
  await agg.getByLabel("Stage 2 body").fill("{ name: 1, _id: 0 }");
  await agg.getByRole("button", { name: "Move down" }).first().click();
  await expect(agg.getByLabel("Stage 1 body")).toHaveValue("{ name: 1, _id: 0 }");
  await expect(agg.getByLabel("Stage 2 body")).toHaveValue('{ name: "Grace" }');
  await agg.getByRole("button", { name: "Move up" }).nth(1).click();
  await expect(agg.getByLabel("Stage 1 body")).toHaveValue('{ name: "Grace" }');
  await agg.getByRole("button", { name: "Remove stage" }).nth(1).click();
  await expect(agg.getByLabel("Stage 2 body")).toHaveCount(0);

  await agg.getByRole("checkbox", { name: "on" }).uncheck();
  await agg.getByTestId("mongo-agg-run").click();
  await expect(agg.getByTestId("mongo-agg-info")).toContainText("3 document");
  await agg.getByRole("checkbox", { name: "on" }).check();
  await agg.getByLabel("Stage 1 body").fill("{");
  await agg.getByTestId("mongo-agg-run").click();
  await expect(agg.getByRole("alert")).toContainText(/Stage 1/);

  await agg.getByLabel("Stage 1 operator").selectOption("$limit");
  await agg.getByLabel("Stage 1 body").fill("2");
  await agg.getByLabel("Collection").selectOption("orders");
  await clearInvokes(page);
  await agg.getByTestId("mongo-agg-run").click();
  await expect(agg.getByTestId("mongo-agg-info")).toContainText("0 document");
  expect((await lastInvokes(page)).find((i) => i.cmd === "mongo_aggregate")?.args.coll).toBe("orders");

  await agg.getByTestId("mongo-view-table").click();
  await expect(agg.getByText("No documents.")).toBeVisible();
  await clearInvokes(page);
  await agg.getByRole("button", { name: "Copy" }).first().click();
  expect((await lastInvokes(page)).some((i) => i.cmd === "write_clipboard")).toBe(true);
  await agg.getByRole("button", { name: "Console" }).click();
  await expect(shown(page, "mongo-console").locator(".cm-content")).toContainText("aggregate");
});

test("structure creates an index, saves a validator, and shows stats", async ({ page }) => {
  await openMongo(page);
  await page.getByTestId("mongo-coll-shop.users").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Stats" }).click();
  await expect(page.getByTestId("mongo-stats")).toContainText("Documents");
  await expect(page.getByTestId("mongo-stats")).toContainText("3");
  await expect(page.getByTestId("mongo-stats")).toContainText("_id_");

  await page.getByTestId("mongo-structure-indexes").click();
  await expect(page.getByTestId("mongo-indexes")).toContainText("_id_");
  await page.getByTestId("mongo-indexes").getByRole("checkbox", { name: "unique" }).check();
  await page.getByTestId("mongo-indexes").getByRole("checkbox", { name: "sparse" }).check();
  await page.getByTestId("mongo-index-create").click();
  await expect(page.getByTestId("mongo-indexes")).toContainText("unique");
  await expect(page.getByTestId("mongo-indexes")).toContainText("sparse");
  await page.getByRole("button", { name: "Drop index field" }).click();
  await expect(page.getByRole("button", { name: "Drop index field" })).toHaveCount(0);

  await page.getByTestId("mongo-structure-validation").click();
  await expect(page.getByTestId("mongo-validation").locator(".cm-content")).toContainText("bsonType", { timeout: 10000 });
  await page.getByTestId("mongo-validation").locator("select").first().selectOption("moderate");
  await page.getByTestId("mongo-validation").locator("select").nth(1).selectOption("warn");
  await page.getByRole("button", { name: "Save validator" }).click();
  await expect(page.getByTestId("mongo-validation")).toContainText("Validator saved.");
  await expect(page.getByTestId("mongo-validation").locator("select").first()).toHaveValue("moderate");
});

test("sidebar filters, creates, renames, and drops", async ({ page }) => {
  await openMongo(page);
  const side = page.getByTestId("mongo-sidebar");
  await page.getByTestId("mongo-coll-shop.users").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open documents" }).click();
  await expect(shown(page, "mongo-collection-tab")).toContainText("Ada");
  await page.getByTestId("mongo-coll-shop.orders").click();
  await expect(shown(page, "mongo-collection-tab")).toContainText("No documents.");

  await side.getByPlaceholder("Filter databases / collections").fill("orders");
  await expect(page.getByTestId("mongo-coll-shop.orders")).toBeVisible();
  await expect(page.getByTestId("mongo-coll-shop.users")).toHaveCount(0);
  await side.getByPlaceholder("Filter databases / collections").fill("");
  await expect(page.getByTestId("mongo-coll-shop.users")).toBeVisible();

  await page.getByTestId("mongo-db-admin").click();
  await expect(side.getByText("empty")).toBeVisible();
  await expect(page.getByTestId("mongo-coll-shop.users")).toBeVisible();

  await clearInvokes(page);
  await side.getByLabel("Refresh", { exact: true }).click();
  expect((await lastInvokes(page)).some((i) => i.cmd === "mongo_list_databases")).toBe(true);

  await page.getByTestId("mongo-db-shop").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Create collection…" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("reviews");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(page.getByTestId("mongo-coll-shop.reviews")).toContainText("0");

  await page.getByTestId("mongo-coll-shop.reviews").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename…" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("reviews2");
  await dialog.getByRole("button", { name: "Rename" }).click();
  await expect(page.getByTestId("mongo-coll-shop.reviews2")).toBeVisible();
  await expect(page.getByTestId("mongo-coll-shop.reviews")).toHaveCount(0);

  await page.getByTestId("mongo-coll-shop.reviews2").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Drop…" }).click();
  await expect(page.getByTestId("mongo-coll-shop.reviews2")).toHaveCount(0);

  await side.getByLabel("Create database", { exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("nodot");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(page.getByTestId("mongo-status")).toContainText("Use database.collection");

  await side.getByLabel("Create database", { exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("first collection");
  await page.getByRole("dialog").getByRole("textbox").fill("newdb.items");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await expect(page.getByTestId("mongo-db-newdb")).toBeVisible();
  await page.getByTestId("mongo-db-newdb").click();
  await expect(page.getByTestId("mongo-coll-newdb.items")).toBeVisible();

  await page.getByTestId("mongo-db-newdb").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Drop database…" }).click();
  await expect(page.getByTestId("mongo-db-newdb")).toHaveCount(0);
});

test("server admin covers status, operations, users, and the replica set", async ({ page }) => {
  await openMongo(page);
  await page.getByTestId("menubar-tools").click();
  await page.getByRole("menuitem", { name: /Server Admin/ }).click();
  const admin = page.getByTestId("mongo-admin");
  await expect(admin).toContainText("7.0.e2e");
  await expect(admin).toContainText("3 / 100");
  await admin.getByRole("button", { name: "Refresh" }).click();
  await expect(admin).toContainText("7.0.e2e");

  await page.getByTestId("mongo-admin-ops").click();
  await expect(admin).toContainText("shop.users");
  await admin.getByRole("button", { name: "Kill" }).click();
  await expect(admin).not.toContainText("shop.users");

  await page.getByTestId("mongo-admin-users").click();
  await expect(admin).toContainText("ada");
  await admin.getByPlaceholder("user").fill("lee");
  await admin.getByPlaceholder("password").fill("secret");
  await admin.locator("select").last().selectOption("read");
  await admin.getByRole("button", { name: "Create user" }).click();
  await expect(admin).toContainText("lee");
  await admin.getByRole("button", { name: "Drop" }).first().click();
  await expect(admin).not.toContainText("ada");
  await expect(admin).toContainText("lee");

  await page.getByTestId("mongo-admin-replset").click();
  await expect(admin).toContainText("PRIMARY");
  await expect(admin).toContainText("rs0");

  await page.getByTestId("mongo-db-shop").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Database stats" }).click();
  await expect(page.getByTestId("mongo-admin-dbstats")).toBeVisible();
  await expect(admin).toContainText("collections");
  await expect(admin.getByLabel("Database")).toBeVisible();
});

test("searches data from the menu and the shortcut", async ({ page }) => {
  await openMongo(page);
  await page.getByTestId("menubar-view").click();
  await page.getByRole("menuitem", { name: /Search Data/ }).click();
  const dialog = page.getByTestId("mongo-search");
  await dialog.getByPlaceholder("text to find").fill("Ada");
  await dialog.getByRole("button", { name: "Search" }).click();
  await expect(dialog).toContainText("1 match");
  await dialog.getByRole("button", { name: /users/ }).click();
  const tab = shown(page, "mongo-collection-tab");
  await expect(tab.getByTestId("mongo-filter")).toHaveValue(/\$in/);
  await expect(tab.getByTestId("mongo-json-view")).toContainText("Ada");
  await expect(tab.getByTestId("mongo-json-view")).not.toContainText("Alan");

  await page.keyboard.press("Control+Shift+H");
  await expect(page.getByTestId("mongo-search")).toBeVisible();
});

test("imports and exports a collection", async ({ page }) => {
  await openMongo(page);
  await page.getByTestId("menubar-file").click();
  await page.getByRole("menuitem", { name: /Import \/ Export Collection/ }).click();
  await expect(page.getByTestId("mongo-status")).toContainText("Open a collection");

  const tab = await openUsers(page);
  await tab.getByTestId("mongo-filter").fill("{ age: { $gt: 40 } }");
  await tab.getByTestId("mongo-filter").press("Enter");
  await page.getByTestId("mongo-coll-shop.users").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Export…" }).click();
  const dialog = page.getByTestId("mongo-transfer");
  await expect(dialog.getByRole("checkbox", { name: /current filter/ })).toBeChecked();
  await dialog.locator("select").selectOption("ndjson");
  await dialog.locator("select").selectOption("csv");
  await clearInvokes(page);
  await dialog.getByRole("button", { name: "Export…" }).click();
  await expect(dialog).toContainText("Exported");
  const exp = (await lastInvokes(page)).find((i) => i.cmd === "mongo_export");
  expect(exp?.args).toMatchObject({ format: "csv", coll: "users" });
  expect(JSON.stringify(exp?.args.filter)).toContain("$gt");
  expect((await lastInvokes(page)).some((i) => i.cmd === "write_text_file")).toBe(true);
  await dialog.getByRole("button", { name: "Close", exact: true }).first().click();

  await page.getByTestId("mongo-coll-shop.users").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Import…" }).click();
  await expect(page.getByTestId("mongo-transfer").getByRole("radio", { name: "import" })).toBeChecked();
  await page.getByTestId("mongo-transfer").getByRole("checkbox", { name: /Delete existing/ }).check();
  await page.getByTestId("mongo-transfer").getByRole("button", { name: "Choose file…" }).click();
  await expect(page.getByTestId("mongo-status")).toContainText("Imported 1");
  await expect(page.getByTestId("mongo-coll-shop.users")).toContainText("1");
});

test("menus, tabs, command palette, and disconnect", async ({ page }) => {
  await openMongo(page);
  await expect(page.getByTestId("mongo-coll-shop.users")).toBeVisible();
  await expect(page.getByText("safe mode")).toBeVisible();

  await page.getByTestId("menubar-file").click();
  await expect(page.getByRole("menuitem", { name: /New Console Tab/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /Open SQL/ })).toHaveCount(0);
  await page.getByRole("menuitem", { name: /New Console Tab/ }).click();
  await expect(page.getByRole("tab", { name: /Console/ })).toHaveCount(2);

  await page.getByRole("tab", { name: "Console 2" }).getByRole("button", { name: "Close tab" }).click();
  await expect(page.getByRole("tab", { name: "Console 2" })).toHaveCount(0);
  await page.getByRole("button", { name: "New console" }).click();
  await expect(page.getByRole("tab", { name: "Console 2" })).toBeVisible();
  await page.keyboard.press("Control+t");
  await expect(page.getByRole("tab", { name: "Console 3" })).toBeVisible();
  await page.keyboard.press("Control+w");
  await expect(page.getByRole("tab", { name: "Console 3" })).toHaveCount(0);

  await page.getByRole("button", { name: "Query" }).click();
  await expect(page.getByRole("menuitem", { name: "Begin Transaction" })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "Stop" })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByTestId("menubar-file").click();
  await page.getByRole("menuitem", { name: /Preferences/ }).click();
  const prefs = page.getByLabel("Preferences");
  await expect(prefs.getByRole("spinbutton", { name: "Query timeout (s)" })).toHaveValue("60");
  await prefs.getByRole("button", { name: "Cancel" }).click();
  await expect(prefs).toBeHidden();

  await page.keyboard.press("Control+k");
  await page.getByTestId("command-palette-input").fill("aggregation");
  await page.getByTestId("command-item-mongo.aggregation").click();
  await expect(shown(page, "mongo-aggregation")).toBeVisible();

  await page.keyboard.press("Control+k");
  await page.getByTestId("command-palette-input").fill("import");
  await page.getByTestId("command-item-mongo.import-export").click();
  await expect(page.getByTestId("mongo-transfer")).toBeVisible();
  await page.getByTestId("mongo-transfer").getByRole("button", { name: "Close", exact: true }).first().click();

  await page.getByTestId("mongo-coll-shop.users").click();
  await page.keyboard.press("Control+k");
  await page.getByTestId("command-palette-input").fill("shop.users");
  await page.getByTestId("command-item-table.shop.users").click();
  await expect(shown(page, "mongo-collection-tab")).toContainText("Ada");

  await page.keyboard.press("Control+k");
  await page.getByTestId("command-palette-input").fill("server admin");
  await page.getByTestId("command-item-tools.admin").click();
  await expect(shown(page, "mongo-admin")).toBeVisible();

  await page.getByTestId("mongo-workspace").getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByTestId("home-root")).toBeVisible();
  await expect(page.getByTestId(`connection-card-${MONGO_CONNECTION.id}`)).toBeVisible();
});

test("SQL workspace keeps its own tools", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId(`btn-open-connection-${DEMO_CONNECTION.id}`).click();
  await expect(page.getByTestId("workspace-root")).toBeVisible();
  await page.getByTestId("menubar-tools").click();
  await expect(page.getByRole("menuitem", { name: /EER Diagram/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /Aggregation Pipeline Builder/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByTestId("menubar-file").click();
  await expect(page.getByRole("menuitem", { name: /New Query Tab/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /Import \/ Export Collection/ })).toHaveCount(0);
});

test("new MongoDB connection form exposes URL, auth, TLS, and safe mode", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId(`connection-card-${MONGO_CONNECTION.id}`)).toBeVisible();
  await page.getByTestId("btn-new-connection").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByTestId("conn-engine").selectOption("mongodb");
  await expect(dialog.getByTestId("mongo-fields")).toBeVisible();
  await expect(dialog.locator('input[type="number"]').first()).toHaveValue("27017");
  await dialog.locator("#conn-url").fill(
    "mongodb+srv://u:p@cluster0.example.net/app?authSource=admin&replicaSet=rs0",
  );
  await dialog.locator("#conn-url").press("Enter");
  await expect(dialog.getByTestId("mongo-srv")).toBeChecked();
  await expect(dialog.getByPlaceholder("admin")).toHaveValue("admin");
  await expect(dialog.getByPlaceholder("rs0")).toHaveValue("rs0");
  await dialog.getByTestId("mongo-direct").check();
  await dialog.getByTestId("mongo-tls-insecure").check();
  await dialog.getByTestId("safe-mode-checkbox").click();
  await expect(dialog.getByTestId("safe-mode-checkbox")).toHaveAttribute("aria-checked", "true");
  await dialog.locator("#conn-name").fill("Atlas");
  await clearInvokes(page);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Connection saved.")).toBeVisible();
  await expect(page.getByText("Atlas")).toBeVisible();
  const saved = (await lastInvokes(page)).find((i) => i.cmd === "save_connection");
  expect(saved?.args).toMatchObject({
    engine: "mongodb",
    name: "Atlas",
    config: {
      authSource: "admin",
      replicaSet: "rs0",
      srv: true,
      directConnection: true,
      tlsAllowInvalid: true,
      safeMode: true,
    },
  });
  const atlasCard = page.locator('[data-testid^="connection-card-"]').filter({ hasText: "Atlas" });
  await atlasCard.getByRole("button", { name: "Open" }).click();
  await expect(page.getByTestId("mongo-workspace")).toBeVisible();
});
