import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Search, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { IconTip } from "@/components/ui/tooltip";
import { AdminTable } from "@/components/tools/AdminTable";
import { runSql, type TableEntry } from "@/lib/dbApi";
import { notify } from "@/lib/notify";
import type { QueryResult, TableDetails } from "@/types";
import {
  type Constant, type DiscriminatorPreset, type KeyPair, type MorphTarget, type RelationKind, type SqlEngine,
  type TableRef, type VirtualRelation, newId, refKey, tableRefOf, validateRelation,
} from "@/lib/vqb/model";
import { presetValue, suggestPivots } from "@/lib/vqb/relations";
import { distinctValuesSql, relationSampleSql } from "@/lib/vqb/sqlgen";

export type RelationDialogProps = {
  open: boolean;
  engine: SqlEngine;
  connectionId: string;
  tables: TableEntry[];
  details(ref: TableRef): Promise<TableDetails>;
  initial: Partial<VirtualRelation> | null;
  onSave(r: VirtualRelation): Promise<void>;
  onClose(): void;
};

const KINDS: { kind: RelationKind; label: string; hint: string }[] = [
  { kind: "many-to-one", label: "Many-to-one", hint: "Laravel belongsTo · Rails belongs_to · Django ForeignKey" },
  { kind: "one-to-one", label: "One-to-one", hint: "Laravel hasOne · Rails has_one · Django OneToOneField" },
  { kind: "one-to-many", label: "One-to-many", hint: "Laravel hasMany · Rails has_many · Django reverse FK" },
  { kind: "many-to-many", label: "Many-to-many (pivot)", hint: "Laravel belongsToMany · Rails habtm · Django ManyToManyField" },
  { kind: "through", label: "Through", hint: "Laravel hasOneThrough/hasManyThrough · Rails has_many :through" },
  { kind: "polymorphic-owner", label: "Polymorphic owner", hint: "Laravel morphTo · Rails belongs_to polymorphic · Django GenericForeignKey" },
  { kind: "polymorphic-children", label: "Polymorphic children", hint: "Laravel morphOne/morphMany · Rails has_many as: · Django GenericRelation" },
  { kind: "polymorphic-many-to-many", label: "Polymorphic many-to-many", hint: "Laravel morphToMany/morphedByMany" },
];
const PRESETS: { id: DiscriminatorPreset; label: string }[] = [
  { id: "laravel-class", label: "Laravel class (App\\Models\\Product)" },
  { id: "singular", label: "Singular alias (product)" },
  { id: "table-name", label: "Table name (products)" },
  { id: "qualified-table-name", label: "Qualified table name (public.products)" },
  { id: "custom", label: "Custom" },
];
const OPS: Constant["op"][] = ["eq", "ne", "is_null", "is_not_null", "in"];
const ONE_HOP: RelationKind[] = ["many-to-one", "one-to-one", "one-to-many", "polymorphic-children"];
const VIA: RelationKind[] = ["many-to-many", "through", "polymorphic-many-to-many"];

type Draft = {
  name: string; description: string; kind: RelationKind;
  from: TableRef | null; to: TableRef | null; via: TableRef | null;
  keys: KeyPair[]; fromKeys: KeyPair[]; toKeys: KeyPair[];
  typeColumn: string; valueType: "string" | "number"; idColumns: string[];
  targets: MorphTarget[]; value: string; preset: DiscriminatorPreset; namespace: string;
  constraints: Constant[];
};

const blank = (): KeyPair => ({ from: "", to: "" });

function toDraft(i: Partial<VirtualRelation> | null, tables: TableEntry[]): Draft {
  const m = i?.morph;
  return {
    name: i?.name ?? "", description: i?.description ?? "", kind: i?.kind ?? "many-to-one",
    from: i?.from ?? (tables[0] ? tableRefOf(tables[0]) : null), to: i?.to ?? null, via: i?.via?.table ?? null,
    keys: i?.keys?.length ? i.keys : [blank()],
    fromKeys: i?.via?.fromKeys?.length ? i.via.fromKeys : [blank()],
    toKeys: i?.via?.toKeys?.length ? i.via.toKeys : [blank()],
    typeColumn: m?.typeColumn ?? "", valueType: m?.valueType ?? "string", idColumns: m?.idColumns?.length ? m.idColumns : [""],
    targets: m?.targets ?? [], value: m?.value ?? "", preset: m?.preset ?? "custom", namespace: m?.namespace ?? "App\\Models\\",
    constraints: i?.constraints ?? [],
  };
}

