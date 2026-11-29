import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  BarChart3,
  Bot,
  CalendarClock,
  Dices,
  GitBranch,
  GitCompare,
  Hammer,
  Network,
  NotebookPen,
  RefreshCw,
  Server,
  Sigma,
  Table2,
  Truck,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toggleTheme } from "@/lib/theme";
import {
  editCopy,
  editCut,
  editPaste,
  editRedo,
  editUndo,
} from "@/lib/clipboard";
import {
  UI_ZOOM_STEP,
  bumpUiZoom,
  resetUiZoom,
} from "@/lib/preferences";
import { useWorkspaceActions } from "@/lib/workspaceActions";
import { cn } from "@/lib/utils";
import type { ToolId } from "@/components/tools/ToolsHost";
import { AppLogo } from "@/components/AppLogo";
import { engineCaps, engineFamily } from "@/lib/engineCaps";

type Props = {
  connected: boolean;
  onDisconnect: () => void;
  onNewWindow: () => void;
  onPreferences: () => void;
  onShortcuts?: () => void;
  onScheduler?: () => void;
  onMcp?: () => void;
  onCommandPalette?: () => void;
  /** Open an admin / modeling tool dialog for the front connection. */
  onTool?: (tool: ToolId) => void;
  /** Front connection engine; hides SQL-only items for MongoDB / Redis. */
  engine?: string;
};

const ico = "text-muted-foreground";
const I = ({ icon: Icon }: { icon: LucideIcon }) => (
  <Icon aria-hidden className={ico} />
);

const TOOL_ICONS: Record<string, LucideIcon> = {
  eer: Network,
  compare: GitCompare,
  dataCompare: Table2,
  schemaSync: RefreshCw,
  migrate: Truck,
  fakeData: Dices,
  visualize: BarChart3,
  vqb: Hammer,
  pivot: Sigma,
  notebook: NotebookPen,
};

const menuBtn =
  "h-7 rounded-sm px-2.5 text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring hover:bg-muted hover:text-foreground data-[state=open]:bg-muted data-[state=open]:text-foreground";

