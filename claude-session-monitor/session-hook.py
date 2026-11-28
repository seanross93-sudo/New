#!/usr/bin/env python3
"""Claude Code hook: records each session's status for the menu-bar monitor.

Wired to SessionStart, UserPromptSubmit, PostToolUse, Notification, Stop and
SessionEnd in ~/.claude/settings.json. Reads the hook JSON on stdin and writes
~/.claude/session-status/<session_id>.json. Never blocks Claude: always exits 0.
"""
import json, os, subprocess, sys, time

STATUS_DIR = os.path.expanduser("~/.claude/session-status")
NOTIFY = os.environ.get("CLAUDE_MONITOR_NOTIFY", "1") == "1"

STATE = {
    "SessionStart": "idle",
    "UserPromptSubmit": "running",
    "PostToolUse": "running",
    "Notification": "waiting",
    "Stop": "done",
}


def notify(title, body):
    if not NOTIFY:
        return
    esc = lambda s: s.replace("\\", "\\\\").replace('"', '\\"')
    script = f'display notification "{esc(body)}" with title "{esc(title)}" sound name "Glass"'
    subprocess.run(["osascript", "-e", script], capture_output=True, timeout=5)


def main():
    try:
        data = json.load(sys.stdin)
    except Exception:
        return
    sid = data.get("session_id")
    event = data.get("hook_event_name", "")
    if not sid:
        return

    os.makedirs(STATUS_DIR, exist_ok=True)
    path = os.path.join(STATUS_DIR, f"{sid}.json")

    if event == "SessionEnd":
        try:
            os.remove(path)
        except FileNotFoundError:
            pass
        return

    try:
        with open(path) as f:
            rec = json.load(f)
    except Exception:
        rec = {}

    cwd = data.get("cwd") or rec.get("cwd") or os.getcwd()
    now = time.time()
    state = STATE.get(event, rec.get("state", "idle"))

    if state == "running" and rec.get("state") != "running":
        rec["started"] = now
    if event == "UserPromptSubmit":
        rec["detail"] = (data.get("prompt") or "").strip().replace("\n", " ")[:120]
    elif event == "Notification":
        rec["detail"] = (data.get("message") or "Needs your input")[:120]
    elif event == "PostToolUse":
        tool = data.get("tool_name", "")
        inp = data.get("tool_input") or {}
        arg = inp.get("command") or inp.get("file_path") or inp.get("pattern") or ""
        rec["detail"] = f"{tool} {arg}".strip().replace("\n", " ")[:120]

    rec.update({
        "session_id": sid,
        "project": os.path.basename(cwd.rstrip("/")) or cwd,
        "cwd": cwd,
        "state": state,
        "updated": now,
        # vscode / iTerm.app / Apple_Terminal / WarpTerminal / ghostty ...
        "terminal": os.environ.get("TERM_PROGRAM", rec.get("terminal", "")),
    })

    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(rec, f)
    os.replace(tmp, path)

    if event == "Notification":
        notify(f"{rec['project']} needs you", rec["detail"])
    elif event == "Stop" and NOTIFY and os.environ.get("CLAUDE_MONITOR_NOTIFY_DONE", "0") == "1":
        notify(f"{rec['project']} done", "Claude finished")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
