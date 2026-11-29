import * as React from "react"
import { cn } from "cn"

/** Native <select> with the app's shared look (keeps native keyboard/mobile behaviour). */
function NativeSelect({ className, ...props }: React.ComponentProps<"select">) {
  return (
    <select
      data-slot="native-select"
      className={cn(
        "h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 dark:[color-scheme:dark]",
        className
      )}
      {...props}
    />
  )
}

export { NativeSelect }
