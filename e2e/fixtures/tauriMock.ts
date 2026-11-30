/** Seeded MySQL connection for Playwright browser-mode E2E. */
export const DEMO_CONNECTION = {
  id: "conn-mysql-1",
  name: "Demo MySQL",
  engine: "mysql",
  isFavorite: false,
  accentColor: "#2563eb",
  config: {
    host: "127.0.0.1",
    port: 3306,
    user: "root",
    database: "demo",
    passwordInKeyring: true,
    storePassword: true,
  },
  permissions: {
    allowSelect: true,
    allowInsert: true,
    allowUpdate: true,
    allowDelete: true,
    allowDdl: true,
  },
} as const;

/** Select-only connection for permission-negative specs. */
export const RESTRICTED_CONNECTION = {
  id: "conn-mysql-restricted",
  name: "Restricted MySQL",
  engine: "mysql",
  isFavorite: false,
  accentColor: "#dc2626",
  config: {
    host: "127.0.0.1",
    port: 3306,
    user: "ro",
    database: "demo",
  },
  permissions: {
    allowSelect: true,
    allowInsert: false,
    allowUpdate: false,
    allowDelete: false,
    allowDdl: false,
  },
} as const;

/** Seeded MongoDB connection; `mongo_*` invokes are served from an in-memory store. */
export const MONGO_CONNECTION = {
  id: "conn-mongo-1",
  name: "Demo Mongo",
  engine: "mongodb",
  isFavorite: false,
  accentColor: "#16a34a",
  config: {
    host: "127.0.0.1",
    port: 27017,
    user: "root",
    database: "shop",
    authSource: "admin",
    safeMode: true,
  },
  permissions: {
    allowSelect: true,
    allowInsert: true,
    allowUpdate: true,
    allowDelete: true,
    allowDdl: true,
  },
} as const;

export const REDIS_CONNECTION = {
  id: "conn-redis-1",
  name: "Demo Redis",
  engine: "redis",
  isFavorite: false,
  accentColor: "#dc2626",
  config: {
    host: "127.0.0.1",
    port: 6379,
    dbIndex: 0,
    safeMode: true,
  },
  permissions: {
    allowSelect: true,
    allowInsert: true,
    allowUpdate: true,
    allowDelete: true,
    allowDdl: true,
  },
} as const;

export const MSSQL_CONNECTION = {
  id: "conn-mssql-1",
  name: "Demo SQL Server",
  engine: "mssql",
  isFavorite: false,
  accentColor: "#0ea5e9",
  config: { host: "127.0.0.1", port: 1433, user: "sa", database: "shop" },
  permissions: {
    allowSelect: true,
    allowInsert: true,
    allowUpdate: true,
    allowDelete: true,
    allowDdl: true,
  },
} as const;

export const PG_CONNECTION = {
  id: "conn-pg-1",
  name: "Demo PostgreSQL",
  engine: "postgres",
  isFavorite: false,
  accentColor: "#7c3aed",
  config: { host: "127.0.0.1", port: 5432, user: "postgres", database: "app_demo" },
  permissions: {
    allowSelect: true,
    allowInsert: true,
    allowUpdate: true,
    allowDelete: true,
    allowDdl: true,
  },
} as const;

export const DUCKDB_CONNECTION = {
  id: "conn-duckdb-1",
  name: "Demo DuckDB",
  engine: "duckdb",
  isFavorite: false,
  accentColor: "#eab308",
  config: { path: "" },
  permissions: {
    allowSelect: true,
    allowInsert: true,
    allowUpdate: true,
    allowDelete: true,
    allowDdl: true,
  },
} as const;

export const CLICKHOUSE_CONNECTION = {
  id: "conn-clickhouse-1",
  name: "Demo ClickHouse",
  engine: "clickhouse",
  isFavorite: false,
  accentColor: "#f97316",
  config: { host: "127.0.0.1", port: 8123, user: "default", database: "app_demo" },
  permissions: {
    allowSelect: true,
    allowInsert: true,
    allowUpdate: true,
    allowDelete: true,
    allowDdl: true,
  },
} as const;

/** Small estimated showplan: expensive Clustered Index Scan plus one MissingIndex group. */
export const MSSQL_SHOWPLAN_XML =
  '<?xml version="1.0"?><ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan" Version="1.5" Build="16.0.1000.6"><BatchSequence><Batch><Statements>' +
  '<StmtSimple StatementText="SELECT id, total FROM dbo.orders WHERE status = 1" StatementId="1" StatementCompId="1" StatementType="SELECT" StatementSubTreeCost="4.2" StatementEstRows="500" StatementOptmLevel="FULL">' +
  '<QueryPlan CachedPlanSize="16" CompileTime="1" CompileCPU="1" CompileMemory="128">' +
  '<MissingIndexes><MissingIndexGroup Impact="87.3"><MissingIndex Database="[shop]" Schema="[dbo]" Table="[orders]">' +
  '<ColumnGroup Usage="EQUALITY"><Column Name="[status]" ColumnId="3" /></ColumnGroup>' +
  '<ColumnGroup Usage="INCLUDE"><Column Name="[total]" ColumnId="4" /></ColumnGroup>' +
  '</MissingIndex></MissingIndexGroup></MissingIndexes>' +
  '<RelOp NodeId="0" PhysicalOp="Clustered Index Scan" LogicalOp="Clustered Index Scan" EstimateRows="500" EstimateIO="3.5" EstimateCPU="0.7" AvgRowSize="23" EstimatedTotalSubtreeCost="4.2" TableCardinality="50000" Parallel="0" EstimateRebinds="0" EstimateRewinds="0" EstimatedExecutionMode="Row">' +
  '<OutputList /><IndexScan Ordered="0" ScanDirection="FORWARD" ForcedIndex="0" ForceScan="0" NoExpandHint="0" Storage="RowStore"><DefinedValues />' +
  '<Object Database="[shop]" Schema="[dbo]" Table="[orders]" Index="[PK_orders]" IndexKind="Clustered" Storage="RowStore" /></IndexScan></RelOp>' +
  '</QueryPlan></StmtSimple></Statements></Batch></BatchSequence></ShowPlanXML>';

export const MONGO_USERS = [
  { _id: { $oid: "65a1b2c3d4e5f60718293a01" }, name: "Ada", age: 36, address: { city: "London" } },
  { _id: { $oid: "65a1b2c3d4e5f60718293a02" }, name: "Alan", age: 41, address: { city: "Manchester" } },
  { _id: { $oid: "65a1b2c3d4e5f60718293a03" }, name: "Grace", age: 85, tags: ["navy"] },
];

export const DEMO_SCHEMA = [
  {
    name: "demo",
    kind: "schema",
    children: [
      { name: "users", kind: "table", children: [] },
      { name: "orders", kind: "table", children: [] },
      { name: "prefs", kind: "table", children: [] },
      { name: "v_active", kind: "view", children: [] },
    ],
  },
];

export const DEMO_QUERY_RESULT = {
  columns: ["ok"],
  rows: [[1]],
  rowsAffected: null,
};

export const DEMO_PREVIEW = {
  columns: ["id", "name"],
  rows: [
    [1, "Ada"],
    [2, "Grace"],
  ],
  rowsAffected: null,
};

/**
 * Installs `window.__TAURI_INTERNALS__` so `@tauri-apps/api` invoke works in
 * Chromium without a native Tauri runtime.
 *
 * Must be a serializable function body for `page.addInitScript`.
 * Flags live on `window.__E2E__` (set from tests via page.evaluate).
 */
