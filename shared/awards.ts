import { z } from 'zod';
import { mediaRef } from './questionTypes/common';

// End-of-game awards: the catalog with each award's defaults. The rules that
// pick the winners are in server/src/live/awards.ts; admins can switch an
// award off, rename it, or give it an emoji or image (award_overrides). An
// award added here shows up on the admin page by itself.

export type Bilingual = { en: string; es: string };

/** How an award's value reads ("1.2 s average", "5 in a row"…); `sec` values are ms. */
export const AWARD_UNITS = ['avg_sec', 'sec', 'streak', 'times', 'percent', 'places', 'gap', 'points', 'correct', 'questions', 'changes'] as const;
export type AwardUnit = (typeof AWARD_UNITS)[number];

export interface AwardDef {
  id: string;
  emoji: string;
  unit: AwardUnit;
  /** Teasing awards; the harshest are off by default. */
  negative: boolean;
  defaultOn: boolean;
  /** Always shown when it has a winner (the rest are spread around the room). */
  star: boolean;
  name: Bilingual;
  description: Bilingual;
}

const def = (
  id: string,
  emoji: string,
  unit: AwardUnit,
  name: Bilingual,
  description: Bilingual,
  o: { negative?: boolean; off?: boolean; star?: boolean } = {},
): AwardDef => ({ id, emoji, unit, negative: !!o.negative, defaultOn: !o.off, star: !!o.star, name, description });

/** In the order they're presented. */
export const AWARDS: AwardDef[] = [
  def('speed_demon', '⚡', 'avg_sec', { en: 'Speed demon', es: 'Rayo veloz' }, { en: 'Fastest answers on average', es: 'Las respuestas más rápidas de media' }, { star: true }),
  def('best_thinker', '🤔', 'avg_sec', { en: 'Best thinker', es: 'El pensador' }, { en: 'Took the most time to think, on average', es: 'Quien más se lo pensó, de media' }, { star: true }),
  def('quick_draw', '🤠', 'sec', { en: 'Quick draw', es: 'Desenfunde rápido' }, { en: 'The fastest right answer of the game', es: 'La respuesta correcta más rápida de la partida' }),
  def('buzzer_beater', '⏱️', 'times', { en: 'Buzzer beater', es: 'Al límite' }, { en: 'Most right answers in the last seconds', es: 'Más aciertos en los últimos segundos' }),
  def('trigger_happy', '🔫', 'times', { en: 'Trigger happy', es: 'Gatillo fácil' }, { en: 'Most wrong answers in under 2 seconds', es: 'Más fallos en menos de 2 segundos' }, { negative: true }),
  def('herd_mentality', '🐑', 'times', { en: 'Herd mentality', es: 'Efecto rebaño' }, { en: 'Most often picked the most popular wrong answer', es: 'Eligió más veces la respuesta incorrecta favorita' }, { negative: true }),
  def('lone_genius', '🧠', 'times', { en: 'Lone genius', es: 'Genio solitario' }, { en: 'Right on the questions almost nobody got', es: 'Acertó las preguntas que casi nadie supo' }),
  def('metronome', '🎵', 'sec', { en: 'Metronome', es: 'Metrónomo' }, { en: 'The most consistent answer times', es: 'Los tiempos de respuesta más constantes' }),
  def('rollercoaster', '🎢', 'changes', { en: 'Rollercoaster', es: 'Montaña rusa' }, { en: 'Moved up and down the ranking the most', es: 'Quien más subió y bajó en la clasificación' }),
  def('comeback_kid', '🚀', 'places', { en: 'Comeback kid', es: 'La remontada' }, { en: 'Biggest climb from their lowest place', es: 'La mayor subida desde su peor puesto' }),
  def('late_bloomer', '🌸', 'points', { en: 'Late bloomer', es: 'Floración tardía' }, { en: 'Best score over the last third of the quiz', es: 'La mejor puntuación en el último tercio' }),
  def('false_start', '🏁', 'questions', { en: 'False start', es: 'Salida en falso' }, { en: 'Led early, finished outside the top 3', es: 'Iba primero al principio y acabó fuera del top 3' }, { negative: true }),
  def('so_close', '🤏', 'gap', { en: 'So close', es: 'Por los pelos' }, { en: 'Smallest gap to the player one place above', es: 'La menor distancia al jugador de un puesto por encima' }),
  def('never_gave_up', '💪', 'questions', { en: 'Never gave up', es: 'Nunca se rindió' }, { en: 'Answered every question, all the way from the bottom', es: 'Respondió a todo, desde el fondo de la tabla' }),
  def('cold_streak', '🥶', 'streak', { en: 'Cold streak', es: 'Racha fría' }, { en: 'Longest run of wrong or missed answers', es: 'La racha más larga de fallos' }, { negative: true, star: true }),
  def('on_fire', '🔥', 'streak', { en: 'On fire', es: 'En racha' }, { en: 'Longest streak of right answers', es: 'La racha de aciertos más larga' }, { star: true }),
  def('perfectionist', '🎯', 'percent', { en: 'Perfectionist', es: 'Perfeccionista' }, { en: 'Best accuracy', es: 'El mayor porcentaje de aciertos' }),
  def('flawless', '💎', 'correct', { en: 'Flawless', es: 'Impecable' }, { en: 'Every single question right', es: 'Todas las preguntas bien' }),
  def('bullseye', '🏹', 'times', { en: 'Bullseye', es: 'En el blanco' }, { en: 'Most spot-on number guesses', es: 'Más números clavados' }),
  def('eagle_eye', '🦅', 'times', { en: 'Eagle eye', es: 'Ojo de halcón' }, { en: 'Most often the closest pin on the picture', es: 'Más veces la chincheta más cercana en la imagen' }),
  def('high_roller', '🎰', 'points', { en: 'High roller', es: 'Gran apostador' }, { en: 'Biggest bet won', es: 'La mayor apuesta ganada' }),
  def('all_in', '🎲', 'times', { en: 'All in', es: 'Todo o nada' }, { en: 'Most times betting everything', es: 'Más veces apostándolo todo' }),
  def('ghost', '👻', 'questions', { en: 'Ghost', es: 'Fantasma' }, { en: 'Most questions left unanswered while connected', es: 'Más preguntas sin responder estando conectado' }, { negative: true, off: true }),
  def('wooden_spoon', '🥄', 'points', { en: 'Wooden spoon', es: 'Farolillo rojo' }, { en: 'Last place', es: 'Último puesto' }, { negative: true, off: true }),
];

