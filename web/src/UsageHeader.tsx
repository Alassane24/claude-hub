import { formatTokens, sumTokens } from "./format";
import type { SessionInfo, UsageSummary } from "./api";

export function UsageHeader({ usage, sessions }: { usage: UsageSummary; sessions: SessionInfo[] }) {
  const titleFor = (key: string) => sessions.find((s) => s.key === key)?.title ?? key;
  const cards: Array<[string, number]> = [
    ["Today", sumTokens(usage.global.today)],
    ["7 days", sumTokens(usage.global.week)],
    ["All time", sumTokens(usage.global.all)],
  ];
  return (
    <div className="usage-header">
      <div className="usage-cards">
        {cards.map(([label, total]) => (
          <div key={label} className="usage-card">
            <div className="usage-num">{formatTokens(total)}</div>
            <div className="usage-label">{label}</div>
          </div>
        ))}
      </div>
      {usage.topSessions.length > 0 && (
        <div className="top-sessions">
          <span className="top-label">Top burners:</span>
          {usage.topSessions.slice(0, 3).map((t) => (
            <span key={t.key} className="top-item">{titleFor(t.key)} · {formatTokens(t.total)}</span>
          ))}
        </div>
      )}
    </div>
  );
}
