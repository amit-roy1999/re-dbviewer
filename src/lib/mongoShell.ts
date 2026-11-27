/**
 * Parser for the mongosh subset the console accepts. Produces requests for the
 * `mongo_command` backend command; values come out as Relaxed Extended JSON so
 * `ObjectId("…")`, `ISODate("…")`, regexes, etc. survive the trip to Rust.
 *
 * Supported:
 *   db.<coll>.<op>(args…)[.sort(…)][.limit(n)][.skip(n)][.projection(…)]
 *   db.getCollection("name").<op>(…)
 *   db.runCommand({…}) · db.adminCommand({…}) · db.getCollectionNames() · db.createCollection("x")
 *   use <db> · show dbs · show collections
 */

export type ShellRequest = {
  db: string;
  op: string;
  coll?: string;
  args: unknown[];
  sort?: unknown;
  projection?: unknown;
  skip?: number;
  limit?: number;
};

export type ShellStatement =
  | { kind: "use"; db: string }
  | { kind: "showDbs" }
  | { kind: "request"; request: ShellRequest };

export const COLLECTION_OPS = [
  "find",
  "findOne",
  "aggregate",
  "countDocuments",
  "estimatedDocumentCount",
  "distinct",
  "insertOne",
  "insertMany",
  "updateOne",
  "updateMany",
  "replaceOne",
  "deleteOne",
  "deleteMany",
  "getIndexes",
  "createIndex",
  "dropIndex",
  "drop",
  "stats",
] as const;

const DB_OPS = ["runCommand", "adminCommand", "getCollectionNames", "createCollection"];
const CURSOR_MODS = ["sort", "limit", "skip", "projection", "pretty", "toArray", "count"];

export class ShellParseError extends Error {
  constructor(
    message: string,
    public pos: number,
  ) {
    super(message);
    this.name = "ShellParseError";
  }
}

// ---------- tokenizer-free recursive descent over the raw text ----------

class Reader {
  pos = 0;
  constructor(public src: string) {}

  fail(msg: string): never {
    throw new ShellParseError(`${msg} at position ${this.pos}`, this.pos);
  }

  skipWs() {
    for (;;) {
      const c = this.src[this.pos];
      if (c === " " || c === "\t" || c === "\n" || c === "\r") {
        this.pos++;
      } else if (c === "/" && this.src[this.pos + 1] === "/") {
        while (this.pos < this.src.length && this.src[this.pos] !== "\n") this.pos++;
      } else if (c === "/" && this.src[this.pos + 1] === "*") {
        const end = this.src.indexOf("*/", this.pos + 2);
        this.pos = end < 0 ? this.src.length : end + 2;
      } else {
        return;
      }
    }
  }

  peek(): string {
    this.skipWs();
    return this.src[this.pos] ?? "";
  }

  eat(ch: string): boolean {
    if (this.peek() === ch) {
      this.pos++;
      return true;
    }
    return false;
  }

  expect(ch: string) {
    if (!this.eat(ch)) this.fail(`expected "${ch}"`);
  }

  ident(): string {
    this.skipWs();
    const m = /^[A-Za-z_$][\w$]*/.exec(this.src.slice(this.pos));
    if (!m) this.fail("expected a name");
    this.pos += m[0].length;
    return m[0];
  }

  atEnd(): boolean {
    this.skipWs();
    while (this.src[this.pos] === ";") {
      this.pos++;
      this.skipWs();
    }
    return this.pos >= this.src.length;
  }

  string(): string {
    const q = this.src[this.pos];
    this.pos++;
    let out = "";
    while (this.pos < this.src.length) {
      const c = this.src[this.pos++];
      if (c === q) return out;
      if (c === "\\") {
        const e = this.src[this.pos++];
        const map: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", "0": "\0" };
        if (e === "u") {
          out += String.fromCharCode(parseInt(this.src.slice(this.pos, this.pos + 4), 16));
          this.pos += 4;
        } else {
          out += map[e] ?? e;
        }
      } else {
        out += c;
      }
    }
    this.fail("unterminated string");
  }

