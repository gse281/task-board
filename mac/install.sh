#!/bin/bash
# Mac menu bar: next meeting + today's calls/tasks (SwiftBar plugins).
# Install or update on any Mac:
#   bash -c "$(curl -fsSL https://gse281.github.io/task-board/mac/install.sh)"
# Safe to run again: it updates the plugins and keeps the saved token.
set -e
SITE="https://gse281.github.io/task-board/mac"
DIR="$HOME/SwiftBar"
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }

say "1/5  SwiftBar"
if [ -d /Applications/SwiftBar.app ]; then echo "already installed"
elif command -v brew >/dev/null 2>&1; then brew install --cask swiftbar
else
  echo "Homebrew isn't on this Mac. Download SwiftBar from https://swiftbar.app, drag it to Applications, then run this again."
  open "https://swiftbar.app"; exit 1
fi

say "2/5  Plugins → $DIR"
mkdir -p "$DIR"
rm -f "$DIR/todos.js"   # old streamable version
for f in meetings.1m.js todos.2s.js; do
  curl -fsSL "$SITE/$f" -o "$DIR/$f"; chmod +x "$DIR/$f"; echo "$f"
done
rm -f "$HOME/Library/Caches/tb-todos.json.lock"
defaults write com.ameba.SwiftBar PluginDirectory -string "$DIR"   # skips the folder picker

say "3/5  Airtable token (kept in this Mac's Keychain)"
check() { curl -s -m 15 -H "Authorization: Bearer $(security find-generic-password -s tb-airtable -w 2>/dev/null)" \
  "https://api.airtable.com/v0/appdDTNBbVrp6hVOv/tblTL2OeN8b1k2J8W?maxRecords=1" | grep -q '"records"'; }
if check; then echo "already saved and working"
else
  echo "Paste the token from ⚙︎ on the Dashboard, twice (nothing shows while you paste):"
  until security add-generic-password -U -a "$USER" -s tb-airtable -w; do echo "Didn't match, try again:"; done
  if check; then echo "working"; else echo "Airtable did not accept that token. Run this again to re-enter it."; fi
fi

say "4/5  Start with this Mac"
osascript -e 'tell application "System Events" to if not (exists login item "SwiftBar") then make login item at end with properties {path:"/Applications/SwiftBar.app", hidden:true}' >/dev/null 2>&1 \
  && echo "done" || echo "skipped (allow Terminal to control System Events to turn this on)"

say "5/5  Restart SwiftBar"
killall SwiftBar >/dev/null 2>&1 || true; sleep 1; open -a SwiftBar
echo "Done. Meetings and Today appear in the menu bar within a minute."
echo "No room? Hold ⌘ and drag other icons off the menu bar."
