import { describe, expect, it } from "vitest";
import { GRANT_PRIVS, grantSql, type GrantSpec } from "@/lib/grantSql";

const base: GrantSpec = {
  action: "grant", grantee: "bob", object: "table", schema: "public", names: ["users"],
  privileges: ["select", "INSERT"], withGrantOption: false,
};

describe("grantSql postgres", () => {
  it("grants on a table (privileges normalized to upper case)", () => {
    expect(grantSql("postgres", base)).toBe('GRANT SELECT, INSERT ON TABLE "public"."users" TO "bob"');
  });
  it("WITH GRANT OPTION, revoke ignores it", () => {
    expect(grantSql("postgres", { ...base, withGrantOption: true })).toBe('GRANT SELECT, INSERT ON TABLE "public"."users" TO "bob" WITH GRANT OPTION');
    expect(grantSql("postgres", { ...base, action: "revoke", withGrantOption: true })).toBe('REVOKE SELECT, INSERT ON TABLE "public"."users" FROM "bob"');
  });
  it("one statement per name, quoting weird roles and objects", () => {
    expect(grantSql("postgres", { ...base, grantee: 'r"x', names: ['Weird "Name"', "order"] })).toBe(
      'GRANT SELECT, INSERT ON TABLE "public"."Weird ""Name""" TO "r""x";\nGRANT SELECT, INSERT ON TABLE "public"."order" TO "r""x"',
    );
  });
  it("PUBLIC grantee", () => {
    expect(grantSql("postgres", { ...base, grantee: "public" })).toContain(" TO PUBLIC");
  });
  it("all tables in schema, schema, database, sequence", () => {
    expect(grantSql("postgres", { ...base, object: "allTablesInSchema", names: [], schema: "app" })).toBe(
      'GRANT SELECT, INSERT ON ALL TABLES IN SCHEMA "app" TO "bob"',
    );
    expect(grantSql("postgres", { ...base, object: "schema", names: ["a", "b"], privileges: ["USAGE"] })).toBe(
      'GRANT USAGE ON SCHEMA "a" TO "bob";\nGRANT USAGE ON SCHEMA "b" TO "bob"',
    );
    expect(grantSql("postgres", { ...base, object: "database", names: ["app_demo"], privileges: ["CONNECT", "TEMPORARY"] })).toBe(
      'GRANT CONNECT, TEMPORARY ON DATABASE "app_demo" TO "bob"',
    );
    expect(grantSql("postgres", { ...base, object: "sequence", names: ["users_id_seq"], privileges: ["USAGE", "SELECT"] })).toBe(
      'GRANT USAGE, SELECT ON SEQUENCE "public"."users_id_seq" TO "bob"',
    );
  });
  it("functions with and without argument lists", () => {
    const f = { ...base, object: "function" as const, privileges: ["EXECUTE"] };
    expect(grantSql("postgres", { ...f, names: ["f(int, text)"] })).toBe('GRANT EXECUTE ON FUNCTION "public"."f"(int, text) TO "bob"');
    expect(grantSql("postgres", { ...f, names: ["f()"] })).toBe('GRANT EXECUTE ON FUNCTION "public"."f"() TO "bob"');
    expect(() => grantSql("postgres", { ...f, names: ["f(int); DROP TABLE x"] })).toThrow();
  });
  it("column grants", () => {
    expect(grantSql("postgres", { ...base, privileges: ["SELECT", "UPDATE"], columns: ["id", 'na"me'] })).toBe(
      'GRANT SELECT ("id", "na""me"), UPDATE ("id", "na""me") ON TABLE "public"."users" TO "bob"',
    );
    expect(() => grantSql("postgres", { ...base, privileges: ["DELETE"], columns: ["id"] })).toThrow();
  });
  it("rejects privileges outside GRANT_PRIVS and empty input", () => {
    expect(() => grantSql("postgres", { ...base, privileges: ["SELECT; DROP"] })).toThrow();
    expect(() => grantSql("postgres", { ...base, privileges: ["EXECUTE"] })).toThrow();
    expect(() => grantSql("postgres", { ...base, object: "schema", privileges: ["SELECT"] })).toThrow();
    expect(() => grantSql("postgres", { ...base, privileges: [] })).toThrow();
    expect(() => grantSql("postgres", { ...base, names: [] })).toThrow();
    expect(() => grantSql("postgres", { ...base, grantee: " " })).toThrow();
    expect(() => grantSql("sqlite", base)).toThrow();
  });
});

describe("grantSql mysql", () => {
  const my: GrantSpec = { ...base, schema: "app", grantee: "u", host: "%" };
  it("table grant with account", () => {
    expect(grantSql("mysql", my)).toBe("GRANT SELECT, INSERT ON `app`.`users` TO 'u'@'%'");
    expect(grantSql("mariadb", { ...my, host: undefined })).toBe("GRANT SELECT, INSERT ON `app`.`users` TO 'u'@'%'");
  });
  it("escapes quotes and backslashes in the account, with grant option / revoke", () => {
    expect(grantSql("mysql", { ...my, grantee: "o'brien", host: "10.0.%", withGrantOption: true })).toBe(
      "GRANT SELECT, INSERT ON `app`.`users` TO 'o''brien'@'10.0.%' WITH GRANT OPTION",
    );
    expect(grantSql("mysql", { ...my, action: "revoke", grantee: "a\\b", host: "h" })).toBe(
      "REVOKE SELECT, INSERT ON `app`.`users` FROM 'a\\\\b'@'h'",
    );
  });
  it("database-level and all-tables grants use db.*", () => {
    expect(grantSql("mysql", { ...my, object: "database", names: ["app"], privileges: ["ALL PRIVILEGES"] })).toBe(
      "GRANT ALL PRIVILEGES ON `app`.* TO 'u'@'%'",
    );
    expect(grantSql("mysql", { ...my, object: "allTablesInSchema", names: [], privileges: ["SELECT"] })).toBe(
      "GRANT SELECT ON `app`.* TO 'u'@'%'",
    );
  });
  it("function, columns, weird names", () => {
    expect(grantSql("mysql", { ...my, object: "function", names: ["f"], privileges: ["EXECUTE"] })).toBe(
      "GRANT EXECUTE ON FUNCTION `app`.`f` TO 'u'@'%'",
    );
    expect(grantSql("mysql", { ...my, names: ["we`ird"], privileges: ["SELECT"], columns: ["a"] })).toBe(
      "GRANT SELECT (`a`) ON `app`.`we``ird` TO 'u'@'%'",
    );
  });
  it("rejects sequences, missing database and unknown privileges", () => {
    expect(GRANT_PRIVS.mysql.sequence).toEqual([]);
    expect(() => grantSql("mysql", { ...my, object: "sequence", privileges: ["USAGE"] })).toThrow();
    expect(() => grantSql("mysql", { ...my, schema: undefined })).toThrow();
    expect(() => grantSql("mysql", { ...my, privileges: ["TRUNCATE"] })).toThrow();
  });
});
