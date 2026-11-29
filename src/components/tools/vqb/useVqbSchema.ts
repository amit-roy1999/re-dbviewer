import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SavedConnection, TableDetails } from "@/types";
import { describeTable, flattenTables, listSchema, type TableEntry } from "@/lib/dbApi";
import { loadInboundFks, type InboundFk } from "@/lib/relationInbound";
import { listRelations } from "@/lib/vqbApi";
import { refKey, type TableRef, type VirtualRelation } from "@/lib/vqb/model";
import { relationOptionsFor, type RelationOption } from "@/lib/vqb/relations";

export type { ScopeStep } from "./scope";

/** Loads the schema once per open; caches describeTable + inbound FKs per table. */
export function useVqbSchema(connection: SavedConnection) {
  const [tables, setTables] = useState<TableEntry[]>([]);
  const [relations, setRelations] = useState<VirtualRelation[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const det = useRef(new Map<string, Promise<TableDetails>>());
  const inb = useRef(new Map<string, Promise<InboundFk[]>>());
  const tablesRef = useRef<TableEntry[]>([]);
  const relsRef = useRef<VirtualRelation[]>([]);
  relsRef.current = relations;

  const reloadRelations = useCallback(async () => {
    try {
      setRelations((await listRelations(connection.id)).items);
    } catch (e) {
      setError(String(e));
    }
  }, [connection.id]);

  useEffect(() => {
    let off = false;
    det.current.clear();
    inb.current.clear();
    setLoading(true);
    listSchema(connection.id)
      .then((s) => {
        if (off) return;
        tablesRef.current = flattenTables(s, connection.engine);
        setTables(tablesRef.current);
      })
      .catch((e) => !off && setError(String(e)))
      .finally(() => !off && setLoading(false));
    void reloadRelations();
    return () => {
      off = true;
    };
  }, [connection.id, connection.engine, reloadRelations]);

  const refStr = (t: TableRef) => refKey(t);
  const details = useCallback(
    (t: TableRef) => {
      const k = refStr(t);
      let p = det.current.get(k);
      if (!p) {
        p = describeTable(k, connection.id);
        p.catch(() => det.current.delete(k)); // do not cache failures
        det.current.set(k, p);
      }
      return p;
    },
    [connection.id],
  );
  const options = useCallback(
    async (t: TableRef): Promise<RelationOption[]> => {
      const k = refStr(t);
      let ip = inb.current.get(k);
      if (!ip) {
        ip = loadInboundFks(connection.engine, k, connection.id, tablesRef.current.map((e) => e.ref)).catch(() => []);
        inb.current.set(k, ip);
      }
      const [d, i] = await Promise.all([details(t), ip]);
      return relationOptionsFor(t, d, i, relsRef.current);
    },
    [connection.engine, connection.id, details],
  );
  return useMemo(
    () => ({ tables, details, options, relations, reloadRelations, error, loading }),
    [tables, details, options, relations, reloadRelations, error, loading],
  );
}
