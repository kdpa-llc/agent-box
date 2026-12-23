'use strict';
// The page at the gate to the viewer (docs/broker.md, "The viewer gate"). A link from the app
// brings a ticket after "#gate=". Without one, the user types a code from the app.
const opening = document.querySelector('#opening'), ask = document.querySelector('#ask');
const form = document.querySelector('form'), code = document.querySelector('#code');
const problem = document.querySelector('#problem'), send = document.querySelector('button');

// Resolves to what to tell the user, or to nothing once the browser is let in.
async function enter(body) {
  let response;
  try {
    response = await fetch('/.agent-box/open', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch { return 'Your computer can’t be reached. Try again.'; }
  if (response.ok) { location.replace(location.pathname + location.search); return ''; }
  if (response.status === 429) return 'Too many tries. Get a new code in the app.';
  if (response.status !== 403) return 'That did not work. Try again.';
  return body.ticket ? 'That link was used or has expired. Go back to Agent Box and open it again, or type a code.' : 'That code is wrong or expired.';
}
function show(text = '') {
  opening.hidden = true; ask.hidden = false; problem.textContent = text;
}
code.addEventListener('input', () => { code.value = code.value.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 8); });
form.addEventListener('submit', async event => {
  event.preventDefault(); send.disabled = true; problem.textContent = '';
  problem.textContent = await enter({ code: code.value });
  send.disabled = false;
});
async function arrive() {
  const ticket = /^#gate=([A-Za-z0-9_-]+)$/.exec(location.hash)?.[1];
  // The ticket works once, so it is taken out of the address and the history at once.
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  if (!ticket) return show();
  opening.hidden = false; ask.hidden = true;
  const text = await enter({ ticket });
  if (text) show(text);
}
// The app can open a second link in a tab that already shows this page.
addEventListener('hashchange', () => { if (location.hash) arrive(); });
arrive();
