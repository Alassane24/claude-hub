import { classify } from "./classify.mjs";

const DEFAULT_CONFIG = {
  alwaysRoute: ["Write", "Edit", "MultiEdit", "NotebookEdit"],
  bashConsequential: [
    "\\bgit\\s+commit\\b", "\\bgit\\s+push\\b", "\\bgit\\s+reset\\b", "\\bgit\\s+clean\\b",
    "\\brm\\b", "\\bRemove-Item\\b", "\\bdel\\b", "\\brmdir\\b", "\\bmv\\b", "\\bMove-Item\\b",
    "\\bchmod\\b", "\\bnpm\\s+(i|install|publish|uninstall)\\b", ">>?",
  ],
};

const decisionJson = (decision, reason) =>
  JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason } });

/** Returns the stdout string for Claude Code (an allow/deny decision JSON), or
 *  "" to DEFER to the normal terminal flow. Every failure path returns "" —
 *  never deny — so a down/compromised hub cannot block the user's work. */
export async function decideFromHook({ payload, env, fetchImpl, sleep, config, overallMs = 300_000, pollMs = 25_000 }) {
  // A REAL delay between polls (tests inject a no-op sleep). Without this, a hub
  // that returns a non-terminal status instantly would busy-loop a core until
  // the deadline (I-1). Defaults to a 1s setTimeout floor.
  const doSleep = sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  if ((env.CLAUDE_HUB_REMOTE_APPROVAL || "") !== "1") return ""; // opt-in gate
  const cfg = config || DEFAULT_CONFIG;
  const toolName = payload.tool_name;
  const { route, summary } = classify(toolName, payload.tool_input || {}, cfg);
  if (!route) return "";

  const hubUrl = (env.CLAUDE_HUB_URL || "http://127.0.0.1:4193").replace(/\/$/, "");
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${env.CLAUDE_HUB_TOKEN || ""}` };

  let id;
  try {
    const res = await fetchImpl(`${hubUrl}/api/approvals`, {
      method: "POST", headers,
      body: JSON.stringify({ sessionKey: payload.session_id || "", tool: toolName, summary, cwd: payload.cwd || "" }),
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return "";
    id = (await res.json()).id;
  } catch {
    return ""; // hub down -> defer
  }
  if (!id) return "";

  const deadline = Date.now() + overallMs;
  while (Date.now() < deadline) {
    let d;
    try {
      const r = await fetchImpl(`${hubUrl}/api/approvals/${encodeURIComponent(id)}/wait?timeoutMs=${pollMs}`, {
        headers, signal: AbortSignal.timeout(pollMs + 5000),
      });
      if (!r.ok) return "";
      d = await r.json();
    } catch {
      return ""; // hub vanished mid-wait -> defer
    }
    if (!d || typeof d !== "object") return ""; // malformed body -> defer (M-1)
    if (d.status === "allow") return decisionJson("allow", "Approved from phone");
    if (d.status === "deny") return decisionJson("deny", d.note || "Denied from phone");
    if (d.status !== "pending") return ""; // expired / unknown -> defer, never spin (I-1)
    await doSleep(1000); // pending: real floor delay so a fast-returning hub can't busy-loop
  }
  return ""; // overall timeout -> defer
}
