import type { Socket } from 'socket.io';
import { z } from 'zod';
import { cleanName, isClientId, isPin, type Ack, type ClientToServerEvents, type ServerToClientEvents } from '../../../shared/protocol';
import { adminOnlyFeatures, restrictedIn } from '../../../shared/features';
import { PAD_BUTTONS, playIssues } from '../../../shared/questionTypes';
import type { QuizDoc } from '../../../shared/schemas/quiz';
import type { DB } from '../db';
import { canSee, type QuizzesRepo } from '../db/quizzes';
import type { SettingsRepo } from '../db/settings';
import { audit, type User, type UsersRepo } from '../db/users';
import { RateLimiter } from '../auth/rateLimit';
import { SESSION_COOKIE, parseCookies, type SessionsRepo } from '../auth/sessions';
import { isSeat } from '../../../shared/controllers';
import { MAX_PLAYERS, buzzIn, findByClientId, finishGame, judge, join, joinSeat, nameSeat, next, removePlayer, renamePlayer, seatPlayer, setConnected, setPaused, skipQuestions, start, submitAnswer, submitBet, type LiveGame } from './engine';
import { hostsRoom, playersRoom, type GameManager, type IO, type SocketData } from './manager';
import { hostView, publicView, selfView } from './views';

type S = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

const lightSchema = z.object({ rgb: z.string().regex(/^[0-9a-f]{6}$/).nullable(), effect: z.enum(['solid', 'blink', 'pulse', 'flash']) });
const phoneShowSchema = z.object({
  seat: z.number(),
  lights: z.object({ big: lightSchema, small: z.array(lightSchema).length(PAD_BUTTONS) }).nullable().optional(),
  buzz: z.number().int().min(0).max(2000).optional(),
});

/** A test game's quiz: from a question on, as if there was nothing before. */
const testDoc = (doc: QuizDoc, from: number): QuizDoc => ({ ...doc, title: `🧪 ${doc.title}`.slice(0, 120).trimEnd(), questions: doc.questions.slice(from) });

/** Real client IP: Caddy (on loopback) puts it in X-Forwarded-For. */
function clientIp(socket: S): string {
  const addr = socket.handshake.address;
  const xff = socket.handshake.headers['x-forwarded-for'];
  const loopback = addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
  return loopback && typeof xff === 'string' ? xff.split(',')[0].trim() : addr;
}

