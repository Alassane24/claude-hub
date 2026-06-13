import { relativeTime } from "./time";
import type { AttentionItem } from "./api";

export function NeedsYou({
  items,
  onDismiss,
}: {
  items: AttentionItem[];
  onDismiss: (key: string, marker: string) => void;
}) {
  return (
    <div className="needs-you">
      <div className="sidebar-head">
        Needs You {items.length > 0 && <span className="badge">{items.length}</span>}
      </div>
      {items.length === 0 && <div className="empty">Nothing waiting.</div>}
      {items.map((it) => (
        <div key={`${it.sessionKey}:${it.marker}`} className={`att ${it.reason}`}>
          <div className="att-title">{it.title}</div>
          <div className="att-meta">
            <span className="att-reason">{it.reason === "question" ? "asked you" : `wants ${it.tool ?? "permission"}`}</span>
            <span>{relativeTime(it.lastActivityAt)}</span>
          </div>
          <button className="dismiss" onClick={() => onDismiss(it.sessionKey, it.marker)}>dismiss</button>
        </div>
      ))}
    </div>
  );
}
