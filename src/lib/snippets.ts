export type Snippet = {
  id: string;
  title: string;
  body: string;
  builtin?: boolean;
  /** Completion trigger word (editor popup); defaults to the title for user snippets. */
  trigger?: string;
};

const BUILTINS: Snippet[] = [
  {
    id: "builtin-select-star",
    title: "SELECT *",
    body: "SELECT *\nFROM ${table}\nLIMIT 100;",
    builtin: true,
  },
  {
    id: "builtin-count",
    title: "COUNT rows",
    body: "SELECT COUNT(*) AS n\nFROM ${table};",
    builtin: true,
  },
  {
    id: "builtin-explain",
    title: "EXPLAIN",
    body: "EXPLAIN\nSELECT *\nFROM ${table}\nLIMIT 10;",
    builtin: true,
  },
];

/** Builtins offered only as editor completions (CodeMirror snippet fields: `${name}` / `${1:name}`). */
export const TRIGGER_BUILTINS: Snippet[] = [
  { id: "t-sel", trigger: "sel", title: "SELECT", builtin: true, body: "SELECT ${columns}\nFROM ${table}\nLIMIT 100;" },
  { id: "t-selw", trigger: "selw", title: "SELECT … WHERE", builtin: true, body: "SELECT ${columns}\nFROM ${table}\nWHERE ${condition}\nLIMIT 100;" },
  { id: "t-ins", trigger: "ins", title: "INSERT", builtin: true, body: "INSERT INTO ${table} (${columns})\nVALUES (${values});" },
  { id: "t-upd", trigger: "upd", title: "UPDATE", builtin: true, body: "UPDATE ${table}\nSET ${column} = ${value}\nWHERE ${condition};" },
  { id: "t-del", trigger: "del", title: "DELETE", builtin: true, body: "DELETE FROM ${table}\nWHERE ${condition};" },
  { id: "t-cte", trigger: "cte", title: "WITH (CTE)", builtin: true, body: "WITH ${name} AS (\n  SELECT ${columns}\n  FROM ${table}\n)\nSELECT *\nFROM ${name};" },
  { id: "t-join", trigger: "join", title: "JOIN … ON", builtin: true, body: "JOIN ${table} ${alias} ON ${alias}.${column} = ${other}.${column}" },
  { id: "t-cnt", trigger: "cnt", title: "COUNT rows", builtin: true, body: "SELECT COUNT(*) AS n\nFROM ${table};" },
];

/** Builtin trigger snippets + user snippets (user trigger = `trigger` or lowercased single-word title). */
export function triggerSnippets(connectionId: string): (Snippet & { trigger: string })[] {
  const user = listSnippets(connectionId)
    .filter((s) => !s.builtin)
    .map((s) => ({ ...s, trigger: s.trigger || s.title.trim().toLowerCase().replace(/\s+/g, "_") }))
    .filter((s) => s.trigger);
  return [...(TRIGGER_BUILTINS as (Snippet & { trigger: string })[]), ...user];
}

function storageKey(connectionId: string) {
  return `re-dbviewer:snippets:${connectionId}`;
}

export function listSnippets(connectionId: string): Snippet[] {
  let user: Snippet[] = [];
  try {
    const raw = localStorage.getItem(storageKey(connectionId));
    if (raw) {
      const parsed = JSON.parse(raw) as Snippet[];
      if (Array.isArray(parsed)) user = parsed.filter((s) => !s.builtin);
    }
  } catch {
    // ignore
  }
  return [...BUILTINS, ...user];
}

export function saveUserSnippet(
  connectionId: string,
  title: string,
  body: string,
): Snippet[] {
  const all = listSnippets(connectionId).filter((s) => !s.builtin);
  const next: Snippet = {
    id: `user-${Date.now()}`,
    title: title.trim() || "Snippet",
    body,
  };
  const user = [next, ...all];
  localStorage.setItem(storageKey(connectionId), JSON.stringify(user));
  return listSnippets(connectionId);
}

export function deleteUserSnippet(
  connectionId: string,
  id: string,
): Snippet[] {
  const user = listSnippets(connectionId)
    .filter((s) => !s.builtin && s.id !== id);
  localStorage.setItem(storageKey(connectionId), JSON.stringify(user));
  return listSnippets(connectionId);
}
