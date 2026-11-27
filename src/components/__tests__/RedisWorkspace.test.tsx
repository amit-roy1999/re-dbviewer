import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FULL_PERMISSIONS, type SavedConnection } from "@/types";
import { redisCommandKind } from "@/lib/redisApi";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args?: { key?: string }) => {
    if (cmd === "redis_scan") return { cursor: "0", keys: ["user:1"] };
    if (cmd === "redis_dbsize") return 1;
    if (cmd === "redis_info") return "7.2.4";
    if (cmd === "redis_key") {
      return { key: args?.key ?? "", kind: "string", ttl: -1, text: "ada", editable: true };
    }
    if (cmd === "redis_command") return "PONG";
    return null;
  }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: vi.fn().mockResolvedValue(true) }));

import RedisWorkspace from "@/components/redis/RedisWorkspace";

afterEach(cleanup);

const connection: SavedConnection = {
  id: "r1",
  name: "Local Redis",
  engine: "redis",
  categoryId: null,
  categoryName: null,
  isFavorite: false,
  accentColor: "#dc2626",
  config: { host: "127.0.0.1", port: 6379, dbIndex: 0 },
  permissions: FULL_PERMISSIONS,
};

describe("RedisWorkspace", () => {
  it("lists a key and shows its string value", async () => {
    const user = userEvent.setup();
    render(<RedisWorkspace connection={connection} visible onBack={() => {}} />);
    await user.click(await screen.findByRole("button", { name: "user:1" }));
    await waitFor(() => expect(screen.getByTestId("redis-value")).toHaveValue("ada"));
    expect(redisCommandKind("DEL user:1")).toBe("destructive");
    expect(redisCommandKind("PING")).toBe("read");
  });
});
