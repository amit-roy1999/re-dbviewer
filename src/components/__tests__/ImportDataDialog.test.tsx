import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });

const h = vi.hoisted(() => ({
  invoke: vi.fn(async (..._a: unknown[]) => undefined as unknown),
  open: vi.fn(async (..._a: unknown[]) => "/tmp/users.csv" as string | null),
  readBytesFile: vi.fn(),
  saveTextFile: vi.fn(async (..._a: unknown[]) => "/tmp/errs.csv" as string | null),
  notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => h.invoke(...a) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: (...a: unknown[]) => h.open(...a) }));
vi.mock("@/lib/fileApi", () => ({ readBytesFile: (...a: unknown[]) => h.readBytesFile(...a) }));
vi.mock("@/lib/saveFile", () => ({ saveTextFile: (...a: unknown[]) => h.saveTextFile(...a) }));
vi.mock("@/lib/notify", () => ({ notify: h.notify }));

import { ImportDataDialog, type ImportDataDialogProps } from "@/components/ImportDataDialog";
import { FULL_PERMISSIONS, type QueryResult, type TableDetails } from "@/types";

const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
const ok: QueryResult = { columns: [], rows: [], rowsAffected: 0 };
const details: TableDetails = {
  columns: [
    { name: "id", dataType: "integer", nullable: false, defaultValue: null, isPk: true },
    { name: "name", dataType: "varchar(50)", nullable: true, defaultValue: null, isPk: false },
  ],
  foreignKeys: [],
  indexes: [],
};

let runSql: ReturnType<typeof vi.fn>;
let onImported: ReturnType<typeof vi.fn>;
let confirm: ReturnType<typeof vi.fn>;

function setup(over: Partial<ImportDataDialogProps> = {}, csv = "id,name\n1,Ada\n2,Bob\n") {
  h.readBytesFile.mockResolvedValue(bytes(csv));
  render(
    <ImportDataDialog
      open
      onClose={() => {}}
      engine="sqlite"
      connectionId="c1"
      table="users"
      tables={["users"]}
      permissions={FULL_PERMISSIONS}
      safeMode={false}
      confirmDestructive={false}
      txActive={false}
      runSql={runSql as unknown as ImportDataDialogProps["runSql"]}
      describe={async () => details}
      confirm={confirm as unknown as ImportDataDialogProps["confirm"]}
      onImported={onImported as unknown as ImportDataDialogProps["onImported"]}
      {...over}
    />,
  );
  return userEvent.setup();
}

type U = ReturnType<typeof userEvent.setup>;
const pick = async (u: U) => {
  await u.click(screen.getByTestId("import-browse"));
  await waitFor(() => expect(screen.getByTestId("import-preview")).toBeTruthy());
};
const toMapping = async (u: U) => {
  await pick(u);
  await u.click(screen.getByTestId("import-next"));
  await waitFor(() => expect((screen.getByTestId("import-map-id") as HTMLSelectElement).value).toBe("id"));
};
const toReview = async (u: U) => {
  await toMapping(u);
  await u.click(screen.getByTestId("import-next"));
  await screen.findByTestId("import-run");
};
const sqls = () => runSql.mock.calls.map((c) => String(c[0]));

