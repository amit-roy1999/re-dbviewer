import { describe, expect, it } from "vitest";
import { listSheets, queryResultFromXlsx, resultToXlsxBuffer } from "@/lib/excelExport";

describe("excelExport", () => {
  it("round-trips query result through xlsx", () => {
    const buf = resultToXlsxBuffer({
      columns: ["id", "name"],
      rows: [
        [1, "Ada"],
        [2, "Grace"],
      ],
      rowsAffected: null,
    });
    expect(buf.byteLength).toBeGreaterThan(100);
    const back = queryResultFromXlsx(buf);
    expect(back.columns).toEqual(["id", "name"]);
    expect(back.rows).toHaveLength(2);
    expect(String(back.rows[0][1])).toBe("Ada");
  });

  it("lists sheets and reads a named sheet", () => {
    const buf = resultToXlsxBuffer({ columns: ["a"], rows: [["x"]], rowsAffected: null }, "Data");
    expect(listSheets(buf)).toEqual(["Data"]);
    expect(queryResultFromXlsx(buf, "Data").rows).toEqual([["x"]]);
    expect(() => queryResultFromXlsx(buf, "Missing")).toThrow(/not found/);
  });
});
