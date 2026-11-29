import * as React from "react"
import { cn } from "cn"

type ProgressProps = Omit<React.ComponentProps<"div">, "children"> & {
  /** 0..max. Omit (or pass `indeterminate`) when the total is unknown. */
  value?: number | null
  max?: number
  indeterminate?: boolean
  /** Text on the left under the bar (e.g. "Copying orders"). */
  label?: React.ReactNode
  /** Show "42%" (determinate only) and, if `detail` is set, e.g. "3/7" before it. */
  showPercent?: boolean
  detail?: React.ReactNode
}

/** Progress bar: determinate with percentage, or indeterminate when the total is unknown. */
function Progress({
  value,
  max = 100,
  indeterminate,
  label,
  showPercent = true,
  detail,
  className,
  ...props
}: ProgressProps) {
  const unknown = indeterminate || value == null || !(max > 0)
  const pct = unknown ? 0 : Math.max(0, Math.min(100, Math.round((100 * value!) / max)))
  const hasText = label != null || detail != null || (!unknown && showPercent)
  return (
    <div className={cn("grid gap-1", className)} {...props}>
      <div
        role="progressbar"
        aria-label={typeof label === "string" ? label : "Progress"}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={unknown ? undefined : pct}
        data-slot="progress"
        className="relative h-2 overflow-hidden rounded-full bg-muted"
      >
        {unknown ? (
          <div className="animate-indeterminate absolute inset-y-0 left-0 w-1/4 rounded-full bg-primary" />
        ) : (
          <div
            className="h-full rounded-full bg-primary transition-[width] duration-200"
            style={{ width: `${pct}%` }}
          />
        )}
      </div>
      {hasText ? (
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="truncate">{label}</span>
          <span className="shrink-0 tabular-nums">
            {detail != null ? <>{detail} </> : null}
            {!unknown && showPercent ? `${pct}%` : null}
          </span>
        </div>
      ) : null}
    </div>
  )
}

export { Progress }
