/** Build Vega-Lite specs from result rows + user encodings. */
import { aggAlias, aggEncoding, isAggregating, supportsAgg, type AggConfig, type Series2 } from "@/lib/visualizeAgg";

export type ChartMark =
  | "bar"
  | "line"
  | "area"
  | "point"
  | "arc"
  | "rect"
  | "table";

export type ChartEncoding = {
  x: string | null;
  y: string | null;
  color: string | null;
  size: string | null;
};

export type ChartOptions = {
  stack: "stacked" | "grouped" | "normalized";
  logY: boolean;
  title: string;
  xTitle: string;
  yTitle: string;
  legend: boolean;
  /** second measure drawn as a line on its own right-hand axis (bar / line / area) */
  series2: Series2 | null;
};

export type ChartConfig = {
  mark: ChartMark;
  encoding: ChartEncoding;
  agg?: AggConfig;
  options?: ChartOptions;
};

export const defaultOptions = (): ChartOptions => ({ stack: "stacked", logY: false, title: "", xTitle: "", yTitle: "", legend: true, series2: null });

export const CHART_MARKS: { id: ChartMark; label: string }[] = [
  { id: "bar", label: "Bar" },
  { id: "line", label: "Line" },
  { id: "area", label: "Area" },
  { id: "point", label: "Scatter" },
  { id: "arc", label: "Pie" },
  { id: "rect", label: "Heatmap" },
  { id: "table", label: "Table" },
];

/** Short guidance shown on the Chart step for each mark. */
export const CHART_HELP: Record<ChartMark, string> = {
  bar: "X = category/label (region, category, status). Y = number (amount, units).",
  line: "X = date/time (order_date). Y = number (amount).",
  area: "X = date/time (order_date). Y = number (amount). Optional Color = segment.",
  point: "X and Y = numbers (units vs amount). Optional Color / Size = another field.",
  arc: "Color = category/label (region, segment). Y = number to sum (amount), or leave for counts.",
  rect: "X and Y = categories (region × category). Color = number (amount) or leave blank for counts.",
  table: "No field mapping — shows the result grid as-is.",
};

export type FieldType = "quantitative" | "nominal" | "temporal" | "ordinal";

export function inferFieldType(
  rows: Record<string, unknown>[],
  field: string,
): FieldType {
  for (const row of rows.slice(0, 40)) {
    const v = row[field];
    if (v == null || v === "") continue;
    if (typeof v === "number") return "quantitative";
    if (typeof v === "boolean") return "nominal";
    const s = String(v);
    if (/^\d{4}-\d{2}-\d{2}/.test(s) || /^\d{4}\/\d{2}\/\d{2}/.test(s))
      return "temporal";
    if (s !== "" && !Number.isNaN(Number(s)) && /^-?\d+(\.\d+)?$/.test(s.trim()))
      return "quantitative";
    return "nominal";
  }
  return "nominal";
}

export function rowsFromResult(
  columns: string[],
  rows: unknown[][],
): Record<string, unknown>[] {
  return rows.map((r) => {
    const o: Record<string, unknown> = {};
    for (let i = 0; i < columns.length; i++) {
      o[columns[i] ?? `c${i}`] = r[i];
    }
    return o;
  });
}

/**
 * Vega treats `.` as nested access; escape so flat keys like `orders.total` work.
 * @see https://vega.github.io/vega-lite/docs/field.html
 */
export function escapeVegaField(field: string): string {
  return field.replace(/\\/g, "\\\\").replace(/\./g, "\\.");
}

function encField(
  field: string,
  rows: Record<string, unknown>[],
  opts?: { aggregate?: string },
) {
  const type = inferFieldType(rows, field);
  const e: Record<string, unknown> = {
    field: escapeVegaField(field),
    type,
    title: field,
  };
  if (opts?.aggregate) e.aggregate = opts.aggregate;
  return e;
}

