import {
  type SavedQuery, type SqlEngine, type VirtualRelation, collectVirtualIds, remapVirtualIds,
  validateQuery, validateRelation,
} from "./model";

export const EXCHANGE_FORMAT = "re-dbviewer.visual-queries";
export const MAX_EXCHANGE_BYTES = 5 * 1024 * 1024;

export type ExchangeQuery = Omit<SavedQuery, "connectionId">;
export type Exchange = {
  format: typeof EXCHANGE_FORMAT; version: 1; exportedAt: string; engine: SqlEngine;
  relations: VirtualRelation[]; queries: ExchangeQuery[];
};

/** `all` exports every relation; otherwise only those referenced by `queries`. */
export function buildExchange(
  engine: SqlEngine, queries: SavedQuery[], relations: VirtualRelation[], all = false, now = new Date(),
): Exchange {
  const used = new Set(queries.flatMap((q) => collectVirtualIds(q.model)));
  return {
    format: EXCHANGE_FORMAT, version: 1, exportedAt: now.toISOString(), engine,
    relations: all ? relations : relations.filter((r) => used.has(r.id)),
    queries: queries.map(({ connectionId: _c, ...q }) => q),
  };
}

export const serializeExchange = (e: Exchange) => JSON.stringify(e);

export function parseExchange(text: string): { ok: true; value: Exchange } | { ok: false; errors: string[] } {
  if (new TextEncoder().encode(text).length > MAX_EXCHANGE_BYTES) return { ok: false, errors: ["file is larger than 5 MB"] };
  let raw: any;
  try { raw = JSON.parse(text); } catch { return { ok: false, errors: ["not valid JSON"] }; }
  if (!raw || typeof raw !== "object" || raw.format !== EXCHANGE_FORMAT) return { ok: false, errors: ["not a re-dbviewer visual query export"] };
  if (raw.version !== 1) {
    return { ok: false, errors: [typeof raw.version === "number" && raw.version > 1 ? "saved by a newer version of re-dbviewer" : "unsupported version"] };
  }
  if (!Array.isArray(raw.relations) || !Array.isArray(raw.queries)) return { ok: false, errors: ["relations and queries must be arrays"] };
  const errors: string[] = [];
  const relations: VirtualRelation[] = [];
  const queries: ExchangeQuery[] = [];
  raw.relations.forEach((r: unknown, i: number) => {
    const v = validateRelation(r);
    if (v.ok) relations.push(v.value); else errors.push(...v.errors.map((e) => `relations[${i}].${e}`));
  });
  raw.queries.forEach((q: any, i: number) => {
    const v = validateQuery(q?.model);
    const nameOk = typeof q?.name === "string" && q.name.trim().length >= 1 && q.name.length <= 120;
    if (!nameOk) errors.push(`queries[${i}].name: invalid`);
    if (v.ok && nameOk) queries.push({ ...q, model: v.value });
    else if (!v.ok) errors.push(...v.errors.map((e) => `queries[${i}].${e}`));
  });
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { ...raw, relations, queries } };
}

function uniqueName(name: string, taken: Set<string>): { name: string; renamed: boolean } {
  if (!taken.has(name.toLowerCase())) { taken.add(name.toLowerCase()); return { name, renamed: false }; }
  let n = 1, cand = `${name} (imported)`;
  while (taken.has(cand.toLowerCase())) cand = `${name} (imported ${++n})`;
  taken.add(cand.toLowerCase());
  return { name: cand, renamed: true };
}

/**
 * Import: relations are saved first (the store assigns ids, id ""), old→new ids are mapped,
 * virtual refs in queries are rewritten, then queries are saved. Clashing names get " (imported)".
 */
export async function importExchange(
  ex: Exchange,
  existing: { relationNames: string[]; queryNames: string[] },
  save: {
    relation(r: VirtualRelation): Promise<VirtualRelation>;
    query(q: ExchangeQuery): Promise<unknown>;
  },
): Promise<{ relations: number; queries: number; renamed: number }> {
  const relTaken = new Set(existing.relationNames.map((n) => n.toLowerCase()));
  const qTaken = new Set(existing.queryNames.map((n) => n.toLowerCase()));
  const idMap: Record<string, string> = {};
  let renamed = 0;
  for (const r of ex.relations) {
    const u = uniqueName(r.name, relTaken);
    if (u.renamed) renamed++;
    const saved = await save.relation({ ...r, id: "", name: u.name });
    idMap[r.id] = saved.id;
  }
  for (const q of ex.queries) {
    const u = uniqueName(q.name, qTaken);
    if (u.renamed) renamed++;
    await save.query({ ...q, id: "", name: u.name, model: remapVirtualIds(q.model, idMap) });
  }
  return { relations: ex.relations.length, queries: ex.queries.length, renamed };
}
