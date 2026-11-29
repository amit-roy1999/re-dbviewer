import { describe, expect, it } from "vitest";
import { importDbeaver } from "@/lib/importDbeaver";

const sample = JSON.stringify({
  folders: {},
  connections: {
    "pg-1": {
      provider: "postgresql",
      driver: "postgres-jdbc",
      name: "Prod PG",
      favorite: true,
      configuration: {
        host: "db.example.com",
        port: "5433",
        database: "app",
        user: "me",
        password: "SECRET",
        handlers: {
          ssh_tunnel: {
            type: "TUNNEL",
            enabled: true,
            properties: { host: "bastion", port: "2222", user: "ec2", authType: "PUBLIC_KEY", keyPath: "/k", password: "NOPE" },
          },
        },
      },
    },
    "my-1": {
      provider: "mysql",
      driver: "mariadb",
      name: "Maria",
      configuration: { url: "jdbc:mariadb://m.host/shop" },
    },
    "sq-1": { provider: "generic", driver: "sqlite_jdbc", name: "Lite", configuration: { database: "/tmp/a.db" } },
    "mg-1": { provider: "mongodb", driver: "mongo", name: "Mongo", configuration: { url: "mongodb://mh:27018/logs" } },
    "ora-1": { provider: "oracle", driver: "oracle_thin", name: "Ora", configuration: { host: "x" } },
  },
});

describe("importDbeaver", () => {
  const { file, skipped } = importDbeaver(sample);
  const by = (n: string) => file.connections.find((c) => c.name === n)!;

  it("maps postgres with ssh tunnel", () => {
    const c = by("Prod PG");
    expect(c.engine).toBe("postgres");
    expect(c.isFavorite).toBe(true);
    expect(c.config).toMatchObject({ host: "db.example.com", port: 5433, database: "app", user: "me", sshHost: "bastion", sshPort: 2222, sshUser: "ec2", sshKeyPath: "/k", sshAuth: "key" });
  });
  it("maps mariadb from url with default port", () => {
    expect(by("Maria")).toMatchObject({ engine: "mariadb", config: { host: "m.host", port: 3306, database: "shop" } });
  });
  it("maps sqlite and mongodb", () => {
    expect(by("Lite").config.path).toBe("/tmp/a.db");
    expect(by("Mongo")).toMatchObject({ engine: "mongodb", config: { host: "mh", port: 27018, database: "logs" } });
  });
  it("skips unsupported and never imports secrets", () => {
    expect(skipped).toEqual([{ name: "Ora", reason: expect.stringContaining("oracle") }]);
    expect(JSON.stringify(file)).not.toMatch(/SECRET|NOPE|"password"/);
    expect(file.format).toBe("re-dbviewer-connections");
  });
  it("rejects non-DBeaver json", () => {
    expect(() => importDbeaver("{}")).toThrow();
    expect(() => importDbeaver("nope")).toThrow();
  });
});
