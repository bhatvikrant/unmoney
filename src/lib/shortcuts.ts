import { useEffect, useLayoutEffect, useRef, type TouchEvent } from "react";

const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));
// Whether focus was last moved with Tab rather than by a click or a tap. (:focus-visible cannot tell: Chrome
// turns it on for a clicked button as soon as any key is pressed.)
let tabbed = false;
if (typeof window !== "undefined") {
  window.addEventListener("keydown", (e) => { if (e.key === "Tab") tabbed = true; }, true);
  window.addEventListener("pointerdown", () => { tabbed = false; }, true);
}
/**
 * Enter or Space on a button, link or checkbox reached with Tab presses that control: a screen's shortcut
 * never takes the key from it. One that only holds focus from a click leaves the key to the screen, so Space
 * still pauses the recap after a click on its Next button.
 */
const pressing = (e: KeyboardEvent) =>
  (e.key === "Enter" || e.key === " ") && tabbed && e.target instanceof HTMLElement && !!e.target.closest('a[href], button, summary, [role="button"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="option"]');

/**
 * Single-key shortcuts for a screen: { n: newEntry, ArrowLeft: prev, … }. Ignored while typing,
 * with a modifier held, or while a dialog or sheet is open (it has the keyboard then).
 */
export function useShortcuts(keys: Record<string, () => void>, enabled = true) {
  const ref = useRef(keys);
  useLayoutEffect(() => { ref.current = keys; });
  useEffect(() => {
    if (!enabled) return;
    const h = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || pressing(e)) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      const fn = ref.current[e.key];
      if (!fn) return;
      e.preventDefault();
      fn();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [enabled]);
}

/**
 * Touch handlers for a horizontal swipe: left calls onLeft (next), right calls onRight (previous).
 * A swipe that starts on a swipe-to-delete row is that row's: a left swipe opens it, and a right
 * swipe on an open row closes it. A right swipe on a closed row still counts. `onRowTook` hears
 * about a left swipe that would have been "next" but went to a row.
 */
function* ancestors(el: HTMLElement | null) {
  for (; el && el !== document.body; el = el.parentElement) yield el;
}

export function useSwipe(onLeft: () => void, onRight: () => void, enabled = true, onRowTook?: () => void) {
  const start = useRef<{ x: number; y: number; row?: string } | null>(null);
  return {
    onTouchStart: (e: TouchEvent) => {
      const target = e.target as HTMLElement;
      // a swipe that starts in something that scrolls sideways (the tab strip, a wide table) is that thing's
      const sideways = [...ancestors(target)].some((el) => el.scrollWidth > el.clientWidth && /auto|scroll/.test(getComputedStyle(el).overflowX));
      const row = sideways ? "open" : target.closest?.("[data-swipe-row]")?.getAttribute("data-swipe-row") ?? undefined;
      start.current = enabled && e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, row } : null;
    },
    onTouchEnd: (e: TouchEvent) => {
      const s = start.current;
      start.current = null;
      if (!s) return;
      const dx = e.changedTouches[0].clientX - s.x;
      const dy = e.changedTouches[0].clientY - s.y;
      // clearly sideways and long enough, so scrolling the list never changes the month
      if (Math.abs(dx) < 70 || Math.abs(dx) < 2 * Math.abs(dy)) return;
      if (s.row && (dx < 0 || s.row === "open")) {
        if (dx < 0 && s.row !== "open") onRowTook?.();
        return;
      }
      if (dx < 0) onLeft(); else onRight();
    },
  };
}
