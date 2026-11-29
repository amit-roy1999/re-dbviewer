import { invoke } from "@tauri-apps/api/core";
import { validateQuery, validateRelation } from "@/lib/vqb/model";
import type { SavedQuery, VirtualRelation } from "@/lib/vqb/model";

/** Row as stored by `builder_store.rs`; `json` is opaque to Rust. */
export type BuilderItem = {
  id: string;
  connectionId: string;
  kind: "query" | "relation";
  name: string;
  json: string;
  createdAt: number;
  updatedAt: number;
};

/** A stored row that no longer validates; listed so the UI can offer deletion. */
export type Unreadable = { id: string; name: string; errors: string[] };
export type Listed<T> = { items: T[]; unreadable: Unreadable[] };

const list = (connectionId: string, kind: BuilderItem["kind"]) =>
  invoke<BuilderItem[]>("builder_list", { connectionId, kind });
const save = (item: BuilderItem) => invoke<BuilderItem>("builder_save", { item });

function parse(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

export function deleteItem(id: string): Promise<void> {
  return invoke<void>("builder_delete", { id });
}

export async function listSavedQueries(connectionId: string): Promise<Listed<SavedQuery>> {
  const out: Listed<SavedQuery> = { items: [], unreadable: [] };
  for (const r of await list(connectionId, "query")) {
    const p = parse(r.json) as { engine?: SavedQuery["engine"]; description?: string; sqlSnapshot?: string; model?: unknown } | null;
    const v = validateQuery(p?.model);
    if (!p || !v.ok || !p.engine) {
      out.unreadable.push({ id: r.id, name: r.name, errors: v.ok ? ["unreadable item"] : v.errors });
      continue;
    }
    out.items.push({
      id: r.id, connectionId: r.connectionId, name: r.name, description: p.description,
      engine: p.engine, model: v.value, sqlSnapshot: p.sqlSnapshot ?? "",
      createdAt: r.createdAt, updatedAt: r.updatedAt,
    });
  }
  return out;
}

/** `q.id === ""` creates; the returned query carries the server id and timestamps. */
export async function saveQuery(q: SavedQuery): Promise<SavedQuery> {
  const json = JSON.stringify({ version: 1, engine: q.engine, description: q.description, sqlSnapshot: q.sqlSnapshot, model: q.model });
  const r = await save({ id: q.id, connectionId: q.connectionId, kind: "query", name: q.name, json, createdAt: 0, updatedAt: 0 });
  return { ...q, id: r.id, name: r.name, createdAt: r.createdAt, updatedAt: r.updatedAt };
}

export async function listRelations(connectionId: string): Promise<Listed<VirtualRelation>> {
  const out: Listed<VirtualRelation> = { items: [], unreadable: [] };
  for (const r of await list(connectionId, "relation")) {
    const p = parse(r.json);
    // The row id is authoritative for identity.
    const v = validateRelation(p && typeof p === "object" ? { ...p, id: r.id, name: r.name } : p);
    if (v.ok) out.items.push(v.value);
    else out.unreadable.push({ id: r.id, name: r.name, errors: v.errors });
  }
  return out;
}

/** `rel.id === ""` creates (the id inside the stored json is replaced by the row id on read). */
export async function saveRelation(connectionId: string, rel: VirtualRelation): Promise<VirtualRelation> {
  const json = JSON.stringify({ ...rel, id: rel.id || "new" });
  const r = await save({ id: rel.id, connectionId, kind: "relation", name: rel.name, json, createdAt: 0, updatedAt: 0 });
  return { ...rel, id: r.id, name: r.name };
}
