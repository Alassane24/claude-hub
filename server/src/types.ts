// ⚠️ MUST mirror web/src/api.ts (SessionInfo + TokenTotals). The wire format is
// untyped JSON with no shared package, so these two files are edited together —
// change one, change the other, or fields silently go undefined on the client.

export interface TokenTotals {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

export function emptyTokens(): TokenTotals {
  return { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
}

export type SessionStatus = "RUNNING" | "IDLE";

export interface SessionInfo {
  /** cliSessionId == transcript filename stem. Stable join key. */
  key: string;
  /** local_* id when this is a Cowork desktop session, else null. */
  coworkId: string | null;
  title: string;
  cwd: string;
  model: string | null;
  effort: string | null;
  permissionMode: string | null;
  isArchived: boolean;
  createdAt: number | null;
  /** ms epoch — max(store lastActivityAt, transcript mtime). */
  lastActivityAt: number;
  turns: number;
  tokens: TokenTotals;
  status: SessionStatus;
  source: "cowork" | "cli";
}
