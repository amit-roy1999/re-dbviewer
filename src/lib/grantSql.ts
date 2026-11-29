import { isMy, qIdent, qTable } from "@/lib/adminSqlPg";
import { sqlLiteral } from "@/lib/dbApi";

export type GrantObject = "table" | "allTablesInSchema" | "schema" | "sequence" | "function" | "database";
export type GrantSpec = {
  action: "grant" | "revoke";
  grantee: string;
  host?: string; // MySQL account host (default '%')
  object: GrantObject;
  /** Qualifier for table/sequence/function; MySQL database for table/function. */
  schema?: string;
  /**
   * table/sequence/function: object names (function may be `f(int, text)`).
   * schema/database/allTablesInSchema: the schema/database names (allTablesInSchema falls back to [schema]).
   */
  names: string[];
  privileges: string[];
  /** Column-level grant (object "table" only; SELECT/INSERT/UPDATE/REFERENCES). */
  columns?: string[];
  /** GRANT only; ignored for REVOKE. */
  withGrantOption: boolean;
};

const PG_TABLE = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER", "ALL PRIVILEGES"];
const MY_DB = ["SELECT", "INSERT", "UPDATE", "DELETE", "CREATE", "DROP", "ALTER", "INDEX", "REFERENCES", "TRIGGER", "CREATE VIEW", "SHOW VIEW", "EXECUTE", "ALL PRIVILEGES"];
export const GRANT_PRIVS: Record<"postgres" | "mysql", Record<GrantObject, string[]>> = {
  postgres: {
    table: PG_TABLE,
    allTablesInSchema: PG_TABLE,
    schema: ["USAGE", "CREATE", "ALL PRIVILEGES"],
    sequence: ["USAGE", "SELECT", "UPDATE", "ALL PRIVILEGES"],
    function: ["EXECUTE", "ALL PRIVILEGES"],
    database: ["CONNECT", "CREATE", "TEMPORARY", "ALL PRIVILEGES"],
  },
  mysql: {
    table: MY_DB,
    allTablesInSchema: MY_DB,
    schema: MY_DB,
    sequence: [], // MySQL has no sequences
    function: ["EXECUTE", "ALL PRIVILEGES"],
    database: MY_DB,
  },
};
const COLUMN_PRIVS = ["SELECT", "INSERT", "UPDATE", "REFERENCES"];

function privList(engine: string, s: GrantSpec): string {
  const allowed = GRANT_PRIVS[isMy(engine) ? "mysql" : "postgres"][s.object];
  if (!allowed) throw new Error(`Unknown grant object ${String(s.object)}`);
  if (!s.privileges.length) throw new Error("Pick at least one privilege");
  const privs = s.privileges.map((p) => p.trim().toUpperCase());
  for (const p of privs) if (!allowed.includes(p)) throw new Error(`Privilege ${p} is not allowed on ${s.object}`);
  const cols = s.columns?.filter(Boolean) ?? [];
  if (!cols.length) return privs.join(", ");
  if (s.object !== "table") throw new Error("Column privileges apply to tables only");
  const list = cols.map((c) => qIdent(engine, c)).join(", ");
  return privs
    .map((p) => {
      if (!COLUMN_PRIVS.includes(p)) throw new Error(`Privilege ${p} cannot be granted on columns`);
      return `${p} (${list})`;
    })
    .join(", ");
}

function pgFunction(schema: string | undefined, spec: string): string {
  const m = /^([^()]+?)\s*(?:\(([^()]*)\))?$/.exec(spec.trim());
  if (!m) throw new Error(`Invalid function ${spec}`);
  const args = m[2];
  if (args !== undefined && !/^[\w\s,.[\]"]*$/.test(args)) throw new Error(`Invalid function arguments ${args}`);
  return `${qTable("postgres", schema ?? "", m[1])}${args !== undefined ? `(${args.trim()})` : ""}`;
}

function pgTarget(s: GrantSpec, name: string): string {
  switch (s.object) {
    case "table": return `TABLE ${qTable("postgres", s.schema ?? "", name)}`;
    case "sequence": return `SEQUENCE ${qTable("postgres", s.schema ?? "", name)}`;
    case "function": return `FUNCTION ${pgFunction(s.schema, name)}`;
    case "schema": return `SCHEMA ${qIdent("postgres", name)}`;
    case "allTablesInSchema": return `ALL TABLES IN SCHEMA ${qIdent("postgres", name)}`;
    case "database": return `DATABASE ${qIdent("postgres", name)}`;
  }
}

function myTarget(s: GrantSpec, name: string): string {
  const db = (d: string) => qIdent("mysql", d);
  switch (s.object) {
    case "table":
      if (!s.schema) throw new Error("Database required");
      return `${db(s.schema)}.${db(name)}`;
    case "function":
      if (!s.schema) throw new Error("Database required");
      return `FUNCTION ${db(s.schema)}.${db(name.replace(/\(.*$/, "").trim())}`;
    case "schema":
    case "database":
    case "allTablesInSchema":
      return `${db(name)}.*`;
    default:
      throw new Error(`${s.object} grants are not supported on MySQL`);
  }
}

export function grantSql(engine: string, s: GrantSpec): string {
  const my = isMy(engine);
  if (!my && engine !== "postgres") throw new Error(`Grant wizard is not available for ${engine}`);
  if (!s.grantee.trim()) throw new Error("Grantee required");
  if (s.action !== "grant" && s.action !== "revoke") throw new Error(`Invalid action ${String(s.action)}`);
  const targets = s.object === "allTablesInSchema" && !s.names.length && s.schema ? [s.schema] : s.names.filter(Boolean);
  if (!targets.length) throw new Error("Pick at least one object");
  const privs = privList(engine, s);
  const who = my
    ? `${sqlLiteral(s.grantee, engine)}@${sqlLiteral(s.host?.trim() || "%", engine)}`
    : s.grantee.toLowerCase() === "public" ? "PUBLIC" : qIdent(engine, s.grantee);
  const grant = s.action === "grant";
  return targets
    .map((t) => {
      const on = my ? myTarget(s, t) : pgTarget(s, t);
      const tail = grant ? ` TO ${who}${s.withGrantOption ? " WITH GRANT OPTION" : ""}` : ` FROM ${who}`;
      return `${grant ? "GRANT" : "REVOKE"} ${privs} ON ${on}${tail}`;
    })
    .join(";\n");
}
