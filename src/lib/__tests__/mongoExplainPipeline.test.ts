import { describe, expect, it } from "vitest";
import { summarizeExplain } from "@/lib/mongoExplain";
import {
  StageError,
  buildPipeline,
  isWriteStage,
  moveStage,
  newStage,
  pipelineToShell,
  stagesFromPipeline,
} from "@/lib/mongoPipeline";

describe("summarizeExplain", () => {
  it("reads a classic find plan", () => {
    const s = summarizeExplain({
      queryPlanner: {
        winningPlan: { stage: "FETCH", inputStage: { stage: "IXSCAN", indexName: "email_1" } },
      },
      executionStats: { nReturned: 1, totalKeysExamined: 1, totalDocsExamined: 1, executionTimeMillis: 0 },
    });
    expect(s).toEqual({
      stages: ["FETCH", "IXSCAN"],
      indexes: ["email_1"],
      nReturned: 1,
      keysExamined: 1,
      docsExamined: 1,
      ms: 0,
      collScan: false,
    });
  });

  it("handles SBE queryPlan nesting and aggregate $cursor", () => {
    const s = summarizeExplain({
      stages: [
        {
          $cursor: {
            queryPlanner: { winningPlan: { queryPlan: { stage: "COLLSCAN" } } },
            executionStats: { nReturned: { $numberLong: "40" }, totalDocsExamined: 40 },
          },
        },
      ],
    });
    expect(s.stages).toEqual(["COLLSCAN"]);
    expect(s.collScan).toBe(true);
    expect(s.nReturned).toBe(40);
    expect(s.keysExamined).toBeNull();
  });

  it("is safe on junk", () => {
    expect(summarizeExplain(null).stages).toEqual([]);
  });
});

describe("pipeline", () => {
  it("builds enabled stages up to an index", () => {
    const stages = [
      { ...newStage("$match"), body: "{ status: 'paid' }" },
      { ...newStage("$limit"), body: "5", enabled: false },
      { ...newStage("$project"), body: "{ _id: 0 }" },
    ];
    expect(buildPipeline(stages)).toEqual([{ $match: { status: "paid" } }, { $project: { _id: 0 } }]);
    expect(buildPipeline(stages, 0)).toEqual([{ $match: { status: "paid" } }]);
  });

  it("names the broken stage", () => {
    const stages = [newStage("$match"), { ...newStage("$group"), body: "{ _id: " }];
    try {
      buildPipeline(stages);
      throw new Error("expected failure");
    } catch (e) {
      expect(e).toBeInstanceOf(StageError);
      expect((e as StageError).index).toBe(1);
      expect((e as Error).message).toMatch(/Stage 2 \(\$group\)/);
    }
  });

  it("round-trips through stagesFromPipeline and prints console text", () => {
    const p = [{ $match: { a: 1 } }, { $sort: { b: -1 } }];
    const stages = stagesFromPipeline(p);
    expect(buildPipeline(stages)).toEqual(p);
    expect(pipelineToShell("orders", stages)).toMatch(/^db\.orders\.aggregate\(\[/);
    expect(pipelineToShell("my-coll", stages)).toMatch(/^db\.getCollection\("my-coll"\)/);
  });

  it("moves stages and flags write stages", () => {
    const [a, b] = [newStage("$match"), newStage("$sort")];
    expect(moveStage([a, b], 0, 1)).toEqual([b, a]);
    expect(moveStage([a, b], 0, -1)).toEqual([a, b]);
    expect(isWriteStage("$out")).toBe(true);
    expect(isWriteStage("$match")).toBe(false);
  });
});
