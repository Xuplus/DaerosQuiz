import { useEffect, useLayoutEffect, useRef, type CSSProperties, type RefObject } from 'react';
import { SEAT_COLOURS } from '../../../shared/controllers';
import type { BombInfo } from '../../../shared/protocol';
import { BOMB_FUSE_MS } from '../../../shared/questionTypes';
import { useT } from '../i18n';
import { serverNow } from '../socket';
import { frameLoop } from './frames';
import { sfx } from './sound';

// Pass the bomb on screen: a bomb with its fuse burning towards it. The last
// stretch burns inside, for a random time nobody is told: from then on nothing
// here may follow the clock (the ticking, the shaking and the fake silences are
// random), or it would hint at something this page doesn't know anyway.

/** What still shows of the fuse (ms); 0 = the spark is inside the bomb. */
export const fuseMs = ({ fuse }: BombInfo) => (fuse.endsAt === null ? fuse.ms : Math.min(BOMB_FUSE_MS, Math.max(0, fuse.endsAt - serverNow())));
/** The bomb is burning (not between questions, not paused). */
const burns = (b: BombInfo) => b.fuse.endsAt !== null;

const stageOf = (share: number) => (share <= 0 ? 'inside' : share <= 0.25 ? 'hot' : share <= 0.6 ? 'warm' : 'calm');

/** Keeps an element's `--fuse` (0–1 left), `--heat` (0–1) and `data-stage` in step with the fuse. */
function useFuseVars(ref: RefObject<HTMLElement>, bomb: BombInfo): void {
  useLayoutEffect(() => {
    const draw = () => {
      const el = ref.current;
      if (!el) return;
      const share = fuseMs(bomb) / BOMB_FUSE_MS;
      el.style.setProperty('--fuse', share.toFixed(4));
      el.style.setProperty('--heat', (1 - share).toFixed(3));
      el.dataset.stage = stageOf(share);
    };
    draw();
    return burns(bomb) ? frameLoop(draw) : undefined;
  }, [ref, bomb]);
}

/** The bomb itself. Its face and glow follow the banner's `data-stage` and `--heat` (styles.css). */
function BombArt() {
  return (
    <svg className="bomb-art" viewBox="0 0 100 100" aria-hidden>
      <g className="bomb-smoke">
        <circle cx="80" cy="20" r="6" />
        <circle cx="84" cy="18" r="5" />
        <circle cx="77" cy="16" r="7" />
      </g>
      <path className="bomb-stub" d="M74 31 Q84 19 101 20" />
      <circle className="bomb-body" cx="44" cy="59" r="37" />
      <circle className="bomb-glow" cx="44" cy="59" r="37" />
      <rect className="bomb-neck" x="60" y="24" width="20" height="13" rx="3" transform="rotate(42 70 30)" />
      <ellipse className="bomb-shine" cx="28" cy="40" rx="9" ry="5" transform="rotate(-40 28 40)" />
      <g className="bomb-eyes">
        <circle cx="33" cy="56" r="7" />
        <circle cx="56" cy="56" r="7" />
        <circle className="pupil" cx="35" cy="56" r="3" />
        <circle className="pupil" cx="58" cy="56" r="3" />
      </g>
      <path className="bomb-mouth face-calm" d="M34 73 Q45 82 55 73" />
      <path className="bomb-mouth face-warm" d="M35 76 H54" />
      <path className="bomb-mouth face-hot" d="M33 78 q4 -6 8 0 t8 0 t8 0" />
      <ellipse className="bomb-mouth face-inside" cx="45" cy="77" rx="7" ry="8" />
      <path className="bomb-sweat" d="M69 47 q-5 8 0 10 q5 -2 0 -10" />
    </svg>
  );
}

