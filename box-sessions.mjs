#!/usr/bin/env node
// box-sessions: the sign-ins the box keeps. Many sites end a session that nobody uses, and go
// on with one that is used. So the box opens a page that only a signed-in user sees, about once
// a day, and notes whether the site still knows them. It stores addresses and dates, and never
// reads or stores a cookie. The login broker runs the daily check (box-broker.mjs); the app and
// other front ends read the result in /api/state. See docs/broker.md.
//
//   box-sessions list [--json]
//   box-sessions keep <address of a signed-in page> [--as <name>]
//   box-sessions check [<site>] [--due <hours>]
//   box-sessions drop <site>
//
// Exit codes: 0 done (check <site>: signed in); 1 signed out, or an error; 2 wrong usage;
// 3 couldn't tell, for example because the page didn't load.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const env = process.env;
const FILE = env.BOX_SESSIONS_FILE || join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'agent-box', 'sessions.json');
const CDP = `127.0.0.1:${Math.trunc(Number(env.BOX_CDP_PORT)) || 9222}`;
const SETTLE_MS = Number(env.BOX_SESSIONS_SETTLE_MS) || 3000;   // how long a page must stay the same
const LOAD_MS = Number(env.BOX_SESSIONS_LOAD_MS) || 30_000;

const say = line => console.log(`agent-box: ${line}`);
const stop = (code, line) => { (code === 0 ? console.log : console.error)(`agent-box: ${line}`); process.exit(code); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const normHost = host => String(host || '').trim().toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
const sameSite = (a, b) => a === b || a.endsWith('.' + b) || b.endsWith('.' + a);

function read() {
  try { const list = JSON.parse(readFileSync(FILE, 'utf8')).sites; return Array.isArray(list) ? list : []; }
  catch (error) { if (error.code === 'ENOENT') return []; stop(1, `can't read ${FILE}: ${error.message}`); }
}
// Read again right before writing, so a check that ran for a minute doesn't undo a sign-in
// that an agent recorded meanwhile.
function change(edit) {
  const sites = edit(read());
  mkdirSync(dirname(FILE), { recursive: true, mode: 0o700 });
  writeFileSync(`${FILE}.${process.pid}`, JSON.stringify({ sites }, null, 1) + '\n', { mode: 0o600 });
  renameSync(`${FILE}.${process.pid}`, FILE);
}

// --- looking at a page -----------------------------------------------------------

class Wire {
  static async open(path) {
    const wire = new Wire();
    wire.next = 0; wire.waiting = new Map();
    wire.ws = new WebSocket(`ws://${CDP}${path}`);
    await new Promise((done, failed) => {
      wire.ws.onopen = done;
      wire.ws.onerror = () => failed(Error("the box's browser doesn't answer"));
    });
    wire.ws.onmessage = ({ data }) => {
      const message = JSON.parse(data), wait = wire.waiting.get(message.id);
      if (!wait) return;
      wire.waiting.delete(message.id);
      if (message.error) wait.failed(Error(message.error.message)); else wait.done(message.result);
    };
    wire.ws.onclose = () => { for (const wait of wire.waiting.values()) wait.failed(Error('the page closed')); wire.waiting.clear(); };
    return wire;
  }
  send(method, params = {}) {
    return new Promise((done, failed) => {
      const id = ++this.next;
      const timer = setTimeout(() => { this.waiting.delete(id); failed(Error('the page did not answer')); }, 10_000);
      this.waiting.set(id, { done: r => { clearTimeout(timer); done(r); }, failed: e => { clearTimeout(timer); failed(e); } });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() { this.ws.close(); }
}

// Runs in the page. Only facts about the page come back, no text from it.
const LOOK = `(() => {
  const shown = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  const all = (root, list = []) => { for (const el of root.querySelectorAll('*')) { list.push(el); if (el.shadowRoot) all(el.shadowRoot, list); } return list; };
  const list = all(document);
  return { at: location.origin + location.pathname, ready: document.readyState === 'complete', size: list.length,
    password: list.some(el => el.localName === 'input' && el.type === 'password' && shown(el)),
    signIn: list.some(el => /^(a|button)$/.test(el.localName) && /^\\s*(sign|log)[ -]?in\\s*$/i.test(el.textContent) && shown(el)) };
})()`;

// Opens the address in a tab behind the others, waits until the page stops changing, and closes it.
async function look(url) {
  let version;
  try { version = await (await fetch(`http://${CDP}/json/version`, { signal: AbortSignal.timeout(5000) })).json(); }
  catch { stop(1, `the box's browser doesn't answer on http://${CDP}. Run agent-box up first`); }
  const browser = await Wire.open(new URL(version.webSocketDebuggerUrl).pathname);
  const { targetId } = await browser.send('Target.createTarget', { url, background: true });
  try {
    const page = await Wire.open(`/devtools/page/${targetId}`);
    // A page in a tab behind the others runs its timers slowly. This makes it load as if in front.
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
    const until = Date.now() + LOAD_MS;
    let last = null, since = 0;
    while (Date.now() < until) {
      await sleep(400);
      let now = null;
      try { now = (await page.send('Runtime.evaluate', { expression: LOOK, returnByValue: true })).result?.value; } catch { /* between two pages */ }
      if (!now?.ready || !/^https?:/.test(now.at)) { last = null; continue; }
      const same = last && last.at === now.at && last.size === now.size && last.password === now.password && last.signIn === now.signIn;
      if (!same) { last = now; since = Date.now(); } else if (Date.now() - since >= SETTLE_MS) break;
    }
    page.close();
    return last;   // null: the page never loaded
  } finally {
    await browser.send('Target.closeTarget', { targetId }).catch(() => {});
    browser.close();
  }
}

const LOGIN_PATH = /(^|[/._-])(log-?in|sign-?in|sign-?on|sso|oauth2?|authorize|accountchooser)([/._-]|$)/i;
// Whether a page is one that only a signed-in user gets, compared with the page seen when the
// sign-in was recorded.
function signedOut(seen, before = null) {
  if (seen.password) return true;
  const at = new URL(seen.at), was = before && new URL(before.at);
  if (LOGIN_PATH.test(at.pathname) && !(was && LOGIN_PATH.test(was.pathname))) return true;
  if (!before) return false;
  if (!sameSite(normHost(at.hostname), normHost(was.hostname))) return true;
  return seen.signIn && !before.signIn;
}

// --- commands --------------------------------------------------------------------

const day = iso => iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'never';
const label = s => s.name ? `${s.name} (${s.site})` : s.site;
const words = { in: 'signed in', out: 'signed out', unknown: 'not checked yet' };

async function keep(address, name) {
  let u;
  try { u = new URL(address); } catch { stop(2, 'give the full address of a page that only a signed-in user sees'); }
  if (u.protocol !== 'https:' && !/^(127\.0\.0\.1|localhost)$/.test(u.hostname)) stop(2, 'the address must start with https://');
  // What follows ? or # can hold a token, so it isn't stored.
  const url = u.origin + u.pathname, site = normHost(u.host);
  const seen = await look(url);
  if (!seen) stop(3, `${url} didn't load, so nothing was recorded`);
  if (signedOut(seen)) stop(1, `${url} leads to a sign-in page (${seen.at}), so nothing was recorded. Sign in first, then give the address of a page that only a signed-in user sees`);
  const now = new Date().toISOString();
  change(list => {
    const old = list.find(s => s.site === site);
    return [...list.filter(s => s.site !== site), { site, name: name || old?.name || null, url, seen: { at: seen.at, signIn: seen.signIn },
      state: 'in', addedAt: old?.addedAt || now, triedAt: now, checkedAt: now, okAt: now }];
  });
  say(`keeping the sign-in on ${site}: the box visits ${url} about once a day${seen.at === url ? '' : ` (it lands on ${seen.at})`}.`);
}

async function check(only, dueHours) {
  const due = s => dueHours === null || Date.now() - (Date.parse(s.triedAt || s.checkedAt) || 0) >= dueHours * 3_600_000;
  const list = read().filter(s => (!only || sameSite(s.site, only)) && due(s));
  if (only && !read().some(s => sameSite(s.site, only))) stop(2, `no sign-in is kept for ${only}`);
  let result = 0;
  for (const s of list) {
    let seen = null;
    try { seen = await look(s.url); } catch { /* counted as not loaded */ }
    const now = new Date().toISOString();
    const state = !seen ? s.state : signedOut(seen, s.seen) ? 'out' : 'in';
    change(all => all.map(x => x.site !== s.site || x.checkedAt !== s.checkedAt ? x : { ...x, state, triedAt: now,
      ...(seen ? { checkedAt: now } : {}), ...(seen && state === 'in' ? { okAt: now } : {}) }));
    say(!seen ? `${label(s)}: the page didn't load; ${words[s.state]} on ${day(s.checkedAt)}`
      : state === 'in' ? `${label(s)}: signed in` : `${label(s)}: signed out; last signed in on ${day(s.okAt)}`);
    if (only) result = !seen ? 3 : state === 'in' ? 0 : 1;
  }
  if (!list.length) say(dueHours === null ? 'no sign-ins are kept yet; agent-box sessions keep <address> adds one' : 'nothing is due');
  process.exit(result);
}

const args = process.argv.slice(2);
const command = args.shift() || 'list';
const o = { json: false, as: null, due: null, rest: [] };
while (args.length) {
  const a = args.shift();
  if (a === '--json') o.json = true;
  else if (a === '--as') o.as = String(args.shift() || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 60) || null;
  else if (a === '--due') { o.due = Number(args.shift()); if (!(o.due >= 0)) stop(2, '--due needs a number of hours'); }
  else if (a.startsWith('-')) stop(2, `unknown option ${a}`);
  else o.rest.push(a);
}
if (['keep', 'check'].includes(command) && typeof WebSocket !== 'function') stop(1, 'sessions needs Node 22 or newer');
const site = o.rest[0] && normHost(o.rest[0].replace(/^https?:\/\//i, '').replace(/[/?#].*$/, ''));

if (command === 'list') {
  const list = read();
  if (o.json) console.log(JSON.stringify(list.map(({ seen, ...s }) => s)));
  else if (!list.length) say('no sign-ins are kept yet; agent-box sessions keep <address of a signed-in page> adds one');
  else for (const s of list) say(`${label(s)}: ${words[s.state] || s.state}, checked ${day(s.checkedAt)}${s.state === 'out' ? `, last signed in ${day(s.okAt)}` : ''}; ${s.url}`);
} else if (command === 'keep' && o.rest.length === 1) await keep(o.rest[0], o.as);
else if (command === 'check' && o.rest.length <= 1) await check(site, o.due);
else if (command === 'drop' && site) {
  const had = read().some(s => s.site === site);
  if (had) change(list => list.filter(s => s.site !== site));
  stop(had ? 0 : 2, had ? `no longer keeping the sign-in on ${site}; the box still has its cookies` : `no sign-in is kept for ${site}`);
} else stop(2, 'usage: agent-box sessions list [--json] | keep <address of a signed-in page> [--as <name>] | check [<site>] [--due <hours>] [--start] | drop <site>');
