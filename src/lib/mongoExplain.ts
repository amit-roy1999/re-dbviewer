/** Compass-style summary of `explain` output (executionStats verbosity). */
export type ExplainSummary = {
  stages: string[];
  indexes: string[];
  nReturned: number | null;
  keysExamined: number | null;
  docsExamined: number | null;
  ms: number | null;
  /** True when the winning plan scans the whole collection. */
  collScan: boolean;
};

type Plan = Record<string, unknown>;

function asObj(v: unknown): Plan | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Plan) : null;
}

function num(v: unknown): number | null {
  if (typeof v === "number") return v;
  const o = asObj(v);
  if (o && typeof o.$numberLong === "string") return Number(o.$numberLong);
  return null;
}

/** Walks a plan tree (inputStage / inputStages), outermost stage first. */
function walk(plan: Plan | null, stages: string[], indexes: string[]) {
  if (!plan) return;
  if (typeof plan.stage === "string") stages.push(plan.stage);
  if (typeof plan.indexName === "string" && !indexes.includes(plan.indexName)) {
    indexes.push(plan.indexName);
  }
  walk(asObj(plan.inputStage), stages, indexes);
  if (Array.isArray(plan.inputStages)) {
    for (const s of plan.inputStages) walk(asObj(s), stages, indexes);
  }
}

/** Finds the find-style explain object, also inside an aggregate's `$cursor` stage. */
function findCore(explain: Plan): Plan {
  if (explain.queryPlanner || explain.executionStats) return explain;
  const stages = explain.stages;
  if (Array.isArray(stages)) {
    const cursor = asObj(asObj(stages[0])?.$cursor);
    if (cursor) return cursor;
  }
  return explain;
}

export function summarizeExplain(raw: unknown): ExplainSummary {
  const explain = asObj(raw) ?? {};
  const core = findCore(explain);
  const qp = asObj(core.queryPlanner);
  const winning = asObj(qp?.winningPlan);
  // MongoDB 7 SBE nests the classic tree under winningPlan.queryPlan
  const tree = asObj(winning?.queryPlan) ?? winning;
  const stages: string[] = [];
  const indexes: string[] = [];
  walk(tree, stages, indexes);
  const es = asObj(core.executionStats);
  return {
    stages,
    indexes,
    nReturned: num(es?.nReturned),
    keysExamined: num(es?.totalKeysExamined),
    docsExamined: num(es?.totalDocsExamined),
    ms: num(es?.executionTimeMillis),
    collScan: stages.includes("COLLSCAN"),
  };
}

type Dir = 1 | -1;
const RANGE_OPS = new Set(["$gt", "$gte", "$lt", "$lte", "$ne", "$nin", "$exists"]);

/** Lowest-effort ESR-style index (equality, sort, range); null when the plan already uses an index. */
export function suggestIndex(
  summary: ExplainSummary,
  req: { filter?: unknown; sort?: unknown },
): Record<string, Dir> | null {
  if (!summary.collScan && !summary.stages.includes("SORT")) return null;
  const eq: string[] = [];
  const range: string[] = [];
  for (const [k, v] of Object.entries(asObj(req.filter) ?? {})) {
    if (k.startsWith("$") || k === "_id") continue; // logical/$text ops and _id are already indexed or not coverable
    const o = asObj(v);
    const ops = o ? Object.keys(o) : [];
    if (!o || ops.length === 0 || !ops[0].startsWith("$")) eq.push(k);
    else if (ops.includes("$regex")) {
      const re = o.$regex;
      if (typeof re === "string" && re.startsWith("^") && !/^\^[.\\]/.test(re)) range.push(k);
    } else if (ops.every((x) => x === "$eq" || x === "$in")) eq.push(k);
    else if (ops.every((x) => RANGE_OPS.has(x) || x === "$eq" || x === "$in")) range.push(k);
  }
  const keys: Record<string, Dir> = {};
  for (const k of eq) keys[k] = 1;
  const sort = asObj(req.sort) ?? {};
  for (const [k, d] of Object.entries(sort)) {
    if (!(k in keys)) keys[k] = Number(d) < 0 ? -1 : 1;
  }
  for (const k of range) if (!(k in keys)) keys[k] = 1;
  return Object.keys(keys).length ? keys : null;
}
