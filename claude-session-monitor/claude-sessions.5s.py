#!/usr/bin/env python3
# <xbar.title>Claude Code Sessions</xbar.title>
# <xbar.desc>Shows which Claude Code sessions need you, are running, or are done.</xbar.desc>
# <swiftbar.hideAbout>true</swiftbar.hideAbout>
# <swiftbar.hideRunInTerminal>true</swiftbar.hideRunInTerminal>
# <swiftbar.hideDisablePlugin>true</swiftbar.hideDisablePlugin>
import glob, json, os, time

STATUS_DIR = os.path.expanduser("~/.claude/session-status")
DONE_TTL = 6 * 3600      # hide finished sessions after 6 h
STALE_AFTER = 2 * 3600   # running with no update for 2 h = probably killed
PURGE_AFTER = 24 * 3600  # delete status files older than a day

APPS = {
    "vscode": ("VS Code", "Visual Studio Code"),
    "cursor": ("Cursor", "Cursor"),
    "iTerm.app": ("iTerm", "iTerm"),
    "Apple_Terminal": ("Terminal", "Terminal"),
    "WarpTerminal": ("Warp", "Warp"),
    "ghostty": ("Ghostty", "Ghostty"),
}
ORDER = {"waiting": 0, "running": 1, "idle": 2, "done": 3, "stale": 4}
COLOUR = {"waiting": "#E8833A", "running": "#3A8EE8", "done": "#4CAF50",
          "idle": "#8E8E93", "stale": "#8E8E93"}
LABEL = {"waiting": "Waiting", "running": "Running", "done": "Done",
         "idle": "Idle", "stale": "Stale"}


def ago(sec):
    sec = int(sec)
    if sec < 60:
        return "now"
    if sec < 3600:
        return f"{sec // 60} min"
    return f"{sec // 3600} h"


def q(s):
    """Quote a SwiftBar parameter value."""
    return '"' + str(s).replace('"', '\\"') + '"'


def clean(s):
    return (s or "").replace("|", "¦").replace("\n", " ")


def load():
    now = time.time()
    out = []
    for p in glob.glob(os.path.join(STATUS_DIR, "*.json")):
        try:
            with open(p) as f:
                r = json.load(f)
        except Exception:
            continue
        age = now - r.get("updated", 0)
        if age > PURGE_AFTER:
            try:
                os.remove(p)
            except OSError:
                pass
            continue
        if r.get("state") == "done" and age > DONE_TTL:
            continue
        if r.get("state") == "running" and age > STALE_AFTER:
            r["state"] = "stale"
        r["_age"] = age
        r["_path"] = p
        out.append(r)
    out.sort(key=lambda r: (ORDER.get(r.get("state"), 9), r["_age"]))
    return out


def main():
    rows = load()
    waiting = sum(r["state"] == "waiting" for r in rows)
    running = sum(r["state"] == "running" for r in rows)

    # Menu-bar title
    if waiting:
        print(f"{waiting} | sfimage=exclamationmark.bubble.fill color=#E8833A")
    elif running:
        print(f"{running} | sfimage=sparkles")
    else:
        print("| sfimage=sparkles")
    print("---")

    parts = []
    if waiting:
        parts.append(f"{waiting} needs you")
    if running:
        parts.append(f"{running} running")
    print((" · ".join(parts) or "No active sessions") + " | size=12 color=#8E8E93")
    print("---")

    for r in rows:
        st = r["state"]
        project = clean(r.get("project"))
        app_short, app_name = APPS.get(r.get("terminal"), ("Terminal", "Terminal"))
        when = ago(time.time() - r.get("started", r["updated"])) if st == "running" else ago(r["_age"])
        status = f"{LABEL[st]} {when}" if when != "now" else LABEL[st]
        cwd = r.get("cwd", "")

        # Editors reopen the project window; terminals just come to the front
        open_cmd = f"bash=/usr/bin/open param1=-a param2={q(app_name)}"
        if r.get("terminal") in ("vscode", "cursor"):
            open_cmd += f" param3={q(cwd)}"

        print(f"{project}  —  {status} | color={COLOUR[st]} font=Menlo size=13 "
              f"{open_cmd} terminal=false")
        sub = clean(r.get("detail")) or ("Waiting in " + app_short if st == "waiting" else "")
        if sub:
            print(f"{sub[:70]} | size=11 color=#8E8E93 length=70")
        if st == "waiting":
            print(f"Open in {app_short} | sfimage=arrow.up.forward.app "
                  f"{open_cmd} terminal=false")
        print(f"--{clean(cwd)} | size=11 color=#8E8E93")
        print(f"--Dismiss | bash=/bin/rm param1=-f param2={q(r['_path'])} terminal=false refresh=true")
        print("---")

    done = [r["_path"] for r in rows if r["state"] in ("done", "stale", "idle")]
    if done:
        print("Clear finished | bash=/bin/rm param1=-f "
              + " ".join(f"param{i + 2}={q(p)}" for i, p in enumerate(done))
              + " terminal=false refresh=true")
    print("Refresh | refresh=true")


if __name__ == "__main__":
    main()
