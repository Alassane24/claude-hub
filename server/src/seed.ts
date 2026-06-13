import crypto from "node:crypto";
import type { HubDb } from "./db.js";

export interface SeedProject {
  name: string;
  color: string;
  cwdGlobs: string[];
  titleKeywords: string[];
}

/** Mirrors his active project list (About-Me/memory.md). Editable in the UI
 *  after seeding — this is only the first-run default. */
export const DEFAULT_PROJECTS: SeedProject[] = [
  { name: "Communication Coach", color: "#ff6b6b", cwdGlobs: ["A:/Cowork/Projects/communication-coach*"], titleKeywords: ["comm coach", "communication coach"] },
  { name: "Manga Pipeline", color: "#c792ea", cwdGlobs: ["A:/Cowork/Projects/manga-pipeline*"], titleKeywords: ["manga", "honyaku"] },
  { name: "Audiobook Maker", color: "#f6c177", cwdGlobs: ["A:/Cowork/audiobooks*"], titleKeywords: ["audiobook", "epub", "kokoro"] },
  { name: "Control Center", color: "#4fd6be", cwdGlobs: ["A:/Cowork/spacestation-control-center*"], titleKeywords: ["control center", "spacestation"] },
  { name: "Claude Hub", color: "#5b8def", cwdGlobs: ["A:/Cowork/Projects/claude-hub*"], titleKeywords: ["claude hub"] },
  { name: "OpenWhispr", color: "#82aaff", cwdGlobs: ["C:/whisper-gpu*"], titleKeywords: ["openwhispr", "whisper", "dictation"] },
  { name: "School", color: "#9ece6a", cwdGlobs: ["A:/Cowork/School*"], titleKeywords: ["math 220", "cmpsc 132", "study"] },
  { name: "AI/ML Learning", color: "#e0af68", cwdGlobs: [], titleKeywords: ["nanogpt", "llama", "fine-tune"] },
];

/** Insert defaults exactly once (guarded by meta "seeded"). Returns whether it
 *  actually seeded. */
export function seedProjects(db: HubDb, now: number): boolean {
  if (db.getMeta("seeded") === "1") return false;
  DEFAULT_PROJECTS.forEach((p, i) => {
    db.insertProject({
      id: crypto.randomUUID(),
      name: p.name,
      color: p.color,
      sortOrder: i + 1,
      cwdGlobs: p.cwdGlobs,
      titleKeywords: p.titleKeywords,
      createdAt: now,
    });
  });
  db.setMeta("seeded", "1");
  return true;
}
