export function relativeTime(thenMs: number, nowMs: number = Date.now()): string {
  if (!thenMs) return "never";
  const diff = Math.max(0, nowMs - thenMs);
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s ago`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return `${Math.floor(diff / 86_400_000)}d ago`;
}
