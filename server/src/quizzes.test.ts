// Quiz CRUD, permissions, conflict detection, import/export, image uploads.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { QuizDoc } from '../../shared/schemas/quiz';
import { hashPassword } from './auth/password';
import type { DB } from './db';
import { usersRepo } from './db/users';
import { BASE, client, startTestServer, type Client } from './testUtil';

let url = '';
let db: DB;
let close: () => void = () => {};
let alice: Client; // host
let bob: Client; // another host
let admin: Client;

async function seedUser(email: string, role: 'admin' | 'host') {
  usersRepo(db).create({ email, displayName: email.split('@')[0], passwordHash: await hashPassword('password-123'), role, status: 'active' });
  const c = client(url);
  assert.equal((await c.call('POST', '/auth/login', { email, password: 'password-123' })).status, 200);
  return c;
}

// Smallest valid image of each kind (only the magic bytes matter to the server).
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(8)]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

const question = (id: string, image: string | null = null) => ({
  id,
  type: 'single' as const,
  prompt: `Question ${id}`,
  image,
  timeLimitSec: 20,
  points: 1000,
  speedBonus: true,
  explanation: '',
  options: [
    { id: 'a', text: 'A', image: null, correct: true },
    { id: 'b', text: '', image, correct: false },
  ],
});

before(async () => {
  ({ url, db, close } = await startTestServer());
  alice = await seedUser('alice@example.com', 'host');
  bob = await seedUser('bob@example.com', 'host');
  admin = await seedUser('root@example.com', 'admin');
});

after(() => close());

test('quizzes require login', async () => {
  assert.equal((await client(url).call('GET', '/quizzes')).status, 401);
});

test('create, edit, reload, list', async () => {
  const created = await alice.call('POST', '/quizzes', { title: 'Capitals' });
  assert.equal(created.status, 201);
  const quiz = created.body.quiz;
  assert.equal(quiz.canEdit, true);
  assert.equal(quiz.revision, 0);
  assert.equal(quiz.doc.settings.speedWeight, 0.5, 'default settings');

  const doc: QuizDoc = { ...quiz.doc, description: 'Europe', questions: [question('q1'), question('q2')] };
  const saved = await alice.call('PUT', `/quizzes/${quiz.id}`, { doc, revision: 0 });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.revision, 1);

  const loaded = (await alice.call('GET', `/quizzes/${quiz.id}`)).body.quiz;
  assert.deepEqual(loaded.doc.questions.map((q: { id: string }) => q.id), ['q1', 'q2'], 'order kept');
  assert.equal(loaded.doc.description, 'Europe');

  // Reorder
  const re = await alice.call('PUT', `/quizzes/${quiz.id}`, { doc: { ...doc, questions: [doc.questions[1], doc.questions[0]] }, revision: 1 });
  assert.equal(re.status, 200);
  const again = (await alice.call('GET', `/quizzes/${quiz.id}`)).body.quiz;
  assert.equal(again.doc.questions[0].id, 'q2');

  const mine = (await alice.call('GET', '/quizzes')).body.quizzes;
  assert.equal(mine.length, 1);
  assert.equal(mine[0].questionCount, 2);
  assert.equal(mine[0].ownerName, 'alice');
});

test('stale revision is rejected as a conflict', async () => {
  const quiz = (await alice.call('POST', '/quizzes', {})).body.quiz;
  assert.equal((await alice.call('PUT', `/quizzes/${quiz.id}`, { doc: quiz.doc, revision: 0 })).status, 200);
  const stale = await alice.call('PUT', `/quizzes/${quiz.id}`, { doc: { ...quiz.doc, title: 'other tab' }, revision: 0 });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, 'conflict');
});

test('invalid documents are rejected', async () => {
  const quiz = (await alice.call('POST', '/quizzes', {})).body.quiz;
  const dupIds = { ...quiz.doc, questions: [question('x'), question('x')] };
  assert.equal((await alice.call('PUT', `/quizzes/${quiz.id}`, { doc: dupIds, revision: 0 })).status, 400);
  const badType = { ...quiz.doc, questions: [{ ...question('y'), type: 'essay' }] };
  assert.equal((await alice.call('PUT', `/quizzes/${quiz.id}`, { doc: badType, revision: 0 })).status, 400);
  const ghostImage = { ...quiz.doc, questions: [question('z', `${'f'.repeat(32)}.png`)] };
  const r = await alice.call('PUT', `/quizzes/${quiz.id}`, { doc: ghostImage, revision: 0 });
  assert.equal(r.status, 400);
  assert.deepEqual(r.body.issues, ['media']);
});

