import { beforeEach, describe, expect, it } from "vitest";
import {
  findParams,
  loadParamValues,
  paramLiteral,
  paramNames,
  saveParamValues,
  substituteParams,
  validateParam,
  type ParamValue,
} from "@/lib/sqlParams";

const pv = (value: string, type: ParamValue["type"] = "auto", isNull = false): ParamValue => ({
  type, value, isNull,
});
const names = (sql: string, engine = "postgres") => findParams(sql, engine).map((r) => r.name);

describe("findParams", () => {
  it("finds colon and brace params with offsets", () => {
    const sql = "SELECT :id, ${n}";
    const r = findParams(sql, "postgres");
    expect(r).toEqual([
      { name: "id", start: 7, end: 10, syntax: "colon" },
      { name: "n", start: 12, end: 16, syntax: "brace" },
    ]);
    expect(sql.slice(r[1].start, r[1].end)).toBe("${n}");
  });

  it("ignores strings, double quotes, comments on every engine", () => {
    for (const e of ["postgres", "mysql", "mariadb", "mssql", "sqlite"]) {
      expect(names("SELECT 'a :x', \"col:x\", 'it''s :y' -- :z\n/* :w */", e)).toEqual([]);
    }
  });

  it("per-engine quoting", () => {
    expect(names("SELECT `a :x`", "mysql")).toEqual([]);
    expect(names("SELECT `a :x`", "sqlite")).toEqual(["x"]);
    expect(names("SELECT [a :x]", "mssql")).toEqual([]);
    expect(names("SELECT [a :x]", "postgres")).toEqual(["x"]);
    expect(names("SELECT 1 # :x\n, :y", "mysql")).toEqual(["y"]);
    expect(names("SELECT 1 # :x", "postgres")).toEqual(["x"]);
    expect(names("SELECT $$ :x $$, :y", "postgres")).toEqual(["y"]);
    expect(names("SELECT $f$ :x $f$, :y", "postgres")).toEqual(["y"]);
    expect(names("SELECT $$ :x $$", "mysql")).toEqual(["x"]);
  });

  it("mysql backslash-escaped quote", () => {
    expect(names("SELECT 'a\\' :x', :y", "mysql")).toEqual(["y"]);
  });

  it("ignores casts, :=, times, $1", () => {
    expect(names("SELECT a::text")).toEqual([]);
    expect(names("SELECT @x := 1", "mysql")).toEqual([]);
    expect(names("SELECT 12:30")).toEqual([]);
    expect(names("SELECT $1")).toEqual([]);
    expect(names("SELECT a[1:n]")).toEqual([]);
  });

  it(":id::int gives one ref", () => {
    expect(findParams("SELECT :id::int", "postgres")).toEqual([
      { name: "id", start: 7, end: 10, syntax: "colon" },
    ]);
  });

  it("keeps duplicates and ignores malformed braces", () => {
    expect(names(":a + :a")).toEqual(["a", "a"]);
    expect(names("${a")).toEqual([]);
  });
});

describe("paramNames", () => {
  it("dedupes in first-seen order across statements", () => {
    expect(paramNames(["SELECT :b, :a", "SELECT ${a}, :c"], "postgres")).toEqual(["b", "a", "c"]);
  });
});

describe("paramLiteral", () => {
  it("auto", () => {
    expect(paramLiteral(pv("42"), "postgres")).toBe("42");
    expect(paramLiteral(pv("-1.5e3"), "postgres")).toBe("-1.5e3");
    expect(paramLiteral(pv("007"), "postgres")).toBe("'007'");
    expect(paramLiteral(pv("a'b"), "postgres")).toBe("'a''b'");
    expect(paramLiteral(pv(""), "postgres")).toBe("''");
  });
  it("number", () => {
    expect(paramLiteral(pv("12", "number"), "mysql")).toBe("12");
    expect(() => paramLiteral(pv("1e", "number"), "mysql")).toThrow("Not a number");
    expect(validateParam(pv("x", "number"))).toBe("Not a number");
    expect(validateParam(pv("1", "number"))).toBeNull();
  });
  it("text", () => {
    expect(paramLiteral(pv("42", "text"), "postgres")).toBe("'42'");
    expect(paramLiteral(pv("a\\b", "text"), "mysql")).toBe("'a\\\\b'");
  });
  it("boolean", () => {
    expect(paramLiteral(pv("yes", "boolean"), "postgres")).toBe("TRUE");
    expect(paramLiteral(pv("YES", "boolean"), "mysql")).toBe("1");
    expect(paramLiteral(pv("false", "boolean"), "postgres")).toBe("FALSE");
    expect(paramLiteral(pv("0", "boolean"), "postgres")).toBe("FALSE");
    expect(paramLiteral(pv("no", "boolean"), "mssql")).toBe("0");
    expect(() => paramLiteral(pv("maybe", "boolean"), "mysql")).toThrow();
  });
  it("list", () => {
    expect(paramLiteral(pv("1, a", "list"), "postgres")).toBe("1, 'a'");
    expect(() => paramLiteral(pv(" , ", "list"), "postgres")).toThrow(
      "List needs at least one value",
    );
  });
  it("null wins", () => {
    for (const t of ["auto", "text", "number", "boolean", "list", "raw"] as const) {
      expect(paramLiteral(pv("zzz", t, true), "postgres")).toBe("NULL");
      expect(validateParam(pv("zzz", t, true))).toBeNull();
    }
  });
  it("raw passes through", () => {
    expect(paramLiteral(pv("now()", "raw"), "postgres")).toBe("now()");
  });
});

describe("substituteParams", () => {
  it("replaces every occurrence and keeps the rest", () => {
    const v = { id: pv("2"), n: pv("O'Brien") };
    expect(
      substituteParams("SELECT ':id', :id::int, ${n}, a::text, :id", v, "postgres"),
    ).toBe("SELECT ':id', 2::int, 'O''Brien', a::text, 2");
  });
  it("throws on missing name", () => {
    expect(() => substituteParams("SELECT :x", {}, "postgres")).toThrow(/x/);
  });
});

describe("storage", () => {
  beforeEach(() => localStorage.clear());
  it("round-trips", () => {
    saveParamValues("c1", { a: pv("1") });
    expect(loadParamValues("c1")).toEqual({ a: pv("1") });
    expect(loadParamValues("other")).toEqual({});
  });
  it("corrupt JSON gives {}", () => {
    localStorage.setItem("re-dbviewer:query-params:c1", "{nope");
    expect(loadParamValues("c1")).toEqual({});
  });
  it("skips huge values", () => {
    saveParamValues("c1", { big: pv("x".repeat(10001)), ok: pv("1") });
    expect(Object.keys(loadParamValues("c1"))).toEqual(["ok"]);
  });
  it("caps at 200 names, most recent win", () => {
    const first: Record<string, ParamValue> = {};
    for (let i = 0; i < 200; i++) first[`p${i}`] = pv("1");
    saveParamValues("c1", first);
    saveParamValues("c1", { fresh: pv("2") });
    const got = loadParamValues("c1");
    expect(Object.keys(got)).toHaveLength(200);
    expect(got.fresh).toEqual(pv("2"));
    expect(got.p0).toBeUndefined();
    expect(got.p1).toBeDefined();
  });
});