export const AWARDS_BY_ID = new Map(AWARDS.map((a) => [a.id, a]));

/** Most awards presented after the podium. */
export const MAX_AWARDS_SHOWN = 6;

/** An award as configured: the defaults with an admin's overrides applied. */
export interface AwardStyle {
  id: string;
  enabled: boolean;
  emoji: string;
  /** Media ref; shown instead of the emoji. */
  image: string | null;
  name: Bilingual;
  description: Bilingual;
}

export const defaultStyle = (d: AwardDef): AwardStyle => ({
  id: d.id,
  enabled: d.defaultOn,
  emoji: d.emoji,
  image: null,
  name: { ...d.name },
  description: { ...d.description },
});

/** An award won in a game, as stored in games.awards_json (the winner's name comes from the players). */
export interface GameAward {
  id: string;
  playerId: string;
  value: number;
  unit: AwardUnit;
  emoji: string;
  image: string | null;
  name: Bilingual;
  description: Bilingual;
}

/** What screens get: the award plus the winner's name. */
export interface ShownAward extends GameAward {
  winner: string;
}

export const AWARD_NAME_MAX = 40;
export const AWARD_DESC_MAX = 120;
const text = (max: number) => z.object({ en: z.string().trim().max(max), es: z.string().trim().max(max) });

/** Admin edit of one award. Empty texts (and the default emoji) mean "use the default". */
export const awardStyleSchema = z.object({
  enabled: z.boolean(),
  emoji: z.string().trim().max(16),
  image: mediaRef.nullable(),
  name: text(AWARD_NAME_MAX),
  description: text(AWARD_DESC_MAX),
});
export type AwardStyleInput = z.infer<typeof awardStyleSchema>;
