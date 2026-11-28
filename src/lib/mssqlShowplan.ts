import type { QueryResult } from "@/types";

export type MssqlPlanRow = {
  nodeId: number;
  parentId: number | null;
  depth: number;
  physicalOp: string;
  logicalOp: string;
  object: string; // "db.schema.table [index]"
  estRows: number | null; // EstimateRows
  estCost: number | null; // EstimatedTotalSubtreeCost
  actualRows: number | null; // sum of RunTimeCountersPerThread ActualRows
  actualMs: number | null; // max ActualElapsedms
};

export type MissingIndex = {
  impact: number;
  table: string;
  equality: string[];
  inequality: string[];
  include: string[];
  createSql: string;
};

export const MSSQL_PLAN_COLUMNS = [
  "node_id",
  "parent_id",
  "depth",
  "physical_op",
  "logical_op",
  "object",
  "est_rows",
  "est_cost",
  "actual_rows",
  "actual_ms",
];

const PLAN_ERROR = "Could not read the SQL Server plan";

const num = (s: string | null | undefined): number | null => {
  if (s == null || s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

const unbracket = (s: string | null | undefined) =>
  (s ?? "").replace(/^\[/, "").replace(/\]$/, "");

const bracket = (s: string) => `[${s.replace(/]/g, "]]")}]`;

/** Nearest descendants named `name`, not looking inside another match. */
function nearest(el: Element, name: string, out: Element[] = []): Element[] {
  for (const c of Array.from(el.children)) {
    if (c.localName === name) out.push(c);
    else nearest(c, name, out);
  }
  return out;
}

/** First `Object` element owned by this operator (not by a nested RelOp). */
function findObject(op: Element): Element | null {
  for (const c of Array.from(op.children)) {
    if (c.localName === "RelOp") continue;
    if (c.localName === "Object") return c;
    const hit = findObject(c);
    if (hit) return hit;
  }
  return null;
}

function objectLabel(op: Element): string {
  const o = findObject(op);
  if (!o) return "";
  const name = ["Database", "Schema", "Table"]
    .map((a) => unbracket(o.getAttribute(a)))
    .filter(Boolean)
    .join(".");
  const idx = unbracket(o.getAttribute("Index"));
  return idx ? `${name} [${idx}]` : name;
}

function runtime(op: Element): { rows: number | null; ms: number | null } {
  const info = Array.from(op.children).find((c) => c.localName === "RunTimeInformation");
  if (!info) return { rows: null, ms: null };
  let rows: number | null = null;
  let ms: number | null = null;
  for (const t of Array.from(info.children)) {
    if (t.localName !== "RunTimeCountersPerThread") continue;
    const r = num(t.getAttribute("ActualRows"));
    if (r != null) rows = (rows ?? 0) + r;
    const e = num(t.getAttribute("ActualElapsedms"));
    if (e != null) ms = Math.max(ms ?? 0, e);
  }
  return { rows, ms };
}

function parseDoc(xml: string): Document {
  // Servers send encoding="utf-16" for a JS string; drop the declaration.
  const text = xml.replace(/^﻿?\s*<\?xml[^>]*\?>/, "");
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(text, "text/xml");
  } catch {
    throw new Error(PLAN_ERROR);
  }
  if (
    doc.getElementsByTagName("parsererror").length ||
    doc.documentElement?.localName !== "ShowPlanXML"
  ) {
    throw new Error(PLAN_ERROR);
  }
  return doc;
}

function missingIndexes(doc: Document): MissingIndex[] {
  const out: MissingIndex[] = [];
  for (const g of Array.from(doc.getElementsByTagNameNS("*", "MissingIndexGroup"))) {
    const impact = num(g.getAttribute("Impact")) ?? 0;
    for (const mi of nearest(g, "MissingIndex")) {
      const schema = unbracket(mi.getAttribute("Schema")) || "dbo";
      const table = unbracket(mi.getAttribute("Table"));
      const cols = (usage: string) =>
        nearest(mi, "ColumnGroup")
          .filter((cg) => cg.getAttribute("Usage") === usage)
          .flatMap((cg) => nearest(cg, "Column"))
          .map((c) => unbracket(c.getAttribute("Name")));
      const equality = cols("EQUALITY");
      const inequality = cols("INEQUALITY");
      const include = cols("INCLUDE");
      const keys = [...equality, ...inequality];
      const name = `IX_${table}_${keys.join("_")}`.replace(/\W+/g, "_").slice(0, 120);
      const createSql =
        `CREATE NONCLUSTERED INDEX ${bracket(name)} ON ${bracket(schema)}.${bracket(table)} ` +
        `(${keys.map(bracket).join(", ")})` +
        (include.length ? ` INCLUDE (${include.map(bracket).join(", ")})` : "");
      out.push({ impact, table, equality, inequality, include, createSql });
    }
  }
  return out;
}

/** Parse showplan XML (one string per batch) into flat, parent-linked rows. */
export function parseShowplan(xmls: string[]): {
  rows: MssqlPlanRow[];
  missing: MissingIndex[];
  warnings: string[];
} {
  const rows: MssqlPlanRow[] = [];
  const missing: MissingIndex[] = [];
  const warnings = new Set<string>();

  const walk = (op: Element, parentId: number, depth: number) => {
    const nodeId = rows.length;
    const rt = runtime(op);
    rows.push({
      nodeId,
      parentId,
      depth,
      physicalOp: op.getAttribute("PhysicalOp") ?? "",
      logicalOp: op.getAttribute("LogicalOp") ?? "",
      object: objectLabel(op),
      estRows: num(op.getAttribute("EstimateRows")),
      estCost: num(op.getAttribute("EstimatedTotalSubtreeCost")),
      actualRows: rt.rows,
      actualMs: rt.ms,
    });
    for (const c of nearest(op, "RelOp")) walk(c, nodeId, depth + 1);
  };

  for (const xml of xmls) {
    const doc = parseDoc(xml);
    for (const stmt of Array.from(doc.getElementsByTagNameNS("*", "StmtSimple"))) {
      const nodeId = rows.length;
      const type = stmt.getAttribute("StatementType") ?? "STATEMENT";
      rows.push({
        nodeId,
        parentId: null,
        depth: 0,
        physicalOp: type,
        logicalOp: type,
        object: "",
        estRows: num(stmt.getAttribute("StatementEstRows")),
        estCost: num(stmt.getAttribute("StatementSubTreeCost")),
        actualRows: null,
        actualMs: null,
      });
      for (const plan of nearest(stmt, "QueryPlan")) {
        for (const op of nearest(plan, "RelOp")) walk(op, nodeId, 1);
      }
    }
    for (const w of Array.from(doc.getElementsByTagNameNS("*", "Warnings"))) {
      for (const a of Array.from(w.attributes)) {
        if (a.value === "true" || a.value === "1") warnings.add(a.name);
      }
      for (const c of Array.from(w.children)) warnings.add(c.localName);
    }
    missing.push(...missingIndexes(doc));
  }
  return { rows, missing, warnings: [...warnings] };
}

export function showplanToResult(xmls: string[]): QueryResult {
  const { rows } = parseShowplan(xmls);
  return {
    columns: MSSQL_PLAN_COLUMNS,
    rows: rows.map((r) => [
      r.nodeId,
      r.parentId,
      r.depth,
      r.physicalOp,
      r.logicalOp,
      r.object,
      r.estRows,
      r.estCost,
      r.actualRows,
      r.actualMs,
    ]),
    rowsAffected: null,
  };
}

/** Rows of a showplanToResult() QueryResult, or null for any other result. */
export function mssqlPlanRows(result: QueryResult): MssqlPlanRow[] | null {
  const c = result.columns;
  if (c.length !== MSSQL_PLAN_COLUMNS.length || !MSSQL_PLAN_COLUMNS.every((n, i) => c[i] === n)) {
    return null;
  }
  return result.rows.map((r) => ({
    nodeId: Number(r[0]),
    parentId: r[1] == null ? null : Number(r[1]),
    depth: Number(r[2]),
    physicalOp: String(r[3] ?? ""),
    logicalOp: String(r[4] ?? ""),
    object: String(r[5] ?? ""),
    estRows: num(r[6] == null ? null : String(r[6])),
    estCost: num(r[7] == null ? null : String(r[7])),
    actualRows: num(r[8] == null ? null : String(r[8])),
    actualMs: num(r[9] == null ? null : String(r[9])),
  }));
}
