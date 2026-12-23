// End-of-game awards: who wins each one (pure; runs once, at the podium).
// Everything comes from the players' answers and their rank after each
// question. Ties go to the faster player (lower average answer time).
import { AWARDS_BY_ID, MAX_AWARDS_SHOWN, type AwardStyle, type GameAward } from '../../../shared/awards';
import type { PlayerCard } from '../../../shared/protocol';
import { distanceOf, isBullseye, isSolo, pickedKeys } from '../../../shared/questionTypes';
import type { LiveGame, LivePlayer } from './engine';

/** Answers in this last share of the time count for "Buzzer beater". */
const BUZZER_SHARE = 0.15;
/** Wrong answers faster than this count for "Trigger happy". */
const TRIGGER_MS = 2000;
/** Questions at most this share of players got right count for "Lone genius". */
const LONE_SHARE = 0.25;

interface Stats {
  p: LivePlayer;
  /** Final rank, 1-based. */
  rank: number;
  /** Scored questions the player was in the game for. */
  present: number[];
  answered: number;
  correct: number;
  times: number[];
  avgMs: number | null;
  bestStreak: number;
  worstRun: number;
  fastestCorrectMs: number | null;
}

interface Ctx {
  g: LiveGame;
  /** Questions that count: played, and worth points (warm-ups don't). */
  scored: number[];
  /** In final rank order. */
  stats: Stats[];
  /** Share of present players who got each question right. */
  rightShare: Map<number, number>;
  /** The most popular wrong answer of each question, when two or more picked it. */
  herdKey: Map<number, string>;
  /** Who was nearest the target on each question that has one (pins), when two or more answered. */
  nearest: Map<number, string>;
}

/** Questions that reached the reveal (all of them by the podium). */
const playedCount = (g: LiveGame) => (g.questionIndex < 0 ? 0 : g.reveal ? g.questionIndex + 1 : g.questionIndex);

const scoredQuestions = (g: LiveGame) =>
  // Not the bomb's or the dart's either: one player at a time gets to answer those.
  Array.from({ length: playedCount(g) }, (_, i) => i).filter((i) => (g.doc.questions[i]?.points ?? 0) > 0 && !isSolo(g.doc.questions[i]));

function statsOf(g: LiveGame, p: LivePlayer, rank: number, scored: number[]): Stats {
  // A rank recorded at a question's close means the player was in the game for it.
  const present = scored.filter((i) => p.ranks[i] != null);
  const times: number[] = [];
  let correct = 0;
  let run = 0;
  let bad = 0;
  let bestStreak = 0;
  let worstRun = 0;
  let fastestCorrectMs: number | null = null;
  for (const i of present) {
    const a = p.answers.get(i);
    if (a) times.push(a.responseMs);
    if (a?.fraction === 1) {
      correct++;
      run++;
      bad = 0;
      if (fastestCorrectMs === null || a.responseMs < fastestCorrectMs) fastestCorrectMs = a.responseMs;
    } else {
      run = 0;
      bad = !a || a.fraction === 0 ? bad + 1 : 0;
    }
    bestStreak = Math.max(bestStreak, run);
    worstRun = Math.max(worstRun, bad);
  }
  const avgMs = times.length ? Math.round(times.reduce((x, y) => x + y, 0) / times.length) : null;
  return { p, rank, present, answered: times.length, correct, times, avgMs, bestStreak, worstRun, fastestCorrectMs };
}

function context(g: LiveGame, ranked: LivePlayer[]): Ctx {
  const scored = scoredQuestions(g);
  const stats = ranked.map((p, i) => statsOf(g, p, i + 1, scored));
  const rightShare = new Map<number, number>();
  const herdKey = new Map<number, string>();
  const nearest = new Map<number, string>();
  for (const i of scored) {
    const here = ranked.filter((p) => p.ranks[i] != null);
    rightShare.set(i, here.length ? here.filter((p) => p.answers.get(i)?.fraction === 1).length / here.length : 0);
    const wrong = new Map<string, number>();
    for (const p of here) {
      const a = p.answers.get(i);
      // Only types with options to pick (a herd needs a shared answer to follow).
      if (a && a.fraction === 0) for (const k of pickedKeys(g.doc.questions[i], a.answer) ?? []) wrong.set(k, (wrong.get(k) ?? 0) + 1);
    }
    const top = [...wrong].sort((x, y) => y[1] - x[1])[0];
    if (top && top[1] >= 2) herdKey.set(i, top[0]);
    const near = here
      .flatMap((p) => {
        const a = p.answers.get(i);
        const d = a ? distanceOf(g.doc.questions[i], a.answer) : null;
        return a && d !== null ? [{ id: p.id, d, ms: a.responseMs }] : [];
      })
      .sort((x, y) => x.d - y.d || x.ms - y.ms);
    if (near.length >= 2) nearest.set(i, near[0].id);
  }
  return { g, scored, stats, rightShare, herdKey, nearest };
}

