import fs from "node:fs";
import path from "node:path";
import type { HubDb } from "./db.js";
import { dayKey } from "./transcript.js";

/** Nightly rebuildable snapshot of the hand-authored state (projects +
 *  overrides). Usage/parse state is derived and excluded — it rebuilds from a
 *  rescan. Returns the written file path. */
export function exportBackup(db: HubDb, backupsDir: string, now: number): string {
  fs.mkdirSync(backupsDir, { recursive: true });
  const file = path.join(backupsDir, `hub-${dayKey(now)}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify({ exportedAt: now, projects: db.listProjects(), overrides: db.listOverrides() }, null, 2),
  );
  return file;
}
