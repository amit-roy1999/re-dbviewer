import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FULL_PERMISSIONS } from "@/types";

const calls: { cmd: string; args: Record<string, unknown> }[] = [];
let kind = "hash";
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    calls.push({ cmd, args });
    if (cmd === "redis_key_meta") return { key: "k", kind, ttlMs: 60000, len: 2, encoding: null };
    if (cmd === "redis_members")
      return kind === "hash"
        ? { cursor: "0", ordered: true, items: [{ field: "name", value: "Ada" }, { field: "age", value: "36" }] }
        : { cursor: "0", ordered: true, items: [{ id: "1-0", value: "", fields: [["a", "b"]] }] };
    if (cmd === "redis_stream_groups")
      return [{ name: "g1", consumers: 1, pending: 2, lastDeliveredId: "1-0", lag: 0, consumerList: [{ name: "c1", pending: 2, idleMs: 5000 }] }];
    return 1;
  }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: vi.fn().mockResolvedValue(true) }));

import RedisKeyPanel from "@/components/redis/RedisKeyPanel";
import { redisApi } from "@/lib/redisApi";

beforeEach(() => {
  calls.length = 0;
  kind = "hash";
});
afterEach(cleanup);

const mount = (permissions = FULL_PERMISSIONS, onDeleted = vi.fn()) =>
  render(
    <RedisKeyPanel api={redisApi("r1")} keyName="user:1" safeMode={false} permissions={permissions} onChanged={() => {}} onDeleted={onDeleted} />,
  );

describe("RedisKeyPanel", () => {
  it("shows header and hash members, edits a value", async () => {
    const user = userEvent.setup();
    mount();
    expect(await screen.findByText("Ada")).toBeInTheDocument();
    expect(screen.getByText(/ttl 60s/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Edit name" }));
    const input = screen.getByLabelText("Edit value");
    await user.clear(input);
    await user.type(input, "Grace{Enter}");
    await waitFor(() =>
      expect(calls.some((c) => c.cmd === "redis_member_write" && JSON.stringify(c.args.op) === JSON.stringify({ op: "hashSet", field: "name", value: "Grace" }))).toBe(true),
    );
  });

  it("removes a field", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: "Remove age" }));
    await waitFor(() => expect(calls.some((c) => c.cmd === "redis_member_write" && (c.args.op as { op: string }).op === "hashDel")).toBe(true));
  });

  it("hides write controls without permissions", async () => {
    mount({ ...FULL_PERMISSIONS, allowUpdate: false, allowDelete: false });
    await screen.findByText("Ada");
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
    expect(screen.getByRole("button", { name: "Delete key" })).toBeDisabled();
  });

  it("shows stream groups with consumers", async () => {
    const user = userEvent.setup();
    kind = "stream";
    mount();
    await screen.findByText("1-0");
    await user.click(screen.getByRole("button", { name: "Groups" }));
    await user.click(await screen.findByRole("button", { name: "Expand group g1" }));
    expect(screen.getByText("c1")).toBeInTheDocument();
  });

  it("deletes the key and notifies", async () => {
    const user = userEvent.setup();
    const onDeleted = vi.fn();
    mount(FULL_PERMISSIONS, onDeleted);
    await screen.findByText("Ada");
    await user.click(screen.getByRole("button", { name: "Delete key" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
  });
});
