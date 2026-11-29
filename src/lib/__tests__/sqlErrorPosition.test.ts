import { describe, expect, it } from "vitest";
import { locateSqlError } from "@/lib/sqlErrorPosition";

const cover = (stmt: string, l: { from: number; to: number } | null) =>
  l ? stmt.slice(l.from, l.to) : null;

describe("locateSqlError", () => {
  it("postgres: character position covers the token", () => {
    const stmt = "SELECT * FORM t";
    const l = locateSqlError(
      "postgres",
      'syntax error at or near "FORM" (at character 10)',
      stmt,
    );
    expect(cover(stmt, l)).toBe("FORM");
    expect(l?.message).toBe('syntax error at or near "FORM"');
  });

  it("postgres: counts code points and handles end of input", () => {
    const stmt = "SELECT '😀' FORM t";
    // 😀 is one character but two UTF-16 units; FORM starts at char 12
    const l = locateSqlError("postgres", 'near "FORM" (at character 12)', stmt);
    expect(cover(stmt, l)).toBe("FORM");
    const end = "SELECT * FROM";
    const e = locateSqlError(
      "postgresql",
      "syntax error at end of input (at character 14)",
      end,
    );
    expect(cover(end, e)).toBe("FROM");
  });

  it("postgres: single punctuation char and no position", () => {
    const stmt = "SELECT 1,, 2";
    const l = locateSqlError("postgres", 'near "," (at character 10)', stmt);
    expect(cover(stmt, l)).toBe(",");
    expect(locateSqlError("postgres", "boom", stmt)).toBeNull();
  });

  it("sqlite: byte offset with a multi-byte char before it", () => {
    const stmt = "SELECT 'é' FORM t";
    const l = locateSqlError(
      "sqlite",
      'near "FORM": syntax error (at offset 12)',
      stmt,
    );
    expect(l?.from).toBe(11);
    expect(cover(stmt, l)).toBe("FORM");
  });

  it("sqlite: plain ascii offset and near fallback without offset", () => {
    const stmt = "SELECT * FORM t";
    expect(
      cover(stmt, locateSqlError("sqlite", 'near "FORM": syntax error (at offset 9)', stmt)),
    ).toBe("FORM");
    expect(
      cover(stmt, locateSqlError("sqlite", 'near "FORM": syntax error', stmt)),
    ).toBe("FORM");
    expect(locateSqlError("sqlite", "no such table: x", stmt)).toBeNull();
  });

  it("mysql: near snippet on line 2", () => {
    const stmt = "SELECT *\nFORM t";
    const msg =
      "You have an error in your SQL syntax; check the manual ... near 'FORM t' at line 2";
    expect(cover(stmt, locateSqlError("mysql", msg, stmt))).toBe("FORM");
    expect(cover(stmt, locateSqlError("mariadb", msg, stmt))).toBe("FORM");
  });

  it("mysql: CRLF, escaped quotes, end of input, missing snippet", () => {
    const crlf = "SELECT *\r\nFORM t";
    expect(
      cover(crlf, locateSqlError("mysql", "near 'FORM t' at line 2", crlf)),
    ).toBe("FORM");
    const q = "SELECT 'a'' b' FORM";
    expect(
      cover(q, locateSqlError("mysql", "near 'FORM' at line 1", q)),
    ).toBe("FORM");
    const end = "SELECT * FROM";
    expect(cover(end, locateSqlError("mysql", "near '' at line 1", end))).toBe(
      "FROM",
    );
    const gone = "SELECT 1\nSELECT 2 x";
    expect(
      cover(gone, locateSqlError("mysql", "near 'zzz' at line 2", gone)),
    ).toBe("SELECT 2 x");
  });

  it("mssql: whole line", () => {
    const stmt = "SELECT 1\nFROM t\nWHERE";
    const l = locateSqlError("mssql", "Incorrect syntax on line 3", stmt);
    expect(cover(stmt, l)).toBe("WHERE");
    expect(cover(stmt, locateSqlError("mssql", "Line 2: oops", stmt))).toBe(
      "FROM t",
    );
  });

  it("mssql: near token, with and without line", () => {
    const stmt = "SELECT 1\r\n  FORM t";
    expect(
      cover(
        stmt,
        locateSqlError("mssql", "Incorrect syntax near 'FORM'. on line 2", stmt),
      ),
    ).toBe("FORM");
    expect(
      cover(stmt, locateSqlError("mssql", "Incorrect syntax near 'FORM'.", stmt)),
    ).toBe("FORM");
    expect(cover(stmt, locateSqlError("mssql", "on line 2", stmt))).toBe(
      "FORM t",
    );
  });

  it("returns null for unknown engines, formats and out-of-range lines", () => {
    expect(locateSqlError("redis", "ERR syntax error", "GET")).toBeNull();
    expect(locateSqlError("mssql", "something", "SELECT 1")).toBeNull();
    expect(locateSqlError("mysql", "near 'x' at line 9", "SELECT 1")).toBeNull();
  });
});
