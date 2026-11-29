/// <reference types="node" />
// Runs the generated aggregate SQL on the seeded engines (skipped when a container is down)
// and compares it with the same aggregation done in JS over the raw rows.
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { buildAggSql, defaultAgg, type AggConfig } from "@/lib/visualizeAgg";

type Eng = { name: string; engine: string; base: string; run: (sql: string) => string[][] };
const tsv = (out: string) => out.split("\n").filter((l) => l.length).map((l) => l.split("\t"));
const sh = (args: string[]) => execFileSync("docker", args, { encoding: "utf8", timeout: 30000, maxBuffer: 64e6, stdio: ["ignore", "pipe", "ignore"] });
const engines: Eng[] = [
  { name: "redbv-mysql", engine: "mysql", base: "SELECT channel, status, total, placed_at FROM orders", run: (q) => tsv(sh(["exec", "redbv-mysql", "mysql", "-uroot", "-predev", "-N", "-D", "app_demo", "-e", q])) },
  { name: "redbv-postgres", engine: "postgres", base: "SELECT channel, status, total, CAST(placed_at AS timestamp) AS placed_at FROM sales.orders", run: (q) => tsv(sh(["exec", "redbv-postgres", "psql", "-U", "postgres", "-d", "app_demo", "-At", "-F", "\t", "-c", q])) },
  { name: "redbv-clickhouse", engine: "clickhouse", base: "SELECT channel, status, total, placed_at FROM orders", run: (q) => tsv(sh(["exec", "redbv-clickhouse", "clickhouse-client", "--database", "app_demo", "-q", q])) },
];
const up = (n: string) => { try { sh(["exec", n, "true"]); return true; } catch { return false; } };

const monday = (d: Date) => { const x = new Date(d); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x; };
const iso = (d: Date) => d.toISOString().slice(0, 10);
const bucketJs = (s: string, u: string) => {
  const d = new Date(s.replace(" ", "T") + "Z");
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
  return u === "day" ? iso(d) : u === "week" ? iso(monday(d)) : u === "month" ? `${y}-${String(m).padStart(2, "0")}-01`
    : u === "quarter" ? `${y}-${String(Math.floor((m - 1) / 3) * 3 + 1).padStart(2, "0")}-01` : `${y}-01-01`;
};

function reference(raw: string[][], key: (r: string[]) => string, fn: "sum" | "count" | "avg" | "min" | "max" | "distinct", val: (r: string[]) => string) {
  const g = new Map<string, string[]>();
  for (const r of raw) g.set(key(r), [...(g.get(key(r)) ?? []), val(r)]);
  const out = new Map<string, number>();
  for (const [k, v] of g) {
    const n = v.map(Number);
    out.set(k, fn === "count" ? v.length : fn === "distinct" ? new Set(v).size : fn === "sum" ? n.reduce((a, b) => a + b, 0)
      : fn === "avg" ? n.reduce((a, b) => a + b, 0) / n.length : fn === "min" ? Math.min(...n) : Math.max(...n));
  }
  return out;
}

for (const e of engines) {
  const ok = up(e.name);
  describe(`aggregate SQL on ${e.engine}`, () => {
    const raw = ok ? e.run(e.base) : [];
    const check = (mark: string, f: { x: string; y: string | null; color: string | null }, a: Partial<AggConfig>, keyOf: (r: string[]) => string, fn: Parameters<typeof reference>[2], val: (r: string[]) => string) => {
      const sql = buildAggSql(e.base, e.engine, mark, f, { ...defaultAgg(), ...a })!;
      const got = e.run(sql);
      const exp = reference(raw, keyOf, fn, val);
      expect(got.length, sql).toBe(exp.size);
      for (const [k, v] of got) {
        const want = exp.get(k);
        expect(want, `${sql}\nmissing key ${k}`).toBeDefined();
        expect(Math.abs(Number(v) - want!), `${k}: ${v} vs ${want}`).toBeLessThan(0.01);
      }
    };
    it.skipIf(!ok)("has seeded rows", () => expect(raw.length).toBeGreaterThan(50));
    for (const fn of ["sum", "count", "avg", "min", "max"] as const)
      it.skipIf(!ok)(`${fn}(total) by channel`, () =>
        check("bar", { x: "channel", y: "total", color: null }, { y: fn }, (r) => r[0], fn, (r) => r[2]));
    it.skipIf(!ok)("distinct status per channel", () =>
      check("bar", { x: "channel", y: "status", color: null }, { y: "distinct" }, (r) => r[0], "distinct", (r) => r[1]));
    it.skipIf(!ok)("count by channel and status (color series)", () => {
      const sql = buildAggSql(e.base, e.engine, "bar", { x: "channel", y: null, color: "status" }, { ...defaultAgg(), y: "count" })!;
      const got = e.run(sql);
      const exp = reference(raw, (r) => `${r[0]}\t${r[1]}`, "count", () => "1");
      expect(got.length).toBe(exp.size);
      for (const [c, s, n] of got) expect(Number(n)).toBe(exp.get(`${c}\t${s}`));
    });
    for (const u of ["day", "week", "month", "quarter", "year"] as const)
      it.skipIf(!ok)(`count by ${u}`, () =>
        check("line", { x: "placed_at", y: null, color: null }, { y: "count", xBucket: u }, (r) => bucketJs(r[3], u), "count", () => "1"));
    it.skipIf(!ok)("top 3 by sum, high to low", () => {
      const sql = buildAggSql(e.base, e.engine, "bar", { x: "channel", y: "total", color: null }, { ...defaultAgg(), y: "sum", sort: "y-desc", topN: 3 })!;
      const got = e.run(sql).map(([k, v]) => [k, Number(v)] as const);
      const exp = [...reference(raw, (r) => r[0], "sum", (r) => r[2])].sort((a, b) => b[1] - a[1]).slice(0, 3);
      expect(got.map((g) => g[0])).toEqual(exp.map((x) => x[0]));
    });
    it.skipIf(!ok)("histogram bins cover every row", () => {
      const nums = raw.map((r) => Number(r[2]));
      const lo = Math.min(...nums), hi = Math.max(...nums);
      const w = Math.pow(10, Math.ceil(Math.log10((hi - lo) / 10)));
      const sql = buildAggSql(e.base, e.engine, "bar", { x: "total", y: null, color: null }, { ...defaultAgg(), y: "count", xBucket: "bin" }, { binMin: Math.floor(lo / w) * w, binWidth: w })!;
      const got = e.run(sql);
      expect(got.reduce((s, r) => s + Number(r[1]), 0)).toBe(raw.length);
      expect(got.length).toBeGreaterThan(1);
    });
  });
}
