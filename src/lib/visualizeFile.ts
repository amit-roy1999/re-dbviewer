import type { RelationGraph } from "@/lib/relationGraph";
import type {
  JoinType,
  RelationFilter,
  SelectedColumns,
} from "@/lib/relationQuerySql";
import type { ChartConfig } from "@/lib/visualizeSpec";

export const VISUALIZE_FORMAT = "re-dbviewer.visualize";
export const VISUALIZE_VERSION = 2;

export type VisualizeQueryModel = {
  root: string;
  joinType: JoinType;
  selected: SelectedColumns;
  filters: RelationFilter[];
  graph: RelationGraph;
  limit: number;
};

export type DataSource = "builder" | "sql";

/** v2: adds `source` (+ `sql`), connection id, and the chart's agg/options. v1 files load as source "builder". */
export type VisualizeFile = {
  format: typeof VISUALIZE_FORMAT;
  version: typeof VISUALIZE_VERSION;
  connectionHint: { name: string; engine: string; id?: string };
  source: DataSource;
  /** relation-builder model (source "builder") */
  query?: VisualizeQueryModel;
  /** user SQL (source "sql") */
  sql?: string;
  limit: number;
  chart: ChartConfig;
};

export function serializeVisualizeFile(doc: VisualizeFile): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

const AGG_FNS = ["none", "count", "sum", "avg", "min", "max", "distinct"];
const BUCKETS = ["none", "day", "week", "month", "quarter", "year", "bin"];
const SORTS = ["none", "x", "y-desc", "y-asc"];

function parseChart(chart: ChartConfig): ChartConfig {
  const a = chart.agg;
  const o = chart.options;
  return {
    mark: chart.mark,
    encoding: {
      x: chart.encoding.x ?? null,
      y: chart.encoding.y ?? null,
      color: chart.encoding.color ?? null,
      size: chart.encoding.size ?? null,
    },
    ...(a
      ? {
          agg: {
            y: AGG_FNS.includes(a.y) ? a.y : "none",
            xBucket: BUCKETS.includes(a.xBucket) ? a.xBucket : "none",
            binCount: typeof a.binCount === "number" && a.binCount > 1 ? Math.min(200, Math.floor(a.binCount)) : 20,
            sort: SORTS.includes(a.sort) ? a.sort : "none",
            topN: typeof a.topN === "number" && a.topN > 0 ? Math.floor(a.topN) : null,
            other: !!a.other,
          },
        }
      : {}),
    ...(o
      ? {
          options: {
            stack: o.stack === "grouped" || o.stack === "normalized" ? o.stack : "stacked",
            logY: !!o.logY,
            title: String(o.title ?? ""),
            xTitle: String(o.xTitle ?? ""),
            yTitle: String(o.yTitle ?? ""),
            legend: o.legend !== false,
            series2: o.series2?.y && AGG_FNS.includes(o.series2.fn) ? { y: String(o.series2.y), fn: o.series2.fn } : null,
          },
        }
      : {}),
  };
}

export function parseVisualizeFile(text: string): VisualizeFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("File is not valid JSON");
  }
  if (!raw || typeof raw !== "object") throw new Error("Invalid visualize file");
  const o = raw as Record<string, unknown>;
  if (o.format !== VISUALIZE_FORMAT) {
    throw new Error(`Unsupported format (expected ${VISUALIZE_FORMAT})`);
  }
  if (o.version !== 1 && o.version !== VISUALIZE_VERSION) {
    throw new Error(`Unsupported version ${String(o.version)}`);
  }
  const hint = o.connectionHint as VisualizeFile["connectionHint"] | undefined;
  const query = o.query as VisualizeQueryModel | undefined;
  const chart = o.chart as ChartConfig | undefined;
  const source: DataSource = o.version === 2 && o.source === "sql" ? "sql" : "builder";
  if (!hint?.name || !hint.engine) throw new Error("Missing connectionHint");
  if (source === "builder" && (!query?.root || !query.graph)) throw new Error("Missing query model");
  if (source === "sql" && !(typeof o.sql === "string" && o.sql.trim())) throw new Error("Missing sql");
  if (!chart?.mark || !chart.encoding) throw new Error("Missing chart config");
  const rawLimit = source === "sql" ? o.limit : (o.limit ?? query?.limit);
  const limit = typeof rawLimit === "number" && rawLimit > 0 ? rawLimit : (typeof query?.limit === "number" && query.limit > 0 ? query.limit : 2000);
  const base = {
    format: VISUALIZE_FORMAT,
    version: VISUALIZE_VERSION,
    connectionHint: { name: String(hint.name), engine: String(hint.engine), ...(hint.id ? { id: String(hint.id) } : {}) },
    source,
    limit,
    chart: parseChart(chart),
  } as const;
  if (source === "sql") {
    return { ...base, sql: String(o.sql).trim() };
  }
  const q = query!;
  return {
    ...base,
    query: {
      root: String(q.root),
      joinType: q.joinType === "INNER" ? "INNER" : "LEFT",
      selected: q.selected ?? {},
      filters: Array.isArray(q.filters) ? q.filters : [],
      graph: q.graph,
      limit,
    },
  };
}

/** Append / wrap SQL with a row limit (portable across engines). */
export function sqlWithLimit(sql: string, engine: string, limit: number): string {
  const body = sql.trim().replace(/;+\s*$/, "");
  if (!body) return body;
  if (engine === "mssql") {
    return `SELECT TOP (${Math.floor(limit)}) * FROM (\n${body}\n) AS _rdbviz_lim`;
  }
  return `${body}\nLIMIT ${Math.floor(limit)}`;
}
