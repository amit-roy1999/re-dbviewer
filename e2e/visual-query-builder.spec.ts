import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { clearInvokes, lastInvokes, openDemoWorkspace, setE2eFlags } from "./helpers";

async function openVqb(page: Page, fresh = true) {
  if (fresh) {
    await openDemoWorkspace(page);
    await setE2eFlags(page, { vqb: true });
  }
  await page.getByTestId("menubar-tools").click();
  await page.getByRole("menuitem", { name: /Visual Query Builder/i }).click();
  await expect(page.getByTestId("visual-query-builder")).toBeVisible();
  await expect(page.getByTestId("vqb-sql")).toContainText("SELECT");
}

async function closeVqb(page: Page) {
  await page.getByTestId("vqb-sql").click(); // move focus out of inputs
  await expect(async () => {
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("visual-query-builder")).toHaveCount(0, { timeout: 500 });
  }).toPass();
}

/** Select the option whose text matches `re` in the select with `testId`. */
async function pick(page: Page, testId: string, re: RegExp) {
  const sel = page.getByTestId(testId);
  const texts = await sel.locator("option").allTextContents();
  const values = await sel.locator("option").evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value));
  const i = texts.findIndex((t) => re.test(t));
  expect(i, `option ${re} in ${testId}: ${texts.join(" | ")}`).toBeGreaterThanOrEqual(0);
  await sel.selectOption(values[i]);
}

const sql = (page: Page) => page.getByTestId("vqb-sql");
const dyn = (page: Page, prefix: string) => page.locator(`[data-testid^="${prefix}"]`).first();

async function defineCommentable(page: Page) {
  await page.getByTestId("vqb-relations-open").click();
  await page.getByTestId("vqb-rel-new").click();
  await page.getByTestId("vqb-rel-name").fill("commentable");
  await page.getByTestId("vqb-rel-kind").selectOption("polymorphic-owner");
  await page.getByTestId("vqb-rel-from").selectOption("demo.comments");
  await expect(page.getByTestId("vqb-rel-type-col").locator("option", { hasText: "commentable_type" })).toHaveCount(1);
  await page.getByTestId("vqb-rel-type-col").selectOption("commentable_type");
  await page.getByTestId("vqb-rel-id-col-0").selectOption("commentable_id");
  await page.getByTestId("vqb-rel-preset").selectOption("table-name");
  for (const [i, t] of ["demo.users", "demo.orders"].entries()) {
    await page.getByTestId("vqb-rel-add-target").click();
    await page.getByTestId(`vqb-rel-target-table-${i}`).selectOption(t);
    await expect(page.getByTestId(`vqb-rel-target-value-${i}`)).toHaveValue(t.split(".")[1]);
    await expect(page.getByTestId(`vqb-rel-target-key-${i}-0`).locator("option", { hasText: /^id$/ })).toHaveCount(1);
    await page.getByTestId(`vqb-rel-target-key-${i}-0`).selectOption("id");
  }
  await clearInvokes(page);
  await page.getByTestId("vqb-rel-save").click();
  await expect(page.getByTestId("vqb-relation-dialog")).toHaveCount(0);
  const inv = await lastInvokes(page);
  const save = inv.find((c) => c.cmd === "builder_save");
  expect((save!.args.item as { kind: string }).kind).toBe("relation");
}

test("join via FK relation shows SQL", async ({ page }) => {
  await openVqb(page);
  await page.getByTestId("vqb-root-table").selectOption("demo.users");
  await page.getByTestId("vqb-add-join-root").click();
  await pick(page, "vqb-relation-picker", /orders/);
  await expect(sql(page)).toContainText(/LEFT JOIN\s+`demo`\.`orders`/);
});

test("custom polymorphic relation can be joined", async ({ page }) => {
  await openVqb(page);
  await page.getByTestId("vqb-root-table").selectOption("demo.comments");
  await defineCommentable(page);
  await page.keyboard.press("Escape"); // manager
  await page.getByTestId("vqb-add-join-root").click();
  await pick(page, "vqb-relation-picker", /commentable/);
  await page.getByTestId("vqb-morph-target").selectOption("users");
  await expect(sql(page)).toContainText("commentable_type");
  await expect(sql(page)).toContainText("'users'");
});

