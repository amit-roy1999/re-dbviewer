import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useElapsedSeconds } from "@/components/BusyBar";
import { notify } from "@/lib/notify";
import type { MemoryReport } from "@/lib/redisApi";
import { fmtBytes, type RedisToolProps } from "./RedisInfoPanel";

export default function RedisMemoryPanel({ api, connection, visible, onOpenKey }: RedisToolProps) {
  const [pattern, setPattern] = useState("*");
  const [delimiter, setDelimiter] = useState(":");
  const [running, setRunning] = useState(false);
  const [prog, setProg] = useState<{ scanned: number; total: number } | null>(null);
  const [report, setReport] = useState<MemoryReport | null>(null);
  const cancelRef = useRef<(() => Promise<boolean>) | null>(null);
  const elapsed = useElapsedSeconds(running);
  const allowed = connection.permissions.allowSelect;

  const cancel = () => {
    void cancelRef.current?.().catch(() => {});
  };
  useEffect(() => {
    if (!visible) cancel();
  }, [visible]);
  useEffect(() => cancel, []);

  async function run() {
    setRunning(true);
    setProg(null);
    const job = api.memoryScan({ pattern: pattern.trim() || "*", delimiter }, (e) => {
      if (e.kind === "progress") setProg({ scanned: e.scanned, total: e.total });
    });
    cancelRef.current = job.cancel;
    try {
      setReport(await job.done);
    } catch (e) {
      notify.error(String(e));
    } finally {
      cancelRef.current = null;
      setRunning(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-col gap-3 overflow-auto p-3" data-testid="redis-memory-panel">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!running) void run();
        }}
      >
        <Input value={pattern} onChange={(e) => setPattern(e.target.value)} aria-label="Key pattern" className="h-8 w-48 font-mono text-xs" />
        <Input value={delimiter} onChange={(e) => setDelimiter(e.target.value)} aria-label="Delimiter" className="h-8 w-16 font-mono text-xs" />
        {running ? (
          <Button type="button" size="sm" variant="outline" onClick={cancel}>
            Cancel
          </Button>
        ) : (
          <Button type="submit" size="sm" disabled={!allowed}>
            Analyze
          </Button>
        )}
        {running ? <span className="text-xs text-muted-foreground">{elapsed}s</span> : null}
      </form>
      {running ? (
        prog && prog.total > 0 ? (
          <Progress
            value={Math.min(prog.scanned, prog.total)}
            max={prog.total}
            label="Sampling key sizes"
            detail={`${prog.scanned}/${prog.total}`}
          />
        ) : (
          <Progress indeterminate label="Sampling key sizes" />
        )
      ) : null}
      {report ? (
        <>
          <p className="text-xs text-muted-foreground">
            Scanned {report.scanned} keys{report.truncated ? " (stopped at the key limit; results are partial)" : ""}.
          </p>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Type</TableHead>
                <TableHead>Keys</TableHead>
                <TableHead>Memory</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.byType.map((t) => (
                <TableRow key={t.kind}>
                  <TableCell className="text-xs">{t.kind}</TableCell>
                  <TableCell className="text-xs">{t.count}</TableCell>
                  <TableCell className="text-xs">{fmtBytes(t.bytes)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Prefix</TableHead>
                <TableHead>Keys</TableHead>
                <TableHead>Memory</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.topPrefixes.map((p) => (
                <TableRow key={p.prefix}>
                  <TableCell className="font-mono text-xs">{p.prefix}</TableCell>
                  <TableCell className="text-xs">{p.count}</TableCell>
                  <TableCell className="text-xs">{fmtBytes(p.bytes)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Largest keys</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Memory</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.topKeys.map((k) => (
                <TableRow key={k.key}>
                  <TableCell className="font-mono text-xs">
                    {onOpenKey ? (
                      <Button type="button" variant="link" className="h-auto p-0 font-mono text-xs" onClick={() => onOpenKey(k.key)}>
                        {k.key}
                      </Button>
                    ) : (
                      k.key
                    )}
                  </TableCell>
                  <TableCell className="text-xs">{k.kind}</TableCell>
                  <TableCell className="text-xs">{fmtBytes(k.bytes)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </>
      ) : null}
    </div>
  );
}
