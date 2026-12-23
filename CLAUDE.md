# Task board — notes for Claude Code sessions

Static site on GitHub Pages (`gse281/task-board`). No build step. Data lives in Airtable base `appdDTNBbVrp6hVOv` ("Project & Task Manager").

## 1. Log what you leave open (feeds the AIOS map)

The AIOS map (`aios.html` › Open items › Claude Code) shows every Claude Code session's open items, from every device.
It reads Airtable table **AppNotes** (`tblfAeWMfvocVGxZk`), one row per device, Key = `aios:code:<device>`:

- `<device>` = the computer's name, lower case, no spaces (`rmb-home-pro`; the work iMac reports `rmbimacm1`, and older notes call it `rmbimac24`: same Mac, keep one row). Cloud sessions use `web`.
- Text, line 1: `@<ISO time>`. Then one numbered line per open item, newest first:
  `1. Short title: what is open and what happens next <https://link-to-the-session-or-file>`
  Start the text with `!` when it is waiting on Roni: `2. ! Deploy: waiting for your OK to push`.
- Updated = the same time, plain text.

Rules:

1. Before you end a turn with anything unfinished, unanswered or waiting on Roni, upsert your device's row: read it, change only your own lines, write it back.
2. When an item closes, delete its line. No open items = line 1 only.
3. Never touch another device's row, or the `aios:duet` / `aios:instinct` rows.
4. A real task for Roni (not session state) goes in **Items** instead: Task, Status `Open`, Source `Code`, TextExclude checked.


## 1b. Sessions log (Pick up page) — every session, T-886

