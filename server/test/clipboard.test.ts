// server/test/clipboard.test.ts
import { describe, it, expect, vi } from "vitest";
import { setClipboard } from "../src/clipboard.js";

describe("setClipboard", () => {
  it("pipes the text to clip.exe via stdin", () => {
    const exec = vi.fn();
    const r = setClipboard("hello world", exec as unknown as typeof import("node:child_process").execFileSync);
    expect(r.ok).toBe(true);
    expect(exec).toHaveBeenCalledWith("clip.exe", [], { input: "hello world", timeout: 3000 });
  });
  it("returns ok:false with the message on failure (never throws)", () => {
    const exec = vi.fn(() => { throw new Error("clip missing"); });
    const r = setClipboard("x", exec as unknown as typeof import("node:child_process").execFileSync);
    expect(r.ok).toBe(false);
    expect(r.error).toBe("clip missing");
  });
});
