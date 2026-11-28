#!/bin/bash
set -euo pipefail
SETTINGS="$HOME/.claude/settings.json"
HOOK="$HOME/.claude/hooks/session-status.py"
if [ -f "$SETTINGS" ]; then
  cp "$SETTINGS" "$SETTINGS.bak.$(date +%Y%m%d-%H%M%S)"
  python3 - "$SETTINGS" "$HOOK" <<'PY'
import json, sys
path, hook = sys.argv[1], sys.argv[2]
cfg = json.load(open(path)); cmd = f'python3 "{hook}"'
for ev, groups in list(cfg.get("hooks", {}).items()):
    for g in groups:
        g["hooks"] = [h for h in g.get("hooks", []) if h.get("command") != cmd]
    cfg["hooks"][ev] = [g for g in groups if g.get("hooks")]
    if not cfg["hooks"][ev]:
        del cfg["hooks"][ev]
json.dump(cfg, open(path, "w"), indent=2)
PY
fi
rm -f "$HOOK"
rm -rf "$HOME/.claude/session-status"
PLUGIN_DIR="$(defaults read com.ameba.SwiftBar PluginDirectory 2>/dev/null || true)"
[ -n "$PLUGIN_DIR" ] && rm -f "$PLUGIN_DIR/claude-sessions.5s.py"
echo "Removed. SwiftBar itself is left installed (brew uninstall --cask swiftbar to remove)."
