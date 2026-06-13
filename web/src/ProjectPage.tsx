import { relativeTime } from "./time";
import { formatTokens, sumTokens } from "./format";
import type { Bucketed, ProjectRow, SessionInfo } from "./api";

const empty: Bucketed = {
  today: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 },
  week: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 },
  all: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 },
};

export function ProjectPage({
  project,
  sessions,
  showArchived,
  usage,
}: {
  project: Pick<ProjectRow, "id" | "name" | "color"> | null;
  sessions: SessionInfo[];
  showArchived: boolean;
  usage: Bucketed | undefined;
}) {
  const u = usage ?? empty;
  const visible = sessions.filter((s) => showArchived || !s.isArchived);
  const timeline = [...visible].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  return (
    <div className="project-page">
      <h2 style={{ borderColor: project?.color }}>{project ? project.name : "Unassigned"}</h2>
      <div className="usage-cards">
        {([["Today", u.today], ["7 days", u.week], ["All time", u.all]] as const).map(([label, t]) => (
          <div key={label} className="usage-card">
            <div className="usage-num">{formatTokens(sumTokens(t))}</div>
            <div className="usage-label">{label}</div>
          </div>
        ))}
      </div>
      <div className="timeline">
        {timeline.length === 0 && <div className="empty">No sessions assigned yet.</div>}
        {timeline.map((s) => (
          <div key={s.key} className="tl-row">
            <span className={s.status === "RUNNING" ? "dot live" : "dot"} />
            <span className="tl-title">{s.title}</span>
            <span className="tl-when">{s.status === "RUNNING" ? "ACTIVE NOW" : relativeTime(s.lastActivityAt)}</span>
            <span className="tl-tok">{formatTokens(sumTokens(s.tokens))} tok</span>
          </div>
        ))}
      </div>
    </div>
  );
}
