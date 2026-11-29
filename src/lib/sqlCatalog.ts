import type { QueryResult } from "@/types";
import { sqlLiteral, tableRef } from "@/lib/dbApi";

export type CatalogColumn = { schema: string; table: string; name: string; dataType: string };
export type CatalogFk = {
  schema: string;
  table: string;
  columns: string[];
  refSchema: string;
  refTable: string;
  refColumns: string[];
};
export type SchemaCatalog = {
  columns: Record<string /* tableRef */, CatalogColumn[]>;
  fks: CatalogFk[];
  loadedAt: number;
};

const CAP = 50_000;
const isMysql = (e: string) => e === "mysql" || e === "mariadb";

/** Rows: [table, column, dataType], ordered by table, ordinal. */
export function columnsCatalogSql(engine: string, schema: string): string {
  const s = sqlLiteral(schema, engine);
  if (engine === "duckdb" || engine === "clickhouse")
    return (
      "SELECT table_name, column_name, data_type FROM information_schema.columns " +
      `WHERE table_schema = ${s} ORDER BY table_name, ordinal_position LIMIT ${CAP}`
    );
  if (engine === "postgres")
    return (
      "SELECT table_name::text, column_name::text, data_type::text FROM information_schema.columns " +
      `WHERE table_schema = ${s} ORDER BY table_name, ordinal_position LIMIT ${CAP}`
    );
  if (isMysql(engine))
    return (
      "SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE FROM information_schema.COLUMNS " +
      `WHERE TABLE_SCHEMA = ${s} ORDER BY TABLE_NAME, ORDINAL_POSITION LIMIT ${CAP}`
    );
  if (engine === "mssql")
    return (
      `SELECT TOP ${CAP} TABLE_NAME, COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS ` +
      `WHERE TABLE_SCHEMA = ${s} ORDER BY TABLE_NAME, ORDINAL_POSITION`
    );
  return (
    "SELECT m.name, p.name, p.type FROM sqlite_master m JOIN pragma_table_info(m.name) p " +
    `WHERE m.type IN ('table','view') ORDER BY m.name, p.cid LIMIT ${CAP}`
  );
}

/** Rows: [constraint, table, column, refSchema, refTable, refColumn], ordered by constraint then position. */
export function fkCatalogSql(engine: string, schema: string): string {
  const s = sqlLiteral(schema, engine);
  // ponytail: no FK autocomplete hints for these engines (no cheap catalog query)
  if (engine === "duckdb" || engine === "clickhouse") return "SELECT '', '', '', '', '', '' WHERE 1 = 0";
  if (engine === "postgres")
    return (
      "SELECT c.conname::text, cl.relname::text, a.attname::text, rn.nspname::text, rcl.relname::text, ra.attname::text " +
      "FROM pg_constraint c " +
      "JOIN pg_class cl ON cl.oid = c.conrelid JOIN pg_namespace n ON n.oid = cl.relnamespace " +
      "JOIN pg_class rcl ON rcl.oid = c.confrelid JOIN pg_namespace rn ON rn.oid = rcl.relnamespace " +
      "CROSS JOIN LATERAL unnest(c.conkey, c.confkey) WITH ORDINALITY AS k(a1, a2, ord) " +
      "JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.a1 " +
      "JOIN pg_attribute ra ON ra.attrelid = c.confrelid AND ra.attnum = k.a2 " +
      `WHERE c.contype = 'f' AND n.nspname = ${s} ORDER BY c.conname, cl.relname, k.ord LIMIT ${CAP}`
    );
  if (isMysql(engine))
    return (
      "SELECT CONSTRAINT_NAME, TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME " +
      `FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = ${s} AND REFERENCED_TABLE_NAME IS NOT NULL ` +
      `ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION LIMIT ${CAP}`
    );
  if (engine === "mssql")
    return (
      `SELECT TOP ${CAP} fk.name, OBJECT_NAME(fkc.parent_object_id), pc.name, OBJECT_SCHEMA_NAME(fkc.referenced_object_id), ` +
      "OBJECT_NAME(fkc.referenced_object_id), rc.name FROM sys.foreign_key_columns fkc " +
      "JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id " +
      "JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id " +
      "JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id " +
      `WHERE OBJECT_SCHEMA_NAME(fkc.parent_object_id) = ${s} ORDER BY fk.name, fkc.constraint_column_id`
    );
  return (
    "SELECT m.name || '#' || f.id, m.name, f.\"from\", 'main', f.\"table\", COALESCE(f.\"to\", 'id') " +
    "FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) f WHERE m.type = 'table' " +
    `ORDER BY m.name, f.id, f.seq LIMIT ${CAP}`
  );
}

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

export function buildCatalog(
  engine: string,
  schema: string,
  cols: QueryResult,
  fks: QueryResult | null,
  now = Date.now(),
): SchemaCatalog {
  const columns: SchemaCatalog["columns"] = {};
  for (const r of cols.rows) {
    const table = str(r[0]);
    (columns[tableRef(schema, table, engine)] ??= []).push({
      schema,
      table,
      name: str(r[1]),
      dataType: str(r[2]),
    });
  }
  const byKey = new Map<string, CatalogFk>();
  for (const r of fks?.rows ?? []) {
    const table = str(r[1]);
    const key = `${str(r[0])}\u0000${table}`;
    let fk = byKey.get(key);
    if (!fk) {
      fk = { schema, table, columns: [], refSchema: str(r[3]) || schema, refTable: str(r[4]), refColumns: [] };
      byKey.set(key, fk);
    }
    fk.columns.push(str(r[2]));
    fk.refColumns.push(str(r[5]));
  }
  return { columns, fks: [...byKey.values()], loadedAt: now };
}

export function createCatalog(run: (sql: string) => Promise<QueryResult>, engine: string) {
  const cache = new Map<string, SchemaCatalog>();
  const inflight = new Map<string, Promise<SchemaCatalog>>();
  let epoch = 0; // bumped by invalidate so a stale in-flight load is not cached

  return {
    get(schema: string): SchemaCatalog | undefined {
      return cache.get(schema);
    },
    load(schema: string): Promise<SchemaCatalog> {
      const hit = cache.get(schema);
      if (hit) return Promise.resolve(hit);
      const pending = inflight.get(schema);
      if (pending) return pending;
      const my = epoch;
      const p = (async () => {
        const [cols, fks] = await Promise.all([
          run(columnsCatalogSql(engine, schema)),
          run(fkCatalogSql(engine, schema)).catch(() => null), // FKs are best-effort
        ]);
        const cat = buildCatalog(engine, schema, cols, fks);
        if (my === epoch) cache.set(schema, cat);
        return cat;
      })().finally(() => {
        if (inflight.get(schema) === p) inflight.delete(schema);
      });
      inflight.set(schema, p);
      return p;
    },
    invalidate(schema?: string) {
      epoch++;
      if (schema === undefined) {
        cache.clear();
        inflight.clear();
      } else {
        cache.delete(schema);
        inflight.delete(schema);
      }
    },
  };
}
