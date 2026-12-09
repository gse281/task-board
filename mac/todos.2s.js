#!/usr/bin/osascript -l JavaScript
// <xbar.title>Today</xbar.title>
// <xbar.desc>Today's tasks and calls take turns in the Mac menu bar; a call that is due flashes.</xbar.desc>
// <swiftbar.hideRunInTerminal>true</swiftbar.hideRunInTerminal>
// <swiftbar.hideDisablePlugin>true</swiftbar.hideDisablePlugin>
// <swiftbar.hideSwiftBar>true</swiftbar.hideSwiftBar>
//
// Runs every 2 s (the ".2s." in the file name): each run is one frame, so the rotation and the flashing come from the clock.
// Airtable is read every 5 minutes only (monthly API limits). Token: Keychain "tb-airtable", same as meetings.1m.js.
// Today / call rules mirror m/index.html (todayTasks, isCallTask, callWhen, CALL_RE). Change them there and here together.

const BASE = 'appdDTNBbVrp6hVOv', ITEMS = 'tblLpOdHqxoP3siYk';
const FIELDS = ['Task', 'Status', 'Section', 'Type', 'DoDate', 'ReminderAt', 'Phone', 'Project'];
const FETCH_EVERY = 5 * 60e3, ROTATE_EVERY = 6e3, TICK = 2e3;   // ms
const DUE_AHEAD = 5;    // a timed call starts flashing this many minutes before its time
const MAX = 18;   // kept short: a full menu bar hides items behind the notch
const FOCUS = 'https://gse281.github.io/task-board/';
const CALL_RE = /^\s*(?:📞|(?:call(?:\s*back)?|callback|cb|ring|phone|dial|tel|fu\s+call|follow[\s-]?up\s+call|c(?=\s+(?!of\b|o\b)[a-z]))\b)/i;