export function tauriInitScriptSource(): string {
  const demo = JSON.stringify(DEMO_CONNECTION);
  const restricted = JSON.stringify(RESTRICTED_CONNECTION);
  const schema = JSON.stringify(DEMO_SCHEMA);
  const queryResult = JSON.stringify(DEMO_QUERY_RESULT);
  const preview = JSON.stringify(DEMO_PREVIEW);
  const mongoConn = JSON.stringify(MONGO_CONNECTION);
  const redisConn = JSON.stringify(REDIS_CONNECTION);
  const mongoUsers = JSON.stringify(MONGO_USERS);
  const mssqlConn = JSON.stringify(MSSQL_CONNECTION);
  const pgConn = JSON.stringify(PG_CONNECTION);
  const showplanXml = JSON.stringify(MSSQL_SHOWPLAN_XML);
  const duckConn = JSON.stringify(DUCKDB_CONNECTION);
  const chConn = JSON.stringify(CLICKHOUSE_CONNECTION);

  return `(() => {
    const DEMO = ${demo};
    const RESTRICTED = ${restricted};
    const SCHEMA = ${schema};
    const QUERY = ${queryResult};
    const PREVIEW = ${preview};
    // prefs: JSON column delivered as a string (like MySQL); "big" has >200 pretty lines
    const PREFS_BIG = { theme: "dark", flags: { beta: true }, big: { items: Array.from({ length: 60 }, (_, i) => ({ id: i, label: "deep-item-" + i })) } };
    const PREFS_PREVIEW = {
      columns: ["id", "prefs"],
      rows: [[1, JSON.stringify(PREFS_BIG)], [2, JSON.stringify({ theme: "light" })]],
      rowsAffected: null,
    };
    const MONGO = ${mongoConn};
    const REDIS = ${redisConn};
    const MSSQL = ${mssqlConn};
    const PGC = ${pgConn};
    const DUCK = ${duckConn};
    const CH = ${chConn};
    const SHOWPLAN_XML = ${showplanXml};
    const MONGO_DOCS = {
      "shop.users": ${mongoUsers},
      "shop.orders": [],
      "shop.fs.files": [
        { _id: { $oid: "65a1b2c3d4e5f60718294a01" }, filename: "logo.png", length: 2048, chunkSize: 261120, uploadDate: "2026-01-02T03:04:05Z", contentType: "image/png", metadata: null },
        { _id: { $oid: "65a1b2c3d4e5f60718294a02" }, filename: "report.pdf", length: 5242880, chunkSize: 261120, uploadDate: "2026-02-03T04:05:06Z", contentType: "application/pdf", metadata: null },
      ],
      "shop.fs.chunks": [],
    };
    const MONGO_COLL_OPTS = {};
    const mongoCancelled = new Set();
    const mongoWatches = new Map();
    const MONGO_DBS = [
      { name: "admin", sizeOnDisk: 40960, empty: false },
      { name: "shop", sizeOnDisk: 81920, empty: false },
    ];
    const MONGO_INDEXES = {};
    let mongoValidator = {
      validator: { $jsonSchema: { bsonType: "object", required: ["name"] } },
      validationLevel: "strict",
      validationAction: "error",
    };
    let mongoAuthUsers = [{ user: "ada", db: "shop", roles: [{ role: "readWrite", db: "shop" }] }];
    let mongoOps = [{ opid: 7, op: "query", ns: "shop.users", secs_running: 2, client: "127.0.0.1", desc: "conn1", command: { find: "users" } }];

    function mongoMatch(doc, filter) {
      return Object.entries(filter || {}).every(([k, cond]) => {
        const v = k.split(".").reduce((o, p) => (o == null ? undefined : o[p]), doc);
        if (cond && typeof cond === "object" && !Array.isArray(cond)) {
          if ("$gt" in cond) return v > cond.$gt;
          if ("$lt" in cond) return v < cond.$lt;
          if ("$in" in cond) return cond.$in.some((x) => JSON.stringify(x) === JSON.stringify(v));
          return JSON.stringify(v) === JSON.stringify(cond);
        }
        return v === cond;
      });
    }
    function mongoColl(args) {
      const key = args.db + "." + args.coll;
      MONGO_DOCS[key] = MONGO_DOCS[key] || [];
      return MONGO_DOCS[key];
    }
    function mongoProject(doc, projection) {
      if (!projection || typeof projection !== "object" || !Object.keys(projection).length) return doc;
      const keys = Object.keys(projection).filter((k) => k !== "_id");
      const including = keys.some((k) => projection[k]);
      if (including) {
        const out = {};
        for (const k of keys) if (projection[k] && Object.prototype.hasOwnProperty.call(doc, k)) out[k] = doc[k];
        if (projection._id !== 0) out._id = doc._id;
        return out;
      }
      const out = structuredClone(doc);
      for (const [k, on] of Object.entries(projection)) if (!on) delete out[k];
      return out;
    }
    function mongoFind(req) {
      let docs = mongoColl(req).filter((d) => mongoMatch(d, req.filter));
      const total = docs.length;
      const sort = req.sort && Object.entries(req.sort)[0];
      if (sort) docs = docs.slice().sort((a, b) => (a[sort[0]] > b[sort[0]] ? 1 : -1) * (sort[1] < 0 ? -1 : 1));
      const start = req.skip || 0;
      docs = docs.slice(start, start + (req.limit || 50)).map((d) => structuredClone(mongoProject(d, req.projection)));
      return { docs, total, elapsedMs: 1, summary: null };
    }
    function mongoColls(db) {
      return Object.keys(MONGO_DOCS)
        .filter((k) => k.startsWith(db + "."))
        .map((k) => ({
          name: k.slice(db.length + 1),
          kind: "collection",
          estimatedCount: MONGO_DOCS[k].length,
          gridfs: false,
        }));
    }
    function mongoAggregate(args) {
      const first = Object.keys((args.pipeline || [])[0] || {})[0];
      if (first === "$indexStats") {
        const ixs = MONGO_INDEXES[args.db + "." + args.coll] || [{ name: "_id_" }];
        const docs = ixs.map((ix) => ({ name: ix.name, accesses: { ops: ix.name === "_id_" ? 42 : 0, since: { $date: "2026-01-01T00:00:00Z" } } }));
        return { docs, total: null, elapsedMs: 1, summary: null };
      }
      let docs = mongoColl(args).slice();
      for (const stage of args.pipeline || []) {
        const [op, body] = Object.entries(stage)[0];
        if (op === "$match") docs = docs.filter((d) => mongoMatch(d, body));
        else if (op === "$limit") docs = docs.slice(0, body);
        else if (op === "$count") docs = [{ [body]: docs.length }];
        else if (op === "$project") {
          docs = docs.map((d) => {
            const out = {};
            for (const [k, on] of Object.entries(body)) if (on && k in d) out[k] = d[k];
            if (body._id !== 0 && !("_id" in body)) out._id = d._id;
            return out;
          });
        }
      }
      return { docs: structuredClone(docs.slice(0, args.limit || 100)), total: null, elapsedMs: 1, summary: null };
    }

    const store = {
      connections: [structuredClone(DEMO), structuredClone(RESTRICTED), structuredClone(MONGO), structuredClone(REDIS), structuredClone(MSSQL), structuredClone(PGC), structuredClone(DUCK), structuredClone(CH)],
      redisTypes: {
        "user:1": { kind: "string", ttlMs: -1, text: "ada" },
        "user:2": { kind: "hash", ttlMs: -1, items: [{ field: "name", value: "Grace" }, { field: "city", value: "NYC" }] },
        "queue:jobs": { kind: "list", ttlMs: -1, items: [{ index: 0, value: "job-a" }] },
        "events:orders": { kind: "stream", ttlMs: -1, items: [{ id: "1-0", value: "", fields: [["sku", "x1"]] }] },
      },
      redisSlowlog: [{ id: 1, ts: 1700000000, durationUs: 1500, args: ["KEYS", "*"], client: "127.0.0.1:50000", name: "" }],
      mcp: {
        settings: { version: 1, enabled: false, port: 47821, connections: {} },
        token: "redbv_e2etoken0001",
        audit: [
          { id: 2, at: 1700000060000, client: "claude-code", tool: "run_select", connectionId: "conn-mysql-1", connectionName: "Demo MySQL", target: "select * from users", rows: 3, truncated: false, durationMs: 12, status: "ok", message: "" },
          { id: 1, at: 1700000000000, client: "cursor", tool: "list_tables", connectionId: "conn-mysql-1", connectionName: "Demo MySQL", target: "", rows: 2, truncated: false, durationMs: 4, status: "denied", message: "not enabled" },
        ],
      },
      builder: [],
      jobs: [],
      runs: [],
      runSeq: 0,
      git: { isRepo: true, branch: "main", upstream: "origin/main", ahead: 1, behind: 0, files: [{ path: "reports/a.sql", index: ".", worktree: "M" }, { path: "b.sql", index: "?", worktree: "?" }] },
      openIds: [],
      vaultExists: false,
      vaultUnlocked: false,
      keyringAvailable: true,
    };

    window.__E2E__ = window.__E2E__ || {
      flags: {},
      lastInvokes: [],
      dialogOpenResult: "/tmp/e2e-import.csv",
      dialogSaveResult: "/tmp/e2e-export.sql",
      dialogConfirm: true,
      cancelDialog: false,
    };

    const callbacks = new Map();
    let nextCb = 1;
    let idSeq = 100;
    let streamCancelled = false;

    // Drives a Tauri Channel: callbacks.get(id) is the wrapper built by Channel (expects {index, message}).
    async function runStream(args, flags) {
      streamCancelled = false;
      const send = (i, message) => {
        const cb = callbacks.get(args.onEvent.id);
        if (cb) cb.callback({ index: i, message });
      };
      const total = Number(flags.bigRows || 50000);
      const max = Number(args.maxRows || total);
      const want = Math.min(total, max);
      const cols = ["id", "name", "c3", "c4", "c5", "c6"];
      send(0, { kind: "columns", columns: cols });
      let idx = 1;
      let sent = 0;
      while (sent < want && !streamCancelled) {
        const n = Math.min(2000, want - sent);
        const rows = Array.from({ length: n }, (_, i) => {
          const k = sent + i + 1;
          return [k, "name" + k, k * 2, "x" + k, k % 7, "y"];
        });
        send(idx, { kind: "rows", seq: idx - 1, rows });
        idx++;
        sent += n;
        if (flags.slowStream) await new Promise((r) => setTimeout(r, Number(flags.slowStream)));
        else await new Promise((r) => setTimeout(r, 0));
      }
      const cb = callbacks.get(args.onEvent.id);
      if (cb) cb.callback({ index: idx, end: true });
      return {
        rows: sent,
        truncated: !streamCancelled && want < total,
        cancelled: streamCancelled,
        rowsAffected: null,
        error: null,
      };
    }

    // Sends job events on the Tauri Channel (same technique as runStream), then closes it.
    // GridFS transfer progress: 10 steps; flags.slowTransfer = ms per step; mongo_transfer_cancel aborts.
    async function mongoTransfer(args, total, flags) {
      const ch = () => callbacks.get(args.onProgress.id);
      const step = Number(flags.slowTransfer || 0);
      for (let i = 1; i <= 10; i++) {
        if (mongoCancelled.has(args.transferId)) throw "transfer cancelled";
        if (ch()) ch().callback({ index: i - 1, message: { done: (total * i) / 10, total } });
        await new Promise((r) => setTimeout(r, step));
      }
      if (mongoCancelled.has(args.transferId)) throw "transfer cancelled";
      if (ch()) ch().callback({ index: 10, end: true });
    }

    async function emitJob(args, events) {
      const cb = () => callbacks.get(args.onEvent.id);
      for (let i = 0; i < events.length; i++) {
        if (cb()) cb().callback({ index: i, message: events[i] });
        await new Promise((r) => setTimeout(r, 0));
      }
      if (cb()) cb().callback({ index: events.length, end: true });
    }

    const listeners = {};
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: (event, id) => { listeners[event] = (listeners[event] || []).filter((h) => h !== id); } };
    function emitEvent(event, payload) {
      (listeners[event] || []).forEach((h) => {
        const cb = callbacks.get(h);
        if (cb) cb.callback({ event, id: h, payload });
      });
    }

    function stripSecrets(cfg) {
      const out = { ...cfg };
      delete out.sshPassword;
      delete out.sslKeyPassword;
      return out;
    }

    function findConn(id) {
      return store.connections.find((c) => c.id === id) || null;
    }

    function mcpStatus() {
      const m = store.mcp.settings;
      const ids = Object.entries(m.connections).filter(([, c]) => c.enabled).map(([id]) => id);
      return { enabled: m.enabled, running: m.enabled, port: m.port, url: "http://127.0.0.1:" + m.port + "/mcp", error: null, tokenSet: true, enabledConnectionIds: ids, lastActivity: null, callsLastHour: store.mcp.audit.length };
    }

    async function handleInvoke(cmd, args) {
      const e2e = window.__E2E__;
      e2e.lastInvokes.push({ cmd, args: args || {} });
      const flags = e2e.flags || {};

      if (typeof cmd === "string" && cmd.startsWith("plugin:dialog|")) {
        if (e2e.cancelDialog) return null;
        if (cmd.includes("save")) return e2e.dialogSaveResult;
        if (cmd.includes("open")) return e2e.dialogOpenResult;
        if (cmd.includes("ask") || cmd.includes("confirm")) return !!e2e.dialogConfirm;
        // confirm() is plugin:dialog|message and treats "Ok" as accepted.
        if (cmd.includes("message")) return e2e.dialogConfirm === false ? "Cancel" : "Ok";
        return null;
      }
      if (cmd === "plugin:event|listen") {
        (listeners[args.event] = listeners[args.event] || []).push(args.handler);
        return args.handler;
      }
      if (typeof cmd === "string" && cmd.startsWith("plugin:")) {
        return null;
      }

      switch (cmd) {
        case "list_connections":
          return store.connections.map((c) => {
            const o = structuredClone(c);
            if (flags.mcpNoSelect && o.id === "conn-mysql-restricted") o.permissions.allowSelect = false;
            return o;
          });
        case "list_open_connections":
          return [...store.openIds];
        case "open_connection": {
          if (flags.failOpen) throw new Error("e2e: open failed");
          const id = (args && args.id) || DEMO.id;
          const c = findConn(id);
          if (!c) throw new Error("connection not found: " + id);
          if (!store.openIds.includes(id)) store.openIds.push(id);
          return structuredClone(c);
        }
        case "close_connection": {
          const id = args && args.id;
          if (id) store.openIds = store.openIds.filter((x) => x !== id);
          else store.openIds = [];
          return null;
        }
        case "set_active_connection":
          return null;
        case "save_connection": {
          const c = {
            id: "conn-" + (++idSeq),
            name: args.name,
            engine: args.engine,
            isFavorite: !!args.isFavorite,
            accentColor: args.accentColor || "#2563eb",
            config: stripSecrets(args.config || {}),
            permissions: args.permissions || DEMO.permissions,
          };
          store.connections.push(c);
          return structuredClone(c);
        }
        case "update_connection": {
          const i = store.connections.findIndex((c) => c.id === args.id);
          if (i < 0) throw new Error("missing connection");
          store.connections[i] = {
            ...store.connections[i],
            name: args.name,
            engine: args.engine,
            isFavorite: !!args.isFavorite,
            accentColor: args.accentColor || store.connections[i].accentColor,
            config: args.config || store.connections[i].config,
            permissions: args.permissions || store.connections[i].permissions,
          };
          return structuredClone(store.connections[i]);
        }
        case "delete_connection":
          store.connections = store.connections.filter((c) => c.id !== args.id);
          store.openIds = store.openIds.filter((x) => x !== args.id);
          return null;
        case "duplicate_connection": {
          const src = findConn(args.id);
          if (!src) throw new Error("missing");
          const copy = {
            ...structuredClone(src),
            id: "conn-" + (++idSeq),
            name: src.name + " copy",
            isFavorite: false,
          };
          store.connections.push(copy);
          return structuredClone(copy);
        }
        case "set_favorite": {
          const c = findConn(args.id);
          if (c) c.isFavorite = !!args.isFavorite;
          return null;
        }
        case "write_clipboard":
        case "write_text_file":
        case "write_bytes_file":
        case "append_log":
          return null;
        case "read_clipboard":
          return "";
        case "ssh_config_hosts":
          return ["bastion", "db-prod"];
        case "ssh_resolve_host":
          return { hostname: "10.0.0.5", user: "deploy", port: 2222, identityFile: "/home/e2e/.ssh/id_prod", proxyJump: null };
        case "ssh_host_fingerprint":
          return ["SHA256:abcdEFGH (ED25519)"];
        case "ssh_trust_host":
          return null;
        case "export_connections":
          return 2;
        case "import_connections":
          return {
            imported: 2,
            skipped: [{ name: "Bad", reason: "unknown engine" }],
            renamed: [{ from: "Demo", to: "Demo (2)" }],
            errors: [],
          };
        case "read_text_file":
          if (typeof e2e.readText === "string") return e2e.readText;
          if (args && /e2e-connections\\.json$/.test(String(args.path || ""))) {
            return '{"format":"re-dbviewer-connections","version":1,"connections":[]}';
          }
          return "id,name\\n1,Ada\\n";
        case "read_bytes_file":
          return new TextEncoder().encode("id,name\\n3,Linus\\n4,Ken\\n").buffer;
        case "read_diagnostics":
          return "re-dbviewer diagnostics\\nversion=e2e\\n";
        case "builder_list":
          return structuredClone(store.builder.filter((b) => b.connectionId === args.connectionId && b.kind === args.kind));
        case "builder_save": {
          const it = structuredClone(args.item);
          if (!it.name || it.name.trim().length < 1 || it.name.length > 120) throw "name must be 1..120 characters";
          const old = it.id ? store.builder.find((b) => b.id === it.id) : null;
          if (old && (old.connectionId !== it.connectionId || old.kind !== it.kind)) throw "item belongs to another connection";
          const what = it.kind === "query" ? "saved query" : "relation";
          const id = old ? old.id : "";
          if (store.builder.some((b) => b.connectionId === it.connectionId && b.kind === it.kind && b.id !== id && b.name.toLowerCase() === it.name.toLowerCase())) {
            throw 'a ' + what + ' named "' + it.name + '" already exists';
          }
          const now = Date.now();
          if (old) {
            old.name = it.name; old.json = it.json; old.updatedAt = now;
            return structuredClone(old);
          }
          it.id = "b" + (++idSeq); it.createdAt = now; it.updatedAt = now;
          store.builder.push(it);
          return structuredClone(it);
        }
        case "builder_delete":
          store.builder = store.builder.filter((b) => b.id !== args.id);
          return null;
        case "list_schema":
          if (flags.vqb) {
            const sc = structuredClone(SCHEMA);
            const ch = sc[0] && sc[0].children;
            if (ch && !ch.some((c) => c.name === "comments")) ch.push({ name: "comments", kind: "table", children: [] });
            return sc;
          }
          return structuredClone(SCHEMA);
        case "describe_table":
          if (flags.vqb) {
            const t = String((args && args.table) || "").replace(/^.*\\./, "");
            const col = (name, pk) => ({ name, dataType: pk ? "INT" : "VARCHAR", nullable: !pk, defaultValue: null, isPk: !!pk });
            if (t === "orders") return { columns: [col("id", 1), { ...col("user_id"), dataType: "INT" }, col("total")], foreignKeys: [{ name: "fk_orders_user", columns: ["user_id"], refTable: "demo.users", refColumns: ["id"] }], indexes: [] };
            if (t === "comments") return { columns: [col("id", 1), col("commentable_type"), { ...col("commentable_id"), dataType: "INT" }, col("body")], foreignKeys: [], indexes: [] };
          }
          return {
            columns: [
              { name: "id", dataType: "INT", nullable: false, defaultValue: null, isPk: true },
              ...(args && /(^|\\.)prefs$/.test(String(args.table))
                ? [{ name: "prefs", dataType: "JSON", nullable: true, defaultValue: null, isPk: false }]
                : []),
              { name: "name", dataType: "VARCHAR", nullable: true, defaultValue: null, isPk: false },
            ],
            foreignKeys: [],
            indexes: [],
          };
        case "preview_table": {
          if (args && /(^|\\.)prefs$/.test(String(args.table))) {
            const r = structuredClone(PREFS_PREVIEW);
            // ~2 MB doc, thousands of "a" matches (flag hugePrefs)
            if (flags.hugePrefs) r.rows = [[9, JSON.stringify({ rows: Array.from({ length: 12000 }, (_, i) => ({ id: i, name: "alpha-" + i, tags: ["a", "b"] })) })]];
            return r;
          }
          const total = Number(flags.bigPreview || 0);
          if (total > 0) {
            const off = Number(args.offset || 0);
            const n = Math.max(0, Math.min(Number(args.limit || 100), total - off));
            return {
              columns: ["id", "name"],
              rows: Array.from({ length: n }, (_, i) => [off + i + 1, "row" + (off + i + 1)]),
              rowsAffected: null,
            };
          }
          return structuredClone(PREVIEW);
        }
        case "stream_ack":
          return null;
        case "cancel_query":
          streamCancelled = true;
          return "Interrupted (e2e mock)";
        case "run_sql": {
          if (flags.failRunSql) throw new Error("e2e: run_sql failed");
          const sql = String((args && args.sql) || "");
          if (/\\bFORM\\b/.test(sql)) {
            throw new Error("You have an error in your SQL syntax; check the manual near 'FORM users' at line 1");
          }
          if (/_rdbviz_src/.test(sql) && /region, total FROM orders/.test(sql)) {
            return { columns: ["region", "total"], rows: [["North", 60], ["North", 60], ["South", 80], ["East", 40]], rowsAffected: null };
          }
          // Visualize Data: histogram stats + aggregate queries (aliases are quoted after AS).
          if (/^SELECT MIN\\(/.test(sql) && /AS _v/.test(sql)) return { columns: ["min", "max"], rows: [[0, 100]], rowsAffected: null };
          if (/\\) AS _v\\s+GROUP BY/.test(sql)) {
            const al = [...sql.split("\\nFROM")[0].matchAll(/ AS (\\S+?)(?:,|$)/g)].map((m) => m[1].slice(1, -1));
            const n = al.length;
            const rows = [["North", 120, 3], ["South", 80, 2], ["East", 40, 1]].map((r) => n === 2 ? [r[0], r[1]] : n === 3 ? [r[0], r[1], r[2]] : r.slice(0, n));
            return { columns: al, rows, rowsAffected: null };
          }
          // DuckDB / ClickHouse text plans (one row per plan line).
          if (/^\\s*EXPLAIN\\s+indexes\\s*=\\s*1/i.test(sql)) {
            return { columns: ["explain"], rows: [["Expression ((Project names))"], ["  ReadFromMergeTree (app_demo.users)"]], rowsAffected: null };
          }
          if (/^\\s*EXPLAIN\\s+(?!QUERY PLAN)(?!\\()/i.test(sql) && !/FORMAT JSON/i.test(sql)) {
            return { columns: ["explain_key", "explain_value"], rows: [["physical_plan", "SEQ_SCAN users"]], rowsAffected: null };
          }
          // Plan 09 admin-depth patterns (specific on purpose; never match plain SELECT star).
          if (/AS blocked_by/.test(sql)) {
            return {
              columns: ["id", "blocked_by", "user", "state", "wait", "duration", "query"],
              rows: [
                ["101", "", "alice", "idle in transaction", "", "12000", "UPDATE users SET name = name WHERE id = 1"],
                ["102", "101", "bob", "active", "Lock:transactionid", "3000", "UPDATE users SET name = 'x' WHERE id = 1"],
              ],
              rowsAffected: null,
            };
          }
          if (/relrowsecurity/.test(sql)) {
            return {
              columns: ["schema", "table", "rls_enabled", "rls_forced", "policies"],
              rows: [["public", "rls_demo", true, false, 1], ["public", "users", false, false, 0]],
              rowsAffected: null,
            };
          }
          if (/FROM pg_policies/.test(sql)) {
            return {
              columns: ["schema", "table", "name", "permissive", "roles", "command", "using", "with_check"],
              rows: [["public", "rls_demo", "own_rows", "PERMISSIVE", "public", "SELECT", "(owner = CURRENT_USER)", null]],
              rowsAffected: null,
            };
          }
          if (/FROM pg_available_extensions/.test(sql)) {
            return {
              columns: ["name", "default_version", "installed_version", "comment"],
              rows: [["plpgsql", "1.0", "1.0", "PL/pgSQL procedural language"], ["pg_stat_statements", "1.10", null, "track planning and execution statistics"]],
              rowsAffected: null,
            };
          }
          if (/FROM pg_extension WHERE extname = 'pg_stat_statements'/.test(sql)) {
            return { columns: ["installed"], rows: [[0]], rowsAffected: null };
          }
          if (/FROM pg_stat_user_tables/.test(sql)) {
            return {
              columns: ["schema", "table", "live_tuples", "dead_tuples", "last_vacuum", "last_autovacuum", "last_analyze", "last_autoanalyze"],
              rows: [
                ["public", "users", 100, 9, null, null, null, null],
                ["public", "orders", 500, 4, null, null, null, null],
                ["public", "items", 900, 0, null, null, null, null],
              ],
              rowsAffected: null,
            };
          }
          if (/sys\.dm_|sys\.server_principals|sys\.databases|msdb\./.test(sql)) {
            return {
              columns: ["session_id", "login_name", "host_name", "status", "query"],
              rows: [[55, "sa", "e2e-host", "running", "SELECT 1"]],
              rowsAffected: null,
            };
          }
          if (/information_schema\.COLUMNS/.test(sql)) {
            return {
              columns: ["TABLE_NAME", "COLUMN_NAME", "DATA_TYPE"],
              rows: [["users", "id", "int"], ["users", "name", "varchar"], ["orders", "id", "int"], ["orders", "user_id", "int"]],
              rowsAffected: null,
            };
          }
          if (/COUNT\\(\\*\\) AS unique_count/i.test(sql)) {
            return { columns: ["unique_value", "unique_count"], rows: [["Ada", 3], ["Grace", 1]], rowsAffected: null };
          }
          if (/^SELECT (DISTINCT )?(?!\\*)\\S+ FROM \\S+( WHERE .+)? LIMIT 100001$/i.test(sql)) {
            return { columns: ["name"], rows: [["Ada"], ["Grace"], ["Linus"]], rowsAffected: null };
          }
          if (/_export\\b|^SELECT (?!DISTINCT)[^;]* FROM [^ ]*users[^ ]*( WHERE | ORDER BY |\\s*LIMIT \\d+\\s*$|\\s*$)/i.test(sql) && !/OFFSET \\d+/i.test(sql.replace(/OFFSET 0 ROWS/i, ""))) {
            const head = sql.split(/ FROM /i)[0];
            const all = /\\*/.test(head);
            const cols = [];
            const rows = [[1, "Ada"], [2, "Grace"]];
            if (all || /\\bid\\b/i.test(head)) cols.push(0);
            if (all || /\\bname\\b/i.test(head)) cols.push(1);
            return {
              columns: cols.map((i) => ["id", "name"][i]),
              rows: rows.map((r) => cols.map((i) => r[i])),
              rowsAffected: null,
            };
          }
          if (/VERSION\\s*\\(/i.test(sql)) {
            return { columns: ["VERSION()"], rows: [["8.0.36-e2e"]], rowsAffected: null };
          }
          if (/KEY_COLUMN_USAGE|constraint_column_usage/i.test(sql)) {
            return {
              columns: ["constraint_name", "table_schema", "table_name", "column_name", "referenced_column_name"],
              // Inbound FK for the users table only: orders.user_id -> users.id (a real relation for the demo).
              rows: /table_name = 'users'/i.test(sql) ? [["fk_orders_user", "demo", "orders", "user_id", "id"]] : [],
              rowsAffected: null,
            };
          }
          if (/information_schema|pg_stat|PROCESSLIST|SHOW\\s+/i.test(sql)) {
            return {
              columns: ["Id", "User", "Host", "db", "Command", "Time", "State", "Info"],
              rows: [[1, "root", "localhost", "demo", "Query", 0, "", null]],
              rowsAffected: null,
            };
          }
          return structuredClone(QUERY);
        }
        case "mssql_showplan":
          return [SHOWPLAN_XML];
        case "check_sql": {
          const csql = String((args && args.sql) || "");
          return /\\bFORM\\b/.test(csql)
            ? { message: "You have an error in your SQL syntax; check the manual near 'FORM users' at line 1" }
            : null;
        }
        case "run_sql_script":
          if (flags.failRunSql) throw new Error("e2e: run_sql_script failed");
          return 1;
        case "export_table_sql": {
          const t = (args && args.table) || "users";
          const schema = args && args.includeSchema !== false;
          const data = !!(args && args.includeData);
          let out = schema ? "CREATE TABLE " + t + " (id INT);\\n" : "";
          if (data) out += "INSERT INTO " + t + " VALUES (1);\\n";
          return out;
        }
        case "export_table_csv":
          return "id,name\\n1,Ada\\n";
        case "generate_fake_data":
          return { inserted: 10, sqlPreview: "INSERT ..." };
        case "test_connection":
          if (flags.failTestConnection) throw new Error("e2e: test failed");
          return "ok";
        case "vault_status":
          return {
            exists: !!store.vaultExists,
            unlocked: !!store.vaultUnlocked,
            keyringAvailable: store.keyringAvailable !== false,
          };
        case "vault_unlock":
          store.vaultExists = true;
          store.vaultUnlocked = true;
          return {
            exists: true,
            unlocked: true,
            keyringAvailable: store.keyringAvailable !== false,
          };
        case "vault_lock":
          store.vaultUnlocked = false;
          return {
            exists: !!store.vaultExists,
            unlocked: false,
            keyringAvailable: store.keyringAvailable !== false,
          };
        case "clear_connection_password": {
          const c = findConn(args && args.id);
          if (!c) throw new Error("missing connection");
          c.config = {
            ...c.config,
            password: undefined,
            passwordInKeyring: false,
            passwordInVault: false,
            storePassword: false,
          };
          return null;
        }
        case "mongo_ping":
          return null;
        case "mongo_default_db":
          return "shop";
        case "mongo_list_databases":
          return structuredClone(MONGO_DBS);
        case "mongo_list_collections":
          return mongoColls(args.db);
        case "mongo_find":
          return mongoFind(args.req);
        case "mongo_insert": {
          const list = mongoColl(args);
          args.docs.forEach((d, i) => list.push({ _id: { $oid: "65a1b2c3d4e5f60718293b" + String(list.length + i).padStart(2, "0") }, ...d }));
          return { insertedCount: args.docs.length };
        }
        case "mongo_update_one": {
          const list = mongoColl(args);
          const i = list.findIndex((d) => JSON.stringify(d._id) === JSON.stringify(args.doc._id));
          if (i < 0) throw new Error("no document with that _id");
          list[i] = structuredClone(args.doc);
          return { matchedCount: 1, modifiedCount: 1 };
        }
        case "mongo_delete": {
          const key = args.db + "." + args.coll;
          const ids = args.ids.map((x) => JSON.stringify(x));
          const before = mongoColl(args).length;
          MONGO_DOCS[key] = mongoColl(args).filter((d) => !ids.includes(JSON.stringify(d._id)));
          return { deletedCount: before - MONGO_DOCS[key].length };
        }
        case "mongo_command": {
          const req = args.req;
          if (req.op === "find") return mongoFind({ ...req, filter: req.args[0], limit: req.limit || 100 });
          if (req.op === "aggregate") return mongoAggregate({ ...req, pipeline: req.args[0] });
          if (req.op === "countDocuments") {
            return { docs: [], total: null, elapsedMs: 1, summary: { count: mongoColl(req).filter((d) => mongoMatch(d, req.args[0])).length } };
          }
          if (req.op === "getCollectionNames") {
            return { docs: [{ name: "orders", type: "collection" }, { name: "users", type: "collection" }], total: null, elapsedMs: 1, summary: null };
          }
          return { docs: [], total: null, elapsedMs: 1, summary: { ok: 1 } };
        }
        case "mongo_aggregate":
          return mongoAggregate(args);
        case "mongo_run_command":
          if (args.command && args.command.buildInfo) return { version: "7.0.e2e", ok: 1 };
          return { ok: 1 };
        case "mongo_explain":
          return {
            queryPlanner: { winningPlan: { stage: "COLLSCAN" } },
            executionStats: { nReturned: 3, totalKeysExamined: 0, totalDocsExamined: 3, executionTimeMillis: 0 },
          };
        case "mongo_sample_schema":
          return {
            sampled: 3,
            fields: [
              { path: "_id", presence: 1, types: { objectId: 1 } },
              { path: "address", presence: 0.67, types: { object: 1 } },
              { path: "address.city", presence: 0.67, types: { string: 1 } },
              { path: "age", presence: 1, types: { int: 1 } },
              { path: "name", presence: 1, types: { string: 1 } },
            ],
          };
        case "mongo_list_indexes": {
          const key = args.db + "." + args.coll;
          return structuredClone(MONGO_INDEXES[key] || [{ v: 2, key: { _id: 1 }, name: "_id_" }]);
        }
        case "mongo_create_index": {
          const key = args.db + "." + args.coll;
          const spec = args.spec || {};
          const name = spec.name || Object.keys(spec.keys || {}).join("_");
          const list = MONGO_INDEXES[key] || (MONGO_INDEXES[key] = [{ v: 2, key: { _id: 1 }, name: "_id_" }]);
          list.push({ v: 2, key: spec.keys, name, unique: !!spec.unique, sparse: !!spec.sparse });
          return name;
        }
        case "mongo_drop_index": {
          const key = args.db + "." + args.coll;
          MONGO_INDEXES[key] = (MONGO_INDEXES[key] || []).filter((ix) => ix.name !== args.name);
          return null;
        }
        case "mongo_get_validator":
          return structuredClone(mongoValidator);
        case "mongo_set_validator":
          mongoValidator = { validator: args.validator, validationLevel: args.level, validationAction: args.action };
          return null;
        case "mongo_create_collection":
          MONGO_DOCS[args.db + "." + args.name] = [];
          if (args.options) MONGO_COLL_OPTS[args.db + "." + args.name] = args.options;
          return null;
        case "mongo_gridfs_list": {
          const f = String(args.nameFilter || "").toLowerCase();
          const all = mongoColl({ db: args.db, coll: args.bucket + ".files" }).filter((d) => !f || d.filename.toLowerCase().includes(f));
          return {
            files: all.slice(args.skip, args.skip + args.limit).map((d) => ({ id: d._id, filename: d.filename, length: d.length, chunkSize: d.chunkSize, uploadDate: d.uploadDate, contentType: d.contentType, metadata: d.metadata })),
            total: all.length,
          };
        }
        case "mongo_gridfs_upload": {
          mongoCancelled.delete(args.transferId);
          await mongoTransfer(args, 4096, flags);
          const list = mongoColl({ db: args.db, coll: args.bucket + ".files" });
          const id = { $oid: "65a1b2c3d4e5f60718295b" + String(list.length).padStart(2, "0") };
          list.push({ _id: id, filename: args.filename || String(args.path).split("/").pop(), length: 4096, chunkSize: 261120, uploadDate: "2026-03-04T05:06:07Z", contentType: args.contentType || null, metadata: null });
          return id;
        }
        case "mongo_gridfs_download": {
          mongoCancelled.delete(args.transferId);
          await mongoTransfer(args, 2048, flags);
          return 2048;
        }
        case "mongo_gridfs_delete": {
          const key = args.db + "." + args.bucket + ".files";
          MONGO_DOCS[key] = mongoColl({ db: args.db, coll: args.bucket + ".files" }).filter((d) => JSON.stringify(d._id) !== JSON.stringify(args.id));
          return null;
        }
        case "mongo_gridfs_rename": {
          const d = mongoColl({ db: args.db, coll: args.bucket + ".files" }).find((x) => JSON.stringify(x._id) === JSON.stringify(args.id));
          if (d) d.filename = args.newName;
          return null;
        }
        case "mongo_transfer_cancel":
          mongoCancelled.add(args.transferId);
          return true;
        case "mongo_watch_start": {
          const ch = () => callbacks.get(args.onEvent.id);
          const send = (i, message) => ch() && ch().callback({ index: i, message });
          if (flags.watchStandalone) {
            send(0, { type: "error", message: "Change streams need a replica set or sharded cluster" });
            send(1, { type: "ended", reason: "error" });
            return null;
          }
          const ns = { db: args.req.db, coll: args.req.coll || "users" };
          send(0, {
            type: "batch",
            events: [
              { operationType: "insert", ns, documentKey: { _id: 1 }, wallTime: { $date: "2026-01-01T00:00:01Z" } },
              { operationType: "update", ns, documentKey: { _id: 1 }, updateDescription: { updatedFields: { age: 2 }, removedFields: [] }, wallTime: { $date: "2026-01-01T00:00:02Z" } },
              { operationType: "delete", ns, documentKey: { _id: 1 }, wallTime: { $date: "2026-01-01T00:00:03Z" } },
            ],
          });
          await new Promise((r) => mongoWatches.set(args.req.watchId, r));
          send(1, { type: "ended", reason: "stopped" });
          return null;
        }
        case "mongo_watch_stop": {
          const r = mongoWatches.get(args.watchId);
          if (r) r();
          mongoWatches.delete(args.watchId);
          return !!r;
        }
        case "mongo_drop_collection":
          delete MONGO_DOCS[args.db + "." + args.coll];
          return null;
        case "mongo_rename_collection": {
          const from = args.db + "." + args.from;
          const to = args.db + "." + args.to;
          MONGO_DOCS[to] = MONGO_DOCS[from] || [];
          delete MONGO_DOCS[from];
          return null;
        }
        case "mongo_create_database":
          if (!MONGO_DBS.some((d) => d.name === args.db)) MONGO_DBS.push({ name: args.db, sizeOnDisk: 0, empty: false });
          MONGO_DOCS[args.db + "." + args.coll] = [];
          return null;
        case "mongo_drop_database":
          for (const k of Object.keys(MONGO_DOCS)) if (k.startsWith(args.db + ".")) delete MONGO_DOCS[k];
          {
            const i = MONGO_DBS.findIndex((d) => d.name === args.db);
            if (i >= 0) MONGO_DBS.splice(i, 1);
          }
          return null;
        case "mongo_export":
          return JSON.stringify(mongoColl(args));
        case "mongo_import": {
          const list = mongoColl(args);
          if (args.mode === "replace") list.length = 0;
          const lines = String(args.data || "").trim().split(/\\n/).slice(args.format === "csv" ? 1 : 0);
          let n = 0;
          if (args.format === "csv") {
            for (const line of lines) {
              if (!line.trim()) continue;
              const parts = line.split(",");
              list.push({ _id: parts[0], name: parts[1] });
              n += 1;
            }
          } else {
            const parsed = JSON.parse(args.data);
            const arr = Array.isArray(parsed) ? parsed : [parsed];
            arr.forEach((d) => list.push(d));
            n = arr.length;
          }
          return n;
        }
        case "mongo_coll_stats": {
          const docs = mongoColl(args);
          return { count: docs.length, size: docs.length * 80, avgObjSize: 80, storageSize: 4096, totalIndexSize: 100, nindexes: 1, capped: false, ...(MONGO_COLL_OPTS[args.db + "." + args.coll] && MONGO_COLL_OPTS[args.db + "." + args.coll].kind === "capped" ? { capped: true, maxSize: MONGO_COLL_OPTS[args.db + "." + args.coll].sizeBytes, max: MONGO_COLL_OPTS[args.db + "." + args.coll].maxDocs || 0 } : {}), indexSizes: { _id_: 100 } };
        }
        case "mongo_db_stats":
          return { collections: mongoColls(args.db).length, views: 0, objects: 3, avgObjSize: 80, dataSize: 240, storageSize: 4096, indexes: 1, indexSize: 100 };
        case "mongo_current_op":
          return { inprog: structuredClone(mongoOps) };
        case "mongo_kill_op":
          mongoOps = mongoOps.filter((o) => String(o.opid) !== String(args.opid));
          return { ok: 1 };
        case "mongo_list_users":
          return { users: structuredClone(mongoAuthUsers.filter((u) => u.db === args.db)) };
        case "mongo_create_user":
          mongoAuthUsers.push({ user: args.user, db: args.db, roles: args.roles });
          return { ok: 1 };
        case "mongo_drop_user":
          mongoAuthUsers = mongoAuthUsers.filter((u) => !(u.user === args.user && u.db === args.db));
          return { ok: 1 };
        case "mongo_rs_status":
          return { set: "rs0", members: [{ name: "127.0.0.1:27017", stateStr: "PRIMARY", health: 1, uptime: 100, optimeDate: "2026-01-01", syncSourceHost: "" }] };
        case "mongo_server_status":
          return { host: "e2e", version: "7.0.e2e", uptime: 3600, connections: { current: 3, available: 100 }, mem: { resident: 120, virtual: 900 } };
        case "mongo_search":
          return [{ db: "shop", coll: "users", docs: structuredClone((MONGO_DOCS["shop.users"] || []).slice(0, 1)) }];
        case "redis_ping":
          return null;
        case "redis_info":
          return "7.2.e2e";
        case "redis_dbsize":
          return Object.keys(store.redisTypes).length;
        case "redis_scan": {
          const pat = (args && args.pattern) || "*";
          const stars = pat.split("*").length - 1;
          const keys = Object.keys(store.redisTypes).filter((k) =>
            pat === "*" ? true : stars === 1 && pat.endsWith("*") ? k.startsWith(pat.slice(0, -1)) : k.includes(pat.split("*").join("")),
          );
          const out = { cursor: "0", keys };
          if (args.types) out.types = keys.map((k) => store.redisTypes[k].kind);
          return out;
        }
        case "redis_key_meta": {
          const e = store.redisTypes[args.key];
          if (!e) return { key: args.key, kind: "none", ttlMs: -2, len: 0, encoding: null };
          const len = e.kind === "string" ? e.text.length : e.items.length;
          return { key: args.key, kind: e.kind, ttlMs: e.ttlMs, len, encoding: null };
        }
        case "redis_key": {
          const e = store.redisTypes[args.key];
          return { key: args.key, kind: e ? e.kind : "none", ttl: e && e.ttlMs > 0 ? Math.round(e.ttlMs / 1000) : -1, text: e && e.text ? e.text : "", editable: !!e && e.kind === "string" };
        }
        case "redis_members": {
          const e = store.redisTypes[args.key];
          const items = e && e.items ? e.items.map((m) => Object.assign({ binary: false, truncated: false }, m)) : [];
          return { cursor: "0", items, ordered: true };
        }
        case "redis_member_write": {
          const op = args.op;
          let e = store.redisTypes[args.key];
          const kinds = { hashSet: "hash", hashDel: "hash", listPush: "list", listSet: "list", listRem: "list", setAdd: "set", setRem: "set", zAdd: "zset", zRem: "zset", xAdd: "stream", xDel: "stream" };
          if (!e) {
            if (!args.create) throw "no such key";
            e = store.redisTypes[args.key] = { kind: kinds[op.op], ttlMs: -1, items: [] };
          }
          const it = e.items;
          if (op.op === "hashSet") {
            const m = it.find((x) => x.field === op.field);
            if (m) m.value = op.value; else it.push({ field: op.field, value: op.value });
          } else if (op.op === "hashDel") e.items = it.filter((x) => !op.fields.includes(x.field));
          else if (op.op === "listPush") {
            op.values.forEach((v) => (op.head ? it.unshift({ value: v }) : it.push({ value: v })));
            it.forEach((x, i) => (x.index = i));
          } else if (op.op === "listSet") it[op.index].value = op.value;
          else if (op.op === "listRem") {
            const i = it.findIndex((x) => x.value === op.value);
            if (i >= 0) it.splice(i, 1);
            it.forEach((x, j) => (x.index = j));
          } else if (op.op === "setAdd") op.members.forEach((v) => it.push({ value: v }));
          else if (op.op === "setRem") e.items = it.filter((x) => !op.members.includes(x.value));
          else if (op.op === "zAdd") {
            const m = it.find((x) => x.value === op.member);
            if (m) m.score = op.score; else it.push({ value: op.member, score: op.score });
          } else if (op.op === "zRem") e.items = it.filter((x) => !op.members.includes(x.value));
          else if (op.op === "xAdd") it.push({ id: String(it.length + 1) + "-0", value: "", fields: op.fields });
          else if (op.op === "xDel") e.items = it.filter((x) => !op.ids.includes(x.id));
          return 1;
        }
        case "redis_expire": {
          const e = store.redisTypes[args.key];
          if (!e) return false;
          e.ttlMs = args.ttlMs == null ? -1 : args.ttlMs;
          return true;
        }
        case "redis_rename":
          if (store.redisTypes[args.to]) throw "target exists";
          store.redisTypes[args.to] = store.redisTypes[args.from];
          delete store.redisTypes[args.from];
          return null;
        case "redis_stream_groups":
          return [{ name: "g1", consumers: 1, pending: 0, lastDeliveredId: "1-0", lag: 0, consumerList: [{ name: "c1", pending: 0, idleMs: 10 }] }];
        case "redis_slowlog":
          return structuredClone(store.redisSlowlog);
        case "redis_slowlog_reset":
          store.redisSlowlog = [];
          return null;
        case "redis_info_raw":
          return "# Server\\r\\nredis_version:7.2.e2e\\r\\nredis_mode:standalone\\r\\nuptime_in_seconds:3600\\r\\n# Clients\\r\\nconnected_clients:3\\r\\nblocked_clients:0\\r\\n# Memory\\r\\nused_memory:1048576\\r\\nused_memory_peak:2097152\\r\\nmaxmemory:0\\r\\nmem_fragmentation_ratio:1.10\\r\\n# Stats\\r\\ninstantaneous_ops_per_sec:42\\r\\nkeyspace_hits:90\\r\\nkeyspace_misses:10\\r\\nevicted_keys:0\\r\\nexpired_keys:5\\r\\n# Replication\\r\\nrole:master\\r\\n# Keyspace\\r\\ndb0:keys=4,expires=0,avg_ttl=0\\r\\n";
        case "redis_classify": {
          const name = ((args.line || "").trim().split(" ")[0] || "").toUpperCase();
          if (name === "MONITOR" || name === "SUBSCRIBE") return { kind: "refused", reason: name + " is not available in the console; use the Profiler tab" };
          if (["PING", "GET", "HGETALL", "SCAN", "INFO"].includes(name)) return { kind: "read" };
          if (["DEL", "UNLINK", "FLUSHDB", "FLUSHALL"].includes(name)) return { kind: "destructive" };
          return { kind: "write" };
        }
        case "redis_memory_scan": {
          await emitJob(args, [{ kind: "progress", scanned: 1, total: 2 }, { kind: "progress", scanned: 2, total: 2 }]);
          const keys = Object.keys(store.redisTypes);
          return {
            scanned: keys.length,
            byType: [{ kind: "string", count: 1, bytes: 64 }, { kind: "hash", count: 1, bytes: 128 }],
            topKeys: keys.map((k) => ({ key: k, kind: store.redisTypes[k].kind, bytes: 100 })),
            topPrefixes: [{ prefix: "user", count: 2, bytes: 192 }],
            truncated: false,
          };
        }
        case "redis_bulk": {
          await emitJob(args, [{ kind: "progress", scanned: 1, total: 4 }, { kind: "progress", scanned: 4, total: 4 }]);
          const p = args.pattern;
          const hit = Object.keys(store.redisTypes).filter((k) => (p.endsWith("*") ? k.startsWith(p.slice(0, -1)) : k === p));
          if (args.action === "delete") hit.forEach((k) => delete store.redisTypes[k]);
          if (args.action === "expire") hit.forEach((k) => (store.redisTypes[k].ttlMs = args.ttlMs));
          if (args.action === "persist") hit.forEach((k) => (store.redisTypes[k].ttlMs = -1));
          return { matched: hit.length, affected: args.action === "count" ? 0 : hit.length, cancelled: false };
        }
        case "redis_monitor": {
          const lines = ['1700000000.000001 [0 127.0.0.1:50000] "GET" "user:1"', '1700000000.000002 [0 127.0.0.1:50000] "PING"'];
          await emitJob(args, [{ kind: "monitor", lines }]);
          return { lines, reason: "maxLines" };
        }
        case "redis_job_cancel":
          return true;
        case "redis_set": {
          const e = store.redisTypes[args.key];
          if (e) e.text = args.value; else store.redisTypes[args.key] = { kind: "string", ttlMs: -1, text: args.value };
          return null;
        }
        case "redis_del": {
          const had = !!store.redisTypes[args.key];
          delete store.redisTypes[args.key];
          return had ? 1 : 0;
        }
        case "redis_command":
          return args.line && args.line.trim().toUpperCase() === "PING" ? "PONG" : "OK";
        case "scheduler_list_jobs":
          return structuredClone(store.jobs);
        case "scheduler_save_job": {
          const j = structuredClone(args.job);
          if (!j.name || !j.name.trim()) throw new Error("name is required");
          if (!j.id) { j.id = "job-" + (++idSeq); store.jobs.push(j); }
          else store.jobs = store.jobs.map((x) => (x.id === j.id ? j : x));
          j.nextRunAt = j.enabled ? Date.now() + 15 * 60000 : null;
          return structuredClone(j);
        }
        case "scheduler_delete_job":
          store.jobs = store.jobs.filter((x) => x.id !== args.id);
          store.runs = store.runs.filter((r) => r.jobId !== args.id);
          return null;
        case "scheduler_set_enabled": {
          const j = store.jobs.find((x) => x.id === args.id);
          j.enabled = args.enabled;
          j.nextRunAt = j.enabled ? Date.now() + 15 * 60000 : null;
          return structuredClone(j);
        }
        case "scheduler_confirm_writes": {
          const j = store.jobs.find((x) => x.id === args.id);
          j.kind.confirmedHash = "hash-" + j.kind.sql.length;
          return structuredClone(j);
        }
        case "scheduler_cancel":
          return "Cancel requested";
        case "scheduler_list_runs":
          return structuredClone(store.runs.filter((r) => !args.jobId || r.jobId === args.jobId).reverse());
        case "scheduler_run_now": {
          const j = store.jobs.find((x) => x.id === args.id);
          const now = Date.now();
          const run = { id: ++store.runSeq, jobId: j.id, startedAt: now, finishedAt: now + 1200, status: "ok", message: "Exported 3 rows", outputPath: (j.outputDir || "/tmp") + "/" + j.name + ".csv", rows: 3, bytes: 42, trigger: "manual" };
          store.runs.push(run);
          j.lastStatus = "ok";
          setTimeout(() => emitEvent("scheduler://run", run), 50);
          return null;
        }
        case "engine_support":
          return { duckdb: !flags.noDuckdb };
        case "mcp_status":
          return mcpStatus();
        case "mcp_get_settings":
          return structuredClone(store.mcp.settings);
        case "mcp_save_settings": {
          const st = args.settings;
          for (const [id, c] of Object.entries(st.connections || {})) {
            if (!(c.maxRows >= 1 && c.maxRows <= 300)) throw new Error("max rows must be 1..300");
            if (c.allowQueries && (c.tableMode !== "all" || (c.maskedColumns || []).length)) throw new Error("free read queries cannot honour table lists or masked columns; clear them first");
            const conn = findConn(id);
            const noSelect = (flags.mcpNoSelect && id === "conn-mysql-restricted") || (conn && !conn.permissions.allowSelect);
            if (c.enabled && noSelect) throw new Error("SELECT is disabled on this connection, so MCP cannot expose it");
          }
          store.mcp.settings = structuredClone(st);
          const out = mcpStatus();
          setTimeout(() => emitEvent("mcp://status", out), 20);
          return out;
        }
        case "mcp_client_config":
        case "mcp_regenerate_token": {
          if (cmd === "mcp_regenerate_token") store.mcp.token = "redbv_regen" + (++idSeq);
          const port = store.mcp.settings.port;
          const url = "http://127.0.0.1:" + port + "/mcp";
          const tok = flags.mcpTokenOnce && cmd === "mcp_client_config" ? null : store.mcp.token;
          const t = tok || "<YOUR_TOKEN>";
          return {
            url, port, token: tok, tokenHint: "redbv_…" + store.mcp.token.slice(-4), keptSecurely: !flags.mcpTokenOnce,
            claudeCode: "claude mcp add --transport http --scope user re-dbviewer " + url + " --header \\"Authorization: Bearer " + t + "\\"",
            cursor: JSON.stringify({ mcpServers: { "re-dbviewer": { url, headers: { Authorization: "Bearer " + t } } } }),
            claudeDesktop: JSON.stringify({ mcpServers: { "re-dbviewer": { command: "/opt/re-dbviewer", args: ["--mcp-stdio"], env: { REDBV_MCP_TOKEN: t, REDBV_MCP_PORT: String(port) } } } }),
          };
        }
        case "mcp_audit_list":
          return structuredClone(store.mcp.audit.filter((a) => !args.connectionId || a.connectionId === args.connectionId));
        case "mcp_audit_clear":
          store.mcp.audit = [];
          return null;
        case "git_status":
          if (flags.gitNotRepo && !store.git.inited) return { isRepo: false, branch: null, upstream: null, ahead: 0, behind: 0, files: [] };
          return structuredClone(store.git);
        case "git_list_sql":
          return store.git.files.map((f) => f.path);
        case "git_diff":
          return "--- a/" + args.path + "\\n+++ b/" + args.path + "\\n@@ -1 +1 @@\\n-select 1;\\n+select 2;";
        case "git_stage":
          store.git.files.forEach((f) => { if (args.paths.includes(f.path)) { f.index = "A"; f.worktree = "."; } });
          return null;
        case "git_unstage":
          store.git.files.forEach((f) => { if (args.paths.includes(f.path)) { f.index = "."; f.worktree = "M"; } });
          return null;
        case "git_commit":
          if (!store.git.files.some((f) => f.index !== "." && f.index !== "?")) throw new Error("nothing staged");
          store.git.files = store.git.files.filter((f) => f.index === "." || f.index === "?");
          return "abc1234";
        case "git_init":
          store.git = { inited: true, isRepo: true, branch: "main", upstream: null, ahead: 0, behind: 0, files: [] };
          return null;
        case "git_pull":
          return "Already up to date.";
        case "git_push":
          store.git.ahead = 0;
          return "pushed";
        default:
          console.warn("[e2e tauri mock] unhandled invoke:", cmd, args);
          return null;
      }
    }

    window.isTauri = true;
    window.__TAURI_INTERNALS__ = {
      invoke: async (cmd, args) => {
        const slow = window.__E2E__ && window.__E2E__.flags && window.__E2E__.flags.slowRunSql;
        if (cmd === "run_sql" && slow) await new Promise((r) => setTimeout(r, Number(slow)));
        if (cmd === "run_sql_stream") {
          const e2e = window.__E2E__;
          e2e.lastInvokes.push({ cmd, args: { ...args, onEvent: undefined } });
          return runStream(args, e2e.flags || {});
        }
        return handleInvoke(cmd, args || {});
      },
      transformCallback: (callback, once) => {
        const id = nextCb++;
        callbacks.set(id, { callback, once: !!once });
        return id;
      },
      unregisterCallback: (id) => {
        callbacks.delete(id);
      },
      convertFileSrc: (path) => path,
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    };
  })();`;
}