describe("ImportDataDialog", () => {
  beforeEach(() => {
    runSql = vi.fn(async () => ok);
    onImported = vi.fn();
    confirm = vi.fn(async () => true);
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("previews the file and auto-maps columns", async () => {
    const u = setup();
    await toMapping(u);
    expect((screen.getByTestId("import-map-name") as HTMLSelectElement).value).toBe("name");
  });

  it("previews rows after choosing a file", async () => {
    const u = setup();
    await pick(u);
    expect(within(screen.getByTestId("import-preview")).getByText("Ada")).toBeTruthy();
  });

  it("unmapping a column drops it from the INSERT; no mapped columns blocks Next", async () => {
    const u = setup();
    await toMapping(u);
    await u.selectOptions(screen.getByTestId("import-map-name"), "");
    await u.click(screen.getByTestId("import-next"));
    await u.click(await screen.findByTestId("import-run"));
    await waitFor(() => expect(onImported).toHaveBeenCalled());
    const ins = sqls().find((s) => s.startsWith("INSERT"))!;
    expect(ins).toContain('("id")');
    expect(ins).not.toContain("name");
  });

  it("disables Next when nothing is mapped", async () => {
    const u = setup();
    await toMapping(u);
    await u.selectOptions(screen.getByTestId("import-map-id"), "");
    await u.selectOptions(screen.getByTestId("import-map-name"), "");
    expect((screen.getByTestId("import-next") as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows a validation issue for a bad number and blocks all-or-nothing", async () => {
    const u = setup({}, "id,name\nabc,Ada\n2,Bob\n");
    await toReview(u);
    expect(screen.getByTestId("import-issues").textContent).toContain("not a valid integer");
    expect((screen.getByTestId("import-run") as HTMLButtonElement).disabled).toBe(true);
  });

  it("runs BEGIN, one INSERT batch, COMMIT; progress reaches 100", async () => {
    const u = setup();
    await toReview(u);
    await u.click(screen.getByTestId("import-run"));
    await waitFor(() => expect(onImported).toHaveBeenCalledWith({ table: "users", rows: 2, created: false }));
    const s = sqls();
    expect(s[0]).toBe("BEGIN");
    expect(s[1]).toMatch(/^INSERT INTO "users" \("id", "name"\) VALUES \(1, 'Ada'\), \(2, 'Bob'\)/);
    expect(s[2]).toBe("COMMIT");
    const bar = within(screen.getByTestId("import-progress")).getByRole("progressbar");
    expect(bar.getAttribute("aria-valuenow")).toBe("100");
    expect(h.notify.success).toHaveBeenCalled();
  });

  it("rolls back and shows the error when a batch fails (all or nothing); error CSV downloads", async () => {
    runSql = vi.fn(async (sql: string) => {
      if (sql.startsWith("INSERT")) throw new Error("duplicate key");
      return ok;
    });
    const u = setup();
    await toReview(u);
    await u.click(screen.getByTestId("import-run"));
    await waitFor(() => expect(sqls()).toContain("ROLLBACK"));
    expect((await screen.findAllByText(/duplicate key/)).length).toBeGreaterThan(0);
    expect(h.notify.error).toHaveBeenCalled();
    expect(onImported).not.toHaveBeenCalled();
    await u.click(screen.getByTestId("import-errors-download"));
    await waitFor(() => expect(h.saveTextFile).toHaveBeenCalled());
    expect((h.saveTextFile.mock.calls[0][0] as { contents: string }).contents).toContain("_error");
  });

  it("cancel stops further batches, calls cancel_query, then rolls back", async () => {
    let release!: () => void;
    runSql = vi.fn(async (sql: string) => {
      if (sql.startsWith("INSERT")) await new Promise<void>((r) => (release = r));
      return ok;
    });
    const u = setup({}, "id,name\n1,Ada\n2,Bob\n3,Cy\n");
    await toReview(u);
    await u.click(screen.getByTestId("import-run"));
    await u.click(await screen.findByTestId("import-cancel"));
    expect(h.invoke).toHaveBeenCalledWith("cancel_query", {});
    release();
    await waitFor(() => expect(sqls()).toContain("ROLLBACK"));
    expect(sqls().filter((s) => s.startsWith("INSERT")).length).toBe(1);
    expect(sqls()).not.toContain("COMMIT");
    expect(onImported).not.toHaveBeenCalled();
  });

  it("dry run ends with ROLLBACK and says Dry run", async () => {
    const u = setup();
    await toReview(u);
    await u.click(screen.getByTestId("import-dry-run"));
    await u.click(screen.getByTestId("import-run"));
    await waitFor(() => expect(h.notify.success).toHaveBeenCalled());
    const all = sqls();
    expect(all[all.length - 1]).toBe("ROLLBACK");
    expect(sqls()).not.toContain("COMMIT");
    expect(String(h.notify.success.mock.calls[0][0])).toContain("Dry run");
    expect(onImported).not.toHaveBeenCalled();
  });

  it("disables Import without INSERT permission", async () => {
    const u = setup({ permissions: { ...FULL_PERMISSIONS, allowInsert: false } });
    await toReview(u);
    expect((screen.getByTestId("import-run") as HTMLButtonElement).disabled).toBe(true);
  });

  it("disables upsert without UPDATE permission", async () => {
    const d = { ...details, indexes: [{ name: "pk", unique: true, columns: ["id"] }] };
    const u = setup({ permissions: { ...FULL_PERMISSIONS, allowUpdate: false }, describe: async () => d });
    await toMapping(u);
    const opt = within(screen.getByTestId("import-conflict")).getByRole("option", { name: /Upsert/ });
    expect((opt as HTMLOptionElement).disabled).toBe(true);
  });

  it("confirms once before writing in safe mode", async () => {
    const u = setup({ safeMode: true });
    await toReview(u);
    await u.click(screen.getByTestId("import-run"));
    await waitFor(() => expect(onImported).toHaveBeenCalled());
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.invocationCallOrder[0]).toBeLessThan(runSql.mock.invocationCallOrder[0]);
  });

  it("new table: DDL preview and CREATE TABLE runs first", async () => {
    const u = setup({ table: null });
    await pick(u);
    await u.click(screen.getByTestId("import-next"));
    await u.type(await screen.findByTestId("import-new-name"), "people");
    await u.click(screen.getByTestId("import-next"));
    await screen.findByTestId("import-run");
    await u.click(screen.getByText(/CREATE TABLE preview/));
    expect(screen.getByTestId("import-ddl").textContent).toContain("CREATE TABLE");
    await u.click(screen.getByTestId("import-run"));
    await waitFor(() => expect(onImported).toHaveBeenCalledWith({ table: "people", rows: 2, created: true }));
    expect(sqls()[0]).toContain("CREATE TABLE");
  });
});
