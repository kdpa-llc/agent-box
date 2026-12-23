#!/usr/bin/env node
// box-broker: the login broker. An agent that reaches a sign-in page runs
// `agent-box login <site>`; the user's paired devices get a notification, the user fills
// the login in the app (app/), and the broker types it into the box. Values live in
// this process's memory only, are used once, and never reach the agent.
// The contract is docs/broker.md. Needs Node 20 or newer, and nothing else.
//
//   box-broker run                   the service: the phone app and /api/* on
//                                    127.0.0.1:$BOX_BROKER_PORT, the agent API on
//                                    $BOX_BROKER_DIR/agent.sock, and the gate to the viewer,
//                                    for paired devices, on 127.0.0.1:$BOX_BROKER_VIEW_PORT
//   box-broker login <site> [...]    what `agent-box login` runs: a login saved in the box's
//                                    vault first, and only then a request to the user
//   box-broker status | pair | unpair <id>|--all | test | start | stop | url | doctor | ping
//                                    what `agent-box broker`, `url` and `doctor` run
import { createServer, request as httpRequest } from 'node:http';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GATE_PATH, viewerGate } from './box-broker-gate.mjs';
import { publicKeyOf, pushAllowed, sendPush, subscriptionKeysOk, vapidKeys } from './box-broker-push.mjs';

if (Number(process.versions.node.split('.')[0]) < 20) {
  console.error('agent-box: the login broker needs Node 20 or newer');
  process.exit(8);
}

const env = process.env;
const HERE = dirname(fileURLToPath(import.meta.url));
const SELF = fileURLToPath(import.meta.url);
const number = (text, fallback) => { const n = Number(text); return text !== undefined && text !== '' && Number.isFinite(n) && n >= 0 ? n : fallback; };

const DIR = resolve(env.BOX_BROKER_DIR || join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'agent-box', 'broker'));
const SOCK = join(DIR, 'agent.sock');
const STATE = join(DIR, 'state.json');
const PIDFILE = join(DIR, 'broker.pid');
const LOGFILE = join(DIR, 'broker.log');
const PORT = Math.trunc(number(env.BOX_BROKER_PORT, 6070));
const VIEW_PORT = Math.trunc(number(env.BOX_VIEW_PORT, 6080));
const GATE_PORT = Math.trunc(number(env.BOX_BROKER_VIEW_PORT, 6071));   // the gate to the viewer; 0 switches it off
const CDP = `http://127.0.0.1:${Math.trunc(number(env.BOX_CDP_PORT, 9222))}`;
// Times. The defaults are the contract's; tests shorten them.
const HOLD_MS = number(env.BOX_BROKER_HOLD_SECONDS, 300) * 1000;
const CODE_HOLD_MS = number(env.BOX_BROKER_CODE_HOLD_SECONDS, 120) * 1000;
const REQUEST_MS = number(env.BOX_BROKER_REQUEST_MINUTES, 30) * 60_000;
const SCREEN_MS = number(env.BOX_BROKER_SCREEN_SECONDS, 60) * 1000;   // how long a program's own screen counts as connected
const PAIR_MS = number(env.BOX_BROKER_PAIR_MINUTES, 10) * 60_000;
const VIEW_DAYS = 30;   // how long a browser stays let in to the viewer after its last visit
const APP_DIR = resolve(env.BOX_BROKER_APP_DIR || join(HERE, 'app'));
const TYPE_CMD = env.BOX_BROKER_TYPE_CMD || join(HERE, 'agent-box');
const BOX_CMD = env.BOX_BROKER_BOX_CMD || join(HERE, 'agent-box');   // `agent-box exec`, for the hold
// The sites whose sign-in the box keeps (box-sessions.mjs), and how often each is looked at.
const SESSIONS = env.BOX_SESSIONS_FILE || join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'agent-box', 'sessions.json');
const KEEP_HOURS = number(env.BOX_SESSIONS_HOURS, 20);   // 0 switches it off
const PUSH_HOSTS = (env.BOX_BROKER_PUSH_HOSTS || '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean);
const VERSION = (() => { try { return JSON.parse(readFileSync(join(HERE, 'package.json'), 'utf8')).version; } catch { return '0.0.0'; } })();

const BODY_MAX = 16 * 1024;
const VALUE_MAX = 1024;
const LINK_MAX = 4096;
const HISTORY_MAX = 200;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const KINDS = ['credentials', 'code', 'link', 'device', 'handoff', 'approval'];
const OPEN = ['pending', 'ready'];

const random = (n, alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789') => Array.from({ length: n }, () => alphabet[randomInt(alphabet.length)]).join('');
const sha256 = text => createHash('sha256').update(text).digest();
const sameText = (a, b) => timingSafeEqual(sha256(a), sha256(b));   // constant time, any lengths

// --- sites ---------------------------------------------------------------------

// A host name, lower case, with no leading "www.". The same rule as box-type: two sites
// are the same when equal, or one is a subdomain of the other.
const normHost = host => { const h = String(host || '').trim().toLowerCase().replace(/\.$/, ''); return h.startsWith('www.') ? h.slice(4) : h; };
const sameSite = (a, b) => { a = normHost(a); b = normHost(b); return !!a && !!b && (a === b || a.endsWith('.' + b) || b.endsWith('.' + a)); };
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const HOST_RE = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})+$`);
const validSite = site => site === 'localhost' || HOST_RE.test(site);
const hostOf = url => { try { return new URL(url).hostname; } catch { return ''; } };
// What the agent typed, as a site: "https://www.GitHub.com/login" is github.com.
function siteFrom(input) {
  let text = String(input || '').trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = hostOf(text);
  return normHost(text.split(/[/?#]/)[0].replace(/:\d+$/, ''));
}

// ================================================================================
// The service
// ================================================================================

let state;               // what state.json holds: push keys, phones, history
let rev = 1;             // grows with every change the app should see
let pairing = null;      // { code, expiresAt, tries }; memory only
const requests = [];     // memory only, values included
let viewPasses = [];     // tickets and codes for the viewer: { hash, code, device, expiresAt, tries }; memory only
let gate = null;         // the gate to the viewer, while it runs
const waiters = new Set();
const log = (...a) => console.error(new Date().toISOString(), 'agent-box broker:', ...a);

function prepareDir() {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const info = statSync(DIR);
  if (typeof process.getuid === 'function' && info.uid !== process.getuid()) {
    console.error(`agent-box: ${DIR} belongs to another user; set BOX_BROKER_DIR to a folder of your own`);
    process.exit(1);
  }
  if ((info.mode & 0o777) !== 0o700) chmodSync(DIR, 0o700);
}

// macOS allows 104 bytes for a socket path, including the closing zero byte.
function checkSocketPath() {
  if (Buffer.byteLength(SOCK) > 103) {
    console.error(`agent-box: the broker's folder path is too long for its socket (${Buffer.byteLength(SOCK)} bytes; at most 103 with "/agent.sock"). Set BOX_BROKER_DIR to a shorter folder.`);
    process.exit(1);
  }
}

