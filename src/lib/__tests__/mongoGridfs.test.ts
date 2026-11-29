import { describe, expect, it } from "vitest";
import { groupBuckets } from "../mongoGridfs";
import { guessContentType } from "../mongoApi";

const c = (name: string) => ({ name, kind: "collection" as const, estimatedCount: 0, gridfs: false });

describe("groupBuckets", () => {
  it("pairs files+chunks and keeps the rest", () => {
    const r = groupBuckets([c("fs.files"), c("fs.chunks"), c("users"), c("a.files"), c("b.chunks")]);
    expect(r.buckets).toEqual(["fs"]);
    expect(r.rest.map((x) => x.name)).toEqual(["users", "a.files", "b.chunks"]);
  });
  it("guesses content type", () => {
    expect(guessContentType("/x/A.PNG")).toBe("image/png");
    expect(guessContentType("/x/a.bin")).toBeUndefined();
  });
});