const half = (c: Ctx) => Math.ceil(c.scored.length / 2);
const count = <T>(xs: T[], f: (x: T) => boolean) => xs.filter(f).length;
const stdev = (xs: number[]) => {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.round(Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length));
};
const isFlawless = (c: Ctx, s: Stats) => c.scored.length >= 3 && s.present.length === c.scored.length && s.correct === c.scored.length;

/** A rule gives each player a value (null = not in the running); `low` = the smallest value wins. */
interface Rule {
  low?: boolean;
  /** Fewest players in the game for the award to make sense. */
  players?: number;
  value: (s: Stats, c: Ctx) => number | null;
}

const atLeast = (n: number, min: number) => (n >= min ? n : null);

const RULES: Record<string, Rule> = {
  speed_demon: { low: true, value: (s, c) => (s.answered >= half(c) ? s.avgMs : null) },
  best_thinker: { value: (s, c) => (s.answered >= half(c) ? s.avgMs : null) },
  quick_draw: { low: true, value: (s) => s.fastestCorrectMs },
  buzzer_beater: {
    value: (s, c) =>
      atLeast(
        count(s.present, (i) => {
          const a = s.p.answers.get(i);
          return a?.fraction === 1 && a.responseMs >= c.g.doc.questions[i].timeLimitSec * 1000 * (1 - BUZZER_SHARE);
        }),
        1,
      ),
  },
  trigger_happy: {
    value: (s) =>
      atLeast(
        count(s.present, (i) => {
          const a = s.p.answers.get(i);
          return !!a && a.fraction === 0 && a.responseMs < TRIGGER_MS;
        }),
        2,
      ),
  },
  herd_mentality: {
    value: (s, c) =>
      atLeast(
        count(s.present, (i) => {
          const a = s.p.answers.get(i);
          const herd = c.herdKey.get(i);
          return !!a && !!herd && a.fraction < 1 && (pickedKeys(c.g.doc.questions[i], a.answer) ?? []).includes(herd);
        }),
        2,
      ),
  },
  lone_genius: {
    players: 4,
    value: (s, c) => atLeast(count(s.present, (i) => s.p.answers.get(i)?.fraction === 1 && (c.rightShare.get(i) ?? 1) <= LONE_SHARE), 1),
  },
  metronome: { low: true, value: (s, c) => (s.times.length >= Math.max(3, half(c)) ? stdev(s.times) : null) },
  rollercoaster: {
    players: 3,
    value: (s) => {
      let changes = 0;
      for (let j = 1; j < s.present.length; j++) if (s.p.ranks[s.present[j]] !== s.p.ranks[s.present[j - 1]]) changes++;
      return atLeast(changes, 3);
    },
  },
  comeback_kid: {
    players: 4,
    value: (s) => {
      // From the third question on: everyone starts tied, so early ranks say little.
      const ranks = s.present.filter((i) => i >= 2).map((i) => s.p.ranks[i]!);
      return ranks.length ? atLeast(Math.max(...ranks) - s.rank, 2) : null;
    },
  },
  late_bloomer: {
    players: 5,
    value: (s, c) => {
      if (c.scored.length < 6) return null;
      const last = c.scored.slice(-Math.ceil(c.scored.length / 3));
      // Only for someone who wasn't already near the top when the last third began.
      const before = s.p.ranks[last[0] - 1];
      if (before == null || before <= 3) return null;
      return atLeast(last.reduce((sum, i) => sum + (s.p.answers.get(i)?.points ?? 0), 0), 1);
    },
  },
  false_start: {
    players: 5,
    value: (s, c) => (s.rank > 3 ? atLeast(count(c.scored.slice(0, half(c)), (i) => s.p.ranks[i] === 1), 1) : null),
  },
  so_close: {
    low: true,
    value: (s, c) => (s.rank > 1 ? c.stats[s.rank - 2].p.score - s.p.score : null),
  },
  never_gave_up: {
    players: 6,
    value: (s, c) =>
      s.rank > c.stats.length - 3 && s.present.length === c.scored.length && s.answered === c.scored.length ? atLeast(s.answered, 1) : null,
  },
  cold_streak: { value: (s) => atLeast(s.worstRun, 3) },
  on_fire: { value: (s) => atLeast(s.bestStreak, 3) },
  perfectionist: {
    value: (s, c) => (s.answered >= half(c) && s.correct > 0 && !isFlawless(c, s) ? Math.round((100 * s.correct) / s.present.length) : null),
  },
  flawless: { value: (s, c) => (isFlawless(c, s) ? s.correct : null) },
  bullseye: {
    value: (s, c) =>
      atLeast(
        count(s.present, (i) => {
          const a = s.p.answers.get(i);
          return !!a && isBullseye(c.g.doc.questions[i], a.answer);
        }),
        1,
      ),
  },
  eagle_eye: { value: (s, c) => atLeast(count(s.present, (i) => c.nearest.get(i) === s.p.id), 1) },
  high_roller: { value: (s) => atLeast(Math.max(0, ...[...s.p.bets.values()].map((b) => b.delta ?? 0)), 1) },
  all_in: { value: (s) => atLeast(count([...s.p.bets.values()], (b) => b.share === 100 && b.amount > 0 && b.delta !== null), 1) },
  ghost: { value: (s) => atLeast(s.p.idle, 2) },
  wooden_spoon: { players: 3, low: true, value: (s, c) => (s.rank === c.stats.length ? s.p.score : null) },
};

