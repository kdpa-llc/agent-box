// KasmVNC 1.5.2 refreshes the clipboard on the first click after switching
// windows. A keyboard-only switch back has no click. Start the read during
// the paste gesture, before KasmVNC translates Mac shortcuts to Linux keys.
function agentBoxPaste(rfb, send) {
  let pending;
  rfb._canvas.addEventListener('keydown', event => {
    const macPaste = event.metaKey && rfb.keyboard.translateShortcuts && /Mac/.test(navigator.platform);
    if (!event.isTrusted || event.code !== 'KeyV' || event.altKey || event.isComposing ||
        !(event.ctrlKey || macPaste) || event.repeat || pending ||
        !rfb._resendClipboardNextUserDrivenEvent || rfb.viewOnly || !rfb.isConnected ||
        !rfb.clipboardSeamless || !rfb.clipboardUp || !rfb.clipboardBinary) return;

    // Only delay keys during the read. Keep modifier releases in order and
    // never apply a late clipboard read after leaving the viewer.
    const queue = pending = [];
    const cancel = () => release(false);
    const timer = setTimeout(cancel, 1500);
    window.addEventListener('blur', cancel, { once: true });
    function release(paste) {
      if (pending !== queue) return;
      clearTimeout(timer);
      window.removeEventListener('blur', cancel);
      pending = null;
      for (const args of queue) {
        if (paste || args[1] !== 'KeyV') send(...args);
      }
    }
    async function refresh() {
      try {
        const items = await navigator.clipboard.read();
        if (pending !== queue || !document.hasFocus() || !rfb.isConnected ||
            rfb.viewOnly || !rfb.clipboardSeamless || !rfb.clipboardUp) return cancel();
        await rfb.clipboardPasteDataFrom(items);
        if (pending !== queue) return;
        rfb._resendClipboardNextUserDrivenEvent = false;
        release(true);
      } catch {
        // With clipboard access denied, the user can still paste within the box.
        release(true);
      }
    }
    refresh();
  }, true);

  return (...args) => {
    if (pending) pending.push(args);
    else send(...args);
  };
}
