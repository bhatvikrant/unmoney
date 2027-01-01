import { useRef } from "react";

/**
 * Keeps the page where it is while what is under the chart changes length: a shorter list would pull a scrolled page
 * up, and the chart out from under the finger. Put `ref` on what holds the page, and call `hold` before the change.
 */
export function useHoldScroll() {
  const ref = useRef<HTMLDivElement>(null);
  const hold = () => {
    const el = ref.current;
    const box = el?.closest("aside") ?? document.scrollingElement;
    if (!el || !box) return;
    el.style.minHeight = box.scrollTop > 0 ? `${el.offsetHeight - (box.scrollHeight - box.scrollTop - box.clientHeight)}px` : "";
  };
  return { ref, hold };
}
