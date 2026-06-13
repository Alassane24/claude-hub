// web/src/format.test.ts
import { describe, it, expect } from "vitest";
import { formatTokens, sumTokens } from "./format";

describe("formatTokens", () => {
  it("scales to k / M", () => {
    expect(formatTokens(950)).toBe("950");
    expect(formatTokens(12_400)).toBe("12k");
    expect(formatTokens(3_200_000)).toBe("3.2M");
  });
  it("sums a TokenTotals", () => {
    expect(sumTokens({ input: 1, output: 2, cacheWrite: 3, cacheRead: 4 })).toBe(10);
  });
});
