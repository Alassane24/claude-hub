import { useState } from "react";
import { relativeTime } from "./time";
import { decideApproval, type ApprovalRow, type SessionInfo } from "./api";

export function Approvals({ approvals, sessions }: { approvals: ApprovalRow[]; sessions: SessionInfo[] }) {
  const [notes, setNotes] = useState<Record<string, string>>({});
  const titleFor = (k: string) => sessions.find((s) => s.key === k)?.title ?? k;
  if (approvals.length === 0) return null;
  return (
    <div className="approvals">
      <div className="sidebar-head">Approvals <span className="badge">{approvals.length}</span></div>
      {approvals.map((a) => (
        <div key={a.id} className="appr">
          <div className="appr-title">{titleFor(a.sessionKey)}</div>
          <div className="appr-tool">{a.tool}</div>
          <code className="appr-summary" title={a.summary}>{a.summary}</code>
          <input
            className="appr-note"
            placeholder="optional note (on deny)"
            value={notes[a.id] ?? ""}
            onChange={(e) => setNotes((n) => ({ ...n, [a.id]: e.target.value }))}
          />
          <div className="appr-actions">
            <button className="allow" onClick={() => void decideApproval(a.id, "allow", notes[a.id] || undefined).catch(() => {})}>Allow</button>
            <button className="deny" onClick={() => void decideApproval(a.id, "deny", notes[a.id] || undefined).catch(() => {})}>Deny</button>
            <span className="appr-when">{relativeTime(a.createdAt)}</span>
          </div>
        </div>
      ))}
    </div>
  );
}