/** Draft → relation (only the fields the kind uses). */
function build(d: Draft, id: string): VirtualRelation | null {
  if (!d.from) return null;
  const r: VirtualRelation = { version: 1, id, name: d.name.trim(), kind: d.kind, from: d.from };
  if (d.description.trim()) r.description = d.description.trim();
  const owner = d.kind === "polymorphic-owner";
  if (!owner) { if (!d.to) return null; r.to = d.to; }
  if (ONE_HOP.includes(d.kind)) r.keys = d.keys;
  if (VIA.includes(d.kind)) {
    if (!d.via) return null;
    r.via = { table: d.via, fromKeys: d.fromKeys, toKeys: d.toKeys };
  }
  if (d.kind.startsWith("polymorphic")) {
    r.morph = { typeColumn: d.typeColumn, valueType: d.valueType, preset: d.preset };
    if (d.preset === "laravel-class") r.morph.namespace = d.namespace;
    if (owner) { r.morph.idColumns = d.idColumns; r.morph.targets = d.targets; } else r.morph.value = d.value;
  }
  if (d.constraints.length) r.constraints = d.constraints;
  return r;
}

function TableSelect({ id, label, value, tables, onChange, testId }: {
  id: string; label: string; value: TableRef | null; tables: TableEntry[]; onChange(t: TableRef): void; testId?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={id} className="text-xs">{label}</Label>
      <NativeSelect id={id} data-testid={testId} value={value ? refKey(value) : ""}
        onChange={(e) => { const t = tables.map(tableRefOf).find((x) => refKey(x) === e.target.value); if (t) onChange(t); }}>
        <option value="" disabled>Select table…</option>
        {tables.map((t) => { const r = tableRefOf(t); return <option key={refKey(r)} value={refKey(r)}>{refKey(r)}</option>; })}
      </NativeSelect>
    </div>
  );
}

function ColSelect({ label, value, cols, onChange, testId }: {
  label: string; value: string; cols: string[]; onChange(v: string): void; testId?: string;
}) {
  return (
    <NativeSelect aria-label={label} data-testid={testId} value={value} onChange={(e) => onChange(e.target.value)} className="min-w-0 flex-1">
      <option value="" disabled>{label}</option>
      {value && !cols.includes(value) && <option value={value}>{value}</option>}
      {cols.map((c) => <option key={c} value={c}>{c}</option>)}
    </NativeSelect>
  );
}

function KeyRows({ rows, setRows, fromCols, toCols, fromLabel, toLabel, tid, addTid }: {
  rows: KeyPair[]; setRows(r: KeyPair[]): void; fromCols: string[]; toCols: string[];
  fromLabel: string; toLabel: string; tid: string; addTid?: string;
}) {
  const set = (i: number, patch: Partial<KeyPair>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="flex flex-col gap-1.5">
      {rows.map((r, i) => (
        <div key={i} className="flex items-center gap-2">
          <ColSelect label={fromLabel} value={r.from} cols={fromCols} onChange={(v) => set(i, { from: v })} testId={`${tid}-from-${i}`} />
          <span aria-hidden className="text-xs text-muted-foreground">=</span>
          <ColSelect label={toLabel} value={r.to} cols={toCols} onChange={(v) => set(i, { to: v })} testId={`${tid}-to-${i}`} />
          {rows.length > 1 && (
            <IconTip label="Remove key"><Button variant="ghost" size="icon-sm" aria-label="Remove key" onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 /></Button></IconTip>
          )}
        </div>
      ))}
      <Button variant="ghost" size="xs" className="self-start" data-testid={addTid} onClick={() => setRows([...rows, blank()])}><Plus />key</Button>
    </div>
  );
}

