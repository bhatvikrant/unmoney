import { useState } from "react";

/**
 * One run at a time: while `fn` is still going, another call does nothing. The flag here is what stops the
 * second call; `onBusy` only reports it (state reaches the button a render later, too late for a double tap).
 */
export function oneAtATime(onBusy: (busy: boolean) => void = () => {}) {
  let running = false;
  return async (fn: () => unknown) => {
    if (running) return;
    running = true;
    onBusy(true);
    try { await fn(); } finally { running = false; onBusy(false); }
  };
}

/**
 * For a Save button: `const [saving, once] = useOnce()`, then `once(save)` and `disabled={saving}`. A second
 * tap, or Enter while the first save is still being written, would otherwise save the same thing twice.
 */
export function useOnce() {
  const [busy, setBusy] = useState(false);
  const [once] = useState(() => oneAtATime(setBusy));
  return [busy, once] as const;
}
