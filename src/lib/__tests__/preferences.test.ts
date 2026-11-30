import { beforeEach, describe, expect, it } from "vitest";
import {
  clampUiZoom,
  DEFAULT_PREFS,
  loadPreferences,
  savePreferences,
  UI_ZOOM_MAX,
  UI_ZOOM_MIN,
} from "@/lib/preferences";

describe("preferences", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = "";
    const root = document.getElementById("root") ?? document.createElement("div");
    root.id = "root";
    if (!root.parentElement) document.body.appendChild(root);
    root.style.cssText = "";
  });

  it("clamps zoom", () => {
    expect(clampUiZoom(10)).toBe(UI_ZOOM_MIN);
    expect(clampUiZoom(999)).toBe(UI_ZOOM_MAX);
    expect(clampUiZoom(NaN)).toBe(100);
  });

  it("load/save round trip", () => {
    expect(loadPreferences().uiZoom).toBe(DEFAULT_PREFS.uiZoom);
    savePreferences({ ...DEFAULT_PREFS, uiZoom: 120, editorFontSize: 15 });
    expect(loadPreferences().uiZoom).toBe(120);
    expect(loadPreferences().editorFontSize).toBe(15);
  });

  it("sidebar font size is applied as a CSS variable and clamped to 12-20px", () => {
    savePreferences({ ...DEFAULT_PREFS, sidebarFontSize: 16 });
    expect(document.documentElement.style.getPropertyValue("--sidebar-font-size")).toBe("16px");
    savePreferences({ ...DEFAULT_PREFS, sidebarFontSize: 40 });
    expect(document.documentElement.style.getPropertyValue("--sidebar-font-size")).toBe("20px");
    savePreferences({ ...DEFAULT_PREFS, sidebarFontSize: 5 });
    expect(document.documentElement.style.getPropertyValue("--sidebar-font-size")).toBe("12px");
    localStorage.setItem("re-dbviewer:preferences", JSON.stringify({ uiZoom: 90 }));
    expect(loadPreferences().sidebarFontSize).toBe(12);
  });

  it("editorLiveCheck defaults on and old stored prefs merge", () => {
    expect(DEFAULT_PREFS.editorLiveCheck).toBe(true);
    localStorage.setItem("re-dbviewer:preferences", JSON.stringify({ uiZoom: 90 }));
    expect(loadPreferences().editorLiveCheck).toBe(true);
    localStorage.setItem(
      "re-dbviewer:preferences",
      JSON.stringify({ editorLiveCheck: false }),
    );
    expect(loadPreferences().editorLiveCheck).toBe(false);
  });

  it("queryParams defaults on, old stored prefs merge, and persists", () => {
    expect(DEFAULT_PREFS.queryParams).toBe(true);
    localStorage.setItem("re-dbviewer:preferences", JSON.stringify({ uiZoom: 90 }));
    expect(loadPreferences().queryParams).toBe(true);
    savePreferences({ ...DEFAULT_PREFS, queryParams: false });
    expect(loadPreferences().queryParams).toBe(false);
  });
});
