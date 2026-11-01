// Platform-contract smoke test: boots the server under a BASE_PATH on a random
// port and checks the things PLATFORM.md §7 asks every game to verify.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { io as connect } from 'socket.io-client';
import { PROTOCOL_VERSION, type HealthResponse } from '../../shared/protocol';
import { normalizeBase } from './app';
import { BASE, startTestServer } from './testUtil';

let url = '';
let close: () => void = () => {};

before(async () => {
  ({ url, close } = await startTestServer());
});

after(() => close());

test('normalizeBase', () => {
  assert.equal(normalizeBase(undefined), '');
  assert.equal(normalizeBase(''), '');
  assert.equal(normalizeBase('daerosquiz'), '/daerosquiz');
  assert.equal(normalizeBase('/daerosquiz/'), '/daerosquiz');
});

test('health is served under the base path', async () => {
  const res = await fetch(`${url}${BASE}/health`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as HealthResponse;
  assert.equal(body.ok, true);
  assert.equal(body.protocol, PROTOCOL_VERSION);
  assert.equal(body.liveGames, 0);
});

test('root is 404 so Caddy routes it elsewhere', async () => {
  const res = await fetch(`${url}/`);
  assert.equal(res.status, 404);
});

test('bare prefix redirects to trailing slash', async () => {
  const res = await fetch(`${url}${BASE}`, { redirect: 'manual' });
  // express.static's own directory redirect (301) usually answers first; our 302 is the fallback.
  assert.ok(res.status === 301 || res.status === 302, `got ${res.status}`);
  assert.equal(res.headers.get('location'), `${BASE}/`);
});

test('SPA fallback serves index.html for client routes', async () => {
  const res = await fetch(`${url}${BASE}/some/client/route`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /<title>dq<\/title>/);
});

test('unknown API routes are JSON 404, not the SPA', async () => {
  const res = await fetch(`${url}${BASE}/api/nope`);
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { ok: false, error: 'not_found' });
});

test('socket connects on {BASE}/socket.io and says hello', async () => {
  const socket = connect(url, { path: `${BASE}/socket.io`, transports: ['websocket'] });
  try {
    const ok = await socket.timeout(2000).emitWithAck('hello', { protocol: PROTOCOL_VERSION });
    assert.equal(ok.ok, true);
    const stale = await socket.timeout(2000).emitWithAck('hello', { protocol: PROTOCOL_VERSION - 1 });
    assert.deepEqual(stale, { ok: false, error: 'protocol_mismatch', protocol: PROTOCOL_VERSION });
  } finally {
    socket.close();
  }
});

test('a connection reset during a WebSocket upgrade on another path does not crash the server', async () => {
  const { connect: tcp } = await import('node:net');
  const { port, hostname } = new URL(url);
  const s = tcp(Number(port), hostname);
  await new Promise<void>((r) => s.once('connect', () => r()));
  s.write(
    `GET ${BASE}/not-socket-io HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
      'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
  );
  await new Promise((r) => setTimeout(r, 100));
  s.resetAndDestroy(); // RST, like a client killed mid-handshake
  await new Promise((r) => setTimeout(r, 200));
  const res = await fetch(`${url}${BASE}/health`);
  assert.equal(res.status, 200);
});
