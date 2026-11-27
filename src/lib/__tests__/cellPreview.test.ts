import { describe, expect, it } from "vitest";
import {
  bytesToHexDump,
  bytesToImageDataUrl,
  classifyCellPreview,
} from "@/lib/cellPreview";

describe("cellPreview", () => {
  it("classifies PNG bytes as image", () => {
    const png = Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(classifyCellPreview(png)).toBe("image");
    expect(bytesToImageDataUrl(png)?.startsWith("data:image/png;base64,")).toBe(
      true,
    );
  });

  it("hex-dumps arbitrary binary", () => {
    const bytes = Uint8Array.from([0x00, 0x01, 0x41, 0xff]);
    expect(classifyCellPreview(bytes)).toBe("hex");
    const dump = bytesToHexDump(bytes)!;
    expect(dump).toMatch(/0000/);
    expect(dump).toMatch(/41/);
  });

  it("detects \\x hex as hex", () => {
    expect(classifyCellPreview("\\x00010203ff")).toBe("hex");
    const dump = bytesToHexDump("\\x00014100")!;
    expect(dump).toMatch(/00 01 41 00/);
    expect(bytesToImageDataUrl("\\x00014100")).toBeNull();
  });

  it("detects \\x image magic bytes", () => {
    const png = "\\x89504e470d0a1a0a0000000000000000";
    expect(classifyCellPreview(png)).toBe("image");
    expect(bytesToImageDataUrl(png)?.startsWith("data:image/png;base64,")).toBe(true);
    expect(classifyCellPreview("\\xffd8ffe000104a46")).toBe("image");
    expect(classifyCellPreview("\\x474946383961" + "00".repeat(4))).toBe("image");
    expect(
      classifyCellPreview("\\x52494646" + "00000000" + "57454250"),
    ).toBe("image");
  });

  it("rejects odd-length, empty and non-hex \\x values", () => {
    expect(classifyCellPreview("\\x0001020")).toBeNull();
    expect(classifyCellPreview("\\x")).toBeNull();
    expect(bytesToHexDump("\\x0")).toBeNull();
    expect(classifyCellPreview("\\xyz")).toBeNull();
    expect(classifyCellPreview("\\xzz")).toBeNull();
  });

  it("decodes a 64 KiB \\x value", () => {
    const big = "\\x" + "ab".repeat(65536);
    expect(classifyCellPreview(big)).toBe("hex");
    expect(bytesToHexDump(big)).toMatch(/total/);
  });

  it("ignores plain text", () => {
    expect(classifyCellPreview("hello")).toBeNull();
  });
});
