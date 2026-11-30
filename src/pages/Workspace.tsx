import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { EditorView, basicSetup } from "codemirror";
import { Compartment, EditorState } from "@codemirror/state";
import {
  sql,
  PostgreSQL,
  MySQL,
  MariaSQL,
  MSSQL,
  SQLite,
} from "@codemirror/lang-sql";
import { keymap } from "@codemirror/view";
import { defaultKeymap } from "@codemirror/commands";
import { isDomDark, sqlHighlightExt } from "@/lib/cmSqlHighlight";
import {
  ArrowLeft,
  Play,
  Table2,
  Eye,
  Hash,
  Layers,
  Shield,
  Plus,
  X,
  Download,
  Loader2,
  Code2,
  Wrench,
  Search,
  KeyRound,
  RefreshCw,
  Minus,
  Settings,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Activity,
  Circle,
  FolderOpen,
  Save,
  AlignLeft,
  BookMarked,
  Pencil,
  Rows3,
  Braces,
  Square,
  PanelBottom,
  PanelRight,
  ListChecks,
  BookOpen,
  Trash2,
  Database,
  MoreHorizontal,
  BarChart3,
} from "lucide-react";
import {
  open,
  save,
  confirm as confirmNative,
} from "@tauri-apps/plugin-dialog";
import type {
  ColumnInfo,
  FilterJoin,
  FilterOp,
  QueryResult,
  SavedConnection,
  SchemaNode,
  TableDetails,
  TableFilter,
  UniqueValue,
  TableSort,
} from "@/types";
import { isRestricted } from "@/types";
import { ResultGrid } from "@/components/ResultGrid";
import { BusyBar, useElapsedSeconds } from "@/components/BusyBar";
import { Progress } from "@/components/ui/progress";
import { VisualExplain } from "@/components/VisualExplain";
import { MssqlMissingIndexNote } from "@/components/MssqlMissingIndexNote";
import { mssqlShowplan } from "@/lib/mssqlApi";
import { parseShowplan, showplanToResult, type MissingIndex } from "@/lib/mssqlShowplan";
import { JsonResultView } from "@/components/JsonResultView";
import { RelationQueryBuilder } from "@/components/RelationQueryBuilder";
import { QueryHistoryPanel } from "@/components/QueryHistoryPanel";
import { SnippetsPanel } from "@/components/SnippetsPanel";
import { ResultPinBar, type PinnedResult } from "@/components/ResultPinBar";
import { TableTemplatesDialog } from "@/components/TableTemplatesDialog";
import { EventDialog } from "@/components/EventDialog";
import { TriggerDialog } from "@/components/TriggerDialog";
import { SchemaInspectorDialog } from "@/components/SchemaInspectorDialog";
import { DumpTablesDialog } from "@/components/DumpTablesDialog";
import { SessionInfoStrip } from "@/components/SessionInfoStrip";
import { BatchEditBar } from "@/components/BatchEditBar";
import { comparePlans } from "@/lib/explainCompare";
import {
  deleteBookmark,
  listBookmarks,
  saveBookmark,
  type Bookmark,
} from "@/lib/bookmarks";
import { formatCellDisplay } from "@/lib/cellFormat";
import { buildFkPeekSql } from "@/lib/fkNavigate";
import { TableEditor } from "@/components/TableEditor";
import { ContextHelpPanel } from "@/components/ContextHelpPanel";
import {
  GlobalSearchDialog,
  type SearchHit,
} from "@/components/GlobalSearchDialog";
import {
  TableInspectorDialog,
  type InspectorData,
} from "@/components/TableInspectorDialog";
import { PromptDialog, type PromptRequest } from "@/components/PromptDialog";
import { RoutineEditor, ViewEditor } from "@/components/ObjectEditors";
import { ThemeToggle } from "@/components/ThemeToggle";
import {
  buildExplainSql,
  isReadSql,
} from "@/lib/explainSql";
import {
  splitStatements,
  sqlToExecute,
  statementAt,
  statementRanges,
  type StatementRange,
} from "@/lib/sqlStatement";
import type { Diagnostic } from "@codemirror/lint";
import {
  liveCheckExtension,
  messageToDiagnostic,
  runDiagnosticsExtension,
  setRunDiagnostics,
} from "@/lib/sqlLint";
import { checkSql } from "@/lib/dbApi";
import { createCatalog } from "@/lib/sqlCatalog";
import { sqlCompletionExtension } from "@/lib/sqlCompletions";
import { useQueryTabsPersistence } from "@/lib/useQueryTabsPersistence";
import {
  loadParamValues,
  paramNames,
  saveParamValues,
  substituteParams,
  type ParamValue,
} from "@/lib/sqlParams";
import {
  QueryParamsDialog,
  type QueryParamsRequest,
} from "@/components/QueryParamsDialog";
import { formatSql } from "@/lib/formatSql";
import {
  loadHistory,
  pushHistory,
  type HistoryEntry,
} from "@/lib/queryHistory";
import { loadStoredSqlTabs } from "@/lib/queryTabsStore";
import { columnsFromDetails } from "@/lib/sqlSchemaCompletions";
import { renameWithDependentsSql } from "@/lib/renameDependents";
import { openPrintReport } from "@/lib/printReport";
import { GitScriptsPanel } from "@/components/GitScriptsPanel";
import { suggestSql } from "@/lib/aiSqlAssist";
import { csvFromResult } from "@/lib/csvFromResult";
import { ImportDataDialog } from "@/components/ImportDataDialog";
import { ExportDataDialog, type ExportSource } from "@/components/ExportDataDialog";
import type { ExportFormatId } from "@/lib/exportData";
import {
  EXPORT_FORMATS,
  formatResult,
  type ExportFormat,
} from "@/lib/resultExport";
import { copyText, registerEditor } from "@/lib/clipboard";
import {
  duplicateTableSql,
  qualifySibling,
  selectTopSql,
} from "@/lib/tableMenuSql";
import {
  loadPreferences,
  savePreferences,
  usePreferences,
  type AppPreferences,
} from "@/lib/preferences";
import { runSqlStream } from "@/lib/sqlStream";
import { engineCaps, isSqlEngine } from "@/lib/engineCaps";
import { detectPgFlavor, pgFlavorCaps, pgFlavorLabel, type PgFlavor } from "@/lib/pgFlavor";
import { isDestructiveSql, isSafeModeConfirmSql } from "@/lib/destructiveSql";
import {
  ROUTINES_SQL,
  buildRoutineStatements,
  buildViewSql as buildViewDdl,
  createSchemaSql,
  dropSchemaSql,
  extractRoutineBody,
  extractViewBody,
  isMysqlLike,
  renameTableSql,
  routineTemplate,
  routinesFromResult,
  showCreateRoutineSql,
  viewDefinitionSql,
  type RoutineInfo,
  type RoutineKind,
} from "@/lib/objectDdl";
import {
  deleteUserSnippet,
  listSnippets,
  saveUserSnippet,
  type Snippet,
} from "@/lib/snippets";
import {
  buildAlterSql,
  EMPTY_ADVANCED,
  applyAdvancedOptions,
  buildCreateTableSql,
  columnsToEditable,
  defaultNewTableColumns,
  fksToEditable,
  hasExecutableSql,
  indexesToEditable,
  stripCommentLines,
  type EditableColumn,
  type EditableFk,
  type EditableIndex,
  type TableAdvanced,
} from "@/lib/tableDdl";
import type { WorkspaceActions } from "@/lib/workspaceActions";
import {
  DEFAULT_ADMIN_VIEW,
  type AdminViewId,
} from "@/lib/adminNav";
import { adminSupported } from "@/lib/adminSql";
import {
  formatTableStatsLine,
  parseTableStats,
  tableStatsSql,
  type TableStats,
} from "@/lib/tableStats";
import { AdminNav } from "@/components/admin/AdminNav";
import { AdminWorkbench } from "@/components/admin/AdminWorkbench";
import { ResizeHandle, clamp } from "@/components/ResizeHandle";
import type { ToolId } from "@/components/tools/ToolsHost";
import { logError } from "@/lib/diagnostics";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { notify } from "@/lib/notify";
import { NativeSelect } from "@/components/ui/native-select";
import { IconTip } from "@/components/ui/tooltip";

const VisualizeData = lazy(() =>
  import("@/components/tools/VisualizeData").then((m) => ({ default: m.VisualizeData })),
);

type Props = {
  connection: SavedConnection;
  onBack: () => void;
  /** Called with stable menu actions on mount, and `null` on unmount. */
  onActionsReady?: (actions: WorkspaceActions | null) => void;
  /** Schema table/view list for the command palette (active connection). */
  onSchemaTables?: (
    tables: { ref: string; name: string; kind: string; schema: string }[],
  ) => void;
  /** False when another connection tab is in front (keeps state, ignores shortcuts). */
  visible?: boolean;
  /** Open a Tools dialog (e.g. EER from the table ⋯ menu). */
  onOpenTool?: (tool: ToolId) => void;
};

type StructSection = "columns" | "indexes" | "relations" | "checks";

type SqlTab = {
  kind: "sql";
  id: string;
  label: string;
  filePath?: string | null;
};
type DataTab = {
  kind: "data";
  id: string;
  table: string;
  offset: number;
  filters: TableFilter[];
  sort: TableSort | null;
  /** Rows appended beyond the first page by "load more". */
  loaded?: number;
};
type StructureTab = {
  kind: "structure";
  id: string;
  table: string;
  section: StructSection;
};
type TableEditTab = {
  kind: "tableEdit";
  id: string;
  table: string;
  mode: "create" | "alter";
  columns: EditableColumn[];
  originalColumns: EditableColumn[];
  indexes: EditableIndex[];
  originalIndexes: EditableIndex[];
  fks: EditableFk[];
  originalFks: EditableFk[];
  /** MySQL / MariaDB table options (D12). */
  advanced?: TableAdvanced;
  /** DDL snapshot at open — for Review DDL diff. */
  baselineDdl?: string;
};
type ViewEditTab = {
  kind: "viewEdit";
  id: string;
  name: string;
  body: string;
  mode: "create" | "alter";
};
type RoutineTab = {
  kind: "routine";
  id: string;
  name: string;
  routineKind: RoutineKind;
  body: string;
  mode: "create" | "alter";
};
type VisualizeTab = {
  kind: "visualize";
  id: string;
  /** SELECT to chart on open ("Visualize result") */
  sql?: string;
};

type Tab =
  | SqlTab
  | DataTab
  | StructureTab
  | TableEditTab
  | ViewEditTab
  | RoutineTab
  | VisualizeTab;

/** Outcome of one statement in "Run script". */
type StatementResult = {
  sql: string;
  ok: boolean;
  result?: QueryResult;
  error?: string;
  durationMs: number;
};

/** Per query-tab result state (SQL text lives in `sqlRef`). */
type QState = {
  result: QueryResult | null;
  explainResult: QueryResult | null;
  /** Plan from the run before the current Explain (G2). */
  prevExplainResult: QueryResult | null;
  explainView: "table" | "chart";
  analyzeExplain: boolean;
  lastSql: string;
  durationMs: number | null;
  /** Set when the result came from a single-table SELECT with a usable PK. */
  editMeta: { table: string; columns: ColumnInfo[] } | null;
  /** Per-statement results from "Run script" (null for single runs). */
  script: StatementResult[] | null;
  scriptIdx: number;
  /** Streaming state of the last single-statement run (null = legacy path). */
  stream: {
    fetched: number;
    done: boolean;
    truncated: boolean;
    cancelled: boolean;
    error: string | null;
  } | null;
};

const EMPTY_Q: QState = {
  result: null,
  explainResult: null,
  prevExplainResult: null,
  explainView: "table",
  analyzeExplain: false,
  lastSql: "",
  durationMs: null,
  editMeta: null,
  script: null,
  scriptIdx: 0,
  stream: null,
};

const PAGE_SIZES = [25, 50, 100, 200, 500, 1000, 5000];

function StreamBanner({ s }: { s: NonNullable<QState["stream"]> }) {
  const n = s.fetched.toLocaleString();
  const text = s.error
    ? `Stream failed after ${n} rows: ${s.error}`
    : s.cancelled
      ? `Stopped — ${n} rows loaded`
      : s.truncated
        ? `Showing first ${n} rows (row limit reached)`
        : !s.done
          ? `Streaming… ${n} rows`
          : null;
  if (!text) return null;
  return (
    <div
      role="status"
      className={`shrink-0 border-b border-border px-3 py-1 text-xs ${s.error ? "text-destructive" : "text-muted-foreground"}`}
    >
      {text}
    </div>
  );
}

const OPS: { id: FilterOp; label: string }[] = [
  { id: "eq", label: "equals" },
  { id: "ne", label: "not equals" },
  { id: "gt", label: "gt" },
  { id: "gte", label: "gte" },
  { id: "lt", label: "lt" },
  { id: "lte", label: "lte" },
  { id: "like", label: "like" },
  { id: "is_null", label: "is null" },
  { id: "is_not_null", label: "not null" },
];

const iconBtn = "h-7 w-7 p-0";

function tableRef(schema: string, name: string, engine: string) {
  if (engine === "sqlite" || schema === "main" || schema === "dbo") {
    return name;
  }
  return `${schema}.${name}`;
}

function shortTable(table: string) {
  const i = table.lastIndexOf(".");
  return i >= 0 ? table.slice(i + 1) : table;
}

function oneLine(sql: string) {
  return sql.replace(/\s+/g, " ").trim().slice(0, 100);
}

function baseName(path: string) {
  return path.split(/[\\/]/).pop() || path;
}

function dialectFor(engine: string) {
  switch (engine) {
    case "postgres":
      return PostgreSQL;
    case "mysql":
      return MySQL;
    case "mariadb":
      return MariaSQL;
    case "mssql":
      return MSSQL;
    case "duckdb":
    case "clickhouse":
      return PostgreSQL; // closest built-in dialect
    default:
      return SQLite;
  }
}

function sqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  return `'${formatCellDisplay(value).replace(/'/g, "''")}'`;
}

function viewPrefsExt(p: AppPreferences) {
  const size = `${p.editorFontSize}px`;
  return [
    EditorView.theme({
      "&": { fontSize: size },
      ".cm-content": { fontSize: size },
      ".cm-scroller": { fontSize: size },
      ".cm-gutters": { fontSize: size },
    }),
    EditorState.tabSize.of(p.editorTabSize),
    ...(p.editorSoftWrap ? [EditorView.lineWrapping] : []),
  ];
}

const TEXT_TYPE = /char|text|clob|string/i;

function isSearchableType(dataType: string) {
  const t = dataType.trim();
  return t === "" || TEXT_TYPE.test(t);
}

