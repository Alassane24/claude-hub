// server/test/usage.test.ts
import { describe, it, expect } from "vitest";
import { aggregateUsage, recentDays, TOP_SESSIONS_LIMIT } from "../src/usage.js";
import type { UsageRow } from "../src/db.js";

const tok = (input: number, output = 0, cacheWrite = 0, cacheRead = 0) => ({
  input,
  output,
  cacheWrite,
  cacheRead,
});

describe("recentDays", () => {
  it("returns n consecutive local day keys ending today", () => {
    // Explicit local-time components — avoids the impl-defined parse of a
    // bare "2026-06-13T12:00:00" string (no Z => not guaranteed local).
    const now = new Date(2026, 5, 13, 12, 0, 0).getTime(); // local noon, June 13 2026
    expect(recentDays(now, 3)).toEqual(["2026-06-11", "2026-06-12", "2026-06-13"]);
  });
});

describe("aggregateUsage", () => {
  const now = new Date(2026, 5, 13, 12, 0, 0).getTime(); // local noon, June 13 2026
  const rows: UsageRow[] = [
    { sessionKey: "s1", day: "2026-06-13", tokens: tok(100, 10) }, // today
    { sessionKey: "s1", day: "2026-06-10", tokens: tok(50, 5) },   // within 7d
    { sessionKey: "s1", day: "2026-05-01", tokens: tok(1, 1) },    // all-time only
    { sessionKey: "s2", day: "2026-06-13", tokens: tok(200, 20) }, // today
    // s3: cache-heavy AND absent from the assignments map (orphaned usage row).
    // Exercises every field of add()/sum() with a non-zero cacheWrite/cacheRead,
    // and the `undefined ?? UNASSIGNED` branch distinct from the null case.
    { sessionKey: "s3", day: "2026-06-13", tokens: tok(10, 2, 50, 500) }, // today
  ];
  const assignments = new Map<string, string | null>([
    ["s1", "proj-a"],
    ["s2", null],
    // s3 intentionally omitted (get() returns undefined) -> __unassigned__
  ]);

  it("rolls up global today / 7d / all", () => {
    const u = aggregateUsage(rows, assignments, now);
    expect(u.global.today.input).toBe(310); // 100 + 200 + 10
    expect(u.global.week.input).toBe(360); // 100 + 50 + 200 + 10
    expect(u.global.all.input).toBe(361);
  });

  it("sums cache fields (cacheWrite/cacheRead) across all buckets", () => {
    const u = aggregateUsage(rows, assignments, now);
    // Only s3 carries cache tokens; it lands in today, week and all.
    expect(u.global.today.cacheWrite).toBe(50);
    expect(u.global.today.cacheRead).toBe(500);
    expect(u.global.week.cacheRead).toBe(500);
    expect(u.global.all.cacheRead).toBe(500);
  });

  it("rolls up per session and per project (null project bucketed as __unassigned__)", () => {
    const u = aggregateUsage(rows, assignments, now);
    const s1 = u.perSession.find((x) => x.key === "s1")!;
    expect(s1.all.input).toBe(151);
    expect(s1.today.input).toBe(100);
    const pa = u.perProject.find((x) => x.projectId === "proj-a")!;
    expect(pa.week.input).toBe(150);
    const un = u.perProject.find((x) => x.projectId === "__unassigned__")!;
    // s2 (null assignment) + s3 (absent from map) both land here, today bucket.
    expect(un.today.input).toBe(210); // 200 (s2) + 10 (s3)
    expect(un.today.cacheRead).toBe(500); // s3's cache read flows through
  });

  it("buckets a session absent from the assignments map under __unassigned__", () => {
    const u = aggregateUsage(rows, assignments, now);
    // s3 has no entry in `assignments` at all (undefined, not null).
    expect(assignments.has("s3")).toBe(false);
    const un = u.perProject.find((x) => x.projectId === "__unassigned__")!;
    expect(un.all.input).toBe(210); // s2 (200) + s3 (10)
    // s3's cache tokens must be attributed to __unassigned__, not dropped.
    expect(un.all.cacheRead).toBe(500);
  });

  it("ranks top sessions by all-time total tokens (incl. cache)", () => {
    const u = aggregateUsage(rows, assignments, now);
    // s3 total = 10 + 2 + 50 + 500 = 562 (cache dominates) -> ranked #1.
    // If sum() omitted cache fields, s3 would rank last (12) and this fails.
    expect(u.topSessions[0].key).toBe("s3");
    expect(u.topSessions[0].total).toBe(562);
    expect(u.topSessions[1].key).toBe("s2"); // 220
    expect(u.topSessions[1].total).toBe(220);
  });

  it("caps topSessions at TOP_SESSIONS_LIMIT and drops the overflow", () => {
    // One row per session, ascending totals 1..(LIMIT+1) so ordering is obvious.
    const n = TOP_SESSIONS_LIMIT + 1;
    const many: UsageRow[] = Array.from({ length: n }, (_, i) => ({
      sessionKey: `k${i}`,
      day: "2026-06-13",
      tokens: tok(i + 1), // k0=1 ... k{n-1}=n
    }));
    const u = aggregateUsage(many, new Map(), now);
    expect(u.topSessions).toHaveLength(TOP_SESSIONS_LIMIT);
    // Heaviest session is k{n-1}; lightest (k0) is truncated away.
    expect(u.topSessions[0].key).toBe(`k${n - 1}`);
    expect(u.topSessions.some((s) => s.key === "k0")).toBe(false);
  });
});