Airtable **Sessions** (`tblIvBu5CUiSzmIuu`), one row per session, ChatId = session id. Shown on `pickup.html`.
On each Mac a hook (`mac/session-log.py`, installed by `mac/install-sessions.sh`) creates the row on SessionStart and bumps LastActive on every Stop.
Your job in the session: as soon as you know what the work is, and again when it changes, fill in your row (match ChatId = your session id):
Title = a plain name for what this session is actually about (not the first prompt), Project, Summary, NextStep (where it stands / what's next),
Files = every output with where it really lives (full path, Dropbox path, or "chat attachment"), Status (Open / Parked / Waiting / Done).
Placement: AppNotes `sessions:learn` holds Roni's renames and re-files from the Pick up page — follow those patterns when choosing Title and Project.

## 2. Pages

| Page | File | Notes |
|---|---|---|
| Focus (site root) | `index.html` = `radial.html` | keep the two files identical |
| Dashboard | `dashboard.html` = `grid.html` | keep the two files identical |
| Focus 2 | `focus2.html` | also runs off-site, so it loads `nav.js` by absolute URL there |
| Email | `email.html` + `gmail-live.js` (Live) + `emailrun.js` (Scan) | extra run rules: `EMAIL_RULES.md` |
| Run | `run.html` | one task at a time, keyboard-first; same field rules as the iPhone cards. `run.html?list=1` runs the list a Focus pop-up handed over (▸ Run → `localStorage['tb.run.list']` = `{title, ids, at, back}`) |
| Meetings | `meet/` | meetings-only page, also its own iPhone Home Screen app |
| Pick up | `pickup.html` | Sessions log: last worked on / parked / waiting / by project; rename + re-file inline (logged to AppNotes `sessions:learn`) |
| AIOS map | `aios.html` + `aios-data.js` | snapshot in `aios-data.js`; to-dos, feeds and health load live |
| iPhone Tasks | `m/` | own service worker |
| Mac menu bar | `mac/meetings.1m.js`, `mac/todos.2s.js` | SwiftBar plugins (JXA). Meetings: same rules as `meet/index.html`. Today: rotates today's calls + tasks, a due call flashes; rules as `m/index.html` (todayTasks, isCallTask). Change both sides together. Airtable read every 5 min max. Token in Keychain `tb-airtable`. Install / update on any Mac: `mac/install.sh` |
| Mishnah | `mishnah.html` + `learning.js` | learning tracks, shared with the Dashboard and iPhone |

Shared scripts (each file's header comment documents its API): `bills.js` Bills & Taxes (tracking only, never pays), `claudeq.js` Send-to-Claude status,
`files.js` Files in Use, `guide.js` @Computer step guides, `invite.js` call invites (Roni presses Send), `photos.js` task photos.

- The top-right page links are `nav.js` on every page. Add or reorder a page there, nowhere else.
- Bump the `?v=` on a script tag when you change that script.
- Add one line to `changelog.md` per change: `- YYYY-MM-DD HH:MM  what changed`.
- Task editor (`task-editor.js`, every page): keep it calm. Top = Task, Next step, Project/Lead/Sub, Category, Notes. Anything else goes in the folded **More** or **Claude** section, not on top. Footer stays one row.
- Focus list pop-ups (`openList`, `openFiltered`): every one gets the add box (`ovAddHTML` / `ovAddWire`), ▸ Run and 💬 Text (`RUNBTN` / `ovRunWire`; `openSendList` only opens Messages with the text filled in, it never sends).

## 3. Task categories

A task's category is its `Section` text in Items (plus `MeetingSlot` for the two calls). `@Computer – Claude` = needs Roni at the Mac.
`Drive to done` = handed to Claude to own until closed (the drive-to-done skill sets it on its tracking record). It is in the task editor's
category list, a pane on Focus, list 5 on Run, and a group in the AIOS map. New fixed categories go in `task-editor.js` (`CATS`) and Focus (`CAT`).

**Hibernate** = `Status` `Hibernating`: kept, but out of circulation. Only the Status changes, so the task keeps its category and wakes back into it.
Every page loads `Open` tasks only, so a hibernating task disappears everywhere by itself; a new page or job must not load `Hibernating`.
One task: editor › Snooze › ❄ Hibernate, or `H` on Run. A whole category: ❄ Hibernate all in its Focus list. Wake: Focus footer › ❄ HIBERNATING (Focus loads them alongside the open ones; `isHib`, `hibSet`, `openHib`).

**Call reminders** (two scheduled tasks, not page code): Sunday 5:38 PM "Call reminders — weekly plan" spreads every open Calls task over the week's free 9–4 slots
and writes AppNotes `calls:plan` (JSON `{week, made, items:[{id, at, name, sent}]}`); "Call reminders — send due texts" (Mon–Fri hourly at :23, needs the Mac `rmb-home-pro`)
texts Roni each due call with the number on its own line. Don't reuse or overwrite `calls:plan`.

## 4. Email page

- Categories: `H` Last hour, `D` Starred, `Z` Snoozed, `C` Reply, `B` Don't miss, `I` Invitations, `N` Not sorted yet, `E` Everything else, `A` Archive, `K` Kept, `X` Hidden 24h. Defined once, in `gmail-live.js` (`BUCKETS`).
- Scan takes its thread list and categories from Live (`GL.snapshot()`), so the two tabs always show the same counts. Don't give Scan its own classification.
- Calendar mail: invitations (new, updated, cancelled) go to `I`; accept / decline replies go to `A`, only when a calendar sent them (`calKind`, in the Live script).
- Draft reply button: writes an EmailNotes Note "Draft a reply[: what to say]". The Email run drafts it (`EMAIL_RULES.md` rule 20); the page never drafts or sends by itself.
- Kept and Hidden are stored in AppNotes, Keys `email:kept` and `email:hide` (JSON). Hidden lasts 24 h, or until a new message arrives in the thread.
- Archive (`A`) is flat: one line per email (`makeSlim`), no project groups, full width. Every category except Kept has Archive all in its header and under its list.
- Reply run (`runOpen`, the green button): the real mail one at a time, keyboard-first. Queue = drafts waiting for Approve, then Reply, Don't miss, Starred (`runQueue`); emails with a note Claude is still working on are left out. A reply typed there is a "Draft a reply: …" Note (rule 20), nothing more. The "real today / cleared" chip is per device (`gl.score`).
- Never send, trash or unsubscribe from the page. Archive only on Roni's press.

## 5. Prompt audit

After a Claude Code update or a model change, run `/doctor prompt-audit` in this repo (needs Claude Code 2.1.283+). `mac/prompt-audit.sh` does the update, model and audit in one line on any Mac but the M5, then ticks that Mac off in AppNotes (`prompt-audit:<mac>`). It reports first and edits only what Roni approves.
Then update the "Tune-up" group under Skills in `aios-data.js` (date, what was fixed, what is open).
