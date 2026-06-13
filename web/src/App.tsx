import { useEffect, useMemo, useRef, useState } from "react";
import {
  clearToken, dismissAttention, fetchState, getToken, openSocket, setSessionProject,
  setToken, UNASSIGNED, type HubState,
} from "./api";
import { Approvals } from "./Approvals";
import { Board } from "./Board";
import { NeedsYou } from "./NeedsYou";
import { RelayPanel } from "./RelayPanel";
import { UsageHeader } from "./UsageHeader";
import { ProjectPage } from "./ProjectPage";
import { ProjectManager } from "./ProjectManager";
import { chime, setSoundEnabled, soundEnabled } from "./sound";
import { applyTheme, getTheme, setTheme, THEMES, type ThemeId } from "./theme";

const RECONNECT_DELAY_MS = 3000;
const WATCHDOG_MS = 120_000;
const TICK_MS = 30_000;

export function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [state, setState] = useState<HubState | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [selected, setSelected] = useState<string | null>(null); // null=all, UNASSIGNED, or project id
  const [managing, setManaging] = useState(false);
  const [sound, setSound] = useState(soundEnabled());
  const [theme, setThemeState] = useState<ThemeId>(getTheme());
  const [input, setInput] = useState("");
  const [, setTick] = useState(0);

  const wsRef = useRef<WebSocket | null>(null);
  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const genRef = useRef(0);
  const attnCountRef = useRef(0);

  function clearRetry() {
    if (retryRef.current) { clearTimeout(retryRef.current); retryRef.current = null; }
  }
  function clearWatchdog() {
    if (watchdogRef.current) { clearTimeout(watchdogRef.current); watchdogRef.current = null; }
  }
  function closeSocket(ws: WebSocket | null) {
    if (!ws) return;
    // Detach onclose BEFORE closing: an intentional close must not trigger the
    // onclose→scheduleReconnect→connect→close loop. Drop onmessage too so a
    // late frame can't resurrect handlers on a socket we're discarding.
    ws.onclose = null; ws.onmessage = null; ws.close();
  }
  function scheduleReconnect(gen: number) {
    // Dedup: at most one pending retry timer. A burst of close/error events
    // must collapse into a single reconnect, not stack RECONNECT_DELAY timers.
    if (retryRef.current) return;
    retryRef.current = setTimeout(() => {
      retryRef.current = null;
      // gen guard: skip if a newer connect() superseded this attempt, so a
      // stale socket's callback can't resurrect an obsolete generation.
      if (gen === genRef.current && getToken()) void connect();
    }, RECONNECT_DELAY_MS);
  }
  function armWatchdog(gen: number) {
    clearWatchdog();
    watchdogRef.current = setTimeout(() => {
      if (gen !== genRef.current) return;
      wsRef.current?.close();
    }, WATCHDOG_MS);
  }

  function applyState(next: HubState) {
    const waiting = next.attention.length + next.approvals.length;
    if (soundEnabled() && waiting > attnCountRef.current) chime();
    attnCountRef.current = waiting;
    setState(next);
  }

  async function connect(): Promise<void> {
    const gen = ++genRef.current;
    clearRetry();
    try {
      const data = await fetchState();
      if (gen !== genRef.current) return;
      applyState(data);
      setAuthed(true);
      closeSocket(wsRef.current);
      const ws = openSocket({
        onSnapshot: (s) => { if (gen === genRef.current) applyState(s); },
        onAnyMessage: () => { if (gen === genRef.current) armWatchdog(gen); },
      });
      ws.onclose = () => { if (gen === genRef.current) scheduleReconnect(gen); };
      wsRef.current = ws;
      armWatchdog(gen);
    } catch (err) {
      if (gen !== genRef.current) return;
      if (err instanceof Error && err.message === "unauthorized") {
        clearToken(); setAuthed(false); return;
      }
      scheduleReconnect(gen);
    }
  }

  useEffect(() => {
    if (getToken()) void connect();
    else setAuthed(false);
    return () => {
      genRef.current++; clearRetry(); clearWatchdog(); closeSocket(wsRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), TICK_MS);
    return () => clearInterval(id);
  }, []);

  // Apply the saved theme on mount (index.html ships the default to avoid FOUC).
  useEffect(() => { applyTheme(theme); }, [theme]);

  const filteredSessions = useMemo(() => {
    if (!state) return [];
    if (selected === null) return state.sessions;
    // selected is a project id or UNASSIGNED; an unassigned session has a null/
    // missing assignment, which we normalize to UNASSIGNED for the comparison.
    return state.sessions.filter((s) => (state.assignments[s.key] ?? UNASSIGNED) === selected);
  }, [state, selected]);

  if (authed === null) return <div className="gate">connecting…</div>;

  if (!authed) {
    return (
      <div className="gate">
        <h1>CLAUDE HUB</h1>
        <p>Paste the access token (printed in the server console).</p>
        <form onSubmit={(e) => { e.preventDefault(); setToken(input.trim()); void connect(); }}>
          <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="token" autoFocus />
          <button type="submit">Enter</button>
        </form>
      </div>
    );
  }

  if (!state) return <div className="gate">loading…</div>;

  const selectedProject = state.projects.find((p) => p.id === selected) ?? null;
  const projectUsage = selected && selected !== UNASSIGNED
    ? state.usage.perProject.find((p) => p.projectId === selected)
    : selected === UNASSIGNED
      ? state.usage.perProject.find((p) => p.projectId === UNASSIGNED)
      : undefined;

  return (
    <div className="layout">
      <aside className="sidebar">
        <h1 className="brand">{state.config.title.toUpperCase()}</h1>
        <NeedsYou items={state.attention} onDismiss={(k, m) => void dismissAttention(k, m).catch(() => {})} />
        <Approvals approvals={state.approvals} sessions={state.sessions} />
        <RelayPanel relay={state.relay} sessions={state.sessions} />
        <nav className="proj-nav">
          <div className="sidebar-head">Projects</div>
          <button className={selected === null ? "nav on" : "nav"} onClick={() => setSelected(null)}>All sessions</button>
          {state.projects.map((p) => (
            <button key={p.id} className={selected === p.id ? "nav on" : "nav"} onClick={() => setSelected(p.id)}>
              <span className="nav-dot" style={{ background: p.color }} />{p.name}
            </button>
          ))}
          <button className={selected === UNASSIGNED ? "nav on" : "nav"} onClick={() => setSelected(UNASSIGNED)}>Unassigned</button>
          <button className="nav manage" onClick={() => setManaging(true)}>＋ Manage projects</button>
        </nav>
        <div className="toggles">
          <div className="sidebar-head">Theme</div>
          <div className="theme-row">
            {THEMES.map((t) => (
              <button
                key={t.id}
                className={theme === t.id ? "theme-swatch on" : "theme-swatch"}
                style={{ background: t.swatch }}
                title={t.label}
                aria-label={`Theme: ${t.label}`}
                aria-pressed={theme === t.id}
                onClick={() => { setThemeState(t.id); setTheme(t.id); }}
              />
            ))}
          </div>
          <label><input type="checkbox" checked={sound} onChange={(e) => { setSound(e.target.checked); setSoundEnabled(e.target.checked); }} /> sound</label>
          <label><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> archived</label>
        </div>
        {state.warnings.length > 0 && (
          <div className="warn-chip" title={state.warnings.join("\n")}>⚠ {state.warnings.length} warning{state.warnings.length > 1 ? "s" : ""}</div>
        )}
      </aside>

      <main className="main">
        <UsageHeader usage={state.usage} sessions={state.sessions} />
        {selected === null ? (
          <Board
            sessions={filteredSessions}
            projects={state.projects}
            assignments={state.assignments}
            showArchived={showArchived}
            onAssign={(k, pid) => void setSessionProject(k, pid).catch(() => {})}
          />
        ) : (
          <ProjectPage
            project={selectedProject ?? (selected === UNASSIGNED ? { id: UNASSIGNED, name: "Unassigned", color: "#6b7a8c" } : null)}
            sessions={filteredSessions}
            showArchived={showArchived}
            usage={projectUsage}
          />
        )}
      </main>

      {managing && <ProjectManager projects={state.projects} onClose={() => setManaging(false)} />}
    </div>
  );
}
