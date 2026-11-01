// Basic EN/ES blocklist for player names shown on a projector. It catches the
// obvious stuff (accents, l33t, spacing and stretched letters don't help); the
// host can still kick or rename anyone it misses.

/** Blocked anywhere in the name, even inside a longer word. Only stems with no innocent words around them. */
const ANYWHERE = [
  'fuck', 'shit', 'cunt', 'nigger', 'nigga', 'faggot', 'retard', 'whore', 'bitch', 'pussy', 'dickhead',
  'asshole', 'porn', 'penis', 'vagina', 'hitler', 'rapist', 'pedofil', 'paedo',
  'joder', 'mierda', 'gilipollas', 'cabron', 'maricon', 'follar', 'subnormal', 'putita', 'hijoputa', 'hijodeputa',
  'pendejo', 'chingar', 'chingad', 'putero', 'zorron',
];

/** Blocked only as a whole word ("puta" yes, "computadora" no). */
const WHOLE_WORD = [
  'puta', 'puto', 'putas', 'putos', 'polla', 'pollas', 'coño', 'cono', 'zorra', 'zorras', 'verga', 'pene', 'chocho', 'culo',
  'tetas', 'mamada', 'paja', 'pajero', 'nazi', 'nazis', 'hdp', 'rape', 'dick', 'cock', 'sex', 'anal', 'cum', 'tits', 'fag',
  'slut', 'twat', 'wank',
];

const LEET: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '@': 'a', '$': 's', '!': 'i', '|': 'i' };

/** Lowercase, l33t → letters, accents dropped (ñ kept). */
function normalize(name: string): string {
  return name
    .toLowerCase()
    .replace(/[0-9@$!|]/g, (c) => LEET[c] ?? c)
    .replace(/ñ/g, '\u0000')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\u0000/g, 'ñ');
}

// Stretched letters: "puuuta" still matches "puta", but "pola" doesn't match "polla".
const hasDouble = (s: string) => /(\p{L})\1/u.test(s);
const squeeze = (s: string, stem: string) => (hasDouble(stem) ? s.replace(/(\p{L})\1{2,}/gu, '$1$1') : s.replace(/(\p{L})\1+/gu, '$1'));

export function isNameAllowed(name: string): boolean {
  const words = normalize(name).split(/[^\p{L}]+/u).filter(Boolean);
  // "p u t a" / "p.u.t.a": the letters run together.
  const joined = words.join('');
  if (ANYWHERE.some((stem) => squeeze(joined, stem).includes(stem))) return false;
  return !WHOLE_WORD.some((stem) => squeeze(joined, stem) === stem || words.some((w) => squeeze(w, stem) === stem));
}
