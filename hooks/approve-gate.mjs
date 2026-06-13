#!/usr/bin/env node
// PreToolUse hook: routes consequential tool calls to the hub for phone
// approval. Opt-in (CLAUDE_HUB_REMOTE_APPROVAL=1) and fail-open (any problem ->
// no output -> Claude Code shows its normal permission prompt).
import fs from "node:fs";
import { decideFromHook } from "./lib/gate.mjs";
import { httpFetch } from "./lib/http-fetch.mjs";

function readStdin() {
  try { return fs.readFileSync(0, "utf8"); } catch { return ""; }
}
function loadConfig(env) {
  const p = env.CLAUDE_HUB_APPROVAL_CONFIG;
  if (p) { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { /* fall back to defaults */ } }
  return undefined;
}

let payload = {};
try { payload = JSON.parse(readStdin()); } catch { process.exit(0); } // unparseable -> defer

try {
  // httpFetch (node http), NOT global fetch — see hooks/lib/http-fetch.mjs
  // (avoids the WHATWG bad-port class that forced the 4190 -> 4193 move).
  const out = await decideFromHook({ payload, env: process.env, fetchImpl: httpFetch, config: loadConfig(process.env) });
  if (out) process.stdout.write(out);
} catch {
  /* never let the hook throw into Claude Code -> defer */
}
process.exit(0);
