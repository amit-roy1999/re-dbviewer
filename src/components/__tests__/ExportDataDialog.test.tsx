import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
vi.mock("@/lib/saveFile", () => ({
  saveTextFile: vi.fn().mockResolvedValue("/tmp/out"),
  saveBytesFile: vi.fn().mockResolvedValue("/tmp/out"),
}));
vi.mock("@/lib/notify", () => ({ notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/excelExport", () => ({ resultToXlsxBuffer: vi.fn(() => new ArrayBuffer(4)) }));

import { ExportDataDialog, type ExportSource } from "@/components/ExportDataDialog";
import { saveBytesFile, saveTextFile } from "@/lib/saveFile";
import type { QueryResult } from "@/types";

const source: ExportSource = {
  kind: "table",
  table: "main.users",
  defaultName: "users",
  description: "Table main.users",
  sql: "SELECT * FROM t LIMIT 100000",
  tableColumns: ["id", "name", "note"],
};

const buildTableSql = vi.fn(
  (cols: string[] | null, limit: number | null) =>
    `SELECT ${cols ? cols.join(",") : "*"} FROM t${limit ? ` LIMIT ${limit}` : ""}`,
);
const res = (columns: string[], rows: unknown[][]): QueryResult => ({ columns, rows, rowsAffected: null });
const runSql = vi.fn(async (sql: string) => {
  if (sql.includes("_export")) return res(["x"], [[1]]);
  if (sql.includes("id,note")) return res(["id", "note"], [[1, null], [2, "x"]]);
  return res(["id", "name", "note"], [[1, "a,b", null]]);
});
const loadSqlDump = vi.fn(async () => "CREATE TABLE t();");

function setup() {
  render(
    <ExportDataDialog
      open
      onClose={() => {}}
      source={source}
      engine="sqlite"
      buildTableSql={buildTableSql}
      runSql={runSql}
      loadSqlDump={loadSqlDump}
    />,
  );
  return userEvent.setup();
}

describe("ExportDataDialog", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("renders generated SQL and columns", async () => {
    setup();
    expect(screen.getByTestId("export-sql")).toHaveValue("SELECT * FROM t LIMIT 100000");
    expect(screen.getByText("Generated")).toBeInTheDocument();
    expect(screen.getByTestId("export-col-name")).toBeChecked();
    await waitFor(() => expect(screen.getByTestId("export-preview")).toBeInTheDocument());
    expect(runSql).toHaveBeenCalledWith("SELECT * FROM t LIMIT 20");
  });

  it("regenerates SQL when a column is unselected", async () => {
    const user = setup();
    await user.click(screen.getByTestId("export-col-name"));
    expect(buildTableSql).toHaveBeenLastCalledWith(["id", "note"], 100000);
    expect(screen.getByTestId("export-sql")).toHaveValue("SELECT id,note FROM t LIMIT 100000");
    expect(screen.getByTestId("export-format-sqldump")).toBeDisabled();
  });

  it("shows per-format options", async () => {
    const user = setup();
    expect(screen.getByTestId("export-delimiter")).toBeInTheDocument();
    await user.click(screen.getByTestId("export-format-inserts"));
    expect(screen.queryByTestId("export-delimiter")).not.toBeInTheDocument();
    expect(screen.getByTestId("export-insert-table")).toHaveValue("users");
  });

  it("custom query: marks custom, previews and updates columns", async () => {
    const user = setup();
    await user.click(screen.getByTestId("export-edit-query"));
    const ta = screen.getByTestId("export-sql");
    await user.clear(ta);
    await user.type(ta, "SELECT 1 AS x");
    await user.tab();
    expect(screen.getByText("Custom query")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("export-col-x")).toBeInTheDocument());
    expect(runSql).toHaveBeenCalledWith(expect.stringMatching(/AS _export LIMIT 20$/));
    expect(screen.queryByTestId("export-col-name")).not.toBeInTheDocument();
  });

  it("rejects non-SELECT SQL", async () => {
    const user = setup();
    await user.click(screen.getByTestId("export-edit-query"));
    const ta = screen.getByTestId("export-sql");
    await user.clear(ta);
    await user.type(ta, "DELETE FROM t");
    expect(screen.getByText(/Only SELECT/)).toBeInTheDocument();
    expect(screen.getByTestId("export-run")).toBeDisabled();
  });

  it("exports CSV with selected columns only", async () => {
    const user = setup();
    await user.click(screen.getByTestId("export-col-name"));
    await user.click(screen.getByTestId("export-run"));
    await waitFor(() => expect(saveTextFile).toHaveBeenCalled());
    expect(runSql).toHaveBeenCalledWith("SELECT id,note FROM t LIMIT 100001");
    expect(saveTextFile).toHaveBeenCalledWith({
      defaultName: "users.csv",
      extensions: ["csv"],
      contents: "id,note\n1,\n2,x",
    });
  });

  it("exports XLSX through saveBytesFile", async () => {
    const user = setup();
    await user.click(screen.getByTestId("export-format-xlsx"));
    await user.click(screen.getByTestId("export-run"));
    await waitFor(() => expect(saveBytesFile).toHaveBeenCalled());
    expect(vi.mocked(saveBytesFile).mock.calls[0][0].defaultName).toBe("users.xlsx");
    expect(saveTextFile).not.toHaveBeenCalled();
  });

  it("sqldump uses loadSqlDump", async () => {
    const user = setup();
    await user.click(screen.getByTestId("export-format-sqldump"));
    await user.click(screen.getByTestId("export-run"));
    await waitFor(() => expect(saveTextFile).toHaveBeenCalled());
    expect(loadSqlDump).toHaveBeenCalled();
    expect(vi.mocked(saveTextFile).mock.calls[0][0].contents).toBe("CREATE TABLE t();");
  });

  describe("progress", () => {
    const pageRows = (n: number) => Array.from({ length: n }, (_, i) => [i, "n", null]);
    const chunkSetup = (run: (sql: string) => Promise<QueryResult>, build = buildTableSql) => {
      const buildCountSql = vi.fn(() => "SELECT COUNT(*) FROM t");
      render(
        <ExportDataDialog
          open
          onClose={() => {}}
          source={{ ...source, pkColumns: ["id"] }}
          engine="sqlite"
          buildTableSql={build}
          buildCountSql={buildCountSql}
          runSql={run}
        />,
      );
      return userEvent.setup();
    };

    it("fetches in pages with a real percentage", async () => {
      const build = vi.fn(
        (_c: string[] | null, limit: number | null, page?: { offset: number; orderBy: string[] }) =>
          page ? `PAGE ${page.offset} ${limit}` : "SELECT * FROM t LIMIT 20",
      );
      let release: (() => void) | null = null;
      const run = vi.fn(async (sql: string) => {
        if (sql.startsWith("SELECT COUNT")) return res(["c"], [[45000]]);
        if (sql === "PAGE 20000 20000") await new Promise<void>((r) => (release = r));
        const m = /^PAGE (\d+) (\d+)$/.exec(sql);
        if (m) return res(["id", "name", "note"], pageRows(Number(m[2])));
        return res(["id", "name", "note"], [[1, "a", null]]);
      });
      const user = chunkSetup(run, build);
      await waitFor(() => expect(screen.getByTestId("export-preview")).toBeInTheDocument());
      await user.click(screen.getByTestId("export-run"));
      await waitFor(() =>
        expect(screen.getByTestId("export-progress").querySelector("[role=progressbar]")).toHaveAttribute(
          "aria-valuenow",
          "44",
        ),
      );
      release!();
      await waitFor(() => expect(saveTextFile).toHaveBeenCalled());
      expect(build).toHaveBeenCalledWith(null, 20000, { offset: 0, orderBy: ["id"] });
      expect(build).toHaveBeenCalledWith(null, 20000, { offset: 20000, orderBy: ["id"] });
      expect(build).toHaveBeenCalledWith(null, 5000, { offset: 40000, orderBy: ["id"] });
    });

    it("cancel stops further pages and writes nothing", async () => {
      let release: (() => void) | null = null;
      const run = vi.fn(async (sql: string) => {
        if (sql.startsWith("SELECT COUNT")) return res(["c"], [[45000]]);
        if (sql.startsWith("PAGE")) {
          await new Promise<void>((r) => (release = r));
          return res(["id", "name", "note"], pageRows(20000));
        }
        return res(["id", "name", "note"], [[1, "a", null]]);
      });
      const build = vi.fn((_c: string[] | null, _l: number | null, page?: { offset: number }) =>
        page ? `PAGE ${page.offset}` : "SELECT * FROM t LIMIT 20",
      );
      const user = chunkSetup(run, build);
      await waitFor(() => expect(screen.getByTestId("export-preview")).toBeInTheDocument());
      await user.click(screen.getByTestId("export-run"));
      await waitFor(() => expect(release).not.toBeNull());
      await user.click(screen.getByTestId("export-cancel"));
      release!();
      await new Promise((r) => setTimeout(r, 20));
      expect(run.mock.calls.filter(([q]) => q.startsWith("PAGE"))).toHaveLength(1);
      expect(saveTextFile).not.toHaveBeenCalled();
      expect(screen.queryByTestId("export-cancel")).not.toBeInTheDocument();
    });

    it("custom query shows an indeterminate bar", async () => {
      let release: (() => void) | null = null;
      const run = vi.fn(async (sql: string) => {
        if (sql.includes("_export LIMIT 100001")) {
          await new Promise<void>((r) => (release = r));
          return res(["x"], [[1]]);
        }
        return res(["x"], [[1]]);
      });
      render(
        <ExportDataDialog
          open
          onClose={() => {}}
          source={{ ...source, kind: "query", sql: "SELECT 1 AS x" }}
          engine="sqlite"
          runSql={run}
        />,
      );
      const user = userEvent.setup();
      await waitFor(() => expect(screen.getByTestId("export-col-x")).toBeInTheDocument());
      await user.click(screen.getByTestId("export-run"));
      const bar = await waitFor(() => {
        const b = screen.getByTestId("export-progress").querySelector("[role=progressbar]");
        expect(b).not.toBeNull();
        return b!;
      });
      expect(bar).not.toHaveAttribute("aria-valuenow");
      release!();
      await waitFor(() => expect(saveTextFile).toHaveBeenCalled());
    });
  });
});