export function AppMenuBar({
  connected,
  onDisconnect,
  onNewWindow,
  onPreferences,
  onShortcuts,
  onScheduler,
  onMcp,
  onCommandPalette,
  onTool,
  engine,
}: Props) {
  const actions = useWorkspaceActions();
  const family = engineFamily(engine);
  const sql = family === "sql";
  const ws = connected && actions != null;
  async function exitApp() {
    const win = getCurrentWindow();
    try {
      await win.destroy();
    } catch {
      try {
        await win.close();
      } catch {
        // last resort in non-tauri preview
        window.close();
      }
    }
  }

  return (
    <header className="flex h-8 shrink-0 items-center gap-0.5 border-b border-border bg-card px-2">
      <AppLogo className="mr-1" />

      <DropdownMenu>
        <DropdownMenuTrigger
          data-testid="menubar-file"
          className={cn(menuBtn)}
        >
          File
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-52">
          <DropdownMenuItem onSelect={onNewWindow}>
            New Window
            <DropdownMenuShortcut>Ctrl+Shift+N</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.newQueryTab()}
          >
            {sql ? "New Query Tab" : "New Console Tab"}
            <DropdownMenuShortcut>Ctrl+T</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.closeActiveTab()}
          >
            Close Tab
            <DropdownMenuShortcut>Ctrl+W</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
{sql ? (
            <>
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.openSqlFile()}
          >
            Open SQL…
            <DropdownMenuShortcut>Ctrl+O</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.saveSqlFile()}
          >
            Save
            <DropdownMenuShortcut>Ctrl+S</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.saveSqlFileAs()}
          >
            Save As…
            <DropdownMenuShortcut>Ctrl+Shift+S</DropdownMenuShortcut>
          </DropdownMenuItem>
            </>
          ) : null}
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.exportQueryCsv()}
          >
            Export Result CSV…
          </DropdownMenuItem>
          {family !== "document" ? (
            <DropdownMenuItem
              data-testid="menu-visualize-result"
              disabled={!ws}
              onSelect={() => actions?.visualizeResult?.()}
            >
              Visualize Result…
            </DropdownMenuItem>
          ) : null}
          {family === "document" ? (
            <DropdownMenuItem
              disabled={!ws}
              onSelect={() => actions?.importExport?.()}
            >
              Import / Export Collection…
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
{sql ? (
            <>
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.dumpSchema()}
          >
            Dump Schema SQL…
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.dumpTables()}
          >
            Dump Selected Tables…
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.restoreSql()}
          >
            Restore SQL File…
          </DropdownMenuItem>
            </>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onPreferences}>
            Preferences…
            <DropdownMenuShortcut>Ctrl+,</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.reconnect()}
          >
            Reconnect
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!connected}
            onClick={() => {
              if (connected) onDisconnect();
            }}
          >
            Disconnect
            <DropdownMenuShortcut>Ctrl+Shift+Q</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              void exitApp();
            }}
          >
            Exit
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <DropdownMenu>
        <DropdownMenuTrigger className={cn(menuBtn)}>Edit</DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="min-w-44"
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
{sql ? (
            <>
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.formatSql()}
          >
            Format SQL
            <DropdownMenuShortcut>Ctrl+Shift+F</DropdownMenuShortcut>
          </DropdownMenuItem>
            </>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!ws} onSelect={editUndo}>
            Undo
            <DropdownMenuShortcut>Ctrl+Z</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!ws} onSelect={editRedo}>
            Redo
            <DropdownMenuShortcut>Ctrl+Y</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void editCut()}>
            Cut
            <DropdownMenuShortcut>Ctrl+X</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void editCopy()}>
            Copy
            <DropdownMenuShortcut>Ctrl+C</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void editPaste()}>
            Paste
            <DropdownMenuShortcut>Ctrl+V</DropdownMenuShortcut>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <DropdownMenu>
        <DropdownMenuTrigger className={cn(menuBtn)}>Query</DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-48">
{sql ? (
            <>
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.runScript()}
          >
            Run Script (all statements)
            <DropdownMenuShortcut>Ctrl+Shift+Enter</DropdownMenuShortcut>
          </DropdownMenuItem>
            </>
          ) : null}
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.stopQuery()}
          >
            Stop
          </DropdownMenuItem>
{sql ? (
            <>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.beginTx()}
          >
            Begin Transaction
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.commitTx()}
          >
            Commit
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.rollbackTx()}
          >
            Rollback
          </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      <DropdownMenu>
        <DropdownMenuTrigger
          data-testid="menubar-view"
          className={cn(menuBtn)}
        >
          View
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-44">
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.toggleHistory()}
          >
            Toggle History
          </DropdownMenuItem>
{sql ? (
            <>
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.toggleSnippets()}
          >
            Toggle Snippets
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.toggleHelp()}
          >
            Toggle Context Help
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!ws || !actions?.toggleResultsPane}
            onSelect={() => actions?.toggleResultsPane?.()}
          >
            Toggle results pane (bottom/right)
          </DropdownMenuItem>
            </>
          ) : null}
          <DropdownMenuItem onSelect={() => onCommandPalette?.()}>
            Command palette…
            <DropdownMenuShortcut>Ctrl+K</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.globalSearch()}
          >
            Search Data…
            <DropdownMenuShortcut>Ctrl+Shift+H</DropdownMenuShortcut>
          </DropdownMenuItem>
{sql ? (
            <>
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.inspectTable()}
          >
            Inspect Table…
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.schemaInspector()}
          >
            Schema Inspector…
          </DropdownMenuItem>
            </>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              bumpUiZoom(UI_ZOOM_STEP);
            }}
          >
            Zoom in
            <DropdownMenuShortcut>Ctrl++</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              bumpUiZoom(-UI_ZOOM_STEP);
            }}
          >
            Zoom out
            <DropdownMenuShortcut>Ctrl+-</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              resetUiZoom();
            }}
          >
            Reset zoom
            <DropdownMenuShortcut>Ctrl+0</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onPreferences}>
            Preferences…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onShortcuts?.()}>
            Keyboard shortcuts…
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              toggleTheme();
            }}
          >
            Toggle theme
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <DropdownMenu>
        <DropdownMenuTrigger
          data-testid="menubar-tools"
          className={cn(menuBtn)}
        >
          Tools
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-48">
          <DropdownMenuItem onSelect={() => onScheduler?.()}>
            <I icon={CalendarClock} />
            Scheduler…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onMcp?.()}>
            <I icon={Bot} />
            MCP server…
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.openGitScripts?.()}
          >
            <I icon={GitBranch} />
            Git: Scripts…
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!ws}
            onSelect={() => actions?.openServerAdmin()}
          >
            <I icon={Server} />
            {sql ? "Server Admin (Workbench Administration)…" : "Server Admin…"}
          </DropdownMenuItem>
          {sql
            ? (
                [
                  ["eer", "EER Diagram / Forward Engineer…"],
                  ["compare", "Schema Compare…"],
                  ["dataCompare", "Data Compare…"],
                  ["schemaSync", "Schema Sync…"],
                  ["migrate", "Migration Wizard…"],
                  ["fakeData", "Fake Data Factory…"],
                  ["visualize", "Visualize Data…"],
                  ["vqb", "Visual Query Builder…"],
                  ["pivot", "Pivot / Crosstab…"],
                  ["notebook", "Query Notebook…"],
                ] as const
              )
                .filter(([id]) => id !== "fakeData" || engineCaps(engine).fakeData)
                .map(([id, label]) => (
                <DropdownMenuItem
                  key={id}
                  disabled={!connected}
                  onSelect={() => onTool?.(id)}
                >
                  <I icon={TOOL_ICONS[id]} />
                  {label}
                </DropdownMenuItem>
              ))
            : null}
          {family === "document" ? (
            <DropdownMenuItem
              disabled={!ws}
              onSelect={() => actions?.openAggregation?.()}
            >
              <I icon={Workflow} />
              Aggregation Pipeline Builder…
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
}
