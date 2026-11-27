import { describe, expect, it, vi } from "vitest";

vi.mock("sonner", () => {
  const toast = Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn(),
  });
  return { toast };
});

import { toast } from "sonner";
import { notify } from "@/lib/notify";

describe("notify", () => {
  it("success uses 3000 ms", () => {
    notify.success("ok");
    expect(toast.success).toHaveBeenCalledWith("ok", { duration: 3000 });
  });
  it("error defaults to 8000 ms and passes id", () => {
    notify.error("bad", { id: "x" });
    expect(toast.error).toHaveBeenCalledWith("bad", { duration: 8000, id: "x" });
  });
  it("dismiss forwards id", () => {
    notify.dismiss("x");
    expect(toast.dismiss).toHaveBeenCalledWith("x");
  });
});
