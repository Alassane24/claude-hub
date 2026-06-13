import type { HubDb, ApprovalRow } from "./db.js";

export interface Decision {
  status: "allow" | "deny" | "pending" | "expired";
  note: string | null;
}
type Waiter = (d: Decision) => void;

export class ApprovalQueue {
  readonly db: HubDb;
  private waiters = new Map<string, Waiter>();

  constructor(db: HubDb) {
    this.db = db;
  }

  create(row: Omit<ApprovalRow, "status" | "decidedAt" | "note">): string {
    return this.db.createApproval(row);
  }

  list(): ApprovalRow[] {
    return this.db.listApprovals();
  }

  /** Long-poll: resolve on decision, or to {pending} at timeout (hook re-polls),
   *  or {expired} if the row is gone. */
  waitForDecision(id: string, timeoutMs: number): Promise<Decision> {
    const row = this.db.getApproval(id);
    if (!row) return Promise.resolve({ status: "expired", note: null });
    if (row.status !== "pending") return Promise.resolve({ status: row.status, note: row.note });
    return new Promise<Decision>((resolve) => {
      const timer = setTimeout(() => {
        this.waiters.delete(id);
        resolve({ status: "pending", note: null });
      }, timeoutMs);
      this.waiters.set(id, (d) => {
        clearTimeout(timer);
        this.waiters.delete(id);
        resolve(d);
      });
    });
  }

  /** Record a decision (first wins) and wake any waiter. Returns false if the
   *  row is missing or already resolved. */
  decide(id: string, decision: "allow" | "deny", note: string | null, now: number): boolean {
    const row = this.db.getApproval(id);
    if (!row || row.status !== "pending") return false;
    this.db.decideApproval(id, decision, note, now);
    this.waiters.get(id)?.({ status: decision, note });
    return true;
  }

  /** Expire pending approvals older than maxAgeMs (so stale cards clear and
   *  any hanging waiter unblocks). */
  expireStale(maxAgeMs: number, now: number = Date.now()): void {
    for (const row of this.db.listApprovals()) {
      if (row.status === "pending" && row.createdAt < now - maxAgeMs) {
        this.db.expireApproval(row.id, now);
        this.waiters.get(row.id)?.({ status: "expired", note: null });
      }
    }
  }
}
