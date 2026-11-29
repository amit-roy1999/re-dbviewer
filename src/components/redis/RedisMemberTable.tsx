import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Pencil, Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { IconTip } from "@/components/ui/tooltip";
import { confirmMongo } from "@/lib/mongoConfirm";
import { notify } from "@/lib/notify";
import type { Member, MemberOp, redisApi } from "@/lib/redisApi";

export const PAGE = 200;
/** Loaded-row cap: no windowing here, so ask the user to narrow the filter instead. */
export const MAX_LOADED = 5000;
const VALUE_CAP = 64 * 1024;

type Props = {
  api: ReturnType<typeof redisApi>;
  keyName: string;
  kind: "hash" | "list" | "set" | "zset" | "stream";
  safeMode: boolean;
  canUpdate: boolean;
  canDelete: boolean;
  onChanged: () => void;
};

const parseFields = (s: string): [string, string][] =>
  s
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => {
      const i = p.indexOf("=");
      return i < 0 ? [p, ""] : [p.slice(0, i), p.slice(i + 1)];
    });

export default function RedisMemberTable({ api, keyName, kind, safeMode, canUpdate, canDelete, onChanged }: Props) {
  const [items, setItems] = useState<Member[]>([]);
  const [cursor, setCursor] = useState("0");
  const [ordered, setOrdered] = useState(true);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("");
  const [applied, setApplied] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const [a, setA] = useState(""); // add: field / member / value / "k=v ..."
  const [b, setB] = useState(""); // add: value / score
  const [head, setHead] = useState("tail");
  const seq = useRef(0);

  const load = useCallback(
    async (from: string, append: boolean, pattern: string) => {
      const my = ++seq.current;
      setLoading(true);
      try {
        const page = await api.members(keyName, kind, from, PAGE, pattern || undefined);
        if (my !== seq.current) return;
        setItems((prev) => (append ? [...prev, ...page.items] : page.items));
        setCursor(page.cursor);
        setOrdered(page.ordered);
      } catch (e) {
        if (my === seq.current) notify.error(String(e));
      } finally {
        if (my === seq.current) setLoading(false);
      }
    },
    [api, keyName, kind],
  );

  useEffect(() => {
    setFilter("");
    setApplied("");
    setEditing(null);
    void load("0", false, "");
  }, [load]);

  async function write(op: MemberOp, label: string, destructive = false): Promise<boolean> {
    if (!(await confirmMongo(destructive ? "destructive" : "write", `${label} on ${keyName}?`, safeMode))) return false;
    try {
      await api.memberWrite(keyName, op);
      onChanged();
      await load("0", false, applied);
      return true;
    } catch (e) {
      notify.error(String(e));
      return false;
    }
  }

  const readOnly = (m: Member) => !!m.binary || !!m.truncated || m.value.length >= VALUE_CAP;

  function remove(m: Member) {
    const op: MemberOp | null =
      kind === "hash" ? { op: "hashDel", fields: [m.field ?? ""] }
      : kind === "list" ? { op: "listRem", value: m.value, count: 1 }
      : kind === "set" ? { op: "setRem", members: [m.value] }
      : kind === "zset" ? { op: "zRem", members: [m.value] }
      : m.id ? { op: "xDel", ids: [m.id] } : null;
    if (op) void write(op, `Remove entry`, true);
  }

  async function saveEdit(m: Member) {
    let op: MemberOp;
    if (kind === "zset") {
      const score = Number(draft);
      if (draft.trim() === "" || Number.isNaN(score)) return notify.error("Score must be a number");
      op = { op: "zAdd", member: m.value, score };
    } else if (kind === "hash") op = { op: "hashSet", field: m.field ?? "", value: draft };
    else op = { op: "listSet", index: m.index ?? 0, value: draft };
    if (await write(op, "Update entry")) setEditing(null);
  }

  async function add() {
    let op: MemberOp;
    if (kind === "hash") {
      if (!a) return;
      op = { op: "hashSet", field: a, value: b };
    } else if (kind === "list") {
      op = { op: "listPush", head: head === "head", values: [a] };
    } else if (kind === "set") {
      if (!a) return;
      op = { op: "setAdd", members: [a] };
    } else if (kind === "zset") {
      const score = Number(b);
      if (!a || b.trim() === "" || Number.isNaN(score)) return notify.error("Member and numeric score required");
      op = { op: "zAdd", member: a, score };
    } else {
      const fields = parseFields(a);
      if (!fields.length) return;
      op = { op: "xAdd", fields };
    }
    if (await write(op, "Add entry")) {
      setA("");
      setB("");
    }
  }

  const capped = items.length >= MAX_LOADED;
  const editable = kind === "hash" || kind === "list" || kind === "zset";
  const canFilter = kind !== "list" && kind !== "stream";
  const heads: Record<string, string[]> = {
    hash: ["Field", "Value"],
    list: ["Index", "Value"],
    set: ["Member"],
    zset: ["Member", "Score"],
    stream: ["ID", "Fields"],
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {canFilter ? (
          <form
            className="flex gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              setApplied(filter);
              void load("0", false, filter);
            }}
          >
            <Input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="filter members (glob)"
              aria-label="Filter members"
              className="h-8 w-56 font-mono text-xs"
            />
            <Button type="submit" size="sm" variant="outline">
              Filter
            </Button>
          </form>
        ) : null}
        {kind === "zset" && !ordered ? (
          <span className="text-xs text-muted-foreground">unordered (filtered)</span>
        ) : null}
        {canUpdate ? (
          <form
            className="ml-auto flex items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              void add();
            }}
          >
            {kind === "list" ? (
              <NativeSelect value={head} onChange={(e) => setHead(e.target.value)} aria-label="Push side">
                <option value="tail">Push tail</option>
                <option value="head">Push head</option>
              </NativeSelect>
            ) : null}
            <Input
              value={a}
              onChange={(e) => setA(e.target.value)}
              placeholder={
                kind === "hash" ? "field" : kind === "stream" ? "field=value field2=value2" : kind === "list" ? "value" : "member"
              }
              aria-label={kind === "hash" ? "New field" : kind === "stream" ? "New entry fields" : "New member"}
              className="h-8 w-44 font-mono text-xs"
            />
            {kind === "hash" || kind === "zset" ? (
              <Input
                value={b}
                onChange={(e) => setB(e.target.value)}
                placeholder={kind === "hash" ? "value" : "score"}
                aria-label={kind === "hash" ? "New value" : "New score"}
                className="h-8 w-36 font-mono text-xs"
              />
            ) : null}
            <Button type="submit" size="sm">
              <Plus className="size-3" /> Add
            </Button>
          </form>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-auto rounded-md border border-border">
        <table className="w-full text-xs" aria-label={`${kind} members`}>
          <thead className="sticky top-0 bg-muted text-left text-muted-foreground">
            <tr>
              {heads[kind].map((h) => (
                <th key={h} className="px-2 py-1 font-medium">
                  {h}
                </th>
              ))}
              <th className="w-20 px-2 py-1" />
            </tr>
          </thead>
          <tbody className="font-mono">
            {items.map((m, i) => {
              const ro = readOnly(m);
              const id = m.id ?? m.field ?? `${m.index ?? ""}:${m.value}`;
              const isEditing = editing === i;
              const first = kind === "hash" ? m.field : kind === "list" ? m.index : kind === "stream" ? m.id : m.value;
              const second =
                kind === "hash" || kind === "list" ? m.value
                : kind === "zset" ? m.score
                : kind === "stream" ? (m.fields ?? []).map(([k, v]) => `${k}=${v}`).join(" ")
                : null;
              return (
                <tr key={`${id}:${i}`} className="border-t border-border align-top">
                  <td className="max-w-64 break-all px-2 py-1">{String(first ?? "")}</td>
                  {kind !== "set" ? (
                    <td className="break-all px-2 py-1">
                      {isEditing ? (
                        <Input
                          autoFocus
                          value={draft}
                          onChange={(e) => setDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void saveEdit(m);
                            if (e.key === "Escape") setEditing(null);
                          }}
                          aria-label={kind === "zset" ? "Edit score" : "Edit value"}
                          className="h-7 font-mono text-xs"
                        />
                      ) : (
                        <>
                          {String(second ?? "")}
                          {ro ? <span className="ml-1 text-muted-foreground">(read-only: binary or truncated)</span> : null}
                        </>
                      )}
                    </td>
                  ) : null}
                  <td className="whitespace-nowrap px-2 py-1 text-right">
                    {isEditing ? (
                      <>
                        <IconTip label="Save">
                          <Button size="icon-xs" variant="ghost" aria-label="Save edit" onClick={() => void saveEdit(m)}>
                            <Check className="size-3" />
                          </Button>
                        </IconTip>
                        <IconTip label="Cancel">
                          <Button size="icon-xs" variant="ghost" aria-label="Cancel edit" onClick={() => setEditing(null)}>
                            <X className="size-3" />
                          </Button>
                        </IconTip>
                      </>
                    ) : (
                      <>
                        {editable && canUpdate && !ro ? (
                          <IconTip label="Edit">
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              aria-label={`Edit ${first}`}
                              onClick={() => {
                                setEditing(i);
                                setDraft(kind === "zset" ? String(m.score ?? "") : m.value);
                              }}
                            >
                              <Pencil className="size-3" />
                            </Button>
                          </IconTip>
                        ) : null}
                        {canDelete && !(ro && kind !== "stream") ? (
                          <IconTip label="Remove">
                            <Button size="icon-xs" variant="ghost" aria-label={`Remove ${first}`} onClick={() => remove(m)}>
                              <Trash2 className="size-3" />
                            </Button>
                          </IconTip>
                        ) : null}
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!loading && items.length === 0 ? (
          <p className="p-2 text-xs text-muted-foreground">{applied ? "No members match." : "Empty."}</p>
        ) : null}
      </div>

      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>
          {items.length} loaded{cursor === "0" ? " · all" : ""}
        </span>
        {capped && cursor !== "0" ? <span>Showing the first {MAX_LOADED}; refine the filter to see others.</span> : null}
        {cursor !== "0" && !capped ? (
          <Button size="sm" variant="outline" disabled={loading} onClick={() => void load(cursor, true, applied)}>
            Load more
          </Button>
        ) : null}
        {loading ? <span>Loading…</span> : null}
      </div>
    </div>
  );
}
