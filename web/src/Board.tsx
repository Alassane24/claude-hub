import { relativeTime } from "./time";
import type { SessionInfo } from "./api";

function tokenSum(s: SessionInfo): string {
  const total = s.tokens.input + s.tokens.output + s.tokens.cacheWrite + s.tokens.cacheRead;
  if (total >= 1_000_000) return `${(total / 1_000_000).toFixed(1)}M tok`;
  if (total >= 1_000) return `${Math.round(total / 1_000)}k tok`;
  return `${total} tok`;
}

function shortModel(m: string | null): string {
  if (!m) return "—";
  return m.replace("claude-", "");
}

export function Board({
  sessions,
  showArchived,
  warnings = [],
}: {
  sessions: SessionInfo[];
  showArchived: boolean;
  warnings?: string[];
}) {
  const visible = sessions.filter((s) => showArchived || !s.isArchived);
  const running = visible.filter((s) => s.status === "RUNNING").length;
  return (
    <div className="board">
      <div className="summary">
        <span className={running > 0 ? "pulse on" : "pulse"} />
        {running} running · {visible.length} sessions
        {warnings.length > 0 && (
          <span className="warn-chip" title={warnings.join("\n")}>
            warning {warnings.length}
          </span>
        )}
      </div>
      <div className="grid">
        {visible.map((s) => (
          <div key={s.key} className={`card ${s.status.toLowerCase()}`}>
            <div className="card-head">
              <span className={s.status === "RUNNING" ? "dot live" : "dot"} />
              <span className="title" title={s.title}>{s.title}</span>
            </div>
            <div className="meta">
              <span>{shortModel(s.model)}</span>
              <span>{s.turns} turns</span>
              <span>{tokenSum(s)}</span>
            </div>
            <div className="foot">
              <span className="cwd" title={s.cwd}>{s.cwd}</span>
              <span className="when">{s.status === "RUNNING" ? "ACTIVE NOW" : relativeTime(s.lastActivityAt)}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
