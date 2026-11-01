// Load test: N bot players join a game and answer every question in a burst,
// while a host socket drives it. Reports answer-ack latency (the target is
// p95 < 150 ms at 200 bots) and how long the slowest bot waits to see each
// question. Run against a local server (it creates and then deletes a quiz,
// but the played game stays in that host's results):
//
//   LOADTEST_EMAIL=host@example.com LOADTEST_PASSWORD=… npm run loadtest -- \
//     [--url http://localhost:3002] [--base /daerosquiz] [--bots 200] [--questions 5] [--spread 3000]
//
// All bots share one IP, like a venue behind one Wi-Fi router.
import { io as connect, type Socket } from 'socket.io-client';
import { CSRF_HEADER } from '../../../shared/api';
import { PROTOCOL_VERSION, type ClientToServerEvents, type HostGameState, type PublicGameState, type ServerToClientEvents } from '../../../shared/protocol';

type Sock = Socket<ServerToClientEvents, ClientToServerEvents>;

const arg = (name: string, def: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const URL_ = arg('url', 'http://localhost:3002').replace(/\/$/, '');
const BASE = arg('base', process.env.BASE_PATH ?? '');
const BOTS = Number(arg('bots', '200'));
const QUESTIONS = Number(arg('questions', '5'));
/** Bots answer at a random moment within this many ms of the question opening. */
const SPREAD_MS = Number(arg('spread', '3000'));

const api = `${URL_}${BASE}/api`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function stats(xs: number[]): string {
  if (!xs.length) return 'n=0';
  const s = [...xs].sort((a, b) => a - b);
  const p = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
  return `n=${s.length} p50=${p(0.5)}ms p95=${p(0.95)}ms p99=${p(0.99)}ms max=${s[s.length - 1]}ms`;
}

async function login(): Promise<string> {
  const email = process.env.LOADTEST_EMAIL;
  const password = process.env.LOADTEST_PASSWORD;
  if (!email || !password) throw new Error('set LOADTEST_EMAIL and LOADTEST_PASSWORD (an active host account)');
  const r = await fetch(`${api}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [CSRF_HEADER]: '1' },
    body: JSON.stringify({ email, password }),
  });
  const cookie = r.headers.get('set-cookie')?.split(';')[0];
  if (!r.ok || !cookie) throw new Error(`login failed: ${r.status}`);
  return cookie;
}

async function call(cookie: string, method: string, route: string, body?: unknown) {
  const r = await fetch(`${api}${route}`, {
    method,
    headers: { 'Content-Type': 'application/json', [CSRF_HEADER]: '1', Cookie: cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return (await r.json()) as any;
}

function quiz() {
  const opt = (id: string) => ({ id, text: `Option ${id}`, image: null, correct: id === 'b' });
  return {
    title: `Load test ${new Date().toISOString()}`,
    description: '',
    language: 'en',
    settings: { speedWeight: 0.5, streakBonus: true, readSeconds: 0, autoAdvance: false, shuffleOptions: true, lockLobbyOnStart: false, leaderboardEvery: 1 },
    questions: Array.from({ length: QUESTIONS }, (_, i) => ({
      id: `q${i}`,
      type: 'single',
      prompt: `Load test question ${i + 1}`,
      image: null,
      timeLimitSec: Math.ceil(SPREAD_MS / 1000) + 5,
      points: 1000,
      speedBonus: true,
      explanation: '',
      options: ['a', 'b', 'c', 'd'].map(opt),
    })),
  };
}

function socket(cookie?: string): Sock {
  // Default transports (long-polling, then upgrade to WebSocket), like a browser.
  return connect(URL_, { path: `${BASE}/socket.io`, forceNew: true, extraHeaders: cookie ? { Cookie: cookie } : undefined });
}

async function main(): Promise<void> {
  const cookie = await login();
  const imported = await call(cookie, 'POST', '/quizzes/import', { format: 'daerosquiz', version: 1, quiz: quiz() });
  if (!imported.ok) throw new Error(`import failed: ${JSON.stringify(imported)}`);
  const quizId: number = imported.quiz.id;

  const host = socket(cookie);
  let hs: HostGameState | null = null;
  host.on('host:state', (s) => (hs = s));
  await new Promise<void>((r) => host.once('connect', () => r()));
  const opened = await host.timeout(5000).emitWithAck('host:open', { quizId });
  if (!opened.ok) throw new Error(`host:open failed: ${opened.error}`);
  const pin = opened.pin;
  console.log(`game ${pin}: connecting ${BOTS} bots…`);

  const joinMs: number[] = [];
  const answerMs: number[] = [];
  const errors = new Map<string, number>();
  const fail = (e: string) => errors.set(e, (errors.get(e) ?? 0) + 1);
  /** questionIndex → when each bot saw it open (ms since the host pressed Next). */
  const seenOpen = new Map<number, number[]>();
  let nextAt = 0;

  const bots = await Promise.all(
    Array.from({ length: BOTS }, async (_, i) => {
      const s = socket();
      s.on('srv:ping', (cb) => cb());
      await new Promise<void>((r) => s.once('connect', () => r()));
      await s.timeout(5000).emitWithAck('hello', { protocol: PROTOCOL_VERSION });
      const t0 = Date.now();
      const r = await s.timeout(10_000).emitWithAck('player:join', { pin, name: `Bot ${i + 1}`, clientId: `loadtest-${pin}-${i}` });
      joinMs.push(Date.now() - t0);
      if (!r.ok) fail(`join:${r.error}`);
      let answered = -1;
      s.on('game:state', (st: PublicGameState) => {
        if (st.phase !== 'open' || answered === st.questionIndex || !st.question?.options) return;
        answered = st.questionIndex;
        const list = seenOpen.get(st.questionIndex) ?? [];
        list.push(Date.now() - nextAt);
        seenOpen.set(st.questionIndex, list);
        const options = st.question.options;
        setTimeout(async () => {
          const a0 = Date.now();
          try {
            const res = await s.timeout(10_000).emitWithAck('player:answer', { questionIndex: st.questionIndex, answer: options[Math.floor(Math.random() * options.length)].id });
            answerMs.push(Date.now() - a0);
            if (!res.ok) fail(`answer:${res.error}`);
          } catch {
            fail('answer:timeout');
          }
        }, Math.random() * SPREAD_MS);
      });
      return s;
    }),
  );
  console.log(`joined: ${stats(joinMs)}`);
  if (errors.size) {
    // Joins are rate-limited per IP: back-to-back runs need a minute in between.
    console.error('joins failed:', Object.fromEntries(errors));
    process.exit(1);
  }

  const waitHost = async (pred: (s: HostGameState) => boolean, ms: number) => {
    const until = Date.now() + ms;
    while (!(hs && pred(hs))) {
      if (Date.now() > until) throw new Error(`timed out in phase ${hs?.phase}`);
      await sleep(20);
    }
  };
  const next = async () => {
    nextAt = Date.now();
    const r = hs!.phase === 'lobby' ? await host.timeout(5000).emitWithAck('host:start') : await host.timeout(5000).emitWithAck('host:next', {});
    if (!r.ok) throw new Error(`next failed: ${r.error}`);
  };

  const started = Date.now();
  for (let q = 0; q < QUESTIONS; q++) {
    // lobby/leaderboard → open (no read time); the last answer closes it.
    await next();
    await waitHost((s) => s.phase === 'reveal' && s.questionIndex === q, SPREAD_MS + 15_000);
    console.log(`Q${q + 1}: ${hs!.reveal?.answered}/${BOTS} answered; slowest bot saw it open after ${Math.max(...(seenOpen.get(q) ?? [0]))}ms`);
    await next(); // → leaderboard (or podium after the last question)
    await waitHost((s) => s.phase === 'leaderboard' || s.phase === 'podium', 5000);
  }
  console.log(`played ${QUESTIONS} questions in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  console.log(`answer ack: ${stats(answerMs)}`);
  if (errors.size) console.log('errors:', Object.fromEntries(errors));
  const health = await (await fetch(`${URL_}${BASE}/health`)).json();
  console.log('health:', JSON.stringify(health));

  host.emit('host:end');
  for (const s of bots) s.close();
  host.close();
  await call(cookie, 'DELETE', `/quizzes/${quizId}`);
  const sorted = [...answerMs].sort((a, b) => a - b);
  const p95 = sorted[Math.floor(0.95 * sorted.length)] ?? Infinity;
  console.log(p95 < 150 && !errors.size ? 'PASS (p95 < 150 ms, no errors)' : 'FAIL');
  process.exit(p95 < 150 && !errors.size ? 0 : 1);
}

main().catch((e) => {
  console.error('load test failed:', e);
  process.exit(1);
});
