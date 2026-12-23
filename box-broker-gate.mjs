// The gate to the box's viewer, for paired devices only. The viewer itself has no password: it
// trusts whoever reaches its port on this machine. The gate is what to publish where other people
// can connect. It passes a browser on to the viewer only with a cookie that a paired device gave it.
// box-broker.mjs keeps the devices and runs it. The contract is docs/broker.md, "The viewer gate".
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { pipeline } from 'node:stream';

// The __Host- prefix makes the browser refuse it without Secure, or from another host.
export const GATE_COOKIE = '__Host-abx_gate';
export const GATE_PATH = '/.agent-box/';
const PAGES = new Set(['/', '/index.html', '/vnc.html']);
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
const ignore = () => {};

const cookies = req => (req.headers.cookie || '').split(/;\s*/).filter(Boolean);
const tokenIn = req => cookies(req).find(c => c.startsWith(GATE_COOKIE + '='))?.slice(GATE_COOKIE.length + 1) || '';
const otherCookies = req => cookies(req).filter(c => !c.startsWith(GATE_COOKIE + '=')).join('; ');

function sameOrigin(req) {
  try { return new URL(req.headers.origin).host.toLowerCase() === String(req.headers.host || '').toLowerCase(); } catch { return false; }
}

// view(token) is the browser's pass, or null. valid(view) says whether it still counts.
// own(req, res, path) answers what is under GATE_PATH, and page(req, res) shows the gate itself.
export function viewerGate({ viewPort, keepSeconds, view, valid, own, page, away, handler, refuse }) {
  const live = new Map();   // the open connections to the desktop, and whose they are
  const cookie = token => `${GATE_COOKIE}=${token}; Path=/; Max-Age=${keepSeconds}; HttpOnly; Secure; SameSite=Lax`;

  const server = createServer(handler(async (req, res) => {
    if (!req.url.startsWith('/')) refuse(422, 'invalid', 'ask for a path');
    const path = req.url.split('?')[0];
    if (path.startsWith(GATE_PATH)) return own(req, res, path.slice(GATE_PATH.length));
    const token = tokenIn(req);
    const reading = req.method === 'GET' || req.method === 'HEAD';
    if (!view(token)) {
      if (reading && PAGES.has(path)) return page(req, res);
      refuse(401, 'unauthorized', 'open the live view from a paired device first');
    }
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => !HOP.has(name) && name !== 'cookie'));
    const rest = otherCookies(req);
    if (rest) headers.cookie = rest;
    const onward = request({ host: '127.0.0.1', port: viewPort, method: req.method, path: req.url, headers: { ...headers, connection: 'close' }, agent: false });
    onward.on('response', answer => {
      const kept = [];
      for (let i = 0; i < answer.rawHeaders.length; i += 2) {
        if (!HOP.has(answer.rawHeaders[i].toLowerCase())) kept.push(answer.rawHeaders[i], answer.rawHeaders[i + 1]);
      }
      // Each visit to the page starts the days again, so a browser in use stays let in.
      if (PAGES.has(path) && answer.statusCode < 400) kept.push('Set-Cookie', cookie(token));
      res.writeHead(answer.statusCode, kept);
      pipeline(answer, res, ignore);
    });
    onward.on('error', () => { if (res.headersSent) res.destroy(); else away(req, res); });
    res.on('close', () => onward.destroy());
    req.pipe(onward);
  }));

  // The desktop itself is a WebSocket. After this it is bytes both ways, until the pass ends.
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', ignore);
    const mine = req.url.startsWith('/') && sameOrigin(req) ? view(tokenIn(req)) : null;
    if (!mine) return socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    const onward = connect(viewPort, '127.0.0.1', () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        if (req.rawHeaders[i].toLowerCase() !== 'cookie') lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      }
      const rest = otherCookies(req);
      if (rest) lines.push(`Cookie: ${rest}`);
      onward.write(lines.join('\r\n') + '\r\n\r\n', 'latin1');
      if (head.length) onward.write(head);
      pipeline(socket, onward, () => onward.destroy());
      pipeline(onward, socket, () => socket.destroy());
    });
    onward.on('error', () => socket.destroy());
    live.set(socket, mine);
    socket.once('close', () => { live.delete(socket); onward.destroy(); });
    for (const end of [socket, onward]) { end.setNoDelay(true); end.setTimeout(0); }
  });

  return { server, cookie, recheck() { for (const [socket, mine] of live) if (!valid(mine)) socket.destroy(); },
    close() { for (const socket of live.keys()) socket.destroy(); server.close(); server.closeAllConnections(); } };
}