test("has / doesn't have / count with strategies", async ({ page }) => {
  await openVqb(page);
  await page.getByTestId("vqb-root-table").selectOption("demo.users");
  await page.getByTestId("vqb-cond-add-has").click();
  const strat = page.locator('select[data-testid^="vqb-has-strategy-"]');
  const mode = page.locator('select[data-testid^="vqb-has-mode-"]');
  await expect(sql(page)).toContainText(/EXISTS/);
  await strat.selectOption("in");
  await expect(sql(page)).toContainText(/ IN \(\s*SELECT/);
  await strat.selectOption("join");
  await expect(sql(page)).toContainText(/JOIN/);
  await strat.selectOption("derived");
  await expect(sql(page)).toContainText(/GROUP BY/);
  await strat.selectOption("exists");
  await mode.selectOption("not_has");
  await expect(sql(page)).toContainText(/NOT EXISTS/);
  await mode.selectOption("count");
  await page.locator('input[data-testid^="vqb-has-n-"]').fill("5");
  await expect(sql(page)).toContainText(/COUNT\(\*\)[\s\S]*\)\s*>=\s*5/);
  await page.locator('select[data-testid^="vqb-has-op-"]').selectOption("<");
  await expect(sql(page)).toContainText(/COUNT\(\*\)[\s\S]*\)\s*<\s*5/);
});

test("save, rename, update, save as, duplicate, delete", async ({ page }) => {
  await openVqb(page);
  await page.getByTestId("vqb-name").fill("Users with orders");
  await clearInvokes(page);
  await page.getByTestId("vqb-save").click();
  await expect(dyn(page, "vqb-saved-item-")).toContainText("Users with orders");
  const inv = await lastInvokes(page);
  expect((inv.find((c) => c.cmd === "builder_save")!.args.item as { kind: string }).kind).toBe("query");
  const items = page.locator('li[data-testid^="vqb-saved-item-"]');
  const id = (await items.first().getAttribute("data-testid"))!.replace("vqb-saved-item-", "");

  // rename
  await page.getByTestId(`vqb-saved-rename-${id}`).click({ force: true });
  await page.getByTestId(`vqb-saved-rename-input-${id}`).fill("Renamed");
  await page.keyboard.press("Enter");
  await expect(items.first()).toContainText("Renamed");
  await expect(page.getByTestId("vqb-name")).toHaveValue("Renamed");

  // edit + Update
  await page.getByTestId("vqb-limit").fill("7");
  await expect(page.getByTestId("vqb-dirty")).toBeVisible();
  await page.getByTestId("vqb-save").click();
  await expect(page.getByTestId("vqb-dirty")).toHaveCount(0);
  await expect(items).toHaveCount(1);
  await expect(sql(page)).toContainText(/LIMIT 7/);

  // save as
  await page.getByTestId("vqb-name").fill("Second");
  await page.getByTestId("vqb-save-as").click();
  await expect(items).toHaveCount(2);

  // duplicate
  await page.getByTestId(`vqb-saved-duplicate-${id}`).click({ force: true });
  await expect(items).toHaveCount(3);
  await expect(page.getByTestId("vqb-saved-panel")).toContainText("Renamed copy");

  // delete
  await page.getByTestId(`vqb-saved-delete-${id}`).click({ force: true });
  await expect(items).toHaveCount(2);

  // persists across close/reopen
  await closeVqb(page);
  await openVqb(page, false);
  await expect(items).toHaveCount(2);
});

test("export and import JSON round trip", async ({ page }) => {
  await openVqb(page);
  await page.getByTestId("vqb-name").fill("Exported");
  await page.getByTestId("vqb-save").click();
  const items = page.locator('li[data-testid^="vqb-saved-item-"]');
  await expect(items).toHaveCount(1);
  await clearInvokes(page);
  await page.getByTestId("vqb-export-all").click();
  await expect.poll(async () => (await lastInvokes(page)).some((c) => c.cmd === "write_text_file")).toBe(true);
  const w = (await lastInvokes(page)).find((c) => c.cmd === "write_text_file")!;
  const contents = String(w.args.contents);
  expect(contents).toMatch(/"format":\s*"re-dbviewer.visual-queries"/);
  await page.evaluate((c) => {
    const e = (window as unknown as { __E2E__: Record<string, unknown> }).__E2E__;
    e.readText = c;
    e.dialogOpenResult = "/tmp/e2e-vqb.json";
  }, contents);
  await page.getByTestId("vqb-import").click();
  await expect(items).toHaveCount(2);
  await expect(page.getByTestId("vqb-saved-panel")).toContainText("(imported)");
});

test("unsaved draft is restored after reopening", async ({ page }) => {
  await openVqb(page);
  await page.getByTestId("vqb-name").fill("Draft one");
  await page.getByTestId("vqb-limit").fill("9");
  await expect(page.getByTestId("vqb-dirty")).toBeVisible();
  await closeVqb(page);
  await openVqb(page, false);
  await expect(page.getByTestId("vqb-name")).toHaveValue("Draft one");
  await expect(sql(page)).toContainText(/LIMIT 9/);
});

