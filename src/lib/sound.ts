import { useSyncExternalStore } from "react";

/**
 * UI sounds. The clicks (tick, pop, tock, thunk) are recordings played by the `button-sounds`
 * package from /sounds; the longer cues (flutter, ding, bell) are generated with the Web Audio API.
 *
 * Rules: a sound only ever follows something the person just did (a tap, a swipe), never a page
 * load or a sync. Everything plays quietly, and ticks are rate-limited so a fast scrub stays a
 * patter rather than a buzz. One switch turns all of it off (Preferences › Sounds); it is kept per
 * device, since whether a phone should make noise is a property of the phone. On iPhone the ringer
 * switch also silences Web Audio. Where the browser supports it, each sound also gives a short
 * vibration (Android; iOS Safari has no vibration API).
 */

export type SoundName =
  "tick" | "pop" | "tock" | "thunk" | "flutter" | "ding" | "bell";

const KEY = "sounds";
const listeners = new Set<() => void>();

function readEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

let enabled = typeof window === "undefined" ? false : readEnabled();

export function setSoundsEnabled(on: boolean) {
  enabled = on;
  if (on) loadClicks();
  try {
    localStorage.setItem(KEY, on ? "on" : "off");
  } catch {
    // private mode: the choice lasts for this visit
  }
  listeners.forEach((l) => l());
}

/** Whether UI sounds are on, for the settings switch. */
export function useSoundsEnabled(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => enabled,
    () => false,
  );
}

// Recorded clicks: [file in /sounds, which half of the press/release pair, volume]. Each file holds
// several takes and the package picks one at random, so a repeated click never sounds identical.
const CLICKS = {
  tick: ["sd-clicky", "press", 0.25],
  tock: ["uhk-soft", "press", 0.4],
  pop: ["uhk-soft", "release", 0.4],
  thunk: ["low-thumps", "press", 0.5],
} as const;
type Click = keyof typeof CLICKS;

type Lib = typeof import("button-sounds");
let lib: Lib | undefined;
let loading = false;

/** Fetches the package, howler and the recordings, none of which are in the main bundle. */
function loadClicks() {
  if (loading) return;
  loading = true;
  import("button-sounds")
    .then((m) => {
      m.setPath("/sounds");
      new Set(Object.values(CLICKS).map((c) => c[0])).forEach((f) => m.load(f));
      lib = m;
    })
    .catch(() => {
      loading = false; // offline or a stale deploy: try again on the next click
    });
}

function click(name: Click, delay: number) {
  if (!lib) return loadClicks(); // not here yet: skip this click rather than play it late
  const [file, half, volume] = CLICKS[name];
  const go = () => lib?.[half](file, { volume });
  if (delay) window.setTimeout(go, delay * 1000);
  else go();
}

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let lastTick = 0;

function audio(): { c: AudioContext; out: GainNode } | null {
  if (typeof window === "undefined") return null;
  const AC =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AC) return null;
  if (!ctx) {
    try {
      ctx = new AC();
    } catch {
      return null;
    }
    master = ctx.createGain();
    // about 24 dB under full scale with the per-sound peaks below
    master.gain.value = 0.32;
    master.connect(ctx.destination);
  }
  if (ctx.state === "suspended") void ctx.resume().catch(() => {});
  return { c: ctx, out: master! };
}

function envelope(
  g: GainNode,
  t: number,
  attack: number,
  peak: number,
  decay: number,
) {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
}

function tone(
  f0: number,
  f1: number,
  dur: number,
  peak: number,
  type: OscillatorType = "sine",
  at = 0,
) {
  const a = audio();
  if (!a) return;
  const t = a.c.currentTime + at;
  const o = a.c.createOscillator();
  const g = a.c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  envelope(g, t, 0.004, peak, dur);
  o.connect(g).connect(a.out);
  o.start(t);
  o.stop(t + dur + 0.05);
}

