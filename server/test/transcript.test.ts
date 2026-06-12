// server/test/transcript.test.ts
import { describe, it, expect } from "vitest";
import { emptyParseState, feed } from "../src/transcript.js";

const assistant = (tokens: Partial<Record<string, number>>, ts: string, id?: string) =>
  JSON.stringify({
    type: "assistant",
    timestamp: ts,
    message: {
      ...(id ? { id } : {}),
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

  it("counts repeated message.id (per content block) once, last-write-wins", () => {
    // Claude Code writes one assistant line per content block, all sharing the
    // same message.id and an identical copy of usage. These must count as ONE
    // turn with ONE usage contribution, not be summed per line.
    let s = emptyParseState();
    s = feed(
      s,
      assistant({ input: 100, output: 5, cw: 2, cr: 50 }, "2026-06-12T10:00:00Z", "msg_A") +
        "\n" +
        // same id, evolving usage (output grows across content blocks) — latest wins
        assistant({ input: 100, output: 9, cw: 2, cr: 50 }, "2026-06-12T10:00:01Z", "msg_A") +
        "\n",
    );
    expect(s.turns).toBe(1); // single response, not 2
    expect(s.tokens).toEqual({ input: 100, output: 9, cacheWrite: 2, cacheRead: 50 });

    // A new id is a new response: both count.
    s = feed(s, assistant({ input: 20, output: 3 }, "2026-06-12T10:01:00Z", "msg_B") + "\n");
    expect(s.turns).toBe(2);
    expect(s.tokens).toEqual({ input: 120, output: 12, cacheWrite: 2, cacheRead: 50 });
  });

  it("dedup survives across feed() calls (incremental tail reads)", () => {
    // The same message.id can straddle two debounced reads — dedup state lives
    // in ParseState so the second read replaces, not adds.
    let s = emptyParseState();
    s = feed(s, assistant({ input: 11, output: 4 }, "2026-06-12T10:00:00Z", "msg_X") + "\n");
    expect(s.turns).toBe(1);
    expect(s.tokens.input).toBe(11);
    s = feed(s, assistant({ input: 11, output: 4 }, "2026-06-12T10:00:01Z", "msg_X") + "\n");
    expect(s.turns).toBe(1); // still one turn
    expect(s.tokens.input).toBe(11); // not 22
  });

  it("counts distinct ids both, asserting no over-dedup", () => {
    let s = emptyParseState();
    s = feed(
      s,
      assistant({ input: 5, output: 1 }, "2026-06-12T10:00:00Z", "msg_1") +
        "\n" +
        assistant({ input: 7, output: 2 }, "2026-06-12T10:01:00Z", "msg_2") +
        "\n",
    );
    expect(s.turns).toBe(2);
    expect(s.tokens).toEqual({ input: 12, output: 3, cacheWrite: 0, cacheRead: 0 });
  });

  it("ignores non-numeric usage fields instead of concatenating strings", () => {
    let s = emptyParseState();
    const poisoned = JSON.stringify({
      type: "assistant",
      timestamp: "2026-06-12T10:00:00Z",
      message: {
        id: "msg_bad",
        usage: { input_tokens: "<img src=x>", output_tokens: { evil: 1 }, cache_read_input_tokens: 50 },
      },
    });
    const good = assistant({ input: 10, output: 5 }, "2026-06-12T10:01:00Z", "msg_good");
    s = feed(s, poisoned + "\n" + good + "\n");
    // string/object fields coerce to 0; later good line still adds numerically
    expect(typeof s.tokens.input).toBe("number");
    expect(typeof s.tokens.output).toBe("number");
    expect(s.tokens.input).toBe(10); // 0 (from poison) + 10
    expect(s.tokens.output).toBe(5);
    expect(s.tokens.cacheRead).toBe(50); // the one valid number on the poisoned line
    expect(Number.isFinite(s.tokens.input)).toBe(true);
  });

  it("skips <command-…>/Caveat: junk and latches the first real user text", () => {
    let s = emptyParseState();
    const caveat = JSON.stringify({
      type: "user",
      timestamp: "2026-06-12T09:00:00Z",
      isMeta: true,
      message: { content: "<command-name>/graphify</command-name>" },
    });
    const realPrompt = user("actually fix the build", "2026-06-12T09:01:00Z");
    s = feed(s, caveat + "\n" + realPrompt + "\n");
    expect(s.firstUserText).toBe("actually fix the build");
  });

  it("skips a leading 'Caveat:' preamble", () => {
    let s = emptyParseState();
    const caveatText = user("Caveat: The messages below were generated by the user…", "2026-06-12T09:00:00Z");
    const realPrompt = user("real prompt here", "2026-06-12T09:01:00Z");
    s = feed(s, caveatText + "\n" + realPrompt + "\n");
    expect(s.firstUserText).toBe("real prompt here");
  });
});
