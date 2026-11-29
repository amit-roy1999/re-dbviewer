import type { EngineCaps } from "@/lib/engineCaps";

export type PgFlavor = "postgres" | "cockroach" | "yugabyte" | "redshift";

/** Classify a `SELECT version()` string from a Postgres-protocol server. */
export function detectPgFlavor(version: string): PgFlavor {
  if (/CockroachDB/i.test(version)) return "cockroach";
  if (/-YB-/.test(version)) return "yugabyte";
  if (/Redshift/i.test(version)) return "redshift";
  return "postgres";
}

export function pgFlavorLabel(f: PgFlavor): string {
  return { postgres: "PostgreSQL", cockroach: "CockroachDB", yugabyte: "YugabyteDB", redshift: "Redshift" }[f];
}

/** Overrides applied on top of engineCaps("postgres"). */
export function pgFlavorCaps(f: PgFlavor): Partial<EngineCaps> {
  if (f === "cockroach") return { explain: "text" };
  if (f === "redshift") return { explain: "text", explainAnalyze: false };
  return {};
}
