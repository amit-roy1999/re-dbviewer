import { describe, expect, it } from "vitest";
import { detectPgFlavor, pgFlavorCaps } from "@/lib/pgFlavor";

describe("pgFlavor", () => {
  it("detects flavours", () => {
    expect(detectPgFlavor("PostgreSQL 16.2 on x86_64")).toBe("postgres");
    expect(detectPgFlavor("CockroachDB CCL v24.1.0 (x86_64)")).toBe("cockroach");
    expect(detectPgFlavor("PostgreSQL 11.2-YB-2.20.0.0-b0 on x86_64")).toBe("yugabyte");
    expect(detectPgFlavor("PostgreSQL 8.0.2 on i686 ... Redshift 1.0.1")).toBe("redshift");
  });
  it("caps overrides", () => {
    expect(pgFlavorCaps("postgres")).toEqual({});
    expect(pgFlavorCaps("cockroach").explain).toBe("text");
    expect(pgFlavorCaps("redshift").explainAnalyze).toBe(false);
  });
});
