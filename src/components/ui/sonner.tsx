import { useEffect, useState } from "react";
import { Toaster as Sonner } from "sonner";

const isDark = () => document.documentElement.classList.contains("dark");

/** App-wide toast host. Follows the `.dark` class (see lib/theme.ts), not the OS setting. */
export function Toaster() {
  const [dark, setDark] = useState(isDark);
  useEffect(() => {
    const obs = new MutationObserver(() => setDark(isDark()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);
  return (
    <Sonner
      theme={dark ? "dark" : "light"}
      position="bottom-right"
      closeButton
      toastOptions={{
        classNames: {
          toast: "!border-border !bg-popover !text-popover-foreground !text-xs",
          description: "!text-muted-foreground",
        },
      }}
    />
  );
}
