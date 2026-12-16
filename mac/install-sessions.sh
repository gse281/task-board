#!/bin/bash
# Sessions log (T-886): log every Claude Code session on this Mac to Airtable "Sessions".
# Install or update on any Mac:
#   bash -c "$(curl -fsSL https://gse281.github.io/task-board/mac/install-sessions.sh)"
# Safe to run again. Uses the same Keychain token as the menu bar (tb-airtable).
set -e
SITE="https://gse281.github.io/task-board/mac"
HOOK="$HOME/.claude/hooks/session-log.py"
SET="$HOME/.claude/settings.json"
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }

say "1/3  Hook script"
mkdir -p "$HOME/.claude/hooks"
curl -fsSL "$SITE/session-log.py" -o "$HOOK"; chmod +x "$HOOK"; echo "$HOOK"

say "2/3  Airtable token (Keychain)"
if security find-generic-password -s tb-airtable -w >/dev/null 2>&1; then echo "already saved"
else
  echo "Paste the token from ⚙︎ on the Dashboard, twice (nothing shows while you paste):"
  until security add-generic-password -U -a "$USER" -s tb-airtable -w; do echo "Didn't match, try again:"; done
fi

say "3/3  Register with Claude Code ($SET)"
/usr/bin/python3 - "$SET" "$HOOK" <<'PY'
import json, os, sys
path, hook = sys.argv[1], sys.argv[2]
s = {}
if os.path.exists(path):
    with open(path) as f:
        s = json.load(f)
    with open(path + ".bak", "w") as f:
        json.dump(s, f, indent=2)
cmd = "/usr/bin/python3 " + json.dumps(hook)
hooks = s.setdefault("hooks", {})
for ev in ("SessionStart", "Stop"):
    lst = hooks.setdefault(ev, [])
    if not any(cmd == h.get("command") for g in lst for h in g.get("hooks", [])):
        lst.append({"hooks": [{"type": "command", "command": cmd, "timeout": 20}]})
with open(path, "w") as f:
    json.dump(s, f, indent=2)
print("hooks on SessionStart + Stop")
PY
echo "Done. New Claude Code sessions on this Mac now show on the Pick up page."
