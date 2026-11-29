import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWindowedRows, type WindowedRowsOpts } from "../useWindowedRows";

function container(scrollTop: number, clientHeight: number) {
  const el = document.createElement("div");
  Object.defineProperty(el, "clientHeight", { value: clientHeight, configurable: true });
  el.scrollTop = scrollTop;
  return { current: el };
}

const base = { count: 100_000, rowHeight: 28, overscan: 0, enabled: true };

function setup(scrollTop: number, clientHeight: number, o: Partial<WindowedRowsOpts> = {}) {
  const scrollRef = container(scrollTop, clientHeight);
  const hook = renderHook((p: Partial<WindowedRowsOpts>) => useWindowedRows({ ...base, scrollRef, ...p }), {
    initialProps: o,
  });
  return { scrollRef, hook };
}

describe("useWindowedRows", () => {
  beforeEach(() => {
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});
  });
  afterEach(() => vi.unstubAllGlobals());

  it("windows around scrollTop", () => {
    const { hook } = setup(28_000, 560);
    const r = hook.result.current;
    expect(r.start).toBe(1000);
    expect(r.end).toBe(1021);
    expect(r.padTop).toBe(28_000);
    expect(r.padBottom).toBe(100_000 * 28 - 1021 * 28);
  });

  it("applies overscan and clamps", () => {
    const { hook } = setup(0, 560, { overscan: 12 });
    expect(hook.result.current.start).toBe(0);
    expect(hook.result.current.end).toBe(21 + 12);
  });

  it("uses 40 rows when clientHeight is 0", () => {
    const { hook } = setup(0, 0);
    expect(hook.result.current.end).toBe(41);
  });

  it("extra row shifts later rows", () => {
    const { hook } = setup(28 * 10 + 100, 560, { extra: { afterIndex: 4, height: 100 } });
    const r = hook.result.current;
    expect(r.start).toBe(10);
    expect(r.padTop).toBe(280 + 100);
    expect(r.padBottom).toBe(100_000 * 28 + 100 - (r.end * 28 + 100));
  });

  it("disabled renders everything", () => {
    const { hook } = setup(28_000, 560, { count: 500, enabled: false });
    expect(hook.result.current).toMatchObject({ start: 0, end: 500, padTop: 0, padBottom: 0 });
  });

  it("onScroll updates window; scrollToIndex sets scrollTop", () => {
    const { scrollRef, hook } = setup(0, 560);
    scrollRef.current.scrollTop = 2800;
    act(() => hook.result.current.onScroll());
    expect(hook.result.current.start).toBe(100);
    act(() => hook.result.current.scrollToIndex(5000));
    expect(scrollRef.current.scrollTop).toBe(5000 * 28);
    expect(hook.result.current.start).toBe(5000);
  });
});
