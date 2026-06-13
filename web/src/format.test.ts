// web/src/format.test.ts
import { describe, it, expect } from "vitest";
import { formatTokens, sumTokens } from "./format";

describe("formatTokens", () => {
  it("scales to k / M", () => {
    expect(formatTokens(950)).toBe("950");
    expect(formatTokens(12_400)).toBe("12k");
    expect(formatTokens(3_200_000)).toBe("3.2M");
  });
  it("handles the exact threshold boundaries", () => {
    // Just below the k threshold stays raw; exactly 1_000 flips to "1k".
    expect(formatTokens(999)).toBe("999");
    expect(formatTokens(1_000)).toBe("1k");
    // Just below the M threshold rounds up to "1000k" (a known display quirk:
    // Math.round(999.999) === 1000); exactly 1_000_000 flips to "1.0M".
    expect(formatTokens(999_999)).toBe("1000k");
    expect(formatTokens(1_000_000)).toBe("1.0M");
  });
  it("sums a TokenTotals", () => {
    expect(sumTokens({ input: 1, output: 2, cacheWrite: 3, cacheRead: 4 })).toBe(10);
  });
});
