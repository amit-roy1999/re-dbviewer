import { foldAll, ensureSyntaxTree, foldEffect, syntaxTree, unfoldAll } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";

export const FOLD_MIN_LINES = 20;
export const FOLD_MIN_DOC_LINES = 200;

/**
 * Fold big Object/Array nodes. Rows mode (default): skips the top-level array
 * and its row objects. rootIsValue: skips only the root value itself.
 * Returns number of ranges folded.
 */
export function foldLargeRanges(
  view: EditorView,
  opts: { minLines?: number; minDocLines?: number; rootIsValue?: boolean } = {},
): number {
  const { minLines = FOLD_MIN_LINES, minDocLines = FOLD_MIN_DOC_LINES } = opts;
  const state = view.state;
  if (state.doc.lines <= minDocLines) return 0;
  const skipDepth = opts.rootIsValue ? 1 : 2;
  const effects: ReturnType<typeof foldEffect.of>[] = [];
  let depth = 0;
  // parse is incremental/viewport-bound; force a full parse (bounded)
  (ensureSyntaxTree(state, state.doc.length, 2000) ?? syntaxTree(state)).iterate({
    enter: (node) => {
      const isVal = node.name === "Object" || node.name === "Array";
      if (isVal) {
        depth++;
        if (
          depth > skipDepth &&
          state.doc.lineAt(node.to).number - state.doc.lineAt(node.from).number >
            minLines
        ) {
          // same range lang-json's foldInside gives; foldable() can miss when
          // the cached tree is partial in a fresh view
          if (node.to - node.from > 2) {
            effects.push(foldEffect.of({ from: node.from + 1, to: node.to - 1 }));
          }
        }
      }
    },
    leave: (node) => {
      if (node.name === "Object" || node.name === "Array") depth--;
    },
  });
  if (effects.length) view.dispatch({ effects });
  return effects.length;
}

export function foldAllRanges(view: EditorView): void {
  foldAll(view);
}

export function unfoldAllRanges(view: EditorView): void {
  unfoldAll(view);
}
