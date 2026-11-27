import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/dbApi", () => ({
  describeTable: vi.fn(),
  exportTableSql: vi.fn(),
  quoteIdent: (eng: string, s: string) =>
    eng === "mysql" ? `\`${s}\`` : `"${s}"`,
  runScript: vi.fn(),
  runSql: vi.fn(),
  shortName: (ref: string) => ref.split(".").pop() ?? ref,
  sqlLiteral: (v: unknown) =>
    v === null ? "NULL" : typeof v === "string" ? `'${v}'` : String(v),
}));

import {
  describeTable,
  exportTableSql,
  runScript,
  runSql,
} from "@/lib/dbApi";
import { migrateTables, migrationPercent, type MigrateProgress } from "@/lib/migrate";

const describeTableMock = vi.mocked(describeTable);
const exportTableSqlMock = vi.mocked(exportTableSql);
const runScriptMock = vi.mocked(runScript);
const runSqlMock = vi.mocked(runSql);

describe("migrateTables", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("copies same-engine schema and data", async () => {
    exportTableSqlMock.mockResolvedValue("CREATE TABLE users (id INT);");
    runScriptMock.mockResolvedValue(0);
    runSqlMock
      .mockResolvedValueOnce({
        columns: ["id"],
        rows: [[1], [2]],
        rowsAffected: null,
      })
      .mockResolvedValueOnce({ columns: [], rows: [], rowsAffected: 2 });

    const logs: string[] = [];
    const result = await migrateTables(
      {
        sourceId: "s",
        sourceEngine: "postgres",
        targetId: "t",
        targetEngine: "postgres",
        tables: ["public.users"],
        copySchema: true,
        copyData: true,
        dropExisting: false,
        batchSize: 100,
      },
      (l) => logs.push(l),
      () => false,
    );

    expect(exportTableSqlMock).toHaveBeenCalled();
    expect(runScriptMock).toHaveBeenCalled();
    expect(result).toEqual({ tables: 1, rows: 2 });
    expect(logs.some((l) => l.includes("schema created"))).toBe(true);
  });

  it("uses type map DDL across engines and respects cancel", async () => {
    describeTableMock.mockResolvedValue({
      columns: [
        {
          name: "id",
          dataType: "INT",
          nullable: false,
          defaultValue: null,
          isPk: true,
        },
      ],
      foreignKeys: [],
      indexes: [],
    });
    runSqlMock.mockResolvedValue({ columns: [], rows: [], rowsAffected: null });

    let cancel = false;
    const logs: string[] = [];
    await migrateTables(
      {
        sourceId: "s",
        sourceEngine: "mysql",
        targetId: "t",
        targetEngine: "postgres",
        tables: ["users", "orders"],
        copySchema: true,
        copyData: false,
        dropExisting: true,
        batchSize: 50,
      },
      (l) => {
        logs.push(l);
        cancel = true;
      },
      () => cancel,
    );

    expect(runSqlMock).toHaveBeenCalled();
    expect(logs.some((l) => /Cancelled/i.test(l))).toBe(true);
  });
});

describe("migrationPercent", () => {
  const base = { text: "", tablesDone: 0, tablesTotal: 4 };
  it("is null with no tables", () => {
    expect(migrationPercent({ ...base, tablesTotal: 0 })).toBeNull();
  });
  it("uses tables only when no counts", () => {
    expect(migrationPercent({ ...base, tablesDone: 1 })).toBe(25);
  });
  it("adds the partial current table", () => {
    expect(migrationPercent({ ...base, tablesDone: 1, tableRowsDone: 50, tableRowsTotal: 100 })).toBe(38);
  });
  it("prefers overall rows when all counts known", () => {
    expect(migrationPercent({ ...base, tablesDone: 1, rowsDone: 30, rowsTotal: 120 })).toBe(25);
  });
  it("falls back to tables when all tables are empty", () => {
    expect(migrationPercent({ ...base, tablesDone: 2, rowsDone: 0, rowsTotal: 0 })).toBe(50);
  });
});

describe("migrateTables progress", () => {
  it("counts source rows and reports real totals", async () => {
    runSqlMock.mockReset();
    runSqlMock
      .mockResolvedValueOnce({ columns: ["c"], rows: [[2]], rowsAffected: null })
      .mockResolvedValueOnce({ columns: ["id"], rows: [[1], [2]], rowsAffected: null })
      .mockResolvedValueOnce({ columns: [], rows: [], rowsAffected: 2 });
    const seen: MigrateProgress[] = [];
    await migrateTables(
      {
        sourceId: "s",
        sourceEngine: "postgres",
        targetId: "t",
        targetEngine: "postgres",
        tables: ["users"],
        copySchema: false,
        copyData: true,
        dropExisting: false,
        batchSize: 100,
      },
      () => {},
      () => false,
      (p) => seen.push(p),
    );
    expect(seen.every((p) => p.rowsTotal === 2)).toBe(true);
    expect(seen.some((p) => migrationPercent(p) === 100)).toBe(true);
  });
});
