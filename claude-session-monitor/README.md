# Claude Session Monitor

A macOS menu-bar popover that shows which Claude Code sessions **need you**, are **running**, or are **done**, with a one-click "Open in VS Code".

## How it works
- `session-hook.py`: a Claude Code hook that writes each session's state to `~/.claude/session-status/<id>.json`.
- `claude-sessions.5s.py`: a [SwiftBar](https://github.com/swiftbar/SwiftBar) plugin that reads those files every 5 s.
- A macOS notification fires when a session needs you.

| Hook event | State |
|---|---|
| UserPromptSubmit / PostToolUse | Running |
| Notification (permission or idle prompt) | Waiting |
| Stop | Done |
| SessionEnd | Removed |

## Install (macOS)
```bash
git clone -b claude/upbeat-ramanujan-6jawqt https://github.com/seanross93-sudo/New.git
cd New/claude-session-monitor && ./install.sh
```
Then restart any open Claude Code sessions.

Needs `python3` (`xcode-select --install`) and Homebrew (for SwiftBar). `~/.claude/settings.json` is backed up before it is edited.

## Options (environment variables)
- `CLAUDE_MONITOR_NOTIFY=0`: no notifications.
- `CLAUDE_MONITOR_NOTIFY_DONE=1`: also notify when a session finishes.

## Remove
`./uninstall.sh`