function Form(p: RelationDialogProps) {
  const [d, setD] = useState<Draft>(() => toDraft(p.initial, p.tables));
  const [cols, setCols] = useState<Record<string, string[]>>({});
  const [pivots, setPivots] = useState<ReturnType<typeof suggestPivots>>([]);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [sample, setSample] = useState<QueryResult | null>(null);
  const [testErr, setTestErr] = useState<string | null>(null);
  const [detectErr, setDetectErr] = useState<string | null>(null);
  const id = useRef(p.initial?.id ?? newId("rel")).current;
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));

  // Load column names for every table the draft touches.
  const refs = [d.from, d.to, d.via, ...d.targets.map((t) => t.table)].filter((x): x is TableRef => !!x);
  const need = [...new Set(refs.map(refKey))].filter((k) => !cols[k]).join("|");
  useEffect(() => {
    let live = true;
    for (const r of refs) {
      const k = refKey(r);
      if (cols[k]) continue;
      p.details(r).then((x) => live && setCols((c) => ({ ...c, [k]: x.columns.map((c2) => c2.name) })),
        () => live && setCols((c) => ({ ...c, [k]: [] })));
    }
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [need]);

  // Pivot suggestions (many-to-many): scan tables once, only when that kind is selected.
  useEffect(() => {
    if (d.kind !== "many-to-many" && d.kind !== "polymorphic-many-to-many") return;
    let live = true;
    Promise.all(p.tables.slice(0, 200).map(async (t) => {
      const ref = tableRefOf(t);
      try { return { ref, details: await p.details(ref) }; } catch { return null; }
    })).then((all) => live && setPivots(suggestPivots(all.filter((x): x is NonNullable<typeof x> => !!x))));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.kind]);

  const c = (t: TableRef | null) => (t && cols[refKey(t)]) || [];
  const rel = useMemo(() => build(d, id), [d, id]);
  const valid = useMemo(() => (rel ? validateRelation(rel) : { ok: false as const, errors: ["Pick the required tables"] }), [rel]);
  const errors = valid.ok ? [] : valid.errors;
  const sampleSql = useMemo(() => {
    if (!valid.ok) return "";
    try { return relationSampleSql(valid.value, p.engine, 5); } catch { return ""; }
  }, [valid, p.engine]);

  const applyPreset = (preset: DiscriminatorPreset, ns = d.namespace) => {
    const patch: Partial<Draft> = { preset, namespace: ns };
    if (preset !== "custom") {
      if (d.kind === "polymorphic-owner") patch.targets = d.targets.map((t) => ({ ...t, value: presetValue(preset, t.table, ns) }));
      else if (d.from) patch.value = presetValue(preset, d.from, ns);
    }
    set(patch);
  };

  const detect = async () => {
    if (!d.from || !d.typeColumn) return;
    setDetectErr(null);
    try {
      const res = await runSql(distinctValuesSql(d.from, d.typeColumn, p.engine), p.connectionId);
      const known = new Set(d.targets.map((t) => t.value));
      const all = p.tables.map(tableRefOf);
      const add: MorphTarget[] = [];
      for (const row of res.rows) {
        const v = row[0] == null ? "" : String(row[0]);
        if (!v || known.has(v)) continue;
        const hit = all.find((t) => d.preset !== "custom" && presetValue(d.preset, t, d.namespace) === v);
        add.push({ value: v, table: hit ?? all[0], keyColumns: d.idColumns.map(() => "") });
      }
      set({ targets: [...d.targets, ...add] });
      notify.success(`Found ${add.length} new value${add.length === 1 ? "" : "s"}`);
    } catch (e) { setDetectErr(String(e)); notify.error(String(e)); }
  };

  const test = async () => {
    setTesting(true); setTestErr(null);
    try { setSample(await runSql(sampleSql, p.connectionId)); } catch (e) { setSample(null); setTestErr(String(e)); }
    finally { setTesting(false); }
  };

  const save = async () => {
    if (!valid.ok) return;
    setSaving(true);
    try { await p.onSave(valid.value); p.onClose(); } catch (e) { notify.error(String(e)); } finally { setSaving(false); }
  };

  const setConstraint = (i: number, patch: Partial<Constant>) =>
    set({ constraints: d.constraints.map((k, j) => (j === i ? { ...k, ...patch } : k)) });
  const owner = d.kind === "polymorphic-owner";
  const kindHint = KINDS.find((k) => k.kind === d.kind)?.hint;
  const fromLabelCols = c(d.from);

  return (
    <DialogContent className="flex max-h-[90vh] w-[min(760px,94vw)] max-w-none flex-col gap-3 sm:max-w-none" data-testid="vqb-relation-dialog">
      <DialogHeader>
        <DialogTitle>{p.initial?.id ? "Edit relation" : "New relation"}</DialogTitle>
        <DialogDescription>A virtual relation: no foreign key needed.</DialogDescription>
      </DialogHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto pr-1">
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1">
            <Label htmlFor="vqb-rel-name" className="text-xs">Name</Label>
            <Input id="vqb-rel-name" data-testid="vqb-rel-name" value={d.name} onChange={(e) => set({ name: e.target.value })} />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="vqb-rel-kind" className="text-xs">Kind</Label>
            <NativeSelect id="vqb-rel-kind" data-testid="vqb-rel-kind" value={d.kind} onChange={(e) => set({ kind: e.target.value as RelationKind })}>
              {KINDS.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}
            </NativeSelect>
            <span className="text-xs text-muted-foreground">{kindHint}</span>
          </div>
          <TableSelect id="vqb-rel-from" label="From table" testId="vqb-rel-from" value={d.from} tables={p.tables} onChange={(t) => set({ from: t })} />
          {!owner && !VIA.includes(d.kind) && (
            <TableSelect id="vqb-rel-to" label="To table" testId="vqb-rel-to" value={d.to} tables={p.tables} onChange={(t) => set({ to: t })} />
          )}
        </div>

        {VIA.includes(d.kind) && (
          <section className="flex flex-col gap-2 rounded-md border border-border p-2">
            {(d.kind === "many-to-many" || d.kind === "polymorphic-many-to-many") && pivots.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5" data-testid="vqb-rel-pivot-suggestions">
                <span className="text-xs text-muted-foreground">Suggested pivots:</span>
                {pivots.map((s) => (
                  <Button key={refKey(s.pivot)} variant="outline" size="xs"
                    onClick={() => set({ via: s.pivot, from: s.a, to: s.b })}>{refKey(s.pivot)} ({s.a.name} ↔ {s.b.name})</Button>
                ))}
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <TableSelect id="vqb-rel-via" label={d.kind === "through" ? "Intermediate table" : "Pivot table"} testId="vqb-rel-via" value={d.via} tables={p.tables} onChange={(t) => set({ via: t })} />
              <TableSelect id="vqb-rel-to" label="To table" testId="vqb-rel-to" value={d.to} tables={p.tables} onChange={(t) => set({ to: t })} />
            </div>
            <Label className="text-xs">From → via keys</Label>
            <KeyRows rows={d.fromKeys} setRows={(r) => set({ fromKeys: r })} fromCols={fromLabelCols} toCols={c(d.via)}
              fromLabel="from column" toLabel="via column" tid="vqb-rel-key" addTid="vqb-rel-add-key" />
            <Label className="text-xs">Via → to keys</Label>
            <KeyRows rows={d.toKeys} setRows={(r) => set({ toKeys: r })} fromCols={c(d.via)} toCols={c(d.to)}
              fromLabel="via column" toLabel="to column" tid="vqb-rel-via-key" addTid="vqb-rel-via-add-key" />
          </section>
        )}

        {ONE_HOP.includes(d.kind) && (
          <section className="flex flex-col gap-1.5 rounded-md border border-border p-2">
            <Label className="text-xs">Keys (from → to)</Label>
            <KeyRows rows={d.keys} setRows={(r) => set({ keys: r })} fromCols={fromLabelCols} toCols={c(d.to)}
              fromLabel="from column" toLabel="to column" tid="vqb-rel-key" addTid="vqb-rel-add-key" />
          </section>
        )}

        {d.kind.startsWith("polymorphic") && (
          <section className="flex flex-col gap-2 rounded-md border border-border p-2">
            <div className="grid grid-cols-3 gap-3">
              <div className="flex flex-col gap-1">
                <Label htmlFor="vqb-rel-type-col" className="text-xs">
                  Type column ({owner ? "on from" : d.kind === "polymorphic-children" ? "on to" : "on pivot"})
                </Label>
                <NativeSelect id="vqb-rel-type-col" data-testid="vqb-rel-type-col" value={d.typeColumn} onChange={(e) => set({ typeColumn: e.target.value })}>
                  <option value="" disabled>Select column…</option>
                  {d.typeColumn && !c(owner ? d.from : d.kind === "polymorphic-children" ? d.to : d.via).includes(d.typeColumn) && <option value={d.typeColumn}>{d.typeColumn}</option>}
                  {c(owner ? d.from : d.kind === "polymorphic-children" ? d.to : d.via).map((x) => <option key={x} value={x}>{x}</option>)}
                </NativeSelect>
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor="vqb-rel-value-type" className="text-xs">Value type</Label>
                <NativeSelect id="vqb-rel-value-type" data-testid="vqb-rel-value-type" value={d.valueType} onChange={(e) => set({ valueType: e.target.value as "string" | "number" })}>
                  <option value="string">Text</option>
                  <option value="number">Number</option>
                </NativeSelect>
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor="vqb-rel-preset" className="text-xs">Value preset</Label>
                <NativeSelect id="vqb-rel-preset" data-testid="vqb-rel-preset" value={d.preset} onChange={(e) => applyPreset(e.target.value as DiscriminatorPreset)}>
                  {PRESETS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                </NativeSelect>
              </div>
            </div>
            {d.preset === "laravel-class" && (
              <div className="flex flex-col gap-1">
                <Label htmlFor="vqb-rel-namespace" className="text-xs">Namespace</Label>
                <Input id="vqb-rel-namespace" data-testid="vqb-rel-namespace" value={d.namespace} onChange={(e) => applyPreset("laravel-class", e.target.value)} />
              </div>
            )}

            {!owner && (
              <div className="flex flex-col gap-1">
                <Label htmlFor="vqb-rel-value" className="text-xs">Discriminator value (for {d.from ? refKey(d.from) : "from"})</Label>
                <Input id="vqb-rel-value" data-testid="vqb-rel-value" value={d.value} inputMode={d.valueType === "number" ? "numeric" : undefined}
                  onChange={(e) => set({ value: e.target.value, preset: "custom" })} />
              </div>
            )}

            {owner && (
              <>
                <Label className="text-xs">ID column(s) on from</Label>
                <div className="flex flex-col gap-1.5">
                  {d.idColumns.map((x, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <ColSelect label="id column" value={x} cols={fromLabelCols} testId={`vqb-rel-id-col-${i}`}
                        onChange={(v) => set({ idColumns: d.idColumns.map((y, j) => (j === i ? v : y)) })} />
                      {d.idColumns.length > 1 && (
                        <IconTip label="Remove id column"><Button variant="ghost" size="icon-sm" aria-label="Remove id column"
                          onClick={() => set({ idColumns: d.idColumns.filter((_, j) => j !== i), targets: d.targets.map((t) => ({ ...t, keyColumns: t.keyColumns.filter((_, j) => j !== i) })) })}><Trash2 /></Button></IconTip>
                      )}
                    </div>
                  ))}
                  <Button variant="ghost" size="xs" className="self-start" data-testid="vqb-rel-add-id-col"
                    onClick={() => set({ idColumns: [...d.idColumns, ""], targets: d.targets.map((t) => ({ ...t, keyColumns: [...t.keyColumns, ""] })) })}><Plus />id column</Button>
                </div>

                <div className="flex items-center justify-between">
                  <Label className="text-xs">Targets (value → table → key columns)</Label>
                  <div className="flex gap-1.5">
                    <Button variant="outline" size="xs" data-testid="vqb-rel-detect-values" disabled={!d.typeColumn || !d.from} onClick={detect}><Search />Detect values</Button>
                    <Button variant="outline" size="xs" data-testid="vqb-rel-add-target"
                      onClick={() => set({ targets: [...d.targets, { value: "", table: tableRefOf(p.tables[0]), keyColumns: d.idColumns.map(() => "") }] })}><Plus />Target</Button>
                  </div>
                </div>
                {detectErr && <p role="alert" className="text-xs text-destructive">{detectErr}</p>}
                {d.targets.map((t, i) => {
                  const upd = (patch: Partial<MorphTarget>) => set({ targets: d.targets.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
                  return (
                    <div key={i} className="flex items-center gap-2">
                      <Input aria-label="Discriminator value" data-testid={`vqb-rel-target-value-${i}`} className="min-w-0 flex-1" value={t.value}
                        onChange={(e) => upd({ value: e.target.value })} />
                      <NativeSelect aria-label="Target table" data-testid={`vqb-rel-target-table-${i}`} className="min-w-0 flex-1" value={refKey(t.table)}
                        onChange={(e) => { const r = p.tables.map(tableRefOf).find((x) => refKey(x) === e.target.value); if (r) upd({ table: r, value: d.preset !== "custom" ? presetValue(d.preset, r, d.namespace) : t.value }); }}>
                        {p.tables.map((x) => { const r = tableRefOf(x); return <option key={refKey(r)} value={refKey(r)}>{refKey(r)}</option>; })}
                      </NativeSelect>
                      {d.idColumns.map((_, j) => (
                        <ColSelect key={j} label="key column" cols={c(t.table)} value={t.keyColumns[j] ?? ""} testId={`vqb-rel-target-key-${i}-${j}`}
                          onChange={(v) => upd({ keyColumns: d.idColumns.map((_, k) => (k === j ? v : t.keyColumns[k] ?? "")) })} />
                      ))}
                      <IconTip label="Remove target"><Button variant="ghost" size="icon-sm" aria-label="Remove target" onClick={() => set({ targets: d.targets.filter((_, j) => j !== i) })}><Trash2 /></Button></IconTip>
                    </div>
                  );
                })}
              </>
            )}
          </section>
        )}

        <section className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <Label className="text-xs">Constant conditions (e.g. deleted_at IS NULL)</Label>
            <Button variant="outline" size="xs" data-testid="vqb-rel-constraint-add"
              onClick={() => set({ constraints: [...d.constraints, { on: d.kind === "polymorphic-owner" ? "from" : "to", column: "", op: "is_null" }] })}><Plus />Constraint</Button>
          </div>
          {d.constraints.map((k, i) => (
            <div key={i} className="flex items-center gap-2">
              <NativeSelect aria-label="Constraint table" value={k.on} onChange={(e) => setConstraint(i, { on: e.target.value as Constant["on"] })}>
                <option value="from">from</option>
                {!owner && <option value="to">to</option>}
                {VIA.includes(d.kind) && <option value="via">via</option>}
              </NativeSelect>
              <Input aria-label="Constraint column" data-testid={`vqb-rel-constraint-col-${i}`} className="min-w-0 flex-1" placeholder="column" value={k.column}
                onChange={(e) => setConstraint(i, { column: e.target.value })} />
              <NativeSelect aria-label="Constraint operator" value={k.op} onChange={(e) => setConstraint(i, { op: e.target.value as Constant["op"] })}>
                {OPS.map((o) => <option key={o} value={o}>{o.replace(/_/g, " ")}</option>)}
              </NativeSelect>
              {(k.op === "eq" || k.op === "ne") && (
                <Input aria-label="Constraint value" className="min-w-0 flex-1" value={k.value ?? ""} onChange={(e) => setConstraint(i, { value: e.target.value })} />
              )}
              {k.op === "in" && (
                <Input aria-label="Constraint values (comma separated)" className="min-w-0 flex-1" placeholder="a, b, c" value={(k.values ?? []).join(", ")}
                  onChange={(e) => setConstraint(i, { values: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })} />
              )}
              {(k.op === "eq" || k.op === "ne" || k.op === "in") && (
                <NativeSelect aria-label="Constraint value type" value={k.valueType ?? "string"} onChange={(e) => setConstraint(i, { valueType: e.target.value as "string" | "number" })}>
                  <option value="string">text</option>
                  <option value="number">number</option>
                </NativeSelect>
              )}
              <IconTip label="Remove constraint"><Button variant="ghost" size="icon-sm" aria-label="Remove constraint" onClick={() => set({ constraints: d.constraints.filter((_, j) => j !== i) })}><Trash2 /></Button></IconTip>
            </div>
          ))}
        </section>

        {errors.length > 0 && (
          <ul role="alert" data-testid="vqb-rel-errors" className="list-disc pl-4 text-xs text-destructive">
            {errors.map((e) => <li key={e}>{e}</li>)}
          </ul>
        )}

        <section className="flex flex-col gap-1.5 rounded-md border border-border bg-muted/40 p-2">
          <div className="flex items-center justify-between">
            <Label className="text-xs">Sample SQL</Label>
            <Button variant="outline" size="xs" data-testid="vqb-rel-test" disabled={!sampleSql || testing} onClick={test}>{testing ? "Running…" : "Test"}</Button>
          </div>
          <pre data-testid="vqb-rel-sample-sql" className="max-h-32 overflow-auto whitespace-pre-wrap font-mono text-xs">{sampleSql || "-- complete the form to see SQL"}</pre>
          {testErr && <p role="alert" className="text-xs text-destructive">{testErr}</p>}
          {sample && <div data-testid="vqb-rel-sample-result" className="max-h-48 overflow-auto"><AdminTable result={{ ...sample, rows: sample.rows.slice(0, 5) }} /></div>}
        </section>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={p.onClose}>Cancel</Button>
        <Button data-testid="vqb-rel-save" disabled={!valid.ok || saving} onClick={save}>Save</Button>
      </DialogFooter>
    </DialogContent>
  );
}

export function RelationDialog(p: RelationDialogProps) {
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      {p.open && <Form {...p} />}
    </Dialog>
  );
}
