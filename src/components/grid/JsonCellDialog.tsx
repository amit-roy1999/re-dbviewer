import { useEffect, useMemo, useRef, useState } from "react";
import { EditorView, basicSetup } from "codemirror";
import { Compartment, EditorState } from "@codemirror/state";
import { json } from "@codemirror/lang-json";
import { ChevronsDownUp, ChevronsUpDown, ChevronDown, ChevronUp, Copy, CaseSensitive, Search, WrapText } from "lucide-react";
import { SearchQuery } from "@codemirror/search";
import { Decoration, ViewPlugin, type DecorationSet } from "@codemirror/view";
import { StateEffect, StateField } from "@codemirror/state";
import { unfoldEffect, foldedRanges } from "@codemirror/language";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { IconTip } from "@/components/ui/tooltip";
import { editorHighlightExt, isDomDark } from "@/lib/cmSqlHighlight";
import { parseJsonCell } from "@/lib/jsonCell";
import {
  foldAllRanges,
  foldLargeRanges,
  unfoldAllRanges,
} from "@/lib/jsonFold";
import { copyText } from "@/lib/clipboard";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";

type Props = {
  /** `null` = closed. */
  target: { title: string; value: unknown } | null;
  onClose: () => void;
};

// Own headless match highlighting: @codemirror/search only decorates while its panel is open.
const setHl = StateEffect.define<SearchQuery | null>();
const hlField = StateField.define<SearchQuery | null>({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setHl)) return e.value;
    return v;
  },
});
const matchMark = Decoration.mark({ class: "cm-searchMatch" });
const curMark = Decoration.mark({ class: "cm-searchMatch cm-searchMatch-selected" });
const hlPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet = Decoration.none;
    constructor(v: EditorView) { this.build(v); }
    update(u: { view: EditorView; docChanged: boolean; viewportChanged: boolean; selectionSet: boolean; transactions: readonly unknown[] }) {
      this.build(u.view);
    }
    build(v: EditorView) {
      const q = v.state.field(hlField);
      if (!q || !q.valid) { this.decorations = Decoration.none; return; }
      const sel = v.state.selection.main;
      const ranges: ReturnType<typeof matchMark.range>[] = [];
      for (const { from, to } of v.visibleRanges) {
        const c = q.getCursor(v.state, from, to);
        for (let r = c.next(); !r.done && ranges.length < 3000; r = c.next()) {
          const m = r.value;
          ranges.push((m.from === sel.from && m.to === sel.to ? curMark : matchMark).range(m.from, m.to));
        }
      }
      this.decorations = Decoration.set(ranges, true);
    }
  },
  { decorations: (p) => p.decorations },
);
const hlTheme = EditorView.baseTheme({
  ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--search-match) 35%, transparent)", borderRadius: "2px", outline: "1px solid color-mix(in srgb, var(--search-match) 60%, transparent)" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "color-mix(in srgb, var(--search-match-active) 55%, transparent)", outline: "1px solid var(--search-match-active)" },
});

function findMatch(v: EditorView, q: SearchQuery, dir: 1 | -1): { from: number; to: number } | null {
  const st = v.state, sel = st.selection.main, len = st.doc.length;
  if (dir === 1) {
    for (const [a, b] of [[sel.to, len], [0, sel.to]]) {
      const r = q.getCursor(st, a, b).next();
      if (!r.done) return r.value;
    }
    return null;
  }
  for (const [a, b] of [[0, sel.from], [sel.from, len]]) {
    let last: { from: number; to: number } | null = null;
    const c = q.getCursor(st, a, b);
    for (let r = c.next(); !r.done; r = c.next()) last = r.value;
    if (last) return last;
  }
  return null;
}

function toText(value: unknown): string {
  const parsed = parseJsonCell(value);
  if (parsed !== undefined) return JSON.stringify(parsed, null, 2);
  return typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? "";
}

function JsonEditor({ text, wrap, viewRef }: {
  text: string;
  wrap: boolean;
  viewRef: React.MutableRefObject<EditorView | null>;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const wrapComp = useRef(new Compartment());
  const hlComp = useRef(new Compartment());
  const wrapInit = useRef(wrap);

  useEffect(() => {
    if (!hostRef.current) return;
    const view = new EditorView({
      doc: text,
      parent: hostRef.current,
      extensions: [
        basicSetup,
        hlField,
        hlPlugin,
        hlTheme,
        json(),
        EditorState.readOnly.of(true),
        hlComp.current.of(editorHighlightExt(isDomDark())),
        wrapComp.current.of(wrapInit.current ? EditorView.lineWrapping : []),
        EditorView.theme({
          "&": { fontSize: "12px", height: "100%" },
          ".cm-scroller": { fontFamily: "var(--font-mono, ui-monospace, monospace)" },
          "&.cm-focused": { outline: "none" },
        }),
      ],
    });
    viewRef.current = view;
    foldLargeRanges(view, { rootIsValue: true });
    const obs = new MutationObserver(() =>
      view.dispatch({ effects: hlComp.current.reconfigure(editorHighlightExt(isDomDark())) }),
    );
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => {
      obs.disconnect();
      view.destroy();
      viewRef.current = null;
    };
  }, [text, viewRef]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: wrapComp.current.reconfigure(wrap ? EditorView.lineWrapping : []),
    });
  }, [wrap, viewRef]);

  return <div ref={hostRef} data-testid="json-cell-editor" className="min-h-0 flex-1 overflow-hidden rounded border border-border" />;
}

