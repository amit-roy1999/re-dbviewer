import type { SavedConnection } from "@/types";
import { MYSQL_INNODB_STATUS_SQL } from "@/lib/adminSqlPg";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { AdminHeader, useSql } from "@/components/admin/MaintenanceView";

export function InnodbStatusView({ connection }: { connection: SavedConnection }) {
  const { result, error, busy, load } = useSql(connection, MYSQL_INNODB_STATUS_SQL);
  const i = result ? result.columns.findIndex((c) => c.toLowerCase() === "status") : -1;
  const text = result && i >= 0 && result.rows.length ? String(result.rows[0][i] ?? "") : "";
  return (
    <div data-testid="innodb-status" className="flex h-full min-h-0 flex-col">
      <AdminHeader title="InnoDB Status" busy={busy} onRefresh={() => void load()} />
      <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error} (needs the PROCESS privilege)</AlertDescription>
          </Alert>
        ) : (
          <pre className="min-h-0 flex-1 overflow-auto rounded-md border border-border bg-muted/30 p-3 font-mono text-xs whitespace-pre">
            {text || (busy ? "Loading…" : "No status returned.")}
          </pre>
        )}
      </div>
    </div>
  );
}
