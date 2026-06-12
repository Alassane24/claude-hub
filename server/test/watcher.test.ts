// server/test/watcher.test.ts
import { describe, it, expect, vi } from "vitest";
import { makeDebouncer } from "../src/watcher.js";

describe("makeDebouncer", () => {
  it("coalesces rapid calls per key and fires once after the window", () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const fire = makeDebouncer((key: string) => calls.push(key), 250);
    fire("a.jsonl");
    fire("a.jsonl");
    fire("b.jsonl");
    vi.advanceTimersByTime(249);
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(2);
    expect(calls.sort()).toEqual(["a.jsonl", "b.jsonl"]);
    vi.useRealTimers();
  });
});
