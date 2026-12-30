import { randomBytes, randomInt } from 'crypto';
import type { SeatLights } from '../../../shared/controllers';
import type { Server } from 'socket.io';
import { REACTIONS, REACTION_COOLDOWN_MS, type ClientToServerEvents, type ReactionBatch, type ServerToClientEvents } from '../../../shared/protocol';
import type { QuizDoc } from '../../../shared/schemas/quiz';
import type { DB } from '../db';
import { awardsRepo } from '../db/awards';
import { saveResults } from '../db/results';
import { checkpointsRepo, fromSnapshot } from './checkpoint';
import { createGame, end, isOver, onDeadline, rankings, reactionsAllowed, restoreAfterRestart, setConnected, type LiveGame, type LivePlayer } from './engine';
import { hostView, publicView, selfView } from './views';

export interface SocketData {
  userId?: number;
  /** Set on player sockets. */
  pin?: string;
  playerId?: string;
  /** Set on host sockets (control screen). */
  hostPin?: string;
  /** Set on the socket of a phone standing in for a controller. */
  pad?: { pin: string; seat: number };
}

export type IO = Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

export const playersRoom = (pin: string) => `g:${pin}:p`;
export const hostsRoom = (pin: string) => `g:${pin}:h`;

/** Non-urgent updates (joins, answer counts) are coalesced into one broadcast per window. */
const FLUSH_MS = 250;
const PING_EVERY_MS = 5000;
const RTT_SAMPLES = 5;
/** Consider a game "live" (blocks deploys) if anything happened recently. */
const LIVE_IDLE_MS = 15 * 60_000;
const ENDED_TTL_MS = 15 * 60_000;
const ABANDONED_MS = 2 * 60 * 60_000;
/** Changes that don't move the game on (joins, answers) are checkpointed at most this often. */
const CHECKPOINT_MS = 2000;
/** Reactions are never relayed one by one: counts go out in one batch per window. */
const REACTION_BATCH_MS = 500;

/** What, if changed by a mutation, means everyone must hear about it right away. */
// A turn changing hands (Buzz in) is sent at once too: every screen waits on it.
const stamp = (g: LiveGame) => `${g.phase}|${g.questionIndex}|${g.awardIndex}|${g.paused}|${g.buzz?.playerId ?? ''}|${g.buzz?.at ?? ''}|${g.dart?.step ?? ''}|${g.dart?.top ?? ''}`;

/**
 * Owns the in-memory games: PINs, timers, broadcasting and persistence. All
 * rule changes go through `mutate`, which decides how urgently to broadcast
 * and checkpoint.
 */
export class GameManager {
  private games = new Map<string, LiveGame>();
  private timers = new Map<string, { deadline: number; handle: NodeJS.Timeout }>();
  private pending = new Map<string, NodeJS.Timeout>();
  private saves = new Map<string, NodeJS.Timeout>();
  private reactions = new Map<string, { counts: ReactionBatch; timer: NodeJS.Timeout }>();
  private lastReaction = new Map<string, number>();
  /** Per game: the host socket answering for the controller seats (the presenter page with the master plugged in). */
  private seatOwners = new Map<string, string>();
  /** Per game: what each seat's phone was last told to light, for when it comes (back) on. */
  private phoneLights = new Map<string, Map<number, SeatLights>>();
  private intervals: NodeJS.Timeout[] = [];
  private checkpoints: ReturnType<typeof checkpointsRepo>;

  constructor(
    private io: IO,
    private db: DB,
    private now: () => number = Date.now,
  ) {
    this.checkpoints = checkpointsRepo(db);
    this.intervals.push(setInterval(() => this.pingAll(), PING_EVERY_MS).unref());
    this.intervals.push(setInterval(() => this.sweep(), 60_000).unref());
  }

  /**
   * Bring back the games checkpointed before a restart (call once, before
   * listening). Players and hosts reattach as their sockets reconnect.
   */
  restore(): number {
    const now = this.now();
    let n = 0;
    for (const row of this.checkpoints.all()) {
      const g = fromSnapshot(row.snapshot_json);
      if (!g || this.games.has(g.pin) || now - g.lastActivity > ABANDONED_MS) {
        if (!g) console.error(`dropping unreadable checkpoint for game ${row.pin}`);
        this.deleteCheckpoint(row.pin);
        continue;
      }
      restoreAfterRestart(g, row.updated_at);
      this.games.set(g.pin, g);
      this.reconcileTimer(g);
      n++;
    }
    return n;
  }