export default function Workspace({
  connection,
  onBack,
  onActionsReady,
  visible = true,
  onOpenTool,
  onSchemaTables,
}: Props) {
  const engine = connection.engine;
  const [pgFlavor, setPgFlavor] = useState<PgFlavor>("postgres");
  useEffect(() => {
    if (engine !== "postgres") return;
    let dead = false;
    invoke<QueryResult>("run_sql", { sql: "SELECT version()" })
      .then((r) => !dead && setPgFlavor(detectPgFlavor(String(r.rows[0]?.[0] ?? ""))))
      .catch(() => {});
    return () => {
      dead = true;
    };
  }, [engine, connection.id]);
  const pgCaps = { ...engineCaps(engine), ...pgFlavorCaps(pgFlavor) };
  const [schema, setSchema] = useState<SchemaNode[]>([]);
  const [schemaReady, setSchemaReady] = useState(false);
  /** Active schema/database in the sidebar. `""` = all schemas. */
  const [selectedSchema, setSelectedSchema] = useState(
    () => loadStoredSqlTabs(connection.id)?.schema ?? (connection.config.database?.trim() || ""),
  );
  const [filter, setFilter] = useState("");
  const [tabs, setTabs] = useState<Tab[]>(() => {
    const stored = loadStoredSqlTabs(connection.id);
    if (stored?.tabs.length) {
      return stored.tabs.map((t, i) => ({
        kind: "sql" as const,
        id: t.id,
        label: t.title || `Query ${i + 1}`,
        filePath: t.filePath ?? null,
      }));
    }
    return [{ kind: "sql", id: "query-1", label: "Query 1", filePath: null }];
  });
  const [active, setActive] = useState(
    () => loadStoredSqlTabs(connection.id)?.activeId ?? "query-1",
  );
  const [queries, setQueries] = useState<Record<string, QState>>({});
  const [dataResult, setDataResult] = useState<QueryResult | null>(null);
const [loadingMore, setLoadingMore] = useState(false);
const [dataExhausted, setDataExhausted] = useState(false);
  const [busyAction, setBusyAction] = useState<
    "run" | "explain" | "script" | null
  >(null);
  const [details, setDetails] = useState<TableDetails | null>(null);
  const [importDlg, setImportDlg] = useState<{ table: string | null } | null>(null);
  const [exportDlg, setExportDlg] = useState<{
    source: ExportSource;
    initialFormat?: ExportFormatId;
    filters: TableFilter[];
    sort: TableSort | null;
  } | null>(null);
  const [paramsReq, setParamsReq] = useState<{
    request: QueryParamsRequest;
    resolve: (v: Record<string, ParamValue> | null) => void;
  } | null>(null);
  const [structStats, setStructStats] = useState<{
    table: string;
    loading: boolean;
    stats: TableStats | null;
  } | null>(null);
  const structStatsGen = useRef(0);
  const [colFilter, setColFilter] = useState("");
  const [draftFilters, setDraftFilters] = useState<TableFilter[]>([
    { column: "", op: "eq", value: "" },
  ]);
  const [error, rawSetError] = useState("");
  const [status, rawSetStatus] = useState("");
  const errToastId = `ws-err-${connection.id}`;
  const setError = (m: string) => {
    rawSetError(m);
    if (!m) notify.dismiss(errToastId);
    else if (visibleRef.current) notify.error(m, { id: errToastId });
  };
  const setStatus = (m: string) => rawSetStatus(m);
  /** Completion: set status and toast. */
  const done = (m: string) => {
    rawSetStatus(m);
    if (m) notify.success(m);
  };
  const [busy, setBusy] = useState(false);
  const [applyProg, setApplyProg] = useState<{ done: number; total: number } | null>(null);
  const elapsed = useElapsedSeconds(busy);
  const [health, setHealth] = useState<"ok" | "bad" | "checking">("checking");
  const [hiddenColumns, setHiddenColumns] = useState<string[]>([]);
  const [selectedRowIndexes, setSelectedRowIndexes] = useState<number[]>([]);
  const [draftRow, setDraftRow] = useState<Record<string, string> | null>(
    null,
  );
  const prefs = usePreferences();
  const [gitOpen, setGitOpen] = useState(false);
  const [pageSize, setPageSize] = useState(() => loadPreferences().defaultLimit);
  const [dataView, setDataView] = useState<"grid" | "json">("grid");
  const [findText, setFindText] = useState("");
  const [history, setHistory] = useState<HistoryEntry[]>(() =>
    loadHistory(connection.id),
  );
  const [historyOpen, setHistoryOpen] = useState(false);
  const [snippets, setSnippets] = useState<Snippet[]>(() =>
    listSnippets(connection.id),
  );
  const [snippetsOpen, setSnippetsOpen] = useState(false);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>(() =>
    listBookmarks(connection.id),
  );
  const [pinned, setPinned] = useState<PinnedResult | null>(null);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [eventOpen, setEventOpen] = useState(false);
  const [triggerOpen, setTriggerOpen] = useState(false);
  const [schemaInspectOpen, setSchemaInspectOpen] = useState(false);
  const [dumpOpen, setDumpOpen] = useState(false);
  const [dumpMode, setDumpMode] = useState<"dump" | "restore">("dump");
  const [workspaceMode, setWorkspaceMode] = useState<"objects" | "admin">(
    "objects",
  );
  const [adminView, setAdminView] =
    useState<AdminViewId>(DEFAULT_ADMIN_VIEW);
  const [sidebarW, setSidebarW] = useState(() => {
    const n = Number(localStorage.getItem("re-dbviewer.sidebarW"));
    return Number.isFinite(n) && n >= 180 ? n : 240;
  });
  const [editorH, setEditorH] = useState(() => {
    const n = Number(localStorage.getItem("re-dbviewer.editorH"));
    return Number.isFinite(n) && n >= 96 ? n : 208;
  });
  const [editorW, setEditorW] = useState(() => {
    const n = Number(localStorage.getItem("re-dbviewer.editorW"));
    return Number.isFinite(n) && n >= 240 ? n : 520;
  });
  const [resultsOrientation, setResultsOrientation] = useState<"bottom" | "right">(() => {
    try {
      return localStorage.getItem("re-dbviewer:results-orientation") === "right" ? "right" : "bottom";
    } catch {
      return "bottom";
    }
  });
  const [sideBySide, setSideBySide] = useState(false);
  function toggleResultsOrientation() {
    setResultsOrientation((o) => {
      const next = o === "bottom" ? "right" : "bottom";
      try {
        localStorage.setItem("re-dbviewer:results-orientation", next);
      } catch {
        /* ignore */
      }
      return next;
    });
  }
  /** C13: plain-text session log shown in the history panel's Text mode. */
  const [textLog, setTextLog] = useState<string[]>([]);
  /** E6: queue cell edits and apply them in one transaction. */
  const [batchMode, setBatchMode] = useState(false);
  const [pending, setPending] = useState<{
    result: QueryResult;
    edits: Record<string, { row: number; column: string; value: string | null }>;
  } | null>(null);
  const [showCompare, setShowCompare] = useState(false);
  const [mssqlMissing, setMssqlMissing] = useState<MissingIndex[]>([]);
  /** Column names per table, opened on demand (used by column pickers / DDL tools, not autocomplete). */
  const [columnsCache, setColumnsCache] = useState<Record<string, string[]>>(
    {},
  );
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  /** Session-only: tables hidden from the entity tree via ⋯ → Hide. */
  const [hiddenTables, setHiddenTables] = useState<Set<string>>(() => new Set());
  const [txActive, setTxActive] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [helpWord, setHelpWord] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [inspector, setInspector] = useState<InspectorData | null>(null);
  const [prompt, setPrompt] = useState<PromptRequest | null>(null);
  const [routines, setRoutines] = useState<RoutineInfo[]>([]);
  const [confirm, setConfirm] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    run: () => Promise<void>;
  } | null>(null);

  const editorHost = useRef<HTMLDivElement>(null);
  const editorRef = useRef<EditorView | null>(null);
  const runSqlRef = useRef<() => void>(() => {});
  const runScriptRef = useRef<() => void>(() => {});
  // Autocomplete catalog: columns + FKs per schema via the permission-checked run_sql path.
  const [catalog] = useState(() =>
    createCatalog((sqlText) => invoke<QueryResult>("run_sql", { sql: sqlText }), engine),
  );
  const [prefsComp] = useState(() => new Compartment());
  const [highlightComp] = useState(() => new Compartment());
  /** Latest render state for the long-lived editor extensions (built once). */
  const liveRef = useRef({ txActive: false, liveCheck: true, schema: [] as SchemaNode[], routines: [] as RoutineInfo[], selectedSchema: "" });
  const tabsRef = useRef<SqlTab[]>([]);
  const activeRef = useRef("");
  const schemaRef = useRef<string | undefined>(undefined);
  const quotaWarned = useRef(false);
  const helpOpenRef = useRef(false);
  helpOpenRef.current = helpOpen;
  /** Run counter + "ignore results up to" watermark for the frontend-only Stop. */
  const runSeq = useRef(0);
  const cancelledUpTo = useRef(0);
  /** SQL text per query tab; the single editor shows `ownerRef`'s text. */
  const sqlRef = useRef<Record<string, string>>((() => {
    const stored = loadStoredSqlTabs(connection.id);
    if (stored?.tabs.length) {
      const m: Record<string, string> = {};
      for (const t of stored.tabs) m[t.id] = t.sql;
      return m;
    }
    return {
      "query-1":
        connection.engine === "sqlite"
          ? "-- Explore tables\nSELECT name FROM sqlite_master\nWHERE type = 'table'\nORDER BY name;"
          : "-- Write a query, then Run\nSELECT 1 AS ok;",
    };
  })());
  const ownerRef = useRef<string | null>(
    loadStoredSqlTabs(connection.id)?.activeId ?? "query-1",
  );
  const queryCounter = useRef(
    Math.max(
      1,
      ...(loadStoredSqlTabs(connection.id)?.tabs.map((t) => {
        const m = /^query-(\d+)$/.exec(t.id);
        return m ? Number(m[1]) : 1;
      }) ?? [1]),
    ),
  );
  const newTableCounter = useRef(0);
  const actionsRef = useRef<WorkspaceActions | null>(null);
  const onActionsReadyRef = useRef(onActionsReady);
  onActionsReadyRef.current = onActionsReady;
  const onSchemaTablesRef = useRef(onSchemaTables);
  onSchemaTablesRef.current = onSchemaTables;
  liveRef.current = {
    txActive,
    liveCheck: prefs.editorLiveCheck,
    schema,
    routines,
    selectedSchema,
  };
  tabsRef.current = tabs.filter((t): t is SqlTab => t.kind === "sql");
  activeRef.current = active;
  schemaRef.current = selectedSchema || undefined;
  const schedulePersistRef = useRef<() => void>(() => {});
  const schedulePersist = useQueryTabsPersistence({
    connectionId: connection.id,
    tabsRef,
    activeRef,
    sqlRef,
    schemaRef,
    onQuota: () => {
      if (quotaWarned.current) return;
      quotaWarned.current = true;
      notify.error("Some tab text was too large to restore — save it to a file");
    },
  });

  useEffect(() => {
    if (!onSchemaTablesRef.current) return;
    const tables: {
      ref: string;
      name: string;
      kind: string;
      schema: string;
    }[] = [];
    for (const s of schema) {
      for (const c of s.children) {
        tables.push({
          schema: s.name,
          name: c.name,
          kind: c.kind,
          ref: tableRef(s.name, c.name, engine),
        });
      }
    }
    onSchemaTablesRef.current(tables);
  }, [schema, engine]);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  const activeTab = tabs.find((t) => t.id === active);
  const accent = connection.accentColor || "#eab308";
  const sqlVisible = activeTab?.kind === "sql";
  const q: QState = (activeTab?.kind === "sql" && queries[active]) || EMPTY_Q;

  function setQ(id: string, patch: Partial<QState>) {
    setQueries((prev) => ({ ...prev, [id]: { ...EMPTY_Q, ...prev[id], ...patch } }));
  }

  function logLine(kind: "OK" | "ERR", text: string) {
    const line = `[${new Date().toLocaleTimeString()}] ${kind}  ${text}`;
    setTextLog((prev) => [...prev.slice(-299), line]);
  }

  // ---- schema ---------------------------------------------------------

  async function loadSchema() {
    try {
      const nodes = await invoke<SchemaNode[]>("list_schema");
      setSchema(nodes);
      setSchemaReady(true);
      setSelectedSchema((prev) => {
        if (prev === "") return "";
        if (nodes.some((n) => n.name === prev)) return prev;
        const db = connection.config.database?.trim();
        if (db && nodes.some((n) => n.name === db)) return db;
        return nodes.length === 1 ? nodes[0].name : "";
      });
      catalog.invalidate();
      void loadRoutines();
    } catch (e) {
      setError(String(e));
      setSchemaReady(true);
      logError("list_schema failed");
    }
  }

  async function selectSchema(name: string) {
    setSelectedSchema(name);
    schemaRef.current = name;
    schedulePersist();
    if (!name || !isMysqlLike(engine)) return;
    try {
      const q = `\`${name.replace(/`/g, "``")}\``;
      await invoke("run_sql", { sql: `USE ${q}` });
      setStatus(`Using database ${name}`);
    } catch (e) {
      setError(String(e));
    }
  }

  /** Best-effort routine list (MySQL / MariaDB) for the tree and autocomplete. */
  async function loadRoutines() {
    if (!isMysqlLike(engine)) {
      setRoutines([]);
      return;
    }
    try {
      const res = await invoke<QueryResult>("run_sql", { sql: ROUTINES_SQL });
      setRoutines(routinesFromResult(res));
    } catch {
      setRoutines([]);
    }
  }

  useEffect(() => {
    setSchemaReady(false);
    void loadSchema();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- editor ---------------------------------------------------------

  useEffect(() => {
    if (!editorHost.current || editorRef.current) return;
    const sqlSupport = sql({ dialect: dialectFor(engine), upperCaseKeywords: false });
    const completionExt = sqlCompletionExtension(sqlSupport.language, {
      engine,
      connectionId: connection.id,
      getSchema: () =>
        liveRef.current.selectedSchema ||
        (engine === "sqlite" ? "main" : (liveRef.current.schema[0]?.name ?? "")),
      getCatalog: (sch) => catalog.get(sch),
      loadCatalog: (sch) => catalog.load(sch),
      getTables: () =>
        liveRef.current.schema.flatMap((sn) =>
          sn.children.map((c) => ({
            schema: sn.name,
            name: c.name,
            ref: tableRef(sn.name, c.name, engine),
            kind: c.kind,
          })),
        ),
      getRoutines: () => liveRef.current.routines,
    });
    const view = new EditorView({
      doc: sqlRef.current[ownerRef.current ?? ""] ?? "",
      parent: editorHost.current,
      extensions: [
        basicSetup,
        highlightComp.of(sqlHighlightExt(isDomDark())),
        prefsComp.of(viewPrefsExt(loadPreferences())),
        sqlSupport,
        completionExt,
        runDiagnosticsExtension,
        liveCheckExtension({
          engine,
          enabled: () =>
            liveRef.current.liveCheck &&
            !(engine === "postgres" && liveRef.current.txActive) &&
            engine !== "mssql" &&
            connection.permissions.allowSelect,
          check: async (sqlText) => (await checkSql(sqlText, connection.id))?.message ?? null,
        }),
        keymap.of([
          {
            key: "Mod-Shift-Enter",
            run: () => {
              runScriptRef.current();
              return true;
            },
          },
          {
            key: "Mod-Enter",
            run: () => {
              runSqlRef.current();
              return true;
            },
          },
          ...defaultKeymap,
        ]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && ownerRef.current) {
            sqlRef.current[ownerRef.current] = u.state.doc.toString();
            schedulePersistRef.current();
          }
          if ((u.selectionSet || u.docChanged) && helpOpenRef.current) {
            syncHelpWord(u.view);
          }
        }),
      ],
    });
    editorRef.current = view;
    const unregister = registerEditor(view);
    const themeObs = new MutationObserver(() => {
      view.dispatch({
        effects: highlightComp.reconfigure(sqlHighlightExt(isDomDark())),
      });
    });
    themeObs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => {
      themeObs.disconnect();
      unregister();
      view.destroy();
      editorRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function syncHelpWord(view: EditorView) {
    const head = view.state.selection.main.head;
    const w = view.state.wordAt(head);
    setHelpWord(w ? view.state.sliceDoc(w.from, w.to) : "");
  }

  useEffect(() => {
    if (helpOpen && editorRef.current) syncHelpWord(editorRef.current);
  }, [helpOpen]);

  useEffect(() => {
    editorRef.current?.dispatch({
      effects: prefsComp.reconfigure(viewPrefsExt(prefs)),
    });
  }, [prefs, prefsComp]);

  // Warm the catalog for the active schema; first reference to others loads lazily.
  useEffect(() => {
    if (!schemaReady) return;
    const sch = selectedSchema || (engine === "sqlite" ? "main" : (schema[0]?.name ?? ""));
    if (sch) void catalog.load(sch).catch(() => {});
  }, [schema, selectedSchema, schemaReady, engine, catalog]);

  /** Show `id`'s SQL in the editor, stashing the previous tab's text. */
  function swapEditor(id: string) {
    const view = editorRef.current;
    if (!view || ownerRef.current === id) return;
    const prev = ownerRef.current;
    if (prev) sqlRef.current[prev] = view.state.doc.toString();
    ownerRef.current = id;
    view.dispatch({
      changes: {
        from: 0,
        to: view.state.doc.length,
        insert: sqlRef.current[id] ?? "",
      },
      selection: { anchor: 0 },
    });
  }

  function focusSql(id: string) {
    setActive(id);
    swapEditor(id);
  }

  /** Query tab that editor-oriented actions should target. */
  function targetSqlId(): string {
    if (activeTab?.kind === "sql") return activeTab.id;
    const o = ownerRef.current;
    if (o && tabs.some((t) => t.id === o)) return o;
    return tabs.find((t) => t.kind === "sql")?.id ?? "query-1";
  }

  /** Replace the target query tab's SQL. */
  function setEditorSql(text: string) {
    const id = targetSqlId();
    focusSql(id);
    sqlRef.current[id] = text;
    const view = editorRef.current;
    if (view) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
      });
    }
  }

  async function pickScriptsFolder() {
    const dir = await open({ directory: true, multiple: false });
    if (typeof dir === "string")
      savePreferences({ ...loadPreferences(), scriptsFolder: dir });
  }

  async function openScriptFile(path: string) {
    try {
      const text = await invoke<string>("read_text_file", { path });
      const id = newQueryTab(text);
      setTabs((prev) =>
        prev.map((t) =>
          t.id === id && t.kind === "sql"
            ? { ...t, filePath: path, label: baseName(path) }
            : t,
        ),
      );
      setGitOpen(false);
    } catch (e) {
      setError(String(e));
    }
  }

  function newQueryTab(initialSql = "") {
    const n = ++queryCounter.current;
    const id = `query-${n}`;
    sqlRef.current[id] = initialSql;
    setTabs((prev) => [
      ...prev,
      { kind: "sql", id, label: `Query ${n}`, filePath: null },
    ]);
    focusSql(id);
    return id;
  }

  // Persist SQL tabs: structural changes (create/close/rename/file-open/schema) land here;
  // typing calls schedule() from the editor listener.
  schedulePersistRef.current = schedulePersist;
  useEffect(() => {
    schedulePersist();
  }, [tabs, active, selectedSchema, schedulePersist]);

  // Connection health heartbeat
  useEffect(() => {
    let dead = false;
    const tick = async () => {
      try {
        await invoke("run_sql", {
          sql: "SELECT 1 AS ok",
          connectionId: connection.id,
        });
        if (!dead) setHealth("ok");
      } catch {
        if (!dead) setHealth("bad");
      }
    };
    setHealth("checking");
    void tick();
    const id = window.setInterval(() => void tick(), 30_000);
    return () => {
      dead = true;
      window.clearInterval(id);
    };
  }, [connection.id]);

  // ---- filtered tree / derived ----------------------------------------

  const filtered = useMemo(() => {
    const qs = filter.trim().toLowerCase();
    const scoped = selectedSchema
      ? schema.filter((s) => s.name === selectedSchema)
      : schema;
    return scoped
      .map((s) => ({
        ...s,
        children: s.children.filter((c) => {
          const full = tableRef(s.name, c.name, engine);
          if (hiddenTables.has(full)) return false;
          if (qs && !c.name.toLowerCase().includes(qs)) return false;
          return true;
        }),
      }))
      .filter((s) => s.children.length > 0);
  }, [schema, filter, selectedSchema, hiddenTables, engine]);

  const tableCount = useMemo(
    () => filtered.reduce((n, s) => n + s.children.length, 0),
    [filtered],
  );

  const tableKinds = useMemo(() => {
    const m: Record<string, string> = {};
    for (const s of schema) {
      for (const c of s.children) m[tableRef(s.name, c.name, engine)] = c.kind;
    }
    return m;
  }, [schema, engine]);

  // ---- active-tab effects ---------------------------------------------

  useEffect(() => {
    if (activeTab?.kind === "data") {
      void loadTable(
        activeTab.table,
        activeTab.offset,
        activeTab.filters,
        activeTab.sort,
      );
      void loadDetails(activeTab.table);
    } else if (activeTab?.kind === "structure") {
      setDataResult(null);
      void loadDetails(activeTab.table);
      void loadStructStats(activeTab.table);
    } else {
      setDetails(null);
      setStructStats(null);
    }
    if (activeTab?.kind === "sql") swapEditor(activeTab.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  useEffect(() => {
    setHiddenColumns([]);
    setDraftRow(null);
    setSelectedRowIndexes([]);
    setFindText("");
  }, [active]);

  useEffect(() => {
    setSelectedRowIndexes([]);
  }, [findText]);

  useEffect(() => {
    if (activeTab?.kind !== "data") return;
    const defaultCol = details?.columns[0]?.name ?? "";
    if (activeTab.filters.length > 0) {
      setDraftFilters(
        activeTab.filters.map((f) => ({
          column: f.column,
          op: f.op,
          value: f.value ?? "",
          join: f.join,
        })),
      );
    } else {
      setDraftFilters([{ column: defaultCol, op: "eq", value: "" }]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  useEffect(() => {
    if (!details?.columns.length) return;
    const first = details.columns[0].name;
    setDraftFilters((prev) =>
      prev.map((f) => (f.column ? f : { ...f, column: first })),
    );
  }, [details]);

  const activeTableName =
    activeTab?.kind === "data" || activeTab?.kind === "structure"
      ? activeTab.table
      : null;

  useEffect(() => {
    if (activeTableName) setSelectedTable(activeTableName);
  }, [activeTableName]);

  useEffect(() => {
    if (selectedTable && !columnsCache[selectedTable]) {
      void invoke<TableDetails>("describe_table", { table: selectedTable })
        .then((d) =>
          setColumnsCache((prev) => ({
            ...prev,
            [selectedTable]: columnsFromDetails(d),
          })),
        )
        .catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTable]);

  useEffect(() => {
    runSqlRef.current = () => {
      void runSql();
    };
    runScriptRef.current = () => {
      void runScript();
    };
  });

  // ---- navigation helpers ---------------------------------------------

  async function back() {
    await invoke("close_connection");
    onBack();
  }

  function openData(table: string, filters: TableFilter[] = []) {
    const id = `data:${table}`;
    setSelectedTable(table);
    const exists = tabs.some((t) => t.id === id);
    setTabs((prev) =>
      prev.some((t) => t.id === id)
        ? filters.length
          ? prev.map((t) =>
              t.id === id && t.kind === "data"
                ? { ...t, filters, offset: 0 }
                : t,
            )
          : prev
        : [
            ...prev,
            {
              kind: "data",
              id,
              table,
              offset: 0,
              filters,
              sort: null,
            },
          ],
    );
    setActive(id);
    // Already on this tab: the [active] effects won't re-run, so refresh by hand.
    if (exists && active === id && filters.length) {
      setDraftFilters(
        filters.map((f) => ({ ...f, value: f.value ?? "" })),
      );
      void loadTable(table, 0, filters, null);
    }
  }

  function openVisualizeTab() {
    setWorkspaceMode("objects");
    const id = "visualize-1";
    setTabs((prev) =>
      prev.some((t) => t.id === id)
        ? prev
        : [...prev, { kind: "visualize", id }],
    );
    setActive(id);
  }

  function openVisualizeWithSql(sql: string) {
    setWorkspaceMode("objects");
    const id = `visualize-sql-${Date.now()}`;
    setTabs((prev) => [...prev, { kind: "visualize", id, sql }]);
    setActive(id);
  }

  /** The active query tab's current statement (or last script statement), as in Export. */
  function visualizeActiveResult() {
    if (activeTab?.kind === "data") {
      openVisualizeWithSql(tableExportSql(activeTab.table, activeTab.filters, activeTab.sort, null, null));
      return;
    }
    const id = targetSqlId();
    const qs = queries[id];
    let sql = qs?.script ? (qs.script[qs.scriptIdx]?.sql ?? "") : "";
    if (!sql.trim() && activeTab?.kind === "sql") sql = editorStatement();
    if (!sql.trim()) {
      setError("No query to visualize — run a query first");
      return;
    }
    openVisualizeWithSql(sql.trim().replace(/;\s*$/, ""));
  }

  function openStructure(table: string) {
    const id = `struct:${table}`;
    setSelectedTable(table);
    setTabs((prev) =>
      prev.some((t) => t.id === id)
        ? prev
        : [
            ...prev,
            {
              kind: "structure",
              id,
              table,
              section: "columns",
            },
          ],
    );
    setActive(id);
  }

  function quoteIdent(name: string) {
    const qc = engine === "mysql" || engine === "mariadb" ? "`" : '"';
    return name
      .split(".")
      .map((p) => `${qc}${p}${qc}`)
      .join(".");
  }

  function filterPredicate(f: TableFilter): string {
    const col = quoteIdent(f.column);
    switch (f.op) {
      case "is_null":
        return `${col} IS NULL`;
      case "is_not_null":
        return `${col} IS NOT NULL`;
      case "eq":
        return `${col} = ${sqlLiteral(f.value ?? "")}`;
      case "ne":
        return `${col} <> ${sqlLiteral(f.value ?? "")}`;
      case "gt":
        return `${col} > ${sqlLiteral(f.value ?? "")}`;
      case "gte":
        return `${col} >= ${sqlLiteral(f.value ?? "")}`;
      case "lt":
        return `${col} < ${sqlLiteral(f.value ?? "")}`;
      case "lte":
        return `${col} <= ${sqlLiteral(f.value ?? "")}`;
      case "like":
        return `${col} LIKE ${sqlLiteral(f.value ?? "")}`;
      default:
        return `${col} = ${sqlLiteral(f.value ?? "")}`;
    }
  }

  function buildWhere(filters: TableFilter[]): string {
    if (filters.length === 0) return "";
    let where = filterPredicate(filters[0]);
    for (let i = 1; i < filters.length; i++) {
      const join = (filters[i].join ?? "and").toUpperCase();
      where += ` ${join} ${filterPredicate(filters[i])}`;
    }
    return ` WHERE ${where}`;
  }

  function limitClause(n: number): string {
    return engine === "mssql"
      ? `OFFSET 0 ROWS FETCH NEXT ${n} ROWS ONLY`
      : `LIMIT ${n}`;
  }

  async function loadColumnValues(
    table: string,
    filters: TableFilter[],
    column: string,
    mode: "all" | "unique",
    limit: number,
  ): Promise<{ values: unknown[]; truncated: boolean }> {
    if (!connection.permissions.allowSelect) {
      throw new Error("SELECT is disabled for this connection");
    }
    const order =
      engine !== "mssql" ? "" : mode === "unique" ? " ORDER BY 1" : " ORDER BY (SELECT NULL)";
    const sql = `SELECT ${mode === "unique" ? "DISTINCT " : ""}${quoteIdent(column)} FROM ${quoteIdent(table)}${buildWhere(filters)}${order} ${limitClause(limit + 1)}`;
    const result = await invoke<QueryResult>("run_sql", { sql });
    return {
      values: result.rows.slice(0, limit).map((r) => r[0]),
      truncated: result.rows.length > limit,
    };
  }

  async function loadUnique(
    table: string,
    filters: TableFilter[],
    column: string,
  ): Promise<UniqueValue[]> {
    if (!connection.permissions.allowSelect) {
      throw new Error("SELECT is disabled for this connection");
    }
    const col = quoteIdent(column);
    const sql = `SELECT ${col} AS unique_value, COUNT(*) AS unique_count FROM ${quoteIdent(table)}${buildWhere(filters)} GROUP BY ${col} ORDER BY unique_count DESC, unique_value ${limitClause(1001)}`;
    const result = await invoke<QueryResult>("run_sql", { sql });
    return result.rows.map((row) => ({
      value: row[0],
      count: Number(row[1]),
    }));
  }

  function buildViewSql(
    table: string,
    filters: TableFilter[],
    sort: TableSort | null,
    offset: number,
  ): string {
    const safe = quoteIdent(table);
    let out = `SELECT * FROM ${safe}`;
    out += buildWhere(filters);
    if (sort) {
      out += ` ORDER BY ${quoteIdent(sort.column)} ${sort.desc ? "DESC" : "ASC"}`;
    }
    out += ` LIMIT ${pageSize} OFFSET ${offset}`;
    return `${out};`;
  }

  function startAddRow() {
    const tab = tabs.find((t) => t.id === active);
    if (tab?.kind !== "data") return;
    if (!connection.permissions.allowInsert) {
      setError("INSERT is disabled for this connection");
      return;
    }
    const cols = details?.columns ?? [];
    const next: Record<string, string> = {};
    for (const c of cols) {
      next[c.name] = "";
    }
    setDraftRow(next);
    setError("");
    setStatus("New row — Enter/✓ to save, Esc/✕ to cancel");
  }

  async function commitAddRow() {
    const tab = tabs.find((t) => t.id === active);
    if (tab?.kind !== "data" || !draftRow) return;
    const cols = details?.columns ?? [];
    if (!cols.length) {
      setError("No column info for insert");
      return;
    }
    const insertCols: string[] = [];
    const insertVals: string[] = [];
    for (const c of cols) {
      const raw = draftRow[c.name] ?? "";
      const autoPk =
        c.isPk && /int|serial|identity/i.test(c.dataType) && raw.trim() === "";
      if (autoPk) continue;
      insertCols.push(quoteIdent(c.name));
      if (raw.trim() === "") {
        insertVals.push("NULL");
      } else {
        insertVals.push(`'${raw.replace(/'/g, "''")}'`);
      }
    }
    if (!insertCols.length) {
      setError("Nothing to insert");
      return;
    }
    const stmt = `INSERT INTO ${quoteIdent(tab.table)} (${insertCols.join(", ")}) VALUES (${insertVals.join(", ")})`;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await invoke("run_sql", { sql: stmt });
      setDraftRow(null);
      done("Row inserted");
      await loadTable(tab.table, tab.offset, tab.filters, tab.sort);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  function toggleColumnHidden(name: string) {
    setHiddenColumns((prev) =>
      prev.includes(name) ? prev.filter((c) => c !== name) : [...prev, name],
    );
  }

  async function fetchDetails(table: string): Promise<TableDetails> {
    const d = await invoke<TableDetails>("describe_table", { table });
    setColumnsCache((prev) => ({ ...prev, [table]: columnsFromDetails(d) }));
    return d;
  }

  async function loadDetails(table: string) {
    try {
      setDetails(await fetchDetails(table));
    } catch (e) {
      setError(String(e));
    }
  }

  async function loadStructStats(table: string) {
    const gen = ++structStatsGen.current;
    setStructStats({ table, loading: true, stats: null });
    const sql = tableStatsSql(engine, table);
    if (!sql) {
      if (structStatsGen.current === gen) {
        setStructStats({ table, loading: false, stats: null });
      }
      return;
    }
    try {
      const res = await invoke<QueryResult>("run_sql", { sql });
      if (structStatsGen.current !== gen) return;
      setStructStats({
        table,
        loading: false,
        stats: parseTableStats(engine, res),
      });
    } catch {
      if (structStatsGen.current === gen) {
        setStructStats({ table, loading: false, stats: null });
      }
    }
  }

  async function loadMore() {
    const tab = tabs.find((t) => t.id === active);
    if (tab?.kind !== "data" || !dataResult || busy || loadingMore || dataExhausted) return;
    const cap = loadPreferences().resultRowCap;
    if (dataResult.rows.length >= cap) return;
    setLoadingMore(true);
    try {
      const res = await invoke<QueryResult>("preview_table", {
        table: tab.table,
        limit: pageSize,
        offset: tab.offset + dataResult.rows.length,
        filters: tab.filters,
        sort: tab.sort,
      });
      if (res.rows.length < pageSize || dataResult.rows.length + res.rows.length >= cap)
        setDataExhausted(true);
      setDataResult((prev) =>
        prev && prev.columns === dataResult.columns
          ? { ...prev, rows: prev.rows.concat(res.rows) }
          : prev,
      );
      setTabs((prev) =>
        prev.map((t) =>
          t.id === tab.id && t.kind === "data"
            ? { ...t, loaded: (t.loaded ?? 0) + res.rows.length }
            : t,
        ),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setLoadingMore(false);
    }
  }

  async function loadTable(
    table: string,
    offset: number,
    filters: TableFilter[],
    sort: TableSort | null,
    limit = pageSize,
  ) {
    setBusy(true);
    setError("");
    try {
      const res = await invoke<QueryResult>("preview_table", {
        table,
        limit,
        offset,
        filters,
        sort,
      });
      setDataResult(res);
      setDataExhausted(res.rows.length < limit);
      setTabs((prev) =>
        prev.map((t) =>
          t.kind === "data" && t.table === table
            ? { ...t, offset, filters, sort, loaded: 0 }
            : t,
        ),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  function changePageSize(n: number) {
    setPageSize(n);
    const tab = tabs.find((t) => t.id === active);
    if (tab?.kind === "data") {
      void loadTable(tab.table, 0, tab.filters, tab.sort, n);
    }
  }

  function updateActiveData(patch: Partial<DataTab>, reload = true) {
    const tab = tabs.find((t) => t.id === active);
    if (tab?.kind !== "data") return;
    const next = { ...tab, ...patch, offset: patch.offset ?? 0 };
    setTabs((prev) => prev.map((t) => (t.id === active ? next : t)));
    if (reload) {
      void loadTable(next.table, next.offset, next.filters, next.sort);
    }
  }

  function applyFilters() {
    const tab = tabs.find((t) => t.id === active);
    if (tab?.kind !== "data") return;
    const cleaned: TableFilter[] = [];
    for (const f of draftFilters) {
      if (!f.column) continue;
      const needsValue = f.op !== "is_null" && f.op !== "is_not_null";
      if (needsValue && !f.value?.trim()) continue;
      cleaned.push({
        column: f.column,
        op: f.op,
        value: needsValue ? f.value : null,
        join: cleaned.length === 0 ? undefined : (f.join ?? "and"),
      });
    }
    updateActiveData({ filters: cleaned, offset: 0 });
  }

  function addFilterRow() {
    const col = details?.columns[0]?.name ?? draftFilters[0]?.column ?? "";
    setDraftFilters((prev) => [
      ...prev,
      { column: col, op: "eq", value: "", join: "and" },
    ]);
  }

  /** Column menu "Filter by this column": point the first empty draft row at it and focus its value box. */
  function focusFilterColumn(column: string) {
    let idx = draftFilters.findIndex((f) => !f.value?.trim());
    if (idx < 0) {
      idx = draftFilters.length;
      setDraftFilters((prev) => [...prev, { column, op: "eq", value: "", join: "and" }]);
    } else {
      patchFilterRow(idx, { column, op: "eq" });
    }
    setTimeout(() => {
      document
        .querySelector<HTMLInputElement>(`[data-testid="filter-value-${idx}"]`)
        ?.focus();
    }, 0);
  }

  function removeFilterRow(index: number) {
    setDraftFilters((prev) => {
      if (prev.length <= 1) {
        return [
          { column: details?.columns[0]?.name ?? "", op: "eq", value: "" },
        ];
      }
      return prev.filter((_, i) => i !== index);
    });
  }

  function patchFilterRow(index: number, patch: Partial<TableFilter>) {
    setDraftFilters((prev) =>
      prev.map((f, i) => (i === index ? { ...f, ...patch } : f)),
    );
  }

  function toggleSort(column: string) {
    const tab = tabs.find((t) => t.id === active);
    if (tab?.kind !== "data") return;
    let sort: TableSort | null;
    if (tab.sort?.column !== column) sort = { column, desc: false };
    else if (!tab.sort.desc) sort = { column, desc: true };
    else sort = null;
    updateActiveData({ sort, offset: 0 });
  }

  function pkWhere(
    pkNames: string[],
    resultColumns: string[],
    row: unknown[],
  ): string | null {
    const parts: string[] = [];
    for (const name of pkNames) {
      const idx = resultColumns.findIndex(
        (c) => c.toLowerCase() === name.toLowerCase(),
      );
      if (idx < 0) return null;
      parts.push(`${quoteIdent(name)} = ${sqlLiteral(row[idx])}`);
    }
    return parts.join(" AND ");
  }

  async function updateCellValue(
    rowIndex: number,
    column: string,
    nextValue: string | null,
  ) {
    if (!connection.permissions.allowUpdate) {
      setError("UPDATE is disabled for this connection");
      return;
    }
    const tab = tabs.find((t) => t.id === active);
    let table: string;
    let cols: ColumnInfo[];
    let res: QueryResult | null;
    if (tab?.kind === "data") {
      if (!details?.columns.length) {
        setError("Table metadata is not loaded yet.");
        return;
      }
      table = tab.table;
      cols = details.columns;
      res = dataResult;
    } else if (tab?.kind === "sql" && queries[tab.id]?.editMeta) {
      const meta = queries[tab.id].editMeta!;
      table = meta.table;
      cols = meta.columns;
      res = queries[tab.id].result;
    } else {
      return;
    }
    const row = res?.rows[rowIndex];
    if (!res || !row) {
      setError("Could not locate the row to update.");
      return;
    }
    const pkColumns = cols.filter((c) => c.isPk).map((c) => c.name);
    if (!pkColumns.length) {
      setError("This table has no primary key; direct cell editing is disabled.");
      return;
    }
    const where = pkWhere(pkColumns, res.columns, row);
    if (!where) {
      setError("Primary key columns are not in this result.");
      return;
    }
    const stmt = `UPDATE ${quoteIdent(table)} SET ${quoteIdent(column)} = ${sqlLiteral(nextValue)} WHERE ${where}`;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await invoke("run_sql", { sql: stmt });
      if (tab.kind === "data") {
        done("Cell updated");
        await loadTable(tab.table, tab.offset, tab.filters, tab.sort);
        await loadDetails(tab.table);
      } else {
        const meta = queries[tab.id].editMeta;
        await execute(tab.id, queries[tab.id].lastSql, meta);
        done("Cell updated");
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  // ---- E6: batched cell edits ----------------------------------------------

  /** Table, columns and result the current grid edits apply to (null if not editable). */
  function editContext() {
    const tab = tabs.find((t) => t.id === active);
    if (tab?.kind === "data") {
      if (!details?.columns.length || !dataResult) return null;
      return { tab, table: tab.table, cols: details.columns, res: dataResult };
    }
    if (tab?.kind === "sql") {
      const meta = queries[tab.id]?.editMeta;
      const res = queries[tab.id]?.result;
      if (!meta || !res) return null;
      return { tab, table: meta.table, cols: meta.columns, res };
    }
    return null;
  }

  /** Grid edit handler: queue the edit in batch mode, else UPDATE immediately. */
  function handleCellEdit(rowIndex: number, column: string, value: string | null) {
    if (!batchMode) {
      void updateCellValue(rowIndex, column, value);
      return;
    }
    const ctx = editContext();
    if (!ctx) return;
    if (!connection.permissions.allowUpdate) {
      setError("UPDATE is disabled for this connection");
      return;
    }
    const orig = ctx.res.rows[rowIndex]?.[ctx.res.columns.indexOf(column)];
    const same =
      value === null ? orig == null : (orig == null ? "" : String(orig)) === value;
    const key = `${rowIndex}\u0000${column}`;
    setPending((prev) => {
      const base = prev && prev.result === ctx.res ? prev.edits : {};
      const { [key]: _old, ...others } = base;
      return {
        result: ctx.res,
        edits: same ? others : { ...others, [key]: { row: rowIndex, column, value } },
      };
    });
  }

  async function applyPending() {
    const ctx = editContext();
    const edits = pending && ctx && pending.result === ctx.res ? pending.edits : null;
    if (!ctx || !edits) return;
    if (!connection.permissions.allowUpdate) {
      setError("UPDATE is disabled for this connection");
      return;
    }
    const pkColumns = ctx.cols.filter((c) => c.isPk).map((c) => c.name);
    if (!pkColumns.length) {
      setError("This table has no primary key; direct cell editing is disabled.");
      return;
    }
    const byRow = new Map<number, { column: string; value: string | null }[]>();
    for (const e of Object.values(edits)) {
      byRow.set(e.row, [...(byRow.get(e.row) ?? []), e]);
    }
    const stmts: string[] = [];
    for (const [row, changes] of byRow) {
      const r = ctx.res.rows[row];
      const where = r ? pkWhere(pkColumns, ctx.res.columns, r) : null;
      if (!where) {
        setError("Primary key columns are not in this result.");
        return;
      }
      const sets = changes
        .map((c) => `${quoteIdent(c.column)} = ${sqlLiteral(c.value)}`)
        .join(", ");
      stmts.push(`UPDATE ${quoteIdent(ctx.table)} SET ${sets} WHERE ${where}`);
    }
    const count = Object.keys(edits).length;
    const wrap = !txActive; // inside the user's own transaction: leave COMMIT to them
    let started = false;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      if (wrap) {
        await invoke("run_sql", { sql: engine === "mssql" ? "BEGIN TRAN" : "BEGIN" });
        started = true;
      }
      setApplyProg({ done: 0, total: stmts.length });
      for (const [i, sql] of stmts.entries()) {
        await invoke("run_sql", { sql });
        setApplyProg({ done: i + 1, total: stmts.length });
      }
      if (wrap) {
        await invoke("run_sql", { sql: "COMMIT" });
        started = false;
      }
      setPending(null);
      if (ctx.tab.kind === "data") {
        await loadTable(ctx.tab.table, ctx.tab.offset, ctx.tab.filters, ctx.tab.sort);
        await loadDetails(ctx.tab.table);
      } else {
        const qs = queries[ctx.tab.id];
        await execute(ctx.tab.id, qs.lastSql, qs.editMeta);
      }
      const msg = `Applied ${count} change(s) in ${stmts.length} UPDATE(s)${wrap ? " (committed)" : " (in your open transaction)"}`;
      done(msg);
      logLine("OK", msg);
    } catch (e) {
      if (started) {
        try {
          await invoke("run_sql", { sql: "ROLLBACK" });
        } catch {
          // session gone; nothing to roll back
        }
      }
      setError(`${String(e)}${started ? " — rolled back; edits kept" : ""}`);
      logLine("ERR", `Batch apply failed: ${String(e)}`);
    } finally {
      setApplyProg(null);
      setBusy(false);
    }
  }

  async function deleteRow(rowIndex: number) {
    await deleteSelectedRows([rowIndex]);
  }

  async function deleteSelectedRows(rowIndexes: number[]) {
    if (!rowIndexes.length) return;
    const tab = tabs.find((t) => t.id === active);
    if (tab?.kind !== "data") return;
    if (!details?.columns.length) {
      setError("Table metadata is not loaded yet.");
      return;
    }
    if (!connection.permissions.allowDelete) {
      setError("DELETE is disabled for this connection");
      return;
    }
    const ordered = [...new Set(rowIndexes)].sort((a, b) => a - b);
    if (
      loadPreferences().confirmDestructive &&
      !(await askNative(
        `Delete ${ordered.length} row(s) from ${tab.table}?`,
        "Confirm delete",
      ))
    ) {
      return;
    }
    setBusy(true);
    setError("");
    setStatus("");
    try {
      for (const index of ordered) {
        const row = dataResult?.rows[index];
        if (!row || !dataResult) continue;
        const pkColumns = details.columns.filter((c) => c.isPk).map((c) => c.name);
        if (!pkColumns.length) {
          throw new Error("This table has no primary key; row deletion is disabled.");
        }
        const where = pkWhere(pkColumns, dataResult.columns, row);
        if (!where) throw new Error("Primary key columns are not in this result.");
        await invoke("run_sql", {
          sql: `DELETE FROM ${quoteIdent(tab.table)} WHERE ${where}`,
        });
      }
      setSelectedRowIndexes([]);
      await loadTable(tab.table, tab.offset, tab.filters, tab.sort);
      await loadDetails(tab.table);
      done(
        ordered.length === 1 ? "Row deleted" : `Deleted ${ordered.length} row(s)`,
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  // ---- run / explain ----------------------------------------------------

  /** If `stmt` is a simple single-table SELECT whose PK is in the result, return edit metadata. */
  async function detectEditMeta(
    stmt: string,
    res: QueryResult,
  ): Promise<QState["editMeta"]> {
    if (!connection.permissions.allowUpdate || !res.columns.length) return null;
    const text = stmt
      .replace(/--.*$/gm, "")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .trim();
    if (!/^select\b/i.test(text)) return null;
    if (/\b(join|union|intersect|except|group\s+by|having|distinct)\b/i.test(text))
      return null;
    if ((text.match(/\bfrom\b/gi) ?? []).length !== 1) return null;
    const ident = '(?:[\\w$]+|"[^"]+"|`[^`]+`|\\[[^\\]]+\\])';
    const m = text.match(
      new RegExp(`\\bfrom\\s+(${ident}(?:\\.${ident})*)(\\s*,)?`, "i"),
    );
    if (!m || m[2]) return null;
    const raw = m[1]
      .split(/\.(?=(?:[^"`\]]|"[^"]*"|`[^`]*`|\[[^\]]*\])*$)/)
      .map((p) => p.replace(/^["`[]|["`\]]$/g, ""))
      .join(".")
      .toLowerCase();
    let full: string | null = null;
    for (const s of schema) {
      for (const c of s.children) {
        if (c.kind === "view") continue;
        const f = tableRef(s.name, c.name, engine);
        if (f.toLowerCase() === raw) {
          full = f;
          break;
        }
        if (!full && c.name.toLowerCase() === raw) full = f;
      }
      if (full && full.toLowerCase() === raw) break;
    }
    if (!full) return null;
    try {
      const d = await fetchDetails(full);
      const pks = d.columns.filter((c) => c.isPk);
      if (!pks.length) return null;
      const have = res.columns.map((c) => c.toLowerCase());
      if (!pks.every((c) => have.includes(c.name.toLowerCase()))) return null;
      return { table: full, columns: d.columns };
    } catch {
      return null;
    }
  }

  /** Ask before risky SQL when prefs or connection safeMode require it. */
  async function confirmDestructive(stmts: string[]): Promise<boolean> {
    const safe = !!connection.config.safeMode;
    if (!safe && !loadPreferences().confirmDestructive) return true;
    const bad = stmts.filter(safe ? isSafeModeConfirmSql : isDestructiveSql);
    if (!bad.length) return true;
    return askNative(
      `${bad.length === 1 ? "This statement is" : `${bad.length} statements are`} ${safe ? "write/destructive (safe mode)" : "destructive"}:\n\n${bad[0].slice(0, 240)}${bad.length > 1 ? "\n…" : ""}\n\nRun it?`,
      safe ? "Safe mode confirmation" : "Confirm destructive SQL",
    );
  }

  /** null = user cancelled (or refused). Unchanged when no params or the pref is off. */
  async function resolveParams(
    stmts: string[],
    confirmLabel: string,
  ): Promise<string[] | null> {
    if (!loadPreferences().queryParams) return stmts;
    const names = paramNames(stmts, engine);
    if (!names.length) return stmts;
    const saved = loadParamValues(connection.id);
    const initial: Record<string, ParamValue> = {};
    for (const n of names) {
      initial[n] = saved[n] ?? { type: "auto", value: "", isNull: false };
    }
    const values = await new Promise<Record<string, ParamValue> | null>(
      (resolve) =>
        setParamsReq({
          request: { names, initial, engine, stmts, confirmLabel },
          resolve,
        }),
    );
    setParamsReq(null);
    if (!values) {
      setStatus("Cancelled");
      return null;
    }
    try {
      saveParamValues(connection.id, { ...saved, ...values });
      const out = stmts.map((st) => substituteParams(st, values, engine));
      const usedRaw = names.some((n) => values[n]?.type === "raw" && !values[n].isNull);
      if (usedRaw && out.some((st) => splitStatements(st).filter((x) => /\S/.test(x)).length > 1)) {
        throw new Error("Raw parameter value produced several statements");
      }
      return out;
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      setError(m);
      notify.error(m);
      return null;
    }
  }

  async function askNative(message: string, title = "Confirm"): Promise<boolean> {
    try {
      return await confirmNative(message, { title, kind: "warning" });
    } catch {
      return window.confirm(message);
    }
  }

  const isCancelled = (token: number) => token <= cancelledUpTo.current;

  /** Ignore late client results and ask the backend to cancel the server-side statement. */
  function stopRun() {
    if (!busyAction) return;
    cancelledUpTo.current = runSeq.current;
    setBusy(false);
    setBusyAction(null);
    setError("");
    setStatus("Stopping…");
    void invoke<string>("cancel_query", {})
      .then((msg) => {
        setStatus(
          msg
            ? `Stopped — ${msg}`
            : "Stopped — late result ignored",
        );
      })
      .catch(() => {
        setStatus(
          "Stopped — late result ignored (server cancel unavailable)",
        );
      });
  }

  /** Doc range of `stmt` in the editor (selection / statement at cursor), or null if it is not what the editor holds. */
  function editorRangeFor(id: string, stmt: string): StatementRange | null {
    const view = editorRef.current;
    if (!view || ownerRef.current !== id) return null;
    const sel = view.state.selection.main;
    const r = statementAt(view.state.doc.toString(), sel.from, sel.to, sel.head, engine);
    return r.text === stmt.trim().replace(/;+\s*$/, "") ? r : null;
  }

  function showRunError(msg: string, r: StatementRange | null) {
    const view = editorRef.current;
    if (!view || !r || view.state.sliceDoc(r.from, r.to) !== r.text) return;
    view.dispatch({
      effects: setRunDiagnostics.of([messageToDiagnostic(engine, msg, r)]),
    });
  }

  async function execute(
    id: string,
    stmt: string,
    knownMeta?: QState["editMeta"],
  ): Promise<boolean> {
    const token = ++runSeq.current;
    setBusy(true);
    setBusyAction("run");
    setError("");
    setStatus("");
    const t0 = performance.now();
    const runRange = editorRangeFor(id, stmt);
    try {
      const sp = loadPreferences();
      let res: QueryResult;
      let streamInfo: QState["stream"] = null;
      if (sp.streamResults && isSqlEngine(engine) && isReadSql(stmt)) {
        const rows: unknown[][] = [];
        let columns: string[] = [];
        const view = (): QueryResult => ({ columns, rows, rowsAffected: null });
        const h = runSqlStream({
          sql: stmt,
          connectionId: connection.id,
          maxRows: sp.resultRowCap,
          onColumns: (c) => {
            columns = c;
          },
          onRows: (batch, total) => {
            if (isCancelled(token)) return;
            for (const r of batch) rows.push(r);
            setQ(id, {
              result: view(),
              explainResult: null,
              script: null,
              scriptIdx: 0,
              lastSql: stmt,
              editMeta: knownMeta ?? null,
              stream: { fetched: total, done: false, truncated: false, cancelled: false, error: null },
            });
          },
        });
        const sum = await h.done;
        streamInfo = {
          fetched: sum.rows,
          done: true,
          truncated: sum.truncated,
          cancelled: sum.cancelled,
          error: sum.error,
        };
        res = { columns, rows, rowsAffected: sum.rowsAffected };
        if (isCancelled(token)) {
          setQ(id, { result: res, stream: { ...streamInfo, cancelled: true } });
          return false;
        }
      } else {
        res = await invoke<QueryResult>("run_sql", { sql: stmt });
      }
      if (isCancelled(token)) return false;
      editorRef.current?.dispatch({ effects: setRunDiagnostics.of([]) });
      const ms = Math.round(performance.now() - t0);
      setQ(id, {
        stream: streamInfo,
        result: res,
        explainResult: null,
        script: null,
        scriptIdx: 0,
        lastSql: stmt,
        durationMs: ms,
        editMeta: knownMeta ?? null,
      });
      setHistory(
        pushHistory(connection.id, {
          sql: stmt,
          ok: true,
          durationMs: ms,
          message:
            res.rowsAffected != null
              ? `${res.rowsAffected} affected`
              : `${res.rows.length} rows${streamInfo?.truncated ? " (limit)" : ""}`,
        }),
      );
      logLine(
        "OK",
        `${res.rowsAffected != null ? `${res.rowsAffected} affected` : `${res.rows.length} rows`} · ${ms}ms — ${oneLine(stmt)}`,
      );
      if (/^\s*(create|drop|alter|rename)\b/i.test(stmt)) void loadSchema();
      if (knownMeta === undefined) {
        void detectEditMeta(stmt, res).then((meta) => {
          if (meta) setQ(id, { editMeta: meta });
        });
      }
      return true;
    } catch (e) {
      if (isCancelled(token)) return false;
      const ms = Math.round(performance.now() - t0);
      setError(String(e));
      showRunError(String(e), runRange);
      logLine("ERR", `${String(e)} · ${ms}ms — ${oneLine(stmt)}`);
      setHistory(
        pushHistory(connection.id, {
          sql: stmt,
          ok: false,
          durationMs: ms,
          message: String(e).slice(0, 120),
        }),
      );
      return false;
    } finally {
      if (!isCancelled(token)) {
        setBusy(false);
        setBusyAction(null);
      }
    }
  }

  /** Statement to run from the editor: selection, else statement at cursor. */
  function editorStatement(): string {
    const view = editorRef.current;
    if (!view) return "";
    const sel = view.state.selection.main;
    return sqlToExecute(
      view.state.doc.toString(),
      view.state.sliceDoc(sel.from, sel.to),
      sel.head,
    );
  }

  async function runSql() {
    const id = ownerRef.current;
    if (!id) return;
    const stmt = editorStatement();
    if (!stmt.trim()) {
      setStatus("Nothing to run");
      return;
    }
    const sub = (await resolveParams([stmt], "Run"))?.[0];
    if (sub === undefined) return;
    if (!(await confirmDestructive([sub]))) return;
    await execute(id, sub);
  }

  /** Run every statement in the selection (or whole editor), continuing on errors. */
  async function runScript() {
    const id = ownerRef.current;
    const view = editorRef.current;
    if (!id || !view || busy) return;
    const sel = view.state.selection.main;
    const text = sel.empty
      ? view.state.doc.toString()
      : view.state.sliceDoc(sel.from, sel.to);
    const parts = splitStatements(text).filter((st) =>
      /\S/.test(
        st.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--.*$/gm, ""),
      ),
    );
    if (!parts.length) {
      setStatus("Nothing to run");
      return;
    }
    const stmts = await resolveParams(parts, "Run script");
    if (!stmts) return;
    // Doc ranges of each statement (only when no param substitution changed them).
    const baseFrom = sel.empty ? 0 : sel.from;
    const scriptRanges = statementRanges(text).filter((r) =>
      /\S/.test(r.text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--.*$/gm, "")),
    );
    const rangeOf = (i: number): StatementRange | null => {
      const r = scriptRanges[i];
      return r && scriptRanges.length === stmts.length && r.text === stmts[i].trim()
        ? { ...r, from: r.from + baseFrom, to: r.to + baseFrom }
        : null;
    };
    const scriptDiags: Diagnostic[] = [];
    if (!(await confirmDestructive(stmts))) return;
    const token = ++runSeq.current;
    setBusy(true);
    setBusyAction("script");
    setError("");
    setStatus("");
    const t0 = performance.now();
    const results: StatementResult[] = [];
    let schemaChanged = false;
    for (let i = 0; i < stmts.length; i++) {
      setStatus(`Running statement ${i + 1}/${stmts.length}…`);
      const st0 = performance.now();
      try {
        const res = await invoke<QueryResult>("run_sql", { sql: stmts[i] });
        if (isCancelled(token)) break;
        const ms = Math.round(performance.now() - st0);
        results.push({ sql: stmts[i], ok: true, result: res, durationMs: ms });
        setHistory(
          pushHistory(connection.id, {
            sql: stmts[i],
            ok: true,
            durationMs: ms,
            message:
              res.rowsAffected != null
                ? `${res.rowsAffected} affected`
                : `${res.rows.length} rows`,
          }),
        );
        if (/^\s*(create|drop|alter|rename)\b/i.test(stmts[i])) schemaChanged = true;
      } catch (e) {
        if (isCancelled(token)) break;
        const ms = Math.round(performance.now() - st0);
        results.push({
          sql: stmts[i],
          ok: false,
          error: String(e),
          durationMs: ms,
        });
        const rg = rangeOf(i);
        if (rg) scriptDiags.push(messageToDiagnostic(engine, String(e), rg));
        setHistory(
          pushHistory(connection.id, {
            sql: stmts[i],
            ok: false,
            durationMs: ms,
            message: String(e).slice(0, 120),
          }),
        );
      }
    }
    const stopped = isCancelled(token);
    if (!stopped) view.dispatch({ effects: setRunDiagnostics.of(scriptDiags) });
    if (results.length) {
      const firstBad = results.findIndex((r) => !r.ok);
      setQ(id, {
        result: null,
        explainResult: null,
        script: results,
        scriptIdx: firstBad >= 0 ? firstBad : 0,
        lastSql: text,
        durationMs: Math.round(performance.now() - t0),
        editMeta: null,
      });
    }
    if (!stopped) {
      const bad = results.filter((r) => !r.ok).length;
      const summary = `Script: ${results.length - bad} ok, ${bad} failed · ${Math.round(performance.now() - t0)}ms`;
      setStatus(summary);
      if (bad) notify.error(summary);
      else notify.success(summary);
      for (const r of results.filter((x) => !x.ok))
        logLine("ERR", `${r.error ?? ""} — ${oneLine(r.sql)}`);
      logLine(bad ? "ERR" : "OK", summary);
      setBusy(false);
      setBusyAction(null);
    }
    if (schemaChanged) void loadSchema();
  }

  /** Transaction toolbar: BEGIN / COMMIT / ROLLBACK on the shared live connection. */
  async function runTx(kind: "begin" | "commit" | "rollback") {
    if (busy) return;
    const stmt =
      kind === "begin"
        ? engine === "mssql"
          ? "BEGIN TRAN"
          : "BEGIN"
        : kind.toUpperCase();
    const ok = await execute(ownerRef.current ?? targetSqlId(), stmt);
    if (ok) {
      setTxActive(kind === "begin");
      done(
        kind === "begin"
          ? "Transaction started — Commit or Rollback when done"
          : kind === "commit"
            ? "Transaction committed"
            : "Transaction rolled back",
      );
    }
  }

  async function explainSql() {
    const id = ownerRef.current;
    if (!id) return;
    const raw = editorStatement();
    if (!raw.trim()) {
      setStatus("Nothing to explain");
      return;
    }
    const stmt = (await resolveParams([raw], "Explain"))?.[0];
    if (stmt === undefined) return;
    const qs = queries[id] ?? EMPTY_Q;
    const token = ++runSeq.current;
    setBusy(true);
    setBusyAction("explain");
    setError("");
    setStatus("");
    const t0 = performance.now();
    try {
      const useAnalyze = qs.analyzeExplain && pgCaps.explainAnalyze !== false && isReadSql(stmt);
      if (qs.analyzeExplain && !useAnalyze) {
        setStatus("Analyze only applies to SELECT / WITH / VALUES — using EXPLAIN");
      }
      let res: QueryResult;
      let missing: MissingIndex[] = [];
      if (engine === "mssql") {
        const xmls = await mssqlShowplan(stmt, useAnalyze, connection.id);
        res = showplanToResult(xmls);
        missing = parseShowplan(xmls).missing;
      } else {
        res = await invoke<QueryResult>("run_sql", {
          sql: buildExplainSql(engine, stmt, useAnalyze, pgCaps.explain === "text"),
        });
      }
      if (isCancelled(token)) return;
      setMssqlMissing(missing);
      const ms = Math.round(performance.now() - t0);
      setQ(id, {
        result: null,
        script: null,
        scriptIdx: 0,
        explainResult: res,
        prevExplainResult: qs.explainResult ?? qs.prevExplainResult,
        explainView: "table",
        lastSql: stmt,
        durationMs: ms,
        editMeta: null,
      });
      setHistory(
        pushHistory(connection.id, {
          sql: stmt,
          ok: true,
          durationMs: ms,
          message: `Explain${useAnalyze ? " Analyze" : ""} · ${res.rows.length} step(s)`,
        }),
      );
      setStatus(
        `Explain${useAnalyze ? " Analyze" : ""} · ${res.rows.length} step(s)`,
      );
      logLine(
        "OK",
        `Explain${useAnalyze ? " Analyze" : ""} · ${res.rows.length} step(s) · ${ms}ms — ${oneLine(stmt)}`,
      );
    } catch (e) {
      if (isCancelled(token)) return;
      setError(String(e));
      logLine("ERR", `Explain: ${String(e)} — ${oneLine(stmt)}`);
      setHistory(
        pushHistory(connection.id, {
          sql: stmt,
          ok: false,
          durationMs: Math.round(performance.now() - t0),
          message: `Explain: ${String(e).slice(0, 100)}`,
        }),
      );
    } finally {
      if (!isCancelled(token)) {
        setBusy(false);
        setBusyAction(null);
      }
    }
  }

  function formatEditor() {
    const id = targetSqlId();
    focusSql(id);
    const view = editorRef.current;
    if (!view) return;
    const sel = view.state.selection.main;
    try {
      if (!sel.empty) {
        view.dispatch({
          changes: {
            from: sel.from,
            to: sel.to,
            insert: formatSql(view.state.sliceDoc(sel.from, sel.to)),
          },
        });
      } else {
        view.dispatch({
          changes: {
            from: 0,
            to: view.state.doc.length,
            insert: formatSql(view.state.doc.toString()),
          },
        });
      }
    } catch (e) {
      setError(`Format failed: ${String(e)}`);
    }
  }

  // ---- files / export -------------------------------------------------

  async function openSqlFile() {
    const path = await open({
      multiple: false,
      filters: [{ name: "SQL", extensions: ["sql", "txt"] }],
    });
    if (typeof path !== "string") return;
    try {
      const text = await invoke<string>("read_text_file", { path });
      const id = targetSqlId();
      setEditorSql(text);
      setTabs((prev) =>
        prev.map((t) =>
          t.id === id && t.kind === "sql"
            ? { ...t, filePath: path, label: baseName(path) }
            : t,
        ),
      );
      setStatus(`Opened ${path}`);
      setError("");
    } catch (e) {
      setError(String(e));
    }
  }

  async function saveSqlFile(saveAs: boolean) {
    const id = targetSqlId();
    const tab = tabs.find((t) => t.id === id);
    if (tab?.kind !== "sql") return;
    focusSql(id);
    const view = editorRef.current;
    if (!view) return;
    let path = saveAs ? null : (tab.filePath ?? null);
    if (!path) {
      path = await save({
        defaultPath: tab.filePath ?? `${tab.label.replace(/\s+/g, "-")}.sql`,
        filters: [{ name: "SQL", extensions: ["sql"] }],
      });
    }
    if (!path) return;
    try {
      await invoke("write_text_file", {
        path,
        contents: view.state.doc.toString(),
      });
      const saved = path;
      setTabs((prev) =>
        prev.map((t) =>
          t.id === id && t.kind === "sql"
            ? { ...t, filePath: saved, label: baseName(saved) }
            : t,
        ),
      );
      done(`Saved ${saved}`);
      setError("");
    } catch (e) {
      setError(String(e));
    }
  }

  /** Result the export / copy helpers should use, plus names for file / INSERTs. */
  function currentResultInfo(): {
    res: QueryResult | null;
    name: string;
    table: string;
  } {
    if (activeTab?.kind === "data") {
      return {
        res: dataResult,
        name: shortTable(activeTab.table),
        table: activeTab.table,
      };
    }
    const qs = queries[targetSqlId()];
    const res =
      qs?.explainResult ??
      (qs?.script ? (qs.script[qs.scriptIdx]?.result ?? null) : qs?.result) ??
      null;
    return { res, name: "query", table: qs?.editMeta?.table ?? "table_name" };
  }

  async function copyQueryAs(fmt: ExportFormat) {
    const { res, table } = currentResultInfo();
    if (!res || !res.columns.length) {
      setError("No result to copy — run a query first");
      return;
    }
    if (fmt === "xlsx") {
      setError("Excel export writes a file — use Export → Excel");
      return;
    }
    try {
      await copyText(formatResult(fmt, res, table, engine, csvFromResult));
      setError("");
      done(`Copied result as ${fmt}`);
    } catch (e) {
      setError(String(e));
    }
  }

  async function openExport(
    table: string,
    filters: TableFilter[],
    sort: TableSort | null,
    opts: { initialFormat?: ExportFormatId; hidden?: string[]; whole?: boolean } = {},
  ) {
    let cols: string[] | undefined;
    let pkColumns: string[] | undefined;
    try {
      const d = await fetchDetails(table);
      cols = d.columns.map((c) => c.name);
      pkColumns = d.columns.filter((c) => c.isPk).map((c) => c.name);
    } catch {
      cols = undefined;
    }
    const parts = [`Table ${table}`];
    if (opts.whole) parts.push("all rows");
    else {
      if (filters.length) parts.push(`${filters.length} filter${filters.length > 1 ? "s" : ""}`);
      if (sort) parts.push(`sorted by ${sort.column}`);
    }
    const hidden = opts.hidden ?? [];
    setExportDlg({
      source: {
        kind: "table",
        table,
        defaultName: shortTable(table),
        description: parts.join(" · "),
        sql: tableExportSql(table, filters, sort, null, null),
        tableColumns: cols,
        selectedColumns: cols?.filter((c) => !hidden.includes(c)),
        pkColumns,
      },
      initialFormat: opts.initialFormat,
      filters,
      sort,
    });
  }

  function tableExportSql(
    table: string,
    filters: TableFilter[],
    sort: TableSort | null,
    columns: string[] | null,
    limit: number | null,
    page?: { offset: number; orderBy: string[] },
  ): string {
    const cols = columns?.length ? columns.map(quoteIdent).join(", ") : "*";
    let out = `SELECT ${cols} FROM ${quoteIdent(table)}${buildWhere(filters)}`;
    if (page && limit != null) {
      const order = [
        ...(sort ? [`${quoteIdent(sort.column)} ${sort.desc ? "DESC" : "ASC"}`] : []),
        ...page.orderBy.filter((c) => c !== sort?.column).map(quoteIdent),
      ];
      out += ` ORDER BY ${order.join(", ")}`;
      out +=
        engine === "mssql"
          ? ` OFFSET ${page.offset} ROWS FETCH NEXT ${limit} ROWS ONLY`
          : ` LIMIT ${limit} OFFSET ${page.offset}`;
      return out;
    }
    if (sort) out += ` ORDER BY ${quoteIdent(sort.column)} ${sort.desc ? "DESC" : "ASC"}`;
    else if (limit != null && engine === "mssql") out += " ORDER BY (SELECT NULL)";
    if (limit != null) out += ` ${limitClause(limit)}`;
    return out;
  }

  /** Open the export dialog for the active data tab, or the query tab's current statement. */
  async function openExportForActive(initialFormat?: ExportFormatId) {
    if (activeTab?.kind === "data") {
      void openExport(activeTab.table, activeTab.filters, activeTab.sort, {
        initialFormat,
        hidden: hiddenColumns,
      });
      return;
    }
    const id = targetSqlId();
    const qs = queries[id];
    let sql = qs?.script ? (qs.script[qs.scriptIdx]?.sql ?? "") : "";
    if (!sql.trim()) {
      sql = activeTab?.kind === "sql" ? editorStatement() : "";
    }
    if (!sql.trim()) {
      const text = sqlRef.current[id] ?? "";
      const stmts = splitStatements(text).filter((x) => /\S/.test(x));
      sql = stmts[stmts.length - 1] ?? "";
    }
    if (!sql.trim()) {
      setError("No query to export — run a query first");
      return;
    }
    const sub = (await resolveParams([sql.trim()], "Export…"))?.[0];
    if (sub === undefined) return;
    sql = sub;
    setExportDlg({
      source: {
        kind: "query",
        defaultName: "query",
        description: "Query result",
        sql: sql.trim().replace(/;\s*$/, ""),
      },
      initialFormat,
      filters: [],
      sort: null,
    });
  }

  async function exportRunSql(sql: string): Promise<QueryResult> {
    if (!connection.permissions.allowSelect) {
      throw new Error("SELECT is disabled for this connection");
    }
    return invoke<QueryResult>("run_sql", { sql });
  }

  function copyViewToSql() {
    const tab = tabs.find((t) => t.id === active);
    if (tab?.kind !== "data") return;
    const stmt = buildViewSql(tab.table, tab.filters, tab.sort, tab.offset);
    setError("");
    setEditorSql(stmt);
    setStatus("Opened current table view in SQL editor");
  }

  // ---- tabs -------------------------------------------------------------

  function cleanupSqlTab(id: string) {
    delete sqlRef.current[id];
    if (ownerRef.current === id) ownerRef.current = null;
    setQueries((prev) => {
      const { [id]: _drop, ...rest } = prev;
      return rest;
    });
  }

  function removeTabs(ids: string[], focusId?: string) {
    if (!ids.length) return;
    const doomed = new Set(ids);
    const sqlTabs = tabs.filter((t) => t.kind === "sql");
    const remainingSql = sqlTabs.filter((t) => !doomed.has(t.id));
    if (remainingSql.length === 0 && sqlTabs[0]) {
      doomed.delete(sqlTabs[0].id);
      if (doomed.size === 0) {
        setStatus("Keep at least one query tab open");
        return;
      }
    }
    const activeIdx = tabs.findIndex((t) => t.id === active);
    const next = tabs.filter((t) => !doomed.has(t.id));
    for (const t of tabs) {
      if (doomed.has(t.id) && t.kind === "sql") cleanupSqlTab(t.id);
    }
    setTabs(next);
    if (focusId && next.some((t) => t.id === focusId)) {
      setActive(focusId);
    } else if (doomed.has(active)) {
      const neighbour = next[Math.min(activeIdx, next.length - 1)] ?? next[0];
      if (neighbour) setActive(neighbour.id);
    }
  }

  function closeTab(id: string) {
    removeTabs([id]);
  }

  function closeOtherTabs(keepId: string) {
    removeTabs(
      tabs.filter((t) => t.id !== keepId).map((t) => t.id),
      keepId,
    );
  }

  function closeAllTabs() {
    const firstSql = tabs.find((t) => t.kind === "sql");
    removeTabs(
      tabs.filter((t) => t.id !== firstSql?.id).map((t) => t.id),
      firstSql?.id,
    );
  }

  function closeTabsForTables(tables: string[]) {
    const doomed = new Set(
      tabs
        .filter(
          (t) =>
            (t.kind === "data" ||
              t.kind === "structure" ||
              (t.kind === "tableEdit" && t.mode === "alter")) &&
            tables.includes(t.table),
        )
        .map((t) => t.id),
    );
    if (!doomed.size) return;
    const remaining = tabs.filter((t) => !doomed.has(t.id));
    setTabs(remaining);
    if (doomed.has(active)) {
      const firstSql = remaining.find((t) => t.kind === "sql");
      if (firstSql) focusSql(firstSql.id);
    }
  }

  function setStructSection(section: StructSection) {
    setTabs((prev) =>
      prev.map((t) =>
        t.id === active && t.kind === "structure" ? { ...t, section } : t,
      ),
    );
  }

  // ---- history / snippets ----------------------------------------------

  function insertAtCursor(text: string) {
    focusSql(targetSqlId());
    const view = editorRef.current;
    if (!view) return;
    view.dispatch(view.state.replaceSelection(text));
    view.focus();
  }

  function insertSnippet(body: string) {
    const table = selectedTable ?? activeTableName ?? "table_name";
    insertAtCursor(body.replace(/\$\{table\}/g, table));
  }

  function currentDraftSql() {
    return editorRef.current?.state.doc.toString() ?? "";
  }

  // ---- schema tree actions ---------------------------------------------

  function ddlGuard(action: string): boolean {
    if (!connection.permissions.allowDdl) {
      setError(`${action} is disabled for this connection (DDL not allowed)`);
      return false;
    }
    return true;
  }

  function closeTabsForTable(table: string) {
    closeTabsForTables([table]);
  }

  function askDrop(table: string) {
    if (!ddlGuard("Drop")) return;
    const isView = tableKinds[table] === "view";
    setConfirm({
      title: `Drop ${isView ? "view" : "table"} ${shortTable(table)}?`,
      description:
        "This permanently removes the object and its data. It cannot be undone.",
      confirmLabel: "Drop",
      run: async () => {
        await invoke("run_sql", {
          sql: `DROP ${isView ? "VIEW" : "TABLE"} ${quoteIdent(table)}`,
        });
        closeTabsForTable(table);
        done(`Dropped ${table}`);
        await loadSchema();
      },
    });
  }

  function askTruncate(table: string) {
    if (!ddlGuard("Truncate")) return;
    setConfirm({
      title: `Truncate ${shortTable(table)}?`,
      description: "All rows will be deleted. It cannot be undone.",
      confirmLabel: "Truncate",
      run: async () => {
        const stmt =
          engine === "sqlite"
            ? `DELETE FROM ${quoteIdent(table)}`
            : `TRUNCATE TABLE ${quoteIdent(table)}`;
        await invoke("run_sql", { sql: stmt });
        done(`Truncated ${table}`);
        const tab = tabs.find((t) => t.id === `data:${table}`);
        if (tab?.kind === "data" && active === tab.id) {
          await loadTable(tab.table, 0, tab.filters, tab.sort);
        }
      },
    });
  }

  function askRenameTable(table: string) {
    if (!ddlGuard("Rename table")) return;
    setPrompt({
      title: `Rename ${shortTable(table)}`,
      label: "New name (opens dependent-aware SQL preview)",
      initial: shortTable(table),
      confirmLabel: "Preview SQL",
      onSubmit: async (name) => {
        if (name === shortTable(table)) return;
        const byTable: Record<string, TableDetails> = {};
        if (details && selectedTable === table) byTable[table] = details;
        for (const [ref, cols] of Object.entries(columnsCache)) {
          if (byTable[ref]) continue;
          byTable[ref] = {
            columns: cols.map((c) => ({
              name: c,
              dataType: "",
              nullable: true,
              defaultValue: null,
              isPk: false,
            })),
            foreignKeys: [],
            indexes: [],
            checkConstraints: [],
          };
        }
        try {
          let n = 0;
          for (const s of schema) {
            for (const c of s.children) {
              if (c.kind === "view" || c.kind === "sequence") continue;
              if (n++ > 40) break;
              const ref = tableRef(s.name, c.name, engine);
              if (byTable[ref]?.foreignKeys?.length) continue;
              try {
                byTable[ref] = await fetchDetails(ref);
              } catch {
                /* skip */
              }
            }
          }
        } catch {
          /* best-effort dependents */
        }
        const preview = renameWithDependentsSql(engine, table, name, byTable);
        newQueryTab(
          `${preview}\n-- Or run:\n${renameTableSql(engine, table, name)}\n`,
        );
        setStatus(
          `Rename preview opened — review dependents, then run the ALTER`,
        );
      },
    });
  }

  async function openTableEditor(table: string) {
    const id = `tableedit:${table}`;
    if (tabs.some((t) => t.id === id)) {
      setActive(id);
      return;
    }
    try {
      const d = await fetchDetails(table);
      const cols = columnsToEditable(d.columns);
      const idx = indexesToEditable(d.indexes);
      const fks = fksToEditable(d.foreignKeys);
      const draft: TableEditTab = {
        kind: "tableEdit",
        id,
        table,
        mode: "alter",
        columns: cols,
        originalColumns: cols.map((c) => ({ ...c })),
        indexes: idx,
        originalIndexes: idx.map((i) => ({ ...i })),
        fks,
        originalFks: fks.map((f) => ({ ...f })),
      };
      draft.baselineDdl = tableEditDdl(draft);
      setTabs((prev) =>
        prev.some((t) => t.id === id) ? prev : [...prev, draft],
      );
      setSelectedTable(table);
      setActive(id);
    } catch (e) {
      setError(String(e));
    }
  }

  async function openViewEditor(ref: string) {
    const id = `viewedit:${ref}`;
    if (tabs.some((t) => t.id === id)) {
      setActive(id);
      return;
    }
    try {
      const res = await invoke<QueryResult>("run_sql", {
        sql: viewDefinitionSql(engine, ref),
      });
      const body = extractViewBody(String(res.rows[0]?.[0] ?? ""));
      setTabs((prev) =>
        prev.some((t) => t.id === id)
          ? prev
          : [...prev, { kind: "viewEdit", id, name: ref, body, mode: "alter" }],
      );
      setActive(id);
    } catch (e) {
      setError(String(e));
    }
  }

  async function sqlCreateInTab(table: string) {
    try {
      const ddl = await invoke<string>("export_table_sql", {
        table,
        includeSchema: true,
        includeData: false,
      });
      newQueryTab(ddl.trim() || `-- no CREATE for ${table}`);
    } catch (e) {
      setError(String(e));
    }
  }

  function sqlSelectTop(table: string) {
    newQueryTab(selectTopSql(engine, quoteIdent(table)));
  }

  function hideTable(table: string) {
    setHiddenTables((prev) => new Set(prev).add(table));
    if (selectedTable === table) setSelectedTable(null);
    setStatus(`Hidden ${shortTable(table)}`);
  }

  function showAllHidden() {
    const n = hiddenTables.size;
    setHiddenTables(new Set());
    if (n) setStatus(`Showed ${n} hidden object(s)`);
  }

  function askDuplicateTable(table: string) {
    if (!ddlGuard("Duplicate table")) return;
    if (tableKinds[table] === "view") {
      setError("Duplicate is only available for tables");
      return;
    }
    setPrompt({
      title: `Duplicate ${shortTable(table)}`,
      label: "New table name",
      initial: `${shortTable(table)}_copy`,
      confirmLabel: "Duplicate",
      onSubmit: async (name) => {
        const bare = name.trim();
        if (!bare || bare === shortTable(table)) return;
        const dest = qualifySibling(engine, table, bare);
        setBusy(true);
        setError("");
        try {
          const sql = duplicateTableSql(
            engine,
            quoteIdent(table),
            quoteIdent(dest),
          );
          await invoke("run_sql", { sql });
          done(`Duplicated ${table} → ${dest}`);
          await loadSchema();
          openData(dest);
        } catch (e) {
          setError(String(e));
        } finally {
          setBusy(false);
        }
      },
    });
  }

  async function runConfirm() {
    const c = confirm;
    if (!c) return;
    setConfirm(null);
    setBusy(true);
    setError("");
    try {
      await c.run();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function reconnect() {
    setBusy(true);
    setError("");
    setStatus("Reconnecting…");
    setTxActive(false);
    try {
      try {
        await invoke("close_connection");
      } catch {
        // already closed
      }
      await invoke("open_connection", { id: connection.id });
      setColumnsCache({});
      await loadSchema();
      const tab = tabs.find((t) => t.id === active);
      if (tab?.kind === "data") {
        await loadTable(tab.table, tab.offset, tab.filters, tab.sort);
        await loadDetails(tab.table);
      } else if (tab?.kind === "structure") {
        await loadDetails(tab.table);
      }
      done("Reconnected");
    } catch (e) {
      setStatus("");
      setError(`Reconnect failed: ${String(e)}`);
      logError(`reconnect failed engine=${engine}`);
    } finally {
      setBusy(false);
    }
  }

  // ---- table editor ------------------------------------------------------

  function openNewTable(templateCols?: EditableColumn[]) {
    if (!ddlGuard("Create table")) return;
    const id = `tableedit:new-${++newTableCounter.current}`;
    const cols = templateCols ?? defaultNewTableColumns(engine);
    const draft: TableEditTab = {
      kind: "tableEdit",
      id,
      table: "",
      mode: "create",
      columns: cols,
      originalColumns: [],
      indexes: [],
      originalIndexes: [],
      fks: [],
      originalFks: [],
      baselineDdl: "",
    };
    draft.baselineDdl = "";
    setTabs((prev) => [...prev, draft]);
    setActive(id);
  }

  function patchTableEdit(id: string, patch: Partial<TableEditTab>) {
    setTabs((prev) =>
      prev.map((t) => (t.id === id && t.kind === "tableEdit" ? { ...t, ...patch } : t)),
    );
  }

  function tableEditDdl(tab: TableEditTab): string {
    try {
      const base = tab.mode === "create"
        ? buildCreateTableSql(
            engine,
            tab.table.trim() || "table_name",
            tab.columns,
            tab.fks,
            tab.indexes,
          )
        : buildAlterSql(
            engine,
            tab.table,
            {
              columns: tab.originalColumns,
              indexes: tab.originalIndexes,
              fks: tab.originalFks,
            },
            { columns: tab.columns, indexes: tab.indexes, fks: tab.fks },
          );
      return applyAdvancedOptions(
        engine,
        tab.mode,
        tab.table.trim() || "table_name",
        base,
        tab.advanced,
      );
    } catch (e) {
      return `-- ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  async function applyTableEdit(tab: TableEditTab) {
    if (!ddlGuard("Apply table changes")) return;
    if (tab.mode === "create" && !tab.table.trim()) {
      setError("Enter a table name");
      return;
    }
    const ddl = tableEditDdl(tab);
    if (!hasExecutableSql(ddl)) {
      setError("Nothing to apply");
      return;
    }
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await invoke("run_sql_script", { sql: stripCommentLines(ddl) });
      const name = tab.table.trim();
      setColumnsCache((prev) => {
        const { [name]: _drop, ...rest } = prev;
        return rest;
      });
      // Reload from the server so renamed columns / generated names are exact.
      const d = await fetchDetails(name);
      const cols = columnsToEditable(d.columns);
      const idx = indexesToEditable(d.indexes);
      const fks = fksToEditable(d.foreignKeys);
      const fresh: Partial<TableEditTab> = {
        columns: cols,
        originalColumns: cols.map((c) => ({ ...c })),
        indexes: idx,
        originalIndexes: idx.map((i) => ({ ...i })),
        fks,
        originalFks: fks.map((f) => ({ ...f })),
        advanced: EMPTY_ADVANCED, // options were just applied
      };
      if (tab.mode === "create") {
        const newId = `tableedit:${name}`;
        setTabs((prev) =>
          prev.map((t) =>
            t.id === tab.id
              ? {
                  ...tab,
                  ...fresh,
                  id: newId,
                  table: name,
                  mode: "alter" as const,
                }
              : t,
          ),
        );
        setActive(newId);
        done(`Created table ${name}`);
      } else {
        patchTableEdit(tab.id, fresh);
        done(`Updated table ${tab.table}`);
      }
      await loadSchema();
    } catch (e) {
      setError(String(e));
      void loadSchema();
    } finally {
      setBusy(false);
    }
  }

  // ---- view editor ---------------------------------------------------------

  function openNewView() {
    if (!ddlGuard("Create view")) return;
    const id = `viewedit:new-${++newTableCounter.current}`;
    setTabs((prev) => [
      ...prev,
      {
        kind: "viewEdit",
        id,
        name: "",
        body: "SELECT * FROM table_name",
        mode: "create",
      },
    ]);
    setActive(id);
  }

  function patchViewEdit(id: string, patch: Partial<ViewEditTab>) {
    setTabs((prev) =>
      prev.map((t) => (t.id === id && t.kind === "viewEdit" ? { ...t, ...patch } : t)),
    );
  }

  function viewEditDdl(tab: ViewEditTab): string {
    return buildViewDdl(engine, tab.name.trim() || "view_name", tab.body, tab.mode);
  }

  async function applyViewEdit(tab: ViewEditTab) {
    if (!ddlGuard("Apply view")) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await invoke("run_sql_script", { sql: viewEditDdl(tab) });
      const name = tab.name.trim();
      if (tab.mode === "create") {
        const newId = `viewedit:${name}`;
        setTabs((prev) =>
          prev.map((t) =>
            t.id === tab.id
              ? { ...tab, id: newId, name, mode: "alter" as const }
              : t,
          ),
        );
        setActive(newId);
        done(`Created view ${name}`);
      } else {
        done(`Updated view ${name}`);
      }
      setColumnsCache((prev) => {
        const { [name]: _drop, ...rest } = prev;
        return rest;
      });
      await loadSchema();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  // ---- routine editor (MySQL / MariaDB) ---------------------------------------

  function openNewRoutine(kind: RoutineKind = "procedure") {
    if (!ddlGuard("Create routine")) return;
    const id = `routine:new-${++newTableCounter.current}`;
    setTabs((prev) => [
      ...prev,
      {
        kind: "routine",
        id,
        name: "",
        routineKind: kind,
        body: routineTemplate(kind),
        mode: "create",
      },
    ]);
    setActive(id);
  }

  async function openRoutineEditor(r: RoutineInfo) {
    const ref = `${r.schema}.${r.name}`;
    const id = `routine:${ref}:${r.kind}`;
    if (tabs.some((t) => t.id === id)) {
      setActive(id);
      return;
    }
    try {
      const res = await invoke<QueryResult>("run_sql", {
        sql: showCreateRoutineSql(engine, r.kind, ref),
      });
      const body = extractRoutineBody(String(res.rows[0]?.[2] ?? ""));
      setTabs((prev) =>
        prev.some((t) => t.id === id)
          ? prev
          : [
              ...prev,
              {
                kind: "routine",
                id,
                name: ref,
                routineKind: r.kind,
                body,
                mode: "alter",
              },
            ],
      );
      setActive(id);
    } catch (e) {
      setError(String(e));
    }
  }

  function patchRoutine(id: string, patch: Partial<RoutineTab>) {
    setTabs((prev) =>
      prev.map((t) => (t.id === id && t.kind === "routine" ? { ...t, ...patch } : t)),
    );
  }

  function routineDdl(tab: RoutineTab): string {
    return buildRoutineStatements(
      engine,
      tab.name.trim() || "routine_name",
      tab.routineKind,
      tab.body,
      tab.mode,
    )
      .map((x) => `${x};`)
      .join("\n");
  }

  async function applyRoutine(tab: RoutineTab) {
    if (!ddlGuard("Apply routine")) return;
    if (!isMysqlLike(engine)) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      // One run_sql per statement: bodies contain `;` inside BEGIN … END.
      for (const stmt of buildRoutineStatements(
        engine,
        tab.name.trim(),
        tab.routineKind,
        tab.body,
        tab.mode,
      )) {
        await invoke("run_sql", { sql: stmt });
      }
      const name = tab.name.trim();
      if (tab.mode === "create") {
        const newId = `routine:${name}:${tab.routineKind}`;
        setTabs((prev) =>
          prev.map((t) =>
            t.id === tab.id
              ? { ...tab, id: newId, name, mode: "alter" as const }
              : t,
          ),
        );
        setActive(newId);
      }
      done(`Saved ${tab.routineKind} ${name}`);
      await loadRoutines();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  // ---- schemas, rename, inspector, search, dump ---------------------------------

  async function runDdl(stmt: string, okMessage: string) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await invoke("run_sql", { sql: stmt });
      done(okMessage);
      await loadSchema();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  function askNewSchema() {
    if (!ddlGuard("Create schema")) return;
    if (engine === "sqlite") {
      setStatus("SQLite has a single schema — attach another file with ATTACH in a Query tab");
      return;
    }
    setPrompt({
      title: isMysqlLike(engine) ? "New database" : "New schema",
      label: "Name",
      confirmLabel: "Create",
      onSubmit: (name) => {
        const stmt = createSchemaSql(engine, name);
        if (stmt) void runDdl(stmt, `Created ${name}`);
      },
    });
  }

  function askDropSchema(name: string) {
    if (!ddlGuard("Drop schema")) return;
    const stmt = dropSchemaSql(engine, name);
    if (!stmt) return;
    setConfirm({
      title: `Drop ${isMysqlLike(engine) ? "database" : "schema"} ${name}?`,
      description:
        "Everything inside it is removed. Other engines refuse to drop a non-empty schema." +
        " It cannot be undone.",
      confirmLabel: "Drop",
      run: async () => {
        await invoke("run_sql", { sql: stmt });
        const node = schema.find((x) => x.name === name);
        if (node) {
          closeTabsForTables(
            node.children.map((c) => tableRef(name, c.name, engine)),
          );
        }
        done(`Dropped ${name}`);
        await loadSchema();
      },
    });
  }

  async function inspectTable(table?: string) {
    const t = table ?? selectedTable ?? activeTableName;
    if (!t) {
      setStatus("Select a table first");
      return;
    }
    const kind = tableKinds[t] ?? "table";
    const node = schema.find((x) =>
      x.children.some((c) => tableRef(x.name, c.name, engine) === t),
    );
    const schemaSummary = node
      ? `${node.name}: ${node.children.filter((c) => c.kind !== "view").length} tables, ${node.children.filter((c) => c.kind === "view").length} views`
      : "";
    const patch = (p: Partial<InspectorData>) =>
      setInspector((cur) => (cur && cur.table === t ? { ...cur, ...p } : cur));
    setInspector({
      table: t,
      kind,
      loading: true,
      rowCount: null,
      columnCount: null,
      indexCount: null,
      fkCount: null,
      createSql: "",
      schemaSummary,
    });
    try {
      const d = await fetchDetails(t);
      patch({
        columnCount: d.columns.length,
        indexCount: d.indexes.length,
        fkCount: d.foreignKeys.length,
      });
    } catch (e) {
      patch({ error: String(e) });
    }
    try {
      if (kind === "view") {
        const res = await invoke<QueryResult>("run_sql", {
          sql: viewDefinitionSql(engine, t),
        });
        patch({
          createSql: buildViewDdl(
            engine,
            t,
            extractViewBody(String(res.rows[0]?.[0] ?? "")),
            "create",
          ),
        });
      } else {
        patch({
          createSql: await invoke<string>("export_table_sql", {
            table: t,
            includeSchema: true,
            includeData: false,
          }),
        });
      }
    } catch (e) {
      patch({ error: String(e) });
    }
    try {
      const res = await invoke<QueryResult>("run_sql", {
        sql: `SELECT COUNT(*) FROM ${quoteIdent(t)}`,
      });
      patch({ rowCount: Number(res.rows[0]?.[0] ?? 0) });
    } catch {
      // count is optional
    }
    patch({ loading: false });
  }

  /** Global data search: LIKE over the first text columns of up to 20 tables. */
  async function globalSearch(
    text: string,
    hooks: {
      onHit: (hit: SearchHit) => void;
      onProgress: (msg: string) => void;
      cancelled: () => boolean;
    },
  ) {
    const tables = schema
      .flatMap((sc) =>
        sc.children
          .filter((c) => c.kind !== "view")
          .map((c) => tableRef(sc.name, c.name, engine)),
      )
      .slice(0, 20);
    const pattern = `%${text}%`;
    let found = 0;
    for (let i = 0; i < tables.length; i++) {
      if (hooks.cancelled()) return;
      const t = tables[i];
      hooks.onProgress(`Searching ${t} (${i + 1}/${tables.length})…`);
      try {
        const d = await fetchDetails(t);
        const cols = d.columns
          .filter((c) => isSearchableType(c.dataType))
          .slice(0, 4)
          .map((c) => c.name);
        if (!cols.length) continue;
        const where = cols
          .map((c) => `${quoteIdent(c)} LIKE ${sqlLiteral(pattern)}`)
          .join(" OR ");
        const res = await invoke<QueryResult>("run_sql", {
          sql:
            engine === "mssql"
              ? `SELECT TOP 5 * FROM ${quoteIdent(t)} WHERE ${where}`
              : `SELECT * FROM ${quoteIdent(t)} WHERE ${where} LIMIT 5`,
        });
        if (hooks.cancelled()) return;
        if (res.rows.length) {
          found++;
          hooks.onHit({
            table: t,
            columns: cols,
            rows: res.rows,
            resultColumns: res.columns,
          });
        }
      } catch {
        // skip tables that can't be searched
      }
    }
    hooks.onProgress(
      `Done — ${found} table(s) with hits (${tables.length} searched)`,
    );
  }

  /** Dump every table (not views) into one .sql file. */
  async function dumpSchema(includeData: boolean) {
    const tables = schema.flatMap((sc) =>
      sc.children
        .filter((c) => c.kind !== "view")
        .map((c) => tableRef(sc.name, c.name, engine)),
    );
    if (!tables.length) {
      setStatus("No tables to dump");
      return;
    }
    const path = await save({
      defaultPath: `${connection.name.replace(/\s+/g, "-")}-${includeData ? "dump" : "schema"}.sql`,
      filters: [{ name: "SQL", extensions: ["sql"] }],
    });
    if (!path) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const mysql = isMysqlLike(engine);
      const parts: string[] = [
        `-- re-dbviewer dump of ${connection.name} (${engine})${includeData ? " with data" : " schema only"}\n`,
      ];
      if (mysql) parts.push("SET FOREIGN_KEY_CHECKS=0;\n");
      let failed = 0;
      for (let i = 0; i < tables.length; i++) {
        setStatus(`Dumping ${tables[i]} (${i + 1}/${tables.length})…`);
        try {
          const dump = await invoke<string>("export_table_sql", {
            table: tables[i],
            includeSchema: true,
            includeData,
          });
          parts.push(`-- Table ${tables[i]}\n${dump}\n`);
        } catch (e) {
          failed++;
          parts.push(`-- FAILED ${tables[i]}: ${String(e).replace(/\n/g, " ")}\n`);
        }
      }
      if (mysql) parts.push("SET FOREIGN_KEY_CHECKS=1;\n");
      await invoke("write_text_file", { path, contents: parts.join("\n") });
      done(
        `Dumped ${tables.length - failed}/${tables.length} table(s) → ${path}`,
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  // ---- menu actions + shortcuts ------------------------------------------

  useEffect(() => {
    actionsRef.current = {
      newQueryTab: () => newQueryTab(),
      closeActiveTab: () => closeTab(active),
      openSqlFile: () => void openSqlFile(),
      saveSqlFile: () => void saveSqlFile(false),
      saveSqlFileAs: () => void saveSqlFile(true),
      formatSql: formatEditor,
      toggleHistory: () => setHistoryOpen((v) => !v),
      toggleSnippets: () => {
        const id = targetSqlId();
        focusSql(id);
        setSnippetsOpen((v) => !v);
      },
      reconnect: () => void reconnect(),
      exportQueryCsv: () => openExportForActive("csv"),
      runScript: () => void runScript(),
      stopQuery: stopRun,
      beginTx: () => void runTx("begin"),
      commitTx: () => void runTx("commit"),
      rollbackTx: () => void runTx("rollback"),
      toggleHelp: () => {
        focusSql(targetSqlId());
        setHelpOpen((v) => !v);
      },
      toggleResultsPane: toggleResultsOrientation,
      globalSearch: () => setSearchOpen(true),
      inspectTable: () => void inspectTable(),
      dumpSchema: (includeData = true) => void dumpSchema(includeData),
      restoreSql: () => {
        setDumpMode("restore");
        setDumpOpen(true);
      },
      schemaInspector: () => setSchemaInspectOpen(true),
      dumpTables: () => {
        setDumpMode("dump");
        setDumpOpen(true);
      },
      openServerAdmin: () => {
        if (!adminSupported(engine)) {
          setStatus("Administration is available for MySQL, MariaDB, and PostgreSQL");
          return;
        }
        setAdminView(DEFAULT_ADMIN_VIEW);
        setWorkspaceMode("admin");
      },
      openAdminView: (id) => {
        if (!adminSupported(engine)) {
          setStatus("Administration is available for MySQL, MariaDB, and PostgreSQL");
          return;
        }
        setAdminView(id);
        setWorkspaceMode("admin");
      },
      openTable: (ref) => {
        setWorkspaceMode("objects");
        openData(ref);
      },
      openSqlInTab: (sql: string) => void newQueryTab(sql),
      openVisualizeTab: () => openVisualizeTab(),
      openVisualizeWithSql: (sql: string) => openVisualizeWithSql(sql),
      visualizeResult: () => visualizeActiveResult(),
      aiSqlAssist: () => {
        if (!prefs.aiAssistLocal) {
          setStatus("Enable Local AI SQL assist in Preferences first");
          return;
        }
        setPrompt({
          title: "AI SQL assist",
          description:
            "Describe the query (e.g. list tables, count users, top 10 from orders).",
          label: "Query description",
          confirmLabel: "Suggest SQL",
          onSubmit: (value) => {
            if (value.trim()) newQueryTab(suggestSql(value, engine));
          },
        });
      },
      openGitScripts: () => setGitOpen(true),
    };
  });

  useEffect(() => {
    const stable: WorkspaceActions = {
      newQueryTab: () => actionsRef.current?.newQueryTab(),
      closeActiveTab: () => actionsRef.current?.closeActiveTab(),
      openSqlFile: () => actionsRef.current?.openSqlFile(),
      saveSqlFile: () => actionsRef.current?.saveSqlFile(),
      saveSqlFileAs: () => actionsRef.current?.saveSqlFileAs(),
      formatSql: () => actionsRef.current?.formatSql(),
      toggleHistory: () => actionsRef.current?.toggleHistory(),
      toggleSnippets: () => actionsRef.current?.toggleSnippets(),
      reconnect: () => actionsRef.current?.reconnect(),
      exportQueryCsv: () => actionsRef.current?.exportQueryCsv(),
      runScript: () => actionsRef.current?.runScript(),
      stopQuery: () => actionsRef.current?.stopQuery(),
      beginTx: () => actionsRef.current?.beginTx(),
      commitTx: () => actionsRef.current?.commitTx(),
      rollbackTx: () => actionsRef.current?.rollbackTx(),
      toggleHelp: () => actionsRef.current?.toggleHelp(),
      toggleResultsPane: () => actionsRef.current?.toggleResultsPane?.(),
      globalSearch: () => actionsRef.current?.globalSearch(),
      inspectTable: () => actionsRef.current?.inspectTable(),
      dumpSchema: (includeData) => actionsRef.current?.dumpSchema(includeData),
      restoreSql: () => actionsRef.current?.restoreSql(),
      schemaInspector: () => actionsRef.current?.schemaInspector(),
      dumpTables: () => actionsRef.current?.dumpTables(),
      openServerAdmin: () => actionsRef.current?.openServerAdmin(),
      openAdminView: (id) => actionsRef.current?.openAdminView?.(id),
      openTable: (ref) => actionsRef.current?.openTable?.(ref),
      openSqlInTab: (sql) => actionsRef.current?.openSqlInTab?.(sql),
      openVisualizeTab: () => actionsRef.current?.openVisualizeTab?.(),
      openVisualizeWithSql: (sql) => actionsRef.current?.openVisualizeWithSql?.(sql),
      visualizeResult: () => actionsRef.current?.visualizeResult?.(),
      aiSqlAssist: () => actionsRef.current?.aiSqlAssist?.(),
      openGitScripts: () => actionsRef.current?.openGitScripts?.(),
    };
    onActionsReadyRef.current?.(stable);

    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (!visibleRef.current) return;
      const a = actionsRef.current;
      if (!a) return;
      const k = e.key.toLowerCase();
      let handler: (() => void) | null = null;
      if (k === "t" && !e.shiftKey) handler = a.newQueryTab;
      else if (k === "w" && !e.shiftKey) handler = a.closeActiveTab;
      else if (k === "o" && !e.shiftKey) handler = a.openSqlFile;
      else if (k === "s") handler = e.shiftKey ? a.saveSqlFileAs : a.saveSqlFile;
      else if (k === "f" && e.shiftKey) handler = a.formatSql;
      else if (k === "h" && e.shiftKey) handler = a.globalSearch;
      if (handler) {
        e.preventDefault();
        handler();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      onActionsReadyRef.current?.(null);
    };
  }, []);

  // ---- derived view state -------------------------------------------------

  const footerMsg = error || status;

  const visibleColumns = useMemo(() => {
    if (!details) return [];
    const qs = colFilter.trim().toLowerCase();
    if (!qs) return details.columns;
    return details.columns.filter((c) => c.name.toLowerCase().includes(qs));
  }, [details, colFilter]);

  const findView = useMemo(() => {
    if (!dataResult) return null;
    const needle = findText.trim().toLowerCase();
    if (!needle) return { result: dataResult, map: null as number[] | null };
    const map: number[] = [];
    const rows: unknown[][] = [];
    dataResult.rows.forEach((row, i) => {
      if (
        row.some((v) => v != null && String(v).toLowerCase().includes(needle))
      ) {
        map.push(i);
        rows.push(row);
      }
    });
    return { result: { ...dataResult, rows }, map };
  }, [dataResult, findText]);

  const mapIdx = (i: number) => findView?.map?.[i] ?? i;

  const editCtx = editContext();
  const pendingEdits =
    pending && editCtx && pending.result === editCtx.res ? pending.edits : null;
  const pendingCount = pendingEdits ? Object.keys(pendingEdits).length : 0;
  const queuedValue = (row: number, column: string) => {
    const e = pendingEdits?.[`${row}\u0000${column}`];
    return e ? (e.value === null ? "NULL" : e.value) : undefined;
  };

  const sqlTabCount = tabs.filter((t) => t.kind === "sql").length;
  const canEditQuery =
    q.editMeta != null && connection.permissions.allowUpdate;
  const selectedCols = selectedTable ? columnsCache[selectedTable] : undefined;

  const footerResult =
    activeTab?.kind === "sql"
      ? (q.result ??
        (q.script ? (q.script[q.scriptIdx]?.result ?? null) : null))
      : activeTab?.kind === "data"
        ? findView?.result ?? null
        : null;

  return (
    <div
      data-testid="workspace-root"
      className="flex h-full min-h-0 flex-col bg-background"
    >
      <div className="flex min-h-0 flex-1">
        {/* Entity browser */}
        <aside
          className="sidebar-font flex min-w-0 shrink-0 flex-col overflow-hidden border-r border-border bg-card"
          style={{ width: sidebarW }}
        >
          <div className="flex items-center gap-1 border-b border-border px-2 py-1.5">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 min-w-0 flex-1 justify-start px-2 text-xs"
              onClick={back}
            >
              <ArrowLeft className="size-3.5" />
              Connections
            </Button>
            <ThemeToggle />
          </div>

          <div className="border-b border-border px-3 py-2">
            <button
              type="button"
              data-testid="btn-workspace-mode"
              className={cn(
                "block w-full truncate text-left text-sm font-semibold hover:text-primary",
                workspaceMode === "admin" && "text-primary",
              )}
              title={
                adminSupported(engine)
                  ? workspaceMode === "admin"
                    ? "Back to Objects (tables)"
                    : "Open Administration (Workbench-style)"
                  : connection.name
              }
              onClick={() => {
                if (!adminSupported(engine)) return;
                if (workspaceMode === "admin") {
                  setWorkspaceMode("objects");
                } else {
                  setAdminView(DEFAULT_ADMIN_VIEW);
                  setWorkspaceMode("admin");
                }
              }}
            >
              {connection.name}
            </button>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted-foreground">
                {workspaceMode === "admin" ? "Administration" : "Objects"}
                {adminSupported(engine) ? " · click name to switch" : ""}
              </span>
              {isRestricted(connection.permissions) ? (
                <Badge variant="outline" className="gap-1 text-xs">
                  <Shield className="size-3" />
                  restricted
                </Badge>
              ) : null}
            </div>
          </div>

          {workspaceMode === "admin" ? (
            <AdminNav active={adminView} onSelect={setAdminView} engine={engine} />
          ) : (
            <>
          <div className="space-y-1.5 border-b border-border px-2 py-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="h-8 pl-8"
                placeholder="Filter tables"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                disabled={!schemaReady}
              />
            </div>
            {engine !== "sqlite" ? (
              <label className="flex items-center gap-1.5">
                <span className="shrink-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  {isMysqlLike(engine) ? "DB" : "Schema"}
                </span>
                <span className="relative min-w-0 flex-1">
                  <NativeSelect
                    className="h-7 w-full cursor-pointer appearance-none rounded-md border border-border bg-transparent py-0 pr-7 pl-2 font-mono text-xs leading-none text-foreground outline-none hover:bg-muted/40 focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/20"
                    value={selectedSchema}
                    disabled={!schemaReady || schema.length === 0}
                    onChange={(e) => void selectSchema(e.target.value)}
                    title={
                      isMysqlLike(engine) ? "Current database" : "Current schema"
                    }
                  >
                    <option value="">
                      All {isMysqlLike(engine) ? "databases" : "schemas"}
                    </option>
                    {schema.map((s) => (
                      <option key={s.name} value={s.name}>
                        {s.name}
                      </option>
                    ))}
                  </NativeSelect>
                  <ChevronDown className="pointer-events-none absolute top-1/2 right-1.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                </span>
              </label>
            ) : null}
          </div>

          <div className="flex items-center justify-between px-3 pb-1">
            <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Entities {schemaReady ? tableCount : "…"}
            </span>
            <div className="flex items-center">
              {hiddenTables.size > 0 ? (
                <button
                  type="button"
                  data-testid="btn-show-hidden"
                  className="mr-0.5 rounded px-1 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                  title="Show hidden objects"
                  onClick={showAllHidden}
                >
                  Show {hiddenTables.size} hidden
                </button>
              ) : null}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                    onClick={() => {
                      setSchemaReady(false);
                      void loadSchema();
                    }}
                  >
                    <RefreshCw className="size-3" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>Refresh schema</TooltipContent>
              </Tooltip>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="New object"
                    title="New object"
                    className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                    disabled={!connection.permissions.allowDdl}
                  >
                    <Plus className="size-3" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-44">
                  <DropdownMenuItem disabled={!engineCaps(engine).ddlEditor} onSelect={() => openNewTable()}>
                    New table
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={!engineCaps(engine).ddlEditor} onSelect={() => setTemplatesOpen(true)}>
                    New table from template…
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!connection.permissions.allowInsert}
                    onSelect={() => setImportDlg({ table: null })}
                  >
                    Import file as new table…
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={!engineCaps(engine).ddlEditor} onSelect={openNewView}>
                    New view
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!engineCaps(engine).ddlEditor}
                    onSelect={() => openNewRoutine()}
                  >
                    New routine
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={askNewSchema}>
                    {isMysqlLike(engine) ? "New database" : "New schema"}…
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setEventOpen(true)}>
                    New event… {isMysqlLike(engine) ? "" : "(MySQL only)"}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setTriggerOpen(true)}>
                    New trigger… {isMysqlLike(engine) ? "" : "(MySQL only)"}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="Dump / restore"
                    title="Dump / restore"
                    className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <Database className="size-3" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52">
                  <DropdownMenuItem onSelect={() => void dumpSchema(false)}>
                    Dump schema SQL (all tables)…
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void dumpSchema(true)}>
                    Dump schema + data (one file)…
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      setDumpMode("dump");
                      setDumpOpen(true);
                    }}
                  >
                    Dump selected tables…
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setSchemaInspectOpen(true)}>
                    Schema inspector (row counts)…
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    disabled={!connection.permissions.allowDdl}
                    onSelect={() => {
                      setDumpMode("restore");
                      setDumpOpen(true);
                    }}
                  >
                    Restore SQL file…
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          <ScrollArea className="min-h-0 min-w-0 flex-1 overflow-hidden">
            <div className="flex w-full min-w-0 max-w-full flex-col gap-0.5 px-1.5 pb-2">
              {!schemaReady ? (
                <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" />
                  Loading…
                </div>
              ) : filtered.length === 0 ? (
                <div className="px-2 py-3 text-xs text-muted-foreground">
                  {filter.trim() ? "No matches." : "No tables."}
                </div>
              ) : (
                filtered.map((schemaNode) => (
                  <div key={schemaNode.name}>
                    {connection.engine !== "sqlite" && !selectedSchema ? (
                      <div className="group/schema flex items-center px-2 py-1 text-xs font-medium text-muted-foreground">
                        <span className="min-w-0 flex-1 truncate">
                          {schemaNode.name}
                        </span>
                        {!["public", "dbo"].includes(schemaNode.name) &&
                        connection.permissions.allowDdl ? (
                          <IconTip
                            label={`Drop ${isMysqlLike(engine) ? "database" : "schema"} ${schemaNode.name}`}
                          >
                            <button
                              type="button"
                              aria-label={`Drop ${isMysqlLike(engine) ? "database" : "schema"} ${schemaNode.name}`}
                              className="rounded p-0.5 opacity-0 hover:bg-background hover:text-destructive group-hover/schema:opacity-100"
                              onClick={() => askDropSchema(schemaNode.name)}
                            >
                              <Trash2 className="size-3" />
                            </button>
                          </IconTip>
                        ) : null}
                      </div>
                    ) : null}
                    {schemaNode.children.map((c) => {
                      const full = tableRef(
                        schemaNode.name,
                        c.name,
                        connection.engine,
                      );
                      const selected = selectedTable === full;
                      const ddl = connection.permissions.allowDdl;
                      const isView = c.kind === "view" || c.kind === "matview";
                      const kindIcon =
                        c.kind === "view" ? (
                          <Eye className="size-3.5 shrink-0 opacity-60" />
                        ) : c.kind === "matview" ? (
                          <Layers className="size-3.5 shrink-0 opacity-60" />
                        ) : c.kind === "sequence" ? (
                          <Hash className="size-3.5 shrink-0 opacity-60" />
                        ) : (
                          <Table2 className="size-3.5 shrink-0 opacity-60" />
                        );
                      return (
                        <div
                          key={full}
                          data-testid={`schema-row-${c.name}`}
                          data-kind={c.kind}
                          className={cn(
                            "group flex w-full min-w-0 items-center overflow-hidden rounded-md",
                            selected && "bg-muted",
                          )}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setSelectedTable(full);
                            setMenuFor(full);
                          }}
                        >
                          <button
                            type="button"
                            data-testid={`schema-open-${c.name}`}
                            className="flex h-8 min-w-0 flex-1 basis-0 items-center gap-1.5 overflow-hidden px-2 text-left text-xs hover:bg-muted/80"
                            onClick={() => openData(full)}
                            onDoubleClick={() => openStructure(full)}
                          >
                            {kindIcon}
                            <span className="truncate">{c.name}</span>
                          </button>
                          <div
                            className={cn(
                              "ml-1 flex shrink-0 items-center",
                              menuFor === full
                                ? "opacity-100"
                                : "opacity-0 group-hover:opacity-100",
                            )}
                          >
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <button
                                  type="button"
                                  aria-label="Structure"
                                  className="rounded p-0.5 text-muted-foreground hover:bg-background hover:text-foreground"
                                  onClick={() => openStructure(full)}
                                >
                                  <Wrench className="size-3.5" />
                                </button>
                              </TooltipTrigger>
                              <TooltipContent>Structure</TooltipContent>
                            </Tooltip>
                            <DropdownMenu
                              open={menuFor === full}
                              onOpenChange={(o) => setMenuFor(o ? full : null)}
                            >
                              <DropdownMenuTrigger asChild>
                                <button
                                  type="button"
                                  aria-label="Table actions"
                                  title="Table actions"
                                  data-testid={`schema-menu-${c.name}`}
                                  className="rounded p-0.5 text-muted-foreground hover:bg-background hover:text-foreground data-[state=open]:bg-background data-[state=open]:text-foreground"
                                >
                                  <MoreHorizontal className="size-3.5" />
                                </button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="start" className="w-48">
                                <DropdownMenuItem
                                  onSelect={() => openData(full)}
                                >
                                  View Data
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  onSelect={() => openStructure(full)}
                                >
                                  View Structure
                                </DropdownMenuItem>
                                {isView ? (
                                  <DropdownMenuItem
                                    disabled={!ddl}
                                    onSelect={() => void openViewEditor(full)}
                                  >
                                    Edit view
                                  </DropdownMenuItem>
                                ) : (
                                  <DropdownMenuItem
                                    disabled={!ddl}
                                    onSelect={() => void openTableEditor(full)}
                                  >
                                    Edit table
                                  </DropdownMenuItem>
                                )}
                                <DropdownMenuItem
                                  disabled={busy}
                                  onSelect={() =>
                                    void openExport(full, [], null, { whole: true })
                                  }
                                >
                                  Export data…
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  disabled={
                                    busy ||
                                    !connection.permissions.allowInsert ||
                                    isView
                                  }
                                  onSelect={() => setImportDlg({ table: full })}
                                >
                                  Import data…
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  onSelect={() =>
                                    void copyText(shortTable(full))
                                  }
                                >
                                  Copy Name
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  onSelect={() => hideTable(full)}
                                >
                                  Hide
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  disabled={busy}
                                  onSelect={() => void sqlCreateInTab(full)}
                                >
                                  SQL: Create
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  onSelect={() => sqlSelectTop(full)}
                                >
                                  SQL: Select Top
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  disabled={isView || !ddl}
                                  onSelect={() => askRenameTable(full)}
                                >
                                  Rename…
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  variant="destructive"
                                  disabled={!ddl}
                                  onSelect={() => askDrop(full)}
                                >
                                  Drop…
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  variant="destructive"
                                  disabled={isView || !ddl}
                                  onSelect={() => askTruncate(full)}
                                >
                                  Truncate…
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  disabled={busy || isView || !ddl}
                                  onSelect={() => askDuplicateTable(full)}
                                >
                                  Duplicate…
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  onSelect={() => onOpenTool?.("eer")}
                                >
                                  View ERD
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))
              )}
              {schemaReady && routines.length > 0 ? (
                <div>
                  <div className="px-2 py-1 text-xs font-medium text-muted-foreground">
                    Routines (
                    {
                      routines.filter(
                        (r) =>
                          (!selectedSchema || r.schema === selectedSchema) &&
                          r.name
                            .toLowerCase()
                            .includes(filter.trim().toLowerCase()),
                      ).length
                    }
                    )
                  </div>
                  {routines
                    .filter(
                      (r) =>
                        (!selectedSchema || r.schema === selectedSchema) &&
                        r.name
                          .toLowerCase()
                          .includes(filter.trim().toLowerCase()),
                    )
                    .map((r) => (
                      <button
                        key={`${r.schema}.${r.name}.${r.kind}`}
                        type="button"
                        className="flex h-8 w-full items-center gap-1.5 rounded-md px-2 text-left text-xs hover:bg-muted/80"
                        title={`${r.kind} ${r.schema}.${r.name}`}
                        onClick={() => void openRoutineEditor(r)}
                      >
                        <Code2 className="size-3.5 shrink-0 opacity-60" />
                        <span className="truncate">{r.name}</span>
                        <span className="ml-auto text-xs text-muted-foreground uppercase">
                          {r.kind === "procedure" ? "proc" : "fn"}
                        </span>
                      </button>
                    ))}
                </div>
              ) : null}
            </div>
          </ScrollArea>

          {selectedTable ? (
            <div className="shrink-0 border-t border-border px-3 py-1.5 text-xs">
              <div
                className="truncate font-mono font-medium"
                title={selectedTable}
              >
                {selectedTable}
              </div>
              <div className="text-muted-foreground">
                {tableKinds[selectedTable] ?? "table"} ·{" "}
                {selectedCols ? `${selectedCols.length} columns` : "…"}
              </div>
            </div>
          ) : null}
            </>
          )}
        </aside>
        <ResizeHandle
          axis="x"
          className="z-10 -ml-px border-r border-border"
          onDelta={(d) =>
            setSidebarW((w) => {
              const next = clamp(w + d, 180, 480);
              localStorage.setItem("re-dbviewer.sidebarW", String(next));
              return next;
            })
          }
        />

        {/* Main — keep objects tree mounted in admin so CodeMirror survives */}
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          {workspaceMode === "admin" ? (
            <AdminWorkbench
              connection={connection}
              view={adminView}
              actions={{
                dumpSchema: (includeData) => void dumpSchema(includeData),
                dumpTables: () => {
                  setDumpMode("dump");
                  setDumpOpen(true);
                },
                restoreSql: () => {
                  setDumpMode("restore");
                  setDumpOpen(true);
                },
              }}
            />
          ) : null}
          <div
            className={
              workspaceMode === "admin"
                ? "hidden"
                : "flex min-h-0 min-w-0 flex-1 flex-col"
            }
            aria-hidden={workspaceMode === "admin"}
          >
          {/* Tab strip */}
          <div className="flex items-stretch border-b border-border bg-card">
            <div className="flex min-w-0 flex-1 items-stretch overflow-x-auto">
              {tabs.map((t) => {
                const isActive = t.id === active;
                const closable = t.kind !== "sql" || sqlTabCount > 1;
                const hasOthers = tabs.length > 1;
                return (
                  <ContextMenu key={t.id}>
                    <ContextMenuTrigger asChild>
                      <button
                        type="button"
                        onClick={() => setActive(t.id)}
                        className={cn(
                          "group relative flex h-9 shrink-0 items-center gap-1.5 border-r border-border px-3 text-xs",
                          isActive
                            ? "bg-background text-foreground"
                            : "bg-card text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                        )}
                      >
                        {isActive ? (
                          <span
                            className="absolute inset-x-0 top-0 h-0.5"
                            style={{ backgroundColor: accent }}
                          />
                        ) : null}
                        {t.kind === "sql" ? (
                          <Code2 className="size-3.5" />
                        ) : t.kind === "data" ? (
                          <Table2 className="size-3.5" />
                        ) : t.kind === "tableEdit" ? (
                          <Pencil className="size-3.5" />
                        ) : t.kind === "viewEdit" ? (
                          <Eye className="size-3.5" />
                        ) : t.kind === "routine" ? (
                          <Code2 className="size-3.5" />
                        ) : t.kind === "visualize" ? (
                          <BarChart3 className="size-3.5" />
                        ) : (
                          <Wrench className="size-3.5" />
                        )}
                        <span className="font-mono">
                          {t.kind === "sql"
                            ? t.label
                            : t.kind === "data"
                              ? `${shortTable(t.table)} [all]`
                              : t.kind === "tableEdit"
                                ? t.mode === "create"
                                  ? t.table.trim() || "New table"
                                  : `Edit ${shortTable(t.table)}`
                                : t.kind === "viewEdit"
                                  ? t.name.trim() || "New view"
                                  : t.kind === "routine"
                                    ? t.name.trim() || `New ${t.routineKind}`
                                    : t.kind === "visualize"
                                      ? "Visualize"
                                      : shortTable(t.table)}
                        </span>
                        {closable ? (
                          <span
                            role="button"
                            tabIndex={0}
                            className="ml-1 rounded px-0.5 opacity-50 hover:bg-muted hover:opacity-100"
                            onClick={(e) => {
                              e.stopPropagation();
                              closeTab(t.id);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.stopPropagation();
                                closeTab(t.id);
                              }
                            }}
                          >
                            <X className="size-3" />
                          </span>
                        ) : null}
                      </button>
                    </ContextMenuTrigger>
                    <ContextMenuContent className="w-44">
                      <ContextMenuItem
                        disabled={!closable}
                        onSelect={() => closeTab(t.id)}
                      >
                        Close
                      </ContextMenuItem>
                      <ContextMenuItem
                        disabled={!hasOthers}
                        onSelect={() => closeOtherTabs(t.id)}
                      >
                        Close others
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                      <ContextMenuItem
                        disabled={!hasOthers}
                        onSelect={() => closeAllTabs()}
                      >
                        Close all
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                );
              })}
            </div>
            <div className="flex items-center gap-1 border-l border-border px-2">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="sm"
                    variant="ghost"
                    className={iconBtn}
                    onClick={() => newQueryTab()}
                  >
                    <Plus className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>New query tab (Ctrl+T)</TooltipContent>
              </Tooltip>
            </div>
          </div>

          <BusyBar
            active={busy || !!structStats?.loading}
            label={busyAction === "run" || busyAction === "script" ? "Running query" : "Loading"}
          />
          {applyProg && applyProg.total > 1 ? (
            <div className="border-b border-border bg-card px-2 py-1">
              <Progress
                value={applyProg.done}
                max={applyProg.total}
                label="Applying changes"
                detail={`${applyProg.done}/${applyProg.total}`}
                showPercent
              />
            </div>
          ) : null}

          {/* SQL pane — keep mounted (single shared editor) */}
          <div
            className={
              sqlVisible
                ? "flex min-h-0 flex-1"
                : "pointer-events-none absolute -left-[9999px] h-0 w-0 overflow-hidden opacity-0"
            }
            aria-hidden={!sqlVisible}
          >
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-1.5">
                <div className="flex min-w-0 items-center gap-0.5">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        size="sm"
                        variant="ghost"
                        className={iconBtn}
                        onClick={() => void openSqlFile()}
                      >
                        <FolderOpen className="size-3.5" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Open SQL file (Ctrl+O)</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        size="sm"
                        variant="ghost"
                        className={iconBtn}
                        onClick={() => void saveSqlFile(false)}
                      >
                        <Save className="size-3.5" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Save SQL (Ctrl+S)</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        size="sm"
                        variant="ghost"
                        className={iconBtn}
                        onClick={formatEditor}
                      >
                        <AlignLeft className="size-3.5" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Format SQL (Ctrl+Shift+F)</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        size="sm"
                        variant={snippetsOpen ? "secondary" : "ghost"}
                        className={iconBtn}
                        onClick={() => setSnippetsOpen((v) => !v)}
                      >
                        <BookMarked className="size-3.5" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Snippets</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        size="sm"
                        variant={helpOpen ? "secondary" : "ghost"}
                        className={iconBtn}
                        onClick={() => setHelpOpen((v) => !v)}
                      >
                        <BookOpen className="size-3.5" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Context help</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        size="sm"
                        variant="ghost"
                        className={iconBtn}
                        onClick={() => setSearchOpen(true)}
                      >
                        <Search className="size-3.5" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Search data in tables (Ctrl+Shift+H)</TooltipContent>
                  </Tooltip>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        size="sm"
                        variant="ghost"
                        className={iconBtn}
                        aria-label="Export / copy result"
                        title="Export / copy result"
                        disabled={
                          !q.result && !q.explainResult && !q.script?.length
                        }
                      >
                        <Download className="size-3.5" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-48">
                      <DropdownMenuItem onSelect={() => openExportForActive()}>
                        Export data…
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      {EXPORT_FORMATS.filter((f) => f.id !== "csv" && f.id !== "xlsx").map((f) => (
                        <DropdownMenuItem
                          key={`copy-${f.id}`}
                          onSelect={() => void copyQueryAs(f.id)}
                        >
                          Copy as {f.label}
                        </DropdownMenuItem>
                      ))}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onSelect={() => {
                          const { res, name } = currentResultInfo();
                          if (!res?.columns.length) {
                            setError("No result to print — run a query first");
                            return;
                          }
                          try {
                            openPrintReport(name, res);
                          } catch (e) {
                            setError(String(e));
                          }
                        }}
                      >
                        Print / PDF…
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <span className="ml-2 truncate text-xs text-muted-foreground">
                    {activeTab?.kind === "sql" && activeTab.filePath
                      ? activeTab.filePath
                      : "SQL editor"}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {engineCaps(engine).transactions ? (
                  <div className="flex items-center gap-0.5 rounded-md border border-border px-0.5">
                    {txActive ? (
                      <Badge
                        variant="outline"
                        className="h-5 px-1.5 text-xs text-amber-600"
                        title="A transaction is open on this connection"
                      >
                        TX
                      </Badge>
                    ) : null}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-1.5 text-xs"
                      disabled={busy || txActive}
                      title="Start a transaction (BEGIN)"
                      onClick={() => void runTx("begin")}
                    >
                      Begin
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-1.5 text-xs"
                      disabled={busy || !txActive}
                      title="COMMIT"
                      onClick={() => void runTx("commit")}
                    >
                      Commit
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-1.5 text-xs"
                      disabled={busy || !txActive}
                      title="ROLLBACK"
                      onClick={() => void runTx("rollback")}
                    >
                      Rollback
                    </Button>
                  </div>
                  ) : null}
                  {busy && busyAction ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-destructive"
                      title="Stop waiting — the server may still finish the statement"
                      onClick={stopRun}
                    >
                      <Square className="size-3.5" />
                      Stop
                    </Button>
                  ) : null}
                  <IconTip
                    label={`Results ${resultsOrientation === "bottom" ? "on the right" : "below"}`}
                  >
                    <Button
                      size="sm"
                      variant="ghost"
                      className={iconBtn}
                      data-testid="results-orientation-toggle"
                      aria-label="Toggle results pane (bottom/right)"
                      onClick={toggleResultsOrientation}
                    >
                      {resultsOrientation === "bottom" ? (
                        <PanelBottom className="size-3.5" />
                      ) : (
                        <PanelRight className="size-3.5" />
                      )}
                    </Button>
                  </IconTip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        data-testid="btn-run-query"
                        size="sm"
                        disabled={busy}
                        onClick={() => void runSql()}
                        style={{ backgroundColor: accent, color: "#111" }}
                        className="hover:opacity-90"
                      >
                        {busy && busyAction === "run" ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Play className="size-3.5" />
                        )}
                        Run
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                      Runs selection or current statement · Ctrl/⌘ + Enter
                    </TooltipContent>
                  </Tooltip>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    title="Run all statements (selection or whole editor), continue on error · Ctrl/⌘ + Shift + Enter"
                    onClick={() => void runScript()}
                  >
                    {busy && busyAction === "script" ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <ListChecks className="size-3.5" />
                    )}
                    Script
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    title={
                      connection.engine === "mssql"
                        ? "Show estimated execution plan (nothing is executed)"
                        : "Show query plan (EXPLAIN)"
                    }
                    onClick={() => void explainSql()}
                  >
                    {busy && busyAction === "explain" ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Activity className="size-3.5" />
                    )}
                    Explain
                  </Button>
                  <label
                    className={cn(
                      "flex items-center gap-1.5 text-xs text-muted-foreground",
                      connection.engine === "sqlite" || !pgCaps.explainAnalyze ? "opacity-50" : null,
                    )}
                    title={
                      connection.engine === "sqlite"
                        ? "SQLite uses EXPLAIN QUERY PLAN (Analyze N/A)"
                        : !pgCaps.explainAnalyze
                          ? (connection.engine === "clickhouse"
                            ? "ClickHouse has no EXPLAIN ANALYZE"
                            : `${pgFlavorLabel(pgFlavor)} does not support EXPLAIN ANALYZE`)
                        : connection.engine === "mssql"
                          ? "Actual plan — runs the SELECT (rolled back), no open transaction allowed"
                          : "EXPLAIN ANALYZE — SELECT / WITH / VALUES only"
                    }
                  >
                    <input
                      type="checkbox"
                      className="size-3.5 accent-primary"
                      checked={q.analyzeExplain}
                      disabled={
                        busy || connection.engine === "sqlite" || !pgCaps.explainAnalyze
                      }
                      onChange={(e) =>
                        activeTab?.kind === "sql" &&
                        setQ(activeTab.id, { analyzeExplain: e.target.checked })
                      }
                    />
                    Analyze
                  </label>
                </div>
              </div>
              <div
                className={cn(
                  "flex min-h-0 flex-1 overflow-hidden",
                  resultsOrientation === "right" ? "flex-row" : "flex-col",
                )}
              >
              <div
                ref={editorHost}
                data-testid="sql-editor"
                className={cn(
                  "overflow-auto bg-background",
                  resultsOrientation === "right"
                    ? "border-r border-border"
                    : "border-b border-border",
                  (q.result || q.explainResult || q.script) && sqlVisible
                    ? "shrink-0"
                    : "min-h-0 min-w-0 flex-1",
                )}
                style={
                  (q.result || q.explainResult || q.script) && sqlVisible
                    ? resultsOrientation === "right"
                      ? { width: editorW }
                      : { height: editorH }
                    : undefined
                }
              />
              {(q.result || q.explainResult || q.script) && sqlVisible ? (
                resultsOrientation === "right" ? (
                  <ResizeHandle
                    axis="x"
                    className="z-10"
                    onDelta={(d) =>
                      setEditorW((w) => {
                        const max = Math.max(
                          240,
                          (editorHost.current?.parentElement?.clientWidth ?? 1000) - 240,
                        );
                        const next = clamp(w + d, 240, max);
                        localStorage.setItem("re-dbviewer.editorW", String(next));
                        return next;
                      })
                    }
                  />
                ) : (
                  <ResizeHandle
                    axis="y"
                    className="z-10 border-b border-border"
                    onDelta={(d) =>
                      setEditorH((h) => {
                        const next = clamp(h + d, 96, 560);
                        localStorage.setItem(
                          "re-dbviewer.editorH",
                          String(next),
                        );
                        return next;
                      })
                    }
                  />
                )
              ) : null}
              <div
                className={cn(
                  "flex min-h-0 min-w-0 flex-col overflow-hidden",
                  (q.result || q.explainResult || q.script) && sqlVisible
                    ? "flex-1"
                    : resultsOrientation === "bottom" && !busy
                      ? "flex-1"
                      : "hidden",
                )}
              >
              {sqlVisible && q.explainResult ? (
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <div className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-1">
                    {(["table", "chart"] as const).map((v) => (
                      <button
                        key={v}
                        type="button"
                        className={cn(
                          "relative h-7 px-2 text-xs capitalize",
                          q.explainView === v
                            ? "text-foreground"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                        onClick={() =>
                          activeTab?.kind === "sql" &&
                          setQ(activeTab.id, { explainView: v })
                        }
                      >
                        {v === "chart" ? "Visual" : "Table"}
                        {q.explainView === v ? (
                          <span
                            className="absolute inset-x-0 bottom-0 h-0.5"
                            style={{ backgroundColor: accent }}
                          />
                        ) : null}
                      </button>
                    ))}
                    {q.prevExplainResult ? (
                      <Button
                        size="xs"
                        variant={showCompare ? "secondary" : "outline"}
                        className="ml-auto"
                        title="Compare with the previous plan in this tab"
                        onClick={() => setShowCompare((v) => !v)}
                      >
                        Compare plans
                      </Button>
                    ) : null}
                  </div>
                  {showCompare && q.prevExplainResult
                    ? (() => {
                        const c = comparePlans(q.prevExplainResult, q.explainResult);
                        const cost = (p: typeof c.prev) =>
                          p.cost == null ? "n/a" : `${p.cost}${p.costLabel ? ` (${p.costLabel})` : ""}`;
                        return (
                          <div className="shrink-0 border-b border-border bg-muted/30 px-3 py-1.5 font-mono text-xs">
                            previous: {c.prev.steps} step(s), cost {cost(c.prev)}
                            {"  →  "}
                            current: {c.cur.steps} step(s), cost {cost(c.cur)}
                            {c.costDeltaPct != null
                              ? ` · ${c.costDeltaPct > 0 ? "+" : ""}${c.costDeltaPct}% cost`
                              : ""}
                          </div>
                        );
                      })()
                    : null}
                  {q.explainView === "table" ? (
                    <ResultGrid result={q.explainResult} />
                  ) : (
                    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                      <div className="min-h-0 flex-1 overflow-hidden">
                        <VisualExplain result={q.explainResult} />
                      </div>
                      {engine === "mssql" ? (
                        <MssqlMissingIndexNote
                          missing={mssqlMissing}
                          onOpenInEditor={(sql) => insertAtCursor(sql)}
                        />
                      ) : null}
                    </div>
                  )}
                </div>
              ) : null}
              {sqlVisible &&
              !q.result &&
              !q.explainResult &&
              !q.script &&
              !busy &&
              resultsOrientation === "bottom" ? (
                <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-muted-foreground">
                  <div className="grid gap-2 font-mono text-xs">
                    <div className="flex justify-between gap-10">
                      <span>Run query</span>
                      <span>Ctrl/⌘ + Enter</span>
                    </div>
                    <div className="flex justify-between gap-10">
                      <span>Explain plan</span>
                      <span>Explain button</span>
                    </div>
                    <div className="flex justify-between gap-10">
                      <span>Open table</span>
                      <span>Click entity</span>
                    </div>
                  </div>
                </div>
              ) : null}
              {sqlVisible && q.script && !q.explainResult ? (
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <div className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border px-2">
                    {q.script.map((r, i) => (
                      <button
                        key={i}
                        type="button"
                        title={r.sql}
                        className={cn(
                          "relative flex h-7 shrink-0 items-center gap-1 px-2 text-xs",
                          q.scriptIdx === i
                            ? "text-foreground"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                        onClick={() =>
                          activeTab?.kind === "sql" &&
                          setQ(activeTab.id, { scriptIdx: i })
                        }
                      >
                        <span
                          className={r.ok ? "text-emerald-600" : "text-destructive"}
                        >
                          {r.ok ? "✓" : "✗"}
                        </span>
                        Result {i + 1}
                        {q.scriptIdx === i ? (
                          <span
                            className="absolute inset-x-0 bottom-0 h-0.5"
                            style={{ backgroundColor: accent }}
                          />
                        ) : null}
                      </button>
                    ))}
                  </div>
                  {(() => {
                    const r = q.script[Math.min(q.scriptIdx, q.script.length - 1)];
                    if (!r) return null;
                    return r.ok && r.result ? (
                      <>
                        <div className="shrink-0 truncate border-b border-border bg-muted/30 px-3 py-1 font-mono text-xs text-muted-foreground">
                          {r.sql.replace(/\s+/g, " ")} · {r.durationMs}ms
                        </div>
                        <ResultGrid
                          result={r.result}
                          exportContext={{ table: "table_name", engine }}
                        />
                      </>
                    ) : (
                      <div className="min-h-0 flex-1 overflow-auto p-3 text-xs">
                        <div className="mb-2 font-mono text-muted-foreground">
                          {r.sql}
                        </div>
                        <div className="whitespace-pre-wrap text-destructive">
                          {r.error}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              ) : null}
              {sqlVisible && q.result && !q.explainResult ? (
                <ResultPinBar
                  current={q.result}
                  currentSql={q.lastSql}
                  pinned={pinned}
                  onPin={() => {
                    if (q.result) setPinned({ sql: q.lastSql, result: q.result });
                  }}
                  onUnpin={() => {
                    setPinned(null);
                    setSideBySide(false);
                  }}
                  onSideBySide={() => setSideBySide(true)}
                  orientation={resultsOrientation}
                  onToggleOrientation={toggleResultsOrientation}
                />
              ) : null}
              {sqlVisible && q.result && !q.explainResult ? (
                <div className="flex shrink-0 items-center justify-end gap-2 border-b border-border px-2 py-1">
                  <div className="flex items-center rounded-md border border-border">
                    <button
                      type="button"
                      className={cn(
                        "flex h-6 items-center gap-1 rounded-l-md px-2 text-xs",
                        dataView === "grid"
                          ? "bg-muted text-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                      onClick={() => setDataView("grid")}
                    >
                      <Rows3 className="size-3" />
                      Grid
                    </button>
                    <button
                      type="button"
                      className={cn(
                        "flex h-6 items-center gap-1 rounded-r-md px-2 text-xs",
                        dataView === "json"
                          ? "bg-muted text-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                      onClick={() => setDataView("json")}
                    >
                      <Braces className="size-3" />
                      JSON
                    </button>
                  </div>
                </div>
              ) : null}
              {sqlVisible &&
              q.result &&
              !q.explainResult &&
              canEditQuery ? (
                <BatchEditBar
                  enabled={batchMode}
                  onToggle={setBatchMode}
                  count={pendingCount}
                  busy={busy}
                  onApply={() => void applyPending()}
                  onDiscard={() => setPending(null)}
                />
              ) : null}
              {sqlVisible && q.result && !q.explainResult ? (
                <div className="flex min-h-0 flex-1 overflow-hidden">
                  <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                {dataView === "json" ? (
                  <JsonResultView
                    result={q.result}
                    onCellEdit={
                      canEditQuery
                        ? (rowIndex, column, value) =>
                            handleCellEdit(rowIndex, column, value)
                        : undefined
                    }
                    cellOverride={queuedValue}
                  />
                ) : (
                  <ResultGrid
                    result={q.result}
                    banner={q.stream ? <StreamBanner s={q.stream} /> : undefined}
                    exportContext={{
                      table: q.editMeta?.table ?? "table_name",
                      engine,
                    }}
                    columnsMeta={q.editMeta?.columns}
                    onCellEdit={
                      canEditQuery
                        ? (rowIndex, column, value) =>
                            handleCellEdit(rowIndex, column, value)
                        : undefined
                    }
                    cellOverride={queuedValue}
                  />
                )}
                  </div>
                  {pinned && sideBySide ? (
                    <div
                      data-testid="pinned-pane"
                      className="flex min-h-0 w-1/2 shrink-0 flex-col overflow-hidden border-l border-border"
                    >
                      <div className="flex shrink-0 items-center gap-1 border-b border-border bg-muted/30 px-3 py-1 text-xs">
                        <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground">
                          Pinned · {oneLine(pinned.sql)}
                        </span>
                        <Button
                          size="xs"
                          variant="ghost"
                          data-testid="pinned-pane-close"
                          aria-label="Close pinned result"
                          onClick={() => setSideBySide(false)}
                        >
                          Close
                        </Button>
                      </div>
                      <ResultGrid result={pinned.result} />
                    </div>
                  ) : null}
                </div>
              ) : null}
              </div>
              </div>
            </div>
            {helpOpen ? (
              <ContextHelpPanel
                word={helpWord}
                onInsert={insertAtCursor}
                onClose={() => setHelpOpen(false)}
              />
            ) : null}
            {snippetsOpen ? (
              <SnippetsPanel
                snippets={snippets}
                draftSql={currentDraftSql()}
                onInsert={insertSnippet}
                onSave={(title) =>
                  setSnippets(
                    saveUserSnippet(connection.id, title, currentDraftSql()),
                  )
                }
                onDelete={(id) =>
                  setSnippets(deleteUserSnippet(connection.id, id))
                }
                onClose={() => setSnippetsOpen(false)}
                bookmarks={bookmarks}
                onSaveBookmark={(title) =>
                  setBookmarks(saveBookmark(connection.id, title, currentDraftSql()))
                }
                onDeleteBookmark={(id) =>
                  setBookmarks(deleteBookmark(connection.id, id))
                }
              />
            ) : null}
          </div>

          {/* Data pane */}
          {activeTab?.kind === "data" ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="space-y-1.5 border-b border-border bg-card/40 px-2 py-2">
                {draftFilters.map((f, i) => {
                  const needsValue =
                    f.op !== "is_null" && f.op !== "is_not_null";
                  return (
                    <div
                      key={i}
                      className="flex flex-wrap items-center gap-1.5"
                    >
                      <div className="flex h-8 w-10 shrink-0 items-center justify-center">
                        {i === 0 ? (
                          <Code2 className="size-3.5 text-muted-foreground" />
                        ) : (
                          <button
                            type="button"
                            className="text-xs font-semibold tracking-wide text-muted-foreground hover:text-foreground"
                            title="Toggle AND / OR"
                            onClick={() =>
                              patchFilterRow(i, {
                                join: (f.join === "or" ? "and" : "or") as FilterJoin,
                              })
                            }
                          >
                            {(f.join ?? "and").toUpperCase()}
                          </button>
                        )}
                      </div>
                      <NativeSelect
                        value={f.column}
                        onChange={(e) =>
                          patchFilterRow(i, { column: e.target.value })
                        }
                      >
                        {(details?.columns ?? []).map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                      </NativeSelect>
                      <NativeSelect
                        value={f.op}
                        onChange={(e) =>
                          patchFilterRow(i, {
                            op: e.target.value as FilterOp,
                          })
                        }
                      >
                        {OPS.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.label}
                          </option>
                        ))}
                      </NativeSelect>
                      {needsValue ? (
                        <Input
                          className="h-8 min-w-[8rem] flex-1 font-mono text-xs"
                          placeholder="Enter Value"
                          data-testid={`filter-value-${i}`}
                          value={f.value ?? ""}
                          onChange={(e) =>
                            patchFilterRow(i, { value: e.target.value })
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter") applyFilters();
                          }}
                        />
                      ) : (
                        <div className="h-8 min-w-[8rem] flex-1" />
                      )}
                      <IconTip label="Remove filter">
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-8 w-8 shrink-0 p-0 text-muted-foreground"
                          disabled={busy}
                          onClick={() => removeFilterRow(i)}
                          aria-label="Remove filter"
                        >
                          <Minus className="size-3.5" />
                        </Button>
                      </IconTip>
                      {i === 0 ? (
                        <>
                          <IconTip label="Add filter">
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-8 w-8 shrink-0 p-0 text-muted-foreground"
                              disabled={busy}
                              onClick={addFilterRow}
                              aria-label="Add filter"
                            >
                              <Plus className="size-3.5" />
                            </Button>
                          </IconTip>
                          <IconTip label="Apply filters">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={applyFilters}
                              aria-label="Apply filters"
                              className="flex size-8 shrink-0 items-center justify-center rounded-full text-black shadow-sm disabled:opacity-50"
                              style={{ backgroundColor: accent }}
                            >
                              <Search className="size-3.5" />
                            </button>
                          </IconTip>
                        </>
                      ) : (
                        <div className="w-[4.5rem] shrink-0" aria-hidden />
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Find in page + Grid/JSON toggle */}
              <div className="flex items-center gap-2 border-b border-border px-2 py-1">
                <div className="relative w-56">
                  <Search className="pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    className="h-7 pl-7 text-xs"
                    placeholder="Find in loaded rows"
                    value={findText}
                    onChange={(e) => setFindText(e.target.value)}
                  />
                </div>
                {findText.trim() && dataResult ? (
                  <span className="text-xs text-muted-foreground">
                    {findView?.result.rows.length ?? 0} / {dataResult.rows.length}
                  </span>
                ) : null}
                <div className="ml-auto flex items-center rounded-md border border-border">
                  <button
                    type="button"
                    className={cn(
                      "flex h-6 items-center gap-1 rounded-l-md px-2 text-xs",
                      dataView === "grid"
                        ? "bg-muted text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                    onClick={() => setDataView("grid")}
                  >
                    <Rows3 className="size-3" />
                    Grid
                  </button>
                  <button
                    type="button"
                    className={cn(
                      "flex h-6 items-center gap-1 rounded-r-md px-2 text-xs",
                      dataView === "json"
                        ? "bg-muted text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                    onClick={() => setDataView("json")}
                  >
                    <Braces className="size-3" />
                    JSON
                  </button>
                </div>
              </div>

              {connection.permissions.allowUpdate ? (
                <BatchEditBar
                  enabled={batchMode}
                  onToggle={setBatchMode}
                  count={pendingCount}
                  busy={busy}
                  onApply={() => void applyPending()}
                  onDiscard={() => setPending(null)}
                />
              ) : null}

              {findView ? (
                dataView === "json" ? (
                  <JsonResultView
                    result={findView.result}
                    hiddenColumns={hiddenColumns}
                    onCellEdit={(rowIndex, column, value) =>
                      handleCellEdit(mapIdx(rowIndex), column, value)
                    }
                    cellOverride={(rowIndex, column) =>
                      queuedValue(mapIdx(rowIndex), column)
                    }
                  />
                ) : (
                  <ResultGrid
                    key={`data-grid:${activeTab.table}`}
                    result={findView.result}
                    onLoadMore={
                      dataExhausted
                        ? undefined
                        : () => void loadMore()
                    }
                    loadingMore={loadingMore}
                    banner={
                      dataExhausted && (activeTab.loaded ?? 0) > 0 ? (
                        <div className="shrink-0 border-b border-border px-3 py-1 text-xs text-muted-foreground">
                          {`All ${(dataResult?.rows.length ?? 0).toLocaleString()} loaded rows shown`}
                        </div>
                      ) : undefined
                    }
                    onLoadUnique={(column) =>
                      loadUnique(activeTab.table, activeTab.filters, column)
                    }
                    onLoadColumnValues={(column, mode, limit) =>
                      loadColumnValues(activeTab.table, activeTab.filters, column, mode, limit)
                    }
                    onSortTo={(column, dir) =>
                      updateActiveData({
                        sort: dir ? { column, desc: dir === "desc" } : null,
                        offset: 0,
                      })
                    }
                    onHideColumn={toggleColumnHidden}
                    onResetLayout={() => setHiddenColumns([])}
                    onFilterColumn={focusFilterColumn}
                    onSetNull={(rowIndex, column) =>
                      handleCellEdit(mapIdx(rowIndex), column, null)
                    }
                    onAddFilterValue={(column, value) =>
                      openData(activeTab.table, [
                        ...activeTab.filters,
                        value === null
                          ? { column, op: "is_null", join: "and" }
                          : { column, op: "eq", value: String(value), join: "and" },
                      ])
                    }
                    exportContext={{ table: activeTab.table, engine }}
                    columnsMeta={details?.columns}
                    foreignKeys={details?.foreignKeys ?? []}
                    onOpenReferenced={(table, filters) => openData(table, filters)}
                    onLoadReferenced={(table, filters) =>
                      invoke<QueryResult>("run_sql", {
                        sql: buildFkPeekSql(engine, table, filters),
                      })
                    }
                    sort={activeTab.sort}
                    onSort={toggleSort}
                    offset={activeTab.offset}
                    hiddenColumns={hiddenColumns}
                    draftRow={draftRow}
                    onDraftChange={(column, value) =>
                      setDraftRow((prev) =>
                        prev ? { ...prev, [column]: value } : prev,
                      )
                    }
                    onDraftCommit={() => void commitAddRow()}
                    onDraftCancel={() => {
                      setDraftRow(null);
                      setStatus("");
                    }}
                    onCellEdit={(rowIndex, column, value) =>
                      handleCellEdit(mapIdx(rowIndex), column, value)
                    }
                    cellOverride={(rowIndex, column) =>
                      queuedValue(mapIdx(rowIndex), column)
                    }
                    onRowDelete={(rowIndex) => void deleteRow(mapIdx(rowIndex))}
                    onDeleteSelected={(rowIndexes) =>
                      void deleteSelectedRows(rowIndexes.map(mapIdx))
                    }
                    selectedRowIndexes={selectedRowIndexes}
                    onSelectionChange={setSelectedRowIndexes}
                  />
                )
              ) : (
                <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
                  {busy ? "Loading…" : "No Data"}
                </div>
              )}
            </div>
          ) : null}

          {/* Structure pane */}
          {activeTab?.kind === "structure" ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex items-center gap-4 border-b border-border px-4">
                {(
                  [
                    ["columns", "Columns"],
                    ["indexes", "Indexes"],
                    ["relations", "Relations"],
                    ["checks", "Checks"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={cn(
                      "relative h-9 text-xs",
                      activeTab.section === id
                        ? "text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                    onClick={() => setStructSection(id)}
                  >
                    {label}
                    {activeTab.section === id ? (
                      <span
                        className="absolute inset-x-0 bottom-0 h-0.5"
                        style={{ backgroundColor: accent }}
                      />
                    ) : null}
                  </button>
                ))}
                <span
                  className="ml-auto max-w-[55%] truncate font-mono text-xs text-muted-foreground"
                  title={formatTableStatsLine({
                    table: activeTab.table,
                    columns: details?.columns.length,
                    indexes: details?.indexes.length,
                    fks: details?.foreignKeys.length,
                    stats:
                      structStats?.table === activeTab.table
                        ? structStats.stats
                        : null,
                    loading:
                      structStats?.table === activeTab.table &&
                      structStats.loading,
                  })}
                >
                  {formatTableStatsLine({
                    table: activeTab.table,
                    columns: details?.columns.length,
                    indexes: details?.indexes.length,
                    fks: details?.foreignKeys.length,
                    stats:
                      structStats?.table === activeTab.table
                        ? structStats.stats
                        : null,
                    loading:
                      structStats?.table === activeTab.table &&
                      structStats.loading,
                  })}
                </span>
              </div>

              {activeTab.section === "columns" ? (
                <>
                  <div className="flex items-center gap-2 border-b border-border px-3 py-2">
                    <div className="relative flex-1">
                      <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        className="h-8 pl-8"
                        placeholder="Filter columns"
                        value={colFilter}
                        onChange={(e) => setColFilter(e.target.value)}
                      />
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-8 w-8 p-0"
                      onClick={() => {
                        void loadDetails(activeTab.table);
                        void loadStructStats(activeTab.table);
                      }}
                    >
                      <RefreshCw className="size-3.5" />
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8"
                      onClick={() =>
                        void openExport(activeTab.table, [], null, {
                          whole: true,
                          initialFormat: "sqldump",
                        })
                      }
                    >
                      <Download className="size-3.5" />
                      Export data…
                    </Button>
                  </div>
                  <div className="min-h-0 flex-1 overflow-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="h-8 text-xs">Name</TableHead>
                          <TableHead className="h-8 text-xs">Type</TableHead>
                          <TableHead className="h-8 text-xs">Nullable</TableHead>
                          <TableHead className="h-8 text-xs">
                            Default Value
                          </TableHead>
                          <TableHead className="h-8 text-xs">Generated</TableHead>
                          <TableHead className="h-8 text-xs">Primary</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {visibleColumns.map((c) => (
                          <TableRow key={c.name}>
                            <TableCell className="py-2 font-mono text-xs">
                              {c.name}
                            </TableCell>
                            <TableCell className="py-2 font-mono text-xs text-muted-foreground">
                              {c.dataType}
                            </TableCell>
                            <TableCell className="py-2 text-xs">
                              {c.nullable ? "✓" : ""}
                            </TableCell>
                            <TableCell className="max-w-48 truncate py-2 font-mono text-xs text-muted-foreground">
                              {c.defaultValue ?? "(NULL)"}
                            </TableCell>
                            <TableCell
                              className="max-w-48 truncate py-2 font-mono text-xs text-muted-foreground"
                              title={c.generated ?? undefined}
                            >
                              {c.generated ?? ""}
                            </TableCell>
                            <TableCell className="py-2">
                              {c.isPk ? (
                                <KeyRound className="size-3.5 text-amber-500" />
                              ) : null}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </>
              ) : null}

              {activeTab.section === "indexes" ? (
                <div className="min-h-0 flex-1 overflow-auto p-3">
                  {!details?.indexes.length ? (
                    <p className="text-sm text-muted-foreground">No indexes.</p>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="h-8 text-xs">Name</TableHead>
                          <TableHead className="h-8 text-xs">Unique</TableHead>
                          <TableHead className="h-8 text-xs">Columns</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {details.indexes.map((ix) => (
                          <TableRow key={ix.name}>
                            <TableCell className="py-2 font-mono text-xs">
                              {ix.name}
                            </TableCell>
                            <TableCell className="py-2 text-xs">
                              {ix.unique ? "✓" : ""}
                            </TableCell>
                            <TableCell className="py-2 font-mono text-xs">
                              {ix.columns.join(", ")}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </div>
              ) : null}

              {activeTab.section === "relations" ? (
                details ? (
                  <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
                    <RelationQueryBuilder
                      table={activeTab.table}
                      engine={engine}
                      connectionId={connection.id}
                      details={details}
                      onOpenSql={(sqlText) => newQueryTab(sqlText)}
                    />
                  </div>
                ) : (
                  <div className="p-4 text-sm text-muted-foreground">
                    Loading table metadata…
                  </div>
                )
              ) : null}

              {activeTab.section === "checks" ? (
                <div
                  data-testid="structure-checks"
                  className="min-h-0 flex-1 overflow-auto p-3"
                >
                  {!(details?.checkConstraints?.length) ? (
                    <p className="text-sm text-muted-foreground">
                      No check constraints (or engine did not report any).
                    </p>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="h-8 text-xs">Name</TableHead>
                          <TableHead className="h-8 text-xs">Definition</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {details!.checkConstraints!.map((ck) => (
                          <TableRow key={ck.name}>
                            <TableCell className="py-2 font-mono text-xs">
                              {ck.name}
                            </TableCell>
                            <TableCell className="py-2 font-mono text-xs whitespace-pre-wrap">
                              {ck.definition}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Table editor pane */}
          {activeTab?.kind === "tableEdit" ? (
            <TableEditor
              mode={activeTab.mode}
              engine={engine}
              tableName={activeTab.table}
              onTableNameChange={(name) =>
                patchTableEdit(activeTab.id, { table: name })
              }
              columns={activeTab.columns}
              onChange={(cols) => patchTableEdit(activeTab.id, { columns: cols })}
              indexes={activeTab.indexes}
              onIndexesChange={(v) => patchTableEdit(activeTab.id, { indexes: v })}
              fks={activeTab.fks}
              onFksChange={(v) => patchTableEdit(activeTab.id, { fks: v })}
              advanced={activeTab.advanced ?? EMPTY_ADVANCED}
              onAdvancedChange={
                isMysqlLike(engine)
                  ? (v) => patchTableEdit(activeTab.id, { advanced: v })
                  : undefined
              }
              ddlPreview={tableEditDdl(activeTab)}
              baselineDdl={activeTab.baselineDdl ?? ""}
              canApply={hasExecutableSql(tableEditDdl(activeTab))}
              busy={busy || !connection.permissions.allowDdl}
              onApply={() => void applyTableEdit(activeTab)}
              onOpenInQuery={() => newQueryTab(tableEditDdl(activeTab))}
            />
          ) : null}

          {activeTab?.kind === "viewEdit" ? (
            <ViewEditor
              mode={activeTab.mode}
              name={activeTab.name}
              body={activeTab.body}
              ddl={viewEditDdl(activeTab)}
              busy={busy || !connection.permissions.allowDdl}
              onName={(name) => patchViewEdit(activeTab.id, { name })}
              onBody={(body) => patchViewEdit(activeTab.id, { body })}
              onApply={() => void applyViewEdit(activeTab)}
              onOpenInQuery={() => newQueryTab(viewEditDdl(activeTab))}
            />
          ) : null}

          {activeTab?.kind === "routine" ? (
            <RoutineEditor
              mode={activeTab.mode}
              supported={isMysqlLike(engine)}
              unsupportedTip={
                engine === "sqlite"
                  ? "SQLite has no stored procedures or functions — nothing to create here."
                  : `The routine editor supports MySQL / MariaDB only. For ${engine}, write CREATE FUNCTION / PROCEDURE in a Query tab.`
              }
              name={activeTab.name}
              kind={activeTab.routineKind}
              body={activeTab.body}
              ddl={routineDdl(activeTab)}
              busy={busy || !connection.permissions.allowDdl}
              onName={(name) => patchRoutine(activeTab.id, { name })}
              onKind={(k) =>
                patchRoutine(activeTab.id, {
                  routineKind: k,
                  body: routineTemplate(k),
                })
              }
              onBody={(body) => patchRoutine(activeTab.id, { body })}
              onApply={() => void applyRoutine(activeTab)}
              onOpenInQuery={() => newQueryTab(routineDdl(activeTab))}
            />
          ) : null}

          {activeTab?.kind === "visualize" ? (
            <div
              data-testid="visualize-tab-pane"
              className="flex min-h-0 flex-1 flex-col overflow-hidden p-2"
            >
              <Suspense fallback={null}>
                <VisualizeData key={activeTab.id} connection={connection} embedded initialSql={activeTab.sql} />
              </Suspense>
            </div>
          ) : null}

          <QueryHistoryPanel
            entries={history}
            open={historyOpen}
            onToggle={() => setHistoryOpen((v) => !v)}
            onReuse={(stmt) => insertAtCursor(stmt)}
            textLog={textLog}
            onClearText={() => setTextLog([])}
          />
          </div>
        </main>
      </div>

      <footer className="relative flex h-8 shrink-0 items-center border-t border-border bg-card px-2 text-xs">
        <div className="flex min-w-0 flex-1 basis-0 items-center gap-2">
          <span
            data-testid="connection-health"
            title={
              health === "ok"
                ? "Connection healthy"
                : health === "bad"
                  ? "Heartbeat failed — try Reconnect"
                  : "Checking connection…"
            }
            className={cn(
              "inline-flex items-center gap-1 rounded px-1.5 py-0.5",
              health === "ok" && "text-emerald-700 dark:text-emerald-300",
              health === "bad" && "text-destructive",
              health === "checking" && "text-muted-foreground",
            )}
          >
            <Circle
              className={cn(
                "size-2 fill-current",
                health === "checking" && "opacity-40",
              )}
            />
            {health === "ok" ? "Live" : health === "bad" ? "Down" : "…"}
          </span>
          {activeTab?.kind === "data" ? (
            <button
              type="button"
              className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
              onClick={() => openStructure(activeTab.table)}
            >
              <Wrench className="size-3" />
              Structure
            </button>
          ) : activeTab?.kind === "structure" ? (
            <button
              type="button"
              className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
              onClick={() => openData(activeTab.table)}
            >
              <Table2 className="size-3" />
              Data
            </button>
          ) : activeTab?.kind === "tableEdit" ? (
            <span className="text-muted-foreground">Table editor</span>
          ) : activeTab?.kind === "viewEdit" ? (
            <span className="text-muted-foreground">View editor</span>
          ) : activeTab?.kind === "routine" ? (
            <span className="text-muted-foreground">Routine editor</span>
          ) : activeTab?.kind === "visualize" ? (
            <span className="text-muted-foreground">Visualize Data</span>
          ) : (
            <span className="text-muted-foreground">Query</span>
          )}
          <span className="text-muted-foreground/40">|</span>
          <span
            data-testid="workspace-status"
            className={cn(
              "min-w-0 truncate",
              error ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {busy
              ? busyAction && elapsed >= 1
                ? `Running… ${elapsed}s`
                : "Working…"
              : footerMsg ||
                (footerResult
                  ? (footerResult.rowsAffected != null
                      ? `${footerResult.rowsAffected} affected`
                      : `${footerResult.rows.length} rows`) +
                    (activeTab?.kind === "sql" && q.durationMs != null
                      ? ` · ${q.durationMs}ms`
                      : "") +
                    (activeTab?.kind === "sql" && q.editMeta
                      ? ` · editable (${shortTable(q.editMeta.table)})`
                      : "")
                  : activeTab?.kind === "structure" && details
                    ? `${shortTable(activeTab.table)} · ${details.columns.length} columns`
                    : "No Data")}
          </span>
          {busy && busyAction ? (
            <button
              type="button"
              data-testid="status-cancel"
              className="shrink-0 rounded px-1.5 text-xs text-destructive hover:bg-destructive/10"
              onClick={stopRun}
            >
              Cancel
            </button>
          ) : null}
        </div>

        {activeTab?.kind === "data" ? (
          <div className="flex shrink-0 items-center justify-center px-2">
            <div className="flex items-center gap-0.5">
              <Button
                size="sm"
                variant="ghost"
                className="h-6 w-6 p-0"
                disabled={busy || activeTab.offset === 0}
                onClick={() =>
                  updateActiveData({
                    offset: Math.max(0, activeTab.offset - pageSize),
                  })
                }
              >
                <ChevronLeft className="size-3.5" />
              </Button>
              <span className="min-w-6 text-center font-mono text-muted-foreground">
                {Math.floor(activeTab.offset / pageSize) + 1}
              </span>
              {engine === "clickhouse" ? (
                <span className="text-xs text-muted-foreground" data-testid="ch-unordered-hint">
                  unordered, add a sort for stable paging
                </span>
              ) : null}

              <Button
                size="sm"
                variant="ghost"
                className="h-6 w-6 p-0"
                disabled={busy || (activeTab.loaded ?? 0) > 0 || (dataResult?.rows.length ?? 0) < pageSize}
                onClick={() =>
                  updateActiveData({ offset: activeTab.offset + pageSize })
                }
              >
                <ChevronRight className="size-3.5" />
              </Button>
            </div>
          </div>
        ) : null}

        <div className="relative z-10 ml-auto flex min-w-0 flex-1 basis-0 items-center justify-end gap-2">
          {connection.config.safeMode ? (
            <span
              data-testid="safe-mode-badge"
              className="rounded border border-amber-600/40 bg-amber-500/15 px-1.5 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-200"
              title="Safe mode: write and destructive SQL require confirmation"
            >
              Safe mode
            </span>
          ) : null}
          <SessionInfoStrip
            connection={connection}
            database={selectedSchema || connection.config.database}
          />
          {activeTab?.kind === "data" ? (
          <div className="flex shrink-0 items-center gap-0.5">
            <NativeSelect
              className="mr-1 h-6 px-1"
              value={pageSize}
              disabled={busy}
              title="Rows per page"
              onChange={(e) => changePageSize(Number(e.target.value))}
            >
              {[...new Set([...PAGE_SIZES, pageSize])]
                .sort((a, b) => a - b)
                .map((n) => (
                <option key={n} value={n}>
                  {n} / page
                </option>
              ))}
            </NativeSelect>
            <Button
              size="sm"
              variant="ghost"
              className="h-6 w-6 p-0"
              disabled={busy}
              onClick={() => updateActiveData({ offset: activeTab.offset })}
            >
              <RefreshCw className={cn("size-3.5", busy && "animate-spin")} />
            </Button>
            <IconTip label={draftRow ? "Cancel add row (Esc)" : "Add row"}>
            <Button
              size="sm"
              variant="ghost"
              className="h-6 w-6 p-0"
              disabled={busy}
              aria-label={draftRow ? "Cancel add row (Esc)" : "Add row"}
              onClick={() => {
                if (draftRow) {
                  setDraftRow(null);
                  setStatus("Add row cancelled");
                  return;
                }
                startAddRow();
              }}
            >
              {draftRow ? (
                <X className="size-3.5" />
              ) : (
                <Plus className="size-3.5" />
              )}
            </Button>
            </IconTip>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 w-6 p-0"
                  disabled={busy}
                  aria-label="Table actions"
                  title="Table actions"
                >
                  <Settings className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              {/* Bottom-right footer: open up + align end so the panel stays on-screen */}
              <DropdownMenuContent
                side="top"
                align="end"
                sideOffset={6}
                collisionPadding={12}
                className="w-52"
              >
                <DropdownMenuItem onClick={() => openExportForActive()}>
                  Export data…
                </DropdownMenuItem>
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    Hide columns
                    {hiddenColumns.length > 0
                      ? ` (${hiddenColumns.length})`
                      : ""}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent
                    collisionPadding={12}
                    className="max-h-64 w-44 overflow-auto"
                  >
                    {(details?.columns ??
                      dataResult?.columns.map((name) => ({ name })) ??
                      []
                    ).map((c) => (
                      <DropdownMenuItem
                        key={c.name}
                        onSelect={(e) => {
                          e.preventDefault();
                          toggleColumnHidden(c.name);
                        }}
                      >
                        <span
                          className={cn(
                            "font-mono text-xs",
                            hiddenColumns.includes(c.name) &&
                              "text-muted-foreground line-through",
                          )}
                        >
                          {c.name}
                        </span>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  disabled={!connection.permissions.allowInsert}
                  onClick={() => {
                    const t = tabs.find((x) => x.id === active);
                    if (t?.kind === "data") setImportDlg({ table: t.table });
                  }}
                >
                  Import data…
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => {
                    setDumpMode("restore");
                    setDumpOpen(true);
                  }}
                >
                  Restore / import SQL file
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => void dumpSchema(true)}>
                  Dump all tables to one file…
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    setDumpMode("dump");
                    setDumpOpen(true);
                  }}
                >
                  Dump selected tables…
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => copyViewToSql()}>
                  Copy view to SQL
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          ) : null}
        </div>
      </footer>

      <TableTemplatesDialog
        open={templatesOpen}
        onClose={() => setTemplatesOpen(false)}
        onUse={(cols) => openNewTable(cols)}
      />
      <EventDialog
        open={eventOpen}
        engine={engine}
        connectionId={connection.id}
        onClose={() => setEventOpen(false)}
        onCreated={() => done("Event created")}
      />
      <TriggerDialog
        open={triggerOpen}
        engine={engine}
        connectionId={connection.id}
        tables={Object.keys(tableKinds).filter((t) => tableKinds[t] !== "view")}
        defaultTable={selectedTable}
        onClose={() => setTriggerOpen(false)}
        onCreated={() => done("Trigger created")}
      />
      <SchemaInspectorDialog
        open={schemaInspectOpen}
        engine={engine}
        connectionId={connection.id}
        schema={schema}
        onClose={() => setSchemaInspectOpen(false)}
        onOpenTable={(ref) => openData(ref)}
      />
      <QueryParamsDialog
        request={paramsReq?.request ?? null}
        onSubmit={(v) => paramsReq?.resolve(v)}
        onCancel={() => paramsReq?.resolve(null)}
      />
      <ExportDataDialog
        open={exportDlg !== null}
        onClose={() => setExportDlg(null)}
        source={exportDlg?.source ?? null}
        engine={engine}
        initialFormat={exportDlg?.initialFormat}
        runSql={exportRunSql}
        buildTableSql={
          exportDlg?.source.table
            ? (cols, limit, page) =>
                tableExportSql(exportDlg.source.table!, exportDlg.filters, exportDlg.sort, cols, limit, page)
            : undefined
        }
        buildCountSql={
          exportDlg?.source.table
            ? () => `SELECT COUNT(*) FROM ${quoteIdent(exportDlg.source.table!)}${buildWhere(exportDlg.filters)}`
            : undefined
        }
        loadSqlDump={
          exportDlg?.source.table
            ? () =>
                invoke<string>("export_table_sql", {
                  table: exportDlg.source.table,
                  includeSchema: true,
                  includeData: true,
                })
            : undefined
        }
        onExported={({ path, rows }) => setStatus(`Exported ${rows} rows → ${path}`)}
      />
      <ImportDataDialog
        open={importDlg !== null}
        onClose={() => setImportDlg(null)}
        engine={engine}
        connectionId={connection.id}
        table={importDlg?.table ?? null}
        tables={Object.keys(tableKinds).filter((t) => tableKinds[t] !== "view")}
        permissions={connection.permissions}
        safeMode={!!connection.config.safeMode}
        confirmDestructive={loadPreferences().confirmDestructive}
        txActive={txActive}
        runSql={(sql) => invoke<QueryResult>("run_sql", { sql })}
        describe={fetchDetails}
        confirm={askNative}
        onImported={({ table, rows, created }) => {
          setStatus(`Imported ${rows} rows into ${table}`);
          if (created) void loadSchema();
          const tab = tabs.find((t) => t.id === `data:${table}`);
          if (tab?.kind === "data" && active === tab.id) {
            void loadTable(tab.table, 0, tab.filters, tab.sort);
            void loadDetails(tab.table);
          }
        }}
      />
      <DumpTablesDialog
        open={dumpOpen}
        engine={engine}
        connectionId={connection.id}
        connectionName={connection.name}
        tables={Object.keys(tableKinds).filter((t) => tableKinds[t] !== "view")}
        initialMode={dumpMode}
        onClose={() => setDumpOpen(false)}
        onDone={(m) => {
          setError("");
          done(m);
          void loadSchema();
        }}
      />

      <Dialog
        open={confirm != null}
        onOpenChange={(o) => {
          if (!o) setConfirm(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{confirm?.title}</DialogTitle>
            <DialogDescription>{confirm?.description}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={() => void runConfirm()}>
              {confirm?.confirmLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={gitOpen} onOpenChange={setGitOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Git: Scripts</DialogTitle>
          </DialogHeader>
          <GitScriptsPanel
            folder={prefs.scriptsFolder || null}
            onPickFolder={() => void pickScriptsFolder()}
            onOpenFile={(p) => void openScriptFile(p)}
          />
        </DialogContent>
      </Dialog>

      <PromptDialog request={prompt} onClose={() => setPrompt(null)} />
      <GlobalSearchDialog
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onSearch={globalSearch}
        onOpenTable={(table, filters) => openData(table, filters)}
      />
      <TableInspectorDialog
        data={inspector}
        onClose={() => setInspector(null)}
        onOpenInQuery={(sqlText) => newQueryTab(sqlText)}
      />
    </div>
  );
}
