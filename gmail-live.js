/* gmail-live.js — live Gmail inbox panel v5
   Categories sit in a rail on the left; the page opens with only Reply and Don't miss unfolded.
   Hide = out of sight for 24 h. Keep = moves the email to its own Kept category.
   Requires Google Identity Services:
     <script src="https://accounts.google.com/gsi/client" async defer></script>
   Public API:  window.GL = { mount(host, cfg), snapshot(), onChange(fn), CATS, ic(name) }
*/
(function () {
'use strict';

var SCOPE   = 'https://www.googleapis.com/auth/gmail.modify';
var BASE    = 'https://www.googleapis.com/gmail/v1/users/me/';
var TOK_KEY = 'gl.v4.tok';

// ── Auth state ─────────────────────────────────────────────────────────────────
var _cfg       = null;
var _gisClient = null;
var _token     = null;
var _exp       = 0;
var _pendingCB = null;
var _authed    = false;

(function restoreToken() {
  try {
    var s = localStorage.getItem(TOK_KEY);
    if (s) { var p = JSON.parse(s); if (p.exp > Date.now() + 60000) { _token = p.tok; _exp = p.exp; _authed = true; } }
  } catch(e) {}
})();

// ── Panel state ────────────────────────────────────────────────────────────────
var _threads  = [];
var _nextPage = null;
var _total    = null;
var _mon      = null;    // this month's archive label: { id, name, count } (labels named "___Nov 2026")
var _monTried = false;
var _mv       = null;    // month view on: { id, name, stash } — stash = the inbox state to come back to
var _loading  = false;
var _error    = null;
var _expanded = {};
var _bodies   = {};
// Page opens with every category closed except Reply, fully unfolded. Only one category is open at a time.
var OPEN0     = { C: 1 };
function pj0() { return { C: true }; }
function isOpen(L) { var v = _expanded['bk-' + L]; return v !== undefined ? v : !!OPEN0[L]; }
var _pjAll    = pj0();   // bucket → true when its project subgroups are unfolded (default: folded, headers only)
var _notes    = {};   // threadId → { rid, note } (Airtable EmailNotes)
var _editing  = null, _draft = '';
var _snoozing = null;   // thread id whose snooze choices are showing
// Starred order: 'shuffle' (new random order each page open) or 'sender'.
var _dsort = 'shuffle'; try { _dsort = localStorage.getItem('gl.dsort') || 'shuffle'; } catch (e) {}
var _rk = {}; function rk(id) { return _rk[id] !== undefined ? _rk[id] : (_rk[id] = Math.random()); }
var HOUR = 3600e3;
var _host     = null;
var _listEl   = null;
var _railEl   = null;   // left rail: one line per category
var _subs     = [];     // GL.onChange listeners (the Scan tab matches itself to this inbox)

// ── Auth ───────────────────────────────────────────────────────────────────────

function saveToken() {
  try { localStorage.setItem(TOK_KEY, JSON.stringify({ tok: _token, exp: _exp })); } catch(e) {}
}
function clearToken() { try { localStorage.removeItem(TOK_KEY); } catch(e) {} }

function ensureGISClient() {
  if (_gisClient) return;
  _gisClient = google.accounts.oauth2.initTokenClient({
    client_id: _cfg.gmailClientId,
    scope: SCOPE,
    callback: function (r) {
      if (r && r.access_token) {
        _token = r.access_token;
        _exp   = Date.now() + (Number(r.expires_in || 3540) - 60) * 1000;
        _authed = true; saveToken();
      }
      if (_pendingCB) { var f = _pendingCB; _pendingCB = null; f(_token || null); }
    },
    error_callback: function () {
      if (_pendingCB) { var f = _pendingCB; _pendingCB = null; f(null); }
    }
  });
}

// ── Backend mode: a Google Apps Script web app (cfg.gmailBackend) hands out access
//    tokens, so the page never signs in. Key lives only in this browser (BK_KEY).

var BK_KEY = 'gl.v5.bkey';

function backendUrl() {
  var u = (_cfg && _cfg.gmailBackend || '').trim();
  return /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(u) ? u : '';
}
function backendKey() { try { return localStorage.getItem(BK_KEY) || ''; } catch(e) { return ''; } }
function newKey() {
  var b = new Uint8Array(24); crypto.getRandomValues(b);
  var k = Array.from(b, function(x){ return x.toString(16).padStart(2, '0'); }).join('');
  try { localStorage.setItem(BK_KEY, k); } catch(e) {}
  return k;
}

function saveBackend(url, key) {
  _cfg.gmailBackend = url;
  try {
    var c = JSON.parse(localStorage.getItem('tb.cfg')||'{}'); c.gmailBackend = url; delete c.gmailWorker;
    localStorage.setItem('tb.cfg', JSON.stringify(c));
    if (key) localStorage.setItem(BK_KEY, key);
  } catch(e) {}
}

// Other devices: open email.html#gb=<url>|<key> once.
var _linkBackend = '', _linkApiKey = '';
function applySetupLink(h) {
  // New links: #gb=<url>&k=<key>…  (old links used "|", which iMessage cuts off)
  var m = String(h || '').match(/gb=([^|&]+)(?:\||%7C|&k=)([0-9a-f]{48})/i);
  if (!m) return false;
  try {
    _linkBackend = decodeURIComponent(m[1]);
    var c = JSON.parse(localStorage.getItem('tb.cfg')||'{}'); c.gmailBackend = _linkBackend;
    var cid = h.match(/[&#]cid=([^&]+)/);
    if (cid) c.gmailClientId = decodeURIComponent(cid[1]);
    var at = h.match(/[&#]at=([^&]+)/);
    if (at && !c.apiKey) { c.apiKey = decodeURIComponent(at[1]); _linkApiKey = c.apiKey; }
    localStorage.setItem('tb.cfg', JSON.stringify(c)); localStorage.setItem(BK_KEY, m[2]);
  } catch(e) { return false; }
  return true;
}
// On phones the link stays in the address, so "Add to Home Screen" saves it with the icon
// (home-screen apps have their own storage and would otherwise start unconnected).
if (applySetupLink(location.hash) && !/iPhone|iPod|Android/.test(navigator.userAgent))
  history.replaceState(null, '', location.pathname + location.search);

function takeAccess(d) {
  _token = d.access_token;
  _exp   = Date.now() + (Number(d.expires_in || 900) - 60) * 1000;
  _authed = true; saveToken();
  return _token;
}

// text/plain body keeps it a "simple" CORS request (Apps Script can't answer preflights).
async function backendToken() {
  if (!backendUrl() || !backendKey()) return null;
  try {
    var r = await fetch(backendUrl(), { method: 'POST', body: JSON.stringify({ k: backendKey() }) });
    var d = await r.json();
    if (d.access_token) return takeAccess(d);
    _error = d.error === 'denied' ? 'Key mismatch: the live script has a different key (this browser\'s starts ' + backendKey().slice(0,6) + '). In Apps Script: check KEY matches, ⌘S, then Deploy → New deployment (not Manage) and paste the NEW /exec URL here.' : (d.error || 'Backend error');
  } catch (e) { _error = 'Backend unreachable'; }
  return null;
}

function signIn() {
  return new Promise(function (resolve) {
    ensureGISClient(); _pendingCB = resolve;
    _gisClient.requestAccessToken({ prompt: 'select_account' });
  });
}

function silentRefresh() {
  if (_token && Date.now() < _exp) return Promise.resolve(_token);
  if (backendUrl()) return backendToken();
  if (!_gisClient) return Promise.resolve(null);
  return new Promise(function (resolve) {
    _pendingCB = resolve;
    _gisClient.requestAccessToken({ prompt: 'none' });
  });
}

async function getToken() {
  if (_token && Date.now() < _exp) return _token;
  if (!_authed && !backendUrl()) return null;
  return silentRefresh();
}

// ── Gmail API ──────────────────────────────────────────────────────────────────

async function gfetch(path, opts) {
  opts = opts || {};
  var tok = await getToken();
  if (!tok) throw Object.assign(new Error('auth'), { code: 'auth' });
  var r = await fetch(BASE + path, Object.assign({}, opts, {
    headers: Object.assign({ Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, opts.headers || {})
  }));
  if (r.status === 401) {
    _token = null; clearToken();
    // Backend mode: an expired access token just means fetch a fresh one once.
    if (backendUrl() && !opts._retried) return gfetch(path, Object.assign({}, opts, { _retried: true }));
    throw Object.assign(new Error('auth'), { code: 'auth' });
  }
  // Rate limit (403/429): back off and retry, up to 4 times.
  if ((r.status === 403 || r.status === 429) && (opts._tries || 0) < 2) {
    var n = (opts._tries || 0) + 1;
    await new Promise(function(res){ setTimeout(res, 800 * Math.pow(2, n - 1) + Math.random() * 400); });
    return gfetch(path, Object.assign({}, opts, { _tries: n }));
  }
  if (r.status === 403 || r.status === 429) throw Object.assign(new Error('busy'), { code: 'busy' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

// Run fn over items, at most `limit` at a time (Gmail rate-limits bursts).
async function pool(items, limit, fn) {
  var out = new Array(items.length), i = 0;
  async function worker() { while (i < items.length) { var k = i++; out[k] = await fn(items[k]); } }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

async function apiListThreads(pageToken) {
  var qs = 'threads?maxResults=100&labelIds=' + (_mv ? _mv.id : 'INBOX');
  if (pageToken) qs += '&pageToken=' + encodeURIComponent(pageToken);
  return gfetch(qs);
}

async function apiGetThread(id) {
  // Sender + Content-Class tell a calendar invite / reply from ordinary mail (Google Calendar, Outlook).
  return gfetch('threads/' + id + '?format=METADATA&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=Auto-Submitted&metadataHeaders=Sender&metadataHeaders=Content-Class');
}

// Plain text of the newest message (for the ▸ more preview).
async function apiBody(id) {
  var t = await gfetch('threads/' + id + '?format=FULL');
  var m = (t.messages || [])[t.messages.length - 1] || {};
  function dec(d) { try { return decodeURIComponent(escape(atob(d.replace(/-/g, '+').replace(/_/g, '/')))); } catch (e) { return ''; } }
  function find(p, type) {
    if (!p) return '';
    if (p.mimeType === type && p.body && p.body.data) return dec(p.body.data);
    for (var i = 0; p.parts && i < p.parts.length; i++) { var x = find(p.parts[i], type); if (x) return x; }
    return '';
  }
  var txt = find(m.payload, 'text/plain');
  if (!txt) {
    var h = find(m.payload, 'text/html');
    var el = document.createElement('div'); el.innerHTML = h.replace(/<(style|script)[\s\S]*?<\/\1>/gi, '');
    txt = el.textContent || '';
  }
  return txt.replace(/\r/g, '').replace(/^>.*$/gm, '').replace(/[ \t\u00a0\u200c]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

async function apiModify(id, body) {
  return gfetch('threads/' + id + '/modify', { method: 'POST', body: JSON.stringify(body) });
}

// ── Parsing ────────────────────────────────────────────────────────────────────

function hdr(msg, name) {
  var hs = (msg.payload && msg.payload.headers) || [];
  var n = name.toLowerCase();
  for (var i = 0; i < hs.length; i++) if (hs[i].name.toLowerCase() === n) return hs[i].value;
  return '';
}

function parseSender(from) {
  var nm = from.match(/^"?([^"<]+?)"?\s*<[^>]+>/);
  var name = nm ? nm[1].trim().replace(/^["'\s]+|["'\s]+$/g, '') : from.replace(/<[^>]+>/, '').trim() || from;
  var em = (from.match(/<([^>]+)>/) || [])[1] || from;
  return { name: name || em, email: em };
}

// Key facts (amounts, dates, due/failed/fraud…) highlighted in summaries.
function hlText(t) {
  var s = String(t || '').replace(/[&<>"]/g, function(c){ return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
  s = s.replace(/^★([^·]*)/, '<mark class="hl star">★$1</mark>');
  return s.replace(/(\$[\d,]+(?:\.\d+)?[KkMm]?|\b(?:due|overdue|expires?|expired|deadline|matures?|past due|declined|failed|fraud|urgent|final notice|danger|by (?:today|tomorrow|Mon|Tue|Wed|Thu|Fri|Sun)\w*)\b|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}\b|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b)/gi,'<mark class="hl">$1</mark>');
}

function htmlDecode(s) {
  return (s||'').replace(/&#39;/g,"'").replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&lt;/g,'<').replace(/&gt;/g,'>');
}

var CACHE_KEY = 'gl.cache4';   // v4: + cal (calendar invite / reply)
try { localStorage.removeItem('gl.cache'); localStorage.removeItem('gl.cache2'); localStorage.removeItem('gl.cache3'); } catch (e) {}
var _cache = {}; try { _cache = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}'); } catch (e) {}
function fromCache(d) { var t = Object.assign({}, d); t.date = new Date(d.date); return t; }
function saveCache() {
  var ks = Object.keys(_cache);
  if (ks.length > 1500) ks.slice(0, ks.length - 1500).forEach(function(k){ delete _cache[k]; });
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(_cache)); } catch (e) { _cache = {}; try { localStorage.removeItem(CACHE_KEY); } catch (x) {} }
}

function parseThread(t) {
  var msgs = t.messages || [];
  var first = msgs[0] || {}, last = msgs[msgs.length - 1] || first;   // date + snippet: newest message
  // Sender: newest message not sent by you, so rules never land on your own address.
  var sent = function(m){ return (m.labelIds || []).indexOf('SENT') >= 0; };
  var other = msgs.slice().reverse().filter(function(m){ return !sent(m); })[0] || first;
  var s = parseSender(hdr(other, 'From'));
  var dateStr = hdr(last, 'Date');
  return {
    id:          t.id,
    subject:     hdr(first, 'Subject') || '(no subject)',
    snippet:     htmlDecode(last.snippet || ''),
    senderName:  s.name,
    senderEmail: s.email,
    senderMsg:   other.id,
    youLast:     msgs.length > 1 && sent(last),
    date:        last.internalDate ? new Date(+last.internalDate) : dateStr ? new Date(dateStr) : new Date(),
    labels:      msgs.reduce(function(a, m){ return a.concat(m.labelIds || []); }, []),
    starred:     msgs.some(function(m){ return (m.labelIds || []).indexOf('STARRED') >= 0; }),
    unread:      msgs.some(function(m){ return (m.labelIds || []).indexOf('UNREAD') >= 0; }),
    msgCount:    msgs.length,
    autoReply:   msgs.some(function(m){ return /auto-replied/i.test(hdr(m, 'Auto-Submitted')); }),
    // sent by a calendar: Google Calendar (Sender header) or an Outlook / Exchange meeting message
    cal:         /calendar-notification@google\.com/i.test(hdr(other, 'Sender') + ' ' + hdr(other, 'From')) || /calendarmessage/i.test(hdr(other, 'Content-Class'))
  };
}

function fmtDate(d) {
  var now = new Date(), diff = now - d;
  if (diff < 86400000 && d.getDate() === now.getDate())
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (diff < 7 * 86400000) return d.toLocaleDateString([], { weekday: 'short' });
  if (d.getFullYear() === now.getFullYear()) return (d.getMonth()+1) + '/' + d.getDate();
  return (d.getMonth()+1) + '/' + d.getDate() + '/' + (d.getFullYear()%100);
}

// ── Data loading ───────────────────────────────────────────────────────────────

// First open: show the list only once everything that can move an email has arrived (first page of
// mail, Scan, notes/snoozes, Always-archive rules). Drawing earlier reshuffles it under your first tap.
var _ready = false, _wait = { page: 1, scan: 1, notes: 1, rules: 1, flags: 1 };
function arrived(k) {
  delete _wait[k];
  if (!_ready && (k === 'all' || !Object.keys(_wait).length)) { _ready = true; redraw(); }
}

// Month bubble: find this month's label ("___Nov 2026") and its thread count.
async function loadMonth() {
  try {
    var d = new Date(), name = '___' + d.toLocaleString('en-US', { month: 'short' }) + ' ' + d.getFullYear();
    var l = ((await gfetch('labels')).labels || []).filter(function(x){ return x.name === name; })[0];
    if (!l) return;
    var info = await gfetch('labels/' + l.id);
    _mon = { id: l.id, name: name.replace(/^_+/, ''), count: info.threadsTotal || 0 };
    redraw();
  } catch (e) {}
}
// Bubble click: review the month's mail by category, like the inbox (read-only: no Archive buttons). Click again = back to the inbox.
function toggleMonth() {
  if (!_mon || (_loading && !_mv)) return;
  if (_mv) { _threads = _mv.stash.threads; _nextPage = _mv.stash.nextPage; _total = _mv.stash.total; _mv = null; }
  else { _mv = { id: _mon.id, name: _mon.name, stash: { threads: _threads, nextPage: _nextPage, total: _total } }; _threads = []; _nextPage = null; _total = _mon.count; }
  _expanded = {}; _pjAll = pj0(); _ready = true;
  redraw();
  if (_mv) loadPage(false);
}

async function loadPage(reset) {
  if (_loading) return;
  var mv0 = _mv;   // left the month view (or entered it) mid-load → drop what this run was fetching
  _loading = true; _error = null;
  if (reset) { _threads = []; _nextPage = null; _total = null; loadRules().then(function(){ rebuildList(_listEl); }).catch(function(){}).then(function(){ arrived('rules'); }); }
  redraw();
  try {
    var startTok = _nextPage;
    var list = await apiListThreads(_nextPage);
    if (_mv !== mv0) { _loading = false; return; }
    _nextPage = list.nextPageToken || null;
    if (reset || _total == null) {
      try { _total = (await gfetch('labels/INBOX')).threadsTotal; } catch(e) { _total = list.resultSizeEstimate || 0; }
    }
    // Threads unchanged since last visit (same historyId) come from the cache — no Gmail call.
    // The rest are fetched 20 at a time and drawn after each chunk.
    var ids = list.threads || [], need = [], have = {};
    _threads.forEach(function(t){ have[t.id] = 1; });
    ids.forEach(function(x){
      var c = _cache[x.id];
      if (c && x.historyId && c.h === x.historyId) { if (!have[x.id]) { _threads.push(fromCache(c.d)); have[x.id] = 1; } }
      else need.push(x);
    });
    redraw();
    for (var c = 0; c < need.length; c += 20) {
      var fetched = await pool(need.slice(c, c + 20), 4, function(t){ return apiGetThread(t.id).catch(function(e){ if (e.code === 'auth' || e.code === 'busy') throw e; return null; }); });
      if (_mv !== mv0) { _loading = false; return; }
      fetched.forEach(function(raw, k){
        if (!raw) return; var t = parseThread(raw), id = need[c + k].id;
        _cache[id] = { h: need[c + k].historyId, d: t };
        if (!have[t.id]) { _threads.push(t); have[t.id] = 1; }
      });
      saveCache(); redraw();
    }
  } catch(e) {
    _error = (e.code === 'auth') ? 'auth' : e.code === 'busy' ? 'busy' : (e.message || 'Error');
    if (_error === 'busy') _nextPage = typeof startTok === 'undefined' ? _nextPage : startTok;  // redo this page (cached threads are free)
  }
  _loading = false;
  redraw();
  arrived('page');
  // Keep loading until the whole inbox is in. Gmail "busy" (per-minute quota) → wait 60s, continue.
  if (_error === 'busy' || (_nextPage && !_error)) {
    setTimeout(function(){ loadPage(false); }, _error === 'busy' ? 60000 : 300);
  }
}

// ── CSS — matches scan (emailrun.js) palette exactly ──────────────────────────

var _cssAdded = false;
function addCss() {
  if (_cssAdded) return; _cssAdded = true;
  var s = document.createElement('style');
  s.textContent = `
.glv{max-width:1800px;margin:0 auto;box-sizing:border-box;padding:0 14px 30px;font:16px/1.45 -apple-system,system-ui,sans-serif;color:#e7f3f6;background:#070d11;min-height:100%}
/* sticky bar */
.glv-bar{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:9px 0;background:linear-gradient(#070d11 85%,rgba(7,13,17,0))}
.glv-chips{display:flex;gap:5px;flex-wrap:wrap}
.glv-chip{text-decoration:none;color:#e7f3f6;border:1px solid rgba(57,199,223,.3);border-radius:999px;padding:3px 11px;font:600 13px ui-monospace,Menlo,monospace;cursor:default}
.glv-chip b{color:#39c7df}
.glv-st{flex:1;min-width:140px;color:#8aa6af;font-size:14px}
.glv-run{color:#39c7df;font-weight:700}
/* buttons */
.glv-btn{height:28px;border-radius:8px;border:1px solid rgba(57,199,223,.3);background:rgba(57,199,223,.07);color:#e7f3f6;font:700 12.5px ui-monospace,Menlo,monospace;cursor:pointer;padding:0 12px;white-space:nowrap}
.glv-btn:hover{background:rgba(57,199,223,.15)}
.glv-btn:disabled{opacity:.45;cursor:default}
.glv-btn.ok{background:#30D158;border-color:#30D158;color:#07141a}
/* section header */
.gi{width:1.1em;height:1.1em;vertical-align:-.18em;flex-shrink:0}
.glv-btn .gi,.glv-ck .gi,.glv-gm .gi,.glv-note .gi,.glv-note-res .gi{margin-right:5px}.glv-fold .gi{margin:0}
.glv-chip .gi{width:13px;height:13px;vertical-align:-2px}
.glv-sl .gi{width:14px;height:14px}
.glv-sl{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:6px;font:800 12px ui-monospace,Menlo,monospace;background:rgba(57,199,223,.15);color:#39c7df;flex-shrink:0}
.glv-sc{color:#07141a;background:#39c7df;border-radius:999px;padding:0 7px;font-size:11px;font-weight:800;font-style:normal;flex-shrink:0}
.glv-xi{color:#64838d;font-size:11px;flex-shrink:0}
.glv-arch{height:22px;border-radius:6px;border:1px solid rgba(57,199,223,.3);background:transparent;color:#8aa6af;font:700 10px ui-monospace,Menlo,monospace;cursor:pointer;padding:0 8px;flex-shrink:0;opacity:.8}
.glv-arch:hover{background:rgba(57,199,223,.15);color:#39c7df;opacity:1}
/* rows list */
.glv-list{display:flex;flex-direction:column;gap:3px;margin-bottom:6px}
/* individual row */
.glv-row{break-inside:avoid;border:1px solid rgba(57,199,223,.12);border-radius:9px;padding:6px 9px;cursor:pointer;background:rgba(14,24,30,.5)}
.glv-row:hover{background:rgba(20,36,42,.8);border-color:rgba(57,199,223,.22)}
.glv-row.unr{border-color:rgba(57,199,223,.2)}
.glv-rh{display:flex;align-items:baseline;gap:6px;min-width:0}
.glv-rf{flex:1;min-width:0;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:15.5px}
.glv-rw{flex:none;color:#64838d;font-size:13px}
.glv-rs{margin-top:2px;color:#bfe3ec;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.glv-row.unr .glv-rs{font-weight:600;color:#daeeff}
.glv-rsnip{margin-top:2px;color:#7f9ea8;font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* star */
.glv-star{flex:none;background:none;border:0;cursor:pointer;color:#3a5a6a;font-size:18px;line-height:1;padding:0 2px;user-select:none}
.glv-star.on{color:#f5c518}
.glv-star:hover{color:#f5c518}
/* row actions */
.glv-ck{height:20px;padding:0 7px;font-size:11px;flex:none;height:22px;border-radius:6px;border:1px solid rgba(57,199,223,.2);background:transparent;color:#8aa6af;font:700 11.5px ui-monospace,Menlo,monospace;cursor:pointer;opacity:0}
.glv-row:hover .glv-ck{opacity:1}
.glv-ck:hover{background:rgba(57,199,223,.12);color:#39c7df;opacity:1}
.glv-mc{flex:none;color:#64838d;font-size:10px;background:rgba(20,36,42,.9);border-radius:6px;padding:0 5px}
/* spinner / empty */
.glv-spin{padding:24px;text-align:center;color:#8aa6af;font-size:12.5px}
.glv-empty{padding:24px;text-align:center;color:#8aa6af;font-size:13px}
/* setup / connect */
.glv-setup{padding:22px;max-width:500px}
.glv-setup h3{margin:0 0 12px;font-size:15px;color:#c8e6f0;font-weight:600}
.glv-setup p{font-size:12px;color:#8aa6af;margin:0 0 10px;line-height:1.6}
.glv-setup code{color:#8aa6af;background:#06141a;padding:1px 5px;border-radius:3px;font-size:11px}
.glv-setup a{color:#39c7df}
.glv-setup input,.glv-connect input{width:100%;background:#06141a;border:1px solid rgba(57,199,223,.3);color:#e7f3f6;padding:7px 10px;border-radius:8px;font-size:12px;font-family:inherit;margin-bottom:4px}
.glv-setup input:focus,.glv-connect input:focus{outline:none;border-color:#39c7df}
.glv-connect{padding:40px 20px;text-align:center}
.glv-be{margin:22px auto 0;max-width:560px;text-align:left;font-size:12px;color:#8aa6af;border-top:1px solid #1a2a32;padding-top:16px}
.glv-be b{color:#c8e6f0}.glv-be a{color:#39c7df}.glv-be ol{padding-left:18px;margin:8px 0 12px}.glv-be li{margin:5px 0}
.glv-be .glv-btn{height:22px;padding:0 8px;font-size:11px}.glv-be #glv-bk-save{height:30px;margin-top:6px}
#glv-bk-msg,#glv-pl-msg{margin-top:8px;color:#e5a53a}
#glv-pl{width:100%;box-sizing:border-box;background:#06141a;border:1px solid rgba(57,199,223,.3);color:#e7f3f6;padding:10px;border-radius:8px;font-size:16px;margin:6px 0}
.glv-connect p{font-size:12px;color:#8aa6af;margin:10px 0 0}
.glv-cols{display:flex;gap:16px;align-items:flex-start}.glv-col{flex:1;min-width:0;max-width:calc(50% - 8px)}
.glv-bk{break-inside:avoid-column;margin-bottom:12px}
.glv-bh{display:flex;align-items:center;gap:7px;padding:4px 2px 6px;cursor:pointer;user-select:none;break-after:avoid}
.glv-bh h2{margin:0;font-size:16px;font-weight:800;flex:1}
.glv-B .glv-sl{background:#e5533a;color:#fff}.glv-D .glv-sl{background:#e0a458;color:#07141a}.glv-A .glv-sl,.glv-N .glv-sl{color:#8aa6af}
.glv-B .glv-row{border-color:rgba(229,83,58,.35)}.glv-D .glv-row{border-color:rgba(224,164,88,.35)}
.glv-aa{height:26px;padding:0 9px;font-size:12px}
.glv-mon{cursor:pointer;border:1px solid rgba(57,199,223,.4);background:rgba(57,199,223,.08);color:#e7f3f6;border-radius:999px;padding:3px 12px;font:700 13px -apple-system,system-ui,sans-serif}
.glv-sd{display:flex;align-items:center;gap:8px;margin:4px 0;padding:8px 12px;border:1px solid rgba(57,199,223,.2);border-radius:10px;background:rgba(57,199,223,.04);cursor:pointer;color:#cfe3e8;font:600 14px -apple-system,system-ui,sans-serif}
.glv-sd:hover{background:rgba(57,199,223,.1)}.glv-sd b{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:45%}
.glv-sd i{font-style:normal;background:#39c7df;color:#06222a;border-radius:999px;padding:0 8px;font:800 12px ui-monospace,Menlo,monospace}
.glv-sds{flex:1;min-width:0;color:#7f9aa3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.glv-sdx{color:#39c7df}
.glv-mon:hover{background:rgba(57,199,223,.18)}.glv-mon.on{background:#39c7df;color:#06222a}
.glv-ab{display:block;width:100%;height:44px;margin:6px 0 12px;font-size:14px}
.glv-pj{cursor:pointer;user-select:none;break-after:avoid;font:800 12px ui-monospace,Menlo,monospace;letter-spacing:1.2px;text-transform:uppercase;color:#64838d;margin:6px 2px 0}
.glv-pj{display:flex;align-items:center;gap:6px;margin:10px 2px 4px;padding:6px 10px;border:1px solid rgba(57,199,223,.38);border-radius:10px;background:rgba(57,199,223,.05);box-shadow:0 0 0 3px rgba(57,199,223,.08),0 0 14px rgba(57,199,223,.22)}.glv-pj i{font-style:normal;color:#39c7df;margin-left:3px;flex:1}
.glv-pj:hover .glv-arch{opacity:1}
.glv-rsnip.sum{color:#9fc3cc;white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.glv-adv{margin-top:2px;color:#e0a458;font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.glv-ck.on{opacity:1;color:#e0a458;border-color:rgba(224,164,88,.5)}
.glv-more{background:none;border:0;padding:3px 0 0;color:#39c7df;font:600 12.5px -apple-system,system-ui,sans-serif;cursor:pointer}
.glv-body{margin-top:4px;padding:8px 10px;border-radius:8px;background:#06141a;color:#c8dde3;font-size:14px;white-space:pre-wrap;max-height:320px;overflow:auto;cursor:text}
.glv-note{margin-top:5px;padding:6px 9px;border-radius:8px;background:rgba(224,164,88,.12);border:1px solid rgba(224,164,88,.35);color:#f0c98e;font-size:14.5px;white-space:pre-wrap;cursor:text}
.glv-note-res{margin-top:3px;font-size:12.5px;color:#8aa6af}
.glv-note.add{background:none;border-style:dashed;color:#8a7a5e;font-size:13px}
.glv-note-in{display:block;width:100%;box-sizing:border-box;margin-top:5px;padding:7px 9px;border-radius:8px;background:#06141a;border:1px solid #e0a458;color:#e7f3f6;font:15px/1.4 -apple-system,system-ui,sans-serif;resize:vertical}
.glv-rsnip mark.hl.star,.er-s mark.hl.star{background:rgba(224,164,88,.32);color:#ffe0a8}
.glv-rsnip mark.hl{background:rgba(224,164,88,.2);color:#ffd28a;border-radius:3px;padding:0 2px;font-weight:700}
.glv-gm{margin-left:12px;color:#64838d;font-size:12.5px;text-decoration:none}.glv-gm:hover{color:#39c7df}
.glv-fold{min-width:26px;padding:0 6px;font-size:13px}.glv-fold.on{background:rgba(57,199,223,.25);border-color:#39c7df}
.glv-dr{display:inline-flex;align-items:center;margin-top:6px}.glv-drb{margin-top:4px}
.glv-zz{display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 2px}.glv-zz .glv-ck{opacity:1}.glv-zi{margin-top:4px;color:#8aa6af}
.glv-chip.bk{cursor:pointer}.glv-chip.cB b{color:#e5533a}.glv-chip.cD b{color:#e0a458}
/* categories: rail on the left, the open ones on the right */
.glv-main{display:flex;gap:16px;align-items:flex-start}
.glv-main>.glv-list{flex:1;min-width:0}
.glv-rail{flex:none;width:212px;position:sticky;top:50px;display:flex;flex-direction:column;gap:3px;max-height:calc(100vh - 120px);overflow:auto;padding-bottom:6px}
.glv-rhd{font:800 10.5px ui-monospace,Menlo,monospace;letter-spacing:1.2px;text-transform:uppercase;color:#64838d;padding:2px 9px 4px}
.glv-ri{display:flex;align-items:center;gap:8px;width:100%;padding:7px 9px;border-radius:9px;border:1px solid transparent;background:none;color:#9fb9c2;font:700 14px -apple-system,system-ui,sans-serif;text-align:left;cursor:pointer}
.glv-ri:hover{background:rgba(57,199,223,.08);color:#e7f3f6}
.glv-ri.on{background:rgba(57,199,223,.12);border-color:rgba(57,199,223,.38);color:#e7f3f6}
.glv-ri.zero{opacity:.42}
.glv-rn{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.glv-ri.rB .glv-sl,.glv-ri.rB .glv-sc{background:#e5533a;color:#fff}.glv-ri.rD .glv-sl,.glv-ri.rD .glv-sc{background:#e0a458;color:#07141a}
.glv-ri.rA .glv-sl,.glv-ri.rN .glv-sl,.glv-ri.rX .glv-sl{color:#8aa6af}
.glv-K .glv-sl,.glv-ri.rK .glv-sl{color:#e0a458}.glv-X .glv-sl{color:#8aa6af}
.glv-pick{padding:34px 20px;text-align:center;color:#8aa6af;font-size:14px}
/* row buttons */
.glv-row{position:relative}
.glv-acts{display:flex;gap:4px;flex:none;align-items:center}
.glv-acts .glv-ck{display:none}.glv-acts .glv-ck.on{display:inline-block}
@media (hover:hover){
.glv-row:hover .glv-acts{position:absolute;top:3px;right:5px;z-index:2;padding:3px 5px;border-radius:8px;background:#14262f;box-shadow:-14px 0 14px -4px #14262f}
.glv-row:hover .glv-acts .glv-ck{display:inline-block;opacity:1}
}
@media (hover:none){.glv-ck,.glv-arch{opacity:1}.glv-acts{flex-wrap:wrap;width:100%}.glv-acts .glv-ck{display:inline-block}}
@media (max-width:600px){
  .glv{padding:0 10px calc(24px + env(safe-area-inset-bottom))}
  .glv-cols{flex-direction:column;gap:0}.glv-col{width:100%;max-width:none}
  .glv-main{flex-direction:column;gap:6px}.glv-main>.glv-list{width:100%}
  .glv-rail{width:100%;flex-direction:row;gap:5px;overflow-x:auto;max-height:none;z-index:4;background:#070d11;padding:5px 0;scrollbar-width:none}.glv-rail::-webkit-scrollbar{display:none}
  .glv-rhd{display:none}.glv-ri{width:auto;flex:none;padding:6px 10px;border-color:rgba(57,199,223,.2)}.glv-rn{flex:none}
  .glv-bar{padding:6px 0;gap:6px;background:#070d11}
  .glv-chips{flex:none}
  .glv-chip{flex-shrink:0;padding:2px 9px;font-size:12.5px}
  .glv-row{padding:9px 11px;border-radius:11px}
  .glv-rh{flex-wrap:wrap;row-gap:6px}.glv-rf{flex:1 0 45%}
  .glv-rf{font-size:17px}.glv-rs{font-size:16px}.glv-rsnip{font-size:14.5px}.glv-rw{font-size:13px}.glv-adv{font-size:14.5px}
  .glv-star{font-size:20px;padding:0 4px}
  .glv-ck{height:30px;padding:0 10px;font-size:11px}
  .glv-bar .glv-btn{height:30px;padding:0 10px;font-size:12px}
  .glv-bh{flex-wrap:wrap}.glv-bh h2{font-size:17px}
  .glv-st{flex:1;min-width:0;order:2;font-size:12.5px;text-align:right}
}
/* Claude's summary: italic with a cyan bar, so it never reads as the email's own text */
.glv-rsnip.sum,.glr-sum{font-style:italic;color:#a9d5df;border-left:2px solid rgba(57,199,223,.65);padding-left:8px;margin-top:4px}
.glv-sr .s em{color:#a9d5df}
/* Archive: flat, one line per email, as many columns as fit */
.glv-col.wide{max-width:none}
.glv-slim{display:grid;grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:3px 8px;margin-bottom:6px}
.glv-sr{display:flex;align-items:center;gap:6px;min-width:0;padding:3px 5px;border:1px solid rgba(57,199,223,.1);border-radius:7px;background:rgba(14,24,30,.5);cursor:pointer;font-size:13.5px}
.glv-sr:hover{background:rgba(20,36,42,.8);border-color:rgba(57,199,223,.25)}
.glv-sr b{flex:none;width:30%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.glv-sr .s{flex:1;min-width:0;color:#9fb9c2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.glv-sr .glv-rw{font-size:11.5px}.glv-sr .glv-star{font-size:15px}
.glv-sr .glv-ck{opacity:1;height:20px;padding:0 6px}.glv-sr .kp{display:none}.glv-sr:hover .kp{display:inline-block}
@media (hover:none){.glv-sr{padding:6px 7px;font-size:14.5px}.glv-sr .kp{display:inline-block}.glv-sr .glv-ck{height:26px;padding:0 8px}}
/* Reply run: the real mail, one at a time */
.glv-go{height:32px;font-size:13.5px}
#glv-run{position:fixed;top:0;left:0;right:0;bottom:0;z-index:9000;background:#060b0f;overflow:auto;padding:calc(10px + env(safe-area-inset-top)) 14px calc(18px + env(safe-area-inset-bottom));font:16px/1.45 -apple-system,system-ui,sans-serif;color:#e7f3f6}
#glv-run.busy{pointer-events:none;opacity:.55}
.glr-card{max-width:860px;margin:0 auto}
.glr-top{display:flex;align-items:center;flex-wrap:wrap;gap:8px 10px;margin-bottom:8px}.glr-top b{flex:1;font-size:14px;color:#8aa6af;white-space:nowrap}
.glr-bar{height:5px;border-radius:3px;background:#12242c;margin-bottom:16px;overflow:hidden}.glr-bar i{display:block;height:100%;background:#30D158;transition:width .25s}
.glr-cat{font:800 11px ui-monospace,Menlo,monospace;letter-spacing:1px;text-transform:uppercase;color:#e0a458}
.glr-from{font-weight:700;font-size:17px;margin-top:4px}.glr-from span{font-weight:400;color:#64838d;font-size:13px;margin-left:8px}
.glr-sub{margin:2px 0 8px;font-size:20px;font-weight:800;line-height:1.25}
.glr-sum{color:#9fc3cc}.glr-adv{color:#e0a458;margin-top:3px}
.glr-body{margin-top:10px;padding:10px 12px;border-radius:10px;background:#06141a;color:#c8dde3;font-size:15px;white-space:pre-wrap;max-height:36vh;overflow:auto}
.glr-lb{margin-top:12px;font-size:13px;color:#8aa6af}
.glr-acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}.glr-acts .glv-btn{height:38px;font-size:13.5px}
.glr-acts i,.glr-top i{font-style:normal;margin-left:7px;padding:0 5px;border:1px solid rgba(255,255,255,.25);border-radius:4px;font-size:11px;opacity:.75}
.glr-msg{margin-top:10px;color:#e0a458;font-size:14px;min-height:20px}
.glr-end{text-align:center;padding:60px 10px}.glr-end h2{font-size:24px;margin:0 0 8px}.glr-end p{color:#8aa6af;margin:0 0 20px}
@media (hover:none){.glr-acts i,.glr-top i{display:none}.glr-acts .glv-btn{height:44px;flex:1 0 30%}}
`;
  document.head.appendChild(s);
}

var SH_URL = 'https://mail.superhuman.com/rbenjamini@gmail.com/thread/';
var SH_APP = 'superhuman://rbenjamini@gmail.com/thread/';   // opens the Mac app directly
var IS_PHONE = /iPhone|iPod|Android/.test(navigator.userAgent);

// ── Scan buckets ───────────────────────────────────────────────────────────────
// Same A–E buckets as the Scan tab (emailrun.js). A thread the Email run already
// sorted keeps its bucket/project/summary; others borrow the sender's last
// project, and starred → D, your always-archive senders / Gmail promotions → A, the rest → New.

// Line icons (stroke, currentColor) — replaces emoji.
var ICONS = {
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  star: '<path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2L3 9.6l6.2-.9z"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  reply: '<path d="M9 16l-5-5 5-5"/><path d="M20 19v-3a5 5 0 0 0-5-5H4"/>',
  alert: '<path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5.1L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1z"/>',
  file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>',
  archive: '<rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>',
  shuffle: '<path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/>',
  phone: '<rect x="6" y="2" width="12" height="20" rx="2"/><path d="M11 18h2"/>',
  pin: '<path d="M12 17v5"/><path d="M8 3h8l-1 6 3 4v2H6v-2l3-4z"/>',
  pen: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  spark: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M6.3 17.7l-1.4 1.4M19.1 4.9l-1.4 1.4"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M22 6l-10 7L2 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  hide: '<path d="M3 3l18 18"/><path d="M10.6 5.1A10.9 10.9 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2M6.6 6.6A17.3 17.3 0 0 0 2 12s3.5 7 10 7a10.7 10.7 0 0 0 4.9-1.2"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  cal: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>'
};
function ic(n) { return '<svg class="gi" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[n] || '') + '</svg>'; }
function icT(n, txt) { var e = document.createElement('span'); e.textContent = txt; return ic(n) + (txt ? '<span>' + e.innerHTML + '</span>' : ''); }

var BUCKETS = [
  ['H', 'Last hour', 'clock'], ['D', 'Starred', 'star'], ['Z', 'Snoozed', 'moon'], ['C', 'Reply', 'reply'], ['B', "Don't miss", 'alert'],
  ['I', 'Invitations', 'cal'], ['N', 'Not sorted yet', 'inbox'],  ['E', 'Everything else', 'file'], ['A', 'Archive', 'archive'],
  ['K', 'Kept', 'pin'], ['X', 'Hidden 24h', 'hide']
];
var _scan = { byThread: {}, bySender: {}, loaded: false };

async function loadScan() {
  var key = window.TE && TE.key && TE.key(); if (!key || _scan.loaded) return;
  _scan.byThread = {}; _scan.bySender = {};
  var base = (TE.base && TE.base()) || 'appdDTNBbVrp6hVOv', off = '', recs = [];
  var flds = ['ThreadId','FromEmail','Bucket','Project','Summary','Advice','RunAt','Draft','ForwardTo','Status','Question'].map(function(f){ return 'fields%5B%5D=' + f; }).join('&');
  try {
    do {
      var r = await fetch('https://api.airtable.com/v0/' + base + '/tblIl26oggXP4WtvE?pageSize=100&' + flds + (off ? '&offset=' + off : ''),
                          { headers: { Authorization: 'Bearer ' + key } });
      if (!r.ok) break;
      var d = await r.json(); recs = recs.concat(d.records || []); off = d.offset || '';
    } while (off);
  } catch (e) { return; }
  recs.map(function(r){ return Object.assign({ _rid: r.id }, r.fields); }).sort(function(a, b){ return String(a.RunAt||'').localeCompare(String(b.RunAt||'')); })
    .forEach(function(f){
      var b = f.Bucket && typeof f.Bucket === 'object' ? f.Bucket.name : f.Bucket;
      var st = f.Status && typeof f.Status === 'object' ? f.Status.name : f.Status;
      var rec = { rid: f._rid, bucket: String(b || '').charAt(0), project: f.Project || '', summary: f.Summary || '', advice: f.Advice || '', draft: f.Draft || '', forwardTo: f.ForwardTo || '', status: st || '', question: f.Question || '' };
      if (f.ThreadId) _scan.byThread[f.ThreadId] = rec;
      if (f.FromEmail) _scan.bySender[String(f.FromEmail).toLowerCase()] = rec;
    });
  _scan.loaded = true;
  loadNotes().then(function(){ arrived('notes'); });
}

// ── To-do notes on starred emails (Airtable EmailNotes, so every device sees them) ──
var NOTES_TBL = 'tbl90HorcK1relti7';
function atUrl(rest) { return 'https://api.airtable.com/v0/' + ((TE.base && TE.base()) || 'appdDTNBbVrp6hVOv') + '/' + NOTES_TBL + (rest || ''); }
function atHdr() { return { Authorization: 'Bearer ' + TE.key(), 'Content-Type': 'application/json' }; }
async function loadNotes() {
  var off = '';
  try {
    do {
      var r = await fetch(atUrl('?pageSize=100' + (off ? '&offset=' + off : '')), { headers: atHdr() });
      if (!r.ok) return;
      var d = await r.json(); off = d.offset || '';
      (d.records || []).forEach(function(x){ if (x.fields.ThreadId) _notes[x.fields.ThreadId] = { rid: x.id, note: x.fields.Note || '', result: x.fields.Result || '', snooze: x.fields.SnoozeUntil || '' }; });
    } while (off);
  } catch (e) { return; }
  rebuildList(_listEl);
}
async function saveNote(t, text) {
  text = text.trim(); var cur = _notes[t.id];
  if (!window.TE || !TE.key || !TE.key()) throw new Error('no Airtable key');
  if (!text) {
    if (cur && cur.snooze) { await fetch(atUrl('/' + cur.rid), { method: 'PATCH', headers: atHdr(), body: JSON.stringify({ fields: { Note: '' } }) }); cur.note = ''; return; }
    if (cur) await fetch(atUrl('/' + cur.rid), { method: 'DELETE', headers: atHdr() });
    delete _notes[t.id]; return;
  }
  var fields = { ThreadId: t.id, Note: text, Subject: t.subject, From: t.senderName + ' <' + t.senderEmail + '>', Result: '' };
  var r = await fetch(atUrl(cur ? '/' + cur.rid : ''), { method: cur ? 'PATCH' : 'POST', headers: atHdr(), body: JSON.stringify({ fields: fields }) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  var d = await r.json(); _notes[t.id] = { rid: d.id, note: text, result: '', snooze: cur ? cur.snooze : '' };
}
// Snooze a starred email: hidden until `iso` (Airtable EmailNotes.SnoozeUntil, so every device agrees). '' = wake now.
async function setSnooze(t, iso) {
  var cur = _notes[t.id];
  if (!window.TE || !TE.key || !TE.key()) throw new Error('no Airtable key');
  if (!iso && cur && !cur.note) { await fetch(atUrl('/' + cur.rid), { method: 'DELETE', headers: atHdr() }); delete _notes[t.id]; return; }
  var fields = cur ? { SnoozeUntil: iso } : { ThreadId: t.id, Subject: t.subject, From: t.senderName + ' <' + t.senderEmail + '>', SnoozeUntil: iso };
  var r = await fetch(atUrl(cur ? '/' + cur.rid : ''), { method: cur ? 'PATCH' : 'POST', headers: atHdr(), body: JSON.stringify({ fields: fields }) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  var d = await r.json();
  if (cur) cur.snooze = iso; else _notes[t.id] = { rid: d.id, note: '', result: '', snooze: iso };
}
function snoozedTill(t) { var n = _notes[t.id], u = n && n.snooze && new Date(n.snooze); return u && u > new Date() ? u : null; }
function wakeAt(days) { var d = new Date(); d.setDate(d.getDate() + days); d.setHours(8, 0, 0, 0); return d.toISOString(); }

// ── Kept + Hidden ──────────────────────────────────────────────────────────────
// Keep = the email leaves its category and sits in "Kept" until you un-keep it (so it is never in an Archive all).
// Hide = read it, nothing to do: gone for 24 hours, then back where it was. A new message in the thread brings it back sooner.
// Both live in Airtable AppNotes (Key 'email:kept' / 'email:hide', Text = JSON), so phone and Mac agree.
// localStorage keeps a copy, so the list is already right before Airtable answers.
var KEEP_KEY = 'gl.keep', HIDE_KEY = 'gl.hide', HIDE_MS = 24 * 3600e3;
var FLAG_TBL = 'tblfAeWMfvocVGxZk', FLAG_KEYS = { keep: 'email:kept', hide: 'email:hide' };
var _keep = {}, _hide = {}, _flagRid = {}, _flagQ = Promise.resolve(), _flagPend = { keep: [], hide: [] };
try { _keep = JSON.parse(localStorage.getItem(KEEP_KEY) || '{}') || {}; } catch (e) {}
try { _hide = JSON.parse(localStorage.getItem(HIDE_KEY) || '{}') || {}; } catch (e) {}
function flagStore(w) { return w === 'hide' ? _hide : _keep; }
function setStore(w, m) { if (w === 'hide') _hide = m; else _keep = m; }
function applyChange(m, c) { if (c.v === undefined) delete m[c.id]; else m[c.id] = c.v; }
function saveFlagsLocal() { try { localStorage.setItem(KEEP_KEY, JSON.stringify(_keep)); localStorage.setItem(HIDE_KEY, JSON.stringify(_hide)); } catch (e) {} }
function hasKey() { return !!(window.TE && TE.key && TE.key()); }
function inboxComplete() { return _authed && !_loading && !_nextPage && !_error && _threads.length > 0; }
function pruneFlags(w, m) {
  var now = Date.now();
  if (w === 'hide') Object.keys(m).forEach(function(k){ if (!m[k] || !(m[k].u > now)) delete m[k]; });   // the 24 h are over
  else if (inboxComplete()) {   // whole inbox is loaded: forget kept emails that have left it
    var have = {}; _threads.forEach(function(t){ have[t.id] = 1; });
    Object.keys(m).forEach(function(k){ if (!have[k]) delete m[k]; });
  }
  return m;
}
async function loadFlags() {
  if (!hasKey()) return;
  var d = await airtable(FLAG_TBL, '?filterByFormula=' + encodeURIComponent("OR({Key}='email:kept',{Key}='email:hide')"));
  var got = {};
  (d.records || []).forEach(function(x){
    var w = x.fields.Key === FLAG_KEYS.hide ? 'hide' : 'keep', v = {};
    try { v = JSON.parse(x.fields.Text || '{}') || {}; } catch (e) {}
    _flagRid[w] = x.id; got[w] = 1;
    _flagPend[w].forEach(function(c){ applyChange(v, c); });   // taps made while this was loading
    setStore(w, v);
  });
  // First time on Airtable: send up what this browser already had (the old Keep list was per browser).
  ['keep', 'hide'].forEach(function(w){ if (!got[w] && Object.keys(flagStore(w)).length) pushFlags(w, null); });
  saveFlagsLocal();
}
// One change at a time, read-modify-write, so two devices never overwrite each other's list.
function pushFlags(w, change) {
  if (!hasKey()) return Promise.resolve();
  if (change) _flagPend[w].push(change);
  _flagQ = _flagQ.then(async function(){
    var cur = null;
    if (_flagRid[w] && change) { try { cur = JSON.parse((await airtable(FLAG_TBL, '/' + _flagRid[w])).fields.Text || '{}') || {}; } catch (e) { cur = null; } }
    if (!cur) cur = Object.assign({}, flagStore(w));
    if (change) applyChange(cur, change);
    pruneFlags(w, cur);
    var body = JSON.stringify({ fields: { Key: FLAG_KEYS[w], Text: JSON.stringify(cur), Updated: new Date().toLocaleString() } });
    var r = await airtable(FLAG_TBL, _flagRid[w] ? '/' + _flagRid[w] : '', { method: _flagRid[w] ? 'PATCH' : 'POST', body: body });
    _flagRid[w] = r.id;
    if (change) _flagPend[w].splice(_flagPend[w].indexOf(change), 1);
    var next = Object.assign({}, cur); _flagPend[w].forEach(function(c){ applyChange(next, c); });   // taps still waiting their turn
    setStore(w, next); saveFlagsLocal();
  }).catch(function(){ if (change) { var i = _flagPend[w].indexOf(change); if (i >= 0) _flagPend[w].splice(i, 1); } });   // offline: the local copy still holds it
  return _flagQ;
}
function setFlag(w, id, v) {
  applyChange(flagStore(w), { id: id, v: v }); saveFlagsLocal();
  pushFlags(w, { id: id, v: v }).then(function(){ rebuildList(_listEl); });
}
function toggleKeep(t) { setFlag('keep', t.id, _keep[t.id] ? undefined : 1); }
function hiddenTill(t) { var h = _hide[t.id]; return h && h.u > Date.now() && !(+t.date > h.d) ? new Date(h.u) : null; }
function setHide(t, on) { setFlag('hide', t.id, on ? { u: Date.now() + HIDE_MS, d: +t.date } : undefined); }

// Always-archive senders live in Gmail as the label "ER/Always archive", so every
// device (and Superhuman) sees the same rules. Cache: threadId → sender email.
var RULE_LABEL = 'ER/Always archive', RULE_KEY = 'gl.rules';
var _rule = { id: '', byThread: {}, senders: {} };
try { _rule.byThread = JSON.parse(localStorage.getItem(RULE_KEY) || '{}'); } catch (e) {}
function ruleSenders() {
  _rule.senders = {};
  Object.keys(_rule.byThread).forEach(function(k){ _rule.senders[_rule.byThread[k]] = 1; });
  try { localStorage.setItem(RULE_KEY, JSON.stringify(_rule.byThread)); } catch (e) {}
}
ruleSenders();
async function ruleLabelId(create) {
  if (_rule.id) return _rule.id;
  var ls = (await gfetch('labels')).labels || [];
  var l = ls.filter(function(x){ return x.name === RULE_LABEL; })[0];
  if (!l && create) l = await gfetch('labels', { method: 'POST', body: JSON.stringify({ name: RULE_LABEL, labelListVisibility: 'labelShow', messageListVisibility: 'show' }) });
  return (_rule.id = l ? l.id : '');
}
async function loadRules() {
  var id = await ruleLabelId(false); if (!id) return;
  var ids = [], pt = '';
  do {
    var r = await gfetch('threads?maxResults=500&labelIds=' + id + (pt ? '&pageToken=' + pt : ''));
    ids = ids.concat((r.threads || []).map(function(t){ return t.id; })); pt = r.nextPageToken || '';
  } while (pt);
  var fresh = {}, need = [];
  ids.forEach(function(k){ if (_rule.byThread[k]) fresh[k] = _rule.byThread[k]; else need.push(k); });
  await pool(need, 5, function(k){
    return gfetch('threads/' + k + '?format=METADATA&metadataHeaders=From').then(function(t){
      // Rule sender = first message carrying the label (older rules labelled the whole thread).
      var ms = t.messages || [], m = ms.filter(function(x){ return (x.labelIds || []).indexOf(id) >= 0; })[0] || ms[0] || {};
      fresh[k] = parseSender(hdr(m, 'From')).email.toLowerCase();
    }).catch(function(){});
  });
  _rule.byThread = fresh; ruleSenders();
}
async function setAlways(t, on) {
  var em = (t.senderEmail || '').toLowerCase(), id = await ruleLabelId(true);
  if (on) {
    // Label only the sender's message, so the rule stays on this sender as the thread grows.
    await gfetch('messages/' + t.senderMsg + '/modify', { method: 'POST', body: JSON.stringify({ addLabelIds: [id] }) }); _rule.byThread[t.id] = em;
  } else {
    var ks = Object.keys(_rule.byThread).filter(function(k){ return _rule.byThread[k] === em; });
    await pool(ks, 5, function(k){ return apiModify(k, { removeLabelIds: [id] }).catch(function(){}); });
    ks.forEach(function(k){ delete _rule.byThread[k]; });
  }
  ruleSenders();
}

// Out-of-office / automatic replies → Archive.
var AUTO_RE = /^(re:\s*)?(automatic reply|auto[- ]?reply|auto[- ]?response|automatic response|out of (the )?office|ooo\b)|\b(away from (the|my) office|on vacation until)\b/i;
function isAutoReply(t) { return t.autoReply || AUTO_RE.test(t.subject || ''); }

function hasNote(t) { var n = _notes[t.id]; return !!(n && n.note); }

function classify(t) {
  var r = _scan.byThread[t.id], snd = _scan.bySender[(t.senderEmail || '').toLowerCase()];
  var project = (r && r.project) || (snd ? snd.project : '');
  var recent = Date.now() - t.date < HOUR;
  var hour = { b: 'H', project: project, summary: r && r.summary, advice: r && r.advice, starred: t.starred };
  var always = !!_rule.senders[(t.senderEmail || '').toLowerCase()];
  if (hiddenTill(t)) return { b: 'X', project: project, summary: r && r.summary, advice: r && r.advice, always: always };   // hidden beats everything, for 24 h
  if (recent && t.starred && !hasNote(t)) return hour;
  if (t.starred && snoozedTill(t)) return { b: 'Z', project: project, summary: r && r.summary };
  if (t.starred) return { b: 'D', project: project, summary: r && r.summary, advice: r && r.advice };
  if (_keep[t.id]) return { b: 'K', project: project, summary: r && r.summary, advice: r && r.advice, always: always };   // kept: out of its category
  var c = sorted(t, r, snd, project);
  return recent && c.b !== 'A' && c.b !== 'I' ? hour : c;   // Last hour = new real mail; junk goes straight to Archive, invitations to Invitations
}
// Calendar mail. Invitations (new, updated, cancelled) get their own category; accept / decline replies go to Archive.
// A reply only counts when a calendar sent it, so "Accepted: change order 12" from a person stays where it was.
// "Invitation:" needs the colon right after it, so "Invitation to bid" is left alone.
var RSVP_RE = /^(accepted|declined|tentatively accepted|tentatively declined|tentative)\s*:/i;
var INVITE_RE = /^(updated\s+)?invitation(\s+with note)?(\s+from google calendar)?\s*:/i;
var GCAL_SUBJ = /\s@\s(mon|tue|wed|thu|fri|sat|sun|daily|weekly|monthly|annually|every)\b/i;   // "… @ Thu Nov 26, 2026 10am"
function calKind(t) {
  var s = t.subject || '', cal = t.cal || GCAL_SUBJ.test(s);
  if (RSVP_RE.test(s)) return cal ? 'rsvp' : '';
  return INVITE_RE.test(s) || t.cal ? 'invite' : '';
}

function sorted(t, r, snd, project) {
  if (isAutoReply(t)) return { b: 'A', project: project, summary: r && r.summary, auto: true };
  if (_rule.senders[(t.senderEmail || '').toLowerCase()]) return { b: 'A', project: project, summary: r && r.summary, always: true };
  var ck = calKind(t);
  if (ck === 'rsvp') return { b: 'A', project: project, summary: r && r.summary, rsvp: true };
  if (ck === 'invite') return { b: 'I', project: project, summary: r && r.summary, advice: r && r.advice };
  if (r && r.bucket) return { b: r.bucket, project: r.project, summary: r.summary, advice: r.advice, sorted: true };
  if (snd && (snd.bucket === 'A' || snd.bucket === 'E')) return { b: snd.bucket, project: project, guess: true };
  if (t.labels.some(function(l){ return /^CATEGORY_(PROMOTIONS|SOCIAL|FORUMS)$/.test(l); })) return { b: 'A', project: project, guess: true };
  return { b: 'N', project: project };
}

// Draft from the Email run, reviewed and approved right on the email. The next run sends it, never before.
var _drOpen = {};
function airtable(tbl, rest, opt) {
  return fetch('https://api.airtable.com/v0/' + ((TE.base && TE.base()) || 'appdDTNBbVrp6hVOv') + '/' + tbl + (rest || ''), Object.assign({ headers: atHdr() }, opt))
    .then(function(r){ if (!r.ok) throw new Error(r.status); return r.json(); });
}
async function approveDraft(t, r, text, to) {
  var fields = { Status: 'Approved', Draft: text }; if (to) fields.ForwardTo = to;
  await airtable('tblIl26oggXP4WtvE', '/' + r.rid, { method: 'PATCH', body: JSON.stringify({ fields: fields, typecast: true }) });
  r.status = 'Approved'; r.draft = text; r.forwardTo = to || ''; delete _drOpen[t.id];
  var n = _notes[t.id]; if (!n || !n.note) return;
  n.result = '… Approved, ' + (to ? 'forwards' : 'sends') + ' at next run (11a / 2:47p)';
  await fetch(atUrl('/' + n.rid), { method: 'PATCH', headers: atHdr(), body: JSON.stringify({ fields: { Result: n.result } }) }).catch(function(){});
}
function draftBox(t, div) {
  var r = _scan.byThread[t.id]; if (!r || !r.rid) return;
  var line = document.createElement('div'); line.className = 'glv-note-res';
  if (r.status === 'Approved') { line.innerHTML = icT('clock', 'Approved: ' + (r.forwardTo ? 'forwards to ' + r.forwardTo : 'reply sends') + ' at next run (11a / 2:47p)'); div.appendChild(line); return; }
  if (r.status !== 'New') return;
  if (!r.draft) { if (r.question) { line.textContent = '? ' + r.question + ' (answer in the note)'; div.appendChild(line); } return; }
  var tog = document.createElement('button'); tog.className = 'glv-btn glv-dr';
  tog.innerHTML = icT(r.forwardTo ? 'mail' : 'reply', (_drOpen[t.id] ? '▾ ' : '▸ ') + (r.forwardTo ? 'Review forward' : 'Review reply'));
  tog.addEventListener('click', function(e){ e.stopPropagation(); _drOpen[t.id] = !_drOpen[t.id]; rebuildList(_listEl); });
  div.appendChild(tog);
  if (!_drOpen[t.id]) return;
  var box = document.createElement('div'); box.className = 'glv-drb';
  box.addEventListener('click', function(e){ e.stopPropagation(); });
  var who = document.createElement('div'); who.className = 'glv-note-res';
  who.textContent = r.forwardTo ? 'Forward to (not a reply):' : 'Reply in thread to ' + t.senderName;
  box.appendChild(who);
  var to = null;
  if (r.forwardTo) {
    to = document.createElement('input'); to.type = 'text'; to.className = 'glv-note-in glv-dr-in'; to.value = r.editTo !== undefined ? r.editTo : r.forwardTo;
    to.addEventListener('input', function(){ r.editTo = to.value; }); box.appendChild(to);
  }
  var ta = document.createElement('textarea'); ta.className = 'glv-note-in glv-dr-in'; ta.rows = 4; ta.value = r.edit !== undefined ? r.edit : r.draft;
  ta.addEventListener('input', function(){ r.edit = ta.value; }); box.appendChild(ta);
  var ok = document.createElement('button'); ok.className = 'glv-btn ok glv-dr'; ok.textContent = r.forwardTo ? 'Approve & forward' : 'Approve & send';
  ok.addEventListener('click', function(){
    var v = ta.value.trim(); if (!v) return alert('Draft is empty');
    var list = '';
    if (to) {   // a forward must never fall back to a reply
      var L = to.value.split(',').map(function(x){ return x.trim(); }).filter(Boolean);
      if (!L.length || !L.every(function(x){ return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x); })) return alert('Check the forward address');
      list = L.join(', ');
    }
    ok.textContent = '…'; ok.disabled = true;
    approveDraft(t, r, v, list).then(function(){ rebuildList(_listEl); })
      .catch(function(){ ok.textContent = '! retry'; ok.disabled = false; });
  });
  box.appendChild(ok); div.appendChild(box);
}

// Task button: Items row, shows up in the Todo app. Remembered per device so a second tap can't double it.
var TASKED_KEY = 'gl.tasked', _tasked = {}; try { _tasked = JSON.parse(localStorage.getItem(TASKED_KEY) || '{}'); } catch (e) {}
async function createTask(t, name) {
  var project = t._c && t._c.project, fields = { Task: name, Status: 'Open', Source: 'Email', TextExclude: true, Notes: 'https://mail.google.com/mail/u/0/#inbox/' + t.id };
  if (project) fields.Project = project;
  await airtable('tblLpOdHqxoP3siYk', '', { method: 'POST', body: JSON.stringify({ fields: fields, typecast: true }) });
  _tasked[t.id] = 1; try { localStorage.setItem(TASKED_KEY, JSON.stringify(_tasked)); } catch (e) {}
}

// Fold/unfold every project subgroup of one bucket.
function setFold(L, openAll) {
  _pjAll[L] = openAll;
  Object.keys(_expanded).forEach(function(k){ if (k.indexOf('pj-' + L + '-') === 0) delete _expanded[k]; });
}

// Queue a Scan request (same as Scan tab's "Run now"); the Email run picks it up at 11a / 2:47p.
var _sortQueued = false;
function queueSort(btn) {
  btn.textContent = '…'; btn.disabled = true;
  var now = new Date().toISOString();
  fetch('https://api.airtable.com/v0/' + ((TE.base && TE.base()) || 'appdDTNBbVrp6hVOv') + '/tblpkdXhqbqN1XFDd', {
    method: 'POST', headers: { Authorization: 'Bearer ' + TE.key(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { Name: 'Email run ' + new Date().toLocaleString(), Kind: 'Scan', Status: 'Requested', RequestedAt: now }, typecast: true })
  }).then(function(r){ if (!r.ok) throw 0; _sortQueued = true; rebuildList(_listEl); })
    .catch(function(){ btn.textContent = 'Failed — tap again'; btn.disabled = false; });
}

// Big Archive all at the end of a long list, so no scrolling back up to the header.
function bottomArchive(key, label, ask, go) {
  var b = document.createElement('button'); b.className = 'glv-btn glv-ab'; b.dataset.a = 'ab-' + key; b.textContent = label;
  b.addEventListener('click', function(e){ e.stopPropagation(); askAt(e, ask, function(){ archiveThreads(go, b); }); });
  return b;
}

// Confirm popup that opens at the cursor, OK button right under the pointer. Enter = OK, Esc / click outside = cancel.
function askAt(e, msg, ok) {
  var old = document.getElementById('glv-ask'); if (old) old.remove();
  var d = document.createElement('div'); d.id = 'glv-ask';
  d.style.cssText = 'position:fixed;z-index:99999;background:#14222b;border:1px solid #39c7df;border-radius:12px;padding:12px 14px;box-shadow:0 10px 30px rgba(0,0,0,.6);color:#e6f1f5;font:600 14px system-ui,sans-serif;max-width:320px';
  var m = document.createElement('div'); m.textContent = msg; m.style.cssText = 'margin-bottom:10px';
  var row = document.createElement('div'); row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end';
  var no = document.createElement('button'), yes = document.createElement('button');
  no.textContent = 'Cancel'; yes.textContent = 'OK';
  no.style.cssText = 'background:transparent;border:1px solid #3a5260;color:#9fb6c2;border-radius:999px;padding:6px 14px;font:700 13px system-ui;cursor:pointer';
  yes.style.cssText = 'background:#39c7df;border:0;color:#06222a;border-radius:999px;padding:6px 18px;font:800 13px system-ui;cursor:pointer';
  row.append(no, yes); d.append(m, row); document.body.appendChild(d);
  var close = function(){ d.remove(); document.removeEventListener('keydown', key, true); document.removeEventListener('pointerdown', out, true); };
  var key = function(k){ if (k.key === 'Escape') { k.preventDefault(); close(); } else if (k.key === 'Enter') { k.preventDefault(); close(); ok(); } };
  var out = function(p){ if (!d.contains(p.target)) close(); };
  no.onclick = function(x){ x.stopPropagation(); close(); };
  yes.onclick = function(x){ x.stopPropagation(); close(); ok(); };
  // place so the OK button's centre sits on the cursor, clamped inside the window
  var x = (e && e.clientX) || innerWidth / 2, y = (e && e.clientY) || innerHeight / 2;
  var r = d.getBoundingClientRect(), yr = yes.getBoundingClientRect();
  var left = x - (yr.left - r.left) - yr.width / 2, top = y - (yr.top - r.top) - yr.height / 2;
  d.style.left = Math.max(8, Math.min(left, innerWidth - r.width - 8)) + 'px';
  d.style.top = Math.max(8, Math.min(top, innerHeight - r.height - 8)) + 'px';
  setTimeout(function(){ document.addEventListener('keydown', key, true); document.addEventListener('pointerdown', out, true); yes.focus(); }, 0);
}

// Today's count, on this device: real mail handled in the Reply run vs junk cleared. The first number is the one that matters.
var REAL = { C: 1, B: 1, D: 1 };
var SCORE_KEY = 'gl.score', _score = { d: '', real: 0, junk: 0 };
function today() { var d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
function score() {
  if (_score.d !== today()) {
    try { _score = JSON.parse(localStorage.getItem(SCORE_KEY)) || _score; } catch (e) {}
    if (_score.d !== today()) _score = { d: today(), real: 0, junk: 0 };
  }
  return _score;
}
function bump(k, n) { var s = score(); s[k] += n || 1; try { localStorage.setItem(SCORE_KEY, JSON.stringify(s)); } catch (e) {} paintScore(); }
function scoreText() { var s = score(); return '✓ <b>' + s.real + '</b> real today' + (s.junk ? ' · ' + s.junk + ' cleared' : ''); }
function paintScore() { var el = document.getElementById('glv-score'); if (el) el.innerHTML = scoreText(); }
function isJunk(t) { var b = (t._c || {}).b; return !t.starred && !REAL[b] && b !== 'H' && b !== 'K'; }
function archiveOne(t, btn) {
  btn.textContent = '…'; btn.disabled = true;
  var junk = isJunk(t);
  return apiModify(t.id, { removeLabelIds: ['INBOX'] }).then(function(){
    _threads = _threads.filter(function(x){ return x.id !== t.id; });
    if (junk) bump('junk');
    rebuildList(_listEl);
  }).catch(function(){ btn.textContent = '!'; btn.disabled = false; });
}

function archiveThreads(list, btn) {
  if (btn) { btn.textContent = '…'; btn.disabled = true; }
  var junk = list.filter(isJunk).length;
  return pool(list, 8, function(t){ return apiModify(t.id, { removeLabelIds: ['INBOX'] }); }).then(function(){
    if (junk) bump('junk', junk);
    var ids = list.map(function(t){ return t.id; });
    _threads = _threads.filter(function(t){ return ids.indexOf(t.id) < 0; });
    if (_total) _total = Math.max(0, _total - ids.length);
    rebuildList(_listEl);
  }).catch(function(){ if (btn) { btn.textContent = 'Error'; btn.disabled = false; } });
}

// ── DOM: single thread row ─────────────────────────────────────────────────────

function makeRow(t, showSender) {
  var div = document.createElement('div');
  div.className = 'glv-row' + (t.unread ? ' unr' : '');
  div.dataset.id = t.id; div.dataset.a = t.id;

  var h = document.createElement('div'); h.className = 'glv-rh';

  var star = document.createElement('button'); star.className = 'glv-star' + (t.starred ? ' on' : '');
  star.textContent = t.starred ? '★' : '☆';
  star.addEventListener('click', function(e) {
    e.stopPropagation(); var was = t.starred; t.starred = !was;
    star.className = 'glv-star' + (t.starred ? ' on' : '');
    star.textContent = t.starred ? '★' : '☆';
    rebuildList(_listEl);
    apiModify(t.id, was ? {removeLabelIds:['STARRED']} : {addLabelIds:['STARRED']})
      .catch(function(){ t.starred = was; rebuildList(_listEl); });
  });

  var from = document.createElement('span'); from.className = 'glv-rf';
  from.textContent = showSender ? (t.youLast ? 'You · ' : '') + t.senderName : t.subject;
  from.title = t.senderEmail;

  var when = document.createElement('span'); when.className = 'glv-rw'; when.textContent = fmtDate(t.date);

  if (t.msgCount > 1) {
    var mc = document.createElement('span'); mc.className = 'glv-mc'; mc.textContent = t.msgCount;
    h.append(star, from, mc, when);
  } else {
    h.append(star, from, when);
  }

  var arch = document.createElement('button'); arch.className = 'glv-ck'; arch.textContent = 'Archive';
  if (_mv) arch.style.display = 'none';   // month view is read-only
  arch.addEventListener('click', function(e) { e.stopPropagation(); archiveOne(t, arch); });
  var c = t._c || {};
  // Row buttons sit in their own strip: only the lit ones (Kept, ✓ Task…) show at rest, so the sender name keeps its room;
  // hover floats the full strip over the right end of the row. Touch screens always show it, wrapped under the name.
  var acts = document.createElement('span'); acts.className = 'glv-acts';
  if (c.b === 'K' || (!t.starred && c.b !== 'X')) {
    var kp = document.createElement('button'); kp.className = 'glv-ck' + (c.b === 'K' ? ' on' : '');
    kp.innerHTML = c.b === 'K' ? icT('pin', 'Kept ✕') : 'Keep';
    kp.title = c.b === 'K' ? 'Un-keep: back to its category' : 'Keep: moves it to the Kept list, out of this category (never in an Archive all)';
    kp.addEventListener('click', function(e){ e.stopPropagation(); toggleKeep(t); rebuildList(_listEl); });
    acts.appendChild(kp);
  }
  var hd = document.createElement('button'); hd.className = 'glv-ck' + (c.b === 'X' ? ' on' : '');
  hd.innerHTML = c.b === 'X' ? icT('eye', 'Unhide') : icT('hide', 'Hide');
  hd.title = c.b === 'X' ? 'Show it again now' : 'Read it, nothing to do: hide for 24 hours (a new message brings it back sooner)';
  hd.addEventListener('click', function(e){ e.stopPropagation(); setHide(t, c.b !== 'X'); rebuildList(_listEl); });
  acts.appendChild(hd);
  var al = document.createElement('button'); al.className = 'glv-ck' + (c.always ? ' on' : '');
  al.textContent = c.always ? '✕ Always-archive' : 'Always archive';
  al.title = c.always ? 'Stop putting this sender in Archive' : 'Put this sender in Archive from now on (Gmail label "' + RULE_LABEL + '")';
  al.addEventListener('click', function(e){
    e.stopPropagation(); al.textContent = '…'; al.disabled = true;
    setAlways(t, !c.always).then(function(){ rebuildList(_listEl); }).catch(function(){ al.textContent = '!'; al.disabled = false; });
  });
  if (c.b === 'D' || c.b === 'Z' || (c.b === 'H' && t.starred)) {
    var zz = document.createElement('button'); zz.className = 'glv-ck' + (c.b === 'Z' ? ' on' : '');
    zz.innerHTML = c.b === 'Z' ? icT('sun', 'Wake') : icT('moon', 'Snooze');
    zz.title = c.b === 'Z' ? 'Back to Starred now' : 'Hide this for a while; it comes back by itself';
    zz.addEventListener('click', function(e){ e.stopPropagation();
      if (c.b !== 'Z') { _snoozing = _snoozing === t.id ? null : t.id; rebuildList(_listEl); return; }
      zz.textContent = '…'; zz.disabled = true;
      setSnooze(t, '').then(function(){ rebuildList(_listEl); }).catch(function(){ zz.textContent = '!'; zz.disabled = false; });
    });
    acts.append(zz);
  }
  if (window.TE && TE.key && TE.key()) {
    var tk = document.createElement('button'); tk.className = 'glv-ck' + (_tasked[t.id] ? ' on' : '');
    tk.textContent = _tasked[t.id] ? '✓ Task' : 'Task'; tk.title = 'Create a task in the Todo app';
    tk.addEventListener('click', function(e){ e.stopPropagation();
      if (_tasked[t.id] && !confirm('Task already made here. Make another?')) return;
      var name = prompt('Task', 'Email: ' + t.subject + ' (' + t.senderName + ')'); if (!name || !name.trim()) return;
      tk.textContent = '…'; tk.disabled = true;
      createTask(t, name.trim()).then(function(){ tk.textContent = '✓ Task'; tk.className = 'glv-ck on'; tk.disabled = false; })
        .catch(function(){ tk.textContent = '! retry'; tk.disabled = false; });
    });
    acts.append(tk);
    // Draft reply: leaves an instruction for the Email run (EmailNotes). The run writes the draft; you approve it here
    // ("Review reply") before anything is sent. Hidden once a draft is already waiting on this email.
    var rr = _scan.byThread[t.id], nn = _notes[t.id], asked = !!(nn && /draft a reply/i.test(nn.note || ''));
    if (!(rr && rr.draft && (rr.status === 'New' || rr.status === 'Approved'))) {
      var dr = document.createElement('button'); dr.className = 'glv-ck' + (asked ? ' on' : '');
      dr.innerHTML = icT('pen', asked ? 'Draft asked' : 'Draft reply');
      dr.title = asked ? 'Claude drafts this at the next Email run (11a / 2:47p). Tap to change what it should say.' : 'Have Claude draft a reply. Nothing is sent until you approve it.';
      dr.addEventListener('click', function(e){ e.stopPropagation();
        var how = prompt('Draft a reply to ' + t.senderName + '. What should it say? (blank = Claude decides)', asked ? String(nn.note).replace(/^[\s\S]*draft a reply:?\s*/i, '') : '');
        if (how === null) return;
        var ask = 'Draft a reply' + (how.trim() ? ': ' + how.trim() : ''), keep = nn && nn.note && !asked ? nn.note.trim() + '\n' : '';
        dr.textContent = '…'; dr.disabled = true;
        saveNote(t, keep + ask).then(function(){ rebuildList(_listEl); })
          .catch(function(){ dr.textContent = '! retry'; dr.disabled = false; });
      });
      acts.append(dr);
    }
  }
  acts.append(al, arch);
  h.appendChild(acts);

  div.appendChild(h);

  if (_snoozing === t.id) {
    var zr = document.createElement('div'); zr.className = 'glv-zz';
    [['Tomorrow', 1], ['3 days', 3], ['1 week', 7], ['2 weeks', 14], ['1 month', 30]].forEach(function(o){
      var b = document.createElement('button'); b.className = 'glv-ck'; b.textContent = o[0];
      b.addEventListener('click', function(e){ e.stopPropagation(); b.textContent = '…';
        setSnooze(t, wakeAt(o[1])).then(function(){ _snoozing = null; rebuildList(_listEl); })
          .catch(function(){ b.textContent = '! retry'; alert('Snooze not saved (Airtable). Try again.'); });
      });
      zr.appendChild(b);
    });
    div.appendChild(zr);
  }
  if (c.b === 'Z') {
    var zu = snoozedTill(t), zi = document.createElement('div'); zi.className = 'glv-rw glv-zi';
    zi.textContent = 'Back ' + zu.toLocaleDateString(undefined, { weekday: 'short', month: 'numeric', day: 'numeric' });
    div.appendChild(zi);
  }
  if (c.b === 'X') {
    var xu = hiddenTill(t), xi = document.createElement('div'); xi.className = 'glv-rw glv-zi';
    xi.textContent = 'Hidden · back ' + xu.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
    div.appendChild(xi);
  }

  var body = document.createElement('div'); body.className = 'glv-rs';
  body.textContent = showSender ? t.subject : (t.snippet || '');
  div.appendChild(body);

  if (c.summary) {
    var sm = document.createElement('div'); sm.className = 'glv-rsnip sum'; sm.innerHTML = hlText(c.summary);
    div.appendChild(sm);
  }
  if (showSender && t.snippet) {
    var snip = document.createElement('div'); snip.className = 'glv-rsnip'; snip.textContent = t.snippet;
    div.appendChild(snip);
  }
  if (c.advice) {
    var adv = document.createElement('div'); adv.className = 'glv-adv'; adv.textContent = '→ ' + c.advice;
    div.appendChild(adv);
  }

  // Starred → a to-do note you type (saved to Airtable). Any other email shows its note once it has one (e.g. "Draft a reply").
  if (c.b === 'D' || c.b === 'Z' || hasNote(t)) {
    var nt = _notes[t.id]; if (nt && !nt.note) nt = null;
    if (_editing === t.id) {
      var ta = document.createElement('textarea'); ta.className = 'glv-note-in'; ta.rows = 2;
      ta.placeholder = 'To-do for this email… (Enter = save, Esc = cancel)';
      ta.value = _draft;
      ta.addEventListener('click', function(e){ e.stopPropagation(); });
      ta.addEventListener('input', function(){ _draft = ta.value; });
      ta.addEventListener('keydown', function(e){
        if (e.key === 'Escape') { _editing = null; rebuildList(_listEl); }
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commit(); }
      });
      ta.addEventListener('blur', commit);
      function commit() {
        if (_editing !== t.id) return;
        var v = ta.value; _editing = null; ta.disabled = true;
        if (v.trim() === (nt ? nt.note : '')) { rebuildList(_listEl); return; }   // unchanged: keep the Result
        saveNote(t, v).then(function(){ rebuildList(_listEl); })
          .catch(function(){ _editing = t.id; _draft = v; rebuildList(_listEl); alert('Note not saved (Airtable). Try again.'); });
      }
      div.appendChild(ta);
      setTimeout(function(){ if (document.activeElement !== ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } }, 0);
    } else {
      var nb = document.createElement('div'); nb.className = 'glv-note' + (nt ? '' : ' add');
      nb.innerHTML = nt ? icT('pen', nt.note) : icT('plus', 'add to-do note');
      if (nt) { var rs = document.createElement('div'); rs.className = 'glv-note-res'; rs.innerHTML = nt.result ? icT('spark', nt.result) : icT('clock', 'Claude handles this at the next Email run (11a / 2:47p)'); nb.appendChild(rs); }
      nb.addEventListener('click', function(e){ e.stopPropagation(); _editing = t.id; _draft = nt ? nt.note : ''; rebuildList(_listEl); });
      div.appendChild(nb);
    }
  }

  draftBox(t, div);

  // ▸ more: the email's own text, right here.
  var mo = document.createElement('button'); mo.className = 'glv-more'; mo.textContent = _bodies[t.id] ? '▾ less' : '▸ more';
  div.appendChild(mo);
  if (_bodies[t.id]) {
    var bd = document.createElement('div'); bd.className = 'glv-body'; bd.textContent = _bodies[t.id];
    bd.addEventListener('click', function(e){ e.stopPropagation(); });
    div.appendChild(bd);
  }
  mo.addEventListener('click', function(e){
    e.stopPropagation();
    if (_bodies[t.id]) { delete _bodies[t.id]; rebuildList(_listEl); return; }
    mo.textContent = '…';
    apiBody(t.id).then(function(txt){ _bodies[t.id] = (txt || '(no text)').slice(0, 1500); rebuildList(_listEl); })
      .catch(function(){ mo.textContent = '▸ more (failed, tap again)'; });
  });

  // Click → Superhuman (same thread id as Gmail). ✉️ = open in Gmail instead.
  var gm = document.createElement('a'); gm.className = 'glv-gm'; gm.innerHTML = icT('mail', 'Gmail'); gm.title = 'Open in Gmail';
  gm.href = 'https://mail.google.com/mail/u/0/#inbox/' + t.id; gm.target = '_blank'; gm.rel = 'noopener';
  gm.addEventListener('click', function(e){ e.stopPropagation(); });
  mo.after(gm);
  div.title = 'Open in Superhuman';
  div.addEventListener('click', function(){
    if (Date.now() < _quietUntil) return;   // tap landed on a row that just moved in: ignore
    location.href = (IS_PHONE ? SH_URL : SH_APP) + t.id;
  });   // same tab: no blank tab left on phone
  return div;
}

// Archive category: one line per email (sender · subject · date), no groups, so a screen holds many.
function flat(L) { return L === 'N' || (L === 'A' && !_mv); }
function makeSlim(t) {
  var c = t._c || {}, d = document.createElement('div');
  d.className = 'glv-sr'; d.dataset.id = t.id; d.dataset.a = t.id;
  var more = c.summary || t.snippet || '';
  d.title = t.senderEmail + (more ? '\n' + more : '');
  var star = document.createElement('button'); star.className = 'glv-star'; star.textContent = '☆'; star.title = 'Star: this one is real, move it to Starred';
  star.addEventListener('click', function(e){ e.stopPropagation(); t.starred = true; rebuildList(_listEl);
    apiModify(t.id, { addLabelIds: ['STARRED'] }).catch(function(){ t.starred = false; rebuildList(_listEl); }); });
  var b = document.createElement('b'); b.textContent = t.senderName;
  var s = document.createElement('span'); s.className = 's'; s.textContent = t.subject + (more ? ' · ' : '');
  if (more) { var mx = document.createElement(c.summary ? 'em' : 'span'); mx.textContent = more; s.appendChild(mx); }
  var w = document.createElement('span'); w.className = 'glv-rw'; w.textContent = fmtDate(t.date);
  var kp = document.createElement('button'); kp.className = 'glv-ck kp'; kp.textContent = 'Keep'; kp.title = 'Keep: out of this list, never in an Archive all';
  kp.addEventListener('click', function(e){ e.stopPropagation(); toggleKeep(t); rebuildList(_listEl); });
  var ar = document.createElement('button'); ar.className = 'glv-ck'; ar.textContent = '✓'; ar.title = 'Archive';
  ar.addEventListener('click', function(e){ e.stopPropagation(); archiveOne(t, ar); });
  d.append(star, b, s, w, kp, ar);
  d.addEventListener('click', function(){ if (Date.now() < _quietUntil) return; location.href = (IS_PHONE ? SH_URL : SH_APP) + t.id; });
  return d;
}

// ── Rebuild list ───────────────────────────────────────────────────────────────

// Keep the email you're looking at in the same spot when the list redraws (emails still
// loading in above it, or one archived). If the top visible row is gone, the next one takes its place.
function scroller(el) { return el.closest('.pg-panel') || document.scrollingElement; }
// Anchors are everything with data-a: email rows and section/subgroup headers.
// Item just tapped (row button or header): that item (or the one after it, if it moved away)
// stays at the same spot on screen through the redraws that follow.
var _act = null, _quietUntil = 0, _shiftUntil = 0, _down = null, _touchAt = 0;
// An email that changes section (unstarred, always-archive) must not drag the screen along with it.
function secId(el) { var b = el.closest('.glv-bk'); return b ? b.id : ''; }
function markAct(item) {
  var col = item.closest('.glv-col'), all = col ? Array.prototype.slice.call(col.querySelectorAll('[data-a]')) : [item];
  var i = all.indexOf(item), ids = all.slice(i, i + 7).map(function(r){ return { id: r.dataset.a, sec: secId(r) }; });
  _act = { ids: ids, y: item.getBoundingClientRect().top, at: Date.now() };
}
function saveAnchor(sc) {
  var top = sc === document.scrollingElement ? 0 : sc.getBoundingClientRect().top, out = [], seen = {}, vh = window.innerHeight;
  var items = sc.querySelectorAll('[data-a]');
  for (var i = 0; i < items.length; i++) {
    var r = items[i].getBoundingClientRect();
    if (r.bottom <= top + 40 || r.top >= vh) continue;
    seen[items[i].dataset.a] = r.top;
    if (out.length < 6) out.push({ id: items[i].dataset.a, sec: secId(items[i]), off: r.top - top, col: colIdx(items[i]) });
  }
  if (_act && Date.now() - _act.at < 6000)
    return { act: 1, list: _act.ids.map(function(o){ return { id: o.id, sec: o.sec, off: _act.y - top, col: 0 }; }), top: top, y: sc.scrollTop, seen: seen };
  return { list: out, top: top, y: sc.scrollTop, seen: seen };
}
function colIdx(el) { var c = el.closest('.glv-col'); return c ? Array.prototype.indexOf.call(c.parentNode.children, c) : 0; }
function anchorMap(sc) {
  var m = {}; sc.querySelectorAll('[data-a]').forEach(function(el){ m[el.dataset.a] = el; }); return m;
}
function restoreAnchor(sc, a) {
  if (a && a.act) _quietUntil = Date.now() + 700;
  if (!a || !a.list.length) { if (a) sc.scrollTop = a.y; return; }
  var m = anchorMap(sc), hit = false;
  for (var i = 0; i < a.list.length && !hit; i++) {
    if (a.list[i].col !== a.list[0].col) continue;
    var el = m[a.list[i].id];
    if (!el || secId(el) !== a.list[i].sec) continue;
    // a vanished or moved top item → the next one slides into its place
    sc.scrollTop += (el.getBoundingClientRect().top - a.top) - a.list[0].off;
    hit = true;
  }
  if (!hit) sc.scrollTop = a.y;
  // Something on screen moved by itself (emails loading in): a tap right now may be aimed at the old spot.
  if (!a.act) for (var k in a.seen) if (m[k] && Math.abs(m[k].getBoundingClientRect().top - a.seen[k]) > 3) { _shiftUntil = Date.now() + 500; break; }
}

// Finger down: remember what it landed on, and hold background redraws until the screen is calm.
function touched() { _touchAt = Date.now(); }
function listItem(e) { var n = e.target; return n && n.closest ? n.closest('.glv [data-a]') : null; }
document.addEventListener('pointerdown', function(e){ var it = listItem(e); touched(); _down = { k: it ? it.dataset.a : null, at: Date.now() }; }, true);
['touchmove', 'wheel'].forEach(function(n){ document.addEventListener(n, function(){ touched(); _act = null; }, { capture: true, passive: true }); });
document.addEventListener('scroll', touched, { capture: true, passive: true });
// Every tap in the list passes here first. A tap that isn't on what the finger first touched, or
// that lands just after the list moved by itself, is dropped: it would hit the wrong email.
document.addEventListener('click', function(e){
  var it = listItem(e); if (!it) return;
  if (Date.now() < _shiftUntil || (_down && Date.now() - _down.at < 1500 && _down.k !== it.dataset.a)) {
    e.stopPropagation(); e.preventDefault(); return;
  }
  if (!it.dataset.id || e.target.closest('button,textarea')) markAct(it);
}, true);

// ── Left rail: every category, with its count. Tap = open / close it on the right. ──
function closeCat(L) { _expanded['bk-' + L] = false; _pjAll[L] = pj0()[L]; Object.keys(_expanded).forEach(function(k){ if (k.indexOf('pj-' + L + '-') === 0) delete _expanded[k]; }); }
// One category open at a time. Click cycles: open full → groups folded → closed.
function cycleCat(L) {
  if (!isOpen(L)) {
    BUCKETS.forEach(function(b){ if (b[0] !== L && isOpen(b[0])) closeCat(b[0]); });
    _expanded['bk-' + L] = true; setFold(L, true); return true;
  }
  if (!flat(L) && _pjAll[L] === true) { setFold(L, false); return false; }
  closeCat(L); return false;
}
function toggleCat(L) {
  var on = cycleCat(L);
  _act = null;
  rebuildList(_listEl);
  if (on) { var s = document.getElementById('glv-' + L); if (s && s.scrollIntoView) s.scrollIntoView({ block: 'nearest' }); }
}
function buildRail(by) {
  if (!_railEl) return;
  var f = document.createDocumentFragment();
  var hd = document.createElement('div'); hd.className = 'glv-rhd'; hd.textContent = 'Categories'; f.appendChild(hd);
  BUCKETS.forEach(function(bk){
    var L = bk[0], n = (by[L] || []).length, on = isOpen(L);
    var b = document.createElement('button'); b.type = 'button';
    b.className = 'glv-ri r' + L + (on ? ' on' : '') + (n ? '' : ' zero');
    b.innerHTML = '<span class="glv-sl">' + ic(bk[2]) + '</span><span class="glv-rn"></span><i class="glv-sc">' + n + '</i>';
    b.querySelector('.glv-rn').textContent = bk[1];
    b.title = (on ? 'Click: fold groups, then close ' : 'Open ') + bk[1]; b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.addEventListener('click', function(){ toggleCat(L); });
    f.appendChild(b);
  });
  _railEl.replaceChildren(f);
  var bar = _railEl.parentNode && _railEl.parentNode.previousSibling;   // keep the rail just under the sticky bar, however tall it is
  if (bar && bar.offsetHeight) _railEl.style.top = bar.offsetHeight + 'px';
}
var _subT;
function notifySubs() { clearTimeout(_subT); _subT = setTimeout(function(){ _subs.forEach(function(fn){ try { fn(); } catch (e) {} }); }, 250); }

function rebuildList(listEl) {
  if (!listEl) return;
  _listEl = listEl;
  notifySubs();
  if (!_ready && !_error) {
    var hold = document.createElement('div'); hold.className = 'glv-spin';
    hold.textContent = 'Loading inbox…' + (_threads.length ? ' ' + _threads.length : '');
    listEl.replaceChildren(hold); return;
  }
  var frag = document.createDocumentFragment();
  var by = {};
  _threads.forEach(function(t){ t._c = classify(t); (by[t._c.b] = by[t._c.b] || []).push(t); });
  buildRail(by);

  // Only the open categories are drawn, side by side, dealt into columns in rail order.
  // Columns change only when you open or close a category, never when a row is archived.
  var shown = BUCKETS.filter(function(bk){ return isOpen(bk[0]) && by[bk[0]] && by[bk[0]].length; });
  var cols = document.createElement('div'); cols.className = 'glv-cols';
  var cw = listEl.clientWidth || (window.innerWidth - 240);
  var nCol = Math.max(1, Math.min(shown.length, cw >= 1150 ? 3 : cw >= 700 ? 2 : 1)), colEls = [];
  for (var ci = 0; ci < nCol; ci++) { var ce = document.createElement('div'); ce.className = 'glv-col'; colEls.push(ce); cols.appendChild(ce); }
  shown.forEach(function(bk, si){
    var L = bk[0], its = by[L];
    its.sort(function(a, b){ return b.date - a.date; });
    var sec = document.createElement('section'); sec.className = 'glv-bk glv-' + L; sec.id = 'glv-' + L;
    var open = true;   // closed categories live in the rail only
    var sh = document.createElement('div'); sh.className = 'glv-bh'; sh.dataset.a = 'bk-' + L;
    sh.innerHTML = '<span class="glv-sl">' + ic(bk[2]) + '</span><h2></h2><i class="glv-sc">' + its.length + '</i><span class="glv-xi">' + (open ? '▾' : '▸') + '</span>';
    sh.querySelector('h2').textContent = bk[1];
    var go = null, kept = 0;
    // Every category has its own Archive all, in the header and again under the list (Kept never has one).
    // Real-mail categories ask in the middle of the screen, so a double click can't archive them.
    var askEv = function(e){ return REAL[L] || L === 'Z' || L === 'H' ? null : e; };
    if (!_mv && L !== 'K') {
      go = its.filter(function(t){ return !_keep[t.id]; }); kept = its.length - go.length;
      var all = document.createElement('button'); all.className = 'glv-btn glv-aa';
      all.textContent = 'Archive ' + (kept ? go.length + ' (' + kept + ' kept)' : 'all ' + go.length);
      all.disabled = !go.length;
      all.addEventListener('click', function(e){ e.stopPropagation();
        askAt(askEv(e), 'Archive ' + go.length + ' in "' + bk[1] + '"?' + (kept ? ' (' + kept + ' kept stay)' : ''), function(){ archiveThreads(go, all); }); });
      sh.insertBefore(all, sh.querySelector('.glv-xi'));
    }
    if (L === 'N' && window.TE && TE.key && TE.key()) {
      var srt = document.createElement('button'); srt.className = 'glv-btn glv-aa ok';
      srt.innerHTML = _sortQueued ? icT('clock', 'Queued — sorts at 11a / 2:47p') : icT('mail', 'Sort these');
      srt.disabled = !!_sortQueued;
      srt.title = 'Queue an Email run. It sorts up to 100 of these per run (newest first).';
      srt.addEventListener('click', function(e){ e.stopPropagation(); queueSort(srt); });
      sh.insertBefore(srt, sh.querySelector('.glv-xi'));
    }
    if (L === 'D' && open) {
      [[ic('shuffle'), 'shuffle', 'New random order (also happens every time you open the page)'], ['A–Z', 'sender', 'Sort by sender, newest first']].forEach(function(o){
        var b = document.createElement('button'); b.className = 'glv-btn glv-aa glv-fold' + (_dsort === o[1] ? ' on' : '');
        b.innerHTML = o[0]; b.title = o[2];
        b.addEventListener('click', function(e){ e.stopPropagation(); if (o[1] === 'shuffle') _rk = {}; _dsort = o[1];
          try { localStorage.setItem('gl.dsort', _dsort); } catch (x) {} rebuildList(_listEl); });
        sh.insertBefore(b, sh.querySelector('.glv-xi'));
      });
    }
    if (!flat(L) && open) {
      var allOpen = _pjAll[L] === true;
      var fb = document.createElement('button'); fb.className = 'glv-btn glv-aa glv-fold';
      fb.textContent = allOpen ? '⊟' : '⊞'; fb.title = allOpen ? 'Fold all groups here' : 'Unfold all groups here';
      fb.addEventListener('click', function(e){ e.stopPropagation(); setFold(L, !allOpen); rebuildList(_listEl); });
      sh.insertBefore(fb, sh.querySelector('.glv-xi'));
    }
    if (L === 'X') {
      var ua = document.createElement('button'); ua.className = 'glv-btn glv-aa'; ua.innerHTML = icT('eye', 'Unhide all');
      ua.addEventListener('click', function(e){ e.stopPropagation(); its.slice().forEach(function(t){ setHide(t, false); }); rebuildList(_listEl); });
      sh.insertBefore(ua, sh.querySelector('.glv-xi'));
    }
    // Header tap: same cycle as the rail: full → groups folded → closed.
    sh.addEventListener('click', function(){ cycleCat(L); rebuildList(_listEl); });
    sec.appendChild(sh);
    if (open) {
      var list = document.createElement('div'); list.className = 'glv-list';
      if (L === 'N') {
        its.forEach(function(t){ list.appendChild(makeRow(t, true)); });
      } else if (L === 'A' && !_mv) {
        list.className = 'glv-slim';
        // Reads down each column, then on to the next one (A–Z by sender, top to bottom).
        var sw = (shown.length === 1 ? cw : cw / nCol) || 340, sCols = Math.max(1, Math.floor((sw + 8) / 338));
        list.style.gridTemplateColumns = 'repeat(' + sCols + ',minmax(0,1fr))';
        list.style.gridTemplateRows = 'repeat(' + Math.ceil(its.length / sCols) + ',auto)';
        list.style.gridAutoFlow = 'column';
        its.slice().sort(function(a, b){ return a.senderName.toLowerCase().localeCompare(b.senderName.toLowerCase()) || b.date - a.date; })
          .forEach(function(t){ list.appendChild(makeSlim(t)); });
      } else {
        var g = {}, noted = L === 'D' ? its.filter(hasNote) : [];
        its.forEach(function(t){ if (noted.indexOf(t) >= 0) return; var k = t._c.project || 'Other'; (g[k] = g[k] || []).push(t); });
        var mix = L === 'D' && _dsort === 'shuffle';
        Object.keys(g).sort(mix ? function(a, b){ return rk('pj' + a) - rk('pj' + b); } : function(a, b){ return (a === 'Other') - (b === 'Other') || g[b].length - g[a].length || a.localeCompare(b); })
          .forEach(function(k){
            // Project subgroups collapse on click. Starred + Archive: by sender, then newest first.
            var pk = 'pj-' + L + '-' + k, pOpen = _expanded[pk] !== undefined ? _expanded[pk] : _pjAll[L] === true;
            var ph = document.createElement('div'); ph.className = 'glv-pj'; ph.dataset.a = pk; ph.textContent = (pOpen ? '▾ ' : '▸ ') + k + ' ';
            var pi = document.createElement('i'); pi.textContent = g[k].length; ph.appendChild(pi);
            var pgo = _mv ? [] : g[k].filter(function(t){ return !_keep[t.id]; });
            if (pgo.length) {
              var pa = document.createElement('button'); pa.className = 'glv-arch'; pa.textContent = 'Archive all ' + pgo.length;
              pa.title = 'Archive every email in ' + k + ' (Kept ones stay)';
              pa.addEventListener('click', function(e){ e.stopPropagation();
                askAt(e, 'Archive ' + pgo.length + ' in "' + k + '"?', function(){ archiveThreads(pgo, pa); }); });
              ph.appendChild(pa);
            }
            ph.addEventListener('click', function(e){ e.stopPropagation(); _expanded[pk] = !pOpen; rebuildList(_listEl); });
            list.appendChild(ph);
            if (!pOpen) return;
            var rows = g[k].slice();
            if (mix) rows.sort(function(a, b){ return rk(a.id) - rk(b.id); });
            else if (L === 'A' || L === 'D') rows.sort(function(a, b){
              return a.senderName.toLowerCase().localeCompare(b.senderName.toLowerCase()) || b.date - a.date;
            });
            if (_mv && L === 'A') {
              // Month view, Archive: one line per sender, folded; tap to see that sender's emails.
              var bs = {}, order = [];
              rows.forEach(function(t){ var e = (t.senderEmail || t.senderName || '').toLowerCase(); if (!bs[e]) { bs[e] = []; order.push(e); } bs[e].push(t); });
              order.forEach(function(e){
                var ts = bs[e];
                if (ts.length === 1) { list.appendChild(makeRow(ts[0], true)); return; }
                var sk = 'sd-' + pk + '-' + e, sOpen = !!_expanded[sk];
                var sd = document.createElement('div'); sd.className = 'glv-sd'; sd.dataset.a = sk;
                sd.innerHTML = '<span class="glv-sdx">' + (sOpen ? '▾' : '▸') + '</span><b></b><i>' + ts.length + '</i><span class="glv-sds"></span>';
                sd.querySelector('b').textContent = ts[0].senderName || e;
                sd.querySelector('.glv-sds').textContent = ts[0].subject || '';
                sd.addEventListener('click', function(ev){ ev.stopPropagation(); _expanded[sk] = !sOpen; rebuildList(_listEl); });
                list.appendChild(sd);
                if (sOpen) ts.forEach(function(t){ list.appendChild(makeRow(t, true)); });
              });
            } else rows.forEach(function(t){ list.appendChild(makeRow(t, true)); });
            if (pgo.length > 3) list.appendChild(bottomArchive(pk, 'Archive all ' + pgo.length + ' · ' + k, 'Archive ' + pgo.length + ' in "' + k + '"?', pgo));
          });
        // Starred with a note: own group at the bottom, folded like the others, each row shows Claude's status.
        if (noted.length) {
          var nk = 'pj-D-__notes', nOpen = _expanded[nk] !== undefined ? _expanded[nk] : _pjAll.D === true;
          var nh = document.createElement('div'); nh.className = 'glv-pj'; nh.dataset.a = nk; nh.textContent = (nOpen ? '▾ ' : '▸ ') + 'With notes · Claude status ';
          var ni = document.createElement('i'); ni.textContent = noted.length; nh.appendChild(ni);
          nh.addEventListener('click', function(e){ e.stopPropagation(); _expanded[nk] = !nOpen; rebuildList(_listEl); });
          list.appendChild(nh);
          if (nOpen) noted.forEach(function(t){ list.appendChild(makeRow(t, true)); });
        }
      }
      sec.appendChild(list);
      if (go && go.length > 1) {
        var bb = document.createElement('button'); bb.className = 'glv-btn glv-ab'; bb.dataset.a = 'ab-bk-' + L;
        bb.textContent = 'Archive ' + (kept ? go.length + ' (' + kept + ' kept)' : 'all ' + go.length) + ' · ' + bk[1];
        bb.addEventListener('click', function(e){ e.stopPropagation();
          askAt(askEv(e), 'Archive ' + go.length + ' in "' + bk[1] + '"?' + (kept ? ' (' + kept + ' kept stay)' : ''), function(){ archiveThreads(go, bb); }); });
        sec.appendChild(bb);
      }
    }
    if (L === 'A' && !_mv && shown.length === 1) colEls[0].classList.add('wide');
    colEls[si % nCol].appendChild(sec);
  });
  if (_runBtn) { var rq = _mv ? 0 : runQueue().length; _runBtn.innerHTML = '▸ Reply run' + (rq ? ' · ' + rq : ''); _runBtn.disabled = !rq; }
  if (!_runTried && !_mv && _threads.length) {   // came back from Superhuman mid-run: carry on at the same email
    _runTried = true;
    try { var rs = JSON.parse(sessionStorage.getItem('gl.run') || 'null'); if (rs && Date.now() - rs.at < 30 * 60e3) setTimeout(function(){ runOpen(rs.id); }, 0); } catch (e) {}
  }
  frag.appendChild(cols);
  if (!shown.length && _threads.length && !_loading) {
    var pick = document.createElement('div'); pick.className = 'glv-pick';
    pick.textContent = 'All categories are closed. Pick one on the left.';
    frag.appendChild(pick);
  }

  if (_loading) {
    var n = _threads.length, est = _total || 0;
    var pct = est > 0 ? Math.round(n / est * 100) : 0;
    var spin = document.createElement('div'); spin.className = 'glv-spin';
    spin.textContent = n ? ('Loading… ' + n + (est?' of '+est:'') + (pct?' ('+pct+'%)':'')) : 'Loading inbox…';
    frag.appendChild(spin);
  } else if (_threads.length === 0 && !_error) {
    var empty = document.createElement('div'); empty.className = 'glv-empty';
    empty.textContent = 'Inbox zero';
    frag.appendChild(empty);
  }

  var sc = scroller(listEl), anc = saveAnchor(sc);
  listEl.replaceChildren(frag);
  restoreAnchor(sc, anc);
}

// ── Reply run ──────────────────────────────────────────────────────────────────
// The real mail, one email on screen at a time, so answering moves as fast as archiving junk.
// Order: drafts waiting for your Approve, then Reply, Don't miss, Starred. Emails Claude is already working on are left out.
// Nothing is sent from here: a reply is an instruction for the Email run (rule 20), or an Approve of its draft.
var _run = null, _runBody = {}, _runBtn = null, _runTried = false;
function byId(id) { for (var i = 0; i < _threads.length; i++) if (_threads[i].id === id) return _threads[i]; return null; }
function draftReady(t) { var r = _scan.byThread[t.id]; return r && r.rid && r.status === 'New' && r.draft ? r : null; }
function runQueue() {
  var ready = [], rest = [], ord = { C: 0, B: 1, D: 2 };
  _threads.forEach(function(t){
    var c = t._c || classify(t), r = _scan.byThread[t.id], n = _notes[t.id];
    if (c.b === 'X' || c.b === 'Z' || (r && r.status === 'Approved')) return;
    if (draftReady(t)) { ready.push(t); return; }
    var b = c.b === 'H' && t.starred ? 'D' : c.b;
    if (!REAL[b]) return;
    if (n && n.note && !/^\?/.test(n.result || '')) return;   // Claude has it; a "?" means it needs your answer
    t._rb = b; rest.push(t);
  });
  rest.sort(function(a, b){ return ord[a._rb] - ord[b._rb] || (a._rb === 'D' ? rk(a.id) - rk(b.id) : b.date - a.date); });
  return ready.concat(rest).map(function(t){ return t.id; });
}
function runOpen(startId) {
  if (_run || _mv) return;
  var q = runQueue(), i = startId ? q.indexOf(startId) : 0;
  if (startId && i < 0) { try { sessionStorage.removeItem('gl.run'); } catch (e) {} return; }
  var el = document.createElement('div'); el.id = 'glv-run'; document.body.appendChild(el);
  _run = { q: q, i: i, n: 0, el: el, snz: false, msg: '' };
  document.addEventListener('keydown', runKey, true);
  runDraw();
}
function runClose() {
  if (!_run) return;
  document.removeEventListener('keydown', runKey, true); _run.el.remove(); _run = null;
  try { sessionStorage.removeItem('gl.run'); } catch (e) {}
  rebuildList(_listEl);
}
function runStep(d) { var R = _run; R.i = Math.max(0, Math.min(R.q.length, R.i + d)); R.snz = false; R.msg = ''; runDraw(); }
function runDone() { var R = _run; R.q.splice(R.i, 1); R.n++; R.snz = false; R.msg = ''; bump('real'); runDraw(); rebuildList(_listEl); }
// One action on the current email: wait for it to save, then on to the next.
function runAct(p) {
  var R = _run; R.el.classList.add('busy');
  p.then(function(){ if (_run !== R) return; R.el.classList.remove('busy'); runDone(); })
   .catch(function(){ if (_run !== R) return; R.el.classList.remove('busy'); R.msg = 'Not saved. Try again.'; runDraw(); });
}
function runTell(t, text, reply) {
  var n = _notes[t.id], old = n && n.note ? n.note.trim() + '\n' : '';
  if (!reply && !text.trim()) return;
  runAct(saveNote(t, old + (reply ? 'Draft a reply' + (text.trim() ? ': ' + text.trim() : '') : text.trim())));
}
function runApprove(t, r, ta, to) {
  var v = ta.value.trim(), list = ''; if (!v) { _run.msg = 'Draft is empty.'; return runDraw(); }
  if (to) {
    var L = to.value.split(',').map(function(x){ return x.trim(); }).filter(Boolean);
    if (!L.length || !L.every(function(x){ return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x); })) { _run.msg = 'Check the forward address.'; return runDraw(); }
    list = L.join(', ');
  }
  runAct(approveDraft(t, r, v, list));
}
var RUN_ACTS = {
  open: function(t){ _run.msg = 'Opened in Superhuman. When you are back: E archive, S unstar, J next.'; runDraw(); location.href = (IS_PHONE ? SH_URL : SH_APP) + t.id; },
  snooze: function(t){ if (t.starred && hasKey()) { _run.snz = !_run.snz; runDraw(); } else { setHide(t, true); runDone(); } },
  task: function(t){
    var name = prompt('Task', 'Email: ' + t.subject + ' (' + t.senderName + ')'); if (!name || !name.trim()) return;
    createTask(t, name.trim()).then(function(){ if (_run) { _run.msg = '✓ Task made. E archive, J next.'; runDraw(); } })
      .catch(function(){ if (_run) { _run.msg = 'Task not saved. Try again.'; runDraw(); } });
  },
  unstar: function(t){ if (!t.starred) return; runAct(apiModify(t.id, { removeLabelIds: ['STARRED'] }).then(function(){ t.starred = false; })); },
  archive: function(t){ runAct(apiModify(t.id, { removeLabelIds: ['INBOX'] }).then(function(){ _threads = _threads.filter(function(x){ return x.id !== t.id; }); })); }
};
function runKey(e) {
  var R = _run; if (!R || document.getElementById('glv-ask')) return;
  var ae = document.activeElement, typing = ae && /INPUT|TEXTAREA/.test(ae.tagName);
  if (typing) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); ae.blur(); } return; }
  if (e.metaKey || e.ctrlKey || e.altKey || R.el.classList.contains('busy')) return;
  var t = byId(R.q[R.i]), k = e.key.length === 1 ? e.key.toLowerCase() : e.key, hit = true;
  if (k === 'Escape') runClose();
  else if (k === 'j' || k === 'ArrowRight' || k === 'n' || k === ' ') runStep(1);
  else if (k === 'k' || k === 'ArrowLeft') runStep(-1);
  else if (!t) hit = false;
  else if (R.snz && /^[1-5]$/.test(k)) runAct(setSnooze(t, wakeAt([1, 3, 7, 14, 30][k - 1])));
  else if (k === 'r') { var box = R.el.querySelector('.glv-note-in'); if (box) box.focus(); }
  else if (k === 'a' && draftReady(t)) { var ok = R.el.querySelector('.glr-ok'); if (ok) ok.click(); }
  else if (k === 'o' || k === 'Enter') RUN_ACTS.open(t);
  else if (k === 'h') RUN_ACTS.snooze(t);
  else if (k === 't' && hasKey()) RUN_ACTS.task(t);
  else if (k === 's') RUN_ACTS.unstar(t);
  else if (k === 'e') RUN_ACTS.archive(t);
  else hit = false;
  if (hit) { e.preventDefault(); e.stopPropagation(); }
}
function runDraw() {
  var R = _run; if (!R) return;
  while (R.i < R.q.length && !byId(R.q[R.i])) R.q.splice(R.i, 1);   // gone from the inbox meanwhile
  var t = byId(R.q[R.i]), el = R.el, left = R.q.length - R.i;
  function mk(tag, cls, txt) { var x = document.createElement(tag); if (cls) x.className = cls; if (txt != null) x.textContent = txt; return x; }
  function btn(label, key, fn, cls) {
    var b = mk('button', 'glv-btn' + (cls ? ' ' + cls : ''), label); if (key) b.appendChild(mk('i', '', key));
    b.addEventListener('click', fn); return b;
  }
  var card = mk('div', 'glr-card'), top = mk('div', 'glr-top');
  top.append(btn('✕ Close', 'esc', runClose), mk('b', '', R.n + ' done · ' + left + ' to go'));
  var sc = mk('span', 'glv-chip'); sc.innerHTML = scoreText(); top.appendChild(sc);
  var bar = mk('div', 'glr-bar'), fill = mk('i'); fill.style.width = (R.n + left ? Math.round(R.n / (R.n + R.q.length) * 100) : 100) + '%'; bar.appendChild(fill);
  card.append(top, bar);
  try { if (t) sessionStorage.setItem('gl.run', JSON.stringify({ id: t.id, at: Date.now() })); else sessionStorage.removeItem('gl.run'); } catch (e) {}

  if (!t) {   // end of the queue: now the junk, in one press
    var end = mk('div', 'glr-end'), junk = _threads.filter(function(x){ return (x._c || {}).b === 'A' && !_keep[x.id]; });
    end.append(mk('h2', '', R.n ? R.n + ' real ' + (R.n === 1 ? 'email' : 'emails') + ' handled' : 'Nothing waiting on you'),
               mk('p', '', R.q.length ? R.q.length + ' skipped. ← goes back to them.' : 'The real mail is clear.'));
    var ea = mk('div', 'glr-acts'); ea.style.justifyContent = 'center';
    if (junk.length) {
      var jb = btn('Archive all ' + junk.length + ' in Archive', '', function(e){ askAt(e, 'Archive ' + junk.length + ' in "Archive"?', function(){ archiveThreads(junk, jb).then(runDraw); }); });
      ea.appendChild(jb);
    }
    ea.appendChild(btn('Done', 'esc', runClose, 'ok'));
    end.appendChild(ea); card.appendChild(end); el.replaceChildren(card); return;
  }

  var c = t._c || classify(t), r = _scan.byThread[t.id], n = _notes[t.id], dr = draftReady(t);
  var name = (BUCKETS.filter(function(b){ return b[0] === c.b; })[0] || [])[1] || '';
  card.appendChild(mk('div', 'glr-cat', (dr ? 'Draft ready · ' : '') + name + (c.project ? ' · ' + c.project : '')));
  var from = mk('div', 'glr-from', (t.youLast ? 'You · ' : '') + t.senderName); from.appendChild(mk('span', '', t.senderEmail + ' · ' + fmtDate(t.date) + (t.msgCount > 1 ? ' · ' + t.msgCount + ' messages' : '')));
  card.append(from, mk('div', 'glr-sub', t.subject));
  if (c.summary) { var sm = mk('div', 'glr-sum'); sm.innerHTML = hlText(c.summary); card.appendChild(sm); }
  if (c.advice) card.appendChild(mk('div', 'glr-adv', '→ ' + c.advice));
  if (n && n.note) { var nb = mk('div', 'glv-note', n.note); if (n.result) nb.appendChild(mk('div', 'glv-note-res', n.result)); card.appendChild(nb); }
  if (r && r.question && !dr) card.appendChild(mk('div', 'glr-adv', '? ' + r.question));

  var body = mk('div', 'glr-body', _runBody[t.id] || 'Loading the email…'); card.appendChild(body);
  if (!_runBody[t.id]) apiBody(t.id).then(function(txt){ _runBody[t.id] = (txt || '(no text)').slice(0, 6000); if (_run && byId(_run.q[_run.i]) === t) body.textContent = _runBody[t.id]; })
    .catch(function(){ body.textContent = t.snippet || '(could not load the email)'; });

  var acts = mk('div', 'glr-acts');
  if (dr) {
    card.appendChild(mk('div', 'glr-lb', dr.forwardTo ? 'Forward to (not a reply):' : 'Reply in thread to ' + t.senderName + '. Edit if needed.'));
    var to = null;
    if (dr.forwardTo) { to = mk('input', 'glv-note-in'); to.type = 'text'; to.value = dr.editTo !== undefined ? dr.editTo : dr.forwardTo; to.addEventListener('input', function(){ dr.editTo = to.value; }); card.appendChild(to); }
    var ta = mk('textarea', 'glv-note-in'); ta.rows = 6; ta.value = dr.edit !== undefined ? dr.edit : dr.draft;
    ta.addEventListener('input', function(){ dr.edit = ta.value; });
    ta.addEventListener('keydown', function(e){ if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); runApprove(t, dr, ta, to); } });
    card.appendChild(ta);
    acts.appendChild(btn(dr.forwardTo ? 'Approve & forward' : 'Approve & send', 'A', function(){ runApprove(t, dr, ta, to); }, 'ok glr-ok'));
  } else if (hasKey()) {
    card.appendChild(mk('div', 'glr-lb', 'What should the reply say? A few words is enough. Claude writes it, you approve it here later.'));
    var say = mk('textarea', 'glv-note-in'); say.rows = 2; say.placeholder = 'e.g. yes, Thursday works · no, send a revised number · (blank = Claude decides)';
    say.addEventListener('keydown', function(e){
      if (e.key !== 'Enter' || e.shiftKey) return;
      e.preventDefault(); runTell(t, say.value, !e.altKey);
    });
    card.appendChild(say);
    acts.appendChild(btn('Claude drafts it', 'R then ↵', function(){ runTell(t, say.value, true); }, 'ok'));
    acts.appendChild(btn('Other instruction', '⌥↵', function(){ if (!say.value.trim()) { say.focus(); return; } runTell(t, say.value, false); }));
  }
  acts.appendChild(btn('Reply myself', 'O', function(){ RUN_ACTS.open(t); }));
  acts.appendChild(btn(t.starred && hasKey() ? 'Snooze' : 'Hide 24h', 'H', function(){ RUN_ACTS.snooze(t); }));
  if (hasKey()) acts.appendChild(btn(_tasked[t.id] ? '✓ Task' : 'Task', 'T', function(){ RUN_ACTS.task(t); }));
  if (t.starred) acts.appendChild(btn('Unstar', 'S', function(){ RUN_ACTS.unstar(t); }));
  acts.appendChild(btn('Archive', 'E', function(){ RUN_ACTS.archive(t); }));
  if (R.i > 0) acts.appendChild(btn('← Back', 'K', function(){ runStep(-1); }));
  acts.appendChild(btn('Skip →', 'J', function(){ runStep(1); }));
  card.appendChild(acts);
  if (R.snz) {
    var zr = mk('div', 'glr-acts');
    [['Tomorrow', 1], ['3 days', 3], ['1 week', 7], ['2 weeks', 14], ['1 month', 30]].forEach(function(o, i){
      zr.appendChild(btn(o[0], String(i + 1), function(){ runAct(setSnooze(t, wakeAt(o[1]))); }));
    });
    card.appendChild(zr);
  }
  card.appendChild(mk('div', 'glr-msg', R.msg));
  el.replaceChildren(card); el.scrollTop = 0;
}

// ── Screens ────────────────────────────────────────────────────────────────────

// Phone, not connected yet: one box to paste the 📱 link from the Mac.
function buildPhoneScreen(host) {
  host.innerHTML = '';
  var wrap = document.createElement('div'); wrap.className = 'glv glv-connect';
  wrap.innerHTML = '<div class="glv-be" style="border:0;margin-top:0">' +
    '<b>Connect this phone</b><ol>' +
    '<li>On your Mac: Live Gmail → <b>📱 Link for other devices</b> → text it to yourself.</li>' +
    '<li>Here: press and hold the link in Messages → <b>Copy</b>.</li>' +
    '<li>Paste it below → Connect.</li></ol>' +
    '<input id="glv-pl" type="text" placeholder="https://gse281.github.io/task-board/email.html#gb=…"> ' +
    '<button id="glv-pl-go" class="glv-btn ok">Connect</button><div id="glv-pl-msg"></div></div>';
  wrap.querySelector('#glv-pl-go').addEventListener('click', function(){
    var v = wrap.querySelector('#glv-pl').value.trim();
    if (applySetupLink(v)) location.reload();
    else wrap.querySelector('#glv-pl-msg').textContent = 'That is not the full link. Copy the whole thing (it has #gb= in it).';
  });
  host.appendChild(wrap);
}

function buildSetupScreen(host) {
  host.innerHTML = '';
  var wrap = document.createElement('div'); wrap.className = 'glv';
  var d = document.createElement('div'); d.className = 'glv-setup';
  d.innerHTML = [
    '<h3>Live Gmail</h3>',
    '<p>Paste your Google OAuth 2.0 Client ID to connect.</p>',
    '<p>Need one? <a href="https://console.cloud.google.com/apis/credentials" target="_blank">Google Cloud → Credentials</a>',
    ' → Create OAuth client → Web application',
    ' → Authorized JS origin: <code>https://gse281.github.io</code></p>',
    '<label style="display:block;font-size:11px;color:#8aa6af;margin-bottom:5px">OAuth Client ID</label>',
    '<input id="glv-cid" type="text" placeholder="….apps.googleusercontent.com">',
    '<button id="glv-cid-save" class="glv-btn ok" style="margin-top:10px">Save & Connect</button>',
    '<p style="color:#2a4a5a;font-size:11px;margin-top:14px">Add yourself under OAuth consent screen → Audience as a test user.</p>'
  ].join('');
  wrap.appendChild(d); host.appendChild(wrap);
  wrap.querySelector('#glv-cid-save').addEventListener('click', function() {
    var cid = wrap.querySelector('#glv-cid').value.trim(); if (!cid) return;
    _cfg.gmailClientId = cid;
    try { var c = JSON.parse(localStorage.getItem('tb.cfg')||'{}'); c.gmailClientId = cid; localStorage.setItem('tb.cfg', JSON.stringify(c)); } catch(e) {}
    _gisClient = null; _authed = false; mount(host, _cfg);
  });
}

function buildConnectScreen(host) {
  host.innerHTML = '';
  var wrap = document.createElement('div'); wrap.className = 'glv';
  var d = document.createElement('div'); d.className = 'glv-connect';
  var btn = document.createElement('button'); btn.className = 'glv-btn ok';
  btn.style.cssText = 'font-size:14px;padding:0 24px;height:38px';
  btn.textContent = 'Sign in with Google';
  btn.addEventListener('click', function() {
    btn.textContent = 'Opening…'; btn.disabled = true;
    signIn().then(function(tok) {
      if (tok) loadPage(true);
      else { btn.textContent = 'Sign in with Google'; btn.disabled = false; }
    });
  });
  var note = document.createElement('p');
  note.textContent = 'Sign-in lasts ~1 hour. To stay signed in for good, set up the backend below (once).';
  if (IS_PHONE) btn.style.display = 'none';
  if (IS_PHONE) note.innerHTML = '<b style="color:#e0a458">On your phone? Don\'t sign in here.</b> On your Mac, open Live Gmail → <b>📱 Link for other devices</b>, send the link to yourself and open it here.';

  // Stay-signed-in setup: a tiny Apps Script web app in your own Google account.
  var key = backendKey() || newKey();
  var code = "var KEY = '" + key + "';\n" +
    "function doPost(e) {\n" +
    "  var b = {}; try { b = JSON.parse(e.postData.contents); } catch (x) {}\n" +
    "  var out = b.k === KEY ? { access_token: ScriptApp.getOAuthToken(), expires_in: 900 } : { error: 'denied' };\n" +
    "  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);\n" +
    "}\n";
  var manifest = JSON.stringify({
    timeZone: 'America/New_York', runtimeVersion: 'V8', exceptionLogging: 'STACKDRIVER',
    oauthScopes: [SCOPE],
    dependencies: { enabledAdvancedServices: [{ userSymbol: 'Gmail', serviceId: 'gmail', version: 'v1' }] },
    webapp: { executeAs: 'USER_DEPLOYING', access: 'ANYONE_ANONYMOUS' }
  }, null, 2);

  var be = document.createElement('div'); be.className = 'glv-be';
  be.innerHTML = [
    '<b>Stay signed in — one-time setup (~3 min)</b>',
    '<ol>',
    '<li>Open <a href="https://script.google.com/home/projects/create" target="_blank">script.google.com → New project</a>.</li>',
    '<li>Select all the code there, delete it, then <button class="glv-btn" data-copy="code">Copy code</button> and paste.</li>',
    '<li>⚙︎ Project Settings → tick <i>Show "appsscript.json"</i>. Back in Editor open <code>appsscript.json</code>, select all, ',
    '<button class="glv-btn" data-copy="manifest">Copy settings</button> and paste. Save (⌘S).</li>',
    '<li>Deploy → New deployment → ⚙︎ type <b>Web app</b> → Execute as <b>Me</b>, Who has access <b>Anyone</b> → Deploy.</li>',
    '<li>Authorize access → pick your account → <i>Advanced</i> → <i>Go to … (unsafe)</i> → Allow. It\'s your own script.</li>',
    '<li>Copy the <b>Web app URL</b> (ends in <code>/exec</code>) and paste here:</li>',
    '</ol>',
    '<input id="glv-bk" type="text" placeholder="https://script.google.com/macros/s/…/exec"> ',
    '<button id="glv-bk-save" class="glv-btn ok">Save & connect</button>',
    '<div id="glv-bk-msg"></div>'
  ].join('');
  be.querySelector('#glv-bk').value = (_cfg && _cfg.gmailBackend) || '';
  if (_error && _error !== 'auth') be.querySelector('#glv-bk-msg').textContent = _error;
  be.querySelectorAll('[data-copy]').forEach(function(b) {
    b.addEventListener('click', function() {
      navigator.clipboard.writeText(b.dataset.copy === 'code' ? code : manifest);
      var t = b.textContent; b.textContent = '✓ Copied'; setTimeout(function(){ b.textContent = t; }, 1500);
    });
  });
  be.querySelector('#glv-bk-save').addEventListener('click', function() {
    var u = be.querySelector('#glv-bk').value.trim();
    var msg = be.querySelector('#glv-bk-msg');
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(u)) {
      msg.textContent = 'That is not a Web app URL. It starts with https://script.google.com/macros/s/ and ends with /exec.';
      return;
    }
    saveBackend(u, key); _token = null; _authed = false; _error = null; clearToken();
    msg.textContent = 'Connecting…';
    backendToken().then(function(tok) {
      if (tok) loadPage(true); else msg.textContent = _error || 'Could not connect';
    });
  });

  if (IS_PHONE && !_error) be.style.display = 'none';   // phones connect via the Mac's 📱 link
  d.append(btn, note, be); wrap.appendChild(d); host.appendChild(wrap);
}

function buildPanel(host) {
  var sc = scroller(host), anc = saveAnchor(sc);
  host.innerHTML = '';
  var wrap = document.createElement('div'); wrap.className = 'glv';

  // Sticky bar
  var bar = document.createElement('div'); bar.className = 'glv-bar';

  var refreshBtn = document.createElement('button'); refreshBtn.className = 'glv-btn';
  refreshBtn.innerHTML = icT('refresh', 'Refresh');
  refreshBtn.addEventListener('click', function() {
    _mv = null; _expanded = {}; _pjAll = pj0(); _scan.loaded = false;   // back to the opening view: only Reply unfolded
    loadScan().then(function(){ rebuildList(_listEl); }); loadFlags().catch(function(){}).then(function(){ rebuildList(_listEl); }); loadPage(true);
  });
  bar.appendChild(refreshBtn);

  // Reply run: the real mail (drafts to approve, Reply, Don't miss, Starred), one at a time.
  var runBtn = document.createElement('button'); runBtn.className = 'glv-btn ok glv-go'; runBtn.textContent = '▸ Reply run';
  runBtn.title = 'The real emails, one at a time: say what to answer, approve, snooze or archive. Keyboard-first.';
  runBtn.addEventListener('click', function(){ runOpen(); });
  _runBtn = runBtn; bar.appendChild(runBtn);

  // Master: close / open every category.
  var anyOpen = BUCKETS.some(function(b){ return isOpen(b[0]); });
  var mb = document.createElement('button'); mb.className = 'glv-btn';
  mb.textContent = anyOpen ? '⊟ Close' : '⊞ Reply';
  mb.addEventListener('click', function(){
    if (anyOpen) BUCKETS.forEach(function(b){ closeCat(b[0]); }); else cycleCat('C');
    redraw();
  });
  bar.appendChild(mb);

  if (backendUrl() && !IS_PHONE) {
    var devBtn = document.createElement('button'); devBtn.className = 'glv-btn';
    devBtn.innerHTML = icT('phone', 'Link for other devices');
    devBtn.title = 'Open this link once on your phone/other computer to connect it. It holds your keys — only send it to yourself.';
    devBtn.addEventListener('click', function() {
      var at = window.TE && TE.key && TE.key();
      var link = location.origin + location.pathname + '#gb=' + encodeURIComponent(backendUrl()) + '&k=' + backendKey() +
                 (at ? '&at=' + encodeURIComponent(at) : '') +
                 (_cfg.gmailClientId ? '&cid=' + encodeURIComponent(_cfg.gmailClientId) : '');
      navigator.clipboard.writeText(link); devBtn.textContent = '✓ Copied — open it on the other device';
      setTimeout(function(){ devBtn.innerHTML = icT('phone', 'Link for other devices'); }, 2500);
    });
    bar.appendChild(devBtn);
  }

  // Chips: total + unread count
  var chips = document.createElement('div'); chips.className = 'glv-chips';
  if (_total != null) {
    var c1 = document.createElement('span'); c1.className = 'glv-chip';
    c1.innerHTML = ic('inbox') + ' <b>' + Math.max(_total, _threads.length) + '</b>' + (IS_PHONE ? '' : (_mv ? ' in ' + _mv.name : ' in inbox'));
    chips.appendChild(c1);
  }
  if (!_monTried && (_authed || backendUrl())) { _monTried = true; loadMonth(); }
  if (_mon) {
    var mo = document.createElement('button'); mo.type = 'button'; mo.className = 'glv-mon' + (_mv ? ' on' : '');
    mo.textContent = (_mv ? '← Inbox · ' : '▦ ') + _mon.name + ' · ' + _mon.count.toLocaleString();
    mo.title = _mv ? 'Back to the inbox' : 'Review ' + _mon.name + ' mail by category';
    mo.addEventListener('click', toggleMonth);
    chips.appendChild(mo);
  }
  var sc2 = document.createElement('span'); sc2.className = 'glv-chip'; sc2.id = 'glv-score'; sc2.innerHTML = scoreText();
  sc2.title = 'Today on this device: real emails handled in the Reply run, and junk archived';
  chips.appendChild(sc2);
  bar.appendChild(chips);   // the per-category counts are in the rail on the left

  var st = document.createElement('div'); st.className = 'glv-st';
  if (_loading) {
    st.innerHTML = '<span class="glv-run">Loading… ' + _threads.length + (_total?' of '+_total:'') + ' loaded</span>';
  } else if (_error === 'busy') {
    st.innerHTML = '<span class="glv-run">' + _threads.length + ' of ' + (_total || '?') + ' loaded · Gmail per-minute limit hit, continuing in 1 min (next time it\'s instant — cached)</span>';
  } else if (_error && _error !== 'auth') {
    st.innerHTML = '<span style="color:#e5533a">' + _error + '</span> ';
    var rb = document.createElement('button'); rb.className = 'glv-btn'; rb.textContent = 'Retry';
    rb.addEventListener('click', function(){ loadPage(true); });
    st.appendChild(rb);
  } else if (_threads.length) {
    st.textContent = (IS_PHONE ? _threads.length + ' loaded' : _threads.length + ' of ' + Math.max(_total || 0, _threads.length) + ' loaded') + (_scan.loaded ? '' : ' · sorting by sender only (no Airtable key)') + ' ';
    if (_nextPage) {
      var lm = document.createElement('button'); lm.className = 'glv-btn'; lm.textContent = 'Load more';
      lm.addEventListener('click', function(){ loadPage(false); });
      st.appendChild(lm);
    }
  }
  bar.appendChild(st);

  var list = document.createElement('div'); list.className = 'glv-list'; list.style.marginTop = '0';
  _listEl = list;
  var rail = document.createElement('nav'); rail.className = 'glv-rail'; rail.setAttribute('aria-label', 'Categories');
  _railEl = rail;
  var main = document.createElement('div'); main.className = 'glv-main';
  main.append(rail, list);

  wrap.append(bar, main);
  host.appendChild(wrap);
  rebuildList(list);
  restoreAnchor(sc, anc);
}

// ── Redraw ─────────────────────────────────────────────────────────────────────

var _held;
function redraw() {
  if (!_host) return;
  var ae = document.activeElement, typing = ae && ae.classList && ae.classList.contains('glv-dr-in');
  var wait = _listEl ? (typing ? 1500 : _touchAt + 1200 - Date.now()) : 0;   // finger busy or typing a draft: redraw once it's calm
  clearTimeout(_held);
  if (wait > 0) { _held = setTimeout(redraw, wait); return; }
  if (IS_PHONE && !backendUrl())     { buildPhoneScreen(_host); return; }
  if (!_cfg || (!_cfg.gmailClientId && !backendUrl())) { buildSetupScreen(_host); return; }
  if (_error === 'auth')            { buildConnectScreen(_host); return; }
  if (!_authed && !_loading)        { buildConnectScreen(_host); return; }
  buildPanel(_host);
}

// ── Mount ──────────────────────────────────────────────────────────────────────

function mount(host, cfg) {
  addCss(); _cfg = cfg; _host = host;
  if (_linkBackend) cfg.gmailBackend = _linkBackend;
  if (_linkApiKey && !cfg.apiKey) cfg.apiKey = _linkApiKey;
  loadScan().then(function(){ if (!_scan.loaded) arrived('notes'); arrived('scan'); if (_scan.loaded && _listEl) redraw(); });
  loadFlags().catch(function(){}).then(function(){ arrived('flags'); if (_ready) rebuildList(_listEl); });
  setTimeout(function(){ arrived('all'); }, 10000);   // something slow or down: show what we have

  if (IS_PHONE && !backendUrl()) { buildPhoneScreen(host); return; }
  if (!cfg.gmailClientId && !backendUrl()) { buildSetupScreen(host); return; }

  if (_authed && _token && Date.now() < _exp) {
    loadPage(true); return;
  }

  host.innerHTML = '<div class="glv"><div class="glv-spin">Connecting…</div></div>';

  // Backend mode: no Google popup at all.
  if (backendUrl()) {
    backendToken().then(function(tok) {
      if (tok) loadPage(true);
      else buildConnectScreen(host);
    });
    return;
  }

  (function waitGIS() {
    if (typeof google === 'undefined' || !google.accounts || !google.accounts.oauth2) {
      return setTimeout(waitGIS, 150);
    }
    ensureGISClient();
    silentRefresh().then(function(tok) {
      if (tok) { _authed = true; loadPage(true); }
      else buildConnectScreen(host);
    });
  })();
}

// Width only: iPhone Safari fires resize when its address bar slides during a scroll.
var _rz, _rw = window.innerWidth; window.addEventListener('resize', function(){ if (window.innerWidth === _rw) return; _rw = window.innerWidth; clearTimeout(_rz); _rz = setTimeout(function(){ rebuildList(_listEl); }, 200); });

// What the Scan tab needs to match itself to this inbox: every loaded thread with the category it sits in here.
// complete = the whole inbox is in, so "not in this list" really means "no longer in the inbox".
function snapshot() {
  return {
    connected: !!(_authed || backendUrl()),
    complete: !_mv && _ready && _authed && !_loading && !_nextPage && !_error && _total != null,   // month view: Scan keeps seeing the inbox, never the month
    total: Math.max(_mv ? _mv.stash.total || 0 : _total || 0, (_mv ? _mv.stash.threads : _threads).length), loaded: (_mv ? _mv.stash.threads : _threads).length,
    threads: (_mv ? _mv.stash.threads : _threads).map(function(t){
      var c = t._c || classify(t);
      return { id: t.id, b: c.b, project: c.project || '', from: t.senderName, email: t.senderEmail, subject: t.subject, snippet: t.snippet, date: t.date, starred: t.starred };
    })
  };
}
window.GL = { mount: mount, snapshot: snapshot, onChange: function(fn){ _subs.push(fn); }, CATS: BUCKETS, ic: ic };
})();