const pad = n => String(n).padStart(2, '0');
const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const flat = v => Array.isArray(v) ? v.join(', ') : (v == null ? '' : String(v));
const clip = (s, n) => s.length > n ? s.slice(0, n - 1).trim() + '…' : s;
const clean = s => String(s || '').replace(/\|/g, '／').replace(/[\r\n]+/g, ' ').trim();
const q = s => "'" + String(s).replace(/'/g, '%27') + "'";
const hm = d => { let h = d.getHours(), m = d.getMinutes(); const ap = h >= 12 ? 'p' : 'a'; h = h % 12 || 12; return h + (m ? ':' + pad(m) : '') + ap; };

function toTask(r) {
  const f = r.fields || {};
  return { id: r.id, name: flat(f.Task), status: flat(f.Status) || 'Open', section: flat(f.Section).toLowerCase(), type: flat(f.Type).toLowerCase(),
    doDate: flat(f.DoDate), remindAt: flat(f.ReminderAt), phone: flat(f.Phone), project: flat(f.Project) };
}
const isCall = t => t.section !== 'backlog' && (t.section === 'calls' || t.type === 'call' || CALL_RE.test(t.name));
function when(t) { if (t.remindAt) { const d = new Date(t.remindAt); if (!isNaN(d)) return { day: iso(d), at: d }; } return { day: t.doDate || '', at: null }; }

// Today's lists: calls (timed first, by time) and other tasks with a do date on or before today.
function today(tasks, now) {
  const td = iso(now), live = tasks.filter(t => t.status === 'Open' && t.section !== 'parked' && t.name);
  const calls = live.filter(isCall).map(t => Object.assign({ w: when(t) }, t)).filter(t => t.w.day && t.w.day <= td)
    .sort((a, b) => (a.w.at ? a.w.at - 0 : 9e15) - (b.w.at ? b.w.at - 0 : 9e15));
  const todo = live.filter(t => !isCall(t) && t.doDate && t.doDate <= td).sort((a, b) => a.doDate.localeCompare(b.doDate));
  const due = calls.filter(t => t.w.at && t.w.at - now <= DUE_AHEAD * 60e3);
  return { calls, todo, due };
}
const telOf = t => { const d = String(t.phone || '').replace(/[^\d+]/g, ''); return d.replace(/\D/g, '').length >= 10 ? 'tel:' + d : ''; };

// One frame. tick counts up every TICK seconds; flash = odd/even tick.
function frame(data, now, tick, note) {
  const L = today(data.tasks, now), on = tick % 2 === 0, out = [];
  const label = t => (isCall(t) ? '📞 ' : '') + clean(t.name);
  if (L.due.length) {           // a due call takes over the bar and flashes
    const t = L.due[Math.floor(now / ROTATE_EVERY) % L.due.length];
    out.push((on ? '🔴 ' : '⚪️ ') + clip(clean(t.name), MAX) + (on ? ' | color=#e03131,#ff6b6b' : ' | color=#868e96,#adb5bd') + ' size=13');
  } else {
    const ring = [...L.calls, ...L.todo];
    if (!ring.length) out.push('✓ | size=13');
    else { const i = Math.floor(now / ROTATE_EVERY) % ring.length, t = ring[i];
      out.push(clip(label(t), MAX) + ' | size=13' + (isCall(t) ? ' color=#1c7ed6,#74c0fc' : '')); }
  }
  out.push('---');
  // Each task opens a submenu: ✓ Done (writes Status Done to Airtable), ✎ Open (Focus with that task's editor open), 📞 Call
  const row = (t, extra) => { const h = telOf(t), sub = [
      '--✓ Done' + (SELF ? ' | bash=' + q(SELF) + ' param1=done param2=' + t.id + ' terminal=false refresh=true' : ' | color=#868e96'),
      '--✎ Open | href=' + q(FOCUS + '?task=' + t.id)];
    if (h) sub.push('--📞 Call ' + clean(t.phone) + ' | href=' + q(h));
    return [clean(t.name) + (extra ? '   ' + extra : '') + (t.project ? '  · ' + clip(clean(t.project), 20) : '') + ' | size=13'].concat(sub).join('\n'); };
  if (L.due.length) { out.push('DUE NOW | size=11 color=#e03131'); L.due.forEach(t => out.push(row(t, hm(t.w.at)))); }
  out.push('📞 CALLS TODAY · ' + L.calls.length + ' | size=11 color=#868e96');
  L.calls.filter(t => !L.due.includes(t)).forEach(t => out.push(row(t, t.w.at ? hm(t.w.at) : '')));
  if (!L.calls.length) out.push('None | color=#868e96');
  out.push('TODAY · ' + L.todo.length + ' | size=11 color=#868e96');
  L.todo.slice(0, 25).forEach(t => out.push(row(t, t.doDate < iso(now) ? '(late)' : '')));
  if (L.todo.length > 25) out.push('+' + (L.todo.length - 25) + ' more on Focus | href=' + q(FOCUS));
  if (!L.todo.length) out.push('None | color=#868e96');
  out.push('---');
  if (note) out.push('⚠︎ ' + note + ' | color=#e03131 size=12');
  out.push('Open Focus | href=' + q(FOCUS));
  out.push('Updated ' + hm(new Date(data.at)) + ' | size=11 color=#868e96');
  return out.join('\n');
}

// Each 2-second run only draws from the cache. When the cache is older than 5 min it starts
// "todos.2s.js fetch" in the background (a lock file stops a second one), so a slow Airtable read
// never makes a run go over its 2 seconds.
let SELF = '';   // this plugin's own path (SwiftBar sets it); ✓ Done runs it again with: done <record id>
function run(argv) {
  const app = Application.currentApplication(); app.includeStandardAdditions = true;
  const sh = c => app.doShellScript(c).replace(/\r/g, '\n');
  const home = sh('echo "$HOME"'), cache = home + '/Library/Caches/tb-todos.json', lock = cache + '.lock';
  const readCache = () => { try { const s = $.NSString.stringWithContentsOfFileEncodingError(cache, $.NSUTF8StringEncoding, null); return s.isNil() ? null : JSON.parse(s.js); } catch (e) { return null; } };
  const write = d => $(JSON.stringify(d)).writeToFileAtomicallyEncodingError(cache, true, $.NSUTF8StringEncoding, null);
  try { const p = $.NSProcessInfo.processInfo.environment.objectForKey('SWIFTBAR_PLUGIN_PATH'); SELF = p.isNil() ? '' : p.js; } catch (e) {}

  if (argv && argv[0] === 'done' && /^rec[A-Za-z0-9]{14}$/.test(argv[1] || '')) {   // same write as Focus › markDone
    const id = argv[1];
    const r = sh('/usr/bin/curl -s -m 20 -X PATCH -H "Authorization: Bearer $(security find-generic-password -s tb-airtable -w)" -H "Content-Type: application/json" ' +
      q('https://api.airtable.com/v0/' + BASE + '/' + ITEMS + '/' + id) + ' -d ' + q('{"fields":{"Status":"Done"}}'));
    if (/"error"/.test(r)) { app.displayNotification('Could not mark it done: ' + r.slice(0, 120), { withTitle: 'Today' }); return ''; }
    const d = readCache(); if (d) { d.tasks = (d.tasks || []).filter(t => t.id !== id); write(d); }   // gone from the menu right away
    return '';
  }

  if (argv && argv[0] === 'fetch') {
    let data = readCache(), note = '';
    try {
      const t2 = new Date(); t2.setDate(t2.getDate() + 1); const tm = iso(t2);
      const formula = encodeURIComponent("AND(OR({Status}='Open',{Status}=BLANK()),OR(AND({DoDate}!='',IS_BEFORE({DoDate},'" + tm + "')),AND({ReminderAt}!='',IS_BEFORE({ReminderAt},'" + tm + "'))))");
      const fieldQ = FIELDS.map(f => 'fields%5B%5D=' + encodeURIComponent(f)).join('&');
      let off = '', recs = [];
      for (let g = 0; g < 30; g++) {
        const url = 'https://api.airtable.com/v0/' + BASE + '/' + ITEMS + '?pageSize=100&filterByFormula=' + formula + '&' + fieldQ + (off ? '&offset=' + off : '');
        const d = JSON.parse(sh('/usr/bin/curl -s -m 20 -H "Authorization: Bearer $(security find-generic-password -s tb-airtable -w)" ' + q(url)));
        if (d.error) throw new Error(d.error.type || d.error);
        recs = recs.concat(d.records || []); off = d.offset; if (!off) break;
      }
      data = { at: Date.now(), tasks: recs.map(toTask) };
    } catch (e) {
      note = /AUTH|PERMISSION|NOT_FOUND/i.test(String(e.message)) ? 'Airtable token rejected' : 'Offline — last list kept';
      data = Object.assign(data || { tasks: [] }, { at: Date.now(), note });   // retry in 5 min, not every 2 s
    }
    write(data); try { sh('rm -f ' + q(lock)); } catch (e) {}
    return '';
  }

  const data = readCache();
  if (!data || Date.now() - data.at > FETCH_EVERY) {
    let tok = ''; try { tok = sh('security find-generic-password -s tb-airtable -w'); } catch (e) {}
    if (!tok) return '✓ Set up | color=#e03131\n---\nAdd your Airtable token to the Keychain (same as Meetings):\nsecurity add-generic-password -a "$USER" -s tb-airtable -w | font=Menlo size=11';
    const busy = sh('[ -f ' + q(lock) + ' ] && [ $(( $(date +%s) - $(stat -f %m ' + q(lock) + ') )) -lt 90 ] && echo y || echo n') === 'y';
    if (!busy) {
      const me = sh('echo "${SWIFTBAR_PLUGIN_PATH:-$HOME/SwiftBar/todos.2s.js}"');
      sh('touch ' + q(lock) + '; nohup /usr/bin/osascript -l JavaScript ' + q(me) + ' fetch >/dev/null 2>&1 &');
    }
  }
  if (!data) return '⏳ | size=13\n---\nLoading today\'s calls and tasks…';
  return frame(data, new Date(), Math.floor(Date.now() / TICK), data.note || '');
}

if (typeof module !== 'undefined') module.exports = { frame, today, toTask };