let noiseBuffer: AudioBuffer | null = null;
function noise(
  dur: number,
  peak: number,
  freq: number,
  q = 1,
  type: BiquadFilterType = "bandpass",
  at = 0,
) {
  const a = audio();
  if (!a) return;
  if (!noiseBuffer || noiseBuffer.sampleRate !== a.c.sampleRate) {
    const n = Math.ceil(a.c.sampleRate * 0.25);
    noiseBuffer = a.c.createBuffer(1, n, a.c.sampleRate);
    const d = noiseBuffer.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  }
  const t = a.c.currentTime + at;
  const s = a.c.createBufferSource();
  const f = a.c.createBiquadFilter();
  const g = a.c.createGain();
  s.buffer = noiseBuffer;
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  envelope(g, t, 0.002, peak, dur);
  s.connect(f).connect(g).connect(a.out);
  s.start(t);
  s.stop(t + dur + 0.05);
}

function vibrate(ms: number) {
  try {
    navigator.vibrate?.(ms);
  } catch {
    // not allowed here
  }
}

const SOUNDS: Record<Exclude<SoundName, Click>, (at: number) => void> = {
  // paper bills, then a soft landing. The caller follows it with "ding" or "bell".
  flutter: (at) => {
    for (let i = 0; i < 7; i++)
      noise(
        0.03,
        0.28,
        2600 + Math.random() * 1800,
        3,
        "bandpass",
        at + i * 0.05 + Math.random() * 0.015,
      );
    tone(160, 70, 0.16, 0.8, "sine", at + 0.38);
  },
  ding: (at) => {
    tone(1760, 1760, 0.55, 0.22, "sine", at);
    tone(2640, 2640, 0.35, 0.08, "sine", at);
  },
  bell: (at) => {
    const f = 2093;
    tone(f, f, 0.9, 0.25, "sine", at);
    tone(f * 2.76, f * 2.76, 0.45, 0.08, "sine", at);
    tone(f * 5.4, f * 5.4, 0.2, 0.04, "sine", at);
    tone(f * 0.5, f * 0.5, 0.3, 0.06, "sine", at);
  },
};

const HAPTIC: Partial<Record<SoundName, number>> = {
  tick: 4,
  pop: 6,
  thunk: 15,
  flutter: 8,
  bell: 12,
};

/**
 * Plays a UI sound, `delay` seconds from now. Ticks closer together than 35ms are dropped.
 * Does nothing when sounds are off or the browser has no Web Audio.
 */
export function play(name: SoundName, delay = 0) {
  if (!enabled) return;
  if (name === "tick" && delay === 0) {
    const now = performance.now();
    if (now - lastTick < 35) return;
    lastTick = now;
  }
  try {
    if (name in CLICKS) click(name as Click, delay);
    else {
      SOUNDS[name as Exclude<SoundName, Click>](delay);
      sleepSoon(delay);
    }
  } catch {
    // an audio graph error must never break the action that triggered it
  }
  const ms = HAPTIC[name];
  if (ms && delay === 0) vibrate(ms);
}

// A running AudioContext keeps the device's audio thread busy (CPU and battery) even in silence.
// Suspend it once the last sound has had time to finish; play() resumes it.
let idleTimer = 0;
function sleepSoon(delay: number) {
  window.clearTimeout(idleTimer);
  idleTimer = window.setTimeout(
    () => {
      if (ctx?.state === "running") void ctx.suspend().catch(() => {});
    },
    (delay + 2.5) * 1000,
  );
}

/** A run of quiet ticks, one per changed digit, as a rolling number settles. */
export function playTicks(count: number, start = 0.06, gap = 0.045) {
  for (let i = 0; i < Math.min(count, 6); i++) play("tick", start + i * gap);
}

// iOS lets audio start only inside a tap. Create the context on the first one, so a sound that
// plays after an awaited step (a confirmation, a save) can still be heard; once started inside a
// tap it can be resumed later without one. It is suspended again when idle (sleepSoon).
if (typeof window !== "undefined") {
  const unlock = () => {
    if (!enabled || ctx) return;
    audio();
    sleepSoon(0);
  };
  window.addEventListener("pointerdown", unlock, {
    capture: true,
    passive: true,
  });
  // The recordings load once the page is idle, so they are decoded before the first tap.
  const warm = () => {
    if (enabled) loadClicks();
  };
  if (window.requestIdleCallback) window.requestIdleCallback(warm, { timeout: 4000 });
  else window.setTimeout(warm, 1500); // Safari
}
