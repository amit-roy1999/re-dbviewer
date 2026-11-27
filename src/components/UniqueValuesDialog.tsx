import { useEffect, useMemo, useState } from "react";
import { Copy, Filter, Loader2 } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ColumnCopyDialog } from "@/components/ColumnCopyDialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { IconTip } from "@/components/ui/tooltip";
import { copyText } from "@/lib/clipboard";
import { formatCellDisplay } from "@/lib/cellFormat";
import { notify } from "@/lib/notify";
import type { UniqueValue } from "@/types";

type Props = {
  open: boolean;
  onClose: () => void;
  column: string;
  load: () => Promise<UniqueValue[]>;
  onAddFilter?: (value: unknown) => void;
  engine?: string;
};

const CAP = 1000;

export function UniqueValuesDialog({ open, onClose, column, load, onAddFilter, engine }: Props) {
  const [rows, setRows] = useState<UniqueValue[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [customOpen, setCustomOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setRows([]);
    setTruncated(false);
    setError(null);
    setSearch("");
    setLoading(true);
    load()
      .then((res) => {
        if (!live) return;
        setTruncated(res.length > CAP);
        setRows(res.slice(0, CAP));
      })
      .catch((e: unknown) => {
        if (live) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load only when (re)opened
  }, [open]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) =>
      (r.value == null ? "null" : formatCellDisplay(r.value)).toLowerCase().includes(q),
    );
  }, [rows, search]);

  const copy = async (text: string, msg: string) => {
    try {
      await copyText(text);
      notify.success(msg);
    } catch (e) {
      notify.error(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
        <DialogContent className="sm:max-w-2xl" data-testid="unique-values-dialog">
          <DialogHeader>
            <DialogTitle>Unique values — {column}</DialogTitle>
            <DialogDescription className="sr-only">
              Distinct values of column {column} with their counts.
            </DialogDescription>
          </DialogHeader>

          {loading ? (
            <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Running query…
            </div>
          ) : error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : (
            <>
              <Input
                data-testid="unique-values-search"
                aria-label="Search values"
                placeholder="Search values"
                className="text-xs md:text-xs"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <div className="max-h-80 overflow-auto rounded border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="text-xs">Value</TableHead>
                      <TableHead className="w-24 text-right text-xs">Count</TableHead>
                      <TableHead className="w-20" />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {shown.map((r, i) => (
                      <TableRow key={i} data-testid="unique-value-row">
                        <TableCell className="max-w-0 truncate font-mono text-xs">
                          {r.value == null ? (
                            <span className="italic text-muted-foreground">NULL</span>
                          ) : (
                            formatCellDisplay(r.value)
                          )}
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">
                          {r.count}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-1">
                            <IconTip label="Copy">
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label="Copy value"
                                onClick={() => void copy(formatCellDisplay(r.value), "Copied")}
                              >
                                <Copy />
                              </Button>
                            </IconTip>
                            {onAddFilter ? (
                              <IconTip label="Add as filter">
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label="Add as filter"
                                  data-testid="unique-add-filter"
                                  onClick={() => {
                                    onAddFilter(r.value);
                                    onClose();
                                  }}
                                >
                                  <Filter />
                                </Button>
                              </IconTip>
                            ) : null}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          )}

          <DialogFooter className="items-center sm:justify-between">
            <span className="text-xs text-muted-foreground">
              {rows.length} unique values{truncated ? ` · Showing first ${CAP}` : ""}
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                data-testid="unique-copy-all"
                disabled={!rows.length}
                onClick={() =>
                  void copy(
                    rows.map((r) => formatCellDisplay(r.value)).join("\n"),
                    `Copied ${rows.length} values`,
                  )
                }
              >
                Copy all
              </Button>
              <Button variant="outline" disabled={!rows.length} onClick={() => setCustomOpen(true)}>
                Custom copy…
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ColumnCopyDialog
        open={customOpen}
        onClose={() => setCustomOpen(false)}
        column={column}
        values={rows.map((r) => r.value)}
        engine={engine}
      />
    </>
  );
}
