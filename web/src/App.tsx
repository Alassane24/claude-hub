// web/src/App.tsx
import { useEffect, useRef, useState } from "react";
import { clearToken, fetchSessions, getToken, openSocket, setToken, type SessionInfo } from "./api";
import { Board } from "./Board";

/** Delay before a reconnect attempt after a close or transient failure. */
const RECONNECT_DELAY_MS = 3000;
/** If no WS frame (snapshot OR 60s heartbeat) arrives within this window, the
 *  stream is presumed half-open (Tailscale sleep/wake) — close it so the
 *  reconnect path runs. The server heartbeats every 60s, so 120s is two misses. */
const WATCHDOG_MS = 120_000;
/** Re-render cadence so relative times and "ACTIVE NOW" stay honest between
 *  snapshots (the server also rebroadcasts on status flips). */
const TICK_MS = 30_000;

export function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [input, setInput] = useState("");
  // Heartbeat tick: a counter we bump every TICK_MS purely to force a re-render
  // so Board recomputes relative times.
  const [, setTick] = useState(0);

  const wsRef = useRef<WebSocket | null>(null);
  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Generation counter: every connect() bumps it. Async callbacks (fetch
  // resolution, reconnect timer) capture their generation and no-op if a newer
  // connect() has since superseded them, so we never resurrect a stale socket.
  const genRef = useRef(0);

  function clearRetry(): void {
    if (retryRef.current) {
      clearTimeout(retryRef.current);
      retryRef.current = null;
    }
  }

  function clearWatchdog(): void {
    if (watchdogRef.current) {
      clearTimeout(watchdogRef.current);
      watchdogRef.current = null;
    }
  }

  // Close a socket we are intentionally replacing/tearing down. Detaching
  // onclose first is critical: the live reconnect handler reschedules connect()
  // on *any* close, so without this an intentional close would seed a perpetual
  // close → connect → close loop.
  function closeSocket(ws: WebSocket | null): void {
    if (!ws) return;
    ws.onclose = null;
    ws.onmessage = null;
    ws.close();
  }

  // Schedule a single reconnect. Dedup: if a retry is already pending we leave
  // it alone instead of stacking parallel chains (a double-submitted gate or a
  // close racing a failed fetch must not multiply retry loops).
  function scheduleReconnect(gen: number): void {
    if (retryRef.current) return;
    retryRef.current = setTimeout(() => {
      retryRef.current = null;
      if (gen === genRef.current && getToken()) void connect();
    }, RECONNECT_DELAY_MS);
  }

  function armWatchdog(gen: number): void {
    clearWatchdog();
    watchdogRef.current = setTimeout(() => {
      if (gen !== genRef.current) return;
      // No frame in WATCHDOG_MS — assume the stream is dead and force a close,
      // which triggers onclose -> scheduleReconnect.
      const ws = wsRef.current;
      if (ws) ws.close();
    }, WATCHDOG_MS);
  }

  async function connect(): Promise<void> {
    const gen = ++genRef.current; // invalidate any older in-flight callbacks
    clearRetry();
    try {
      const data = await fetchSessions();
      if (gen !== genRef.current) return; // a newer connect() superseded us
      setSessions(data.sessions);
      setWarnings(data.warnings ?? []);
      setAuthed(true);
      closeSocket(wsRef.current);
      const ws = openSocket({
        onSnapshot: (s, w) => {
          if (gen !== genRef.current) return;
          setSessions(s);
          setWarnings(w);
        },
        onAnyMessage: () => {
          if (gen === genRef.current) armWatchdog(gen); // reset on every frame
        },
      });
      ws.onclose = () => {
        if (gen === genRef.current) scheduleReconnect(gen);
      };
      wsRef.current = ws;
      armWatchdog(gen);
    } catch (err) {
      if (gen !== genRef.current) return;
      // Only a real 401 means the token is bad — wipe it and show the gate.
      // Network drops / server restarts (TypeError, "api error <status>") must
      // NOT log the user out; keep the token and retry.
      if (err instanceof Error && err.message === "unauthorized") {
        clearToken();
        setAuthed(false);
        return;
      }
      // Transient failure: leave auth state untouched and retry shortly.
      scheduleReconnect(gen);
    }
  }

  useEffect(() => {
    if (getToken()) void connect();
    else setAuthed(false);
    return () => {
      // Invalidate every pending async callback, then tear down all timers and
      // the socket so nothing fires post-unmount.
      genRef.current++;
      clearRetry();
      clearWatchdog();
      closeSocket(wsRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Periodic re-render so relativeTime() / "ACTIVE NOW" stay current between
  // snapshots. Cleaned up on unmount.
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), TICK_MS);
    return () => clearInterval(id);
  }, []);

  if (authed === null) return <div className="gate">connecting…</div>;

  if (!authed) {
    return (
      <div className="gate">
        <h1>CLAUDE HUB</h1>
        <p>Paste the access token (printed in the server console).</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setToken(input.trim());
            void connect();
          }}
        >
          <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="token" autoFocus />
          <button type="submit">Enter</button>
        </form>
      </div>
    );
  }

  return (
    <div className="shell">
      <header>
        <h1>CLAUDE HUB</h1>
        <label className="toggle">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
          show archived
        </label>
      </header>
      <Board sessions={sessions} showArchived={showArchived} warnings={warnings} />
    </div>
  );
}
