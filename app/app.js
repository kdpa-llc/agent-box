'use strict';
// The Agent Box sign-in app. Its contract with the broker is docs/broker.md.
const main = document.querySelector('#main');
const nav = document.querySelector('nav');
const connection = document.querySelector('#connection');
let token = localStorage.getItem('agentbox.token');
let state = null;          // the last answer of /api/state
let generation = 0;        // one state loop at a time
let poll = null;           // that loop's request under way
let view = '';
let requestsView = null;   // kept while paired, so a half-typed card survives a look at Settings
let cards = new Map();
const completed = new Set();
let registration;
const kindNames = { credentials: 'Sign in', code: 'Code', link: 'Link', device: 'Approve on your device', handoff: 'Your turn', approval: 'Permission' };
const endings = { done: 'used', unused: 'not used', denied: 'denied', expired: 'expired', cancelled: 'withdrawn',
  approved: 'allowed once', handled: 'finished in live view' };
// A desktop with just a keyboard can report no pointing device at all.
// Avoid raising the on-screen keyboard on touch devices.
const desktop = () => matchMedia('(min-width: 820px)').matches && !matchMedia('(pointer: coarse)').matches && !appleTouch();
const isLocal = host => host === '127.0.0.1' || host === 'localhost';
const local = isLocal(location.hostname);
const unreachable = local ? 'The sign-in service is offline. Check agent-box broker status.' :
  'Your computer can’t be reached. Is it on, and is Tailscale connected?';

function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function button(text, cls, action) {
  const node = el('button', text, cls); node.type = 'button';
  if (action) node.addEventListener('click', action);
  return node;
}
function input(parent, id, label, attrs = {}) {
  const caption = el('label', label); caption.htmlFor = id;
  const field = el('input'); field.id = id; field.name = id;
  for (const [key, value] of Object.entries(attrs)) field.setAttribute(key, value);
  parent.append(caption, field); return field;
}
function status(text, cls) { const node = el('p', text, cls); node.setAttribute('role', 'status'); return node; }
function notice(text = '') { connection.hidden = !text; connection.textContent = text; }
function clearValues(root) { root.querySelectorAll('input').forEach(field => { field.value = ''; }); }

function forget() {
  token = null; state = null; generation++; poll?.abort(); localStorage.removeItem('agentbox.token');
  clearValues(main); if (requestsView) clearValues(requestsView);
  requestsView = null; cards = new Map(); completed.clear(); target = null; ticket = null; viewCode = null; view = ''; render(); notice();
}

