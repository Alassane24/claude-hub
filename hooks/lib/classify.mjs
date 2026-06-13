// Pure: decide if a Claude Code tool call needs phone approval.
// config = { alwaysRoute: string[], bashConsequential: string[] (regex sources) }.
export function classify(toolName, toolInput, config) {
  const always = config.alwaysRoute || [];
  const input = toolInput || {};

  if (toolName === "Bash") {
    const command = String(input.command || "");
    const pats = (config.bashConsequential || []).map((p) => {
      try { return new RegExp(p, "i"); } catch { return null; }
    });
    const route = pats.some((re) => re && re.test(command));
    return { route, summary: command };
  }

  if (always.includes(toolName)) {
    const fp = input.file_path || input.notebook_path || "";
    const summary = fp ? String(fp) : JSON.stringify(input).slice(0, 200);
    return { route: true, summary };
  }

  return { route: false, summary: "" };
}
