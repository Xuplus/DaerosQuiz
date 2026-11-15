import { useEffect, useRef, useState, type PointerEvent } from 'react';
import {
  BUCKET_H,
  BUCKET_HALF,
  BUCKET_STEP,
  BUCKET_Y,
  CatchSim,
  FIELD_H,
  FIELD_W,
  ITEM_R,
  TICK_MS,
  type CatchSettings,
} from '../../../shared/catchGame';
import type { CatchAnswer } from '../../../shared/questionTypes';
import { useT } from '../i18n';
import { frameLoop } from './frames';

// Coin catch, drawn: the shared simulation (shared/catchGame.ts) stepped in
// time with a clock, on a canvas. Phones play it (`play`): the bucket follows
// the finger and every tick's target is recorded for the answer. The big
// screen only watches the same rain (no bucket).

export interface CatchClock {
  /** When tick 0 starts, in `now()` time (null: not started). */
  startAt: number | null;
  /** Frozen at this time (the game is paused). */
  pausedAt: number | null;
  now: () => number;
}

interface Play {
  /** Called once, when a mine lands in the bucket or time is up. */
  onEnd(a: CatchAnswer): void;
  /** Moves are kept here (sessionStorage) so a reload carries on where it was. */
  storageKey?: string;
}

const GOLD = ['#ffe27a', '#f5b700', '#b37a00'];

/** Pre-drawn sprites: drawing gradients for every item every frame is slow on phones. */
function sprite(size: number, draw: (c: CanvasRenderingContext2D, r: number) => void): HTMLCanvasElement {
  const el = document.createElement('canvas');
  el.width = el.height = Math.max(2, Math.ceil(size));
  const c = el.getContext('2d')!;
  c.translate(el.width / 2, el.height / 2);
  draw(c, el.width / 2);
  return el;
}

const coinSprite = (size: number) =>
  sprite(size, (c, r) => {
    const g = c.createRadialGradient(-r * 0.3, -r * 0.3, r * 0.1, 0, 0, r);
    g.addColorStop(0, GOLD[0]);
    g.addColorStop(0.7, GOLD[1]);
    g.addColorStop(1, GOLD[2]);
    c.fillStyle = g;
    c.beginPath();
    c.arc(0, 0, r * 0.95, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = GOLD[2];
    c.lineWidth = r * 0.1;
    c.beginPath();
    c.arc(0, 0, r * 0.68, 0, Math.PI * 2);
    c.stroke();
    // A star in the middle.
    c.fillStyle = GOLD[2];
    c.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = (i * Math.PI) / 5 - Math.PI / 2;
      const d = i % 2 ? r * 0.18 : r * 0.42;
      c.lineTo(Math.cos(a) * d, Math.sin(a) * d);
    }
    c.fill();
  });