async function api(path, body, signal) {
  const response = await fetch('/api/' + path, {
    method: body === undefined ? 'GET' : 'POST', cache: 'no-store', signal,
    headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  if (response.status === 401) { forget(); throw Object.assign(new Error(), { status: 401 }); }
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(), { status: response.status, code: data.error });
  return data;
}
function failure(error) {
  if (error.code === 'answering') return 'The last answer is still on its way. Give it a moment.';
  if (error.status === 409) return 'This request was already answered or withdrawn.';
  if (error.status === 404) return 'This request is gone. You can wait for a new one.';
  if (error.status === 422) return 'Check the fields and try again.';
  if (error.code === 'not_saved') return 'The box could not save the new password, so nothing was sent. Try again.';
  if (error.code === 'not_opened') return 'The box could not open the link. Try again.';
  if (error.status) return 'That did not work. Try again.';
  return unreachable + ' Try again.';
}

// --- pairing ---------------------------------------------------------------------

function appleTouch() {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}
function browserTab() {
  return appleTouch() && !navigator.standalone && !matchMedia('(display-mode: standalone)').matches;
}
function pair() {
  main.replaceChildren(el('h1', 'Pair this device'), el('p', 'Run agent-box broker pair on the computer running the box. Enter the code below.', 'subtle'));
  if (browserTab()) main.append(el('p', permissionText(), 'banner'));
  const form = el('form', undefined, 'panel');
  const code = input(form, 'pair-code', 'Pairing code', { required: '', autocomplete: 'off', autocapitalize: 'characters', autocorrect: 'off', spellcheck: 'false' });
  // The computer prints the code as "ABCD 2345". Take it typed or pasted that way.
  code.addEventListener('input', () => { code.value = code.value.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 8); });
  const name = input(form, 'device-name', 'Device name', { maxlength: '40', required: '', autocomplete: 'off' });
  name.value = appleTouch() ? (/iPhone/.test(navigator.userAgent) ? 'iPhone' : 'iPad') :
    /Android/.test(navigator.userAgent) ? 'Android' : /Macintosh/.test(navigator.userAgent) ? 'Mac' : 'Computer';
  const msg = status('', 'message error');
  const send = button('Pair', 'primary'); send.type = 'submit'; form.append(msg, send);
  form.addEventListener('submit', async event => {
    event.preventDefault(); send.disabled = true; msg.textContent = '';
    try {
      const result = await api('pair', { code: code.value, name: name.value });
      code.value = ''; token = result.token; localStorage.setItem('agentbox.token', token);
      view = ''; render(); start();
    } catch (error) {
      msg.textContent = error.code === 'bad_code' ? 'That code is wrong or expired. Check the code on your computer.' :
        error.code === 'too_many_tries' ? 'Too many tries. Make a new pairing code on your computer.' :
        error.status ? 'That did not work. Try again.' : unreachable;
    } finally { send.disabled = false; }
  });
  main.append(form, el('p', 'Use a fresh code for each browser or device. Only pair a device you trust.', 'hint'));
  if (desktop()) code.focus();
}

// --- notifications ---------------------------------------------------------------

function pushAvailable() { return 'Notification' in window && 'PushManager' in window && 'serviceWorker' in navigator && !browserTab(); }
function permissionText() {
  if (browserTab()) return 'For notifications, tap Share, then Add to Home Screen. Open Agent Box there to pair.';
  if ('Notification' in window && Notification.permission === 'denied') return appleTouch() ?
    'Allow notifications for Agent Box in Settings under Notifications.' : 'Allow notifications for this site in your browser settings.';
  if (!pushAvailable()) return 'Notifications aren’t available in this browser.';
  return 'Get a notification when an agent needs you.';
}
async function notifications(enable, message) {
  try {
    if (enable) {
      // Permission is asked for first, inside the tap, before anything else is awaited.
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') { message.textContent = permissionText(); return; }
      const reg = await registration;
      if (!reg) throw new Error('no service worker');
      const key = state.push.publicKey.replace(/-/g, '+').replace(/_/g, '/');
      const bytes = Uint8Array.from(atob(key), c => c.charCodeAt(0));
      let subscription = await reg.pushManager.getSubscription();
      // A subscription made for another broker's key can't receive this broker's pushes.
      const madeFor = new Uint8Array(subscription?.options?.applicationServerKey || []);
      if (subscription && !(madeFor.length === bytes.length && madeFor.every((byte, i) => byte === bytes[i]))) {
        await subscription.unsubscribe(); subscription = null;
      }
      subscription ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
      await api('push/subscribe', { subscription: subscription.toJSON() });
    } else {
      await api('push/unsubscribe', {});
      const reg = await registration;
      const subscription = await reg?.pushManager.getSubscription();
      if (subscription) await subscription.unsubscribe();
    }
    state.push.subscribed = enable; render();
  } catch (error) {
    if (error.status === 401) return;
    message.textContent = error.status ? 'Your computer didn’t accept that. Try again.' :
      error instanceof TypeError ? unreachable :
      `Notifications couldn’t be turned ${enable ? 'on' : 'off'} on this device${error.name && error.name !== 'Error' ? ` (${error.name})` : ''}.`;
  }
}
function pushPanel(settings = false) {
  const box = el('section', undefined, settings ? 'panel' : 'banner');
  if (settings) box.append(el('h2', 'Notifications'));
  const message = status(state.push.subscribed ? 'Notifications are on.' : permissionText());
  box.append(message);
  if (pushAvailable() && Notification.permission !== 'denied') {
    box.append(button(state.push.subscribed ? 'Turn off notifications' : 'Turn on notifications', 'quiet',
      () => notifications(!state.push.subscribed, message)));
  }
  if (settings && state.push.subscribed) box.append(button('Send a test', 'quiet', async () => {
    try { await api('push/test', {}); message.textContent = 'Test sent. Check your notifications.'; }
    catch (error) {
      if (error.status === 401) return;
      message.textContent = error.code === 'not_subscribed' ? 'Turn on notifications first.' :
        error.status === 502 ? 'The notification could not be sent. Try again.' :
        error.status ? 'That did not work. Try again.' : unreachable;
    }
  }));
  return box;
}

