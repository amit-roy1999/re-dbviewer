import { describe, expect, it } from "vitest";
import { analyzeScope, tokenize } from "@/lib/sqlScope";

const at = (src: string) => {
  const pos = src.indexOf("|");
  return analyzeScope(src.replace("|", ""), pos < 0 ? src.length : pos);
};

describe("sqlScope", () => {
  it("tokenizes quoted identifiers and skips comments", () => {
    const t = tokenize('SELECT "a b", `c`, [d] -- x\n/* y */ FROM t');
    expect(t.filter((x) => x.t === "qid").map((x) => x.v)).toEqual(["a b", "c", "d"]);
    expect(t.some((x) => x.v === "x" || x.v === "y")).toBe(false);
  });

  it("resolves aliases and the ON clause with the join target", () => {
    const s = at("SELECT * FROM users u JOIN orders o ON u.|");
    expect(s.tables).toEqual([
      { ref: "users", alias: "u" },
      { ref: "orders", alias: "o" },
    ]);
    expect(s.clause).toBe("on");
    expect(s.joinTable).toEqual({ ref: "orders", alias: "o" });
  });

  it("handles AS aliases, comma lists, quoted and schema-qualified names", () => {
    const s = at('SELECT 1 FROM "public"."users" AS "U", orders o2 WHERE |');
    expect(s.tables).toEqual([
      { ref: "public.users", alias: "U" },
      { ref: "orders", alias: "o2" },
    ]);
    expect(s.clause).toBe("where");
  });

  it("does not take keywords as aliases", () => {
    const s = at("SELECT * FROM users WHERE |");
    expect(s.tables).toEqual([{ ref: "users", alias: null }]);
  });

  it("parses multiple CTEs, explicit column lists and aliases", () => {
    const s = at(
      "WITH a AS (SELECT id, name AS n, count(*) total FROM x), b(c1,c2) AS (SELECT 1,2) SELECT * FROM a JOIN b ON |",
    );
    expect(s.ctes).toEqual({ a: ["id", "n", "total"], b: ["c1", "c2"] });
    expect(s.tables.map((t) => t.ref)).toEqual(["a", "b"]);
    expect(s.clause).toBe("on");
  });

  it("marks SELECT * CTEs and records their sources", () => {
    const s = at("WITH a AS (SELECT * FROM users u) SELECT a.| FROM a");
    expect(s.ctes.a).toBe("*");
    expect(s.starSources.a).toEqual([{ ref: "users", alias: "u" }]);
  });

  it("collects subquery aliases", () => {
    const s = at("SELECT s.| FROM (SELECT name, u.email FROM users u) s");
    expect(s.subqueries).toEqual({ s: ["name", "email"] });
    expect(s.tables).toEqual([]);
  });

  it("sees outer tables from inside a nested subquery", () => {
    const s = at("SELECT * FROM users u WHERE id IN (SELECT user_id FROM orders o WHERE o.|");
    expect(s.tables.map((t) => t.alias).sort()).toEqual(["o", "u"]);
    expect(s.clause).toBe("where");
  });

  it("ignores keywords inside function parentheses", () => {
    const s = at("SELECT extract(year FROM d), | FROM t");
    expect(s.clause).toBe("select");
    expect(s.tables).toEqual([{ ref: "t", alias: null }]);
  });

  it("detects clauses at the cursor", () => {
    expect(at("SELECT |").clause).toBe("select");
    expect(at("SELECT * FROM |").clause).toBe("from");
    expect(at("SELECT * FROM a JOIN |").clause).toBe("join");
    expect(at("SELECT * FROM a ORDER BY |").clause).toBe("where");
  });
});
