import type { ColumnInfo } from "@/types";
import type { TableRef } from "@/lib/vqb/model";

/** A table reachable in the query (root or join step); `target` set for a polymorphic-owner morph target. */
export type ScopeStep = { step: "root" | string; label: string; table: TableRef; target?: string; columns: ColumnInfo[] };
