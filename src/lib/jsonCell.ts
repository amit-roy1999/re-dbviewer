export function isJsonType(dataType: string | null | undefined): boolean {
  return /^jsonb?$/i.test((dataType ?? "").trim());
}

/** Object/array (or a string holding one) → parsed value; else undefined. Never throws. */
export function parseJsonCell(
  value: unknown,
  maxChars = 4_000_000,
): object | unknown[] | undefined {
  if (value && typeof value === "object") return value as object;
  if (typeof value !== "string" || value.length > maxChars) return undefined;
  const t = value.trim();
  if (t[0] !== "{" && t[0] !== "[") return undefined;
  try {
    const v = JSON.parse(t);
    return v && typeof v === "object" ? v : undefined;
  } catch {
    return undefined;
  }
}

export function isJsonColumn(
  name: string,
  index: number,
  rows: unknown[][],
  columnsMeta?: { name: string; dataType: string }[],
): boolean {
  if (columnsMeta?.some((c) => c.name === name && isJsonType(c.dataType))) {
    return true;
  }
  let seen = 0;
  for (const row of rows) {
    const v = row[index];
    if (v === null || v === undefined) continue;
    if (parseJsonCell(v) !== undefined) return true;
    if (++seen >= 50) break;
  }
  return false;
}
