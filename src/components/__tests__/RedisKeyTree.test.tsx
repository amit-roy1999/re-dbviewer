import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import RedisKeyTree from "@/components/redis/RedisKeyTree";
import type { redisApi } from "@/lib/redisApi";

afterEach(cleanup);

const mk = (scan: (c: string, p: string) => Promise<{ cursor: string; keys: string[] }>) =>
  ({ scan: vi.fn(scan) }) as unknown as ReturnType<typeof redisApi> & { scan: ReturnType<typeof vi.fn> };

const props = { pattern: "*", delimiter: ":", selected: null, onSelect: () => {}, reloadToken: 0 };

describe("RedisKeyTree", () => {
  it("scans root, expands a folder with escaped glob, selects a key", async () => {
    const api = mk(async (_c, p) =>
      p === "*" ? { cursor: "0", keys: ["a[1]:x", "top"] } : { cursor: "0", keys: ["a[1]:x"] },
    );
    const onSelect = vi.fn();
    render(<RedisKeyTree {...props} api={api} onSelect={onSelect} />);
    const folder = await screen.findByRole("treeitem", { name: /a\[1\]/ });
    await userEvent.click(folder);
    await waitFor(() => expect(api.scan).toHaveBeenCalledWith("0", "a\\[1\\]:*", 1000, true));
    await userEvent.click(await screen.findByText("x"));
    expect(onSelect).toHaveBeenCalledWith("a[1]:x");
  });

  it("shows More while cursor != 0 and supports keyboard expand", async () => {
    const api = mk(async (c) => (c === "0" ? { cursor: "9", keys: ["f:a"] } : { cursor: "0", keys: ["g:b"] }));
    render(<RedisKeyTree {...props} api={api} />);
    await userEvent.click(await screen.findByRole("button", { name: "More" }));
    await screen.findByRole("treeitem", { name: /g/ });
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    screen.getByRole("treeitem", { name: /^f/ }).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("treeitem", { name: /^f/ }).getAttribute("aria-expanded")).toBe("true");
  });
});
