#!/usr/bin/osascript -l JavaScript
// <xbar.title>Next meeting</xbar.title>
// <xbar.desc>Next meeting + Join in the Mac menu bar. Same list as the iPhone Meetings screen (Airtable Calendar table + the weekday 8:30 / 3:00 Dialpad calls).</xbar.desc>
// <swiftbar.hideRunInTerminal>true</swiftbar.hideRunInTerminal>
// <swiftbar.hideLastUpdated>false</swiftbar.hideLastUpdated>
// <swiftbar.hideDisablePlugin>true</swiftbar.hideDisablePlugin>
// <swiftbar.hideSwiftBar>true</swiftbar.hideSwiftBar>
//
// Refreshes every minute (the ".1m." in the file name).
// Airtable token: kept in the Mac Keychain under the name "tb-airtable" — never in this file.
// Rules mirror meet/index.html (meetingsFor, joinHref, mtgEnd). Change them there and here together.

const BASE = 'appdDTNBbVrp6hVOv';
const CAL_TABLE = 'tblTL2OeN8b1k2J8W';
const DEAD_TABLE = 'tblwBZkrsrzHUoaM9';
const DIAL_IN = '917-268-3365';
const CONF_TEL = 'tel:+19172683365', CONF_ROOM = 'https://meetings.dialpad.com/room/rbenjamini';
const CONF_CALLS = [[510, 540, '🌅 8:30 conference call', '8:30–9:00 AM'], [900, 930, '☀️ Afternoon call', '3:00–3:30 PM']];
const PAGE = 'https://gse281.github.io/task-board/meet/';
const MAX = 16;   // menu bar title length (kept short: a full menu bar hides items behind the notch)
let CACHE = () => '/tmp/tb-meetings.json';

