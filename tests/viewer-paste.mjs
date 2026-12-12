// Test the viewer's keyboard hook with a simulated clipboard. No browser or
// access to the host clipboard is needed.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../desktop/kasm-paste.js', import.meta.url), 'utf8');

function fixture() {
  const calls = [], window = new EventTarget();
  let keydown, timer, complete, reject;
  const clipboard = {
    read: () => new Promise((ok, fail) => { calls.push('read'); complete = ok; reject = fail; }),
  };
  const install = runInNewContext(source + '\nagentBoxPaste', {
    navigator: { clipboard, platform: 'MacIntel' }, document: { hasFocus: () => true }, window,
    setTimeout: fn => { timer = fn; }, clearTimeout: () => { timer = null; },
  });
  const rfb = {
    _canvas: { addEventListener(name, fn, capture) {
      assert.equal(name, 'keydown'); assert.equal(capture, true); keydown = fn;
    } },
    isConnected: true, viewOnly: false, clipboardUp: true, clipboardSeamless: true, clipboardBinary: true,
    keyboard: { translateShortcuts: true }, _resendClipboardNextUserDrivenEvent: true,
    async clipboardPasteDataFrom(items) { await Promise.resolve(); calls.push(items); },
  };
  const send = install(rfb, (_, code, down) => calls.push(code + (down ? ' down' : ' up')));
  return {
    rfb, calls, press: extra => keydown({ code: 'KeyV', metaKey: true, isTrusted: true, ...extra }),
    send, resolve: items => complete(items), deny: () => reject(new Error('denied')),
    blur: () => window.dispatchEvent(new Event('blur')), timeout: () => timer(),
  };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test('Mac paste waits for the clipboard, preserving key order and one read per focus', async () => {
  const f = fixture();
  f.press();
  f.send(0, 'ControlLeft', true);
  f.send(118, 'KeyV', true);
  f.send(118, 'KeyV', false);
  f.send(0, 'ControlLeft', false);
  assert.deepEqual(f.calls, ['read']);
  f.resolve('café 🥝\nnext line');
  await settle();
  f.press();
  assert.deepEqual(f.calls, ['read', 'café 🥝\nnext line', 'ControlLeft down', 'KeyV down', 'KeyV up', 'ControlLeft up']);
});

test('only a trusted paste with clipboard sharing enabled starts a read', () => {
  const f = fixture();
  for (const event of [{ isTrusted: false }, { code: 'KeyC' }, { metaKey: false }, { repeat: true },
    { altKey: true }, { isComposing: true }]) f.press(event);
  for (const setting of ['clipboardUp', 'clipboardSeamless', 'clipboardBinary', 'isConnected',
    '_resendClipboardNextUserDrivenEvent', 'viewOnly']) {
    f.rfb[setting] = !f.rfb[setting];
    f.press();
    f.rfb[setting] = !f.rfb[setting];
  }
  f.rfb.keyboard.translateShortcuts = false;
  f.press();
  f.send(99, 'KeyC', true);
  assert.deepEqual(f.calls, ['KeyC down']);
});

test('denied clipboard access preserves ordinary Ctrl+V within the box', async () => {
  const f = fixture();
  f.press({ metaKey: false, ctrlKey: true });
  f.send(118, 'KeyV', true);
  f.deny();
  await settle();
  assert.deepEqual(f.calls, ['read', 'KeyV down']);
});

for (const reason of ['blur', 'timeout', 'disable']) {
  test('discard late clipboard data and release modifiers after ' + reason, async () => {
    const f = fixture();
    f.press();
    f.send(118, 'KeyV', true);
    f.send(0, 'ControlLeft', false);
    if (reason === 'disable') f.rfb.clipboardUp = false;
    else f[reason]();
    f.resolve('stale');
    await settle();
    f.send(97, 'KeyA', true);
    assert.deepEqual(f.calls, ['read', 'ControlLeft up', 'KeyA down']);
  });
}