/** Vega-Lite v5 spec; returns null for table mark (render as grid instead). */
export function buildVegaLiteSpec(
  config: ChartConfig,
  values: Record<string, unknown>[],
  ctx: { binWidth?: number } = {},
): Record<string, unknown> | null {
  if (config.mark === "table") return null;
  const mark = config.mark;
  const agg = isAggregating(config.agg) && supportsAgg(mark) ? config.agg : null;
  const opt = config.options ?? defaultOptions();
  const { x, y, color, size } = agg ? aggEncoding(mark, config.encoding, agg) : config.encoding;

  const encoding: Record<string, unknown> = {};
  const extra: Record<string, unknown> = {};
  const title = (e: Record<string, unknown>, t: string) => (t ? { ...e, title: t } : e);
  const yq = (f: string) => ({ ...encField(f, values), ...(agg ? { type: "quantitative" } : {}) });

  if (mark === "arc") {
    const colorField = color || x;
    const valueField = y;
    if (colorField) encoding.color = encField(colorField, values);
    if (agg && valueField) {
      encoding.theta = { ...encField(valueField, values), type: "quantitative", aggregate: "sum" };
    } else if (valueField && inferFieldType(values, valueField) === "quantitative") {
      encoding.theta = encField(valueField, values, { aggregate: "sum" });
    } else {
      encoding.theta = { aggregate: "count" };
    }
  } else if (mark === "rect") {
    if (x) encoding.x = encField(x, values);
    if (y) encoding.y = encField(y, values);
    if (color) {
      encoding.color = encField(color, values, {
        aggregate:
          inferFieldType(values, color) === "quantitative" ? "mean" : "count",
      });
    } else {
      encoding.color = { aggregate: "count" };
    }
  } else {
    if (x) {
      const xe: Record<string, unknown> = encField(x, values);
      if (agg && xe.type !== "temporal") {
        if (agg.xBucket === "bin" && ctx.binWidth) {
          xe.type = "quantitative";
          xe.bin = { binned: true, step: ctx.binWidth };
          extra.transform = [{ calculate: `datum[${JSON.stringify(x)}] + ${ctx.binWidth}`, as: "__x2" }];
          encoding.x2 = { field: "__x2" };
        } else if (agg.sort === "y-desc") xe.sort = "-y";
        else if (agg.sort === "y-asc") xe.sort = "y";
        else if (agg.sort === "x") xe.sort = "ascending";
        else xe.sort = null;
        if (xe.sort === "-y" || xe.sort === "y") xe.sort = { field: y ? escapeVegaField(y) : y, order: xe.sort === "y" ? "ascending" : "descending" };
      }
      encoding.x = title(xe, opt.xTitle);
    }
    if (y) {
      const ye: Record<string, unknown> = agg
        ? yq(y)
        : inferFieldType(values, y) === "quantitative"
          ? encField(y, values)
          : { ...encField(y, values), aggregate: "count" };
      if (opt.logY && ye.type === "quantitative") ye.scale = { type: "log" };
      if ((mark === "bar" || mark === "area") && color) {
        ye.stack = opt.stack === "normalized" ? "normalize" : opt.stack === "grouped" && mark === "bar" ? null : "zero";
        if (opt.stack === "grouped" && mark === "bar") encoding.xOffset = { field: escapeVegaField(color) };
      }
      encoding.y = title(ye, opt.yTitle);
    }
    if (color) {
      const ce: Record<string, unknown> = encField(color, values);
      if (!opt.legend) ce.legend = null;
      encoding.color = ce;
    }
    if (size && mark === "point") encoding.size = encField(size, values);
  }

  const markDef = mark === "point" ? { type: "point", filled: true } : mark;
  const s2 = opt.series2?.y && (mark === "bar" || mark === "line" || mark === "area") ? opt.series2 : null;
  const base = {
    $schema: "https://vega.github.io/schema/vega-lite/v5.json",
    description: "re-dbviewer Visualize Data",
    ...(opt.title ? { title: opt.title } : {}),
    // width/height set by the host when embedding so the chart fills the pane
    data: { values },
    config: vegaThemeConfig(),
  };
  if (s2) {
    const f2 = agg ? aggAlias(s2.fn, s2.y) : s2.y;
    const { color: _c, xOffset: _o, ...lineEnc } = encoding;
    void _c; void _o;
    return {
      ...base,
      ...extra,
      layer: [
        { mark: markDef, encoding },
        { mark: { type: "line", point: true, color: cssColor("--chart-5", "#fbbf24") }, encoding: { ...lineEnc, y: { field: escapeVegaField(f2), type: "quantitative", title: agg ? f2 : s2.y, axis: { orient: "right" } } } },
      ],
      resolve: { scale: { y: "independent" } },
    };
  }
  return { ...base, ...extra, mark: markDef, encoding };
}

function cssColor(name: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  const v = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  return v || fallback;
}

/** Vega config aligned with app light/dark CSS tokens (teal steel + slate). */
export function vegaThemeConfig(): Record<string, unknown> {
  const dark =
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("dark");
  const fg = cssColor("--foreground", dark ? "#e8eef3" : "#1a2332");
  const muted = cssColor("--muted-foreground", dark ? "#94a3b8" : "#5b6b7c");
  const border = cssColor("--border", dark ? "#2a3441" : "#d0d7e0");
  const accent = cssColor("--chart-1", dark ? "#2dd4bf" : "#0f766e");
  const chart2 = cssColor("--chart-2", dark ? "#94a3b8" : "#5b6b7c");
  const chart3 = cssColor("--chart-3", dark ? "#64748b" : "#334155");
  const chart4 = cssColor("--chart-4", dark ? "#5eead4" : "#14b8a6");
  const chart5 = cssColor("--chart-5", dark ? "#fbbf24" : "#0ea5e9");
  const grid = dark ? "rgba(148, 163, 184, 0.22)" : "rgba(91, 107, 124, 0.28)";

  return {
    background: "transparent",
    view: { stroke: null },
    axis: {
      labelColor: muted,
      titleColor: fg,
      domainColor: border,
      tickColor: border,
      gridColor: grid,
      gridOpacity: 1,
      labelFontSize: 11,
      titleFontSize: 12,
      titleFontWeight: 500,
    },
    legend: {
      labelColor: muted,
      titleColor: fg,
      labelFontSize: 11,
      titleFontSize: 12,
    },
    range: {
      category: [accent, chart4, chart5, chart2, chart3],
      heatmap: dark
        ? ["#134e4a", "#0f766e", "#14b8a6", "#5eead4", "#ccfbf1"]
        : ["#ccfbf1", "#5eead4", "#14b8a6", "#0f766e", "#134e4a"],
    },
    style: {
      "guide-label": { fill: muted },
      "guide-title": { fill: fg },
    },
    bar: { color: accent },
    line: { color: accent, strokeWidth: 2.5 },
    area: { color: accent, opacity: 0.55 },
    point: { color: accent, filled: true },
    arc: { stroke: dark ? "#171d25" : "#ffffff", strokeWidth: 1 },
    rect: { color: accent },
    text: { color: fg },
  };
}

export function defaultEncoding(columns: string[]): ChartEncoding {
  return {
    x: columns[0] ?? null,
    y: columns[1] ?? columns[0] ?? null,
    color: null,
    size: null,
  };
}