/* ---------- small helpers ---------- */
const pad = n => String(n).padStart(2, '0');
const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const flat = v => Array.isArray(v) ? v.join(', ') : (v == null ? '' : String(v));
const normT = t => String(t || '').trim().toLowerCase();
const hhmm = m => { let h = Math.floor(m / 60), mm = m % 60; const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12; return h + (mm ? ':' + pad(mm) : '') + ' ' + ap; };
const clip = (s, n) => s.length > n ? s.slice(0, n - 1).trim() + '…' : s;
const clean = s => String(s || '').replace(/\|/g, '／').replace(/[\r\n]+/g, ' ').trim();   // "|" is SwiftBar's separator
const q = s => "'" + String(s).replace(/'/g, '%27') + "'";

function mtgEnd(e) {
  const m = String(e.when || '').split(/[–—-]/)[1];
  if (m) { const r = m.match(/(\d{1,2})(?::(\d\d))?\s*(AM|PM)?/i);
    if (r) { let h = +r[1] % 12, mm = +(r[2] || 0); const ap = (r[3] || '').toUpperCase(); if (ap === 'PM' || (!ap && h < 7)) h += 12; const v = h * 60 + mm; if (v > (e.sort || 0)) return v; } }
  return (e.sort || 0) + 30;
}
const isDp = x => /dialpad/i.test((x.link || '') + ' ' + (x.location || ''));
const isConf = e => !!(e && (e.conf || isDp(e)));
function joinHref(e) {
  if (isConf(e)) return CONF_ROOM;
  if (e.link && /^(https?:|tel:)/i.test(e.link)) return e.link;
  const m = (e.location || '').match(/https?:\/\/\S+/); if (m) return m[0];
  const digits = (e.location || '').replace(/[^\d]/g, ''); return digits.length >= 10 ? 'tel:' + digits : '';
}
function meetingsFor(calendar, dead, day) {
  const isDead = e => dead.some(d => normT(d.title) === normT(e.title) && (!d.from || e.date >= d.from));
  const list = calendar.filter(e => e.date === day && !isDead(e)).map(e => Object.assign({}, e, { start: +e.sort || 0, end: mtgEnd(e) }));
  const dw = new Date(day + 'T12:00:00').getDay();
  if (dw >= 1 && dw <= 5) CONF_CALLS.forEach(([s, en, t, when]) => {
    const hit = list.find(x => x.start < en && x.end > s) || list.find(x => isDp(x) && Math.abs(x.start - s) <= 90);
    if (hit) { if (!hit.link || isDp(hit) || /^tel:/i.test(hit.link)) { hit.link = CONF_ROOM; hit.dial = CONF_TEL; hit.conf = 1; } return; }
    list.push({ title: t, when, date: day, start: s, end: en, location: 'Dialpad · dial-in ' + DIAL_IN + ' (no PIN)', link: CONF_ROOM, dial: CONF_TEL, conf: 1 });
  });
  return list.sort((a, b) => a.start - b.start);
}

/* ---------- menu text ---------- */
// Auto-join: the meeting starting now (from 1 min before to 3 min after its start) with a web join link. tel: links are skipped.
const AUTO_BEFORE = 1, AUTO_AFTER = 3, AUTO_IDLE = 300;   // minutes, minutes, seconds of no keyboard/mouse = "not at the Mac"
function dueJoin(data, now) {
  const cur = now.getHours() * 60 + now.getMinutes();
  const e = meetingsFor(data.calendar, data.dead, iso(now)).find(x => x.start - AUTO_BEFORE <= cur && cur <= x.start + AUTO_AFTER);
  const h = e && joinHref(e);
  return h && /^https?:/i.test(h) ? { key: iso(now) + ' ' + e.start + ' ' + clean(e.title), title: clean(e.title), href: h } : null;
}

function render(data, now, stale) {
  const today = iso(now), t2 = new Date(now); t2.setDate(t2.getDate() + 1); const tomorrow = iso(t2);
  const cur = now.getHours() * 60 + now.getMinutes();
  const T = meetingsFor(data.calendar, data.dead, today), M = meetingsFor(data.calendar, data.dead, tomorrow);
  const live = T.find(e => e.start - 5 <= cur && cur < e.end);
  const next = T.find(e => e.start > cur && e !== live);
  const hero = live || next;
  const out = [];

  if (!hero) out.push('▣ ' + (M.length ? 'Tmrw ' + hhmm(M[0].start).replace(/ (A|P)M/, (x, y) => y.toLowerCase()) : 'Done') + ' | size=13');
  else {
    const mins = hero.start - cur;
    const lead = live ? (cur < hero.start ? '● in ' + mins + 'm ' : '● ') : (mins <= 60 ? mins + 'm ' : hhmm(hero.start).replace(/ (A|P)M/, (x, y) => y.toLowerCase()) + ' ');
    out.push(lead + clip(clean(hero.title), MAX) + ' | size=13' + (live ? ' color=#e8590c,#ff922b' : ''));
  }
  out.push('---');

  if (hero) {
    const h = joinHref(hero);
    out.push(clean(hero.title) + ' | size=14');
    out.push(clean(hero.when || hhmm(hero.start)) + (hero.location && !isConf(hero) ? '  ·  ' + clip(clean(hero.location), 40) : '') + ' | size=12 color=#868e96');
    if (h) out.push('▶ Join | href=' + q(h) + ' size=14');
    if (h) {   // for latecomers: copy the link, or open Messages with it filled in (never sends)
      const msg = clean(hero.title).replace(/^[^\w]+/u, '') + ' is on, ' + (h.startsWith('tel:') ? 'call in: ' + h.slice(4) : 'join here: ' + h) + (isConf(hero) ? ' (or dial ' + DIAL_IN + ', no PIN)' : '');
      out.push('💬 Text the link | href=' + q('sms:&body=' + encodeURIComponent(msg)) + ' size=13');
      if (SELF) out.push('⧉ Copy the link | bash=' + q(SELF) + ' param1=copy param2=' + q(h) + ' terminal=false size=13');
    }
    if (isConf(hero)) out.push('📞 Dial-in ' + DIAL_IN + ' | href=' + q(hero.dial || CONF_TEL));
    out.push('---');
  }

  const row = (e, past) => {
    const h = joinHref(e), label = clean((e.when || hhmm(e.start)).replace(/\s+/g, ' ')) + '   ' + clean(e.title);
    return label + ' |' + (h ? ' href=' + q(h) : '') + (past ? ' color=#adb5bd' : '') + ' size=13';
  };
  out.push('TODAY | size=11 color=#868e96');
  if (T.length) T.forEach(e => out.push(row(e, e.end <= cur))); else out.push('No meetings | color=#868e96');
  if (M.length) { out.push('TOMORROW | size=11 color=#868e96'); M.forEach(e => out.push(row(e, false))); }
  out.push('---');
  if (stale) out.push('⚠︎ ' + stale + ' | color=#e03131 size=12');
  out.push((AUTO_ON ? '✓ Auto-join meetings (when you\'re at the Mac)' : 'Auto-join meetings: off') + (SELF ? ' | bash=' + q(SELF) + ' param1=autojoin terminal=false refresh=true' : ''));
  out.push('Open Meetings page | href=' + q(PAGE));
  out.push('Refresh now | bash=/bin/rm param1=-f param2=' + q(CACHE()) + ' terminal=false refresh=true');
  return out.join('\n');
}

/* ---------- Mac side (osascript); skipped when the logic is tested under node ---------- */
let SELF = '', AUTO_ON = true;   // this plugin's own path (SwiftBar sets it); "⧉ Copy the link" runs it again with: copy <link>
function run(argv) {
  const app = Application.currentApplication(); app.includeStandardAdditions = true;
  if (argv && argv[0] === 'copy') { app.setTheClipboardTo(String(argv[1] || '')); return ''; }
  const offFile = sh('echo "$HOME"') + '/Library/Caches/tb-autojoin-off', doneFile = offFile.replace('-off', '-done');
  if (argv && argv[0] === 'autojoin') { sh('[ -f ' + q(offFile) + ' ] && rm -f ' + q(offFile) + ' || touch ' + q(offFile)); return ''; }
  AUTO_ON = sh('[ -f ' + q(offFile) + ' ] && echo n || echo y') === 'y';
  // Opens the join link once per meeting, only if the Mac was used in the last 5 min and the screen isn't locked
  const autoJoin = data => { if (!AUTO_ON || !data) return; try {
    const j = dueJoin(data, new Date()); if (!j) return;
    if (sh('cat ' + q(doneFile) + ' 2>/dev/null || true').split('\n').includes(j.key)) return;
    const idle = +sh("ioreg -c IOHIDSystem | awk '/HIDIdleTime/ {print int($NF/1000000000); exit}'") || 0;
    const locked = /CGSSessionScreenIsLocked"?\s*=\s*Yes/.test(sh('ioreg -n Root -d1 | grep CGSSessionScreenIsLocked || true'));
    if (idle > AUTO_IDLE || locked) return;
    sh('echo ' + q(j.key) + ' >> ' + q(doneFile) + '; /usr/bin/open ' + q(j.href));
    app.displayNotification('Joining ' + j.title, { withTitle: 'Meetings' });
  } catch (e) {} };
  try { const p = $.NSProcessInfo.processInfo.environment.objectForKey('SWIFTBAR_PLUGIN_PATH'); SELF = p.isNil() ? '' : p.js; } catch (e) {}
  const sh = c => app.doShellScript(c).replace(/\r/g, '\n');
  const cache = sh('echo "$HOME"') + '/Library/Caches/tb-meetings.json';
  CACHE = () => cache;
  const readCache = () => { try { const s = $.NSString.stringWithContentsOfFileEncodingError(cache, $.NSUTF8StringEncoding, null); return s.isNil() ? null : JSON.parse(s.js); } catch (e) { return null; } };
  const now = new Date(), today = iso(now), t2 = new Date(now); t2.setDate(t2.getDate() + 1);
  let token = '';
  try { token = sh('security find-generic-password -s tb-airtable -w'); } catch (e) {}
  if (!token) return '▣ Set up | color=#e03131\n---\nAdd your Airtable token to the Keychain:\nIn Terminal run: security add-generic-password -a "$USER" -s tb-airtable -w | font=Menlo size=11\nThen paste the token (Tasks app ⚙︎ has it).\nRefresh | refresh=true';
  const get = path => JSON.parse(sh('/usr/bin/curl -s -m 15 -H "Authorization: Bearer $(security find-generic-password -s tb-airtable -w)" ' + q('https://api.airtable.com/v0/' + BASE + '/' + path)));
  let data = null, stale = '';
  const cached = readCache();   // Airtable is read every 5 min at most (monthly API limits); the menu still redraws every minute
  if (cached && Date.now() - cached.at < 5 * 60e3) { autoJoin(cached); return render(cached, now, ''); }
  try {
    const f = encodeURIComponent('OR({Date}="' + today + '",{Date}="' + iso(t2) + '")');
    const c = get(CAL_TABLE + '?pageSize=100&filterByFormula=' + f);
    if (c.error) throw new Error(c.error.type || c.error);
    let dead = [];
    try { dead = (get(DEAD_TABLE + '?pageSize=100').records || []).map(x => ({ title: flat(x.fields.Title), from: flat(x.fields.From) })); } catch (e) {}
    data = { at: Date.now(), dead, calendar: (c.records || []).map(r => ({ title: flat(r.fields.Title), when: flat(r.fields.When), date: flat(r.fields.Date), sort: +flat(r.fields.Sort) || 0, location: flat(r.fields.Location), link: flat(r.fields.Link) })) };
    $(JSON.stringify(data)).writeToFileAtomicallyEncodingError(cache, true, $.NSUTF8StringEncoding, null);
  } catch (e) {
    data = readCache();
    stale = /AUTH|INVALID_PERMISSIONS|NOT_FOUND/i.test(String(e.message)) ? 'Airtable token rejected — re-add it in the Keychain' : 'Offline — showing ' + (data ? 'the list from ' + new Date(data.at).toLocaleTimeString() : 'nothing');
    if (!data) return '▣ Offline\n---\n' + stale + '\nRefresh | refresh=true';
  }
  autoJoin(data);
  return render(data, now, stale);
}

if (typeof module !== 'undefined') module.exports = { render, meetingsFor, joinHref, mtgEnd, dueJoin };
