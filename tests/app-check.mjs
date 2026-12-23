// Desktop and phone app checks against a disposable stand-in, using only Node and a fresh Chrome.
// Run: node tests/app-check.mjs (Node 22+). CHROME_BIN can select the browser.
// APP_CHECK_SHOTS=1 also saves the captures in docs/app/.
// The last part serves the app from the real broker (box-broker.mjs), with stand-ins for the
// box and the typing command, to check that the two agree on the contract.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { mkdtemp, rm, mkdir, writeFile, access } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const candidates = process.env.CHROME_BIN ? [process.env.CHROME_BIN] :
  ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'google-chrome', 'chromium'];
let chrome;
for (const candidate of candidates) {
  if (candidate.includes('/')) { try { await access(candidate); chrome = candidate; break; } catch {} }
  else if (spawnSync('which', [candidate]).status === 0) { chrome = candidate; break; }
}
if (!chrome && process.env.CHROME_BIN) throw Error('Cannot find the browser specified by CHROME_BIN.');
if (!chrome) { console.log('SKIP app-check: no Chrome or Chromium found. Set CHROME_BIN to run it.'); process.exit(0); }
if (!globalThis.WebSocket) throw Error('app-check needs Node 22 or newer with built-in WebSocket.');
const scratch = await mkdtemp(join(tmpdir(), 'agent-box-app-check-'));
const children = []; let ws; let next = 0; const waiting = new Map(); const errors = [], violations = [];
const checks = [];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, describe, timeout = 7000) {
  const start = Date.now();
  while (Date.now() - start < timeout) { const value = await read(); if (value) return value; await pause(40); }
  throw Error('Timed out: ' + describe);
}
function launch(command, args, pattern, stream) {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] }); children.push(child);
  let diagnostic = ''; child.stderr.on('data', bytes => { diagnostic = (diagnostic + bytes).slice(-2000); });
  let output = ''; child[stream].on('data', bytes => { output += bytes; });
  return until(() => {
    if (child.exitCode !== null || child.signalCode) throw Error(`${command} exited (${child.signalCode ?? child.exitCode})`);
    return output.match(pattern)?.[1];
  }, 'start ' + command, 15000).catch(error => {
    if (diagnostic) error.message += '\n' + diagnostic;
    throw error;
  });
}
const call = (method, params = {}, sessionId) => {
  const id = ++next;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { waiting.delete(id); reject(Error('CDP timeout: ' + method)); }, 15000);
    waiting.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
};
try {
  const origin = await launch(process.execPath, [join(root, 'tests/app-stub.mjs')], /Agent Box stub: (http:\/\/[^\s]+)/, 'stdout');
  const debug = await launch(chrome, ['--headless=new', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
    '--user-data-dir=' + join(scratch, 'profile'), '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    ...(process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox'] : []), 'about:blank'], /DevTools listening on (ws:\/\/[^\s]+)/, 'stderr');
  ws = new WebSocket(debug); await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  ws.onmessage = event => {
    const message = JSON.parse(event.data); const pending = waiting.get(message.id);
    if (pending) { waiting.delete(message.id); message.error ? pending.reject(Error(message.error.message)) : pending.resolve(message.result); }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text);
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push('console.error');
    if (message.method === 'Log.entryAdded' && message.params.entry.source === 'security') violations.push(message.params.entry.text);
  };
  const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
  const cdp = (method, params = {}) => call(method, params, sessionId);
  for (const domain of ['Page', 'Runtime', 'Log', 'Network']) await cdp(domain + '.enable');
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `window.__csp=[];document.addEventListener('securitypolicyviolation',e=>window.__csp.push(e.violatedDirective));` });
  const evaluate = async expression => {
    const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.text + ' in ' + expression);
    return result.result.value;
  };
  const text = () => evaluate('document.body?.innerText || ""');
  const has = value => until(async () => (await text()).includes(value), value);
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const fill = (selector, value) => evaluate(`(()=>{const n=document.querySelector(${JSON.stringify(selector)});n.value=${JSON.stringify(value)};n.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const typeInto = async (selector, value) => { await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`); await cdp('Input.insertText', { text: value }); };
  const enter = async () => {
    for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent',
      { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
  };
  const control = async (name, body = {}) => (await fetch(origin + '/_test/' + name, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const dimensions = async (width = 390, scheme = 'light') => {
    const mobile = width < 820;
    await cdp('Emulation.setDeviceMetricsOverride', { width, height: mobile ? 844 : 800, deviceScaleFactor: mobile ? 3 : 1, mobile });
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
  };
  const capture = async (name, selector) => {
    await pause(100); await evaluate(selector ? `document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'start'})` : 'window.scrollTo(0,0)');
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    if (process.env.APP_CHECK_SHOTS) await writeFile(join(root, 'docs/app', name), Buffer.from(data, 'base64'));
  };
  if (process.env.APP_CHECK_SHOTS) await mkdir(join(root, 'docs/app'), { recursive: true });
  await dimensions(); await cdp('Page.navigate', { url: origin }); await has('Pair this device');
  const headers = await fetch(origin); assert.equal(headers.headers.get('cache-control'), 'no-cache');
  assert.equal(headers.headers.get('content-security-policy'), "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  await capture('pair-light.png');
  await fill('#pair-code', 'WRONG123'); await click('button[type=submit]'); await has('That code is wrong or expired');
  for (let i = 0; i < 5; i++) {
    await until(() => evaluate('!document.querySelector("button[type=submit]").disabled'), 'pair button');
    await click('button[type=submit]'); await pause(90);
  }
  await has('Too many tries'); await control('pair-reset'); await fill('#pair-code', '');
  await typeInto('#pair-code', 'abcd 2345'); assert.equal(await evaluate('document.querySelector("#pair-code").value'), 'ABCD2345');
  assert.ok(await evaluate('document.querySelector("nav").hidden'), 'no menu before pairing');
  await click('button[type=submit]'); await has('github.com');
  assert.ok(await evaluate('localStorage.getItem("agentbox.token")'));
  checks.push('Pairing: wrong code, too many tries, the code typed as printed (with its space), stored token');
  const ids = await evaluate('[...document.querySelectorAll("article")].map(n=>n.id)'); assert.equal(ids.length, 3);
  const [credentials, code, handoff] = ids;
  assert.deepEqual(await evaluate(`(()=>{const f=document.querySelector('#${credentials} form');return [...f.querySelectorAll('input:not([type=checkbox])')].map(n=>[n.autocomplete,n.getAttribute('autocapitalize'),n.getAttribute('autocorrect'),n.spellcheck,n.getAttribute('enterkeyhint')]);})()`),
    [['username', 'none', 'off', false, 'next'], ['current-password', null, null, false, 'send']]);
  assert.deepEqual(await evaluate(`(()=>{const n=document.querySelector('#${code}-code');return [n.autocomplete,n.inputMode];})()`), ['one-time-code', 'numeric']);
  await click(`#${code} .reveal`); assert.equal(await evaluate(`document.querySelector('#${code}-code').inputMode`), 'text');
  assert.equal(await evaluate(`document.querySelector('#${handoff} .live').target`), '_blank');
  assert.equal(await evaluate(`document.querySelector('#${credentials} .live').href`), 'http://127.0.0.1:6680/');
  assert.equal(await evaluate(`liveView('https://mac.example.ts.net:8443/', 'mac.example.ts.net')`), 'https://mac.example.ts.net:8443/');
  for (const url of [null, 'http://127.0.0.1:6080/', 'https://other.example:8443/', 'https://mac.example.ts.net:8443/something']) {
    assert.equal(await evaluate(`liveView(${JSON.stringify(url)}, 'mac.example.ts.net')`), null);
  }
  assert.equal(await evaluate('document.title'), '(3) Agent Box');
  for (const id of ids) assert.ok(await evaluate(`document.querySelector('#${id} .expiry').textContent.startsWith('Expires in')`));
  assert.ok(await evaluate(`document.querySelector('#${credentials} .primary').disabled`));
  await capture('requests-light.png');
  checks.push('All card kinds, form attributes, letters option, live link and expiry countdown');
  const values = ['phone-test-user-938', 'phone-test-password-752', 'phone-test-code-643'];
  await fill(`#${credentials}-username`, values[0]); await fill(`#${credentials}-password`, values[1]);
  const typed = () => evaluate(`[document.querySelector('#${credentials}-username')?.value, document.querySelector('#${credentials}-password')?.value]`);
  const extra = (await control('add', { kind: 'code' })).request;
  await until(() => evaluate(`!!document.getElementById('${extra.id}')`), 'a card arriving while another is being filled');
  assert.deepEqual(await typed(), values.slice(0, 2));
  await evaluate(`location.hash='#/settings'`); await has('Unpair this device');
  await evaluate(`location.hash='#/'`); await has('Recent');
  assert.deepEqual(await typed(), values.slice(0, 2));
  await click(`#${extra.id} .deny`); await until(async () => !(await evaluate(`!!document.getElementById('${extra.id}')`)), 'the extra card leaves');
  assert.deepEqual(await typed(), values.slice(0, 2)); await control('forget-seen');
  checks.push('What is typed in a card survives a live update and a look at Settings');
  await click(`#${credentials} .reveal`); assert.equal(await evaluate(`document.querySelector('#${credentials}-password').type`), 'text');
  await click(`#${credentials} .primary`);
  await until(async () => evaluate(`!document.querySelector('#${credentials}-password') || document.querySelector('#${credentials}-password').value === ''`), 'fields cleared');
  await until(async () => !(await evaluate(`!!document.getElementById('${credentials}')`)), 'card leaves');
  const seen = await control('seen'); assert.deepEqual(seen[0], { id: credentials, action: 'answer', body: { username: values[0], password: values[1] } });
  await dimensions(390, 'dark'); await capture('requests-dark.png', '#' + code);
  await fill(`#${code}-code`, values[2]); await click(`#${code} .primary`);
  await until(async () => (await control('seen')).length === 2, 'code sent');
  assert.deepEqual((await control('seen'))[1].body, { code: values[2] });
  await click(`#${handoff} .primary`); await until(async () => (await control('seen')).length === 3, 'handoff done');
  assert.deepEqual((await control('seen'))[2].body, {});
  const footprint = await evaluate('JSON.stringify([Object.entries(localStorage),Object.entries(sessionStorage),location.href,history.state])');
  for (const value of values) assert.equal(footprint.includes(value), false);
  checks.push('Each Send body is exact; fields clear; typed values never reach storage or the address');
  // Kinds that came with saved logins: keep it, make an account, approve on the device, send a link.
  const sendCard = async ({ kind, ...extra }, act, body) => {
    const count = (await control('seen')).length;
    const r = (await control('add', { kind, extra })).request;
    await until(() => evaluate(`!!document.getElementById('${r.id}')`), 'card ' + r.kind);
    await act(r.id, await evaluate(`document.getElementById('${r.id}').innerText`));
    await click(`#${r.id} .actions .primary`);
    await until(async () => (await control('seen')).length > count, 'sent ' + r.kind);
    assert.deepEqual((await control('seen')).at(-1).body, body);
    await until(() => evaluate(`!document.getElementById('${r.id}')`), 'card leaves');
  };
  await sendCard({ kind: 'credentials', note: 'The saved login did not work.' }, async (id, words) => {
    assert.ok(words.includes('The saved login did not work.') && words.includes('Save it in the box'));
    await fill(`#${id}-username`, values[0]); await fill(`#${id}-password`, values[1]); await click(`#${id}-keep`);
  }, { username: values[0], password: values[1], save: true });
  await sendCard({ kind: 'credentials', newAccount: true, account: 'Globex' }, async (id, words) => {
    assert.ok(/new account/i.test(words) && words.includes('Account: Globex'));
    assert.ok(await evaluate(`document.querySelector('#${id}-password').hidden && document.querySelector('#${id} .actions .primary').disabled`));
    await click(`#${id}-create`); await fill(`#${id}-password`, values[1]);
    assert.ok(!(await evaluate(`document.querySelector('#${id}-password').hidden`)));
    await click(`#${id}-create`); assert.equal(await evaluate(`document.querySelector('#${id}-password').value`), '');
    await fill(`#${id}-username`, values[0]); await capture('new-account.png', '#' + id);
  }, { username: values[0], create: true });
  await sendCard({ kind: 'device', note: 'Tap Yes on your phone, then tap this number', show: '47', openUrl: 'https://accounts.example.org/device' }, async (id, words) => {
    assert.ok(words.includes('47') && words.includes('Open accounts.example.org'));
    assert.equal(await evaluate(`document.querySelector('#${id} .live').href`), 'https://accounts.example.org/device');
    await capture('device.png', '#' + id);
  }, {});
  await sendCard({ kind: 'link' }, id => fill(`#${id}-link`, 'https://click.example.org/c?t=1'), { link: 'https://click.example.org/c?t=1' });
  assert.ok((await text()).includes('Sign-ins the box keeps') && (await text()).includes('signed out'));
  await control('forget-seen');
  checks.push('A login can be kept, an account made for you, a number matched on your own device, and an emailed link sent');
  const arrived = (await control('add', { kind: 'credentials' })).request;
  await until(() => evaluate(`!!document.getElementById('${arrived.id}')`), 'long-poll arrival');
  await click(`#${arrived.id} .deny`); await until(async () => (await control('seen')).length === 1, 'deny sent');
  assert.deepEqual((await control('seen'))[0], { id: arrived.id, action: 'deny', body: {} });
  await has('Nothing waiting.');
  const expiring = (await control('add', { kind: 'code' })).request;
  await until(() => evaluate(`!!document.getElementById('${expiring.id}')`), 'expiry card');
  await control('expire', { id: expiring.id });
  await until(() => evaluate(`!document.getElementById('${expiring.id}')`), 'expired card leaves');
  checks.push('Long-poll adds a card without reloading; Deny posts an empty body; empty and expired states');
  for (const [status, expected] of [[409, 'already answered or withdrawn'], [404, 'This request is gone'], ['network', 'The sign-in service is offline']]) {
    const r = (await control('add', { kind: 'code' })).request;
    await until(() => evaluate(`!!document.getElementById('${r.id}')`), 'error card');
    await fill(`#${r.id}-code`, values[2]);
    if (status === 'network') await cdp('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    else await control('fault', { id: r.id, status });
    await click(`#${r.id} .primary`); await has(expected);
    if (status === 'network') {
      await cdp('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      assert.equal(await evaluate(`document.getElementById('${r.id}-code').value`), values[2]);
      await click(`#${r.id} .primary`); await until(async () => (await control('seen')).some(s => s.id === r.id), 'network retry');
    }
  }
  checks.push('409 and 404 explain what happened; network failure keeps the form for retry');
  const focus = (await control('add', { kind: 'handoff' })).request;
  await until(() => evaluate(`!!document.getElementById('${focus.id}')`), 'focus card');
  const other = (await control('add', { kind: 'code' })).request;
  await until(() => evaluate(`!!document.getElementById('${other.id}')`), 'second card');
  await evaluate(`location.hash='#/r/${focus.id}'`);
  await until(() => evaluate(`document.activeElement.id === '${focus.id}'`), 'notification hash focuses card');
  assert.equal(await evaluate('location.hash'), '#/');
  // The focus is taken once: typing in another card afterwards survives a live update.
  await evaluate(`document.querySelector('#${other.id}-code').focus()`);
  const third = (await control('add', { kind: 'handoff' })).request;
  await until(() => evaluate(`!!document.getElementById('${third.id}')`), 'third card');
  assert.equal(await evaluate('document.activeElement.id'), other.id + '-code');
  await cdp('Page.navigate', { url: 'about:blank' }); await cdp('Page.navigate', { url: `${origin}/#/r/${focus.id}` }); await has(focus.site);
  await until(() => evaluate(`document.activeElement.id === '${focus.id}'`), 'cold notification link');
  // What the service worker sends when a notification is tapped with the app open.
  await evaluate(`navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { hash: '#/r/${other.id}' } }))`);
  await until(() => evaluate(`document.activeElement.id === '${other.id}'`), 'the service worker message focuses its card');
  // The tap can arrive before the state that holds its request, as when the app was hidden
  // and its loop stopped: the target is kept until the card shows.
  await evaluate('pause()');
  const early = (await control('add', { kind: 'code' })).request;
  await evaluate(`navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { hash: '#/r/${early.id}' } }))`);
  assert.equal(await evaluate(`!!document.getElementById('${early.id}')`), false);
  assert.equal(await evaluate('location.hash'), '#/');
  await evaluate('void start()');   // start() only ends with the loop
  await until(() => evaluate(`document.activeElement.id === '${early.id}'`), 'a card that arrives after its notification was tapped');
  checks.push('A notification link focuses its card once: in an open app, on a cold start, from the service worker, and when the card arrives late');
  for (const width of [320, 390, 820, 1280]) for (const scheme of ['light', 'dark']) {
    await dimensions(width, scheme);
    for (const route of ['#/', '#/settings']) {
      await evaluate(`location.hash=${JSON.stringify(route)}`); await has(route.includes('settings') ? 'Unpair this device' : 'Recent');
      assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), `${width} ${scheme} ${route} overflow`);
      if (route === '#/') {
        assert.ok(await evaluate('[...document.querySelectorAll(".deny")].every(button => button.offsetHeight <= 52 && button.scrollWidth <= button.clientWidth)'), 'Deny fits one line');
        assert.equal(await evaluate('document.querySelector("aside").getBoundingClientRect().left >= document.querySelector("#cards").getBoundingClientRect().right'), width >= 820);
      }
      assert.deepEqual(await evaluate('window.__csp'), []);
    }
  }
  await dimensions(390, 'dark'); await capture('settings-dark.png');
  await control('401'); await has('Pair this device'); assert.equal(await evaluate('localStorage.getItem("agentbox.token")'), null);
  for (const width of [320, 390, 820, 1280]) for (const scheme of ['light', 'dark']) {
    await dimensions(width, scheme); assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  }
  assert.deepEqual(await evaluate('window.__csp'), []); assert.deepEqual(errors, []); assert.deepEqual(violations, []);
  checks.push('401 forgets the token. All views fit 320, 390, 820 and 1280 in light and dark with no JS or CSP errors');
  // The same app, served by the real broker: pair, answer a request, and have it typed.
  {
    const dir = await mkdtemp('/tmp/abx.');   // short, because the broker's socket path has a length limit
    try {
      const user = 'app-check@example.com', pass = 'app-check-Pass-9!';
      const sha = value => createHash('sha256').update(value).digest('hex');
      const standin = join(dir, 'type'), typedLog = join(dir, 'typed.log');
      await writeFile(standin, `#!${process.execPath}
const chunks = []; process.stdin.on('data', c => chunks.push(c));
process.stdin.on('end', () => {
  const sha = require('node:crypto').createHash('sha256').update(Buffer.concat(chunks)).digest('hex');
  require('node:fs').appendFileSync(${JSON.stringify(typedLog)}, JSON.stringify({ args: process.argv.slice(2), sha }) + '\\n');
  console.log('box-type: typed it into the stand-in');
});
`, { mode: 0o755 });
      const box = createServer((req, res) => res.writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify([{ type: 'page', title: 'Sign in to Example', url: 'https://example.com/login?next=1' }])));
      box.listen(0, '127.0.0.1'); await once(box, 'listening');
      const probe = createServer().listen(0, '127.0.0.1'); await once(probe, 'listening');
      const port = probe.address().port; probe.close(); await once(probe, 'close');
      const sock = join(dir, 'b', 'agent.sock');
      children.push(spawn(process.execPath, [join(root, 'box-broker.mjs'), 'run'], { stdio: 'ignore', env: { ...process.env,
        BOX_BROKER_DIR: join(dir, 'b'), BOX_BROKER_PORT: String(port), BOX_BROKER_VIEW_PORT: '0', BOX_CDP_PORT: String(box.address().port),
        BOX_VIEW_PORT: '6680', BOX_BROKER_TYPE_CMD: standin, BOX_BROKER_APP_DIR: '', BOX_BROKER_APP_URL: '', AGENT_BOX_AS: '' } }));
      const agent = (method, path, body) => new Promise((resolve, reject) => {
        const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
        const req = request({ socketPath: sock, method, path, headers: data ? { 'content-type': 'application/json' } : {} }, res => {
          let answer = ''; res.on('data', c => { answer += c; });
          res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(answer || '{}') }));
        });
        req.on('error', reject); req.end(data);
      });
      await until(async () => { try { return (await agent('GET', '/agent/status')).status === 200; } catch { return false; } }, 'the broker to start');
      const { code } = (await agent('POST', '/agent/pair')).data;
      await dimensions(1280); await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/` }); await has('Pair this device');
      assert.notEqual(await evaluate('document.querySelector("#device-name").value'), 'iPhone');
      assert.equal(await evaluate('document.activeElement.id'), 'pair-code');
      await typeInto('#pair-code', `${code.slice(0, 4)} ${code.slice(4)}`); await click('button[type=submit]'); await has('Nothing waiting');
      const approval = { kind: 'approval', site: 'example.com', agent: 'Alex', note: 'Create a free account with my work email' };
      const approvalId = (await agent('POST', '/agent/requests', approval)).data.request.id;
      await has('Allow once');
      assert.ok((await text()).includes(approval.note));
      assert.equal(await evaluate('document.querySelectorAll("article input, article a").length'), 0);
      await evaluate(`location.hash='#/r/${approvalId}'`);
      await until(() => evaluate(`document.activeElement.id === '${approvalId}'`), 'approval focuses the card, never Allow');
      await dimensions(390); await capture('permission.png'); await dimensions(1280);
      await enter();
      assert.equal((await agent('GET', '/agent/requests/' + approvalId)).data.request.status, 'pending');
      await click('#' + approvalId + ' .primary'); await has('Allowed once.');
      assert.equal((await agent('GET', '/agent/requests/' + approvalId)).data.request.status, 'approved');
      await has('Nothing waiting');
      const deniedId = (await agent('POST', '/agent/requests', approval)).data.request.id;
      await has('Allow once'); await click('#' + deniedId + ' .deny'); await has('Denied.');
      assert.equal((await agent('GET', '/agent/requests/' + deniedId)).data.request.status, 'denied');
      await has('Nothing waiting');
      checks.push('Desktop permission offers Allow once and Deny. A notification never focuses Allow. Enter alone grants nothing');
      const made = await agent('POST', '/agent/requests', { kind: 'credentials', site: 'example.com', agent: 'Alex' });
      assert.equal(made.status, 201);
      const { id } = made.data.request;
      await until(() => evaluate(`!!document.getElementById('${id}')`), 'the card from the real broker');
      const shown = await text();
      assert.ok(shown.includes('Sign in to Example') && shown.includes('https://example.com/login') && !shown.includes('next=1'));
      await capture('requests-desktop.png');
      await evaluate(`location.hash='#/r/${id}'`);
      await until(() => evaluate(`document.activeElement.id === '${id}-username'`), 'desktop notification focuses username');
      await cdp('Input.insertText', { text: user }); await enter();
      assert.equal(await evaluate('document.activeElement.id'), id + '-password');
      await cdp('Input.insertText', { text: pass }); await enter(); await has('Sent.');
      assert.equal((await agent('GET', `/agent/requests/${id}?wait=5`)).data.request.status, 'ready');
      for (const field of ['username', 'password']) assert.equal((await agent('POST', '/agent/type', { site: 'example.com', field })).data.exit, 0);
      const typed = (await readFile(typedLog, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
      assert.deepEqual(typed.map(entry => entry.sha), [sha(user), sha(pass)]);
      assert.ok(typed[1].args.includes('--clear-after'));
      await has(' · used · ');
      assert.equal((await agent('POST', '/agent/type', { site: 'example.com', field: 'password' })).status, 404);
      await has('Nothing waiting');
      for (const kind of ['code', 'credentials']) {
        await dimensions(kind === 'code' ? 390 : 1280);
        const manual = (await agent('POST', '/agent/requests', { kind, site: 'example.com' })).data.request;
        const selector = '#' + manual.id;
        await has('Open live view');
        await fill(selector + (kind === 'code' ? '-code' : '-password'), pass);
        // Suppress navigation to a real box. Clicking the link alone cannot complete a request.
        await evaluate(`document.querySelector('${selector} .live').addEventListener('click', e => e.preventDefault())`);
        await click(selector + ' .live'); await has('I finished in live view');
        assert.equal((await agent('GET', '/agent/requests/' + manual.id)).data.request.status, 'pending');
        await click(selector + ' .manual .quiet'); await has('Send');
        await click(selector + ' .live'); await click(selector + ' .manual .primary');
        await has('Done. The agent can continue.');
        assert.equal((await agent('GET', '/agent/requests/' + manual.id)).data.request.status, 'handled');
        assert.equal(await evaluate(`document.querySelectorAll('${selector} input').length`), 0);
        await has('Nothing waiting');
      }
      assert.equal((await readFile(typedLog, 'utf8')).trim().split('\n').length, 2);
      checks.push('Opening live view leaves the request pending. Back restores the form. Manual completion clears the fields without typing');
      assert.deepEqual(await evaluate('window.__csp'), []); assert.deepEqual(errors, []); assert.deepEqual(violations, []);
      box.close();
      checks.push('With the real broker: the app pairs, shows the page the broker saw, and its answer is typed once');
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
  const listeners = {}; const shown = []; const navigation = []; let skipped = false, claimed = false;
  const worker = { location: { origin }, skipWaiting: () => { skipped = true; }, registration: { showNotification: async (...args) => shown.push(args) },
    addEventListener: (name, listener) => { listeners[name] = listener; },
    clients: { claim: async () => { claimed = true; },
      matchAll: async () => [{ url: origin, focus: async () => navigation.push('focused'), postMessage: message => navigation.push(message) }],
      openWindow: async url => navigation.push(url) } };
  runInNewContext(await readFile(join(root, 'app/sw.js'), 'utf8'), { self: worker, URL });
  let task;
  listeners.install(); listeners.activate({ waitUntil: promise => { task = promise; } }); await task;
  assert.ok(skipped && claimed, 'a new worker takes over at once');
  const notification = { title: 'Code needed', body: 'example.com is asking for a code', tag: 'r_test0001', navigate: origin + '/#/r/r_test0001' };
  listeners.push({ data: { json: () => ({ web_push: 8030, notification }) }, waitUntil: promise => { task = promise; } }); await task;
  assert.equal(shown[0][0], notification.title); assert.equal(shown[0][1].body, notification.body);
  assert.equal(shown[0][1].tag, notification.tag); assert.equal(shown[0][1].data.navigate, notification.navigate);
  listeners.push({ data: { json: () => { throw Error('not JSON'); } }, waitUntil: promise => { task = promise; } }); await task;
  assert.equal(shown[1][0], 'Agent Box', 'a push it cannot read still shows a notification');
  listeners.notificationclick({ notification: { data: { navigate: notification.navigate }, close() {} }, waitUntil: promise => { task = promise; } }); await task;
  assert.deepEqual(JSON.parse(JSON.stringify(navigation)), ['focused', { hash: '#/r/r_test0001' }]);
  worker.clients.matchAll = async () => []; navigation.length = 0;
  listeners.notificationclick({ notification: { data: { navigate: notification.navigate }, close() {} }, waitUntil: promise => { task = promise; } }); await task;
  assert.deepEqual(navigation, [notification.navigate]);
  checks.push('Service worker: takes over at once, always shows a notification, focuses an open app and tells it the card, or opens it');
  for (const check of checks) console.log('PASS ' + check);
  if (process.env.APP_CHECK_SHOTS) console.log('PASS phone and desktop captures saved in docs/app/');
  console.log('app-check: all checks passed');
} finally {
  ws?.close();
  await Promise.all(children.map(child => new Promise(resolve => {
    if (child.exitCode !== null || child.signalCode) return resolve();
    child.once('exit', resolve); child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000); timer.unref();
  })));
  // Chrome's subprocesses can finish writing the profile just after the
  // main process exits. Retry transient ENOTEMPTY on our temporary directory.
  await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
}
// Chrome's updater can outlive it and hold this process's pipe open.
process.exit();