  /** This host socket now answers for the game's seats (its ping times count as theirs). */
  setSeatOwner(g: LiveGame, socketId: string): void {
    if (this.seatOwners.get(g.pin) !== socketId) this.phoneLights.delete(g.pin);
    this.seatOwners.set(g.pin, socketId);
  }

  isSeatOwner(g: LiveGame, socketId: string): boolean {
    return this.seatOwners.get(g.pin) === socketId;
  }

  /** The seats' screen went away: every seat is offline until it comes back. */
  dropSeatOwner(g: LiveGame): void {
    this.seatOwners.delete(g.pin);
    this.phoneLights.delete(g.pin);
    for (const p of g.phones) if (p.socketId) this.io.to(p.socketId).emit('pad:show', { lights: null });
    this.mutate(g, (now) => {
      for (const p of g.players.values()) if (p.seat !== null && p.connected) setConnected(g, p.id, false, now);
    });
  }

  // ---- phones standing in for controllers: buttons for the presenter page
  // (presses go to the seats' owner, lights come back), never players.

  /** Let a phone stand in for a seat (with a new key: an earlier phone stops), or stop it. */
  setPhone(g: LiveGame, seat: number, on: boolean): void {
    this.mutate(g, () => {
      const old = g.phones.find((p) => p.seat === seat);
      if (old?.socketId) this.dropPhone(old.socketId);
      g.phones = g.phones.filter((p) => p !== old);
      if (on) g.phones.push({ seat, key: randomBytes(12).toString('base64url'), socketId: null });
    });
  }

  /** A phone shows its key: it's the seat's buttons from now on. False if the key isn't (or no longer) right. */
  joinPhone(g: LiveGame, seat: number, key: string, socketId: string): boolean {
    const phone = g.phones.find((p) => p.seat === seat && p.key === key);
    if (!phone) return false;
    if (phone.socketId && phone.socketId !== socketId) this.dropPhone(phone.socketId);
    this.mutate(g, () => (phone.socketId = socketId));
    this.io.to(socketId).emit('pad:show', { lights: this.phoneLights.get(g.pin)?.get(seat) ?? null });
    return true;
  }

  /** The phone's page closed or lost its connection: it can come back with its key. */
  leavePhone(g: LiveGame, socketId: string): void {
    const phone = g.phones.find((p) => p.socketId === socketId);
    if (phone) this.mutate(g, () => (phone.socketId = null));
  }

  pressPhone(g: LiveGame, socketId: string, button: number): void {
    const phone = g.phones.find((p) => p.socketId === socketId);
    const owner = this.seatOwners.get(g.pin);
    if (phone && owner) this.io.to(owner).emit('host:padPress', { seat: phone.seat, button });
  }

  /** From the seats' owner to a seat's phone. */
  showPhone(g: LiveGame, seat: number, show: { lights?: SeatLights | null; buzz?: number }): void {
    if (show.lights !== undefined) {
      const seats = this.phoneLights.get(g.pin) ?? new Map<number, SeatLights>();
      this.phoneLights.set(g.pin, seats);
      if (show.lights) seats.set(seat, show.lights);
      else seats.delete(seat);
    }
    const id = g.phones.find((p) => p.seat === seat)?.socketId;
    if (id) this.io.to(id).emit('pad:show', show);
  }

  private dropPhone(socketId: string): void {
    const s = this.io.sockets.sockets.get(socketId);
    if (!s) return;
    s.data.pad = undefined;
    s.emit('pad:gone');
  }

  get(pin: string): LiveGame | undefined {
    return this.games.get(pin);
  }

