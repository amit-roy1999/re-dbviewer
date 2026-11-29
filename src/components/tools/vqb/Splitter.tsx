import { useCallback, useState } from "react";
import { cn } from "@/lib/utils";

/** Persisted number (px or %) in localStorage; falls back to `init` when storage is unavailable. */
export function useStoredSize(key: string, init: number, min: number, max: number) {
  const k = `vqb.size.${key}`;
  const [v, setV] = useState(() => {
    try {
      const n = Number(localStorage.getItem(k));
      if (n >= min && n <= max) return n;
    } catch { /* storage blocked */ }
    return init;
  });
  /** Accepts a value or an updater, so drag handlers never see a stale size. */
  const set = useCallback((n: number | ((prev: number) => number)) => {
    setV((prev) => {
      const c = Math.min(max, Math.max(min, typeof n === "function" ? n(prev) : n));
      try { localStorage.setItem(k, String(c)); } catch { /* ignore */ }
      return c;
    });
  }, [k, min, max]);
  return [v, set] as const;
}

/**
 * Drag handle. `dir="y"`: dragging down by d px calls onDelta(d); `dir="x"` likewise for the right.
 * Arrow keys nudge by 16px. Double-click calls onReset.
 */
export function Splitter({ dir, onDelta, onReset, label, testId }: {
  dir: "x" | "y"; onDelta(d: number): void; onReset?(): void; label: string; testId?: string;
}) {
  const [drag, setDrag] = useState(false);
  return (
    <div
      role="separator"
      aria-orientation={dir === "y" ? "horizontal" : "vertical"}
      aria-label={label}
      data-testid={testId}
      tabIndex={0}
      onDoubleClick={onReset}
      onPointerDown={(e) => {
        e.preventDefault();
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        let last = dir === "y" ? e.clientY : e.clientX;
        setDrag(true);
        const move = (m: PointerEvent) => {
          const p = dir === "y" ? m.clientY : m.clientX;
          if (p !== last) { onDelta(p - last); last = p; }
        };
        const up = () => { setDrag(false); el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up); };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", up);
        el.addEventListener("pointercancel", up);
      }}
      onKeyDown={(e) => {
        const [minus, plus] = dir === "y" ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
        if (e.key === minus) { e.preventDefault(); onDelta(-16); }
        else if (e.key === plus) { e.preventDefault(); onDelta(16); }
      }}
      className={cn(
        "shrink-0 rounded bg-border/60 transition-colors hover:bg-primary/60 focus-visible:bg-primary/60 focus-visible:outline-none",
        dir === "y" ? "h-1.5 w-full cursor-row-resize" : "w-1.5 cursor-col-resize self-stretch",
        drag && "bg-primary/60",
      )}
    />
  );
}
