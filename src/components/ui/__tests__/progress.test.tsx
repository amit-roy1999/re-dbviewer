import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Progress } from "@/components/ui/progress";
import { BusyBar } from "@/components/BusyBar";

afterEach(cleanup);

describe("Progress", () => {
  it("shows rounded percentage and aria-valuenow when determinate", () => {
    render(<Progress value={1} max={3} label="Copying" detail="1/3" />);
    const bar = screen.getByRole("progressbar");
    expect(bar).toHaveAttribute("aria-valuenow", "33");
    expect(screen.getByText("1/3 33%")).toBeInTheDocument();
    expect(screen.getByText("Copying")).toBeInTheDocument();
  });
  it("clamps to 0..100", () => {
    render(<Progress value={500} max={100} />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
  });
  it("is indeterminate without a value (no aria-valuenow, no percent)", () => {
    render(<Progress label="Working" />);
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
    expect(screen.queryByText(/%/)).toBeNull();
  });
});

describe("BusyBar", () => {
  it("renders a progressbar only while active", () => {
    const { rerender } = render(<BusyBar active={false} />);
    expect(screen.queryByTestId("busy-bar")).toBeNull();
    rerender(<BusyBar active />);
    expect(screen.getByTestId("busy-bar")).toHaveAttribute("aria-busy", "true");
  });
});
