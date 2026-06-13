// server/test/usage.test.ts
import { describe, it, expect } from "vitest";
import { aggregateUsage, recentDays } from "../src/usage.js";
import type { UsageRow } from "../src/db.js";

const tok = (input: number, output = 0) => ({ input, output, cacheWrite: 0, cacheRead: 0 });

describe("recentDays", () => {
  it("returns n consecutive local day keys ending today", () => {
    const now = Date.parse("2026-06-13T12:00:00"); // local noon avoids DST edges
    expect(recentDays(now, 3)).toEqual(["2026-06-11", "2026-06-12", "2026-06-13"]);
  });
});

describe("aggregateUsage", () => {
  const now = Date.parse("2026-06-13T12:00:00");
  const rows: UsageRow[] = [
    { sessionKey: "s1", day: "2026-06-13", tokens: tok(100, 10) }, // today
    { sessionKey: "s1", day: "2026-06-10", tokens: tok(50, 5) },   // within 7d
    { sessionKey: "s1", day: "2026-05-01", tokens: tok(1, 1) },    // all-time only
    { sessionKey: "s2", day: "2026-06-13", tokens: tok(200, 20) }, // today
  ];
  const assignments = new Map<string, string | null>([
    ["s1", "proj-a"],
    ["s2", null],
  ]);

  it("rolls up global today / 7d / all", () => {
    const u = aggregateUsage(rows, assignments, now);
    expect(u.global.today.input).toBe(300);
    expect(u.global.week.input).toBe(350); // 100 + 50 + 200
    expect(u.global.all.input).toBe(351);
  });

  it("rolls up per session and per project (null project bucketed as __unassigned__)", () => {
    const u = aggregateUsage(rows, assignments, now);
    const s1 = u.perSession.find((x) => x.key === "s1")!;
    expect(s1.all.input).toBe(151);
    expect(s1.today.input).toBe(100);
    const pa = u.perProject.find((x) => x.projectId === "proj-a")!;
    expect(pa.week.input).toBe(150);
    const un = u.perProject.find((x) => x.projectId === "__unassigned__")!;
    expect(un.today.input).toBe(200);
  });

  it("ranks top sessions by all-time total tokens", () => {
    const u = aggregateUsage(rows, assignments, now);
    expect(u.topSessions[0].key).toBe("s2"); // 220 > 151
    expect(u.topSessions[0].total).toBe(220);
  });
});
