/** Stop using a link this long before it ends, so a photo is not asked for with one that runs out on the way. */
const MARGIN_MS = 60_000;

/** Whether a link still opens from the server. A queued photo's blob: link always does. */
export function linkWorks(url: string | undefined, now = Date.now()): boolean {
  if (!url) return false;
  if (url.startsWith("blob:")) return true;
  const exp = URL.canParse(url) ? Number(new URL(url).searchParams.get("exp")) : 0;
  return exp > now + MARGIN_MS;
}