export function registerLiveSockets(
  io: IO,
  manager: GameManager,
  deps: { db: DB; users: UsersRepo; sessions: SessionsRepo; quizzes: QuizzesRepo; settings: SettingsRepo },
): { sweep: () => void } {
  const { db, users, sessions, quizzes, settings } = deps;
  // A whole venue often shares one public IP (Wi-Fi NAT), so joins are capped
  // loosely (games have MAX_PLAYERS anyway) and wrong PINs — guessing — tightly.
  const joinsByIp = new RateLimiter(MAX_PLAYERS + 50, 60_000);
  const wrongPinsByIp = new RateLimiter(20, 60_000);

  // Hosts are identified by the same session cookie as the REST API. The
  // client reconnects its socket after logging in/out so this stays current.
  io.use((socket, nextMw) => {
    const token = parseCookies(socket.handshake.headers.cookie)[SESSION_COOKIE];
    const s = token ? sessions.lookup(token) : undefined;
    if (s) socket.data.userId = s.userId;
    nextMw();
  });

  const hostUser = (socket: S): User | undefined => {
    const u = socket.data.userId ? users.findById(socket.data.userId) : undefined;
    return u && u.status === 'active' && !u.mustChangePassword ? u : undefined;
  };
  const canHost = (u: User, g: LiveGame) => g.hostId === u.id || u.role === 'admin';
  /** An admin acting on another host's game leaves an audit trail. */
  const auditIfAdmin = (socket: S, g: LiveGame, action: string, detail?: Record<string, unknown>) => {
    const u = hostUser(socket);
    if (u && u.id !== g.hostId) audit(db, u.id, action, { type: 'quiz', id: g.quizId }, { pin: g.pin, title: g.title, hostId: g.hostId, ...detail });
  };

  function attachHost(socket: S, g: LiveGame): void {
    if (socket.data.hostPin && socket.data.hostPin !== g.pin) socket.leave(hostsRoom(socket.data.hostPin));
    socket.data.hostPin = g.pin;
    socket.join(hostsRoom(g.pin));
    socket.emit('host:state', hostView(g, Date.now()));
  }

  function bindPlayer(socket: S, g: LiveGame, playerId: string): void {
    const p = g.players.get(playerId)!;
    p.socketId = socket.id;
    socket.data.pin = g.pin;
    socket.data.playerId = playerId;
    socket.join(playersRoom(g.pin));
    socket.emit('game:state', publicView(g, Date.now()));
    socket.emit('game:you', selfView(g, p));
  }

  io.on('connection', (socket: S) => {
    /** Run `fn` with this socket's hosted game, if the user may control it. */
    const withHostGame = (fn: (g: LiveGame) => void, cb?: (r: Ack) => void) => {
      const u = hostUser(socket);
      const g = socket.data.hostPin ? manager.get(socket.data.hostPin) : undefined;
      if (!u) return cb?.({ ok: false, error: 'unauthorized' });
      if (!g) return cb?.({ ok: false, error: 'game_not_found' });
      if (!canHost(u, g)) return cb?.({ ok: false, error: 'forbidden' });
      fn(g);
    };
    const playerGame = () => {
      const g = socket.data.pin ? manager.get(socket.data.pin) : undefined;
      return g && socket.data.playerId && g.players.has(socket.data.playerId) ? g : undefined;
    };

    // ---------------------------------------------------------------- hosts

    socket.on('host:open', ({ quizId, from }, cb) => {
      if (typeof cb !== 'function') return;
      const u = hostUser(socket);
      if (!u) return cb({ ok: false, error: 'unauthorized' });
      const quiz = typeof quizId === 'number' ? quizzes.get(quizId) : undefined;
      if (!quiz || !canSee(quiz, u)) return cb({ ok: false, error: 'quiz_not_found' });
      if (from !== undefined && !(Number.isInteger(from) && from >= 0 && from < quiz.doc.questions.length)) return cb({ ok: false, error: 'bad_request' });
      const doc = from === undefined ? quiz.doc : testDoc(quiz.doc, from);
      const issues = doc.questions.map((q, i) => ({ question: i + (from ?? 0), issues: playIssues(q) })).filter((x) => x.issues.length);
      if (quiz.doc.questions.length === 0 || issues.length) return cb({ ok: false, error: 'quiz_not_ready', issues });
      const limits = settings.get();
      // Admins-only features are for admins to try out; hosts can't run them yet.
      if (u.role !== 'admin' && restrictedIn(quiz.doc.questions, adminOnlyFeatures(limits.featureAccess)).length) {
        return cb({ ok: false, error: 'feature_restricted' });
      }
      if (u.role !== 'admin' && manager.countForHost(u.id) >= limits.maxGamesPerHost) return cb({ ok: false, error: 'too_many_games' });
      const g = manager.create(quiz.id, u.id, doc, limits.maxPlayersPerGame, from !== undefined);
      attachHost(socket, g);
      cb({ ok: true, pin: g.pin });
    });

    socket.on('host:attach', ({ pin }, cb) => {
      if (typeof cb !== 'function') return;
      const u = hostUser(socket);
      if (!u) return cb({ ok: false, error: 'unauthorized' });
      const g = typeof pin === 'string' ? manager.get(pin) : undefined;
      if (!g) return cb({ ok: false, error: 'game_not_found' });
      if (!canHost(u, g)) return cb({ ok: false, error: 'forbidden' });
      attachHost(socket, g);
      cb({ ok: true });
    });

    socket.on('host:start', (cb) => withHostGame((g) => cb?.(manager.mutate(g, (now) => start(g, now))), cb));
    socket.on('host:next', (req, cb) =>
      withHostGame((g) => {
        if (req?.phase !== undefined && (req.phase !== g.phase || req.questionIndex !== g.questionIndex)) return cb?.({ ok: false, error: 'wrong_phase' });
        // The dart's steps are all one phase: a late tap mustn't skip one.
        if (g.dart && req?.phase === 'open' && req.step !== g.dart.step) return cb?.({ ok: false, error: 'wrong_phase' });
        cb?.(manager.mutate(g, (now) => next(g, now)));
      }, cb),
    );
    socket.on('host:pause', (req) => withHostGame((g) => manager.mutate(g, (now) => setPaused(g, !!req?.paused, now))));
    socket.on('host:lock', (req) =>
      withHostGame((g) =>
        manager.mutate(g, () => {
          g.locked = !!req?.locked;
        }),
      ),
    );

    socket.on('host:kick', (req) =>
      withHostGame((g) => {
        const p = typeof req?.playerId === 'string' ? g.players.get(req.playerId) : undefined;
        if (!p) return;
        const ps = p.socketId ? io.sockets.sockets.get(p.socketId) : undefined;
        if (ps) {
          ps.emit('game:kicked');
          ps.leave(playersRoom(g.pin));
          ps.data.pin = ps.data.playerId = undefined;
        }
        auditIfAdmin(socket, g, 'game.kick', { player: p.name });
        // A seat isn't banned: its controller can join again with the big button.
        manager.mutate(g, (now) => removePlayer(g, p.id, now, p.seat === null));
      }),
    );
    socket.on('host:rename', (req, cb) =>
      withHostGame((g) => {
        const p = typeof req?.playerId === 'string' ? g.players.get(req.playerId) : undefined;
        if (!p) return cb?.({ ok: false, error: 'not_in_game' });
        if (typeof req.name !== 'string') return cb?.({ ok: false, error: 'bad_request' });
        const old = p.name;
        const r = manager.mutate(g, (now) => renamePlayer(g, p.id, req.name, now));
        if (r.ok && p.name !== old) {
          manager.sendSelf(g, p); // their own screen shows the new name
          auditIfAdmin(socket, g, 'game.rename', { player: old, to: p.name });
        }
        cb?.(r);
      }, cb),
    );

    socket.on('host:reactions', (req) =>
      withHostGame((g) =>
        manager.mutate(g, () => {
          g.reactionsOn = !!req?.on;
        }),
      ),
    );

    // ------------------------------------------------- controller seats

    socket.on('host:seat', (req, cb) =>
      withHostGame((g) => {
        if (!isSeat(req?.seat) || typeof req.name !== 'string' || typeof req.online !== 'boolean') return cb?.({ ok: false, error: 'bad_request' });
        const { seat, online } = req;
        manager.setSeatOwner(g, socket.id);
        if (!online) {
          const p = seatPlayer(g, seat);
          if (p) manager.mutate(g, (now) => setConnected(g, p.id, false, now));
          return cb?.(p ? { ok: true } : { ok: false, error: 'not_in_game' });
        }
        const r = manager.mutate(g, (now) => joinSeat(g, { seat, name: cleanName(req.name) || `#${seat}`, now }));
        cb?.(r.ok ? { ok: true } : r);
      }, cb),
    );
    socket.on('host:seatName', (req, cb) =>
      withHostGame((g) => {
        if (!isSeat(req?.seat) || typeof req.name !== 'string' || typeof req.own !== 'boolean') return cb?.({ ok: false, error: 'bad_request' });
        const p = seatPlayer(g, req.seat);
        const old = p?.name;
        const r = manager.mutate(g, (now) => nameSeat(g, req.seat, req.name, req.own, now));
        if (p && p.name !== old) auditIfAdmin(socket, g, 'game.rename', { player: old, to: p.name });
        cb?.(r);
      }, cb),
    );
    socket.on('host:seatAnswer', (req, cb) =>
      withHostGame((g) => {
        const p = isSeat(req?.seat) ? seatPlayer(g, req.seat) : undefined;
        if (!p) return cb?.({ ok: false, error: 'not_in_game' });
        if (typeof req.questionIndex !== 'number') return cb?.({ ok: false, error: 'bad_request' });
        cb?.(manager.mutate(g, (now) => submitAnswer(g, p.id, req.questionIndex, req.answer, now)));
      }, cb),
    );
    socket.on('host:seatBet', (req, cb) =>
      withHostGame((g) => {
        const p = isSeat(req?.seat) ? seatPlayer(g, req.seat) : undefined;
        if (!p) return cb?.({ ok: false, error: 'not_in_game' });
        if (typeof req.questionIndex !== 'number') return cb?.({ ok: false, error: 'bad_request' });
        cb?.(manager.mutate(g, (now) => submitBet(g, p.id, req.questionIndex, req.share, now)));
      }, cb),
    );
    socket.on('host:seatBuzz', (req, cb) =>
      withHostGame((g) => {
        const p = isSeat(req?.seat) ? seatPlayer(g, req.seat) : undefined;
        if (!p) return cb?.({ ok: false, error: 'not_in_game' });
        if (typeof req.questionIndex !== 'number') return cb?.({ ok: false, error: 'bad_request' });
        cb?.(manager.mutate(g, (now) => buzzIn(g, p.id, req.questionIndex, now)));
      }, cb),
    );
    socket.on('host:phone', (req, cb) =>
      withHostGame((g) => {
        if (!isSeat(req?.seat) || typeof req.on !== 'boolean') return cb?.({ ok: false, error: 'bad_request' });
        manager.setPhone(g, req.seat, req.on);
        cb?.({ ok: true });
      }, cb),
    );
    socket.on('host:phoneShow', (req) =>
      withHostGame((g) => {
        const show = phoneShowSchema.safeParse(req);
        if (!show.success || !isSeat(show.data.seat)) return;
        // Whoever draws the seats answers for them.
        manager.setSeatOwner(g, socket.id);
        const { seat, ...rest } = show.data;
        manager.showPhone(g, seat, rest);
      }),
    );
    socket.on('host:judge', (req, cb) =>
      withHostGame((g) => {
        if (typeof req?.questionIndex !== 'number' || typeof req.right !== 'boolean') return cb?.({ ok: false, error: 'bad_request' });
        // A turn ending is urgent: every player's own view goes out with it.
        cb?.(manager.mutate(g, (now) => judge(g, req.questionIndex, req.right, now)));
      }, cb),
    );
    socket.on('host:finishGame', (req, cb) =>
      withHostGame((g) => {
        if (typeof req?.questionIndex !== 'number') return cb?.({ ok: false, error: 'bad_request' });
        cb?.(manager.mutate(g, (now) => finishGame(g, req.questionIndex, now)));
      }, cb),
    );
    socket.on('host:skip', (req, cb) =>
      withHostGame((g) => {
        if (!Array.isArray(req?.questions)) return cb?.({ ok: false, error: 'bad_request' });
        cb?.(manager.mutate(g, (now) => skipQuestions(g, req.questions, now)));
      }, cb),
    );

    socket.on('host:end', () =>
      withHostGame((g) => {
        auditIfAdmin(socket, g, 'game.end');
        manager.endGame(g);
      }),
    );

    // ------------------------------- phones standing in for controllers

    socket.on('pad:join', (req, cb) => {
      if (typeof cb !== 'function') return;
      const { pin, seat, key } = req ?? {};
      if (typeof pin !== 'string' || !isPin(pin) || !isSeat(seat) || typeof key !== 'string') return cb({ ok: false, error: 'bad_request' });
      const ip = clientIp(socket);
      if (wrongPinsByIp.isLimited(ip)) return cb({ ok: false, error: 'rate_limited' });
      const g = manager.get(pin);
      if (!g) {
        wrongPinsByIp.take(ip);
        return cb({ ok: false, error: 'game_not_found' });
      }
      if (!manager.joinPhone(g, seat, key, socket.id)) return cb({ ok: false, error: 'forbidden' });
      socket.data.pad = { pin, seat };
      cb({ ok: true });
    });
    socket.on('pad:press', (req) => {
      const g = socket.data.pad && manager.get(socket.data.pad.pin);
      const b = req?.button;
      if (g && Number.isInteger(b) && b >= 0 && b <= PAD_BUTTONS) manager.pressPhone(g, socket.id, b);
    });

    // -------------------------------------------------------------- players

    socket.on('player:join', (req, cb) => {
      if (typeof cb !== 'function') return;
      const { pin, name, clientId } = req ?? {};
      if (typeof pin !== 'string' || !isPin(pin) || typeof name !== 'string' || typeof clientId !== 'string' || !isClientId(clientId)) {
        return cb({ ok: false, error: 'bad_request' });
      }
      const ip = clientIp(socket);
      if (wrongPinsByIp.isLimited(ip) || !joinsByIp.take(ip)) return cb({ ok: false, error: 'rate_limited' });
      const g = manager.get(pin);
      if (!g) {
        wrongPinsByIp.take(ip);
        return cb({ ok: false, error: 'game_not_found' });
      }
      const r = manager.mutate(g, (now) => join(g, { clientId, name, now }));
      if (!r.ok) return cb(r);
      bindPlayer(socket, g, r.player.id);
      cb({ ok: true, playerId: r.player.id });
    });

    socket.on('player:rejoin', (req, cb) => {
      if (typeof cb !== 'function') return;
      const { pin, clientId } = req ?? {};
      if (typeof pin !== 'string' || typeof clientId !== 'string') return cb({ ok: false, error: 'bad_request' });
      const g = manager.get(pin);
      if (!g) return cb({ ok: false, error: 'game_not_found' });
      if (g.banned.has(clientId)) return cb({ ok: false, error: 'kicked' });
      const p = findByClientId(g, clientId);
      // A seat is answered for by the presenter page; a phone can't take it over.
      if (!p || p.seat !== null) return cb({ ok: false, error: 'not_in_game' });
      manager.mutate(g, (now) => {
        setConnected(g, p.id, true, now);
        g.lastActivity = now;
      });
      bindPlayer(socket, g, p.id);
      cb({ ok: true, playerId: p.id });
    });

    socket.on('player:answer', (req, cb) => {
      if (typeof cb !== 'function') return;
      const g = playerGame();
      if (!g) return cb({ ok: false, error: 'not_in_game' });
      if (typeof req?.questionIndex !== 'number') return cb({ ok: false, error: 'bad_request' });
      const playerId = socket.data.playerId!;
      const r = manager.mutate(g, (now) => submitAnswer(g, playerId, req.questionIndex, req.answer, now));
      cb(r);
      const p = g.players.get(playerId);
      if (r.ok && p) manager.sendSelf(g, p);
    });

    socket.on('player:bet', (req, cb) => {
      if (typeof cb !== 'function') return;
      const g = playerGame();
      if (!g) return cb({ ok: false, error: 'not_in_game' });
      if (typeof req?.questionIndex !== 'number') return cb({ ok: false, error: 'bad_request' });
      const playerId = socket.data.playerId!;
      const r = manager.mutate(g, (now) => submitBet(g, playerId, req.questionIndex, req.share, now));
      cb(r);
      const p = g.players.get(playerId);
      if (r.ok && p) manager.sendSelf(g, p);
    });

    socket.on('player:buzz', (req, cb) => {
      if (typeof cb !== 'function') return;
      const g = playerGame();
      if (!g) return cb({ ok: false, error: 'not_in_game' });
      if (typeof req?.questionIndex !== 'number') return cb({ ok: false, error: 'bad_request' });
      cb(manager.mutate(g, (now) => buzzIn(g, socket.data.playerId!, req.questionIndex, now)));
    });

    socket.on('player:react', (req) => {
      const g = playerGame();
      if (g) manager.react(g, socket.data.playerId!, req?.r);
    });

    socket.on('player:leave', () => {
      const g = playerGame();
      if (g) manager.mutate(g, (now) => removePlayer(g, socket.data.playerId!, now, false));
      if (socket.data.pin) socket.leave(playersRoom(socket.data.pin));
      socket.data.pin = socket.data.playerId = undefined;
    });

    socket.on('disconnect', () => {
      const padGame = socket.data.pad && manager.get(socket.data.pad.pin);
      if (padGame) manager.leavePhone(padGame, socket.id);
      const hosted = socket.data.hostPin ? manager.get(socket.data.hostPin) : undefined;
      if (hosted && manager.isSeatOwner(hosted, socket.id)) manager.dropSeatOwner(hosted);
      const g = playerGame();
      const p = g?.players.get(socket.data.playerId!);
      // Only if this socket is still the player's current one (not an older tab).
      if (g && p && p.socketId === socket.id) manager.mutate(g, (now) => setConnected(g, p.id, false, now));
    });
  });

  return {
    sweep: () => {
      joinsByIp.sweep();
      wrongPinsByIp.sweep();
    },
  };
}
