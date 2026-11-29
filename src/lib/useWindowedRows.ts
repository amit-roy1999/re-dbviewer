import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

export type WindowedRows = {
  start: number;
  end: number; // [start, end) row indexes to render
  padTop: number;
  padBottom: number; // px for spacer <tr>s
  scrollToIndex(i: number): void;
  onScroll(): void; // attach to the scroll container
};

export type WindowedRowsOpts = {
  count: number;
  rowHeight: number;
  scrollRef: RefObject<HTMLElement | null>;
  overscan?: number; // default 12
  extra?: { afterIndex: number; height: number } | null; // variable-height row (FK peek)
  enabled: boolean; // false -> start 0, end count, pads 0
};

const FALLBACK_VIEWPORT_ROWS = 40; // clientHeight 0 (jsdom / hidden)

export function useWindowedRows(opts: WindowedRowsOpts): WindowedRows {
  const { count, rowHeight, scrollRef, overscan = 12, extra = null, enabled } = opts;
  const [view, setView] = useState({ top: 0, height: 0 });
  const raf = useRef(0);

  const measure = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const top = el.scrollTop;
    const height = el.clientHeight;
    setView((v) => (v.top === top && v.height === height ? v : { top, height }));
  }, [scrollRef]);

  const onScroll = useCallback(() => {
    if (raf.current) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = 0;
      measure();
    });
  }, [measure]);

  useEffect(() => {
    if (!enabled) return;
    measure();
    const el = scrollRef.current;
    let ro: ResizeObserver | undefined;
    if (el && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(measure);
      ro.observe(el);
    }
    return () => {
      ro?.disconnect();
      if (raf.current) cancelAnimationFrame(raf.current);
      raf.current = 0;
    };
  }, [enabled, measure, scrollRef]);

  const xh = extra ? extra.height : 0;
  const xa = extra ? extra.afterIndex : -1;
  const top = (i: number) => i * rowHeight + (extra && i > xa ? xh : 0);

  const scrollToIndex = useCallback(
    (i: number) => {
      const el = scrollRef.current;
      if (!el) return;
      const idx = Math.max(0, Math.min(i, count));
      el.scrollTop = idx * rowHeight + (idx > xa ? xh : 0);
      measure();
    },
    [scrollRef, count, rowHeight, xa, xh, measure],
  );

  if (!enabled || count <= 0) {
    return { start: 0, end: Math.max(0, count), padTop: 0, padBottom: 0, scrollToIndex, onScroll };
  }

  // Row index whose band contains y (inside the extra row -> its owner row).
  const indexAt = (y: number) => {
    if (extra) {
      const afterEnd = (xa + 1) * rowHeight;
      if (y >= afterEnd + xh) return Math.floor((y - xh) / rowHeight);
      if (y >= afterEnd) return xa;
    }
    return Math.floor(y / rowHeight);
  };

  const viewport = view.height > 0 ? view.height : FALLBACK_VIEWPORT_ROWS * rowHeight;
  const first = Math.max(0, Math.min(count - 1, indexAt(Math.max(0, view.top))));
  const last = Math.max(0, Math.min(count - 1, indexAt(Math.max(0, view.top) + viewport)));
  const start = Math.max(0, first - overscan);
  const end = Math.min(count, last + 1 + overscan);
  const total = count * rowHeight + (extra && xa < count ? xh : 0);
  return { start, end, padTop: top(start), padBottom: Math.max(0, total - top(end)), scrollToIndex, onScroll };
}
