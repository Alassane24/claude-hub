// web/src/App.tsx
import { useEffect, useRef, useState } from "react";
import { clearToken, fetchSessions, getToken, openSocket, setToken, type SessionInfo } from "./api";
import { Board } from "./Board";

export function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [input, setInput] = useState("");
  const wsRef = useRef<WebSocket | null>(null);

  async function connect(): Promise<void> {
    try {
      const data = await fetchSessions();
      setSessions(data.sessions);
      setAuthed(true);
      wsRef.current?.close();
      const ws = openSocket(setSessions);
      ws.onclose = () => setTimeout(() => { if (getToken()) void connect(); }, 3000);
      wsRef.current = ws;
    } catch (err) {
      // Only a real 401 means the token is bad — wipe it and show the gate.
      // Network drops / server restarts (TypeError, "api error <status>") must
      // NOT log the user out; keep the token and retry so the reconnect path
      // and a paused server recover on their own.
      if (err instanceof Error && err.message === "unauthorized") {
        clearToken();
        setAuthed(false);
        return;
      }
      // Transient failure: leave auth state untouched (an already-connected
      // board stays up; the initial "connecting…" screen stays until the
      // server answers) and retry shortly. The token is never cleared here.
      setTimeout(() => { if (getToken()) void connect(); }, 3000);
    }
  }

  useEffect(() => {
    if (getToken()) void connect();
    else setAuthed(false);
    return () => wsRef.current?.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
      <Board sessions={sessions} showArchived={showArchived} />
    </div>
  );
}
