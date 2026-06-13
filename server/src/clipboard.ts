import { execFileSync } from "node:child_process";

/** Set the Windows clipboard by piping text to clip.exe stdin. No native module.
 *  Injectable exec for tests. Never throws — the Handoff card falls back to
 *  select-all when ok is false (spec §Error handling). */
export function setClipboard(text: string, exec: typeof execFileSync = execFileSync): { ok: boolean; error?: string } {
  try {
    exec("clip.exe", [], { input: text, timeout: 3000 });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