/** Who holds the bomb and its fuse; once the question is over, what became of it. */
export function BombBanner({ bomb, points, me }: { bomb: BombInfo; points: number; me?: string | null }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  useFuseVars(ref, bomb);
  const { holder, outcome, next, fuse } = bomb;
  // The colour of whoever has it now.
  const who = outcome === 'passed' && next ? next : holder;
  const mine = !!me && me === who.playerId;
  const burning = burns(bomb);
  // The spark is inside, and so is this phone's heartbeat.
  useEffect(() => {
    if (!mine || !burning) return;
    const h = setInterval(() => fuseMs(bomb) <= 0 && navigator.vibrate?.(40), HEARTBEAT_MS);
    return () => clearInterval(h);
  }, [mine, burning, bomb]);
  const name = who.name || '—';
  const say = (key: string) => t(mine ? `${key}_me` : key, { name, n: points });
  const boom = outcome === 'boom';
  const style = { ...(who.seat ? { '--seat': `#${SEAT_COLOURS[who.seat - 1]}` } : {}), '--cut': fuse.cut / BOMB_FUSE_MS } as CSSProperties;
  return (
    <div ref={ref} className={`bomb ${outcome ?? 'lit'} ${mine ? 'mine' : ''} ${burning ? 'burning' : ''}`} style={style}>
      {boom ? (
        <span className="bomb-icon" aria-hidden>
          💥
        </span>
      ) : (
        <BombArt />
      )}
      <div className="bomb-side">
        {!boom && (
          <div className="fuse" aria-hidden>
            <span className="fuse-rope">
              <i className="fuse-spark" />
            </span>
            {fuse.cut > 0 && <span className="fuse-piece" />}
            {/* (Not once it's defused: no question left to pass it with.) */}
            {(outcome !== 'passed' || next) && <b className="fuse-inside">{t('bomb_inside')}</b>}
          </div>
        )}
        <div role="status">
          <p className="bomb-who">
            {boom ? say('bomb_boom') : outcome === 'passed' ? (next ? say('bomb_passed') : t('bomb_safe')) : say(outcome === 'wrong' ? 'bomb_wrong' : outcome === 'skipped' ? 'bomb_skipped' : 'bomb_has')}
          </p>
          {boom && points > 0 && <p className="bomb-note">{t('bomb_lost', { n: points })}</p>}
          {outcome === 'wrong' && <p className="bomb-note">✂ {t('bomb_cut')}</p>}
        </div>
      </div>
    </div>
  );
}

/** Over the whole big screen: it reddens as the fuse burns, throbs once the spark is inside, and flashes at the bang. */
export function BombAura({ bomb }: { bomb: BombInfo }) {
  const ref = useRef<HTMLDivElement>(null);
  useFuseVars(ref, bomb);
  if (bomb.outcome === 'boom') {
    return (
      <div className="bomb-blast" ref={ref} aria-hidden>
        {Array.from({ length: 18 }, (_, i) => (
          <i key={i} style={{ '--a': `${i * 20 + (i % 3) * 5}deg`, '--far': `${32 + ((i * 17) % 30)}vmax`, '--big': `${10 + ((i * 7) % 16)}px` } as CSSProperties} />
        ))}
      </div>
    );
  }
  return <div className={`bomb-aura ${burns(bomb) ? 'burning' : ''}`} ref={ref} aria-hidden />;
}

/** One heartbeat, in the holder's hands and in `bomb-throb` (styles.css). */
export const HEARTBEAT_MS = 900;

/** The big screen's ticking: faster, higher and louder as the fuse burns; then heartbeats, and ticks that stumble and stop at random. */
export function useBombSounds(bomb: BombInfo | null): void {
  const endsAt = bomb?.fuse.endsAt ?? null;
  useEffect(() => {
    if (!bomb || endsAt === null) return;
    let n = 0;
    let timer = 0;
    let beatAt = 0;
    /** Ticks before the next fake silence. */
    let run = 6 + Math.floor(Math.random() * 10);
    const tick = () => {
      const share = fuseMs(bomb) / BOMB_FUSE_MS;
      n++;
      if (share > 0) {
        const heat = 1 - share;
        sfx.fuse(heat, n % 2 === 0);
        timer = window.setTimeout(tick, 620 - 420 * heat);
        return;
      }
      const now = performance.now();
      if (now - beatAt >= HEARTBEAT_MS) {
        beatAt = now;
        sfx.heartbeat();
      }
      sfx.fuse(1, n % 2 === 0);
      let wait = 130 + Math.random() * 90;
      if (--run <= 0) {
        // Silence… was that it?
        run = 5 + Math.floor(Math.random() * 14);
        wait = 700 + Math.random() * 700;
      }
      timer = window.setTimeout(tick, wait);
    };
    tick();
    return () => clearTimeout(timer);
    // The same fuse end = the same burn: other updates mustn't restart the ticking.
  }, [endsAt]);
}
