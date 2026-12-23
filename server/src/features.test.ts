// Private quizzes and admins-only (preview) features.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { io as connect, type Socket } from 'socket.io-client';
import { FEATURES, addedRestricted, adminOnlyFeatures, featuresOf, restrictedIn } from '../../shared/features';
import type { ClientToServerEvents, ServerToClientEvents } from '../../shared/protocol';
import type { Question } from '../../shared/questionTypes';
import type { AppSettings } from '../../shared/schemas/settings';
import { hashPassword } from './auth/password';
import type { DB } from './db';
import { usersRepo } from './db/users';
import { BASE, client, startTestServer, type Client } from './testUtil';

type Sock = Socket<ServerToClientEvents, ClientToServerEvents>;

let url = '';
let db: DB;
let close: () => void = () => {};
let alice: Client; // host
let bob: Client; // another host
let admin: Client;
const sockets: Sock[] = [];

async function seedUser(email: string, role: 'admin' | 'host') {
  usersRepo(db).create({ email, displayName: email.split('@')[0], passwordHash: await hashPassword('password-123'), role, status: 'active' });
  const c = client(url);
  assert.equal((await c.call('POST', '/auth/login', { email, password: 'password-123' })).status, 200);
  return c;
}

const base = (id: string) => ({ id, prompt: `Question ${id}`, image: null, timeLimitSec: 20, points: 1000, speedBonus: true, explanation: '' });
const single = (id: string, extra: object = {}) => ({
  ...base(id),
  type: 'single' as const,
  options: [
    { id: 'a', text: 'A', image: null, correct: true },
    { id: 'b', text: 'B', image: null, correct: false },
  ],
  ...extra,
});
const number = (id: string) => ({
  ...base(id),
  type: 'number' as const,
  answer: 42,
  tolerance: 0,
  maxDistance: 10,
  decimals: 0,
  unit: '',
  slider: null,
});

