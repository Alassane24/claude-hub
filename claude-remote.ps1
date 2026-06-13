# Launch Claude Code with phone-approval enabled for THIS session only.
# Your normal `claude` is unaffected; only sessions started via this launcher
# opt into the PreToolUse approval hook (it's a no-op for every other session).
$env:CLAUDE_HUB_REMOTE_APPROVAL = "1"
$env:CLAUDE_HUB_URL = "http://127.0.0.1:4193"
$env:CLAUDE_HUB_APPROVAL_CONFIG = "A:\Cowork\Projects\claude-hub\data\approval-config.json"
$env:CLAUDE_HUB_TOKEN = (Get-Content "A:\Cowork\Projects\claude-hub\data\config.json" -Raw | ConvertFrom-Json).token
claude @args
