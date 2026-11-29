import { cn } from "@/lib/utils";
import { Suspense, lazy } from "react";
import type { SavedConnection } from "@/types";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { VisualQueryBuilder } from "@/components/tools/VisualQueryBuilder";

const AdminPanel = lazy(() =>
  import("@/components/tools/AdminPanel").then((m) => ({ default: m.AdminPanel })),
);
const EerDiagram = lazy(() =>
  import("@/components/tools/EerDiagram").then((m) => ({ default: m.EerDiagram })),
);
const SchemaCompare = lazy(() =>
  import("@/components/tools/SchemaCompare").then((m) => ({ default: m.SchemaCompare })),
);
const MigrationWizard = lazy(() =>
  import("@/components/tools/MigrationWizard").then((m) => ({ default: m.MigrationWizard })),
);
const FakeDataFactory = lazy(() =>
  import("@/components/tools/FakeDataFactory").then((m) => ({ default: m.FakeDataFactory })),
);
const DataCompare = lazy(() =>
  import("@/components/tools/DataCompare").then((m) => ({ default: m.DataCompare })),
);
const SchemaDataSync = lazy(() =>
  import("@/components/tools/SchemaDataSync").then((m) => ({ default: m.SchemaDataSync })),
);
const PivotTool = lazy(() =>
  import("@/components/tools/PivotTool").then((m) => ({ default: m.PivotTool })),
);
const QueryNotebook = lazy(() =>
  import("@/components/tools/QueryNotebook").then((m) => ({ default: m.QueryNotebook })),
);
const VisualizeData = lazy(() =>
  import("@/components/tools/VisualizeData").then((m) => ({ default: m.VisualizeData })),
);

export type ToolId =
  | "admin"
  | "eer"
  | "compare"
  | "dataCompare"
  | "schemaSync"
  | "migrate"
  | "fakeData"
  | "visualize"
  | "vqb"
  | "pivot"
  | "notebook";

const TITLES: Record<ToolId, string> = {
  admin: "Server Admin",
  eer: "EER Diagram",
  compare: "Schema Compare",
  dataCompare: "Data Compare",
  schemaSync: "Schema Sync",
  migrate: "Migration Wizard",
  fakeData: "Fake Data Factory",
  visualize: "Visualize Data",
  vqb: "Visual Query Builder",
  pivot: "Pivot / Crosstab",
  notebook: "Query Notebook",
};

/** Full-size dialog hosting the admin/modeling tools; they act on the front connection. */
export function ToolsHost({
  connection,
  tool,
  onClose,
}: {
  connection: SavedConnection | null;
  tool: ToolId | null;
  onClose: () => void;
}) {
  return (
    <Dialog open={tool != null && connection != null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        data-testid={tool ? `tool-host-${tool}` : "tool-host"}
        className={cn("flex! flex-col gap-2 overflow-hidden", tool === "vqb" ? "h-[88vh] max-h-[88vh] sm:max-w-[95vw]" : "h-[88vh] max-h-[88vh] sm:max-w-[min(1200px,94vw)]")}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>
            {tool ? TITLES[tool] : ""}
            {connection ? (
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                {connection.name} ({connection.engine})
              </span>
            ) : null}
          </DialogTitle>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <Suspense fallback={null}>
          {connection && tool === "admin" ? <AdminPanel connection={connection} /> : null}
          {connection && tool === "eer" ? (
            <EerDiagram connection={connection} onClose={onClose} />
          ) : null}
          {connection && tool === "compare" ? <SchemaCompare connection={connection} /> : null}
          {connection && tool === "dataCompare" ? (
            <DataCompare connection={connection} />
          ) : null}
          {connection && tool === "schemaSync" ? (
            <SchemaDataSync connection={connection} />
          ) : null}
          {connection && tool === "migrate" ? <MigrationWizard connection={connection} /> : null}
          {connection && tool === "fakeData" ? (
            <FakeDataFactory connection={connection} />
          ) : null}
          {connection && tool === "visualize" ? (
            <VisualizeData
              connection={connection}
              onMovedToTab={onClose}
            />
          ) : null}
          {connection && tool === "vqb" ? (
            <VisualQueryBuilder connection={connection} onClose={onClose} />
          ) : null}
          {connection && tool === "pivot" ? (
            <PivotTool connection={connection} />
          ) : null}
          {connection && tool === "notebook" ? (
            <QueryNotebook connection={connection} />
          ) : null}
          </Suspense>
        </div>
      </DialogContent>
    </Dialog>
  );
}
