// Checks the kept sign-ins (box-sessions.mjs) against a stand-in site and a fresh Chrome.
// Run: node tests/sessions-check.mjs (Node 22+). CHROME_BIN can select the browser.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const COMMAND = fileURLToPath(new URL('../box-sessions.mjs', import.meta.url));
const chrome = (process.env.CHROME_BIN ? [process.env.CHROME_BIN] : ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'google-chrome', 'chromium'])
  .find(c => c.includes('/') ? existsSync(c) : spawnSync('which', [c]).status === 0);
if (!chrome) { console.log('SKIP sessions-check: no Chrome or Chromium found. Set CHROME_BIN to run it.'); process.exit(0); }
const TMP = mkdtempSync(join(tmpdir(), 'agent-box-sessions-'));
const FILE = join(TMP, 'config', 'sessions.json');
const checks = [];

// The site. `mode` is what it does with the visitor.
let mode = 'in';
const visits = [];
const page = body => `<!doctype html><title>Site</title><body>${body}`;
const site = createServer((req, res) => {
  const path = req.url.split('?')[0];
  visits.push(req.url);
  const html = body => res.writeHead(200, { 'content-type': 'text/html' }).end(page(body));
  if (path === '/login') return html('<form><input name=user><input type=password><button>Sign in</button></form>');
  if (path === '/home') {
    if (mode === 'redirect') return res.writeHead(302, { location: '/login' }).end();
    if (mode === 'header') return html('<button>Sign In</button><h1>Welcome</h1>');       // same address, but nobody is signed in
    if (mode === 'late') return html('<main></main><script>setTimeout(() => { document.querySelector("main").attachShadow({ mode: "open" }).innerHTML = "<input type=password>"; }, 700)</script>');
    if (mode === 'down') return req.socket.destroy();
    return html('<h1>My orders</h1><a href="/settings">Settings</a>');
  }
  res.writeHead(404).end();
});
site.listen(0, '127.0.0.1'); await once(site, 'listening');
const ORIGIN = `http://127.0.0.1:${site.address().port}`, HOST = `127.0.0.1:${site.address().port}`;

const browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${join(TMP, 'chrome')}`, '--no-first-run', 'about:blank',
  ...(process.env.CI ? ['--no-sandbox'] : [])], { stdio: ['ignore', 'ignore', 'pipe'] });
try {
  let said = '';
  browser.stderr.on('data', c => { said += c; });
  for (let i = 0; i < 150 && !/ws:\/\/[^:]+:(\d+)\//.test(said); i++) await new Promise(r => setTimeout(r, 100));
  const CDP = /ws:\/\/[^:]+:(\d+)\//.exec(said)?.[1];
  assert.ok(CDP, `Chrome didn't start: ${said.slice(-500)}`);
  const run = (...args) => new Promise(done => {
    const child = spawn(process.execPath, [COMMAND, ...args], { env: { ...process.env, BOX_SESSIONS_FILE: FILE, BOX_CDP_PORT: CDP,
      BOX_SESSIONS_SETTLE_MS: '1100', BOX_SESSIONS_LOAD_MS: '6000' } });
    let out = '';
    child.stdout.on('data', c => { out += c; }); child.stderr.on('data', c => { out += c; });
    child.on('close', code => done({ code, out }));
  });
  const tabs = async () => (await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json()).filter(t => t.type === 'page').length;
  const kept = () => JSON.parse(readFileSync(FILE, 'utf8')).sites;
  const before = await tabs();

  let r = await run('list');
  assert.equal(r.code, 0); assert.match(r.out, /no sign-ins are kept yet/);
  for (const bad of ['nonsense', 'http://example.com/home', 'ftp://example.com/']) assert.equal((await run('keep', bad)).code, 2, bad);
  mode = 'redirect';
  r = await run('keep', `${ORIGIN}/home`);
  assert.equal(r.code, 1, r.out); assert.match(r.out, /sign-in page/);
  assert.ok(!existsSync(FILE));
  checks.push('An address that leads to a sign-in page is not recorded');

  mode = 'in';
  r = await run('keep', `${ORIGIN}/home?token=hush#hush`, '--as', 'Site');
  assert.equal(r.code, 0, r.out);
  assert.ok(!readFileSync(FILE, 'utf8').includes('hush') && !visits.at(-1).includes('hush'));
  assert.equal(statSync(FILE).mode & 0o777, 0o600);
  assert.deepEqual(kept().map(s => [s.site, s.name, s.url, s.state]), [[HOST, 'Site', `${ORIGIN}/home`, 'in']]);
  const first = kept()[0];
  assert.equal((await run('check', HOST)).code, 0);
  assert.ok(kept()[0].okAt > first.okAt && kept()[0].addedAt === first.addedAt);
  checks.push('A signed-in page is kept without what follows ? or #, in a private file; a check moves its dates');

  for (const how of ['redirect', 'header', 'late']) {
    mode = 'in'; await run('check');
    const ok = kept()[0].okAt;
    mode = how;
    r = await run('check', HOST);
    assert.equal(r.code, 1, `${how}: ${r.out}`);
    assert.match(r.out, /signed out; last signed in/);
    assert.deepEqual([kept()[0].state, kept()[0].okAt], ['out', ok], how);
  }
  checks.push('Signed out shows as a move to the sign-in page, a new Sign in button, or a password field that comes late in a shadow root');

  mode = 'down';
  r = await run('check', HOST);
  assert.equal(r.code, 3, r.out);
  assert.equal(kept()[0].state, 'out');
  mode = 'in';
  const count = visits.length;
  r = await run('check', '--due', '20');
  assert.match(r.out, /nothing is due/);
  assert.equal(visits.length, count);
  writeFileSync(FILE, JSON.stringify({ sites: kept().map(s => ({ ...s, triedAt: new Date(Date.now() - 21 * 3_600_000).toISOString() })) }));
  r = await run('check', '--due', '20');
  assert.match(r.out, /Site \(.*\): signed in/);
  assert.equal(kept()[0].state, 'in');
  checks.push("A page that doesn't load changes nothing but the date of the try; --due visits only what is due");

  assert.equal((await run('check', 'nowhere.example')).code, 2);
  assert.ok(!(await run('list', '--json')).out.includes('"seen"'));
  assert.equal((await run('drop', HOST)).code, 0);
  assert.deepEqual(kept(), []);
  assert.equal((await run('drop', HOST)).code, 2);
  assert.equal(await tabs(), before);
  checks.push('list, drop and unknown sites; no visit leaves a tab open');
  console.log(JSON.stringify({ checks }, null, 1));
  console.log(`PASS: ${checks.length} session checks`);
} finally {
  browser.kill(); await once(browser, 'exit').catch(() => {});
  site.close(); site.closeAllConnections();
  rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
// Chrome's updater can outlive it and hold this process's pipe open.
process.exit();
