// Auth + admin API: sign-up → approval → login → password change, the
// must-change-password gate after an admin reset, and access control.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { hashPassword, verifyPassword } from './auth/password';
import { parseCookies } from './auth/sessions';
import type { DB } from './db';
import { usersRepo } from './db/users';
import { BASE, client, startTestServer } from './testUtil';

let url = '';
let db: DB;
let close: () => void = () => {};
const ADMIN = { email: 'admin@example.com', password: 'admin-password-1' };
const HOST = { email: 'Host@Example.com', displayName: 'Hosty', password: 'host-password-1' };

before(async () => {
  ({ url, db, close } = await startTestServer());
  usersRepo(db).create({
    email: ADMIN.email,
    displayName: 'Admin',
    passwordHash: await hashPassword(ADMIN.password),
    role: 'admin',
    status: 'active',
  });
});

after(() => close());

test('password hashing round-trips and rejects wrong passwords', async () => {
  const h = await hashPassword('correct horse');
  assert.match(h, /^scrypt\$/);
  assert.equal(await verifyPassword('correct horse', h), true);
  assert.equal(await verifyPassword('wrong horse', h), false);
});

test('parseCookies', () => {
  assert.deepEqual(parseCookies('a=1; dq_sid=abc%3D; b'), { a: '1', dq_sid: 'abc=' });
  assert.deepEqual(parseCookies(undefined), {});
});

test('mutations without the CSRF header are rejected', async () => {
  const c = client(url);
  const r = await c.call('POST', '/auth/login', ADMIN, { csrf: false });
  assert.equal(r.status, 403);
  assert.equal(r.body.error, 'csrf');
});

test('signup validates input', async () => {
  const r = await client(url).call('POST', '/auth/signup', { email: 'nope', displayName: '', password: 'short' });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'bad_request');
  assert.ok(r.body.issues.includes('email'));
  assert.ok(r.body.issues.includes('password'));
});

test('full host lifecycle: signup → pending → approved → login → change password', async () => {
  const host = client(url);
  const admin = client(url);

  const s = await host.call('POST', '/auth/signup', HOST);
  assert.equal(s.status, 201);
  assert.equal(s.body.status, 'pending');

  const dup = await host.call('POST', '/auth/signup', { ...HOST, email: 'host@example.com' });
  assert.equal(dup.status, 409, 'email is case-insensitive');

  const early = await host.call('POST', '/auth/login', HOST);
  assert.equal(early.status, 403);
  assert.equal(early.body.error, 'account_pending');

  // Admin logs in; the cookie is scoped to the game's path.
  const a = await admin.call('POST', '/auth/login', ADMIN);
  assert.equal(a.status, 200);
  assert.equal(a.body.user.role, 'admin');
  assert.match(admin.lastSetCookie!, new RegExp(`Path=${BASE}`));
  assert.match(admin.lastSetCookie!, /HttpOnly/);
  assert.match(admin.lastSetCookie!, /SameSite=Lax/);

  const list = await admin.call('GET', '/admin/users');
  assert.equal(list.body.users[0].email, 'host@example.com', 'pending users listed first');
  assert.equal(list.body.users[0].passwordHash, undefined, 'hash never leaves the server');
  const hostId = list.body.users[0].id;

  const ap = await admin.call('POST', `/admin/users/${hostId}/status`, { status: 'active' });
  assert.equal(ap.body.user.status, 'active');

  const login = await host.call('POST', '/auth/login', HOST);
  assert.equal(login.status, 200);
  assert.equal(login.body.user.role, 'host');
  assert.equal((await host.call('GET', '/auth/me')).body.user.displayName, 'Hosty');

  // Hosts can't use admin routes.
  assert.equal((await host.call('GET', '/admin/users')).status, 403);

  const wrong = await host.call('POST', '/auth/password', { current: 'nope', next: 'new-host-password' });
  assert.equal(wrong.body.error, 'wrong_password');
  const ok = await host.call('POST', '/auth/password', { current: HOST.password, next: 'new-host-password' });
  assert.equal(ok.status, 200);
  HOST.password = 'new-host-password';

  const out = await host.call('POST', '/auth/logout');
  assert.equal(out.status, 200);
  assert.equal(host.cookie, undefined);
  assert.equal((await host.call('GET', '/auth/me')).status, 401);
});

test('admin reset forces a password change and logs the user out', async () => {
  const host = client(url);
  const admin = client(url);
  await admin.call('POST', '/auth/login', ADMIN);
  await host.call('POST', '/auth/login', HOST);
  const hostId = (await host.call('GET', '/auth/me')).body.user.id;

  const reset = await admin.call('POST', `/admin/users/${hostId}/reset-password`);
  assert.equal(reset.status, 200);
  const temp: string = reset.body.tempPassword;
  assert.match(temp, /^[a-z]+-\d{4}-[a-z]+-\d{4}$/);

  assert.equal((await host.call('GET', '/auth/me')).status, 401, 'old session revoked');

  const login = await host.call('POST', '/auth/login', { email: HOST.email, password: temp });
  assert.equal(login.body.user.mustChangePassword, true);
  // Everything except /me, /password and /logout is blocked until they change it.
  assert.equal((await host.call('GET', '/auth/me')).status, 200);
  const blocked = await host.call('GET', '/admin/users');
  assert.equal(blocked.body.error, 'must_change_password');

  const changed = await host.call('POST', '/auth/password', { current: temp, next: 'host-password-2' });
  assert.equal(changed.body.user.mustChangePassword, false);
  HOST.password = 'host-password-2';
});

test('disabling a user ends their sessions and blocks login', async () => {
  const host = client(url);
  const admin = client(url);
  await admin.call('POST', '/auth/login', ADMIN);
  await host.call('POST', '/auth/login', HOST);
  const hostId = (await host.call('GET', '/auth/me')).body.user.id;

  await admin.call('POST', `/admin/users/${hostId}/status`, { status: 'disabled' });
  assert.equal((await host.call('GET', '/auth/me')).status, 401);
  const login = await host.call('POST', '/auth/login', HOST);
  assert.equal(login.body.error, 'account_disabled');

  await admin.call('POST', `/admin/users/${hostId}/status`, { status: 'active' });
  assert.equal((await host.call('POST', '/auth/login', HOST)).status, 200);
});

test('admins cannot disable, demote or reset themselves', async () => {
  const admin = client(url);
  const me = (await admin.call('POST', '/auth/login', ADMIN)).body.user;
  for (const [route, body] of [
    ['status', { status: 'disabled' }],
    ['role', { role: 'host' }],
    ['reset-password', undefined],
  ] as const) {
    const r = await admin.call('POST', `/admin/users/${me.id}/${route}`, body);
    assert.equal(r.body.error, 'self_action', route);
  }
});

test('unknown email and wrong password give the same error', async () => {
  const c = client(url);
  const a = await c.call('POST', '/auth/login', { email: 'ghost@example.com', password: 'whatever-123' });
  const b = await c.call('POST', '/auth/login', { email: ADMIN.email, password: 'whatever-123' });
  assert.equal(a.body.error, 'bad_credentials');
  assert.equal(b.body.error, 'bad_credentials');
});

test('login is rate limited per email', async () => {
  const c = client(url);
  let last = 0;
  for (let i = 0; i < 10; i++) {
    last = (await c.call('POST', '/auth/login', { email: 'victim@example.com', password: 'guess-' + i })).status;
  }
  assert.equal(last, 429);
});