/** The winner of one award, or null. Ties: faster average answer time, then the better rank. */
function winnerOf(rule: Rule, c: Ctx): { s: Stats; value: number } | null {
  if (c.stats.length < (rule.players ?? 2)) return null;
  const sign = rule.low ? 1 : -1;
  const slow = (s: Stats) => s.avgMs ?? Number.MAX_SAFE_INTEGER;
  const runners = c.stats
    .map((s) => ({ s, value: rule.value(s, c) }))
    .filter((x): x is { s: Stats; value: number } => x.value !== null)
    .sort((a, b) => sign * (a.value - b.value) || slow(a.s) - slow(b.s) || a.s.rank - b.s.rank);
  return runners[0] ?? null;
}

/**
 * Up to MAX_AWARDS_SHOWN awards, in catalog order. Starred awards always
 * make it; the other slots go first to awards whose winner has none yet, so
 * they spread around the room.
 */
export function pickAwards(g: LiveGame, ranked: LivePlayer[]): GameAward[] {
  if (ranked.length < 2) return [];
  const c = context(g, ranked);
  const won = g.awardStyles
    .filter((style) => style.enabled && RULES[style.id])
    .map((style) => ({ style, w: winnerOf(RULES[style.id], c), star: AWARDS_BY_ID.get(style.id)?.star ?? false }))
    .filter((x): x is { style: AwardStyle; w: { s: Stats; value: number }; star: boolean } => x.w !== null);
  const chosen = new Set<(typeof won)[number]>();
  const winners = new Set<string>();
  const take = (x: (typeof won)[number]) => {
    if (chosen.size >= MAX_AWARDS_SHOWN || chosen.has(x)) return;
    chosen.add(x);
    winners.add(x.w.s.p.id);
  };
  for (const x of won) if (x.star) take(x);
  for (const x of won) if (!winners.has(x.w.s.p.id)) take(x);
  for (const x of won) take(x);
  return won
    .filter((x) => chosen.has(x))
    .map(({ style, w }) => ({
      id: style.id,
      playerId: w.s.p.id,
      value: w.value,
      unit: AWARDS_BY_ID.get(style.id)!.unit,
      emoji: style.emoji,
      image: style.image,
      name: style.name,
      description: style.description,
    }));
}

/** The personal end-of-game numbers on a player's phone. */
export function playerCard(g: LiveGame, p: LivePlayer): PlayerCard {
  const s = statsOf(g, p, 0, scoredQuestions(g));
  return { correct: s.correct, questions: s.present.length, bestStreak: s.bestStreak, fastestMs: s.fastestCorrectMs, avgMs: s.avgMs };
}