// --- request cards ---------------------------------------------------------------

// A phone's loopback is the phone itself. Only offer the published viewer on
// the app's own host there. Never follow a path or credentials from a request.
function liveView(remote, host = location.hostname) {
  const port = state.localViewerPort;
  if (isLocal(host)) return Number.isInteger(port) && port > 0 && port <= 65535 ? `http://127.0.0.1:${port}/` : null;
  const root = `https://${host}:8443/`;
  return remote === root ? root : null;
}

// Behind the gate, the viewer opens with a ticket in the link. It works once and is fetched before
// the tap, because iPhone blocks a page that opens only after an answer came.
let ticket = null;   // { ticket, until }
let fetching = false, askAfter = 0;
function liveLinks() {
  const links = document.querySelectorAll('a[data-view]');
  const good = !!ticket && ticket.until > Date.now();
  for (const link of links) {
    const url = link.dataset.view + (good ? '#gate=' + ticket.ticket : '');
    if (link.href !== url) link.href = url;
  }
  if (!state?.viewerGate || local || !links.length || good || fetching || document.hidden || Date.now() < askAfter) return;
  fetching = true;
  api('viewer', {}).then(made => { ticket = { ticket: made.ticket, until: Date.now() + (made.seconds - 60) * 1000 }; },
    () => {}).finally(() => { fetching = false; askAfter = Date.now() + 5000; liveLinks(); });
}

