// Checks the gate to the viewer (box-broker-gate.mjs) with the real broker and a stand-in for the
// viewer: who is let in, what reaches the viewer, and that unpairing ends an open view.
// The last part opens a link from the app in Chrome, over HTTPS. It needs Chrome and openssl.
// Run: node tests/gate-check.mjs (Node 22+). CHROME_BIN can select the browser.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { join } from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const TMP = mkdtempSync('/tmp/abx.');
const DIR = join(TMP, 'b');
const checks = [], children = [], servers = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const freePort = async () => { const s = createServer().listen(0, '127.0.0.1'); await once(s, 'listening'); const { port } = s.address(); s.close(); return port; };
const until = async (test, what, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const got = await test(); if (got) return got; } throw Error('never: ' + what); };

// --- the stand-in viewer: remembers what reached it, and echoes what an upgraded connection sends ---
const reached = [];
const viewer = createServer((req, res) => {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', () => {
    reached.push({ method: req.method, url: req.url, headers: req.headers, body });
    if (req.url === '/big') return res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(Buffer.alloc(3_000_000, 7));
    res.writeHead(200, { 'content-type': 'text/html', 'x-frame-options': 'DENY', 'set-cookie': ['abx_vnc=inner; Path=/', 'second=2; Path=/'] }).end('<title>desktop</title><h1>The desktop</h1>');
  });
});
viewer.on('upgrade', (req, socket) => {
  reached.push({ method: 'UPGRADE', url: req.url, headers: req.headers });
  socket.on('error', () => {});
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
  socket.pipe(socket);
});
viewer.listen(0, '127.0.0.1'); await once(viewer, 'listening'); servers.push(viewer);

const PORT = await freePort(), GATE = await freePort(), VIEW = viewer.address().port;
const HOST = 'mac.example.ts.net:8443', ORIGIN = `https://${HOST}`;
const ENV = { ...process.env, BOX_BROKER_DIR: DIR, BOX_BROKER_PORT: String(PORT), BOX_BROKER_VIEW_PORT: String(GATE), BOX_VIEW_PORT: String(VIEW),
  BOX_CDP_PORT: String(await freePort()), BOX_SESSIONS_FILE: join(TMP, 'sessions.json'), BOX_BROKER_TYPE_CMD: '/usr/bin/true', BOX_BROKER_BOX_CMD: '/usr/bin/true',
  BOX_BROKER_APP_URL: '', BOX_BROKER_VIEWER_URL: '', AGENT_BOX_AS: '' };