export function JsonCellDialog({ target, onClose }: Props) {
  const viewRef = useRef<EditorView | null>(null);
  const [wrap, setWrap] = useState(false);
  const text = useMemo(() => (target ? toText(target.value) : ""), [target]);
  const lines = useMemo(() => (text ? text.split("\n").length : 0), [text]);
  const [q, setQ] = useState("");
  const [cs, setCs] = useState(false);
  const [count, setCount] = useState<{ cur: number; total: number; capped: boolean } | null>(null);

  // reveal: unfold any folded range containing the selection, then scroll to it
  function reveal(view: EditorView) {
    const { from, to } = view.state.selection.main;
    const eff: ReturnType<typeof unfoldEffect.of>[] = [];
    foldedRanges(view.state).between(from, to, (f, t) => {
      eff.push(unfoldEffect.of({ from: f, to: t }));
    });
    view.dispatch({ effects: [...eff, EditorView.scrollIntoView(from, { y: "center" })] });
  }
  function go(dir: 1 | -1) {
    const v = viewRef.current;
    if (!v || !q) return;
    const m = findMatch(v, new SearchQuery({ search: q, caseSensitive: cs }), dir);
    if (m) v.dispatch({ selection: { anchor: m.from, head: m.to } });
    reveal(v);
    recount(v);
  }
  function recount(v: EditorView) {
    if (!q) return setCount(null);
    const cur = new SearchQuery({ search: q, caseSensitive: cs }).getCursor(v.state);
    const sel = v.state.selection.main;
    let total = 0, idx = 0, capped = false;
    for (let r = cur.next(); !r.done; r = cur.next()) {
      if (++total === 1e4) { capped = true; break; }
      if (r.value.from === sel.from && r.value.to === sel.to) idx = total;
    }
    setCount({ cur: idx, total, capped });
  }
  // debounced: apply the query (highlights all matches), count, jump to first
  useEffect(() => {
    const t = setTimeout(() => {
      const v = viewRef.current;
      if (!v) return;
      const query = new SearchQuery({ search: q, caseSensitive: cs });
      v.dispatch({ effects: setHl.of(q ? query : null) });
      if (!q) return setCount(null);
      const m = findMatch(v, query, 1);
      if (m) v.dispatch({ selection: { anchor: m.from, head: m.to } });
      reveal(v);
      recount(v);
    }, 150);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, cs, text]);

  const kb = (new Blob([text]).size / 1024).toFixed(1);

  return (
    <Dialog open={target != null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        data-testid="json-cell-dialog"
        onEscapeKeyDown={(e) => { if (q) { e.preventDefault(); setQ(""); } }}
        className="flex h-[80vh] flex-col sm:max-w-4xl"
      >
        <DialogHeader>
          <DialogTitle>{target?.title}</DialogTitle>
          <DialogDescription className="sr-only">Read-only JSON value</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-1">
          <Button type="button" size="sm" variant="outline" data-testid="json-cell-expand"
            onClick={() => viewRef.current && unfoldAllRanges(viewRef.current)}>
            <ChevronsUpDown className="size-3.5" /> Expand all
          </Button>
          <Button type="button" size="sm" variant="outline" data-testid="json-cell-collapse"
            onClick={() => viewRef.current && foldAllRanges(viewRef.current)}>
            <ChevronsDownUp className="size-3.5" /> Collapse all
          </Button>
          <IconTip label="Copy JSON">
            <Button type="button" size="icon-sm" variant="outline" aria-label="Copy JSON"
              data-testid="json-cell-copy"
              onClick={() =>
                copyText(text).then(
                  () => notify.success("JSON copied"),
                  () => notify.error("Copy failed"),
                )}>
              <Copy className="size-3.5" />
            </Button>
          </IconTip>
          <IconTip label="Toggle line wrap">
            <Button type="button" size="icon-sm" variant="outline" aria-label="Toggle line wrap"
              aria-pressed={wrap} data-testid="json-cell-wrap"
              className={cn(wrap && "bg-muted")}
              onClick={() => setWrap((w) => !w)}>
              <WrapText className="size-3.5" />
            </Button>
          </IconTip>
          <div className="relative ml-2 w-48">
            <Search className="pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="h-7 pl-7 text-xs"
              placeholder="Search in JSON"
              aria-label="Search in JSON"
              data-testid="json-cell-search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") { e.preventDefault(); go(e.shiftKey ? -1 : 1); }
                if (e.key === "Escape" && q) { e.preventDefault(); e.stopPropagation(); setQ(""); }
              }}
            />
          </div>
          <span className="min-w-12 text-xs text-muted-foreground" data-testid="json-cell-search-count">
            {count ? `${count.cur} / ${count.total.toLocaleString()}${count.capped ? "+" : ""}` : ""}
          </span>
          <IconTip label="Previous match">
            <Button type="button" size="icon-sm" variant="outline" aria-label="Previous match"
              data-testid="json-cell-search-prev" onClick={() => go(-1)}>
              <ChevronUp className="size-3.5" />
            </Button>
          </IconTip>
          <IconTip label="Next match">
            <Button type="button" size="icon-sm" variant="outline" aria-label="Next match"
              data-testid="json-cell-search-next" onClick={() => go(1)}>
              <ChevronDown className="size-3.5" />
            </Button>
          </IconTip>
          <IconTip label="Match case">
            <Button type="button" size="icon-sm" variant="outline" aria-label="Match case"
              aria-pressed={cs} data-testid="json-cell-search-case"
              className={cn(cs && "bg-muted")} onClick={() => setCs((c) => !c)}>
              <CaseSensitive className="size-3.5" />
            </Button>
          </IconTip>
          <span className="ml-auto text-xs text-muted-foreground">
            {kb} KB · {lines.toLocaleString()} lines
          </span>
        </div>
        {target ? <JsonEditor text={text} wrap={wrap} viewRef={viewRef} /> : null}
      </DialogContent>
    </Dialog>
  );
}
