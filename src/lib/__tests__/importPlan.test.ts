import { describe, expect, it } from "vitest";
import type { ColumnInfo } from "@/types";
import {
  autoMap,
  buildBatchSql,
  createTableSql,
  errorRowsCsv,
  inferColumnType,
  normalizeValue,
  sqlTypeFor,
  validateRows,
  type ColumnMap,
  type ImportOptions,
} from "../importPlan";

const opts = (p: Partial<ImportOptions> = {}): ImportOptions => ({
  emptyAsNull: true,
  trim: true,
  nullTokens: false,
  conflict: "insert",
  keyColumns: [],
  tx: "all",
  truncateFirst: false,
  batchSize: 500,
  ...p,
});
const col = (name: string, dataType: string, p: Partial<ColumnInfo> = {}): ColumnInfo => ({
  name,
  dataType,
  nullable: true,
  defaultValue: null,
  isPk: false,
  ...p,
});
const target = [col("id", "int", { nullable: false, isPk: true }), col("name", "varchar(5)")];

describe("inferColumnType", () => {
  const k = (v: (string | null)[]) => inferColumnType(v).kind;
  it("int vs bigint boundary", () => {
    expect(k(["1", "-2", "2147483647"])).toBe("integer");
    expect(k(["2147483648"])).toBe("bigint");
    expect(k(["1234567890123456789"])).toBe("text"); // 19 digits
  });
  it("leading zero is text", () => expect(k(["007", "8"])).toBe("text"));
  it("decimal precision and scale", () => {
    expect(inferColumnType(["1.50", "12.345", "3"])).toMatchObject({ kind: "decimal", precision: 5, scale: 3 });
  });
  it("float, boolean, date, datetime, mixed", () => {
    expect(k(["1e5", "2.5"])).toBe("float");
    expect(k(["Yes", "no", "T", "f", "TRUE"])).toBe("boolean");
    expect(k(["2024-01-31"])).toBe("date");
    expect(k(["2024-01-31T10:20:30Z", "2024-01-31 10:20", "2024-01-31T10:20:30.5+02:00"])).toBe("datetime");
    expect(k(["1", "abc"])).toBe("text");
  });
  it("ignores null and empty; all-empty is text", () => {
    expect(k(["", null, "5"])).toBe("integer");
    expect(k([null, ""])).toBe("text");
  });
  it("tracks maxLen", () => expect(inferColumnType(["ab", "abcd"]).maxLen).toBe(4));
});

describe("sqlTypeFor", () => {
  const T = (engine: string, kind: Parameters<typeof sqlTypeFor>[1]["kind"], extra = {}) =>
    sqlTypeFor(engine, { kind, maxLen: 10, ...extra });
  it.each([
    ["sqlite", ["INTEGER", "INTEGER", "NUMERIC", "REAL", "INTEGER", "TEXT", "TEXT", "TEXT", "TEXT"]],
    ["postgres", ["INTEGER", "BIGINT", "NUMERIC(10,2)", "DOUBLE PRECISION", "BOOLEAN", "DATE", "TIMESTAMP", "VARCHAR(255)", "TEXT"]],
    ["mysql", ["INT", "BIGINT", "DECIMAL(10,2)", "DOUBLE", "TINYINT(1)", "DATE", "DATETIME", "VARCHAR(255)", "LONGTEXT"]],
    ["mariadb", ["INT", "BIGINT", "DECIMAL(10,2)", "DOUBLE", "TINYINT(1)", "DATE", "DATETIME", "VARCHAR(255)", "LONGTEXT"]],
    ["mssql", ["INT", "BIGINT", "DECIMAL(10,2)", "FLOAT", "BIT", "DATE", "DATETIME2", "NVARCHAR(255)", "NVARCHAR(MAX)"]],
  ])("%s", (engine, exp) => {
    const dec = { precision: 10, scale: 2 };
    expect([
      T(engine, "integer"),
      T(engine, "bigint"),
      T(engine, "decimal", dec),
      T(engine, "float"),
      T(engine, "boolean"),
      T(engine, "date"),
      T(engine, "datetime"),
      T(engine, "text", { maxLen: 255 }),
      T(engine, "text", { maxLen: 256 }),
    ]).toEqual(exp);
  });
});

