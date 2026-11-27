import type { QueryResult } from "@/types";
import { parseMongoLiteral, toShellInline } from "@/lib/mongoShell";

export type MongoDoc = Record<string, unknown>;

function single(v: Record<string, unknown>): [string, unknown] | null {
  const keys = Object.keys(v);
  return keys.length === 1 && keys[0].startsWith("$") ? [keys[0], v[keys[0]]] : null;
}

/** True for Extended JSON scalar wrappers (`{"$oid": …}`, `{"$date": …}`, …). */
export function isExtScalar(v: unknown): boolean {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const s = single(v as Record<string, unknown>);
  return (
    !!s &&
    [
      "$oid",
      "$date",
      "$numberDecimal",
      "$numberLong",
      "$numberDouble",
      "$binary",
      "$regularExpression",
      "$timestamp",
      "$minKey",
      "$maxKey",
    ].includes(s[0])
  );
}

/** Grid text for one value: wrappers as mongosh helpers, plain scalars as-is. */
export function displayValue(v: unknown): unknown {
  if (v === null || v === undefined) return v;
  if (typeof v !== "object") return v;
  const s = single(v as Record<string, unknown>);
  if (s) {
    const [k, x] = s;
    if (k === "$oid") return `ObjectId('${String(x)}')`;
    if (k === "$date" && typeof x === "string") return x;
    if (k === "$numberDecimal" || k === "$numberLong" || k === "$numberDouble") return String(x);
    if (isExtScalar(v)) return toShellInline(v);
  }
  return v;
}

/** Top-level fields (with `_id` first) flattened into a grid result. */
export function docsToResult(docs: MongoDoc[]): QueryResult {
  const columns: string[] = [];
  const seen = new Set<string>();
  for (const d of docs) {
    for (const k of Object.keys(d)) {
      if (!seen.has(k)) {
        seen.add(k);
        columns.push(k);
      }
    }
  }
  const id = columns.indexOf("_id");
  if (id > 0) {
    columns.splice(id, 1);
    columns.unshift("_id");
  }
  return {
    columns,
    rows: docs.map((d) => columns.map((c) => (c in d ? displayValue(d[c]) : null))),
    rowsAffected: null,
  };
}

/**
 * Converts edited grid text back to a typed value, keeping the original's type when it is
 * unambiguous (numbers stay numbers, ObjectId stays ObjectId). Anything else may be written
 * as a mongosh literal, e.g. `ISODate("2026-01-01")` or `{ a: 1 }`.
 */
export function parseCellEdit(original: unknown, text: string): unknown {
  const t = text.trim();
  if (original !== null && typeof original === "object" && !Array.isArray(original)) {
    const s = single(original as Record<string, unknown>);
    if (s?.[0] === "$oid" && /^[0-9a-fA-F]{24}$/.test(t)) return { $oid: t.toLowerCase() };
    if (s?.[0] === "$date" && !Number.isNaN(Date.parse(t))) {
      return { $date: new Date(t).toISOString() };
    }
    if (s?.[0] === "$numberDecimal" && t && !Number.isNaN(Number(t))) return { $numberDecimal: t };
    if (s?.[0] === "$numberLong" && /^-?\d+$/.test(t)) return { $numberLong: t };
  }
  if (typeof original === "number" && t !== "" && !Number.isNaN(Number(t))) return Number(t);
  if (typeof original === "boolean" && (t === "true" || t === "false")) return t === "true";
  if (t === "null") return null;
  if (typeof original === "string") {
    return text;
  }
  try {
    return parseMongoLiteral(t);
  } catch {
    return text;
  }
}

/** Stable key for an `_id` value. */
export function idKey(id: unknown): string {
  return JSON.stringify(id);
}

/** Copy of `doc` without `_id`, for Clone. */
export function withoutId(doc: MongoDoc): MongoDoc {
  const { _id: _ignored, ...rest } = doc;
  return rest;
}
