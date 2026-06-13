import { dayKey } from "./transcript.js";
import type { UsageRow } from "./db.js";
import type { TokenTotals } from "./types.js";

export const UNASSIGNED = "__unassigned__";

/** How many heaviest sessions `topSessions` returns (sorted by all-time tokens). */
export const TOP_SESSIONS_LIMIT = 5;

export interface Bucketed {
  today: TokenTotals;
  week: TokenTotals;
  all: TokenTotals;
}

export interface UsageSummary {
  global: Bucketed;
  perSession: Array<{ key: string } & Bucketed>;
  perProject: Array<{ projectId: string } & Bucketed>;
  topSessions: Array<{ key: string; total: number }>;
}

function zero(): TokenTotals {
  return { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
}
function add(a: TokenTotals, b: TokenTotals): void {
  a.input += b.input;
  a.output += b.output;
  a.cacheWrite += b.cacheWrite;
  a.cacheRead += b.cacheRead;
}
function sum(t: TokenTotals): number {
  return t.input + t.output + t.cacheWrite + t.cacheRead;
}
function emptyBucketed(): Bucketed {
  return { today: zero(), week: zero(), all: zero() };
}

/** n consecutive local day keys ending at `now`'s day (inclusive). */
export function recentDays(now: number, n: number): string[] {
  const out: string[] = [];
  const base = new Date(now);
  base.setHours(12, 0, 0, 0); // noon anchor: subtracting whole days never lands on a DST-missing hour
  for (let i = n - 1; i >= 0; i--) {
    out.push(dayKey(base.getTime() - i * 86_400_000));
  }
  return out;
}

export function aggregateUsage(
  rows: UsageRow[],
  assignments: Map<string, string | null>,
  now: number,
): UsageSummary {
  const today = dayKey(now);
  const week = new Set(recentDays(now, 7));

  const global = emptyBucketed();
  const perSession = new Map<string, Bucketed>();
  const perProject = new Map<string, Bucketed>();
  const sessionTotal = new Map<string, number>();

  for (const r of rows) {
    const inToday = r.day === today;
    const inWeek = week.has(r.day);

    add(global.all, r.tokens);
    if (inWeek) add(global.week, r.tokens);
    if (inToday) add(global.today, r.tokens);

    let ses = perSession.get(r.sessionKey);
    if (!ses) {
      ses = emptyBucketed();
      perSession.set(r.sessionKey, ses);
    }
    add(ses.all, r.tokens);
    if (inWeek) add(ses.week, r.tokens);
    if (inToday) add(ses.today, r.tokens);

    sessionTotal.set(r.sessionKey, (sessionTotal.get(r.sessionKey) ?? 0) + sum(r.tokens));

    const pid = assignments.get(r.sessionKey) ?? UNASSIGNED;
    let proj = perProject.get(pid);
    if (!proj) {
      proj = emptyBucketed();
      perProject.set(pid, proj);
    }
    add(proj.all, r.tokens);
    if (inWeek) add(proj.week, r.tokens);
    if (inToday) add(proj.today, r.tokens);
  }

  return {
    global,
    perSession: [...perSession.entries()].map(([key, b]) => ({ key, ...b })),
    perProject: [...perProject.entries()].map(([projectId, b]) => ({ projectId, ...b })),
    topSessions: [...sessionTotal.entries()]
      .map(([key, total]) => ({ key, total }))
      .sort((a, b) => b.total - a.total)
      .slice(0, TOP_SESSIONS_LIMIT),
  };
}
