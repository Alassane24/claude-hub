// server/test/classify.test.ts
import { describe, it, expect } from "vitest";
// @ts-expect-error — plain .mjs module, no types
import { classify } from "../../hooks/lib/classify.mjs";

const config = {
  alwaysRoute: ["Write", "Edit", "MultiEdit", "NotebookEdit"],
  bashConsequential: ["\\bgit\\s+commit\\b", "\\bgit\\s+push\\b", "\\brm\\b", "\\bRemove-Item\\b", ">>?"],
};

describe("classify", () => {
  it("routes file mutations and reports the path", () => {
    expect(classify("Write", { file_path: "A:/p/x.ts", content: "..." }, config)).toEqual({ route: true, summary: "A:/p/x.ts" });
    expect(classify("Edit", { file_path: "A:/p/y.ts" }, config).route).toBe(true);
  });
  it("routes consequential Bash and reports the command", () => {
    expect(classify("Bash", { command: "git commit -m 'x'" }, config)).toEqual({ route: true, summary: "git commit -m 'x'" });
    expect(classify("Bash", { command: "rm -rf build" }, config).route).toBe(true);
    expect(classify("Bash", { command: "echo hi > out.txt" }, config).route).toBe(true);
  });
  it("defers read-only Bash and non-routed tools", () => {
    expect(classify("Bash", { command: "ls -la" }, config)).toEqual({ route: false, summary: "ls -la" });
    expect(classify("Bash", { command: "git status" }, config).route).toBe(false);
    expect(classify("Read", { file_path: "x" }, config).route).toBe(false);
    expect(classify("Grep", { pattern: "x" }, config).route).toBe(false);
  });
  it("fails open (never throws) when a pattern is an invalid regex", () => {
    // A malformed pattern is skipped; a valid one alongside it still matches.
    const mixed = { alwaysRoute: [], bashConsequential: ["[invalid", "\\brm\\b"] };
    expect(classify("Bash", { command: "rm foo" }, mixed).route).toBe(true);
    // All patterns bad → defers, never throws.
    const allBad = { alwaysRoute: [], bashConsequential: ["[bad", "(unclosed"] };
    expect(() => classify("Bash", { command: "anything" }, allBad)).not.toThrow();
    expect(classify("Bash", { command: "anything" }, allBad).route).toBe(false);
  });
});
