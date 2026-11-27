import { invoke } from "@tauri-apps/api/core";
import type { ShellRequest } from "@/lib/mongoShell";
import type { MongoDoc } from "@/lib/mongoDocs";

export type MongoDatabase = { name: string; sizeOnDisk: number; empty: boolean };

export type MongoCollection = {
  name: string;
  kind: "collection" | "view" | "timeseries";
  estimatedCount: number | null;
  gridfs: boolean;
};

export type DocsResult = {
  docs: MongoDoc[];
  total: number | null;
  elapsedMs: number;
  summary: Record<string, unknown> | null;
};

export type FindRequest = {
  db: string;
  coll: string;
  filter?: unknown;
  projection?: unknown;
  sort?: unknown;
  skip?: number;
  limit?: number;
  maxTimeMs?: number;
  noCount?: boolean;
};

export type FieldStat = { path: string; presence: number; types: Record<string, number> };
export type SchemaSample = { sampled: number; fields: FieldStat[] };

export type IndexSpec = {
  keys: unknown;
  name?: string;
  unique?: boolean;
  sparse?: boolean;
  ttlSeconds?: number | null;
};

export type ValidatorInfo = {
  validator: Record<string, unknown>;
  validationLevel: string;
  validationAction: string;
};

export type MongoSearchHit = { db: string; coll: string; docs: MongoDoc[] };

export type ExportFormat = "json" | "ndjson" | "csv";

/** Every call takes the connection id so background workspaces never hit the front one. */
export function mongoApi(connectionId: string) {
  const call = <T>(cmd: string, args: Record<string, unknown> = {}) =>
    invoke<T>(cmd, { connectionId, ...args });
  return {
    ping: () => call<void>("mongo_ping"),
    defaultDb: () => call<string>("mongo_default_db"),
    listDatabases: () => call<MongoDatabase[]>("mongo_list_databases"),
    listCollections: (db: string) => call<MongoCollection[]>("mongo_list_collections", { db }),
    find: (req: FindRequest) => call<DocsResult>("mongo_find", { req }),
    insert: (db: string, coll: string, docs: unknown[]) =>
      call<Record<string, unknown>>("mongo_insert", { db, coll, docs }),
    updateOne: (db: string, coll: string, doc: unknown) =>
      call<Record<string, unknown>>("mongo_update_one", { db, coll, doc }),
    deleteByIds: (db: string, coll: string, ids: unknown[]) =>
      call<Record<string, unknown>>("mongo_delete", { db, coll, ids }),
    count: (db: string, coll: string, filter?: unknown) =>
      call<number>("mongo_count", { db, coll, filter }),
    command: (req: ShellRequest & { maxTimeMs?: number }) => call<DocsResult>("mongo_command", { req }),
    runCommand: (db: string, command: unknown) =>
      call<Record<string, unknown>>("mongo_run_command", { db, command }),
    aggregate: (db: string, coll: string, pipeline: unknown[], limit?: number, maxTimeMs?: number) =>
      call<DocsResult>("mongo_aggregate", { db, coll, pipeline, limit, maxTimeMs }),
    explain: (req: {
      db: string;
      coll: string;
      kind: "find" | "aggregate";
      filter?: unknown;
      projection?: unknown;
      sort?: unknown;
      pipeline?: unknown[];
    }) => call<Record<string, unknown>>("mongo_explain", { req }),
    sampleSchema: (db: string, coll: string, sample = 1000) =>
      call<SchemaSample>("mongo_sample_schema", { db, coll, sample }),
    listIndexes: (db: string, coll: string) => call<Record<string, unknown>[]>("mongo_list_indexes", { db, coll }),
    createIndex: (db: string, coll: string, spec: IndexSpec) =>
      call<string>("mongo_create_index", { db, coll, spec }),
    dropIndex: (db: string, coll: string, name: string) =>
      call<void>("mongo_drop_index", { db, coll, name }),
    getValidator: (db: string, coll: string) => call<ValidatorInfo>("mongo_get_validator", { db, coll }),
    setValidator: (db: string, coll: string, validator: unknown, level: string, action: string) =>
      call<void>("mongo_set_validator", { db, coll, validator, level, action }),
    createCollection: (db: string, name: string) => call<void>("mongo_create_collection", { db, name }),
    dropCollection: (db: string, coll: string) => call<void>("mongo_drop_collection", { db, coll }),
    renameCollection: (db: string, from: string, to: string) =>
      call<void>("mongo_rename_collection", { db, from, to }),
    createDatabase: (db: string, coll: string) => call<void>("mongo_create_database", { db, coll }),
    dropDatabase: (db: string) => call<void>("mongo_drop_database", { db }),
    exportColl: (db: string, coll: string, format: ExportFormat, filter?: unknown, sort?: unknown) =>
      call<string>("mongo_export", { db, coll, format, filter, sort }),
    importColl: (db: string, coll: string, format: ExportFormat, data: string, mode: "append" | "replace") =>
      call<number>("mongo_import", { db, coll, format, data, mode }),
    serverStatus: () => call<Record<string, unknown>>("mongo_server_status"),
    currentOp: () => call<Record<string, unknown>>("mongo_current_op"),
    killOp: (opid: unknown) => call<Record<string, unknown>>("mongo_kill_op", { opid }),
    dbStats: (db: string) => call<Record<string, unknown>>("mongo_db_stats", { db }),
    collStats: (db: string, coll: string) => call<Record<string, unknown>>("mongo_coll_stats", { db, coll }),
    listUsers: (db: string) => call<Record<string, unknown>>("mongo_list_users", { db }),
    createUser: (db: string, user: string, pwd: string, roles: unknown[]) =>
      call<Record<string, unknown>>("mongo_create_user", { db, user, pwd, roles }),
    dropUser: (db: string, user: string) => call<Record<string, unknown>>("mongo_drop_user", { db, user }),
    rsStatus: () => call<Record<string, unknown>>("mongo_rs_status"),
    search: (db: string, term: string) => call<MongoSearchHit[]>("mongo_search", { db, term }),
    cancel: () => call<string>("cancel_query"),
  };
}

export type MongoApi = ReturnType<typeof mongoApi>;

/** `maxTimeMS` for queries from preferences (0 = no limit). */
export function queryTimeoutMs(prefs: { queryTimeoutSec?: number }): number | undefined {
  const s = prefs.queryTimeoutSec ?? 0;
  return s > 0 ? s * 1000 : undefined;
}
