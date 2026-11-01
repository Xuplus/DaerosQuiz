// Test helpers: boot the app on a random port with an in-memory DB, and a
// tiny fetch client that keeps the session cookie like a browser would.
import { mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CSRF_HEADER } from '../../shared/api';
import { createApp } from './app';
import { openDb, type DB } from './db';

export const BASE = '/daerosquiz';

export async function startTestServer(): Promise<{ url: string; db: DB; close: () => void }> {
  const dist = mkdtempSync(path.join(tmpdir(), 'dq-dist-'));
  writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>dq</title>');
  const db = openDb(':memory:');
  const mediaDir = mkdtempSync(path.join(tmpdir(), 'dq-media-'));
  const { httpServer, io, games } = createApp({ base: BASE, clientDist: dist, db, mediaDir });
  await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
  return {
    url,
    db,
    close: () => {
      games.shutdown();
      io.close();
      db.close();
    },
  };
}

export interface Client {
  cookie: string | undefined;
  /** Raw Set-Cookie of the last response, for asserting cookie attributes. */
  lastSetCookie: string | undefined;
  call(method: string, route: string, body?: unknown, opts?: { csrf?: boolean }): Promise<{ status: number; body: any }>;
  /** POST raw bytes (image uploads). */
  upload(route: string, bytes: Buffer, contentType?: string): Promise<{ status: number; body: any }>;
}

export function client(url: string): Client {
  const c: Client = {
    cookie: undefined,
    lastSetCookie: undefined,
    async call(method, route, body, opts = {}) {
      const headers: Record<string, string> = {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (opts.csrf !== false) headers[CSRF_HEADER] = '1';
      if (c.cookie) headers.Cookie = c.cookie;
      const res = await fetch(`${url}${BASE}/api${route}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const set = res.headers.get('set-cookie') ?? undefined;
      c.lastSetCookie = set;
      if (set) {
        const pair = set.split(';')[0];
        c.cookie = pair.endsWith('=') ? undefined : pair; // cleared cookie → drop it
      }
      return { status: res.status, body: await res.json() };
    },
    async upload(route, bytes, contentType = 'application/octet-stream') {
      const headers: Record<string, string> = { 'Content-Type': contentType, [CSRF_HEADER]: '1' };
      if (c.cookie) headers.Cookie = c.cookie;
      const res = await fetch(`${url}${BASE}/api${route}`, { method: 'POST', headers, body: bytes });
      return { status: res.status, body: await res.json() };
    },
  };
  return c;
}