function readState() {
  try { return JSON.parse(readFileSync(STATE, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

// Write a temp file next to it, then rename, so a crash never leaves half a file.
function writeState(data) {
  const tmp = `${STATE}.${process.pid}.tmp`;
  try { unlinkSync(tmp); } catch {}
  const fd = openSync(tmp, 'wx', 0o600);
  try { writeSync(fd, JSON.stringify(data, null, 1) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, STATE);
  chmodSync(STATE, 0o600);
}
const save = () => writeState(state);

function loadState() {
  let data = null;
  try { data = readState(); } catch {
    const aside = `${STATE}.bad-${Date.now()}`;
    renameSync(STATE, aside);
    log(`state.json could not be read; moved it to ${aside} and started fresh`);
  }
  state = { version: 1, vapid: data?.vapid?.d ? data.vapid : vapidKeys(), devices: Array.isArray(data?.devices) ? data.devices : [],
    history: Array.isArray(data?.history) ? data.history.slice(0, HISTORY_MAX) : [] };
  save();
}

function changed() {
  rev++;
  for (const w of [...waiters]) if (w.ready()) w.finish();
  gate?.recheck();   // an unpaired device's open live views end here
}

// Resolves when ready() holds, after ms, or when the asker hangs up. (The response's
// close event, not the request's: a request emits close once its body is read.)
function waitUntil(ready, ms, res) {
  if (ready() || ms <= 0) return Promise.resolve();
  return new Promise(done => {
    const w = { ready, finish: () => { clearTimeout(timer); waiters.delete(w); res.off('close', w.finish); done(); } };
    const timer = setTimeout(w.finish, ms);
    waiters.add(w);
    res.on('close', w.finish);
  });
}

// --- requests ----------------------------------------------------------------

// Two agents can be at the same sign-in page for two companies. A request, and what was sent for
// it, belongs to the one that asked: the same company or none, and not another agent's label.
// An agent that gives no label is let through, because --as is easy to leave out.
const sameAgent = (a, b) => !a || !b || a === b;
const sameAsker = (r, agent, account) => sameAgent(r.agent, agent) && r.account === account;

// A device paired with `agents` is the screen of a program that runs agents of its own. It sees,
// and answers, only the requests whose label starts with that text. While it is connected it is
// also the one that tells the user about them, so they don't hear of one request twice.
const covers = (d, agent) => !d.agents || String(agent || '').startsWith(d.agents);
const connected = d => Date.now() - (d.lastSeenAt || 0) < SCREEN_MS;
const toTell = agent => {
  const all = state.devices.filter(d => covers(d, agent)), own = all.filter(d => d.agents && connected(d));
  return own.length ? own : all;
};

const publicRequest = r => ({ id: r.id, kind: r.kind, site: r.site, page: r.page, agent: r.agent, note: r.note,
  account: r.account, newAccount: r.newAccount, create: r.create, saved: r.saved, show: r.show, openUrl: r.openUrl,
  viewerUrl: r.viewerUrl, status: r.status, createdAt: r.createdAt, expiresAt: r.expiresAt });

function dropValues(r) {
  for (const value of Object.values(r.values)) value.fill(0);
  r.values = {};
}

// Every status after ready is final, so a request that has ended can't end again: a typing
// that outlives a cancel must not turn the request into done.
function finish(r, status) {
  if (!OPEN.includes(r.status)) return;
  dropValues(r);
  r.status = status;
  r.endedAt = Date.now();
  state.history.unshift({ id: r.id, kind: r.kind, site: r.site, agent: r.agent, status, at: r.endedAt });
  state.history.length = Math.min(state.history.length, HISTORY_MAX);
  save();
  changed();
}

function sweep() {
  const now = Date.now();
  for (const r of requests) {
    if (r.status === 'pending' && now >= r.expiresAt) finish(r, 'expired');
    else if (r.status === 'ready' && now >= r.holdUntil) {
      // The values go at the deadline even while one is being typed. The typing already has
      // its own copy; when it ends, the request ends as done, or here as unused.
      if (r.typing) dropValues(r); else finish(r, 'unused');
    }
  }
  // An ended request stays a while, so an agent that wasn't waiting still learns how it ended.
  for (let i = requests.length - 1; i >= 0; i--) {
    if (requests[i].endedAt && now - requests[i].endedAt > Math.max(REQUEST_MS, 60_000)) requests.splice(i, 1);
  }
}

// What the agent sees of a request. A final status, once seen, isn't handed out again.
function forAgent(r) {
  // Two CLI calls can be waiting for the same answer. Only one gets permission.
  if (r.status === 'approved' && (r.seen || Date.now() >= r.expiresAt)) {
    refuse(409, 'already_used', 'this approval was already delivered or expired');
  }
  if (!OPEN.includes(r.status)) r.seen = true;
  return { request: publicRequest(r) };
}

class Refusal extends Error {
  constructor(status, code, detail, close = false) { super(detail); this.status = status; this.code = code; this.close = close; }
}
const refuse = (status, code, detail) => { throw new Refusal(status, code, detail); };

const text = (value, most, what) => {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') refuse(422, 'invalid', `${what} must be text`);
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (clean.length > most) refuse(422, 'invalid', `${what} is longer than ${most} characters`);
  return clean || null;
};

function viewerUrlOk(value) {
  try {
    const u = new URL(value);
    return value.length <= 500 && (u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === '127.0.0.1'));
  } catch { return false; }
}

const httpsUrl = value => {
  try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password && u.hostname ? u : null; } catch { return null; }
};

async function boxPages() {
  let list;
  try {
    const response = await fetch(`${CDP}/json/list`, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) throw Error();
    list = await response.json();
    if (!Array.isArray(list)) throw Error();
  } catch { refuse(503, 'box_unreachable', `the box's browser doesn't answer on ${CDP}`); }
  return list.filter(t => t && t.type === 'page' && typeof t.url === 'string');
}

async function createRequest(body) {
  if (!KINDS.includes(body.kind)) refuse(422, 'invalid', 'kind must be credentials, code, link, device, approval or handoff');
  const kind = body.kind;
  const site = typeof body.site === 'string' ? normHost(body.site) : '';
  if (!validSite(site)) refuse(422, 'invalid', 'site must be a host name such as github.com');
  const agent = text(body.agent, 60, 'agent');
  const note = text(body.note, 200, 'note');
  if (kind === 'handoff' && !note) refuse(422, 'invalid', 'a handoff needs a note that says what to do');
  if (kind === 'approval' && !note) refuse(422, 'invalid', 'an approval needs a specific action');
  if (kind === 'device' && !note) refuse(422, 'invalid', 'a device approval needs a note that says what to approve');
  // Whose account it is, on a sign-in page that many companies share.
  const account = text(body.account, 60, 'account');
  const newAccount = kind === 'credentials' && body.newAccount === true;
  // The number or short code the user matches or types on their own device. Not a secret.
  const show = kind === 'device' ? text(body.show, 20, 'show') : null;
  let openUrl = null;
  if (kind === 'device' && body.openUrl) {
    if (typeof body.openUrl !== 'string' || body.openUrl.length > 1000 || !httpsUrl(body.openUrl)) refuse(422, 'invalid', 'openUrl must be an https:// address');
    openUrl = httpsUrl(body.openUrl).href;
  }
  let viewerUrl = null;
  if (kind !== 'approval' && body.viewerUrl) {
    if (typeof body.viewerUrl !== 'string' || !viewerUrlOk(body.viewerUrl)) refuse(422, 'invalid', 'viewerUrl must be an https:// address or http://127.0.0.1');
    viewerUrl = body.viewerUrl;
  }
  // A request to hand back in place of a new one: one that is open, or one that ended and
  // whose end no agent has heard yet.
  const existing = () => {
    sweep();
    const mine = requests.filter(r => r.kind === kind && (kind === 'approval' || kind === 'handoff'
      ? r.site === site && r.agent === agent && r.note === note
      : kind === 'device' ? r.site === site && r.note === note && r.show === show
      : sameSite(r.site, site) && sameAsker(r, agent, account)));
    return mine.find(r => OPEN.includes(r.status)) ||
      mine.filter(r => !r.seen && (r.status === 'approved' ? Date.now() < r.expiresAt
        : ['denied', 'expired', 'done', 'handled'].includes(r.status))).at(-1);
  };
  const noDevice = () => { if (!state.devices.some(d => covers(d, agent))) refuse(409, 'no_device', 'no device is paired'); };
  let found = existing();
  if (found) return [200, found];
  noDevice();
  const page = (await boxPages()).find(t => kind === 'approval'
    ? /^https?:\/\//i.test(t.url) && normHost(hostOf(t.url)) === site : sameSite(hostOf(t.url), site));
  if (!page) refuse(422, 'no_page', `no page in the box is on ${site}`);
  // Another call may have made the request, and the phone may even have answered it, while
  // this one looked at the box. So check again before making one.
  found = existing();
  if (found) return [200, found];
  noDevice();
  const u = new URL(page.url);
  const now = Date.now();
  const r = { id: `r_${random(8)}`, kind, site, page: { title: String(page.title || '').slice(0, 200), url: (u.origin + u.pathname).slice(0, 500) },
    agent, note, account, newAccount, create: false, saved: false, show, openUrl,
    viewerUrl, status: 'pending', createdAt: now, expiresAt: now + REQUEST_MS, values: {} };
  requests.push(r);
  changed();
  pushAll(notice(r), (r.expiresAt - now) / 1000, toTell(agent)).catch(() => {});
  return [201, r];
}

// --- typing -------------------------------------------------------------------

let typingQueue = Promise.resolve();   // one typing at a time

// What the agent hears about a typing. Never the typing command's own words: box-type
// names the page by its title, which the page controls and which can hold a value, such
// as the username on the password step of a sign-in.
function typingMessage(exit, out, { field, site, enter }) {
  const input = { username: 'username or email field', password: 'password field', code: 'code field' }[field];
  // The output is read only for lines that start with box-type's own words. The page's title
  // comes later in a line and can't start one, so a page can't put words in the broker's mouth.
  const lines = out.split('\n');
  if (exit === 0) {
    const short = lines.some(line => /^box-type: warning: the field holds \d+ characters, not \d+;/.test(line))
      ? ' The field holds a different number of characters than were typed, so the site may have rejected some keys.' : '';
    return `typed the ${field} into the page on ${site}${enter ? ' and pressed Enter' : ''}.${short}`;
  }
  if (exit === 3 && lines.some(line => line.startsWith('box-type: the focus is inside a frame from another site'))) {
    return "the focus is inside a frame from another site, where the field can't be checked; nothing typed. If that frame is the sign-in form, run again with --keyboard.";
  }
  if (exit === 3) return `no page has a ${input} focused; nothing typed. Click the field first (playwright-cli click <ref>), then run this again.`;
  if (exit === 4) return `more than one page has a ${input} focused; nothing typed. Pick one with --page <part of its address>; agent-box tabs lists the pages.`;
  if (exit === 5) return `the focused ${input} is on another site, not ${site}; nothing typed.`;
  return `the typing command failed (exit ${exit}). Check the page before you try again; agent-box doctor checks the box.`;
}

function runTyping(args, value, about) {
  return new Promise(done => {
    let out = Buffer.alloc(0);
    const child = spawn(TYPE_CMD, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    // Kept only to tell the cases of one exit code apart, never passed on.
    const keep = chunk => { if (out.length < 8192) out = Buffer.concat([out, chunk]); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    child.stdin.on('error', () => {});
    child.on('error', () => { clearTimeout(timer); done({ exit: 1, message: "couldn't run the typing command; see agent-box doctor." }); });
    child.on('close', code => {
      clearTimeout(timer);
      const exit = Number.isInteger(code) ? code : 1;
      const message = typingMessage(exit, out.toString('latin1'), about);
      out.fill(0);
      done({ exit, message });
    });
    // The command gets a copy, zeroed once it is written, so the held value can be dropped
    // at its deadline without changing what is typed.
    const copy = Buffer.from(value);
    child.stdin.end(copy, () => copy.fill(0));
  });
}

async function typeValue(body) {
  const field = body.field;
  if (!['username', 'password', 'code'].includes(field)) refuse(422, 'invalid', 'field must be username, password or code');
  const site = typeof body.site === 'string' ? normHost(body.site) : '';
  if (!validSite(site)) refuse(422, 'invalid', 'site must be a host name such as github.com');
  const page = text(body.page, 200, 'page');
  const account = text(body.account, 60, 'account');
  const agent = text(body.agent, 60, 'agent');
  const kind = field === 'code' ? 'code' : 'credentials';
  const enter = field === 'username' ? false : body.enter !== false;
  const run = typingQueue.then(async () => {
    sweep();
    const there = requests.filter(r => r.kind === kind && r.status === 'ready' && sameSite(r.site, site));
    const held = there.filter(r => sameAsker(r, agent, account));
    const r = held.find(x => x.site === site) || held.at(-1);
    const value = r?.values[field];
    if (!value || !value.length) {
      refuse(404, 'nothing_held', field === 'username' && r?.values.password ? 'the user sent no username, only a password'
        : `no ${field} is held for ${site}${there.length && !held.length ? ' under this name; give the same --for and --as as when you asked' : ''}`);
    }
    const args = ['type-stdin', '--kind', field === 'code' ? 'totp' : field, '--url', r.site];
    if (enter) args.push('--enter');
    if (enter && field === 'password') args.push('--clear-after', '3');
    if (page) args.push('--page', page);
    if (body.keyboard === true) args.push('--keyboard');
    r.typing = true;
    let result;
    try { result = await runTyping(args, value, { field, site: r.site, enter }); } finally { r.typing = false; }
    // finish() leaves a request that was cancelled meanwhile as it is.
    if (result.exit === 0 && field !== 'username' && r.status === 'ready') { finish(r, 'done'); r.seen = true; }
    return result;
  });
  typingQueue = run.catch(() => {});
  return run;
}

// --- the box's vault, and links ------------------------------------------------

// Runs an agent-box command with a value on stdin. True when it worked. Its output is dropped.
function runBox(args, value = null) {
  return new Promise(done => {
    const child = spawn(BOX_CMD, args, { stdio: ['pipe', 'ignore', 'ignore'] });
    const timer = setTimeout(() => child.kill('SIGKILL'), 45_000);
    child.stdin.on('error', () => {});
    child.on('error', () => { clearTimeout(timer); done(false); });
    child.on('close', code => { clearTimeout(timer); done(code === 0); });
    if (value) { const copy = Buffer.from(value); child.stdin.end(copy, () => copy.fill(0)); } else child.stdin.end();
  });
}

// The name a login gets in the vault: its site, and whose it is when many companies share the site.
// KeePassXC reads a / in a name as a folder.
const entryName = r => r.account ? `${r.account.replace(/[/\\]/g, ' ').replace(/^[-\s]+/, '')} (${r.site})` : r.site;
// Username and password go on stdin, one line each, so neither is ever in a command line here.
function saveLogin(r, username, password) {
  if (/[\r\n]/.test(username) || password.includes(10) || password.includes(13)) return false;
  const value = Buffer.concat([Buffer.from(`${username}\n`, 'utf8'), password, Buffer.from('\n')]);
  return runBox(['secret', 'save', entryName(r), '--stdin', '--url', `https://${r.site}`], value).finally(() => value.fill(0));
}

// A password for a new account: 20 characters, with some of each kind that sites ask for,
// none that forms tend to refuse and none that look alike. It starts with a letter.
function newPassword() {
  const kinds = ['abcdefghijkmnopqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '!@#$%*-_?'];
  const chars = kinds.flatMap(kind => [...random(3, kind)]);
  while (chars.length < 19) chars.push(random(1, kinds.join('')));
  for (let i = chars.length - 1; i > 0; i--) { const j = randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return Buffer.from(random(1, kinds[0]) + chars.join(''), 'utf8');
}

// Opens an emailed link in a new tab of the box. The agent hears that it is open, not what it says.
async function openInBox(href) {
  try {
    const response = await fetch(`${CDP}/json/new?${encodeURIComponent(href)}`, { method: 'PUT', signal: AbortSignal.timeout(8000) });
    return response.ok;
  } catch { return false; }
}

// --- kept sign-ins --------------------------------------------------------------

const readSessions = () => {
  try { const list = JSON.parse(readFileSync(SESSIONS, 'utf8')).sites; return Array.isArray(list) ? list : []; } catch { return []; }
};
let keeping = false;
// Visit each kept site about once a day, so a sign-in that lasts for as long as it is used
// goes on, and one the site has ended shows before an agent needs it.
async function keepSessions() {
  if (keeping || !KEEP_HOURS) return;
  const due = readSessions().some(s => Date.now() - (Date.parse(s.triedAt || s.checkedAt) || 0) >= KEEP_HOURS * 3_600_000);
  if (!due) return;
  keeping = true;
  try {
    await new Promise(done => {
      const child = spawn(BOX_CMD, ['sessions', 'check', '--due', String(KEEP_HOURS), '--start'], { stdio: 'ignore' });
      const timer = setTimeout(() => child.kill('SIGKILL'), 10 * 60_000);
      child.on('error', () => { clearTimeout(timer); done(); });
      child.on('close', () => { clearTimeout(timer); done(); });
    });
    changed();
  } finally { keeping = false; }
}

// --- push ---------------------------------------------------------------------

function notice(r) {
  const [title, body] = {
    credentials: r.newAccount ? ['New account', `${r.agent || 'An agent'} asks to create an account on ${r.site}`]
      : ['Sign-in request', `${r.agent || 'An agent'} wants to sign in to ${r.site}`],
    code: ['Code needed', `${r.site} is asking for a code`],
    link: ['Link needed', `${r.site} sent a link by email`],
    device: ['Approve on your device', `${r.site}: ${r.note}`],
    approval: ['Permission requested', `Review the request for ${r.site}`],
    handoff: ['Your turn', `${r.site}: ${r.note}`],
  }[r.kind];
  return { title, body, tag: r.id, path: `/#/r/${r.id}` };
}

async function pushTo(device, { title, body, tag, path }, ttl) {
  const sub = device.push;
  if (!sub || !pushAllowed(sub.endpoint, PUSH_HOSTS)) return 0;
  const message = { web_push: 8030, notification: { title, body, tag, navigate: sub.origin + path } };
  let status = 0;
  try { status = await sendPush(sub, message, { jwk: state.vapid, ttl }); } catch {}
  if (status === 404 || status === 410) {
    if (device.push === sub) { device.push = null; save(); changed(); }
    log(`the push service no longer knows ${device.id}'s subscription; removed it`);
  } else if (status < 200 || status > 299) log(`push to ${device.id} failed (${status || 'no answer'})`);
  return status;
}

function pushAll(message, ttl, devices = state.devices) {
  return Promise.all(devices.filter(d => d.push).map(d => pushTo(d, message, ttl)));
}

const TEST_NOTICE = { title: 'Agent Box', body: 'Notifications work.', tag: 'test', path: '/' };

// --- HTTP ---------------------------------------------------------------------

const SAFE_HEADERS = { 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const CSP = "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

function reply(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { ...SAFE_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
const replyError = (res, status, error, detail) => reply(res, status, { error, detail });

// The body as JSON, capped before parsing. The raw bytes are zeroed once parsed.
function readJson(req) {
  return new Promise((done, failed) => {
    const tooBig = () => new Refusal(403, 'forbidden', 'the body is over 16 KB', true);
    if (Number(req.headers['content-length'] || 0) > BODY_MAX) return failed(tooBig());
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > BODY_MAX) { chunks.forEach(c => c.fill(0)); req.removeAllListeners('data'); req.resume(); failed(tooBig()); return; }
      chunks.push(chunk);
    });
    req.on('error', failed);
    req.on('end', () => {
      if (size > BODY_MAX) return;
      const raw = Buffer.concat(chunks);
      chunks.forEach(c => c.fill(0));
      try {
        const data = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error();
        done(data);
      } catch { failed(new Refusal(422, 'invalid', 'the body must be a JSON object')); } finally { raw.fill(0); }
    });
  });
}

function handler(route) {
  return async (req, res) => {
    try { await route(req, res); } catch (error) {
      if (error instanceof Refusal) {
        if (error.close) res.setHeader('Connection', 'close');
        replyError(res, error.status, error.code, error.message);
      } else {
        log(`error on ${req.method} ${req.url.split('?')[0]}: ${error.message}`);
        if (!res.headersSent) replyError(res, 500, 'internal', 'something went wrong in the broker');
      }
    }
  };
}

const query = req => new URL(req.url, 'http://broker').searchParams;
const seconds = (value, most) => Math.min(most, Math.max(0, Math.trunc(Number(value) || 0)));

// --- the agent API (Unix socket) ---------------------------------------------

const agentApi = handler(async (req, res) => {
  const path = req.url.split('?')[0];
  const post = req.method === 'POST';
  const body = post ? await readJson(req) : null;
  let m;
  if (post && path === '/agent/requests') {
    const [status, r] = await createRequest(body);
    return reply(res, status, forAgent(r));
  }
  if (req.method === 'GET' && path === '/agent/requests') {
    const site = normHost(query(req).get('site'));
    sweep();
    return reply(res, 200, { requests: requests.filter(r => OPEN.includes(r.status) && (!site || sameSite(r.site, site))).map(publicRequest) });
  }
  if (req.method === 'GET' && (m = path.match(/^\/agent\/requests\/(r_[a-z0-9]{8})$/))) {
    sweep();
    const r = requests.find(x => x.id === m[1]);
    if (!r) refuse(404, 'not_found', 'no such request');
    await waitUntil(() => r.status !== 'pending', seconds(query(req).get('wait'), 300) * 1000, res);
    return reply(res, 200, forAgent(r));
  }
  if (post && (m = path.match(/^\/agent\/requests\/(r_[a-z0-9]{8})\/cancel$/))) {
    sweep();
    const r = requests.find(x => x.id === m[1]);
    if (!r) refuse(404, 'not_found', 'no such request');
    if (OPEN.includes(r.status)) finish(r, 'cancelled');
    return reply(res, 200, forAgent(r));
  }
  if (post && path === '/agent/type') return reply(res, 200, await typeValue(body));
  if (req.method === 'GET' && path === '/agent/status') {
    sweep();
    return reply(res, 200, { version: VERSION, port: PORT, viewerGate: gate ? GATE_PORT : null, devices: state.devices.map(d => ({ id: d.id, name: d.name, agents: d.agents || null, push: !!d.push, lastSeenAt: d.lastSeenAt })),
      pending: requests.filter(r => r.status === 'pending').length });
  }
  if (post && path === '/agent/pair') {
    pairing = { code: random(8, CODE_ALPHABET), expiresAt: Date.now() + PAIR_MS, tries: 0 };
    return reply(res, 200, { code: pairing.code, expiresAt: pairing.expiresAt });
  }
  if (post && path === '/agent/unpair') {
    const before = state.devices.length;
    if (body.all === true) state.devices = [];
    else if (typeof body.deviceId === 'string') state.devices = state.devices.filter(d => d.id !== body.deviceId);
    else refuse(422, 'invalid', 'give deviceId, or all: true');
    const removed = before - state.devices.length;
    if (removed) { save(); changed(); }
    return reply(res, 200, { removed });
  }
  if (post && path === '/agent/push-test') {
    const results = await pushAll(TEST_NOTICE, 300);
    const sent = results.filter(s => s >= 200 && s <= 299).length;
    return reply(res, 200, { sent, failed: results.length - sent });
  }
  refuse(404, 'not_found', 'no such endpoint');
});

// --- the phone API and the app (TCP) -----------------------------------------

const APP_FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/app.css', ['app.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/sw.js', ['sw.js', 'text/javascript; charset=utf-8']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json']],
  ['/icon-180.png', ['icon-180.png', 'image/png']],
  ['/icon-192.png', ['icon-192.png', 'image/png']],
  ['/icon-512.png', ['icon-512.png', 'image/png']],
]);

// The page a browser gets at the gate before it is let in, and what that page needs.
const GATE_FILES = new Map([
  ['gate.js', ['gate.js', 'text/javascript; charset=utf-8']],
  ['app.css', APP_FILES.get('/app.css')],
  ['icon-192.png', APP_FILES.get('/icon-192.png')],
]);
const GATE_PAGE = ['gate.html', 'text/html; charset=utf-8'];

// Only the names above: nothing from the request reaches the file system.
async function serveFile(req, res, file, status = 200) {
  if (!file) refuse(404, 'not_found', 'no such file');
  if (req.method !== 'GET' && req.method !== 'HEAD') refuse(405, 'not_allowed', 'use GET');
  let content;
  try { content = await readFile(join(APP_DIR, file[0])); } catch { refuse(404, 'not_found', 'no such file'); }
  const headers = { ...SAFE_HEADERS, 'Content-Type': file[1], 'Content-Length': content.length };
  if (file[1].startsWith('text/html')) headers['Content-Security-Policy'] = CSP;
  res.writeHead(status, headers);
  res.end(req.method === 'HEAD' ? undefined : content);
}

function deviceFor(req) {
  const m = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(req.headers.authorization || '');
  if (!m) return null;
  const hash = sha256(m[1]);
  let found = null;
  for (const d of state.devices) if (timingSafeEqual(hash, Buffer.from(d.tokenHash, 'hex')) && !found) found = d;
  if (found) {
    const now = Date.now();
    const stale = !found.lastSeenAt || now - found.lastSeenAt > 60_000;
    found.lastSeenAt = now;
    if (stale) save();
  }
  return found;
}

// Same-origin POSTs only, as JSON.
function checkPost(req) {
  const type = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') refuse(403, 'forbidden', 'the body must be sent as application/json');
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let host = null;
    try { host = new URL(origin).host.toLowerCase(); } catch {}
    if (!host || host !== String(req.headers.host || '').toLowerCase()) refuse(403, 'forbidden', 'this origin may not post here');
  }
}

function originOf(req) {
  const origin = req.headers.origin;
  if (origin && origin !== 'null') return new URL(origin).origin;
  const https = req.headers['x-forwarded-proto'] === 'https';
  return `${https ? 'https' : 'http'}://${req.headers.host || `127.0.0.1:${PORT}`}`;
}

function phoneState(device) {
  return { rev, version: VERSION, localViewerPort: VIEW_PORT, viewerGate: !!gate && !device.agents, device: { id: device.id, name: device.name, agents: device.agents || null },
    push: { publicKey: publicKeyOf(state.vapid), subscribed: !!device.push },
    requests: requests.filter(r => r.status === 'pending' && covers(device, r.agent)).sort((a, b) => a.createdAt - b.createdAt).map(publicRequest),
    sessions: readSessions().map(({ site, name, url, state: status, checkedAt, okAt }) => ({ site, name, url, state: status, checkedAt, okAt })),
    history: state.history.filter(h => covers(device, h.agent)).slice(0, 30) };
}

// --- the gate to the viewer (box-broker-gate.mjs) ----------------------------------

// A paired device lets a browser in with a ticket, which its app puts in the link, or with a code
// to type in any other browser. Both work once. The browser then holds a cookie of its own, whose
// hash is kept with the device: unpairing the device ends it.
function viewPass(device, asCode) {
  const now = Date.now();
  const secret = asCode ? random(8, CODE_ALPHABET) : randomBytes(32).toString('base64url');
  viewPasses = viewPasses.filter(p => p.expiresAt > now && !(asCode && p.code));   // one code at a time
  const tickets = viewPasses.filter(p => !p.code && p.device === device.id);
  if (!asCode && tickets.length >= 5) viewPasses = viewPasses.filter(p => p !== tickets[0]);
  viewPasses.push({ hash: sha256(secret), code: asCode, device: device.id, expiresAt: now + PAIR_MS, tries: 0 });
  return { [asCode ? 'code' : 'ticket']: secret, seconds: Math.round(PAIR_MS / 1000) };
}

function openView(body) {
  const asCode = typeof body.code === 'string';
  const given = asCode ? body.code.replace(/\s+/g, '').toUpperCase() : typeof body.ticket === 'string' ? body.ticket : '';
  const now = Date.now();
  const live = viewPasses.filter(p => p.code === asCode && p.expiresAt > now);
  if (asCode && live.some(p => p.tries >= 5)) refuse(429, 'too_many_tries', 'too many wrong codes; get a new one in the app');
  const pass = live.find(p => timingSafeEqual(p.hash, sha256(given)));
  const device = pass && state.devices.find(d => d.id === pass.device);
  if (!device) {
    if (asCode) for (const p of live) p.tries++;
    refuse(403, 'bad_code', 'that code or link is wrong, used or has expired');
  }
  viewPasses = viewPasses.filter(p => p !== pass);
  const token = randomBytes(32).toString('base64url');
  device.views = [...(device.views || []).filter(viewLives), { hash: sha256(token).toString('hex'), createdAt: now, lastSeenAt: now }].slice(-10);
  save();
  return token;
}

const viewLives = v => Date.now() - v.lastSeenAt < VIEW_DAYS * 86_400_000;

function viewOf(token) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const hash = sha256(token);
  let found = null;
  for (const d of state.devices) for (const v of d.views || []) if (timingSafeEqual(hash, Buffer.from(v.hash, 'hex')) && viewLives(v)) found = v;
  if (found && Date.now() - found.lastSeenAt > 3_600_000) { found.lastSeenAt = Date.now(); save(); }
  return found;
}

function startGate() {
  const made = viewerGate({ viewPort: VIEW_PORT, keepSeconds: VIEW_DAYS * 86_400, handler, refuse, view: viewOf,
    valid: v => state.devices.some(d => d.views?.includes(v)),
    page: (req, res) => serveFile(req, res, GATE_PAGE, 401),
    away(req, res) {
      const body = '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Live view</title><link rel="stylesheet" href="' + GATE_PATH + 'app.css"><main><h1>The box is off</h1><p>It starts when an agent needs it. This page tries again by itself.</p></main>';
      res.writeHead(502, { ...SAFE_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': CSP, 'Content-Length': Buffer.byteLength(body), Refresh: '5' });
      res.end(req.method === 'HEAD' ? undefined : body);
    },
    async own(req, res, path) {
      if (req.method !== 'POST' || path !== 'open') return serveFile(req, res, GATE_FILES.get(path));
      checkPost(req);
      const token = openView(await readJson(req));
      res.setHeader('Set-Cookie', made.cookie(token));
      reply(res, 200, { ok: true });
    } });
  // The broker does its main work without the gate, so a port in use only costs the live view.
  return new Promise(done => {
    made.server.once('error', error => { log(`no gate to the viewer: can't listen on 127.0.0.1:${GATE_PORT} (${error.code})`); done(); });
    made.server.listen(GATE_PORT, '127.0.0.1', () => { gate = made; done(); });
  });
}

async function answer(r, body) {
  const checked = (v, what, empty, most = VALUE_MAX) => {
    if (v === undefined && empty) v = '';
    if (typeof v !== 'string') refuse(422, 'invalid', `${what} must be text`);
    if (!v && !empty) refuse(422, 'invalid', `${what} must not be empty`);
    if (v.length > most) refuse(422, 'invalid', `${what} is longer than ${most} characters`);
    return v;
  };
  // Every field is checked before any is copied, so a refused answer leaves no Buffer behind.
  if (r.kind === 'approval') {
    // An older app can send {} for a handoff. That must never grant permission.
    if (body.allow !== true || Object.keys(body).length !== 1) refuse(422, 'invalid', 'choose Allow once or Deny');
    finish(r, 'approved');
  } else if (r.kind === 'credentials') {
    const create = body.create === true;
    const username = checked(body.username, 'username', !create);
    let password;
    if (create) {
      if (body.password) refuse(422, 'invalid', 'a new account gets its password from the box; leave password out');
      password = newPassword();
    } else password = Buffer.from(checked(body.password, 'password', false), 'utf8');
    if (create || body.save === true) {
      // A made-up password must be in the vault before anyone uses it, or the account is lost.
      r.answering = true;
      try { r.saved = await saveLogin(r, username, password); } finally { r.answering = false; }
      if (r.status !== 'pending') { password.fill(0); refuse(409, 'not_pending', `this request is ${r.status}`); }
      if (create && !r.saved) { password.fill(0); refuse(502, 'not_saved', "the box's vault did not take the new password, so nothing was sent"); }
    }
    r.create = create;
    r.values = { username: Buffer.from(username, 'utf8'), password };
    r.holdUntil = Date.now() + HOLD_MS;
    r.status = 'ready';
    changed();
  } else if (r.kind === 'link') {
    const link = httpsUrl(checked(body.link, 'link', false, LINK_MAX).trim());
    if (!link) refuse(422, 'invalid', 'the link must be an https:// address');
    r.answering = true;
    let opened;
    try { opened = await openInBox(link.href); } finally { r.answering = false; }
    if (!opened) refuse(502, 'not_opened', "the box's browser did not open the link");
    finish(r, 'done');
  } else if (r.kind === 'code') {
    r.values = { code: Buffer.from(checked(body.code, 'code', false), 'utf8') };
    r.holdUntil = Date.now() + CODE_HOLD_MS;
    r.status = 'ready';
    changed();
  } else finish(r, 'done');
}

const phoneApi = handler(async (req, res) => {
  const path = req.url.split('?')[0];
  if (!path.startsWith('/api/')) return serveFile(req, res, APP_FILES.get(path));
  const post = req.method === 'POST';
  if (post) checkPost(req);
  const body = post ? await readJson(req) : null;
  let m;
  if (post && path === '/api/pair') {
    const name = text(body.name, 40, 'name') || 'Device';
    const agents = text(body.agents, 40, 'agents');
    const now = Date.now();
    if (pairing && pairing.tries >= 5) refuse(429, 'too_many_tries', 'too many wrong codes; make a new one with agent-box broker pair');
    const given = typeof body.code === 'string' ? body.code.replace(/\s+/g, '').toUpperCase() : '';
    const live = pairing && now < pairing.expiresAt;
    if (!live || !sameText(given, pairing.code)) {
      if (live) pairing.tries++;
      refuse(403, 'bad_code', 'that code is wrong or has expired');
    }
    pairing = null;
    const token = randomBytes(32).toString('base64url');
    const device = { id: `d_${random(8)}`, name, tokenHash: sha256(token).toString('hex'), createdAt: now, lastSeenAt: now, push: null, ...(agents ? { agents } : {}) };
    state.devices.push(device);
    save();
    changed();
    return reply(res, 200, { deviceId: device.id, token, agents });
  }
  const device = deviceFor(req);
  if (!device) refuse(401, 'unauthorized', 'pair this device first');
  sweep();
  if (req.method === 'GET' && path === '/api/state') {
    const q = query(req);
    if (q.has('since')) {
      const since = Math.trunc(Number(q.get('since')) || 0);
      // A since above rev means the broker restarted: answer at once.
      await waitUntil(() => rev !== since, seconds(q.get('wait'), 25) * 1000, res);
    }
    if (!state.devices.includes(device)) refuse(401, 'unauthorized', 'this device was unpaired');
    return reply(res, 200, phoneState(device));
  }
  if (post && (m = path.match(/^\/api\/requests\/(r_[a-z0-9]{8})\/(answer|deny|handled)$/))) {
    const r = requests.find(x => x.id === m[1] && covers(device, x.agent));
    if (!r) refuse(404, 'not_found', 'no such request');
    if (r.status !== 'pending') refuse(409, 'not_pending', `this request is ${r.status}`);
    if (r.answering) refuse(409, 'answering', 'this request is being answered');
    if (m[2] === 'deny') finish(r, 'denied');
    else if (m[2] === 'handled') {
      if (!['credentials', 'code', 'link'].includes(r.kind) || Object.keys(body).length) {
        refuse(422, 'invalid', 'only a sign-in, a code or a link can be finished in the viewer');
      }
      finish(r, 'handled');
    } else await answer(r, body);
    return reply(res, 200, { ok: true, ...(r.kind === 'credentials' ? { saved: r.saved } : {}) });
  }
  if (post && path === '/api/viewer') {
    if (device.agents) refuse(403, 'forbidden', 'a program cannot let a browser in to the viewer');
    if (!gate) refuse(404, 'not_found', 'the gate to the viewer is off');
    return reply(res, 200, viewPass(device, body.code === true));
  }
  if (post && path === '/api/push/subscribe') {
    const sub = body.subscription;
    if (!sub || typeof sub.endpoint !== 'string' || sub.endpoint.length > 2048 || !pushAllowed(sub.endpoint, PUSH_HOSTS)) {
      refuse(422, 'invalid', 'the subscription must be on a known push service');
    }
    if (!subscriptionKeysOk(sub.keys)) refuse(422, 'invalid', 'the subscription keys are not valid');
    device.push = { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, origin: originOf(req) };
    save();
    changed();
    return reply(res, 200, { ok: true });
  }
  if (post && path === '/api/push/unsubscribe') {
    if (device.push) { device.push = null; save(); changed(); }
    return reply(res, 200, { ok: true });
  }
  if (post && path === '/api/push/test') {
    if (!device.push) refuse(409, 'not_subscribed', 'notifications are off on this device');
    const status = await pushTo(device, TEST_NOTICE, 300);
    if (status < 200 || status > 299) refuse(502, 'push_failed', `the push service answered ${status || 'nothing'}`);
    return reply(res, 200, { ok: true });
  }
  if (post && path === '/api/unpair') {
    state.devices = state.devices.filter(d => d !== device);
    save();
    changed();
    return reply(res, 200, { ok: true });
  }
  refuse(404, 'not_found', 'no such endpoint');
});

async function runService() {
  checkSocketPath();
  prepareDir();
  if (await agentCall('GET', '/agent/status').then(() => true, () => false)) {
    console.error(`agent-box: a broker already runs on ${SOCK}`);
    process.exit(1);
  }
  try { unlinkSync(SOCK); } catch {}
  loadState();
  const agentServer = createServer(agentApi);
  const phoneServer = createServer(phoneApi);
  for (const [server, where] of [[agentServer, SOCK], [phoneServer, `127.0.0.1:${PORT}`]]) {
    server.on('error', error => {
      console.error(`agent-box: the broker can't listen on ${where} (${error.code === 'EADDRINUSE' ? 'something else uses it' : error.message})`);
      process.exit(1);
    });
  }
  const umask = process.umask(0o177);   // the socket is created 600
  try { agentServer.listen(SOCK); } finally { process.umask(umask); }
  await new Promise(r => agentServer.once('listening', r));
  chmodSync(SOCK, 0o600);
  phoneServer.listen(PORT, '127.0.0.1');
  await new Promise(r => phoneServer.once('listening', r));
  if (GATE_PORT > 0) await startGate();
  const fd = openSync(PIDFILE, 'w', 0o600);
  writeSync(fd, `${process.pid}\n`);
  closeSync(fd);
  const ticker = setInterval(sweep, 250);
  const keeper = setInterval(() => void keepSessions(), 10 * 60_000);
  setTimeout(() => void keepSessions(), number(env.BOX_SESSIONS_FIRST_SECONDS, 60) * 1000).unref();
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    clearInterval(ticker);
    clearInterval(keeper);
    for (const r of requests) dropValues(r);
    gate?.close();
    for (const server of [agentServer, phoneServer]) { server.close(); server.closeAllConnections(); }
    // A typing under way has its value already. Let it end (at most 10 s), so it still
    // empties the password field; a service manager would kill it with the broker.
    await Promise.race([typingQueue, new Promise(r => setTimeout(r, 10_000))]);
    try { unlinkSync(SOCK); } catch {}
    try { if (readFileSync(PIDFILE, 'utf8').trim() === String(process.pid)) unlinkSync(PIDFILE); } catch {}
    process.exit(0);
  };
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, shutdown);
  log(`${VERSION} on http://127.0.0.1:${PORT}/ (sign-in app) and ${SOCK} (agents); ${state.devices.length} device(s) paired`);
}

// ================================================================================
// The client: what `agent-box login` and `agent-box broker` run
// ================================================================================

function agentCall(method, path, body) {
  return new Promise((done, failed) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = httpRequest({ socketPath: SOCK, method, path,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {} }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        let parsed = {};
        try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
        done({ status: res.statusCode, data: parsed });
      });
    });
    req.on('error', failed);
    req.end(data);
  });
}

