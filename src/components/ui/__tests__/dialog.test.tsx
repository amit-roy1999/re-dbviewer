import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

/** Blur regressions: transform-based centering / scale animation / backdrop blur soften text in WebKitGTK. */
describe("Dialog (crisp rendering)", () => {
  it("centers by layout, not by a fractional transform, and does not blur the backdrop", () => {
    render(
      <Dialog open>
        <DialogContent data-testid="dlg">
          <DialogTitle>t</DialogTitle>
          <DialogDescription>d</DialogDescription>
        </DialogContent>
      </Dialog>,
    );
    const content = document.querySelector('[data-slot="dialog-content"]')!.className;
    const overlay = document.querySelector('[data-slot="dialog-overlay"]')!.className;
    expect(content).toMatch(/\binset-0\b/);
    expect(content).toMatch(/\bm-auto\b/);
    expect(content).not.toMatch(/translate-/);
    expect(content).not.toMatch(/zoom-(in|out)/);
    expect(overlay).not.toMatch(/blur/);
  });
});
