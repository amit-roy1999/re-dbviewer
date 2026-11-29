import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { notify } from "@/lib/notify";
import type { redisApi, StreamGroup } from "@/lib/redisApi";

type Props = { api: ReturnType<typeof redisApi>; keyName: string };

export default function RedisStreamGroups({ api, keyName }: Props) {
  const [groups, setGroups] = useState<StreamGroup[] | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());

  useEffect(() => {
    let live = true;
    setGroups(null);
    api
      .streamGroups(keyName)
      .then((g) => live && setGroups(g))
      .catch((e) => {
        if (live) setGroups([]);
        notify.error(String(e));
      });
    return () => {
      live = false;
    };
  }, [api, keyName]);

  if (!groups) return <p className="p-2 text-xs text-muted-foreground">Loading groups…</p>;
  if (groups.length === 0) return <p className="p-2 text-xs text-muted-foreground">No consumer groups.</p>;

  return (
    <table className="w-full text-xs" aria-label="Consumer groups">
      <thead className="text-left text-muted-foreground">
        <tr>
          <th className="px-2 py-1 font-medium">Group</th>
          <th className="px-2 py-1 font-medium">Consumers</th>
          <th className="px-2 py-1 font-medium">Pending</th>
          <th className="px-2 py-1 font-medium">Last delivered</th>
          <th className="px-2 py-1 font-medium">Lag</th>
        </tr>
      </thead>
      <tbody className="font-mono">
        {groups.map((g) => {
          const isOpen = open.has(g.name);
          return [
            <tr key={g.name} className="border-t border-border">
              <td className="px-2 py-1">
                <button
                  type="button"
                  className="flex items-center gap-1 rounded focus-visible:ring-2 focus-visible:ring-ring/50"
                  aria-expanded={isOpen}
                  aria-label={`${isOpen ? "Collapse" : "Expand"} group ${g.name}`}
                  onClick={() =>
                    setOpen((prev) => {
                      const next = new Set(prev);
                      if (!next.delete(g.name)) next.add(g.name);
                      return next;
                    })
                  }
                >
                  {isOpen ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                  {g.name}
                </button>
              </td>
              <td className="px-2 py-1">{g.consumers}</td>
              <td className="px-2 py-1">{g.pending}</td>
              <td className="px-2 py-1">{g.lastDeliveredId}</td>
              <td className="px-2 py-1">{g.lag ?? "n/a"}</td>
            </tr>,
            ...(isOpen
              ? g.consumerList.length === 0
                ? [
                    <tr key={`${g.name}:none`}>
                      <td colSpan={5} className="px-6 py-1 text-muted-foreground">
                        No consumers.
                      </td>
                    </tr>,
                  ]
                : g.consumerList.map((c) => (
                    <tr key={`${g.name}:${c.name}`} className="bg-muted/40">
                      <td className="px-6 py-1">{c.name}</td>
                      <td className="px-2 py-1" />
                      <td className="px-2 py-1">{c.pending}</td>
                      <td className="px-2 py-1" colSpan={2}>
                        idle {Math.round(c.idleMs / 1000)}s
                      </td>
                    </tr>
                  ))
              : []),
          ];
        })}
      </tbody>
    </table>
  );
}