describe("autoMap / normalizeValue", () => {
  it("matches case-insensitively, then normalised; unknown skipped; target used once", () => {
    const t = [col("id", "int"), col("first_name", "text")];
    expect(autoMap(["ID", "First Name", "zzz", "id"], t)).toEqual([
      { source: "ID", target: "id" },
      { source: "First Name", target: "first_name" },
      { source: "zzz", target: null },
      { source: "id", target: null },
    ]);
  });
  it("normalizeValue", () => {
    expect(normalizeValue("  a ", opts())).toBe("a");
    expect(normalizeValue("  ", opts())).toBeNull();
    expect(normalizeValue("", opts({ emptyAsNull: false }))).toBe("");
    expect(normalizeValue("\\N", opts({ nullTokens: true }))).toBeNull();
    expect(normalizeValue("NULL", opts({ nullTokens: true }))).toBeNull();
    expect(normalizeValue("NULL", opts())).toBe("NULL");
    expect(normalizeValue(null, opts())).toBeNull();
    expect(normalizeValue(" a ", opts({ trim: false }))).toBe(" a ");
  });
});

describe("validateRows", () => {
  const maps: ColumnMap[] = [
    { source: "A", target: "id" },
    { source: "B", target: "name" },
  ];
  const run = (rows: (string | null)[][], o = opts()) => validateRows(rows, maps, ["A", "B"], target, o);
  it("non-numeric into INT", () => {
    expect(run([["x", "ok"], ["1.5", "ok"]])).toEqual([
      { row: 1, column: "id", message: '"x" is not a valid integer' },
      { row: 2, column: "id", message: '"1.5" is not a valid integer' },
    ]);
  });
  it("NULL into NOT NULL", () => {
    expect(run([["", "ok"]])).toEqual([{ row: 1, column: "id", message: "NULL in NOT NULL column" }]);
  });
  it("NOT NULL with default is fine", () => {
    const t = [col("id", "int", { nullable: false, defaultValue: "0" })];
    expect(validateRows([[null]], [{ source: "A", target: "id" }], ["A"], t, opts())).toEqual([]);
  });
  it("length over varchar(5)", () => {
    expect(run([["1", "abcdef"]])).toEqual([
      { row: 1, column: "name", message: "Value is 6 characters, column allows 5" },
    ]);
  });
  it("duplicate key in file only for skip/upsert", () => {
    const rows = [["1", "a"], ["2", "b"], ["1", "c"]];
    expect(run(rows)).toEqual([]);
    expect(run(rows, opts({ conflict: "upsert", keyColumns: ["id"] }))).toEqual([
      { row: 3, column: "id", message: "Duplicate key in file (first seen at row 1)" },
    ]);
  });
  it("skipped columns are not validated", () => {
    expect(validateRows([["x"]], [{ source: "A", target: null }], ["A"], target, opts())).toEqual([]);
  });
});

