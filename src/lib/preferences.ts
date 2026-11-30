import { useEffect, useState } from "react";

export type AppPreferences = {
  editorFontSize: number;
  /** Font size (px) of the left object browser / sidebar. */
  sidebarFontSize: number;
  editorTabSize: number;
  editorSoftWrap: boolean;
  /** Server-side syntax check of the statement under the cursor. */
  editorLiveCheck: boolean;
  defaultLimit: number;
  confirmDestructive: boolean;
  highContrast: boolean;
  /** Whole-app UI zoom percent (50–200). Ctrl+Plus / Ctrl+Minus. */
  uiZoom: number;
  /** Local template SQL assist (no network). */
  aiAssistLocal: boolean;
  /** Folder of .sql scripts shown in the Git panel ("" = none). */
  scriptsFolder: string;
  /** MongoDB `maxTimeMS` for queries, in seconds (0 = no limit). */
  queryTimeoutSec: number;
  /** Detect :name and ${name} query parameters in SQL. */
  queryParams: boolean;
  /** Stream SQL results into the grid instead of fetching them in one shot. */
  streamResults: boolean;
  /** Max rows kept in the grid for streamed / appended results. */
  resultRowCap: number;
};

const KEY = "re-dbviewer:preferences";

export const DEFAULT_PREFS: AppPreferences = {
  editorFontSize: 13,
  sidebarFontSize: 12,
  editorTabSize: 2,
  editorSoftWrap: false,
  editorLiveCheck: true,
  defaultLimit: 100,
  confirmDestructive: true,
  highContrast: false,
  uiZoom: 100,
  aiAssistLocal: false,
  scriptsFolder: "",
  queryTimeoutSec: 60,
  queryParams: true,
  streamResults: false,
  resultRowCap: 100_000,
};

export const UI_ZOOM_MIN = 50;
export const UI_ZOOM_MAX = 200;
export const UI_ZOOM_STEP = 10;

export function clampUiZoom(n: number): number {
  if (!Number.isFinite(n)) return 100;
  return Math.min(UI_ZOOM_MAX, Math.max(UI_ZOOM_MIN, Math.round(n)));
}

export function loadPreferences(): AppPreferences {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    return { ...DEFAULT_PREFS, ...(JSON.parse(raw) as Partial<AppPreferences>) };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export const PREFS_EVENT = "re-dbviewer:preferences-changed";

export function savePreferences(prefs: AppPreferences) {
  localStorage.setItem(KEY, JSON.stringify(prefs));
  applyPreferenceEffects(prefs);
  window.dispatchEvent(new CustomEvent(PREFS_EVENT, { detail: prefs }));
}

/** Live preferences: re-renders when the Preferences dialog saves. */
export function usePreferences(): AppPreferences {
  const [prefs, setPrefs] = useState(loadPreferences);
  useEffect(() => {
    const on = (e: Event) =>
      setPrefs((e as CustomEvent<AppPreferences>).detail ?? loadPreferences());
    window.addEventListener(PREFS_EVENT, on);
    return () => window.removeEventListener(PREFS_EVENT, on);
  }, []);
  return prefs;
}

export function applyPreferenceEffects(prefs: AppPreferences) {
  document.documentElement.style.setProperty(
    "--editor-font-size",
    `${prefs.editorFontSize}px`,
  );
  document.documentElement.style.setProperty(
    "--sidebar-font-size",
    `${Math.min(20, Math.max(12, Number(prefs.sidebarFontSize) || 12))}px`,
  );
  const zoom = clampUiZoom(prefs.uiZoom) / 100;
  document.documentElement.style.setProperty("--ui-zoom", String(zoom));
  // Prefer the webview's own zoom (crisp text). A CSS transform scale re-rasterises text
  // at fractional sizes, which looks blurry in WebKitGTK; keep it only as a fallback
  // (browser / tests). Transform creates a containing block so portaled menus stay aligned.
  const root = document.getElementById("root");
  const transformZoom = () => {
    if (!root) return;
    const zs = root.style as CSSStyleDeclaration & { zoom?: string };
    zs.zoom = "";
    if (zoom === 1) {
      root.style.transform = "";
      root.style.transformOrigin = "";
      root.style.width = "";
      root.style.height = "";
    } else {
      root.style.transformOrigin = "0 0";
      root.style.transform = `scale(${zoom})`;
      root.style.width = `${100 / zoom}%`;
      root.style.height = `${100 / zoom}%`;
    }
  };
  const clearTransform = () => {
    if (!root) return;
    root.style.transform = "";
    root.style.transformOrigin = "";
    root.style.width = "";
    root.style.height = "";
  };
  const native = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  if (native) {
    import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) => getCurrentWebview().setZoom(zoom))
      .then(clearTransform)
      .catch(transformZoom);
  } else {
    transformZoom();
  }
  const html = document.documentElement.style as CSSStyleDeclaration & {
    zoom?: string;
  };
  html.zoom = "";
  document.documentElement.classList.toggle("high-contrast", prefs.highContrast);
}

/** Bump app zoom by ±step percent and persist. */
export function bumpUiZoom(delta: number): AppPreferences {
  const cur = loadPreferences();
  const next = {
    ...cur,
    uiZoom: clampUiZoom(cur.uiZoom + delta),
  };
  savePreferences(next);
  return next;
}

export function resetUiZoom(): AppPreferences {
  const next = { ...loadPreferences(), uiZoom: 100 };
  savePreferences(next);
  return next;
}