test("relation manager edit/delete shows used-by; broken query shows snapshot", async ({ page }) => {
  await openVqb(page);
  await page.getByTestId("vqb-root-table").selectOption("demo.comments");
  await defineCommentable(page);
  await page.keyboard.press("Escape");
  await page.getByTestId("vqb-add-join-root").click();
  await pick(page, "vqb-relation-picker", /commentable/);
  await page.getByTestId("vqb-morph-target").selectOption("users");
  await page.getByTestId("vqb-name").fill("Comments owners");
  await page.getByTestId("vqb-save").click();
  await expect(page.locator('li[data-testid^="vqb-saved-item-"]')).toHaveCount(1);
  const snapshot = (await sql(page).textContent())!;

  await page.getByTestId("vqb-relations-open").click();
  const row = page.locator('li[data-testid^="vqb-rel-row-"]').first();
  await expect(row).toContainText("used by 1");
  await dyn(page, "vqb-rel-edit-").click();
  await expect(page.getByTestId("vqb-relation-dialog")).toBeVisible();
  await expect(page.getByTestId("vqb-rel-name")).toHaveValue("commentable");
  await page.getByRole("button", { name: "Cancel" }).click();

  await dyn(page, "vqb-rel-delete-").click(); // dialogConfirm is true in the mock
  await expect(page.locator('li[data-testid^="vqb-rel-row-"]')).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("vqb-step-root").locator("..")).toContainText(/broken/);
  await expect(sql(page)).toHaveText(snapshot);
});

test("run preview executes on click only and caps rows at 100", async ({ page }) => {
  await openVqb(page);
  await clearInvokes(page);
  await page.waitForTimeout(300);
  expect((await lastInvokes(page)).filter((c) => c.cmd === "run_sql" && /LIMIT 100/.test(String(c.args.sql)))).toHaveLength(0);
  await page.getByTestId("vqb-run-preview").click();
  await expect(page.getByTestId("vqb-preview-result")).toBeVisible();
  await expect.poll(async () => (await lastInvokes(page)).filter((c) => c.cmd === "run_sql" && /LIMIT 100/.test(String(c.args.sql))).length).toBe(1);
});

test("graph: click a relation box to include it, toggle join, remove", async ({ page }) => {
  await openVqb(page);
  await page.getByTestId("vqb-root-table").selectOption("demo.users");
  const graph = page.getByTestId("vqb-graph");
  await expect(graph).toBeVisible();
  await expect(page.getByTestId("vqb-node-root")).toBeVisible();
  const ghost = graph.locator('[data-kind="ghost"]', { hasText: /orders/ }).first();
  await ghost.click();
  await expect(sql(page)).toContainText(/LEFT JOIN\s+`demo`\.`orders`/);
  const step = graph.locator('[data-kind="step"]').first();
  await expect(step).toBeVisible();
  await expect(graph.locator('[data-testid^="vqb-edge-j"]').first()).toHaveAttribute("data-dashed", "0");
  await graph.locator('[data-testid^="vqb-edge-j"] g').first().click();
  await expect(sql(page)).toContainText(/INNER JOIN/);
  await graph.locator('[data-testid^="vqb-node-remove-"]').first().click();
  await expect(sql(page)).not.toContainText(/JOIN/);
});

test("graph: custom polymorphic relation appears dashed", async ({ page }) => {
  await openVqb(page);
  await page.getByTestId("vqb-root-table").selectOption("demo.comments");
  await defineCommentable(page);
  await page.keyboard.press("Escape");
  const graph = page.getByTestId("vqb-graph");
  await graph.locator('[data-kind="ghost"]', { hasText: /commentable/ }).first().click();
  await expect(graph.locator('[data-testid^="vqb-edge-j"]').first()).toHaveAttribute("data-dashed", "1");
  await expect(sql(page)).toContainText("commentable_type");
});

test("sections can be resized by dragging and keyboard", async ({ page }) => {
  await openVqb(page);
  const graph = page.getByTestId("vqb-graph");
  const h0 = (await graph.boundingBox())!.height;
  const split = page.getByTestId("vqb-split-top");
  await split.focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowDown");
  await expect.poll(async () => (await graph.boundingBox())!.height).toBeGreaterThan(h0 + 40);
  const w0 = (await graph.boundingBox())!.width;
  const sx = page.getByTestId("vqb-split-x");
  const b = (await sx.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x - 120, b.y + b.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await graph.boundingBox())!.width).toBeLessThan(w0 - 60);
  const sqlBox = page.getByTestId("vqb-split-sql");
  const s0 = (await sql(page).boundingBox())!.height;
  await sqlBox.focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowUp");
  await expect(sql(page)).toBeVisible();
  expect(s0).toBeGreaterThan(0);
});