  number(): number {
    const m = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(this.src.slice(this.pos));
    if (!m) this.fail("expected a number");
    this.pos += m[0].length;
    return Number(m[0]);
  }

  regex(): unknown {
    // assumes current char is "/"
    let i = this.pos + 1;
    let inClass = false;
    for (; i < this.src.length; i++) {
      const c = this.src[i];
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === "[") inClass = true;
      else if (c === "]") inClass = false;
      else if (c === "/" && !inClass) break;
      else if (c === "\n") break;
    }
    if (this.src[i] !== "/") this.fail("unterminated regex");
    const pattern = this.src.slice(this.pos + 1, i);
    const flags = /^[a-z]*/.exec(this.src.slice(i + 1))![0];
    this.pos = i + 1 + flags.length;
    return { $regularExpression: { pattern, options: flags.split("").sort().join("") } };
  }

  args(): unknown[] {
    this.expect("(");
    const out: unknown[] = [];
    while (!this.eat(")")) {
      out.push(this.value());
      if (!this.eat(",")) {
        this.expect(")");
        break;
      }
    }
    return out;
  }

  value(): unknown {
    const c = this.peek();
    if (c === "{") return this.object();
    if (c === "[") return this.array();
    if (c === '"' || c === "'") return this.string();
    if (c === "/") return this.regex();
    if (c === "-" || c === "." || /\d/.test(c)) return this.number();
    if (/[A-Za-z_$]/.test(c)) return this.identValue();
    if (!c) this.fail("unexpected end of input");
    this.fail(`unexpected "${c}"`);
  }

  object(): Record<string, unknown> {
    this.expect("{");
    const out: Record<string, unknown> = {};
    while (!this.eat("}")) {
      const c = this.peek();
      let key: string;
      if (c === '"' || c === "'") key = this.string();
      else if (/\d/.test(c)) key = String(this.number());
      else key = this.ident();
      this.expect(":");
      out[key] = this.value();
      if (!this.eat(",")) {
        this.expect("}");
        break;
      }
    }
    return out;
  }

  array(): unknown[] {
    this.expect("[");
    const out: unknown[] = [];
    while (!this.eat("]")) {
      out.push(this.value());
      if (!this.eat(",")) {
        this.expect("]");
        break;
      }
    }
    return out;
  }

  identValue(): unknown {
    const start = this.pos;
    let name = this.ident();
    if (name === "true") return true;
    if (name === "false") return false;
    if (name === "null" || name === "undefined") return null;
    if (name === "Infinity") return { $numberDouble: "Infinity" };
    if (name === "MinKey") return this.optCall({ $minKey: 1 });
    if (name === "MaxKey") return this.optCall({ $maxKey: 1 });
    if (name === "new") name = this.ident();
    if (this.peek() !== "(") {
      this.pos = start;
      this.fail(`unknown identifier "${name}"`);
    }
    const a = this.args();
    return helper(name, a, (m) => {
      this.pos = start;
      this.fail(m);
    });
  }

  optCall(v: unknown): unknown {
    if (this.peek() === "(") this.args();
    return v;
  }
}

function hexToBase64(hex: string): string {
  const clean = hex.replace(/-/g, "");
  let bin = "";
  for (let i = 0; i < clean.length; i += 2) {
    bin += String.fromCharCode(parseInt(clean.slice(i, i + 2), 16));
  }
  return btoa(bin);
}

