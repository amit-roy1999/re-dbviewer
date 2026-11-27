import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import {
  decodeBytes,
  guessFormat,
  listSheets,
  parseFile,
  sniffDelimited,
  type ParseOptions,
} from "@/lib/importParse";
import { resultToXlsxBuffer } from "@/lib/excelExport";

const enc = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
const csvOpts: ParseOptions = {
  format: "csv",
  encoding: "utf-8",
  delimiter: ",",
  quote: '"',
  header: true,
};
const parse = (s: string, o: Partial<ParseOptions> = {}) => parseFile(enc(s), { ...csvOpts, ...o });

describe("guessFormat", () => {
  it("maps extensions", () => {
    expect(guessFormat("/a/b.CSV")).toBe("csv");
    expect(guessFormat("x.txt")).toBe("csv");
    expect(guessFormat("x.tsv")).toBe("tsv");
    expect(guessFormat("x.jsonl")).toBe("ndjson");
    expect(guessFormat("x.json")).toBe("json");
    expect(guessFormat("x.xls")).toBe("xlsx");
  });
});

describe("sniffDelimited", () => {
  it.each([
    [",", "a,b,c\n1,2,3\n4,5,6\n"],
    [";", "a;b;c\n1;2;3\n4;5;6\n"],
    ["\t", "a\tb\tc\n1\t2\t3\n4\t5\t6\n"],
    ["|", "a|b|c\n1|2|3\n4|5|6\n"],
  ])("detects %j", (d, sample) => {
    expect(sniffDelimited(sample).delimiter).toBe(d);
  });
  it("ignores delimiters inside quotes", () => {
    expect(sniffDelimited('a;b\n"x,y,z,w";2\n"p,q,r";3\n').delimiter).toBe(";");
  });
  it("guesses header", () => {
    expect(sniffDelimited("id,name\n1,Ada\n").header).toBe(true);
    expect(sniffDelimited("1,Ada\n2,Bob\n").header).toBe(false);
  });
});

describe("decodeBytes", () => {
  it("strips a UTF-8 BOM", () => {
    const b = new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0x62]).buffer;
    expect(decodeBytes(b, "windows-1252")).toEqual({ text: "ab", bomEncoding: "utf-8", lossy: false });
  });
  it("decodes UTF-16LE with a BOM regardless of the chosen encoding", () => {
    const s = "héllo";
    const u = new DataView(new ArrayBuffer(2 + s.length * 2));
    u.setUint16(0, 0xfeff, true);
    [...s].forEach((c, i) => u.setUint16(2 + i * 2, c.charCodeAt(0), true));
    const r = decodeBytes(u.buffer, "utf-8");
    expect(r.text).toBe(s);
    expect(r.bomEncoding).toBe("utf-16le");
  });
  it("decodes UTF-16BE with a BOM", () => {
    const u = new DataView(new ArrayBuffer(4));
    u.setUint16(0, 0xfeff, false);
    u.setUint16(2, 0x41, false);
    expect(decodeBytes(u.buffer, "utf-8").text).toBe("A");
  });
  it("flags invalid UTF-8 as lossy; windows-1252 decodes cleanly", () => {
    const b = new Uint8Array([0x63, 0x61, 0x66, 0xe9]).buffer;
    expect(decodeBytes(b, "utf-8").lossy).toBe(true);
    expect(decodeBytes(b, "windows-1252")).toMatchObject({ text: "café", lossy: false });
  });
});

