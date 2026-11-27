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
