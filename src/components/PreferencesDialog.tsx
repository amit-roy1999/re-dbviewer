import { useEffect, useState } from "react";
import {
  type AppPreferences,
  DEFAULT_PREFS,
  UI_ZOOM_MAX,
  UI_ZOOM_MIN,
  clampUiZoom,
  loadPreferences,
  savePreferences,
} from "@/lib/preferences";
import { exportDiagnostics, logError } from "@/lib/diagnostics";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";

type Props = {
  open: boolean;
  onClose: () => void;
  onSaved?: (prefs: AppPreferences) => void;
};

export function PreferencesDialog({ open, onClose, onSaved }: Props) {
  const [prefs, setPrefs] = useState<AppPreferences>(DEFAULT_PREFS);
  const [exportStatus, setExportStatus] = useState("");

  useEffect(() => {
    if (open) {
      setPrefs(loadPreferences());
      setExportStatus("");
    }
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="gap-0 p-0 sm:max-w-md">
        <DialogHeader className="border-b border-border px-4 py-2">
          <DialogTitle className="text-sm font-semibold">Preferences</DialogTitle>
          <DialogDescription className="sr-only">Application preferences</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 px-4 py-3 text-xs">
          <label className="flex items-center justify-between gap-3">
            <span>App zoom (%)</span>
            <Input
              type="number"
              className="h-7 w-20"
              min={UI_ZOOM_MIN}
              max={UI_ZOOM_MAX}
              step={10}
              value={prefs.uiZoom ?? 100}
              onChange={(e) =>
                setPrefs((p) => ({
                  ...p,
                  uiZoom: clampUiZoom(Number(e.target.value) || 100),
                }))
              }
            />
          </label>
          <label className="flex items-center justify-between gap-3">
            <span>Editor font size</span>
            <Input
              type="number"
              className="h-7 w-20"
              min={10}
              max={24}
              value={prefs.editorFontSize}
              onChange={(e) =>
                setPrefs((p) => ({
                  ...p,
                  editorFontSize: Number(e.target.value) || 13,
                }))
              }
            />
          </label>
          <label className="flex items-center justify-between gap-3">
            <span>Sidebar font size</span>
            <Input
              type="number"
              data-testid="pref-sidebar-font"
              className="h-7 w-20"
              min={12}
              max={20}
              value={prefs.sidebarFontSize ?? 12}
              onChange={(e) =>
                setPrefs((p) => ({
                  ...p,
                  sidebarFontSize: Math.min(20, Math.max(12, Number(e.target.value) || 12)),
                }))
              }
            />
          </label>
          <label className="flex items-center justify-between gap-3">
            <span>Tab size</span>
            <Input
              type="number"
              className="h-7 w-20"
              min={1}
              max={8}
              value={prefs.editorTabSize}
              onChange={(e) =>
                setPrefs((p) => ({
                  ...p,
                  editorTabSize: Number(e.target.value) || 2,
                }))
              }
            />
          </label>
          <label className="flex items-center justify-between gap-3">
            <span>Default LIMIT</span>
            <Input
              type="number"
              className="h-7 w-20"
              min={1}
              max={10000}
              value={prefs.defaultLimit}
              onChange={(e) =>
                setPrefs((p) => ({
                  ...p,
                  defaultLimit: Number(e.target.value) || 100,
                }))
              }
            />
          </label>
          <label className="flex items-center justify-between gap-3">
            <span title="Server-side time limit for MongoDB queries (maxTimeMS). 0 = no limit.">
              Query timeout (s)
            </span>
            <Input
              type="number"
              className="h-7 w-20"
              min={0}
              max={3600}
              value={prefs.queryTimeoutSec}
              onChange={(e) =>
                setPrefs((p) => ({
                  ...p,
                  queryTimeoutSec: Math.max(0, Number(e.target.value) || 0),
                }))
              }
            />
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={prefs.editorSoftWrap}
              onChange={(e) =>
                setPrefs((p) => ({ ...p, editorSoftWrap: e.target.checked }))
              }
            />
            Soft wrap
          </label>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={prefs.editorLiveCheck}
              onChange={(e) =>
                setPrefs((p) => ({ ...p, editorLiveCheck: e.target.checked }))
              }
            />
            <span>
              Live SQL syntax check
              <span className="block text-xs text-muted-foreground">
                Checks the statement under the cursor with the server without
                running it (PostgreSQL, MySQL, SQLite)
              </span>
            </span>
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={prefs.confirmDestructive}
              onChange={(e) =>
                setPrefs((p) => ({
                  ...p,
                  confirmDestructive: e.target.checked,
                }))
              }
            />
            Confirm DELETE / DROP / TRUNCATE
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={prefs.highContrast}
              onChange={(e) =>
                setPrefs((p) => ({ ...p, highContrast: e.target.checked }))
              }
            />
            High contrast
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={!!prefs.aiAssistLocal}
              onChange={(e) =>
                setPrefs((p) => ({ ...p, aiAssistLocal: e.target.checked }))
              }
            />
            Local AI SQL assist (templates only, no network)
          </label>
          <label className="flex items-center justify-between gap-3">
            <span>Git scripts folder</span>
            <Input
              className="h-7 w-56"
              placeholder="(none)"
              value={prefs.scriptsFolder ?? ""}
              onChange={(e) =>
                setPrefs((p) => ({ ...p, scriptsFolder: e.target.value }))
              }
            />
          </label>
          <div className="flex items-center justify-between gap-3">
            <div>
              <label htmlFor="pref-query-params">
                Detect :name and ${"{name}"} query parameters
              </label>
              <p className="text-xs text-muted-foreground">
                Ask for values before running SQL that contains them.
              </p>
            </div>
            <Switch
              id="pref-query-params"
              checked={prefs.queryParams}
              onCheckedChange={(c) => setPrefs((p) => ({ ...p, queryParams: c }))}
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <div>
              <label htmlFor="pref-stream-results">Stream query results</label>
              <p className="text-xs text-muted-foreground">
                Show rows as they arrive (SQL engines). Off uses the classic
                one-shot fetch.
              </p>
            </div>
            <Switch
              id="pref-stream-results"
              checked={prefs.streamResults}
              onCheckedChange={(c) => setPrefs((p) => ({ ...p, streamResults: c }))}
            />
          </div>
          <label className="flex items-center justify-between gap-3">
            <span>Result row cap</span>
            <NativeSelect
              id="pref-result-row-cap"
              className="h-7 w-28"
              value={String(prefs.resultRowCap)}
              onChange={(e) =>
                setPrefs((p) => ({ ...p, resultRowCap: Number(e.target.value) }))
              }
            >
              {[10_000, 50_000, 100_000, 250_000, 1_000_000].map((n) => (
                <option key={n} value={n}>
                  {n.toLocaleString("en-US")}
                </option>
              ))}
            </NativeSelect>
          </label>
          <div className="border-t border-border pt-3">
            <div className="mb-1 font-medium text-foreground">Diagnostics</div>
            <p className="mb-2 text-xs text-muted-foreground">
              Local error log only — no network upload. Export omits passwords,
              SQL, hostnames, and usernames.
            </p>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                type="button"
                onClick={() => {
                  void (async () => {
                    try {
                      const ok = await exportDiagnostics();
                      setExportStatus(ok ? "Saved." : "Cancelled.");
                    } catch {
                      setExportStatus("Export failed.");
                      logError("export_diagnostics failed");
                    }
                  })();
                }}
              >
                Export diagnostics…
              </Button>
              {exportStatus ? (
                <span className="text-xs text-muted-foreground">
                  {exportStatus}
                </span>
              ) : null}
            </div>
          </div>
        </div>
        <div className="flex justify-end gap-2 border-t border-border px-4 py-2">
          <Button size="sm" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={() => {
              savePreferences(prefs);
              onSaved?.(prefs);
              onClose();
            }}
          >
            Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
