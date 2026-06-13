import { relativeTime } from "./time";
import { formatTokens, sumTokens } from "./format";
import type { ProjectRow, SessionInfo } from "./api";

function shortModel(m: string | null): string {
  return m ? m.replace("claude-", "") : "—";
}

export function Board({
  sessions,
  projects,
  assignments,
  showArchived,
  onAssign,
}: {
  sessions: SessionInfo[];
  projects: ProjectRow[];
  assignments: Record<string, string | null>;
  showArchived: boolean;
  onAssign: (key: string, projectId: string | "auto") => void;
}) {
  const visible = sessions.filter((s) => showArchived || !s.isArchived);
  const byId = new Map(projects.map((p) => [p.id, p]));
  return (
    <div className="grid">
      {visible.map((s) => {
        const proj = byId.get(assignments[s.key] ?? "");
        return (
          <div key={s.key} className={`card ${s.status.toLowerCase()}`}>
            <div className="card-head">
              <span className={s.status === "RUNNING" ? "dot live" : "dot"} />
              <span className="title" title={s.title}>{s.title}</span>
              {proj && <span className="proj-chip" style={{ background: proj.color }}>{proj.name}</span>}
            </div>
            <div className="meta">
              <span>{shortModel(s.model)}</span>
              <span>{s.turns} turns</span>
              <span>{formatTokens(sumTokens(s.tokens))} tok</span>
            </div>
            <div className="foot">
              <span className="cwd" title={s.cwd}>{s.cwd}</span>
              <span className="when">{s.status === "RUNNING" ? "ACTIVE NOW" : relativeTime(s.lastActivityAt)}</span>
            </div>
            <select
              className="assign"
              value={assignments[s.key] ?? "auto"}
              onChange={(e) => onAssign(s.key, e.target.value)}
            >
              <option value="auto">auto-assign</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </div>
        );
      })}
    </div>
  );
}