const say = line => console.log(`agent-box: ${line}`);
const warn = line => console.error(`agent-box: ${line}`);
const stop = (code, line) => { (code === 0 ? say : warn)(line); process.exit(code); };
const running = () => agentCall('GET', '/agent/status').then(r => r.status === 200 ? r.data : null, () => null);
const pairedDevices = () => { try { return readState()?.devices?.length || 0; } catch { return 0; } };
const localUrl = `http://127.0.0.1:${PORT}/`;
const appUrl = () => env.BOX_BROKER_APP_URL || localUrl;
// Where the phone opens the app: the published address, or where it will be once published.
const phoneUrl = () => env.BOX_BROKER_APP_URL || (env.BOX_BROKER_TAILNET_HOST ? `https://${env.BOX_BROKER_TAILNET_HOST}:8444/` : "this machine's Tailscale address on port 8444");
const serveCommand = () => `${env.BOX_BROKER_TS || 'tailscale'} serve --bg --https=8444 http://127.0.0.1:${PORT}`;
const minutes = ms => { const m = Math.max(1, Math.round(ms / 60_000)); return `${m} minute${m === 1 ? '' : 's'}`; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Start the service in the background, as `agent-box login` does when a device is paired.
async function startInBackground() {
  checkSocketPath();
  prepareDir();
  const out = openSync(LOGFILE, 'a', 0o600);
  spawn(process.execPath, [SELF, 'run'], { detached: true, stdio: ['ignore', out, out], env }).unref();
  closeSync(out);
  for (let i = 0; i < 50; i++) {
    await sleep(100);
    if (await running()) return true;
  }
  return false;
}

const NO_DEVICE = 'no device is paired with the login broker. Use another way to sign in (see the agent-box skill).';

async function needBroker() {
  checkSocketPath();
  if (await running()) return;
  if (!pairedDevices()) stop(8, NO_DEVICE);
  if (!await startInBackground()) stop(8, `the login broker didn't start (see ${LOGFILE}). Use another way to sign in.`);
}

// Keep the box awake until the request ends; never shorten a longer hold. Same file as `agent-box hold`.
function holdBox(until) {
  const script = 'u=$1; h=$(cat /tmp/box-hold-until 2>/dev/null || echo 0); case $h in ""|*[!0-9]*) h=0 ;; esac; ' +
    'if [ "$u" -gt "$h" ]; then echo "$u" > /tmp/box-hold-until; fi';
  spawnSync(BOX_CMD, ['exec', 'sh', '-c', script, 'sh', String(Math.ceil(until / 1000))], { stdio: 'ignore', timeout: 20_000 });
}

function parseLogin(argv) {
  const o = { site: null, mode: 'credentials', as: env.AGENT_BOX_AS || null, wait: 100, enter: true, page: null, keyboard: false, note: null,
    again: false, newAccount: false, account: null, entry: null, show: null, open: null };
  const modes = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], value = () => { const v = argv[++i]; if (v === undefined) stop(2, `${a} needs a value`); return v; };
    if (a === '--username') modes.push('username');
    else if (a === '--password') modes.push('password');
    else if (a === '--code') modes.push('code');
    else if (a === '--cancel') modes.push('cancel');
    else if (a === '--human') { modes.push('handoff'); o.note = value(); }
    else if (a === '--ask') { modes.push('approval'); o.note = value(); }
    else if (a === '--device') { modes.push('device'); o.note = value(); }
    else if (a === '--link') modes.push('link');
    else if (a === '--new-account') o.newAccount = true;
    else if (a === '--again') o.again = true;
    else if (a === '--for') o.account = value();
    else if (a === '--entry') o.entry = value();
    else if (a === '--note') o.note = value();
    else if (a === '--show') o.show = value();
    else if (a === '--open') o.open = value();
    else if (a === '--as') o.as = value();
    else if (a === '--wait') o.wait = value();
    else if (a === '--no-enter') o.enter = false;
    else if (a === '--page') o.page = value();
    else if (a === '--keyboard') o.keyboard = true;
    else if (a.startsWith('-')) stop(2, `unknown option ${a}`);
    else if (o.site === null) o.site = a;
    else stop(2, 'give one site, such as github.com');
  }
  if (modes.length > 1) stop(2, 'use one of --username, --password, --code, --link, --device, --ask, --human and --cancel');
  if (modes.length) o.mode = modes[0];
  if (o.newAccount && modes.length) stop(2, '--new-account goes with the site alone');
  if ((o.show || o.open) && o.mode !== 'device') stop(2, '--show and --open go with --device');
  if (o.account !== null && (!plain(o.account) || o.account.length > 60)) stop(2, '--for takes a name of 1 to 60 characters, with a letter or a digit');
  if (o.account) o.account = o.account.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!o.site) stop(2, LOGIN_USAGE);
  o.site = siteFrom(o.site);
  if (!validSite(o.site)) stop(2, `"${o.site}" isn't a site; give its host name, such as github.com`);
  if (!/^\d+$/.test(String(o.wait)) || Number(o.wait) > 300) stop(2, '--wait is a number of seconds from 0 to 300');
  o.wait = Number(o.wait);
  if (o.mode === 'approval' && o.as?.trim().length > 60) stop(2, '--as takes at most 60 characters');
  if (o.as) o.as = o.as.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 60) || null;
  if (o.note !== null && (!o.note.trim() || o.note.length > 200)) stop(2, 'describe the action in 1 to 200 characters');
  return o;
}

