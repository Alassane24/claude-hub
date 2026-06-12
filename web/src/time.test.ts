// web/src/time.test.ts
import { describe, it, expect } from "vitest";
import { relativeTime } from "./time";

describe("relativeTime", () => {
  it("formats seconds, minutes, hours, days", () => {
    const now = 1_000_000_000_000;
    expect(relativeTime(now - 30_000, now)).toBe("30s ago");
    expect(relativeTime(now - 5 * 60_000, now)).toBe("5m ago");
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe("3h ago");
    expect(relativeTime(now - 2 * 86_400_000, now)).toBe("2d ago");
    expect(relativeTime(0, now)).toBe("never");
  });
});
