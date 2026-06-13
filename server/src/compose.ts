import { execFileSync } from "node:child_process";

export interface ComposeInput {
  /** The source session's final assistant message. */
  finalMessage: string;
  /** Per-pair template; may contain {{output}} and {{diff}} placeholders. */
  template: string;
  /** `git diff --stat` text, or null/empty to omit. */
  diffStat?: string | null;
}

/** Pure text assembly — no model call. {{output}} -> the message (or appended
 *  if absent); {{diff}} -> the diff (or appended under a header if absent;
 *  removed entirely when there is no diff). */
export function composeHandoff(input: ComposeInput): string {
  const msg = input.finalMessage.trim();
  const diff = (input.diffStat ?? "").trim();

  let out = input.template.includes("{{output}}")
    ? input.template.replace("{{output}}", msg)
    : `${input.template.trim()}\n\n${msg}`;

  if (out.includes("{{diff}}")) {
    out = out.replace("{{diff}}", diff);
  } else if (diff) {
    out = `${out}\n\nChanged files:\n${diff}`;
  }
  // Collapse any blank lines a removed {{diff}} left behind, then trim.
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

/** Run `git diff --stat` in cwd. Injectable exec for tests. Never throws. */
export function gitDiffStat(cwd: string, exec: typeof execFileSync = execFileSync): string {
  try {
    return exec("git", ["-C", cwd, "diff", "--stat"], { encoding: "utf8", timeout: 5000 }) as string;
  } catch {
    return "";
  }
}
