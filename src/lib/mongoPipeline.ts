import { parseMongoLiteral, toShellText } from "@/lib/mongoShell";

export type PipelineStage = {
  id: string;
  op: string;
  /** Stage body as mongosh text, e.g. `{ status: "paid" }`. */
  body: string;
  enabled: boolean;
};

/** Common stages with starter bodies (Compass shows the same templates). */
export const STAGE_TEMPLATES: Record<string, string> = {
  $match: "{ }",
  $project: "{ _id: 0 }",
  $group: '{ _id: "$field", count: { $sum: 1 } }',
  $sort: "{ _id: 1 }",
  $limit: "10",
  $skip: "0",
  $unwind: '"$field"',
  $lookup: '{ from: "other", localField: "a", foreignField: "b", as: "joined" }',
  $addFields: "{ }",
  $set: "{ }",
  $unset: '"field"',
  $count: '"count"',
  $facet: "{ }",
  $bucket: '{ groupBy: "$field", boundaries: [0, 10, 100], default: "other" }',
  $sortByCount: '"$field"',
  $replaceRoot: '{ newRoot: "$field" }',
  $sample: "{ size: 10 }",
  $out: '"collection"',
  $merge: '{ into: "collection" }',
};

export const STAGE_OPS = Object.keys(STAGE_TEMPLATES);

let seq = 0;
export function newStage(op = "$match"): PipelineStage {
  seq += 1;
  return {
    id: `s${Date.now().toString(36)}${seq}`,
    op,
    body: STAGE_TEMPLATES[op] ?? "{ }",
    enabled: true,
  };
}

export class StageError extends Error {
  constructor(
    message: string,
    public index: number,
  ) {
    super(message);
  }
}

/** Builds the enabled stages up to and including `upto` (all when omitted). */
export function buildPipeline(stages: PipelineStage[], upto?: number): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const last = upto ?? stages.length - 1;
  for (let i = 0; i <= last && i < stages.length; i++) {
    const s = stages[i];
    if (!s.enabled) continue;
    try {
      out.push({ [s.op]: parseMongoLiteral(s.body) });
    } catch (e) {
      throw new StageError(`Stage ${i + 1} (${s.op}): ${e instanceof Error ? e.message : String(e)}`, i);
    }
  }
  return out;
}

/** Stages from a pipeline (e.g. pasted JSON) back into editable rows. */
export function stagesFromPipeline(pipeline: unknown[]): PipelineStage[] {
  return pipeline.map((p) => {
    const obj = (p ?? {}) as Record<string, unknown>;
    const op = Object.keys(obj)[0] ?? "$match";
    return { ...newStage(op), body: toShellText(obj[op]) };
  });
}

export function pipelineToShell(coll: string, stages: PipelineStage[]): string {
  const body = toShellText(buildPipeline(stages));
  const ref = /^[A-Za-z_$][\w$]*$/.test(coll) ? `db.${coll}` : `db.getCollection(${JSON.stringify(coll)})`;
  return `${ref}.aggregate(${body})`;
}

export function moveStage(stages: PipelineStage[], from: number, to: number): PipelineStage[] {
  if (to < 0 || to >= stages.length || from === to) return stages;
  const next = stages.slice();
  const [s] = next.splice(from, 1);
  next.splice(to, 0, s);
  return next;
}

/** Stages that write; their preview is skipped so editing never mutates data. */
export function isWriteStage(op: string): boolean {
  return op === "$out" || op === "$merge";
}
