import { useEffect, useRef } from "react";
import { EditorView, basicSetup } from "codemirror";
import { Compartment, EditorState } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { json } from "@codemirror/lang-json";
import { editorHighlightExt, isDomDark } from "@/lib/cmSqlHighlight";
import { registerEditor } from "@/lib/clipboard";
import { usePreferences } from "@/lib/preferences";
import { foldLargeRanges } from "@/lib/jsonFold";
import { cn } from "@/lib/utils";

type Props = {
  value: string;
  onChange: (v: string) => void;
  /** Ctrl/Cmd+Enter. */
  onRun?: () => void;
  readOnly?: boolean;
  className?: string;
  testId?: string;
  ariaLabel?: string;
};

/** CodeMirror for mongosh / Extended JSON text (JSON highlighting is close enough). */
export function MongoCodeEditor({ value, onChange, onRun, readOnly, className, testId, ariaLabel }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const cbRef = useRef({ onChange, onRun });
  cbRef.current = { onChange, onRun };
  const theme = useRef(new Compartment());
  const prefs = usePreferences();

  useEffect(() => {
    if (!hostRef.current) return;
    const view = new EditorView({
      parent: hostRef.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          keymap.of([
            {
              key: "Mod-Enter",
              preventDefault: true,
              run: () => {
                cbRef.current.onRun?.();
                return true;
              },
            },
          ]),
          basicSetup,
          json(),
          theme.current.of(editorHighlightExt(isDomDark())),
          EditorState.readOnly.of(!!readOnly),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) cbRef.current.onChange(u.state.doc.toString());
          }),
          EditorView.contentAttributes.of({ "aria-label": ariaLabel ?? "Editor" }),
          EditorView.theme({
            "&": { height: "100%", fontSize: `${prefs.editorFontSize}px` },
            ".cm-scroller": { fontFamily: "var(--font-mono, ui-monospace, monospace)" },
          }),
        ],
      }),
    });
    viewRef.current = view;
    foldLargeRanges(view, { rootIsValue: true });
    const unregister = registerEditor(view);
    const obs = new MutationObserver(() => {
      view.dispatch({ effects: theme.current.reconfigure(editorHighlightExt(isDomDark())) });
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => {
      obs.disconnect();
      unregister();
      view.destroy();
      viewRef.current = null;
    };
    // editor is created once; value sync happens below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (view && view.state.doc.toString() !== value) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
      foldLargeRanges(view, { rootIsValue: true });
    }
  }, [value]);

  return (
    <div
      ref={hostRef}
      data-testid={testId}
      className={cn("min-h-0 overflow-hidden rounded-md border border-border bg-background", className)}
    />
  );
}
