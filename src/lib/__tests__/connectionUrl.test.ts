import { describe, expect, it } from "vitest";
import { buildConnectionUrl, parseConnectionUrl } from "@/lib/connectionUrl";

describe("connectionUrl", () => {
  it("parses mysql URL", () => {
    const p = parseConnectionUrl("mysql://root:secret@127.0.0.1:3306/demo");
    expect(p.engine).toBe("mysql");
    expect(p.config.host).toBe("127.0.0.1");
    expect(p.config.port).toBe(3306);
    expect(p.config.database).toBe("demo");
    expect(p.config.user).toBe("root");
  });

  it("parses sqlite path", () => {
    expect(parseConnectionUrl("/tmp/x.db").config.path).toBe("/tmp/x.db");
  });

  it("round-trips build", () => {
    const url = buildConnectionUrl("postgres", {
      host: "localhost",
      port: 5432,
      user: "u",
      password: "p",
      database: "db",
    });
    expect(url).toMatch(/^postgresql:/);
    expect(parseConnectionUrl(url).config.database).toBe("db");
  });
});

describe("connectionUrl mongodb / redis", () => {
  it("parses mongodb URL with query options", () => {
    const p = parseConnectionUrl(
      "mongodb://app:p%40ss@db1:27018,db2:27019/shop?authSource=admin&replicaSet=rs0&tls=true&tlsAllowInvalidCertificates=true&directConnection=true",
    );
    expect(p.engine).toBe("mongodb");
    expect(p.config.host).toBe("db1");
    expect(p.config.port).toBe(27018);
    expect(p.config.user).toBe("app");
    expect(p.config.password).toBe("p@ss");
    expect(p.config.database).toBe("shop");
    expect(p.config.authSource).toBe("admin");
    expect(p.config.replicaSet).toBe("rs0");
    expect(p.config.sslMode).toBe("require");
    expect(p.config.tlsAllowInvalid).toBe(true);
    expect(p.config.directConnection).toBe(true);
  });

  it("parses mongodb+srv without a port", () => {
    const p = parseConnectionUrl("mongodb+srv://u:p@cluster0.abc.mongodb.net/app");
    expect(p.engine).toBe("mongodb");
    expect(p.config.srv).toBe(true);
    expect(p.config.port ?? null).toBeNull();
    expect(p.config.host).toBe("cluster0.abc.mongodb.net");
  });

  it("round-trips mongodb builds", () => {
    const url = buildConnectionUrl("mongodb", {
      host: "localhost",
      port: 27017,
      user: "root",
      password: "redev",
      database: "re_dbviewer",
      authSource: "admin",
    });
    expect(url).toMatch(/^mongodb:\/\//);
    const back = parseConnectionUrl(url).config;
    expect(back.authSource).toBe("admin");
    expect(back.database).toBe("re_dbviewer");
    expect(buildConnectionUrl("mongodb", { host: "c.example.net", srv: true })).toMatch(/^mongodb\+srv:\/\/c\.example\.net/);
  });

  it("parses redis db index and rediss TLS", () => {
    const p = parseConnectionUrl("rediss://default:pw@cache:6380/3");
    expect(p.engine).toBe("redis");
    expect(p.config.dbIndex).toBe(3);
    expect(p.config.sslMode).toBe("require");
    expect(p.config.port).toBe(6380);
  });
});

describe("connectionUrl postgres TLS params", () => {
  const url =
    "postgresql://u:p@db:5432/app?sslmode=verify-full&sslrootcert=%2Fc%2Fca.pem&sslcert=%2Fc%2Fcert.pem&sslkey=%2Fc%2Fkey.pem";

  it("maps sslmode / sslrootcert / sslcert / sslkey into the config", () => {
    const { config } = parseConnectionUrl(url);
    expect(config).toMatchObject({
      sslMode: "verify-full",
      sslCa: "/c/ca.pem",
      sslCert: "/c/cert.pem",
      sslKey: "/c/key.pem",
    });
  });

  it("round-trips and never encodes SSH settings", () => {
    const { engine, config } = parseConnectionUrl(url);
    const out = buildConnectionUrl(engine, { ...config, sshHost: "bastion", sshUser: "me" });
    expect(parseConnectionUrl(out).config).toMatchObject({ sslCa: "/c/ca.pem", sslKey: "/c/key.pem" });
    expect(out).not.toMatch(/ssh|bastion/i);
  });
});

import { defaultPort } from "@/lib/connectionUrl";

describe("duckdb / clickhouse urls", () => {
  it("duckdb paths", () => {
    expect(parseConnectionUrl("duckdb:///tmp/a.duckdb")).toEqual({ engine: "duckdb", config: { path: "/tmp/a.duckdb" } });
    expect(parseConnectionUrl("duckdb://").config.path).toBe("");
    expect(parseConnectionUrl("duckdb::memory:").engine).toBe("duckdb");
    expect(parseConnectionUrl("/data/x.duckdb").engine).toBe("duckdb");
    expect(parseConnectionUrl("/data/x.db").engine).toBe("sqlite");
    expect(buildConnectionUrl("duckdb", { path: "/tmp/a.duckdb" })).toBe("duckdb:///tmp/a.duckdb");
    expect(buildConnectionUrl("duckdb", {})).toBe("duckdb://");
  });
  it("clickhouse", () => {
    const p = parseConnectionUrl("clickhouse://default:pw@127.0.0.1/app_demo");
    expect(p.engine).toBe("clickhouse");
    expect(p.config).toMatchObject({ host: "127.0.0.1", port: 8123, user: "default", password: "pw", database: "app_demo", sslMode: null });
    const s = parseConnectionUrl("clickhouses://h/db");
    expect(s.config).toMatchObject({ port: 8443, sslMode: "require" });
    expect(defaultPort("clickhouse", true)).toBe(8443);
    expect(buildConnectionUrl("clickhouse", { host: "h", sslMode: "require", database: "db" })).toBe("clickhouses://h:8443/db");
    expect(buildConnectionUrl("clickhouse", { host: "h" })).toBe("clickhouse://h:8123");
  });
});
