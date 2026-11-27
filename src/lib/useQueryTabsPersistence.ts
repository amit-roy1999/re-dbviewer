import { useCallback, useEffect, useRef, type RefObject } from "react";
import { saveStoredSqlTabs } from "@/lib/queryTabsStore";

type PersistTab = { id: string; kind: string; label: string; filePath?: string | null };

type Args = {
  connectionId: string;
  tabsRef: RefObject<PersistTab[]>;
  activeRef: RefObject<string>;
  sqlRef: RefObject<Record<string, string>>;
  schemaRef: RefObject<string | undefined | null>;
  /** Called when the store reports it dropped text or hit the storage quota. */
  onQuota?: () => void;
};

const DEBOUNCE_MS = 500;

/** Returns `schedule()`: debounced save of SQL tabs; flushes on hide/pagehide/beforeunload/unmount. */
export function useQueryTabsPersistence(args: Args): () => void {
  const a = useRef(args);
  a.current = args;
  const timer = useRef<number | null>(null);
  const dirty = useRef(false);

  const flush = useCallback(() => {
    if (timer.current != null) window.clearTimeout(timer.current);
    timer.current = null;
    if (!dirty.current) return;
    dirty.current = false;
    const { connectionId, tabsRef, activeRef, sqlRef, schemaRef, onQuota } = a.current;
    const sqlTabs = (tabsRef.current ?? []).filter((t) => t.kind === "sql");
    if (!sqlTabs.length) return;
    const active = activeRef.current;
    const r = saveStoredSqlTabs({
      connectionId,
      activeId: sqlTabs.some((t) => t.id === active) ? active : sqlTabs[0].id,
      tabs: sqlTabs.map((t) => ({ id: t.id, title: t.label, sql: sqlRef.current?.[t.id] ?? "", filePath: t.filePath ?? null })),
      schema: schemaRef.current ?? undefined,
    });
    if (r === "quota") onQuota?.();
  }, []);

  const schedule = useCallback(() => {
    dirty.current = true;
    if (timer.current != null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, DEBOUNCE_MS);
  }, [flush]);

  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", flush);
      flush();
    };
  }, [flush]);

  return schedule;
}
