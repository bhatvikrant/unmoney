import { useLayoutEffect, type RefObject } from "react";

/** The rise itself (index.css, `.settle-row`), and the longest stagger, however many rows show. */
// a month change happens many times a day: the whole rise stays under 400ms
const RISE_MS = 240;
const SPREAD_MS = 150;

// The key whose rows last finished rising: a list that comes back showing the same thing (the
// page was left and returned to) just shows.
// shortcut: one memory for every list, enough while only the transactions list passes a key; key it per list when a second one does
let risen: unknown;

/**
 * When `key` changes (a list first shows, or shows a new month), the rows of the list in `ref` that
 * are on screen rise into place, a beat apart: a phone gets its 10 or so, a desktop its 25 or 30,
 * and rows below the fold just show. The stagger shrinks with the count, so the whole rise takes
 * the same time on any screen. A list that mounts again with the key that last rose doesn't repeat it.
 *
 * It works on the DOM directly, before the first paint: one read of the rows' positions, then a
 * class and a delay on each, removed once they have landed. No React state, so no re-render of
 * the list. `rows` selects the row elements inside `ref`. Off with reduced motion.
 */
export function useSettleIn(
  ref: RefObject<HTMLElement | null>,
  rows: string,
  key: unknown,
) {
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || key === undefined || key === false || key === risen) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const bottom = window.innerHeight;
    const shown: HTMLElement[] = [];
    for (const el of root.querySelectorAll<HTMLElement>(rows)) {
      const r = el.getBoundingClientRect();
      if (r.top >= bottom) break;
      if (r.bottom > 0) shown.push(el);
    }
    if (shown.length === 0) return;
    const step = Math.min(30, SPREAD_MS / shown.length);
    shown.forEach((el, i) => {
      el.style.setProperty("--settle-delay", `${Math.round(i * step)}ms`);
      el.classList.add("settle-row");
    });
    const land = () => {
      for (const el of shown) {
        el.classList.remove("settle-row");
        el.style.removeProperty("--settle-delay");
      }
    };
    // remembered once landed, not at the start: StrictMode runs this effect twice on mount
    const t = window.setTimeout(() => { land(); risen = key; }, RISE_MS + SPREAD_MS + 100);
    return () => {
      window.clearTimeout(t);
      land();
    };
    // `rows` is a constant selector at each call site
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}
