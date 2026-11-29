/** Fixed-capacity buffer; oldest items are dropped first. */
export class RingBuffer<T> {
  private items: T[] = [];
  constructor(private cap: number) {}
  /** Returns how many items were dropped. */
  push(items: T[]): number {
    this.items.push(...items);
    const drop = Math.max(0, this.items.length - this.cap);
    if (drop) this.items.splice(0, drop);
    return drop;
  }
  toArray(): T[] {
    return this.items.slice();
  }
  clear() {
    this.items = [];
  }
}

export type ChangeSummary = { time: string; op: string; id: string; ns: string; detail: string };

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);

function idText(v: unknown): string {
  const o = obj(v);
  if (o) {
    if (typeof o.$oid === "string") return o.$oid;
    const k = Object.keys(o)[0];
    if (k?.startsWith("$") && o[k] !== null && typeof o[k] !== "object") return String(o[k]);
  }
  return typeof v === "string" || typeof v === "number" ? String(v) : v == null ? "" : JSON.stringify(v);
}

function timeOf(ev: Obj): string {
  const d = obj(ev.wallTime)?.$date ?? ev.wallTime;
  if (d !== undefined) {
    const o = obj(d);
    const ms = typeof d === "string" || typeof d === "number" ? new Date(d) : o ? new Date(Number(o.$numberLong)) : null;
    if (ms && !isNaN(ms.getTime())) return ms.toISOString();
  }
  const ts = obj(obj(ev.clusterTime)?.$timestamp);
  return ts && typeof ts.t === "number" ? new Date(ts.t * 1000).toISOString() : "";
}

export function summarizeChange(raw: unknown): ChangeSummary {
  const ev = obj(raw) ?? {};
  const op = typeof ev.operationType === "string" ? ev.operationType : "";
  const ns = obj(ev.ns);
  const nsText = ns ? [ns.db, ns.coll].filter((x) => typeof x === "string" && x).join(".") : "";
  const upd = obj(ev.updateDescription);
  let detail = "";
  if (upd) {
    const set = Object.keys(obj(upd.updatedFields) ?? {});
    const rm = Array.isArray(upd.removedFields) ? upd.removedFields.map(String) : [];
    detail = [set.length ? `set ${set.join(", ")}` : "", rm.length ? `unset ${rm.join(", ")}` : ""]
      .filter(Boolean)
      .join("; ");
  } else if (op === "rename") {
    const to = obj(ev.to);
    detail = to ? `to ${[to.db, to.coll].filter(Boolean).join(".")}` : "";
  }
  return { time: timeOf(ev), op, id: idText(obj(ev.documentKey)?._id), ns: nsText, detail };
}
