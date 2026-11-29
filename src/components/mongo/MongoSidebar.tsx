import { IconTip } from "@/components/ui/tooltip";
import { useMemo, useState } from "react";
import { groupBuckets } from "@/lib/mongoGridfs";
import { ChevronDown, ChevronRight, Database, Eye, FileBox, Folder, Plus, RefreshCw, Table2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import type { MongoCollection, MongoDatabase } from "@/lib/mongoApi";
import { cn } from "@/lib/utils";

export type CollectionAction =
  | "open"
  | "structure"
  | "indexes"
  | "aggregate"
  | "rename"
  | "drop"
  | "export"
  | "import"
  | "stats"
  | "watch";

type Props = {
  databases: MongoDatabase[];
  collections: Record<string, MongoCollection[] | undefined>;
  expanded: Set<string>;
  activeDb: string;
  activeColl: string | null;
  canDdl: boolean;
  onToggleDb: (db: string) => void;
  onRefresh: () => void;
  onCollection: (action: CollectionAction, db: string, coll: MongoCollection) => void;
  onCreateCollection: (db: string) => void;
  onCreateDatabase: () => void;
  onDropDatabase: (db: string) => void;
  onDbStats: (db: string) => void;
  onBucket?: (db: string, bucket: string) => void;
  onNewBucket?: (db: string) => void;
  onWatchDb?: (db: string) => void;
};

function fmtBytes(n: number) {
  if (!n) return "";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${u[i]}`;
}

function CollIcon({ c }: { c: MongoCollection }) {
  if (c.kind === "view") return <Eye className="size-3.5 shrink-0 text-muted-foreground" />;
  if (c.gridfs) return <FileBox className="size-3.5 shrink-0 text-muted-foreground" />;
  return <Table2 className="size-3.5 shrink-0 text-muted-foreground" />;
}

export function MongoSidebar({
  databases,
  collections,
  expanded,
  activeDb,
  activeColl,
  canDdl,
  onToggleDb,
  onRefresh,
  onCollection,
  onCreateCollection,
  onCreateDatabase,
  onDropDatabase,
  onDbStats,
  onBucket,
  onNewBucket,
  onWatchDb,
}: Props) {
  const [q, setQ] = useState("");
  const [showRaw, setShowRaw] = useState(false);
  const needle = q.trim().toLowerCase();
  const visible = useMemo(
    () =>
      databases.filter(
        (d) =>
          !needle ||
          d.name.toLowerCase().includes(needle) ||
          (collections[d.name] ?? []).some((c) => c.name.toLowerCase().includes(needle)),
      ),
    [databases, collections, needle],
  );

  return (
    <aside className="flex h-full min-h-0 flex-col border-r border-border bg-card" data-testid="mongo-sidebar">
      <div className="flex shrink-0 items-center gap-1 border-b border-border p-1.5">
        <Input
          className="h-7 text-xs"
          placeholder="Filter databases / collections"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <IconTip label="Refresh"><Button aria-label="Refresh" size="icon-xs" variant="ghost" onClick={onRefresh}>
          <RefreshCw />
        </Button></IconTip>
        {canDdl ? (
          <IconTip label="Create database"><Button aria-label="Create database" size="icon-xs" variant="ghost" onClick={onCreateDatabase}>
            <Plus />
          </Button></IconTip>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-auto py-1 text-xs">
        {visible.map((d) => {
          const open = expanded.has(d.name) || !!needle;
          const match = (n: string) => !needle || n.toLowerCase().includes(needle) || d.name.toLowerCase().includes(needle);
          const grouped = groupBuckets(collections[d.name] ?? []);
          const buckets = grouped.buckets.filter(match);
          const colls = (showRaw ? (collections[d.name] ?? []) : grouped.rest).filter((c) => match(c.name));
          return (
            <div key={d.name}>
              <ContextMenu>
                <ContextMenuTrigger asChild>
                  <button
                    type="button"
                    data-testid={`mongo-db-${d.name}`}
                    className={cn(
                      "flex w-full items-center gap-1 px-2 py-0.5 text-left hover:bg-muted",
                      d.name === activeDb && "font-medium",
                    )}
                    onClick={() => onToggleDb(d.name)}
                  >
                    {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                    <Database className="size-3.5 text-muted-foreground" />
                    <span className="truncate">{d.name}</span>
                    <span className="ml-auto text-xs text-muted-foreground">{fmtBytes(d.sizeOnDisk)}</span>
                  </button>
                </ContextMenuTrigger>
                <ContextMenuContent className="w-48">
                  <ContextMenuItem onSelect={() => onDbStats(d.name)}>Database stats</ContextMenuItem>
                  <ContextMenuItem onSelect={() => onWatchDb?.(d.name)}>Watch changes</ContextMenuItem>
                  <ContextMenuItem onSelect={() => setShowRaw((v) => !v)}>
                    {showRaw ? "Hide raw collections" : "Show raw collections"}
                  </ContextMenuItem>
                  {canDdl ? (
                    <>
                      <ContextMenuItem onSelect={() => onCreateCollection(d.name)}>Create collection…</ContextMenuItem>
                      <ContextMenuItem onSelect={() => onNewBucket?.(d.name)}>New bucket…</ContextMenuItem>
                      <ContextMenuSeparator />
                      <ContextMenuItem className="text-destructive" onSelect={() => onDropDatabase(d.name)}>
                        Drop database…
                      </ContextMenuItem>
                    </>
                  ) : null}
                </ContextMenuContent>
              </ContextMenu>
              {open ? (
                <div className="pl-4">
                  {collections[d.name] === undefined ? (
                    <div className="px-2 py-0.5 text-muted-foreground">Loading…</div>
                  ) : colls.length === 0 && buckets.length === 0 ? (
                    <div className="flex items-center gap-1 px-2 py-0.5 text-muted-foreground">
                      <Folder className="size-3.5" /> empty
                    </div>
                  ) : (
                    <>
                    {buckets.length ? (
                      <div className="px-2 pt-0.5 text-xs uppercase tracking-wide text-muted-foreground" data-testid={`mongo-buckets-${d.name}`}>
                        GridFS buckets
                      </div>
                    ) : null}
                    {buckets.map((b) => (
                      <button
                        key={`bucket:${b}`}
                        type="button"
                        data-testid={`mongo-bucket-${d.name}.${b}`}
                        className="flex w-full items-center gap-1.5 px-2 py-0.5 text-left hover:bg-muted"
                        title={`${d.name} GridFS bucket ${b}`}
                        onClick={() => onBucket?.(d.name, b)}
                      >
                        <FileBox className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="truncate">{b}</span>
                      </button>
                    ))}
                    {colls.map((c) => (
                      <ContextMenu key={c.name}>
                        <ContextMenuTrigger asChild>
                          <button
                            type="button"
                            data-testid={`mongo-coll-${d.name}.${c.name}`}
                            className={cn(
                              "flex w-full items-center gap-1.5 px-2 py-0.5 text-left hover:bg-muted",
                              d.name === activeDb && c.name === activeColl && "bg-muted",
                            )}
                            title={`${d.name}.${c.name} (${c.kind})`}
                            onClick={() => onCollection("open", d.name, c)}
                          >
                            <CollIcon c={c} />
                            <span className="truncate">{c.name}</span>
                            {c.estimatedCount != null ? (
                              <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                                {c.estimatedCount.toLocaleString()}
                              </span>
                            ) : null}
                          </button>
                        </ContextMenuTrigger>
                        <ContextMenuContent className="w-48">
                          <ContextMenuItem onSelect={() => onCollection("open", d.name, c)}>Open documents</ContextMenuItem>
                          <ContextMenuItem onSelect={() => onCollection("aggregate", d.name, c)}>Aggregate…</ContextMenuItem>
                          <ContextMenuItem onSelect={() => onCollection("structure", d.name, c)}>Schema</ContextMenuItem>
                          <ContextMenuItem onSelect={() => onCollection("indexes", d.name, c)}>Indexes</ContextMenuItem>
                          <ContextMenuItem onSelect={() => onCollection("stats", d.name, c)}>Stats</ContextMenuItem>
                          <ContextMenuItem onSelect={() => onCollection("watch", d.name, c)}>Watch changes</ContextMenuItem>
                          <ContextMenuSeparator />
                          <ContextMenuItem onSelect={() => onCollection("export", d.name, c)}>Export…</ContextMenuItem>
                          {c.kind !== "view" ? (
                            <ContextMenuItem onSelect={() => onCollection("import", d.name, c)}>Import…</ContextMenuItem>
                          ) : null}
                          {canDdl ? (
                            <>
                              <ContextMenuSeparator />
                              <ContextMenuItem onSelect={() => onCollection("rename", d.name, c)}>Rename…</ContextMenuItem>
                              <ContextMenuItem className="text-destructive" onSelect={() => onCollection("drop", d.name, c)}>
                                Drop…
                              </ContextMenuItem>
                            </>
                          ) : null}
                        </ContextMenuContent>
                      </ContextMenu>
                    ))}
                    </>
                  )}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
