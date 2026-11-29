import { describe, expect, it } from "vitest";
import { EditorView, basicSetup } from "codemirror";
import { json } from "@codemirror/lang-json";
import { foldedRanges } from "@codemirror/language";
import { parseJsonCell } from "@/lib/jsonCell";
import { foldAllRanges, foldLargeRanges, unfoldAllRanges } from "@/lib/jsonFold";
// @ts-expect-error node builtin, no @types/node
import { execSync } from "node:child_process";

const emptyRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= emptyRects;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

function mk(doc: string) {
  return new EditorView({ doc, extensions: [basicSetup, json()] });
}
const count = (v: EditorView) => foldedRanges(v.state).size;
const big = (n: number) => Array.from({ length: n }, (_, i) => i);

describe("jsonFold", () => {
  it("rows mode: folds nested big values only", () => {
    const rows = [{ id: 1, doc: { a: big(300) }, small: { x: 1 } }];
    const v = mk(JSON.stringify(rows, null, 2));
    const n = foldLargeRanges(v);
    expect(n).toBe(2); // doc.a array and doc object
    expect(count(v)).toBe(2);
    unfoldAllRanges(v);
    expect(count(v)).toBe(0);
    foldAllRanges(v);
    expect(count(v)).toBeGreaterThan(0);
  });
  it("rootIsValue folds root's children, not root", () => {
    const v = mk(JSON.stringify({ a: big(300), b: 1 }, null, 2));
    expect(foldLargeRanges(v, { rootIsValue: true })).toBe(1);
    expect(foldLargeRanges(mk(JSON.stringify({ a: big(300) }, null, 2)))).toBe(0);
  });
  it("no-op for short docs", () => {
    const v = mk(JSON.stringify({ a: big(50) }, null, 2));
    expect(foldLargeRanges(v, { rootIsValue: true })).toBe(0);
  });
  it("2MB depth-16 doc: parse+stringify+fold fast", () => {
    const mkNode = (d: number): unknown =>
      d === 0
        ? { leaf: big(20), s: "x".repeat(20) }
        : { l: d, items: Array.from({ length: 2 }, () => mkNode(d - 1)), pad: big(10) };
    let doc: unknown = { root: mkNode(14) };
    let text = JSON.stringify(doc);
    while (text.length < 2_000_000) {
      (doc as { root: { more?: unknown[] } }).root.more ??= [];
      (doc as { root: { more: unknown[] } }).root.more.push(mkNode(8));
      text = JSON.stringify(doc);
    }
    const t0 = performance.now();
    const parsed = parseJsonCell(text) as object;
    const pretty = JSON.stringify(parsed, null, 2);
    const v = mk(pretty);
    const n = foldLargeRanges(v, { rootIsValue: true });
    expect(n).toBeGreaterThan(0);
    expect(performance.now() - t0).toBeLessThan(3000 * 3); // jsdom headroom
  });
  const live = (() => {
    try {
      return execSync(
        `docker exec redbv-mysql mysql -uroot -predev -N -e "select doc from app_demo.json_docs limit 3"`,
        { stdio: ["ignore", "pipe", "ignore"], timeout: 15000, maxBuffer: 64e6 },
      ).toString();
    } catch {
      console.warn("jsonFold live test SKIPPED: redbv-mysql not reachable");
      return null;
    }
  })();
  it.skipIf(live === null)("live mysql docs (skipped when container down)", () => {
    const out = live ?? "";
    let parsed = 0;
    for (const line of out.split("\n").filter(Boolean)) {
      // mysql -N escapes \n,\t,\\ in output; unescape backslash escapes for JSON text
      const txt = line.replace(/\\\\/g, "\\");
      const p = parseJsonCell(txt) ?? parseJsonCell(line);
      if (!p) continue;
      const v = mk(JSON.stringify(p, null, 2));
      expect(foldLargeRanges(v, { rootIsValue: true })).toBeGreaterThanOrEqual(0);
      parsed++;
    }
    console.log("jsonFold live test ran; docs parsed:", parsed);
    expect(parsed).toBeGreaterThan(0);
  });
});
