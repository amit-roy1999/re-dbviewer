import { confirm as confirmNative } from "@tauri-apps/plugin-dialog";
import { loadPreferences } from "@/lib/preferences";

/**
 * Safe mode confirms every write; otherwise only destructive ops confirm (when the
 * "confirm destructive" preference is on). Mirrors the SQL workspace rules.
 */
export function needsConfirm(kind: "write" | "destructive", safeMode: boolean): boolean {
  if (safeMode) return true;
  return kind === "destructive" && loadPreferences().confirmDestructive;
}

export async function confirmMongo(
  kind: "write" | "destructive",
  message: string,
  safeMode: boolean,
): Promise<boolean> {
  if (!needsConfirm(kind, safeMode)) return true;
  const title = safeMode ? "Safe mode confirmation" : "Confirm destructive operation";
  try {
    return await confirmNative(message, { title, kind: "warning" });
  } catch {
    return window.confirm(message);
  }
}
