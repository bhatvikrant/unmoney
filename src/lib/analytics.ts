/**
 * Product analytics and error tracking through PostHog (posthog.com, free tier). Screens are never recorded.
 *
 * Off until the person turns on Usage reports in Preferences, and always without VITE_POSTHOG_KEY. The SDK is
 * fetched after the app has started, in a chunk of its own, so a cold start does not wait for it; what
 * is reported before it arrives is sent once it has.
 *
 * What this is allowed to see, for a money app: which screens are used and what is clicked, never what
 * is on them. Clicks carry no text, query strings (search text, filters) are cut from every URL, and the person is known by their
 * user id alone. Errors carry the message and stack, never a change's arguments.
 */
import type { PostHog, CaptureResult } from "posthog-js";
import { screenKey } from "../../shared/admin";
import { device } from "./device";

const KEY = import.meta.env.VITE_POSTHOG_KEY as string | undefined;
/** Same-origin by default: vercel.json passes /ingest on to PostHog, so ad blockers leave it alone. */
const HOST = (import.meta.env.VITE_POSTHOG_HOST as string | undefined) ?? "/ingest";
/** Where "open in PostHog" links in the toolbar point, as /ingest is not PostHog's own site. */
const UI_HOST = (import.meta.env.VITE_POSTHOG_UI_HOST as string | undefined) ?? "https://us.posthog.com";

let loading: Promise<PostHog | null> | null = null;

/** Whether this build reports anything at all; the switch in Preferences is only shown when it does. */
export const analyticsConfigured = !!KEY;
const ON_KEY = "unmoney:usageReports";
/** The signed-in user. Nothing is loaded or sent before they are known. */
let who: string | null = null;

/** The Preferences switch: kept on this device, for the account that turned it on and no other. */
export function analyticsEnabled(userId: string | null): boolean {
  try { return !!userId && localStorage.getItem(ON_KEY) === userId; } catch { return false; }
}
export function setAnalyticsEnabled(userId: string, on: boolean) {
  who = userId;
  try {
    if (on) localStorage.setItem(ON_KEY, userId);
    else localStorage.removeItem(ON_KEY);
  } catch { /* storage unavailable: nothing can record the yes, so it stays off */ }
  if (!on) return stop();
  void startAnalytics().then((ph) => ph?.opt_in_capturing());
  identifyUser(userId);
}

/** Sends nothing more, and forgets the ids PostHog kept on this device. */
function stop() {
  if (loading) void loading.then((ph) => { ph?.reset(); ph?.opt_out_capturing(); });
  else try { localStorage.removeItem(`ph_${KEY}_posthog`); } catch { /* nothing kept there either */ }
}

/** The URL without its query string or hash: search text and filters live there. */
export function stripQuery(url: string): string {
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
}

const URL_KEY = /(url|referrer)$/i;

function scrub(props: Record<string, unknown> | undefined) {
  if (!props) return;
  for (const [k, v] of Object.entries(props)) {
    if (typeof v === "string" && URL_KEY.test(k)) props[k] = stripQuery(v);
  }
}

/** The path an event happened on, from $pathname or else its URL. */
function pathOf(props: Record<string, unknown>): string | null {
  if (typeof props.$pathname === "string") return props.$pathname;
  if (typeof props.$current_url !== "string") return null;
  try {
    return new URL(props.$current_url, "https://x").pathname;
  } catch {
    return null;
  }
}

/**
 * Every event's URLs lose their query strings, including the ones set on the person, and every event
 * says which screen it was on with ids taken out ("t/:id"), as the superadmin dashboard counts screens.
 */
export function beforeSend(event: CaptureResult | null): CaptureResult | null {
  if (!event) return event;
  const path = event.properties && pathOf(event.properties);
  if (path != null) event.properties.screen = screenKey(path);
  scrub(event.properties);
  scrub(event.$set as Record<string, unknown> | undefined);
  scrub(event.$set_once as Record<string, unknown> | undefined);
  return event;
}

/**
 * Resolved by the first startAnalytics() (main.tsx calls it once the page is idle). Everything reported
 * before then waits on it, so identifying the user right after the first render no longer fetches and
 * parses the SDK (as big as the app's own entry chunk) in the middle of startup.
 */
let begin: () => void = () => {};
const begun = new Promise<void>((r) => { begin = r; });

/** Starts PostHog once, after the first render. Safe to call more than once. */
export function startAnalytics(): Promise<PostHog | null> {
  begin();
  if (!KEY || !analyticsEnabled(who)) return Promise.resolve(null);
  return (loading ??= import("posthog-js").then(({ default: posthog }) => {
    posthog.init(KEY, {
      api_host: HOST,
      ui_host: UI_HOST,
      // a person profile only once signed in (identifyUser); the sign-in screen stays anonymous
      person_profiles: "identified_only",
      // react-router changes the URL without a page load
      capture_pageview: "history_change",
      capture_pageleave: true,
      capture_exceptions: true,
      // localStorage only: no cookie for every request to carry
      persistence: "localStorage",
      respect_dnt: true,
      // clicks are recorded without the clicked element's text or attributes (amounts, payees, notes)
      mask_all_text: true,
      mask_all_element_attributes: true,
      // whatever the project's own settings say
      disable_session_recording: true,
      before_send: beforeSend,
      loaded: (ph) => { ph.register(deviceProperties()); },
    });
    return posthog;
  }).catch(() => null));
}

/**
 * Sent with every event, split the way the superadmin dashboard splits devices: installed app or
 * browser tab, phone/tablet/desktop and the OS (an iPad counts as iOS, where PostHog's $os says macOS).
 */
export function deviceProperties(d = device()) {
  return {
    app_version: import.meta.env.VITE_APP_VERSION ?? "dev",
    display_mode: d.standalone ? "installed" : "browser",
    form_factor: d.formFactor,
    device_os: d.os,
  };
}

function withPostHog(fn: (ph: PostHog) => void) {
  if (!KEY) return;
  void begun.then(startAnalytics).then((ph) => { if (ph) fn(ph); });
}

/** Ties this device's events to the signed-in user, by id only, if they turned Usage reports on here. */
export function identifyUser(userId: string) {
  if (!KEY) return;
  who = userId;
  if (!analyticsEnabled(userId)) return stop();
  withPostHog((ph) => {
    if (who !== userId) return;
    if (ph.get_distinct_id() !== userId) ph.identify(userId);
    // once seen as the installed app, the person counts as having installed it
    if (device().standalone) ph.setPersonProperties(undefined, { installed_app_first_seen: new Date().toISOString() });
  });
}

/** On sign-out: nothing more is sent, and the next person on this device starts with reports off. */
export function resetAnalytics() {
  who = null;
  try { localStorage.removeItem(ON_KEY); } catch { /* nothing kept */ }
  if (KEY) stop();
}

/** A handled error worth knowing about. `context` must hold no ledger data: kinds and names, not values. */
export function reportError(error: unknown, context?: Record<string, string | number | boolean | undefined>) {
  withPostHog((ph) => ph.captureException(error instanceof Error ? error : new Error(String(error)), context));
}

/** A product event. Keep properties to kinds and counts, never amounts, names or notes. */
export function track(event: string, properties?: Record<string, string | number | boolean | undefined>) {
  withPostHog((ph) => ph.capture(event, properties));
}
