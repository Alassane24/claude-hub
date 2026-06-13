// web/src/api.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchState,
  deleteProject,
  openSocket,
  setToken,
  type HubState,
  type SocketHandlers,
} from "./api";

// The api() helper and openSocket() lean on browser globals (fetch, WebSocket,
// localStorage, location). No DOM env is configured, so we stub them by hand.

function stubLocalStorage(): void {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
}

function jsonResponse(status: number, body: unknown): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response;
}

beforeEach(() => {
  stubLocalStorage();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("api()", () => {
  it("throws 'unauthorized' on 401", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(401, null)));
    await expect(fetchState()).rejects.toThrow("unauthorized");
  });

  it("throws 'api error <status>' on other non-ok responses", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(503, null)));
    await expect(fetchState()).rejects.toThrow("api error 503");
  });

  it("returns undefined on 204 without reading the body", async () => {
    const res = jsonResponse(204, undefined);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(res));
    const out = await deleteProject("p1");
    expect(out).toBeUndefined();
    // The 204 short-circuit must run BEFORE res.json() — never parse a no-content body.
    expect(res.json).not.toHaveBeenCalled();
  });

  it("returns parsed JSON on 200", async () => {
    const payload = { sessions: [], warnings: [] } as unknown as HubState;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(200, payload)));
    await expect(fetchState()).resolves.toEqual(payload);
  });

  it("sends a Bearer token from storage in the Authorization header", async () => {
    setToken("secret-token");
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, {}));
    vi.stubGlobal("fetch", fetchMock);
    await fetchState();
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer secret-token");
  });
});

describe("openSocket()", () => {
  class FakeSocket {
    static last: FakeSocket | null = null;
    url: string;
    onmessage: ((ev: { data: string }) => void) | null = null;
    constructor(url: string) {
      this.url = url;
      FakeSocket.last = this;
    }
  }

  beforeEach(() => {
    FakeSocket.last = null;
    vi.stubGlobal("WebSocket", FakeSocket as unknown as typeof WebSocket);
    vi.stubGlobal("location", { protocol: "http:", host: "localhost:4190" });
  });

  it("includes the token in the WS URL query string", () => {
    setToken("ws-token");
    openSocket({ onSnapshot: () => {} });
    expect(FakeSocket.last?.url).toBe("ws://localhost:4190/ws?token=ws-token");
  });

  it("dispatches onSnapshot only for type==='sessions'", () => {
    const onSnapshot = vi.fn();
    const onAnyMessage = vi.fn();
    const handlers: SocketHandlers = { onSnapshot, onAnyMessage };
    openSocket(handlers);
    const sock = FakeSocket.last!;

    // A non-sessions frame pings onAnyMessage but must NOT call onSnapshot.
    sock.onmessage!({ data: JSON.stringify({ type: "snapshot", sessions: [] }) });
    expect(onAnyMessage).toHaveBeenCalledTimes(1);
    expect(onSnapshot).not.toHaveBeenCalled();

    // A sessions frame dispatches the snapshot.
    const state = { type: "sessions", sessions: [], warnings: [] };
    sock.onmessage!({ data: JSON.stringify(state) });
    expect(onSnapshot).toHaveBeenCalledTimes(1);
    expect(onSnapshot.mock.calls[0][0]).toMatchObject({ type: "sessions" });
  });
});

describe("approvals + relay calls", () => {
  it("decideApproval and markHandoffSent hit the right endpoints", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      calls.push(`${init.method} ${url}`);
      return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
    }));
    const { decideApproval, markHandoffSent } = await import("./api");
    await decideApproval("a1", "deny", "x");
    await markHandoffSent("h1");
    expect(calls).toContain("POST /api/approvals/a1/decide");
    expect(calls).toContain("POST /api/relay/handoffs/h1/sent");
  });
});
