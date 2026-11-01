// Platform-contract smoke test: boots the server under a BASE_PATH on a random
// port and checks the things PLATFORM.md §7 asks every game to verify.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { io as connect } from 'socket.io-client';
import { PROTOCOL_VERSION, type HealthResponse } from '../../shared/protocol';
import { createApp, normalizeBase } from './app';

const BASE = '/daerosquiz';
let url = '';
let close: () => void = () => {};

before(async () => {
  const dist = mkdtempSync(path.join(tmpdir(), 'dq-dist-'));
  writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>dq</title>');
  const { httpServer, io } = createApp({ base: BASE, clientDist: dist });
  await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
  close = () => io.close();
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
