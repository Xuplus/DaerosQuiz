import { QUESTION_TYPE_IDS, coverOf, isPreviewType, revealOf, type Question, type QuestionType } from './questionTypes';
import { isWager } from './questionTypes/common';

// Features an admin can hold back: every question type plus the optional
// question settings. A feature is either for everyone or for admins only
// (to try it in a private quiz before releasing it). The admin's choice is the
// `featureAccess` app setting; a feature never set there gets `default`, so a
// new type marked `preview` in its module ships as admins-only.
//
// Rules (enforced on the server, mirrored by the editor):
// - a non-admin can't add an admins-only feature to a quiz (questions that
//   already use it can stay), nor import, duplicate or host a quiz that uses one;
// - nobody can add one to a public quiz, nor make a quiz that uses one public.

export const FEATURE_ACCESS = ['everyone', 'admins'] as const;
export type FeatureAccess = (typeof FEATURE_ACCESS)[number];

export type FeatureId = `type.${QuestionType}` | 'reveal' | 'cover' | 'wager';

export interface Feature {
  id: FeatureId;
  /** The question type it stands for, if any (its label is `type_<id>`). */
  type?: QuestionType;
  default: FeatureAccess;
}

export const typeFeature = (type: QuestionType): FeatureId => `type.${type}`;

export const FEATURES: readonly Feature[] = [
  ...QUESTION_TYPE_IDS.map((type): Feature => ({ id: typeFeature(type), type, default: isPreviewType(type) ? 'admins' : 'everyone' })),
  { id: 'reveal', default: 'everyone' },
  { id: 'cover', default: 'everyone' },
  { id: 'wager', default: 'everyone' },
];

const FEATURE_IDS = new Set<string>(FEATURES.map((f) => f.id));
export const isFeatureId = (id: string): id is FeatureId => FEATURE_IDS.has(id);

/** Every feature's current access: the admin's choice, else its default. */
export function featureAccessOf(stored: Record<string, FeatureAccess>): Record<FeatureId, FeatureAccess> {
  return Object.fromEntries(FEATURES.map((f) => [f.id, stored[f.id] ?? f.default])) as Record<FeatureId, FeatureAccess>;
}

/** The features only admins can use right now. */
export function adminOnlyFeatures(stored: Record<string, FeatureAccess>): FeatureId[] {
  const access = featureAccessOf(stored);
  return FEATURES.filter((f) => access[f.id] === 'admins').map((f) => f.id);
}

/** The features one question uses (settings that don't apply, like a wager on 0 points, don't count). */
export function featuresOf(q: Question): FeatureId[] {
  const out: FeatureId[] = [typeFeature(q.type)];
  if (revealOf(q)) out.push('reveal');
  if (coverOf(q)) out.push('cover');
  if (isWager(q)) out.push('wager');
  return out;
}

/** Which of `restricted` the questions use, each once. */
export function restrictedIn(questions: Question[], restricted: Iterable<FeatureId>): FeatureId[] {
  const set = new Set(restricted);
  return [...new Set(questions.flatMap(featuresOf))].filter((f) => set.has(f));
}

/**
 * The restricted features `next` adds compared with `prev`, per question id:
 * keeping a question that already used one is fine, a new or changed one isn't.
 */
export function addedRestricted(prev: Question[], next: Question[], restricted: Iterable<FeatureId>): FeatureId[] {
  const set = new Set(restricted);
  const had = new Set(prev.flatMap((q) => featuresOf(q).map((f) => `${q.id}\u0000${f}`)));
  const added = next.flatMap((q) => featuresOf(q).filter((f) => set.has(f) && !had.has(`${q.id}\u0000${f}`)));
  return [...new Set(added)];
}