  /** Every game in memory, newest first (admin "Live games"). */
  list(): LiveGame[] {
    return [...this.games.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  /** Games that are running or recently active (deploys wait for these). */
  countLive(): number {
    const now = this.now();
    let n = 0;
    for (const g of this.games.values()) if (!isOver(g) && now - g.lastActivity < LIVE_IDLE_MS) n++;
    return n;
  }

  countForHost(userId: number): number {
    let n = 0;
    for (const g of this.games.values()) if (g.hostId === userId && !isOver(g)) n++;
    return n;
  }

  create(quizId: number, hostId: number, doc: QuizDoc, maxPlayers?: number, test = false): LiveGame {
    let pin: string;
    do pin = String(randomInt(100000, 1000000));
    while (this.games.has(pin));
    // Awards as an admin set them up right now; later edits don't touch this game.
    const g = createGame({ pin, quizId, hostId, doc, now: this.now(), maxPlayers, awards: awardsRepo(this.db).styles() });
    // A test's results are never saved.
    g.persisted = test;
    this.games.set(pin, g);
    return g;
  }

  /** Apply a rule change, then broadcast (immediately if the phase changed) and re-arm the timer. */
  mutate<T>(g: LiveGame, fn: (now: number) => T): T {
    const before = stamp(g);
    const result = fn(this.now());
    this.afterChange(g, stamp(g) !== before);
    return result;
  }

  private afterChange(g: LiveGame, urgent: boolean): void {
    if (isOver(g) && g.startedAt !== null && !g.persisted) {
      g.persisted = true;
      try {
        saveResults(this.db, g);
      } catch (e) {
        console.error(`saving results for ${g.pin} failed:`, e);
      }
    }
    this.reconcileTimer(g);
    if (urgent) {
      this.checkpoint(g);
      this.flush(g, true);
    } else {
      if (!this.pending.has(g.pin)) this.pending.set(g.pin, setTimeout(() => this.flush(g, false), FLUSH_MS));
      if (!this.saves.has(g.pin)) this.saves.set(g.pin, setTimeout(() => this.checkpoint(g), CHECKPOINT_MS));
    }
  }

  /** Write the game's snapshot now (one small upsert). */
  private checkpoint(g: LiveGame): void {
    clearTimeout(this.saves.get(g.pin));
    this.saves.delete(g.pin);
    if (this.games.get(g.pin) !== g) return;
    try {
      this.checkpoints.save(g, this.now());
    } catch (e) {
      console.error(`checkpoint of ${g.pin} failed:`, e);
    }
  }

  private deleteCheckpoint(pin: string): void {
    try {
      this.checkpoints.delete(pin);
    } catch (e) {
      console.error(`deleting checkpoint of ${pin} failed:`, e);
    }
  }

  /** Broadcast public + host state; with `selves`, also every player's private view. */
  flush(g: LiveGame, selves: boolean): void {
    clearTimeout(this.pending.get(g.pin));
    this.pending.delete(g.pin);
    if (!this.games.has(g.pin)) return;
    const now = this.now();
    const ranked = rankings(g);
    this.io.to(playersRoom(g.pin)).emit('game:state', publicView(g, now, ranked));
    this.io.to(hostsRoom(g.pin)).emit('host:state', hostView(g, now));
    if (selves) for (const p of g.players.values()) this.sendSelf(g, p, ranked);
  }

  sendSelf(g: LiveGame, p: LivePlayer, ranked = rankings(g)): void {
    if (p.socketId) this.io.to(p.socketId).emit('game:you', selfView(g, p, ranked));
  }

  private reconcileTimer(g: LiveGame): void {
    const existing = this.timers.get(g.pin);
    if (existing && existing.deadline === g.deadline) return;
    if (existing) clearTimeout(existing.handle);
    this.timers.delete(g.pin);
    if (g.deadline === null || !this.games.has(g.pin)) return;
    const deadline = g.deadline;
    const handle = setTimeout(() => {
      this.timers.delete(g.pin);
      if (this.games.get(g.pin) === g) this.mutate(g, (now) => onDeadline(g, now));
    }, Math.max(0, deadline - this.now()));
    this.timers.set(g.pin, { deadline, handle });
  }

  /** Count a player's reaction into the game's next batch. False if not allowed or too soon. */
  react(g: LiveGame, playerId: string, r: unknown): boolean {
    if (!reactionsAllowed(g) || typeof r !== 'number' || !Number.isInteger(r) || r < 0 || r >= REACTIONS.length) return false;
    const now = this.now();
    const last = this.lastReaction.get(playerId);
    if (last !== undefined && now - last < REACTION_COOLDOWN_MS) return false;
    this.lastReaction.set(playerId, now);
    let batch = this.reactions.get(g.pin);
    if (!batch) {
      batch = { counts: {}, timer: setTimeout(() => this.flushReactions(g.pin), REACTION_BATCH_MS) };
      this.reactions.set(g.pin, batch);
    }
    batch.counts[r] = (batch.counts[r] ?? 0) + 1;
    return true;
  }

  /** Volatile: on bad Wi-Fi a batch is dropped rather than queued (it's decoration). */
  private flushReactions(pin: string): void {
    const batch = this.reactions.get(pin);
    this.reactions.delete(pin);
    if (batch && this.games.has(pin)) this.io.to(playersRoom(pin)).to(hostsRoom(pin)).volatile.emit('game:reactions', batch.counts);
  }

  /** Measure each player's round trip; half of it is credited back on their answers. */
  private pingAll(): void {
    for (const g of this.games.values()) {
      if (isOver(g)) continue;
      const owner = this.seatOwners.get(g.pin);
      for (const p of g.players.values()) {
        // Seats answer through the presenter page: its round trip is theirs.
        const id = p.seat !== null ? owner : p.socketId;
        if (!id) continue;
        // A phone standing in: phone → server → presenter → server, so its trip and the presenter's twice.
        const phone = p.seat !== null ? g.phones.find((x) => x.seat === p.seat)?.socketId : undefined;
        void Promise.all([this.ping(id), phone ? this.ping(phone) : 0]).then(([ms, extra]) => {
          if (ms === null) return;
          p.rtts.push(phone && extra !== null ? 2 * ms + extra : ms);
          if (p.rtts.length > RTT_SAMPLES) p.rtts.shift();
        });
      }
    }
  }

  /** A socket's round trip (ms), or null if it doesn't answer. */
  private ping(socketId: string): Promise<number | null> {
    const socket = this.io.sockets.sockets.get(socketId);
    if (!socket) return Promise.resolve(null);
    const t0 = Date.now();
    return new Promise((done) => socket.timeout(3000).emit('srv:ping', (e: Error | null) => done(e ? null : Date.now() - t0)));
  }

  /** End a game for everyone (host or admin). One ended from the lobby has nothing to show, so it goes right away. */
  endGame(g: LiveGame): void {
    const started = g.startedAt !== null;
    this.mutate(g, (now) => end(g, now));
    if (!started) this.remove(g);
  }

  remove(g: LiveGame): void {
    this.clearTimers(g.pin);
    for (const id of g.players.keys()) this.lastReaction.delete(id);
    this.games.delete(g.pin);
    this.deleteCheckpoint(g.pin);
    this.seatOwners.delete(g.pin);
    this.phoneLights.delete(g.pin);
    for (const p of g.phones) if (p.socketId) this.dropPhone(p.socketId);
    this.io.in(playersRoom(g.pin)).socketsLeave(playersRoom(g.pin));
    this.io.in(hostsRoom(g.pin)).socketsLeave(hostsRoom(g.pin));
  }

  /** Drop finished games after a while, and end games nobody has touched in hours. */
  sweep(): void {
    const now = this.now();
    for (const g of [...this.games.values()]) {
      if (isOver(g)) {
        if (now - (g.endedAt ?? now) > ENDED_TTL_MS) this.remove(g);
      } else if (now - g.lastActivity > ABANDONED_MS) {
        this.mutate(g, (t) => end(g, t));
        this.remove(g);
      }
    }
  }

  private clearTimers(pin: string): void {
    clearTimeout(this.timers.get(pin)?.handle);
    clearTimeout(this.pending.get(pin));
    clearTimeout(this.saves.get(pin));
    clearTimeout(this.reactions.get(pin)?.timer);
    this.reactions.delete(pin);
    this.timers.delete(pin);
    this.pending.delete(pin);
    this.saves.delete(pin);
  }

  /** Stop all timers and checkpoint every game, so the next process can restore them. */
  shutdown(): void {
    for (const i of this.intervals) clearInterval(i);
    for (const g of this.games.values()) {
      this.clearTimers(g.pin);
      this.checkpoint(g);
    }
    this.games.clear();
  }
}
