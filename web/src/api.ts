// ⚠️ MUST mirror server/src/types.ts (SessionInfo + TokenTotals). The wire
// format is untyped JSON with no shared package, so these two files are edited
// together — change one, change the other, or fields silently go undefined here.

export interface TokenTotals {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

export interface SessionInfo {
  key: string;
  coworkId: string | null;
  title: string;
  cwd: string;
  model: string | null;
  effort: string | null;
  permissionMode: string | null;
  isArchived: boolean;
  createdAt: number | null;
  lastActivityAt: number;
  turns: number;
  tokens: TokenTotals;
  status: "RUNNING" | "IDLE";
  source: "cowork" | "cli";
}

const KEY = "hub_token";

export function getToken(): string | null {
  return localStorage.getItem(KEY);
}
export function setToken(t: string): void {
  localStorage.setItem(KEY, t);
}
export function clearToken(): void {
  localStorage.removeItem(KEY);
}

export async function fetchSessions(): Promise<{ sessions: SessionInfo[]; warnings: string[] }> {
  const res = await fetch("/api/sessions", {
    headers: { Authorization: `Bearer ${getToken() ?? ""}` },
  });
  if (res.status === 401) throw new Error("unauthorized");
  if (!res.ok) throw new Error(`api error ${res.status}`);
  return res.json();
}

export interface SocketHandlers {
  onSnapshot: (sessions: SessionInfo[], warnings: string[]) => void;
  /** Fired on EVERY inbound frame (including heartbeats) so the caller can run a
   *  watchdog timer that detects a stalled/half-open stream. */
  onAnyMessage?: () => void;
}

export function openSocket(handlers: SocketHandlers): WebSocket {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/ws?token=${getToken() ?? ""}`);
  ws.onmessage = (ev) => {
    handlers.onAnyMessage?.();
    const msg = JSON.parse(ev.data);
    if (msg.type === "sessions") handlers.onSnapshot(msg.sessions, msg.warnings ?? []);
  };
  return ws;
}