let output = '';
async function startBroker(extra = {}) {
  const child = spawn(process.execPath, [join(ROOT, 'box-broker.mjs'), 'run'], { env: { ...ENV, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let said = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', d => { said += d; output += d; });
  await until(() => said.includes('device(s) paired'), 'the broker to start');
  return child;
}
const stopBroker = async child => { if (child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); } };

function call(options, body) {
  return new Promise((done, failed) => {
    const data = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
    const req = request({ host: '127.0.0.1', ...options, headers: { ...(data === null ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }), ...options.headers } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString(); let json = null; try { json = JSON.parse(text); } catch {} done({ status: res.statusCode, headers: res.headers, text, json, size: Buffer.concat(chunks).length }); });
    });
    req.on('error', failed);
    req.end(data ?? undefined);
  });
}
const agent = (path, body) => call({ socketPath: join(DIR, 'agent.sock'), method: body ? 'POST' : 'GET', path }, body);
const api = (token, path, body) => call({ port: PORT, method: 'POST', path: '/api/' + path, headers: token ? { authorization: 'Bearer ' + token } : {} }, body);
const at = (path, { cookie, method = 'GET', headers = {}, body } = {}) => call({ port: GATE, method, path, headers: { host: HOST, ...(cookie ? { cookie } : {}), ...headers } }, body);
const enter = (body, headers = { origin: ORIGIN }) => at('/.agent-box/open', { method: 'POST', headers, body });
const cookieFrom = r => (r.headers['set-cookie'] || []).find(c => c.startsWith('__Host-abx_gate='))?.split(';')[0];
async function pair(extra = {}) {
  const { json } = await agent('/agent/pair', {});
  const r = await api(null, 'pair', { code: json.code, name: 'iPhone', ...extra });
  assert.equal(r.status, 200, r.text);
  return r.json;
}
// A raw upgrade. Resolves with the socket and the first bytes of the answer.
function upgrade(cookie, headers = { Origin: ORIGIN }) {
  return new Promise(done => {
    const socket = connect(GATE, '127.0.0.1', () => socket.write(['GET /websockify HTTP/1.1', `Host: ${HOST}`, 'Upgrade: websocket', 'Connection: Upgrade',
      ...(cookie ? [`Cookie: ${cookie}`] : []), ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`), '', ''].join('\r\n')));
    socket.on('error', () => {});
    socket.once('data', d => done({ socket, first: d.toString().split('\r\n')[0] }));
  });
}

let broker = await startBroker();
try {
  // --- nobody gets in without a pass -----------------------------------------------------
  let r = await at('/');
  assert.equal(r.status, 401);
  assert.ok(r.text.includes('opens only for a paired device') && !r.text.includes('The desktop'));
  assert.equal(r.headers['content-security-policy'], "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  for (const path of ['/app/ui.js', '/api/anything', '/websockify', '/vnc.html/../secret', '//evil.example.com/']) assert.equal((await at(path)).status, 401, path);
  assert.equal((await at('/', { method: 'POST', body: {} })).status, 401);
  for (const cookie of ['__Host-abx_gate=', '__Host-abx_gate=' + 'a'.repeat(43), 'abx_gate=x', '__Host-abx_gate=../../x']) assert.equal((await at('/app/ui.js', { cookie })).status, 401, cookie);
  assert.match((await upgrade()).first, / 401 /);
  assert.equal(reached.length, 0);
  for (const [path, type] of [['gate.js', 'text/javascript'], ['app.css', 'text/css'], ['icon-192.png', 'image/png']]) {
    r = await at('/.agent-box/' + path); assert.equal(r.status, 200, path); assert.ok(r.headers['content-type'].startsWith(type));
  }
  for (const path of ['', 'app.js', '../state.json', '%2e%2e/box-broker.mjs']) assert.equal((await at('/.agent-box/' + path)).status, 404, path);
  checks.push('Without a pass a browser gets only the gate page. No request and no connection reaches the viewer');

  // --- only a paired device gives a pass ---------------------------------------------------
  assert.equal((await api(null, 'viewer', {})).status, 401);
  const phone = await pair(), program = await pair({ name: 'Shop app', agents: 'Shop:' });
  assert.equal((await api(program.token, 'viewer', {})).status, 403);
  assert.equal((await api(program.token, 'viewer', { code: true })).status, 403);
  const state = async token => (await call({ port: PORT, path: '/api/state', headers: { authorization: 'Bearer ' + token } })).json;
  assert.deepEqual([(await state(phone.token)).viewerGate, (await state(program.token)).viewerGate], [true, false]);
  checks.push('Only a paired device can let a browser in. An unpaired one and a program cannot');

  // --- a ticket from the app's link ----------------------------------------------------------
  r = await api(phone.token, 'viewer', {});
  assert.equal(r.status, 200); assert.equal(r.json.seconds, 600); assert.match(r.json.ticket, /^[A-Za-z0-9_-]{43}$/);
  const { ticket } = r.json;
  assert.equal((await enter({ ticket }, { origin: 'https://evil.example.com' })).status, 403);
  assert.equal((await at('/.agent-box/open', { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'text/plain' }, body: JSON.stringify({ ticket }) })).status, 403);
  r = await enter({ ticket });
  assert.equal(r.status, 200, r.text);
  assert.match(r.headers['set-cookie'][0], /^__Host-abx_gate=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax$/);
  assert.ok(!r.text.includes(cookieFrom(r).split('=')[1]), 'the page never sees its pass');
  const cookie = cookieFrom(r);
  assert.equal((await enter({ ticket })).status, 403, 'a ticket works once');
  assert.equal((await enter({ ticket: '' })).status, 403); assert.equal((await enter({})).status, 403);

  r = await at('/', { cookie: `${cookie}; abx_vnc=inner`, headers: { 'sec-fetch-mode': 'navigate' } });
  assert.ok(r.status === 200 && r.text.includes('The desktop'));
  assert.deepEqual(r.headers['set-cookie'].map(c => c.split('=')[0]), ['abx_vnc', 'second', '__Host-abx_gate']);
  assert.equal(r.headers['x-frame-options'], 'DENY');
  let last = reached.at(-1);
  assert.equal(last.headers.cookie, 'abx_vnc=inner', 'the viewer never sees the pass');
  assert.equal(last.headers.host, HOST); assert.equal(last.headers['sec-fetch-mode'], 'navigate');
  r = await at('/big', { cookie }); assert.equal(r.size, 3_000_000); assert.equal(r.headers['set-cookie'], undefined);
  assert.equal(reached.at(-1).headers.cookie, undefined);
  r = await at('/upload?x=1', { cookie, method: 'POST', body: { hello: 'box' } });
  last = reached.at(-1); assert.deepEqual([last.method, last.url, last.body], ['POST', '/upload?x=1', '{"hello":"box"}']);
  checks.push('A ticket works once and becomes a cookie that the viewer never sees. Pages, files and uploads pass through whole');

  // --- the desktop connection -----------------------------------------------------------------
  const before = reached.length;
  assert.match((await upgrade(cookie, { Origin: 'https://evil.example.com' })).first, / 401 /);
  assert.match((await upgrade(cookie, {})).first, / 401 /);
  assert.equal(reached.length, before);
  const open = await upgrade(`${cookie}; abx_vnc=inner`);
  assert.match(open.first, / 101 /);
  assert.equal(reached.at(-1).headers.cookie, 'abx_vnc=inner'); assert.equal(reached.at(-1).headers.origin, ORIGIN);
  open.socket.write('keys'); assert.equal((await once(open.socket, 'data'))[0].toString(), 'keys');
  checks.push('The desktop connection needs the pass and the page\'s own address, and then carries bytes both ways');

  // --- a code for another browser ----------------------------------------------------------------
  const code = async () => (await api(phone.token, 'viewer', { code: true })).json.code;
  let typed = await code(); assert.match(typed, /^[A-Z2-9]{8}$/);
  assert.equal((await enter({ ticket: typed })).status, 403, 'a code is no ticket');
  r = await enter({ code: `${typed.slice(0, 4).toLowerCase()} ${typed.slice(4)}` }); assert.equal(r.status, 200);
  assert.ok(cookieFrom(r) !== cookie); assert.equal((await at('/big', { cookie: cookieFrom(r) })).status, 200);
  assert.equal((await enter({ code: typed })).status, 403, 'a code works once');
  const old = await code(); typed = await code();
  assert.equal((await enter({ code: old })).status, 403, 'a new code replaces the old one');
  for (let i = 0; i < 4; i++) assert.equal((await enter({ code: 'WRONG234' })).status, 403);
  assert.equal((await enter({ code: typed })).status, 429, 'five wrong codes end it');
  assert.equal((await enter({ ticket: (await api(phone.token, 'viewer', {})).json.ticket })).status, 200, 'and links go on working');
  assert.equal((await enter({ code: await code() })).status, 200);
  checks.push('A code opens another browser once. Five wrong ones end it, and a new code replaces it');

  // --- a restart, and unpairing ---------------------------------------------------------------------
  const unused = (await api(phone.token, 'viewer', {})).json.ticket;
  await stopBroker(broker); broker = await startBroker();
  assert.equal((await at('/big', { cookie })).status, 200, 'the pass outlives a restart');
  assert.equal((await enter({ ticket: unused })).status, 403, 'an unused ticket does not');
  const saved = readFileSync(join(DIR, 'state.json'), 'utf8');
  for (const secret of [cookie.split('=')[1], ticket, unused, typed]) assert.ok(!saved.includes(secret) && !output.includes(secret));
  const again = await upgrade(cookie); assert.match(again.first, / 101 /);
  const other = await pair({ name: 'Mac' }), mac = cookieFrom(await enter({ ticket: (await api(other.token, 'viewer', {})).json.ticket }));
  const theirs = await upgrade(mac); assert.match(theirs.first, / 101 /);
  const gone = once(again.socket, 'close');
  assert.equal((await api(phone.token, 'unpair', {})).status, 200);
  await Promise.race([gone, sleep(2000).then(() => { throw Error('the open view did not end'); })]);
  assert.equal((await at('/big', { cookie })).status, 401);
  theirs.socket.write('still'); assert.equal((await once(theirs.socket, 'data'))[0].toString(), 'still');
  theirs.socket.destroy();
  checks.push('A pass outlives a restart, and only its hash is kept. Unpairing the device ends it, and closes its open view');

  // --- the box is off, the port is taken, the gate is off --------------------------------------------
  await stopBroker(broker); broker = await startBroker({ BOX_VIEW_PORT: String(await freePort()) });
  r = await at('/', { cookie: mac }); assert.equal(r.status, 502); assert.ok(r.text.includes('The box is off') && r.headers.refresh === '5');
  await stopBroker(broker); broker = await startBroker({ BOX_BROKER_VIEW_PORT: String(VIEW) });
  assert.ok(output.includes('no gate to the viewer')); assert.equal((await api(other.token, 'viewer', {})).status, 404); assert.equal((await state(other.token)).viewerGate, false);
  await stopBroker(broker); broker = await startBroker({ BOX_BROKER_VIEW_PORT: '0' });
  assert.equal((await api(other.token, 'viewer', {})).status, 404);
  await stopBroker(broker);
  checks.push('With the box off the page says so. A port in use, or 0, costs only the gate');

  // --- days without a visit ---------------------------------------------------------------------------
  const file = JSON.parse(readFileSync(join(DIR, 'state.json'), 'utf8'));
  file.devices.find(d => d.name === 'Mac').views[0].lastSeenAt = Date.now() - 31 * 86_400_000;
  (await import('node:fs')).writeFileSync(join(DIR, 'state.json'), JSON.stringify(file));
  broker = await startBroker();
  assert.equal((await at('/big', { cookie: mac })).status, 401);
  checks.push('A pass ends after 30 days without a visit');

  // --- from the app's link to the desktop, in Chrome ------------------------------------------------------
  const chrome = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(p => p && existsSync(p));
  if (!chrome || spawnSync('openssl', ['version']).status !== 0) console.log('SKIP the browser part: it needs Chrome and openssl.');
  else {
    const NAME = 'mac.example.ts.net';
    assert.equal(spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', `/CN=${NAME}`, '-keyout', join(TMP, 'key'), '-out', join(TMP, 'cert')], { stdio: 'ignore' }).status, 0);
    const https = async to => {   // what a VPN or Tailscale does in front: HTTPS outside, plain on this machine
      const s = tls.createServer({ key: readFileSync(join(TMP, 'key')), cert: readFileSync(join(TMP, 'cert')) }, c => { const on = connect(to, '127.0.0.1'); c.on('error', () => on.destroy()); on.on('error', () => c.destroy()); c.pipe(on).pipe(c); });
      s.on('tlsClientError', () => {}); s.listen(0, '127.0.0.1'); await once(s, 'listening'); servers.push(s); return s.address().port;
    };
    const app = await https(PORT), view = await https(GATE);
    const browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + join(TMP, 'chrome'), '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--ignore-certificate-errors',
      `--host-resolver-rules=MAP ${NAME}:8444 127.0.0.1:${app}, MAP ${NAME}:8443 127.0.0.1:${view}`, ...(process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox'] : []), 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    children.push(browser);
    let said = ''; browser.stderr.on('data', d => { said += d; });
    const ws = new WebSocket(await until(() => said.match(/DevTools listening on (ws:\S+)/)?.[1], 'Chrome', 20_000));
    await once(ws, 'open');
    let next = 0; const waiting = new Map(), errors = [];
    ws.onmessage = e => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m); if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text); if (m.method === 'Log.entryAdded' && m.params.entry.source === 'security') errors.push(m.params.entry.text); };
    const cdp = (method, params = {}, sessionId) => new Promise((done, failed) => { const id = ++next; waiting.set(id, m => m.error ? failed(Error(m.error.message)) : done(m.result)); ws.send(JSON.stringify({ id, method, params, sessionId })); });
    const attach = async targetId => {
      const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
      for (const d of ['Page', 'Runtime', 'Log']) await cdp(d + '.enable', {}, sessionId);
      const js = async expression => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, sessionId)).result.value;
      return { js, go: url => cdp('Page.navigate', { url }, sessionId), has: text => until(() => js(`document.body?.innerText.includes(${JSON.stringify(text)})`), text),
        shot: async name => { if (process.env.GATE_CHECK_SHOTS) { await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 780, deviceScaleFactor: 2, mobile: true }, sessionId); await sleep(150); const { data } = await cdp('Page.captureScreenshot', { format: 'png' }, sessionId); (await import('node:fs')).writeFileSync(join(process.env.GATE_CHECK_SHOTS, name), Buffer.from(data, 'base64')); } } };
    };
    const tab = await attach((await cdp('Target.createTarget', { url: 'about:blank' })).targetId);
    await tab.go(`https://${NAME}:8444/`); await tab.has('Pair this device');
    const secret = (await agent('/agent/pair', {})).json.code;
    await tab.js(`(()=>{const n=document.querySelector('#pair-code');n.value='${secret}';n.dispatchEvent(new Event('input'));document.querySelector('button[type=submit]').click();})()`);
    await tab.has('Nothing waiting');
    // The broker looks for the page in the box before it takes a request. No box runs here, so this one is given to the app directly.
    const show = `state.requests=[{id:'r_test0001',kind:'handoff',site:'example.com',note:'Solve the puzzle',viewerUrl:'https://${NAME}:8443/',page:{},createdAt:Date.now(),expiresAt:Date.now()+9e5}];render()`;
    await tab.js(show); await tab.has('Solve the puzzle');
    const link = await until(() => tab.js(`(document.querySelector('a[data-view]')?.href.match(/^https:\\/\\/${NAME}:8443\\/#gate=.{43}$/)||[''])[0]`), 'a ticket in the link');
    await tab.shot('card.png');
    // Another jar, as on a phone where a Home Screen app and the browser do not share cookies.
    const jar = async () => (await cdp('Target.createBrowserContext')).browserContextId;
    const phoneBrowser = await jar();
    let page = await attach((await cdp('Target.createTarget', { url: 'about:blank', browserContextId: phoneBrowser })).targetId);
    await page.go(link); await page.has('The desktop');
    assert.equal(await page.js('location.href'), `https://${NAME}:8443/`, 'the ticket is gone from the address');
    assert.ok(!(await page.js('document.cookie')).includes('abx_gate'), 'scripts cannot read the pass');
    await page.go('about:blank'); await page.go(`https://${NAME}:8443/`); await page.has('The desktop');
    // The same link again, in a browser that was not let in.
    page = await attach((await cdp('Target.createTarget', { url: 'about:blank', browserContextId: await jar() })).targetId);
    await page.go(link); await page.has('That link was used or has expired'); await page.shot('used.png');
    await tab.js("location.hash='#/settings'"); await tab.has('Live view in another browser');
    await tab.js("[...document.querySelectorAll('button')].find(b=>b.textContent==='Get a code').click()"); await tab.has('It works once');
    await tab.shot('settings.png');
    const shown = await tab.js("document.querySelector('.show').textContent");
    await page.js(`(()=>{const n=document.querySelector('#code');n.value='nope 2345';n.dispatchEvent(new Event('input'));document.querySelector('button').click();})()`); await page.has('That code is wrong or expired');
    await page.js(`(()=>{const n=document.querySelector('#code');n.value='${shown}';n.dispatchEvent(new Event('input'));document.querySelector('button').click();})()`); await page.has('The desktop');
    // A click in the app takes the ticket out and fetches a fresh one.
    await tab.js("location.hash='#/'"); await tab.js(show);
    const used = await until(() => tab.js("document.querySelector('a[data-view]')?.href.split('#gate=')[1]"), 'a ticket');
    await tab.js("(()=>{const a=document.querySelector('a[data-view]');a.addEventListener('click',e=>e.preventDefault());a.click();})()");
    await until(async () => { const now = await tab.js("document.querySelector('a[data-view]')?.href.split('#gate=')[1]"); return now && now !== used; }, 'a fresh ticket after a tap');
    assert.deepEqual(errors.filter(e => !/401|403|Unauthorized|Forbidden/.test(e)), []);
    ws.close();
    checks.push('In Chrome: the app\'s link opens the live view in a browser that shares nothing with it, a used link asks for a code, and a code from Settings opens it');
  }
  for (const check of checks) console.log('PASS ' + check);
  console.log(`gate-check: ${checks.length} checks passed`);
} catch (error) {
  console.error(output.split('\n').slice(-15).join('\n'));
  throw error;
} finally {
  await Promise.all(children.map(async c => { if (c.exitCode === null && !c.signalCode) { c.kill('SIGTERM'); await Promise.race([once(c, 'exit'), sleep(3000)]); } }));
  for (const s of servers) { s.close(); s.closeAllConnections?.(); }
  await sleep(200);
  rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
}
process.exit();
