import fs from "node:fs";
import path from "node:path";

/** Default route-list. Kept in sync with the hook's embedded fallback
 *  (hooks/lib/gate.mjs DEFAULT_CONFIG). The seeded file is what the hook reads
 *  via CLAUDE_HUB_APPROVAL_CONFIG. */
export const DEFAULT_APPROVAL_CONFIG = {
  alwaysRoute: ["Write", "Edit", "MultiEdit", "NotebookEdit"],
  bashConsequential: [
    "\\bgit\\s+commit\\b", "\\bgit\\s+push\\b", "\\bgit\\s+reset\\b", "\\bgit\\s+clean\\b",
    "\\brm\\b", "\\bRemove-Item\\b", "\\bdel\\b", "\\brmdir\\b", "\\bmv\\b", "\\bMove-Item\\b",
    "\\bchmod\\b", "\\bnpm\\s+(i|install|publish|uninstall)\\b", ">>?",
  ],
};

/** Write defaults to data/approval-config.json if absent. Returns the path. */
export function seedApprovalConfig(dataDir: string): string {
  const file = path.join(dataDir, "approval-config.json");
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(DEFAULT_APPROVAL_CONFIG, null, 2));
  return file;
}