function helper(name: string, a: unknown[], fail: (m: string) => never): unknown {
  const s0 = a[0];
  switch (name) {
    case "ObjectId": {
      if (a.length === 0) return { $oid: randomObjectId() };
      if (typeof s0 !== "string" || !/^[0-9a-fA-F]{24}$/.test(s0)) {
        fail("ObjectId needs a 24-character hex string");
      }
      return { $oid: (s0 as string).toLowerCase() };
    }
    case "ISODate":
    case "Date": {
      const d = a.length === 0 ? new Date() : new Date(s0 as string | number);
      if (Number.isNaN(d.getTime())) fail(`invalid date: ${String(s0)}`);
      return { $date: d.toISOString() };
    }
    case "NumberLong":
    case "Long":
      return { $numberLong: String(s0 ?? 0) };
    case "NumberInt":
    case "Int32":
      return Math.trunc(Number(s0 ?? 0));
    case "NumberDecimal":
    case "Decimal128":
      return { $numberDecimal: String(s0 ?? 0) };
    case "Double":
      return Number(s0 ?? 0);
    case "UUID": {
      if (typeof s0 !== "string" || !/^[0-9a-fA-F-]{32,36}$/.test(s0)) {
        fail("UUID needs a hex string");
      }
      return { $binary: { base64: hexToBase64(s0 as string), subType: "04" } };
    }
    case "BinData":
      return { $binary: { base64: String(a[1] ?? ""), subType: Number(s0 ?? 0).toString(16).padStart(2, "0") } };
    case "Timestamp":
      return { $timestamp: { t: Number(s0 ?? 0), i: Number(a[1] ?? 0) } };
    case "RegExp":
      return { $regularExpression: { pattern: String(s0 ?? ""), options: String(a[1] ?? "") } };
    default:
      return fail(`unsupported helper ${name}()`);
  }
}

function randomObjectId(): string {
  const ts = Math.floor(Date.now() / 1000).toString(16).padStart(8, "0");
  let rest = "";
  for (let i = 0; i < 16; i++) rest += Math.floor(Math.random() * 16).toString(16);
  return ts + rest;
}

/** Parses one mongosh-style literal (relaxed JSON with helpers) into Extended JSON. */
export function parseMongoLiteral(text: string): unknown {
  const r = new Reader(text);
  if (!r.peek()) throw new ShellParseError("empty input", 0);
  const v = r.value();
  if (!r.atEnd()) r.fail("unexpected trailing input");
  return v;
}

/** Like `parseMongoLiteral` but requires a document; empty text means `{}`. */
export function parseMongoObject(text: string, what = "value"): Record<string, unknown> {
  if (!text.trim()) return {};
  const v = parseMongoLiteral(text);
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    throw new ShellParseError(`${what} must be a document like { field: value }`, 0);
  }
  return v as Record<string, unknown>;
}

function parseStatement(r: Reader, db: string): ShellStatement {
  const first = r.ident();
  if (first === "use") {
    const name = r.ident();
    return { kind: "use", db: name };
  }
  if (first === "show") {
    const what = r.ident();
    if (what === "dbs" || what === "databases") return { kind: "showDbs" };
    if (what === "collections" || what === "tables") {
      return { kind: "request", request: { db, op: "getCollectionNames", args: [] } };
    }
    r.fail(`unsupported "show ${what}"`);
  }
  if (first !== "db") r.fail('statements must start with "db.", "use" or "show"');
  r.expect(".");
  let name = r.ident();
  while (name === "getSiblingDB") {
    const a = r.args();
    if (typeof a[0] !== "string") r.fail("getSiblingDB needs a database name");
    db = a[0] as string;
    r.expect(".");
    name = r.ident();
  }
  if (DB_OPS.includes(name) && r.peek() === "(") {
    return { kind: "request", request: { db, op: name, args: r.args() } };
  }
  let coll: string;
  if (name === "getCollection") {
    const a = r.args();
    if (typeof a[0] !== "string") r.fail("getCollection needs a name");
    coll = a[0] as string;
    r.expect(".");
    name = r.ident();
  } else {
    // collection names may contain dots: db.fs.files.find()
    coll = name;
    r.expect(".");
    name = r.ident();
    while (r.peek() === ".") {
      coll += `.${name}`;
      r.pos++;
      name = r.ident();
    }
  }
  if (!(COLLECTION_OPS as readonly string[]).includes(name)) {
    r.fail(`unsupported collection method ${name}()`);
  }
  const req: ShellRequest = { db, coll, op: name, args: r.args() };
  while (r.eat(".")) {
    const mod = r.ident();
    if (!CURSOR_MODS.includes(mod)) r.fail(`unsupported cursor method ${mod}()`);
    const a = r.args();
    if (mod === "sort") req.sort = a[0];
    else if (mod === "projection") req.projection = a[0];
    else if (mod === "limit") req.limit = Number(a[0]);
    else if (mod === "skip") req.skip = Number(a[0]);
    else if (mod === "count") {
      req.op = "countDocuments";
      req.args = req.args.slice(0, 1);
    }
  }
  return { kind: "request", request: req };
}

