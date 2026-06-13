import { useState } from "react";
import { copyHandoff, createRelayPair, markHandoffSent, type RelayItem, type SessionInfo } from "./api";

export function RelayPanel({ relay, sessions }: { relay: RelayItem[]; sessions: SessionInfo[] }) {
  const [adding, setAdding] = useState(false);
  const [coder, setCoder] = useState("");
  const [sup, setSup] = useState("");
  const [copied, setCopied] = useState<string | null>(null);

  async function copy(it: RelayItem) {
    const r = await copyHandoff(it.handoffId).catch(() => null);
    // PC clipboard set by the backend; also try the browser clipboard for phones.
    if (r?.text && navigator.clipboard) await navigator.clipboard.writeText(r.text).catch(() => {});
    setCopied(it.handoffId);
    setTimeout(() => setCopied(null), 1500);
  }

  return (
    <div className="relay">
      <div className="sidebar-head">Relay {relay.length > 0 && <span className="badge">{relay.length}</span>}</div>
      {relay.length === 0 && <div className="empty">No handoffs waiting.</div>}
      {relay.map((it) => (
        <div key={it.handoffId} className={`handoff${it.pingPong ? " pingpong" : ""}`}>
          <div className="handoff-route">{it.fromTitle} → {it.toTitle}{it.pingPong && <span className="pp"> · ping-pong ({it.rounds})</span>}</div>
          <textarea className="handoff-text" readOnly value={it.text} />
          <div className="handoff-actions">
            <button onClick={() => void copy(it)}>{copied === it.handoffId ? "Copied ✓" : "Copy"}</button>
            <button onClick={() => void markHandoffSent(it.handoffId).catch(() => {})}>Mark sent</button>
          </div>
        </div>
      ))}
      {adding ? (
        <div className="relay-add">
          <select value={coder} onChange={(e) => setCoder(e.target.value)}>
            <option value="">Coder session…</option>
            {sessions.map((s) => <option key={s.key} value={s.key}>{s.title}</option>)}
          </select>
          <select value={sup} onChange={(e) => setSup(e.target.value)}>
            <option value="">Supervisor session…</option>
            {sessions.map((s) => <option key={s.key} value={s.key}>{s.title}</option>)}
          </select>
          <button
            disabled={!coder || !sup || coder === sup}
            onClick={() => { void createRelayPair({ coderKey: coder, supervisorKey: sup }).catch(() => {}); setAdding(false); setCoder(""); setSup(""); }}
          >Create pair</button>
          <button onClick={() => setAdding(false)}>cancel</button>
        </div>
      ) : (
        <button className="nav manage" onClick={() => setAdding(true)}>＋ New relay pair</button>
      )}
    </div>
  );
}
