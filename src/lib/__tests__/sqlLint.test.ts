import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import {
  createCheckCache,
  messageToDiagnostic,
  runDiagnosticsField,
  setRunDiagnostics,
  shouldCheck,
} from "@/lib/sqlLint";

describe("shouldCheck", () => {
  it("accepts DML/select after comments, rejects DDL/SET/BEGIN", () => {
    expect(shouldCheck("postgres", "SELECT 1")).toBe(true);
    expect(shouldCheck("mysql", "-- hi\n/* x */ with a as (select 1) select * from a")).toBe(true);
    expect(shouldCheck("sqlite", "delete from t")).toBe(true);
    expect(shouldCheck("postgres", "CREATE TABLE t(a int)")).toBe(false);
    expect(shouldCheck("postgres", "SET search_path = x")).toBe(false);
    expect(shouldCheck("postgres", "BEGIN")).toBe(false);
    expect(shouldCheck("postgres", "selected")).toBe(false);
    expect(shouldCheck("postgres", "   ")).toBe(false);
  });
  it("skips mssql and long text", () => {
    expect(shouldCheck("mssql", "select 1")).toBe(false);
    expect(shouldCheck("postgres", "select " + "a".repeat(20_001))).toBe(false);
  });
});

describe("check cache", () => {
  it("stores null results and evicts least recently used", () => {
    const c = createCheckCache(2);
    c.set("a", null);
    c.set("b", "err");
    expect(c.has("a")).toBe(true);
    expect(c.get("a")).toBeNull();
    c.set("c", null); // evicts b (a was refreshed)
    expect(c.has("b")).toBe(false);
    expect(c.has("a")).toBe(true);
    expect(c.has("c")).toBe(true);
  });
});

describe("messageToDiagnostic", () => {
  const stmt = { from: 10, to: 25, text: "SELECT * FORM t" };
  it("maps located error to doc offsets", () => {
    const d = messageToDiagnostic(
      "postgres",
      'syntax error at or near "FORM" (at character 10)',
      stmt,
    );
    expect(d.severity).toBe("error");
    expect(d.from).toBe(10 + 9);
    expect(d.to).toBe(10 + 13);
    expect(d.message).toBe('syntax error at or near "FORM"');
  });
  it("falls back to whole statement", () => {
    const d = messageToDiagnostic("postgres", "boom", stmt);
    expect([d.from, d.to, d.message]).toEqual([10, 25, "boom"]);
  });
});

describe("runDiagnosticsField", () => {
  const mk = () => {
    let s = EditorState.create({ doc: "select 1; select * form t", extensions: [runDiagnosticsField] });
    s = s.update({
      effects: setRunDiagnostics.of([
        { from: 17, to: 21, severity: "error", message: "x" },
      ]),
    }).state;
    return s;
  };
  it("sets and clears", () => {
    let s = mk();
    expect(s.field(runDiagnosticsField)).toHaveLength(1);
    s = s.update({ effects: setRunDiagnostics.of([]) }).state;
    expect(s.field(runDiagnosticsField)).toHaveLength(0);
  });
  it("maps through edits before the range", () => {
    const s = mk().update({ changes: { from: 0, insert: "abc" } }).state;
    const [d] = s.field(runDiagnosticsField);
    expect([d.from, d.to]).toEqual([20, 24]);
  });
  it("drops when edited inside the range", () => {
    const s = mk().update({ changes: { from: 18, to: 19, insert: "z" } }).state;
    expect(s.field(runDiagnosticsField)).toHaveLength(0);
  });
  it("keeps when edited after the range", () => {
    const s = mk().update({ changes: { from: 25, insert: "!" } }).state;
    expect(s.field(runDiagnosticsField)).toHaveLength(1);
  });
});