describe("buildBatchSql engine x mode", () => {
  const rows = [["1", "Ada"], ["2", "Bob"]];
  const cols = ["id", "name"];
  const t = [col("id", "int"), col("name", "text")];
  const o = (conflict: ImportOptions["conflict"]) => opts({ conflict, keyColumns: ["id"] });
  const q = (e: string) => (e === "mysql" || e === "mariadb" ? (s: string) => `\`${s}\`` : (s: string) => `"${s}"`);

  it.each(["sqlite", "postgres"])("%s", (e) => {
    const Q = q(e);
    const head = `INSERT INTO ${Q("t")} (${Q("id")}, ${Q("name")}) VALUES (1, 'Ada'), (2, 'Bob')`;
    expect(buildBatchSql(e, "t", cols, rows, t, o("insert"))).toBe(`${head};`);
    expect(buildBatchSql(e, "t", cols, rows, t, o("skip"))).toBe(`${head} ON CONFLICT ("id") DO NOTHING;`);
    expect(buildBatchSql(e, "t", cols, rows, t, o("upsert"))).toBe(
      `${head} ON CONFLICT ("id") DO UPDATE SET "name" = EXCLUDED."name";`,
    );
  });

  it.each(["mysql", "mariadb"])("%s", (e) => {
    const head = "INSERT INTO `t` (`id`, `name`) VALUES (1, 'Ada'), (2, 'Bob')";
    expect(buildBatchSql(e, "t", cols, rows, t, o("insert"))).toBe(`${head};`);
    expect(buildBatchSql(e, "t", cols, rows, t, o("skip"))).toBe(`${head} ON DUPLICATE KEY UPDATE \`id\` = \`id\`;`);
    expect(buildBatchSql(e, "t", cols, rows, t, o("upsert"))).toBe(
      `${head} ON DUPLICATE KEY UPDATE \`name\` = VALUES(\`name\`);`,
    );
  });

  it("mssql", () => {
    const vals = "(VALUES (1, 'Ada'), (2, 'Bob'))";
    expect(buildBatchSql("mssql", "t", cols, rows, t, o("insert"))).toBe(
      `INSERT INTO "t" ("id", "name") VALUES (1, 'Ada'), (2, 'Bob');`,
    );
    expect(buildBatchSql("mssql", "t", cols, rows, t, o("skip"))).toBe(
      `INSERT INTO "t" ("id", "name") SELECT "id", "name" FROM ${vals} AS s ("id", "name") WHERE NOT EXISTS (SELECT 1 FROM "t" AS tgt WHERE tgt."id" = s."id");`,
    );
    const merge = buildBatchSql("mssql", "t", cols, rows, t, o("upsert"));
    expect(merge).toBe(
      `MERGE INTO "t" AS tgt USING ${vals} AS src ("id", "name") ON tgt."id" = src."id" WHEN MATCHED THEN UPDATE SET tgt."name" = src."name" WHEN NOT MATCHED THEN INSERT ("id", "name") VALUES (src."id", src."name");`,
    );
    expect(merge.endsWith(";")).toBe(true);
  });

  it("only-key columns: upsert degrades to skip form", () => {
    const one = [["1"], ["2"]];
    expect(buildBatchSql("postgres", "t", ["id"], one, t, o("upsert"))).toBe(
      `INSERT INTO "t" ("id") VALUES (1), (2) ON CONFLICT ("id") DO NOTHING;`,
    );
    expect(buildBatchSql("mysql", "t", ["id"], one, t, o("upsert"))).toBe(
      "INSERT INTO `t` (`id`) VALUES (1), (2) ON DUPLICATE KEY UPDATE `id` = `id`;",
    );
    expect(buildBatchSql("mssql", "t", ["id"], one, t, o("upsert"))).toBe(
      `MERGE INTO "t" AS tgt USING (VALUES (1), (2)) AS src ("id") ON tgt."id" = src."id" WHEN NOT MATCHED THEN INSERT ("id") VALUES (src."id");`,
    );
  });

  it("dedupes keys inside the batch: last wins for upsert, first for skip", () => {
    const dup = [["1", "a"], ["2", "b"], ["1", "c"]];
    expect(buildBatchSql("sqlite", "t", cols, dup, t, o("upsert"))).toContain("VALUES (1, 'c'), (2, 'b') ON CONFLICT");
    expect(buildBatchSql("sqlite", "t", cols, dup, t, o("skip"))).toContain("VALUES (1, 'a'), (2, 'b') ON CONFLICT");
    expect(buildBatchSql("sqlite", "t", cols, dup, t, o("insert"))).toContain("VALUES (1, 'a'), (2, 'b'), (1, 'c');");
  });

  it("throws without keys, unmapped key, or >1000 mssql rows", () => {
    expect(() => buildBatchSql("sqlite", "t", cols, rows, t, opts({ conflict: "skip" }))).toThrow();
    expect(() => buildBatchSql("sqlite", "t", cols, rows, t, opts({ conflict: "skip", keyColumns: ["zz"] }))).toThrow();
    const many = Array.from({ length: 1001 }, (_, i) => [String(i), "x"]);
    expect(() => buildBatchSql("mssql", "t", cols, many, t, opts())).toThrow(/1000/);
    expect(() => buildBatchSql("postgres", "t", cols, many, t, opts())).not.toThrow();
  });
});

