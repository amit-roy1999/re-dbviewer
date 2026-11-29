import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FULL_PERMISSIONS, type SavedConnection } from "@/types";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  Channel: class {
    onmessage: ((e: unknown) => void) | null = null;
  },
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: vi.fn().mockResolvedValue(true) }));

import RedisWorkspace from "@/components/redis/RedisWorkspace";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function setup() {
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string, args?: { key?: string; line?: string }) => {
    if (cmd === "redis_scan") return { cursor: "0", keys: ["user:1"], types: ["string"] };
    if (cmd === "redis_dbsize") return 1;
    if (cmd === "redis_info") return "7.2.4";
    if (cmd === "redis_key_meta") return { key: args?.key, kind: "string", ttlMs: -1, len: 3, encoding: null };
    if (cmd === "redis_key") return { key: args?.key ?? "", kind: "string", ttl: -1, text: "ada", editable: true };
    if (cmd === "redis_classify")
      return /^MONITOR/i.test(args?.line ?? "") ? { kind: "refused", reason: "Use the Profiler tab" } : { kind: "read" };
    if (cmd === "redis_command") return "PONG";
    return null;
  });
}

const connection: SavedConnection = {
  id: "r1",
  name: "Local Redis",
  engine: "redis",
  isFavorite: false,
  accentColor: "#dc2626",
  config: { host: "127.0.0.1", port: 6379, dbIndex: 0 },
  permissions: FULL_PERMISSIONS,
};

describe("RedisWorkspace", () => {
  it("lists a key and shows its string value", async () => {
    setup();
    const user = userEvent.setup();
    render(<RedisWorkspace connection={connection} visible onBack={() => {}} />);
    await user.click(await screen.findByRole("button", { name: "user:1" }));
    await waitFor(() => expect(screen.getByTestId("redis-string-value")).toHaveValue("ada"));
  });

  it("console asks the backend to classify and shows refusals", async () => {
    setup();
    const user = userEvent.setup();
    render(<RedisWorkspace connection={connection} visible onBack={() => {}} />);
    const box = await screen.findByTestId("redis-console");
    await user.clear(box);
    await user.type(box, "MONITOR");
    await user.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(screen.getByTestId("redis-output")).toHaveTextContent("Use the Profiler tab"));
    expect(invoke).not.toHaveBeenCalledWith("redis_command", expect.anything());
  });

  it("persists the tree delimiter per connection", async () => {
    setup();
    const user = userEvent.setup();
    render(<RedisWorkspace connection={connection} visible onBack={() => {}} />);
    await user.click(await screen.findByRole("button", { name: "Tree" }));
    const d = screen.getByLabelText("Key delimiter");
    await user.clear(d);
    await user.type(d, "/");
    expect(localStorage.getItem("re-dbviewer.redis.delim.r1")).toBe("/");
  });

  it("creates a typed key with create:true", async () => {
    setup();
    const user = userEvent.setup();
    render(<RedisWorkspace connection={connection} visible onBack={() => {}} />);
    await user.selectOptions(await screen.findByLabelText("New key type"), "hash");
    await user.type(screen.getByLabelText("New key"), "h1");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "redis_member_write",
        expect.objectContaining({ key: "h1", create: true, op: expect.objectContaining({ op: "hashSet" }) }),
      ),
    );
  });
});
