import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AppMenuBar } from "../AppMenuBar";

vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: vi.fn() }));

describe("AppMenuBar Tools", () => {
  it("renders an aria-hidden svg icon on every item", async () => {
    render(
      <AppMenuBar
        connected
        engine="postgres"
        onDisconnect={() => {}}
        onNewWindow={() => {}}
        onPreferences={() => {}}
      />,
    );
    await userEvent.click(screen.getByTestId("menubar-tools"));
    const items = await screen.findAllByRole("menuitem");
    expect(items.length).toBeGreaterThan(5);
    for (const it of items) {
      const svg = it.querySelector("svg");
      expect(svg, it.textContent ?? "").not.toBeNull();
      expect(svg?.getAttribute("aria-hidden")).toBe("true");
    }
  });
});
