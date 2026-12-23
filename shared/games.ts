import type { QuizDoc } from './schemas/quiz';

// Games within a quiz: a quiz can be split into named games ("Year in Review",
// "Password"…), each a run of consecutive questions. Scores then stay hidden
// until a game ends, and (optional) the position after one game decides how
// much the points of the next are worth. A question says which game it's in
// (`game`, an id from `settings.games`); a quiz without any is one long game
// that works as it always has. Pure: used by the engine, the views and the editor.

/** A run of consecutive questions in the same game. */
export interface GameSection {
  /** Its id in `settings.games`; null for questions outside any game. */
  id: string | null;
  title: string;
  /** Seconds the question shows before the answers; null = the quiz's setting. */
  readSeconds: number | null;
  /** First and last question (indexes in the quiz). */
  from: number;
  to: number;
}

type Doc = Pick<QuizDoc, 'settings' | 'questions'>;

/** The quiz's games in order; empty when it isn't split into games. */
export function sectionsOf(doc: Doc): GameSection[] {
  const defs = new Map(doc.settings.games.map((d) => [d.id, d]));
  const idOf = (i: number) => {
    const id = doc.questions[i].game;
    return id !== undefined && defs.has(id) ? id : null;
  };
  const out: GameSection[] = [];
  doc.questions.forEach((_, i) => {
    const id = idOf(i);
    const last = out[out.length - 1];
    if (last && last.id === id) last.to = i;
    else out.push({ id, title: (id && defs.get(id)?.title) || '', readSeconds: id ? (defs.get(id)?.readSeconds ?? null) : null, from: i, to: i });
  });
  return out.some((s) => s.id !== null) ? out : [];
}

/** The game a question is in, or null (a quiz without games). */
export const sectionAt = (doc: Doc, index: number): GameSection | null => sectionsOf(doc).find((s) => index >= s.from && index <= s.to) ?? null;

/** What points won are worth by position after the last game, in % (6th and beyond: the last one). */
export const POSITION_PCT = [95, 100, 100, 105, 110, 120] as const;
export const positionPct = (position: number): number => POSITION_PCT[Math.min(Math.max(position, 1), POSITION_PCT.length) - 1];

/** Positions for scores sorted from high to low; tied scores share one (1, 2, 2, 4). */
export function sharedPositions(sorted: number[]): number[] {
  const out: number[] = [];
  sorted.forEach((s, i) => out.push(i > 0 && s === sorted[i - 1] ? out[i - 1] : i + 1));
  return out;
}
