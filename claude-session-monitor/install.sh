#!/bin/bash
# Installs the Claude Code session monitor on macOS.
# - copies the hook to ~/.claude/hooks/
# - merges hook entries into ~/.claude/settings.json (backup kept)
# - installs SwiftBar (Homebrew) and the menu-bar plugin
set -euo pipefail
cd "$(dirname "$0")"

command -v python3 >/dev/null || { echo "python3 not found. Run: xcode-select --install"; exit 1; }

HOOK_DIR="$HOME/.claude/hooks"
HOOK="$HOOK_DIR/session-status.py"
SETTINGS="$HOME/.claude/settings.json"
mkdir -p "$HOOK_DIR" "$HOME/.claude/session-status"
cp session-hook.py "$HOOK"
chmod +x "$HOOK"

[ -f "$SETTINGS" ] && cp "$SETTINGS" "$SETTINGS.bak.$(date +%Y%m%d-%H%M%S)"
python3 - "$SETTINGS" "$HOOK" <<'PY'
import json, os, sys
path, hook = sys.argv[1], sys.argv[2]
cfg = json.load(open(path)) if os.path.exists(path) else {}
hooks = cfg.setdefault("hooks", {})
cmd = f'python3 "{hook}"'
for event in ["SessionStart", "UserPromptSubmit", "PostToolUse", "Notification", "Stop", "SessionEnd"]:
    groups = hooks.setdefault(event, [])
    if any(h.get("command") == cmd for g in groups for h in g.get("hooks", [])):
        continue
    entry = {"hooks": [{"type": "command", "command": cmd, "timeout": 10}]}
    if event == "PostToolUse":
        entry["matcher"] = "*"
    groups.append(entry)
json.dump(cfg, open(path, "w"), indent=2)
print(f"Hooks added to {path}")
PY

if [ ! -d "/Applications/SwiftBar.app" ]; then
  command -v brew >/dev/null || { echo "Install Homebrew (https://brew.sh) or SwiftBar manually, then re-run."; exit 1; }
  brew install --cask swiftbar
fi

PLUGIN_DIR="$(defaults read com.ameba.SwiftBar PluginDirectory 2>/dev/null || true)"
if [ -z "$PLUGIN_DIR" ]; then
  PLUGIN_DIR="$HOME/Library/Application Support/SwiftBar/Plugins"
  mkdir -p "$PLUGIN_DIR"
  defaults write com.ameba.SwiftBar PluginDirectory "$PLUGIN_DIR"
fi
cp claude-sessions.5s.py "$PLUGIN_DIR/"
chmod +x "$PLUGIN_DIR/claude-sessions.5s.py"

open -a SwiftBar
echo "Done. Restart any open Claude Code sessions so they pick up the hooks."