describe("buildBatchSql literals", () => {
  const t = [col("id", "int"), col("name", "text"), col("flag", "tinyint(1)"), col("b", "boolean")];
  const one = (e: string, cols: string[], row: (string | null)[]) =>
    buildBatchSql(e, "t", cols, [row], t, opts());

  it("numbers unquoted for numeric targets, quoted otherwise", () => {
    expect(one("postgres", ["id", "name"], ["12", "12"])).toBe(`INSERT INTO "t" ("id", "name") VALUES (12, '12');`);
  });
  it("NULL and empty -> NULL", () => {
    expect(one("sqlite", ["id", "name"], ["", null])).toBe(`INSERT INTO "t" ("id", "name") VALUES (NULL, NULL);`);
  });
  it("trims by default", () => {
    expect(one("sqlite", ["name"], ["  x "])).toBe(`INSERT INTO "t" ("name") VALUES ('x');`);
  });
  it("awkward values: quote, backslash, newline, semicolon", () => {
    expect(one("sqlite", ["name"], ["O'Brien"])).toBe(`INSERT INTO "t" ("name") VALUES ('O''Brien');`);
    expect(one("postgres", ["name"], ["a\\b"])).toBe(`INSERT INTO "t" ("name") VALUES ('a\\b');`);
    expect(one("mysql", ["name"], ["a\\b"])).toBe("INSERT INTO `t` (`name`) VALUES ('a\\\\b');");
    expect(one("mariadb", ["name"], ["it's\\"])).toBe("INSERT INTO `t` (`name`) VALUES ('it''s\\\\');");
    expect(one("sqlite", ["name"], ["a\nb"])).toBe(`INSERT INTO "t" ("name") VALUES ('a\nb');`);
    expect(one("postgres", ["name"], ["a;b; DROP TABLE t"])).toBe(
      `INSERT INTO "t" ("name") VALUES ('a;b; DROP TABLE t');`,
    );
  });
  it("mssql N prefix only for non-ASCII", () => {
    expect(one("mssql", ["name"], ["é"])).toBe(`INSERT INTO "t" ("name") VALUES (N'é');`);
    expect(one("mssql", ["name"], ["abc"])).toBe(`INSERT INTO "t" ("name") VALUES ('abc');`);
    expect(one("postgres", ["name"], ["é"])).toBe(`INSERT INTO "t" ("name") VALUES ('é');`);
  });
  it("boolean-ish: 1/0 on mysql and mssql, text on postgres", () => {
    expect(one("mysql", ["flag"], ["yes"])).toBe("INSERT INTO `t` (`flag`) VALUES (1);");
    expect(one("mysql", ["flag"], ["F"])).toBe("INSERT INTO `t` (`flag`) VALUES (0);");
    const bit = [col("flag", "bit")];
    expect(buildBatchSql("mssql", "t", ["flag"], [["true"]], bit, opts())).toBe(`INSERT INTO "t" ("flag") VALUES (1);`);
    expect(one("postgres", ["b"], ["yes"])).toBe(`INSERT INTO "t" ("b") VALUES ('yes');`);
  });
  it("schema-qualified table and unknown target (new table) quote text", () => {
    expect(buildBatchSql("postgres", "public.users", ["id"], [["1"]], null, opts())).toBe(
      `INSERT INTO "public"."users" ("id") VALUES ('1');`,
    );
  });
});

describe("createTableSql", () => {
  const maps: ColumnMap[] = [
    { source: "a", target: "id", newType: "INT" },
    { source: "b", target: "name", newType: "VARCHAR(255)" },
    { source: "c", target: null },
    { source: "d", target: "note" },
  ];
  it("with a PK", () => {
    expect(createTableSql("postgres", "people", maps, ["id"])).toBe(
      `CREATE TABLE "people" (\n  "id" INT NOT NULL,\n  "name" VARCHAR(255),\n  "note" TEXT,\n  PRIMARY KEY ("id")\n);`,
    );
  });
  it("no PK, mysql, default type", () => {
    expect(createTableSql("mysql", "p", [{ source: "x", target: "x" }], [])).toBe(
      "CREATE TABLE `p` (\n  `x` LONGTEXT\n);",
    );
  });
});

describe("errorRowsCsv", () => {
  it("adds _error, quotes, merges messages per row, ordered by row", () => {
    const rows = [["1", "a,b"], ["2", 'say "hi"'], [null, "z"]];
    const csv = errorRowsCsv(["id", "name"], rows, [
      { row: 3, column: "id", message: "NULL in NOT NULL column" },
      { row: 2, message: "boom" },
      { row: 2, column: "name", message: "too long" },
    ]);
    expect(csv).toBe(
      'id,name,_error\n2,"say ""hi""",boom; name: too long\n,z,id: NULL in NOT NULL column\n',
    );
  });
  it("header only with no issues", () => {
    expect(errorRowsCsv(["a"], [["1"]], [])).toBe("a,_error\n");
  });
});
