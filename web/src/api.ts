// ⚠️ SessionInfo + TokenTotals MUST mirror server/src/types.ts. ProjectRow
// mirrors server/src/db.ts; AttentionItem mirrors server/src/attention.ts;
// Bucketed/UsageSummary mirror server/src/usage.ts. Wire format is untyped JSON —
// change a server shape, change it here too.
import type { TokenTotals } from "./format";

export type { TokenTotals };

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

export interface ProjectRow {
  id: string;
  name: string;
  color: string;
  sortOrder: number;
  cwdGlobs: string[];
  titleKeywords: string[];
  createdAt: number;
}

export interface AttentionItem {
  sessionKey: string;
  title: string;
  reason: "question" | "permission";
  tool: string | null;
  marker: string;
  firstSeen: number;
  lastActivityAt: number;
  source: "cowork" | "cli";
}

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

export interface ApprovalRow {
  id: string;
  sessionKey: string;
  tool: string;
  summary: string;
  cwd: string;
  createdAt: number;
  status: "pending" | "allow" | "deny" | "expired";
  decidedAt: number | null;
  note: string | null;
}

export interface RelayItem {
  handoffId: string;
  pairId: string;
  direction: "coder_to_supervisor" | "supervisor_to_coder";
  fromKey: string;
  fromTitle: string;
  toKey: string;
  toTitle: string;
  text: string;
  rounds: number;
  pingPong: boolean;
  createdAt: number;
  status: "pending" | "sent";
}

export interface HubState {
  sessions: SessionInfo[];
  warnings: string[];
  assignments: Record<string, string | null>;
  projects: ProjectRow[];
  attention: AttentionItem[];
  usage: UsageSummary;
  config: { ntfyConfigured: boolean; title: string };
  approvals: ApprovalRow[];
  relay: RelayItem[];
}

export const UNASSIGNED = "__unassigned__";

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

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${getToken() ?? ""}`,
      ...(init.headers ?? {}),
    },
  });
  if (res.status === 401) throw new Error("unauthorized");
  if (!res.ok) throw new Error(`api error ${res.status}`);
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const fetchState = () => api<HubState>("/api/sessions");
export const createProject = (body: Partial<ProjectRow>) =>
  api<ProjectRow>("/api/projects", { method: "POST", body: JSON.stringify(body) });
export const updateProject = (id: string, body: Partial<ProjectRow>) =>
  api<ProjectRow>(`/api/projects/${id}`, { method: "PATCH", body: JSON.stringify(body) });
export const deleteProject = (id: string) =>
  api<void>(`/api/projects/${id}`, { method: "DELETE" });
export const setSessionProject = (key: string, projectId: string | null | "auto") =>
  api<unknown>(`/api/sessions/${encodeURIComponent(key)}/project`, {
    method: "POST",
    body: JSON.stringify({ projectId }),
  });
export const dismissAttention = (key: string, marker: string) =>
  api<void>(`/api/attention/${encodeURIComponent(key)}/${encodeURIComponent(marker)}/dismiss`, {
    method: "POST",
  });

export const decideApproval = (id: string, decision: "allow" | "deny", note?: string) =>
  api<{ ok: boolean }>(`/api/approvals/${encodeURIComponent(id)}/decide`, {
    method: "POST", body: JSON.stringify({ decision, note }),
  });
export const copyHandoff = (id: string) =>
  api<{ ok: boolean; text: string; error?: string }>(`/api/relay/handoffs/${encodeURIComponent(id)}/copy`, { method: "POST" });
export const markHandoffSent = (id: string) =>
  api<void>(`/api/relay/handoffs/${encodeURIComponent(id)}/sent`, { method: "POST" });
export const createRelayPair = (body: { coderKey: string; supervisorKey: string; template?: string; gitDiff?: boolean }) =>
  api<unknown>("/api/relay/pairs", { method: "POST", body: JSON.stringify(body) });
export const deleteRelayPair = (id: string) =>
  api<void>(`/api/relay/pairs/${encodeURIComponent(id)}`, { method: "DELETE" });

export interface SocketHandlers {
  onSnapshot: (state: HubState) => void;
  onAnyMessage?: () => void;
}

export function openSocket(handlers: SocketHandlers): WebSocket {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/ws?token=${getToken() ?? ""}`);
  ws.onmessage = (ev) => {
    handlers.onAnyMessage?.();
    const msg = JSON.parse(ev.data);
    if (msg.type === "sessions") handlers.onSnapshot(msg as HubState);
  };
  return ws;
}