describe("parseFile csv", () => {
  it("handles quoted delimiter, newline and doubled quote", async () => {
    const t = await parse('id,note\n1,"a,b"\n2,"line1\nline2"\n3,"say ""hi"""\n');
    expect(t.columns).toEqual(["id", "note"]);
    expect(t.rows).toEqual([
      ["1", "a,b"],
      ["2", "line1\nline2"],
      ["3", 'say "hi"'],
    ]);
  });
  it("handles CRLF and a trailing newline", async () => {
    const t = await parse("a,b\r\n1,2\r\n3,4\r\n");
    expect(t.rows).toEqual([
      ["1", "2"],
      ["3", "4"],
    ]);
  });
  it("keeps empty cells as empty strings", async () => {
    expect((await parse("a,b\n1,\n")).rows).toEqual([["1", ""]]);
  });
  it("pads short and truncates long rows with line-numbered warnings", async () => {
    const t = await parse("a,b\n1\n1,2,3\n");
    expect(t.rows).toEqual([
      ["1", ""],
      ["1", "2"],
    ]);
    expect(t.warnings[0]).toContain("Line 2");
    expect(t.warnings[1]).toContain("Line 3");
  });
  it("renames duplicate and empty header names", async () => {
    const t = await parse("id,id,,name\n1,2,3,4\n");
    expect(t.columns).toEqual(["id", "id_2", "column_3", "name"]);
    expect(t.warnings.length).toBe(2);
  });
  it("names columns column_n without a header", async () => {
    const t = await parse("1,Ada\n2,Bob\n", { header: false });
    expect(t.columns).toEqual(["column_1", "column_2"]);
    expect(t.rows).toHaveLength(2);
  });
  it("strips a UTF-8 BOM from the first header", async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("id,n\n1,a\n")]);
    const t = await parseFile(bytes.buffer, csvOpts);
    expect(t.columns).toEqual(["id", "n"]);
  });
  it("parses tsv", async () => {
    const t = await parse("a\tb\n1\t2\n", { format: "tsv", delimiter: "\t" });
    expect(t.rows).toEqual([["1", "2"]]);
  });
  it("progress reaches 1", async () => {
    const seen: number[] = [];
    const big = "a,b\n" + "1,2\n".repeat(12000);
    await parseFile(enc(big), csvOpts, (f) => seen.push(f));
    expect(seen.length).toBeGreaterThan(1);
    expect(seen[seen.length - 1]).toBe(1);
  });
  it("aborting stops parseFile", async () => {
    const big = "a,b\n" + "1,2\n".repeat(12000);
    const ac = new AbortController();
    ac.abort();
    await expect(parseFile(enc(big), csvOpts, undefined, ac.signal)).rejects.toThrow(/cancelled/i);
    const ac2 = new AbortController();
    const p = parseFile(enc(big), csvOpts, () => ac2.abort(), ac2.signal);
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("parseFile json / ndjson", () => {
  const j = (format: "json" | "ndjson"): Partial<ParseOptions> => ({ format });
  it("unions keys and stringifies nested values", async () => {
    const t = await parse(
      JSON.stringify([{ a: 1, b: { x: 1 } }, { a: null, c: [1, 2], d: true }]),
      j("json"),
    );
    expect(t.columns).toEqual(["a", "b", "c", "d"]);
    expect(t.rows).toEqual([
      ["1", '{"x":1}', null, null],
      [null, null, "[1,2]", "true"],
    ]);
  });
  it("reads ndjson with a blank line", async () => {
    const t = await parse('{"a":1}\n\n{"a":2,"b":"x"}\n', j("ndjson"));
    expect(t.columns).toEqual(["a", "b"]);
    expect(t.rows).toEqual([
      ["1", null],
      ["2", "x"],
    ]);
  });
  it("reports the bad ndjson line", async () => {
    await expect(parse('{"a":1}\n{bad\n', j("ndjson"))).rejects.toThrow(/line 2/i);
  });
  it("rejects non-array json", async () => {
    await expect(parse('{"a":1}', j("json"))).rejects.toThrow(/array of objects/);
  });
});

describe("parseFile xlsx", () => {
  const buf = resultToXlsxBuffer(
    { columns: ["id", "name"], rows: [[1, "Ada"], [2, "Grace"]], rowsAffected: null },
    "People",
  );
  it("lists sheets", () => {
    expect(listSheets(buf)).toEqual(["People"]);
  });
  it("round-trips as strings", async () => {
    const t = await parseFile(buf, { ...csvOpts, format: "xlsx" });
    expect(t.columns).toEqual(["id", "name"]);
    expect(t.rows).toEqual([
      ["1", "Ada"],
      ["2", "Grace"],
    ]);
  });
  it("selects a sheet and supports header=false", async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["a"], [1]]), "One");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["x", "y"], ["p", "q"]]), "Two");
    const b = XLSX.write(wb, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
    expect(listSheets(b)).toEqual(["One", "Two"]);
    const t = await parseFile(b, { ...csvOpts, format: "xlsx", sheet: "Two" });
    expect(t.columns).toEqual(["x", "y"]);
    const nh = await parseFile(b, { ...csvOpts, format: "xlsx", sheet: "Two", header: false });
    expect(nh.columns).toEqual(["column_1", "column_2"]);
    expect(nh.rows).toEqual([["x", "y"], ["p", "q"]]);
    await expect(parseFile(b, { ...csvOpts, format: "xlsx", sheet: "Nope" })).rejects.toThrow(/not found/);
  });
});
