import { describe, expect, it } from "vitest";
import {
  ShellParseError,
  parseMongoLiteral,
  parseMongoObject,
  parseShell,
  toShellInline,
  toShellText,
} from "@/lib/mongoShell";

describe("parseMongoLiteral", () => {
  it("accepts relaxed JSON: unquoted keys, single quotes, trailing commas, comments", () => {
    expect(parseMongoLiteral("{ a: 1, 'b': 'x', \"c\": [1, 2,], // note\n }")).toEqual({
      a: 1,
      b: "x",
      c: [1, 2],
    });
  });

  it("maps mongosh helpers to Extended JSON", () => {
    const v = parseMongoLiteral(
      '{ _id: ObjectId("65A1B2C3D4E5F60718293A4B"), at: ISODate("2026-01-02T00:00:00Z"), d: new Date(0), n: NumberLong("9000000000"), i: NumberInt("7"), p: NumberDecimal("1.50"), re: /ab+c/im, ts: Timestamp(5, 1), k: MinKey, u: undefined }',
    );
    expect(v).toEqual({
      _id: { $oid: "65a1b2c3d4e5f60718293a4b" },
      at: { $date: "2026-01-02T00:00:00.000Z" },
      d: { $date: "1970-01-01T00:00:00.000Z" },
      n: { $numberLong: "9000000000" },
      i: 7,
      p: { $numberDecimal: "1.50" },
      re: { $regularExpression: { pattern: "ab+c", options: "im" } },
      ts: { $timestamp: { t: 5, i: 1 } },
      k: { $minKey: 1 },
      u: null,
    });
  });

  it("parses query operators and negatives", () => {
    expect(parseMongoLiteral("{ age: { $gte: -1.5e2 }, $or: [{ a: true }, { b: null }] }")).toEqual({
      age: { $gte: -150 },
      $or: [{ a: true }, { b: null }],
    });
  });

  it("UUID becomes binary subtype 04", () => {
    expect(parseMongoLiteral('UUID("00112233-4455-6677-8899-aabbccddeeff")')).toEqual({
      $binary: { base64: "ABEiM0RVZneImaq7zN3u/w==", subType: "04" },
    });
  });

  it("reports errors with a position", () => {
    expect(() => parseMongoLiteral("{ a: }")).toThrow(ShellParseError);
    expect(() => parseMongoLiteral('ObjectId("nope")')).toThrow(/24-character/);
    expect(() => parseMongoLiteral("{ a: foo }")).toThrow(/unknown identifier/);
    expect(() => parseMongoLiteral("{ a: 1 } x")).toThrow(/trailing/);
    expect(() => parseMongoLiteral("")).toThrow(/empty/);
  });

  it("parseMongoObject treats blank as {} and rejects non-documents", () => {
    expect(parseMongoObject("  ")).toEqual({});
    expect(() => parseMongoObject("[1]", "Filter")).toThrow(/Filter must be a document/);
  });
});

describe("parseShell", () => {
  it("parses find with cursor modifiers", () => {
    const [st] = parseShell('db.users.find({ age: { $gt: 30 } }, { name: 1 }).sort({ age: -1 }).skip(5).limit(10);', "shop");
    expect(st).toEqual({
      kind: "request",
      request: {
        db: "shop",
        coll: "users",
        op: "find",
        args: [{ age: { $gt: 30 } }, { name: 1 }],
        sort: { age: -1 },
        skip: 5,
        limit: 10,
      },
    });
  });

  it("supports getCollection, dotted names, and getSiblingDB", () => {
    const sts = parseShell(
      'db.getCollection("my-coll").countDocuments({})\ndb.fs.files.findOne()\ndb.getSiblingDB("other").orders.drop()',
      "a",
    );
    expect(sts.map((s) => (s.kind === "request" ? [s.request.db, s.request.coll, s.request.op] : null))).toEqual([
      ["a", "my-coll", "countDocuments"],
      ["a", "fs.files", "findOne"],
      ["other", "orders", "drop"],
    ]);
  });

  it("handles use / show and db-level commands", () => {
    const sts = parseShell("use shop\nshow collections\nshow dbs\ndb.runCommand({ ping: 1 })", "test");
    expect(sts[0]).toEqual({ kind: "use", db: "shop" });
    expect(sts[1]).toEqual({ kind: "request", request: { db: "shop", op: "getCollectionNames", args: [] } });
    expect(sts[2]).toEqual({ kind: "showDbs" });
    expect(sts[3]).toEqual({ kind: "request", request: { db: "shop", op: "runCommand", args: [{ ping: 1 }] } });
  });

  it("turns .count() into countDocuments and ignores pretty()", () => {
    const [st] = parseShell("db.orders.find({ status: 'paid' }).pretty().count()", "x");
    expect(st.kind === "request" && st.request.op).toBe("countDocuments");
    expect(st.kind === "request" && st.request.args).toEqual([{ status: "paid" }]);
  });

  it("parses aggregate pipelines", () => {
    const [st] = parseShell('db.orders.aggregate([{ $match: { status: "paid" } }, { $group: { _id: "$userId", n: { $sum: 1 } } }])', "x");
    expect(st.kind === "request" && st.request.args[0]).toHaveLength(2);
  });

  it("rejects unsupported code", () => {
    expect(() => parseShell("db.users.mapReduce()", "x")).toThrow(/unsupported collection method/);
    expect(() => parseShell("var x = 1", "x")).toThrow(/must start with/);
    expect(() => parseShell("   ", "x")).toThrow(/nothing to run/);
    expect(() => parseShell("db.users.find().explain()", "x")).toThrow(/unsupported cursor method/);
  });
});

describe("toShellText", () => {
  it("round-trips Extended JSON through mongosh text", () => {
    const v = {
      _id: { $oid: "65a1b2c3d4e5f60718293a4b" },
      at: { $date: "2026-01-02T00:00:00.000Z" },
      price: { $numberDecimal: "9.99" },
      big: { $numberLong: "9000000000" },
      re: { $regularExpression: { pattern: "^a", options: "i" } },
      "odd key": [1, { x: null }],
      empty: {},
    };
    const text = toShellText(v);
    expect(text).toContain('ObjectId("65a1b2c3d4e5f60718293a4b")');
    expect(text).toContain('"odd key"');
    expect(parseMongoLiteral(text)).toEqual(v);
  });

  it("inline form is a single line", () => {
    expect(toShellInline({ a: [1, 2], b: { c: "x" } })).toBe('{ a: [ 1, 2 ], b: { c: "x" } }');
  });
});
