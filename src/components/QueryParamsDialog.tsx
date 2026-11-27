import { useEffect, useMemo, useState } from "react";
import { ChevronRight, TriangleAlert } from "lucide-react";
import {
  type ParamType,
  type ParamValue,
  substituteParams,
  validateParam,
} from "@/lib/sqlParams";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export type QueryParamsRequest = {
  names: string[];
  initial: Record<string, ParamValue>;
  engine: string;
  /** Statements, for the preview. */
  stmts: string[];
  confirmLabel: string; // "Run" | "Run script" | "Explain" | "Export…"
};

const TYPES: [ParamType, string][] = [
  ["auto", "Auto"],
  ["text", "Text"],
  ["number", "Number"],
  ["boolean", "Boolean"],
  ["list", "List"],
  ["raw", "Raw SQL"],
];
const DEFAULT: ParamValue = { type: "auto", value: "", isNull: false };

export function QueryParamsDialog({
  request,
  onSubmit,
  onCancel,
}: {
  request: QueryParamsRequest | null;
  onSubmit: (values: Record<string, ParamValue>) => void;
  onCancel: () => void;
}) {
  const [values, setValues] = useState<Record<string, ParamValue>>({});

  useEffect(() => {
    if (!request) return;
    const v: Record<string, ParamValue> = {};
    for (const n of request.names) v[n] = { ...DEFAULT, ...request.initial[n] };
    setValues(v);
  }, [request]);

  const errors = useMemo(() => {
    const e: Record<string, string | null> = {};
    if (!request) return e;
    for (const n of request.names) {
      const v = values[n];
      e[n] = v && !v.isNull ? validateParam(v) : null;
    }
    return e;
  }, [request, values]);

  const preview = useMemo(() => {
    if (!request) return "";
    try {
      return request.stmts
        .map((s) => substituteParams(s, values, request.engine))
        .join(";\n");
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }, [request, values]);

  if (!request) return <></>;
  const ready = request.names.every((n) => values[n]);
  const invalid = !ready || request.names.some((n) => errors[n]);
  const anyRaw = request.names.some((n) => values[n]?.type === "raw");
  const patch = (n: string, p: Partial<ParamValue>) =>
    setValues((s) => ({ ...s, [n]: { ...s[n], ...p } }));
  const submit = () => {
    if (!invalid) onSubmit(values);
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onCancel()}>
      <DialogContent
        className="gap-3 sm:max-w-xl"
        data-testid="query-params-dialog"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          const el = document.querySelector<HTMLInputElement>(
            '[data-testid^="param-value-"]',
          );
          el?.focus();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
            e.preventDefault();
            submit();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle className="text-sm font-semibold">Query parameters</DialogTitle>
          <DialogDescription className="text-xs">
            {request.names.length} parameter{request.names.length === 1 ? "" : "s"} in
            this statement
          </DialogDescription>
        </DialogHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="text-xs">Name</TableHead>
              <TableHead className="text-xs">Type</TableHead>
              <TableHead className="text-xs">Value</TableHead>
              <TableHead className="text-xs">NULL</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {request.names.map((n) => {
              const v = values[n] ?? DEFAULT;
              return (
                <TableRow key={n}>
                  <TableCell className="align-top font-mono text-xs">:{n}</TableCell>
                  <TableCell className="align-top">
                    <NativeSelect
                      aria-label={`Type of ${n}`}
                      data-testid={`param-type-${n}`}
                      value={v.type}
                      onChange={(e) => patch(n, { type: e.target.value as ParamType })}
                    >
                      {TYPES.map(([t, l]) => (
                        <option key={t} value={t}>
                          {l}
                        </option>
                      ))}
                    </NativeSelect>
                  </TableCell>
                  <TableCell className="align-top">
                    <Input
                      aria-label={`Value of ${n}`}
                      data-testid={`param-value-${n}`}
                      className="h-8 font-mono text-xs"
                      value={v.value}
                      disabled={v.isNull}
                      aria-invalid={!!errors[n]}
                      onChange={(e) => patch(n, { value: e.target.value })}
                    />
                    {errors[n] ? (
                      <div className="mt-1 text-xs text-destructive">{errors[n]}</div>
                    ) : null}
                  </TableCell>
                  <TableCell className="align-top">
                    <Switch
                      aria-label={`NULL for ${n}`}
                      data-testid={`param-null-${n}`}
                      checked={v.isNull}
                      onCheckedChange={(c) => patch(n, { isNull: c })}
                    />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        <Collapsible>
          <CollapsibleTrigger className="group flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
            <ChevronRight className="size-3 transition-transform group-data-[state=open]:rotate-90" />
            Preview SQL
          </CollapsibleTrigger>
          <CollapsibleContent>
            <pre
              data-testid="param-preview"
              className="mt-1 max-h-40 overflow-auto rounded-md border border-border bg-muted p-2 font-mono text-xs whitespace-pre-wrap"
            >
              {preview}
            </pre>
          </CollapsibleContent>
        </Collapsible>
        {anyRaw ? (
          <Alert className="border-amber-500/50 text-amber-600 dark:text-amber-400">
            <TriangleAlert />
            <AlertDescription className="text-xs">
              Raw values are inserted as typed SQL.
            </AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter>
          <Button size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            size="sm"
            data-testid="param-submit"
            disabled={invalid}
            onClick={submit}
          >
            {request.confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
