import { sectionsOf, type GameSection } from '../../shared/games';
import { MAX_QUESTIONS, type QuizDoc, type QuizGame } from '../../shared/schemas/quiz';
import type { BuzzQuestion, Question } from '../../shared/questionTypes';
import { newId, newQuestion } from './questionTypes';

// Editing a quiz's games (shared/games.ts). Pure: every function returns a new
// document. Once a quiz has games, every question is kept in one, and a game
// left without questions is dropped.

const LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
/** One per question of a Password game (Spanish has its Ñ). */
export const lettersOf = (lang: 'en' | 'es') => (lang === 'es' ? LETTERS.flatMap((l) => (l === 'N' ? ['N', 'Ñ'] : [l])) : LETTERS);

export type GameKind = 'blank' | 'review' | 'password' | 'price' | 'bomb' | 'dart';
export const GAME_KINDS: GameKind[] = ['blank', 'review', 'password', 'price', 'bomb', 'dart'];
/** The question type a kind of game is made of, when it's one that can be held back (Settings → Features). */
export const GAME_TYPE: Partial<Record<GameKind, Question['type']>> = { password: 'buzz', price: 'price', bomb: 'bomb', dart: 'dart' };

const newGame = (title: string, readSeconds: number | null = null): QuizGame => ({ id: newId(), title, readSeconds });
const withGames = (d: QuizDoc, games: QuizGame[], questions: Question[]): QuizDoc => {
  const used = new Set(questions.map((q) => q.game));
  return { ...d, questions, settings: { ...d.settings, games: games.filter((x) => used.has(x.id)) } };
};

/** Change the questions, dropping games that end up empty. */
export const setQuestions = (d: QuizDoc, questions: Question[]) => withGames(d, d.settings.games, questions);

/** Questions outside any game get one of their own, so every question is in a game. */
function gather(d: QuizDoc, title: string): QuizDoc {
  const known = new Set(d.settings.games.map((x) => x.id));
  const loose = (q: Question) => q.game === undefined || !known.has(q.game);
  if (!d.questions.some(loose)) return d;
  const game = newGame(title);
  return withGames(d, [game, ...d.settings.games], d.questions.map((q) => (loose(q) ? { ...q, game: game.id } : q)));
}

/** Bomb questions go by fast: a fuse gets through about this many. */
const BOMB_START = 10;
const DART_START = 6;

/** The questions a new game starts with. */
function starters(kind: GameKind, lang: 'en' | 'es'): Question[] {
  if (kind === 'review') return [{ ...newQuestion('single'), timeLimitSec: 30, points: 100, speedBonus: true, speedSteps: true }];
  if (kind === 'price') return [{ ...newQuestion('price'), timeLimitSec: 30, points: 100, speedBonus: false }];
  if (kind === 'dart') return Array.from({ length: DART_START }, () => ({ ...newQuestion('dart'), speedBonus: false }));
  if (kind === 'bomb') return Array.from({ length: BOMB_START }, () => ({ ...newQuestion('bomb'), points: 100, speedBonus: false }));
  if (kind === 'password')
    return lettersOf(lang).map((letter) => ({ ...(newQuestion('buzz') as BuzzQuestion), judged: true, aloud: true, letter, points: 50, speedBonus: false }));
  return [newQuestion('single')];
}

export const canAddGame = (d: QuizDoc, kind: GameKind) => d.questions.length + (kind === 'password' ? lettersOf(d.language).length : kind === 'bomb' ? BOMB_START : kind === 'dart' ? DART_START : 1) <= MAX_QUESTIONS;

/** Add a game at the end. `titles.first` names the questions that weren't in a game yet. */
export function addGame(d: QuizDoc, kind: GameKind, titles: { first: string; game: string }): QuizDoc {
  const all = gather(d, titles.first);
  const game = newGame(titles.game, kind === 'review' || kind === 'price' || kind === 'bomb' ? 5 : null);
  return withGames(all, [...all.settings.games, game], [...all.questions, ...starters(kind, d.language).map((q) => ({ ...q, game: game.id }))]);
}

/** Start a new game at a question: it and the rest of its game move to the new one. */
export function splitGame(d: QuizDoc, index: number, titles: { first: string; game: string }): QuizDoc {
  const all = gather(d, titles.first);
  const s = sectionsOf(all).find((x) => index >= x.from && index <= x.to);
  if (!s || s.from === index) return all;
  const game = newGame(titles.game, s.readSeconds);
  return withGames(all, [...all.settings.games, game], all.questions.map((q, i) => (i >= index && i <= s.to ? { ...q, game: game.id } : q)));
}

/** Join a game with the one before it (the only one left: no games at all). */
export function joinGame(d: QuizDoc, s: GameSection): QuizDoc {
  const before = d.questions[s.from - 1];
  return setQuestions(d, d.questions.map((q, i) => (i >= s.from && i <= s.to ? { ...q, game: before?.game ?? d.questions[s.to + 1]?.game } : q)));
}

export const editGame = (d: QuizDoc, id: string, patch: Partial<QuizGame>): QuizDoc => ({
  ...d,
  settings: { ...d.settings, games: d.settings.games.map((x) => (x.id === id ? { ...x, ...patch } : x)) },
});

/** Swap a game with its neighbour (`by` = -1 earlier, 1 later). */
export function moveGame(d: QuizDoc, s: GameSection, by: -1 | 1): QuizDoc {
  const all = sectionsOf(d);
  const i = all.findIndex((x) => x.from === s.from);
  if (!all[i + by]) return d;
  [all[i], all[i + by]] = [all[i + by], all[i]];
  return { ...d, questions: all.flatMap((x) => d.questions.slice(x.from, x.to + 1)) };
}

/**
 * Move a question. It joins the game of the place it lands in; one step over
 * the edge of its game only changes games, without passing the neighbour.
 */
export function moveQuestion(d: QuizDoc, from: number, to: number): { doc: QuizDoc; at: number } {
  const target = d.questions[to];
  if (!target || from === to) return { doc: d, at: from };
  const q = { ...d.questions[from], game: target.game };
  const step = Math.abs(to - from) === 1 && target.game !== d.questions[from].game;
  const questions = [...d.questions];
  questions.splice(from, 1);
  const at = step ? from : to;
  questions.splice(at, 0, q);
  return { doc: setQuestions(d, questions), at };
}

/** A new question after `current`, set up like it (a Password question gets the next letter). */
export function questionLike(current: Question | undefined, type: Question['type'], lang: 'en' | 'es'): Question {
  const q = newQuestion(type);
  if (!current) return q;
  Object.assign(q, { timeLimitSec: current.timeLimitSec, points: current.points, speedBonus: current.speedBonus, speedSteps: current.speedSteps, game: current.game });
  if (q.type === 'buzz' && current.type === 'buzz') {
    const letters = lettersOf(lang);
    const i = letters.indexOf(current.letter ?? '');
    Object.assign(q, { judged: current.judged, aloud: current.aloud, penalty: current.penalty, answerSec: current.answerSec, letter: i < 0 ? '' : (letters[i + 1] ?? '') });
  }
  return q;
}
