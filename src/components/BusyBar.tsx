import { useEffect, useState } from "react";

/** Thin indeterminate bar for page-level work (query runs, table loads). Reserves its height so layout never jumps. */
export function BusyBar({ active, label = "Working" }: { active: boolean; label?: string }) {
  return (
    <div
      className="relative h-0.5 w-full shrink-0 overflow-hidden bg-transparent"
      {...(active
        ? { role: "progressbar", "aria-label": label, "aria-busy": true, "data-testid": "busy-bar" }
        : { "aria-hidden": true })}
    >
      {active ? (
        <div className="animate-indeterminate absolute inset-y-0 left-0 w-1/4 bg-primary" />
      ) : null}
    </div>
  );
}

/** Whole seconds elapsed while `active` is true (0 when inactive). Updates once a second. */
export function useElapsedSeconds(active: boolean): number {
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    if (!active) {
      setSecs(0);
      return;
    }
    const start = Date.now();
    setSecs(0);
    const id = window.setInterval(() => setSecs(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => window.clearInterval(id);
  }, [active]);
  return secs;
}
