// Presenter sound effects and lobby music, synthesised with Web Audio (no
// audio files to ship or license, but for the anthem: a public domain recording
// by the United States Navy Band). Browsers only allow audio after a user
// gesture, so the presenter calls unlockAudio() on the first click or key.
import { useSyncExternalStore } from 'react';
import anthemUrl from '../assets/anthem-es.mp3';

const KEY = 'daerosquiz.sound';

let enabled = (() => {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
})();
let ctx: AudioContext | null = null;
let master: GainNode | null = null;

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

function audio(): AudioContext | null {
  if (!enabled) return null;
  if (!ctx) {
    const AC = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.6;
    master.connect(ctx.destination);
    ctx.onstatechange = notify;
  }
  if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
  return ctx;
}

/** Call from a click/keydown handler: creates or resumes the audio context. */
export const unlockAudio = () => void audio();

export function setSoundOn(on: boolean): void {
  enabled = on;
  try {
    localStorage.setItem(KEY, on ? 'on' : 'off');
  } catch {
    /* not remembered */
  }
  if (on) audio();
  else {
    stopMusic();
    stopAnthem();
  }
  notify();
}

/** { on, blocked }: blocked = sound is on but the browser hasn't allowed audio yet. */
export function useSound(): { on: boolean; blocked: boolean } {
  const snap = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => `${enabled}|${!ctx || ctx.state !== 'running'}`,
  );
  const [on, blocked] = snap.split('|');
  return { on: on === 'true', blocked: on === 'true' && blocked === 'true' };
}

function note(freq: number, at: number, dur: number, { type = 'triangle', gain = 0.2 }: { type?: OscillatorType; gain?: number } = {}): void {
  const c = ctx!;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.value = freq;
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(gain, at + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  o.connect(g).connect(master!);
  o.start(at);
  o.stop(at + dur + 0.05);
}

let hiss: AudioBuffer | null = null;
/** A burst of noise around `freq`: sparks, the blast. */
function noise(freq: number, at: number, dur: number, gain: number, type: BiquadFilterType = 'bandpass'): void {
  const c = ctx!;
  if (!hiss) {
    hiss = c.createBuffer(1, c.sampleRate, c.sampleRate);
    const d = hiss.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const s = c.createBufferSource();
  const f = c.createBiquadFilter();
  const g = c.createGain();
  s.buffer = hiss;
  s.loop = true;
  f.type = type;
  f.frequency.value = freq;
  g.gain.setValueAtTime(gain, at);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  s.connect(f).connect(g).connect(master!);
  s.start(at, Math.random() * 0.9);
  s.stop(at + dur + 0.05);
}

const play = (fn: (t: number) => void) => {
  const c = audio();
  if (c && c.state === 'running') fn(c.currentTime + 0.01);
};

const C5 = 523.25, E5 = 659.25, G5 = 783.99, C6 = 1046.5;

export const sfx = {
  /** A player joined the lobby. */
  join: () => play((t) => {
    note(880, t, 0.08);
    note(1320, t + 0.06, 0.12);
  }),
  /** Question shown (reading time starts). */
  question: () => play((t) => {
    note(392, t, 0.25, { type: 'sine', gain: 0.18 });
    note(587.33, t + 0.1, 0.35, { type: 'sine', gain: 0.14 });
  }),
  /** Answers unlocked. */
  open: () => play((t) => [C5, E5, G5, C6].forEach((f, i) => note(f, t + i * 0.06, 0.16, { type: 'square', gain: 0.06 }))),
  /** Last seconds of the timer; `last` = the final second. */
  tick: (last: boolean) => play((t) => note(last ? 1568 : 1046.5, t, 0.05, { type: 'sine', gain: 0.18 })),
  /** Answer revealed. */
  reveal: () => play((t) => {
    note(E5, t, 0.7, { type: 'sine', gain: 0.25 });
    note(987.77, t, 0.9, { type: 'sine', gain: 0.14 });
    note(1318.5, t + 0.08, 1.0, { type: 'sine', gain: 0.1 });
  }),
  /** Leaderboard slides in. */
  leaderboard: () => play((t) => [392, 440, 493.88, C5, 587.33, E5].forEach((f, i) => note(f, t + i * 0.05, 0.12, { gain: 0.12 }))),
  /** Someone buzzed in (Buzz in). */
  buzz: () => play((t) => {
    note(220, t, 0.35, { type: 'square', gain: 0.1 });
    note(330, t, 0.35, { type: 'square', gain: 0.06 });
  }),
  /** Someone locked in a number (The price is right): the same whoever it was. */
  lock: () => play((t) => {
    note(1174.66, t, 0.07, { type: 'square', gain: 0.09 });
    note(1760, t + 0.07, 0.22, { type: 'square', gain: 0.08 });
  }),
  /** A buzzed answer was wrong: the question goes on. */
  wrong: () => play((t) => {
    note(311.13, t, 0.18, { type: 'sawtooth', gain: 0.07 });
    note(233.08, t + 0.16, 0.3, { type: 'sawtooth', gain: 0.07 });
  }),
  /** The bomb's fuse: a tick over the spark's hiss. `heat` 0 = just lit, 1 = the spark is inside the bomb. */
  fuse: (heat: number, tock: boolean) => play((t) => {
    note((tock ? 740 : 880) * (1 + heat * 0.4), t, 0.05, { type: 'square', gain: 0.05 + heat * 0.06 });
    noise(5200 - heat * 1800, t, 0.12 + heat * 0.1, 0.03 + heat * 0.07);
    if (tock && heat > 0.4) note(98, t, 0.16, { type: 'triangle', gain: 0.35 * heat });
  }),
  /** The spark is inside the bomb: lub-dub. */
  heartbeat: () => play((t) => {
    [0, 0.2].forEach((d, i) => {
      note(i ? 62 : 72, t + d, 0.22, { type: 'sine', gain: 0.75 });
      note(i ? 124 : 144, t + d, 0.12, { type: 'triangle', gain: 0.3 });
    });
  }),
  /** The bomb moves on to another team. */
  pass: () => play((t) => [523.25, 659.25, 880].forEach((f, i) => note(f, t + i * 0.07, 0.12, { type: 'square', gain: 0.07 }))),
  /** The bomb goes off. */
  boom: () => play((t) => {
    noise(900, t, 1.6, 0.9, 'lowpass');
    noise(3000, t, 0.25, 0.4);
    [110, 73.42, 55, 41.2].forEach((f, i) => note(f, t + i * 0.05, 1.3 - i * 0.1, { type: 'sawtooth', gain: 0.2 }));
    [92.5, 61.74, 46.25].forEach((f, i) => note(f, t + 0.03 + i * 0.09, 1, { type: 'square', gain: 0.12 }));
  }),
  /** Winner revealed on the podium. */
  fanfare: () => play((t) => {
    [392, C5, E5].forEach((f, i) => note(f, t + i * 0.12, 0.14, { type: 'square', gain: 0.07 }));
    [C5, E5, G5, C6].forEach((f) => note(f, t + 0.4, 1.4, { gain: 0.1 }));
  }),
};

// ---- the Spanish anthem, for a right answer (Buzz in's `anthem`).
let anthemFile: Promise<ArrayBuffer> | null = null;
let anthem: { source: AudioBufferSourceNode; gain: GainNode } | null = null;
/** Goes up with every start and stop, so one still loading knows it's no longer wanted. */
let anthemRun = 0;

/** Fetch it ahead of time, so it starts with the reveal. */
export function loadAnthem(): Promise<ArrayBuffer> {
  anthemFile ??= fetch(anthemUrl)
    .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`anthem: ${r.status}`))))
    .catch((e) => {
      anthemFile = null; // try again next time
      throw e;
    });
  return anthemFile;
}

