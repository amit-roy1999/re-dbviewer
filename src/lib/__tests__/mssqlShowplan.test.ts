import { describe, expect, it } from "vitest";
import seekXml from "./fixtures/showplan-seek.xml?raw";
import missingXml from "./fixtures/showplan-missing-index.xml?raw";
import actualXml from "./fixtures/showplan-actual.xml?raw";
import { parseExplainTree } from "@/components/ExplainTree";
import { parseExplainSteps } from "@/lib/explainSql";
import { MSSQL_PLAN_COLUMNS, parseShowplan, showplanToResult } from "@/lib/mssqlShowplan";
import { buildVisualExplain } from "@/lib/visualExplainModel";

describe("parseShowplan", () => {
  it("parses a simple index seek plan", () => {
    const { rows, missing } = parseShowplan([seekXml]);
    expect(missing).toEqual([]);
    expect(rows.map((r) => [r.nodeId, r.parentId, r.depth, r.physicalOp])).toEqual([
      [0, null, 0, "SELECT"],
      [1, 0, 1, "Clustered Index Seek"],
    ]);
    expect(rows[1].object).toBe("shop.dbo.orders [PK_orders]");
    expect(rows[1].estRows).toBe(1);
    expect(rows[1].estCost).toBeCloseTo(0.0032831);
    expect(rows[0].estCost).toBeCloseTo(0.0032831); // statement subtree cost
    expect(rows[1].actualRows).toBeNull();
    expect(rows[1].actualMs).toBeNull();
  });

  it("builds nested loops with seek + key lookup and percent of total", () => {
    const { rows, warnings } = parseShowplan([missingXml]);
    expect(rows.map((r) => [r.parentId, r.depth, r.physicalOp])).toEqual([
      [null, 0, "SELECT"],
      [0, 1, "Nested Loops"],
      [1, 2, "Index Seek"],
      [1, 2, "Clustered Index Seek"],
    ]);
    expect(rows[1].logicalOp).toBe("Inner Join");
    const total = rows[0].estCost as number;
    const pct = rows.map((r) => Math.round(((r.estCost as number) / total) * 100));
    expect(pct).toEqual([100, 100, 3, 93]);
    expect(warnings).toContain("PlanAffectingConvert");
  });

  it("extracts missing indexes with a CREATE INDEX", () => {
    const { missing } = parseShowplan([missingXml]);
    expect(missing).toHaveLength(1);
    expect(missing[0]).toMatchObject({
      impact: 87.3,
      table: "orders",
      equality: ["status"],
      inequality: ["created_at"],
      include: ["total"],
    });
    expect(missing[0].createSql).toBe(
      "CREATE NONCLUSTERED INDEX [IX_orders_status_created_at] ON [dbo].[orders] ([status], [created_at]) INCLUDE ([total])",
    );
  });

  it("sums actual rows over threads and takes max elapsed ms", () => {
    const { rows } = parseShowplan([actualXml]);
    const scan = rows.find((r) => r.physicalOp === "Clustered Index Scan")!;
    expect(scan.estRows).toBe(4000);
    expect(scan.actualRows).toBe(5000);
    expect(scan.actualMs).toBe(120);
    const agg = rows.find((r) => r.physicalOp === "Hash Match")!;
    expect(agg.actualRows).toBe(4);
    expect(agg.actualMs).toBe(131);
    expect(scan.parentId).toBe(agg.nodeId);
  });

  it("handles multi-statement batches", () => {
    const { rows } = parseShowplan([seekXml, actualXml]);
    expect(rows.filter((r) => r.parentId === null)).toHaveLength(2);
    expect(rows.map((r) => r.nodeId)).toEqual(rows.map((_, i) => i));
    expect(rows[2].parentId).toBeNull();
  });

  it("throws on malformed XML or a non-showplan document", () => {
    expect(() => parseShowplan(["<ShowPlanXML><oops>"])).toThrow(
      "Could not read the SQL Server plan",
    );
    expect(() => parseShowplan(["<html/>"])).toThrow("Could not read the SQL Server plan");
  });
});

describe("showplanToResult consumers", () => {
  it("has the documented columns", () => {
    const r = showplanToResult([seekXml]);
    expect(r.columns).toEqual(MSSQL_PLAN_COLUMNS);
    expect(r.rows[1].slice(3, 6)).toEqual([
      "Clustered Index Seek",
      "Clustered Index Seek",
      "shop.dbo.orders [PK_orders]",
    ]);
  });

  it("buildVisualExplain bands and fields", () => {
    const [root] = buildVisualExplain(showplanToResult([missingXml]));
    expect(root.title).toBe("SELECT");
    const nl = root.children[0];
    expect(nl).toMatchObject({ kind: "join", band: "join", title: "Nested Loops" });
    expect(nl.children[0]).toMatchObject({
      band: "green",
      table: "shop.dbo.orders",
      key: "IX_orders_status",
      rows: 12,
    });
    const [scanRoot] = buildVisualExplain(showplanToResult([actualXml]));
    const scan = scanRoot.children[0].children[0];
    expect(scan).toMatchObject({ band: "red", title: "Full Clustered Index Scan", rows: 5000 });
  });

  it("parseExplainTree labels and details", () => {
    const [root] = parseExplainTree(showplanToResult([actualXml]));
    expect(root.label).toBe("SELECT");
    const scan = root.children[0].children[0];
    expect(scan.label).toBe("Clustered Index Scan · shop.dbo.orders [PK_orders]");
    expect(scan.detail).toBe("cost 0.47 · rows 5000 (est 4000) · 120 ms");
    const [est] = parseExplainTree(showplanToResult([seekXml]));
    expect(est.children[0].detail).toContain("rows 1");
  });

  it("parseExplainSteps prefers actual ms over estimated cost", () => {
    const act = parseExplainSteps(showplanToResult([actualXml]));
    expect(act[2]).toEqual({
      label: "Clustered Index Scan · shop.dbo.orders [PK_orders]",
      value: 120,
      metric: "ms",
    });
    const est = parseExplainSteps(showplanToResult([seekXml]));
    expect(est[1].metric).toBe("cost");
    expect(est[1].value).toBeCloseTo(0.0032831);
  });
});
