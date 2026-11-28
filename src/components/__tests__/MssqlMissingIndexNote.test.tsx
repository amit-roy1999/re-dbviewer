import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/lib/notify", () => ({ notify: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/clipboard", () => ({ copyText: vi.fn().mockResolvedValue(undefined) }));

import { MssqlMissingIndexNote } from "@/components/MssqlMissingIndexNote";
import { copyText } from "@/lib/clipboard";

const m = {
  impact: 87.4,
  table: "dbo.orders",
  equality: ["customer_id"],
  inequality: ["created"],
  include: ["total"],
  createSql: "CREATE NONCLUSTERED INDEX [IX_orders] ON [dbo].[orders] ([customer_id],[created]) INCLUDE ([total])",
};

describe("MssqlMissingIndexNote", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("renders nothing when empty", () => {
    render(<MssqlMissingIndexNote missing={[]} />);
    expect(screen.queryByTestId("mssql-missing-index")).toBeNull();
  });

  it("renders suggestion and copies", async () => {
    const onCopy = vi.fn();
    const onOpen = vi.fn();
    render(<MssqlMissingIndexNote missing={[m]} onCopy={onCopy} onOpenInEditor={onOpen} />);
    expect(screen.getByText("dbo.orders")).toBeTruthy();
    expect(screen.getByText(/87%/)).toBeTruthy();
    expect(screen.getByText(/customer_id, created/)).toBeTruthy();
    await userEvent.click(screen.getByTestId("mssql-missing-index-copy"));
    await waitFor(() => expect(onCopy).toHaveBeenCalledWith(m.createSql));
    expect(copyText).toHaveBeenCalledWith(m.createSql);
    await userEvent.click(screen.getByText("Insert in editor"));
    expect(onOpen).toHaveBeenCalledWith(m.createSql);
  });
});