const mineSprite = (size: number) =>
  sprite(size, (c, r) => {
    // A red glow so mines stand out on the dark field.
    const glow = c.createRadialGradient(0, 0, r * 0.5, 0, 0, r);
    glow.addColorStop(0, 'rgba(255, 59, 48, 0.55)');
    glow.addColorStop(1, 'rgba(255, 59, 48, 0)');
    c.fillStyle = glow;
    c.beginPath();
    c.arc(0, 0, r, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = '#d9dbe8';
    for (let i = 0; i < 8; i++) {
      c.save();
      c.rotate((i * Math.PI) / 4);
      c.fillRect(-r * 0.09, -r * 0.92, r * 0.18, r * 0.4);
      c.restore();
    }
    const g = c.createRadialGradient(-r * 0.22, -r * 0.22, r * 0.05, 0, 0, r * 0.66);
    g.addColorStop(0, '#8a8c9c');
    g.addColorStop(1, '#202028');
    c.fillStyle = g;
    c.strokeStyle = '#d9dbe8';
    c.lineWidth = r * 0.07;
    c.beginPath();
    c.arc(0, 0, r * 0.62, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.fillStyle = '#ff3b30';
    c.beginPath();
    c.arc(0, 0, r * 0.2, 0, Math.PI * 2);
    c.fill();
  });

function drawBucket(c: CanvasRenderingContext2D, x: number, hit: boolean) {
  const top = BUCKET_Y;
  const w = BUCKET_HALF;
  c.fillStyle = hit ? '#7a2b1f' : '#4a90d9';
  c.strokeStyle = hit ? '#3d120b' : '#1f4f86';
  c.lineWidth = 10;
  c.beginPath();
  c.moveTo(x - w, top);
  c.lineTo(x + w, top);
  c.lineTo(x + w * 0.78, top + BUCKET_H);
  c.lineTo(x - w * 0.78, top + BUCKET_H);
  c.closePath();
  c.fill();
  c.stroke();
  // Rim and bands.
  c.fillStyle = hit ? '#5a1d14' : '#8cc0f2';
  c.fillRect(x - w - 8, top - 10, 2 * w + 16, 20);
  c.strokeStyle = hit ? '#3d120b' : '#2e6db0';
  c.lineWidth = 6;
  c.beginPath();
  c.moveTo(x - w * 0.9, top + BUCKET_H * 0.45);
  c.lineTo(x + w * 0.9, top + BUCKET_H * 0.45);
  c.stroke();
}

interface Pop {
  x: number;
  y: number;
  at: number;
}

/** The game on a canvas. Without `play` it just shows the rain. */
export function CatchField({ settings, goal, seed, clock, play }: { settings: CatchSettings; goal: number; seed: string; clock: CatchClock; play?: Play }) {
  const t = useT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const clockRef = useRef(clock);
  clockRef.current = clock;
  const playRef = useRef(play);
  playRef.current = play;
  const [hud, setHud] = useState({ coins: 0, over: false, mine: false, started: false });
  const target = useRef(FIELD_W / 2);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const ctx = el.getContext('2d')!;
    const watching = !playRef.current;
    const sim = new CatchSim(settings, seed, watching);
    const moves: number[] = [];
    const key = playRef.current?.storageKey;
    // Carry on after a reload: replay what was already played.
    if (key) {
      try {
        const saved = JSON.parse(sessionStorage.getItem(key) ?? '[]') as unknown;
        if (Array.isArray(saved))
          for (const m of saved) {
            if (typeof m !== 'number' || sim.over) break;
            sim.step(m);
            moves.push(m);
          }
        if (moves.length) target.current = sim.bucket;
      } catch {
        /* no storage: start afresh */
      }
    }
    const save = () => {
      if (!key) return;
      try {
        sessionStorage.setItem(key, JSON.stringify(moves));
      } catch {
        /* full or blocked: a reload just starts over */
      }
    };
    let ended = false;
    const end = () => {
      if (ended || watching) return;
      ended = true;
      save();
      navigator.vibrate?.(sim.mine ? [80, 40, 160] : 60);
      playRef.current?.onEnd({ ...sim.outcome(), moves });
    };
    if (sim.over) end();

    // Sprites at the canvas's pixel scale.
    let scale = 1;
    let coin = coinSprite(2 * ITEM_R);
    let mine = mineSprite(2 * ITEM_R);
    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      el.width = Math.round(el.clientWidth * dpr);
      el.height = Math.round(el.clientHeight * dpr);
      scale = el.width / FIELD_W;
      coin = coinSprite(2 * ITEM_R * scale);
      mine = mineSprite(2 * ITEM_R * scale);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);

    const pops: Pop[] = [];
    let boomAt: number | null = null;
    let lastCoins = sim.coins;
    let hudKey = '';

    const frame = () => {
      const c = clockRef.current;
      const at = c.pausedAt ?? c.now();
      const since = c.startAt === null ? -1 : at - c.startAt;
      const want = since < 0 ? 0 : Math.min(sim.total, Math.floor(since / TICK_MS));
      while (sim.tick < want && !sim.over) {
        const m = Math.round(Math.min(FIELD_W, Math.max(0, target.current)));
        sim.step(m);
        moves.push(m);
        if (moves.length % 25 === 0) save();
      }
      const wall = performance.now();
      if (sim.coins > lastCoins) {
        for (const it of sim.items) if (it.caught && !it.mine) pops.push({ x: it.x, y: BUCKET_Y - 40, at: wall });
        lastCoins = sim.coins;
      }
      if (sim.mine && boomAt === null) boomAt = wall;
      if (sim.over) end();
      // Between ticks: draw where things are heading (they fall at a constant speed).
      const alpha = sim.over || since < 0 ? 0 : Math.min(1, Math.max(0, since / TICK_MS - sim.tick));

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, el.width, el.height);
      const shake = boomAt !== null && wall - boomAt < 500 ? (1 - (wall - boomAt) / 500) * 18 * scale : 0;
      ctx.setTransform(scale, 0, 0, scale, shake ? (Math.random() - 0.5) * shake : 0, shake ? (Math.random() - 0.5) * shake : 0);
      for (const it of sim.items) {
        if (it.caught) continue;
        const y = it.y + it.v * alpha;
        ctx.drawImage(it.mine ? mine : coin, it.x - ITEM_R, y - ITEM_R, 2 * ITEM_R, 2 * ITEM_R);
      }
      if (!watching) {
        // Where the next tick will put it, so it lines up with the falling things.
        const ahead = sim.over ? 0 : Math.max(-BUCKET_STEP, Math.min(BUCKET_STEP, Math.min(FIELD_W - BUCKET_HALF, Math.max(BUCKET_HALF, target.current)) - sim.bucket));
        const bx = sim.bucket + ahead * alpha;
        drawBucket(ctx, bx, sim.mine);
        if (boomAt !== null) {
          const k = Math.min(1, (wall - boomAt) / 700);
          ctx.globalAlpha = 1 - k;
          for (const [r, col] of [
            [260, '#ffcc00'],
            [180, '#ff7a00'],
            [100, '#ff2d00'],
          ] as const) {
            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.arc(sim.bucket, BUCKET_Y, r * (0.4 + k), 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.globalAlpha = 1;
        }
      }
      ctx.font = `bold 60px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      for (let i = pops.length - 1; i >= 0; i--) {
        const k = (wall - pops[i].at) / 600;
        if (k >= 1) {
          pops.splice(i, 1);
          continue;
        }
        ctx.globalAlpha = 1 - k;
        ctx.fillStyle = GOLD[1];
        ctx.fillText('+1', pops[i].x, pops[i].y - k * 120);
      }
      ctx.globalAlpha = 1;
      const next = `${sim.coins}|${sim.over}|${sim.mine}|${since >= 0}`;
      if (next !== hudKey) {
        hudKey = next;
        setHud({ coins: sim.coins, over: sim.over, mine: sim.mine, started: since >= 0 });
      }
    };
    // The game's clock is the server's: it must keep being played where frames are held back.
    const stopFrames = frameLoop(frame, 2 * TICK_MS);

    // Arrow keys / A–D on a computer.
    const held = new Set<string>();
    const keyTimer = setInterval(() => {
      const dir = (held.has('ArrowRight') || held.has('d') ? 1 : 0) - (held.has('ArrowLeft') || held.has('a') ? 1 : 0);
      if (dir) target.current = Math.min(FIELD_W, Math.max(0, sim.bucket + dir * BUCKET_STEP * 2));
    }, TICK_MS / 2);
    const down = (e: KeyboardEvent) => {
      if (watching || !['ArrowLeft', 'ArrowRight', 'a', 'd'].includes(e.key)) return;
      e.preventDefault();
      held.add(e.key);
    };
    const up = (e: KeyboardEvent) => {
      held.delete(e.key);
      if (!held.size) target.current = sim.bucket;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      stopFrames();
      ro.disconnect();
      clearInterval(keyTimer);
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      if (!ended) save();
    };
  }, [seed, settings.timeLimitSec, settings.coins, settings.mines, settings.speed, !play]);

  const aim = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!play) return;
    const r = e.currentTarget.getBoundingClientRect();
    target.current = ((e.clientX - r.left) / r.width) * FIELD_W;
  };
  const counting = clock.startAt !== null && !hud.started;
  // Phones: bring the whole field into view (the question header may push it down).
  useEffect(() => {
    if (play) canvas.current?.scrollIntoView({ block: 'nearest' });
  }, [!play]);
  return (
    <div className={`catch-field ${play ? 'playing' : 'watching'}`}>
      <canvas
        ref={canvas}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          aim(e);
        }}
        onPointerMove={aim}
        aria-label={t('type_catch')}
      />
      {play && (
        <div className={`catch-hud ${hud.coins >= goal ? 'reached' : ''}`} aria-live="polite">
          🪙 {hud.coins}
          <span className="catch-goal"> / {goal}</span>
        </div>
      )}
      {counting && (
        <div className="catch-banner">
          {t(play ? 'catch_ready' : 'catch_watch')}
          {play && <small>{t('live_catch_hint')}</small>}
        </div>
      )}
      {hud.over && play && <div className="catch-banner">{hud.mine ? `💥 ${t('catch_boom')}` : `⏱ ${t('catch_time')}`}</div>}
    </div>
  );
}
