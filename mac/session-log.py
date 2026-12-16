#!/usr/bin/env python3
"""Claude Code hook -> Airtable "Sessions" table (T-886).
Runs on SessionStart and Stop (end of every turn). Upserts one row per session (ChatId = session_id):
Where=Code, Machine=this Mac, LastActive=now; on first sight also Started, Title (first prompt), Files (cwd).
The session itself is told (CLAUDE.md rule) to give the row a real title, summary, next step and files.
Never blocks Claude: any error exits 0 silently. Token: Keychain item tb-airtable (same as the menu bar)."""
import json, os, socket, subprocess, sys, urllib.request, urllib.parse, datetime

BASE, TBL = "appdDTNBbVrp6hVOv", "tblIvBu5CUiSzmIuu"
API = f"https://api.airtable.com/v0/{BASE}/{TBL}"

def token():
    return subprocess.run(["security", "find-generic-password", "-s", "tb-airtable", "-w"],
                          capture_output=True, text=True, timeout=10).stdout.strip()

def call(url, tok, method="GET", body=None):
    req = urllib.request.Request(url, method=method, data=json.dumps(body).encode() if body else None,
                                 headers={"Authorization": "Bearer " + tok, "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.load(r)

def first_prompt(path):
    try:
        with open(path) as f:
            for line in f:
                d = json.loads(line)
                if d.get("type") == "user":
                    c = d.get("message", {}).get("content")
                    if isinstance(c, list):
                        c = " ".join(x.get("text", "") for x in c if isinstance(x, dict) and x.get("type") == "text")
                    if isinstance(c, str) and c.strip() and not c.lstrip().startswith("<"):
                        return " ".join(c.split())[:90]
    except Exception:
        pass
    return ""

def main():
    ev = json.load(sys.stdin)
    sid = ev.get("session_id") or ""
    if not sid:
        return
    tok = token()
    if not tok:
        return
    now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    machine = socket.gethostname().split(".")[0].lower()
    cwd = ev.get("cwd") or os.getcwd()
    q = urllib.parse.quote(f"{{ChatId}}='{sid}'")
    found = call(f"{API}?maxRecords=1&filterByFormula={q}", tok).get("records", [])
    if found:
        rec = found[0]
        f = {"LastActive": now}
        if not rec["fields"].get("Title") or rec["fields"]["Title"].startswith("Code session"):
            t = first_prompt(ev.get("transcript_path", ""))
            if t:
                f["Title"] = t
        call(f"{API}/{rec['id']}", tok, "PATCH", {"fields": f, "typecast": True})
    else:
        t = first_prompt(ev.get("transcript_path", "")) or "Code session — " + os.path.basename(cwd)
        call(API, tok, "POST", {"typecast": True, "records": [{"fields": {
            "Title": t, "ChatId": sid, "Where": "Code", "Machine": machine, "Status": "Open",
            "Started": now, "LastActive": now,
            "Files": "Working folder: " + cwd,
            "NextStep": "Resume: cd " + json.dumps(cwd) + " && claude --resume " + sid}}]})

try:
    main()
except Exception:
    pass
sys.exit(0)
