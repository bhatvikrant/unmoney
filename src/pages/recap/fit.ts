/**
 * About how wide `text` is at 1em in a card's big number (Geist semibold, tabular, -0.04em tracking),
 * never less than it really is. Num divides the card's width by it, so the number is sized before the
 * first paint, with nothing to measure.
 */
export function emWidth(text: string): number {
  let w = 0;
  for (const ch of text) w += /\d/.test(ch) ? 0.585 : /[\s.,]/.test(ch) ? 0.2 : /[MWmw%₩₪]/.test(ch) ? 0.95 : 0.73;
  return w;
}
