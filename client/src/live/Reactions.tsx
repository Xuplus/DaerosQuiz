import { useEffect, useState, type CSSProperties } from 'react';
import { REACTIONS, REACTION_COOLDOWN_MS, type ReactionBatch } from '../../../shared/protocol';
import { useT } from '../i18n';
import { socket } from '../socket';

// Emoji reactions. The server sends everyone's taps as one batch of counts
// every 500 ms at most; each screen turns the counts into floating emojis.

const FLOAT_MS = 2600;
/** Most floats one batch adds per emoji (a room of 50 all sending 😂 shouldn't bury the screen). */
const PER_EMOJI = 6;

interface Float {
  id: number;
  emoji: string;
  x: number;
  dx: number;
  scale: number;
  delay: number;
  /** Where it starts, in px from the screen's bottom (default: the style's). */
  bottom?: number;
}

let nextId = 0;
const localListeners = new Set<(b: ReactionBatch) => void>();
const popListeners = new Set<(emoji: string, from: Element | null) => void>();

/** Float one emoji on this screen only, rising from `from` (a controller seat reacting on the big screen). */
export function popEmoji(emoji: string, from: Element | null): void {
  for (const l of popListeners) l(emoji, from);
}

// My own taps float right away; the next batch from the server includes them,
// so they're taken back out of it instead of floating twice.
let ownTaps: ReactionBatch = {};
let ownAt = 0;

function withoutOwn(b: ReactionBatch): ReactionBatch {
  if (Date.now() - ownAt > 2000) ownTaps = {};
  const out = { ...b };
  for (const [k, n] of Object.entries(ownTaps)) out[Number(k)] = Math.max(0, (out[Number(k)] ?? 0) - n);
  ownTaps = {};
  return out;
}

function sendReaction(r: number): void {
  socket.emit('player:react', { r });
  ownTaps[r] = (ownTaps[r] ?? 0) + 1;
  ownAt = Date.now();
  for (const l of localListeners) l({ [r]: 1 });
}

/** The player's row of emoji buttons (shown only when the game allows reactions). */
export function ReactionBar() {
  const t = useT();
  const [cooling, setCooling] = useState(false);
  useEffect(() => {
    if (!cooling) return;
    // A little longer than the server's limit, so a tap that floats locally is never dropped there.
    const h = setTimeout(() => setCooling(false), REACTION_COOLDOWN_MS + 100);
    return () => clearTimeout(h);
  }, [cooling]);
  return (
    <div className="reaction-bar" role="group" aria-label={t('react_label')}>
      {REACTIONS.map((emoji, i) => (
        <button
          key={emoji}
          type="button"
          disabled={cooling}
          onClick={() => {
            sendReaction(i);
            setCooling(true);
          }}
        >
          {emoji}
        </button>
      ))}
    </div>
  );
}

/** Floating emojis over the whole screen; never catches clicks. `max` = most on screen at once. */
export function ReactionLayer({ max }: { max: number }) {
  const [floats, setFloats] = useState<Float[]>([]);
  useEffect(() => {
    const timers = new Set<number>();
    const show = (fresh: Float[]) => {
      if (!fresh.length) return;
      setFloats((f) => [...f, ...fresh].slice(-max));
      const ids = new Set(fresh.map((f) => f.id));
      const h = window.setTimeout(() => {
        timers.delete(h);
        setFloats((f) => f.filter((x) => !ids.has(x.id)));
      }, FLOAT_MS + 500);
      timers.add(h);
    };
    const add = (b: ReactionBatch) => {
      const fresh: Float[] = [];
      for (const [k, n] of Object.entries(b)) {
        const emoji = REACTIONS[Number(k)];
        for (let i = 0; emoji && i < Math.min(n, PER_EMOJI); i++) {
          fresh.push({ id: nextId++, emoji, x: 4 + Math.random() * 88, dx: (Math.random() - 0.5) * 12, scale: 0.8 + Math.random() * 0.6, delay: Math.random() * 450 });
        }
      }
      show(fresh);
    };
    const pop = (emoji: string, from: Element | null) => {
      const r = from?.getBoundingClientRect();
      // Around the middle of the seat, so quick presses fan out instead of stacking up.
      const x = r ? ((r.left + r.width * (0.3 + Math.random() * 0.3)) / window.innerWidth) * 100 : 4 + Math.random() * 88;
      show([{ id: nextId++, emoji, x, dx: (Math.random() - 0.5) * 12, scale: 0.8 + Math.random() * 0.5, delay: 0, bottom: r && window.innerHeight - r.top }]);
    };
    const onBatch = (b: ReactionBatch) => add(withoutOwn(b));
    socket.on('game:reactions', onBatch);
    localListeners.add(add);
    popListeners.add(pop);
    return () => {
      socket.off('game:reactions', onBatch);
      localListeners.delete(add);
      popListeners.delete(pop);
      for (const h of timers) clearTimeout(h);
    };
  }, [max]);
  return (
    <div className="reaction-layer" aria-hidden>
      {floats.map((f) => (
        <span
          key={f.id}
          className="reaction-float"
          style={{ left: `${f.x}%`, '--dx': `${f.dx}vw`, '--s': f.scale, animationDelay: `${f.delay}ms`, bottom: f.bottom } as CSSProperties}
        >
          {f.emoji}
        </span>
      ))}
    </div>
  );
}
