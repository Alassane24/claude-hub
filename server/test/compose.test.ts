// server/test/compose.test.ts
import { describe, it, expect, vi } from "vitest";
import { composeHandoff, gitDiffStat } from "../src/compose.js";

describe("composeHandoff", () => {
  it("substitutes {{output}} and appends a diff when {{diff}} present", () => {
    const out = composeHandoff({
      finalMessage: "  done the thing  ",
      template: "REVIEW THIS:\n{{output}}\n\nDIFF:\n{{diff}}",
      diffStat: " a.ts | 2 +-\n",
    });
    expect(out).toBe("REVIEW THIS:\ndone the thing\n\nDIFF:\na.ts | 2 +-");
  });

  it("appends output + diff when the template has no placeholders", () => {
    const out = composeHandoff({ finalMessage: "summary", template: "Supervisor, please audit:", diffStat: "x | 1 +" });
    expect(out).toBe("Supervisor, please audit:\n\nsummary\n\nChanged files:\nx | 1 +");
  });

  it("omits the diff section entirely when there is none", () => {
    const out = composeHandoff({ finalMessage: "msg", template: "T:\n{{output}}\n{{diff}}", diffStat: null });
    expect(out).toBe("T:\nmsg");
  });
});

describe("gitDiffStat", () => {
  it("returns the diff text via the injected exec", () => {
    const exec = vi.fn(() => " a.ts | 1 +\n");
    expect(gitDiffStat("A:/p", exec as unknown as typeof import("node:child_process").execFileSync)).toBe(" a.ts | 1 +\n");
    expect(exec).toHaveBeenCalledWith("git", ["-C", "A:/p", "diff", "--stat"], { encoding: "utf8", timeout: 5000 });
  });
  it("returns empty string on error (never throws)", () => {
    const exec = vi.fn(() => { throw new Error("not a repo"); });
    expect(gitDiffStat("A:/p", exec as unknown as typeof import("node:child_process").execFileSync)).toBe("");
  });
});