const LOGIN_USAGE = `usage: agent-box login <site> [--for <company>] [--again] [--as <label>] [--wait <seconds>]
       agent-box login <site> --new-account [--for <company>] [--note "<what to know first>"]
       agent-box login <site> --username [--for <company> | --entry <name>] [--page <text>]
       agent-box login <site> --password [--no-enter] [--page <text>] [--keyboard]
       agent-box login <site> --code [--again] [--no-enter] [--as <label>] [--wait <seconds>] [--page <text>]
       agent-box login <site> --link [--as <label>] [--wait <seconds>]
       agent-box login <site> --device "<what to approve>" [--show <number>] [--open <https address>]
       agent-box login <site> --ask "<one action>" [--as <label>] [--wait <seconds>]
       agent-box login <site> --human "<what to do>" [--as <label>] [--wait <seconds>]
       agent-box login <site> --cancel`;

// --- logins saved in the box's vault ---

const plain = value => String(value || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
// The company in an entry the broker saved for one: "Acme (login.example.com)". Null for any other name.
const companyIn = entry => /^(.+) \([^()]+\)$/.exec(entry.name.split('/').pop())?.[1] ?? null;

// The saved login to use on this site, or null. Only names and hosts come back from the box,
// never a value. When it can't tell which one is meant, it says so instead of guessing.
function savedLogin(o) {
  const got = spawnSync(BOX_CMD, ['secret', 'find', o.site], { encoding: 'utf8', timeout: 40_000, stdio: ['ignore', 'pipe', 'ignore'] });
  if (got.status !== 0) return null;
  let list = [];
  for (const line of got.stdout.split('\n')) { try { const e = JSON.parse(line); if (e?.name && sameSite(e.host, o.site)) list.push(e); } catch {} }
  if (o.entry) {
    const named = list.find(e => e.name === o.entry);
    if (!named) stop(2, `no saved login for ${o.site} is called "${o.entry}"; agent-box secret find ${o.site} lists them`);
    return named;
  }
  const exact = list.filter(e => normHost(e.host) === o.site);
  if (exact.length) list = exact;
  const names = entries => entries.map(e => `"${e.name}"`).join(', ');
  if (o.account) {
    // The whole name must match: "Arm" is not "Charm".
    const own = list.filter(e => companyIn(e) !== null && plain(companyIn(e)) === plain(o.account));
    if (own.length === 1) return own[0];
    if (own.length) stop(4, `several saved logins for ${o.site} are for ${o.account}: ${names(own)}. Pick one with --entry <name>.`);
    const unnamed = list.filter(e => companyIn(e) === null);
    if (!unnamed.length) return null;
    stop(4, `no saved login for ${o.site} says that it is for ${o.account}. There ${unnamed.length === 1 ? 'is' : 'are'} ${names(unnamed)}. If that is this company's account, pick it with --entry <name>. If not, ask the user: agent-box login ${o.site} --again --for "${o.account}"`);
  }
  // Saved for one company on a sign-in page that many share: another company's page must not get it.
  const shared = list.filter(e => companyIn(e) !== null);
  if (list.length === 1 && !shared.length) return list[0];
  const own = list.find(e => e.name === o.site);
  if (own) return own;
  if (!list.length) return null;
  stop(4, `${list.length === 1 ? 'the saved login' : 'the saved logins'} for ${o.site}: ${names(list)}. Say whose account this page wants with --for <company>, or pick one with --entry <name>.`);
}

async function typeSaved(o, saved, field) {
  if (field === 'username' && !saved.username) stop(7, `the saved login for ${o.site} has no username. Ask the user: agent-box login ${o.site} --again`);
  const enter = field !== 'username' && o.enter;
  const args = ['type-secret', saved.name, ...(field === 'username' ? ['--username'] : field === 'code' ? ['--totp'] : []),
    ...(field !== 'username' && !o.enter ? ['--no-enter'] : []), ...(o.page ? ['--page', o.page] : []), ...(o.keyboard ? ['--keyboard'] : [])];
  const { exit, message } = await runTyping(args, Buffer.alloc(0), { field, site: o.site, enter });
  (exit === 0 ? say : warn)(message);
  if (exit === 0 && field === 'password' && !o.enter) say('submit the form before any snapshot (snapshots show password fields).');
  if (exit === 0 && field === 'username') say(`next, click the password field and run: agent-box login ${o.site} --password${which(o)}`);
  process.exit(exit);
}
const which = o => o.entry ? ` --entry "${o.entry}"` : o.account ? ` --for "${o.account}"` : '';

// Ask for something and wait for the answer. Returns the request once it isn't pending.
async function ask(o, kind) {
  const { status, data } = await agentCall('POST', '/agent/requests', { kind, site: o.site, agent: o.as,
    note: o.note || (kind === 'credentials' && o.again ? 'The saved login did not work.' : null),
    ...(o.account ? { account: o.account } : {}), ...(o.newAccount ? { newAccount: true } : {}),
    ...(o.show ? { show: o.show } : {}), ...(o.open ? { openUrl: o.open } : {}),
    viewerUrl: kind === 'approval' ? null : env.BOX_BROKER_VIEWER_URL || null });
  if (status >= 400) {
    if (data.error === 'no_device') stop(8, NO_DEVICE);
    if (data.error === 'already_used') stop(7, data.detail);
    if (data.error === 'no_page') stop(5, `no page in the box is on ${o.site}. Open the sign-in page first, then run this again.`);
    if (data.error === 'box_unreachable') stop(5, `the box's browser doesn't answer. Run agent-box up, open the sign-in page, then run this again.`);
    stop(data.error === 'invalid' ? 2 : 1, data.detail || `the broker answered ${status}`);
  }
  let r = data.request;
  if (OPEN.includes(r.status)) holdBox(Math.max(r.expiresAt, Date.now()));
  if (status === 201) warn(`sent a request to the sign-in app. Waiting up to ${o.wait} s for the answer.`);
  if (r.status === 'pending' && o.wait > 0) {
    const got = await agentCall('GET', `/agent/requests/${r.id}?wait=${o.wait}`);
    if (got.status !== 200) stop(7, got.data.detail || 'the request is no longer available');
    r = got.data.request;
  }
  return r;
}

// Every way a request can end, as the agent hears it. Returns only for ready and done.
function ended(o, r) {
  const what = { credentials: r.newAccount ? 'new account' : 'sign-in', code: 'code', link: 'link', device: 'approval', handoff: 'step', approval: 'action' }[r.kind];
  if (r.status === 'pending') {
    stop(75, `the user hasn't answered yet; the request stays open ${minutes(r.expiresAt - Date.now())} more. Run the same command again to keep waiting.`);
  }
  if (r.status === 'denied') {
    stop(6, `the user ${['handoff', 'device'].includes(r.kind) ? "tapped Can't for" : 'denied'} the ${what} for ${o.site}. Don't ask again; tell the user and ask how to go on.`);
  }
  if (r.status === 'expired') stop(7, `nobody answered, so the ${what} request for ${o.site} expired. Run the same command to ask again, or sign in another way.`);
  if (r.status === 'cancelled') stop(7, `the ${what} request for ${o.site} was cancelled.`);
  if (r.status === 'handled') stop(9, `the user finished in the viewer. Check the page on ${o.site} before continuing. Nothing was sent to type.`);
  if (r.status === 'unused') stop(7, `the ${what} for ${o.site} wasn't used in time and was dropped. Run the same command to ask again.`);
}

async function type(o, field) {
  const { status, data } = await agentCall('POST', '/agent/type', { site: o.site, field, enter: o.enter, agent: o.as,
    ...(o.account ? { account: o.account } : {}), ...(o.page ? { page: o.page } : {}), ...(o.keyboard ? { keyboard: true } : {}) });
  if (status === 404 && data.error === 'nothing_held') {
    const saved = field !== 'code' && !/sent no username/.test(data.detail || '') && savedLogin(o);
    if (saved) return typeSaved(o, saved, field);
    if (/sent no username/.test(data.detail || '')) stop(7, `the user sent no username for ${o.site}, only a password. Click the password field, then run: agent-box login ${o.site} --password`);
    if (/under this name/.test(data.detail || '')) stop(7, `${data.detail}.`);
    if (field === 'code') stop(7, `no code is held for ${o.site}. Run: agent-box login ${o.site} --code`);
    stop(7, `no login is held for ${o.site}: it was used, or it ran out. To ask again, run: agent-box login ${o.site}`);
  }
  if (status >= 400) stop(data.error === 'invalid' ? 2 : 1, data.detail || `the broker answered ${status}`);
  if (data.message) (data.exit === 0 ? say : warn)(data.message);
  if (data.exit === 0) {
    if (field === 'password' && !o.enter) say('submit the form before any snapshot (snapshots show password fields).');
    if (field === 'username') say(`next, click the password field and run: agent-box login ${o.site} --password${which(o)}`);
  } else if ([3, 4, 5].includes(data.exit)) {
    warn(`the ${field} is still held${field === 'code' ? ' for 2 minutes' : ''}; fix that and run the same command again.`);
  }
  process.exit(data.exit);
}

// The open requests on this site that this agent may have made.
const openFor = async o => ((await agentCall('GET', `/agent/requests?site=${encodeURIComponent(o.site)}`)).data.requests || []).filter(r => sameAgent(r.agent, o.as));

async function login(argv) {
  const o = parseLogin(argv);
  if (o.mode === 'cancel') {
    checkSocketPath();
    if (!await running()) stop(0, `nothing to cancel for ${o.site}.`);
    // Only this agent's own, and with --for only that company's. Another agent may be waiting on the same page.
    const open = (await openFor(o)).filter(r => !o.account || r.account === o.account);
    for (const r of open) await agentCall('POST', `/agent/requests/${r.id}/cancel`);
    stop(0, open.length ? `cancelled ${open.length} request${open.length === 1 ? '' : 's'} for ${o.site}; nothing is held for it now.` : `nothing to cancel for ${o.site}.`);
  }
  checkSocketPath();
  const up = await running();
  if (o.mode === 'username' || o.mode === 'password') {
    if (!up) { const saved = savedLogin(o); if (saved) return typeSaved(o, saved, o.mode); }
    await needBroker();
    return type(o, o.mode);
  }
  const kind = o.mode;
  // The box's own vault comes before the user, unless they are already being asked, or the
  // agent says the saved login didn't work.
  if (['credentials', 'code'].includes(kind) && !o.again) {
    const open = up ? (await openFor(o)).filter(r => r.kind === kind && r.account === o.account) : [];
    const saved = !open.length && savedLogin(o);
    if (saved && kind === 'code' && saved.totp) return typeSaved(o, saved, 'code');
    if (saved && kind === 'credentials') {
      say(`a login for ${o.site} is saved in the box's vault ("${saved.name}"); the user isn't needed.`);
      if (o.newAccount) say('So there is already an account here. Sign in with it instead of creating one.');
      say(`Click the username field and run: agent-box login ${o.site} --username${which(o)}, then click the password field and run: agent-box login ${o.site} --password${which(o)}`);
      say(`If the site refuses it, ask the user: agent-box login ${o.site} --again${which(o)}`);
      return;
    }
  }
  await needBroker();
  const r = await ask(o, kind);
  ended(o, r);
  if (kind === 'approval') {
    if (r.status !== 'approved') stop(7, 'no permission was granted');
    stop(0, `the user allowed the requested action on ${o.site} once. Check the page before proceeding.`);
  }
  if (kind === 'code') return type(o, 'code');
  if (kind === 'handoff') stop(0, `the user tapped Done for ${o.site}. Carry on.`);
  if (kind === 'device') stop(0, `the user approved it on their own device. Check the page on ${o.site}; give it a few seconds.`);
  if (kind === 'link') stop(0, `the link that ${o.site} sent is open in a new tab of the box (agent-box tabs). Look at that tab, then at your own page, and close the one you don't need.`);
  if (r.create) {
    say(`the user wants a new account on ${o.site}. The box made its password and saved it in the vault, so it also signs in next time.`);
    say(`Fill the rest of the form first. Then click the email field and run: agent-box login ${o.site} --username${which(o)}`);
    say(`Last, click each password field, the repeat field too, and run: agent-box login ${o.site} --password --no-enter${which(o)}. Then press the button; no snapshot before that.`);
    return;
  }
  if (r.newAccount) say('The user already has an account here. Sign in with it instead of creating one.');
  say(`the user sent the login for ${o.site}; it's held until used, for ${minutes(HOLD_MS)} at most.`);
  if (r.saved) say("It's also saved in the box's vault, so the next sign-in here needs nobody.");
  say(`Click the username field and run: agent-box login ${o.site} --username${which(o)}, then click the password field and run: agent-box login ${o.site} --password${which(o)}`);
}

// --- for the user ---------------------------------------------------------------

function pairingSteps(published) {
  return [
    'None of your devices is paired yet. Use a separate pairing code for each device.',
    `  - On this computer, open ${localUrl} in your browser.`,
    ...(published ? [] : [`  - For a phone, first run ${serveCommand()}`]),
    `  - On your iPhone, open ${phoneUrl()} in Safari, tap Share, then Add to Home Screen, and open Agent Box from the Home Screen.`,
    '  - Run agent-box broker pair, and type the code it prints into the app.',
    "  - In the app's settings, turn on notifications.",
  ];
}

async function status() {
  checkSocketPath();
  const s = await running();
  const published = !!env.BOX_BROKER_APP_URL;
  if (!s) {
    const n = pairedDevices();
    console.log(`agent-box broker: off${n ? ` (${n} device${n === 1 ? '' : 's'} paired; agent-box login starts it when an agent asks)` : ''}. Start it with: agent-box broker on`);
    return;
  }
  console.log(`agent-box broker: on, version ${s.version}`);
  console.log(`  this computer: ${localUrl}`);
  if (published) console.log(`  Tailscale: ${appUrl()}`);
  if (!s.devices.some(d => !d.agents)) for (const line of pairingSteps(published)) console.log(`  ${line}`);
  else if (!published) console.log(`  To reach it from your phone, run once: ${serveCommand()}`);
  if (s.viewerGate) console.log(`  live view, for paired devices only: port ${s.viewerGate}`);
  for (const d of s.devices) {
    const seen = d.lastSeenAt ? `, last seen ${minutes(Date.now() - d.lastSeenAt)} ago` : '';
    console.log(d.agents ? `  program: ${d.name} (${d.id}), only for agents named "${d.agents}..."${seen}`
      : `  device: ${d.name} (${d.id}), notifications ${d.push ? 'on' : 'off'}${seen}`);
  }
  if (s.pending) console.log(`  ${s.pending} request${s.pending === 1 ? '' : 's'} waiting for an answer`);
}

async function pair() {
  checkSocketPath();
  if (!await running()) stop(8, 'the broker is off. Start it with: agent-box broker on');
  const { data } = await agentCall('POST', '/agent/pair');
  console.log(`Pairing code: ${data.code.slice(0, 4)} ${data.code.slice(4)} (for one device, valid ${minutes(data.expiresAt - Date.now())})`);
  console.log(`On this computer, open ${localUrl} and type the code.`);
  console.log(`Or on a phone, open the Agent Box app (${phoneUrl()}) and type the code.`);
  if (!env.BOX_BROKER_APP_URL) console.log(`For phone access only, run once: ${serveCommand()}`);
}

async function unpair(argv) {
  const all = argv[0] === '--all';
  const id = all ? null : argv[0];
  if (!all && !/^d_[a-z0-9]+$/.test(id || '')) stop(2, 'usage: agent-box broker unpair <device id>|--all (ids from agent-box broker status)');
  checkSocketPath();
  let removed;
  if (await running()) removed = (await agentCall('POST', '/agent/unpair', all ? { all: true } : { deviceId: id })).data.removed;
  else {
    let data = null;
    try { data = readState(); } catch { stop(1, `can't read ${STATE}`); }
    if (!data?.devices?.length) stop(0, 'no device is paired.');
    const before = data.devices.length;
    data.devices = all ? [] : data.devices.filter(d => d.id !== id);
    removed = before - data.devices.length;
    if (removed) { prepareDir(); writeState(data); }
  }
  stop(0, removed ? `unpaired ${removed} device${removed === 1 ? '' : 's'}.` : 'no such device; see agent-box broker status.');
}

async function pushTest() {
  checkSocketPath();
  if (!await running()) stop(8, 'the broker is off. Start it with: agent-box broker on');
  const { data } = await agentCall('POST', '/agent/push-test');
  if (!data.sent && !data.failed) stop(1, "no device has notifications on. Turn them on in the app's settings.");
  stop(data.failed ? 1 : 0, `sent ${data.sent} test notification${data.sent === 1 ? '' : 's'}${data.failed ? `; ${data.failed} failed (see the broker's log)` : ''}.`);
}

// Stop a broker started in the background (by login, or broker on on Linux).
async function stopService() {
  let pid;
  try { pid = Number(readFileSync(PIDFILE, 'utf8').trim()); } catch {}
  const ours = pid > 1 && spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).stdout?.includes('box-broker.mjs');
  if (!ours) { if (await running()) stop(1, 'a broker runs, but not one this command started; stop it with agent-box broker off'); stop(0, 'the broker is not running.'); }
  process.kill(pid, 'SIGTERM');
  for (let i = 0; i < 50 && await running(); i++) await sleep(100);
  stop(0, 'broker stopped.');
}

async function doctor() {
  const s = Buffer.byteLength(SOCK) > 103 ? null : await running();
  if (!s) {
    const n = pairedDevices();
    console.log(n ? `login broker is off; agent-box login starts it (${n} device${n === 1 ? '' : 's'} paired)`
      : 'login broker is off (optional: sign-ins from a computer or phone; see the README)');
    return;
  }
  const push = s.devices.filter(d => d.push).length;
  console.log(s.devices.length ? `login broker is on, ${s.devices.length} device${s.devices.length === 1 ? '' : 's'} paired, ${push} with notifications`
    : 'login broker is on, no device paired yet (agent-box broker pair)');
  if (env.BOX_BROKER_APP_URL) console.log(`login broker's app published at ${env.BOX_BROKER_APP_URL}`);
  else console.log(`login broker's app isn't published; to reach it from your phone: ${serveCommand()}`);
}

const [command, ...rest] = process.argv.slice(2);
switch (command) {
  case 'run': await runService(); break;
  case 'login': await login(rest); break;
  case 'status': await status(); break;
  case 'pair': await pair(); break;
  case 'unpair': await unpair(rest); break;
  case 'test': await pushTest(); break;
  case 'stop': await stopService(); break;
  case 'start': {
    checkSocketPath();
    if (await running()) stop(0, 'the broker is already running.');
    if (!await startInBackground()) stop(1, `the broker didn't start; see ${LOGFILE}`);
    stop(0, 'the broker runs in the background until this machine restarts; run agent-box broker on again after a restart.');
  }
  case 'ping': checkSocketPath(); process.exit(await running() ? 0 : 1); break;
  case 'url': { checkSocketPath(); if (!await running()) process.exit(1); console.log(`sign-in app on this computer: ${localUrl}`); if (env.BOX_BROKER_APP_URL) console.log(`sign-in app on Tailscale: ${appUrl()}`); break; }
  case 'doctor': await doctor(); break;
  default:
    console.error('usage: box-broker run | login <site> [...] | status | pair | unpair <id>|--all | test | start | stop');
    process.exit(2);
}