test('library: everyone can read and duplicate, only owner/admin can edit or delete', async () => {
  const quiz = (await alice.call('POST', '/quizzes', { title: 'Shared' })).body.quiz;

  const lib = (await bob.call('GET', '/quizzes?scope=library')).body.quizzes;
  assert.ok(lib.some((q: { id: number }) => q.id === quiz.id));
  assert.equal((await bob.call('GET', '/quizzes')).body.quizzes.length, 0, "bob's own list is empty");

  const view = (await bob.call('GET', `/quizzes/${quiz.id}`)).body.quiz;
  assert.equal(view.canEdit, false);
  assert.equal((await bob.call('PUT', `/quizzes/${quiz.id}`, { doc: view.doc, revision: 0 })).status, 403);
  assert.equal((await bob.call('DELETE', `/quizzes/${quiz.id}`)).status, 403);

  const copy = await bob.call('POST', `/quizzes/${quiz.id}/duplicate`);
  assert.equal(copy.status, 201);
  assert.equal(copy.body.quiz.doc.title, 'Shared (copy)');
  assert.equal(copy.body.quiz.ownerId !== quiz.ownerId, true);

  // Admin can edit anyone's quiz.
  assert.equal((await admin.call('PUT', `/quizzes/${quiz.id}`, { doc: { ...view.doc, title: 'Fixed' }, revision: 0 })).status, 200);
});

test('search matches title, description and owner name', async () => {
  await alice.call('POST', '/quizzes', { title: 'Dinosaurs 101' });
  const hits = (await bob.call('GET', '/quizzes?scope=library&q=dino')).body.quizzes;
  assert.equal(hits.length, 1);
  const pct = (await bob.call('GET', '/quizzes?scope=library&q=%25')).body.quizzes;
  assert.equal(pct.length, 0, 'LIKE wildcards are escaped');
});

test('soft delete hides the quiz', async () => {
  const quiz = (await alice.call('POST', '/quizzes', { title: 'Temp' })).body.quiz;
  assert.equal((await alice.call('DELETE', `/quizzes/${quiz.id}`)).status, 200);
  assert.equal((await alice.call('GET', `/quizzes/${quiz.id}`)).status, 404);
  const row = db.prepare('SELECT deleted_at FROM quizzes WHERE id = ?').get(quiz.id) as { deleted_at: number };
  assert.ok(row.deleted_at, 'row kept for restore');
});

test('image upload: sniffed by magic bytes, served locked-down, usable in quizzes', async () => {
  const up = await alice.upload('/media', PNG, 'image/jpeg'); // lying Content-Type is ignored
  assert.equal(up.status, 201);
  assert.match(up.body.ref, /^[a-f0-9]{32}\.png$/);

  const res = await fetch(`${url}${BASE}/media/${up.body.ref}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('content-security-policy'), "default-src 'none'");
  assert.match(res.headers.get('cache-control') ?? '', /immutable/);

  const webp = await alice.upload('/media', WEBP, 'image/webp');
  assert.match(webp.body.ref, /\.webp$/);

  // Images on a question and an option.
  const quiz = (await alice.call('POST', '/quizzes', {})).body.quiz;
  const doc = { ...quiz.doc, questions: [question('img', up.body.ref)] };
  assert.equal((await alice.call('PUT', `/quizzes/${quiz.id}`, { doc, revision: 0 })).status, 200);
  const listed = (await alice.call('GET', '/quizzes')).body.quizzes.find((q: { id: number }) => q.id === quiz.id);
  assert.equal(listed.coverImage, up.body.ref, 'first question image is the cover');
});

test('image upload rejects non-images, SVG, anonymous and oversized uploads', async () => {
  assert.equal((await alice.upload('/media', SVG, 'image/svg+xml')).body.error, 'unsupported_media');
  assert.equal((await alice.upload('/media', Buffer.from('hello world, not an image'))).status, 415);
  assert.equal((await client(url).upload('/media', PNG, 'image/png')).status, 401);
  const huge = Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024)]);
  assert.equal((await alice.upload('/media', huge, 'image/png')).body.error, 'too_large');
  const missing = await fetch(`${url}${BASE}/media/${'0'.repeat(32)}.png`);
  assert.equal(missing.status, 404);
});

test('import accepts the export envelope and drops unknown image refs', async () => {
  const up = await alice.upload('/media', PNG, 'image/png');
  const exported = {
    format: 'daerosquiz',
    version: 1,
    quiz: {
      title: 'Imported',
      description: '',
      language: 'es',
      settings: { speedWeight: 0.3, streakBonus: true, readSeconds: 2, autoAdvance: false, shuffleOptions: true, lockLobbyOnStart: false, leaderboardEvery: 2 },
      questions: [question('k1', up.body.ref), question('k2', `${'e'.repeat(32)}.jpg`)],
    },
  };
  const r = await bob.call('POST', '/quizzes/import', exported);
  assert.equal(r.status, 201);
  const qs = r.body.quiz.doc.questions;
  assert.equal(qs[0].image, up.body.ref, 'existing image kept');
  assert.equal(qs[1].image, null, 'unknown image dropped');
  assert.equal(qs[1].options[1].image, null);
  assert.equal(r.body.quiz.doc.settings.speedWeight, 0.3);

  assert.equal((await bob.call('POST', '/quizzes/import', { format: 'kahoot', quiz: {} })).status, 400);
});