async function makeQuiz(c: Client, title: string, questions: unknown[]) {
  const quiz = (await c.call('POST', '/quizzes', { title })).body.quiz;
  const r = await c.call('PUT', `/quizzes/${quiz.id}`, { doc: { ...quiz.doc, questions }, revision: 0 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return quiz.id as number;
}

async function save(c: Client, id: number, questions: unknown[]) {
  const { quiz } = (await admin.call('GET', `/quizzes/${id}`)).body;
  return c.call('PUT', `/quizzes/${id}`, { doc: { ...quiz.doc, questions }, revision: quiz.revision });
}

async function setAccess(featureAccess: AppSettings['featureAccess']) {
  const { settings } = (await admin.call('GET', '/admin/settings')).body;
  const r = await admin.call('PUT', '/admin/settings', { ...settings, featureAccess });
  assert.equal(r.status, 200, JSON.stringify(r.body));
}

async function hostOpen(c: Client, quizId: number) {
  const s: Sock = connect(url, { path: `${BASE}/socket.io`, transports: ['websocket'], extraHeaders: { Cookie: c.cookie! }, forceNew: true });
  sockets.push(s);
  return s.timeout(2000).emitWithAck('host:open', { quizId });
}

before(async () => {
  ({ url, db, close } = await startTestServer());
  alice = await seedUser('alice@example.com', 'host');
  bob = await seedUser('bob@example.com', 'host');
  admin = await seedUser('root@example.com', 'admin');
});

after(() => {
  for (const s of sockets) s.disconnect();
  close();
});

test('feature rules (pure)', () => {
  assert.ok(FEATURES.some((f) => f.id === 'type.single') && FEATURES.some((f) => f.id === 'reveal') && FEATURES.some((f) => f.id === 'wager'));
  assert.deepEqual(adminOnlyFeatures({}), ['type.catch', 'type.clock', 'type.cashout', 'type.odd', 'type.echo', 'type.buzz', 'type.price', 'type.bomb', 'type.dart'], 'shipped features are for everyone, except previews');
  assert.deepEqual(adminOnlyFeatures({ 'type.pin': 'admins', wager: 'admins', 'type.gone': 'admins' }), ['type.pin', 'type.catch', 'type.clock', 'type.cashout', 'type.odd', 'type.echo', 'type.buzz', 'type.price', 'type.bomb', 'type.dart', 'wager'], 'unknown ids are ignored');

  const q = single('q1', { wager: true }) as Question;
  assert.deepEqual(featuresOf(q), ['type.single', 'wager']);
  assert.deepEqual(featuresOf({ ...q, points: 0 } as Question), ['type.single'], 'a wager on a warm-up question does not count');
  const reveal = { effect: 'blur', seconds: 10 };
  assert.deepEqual(featuresOf(single('q2', { reveal }) as Question), ['type.single'], 'a reveal without an image does not count');
  assert.deepEqual(featuresOf(single('q2', { reveal, image: 'x.webp' }) as Question), ['type.single', 'reveal']);

  const n1 = number('n1') as Question;
  assert.deepEqual(restrictedIn([q, n1], ['type.number']), ['type.number']);
  assert.deepEqual(addedRestricted([n1], [n1, q], ['type.number']), [], 'keeping an existing question is fine');
  assert.deepEqual(addedRestricted([n1], [n1, number('n2') as Question], ['type.number']), ['type.number'], 'a new one is not');
  assert.deepEqual(addedRestricted([q], [{ ...n1, id: 'q1' }], ['type.number']), ['type.number'], 'nor switching a question to it');
});

test('private quizzes: only the owner and admins see them', async () => {
  const id = await makeQuiz(alice, 'Secret test', [single('q1')]);
  const r = await alice.call('PUT', `/quizzes/${id}/visibility`, { visibility: 'private' });
  assert.equal(r.status, 200);
  assert.equal(r.body.quiz.visibility, 'private');
  assert.equal((await alice.call('PUT', `/quizzes/${id}/visibility`, { visibility: 'hidden' })).status, 400);
  assert.equal((await bob.call('PUT', `/quizzes/${id}/visibility`, { visibility: 'public' })).status, 404);

  const lib = async (c: Client) => (await c.call('GET', '/quizzes?scope=library')).body.quizzes as { id: number; visibility: string }[];
  assert.equal((await lib(alice)).find((q) => q.id === id)?.visibility, 'private', 'the owner still sees it, marked');
  assert.ok(!(await lib(bob)).some((q) => q.id === id), 'other hosts do not');
  assert.ok((await lib(admin)).some((q) => q.id === id), 'admins do');

  assert.equal((await bob.call('GET', `/quizzes/${id}`)).status, 404);
  assert.equal((await bob.call('POST', `/quizzes/${id}/duplicate`)).status, 404);
  const opened = await hostOpen(bob, id);
  assert.ok(!opened.ok && opened.error === 'quiz_not_found');
  assert.equal((await admin.call('GET', `/quizzes/${id}`)).status, 200);

  // Saving the document doesn't touch visibility; a copy stays private.
  assert.equal((await save(alice, id, [single('q1'), single('q2')])).status, 200);
  const copy = (await alice.call('POST', `/quizzes/${id}/duplicate`)).body.quiz;
  assert.equal(copy.visibility, 'private');
  assert.equal((await alice.call('GET', `/quizzes/${id}`)).body.quiz.visibility, 'private');

  // An admin changing someone else's quiz is audited; the owner isn't.
  assert.equal((await admin.call('PUT', `/quizzes/${id}/visibility`, { visibility: 'public' })).status, 200);
  const audit = (await admin.call('GET', '/admin/audit?group=quiz')).body.entries as { action: string; targetId: number; detail: Record<string, unknown> }[];
  const entries = audit.filter((e) => e.action === 'quiz.visibility' && e.targetId === id);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].detail.visibility, 'public');
  assert.ok((await lib(bob)).some((q) => q.id === id), 'public again: in the library');
});