/** Parses all statements in the console text. */
export function parseShell(text: string, db: string): ShellStatement[] {
  const r = new Reader(text);
  const out: ShellStatement[] = [];
  let current = db;
  while (!r.atEnd()) {
    const st = parseStatement(r, current);
    if (st.kind === "use") current = st.db;
    out.push(st);
  }
  if (!out.length) throw new ShellParseError("nothing to run", 0);
  return out;
}

// ---------- printing values back as mongosh text ----------

const IDENT_RE = /^[A-Za-z_$][\w$]*$/;

function wrapper(v: Record<string, unknown>): string | null {
  const keys = Object.keys(v);
  if (keys.length !== 1) return null;
  const k = keys[0];
  const x = v[k];
  if (k === "$oid" && typeof x === "string") return `ObjectId(${JSON.stringify(x)})`;
  if (k === "$date") {
    if (typeof x === "string") return `ISODate(${JSON.stringify(x)})`;
    if (x && typeof x === "object" && "$numberLong" in x) {
      const ms = Number((x as { $numberLong: string }).$numberLong);
      return `ISODate(${JSON.stringify(new Date(ms).toISOString())})`;
    }
  }
  if (k === "$numberDecimal") return `NumberDecimal(${JSON.stringify(String(x))})`;
  if (k === "$numberLong") return `NumberLong(${JSON.stringify(String(x))})`;
  if (k === "$regularExpression" && x && typeof x === "object") {
    const re = x as { pattern: string; options: string };
    return `/${re.pattern}/${re.options}`;
  }
  if (k === "$timestamp" && x && typeof x === "object") {
    const t = x as { t: number; i: number };
    return `Timestamp(${t.t}, ${t.i})`;
  }
  if (k === "$minKey") return "MinKey";
  if (k === "$maxKey") return "MaxKey";
  return null;
}

/** Pretty mongosh text for an Extended JSON value (inverse of `parseMongoLiteral`). */
export function toShellText(v: unknown, indent = 2, depth = 0): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v !== "object") return String(v);
  const pad = " ".repeat(indent * (depth + 1));
  const end = " ".repeat(indent * depth);
  if (Array.isArray(v)) {
    if (!v.length) return "[]";
    return `[\n${v.map((x) => pad + toShellText(x, indent, depth + 1)).join(",\n")}\n${end}]`;
  }
  const o = v as Record<string, unknown>;
  const w = wrapper(o);
  if (w) return w;
  const keys = Object.keys(o);
  if (!keys.length) return "{}";
  return `{\n${keys
    .map((k) => `${pad}${IDENT_RE.test(k) ? k : JSON.stringify(k)}: ${toShellText(o[k], indent, depth + 1)}`)
    .join(",\n")}\n${end}}`;
}

/** One-line mongosh text, used in grid cells and pipeline previews. */
export function toShellInline(v: unknown): string {
  return toShellText(v, 0).replace(/\n/g, " ");
}