function card(request) {
  const node = el('article', undefined, 'card'); node.id = request.id; node.tabIndex = -1;
  const approval = request.kind === 'approval', device = request.kind === 'device';
  const handoff = request.kind === 'handoff' || device;
  const canType = ['credentials', 'code', 'link'].includes(request.kind);
  const url = approval ? null : liveView(request.viewerUrl);
  const heading = el('div', undefined, 'card-heading');
  const expiry = el('span', '', 'expiry'); expiry.dataset.expires = request.expiresAt;
  heading.append(el('div', request.newAccount ? 'New account' : kindNames[request.kind], 'kind'), expiry);
  node.append(heading, el('h2', request.site));
  if (request.page?.title) node.append(el('div', request.page.title, 'page-title'));
  if (request.page?.url) node.append(el('p', request.page.url, 'address'));
  if (request.account) node.append(el('p', 'Account: ' + request.account, 'meta'));
  if (request.agent) node.append(el('p', 'Requested by ' + request.agent, 'meta'));
  const form = el('form'), entry = el('div'), fields = {};
  form.append(entry);
  let create = null, keep = null;
  if (request.kind === 'credentials') {
    if (request.note) entry.append(el('p', request.note, 'action'));
    fields.username = input(entry, request.id + '-username', 'Username or email', { autocomplete: 'username', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', maxlength: '1024', enterkeyhint: 'next' });
    fields.password = input(entry, request.id + '-password', 'Password', { type: 'password', autocomplete: 'current-password', spellcheck: 'false', maxlength: '1024', enterkeyhint: 'send' });
    const reveal = button('Show password', 'quiet reveal', () => {
      const show = fields.password.type === 'password'; fields.password.type = show ? 'text' : 'password';
      reveal.textContent = show ? 'Hide password' : 'Show password'; reveal.setAttribute('aria-pressed', String(show));
    });
    reveal.setAttribute('aria-pressed', 'false');
    const passwordLabel = entry.querySelector(`label[for="${fields.password.id}"]`);
    const row = el('div', undefined, 'field-heading');
    entry.insertBefore(row, passwordLabel); row.append(passwordLabel, reveal);
    const tick = (id, text) => {
      const line = el('label', undefined, 'check'), box = el('input'); box.type = 'checkbox'; box.id = request.id + id;
      line.append(box, el('span', text)); entry.append(line); return box;
    };
    keep = tick('-keep', 'Save it in the box, so the next sign-in here doesn’t need me');
    const hint = el('p', 'Search your password manager for ' + request.site + '. Unless you save it, the box uses this login once.', 'hint');
    if (request.newAccount) {
      create = tick('-create', 'Create the account for me. The box makes a password and saves it');
      create.checked = true;
      const show = () => {
        row.hidden = fields.password.hidden = keep.parentNode.hidden = create.checked;
        if (create.checked) fields.password.value = '';
        hint.textContent = create.checked ? 'Give the email address for the account.' : 'Already have an account here? Send its login.';
      };
      create.addEventListener('change', show); show();
    }
    entry.append(hint);
    fields.username.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing && !fields.password.hidden) { event.preventDefault(); fields.password.focus(); }
    });
  } else if (request.kind === 'code') {
    fields.code = input(entry, request.id + '-code', 'Code', { autocomplete: 'one-time-code', inputmode: 'numeric', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', maxlength: '1024', enterkeyhint: 'send' });
    const letters = button('Use letters', 'quiet reveal', () => {
      const numeric = fields.code.inputMode === 'numeric'; fields.code.inputMode = numeric ? 'text' : 'numeric';
      letters.textContent = numeric ? 'Use numbers' : 'Use letters'; fields.code.focus();
    });
    const heading = el('div', undefined, 'field-heading');
    const label = entry.querySelector('label'); entry.insertBefore(heading, label); heading.append(label, letters);
    entry.append(el('p', 'The box uses the code once.', 'hint'));
  } else if (request.kind === 'link') {
    fields.link = input(entry, request.id + '-link', 'Link from the email', { type: 'url', autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', maxlength: '4096', enterkeyhint: 'send' });
    entry.append(el('p', 'Hold the button in the email, copy its link and paste it here. The box opens it.', 'hint'));
  } else if (device) {
    entry.append(el('p', request.note, 'action'));
    if (request.show) entry.append(el('p', request.show, 'show'));
    if (/^https:\/\//.test(request.openUrl || '')) {
      const go = el('a', 'Open ' + new URL(request.openUrl).hostname, 'live'); go.href = request.openUrl; go.target = '_blank'; go.rel = 'noopener noreferrer';
      entry.append(go);
    }
    entry.append(el('p', 'Tap Done when you have approved it.', 'hint'));
  } else if (approval) {
    entry.append(el('p', request.note, 'action'), el('p', 'Allow this action once. No login details will be sent.', 'hint'));
  } else {
    entry.append(el('p', request.note, 'action'));
    if (!url) entry.append(el('p', 'Live view is unavailable here. Open the viewer on the computer running the box.', 'hint'));
  }
  const msg = status('', 'message error');
  const send = button(approval ? 'Allow once' : handoff ? 'Done' : 'Send', 'primary');
  if (canType) send.type = 'submit';
  else send.addEventListener('click', () => submit('answer'));
  const deny = button(handoff ? 'Can’t' : 'Deny', 'quiet deny', () => submit('deny'));
  const actions = el('div', undefined, 'actions'); actions.append(send, deny);
  form.append(msg, actions);
  const manual = el('div', undefined, 'manual');
  const done = button('I finished in live view', 'primary', () => submit('handled'));
  const required = () => create?.checked ? fields.username : fields.password || fields.code || fields.link;
  const update = () => { if (!node.dataset.busy && !node.dataset.answered) send.disabled = entry.hidden || (!!required() && !required().value); };
  if (url) {
    const link = el('a', 'Open live view', 'live'); link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer';
    link.dataset.view = url;
    link.addEventListener('click', () => setTimeout(() => { ticket = null; askAfter = 0; liveLinks(); }, 500));
    if (device) form.append(link);
    else if (handoff) entry.append(link);
    else if (canType) {
      const showManual = active => {
        if (node.dataset.busy) return;
        entry.hidden = actions.hidden = active; manual.hidden = !active;
        msg.textContent = ''; update();
      };
      link.addEventListener('click', event => {
        if (node.dataset.busy) { event.preventDefault(); return; }
        showManual(true);
      });
      manual.hidden = true;
      manual.append(el('p', 'Return here when you finish in the box. Nothing from this form will be sent.', 'hint'),
        done, button('Back to form', 'quiet', () => showManual(false)));
      form.append(link, manual);
    }
  }
  // A password manager's fill may not announce itself, so the tick in countdown() checks too.
  node.update = update;
  for (const type of ['input', 'change', 'focusout']) form.addEventListener(type, update);
  update();
  async function submit(action) {
    if (node.dataset.busy || node.dataset.gone || node.dataset.answered) return;
    done.disabled = send.disabled = deny.disabled = true; msg.textContent = ''; node.dataset.busy = 'true';
    try {
      const body = action !== 'answer' ? {} : approval ? { allow: true } :
        Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.value]));
      if (action === 'answer' && create?.checked) { body.create = true; delete body.password; }
      else if (action === 'answer' && keep?.checked) body.save = true;
      await api('requests/' + encodeURIComponent(request.id) + '/' + action, body);
      completed.add(request.id); node.dataset.answered = 'true';
      clearValues(form);
      form.replaceChildren(status(action === 'deny' ? 'Denied.' : approval ? 'Allowed once.' :
        action === 'handled' || handoff ? 'Done. The agent can continue.' : 'Sent. You can go back to what you were doing.'));
      setTimeout(() => leave(request.id, node), 650);
    } catch (error) {
      delete node.dataset.busy;
      if (error.status === 401) return;
      msg.textContent = failure(error);
      if (error.status === 404 || (error.status === 409 && error.code !== 'answering')) {
        node.dataset.answered = 'true'; clearValues(form); form.replaceChildren(msg);
      } else { update(); done.disabled = deny.disabled = false; }
    }
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!canType || entry.hidden) return;
    // Return on the username goes to the password, not to a Send with no password.
    if (fields.password && !create?.checked && !fields.password.value) { fields.password.focus(); return; }
    if (!send.disabled) submit('answer');
  });
  node.append(form); return node;
}
function leave(id, node) {
  node.classList.add('leaving');
  setTimeout(() => { node.remove(); if (cards.get(id) === node) cards.delete(id); if (requestsView && state) updateRequests(); }, 180);
}
// A request that ended elsewhere: say why before the card goes, so it doesn't just vanish.
function retire(id, node) {
  if (node.dataset.gone) return;
  node.dataset.gone = 'true';
  clearValues(node);
  const ended = state.history.find(entry => entry.id === id)?.status;
  const why = ended === 'expired' ? 'This request expired.' : ended === 'cancelled' ? 'The agent withdrew this request.' :
    ended === 'denied' ? 'Denied on another device.' : 'Answered on another device.';
  node.querySelector('form').replaceChildren(el('p', why));
  setTimeout(() => leave(id, node), 2500);
}
function countdown() {
  document.querySelectorAll('[data-expires]').forEach(node => {
    const seconds = Math.max(0, Math.ceil((Number(node.dataset.expires) - Date.now()) / 1000));
    node.textContent = seconds ? `Expires in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : 'Expired';
  });
  for (const node of cards.values()) node.update?.();
  liveLinks();
}
// A notification's link, #/r/<id>, brings its card into view once. The address goes back to the
// list at once, so a later update doesn't pull the focus out of the card he is typing in. The
// target is kept until its card shows: the tap can arrive before the state that holds the request.
let target = null;
function focusRequest() {
  if (location.hash.startsWith('#/r/')) {
    target = { id: location.hash.slice(4), until: Date.now() + 15000 };
    history.replaceState(null, '', '#/');
  }
  if (!target || !state || view !== 'requests') return;
  const node = document.getElementById(target.id);
  if (node && cards.get(target.id) === node) {
    const field = desktop() && node.querySelector('input');
    (field && field.getClientRects().length ? field : node).focus({ preventScroll: true }); node.scrollIntoView({ block: 'start' }); target = null;
  }
  else if (Date.now() > target.until || completed.has(target.id) || state.history.some(entry => entry.id === target.id)) target = null;
}

// --- views -----------------------------------------------------------------------

function buildRequests() {
  requestsView = el('div', undefined, 'requests');
  const list = el('section'); list.id = 'cards'; list.setAttribute('aria-label', 'Pending requests');
  const banner = el('div'); banner.id = 'push-banner';
  const history = el('section'); history.id = 'history';
  const aside = el('aside'); aside.append(banner, history);
  requestsView.append(el('h1', 'Requests', 'sr-only'), list, aside);
  cards = new Map();
}
// Brings the cards and the history up to the state. A card that is still pending is never
// rebuilt, so what is typed in it stays.
function updateRequests() {
  document.title = (state.requests.length ? `(${state.requests.length}) ` : '') + 'Agent Box';
  const banner = requestsView.querySelector('#push-banner'); banner.replaceChildren();
  if (!state.push.subscribed) banner.append(pushPanel());
  const list = requestsView.querySelector('#cards');
  for (const [id, node] of cards) {
    if (!state.requests.some(request => request.id === id) && !node.dataset.busy && !node.dataset.answered) retire(id, node);
  }
  list.querySelector('.empty')?.remove();
  for (const request of state.requests) {
    if (cards.has(request.id) || completed.has(request.id)) continue;
    const node = card(request); cards.set(request.id, node); list.append(node);
  }
  if (!cards.size) {
    const empty = el('div', undefined, 'empty panel');
    empty.append(el('h2', 'Nothing waiting.'), el('p', state.push.subscribed ?
      'You’ll get a notification when an agent needs you.' : 'Keep this tab open to see new requests here.', 'subtle'));
    list.append(empty);
  }
  const history = requestsView.querySelector('#history'); history.replaceChildren(el('h3', 'Recent'));
  if (state.sessions?.length) {
    const kept = [el('h3', 'Sign-ins the box keeps')];
    for (const one of state.sessions) {
      const row = el('p', undefined, 'history');
      const when = one.checkedAt ? new Date(one.checkedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
      row.append(el('strong', one.name || one.site), el('span', `${one.state === 'out' ? 'signed out' : 'signed in'}${when ? ' · checked ' + when : ''}`));
      kept.push(row);
    }
    history.prepend(...kept);
  }
  if (!state.history.length) history.append(el('p', 'No requests yet.', 'subtle'));
  for (const entry of state.history) {
    const ending = ['handoff', 'device', 'link'].includes(entry.kind) && entry.status === 'done' ? 'done' : endings[entry.status] || entry.status;
    const when = new Date(entry.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const row = el('p', undefined, 'history');
    row.append(el('strong', entry.site), el('span', `${kindNames[entry.kind]} · ${ending} · ${when}`));
    history.append(row);
  }
}
// Another browser opens the live view with a code from here. Settings is rebuilt with every change,
// so the code is kept outside it for as long as it works.
let viewCode = null;   // { code, until }
function viewPanel() {
  const box = el('section', undefined, 'panel');
  box.append(el('h2', 'Live view in another browser'));
  const message = status('', 'message error');
  if (viewCode && viewCode.until > Date.now()) {
    box.append(el('p', `${viewCode.code.slice(0, 4)} ${viewCode.code.slice(4)}`, 'show'),
      el('p', 'Type it on the live view page within 10 minutes. It works once.', 'subtle'));
  } else box.append(el('p', 'A browser asks for a code the first time it opens the live view.', 'subtle'));
  box.append(button(viewCode ? 'Get a new code' : 'Get a code', 'quiet', async () => {
    try { const made = await api('viewer', { code: true }); viewCode = { code: made.code, until: Date.now() + made.seconds * 1000 }; render(); }
    catch (error) { if (error.status !== 401) message.textContent = failure(error); }
  }), message);
  return box;
}
function settings() {
  const page = el('div'); page.append(el('h1', 'Settings'), pushPanel(true));
  if (state.viewerGate) page.append(viewPanel());
  const info = el('section', undefined, 'panel'); info.append(el('h3', state.device.name), el('p', 'Version ' + state.version, 'subtle'));
  const message = status('', 'message error');
  // Unpairing can only be undone with a new code from the computer, so it takes two taps.
  let armedUntil = 0;
  const unpair = button('Unpair this device', 'quiet danger', async () => {
    if (Date.now() > armedUntil) {
      armedUntil = Date.now() + 4000; unpair.textContent = 'Confirm unpair';
      setTimeout(() => { unpair.textContent = 'Unpair this device'; }, 4000); return;
    }
    try { await api('unpair', {}); forget(); } catch (error) { if (error.status !== 401) message.textContent = failure(error); }
  });
  info.append(unpair, message); page.append(info); return page;
}
function render() {
  const next = !token ? 'pair' : location.hash === '#/settings' ? 'settings' : 'requests';
  nav.hidden = next === 'pair';
  nav.querySelectorAll('a').forEach(link => {
    if ((link.id === 'settings-link') === (next === 'settings')) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  if (next === 'pair') { document.title = 'Agent Box'; if (view !== next) pair(); view = next; return; }
  if (!state) { main.replaceChildren(status('Connecting to your computer…')); view = ''; return; }
  if (!requestsView) buildRequests();
  updateRequests();   // also behind Settings, so the cards follow the state
  // Settings holds nothing typed, so it is rebuilt; the requests view is the same node each time.
  if (next === 'settings') { main.replaceChildren(settings()); view = next; return; }
  if (view !== next) main.replaceChildren(requestsView);
  view = next;
  countdown(); focusRequest();
}

// --- following the broker ----------------------------------------------------------

async function start() {
  const run = ++generation;
  poll?.abort();
  let first = true, failures = 0;
  while (token && run === generation) {
    const controller = poll = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 35000);
    try {
      const result = await api(first || !state ? 'state' : `state?since=${state.rev}&wait=25`, undefined, controller.signal);
      if (run !== generation) return;
      const changed = first || !state || state.rev !== result.rev;
      state = result; first = false; failures = 0; notice(); if (changed) render();
    } catch (error) {
      if (run !== generation || error.status === 401) return;
      // One failure is often the phone waking up. Say so only when it repeats.
      if (++failures > 1) notice(unreachable + ' Retrying…');
      await new Promise(resolve => setTimeout(resolve, failures > 1 ? 3000 : 400)); first = true;
    } finally { clearTimeout(timeout); }
  }
}
function pause() { generation++; poll?.abort(); }

if ('serviceWorker' in navigator) {
  registration = navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).catch(() => null);
  // A tapped notification, when the app was already open: the service worker says where to go.
  navigator.serviceWorker.addEventListener('message', event => {
    const hash = event.data?.hash;
    if (typeof hash !== 'string' || !hash.startsWith('#/')) return;
    if (location.hash === hash) render(); else location.hash = hash;
  });
}
window.addEventListener('hashchange', render);
window.addEventListener('pageshow', () => { if (token && !document.hidden) start(); });
document.addEventListener('visibilitychange', () => {
  // Keep the desktop tab count current even without notification permission.
  if (document.hidden) { if (!desktop()) pause(); }
  else if (token) start();
});
setInterval(countdown, 1000);
render();