test('admins-only features', async () => {
  // Alice built a quiz with Closest number before it was held back.
  const aliceQuiz = await makeQuiz(alice, 'Numbers', [number('n1')]);
  await setAccess({ 'type.number': 'admins' });

  assert.deepEqual((await alice.call('GET', '/quizzes/features')).body.adminOnly, ['type.number', 'type.catch', 'type.clock', 'type.cashout', 'type.odd', 'type.echo', 'type.buzz', 'type.price', 'type.bomb', 'type.dart']);
  const audit = (await admin.call('GET', '/admin/audit?group=settings')).body.entries as { action: string; detail: Record<string, unknown> }[];
  assert.deepEqual(audit[0].detail, { 'feature.type.number': { from: 'everyone', to: 'admins' } });

  // Hosts keep what they have but can't add more, run it, copy it or import it.
  assert.equal((await save(alice, aliceQuiz, [{ ...number('n1'), prompt: 'Edited' }])).status, 200, 'editing an existing question is fine');
  const added = await save(alice, aliceQuiz, [number('n1'), number('n2')]);
  assert.equal(added.status, 403);
  assert.equal(added.body.error, 'feature_restricted');
  assert.deepEqual(added.body.issues, ['type.number']);
  const opened = await hostOpen(alice, aliceQuiz);
  assert.ok(!opened.ok && opened.error === 'feature_restricted');
  assert.equal((await bob.call('POST', `/quizzes/${aliceQuiz}/duplicate`)).body.error, 'feature_restricted');
  const doc = (await alice.call('GET', `/quizzes/${aliceQuiz}`)).body.quiz.doc;
  assert.equal((await bob.call('POST', '/quizzes/import', { format: 'daerosquiz', version: 1, quiz: doc })).body.error, 'feature_restricted');

  // Admins try it in a private quiz; never in a public one.
  const adminQuiz = await makeQuiz(admin, 'Preview', [single('q1')]);
  const pub = await save(admin, adminQuiz, [single('q1'), number('n1')]);
  assert.equal(pub.status, 403);
  assert.equal(pub.body.error, 'preview_public');
  assert.equal((await admin.call('PUT', `/quizzes/${adminQuiz}/visibility`, { visibility: 'private' })).status, 200);
  assert.equal((await save(admin, adminQuiz, [single('q1'), number('n1')])).status, 200);
  const toPublic = await admin.call('PUT', `/quizzes/${adminQuiz}/visibility`, { visibility: 'public' });
  assert.equal(toPublic.status, 400);
  assert.equal(toPublic.body.error, 'preview_public');
  assert.deepEqual(toPublic.body.issues, ['type.number']);
  const adminOpen = await hostOpen(admin, adminQuiz);
  assert.ok(adminOpen.ok, 'admins can run it');

  // Options are features too.
  await setAccess({ 'type.number': 'admins', wager: 'admins' });
  const w = await makeQuiz(alice, 'Bets', [single('q1')]);
  assert.equal((await save(alice, w, [single('q1', { wager: true })])).body.error, 'feature_restricted');
  assert.equal((await save(alice, w, [single('q1', { wager: true, points: 0 })])).status, 200, 'a wager that does not apply is not a use');

  // Released: everyone can use it, and the preview quiz can go public.
  await setAccess({ 'type.number': 'everyone', wager: 'everyone' });
  assert.deepEqual((await alice.call('GET', '/quizzes/features')).body.adminOnly, ['type.catch', 'type.clock', 'type.cashout', 'type.odd', 'type.echo', 'type.buzz', 'type.price', 'type.bomb', 'type.dart'], 'only the previews are left');
  assert.equal((await save(alice, aliceQuiz, [number('n1'), number('n2')])).status, 200);
  assert.equal((await admin.call('PUT', `/quizzes/${adminQuiz}/visibility`, { visibility: 'public' })).status, 200);
  const hostRun = await hostOpen(alice, aliceQuiz);
  assert.ok(hostRun.ok);
});

test('feature access setting is validated', async () => {
  const { settings } = (await admin.call('GET', '/admin/settings')).body;
  assert.equal((await admin.call('PUT', '/admin/settings', { ...settings, featureAccess: { 'type.pin': 'nobody' } })).status, 400);
  assert.equal((await alice.call('PUT', '/admin/settings', { ...settings, featureAccess: {} })).status, 403);
});
