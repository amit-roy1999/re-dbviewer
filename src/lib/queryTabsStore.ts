/** Persist SQL query tab bodies across app restarts (per connection). v2: one key per connection. */

const KEY_V1 = "re-dbviewer.query-tabs.v1";
const KEY_V2 = "re-dbviewer.query-tabs.v2.";
const MAX_TABS = 20;
const MAX_TAB_CHARS = 200_000;
const MAX_TOTAL_CHARS = 2_000_000;

export type StoredSqlTab = {
  id: string;
  title?: string;
  sql: string;
  filePath?: string | null;
};

export type StoredTabsPayload = {
  connectionId: string;
  activeId: string | null;
  tabs: StoredSqlTab[];
  schema?: string;
  savedAt: number;
};

function readV1(connectionId: string): StoredTabsPayload | null {
  const raw = localStorage.getItem(KEY_V1);
  if (!raw) return null;
  const p = (JSON.parse(raw) as Record<string, Partial<StoredTabsPayload>>)?.[connectionId];
  if (!p || !Array.isArray(p.tabs) || !p.tabs.length) return null;
  return { connectionId, activeId: p.activeId ?? null, tabs: p.tabs, savedAt: 0 };
}

export function loadStoredSqlTabs(connectionId: string): StoredTabsPayload | null {
  try {
    const raw = localStorage.getItem(KEY_V2 + connectionId);
    const p = raw ? (JSON.parse(raw) as StoredTabsPayload) : readV1(connectionId);
    if (!p || !Array.isArray(p.tabs) || !p.tabs.length) return null;
    return {
      ...p,
      connectionId,
      tabs: p.tabs.filter((t) => t && typeof t.id === "string").map((t) => ({ ...t, sql: typeof t.sql === "string" ? t.sql : "" })),
    };
  } catch {
    return null;
  }
}

function dropV1(connectionId: string): void {
  try {
    const raw = localStorage.getItem(KEY_V1);
    if (!raw) return;
    const all = JSON.parse(raw) as Record<string, unknown>;
    delete all[connectionId];
    if (Object.keys(all).length) localStorage.setItem(KEY_V1, JSON.stringify(all));
    else localStorage.removeItem(KEY_V1);
  } catch {
    /* corrupt v1: ignore */
  }
}

/**
 * Caps: 20 tabs, 200k chars/tab, 2M chars total. Over the total, bodies of inactive tabs are
 * emptied oldest-first (tab order); titles/paths are kept. Returns "quota" if anything was
 * dropped or the write failed.
 */
export function saveStoredSqlTabs(payload: Omit<StoredTabsPayload, "savedAt"> & { savedAt?: number }): "ok" | "quota" {
  let result: "ok" | "quota" = "ok";
  const tabs = payload.tabs.slice(0, MAX_TABS).map((t) => ({
    id: t.id,
    title: t.title,
    sql: t.sql.slice(0, MAX_TAB_CHARS),
    ...(t.filePath ? { filePath: t.filePath } : {}),
  }));
  let total = tabs.reduce((n, t) => n + t.sql.length, 0);
  for (const t of tabs) {
    if (total <= MAX_TOTAL_CHARS) break;
    if (t.id === payload.activeId || !t.sql) continue;
    total -= t.sql.length;
    t.sql = "";
    result = "quota";
  }
  const out: StoredTabsPayload = {
    connectionId: payload.connectionId,
    activeId: payload.activeId,
    tabs,
    schema: payload.schema,
    savedAt: payload.savedAt ?? Date.now(),
  };
  try {
    localStorage.setItem(KEY_V2 + payload.connectionId, JSON.stringify(out));
    dropV1(payload.connectionId);
  } catch {
    return "quota";
  }
  return result;
}

export function deleteStoredSqlTabs(connectionId: string): void {
  try {
    localStorage.removeItem(KEY_V2 + connectionId);
  } catch {
    /* ignore */
  }
  dropV1(connectionId);
}
