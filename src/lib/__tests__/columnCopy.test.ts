import { describe, expect, it } from "vitest";
import {
  COPY_PRESETS,
  COLUMN_VALUES_LIMIT,
  DEFAULT_COPY_OPTIONS,
  applyValueFilters,
  extForPreset,
  valuesToCsv,
  buildInClause,
  formatValues,
  type CopyOptions,
} from "@/lib/columnCopy";

const V = ["a", 1, null, "it's", ""];
// Mirrors ColumnCopyDialog.pickPreset: a preset replaces the json/nullText flags instead of inheriting defaults.
const preset = (id: string): CopyOptions => ({
  ...DEFAULT_COPY_OPTIONS,
  json: undefined,
  nullText: undefined,
  ...COPY_PRESETS.find((p) => p.id === id)!,
});
const fmt = (id: string, extra: Partial<CopyOptions> = {}, values: unknown[] = V) =>
  formatValues(values, { ...preset(id), ...extra }, "c");

describe("formatValues presets", () => {
  it("json array", () => expect(fmt("json-array")).toBe(`["a", 1, null, "it's", ""]`));
  it("js array", () => expect(fmt("js-array")).toBe(`['a', 1, null, 'it''s', '']`));
  it("sql list", () => expect(fmt("sql-list")).toBe(`('a', 1, NULL, 'it''s', '')`));
  it("comma", () => expect(fmt("comma")).toBe("a, 1, NULL, it's, "));
  it("quoted comma", () => expect(fmt("quoted-comma")).toBe(`'a', 1, NULL, 'it''s', ''`));
  it("lines", () => expect(fmt("lines")).toBe("a\n1\nNULL\nit's\n"));
  it("tab", () => expect(fmt("tab")).toBe("a\t1\tNULL\tit's\t"));
  it("json objects", () =>
    expect(fmt("json-objects", {}, ["a", null])).toBe(`[{"c":"a"}, {"c":null}]`));
});

describe("formatValues options", () => {
  it("unique keeps first occurrence", () =>
    expect(fmt("comma", { unique: true }, ["b", "a", "b", "a", "c"])).toBe("b, a, c"));
  it("skipNull", () => expect(fmt("comma", { skipNull: true })).toBe("a, 1, it's, "));
  it("skipEmpty", () => expect(fmt("comma", { skipEmpty: true })).toBe("a, 1, NULL, it's"));
  it("trim", () => expect(fmt("comma", { trim: true }, [" a ", "b "])).toBe("a, b"));
  it("custom separator escapes", () =>
    expect(fmt("comma", { separator: "\\n" }, ["a", "b"])).toBe("a\nb"));
  it("double and backtick quotes double the quote char", () => {
    expect(fmt("comma", { quote: "double" }, ['x"y'])).toBe('"x""y"');
    expect(fmt("comma", { quote: "backtick" }, ["x`y"])).toBe("`x``y`");
  });
});

describe("buildInClause", () => {
  it("mysql uses backticks and escapes", () =>
    expect(buildInClause("name", ["a", "it's", "b\\c"], "mysql")).toBe(
      "`name` IN ('a', 'it''s', 'b\\\\c')",
    ));
  it("postgres uses double quotes, numbers unquoted", () =>
    expect(buildInClause("id", [1, 2, 1], "postgres")).toBe('"id" IN (1, 2)'));
  it("sqlite", () => expect(buildInClause("n", ["x"], "sqlite")).toBe(`"n" IN ('x')`));
  it("mixed NULL", () =>
    expect(buildInClause("n", ["x", null], "sqlite")).toBe(`("n" IN ('x') OR "n" IS NULL)`));
  it("only NULL", () => expect(buildInClause("n", [null, null], "mysql")).toBe("`n` IS NULL"));
  it("empty returns null", () => expect(buildInClause("n", [], "sqlite")).toBeNull());
  it("dedupes by type and text", () =>
    expect(buildInClause("n", ["1", 1, "1"], "sqlite")).toBe(`"n" IN ('1', 1)`));
});

describe("valuesToCsv / applyValueFilters / extForPreset", () => {
  it("header, quoting, null", () => {
    expect(valuesToCsv("c", ["a", 'b"c', "x,y", "l\nm", null, 2])).toBe('c\na\n"b""c"\n"x,y"\n"l\nm"\n\n2');
    expect(valuesToCsv("a,b", [])).toBe('"a,b"');
  });
  it("filters", () => {
    const o = { unique: true, skipNull: true, skipEmpty: true, trim: true };
    expect(applyValueFilters([" a ", "a", null, "", "b"], o)).toEqual(["a", "b"]);
    expect(applyValueFilters([1, null], { ...o, unique: false, skipNull: false })).toEqual([1, null]);
  });
  it("extensions", () => {
    expect(extForPreset("json-array")).toBe("json");
    expect(extForPreset("sql-list")).toBe("sql");
    expect(extForPreset("comma")).toBe("csv");
    expect(extForPreset("tab")).toBe("tsv");
    expect(extForPreset("lines")).toBe("txt");
    expect(extForPreset("custom")).toBe("txt");
  });
  it("limit", () => expect(COLUMN_VALUES_LIMIT).toBe(100000));
});
