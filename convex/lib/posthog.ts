/**
 * Server errors to PostHog's error tracking, from actions (they can fetch; queries and mutations cannot).
 * Convex's own exception reporting needs its Pro plan, so the catch blocks that matter report here.
 *
 * Off unless POSTHOG_KEY is set on the deployment:
 *   npx convex env set POSTHOG_KEY phc_...
 *   npx convex env set POSTHOG_HOST https://eu.i.posthog.com   # only for an EU project; US is the default
 *
 * Never throws and never waits more than a few seconds: a report failing must not fail the action.
 * `context` holds kinds and names, never mail, amounts or tokens.
 */
/** V8 stack lines ("at fn (file:line:col)" or "at file:line:col") as PostHog's raw frames, outermost call first. */
export function framesOf(stack: string) {
  const frames = [];
  for (const line of stack.split("\n")) {
    const m = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line);
    if (!m) continue;
    const [, fn, filename, lineno, colno] = m;
    frames.push({
      platform: "node:javascript",
      filename,
      function: fn && fn !== "<anonymous>" ? fn : "?",
      lineno: Number(lineno),
      colno: Number(colno),
      in_app: !filename.includes("node_modules") && !filename.startsWith("node:"),
    });
  }
  return frames.reverse();
}

export async function reportServerError(
  where: string,
  error: unknown,
  context: Record<string, string | number | boolean | undefined> = {},
): Promise<void> {
  const key = process.env.POSTHOG_KEY;
  if (!key) return;
  const host = (process.env.POSTHOG_HOST ?? "https://us.i.posthog.com").replace(/\/$/, "");
  const e = error instanceof Error ? error : new Error(String(error));
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 3000);
  try {
    await fetch(`${host}/i/v0/e/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: abort.signal,
      body: JSON.stringify({
        api_key: key,
        event: "$exception",
        // never whose request it was: usage reports are opt-in (src/lib/analytics.ts), and the server cannot see that choice
        distinct_id: "convex-server",
        properties: {
          // the shape PostHog's own SDKs send (@posthog/core error-properties-builder)
          $exception_list: [{
            type: e.name || "Error",
            value: e.message,
            mechanism: { type: "generic", handled: true, synthetic: !(error instanceof Error), exception_id: 0 },
            ...(e.stack ? { stacktrace: { type: "raw", frames: framesOf(e.stack) } } : {}),
          }],
          $exception_level: "error",
          source: "convex",
          where,
          stack: e.stack,
          $process_person_profile: false,
          ...context,
        },
      }),
    });
  } catch {
    // reporting is best effort
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ask PostHog to delete what it holds about a user: the person, their events and any recordings from when
 * there were some. Needs a personal API key (phx_...) that may write persons and session recordings:
 *   npx convex env set POSTHOG_PERSONAL_API_KEY phx_...
 *   npx convex env set POSTHOG_PROJECT_ID 12345
 * Returns false when those are not set; throws when PostHog did not take the request.
 */
export async function deletePerson(userId: string): Promise<boolean> {
  const key = process.env.POSTHOG_PERSONAL_API_KEY;
  const project = process.env.POSTHOG_PROJECT_ID;
  if (!key || !project) return false;
  // the API lives on the app's host, not the one events go to
  const host = (process.env.POSTHOG_HOST ?? "https://us.i.posthog.com").replace(/\/$/, "").replace(".i.posthog.com", ".posthog.com");
  const res = await fetch(`${host}/api/projects/${encodeURIComponent(project)}/persons/bulk_delete/`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({ distinct_ids: [userId], delete_events: true, delete_recordings: true }),
  });
  if (!res.ok) throw new Error(`PostHog answered ${res.status}`);
  // it accepts the request and lists what failed inside
  const { deletion_errors: failed } = (await res.json()) as { deletion_errors?: unknown[] };
  if (failed?.length) throw new Error("PostHog could not delete everything");
  return true;
}