export async function playAnthem(): Promise<void> {
  stopAnthem();
  const run = anthemRun;
  const c = audio();
  if (!c) return;
  try {
    // A copy: decoding takes the buffer away.
    const buffer = await c.decodeAudioData((await loadAnthem()).slice(0));
    if (run !== anthemRun || c.state !== 'running') return;
    const source = c.createBufferSource();
    const gain = c.createGain();
    source.buffer = buffer;
    source.connect(gain).connect(master!);
    source.start();
    anthem = { source, gain };
  } catch {
    if (run === anthemRun) sfx.reveal();
  }
}

/** Fades out, so moving on doesn't cut it dead. */
export function stopAnthem(): void {
  anthemRun++;
  if (!anthem || !ctx) return;
  const { source, gain } = anthem;
  anthem = null;
  gain.gain.setValueAtTime(1, ctx.currentTime);
  gain.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.6);
  source.stop(ctx.currentTime + 0.6);
}

// ---- lobby music: a soft arpeggio over C – Am – F – G, scheduled ahead in small chunks.
const CHORDS = [
  [261.63, 329.63, 392.0],
  [220.0, 261.63, 329.63],
  [174.61, 220.0, 261.63],
  [196.0, 246.94, 293.66],
];
const ARP = [0, 1, 2, 1, 0, 1, 2, 1];
const EIGHTH = 60 / 112 / 2;
let musicTimer: number | null = null;
let nextAt = 0;
let step = 0;

function scheduleMusic(): void {
  const c = ctx;
  if (!c || !enabled) return stopMusic();
  if (c.state !== 'running') {
    nextAt = c.currentTime + 0.1;
    return;
  }
  while (nextAt < c.currentTime + 0.3) {
    const chord = CHORDS[Math.floor(step / 8) % CHORDS.length];
    const i = step % 8;
    note(chord[ARP[i]] * 2, nextAt, 0.3, { type: 'sine', gain: 0.035 });
    if (i % 4 === 0) note(chord[0] / 2, nextAt, 0.6, { gain: 0.06 });
    nextAt += EIGHTH;
    step++;
  }
}

export function startMusic(): void {
  if (musicTimer !== null) return;
  const c = audio();
  if (!c) return;
  nextAt = c.currentTime + 0.1;
  step = 0;
  musicTimer = window.setInterval(scheduleMusic, 100);
}

export function stopMusic(): void {
  if (musicTimer !== null) clearInterval(musicTimer);
  musicTimer = null;
}
