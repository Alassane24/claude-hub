// server/test/transcript.test.ts
import { describe, it, expect } from "vitest";
import { emptyParseState, feed } from "../src/transcript.js";

const assistant = (tokens: Partial<Record<string, number>>, ts: string) =>
  JSON.stringify({
    type: "assistant",
    timestamp: ts,
    message: {
      model: "claude-fable-5",
      usage: {
        input_tokens: tokens.input ?? 0,
        output_tokens: tokens.output ?? 0,
        cache_creation_input_tokens: tokens.cw ?? 0,
        cache_read_input_tokens: tokens.cr ?? 0,
      },
    },
  });

const user = (text: string, ts: string) =>
  JSON.stringify({ type: "user", timestamp: ts, message: { content: text } });

describe("transcript parser", () => {
  it("accumulates tokens and turns across assistant lines", () => {
    let s = emptyParseState();
    s = feed(
      s,
      assistant({ input: 10, output: 5 }, "2026-06-12T10:00:00Z") +
        "\n" +
        assistant({ input: 20, output: 7, cw: 3, cr: 100 }, "2026-06-12T10:01:00Z") +
        "\n",
    );
    expect(s.turns).toBe(2);
    expect(s.tokens).toEqual({ input: 30, output: 12, cacheWrite: 3, cacheRead: 100 });
    expect(s.lastTimestamp).toBe(Date.parse("2026-06-12T10:01:00Z"));
    expect(s.model).toBe("claude-fable-5");
  });

  it("captures the first user text, string or block form", () => {
    let s = emptyParseState();
    s = feed(s, user("hello world", "2026-06-12T09:00:00Z") + "\n");
    expect(s.firstUserText).toBe("hello world");
    // later user messages don't overwrite it
    s = feed(s, user("second", "2026-06-12T09:01:00Z") + "\n");
    expect(s.firstUserText).toBe("hello world");

    let s2 = emptyParseState();
    const blockUser = JSON.stringify({
      type: "user",
      timestamp: "2026-06-12T09:00:00Z",
      message: { content: [{ type: "text", text: "from blocks" }] },
    });
    s2 = feed(s2, blockUser + "\n");
    expect(s2.firstUserText).toBe("from blocks");
  });

  it("holds an incomplete trailing line in carry until completed", () => {
    const line = assistant({ input: 1, output: 1 }, "2026-06-12T10:00:00Z");
    let s = emptyParseState();
    s = feed(s, line.slice(0, 20));
    expect(s.turns).toBe(0);
    expect(s.carry).toBe(line.slice(0, 20));
    s = feed(s, line.slice(20) + "\n");
    expect(s.turns).toBe(1);
    expect(s.carry).toBe("");
  });

  it("skips malformed and unknown lines without losing the rest", () => {
    let s = emptyParseState();
    const good = assistant({ input: 2, output: 2 }, "2026-06-12T10:00:00Z");
    s = feed(s, "not json at all\n{\"type\":\"queue-operation\",\"timestamp\":\"2026-06-12T11:00:00Z\"}\n" + good + "\n");
    expect(s.turns).toBe(1);
    // queue-operation timestamp counted as activity even though line is skipped
    expect(s.lastTimestamp).toBe(Date.parse("2026-06-12T11:00:00Z"));
  });

  it("skips JSON primitives (null, true, 42) without crashing", () => {
    let s = emptyParseState();
    const good = assistant({ input: 3, output: 3 }, "2026-06-12T10:00:00Z");
    // null, a boolean, and a number are all valid JSON but not objects — must be silently skipped
    expect(() => {
      s = feed(s, "null\ntrue\n42\n" + good + "\n");
    }).not.toThrow();
    expect(s.turns).toBe(1);
    expect(s.tokens.input).toBe(3);
  });
});
