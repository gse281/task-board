#!/bin/bash
# Claude Code tune-up (T-957): update Claude Code, then run /doctor prompt-audit on Opus 5.6.
# Run on any of Roni's Macs except the MacBook Air M5:
#   bash -c "$(curl -fsSL https://gse281.github.io/task-board/mac/prompt-audit.sh)"
# Safe to run again. The audit reports first and edits only what you approve.
# When it's done, this Mac is ticked off in Airtable AppNotes (Key prompt-audit:<mac>), which stops its reminder texts.
MODEL="claude-opus-5-6"
REPO="https://github.com/gse281/task-board"
DIR="$HOME/task-board"
HOST="$(scutil --get LocalHostName 2>/dev/null || hostname -s)"
HOST="$(printf '%s' "$HOST" | tr '[:upper:]' '[:lower:]')"
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }

case "$HOST" in shmuel*) echo "This is the M5 (separate use). Nothing to do here."; exit 0;; esac
export PATH="$HOME/.local/bin:$PATH:/opt/homebrew/bin:/usr/local/bin"
command -v claude >/dev/null || { echo "Claude Code isn't installed on this Mac ($HOST). Tell Claude, and it will sort it out."; exit 1; }

say "1/3  Update Claude Code"
claude update || echo "Update didn't finish; carrying on with the version that's here"

say "2/3  Task board folder"
if [ -d "$DIR/.git" ]; then
  git -C "$DIR" pull --ff-only || echo "Couldn't refresh it; using the copy that's here"
elif [ ! -e "$DIR" ]; then
  git clone --depth 1 "$REPO" "$DIR" || echo "Couldn't download it; auditing this Mac's own settings only"
fi
cd "$DIR" 2>/dev/null || cd "$HOME" || exit 1

say "3/3  Audit (approve what you want, then type /exit)"
claude --model "$MODEL" "/doctor prompt-audit"

printf '\nFinished the audit on this Mac? Return = yes, n = remind me again: '
read -r a
case "$a" in [nN]*) echo "OK, the reminders continue."; exit 0;; esac
/usr/bin/python3 - "$HOST" <<'PY'
import datetime, json, subprocess, sys, urllib.request
host = sys.argv[1]
try:
    tok = subprocess.run(["security", "find-generic-password", "-s", "tb-airtable", "-w"],
                         capture_output=True, text=True, check=True).stdout.strip()
    now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    body = {"performUpsert": {"fieldsToMergeOn": ["Key"]},
            "records": [{"fields": {"Key": "prompt-audit:" + host, "Text": "done " + now, "Updated": now}}]}
    req = urllib.request.Request("https://api.airtable.com/v0/appdDTNBbVrp6hVOv/tblfAeWMfvocVGxZk", method="PATCH",
                                 data=json.dumps(body).encode(),
                                 headers={"Authorization": "Bearer " + tok, "Content-Type": "application/json"})
    urllib.request.urlopen(req, timeout=20).read()
    print("Ticked off:", host)
except Exception as e:
    print("Couldn't tick this Mac off (" + type(e).__name__ + '). Tell Claude "audit done on ' + host + '" to stop its reminders.')
PY
