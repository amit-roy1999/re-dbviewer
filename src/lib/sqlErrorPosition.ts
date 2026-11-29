export type SqlErrorLoc = { from: number; to: number; message: string }; // offsets within the statement text

const WORD = /[\p{L}\p{N}_$]/u;

/** Token starting at UTF-16 index `idx`: a word, a quoted identifier, or one code point. End of input -> last token. */
function tokenAt(stmt: string, idx: number): { from: number; to: number } {
  if (idx >= stmt.length) {
    const t = stmt.trimEnd();
    let s = t.length;
    while (s > 0 && WORD.test(t[s - 1])) s--;
    if (s === t.length) s = Math.max(0, t.length - 1);
    return { from: s, to: stmt.length };
  }
  let to = idx;
  if (WORD.test(stmt[idx])) {
    while (to < stmt.length && WORD.test(stmt[to])) to++;
  } else {
    to = idx + (stmt.codePointAt(idx)! > 0xffff ? 2 : 1);
  }
  return { from: idx, to };
}

function lineBounds(stmt: string, line: number): { from: number; to: number } | null {
  let start = 0;
  for (let l = 1; l < line; l++) {
    const nl = stmt.indexOf("\n", start);
    if (nl < 0) return null;
    start = nl + 1;
  }
  let end = stmt.indexOf("\n", start);
  if (end < 0) end = stmt.length;
  if (stmt[end - 1] === "\r") end--;
  while (start < end && /\s/.test(stmt[start])) start++;
  return { from: start, to: end };
}

/** Code-point index -> UTF-16 index. */
function cpToUtf16(s: string, cp: number): number {
  let i = 0;
  for (let n = 0; n < cp && i < s.length; n++) i += s.codePointAt(i)! > 0xffff ? 2 : 1;
  return i;
}

/** UTF-8 byte offset -> UTF-16 index. */
function byteToUtf16(s: string, bytes: number): number {
  let b = 0;
  let i = 0;
  while (i < s.length && b < bytes) {
    const cp = s.codePointAt(i)!;
    b += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    i += cp > 0xffff ? 2 : 1;
  }
  return i;
}

/** Find `needle` at/after `fromIdx`; mark its first token. */
function findNear(stmt: string, needle: string, fromIdx: number) {
  if (!needle) return tokenAt(stmt, stmt.length);
  const idx = stmt.indexOf(needle, fromIdx);
  return idx < 0 ? null : tokenAt(stmt, idx);
}

export function locateSqlError(
  engine: string,
  message: string,
  stmt: string,
): SqlErrorLoc | null {
  const e = engine.toLowerCase();
  const done = (r: { from: number; to: number } | null, msg = message) =>
    r ? { ...r, message: msg } : null;

  if (e.startsWith("postgres")) {
    const m = /\s*\(at character (\d+)\)\s*$/.exec(message);
    if (!m) return null;
    const cp = Math.max(0, Number(m[1]) - 1);
    return done(tokenAt(stmt, cpToUtf16(stmt, cp)), message.slice(0, m.index));
  }

  if (e.startsWith("sqlite")) {
    const m = /\s*\(at offset (\d+)\)\s*$/.exec(message);
    if (m) {
      return done(
        tokenAt(stmt, byteToUtf16(stmt, Number(m[1]))),
        message.slice(0, m.index),
      );
    }
    const near = /near "((?:[^"]|"")*)"/.exec(message);
    return near ? done(findNear(stmt, near[1].replace(/""/g, '"'), 0)) : null;
  }

  if (e.startsWith("mysql") || e.startsWith("maria")) {
    const m = /near '([\s\S]*?)' at line (\d+)/.exec(message);
    if (!m) return null;
    const snippet = m[1].replace(/''/g, "'").replace(/\\'/g, "'").slice(0, 20);
    const lb = lineBounds(stmt, Number(m[2]));
    if (!snippet) return done(tokenAt(stmt, stmt.length));
    const lineStart = lb ? stmt.lastIndexOf("\n", lb.from - 1) + 1 : 0;
    return done(findNear(stmt, snippet, lineStart) ?? lb);
  }

  if (e.startsWith("mssql") || e.includes("sqlserver")) {
    const l = /\bon line (\d+)|\bLine (\d+)/i.exec(message);
    const lb = l ? lineBounds(stmt, Number(l[1] ?? l[2])) : null;
    const near = /near '((?:[^']|'')*)'/i.exec(message);
    if (near) {
      const t = findNear(
        stmt,
        near[1].replace(/''/g, "'"),
        lb ? stmt.lastIndexOf("\n", lb.from - 1) + 1 : 0,
      );
      if (t) return done(t);
    }
    return done(lb);
  }
  return null;
}
