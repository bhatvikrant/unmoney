import { useEffect, useRef } from "react";
import { useReducedMotion } from "framer-motion";
import { cn } from "@/lib/utils";

const BAR = 3;
const GAP = 2;
const FADE = 24;

/**
 * A wave that says the microphone is on. It does not follow the voice: that needs a second microphone
 * stream beside the browser's own recogniser, which iPhones handle badly (src/lib/dictation.ts). Show it
 * only while listening. Under reduced motion it stands still.
 *
 * From ElevenLabs UI's Live Waveform ("processing" mode only). MIT License, Copyright (c) 2025 Eleven Labs Inc.
 * https://github.com/elevenlabs/ui
 */
export function ListeningWave({ className }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const reduce = useReducedMotion();
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    let frame = 0;
    let started: number | undefined;
    const draw = (seconds: number) => {
      const { width, height } = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.round(width * dpr), h = Math.round(height * dpr);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = getComputedStyle(canvas).color;
      const count = Math.floor(width / (BAR + GAP));
      const t = seconds * 1.8;
      for (let i = 0; i < count; i++) {
        const at = (i - count / 2) / (count / 2);
        const wave = Math.sin(t * 1.5 + at * 3) * 0.25 + Math.sin(t * 0.8 - at * 2) * 0.2 + Math.cos(t * 2 + at) * 0.15;
        const value = Math.max(0.05, Math.min(1, (0.2 + wave) * (1 - Math.abs(at) * 0.4)));
        const x = i * (BAR + GAP);
        const tall = Math.max(4, value * height * 0.8);
        // the ends fade out
        ctx.globalAlpha = (0.4 + value * 0.6) * Math.min(1, (x + BAR) / FADE, (width - x) / FADE);
        ctx.beginPath();
        ctx.roundRect(x, (height - tall) / 2, BAR, tall, BAR / 2);
        ctx.fill();
      }
    };
    if (reduce) {
      const still = new ResizeObserver(() => draw(0));
      still.observe(canvas);
      return () => still.disconnect();
    }
    const step = (now: number) => { started ??= now; draw((now - started) / 1000); frame = requestAnimationFrame(step); };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [reduce]);
  return <canvas ref={ref} aria-hidden className={cn("block h-8 w-full", className)} />;
}
