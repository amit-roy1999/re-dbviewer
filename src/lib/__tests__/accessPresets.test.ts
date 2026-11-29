import { describe, expect, it } from "vitest";
import { ACCESS_PRESETS, describeAccess } from "@/lib/accessPresets";
import { FULL_PERMISSIONS } from "@/types";

describe("describeAccess", () => {
  it("names the presets", () => {
    expect(describeAccess(FULL_PERMISSIONS)).toBe("Full access");
    expect(describeAccess(ACCESS_PRESETS[1].permissions)).toBe("Read/write, no DDL");
    expect(describeAccess(ACCESS_PRESETS[2].permissions)).toBe("Read-only");
  });
  it("describes custom and empty sets", () => {
    const none = { ...ACCESS_PRESETS[2].permissions, allowSelect: false };
    expect(describeAccess({ ...none, allowSelect: true, allowInsert: true })).toBe(
      "Custom: SELECT, INSERT",
    );
    expect(describeAccess({ ...none, allowDdl: true })).toBe("Custom: DDL");
    expect(describeAccess(none)).toBe("No access");
  });
});
