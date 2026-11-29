import { useEffect, useState } from "react";
import type { SavedConnection } from "@/types";
import { runSql } from "@/lib/dbApi";
import { engineCaps } from "@/lib/engineCaps";
import { detectPgFlavor, pgFlavorCaps, pgFlavorLabel } from "@/lib/pgFlavor";
import { cn } from "@/lib/utils";

function versionSql(engine: string) {
  if (engine === "duckdb") return "SELECT version()";
  if (engine === "sqlite") return "SELECT sqlite_version()";
  if (engine === "mssql") return "SELECT @@VERSION";
  return "SELECT VERSION()";
}

/** Engine / host / user / db / version — compact footer strip by default. */
export function SessionInfoStrip({
  connection,
  database,
  className,
  version: versionOverride,
}: {
  connection: SavedConnection;
  /** Known server version; skips the SQL version query (NoSQL engines). */
  version?: string | null;
  /** Overrides config.database (e.g. after USE). */
  database?: string | null;
  className?: string;
}) {
  const [version, setVersion] = useState<string | null>(null);
  const { engine, config } = connection;

  useEffect(() => {
    if (versionOverride !== undefined) return;
    let dead = false;
    runSql(versionSql(engine), connection.id)
      .then((r) => {
        if (!dead) setVersion(String(r.rows[0]?.[0] ?? "").split("\n")[0]);
      })
      .catch(() => {
        if (!dead) setVersion("n/a");
      });
    return () => {
      dead = true;
    };
  }, [engine, connection.id, versionOverride]);

  const where =
    engineCaps(engine).fileBased
      ? config.path || ":memory:"
      : config.socketPath
        ? `socket ${config.socketPath}`
        : `${config.host ?? "localhost"}${config.port ? `:${config.port}` : ""}`;

  const db =
    database?.trim() ||
    (engineCaps(engine).fileBased ? null : config.database);
  const shownVersion = versionOverride !== undefined ? versionOverride : version;
  const flavor = engine === "postgres" && shownVersion ? detectPgFlavor(shownVersion) : "postgres";
  const lacks = Object.keys(pgFlavorCaps(flavor));
  const verNum = shownVersion?.match(/v?\d+(\.\d+)+/)?.[0];
  const parts = [
    engine === "postgres" && flavor !== "postgres"
      ? `PostgreSQL · ${pgFlavorLabel(flavor)}${verNum ? ` ${verNum.startsWith("v") ? verNum : `v${verNum}`}` : ""}`
      : engine,
    where,
    engineCaps(engine).fileBased ? null : config.user,
    db,
    (versionOverride !== undefined ? versionOverride : version) ?? "…",
  ].filter(Boolean) as string[];

  const title =
    parts.join(" · ") +
    (lacks.length ? ` — ${pgFlavorLabel(flavor)} lacks: JSON Explain${flavor === "redshift" ? ", EXPLAIN ANALYZE" : ""}` : "");

  return (
    <div
      className={cn(
        "min-w-0 truncate font-mono text-xs text-muted-foreground",
        className,
      )}
      title={title}
    >
      {parts.map((p, i) => (
        <span key={`${i}-${p}`}>
          {i > 0 ? (
            <span className="text-muted-foreground/40"> · </span>
          ) : null}
          {p}
        </span>
      ))}
    </div>
  );
}
