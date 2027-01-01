import { beforeEach, expect, it, vi } from "vitest";

const ph = { init: vi.fn(), opt_in_capturing: vi.fn(), opt_out_capturing: vi.fn(), reset: vi.fn(), identify: vi.fn(), capture: vi.fn(), captureException: vi.fn(), get_distinct_id: () => "anon", setPersonProperties: vi.fn() };
vi.mock("posthog-js", () => ({ default: ph }));
vi.mock("./device", () => ({ device: () => ({ standalone: false }) }));

const settle = () => new Promise((r) => setTimeout(r, 20));
let kept: Map<string, string>;
let a: typeof import("./analytics");

beforeEach(async () => {
  vi.clearAllMocks();
  vi.resetModules();
  vi.stubEnv("VITE_POSTHOG_KEY", "phc_test");
  kept = new Map();
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  a = await import("./analytics");
});

it("loads and sends nothing until it is turned on, and forgets ids kept from before", async () => {
  kept.set("ph_phc_test_posthog", "old ids");
  void a.startAnalytics();
  a.identifyUser("u1");
  a.track("x");
  a.reportError(new Error("x"));
  await settle();
  expect(ph.init).not.toHaveBeenCalled();
  expect(kept.size).toBe(0);
});

it("turned on, it reports for that account and never records the screen", async () => {
  void a.startAnalytics();
  a.identifyUser("u1");
  a.setAnalyticsEnabled("u1", true);
  await settle();
  expect(ph.init.mock.calls[0][1]).toMatchObject({ disable_session_recording: true });
  expect(ph.init.mock.calls[0][1]).not.toHaveProperty("session_recording");
  expect(ph.identify).toHaveBeenCalledWith("u1");
  a.track("x");
  await settle();
  expect(ph.capture).toHaveBeenCalledOnce();
});

it("stops when turned off", async () => {
  void a.startAnalytics();
  a.setAnalyticsEnabled("u1", true);
  await settle();
  a.setAnalyticsEnabled("u1", false);
  a.track("x");
  await settle();
  expect(ph.opt_out_capturing).toHaveBeenCalledOnce();
  expect(ph.capture).not.toHaveBeenCalled();
});

it("stops on sign-out, and the next account starts with it off", async () => {
  void a.startAnalytics();
  a.setAnalyticsEnabled("u1", true);
  await settle();
  a.resetAnalytics();
  await settle();
  expect(ph.opt_out_capturing).toHaveBeenCalledOnce();
  a.identifyUser("u2");
  a.track("x");
  await settle();
  expect(a.analyticsEnabled("u2")).toBe(false);
  expect(ph.capture).not.toHaveBeenCalled();
});

it("a yes from one account is not one from another", async () => {
  kept.set("unmoney:usageReports", "u1");
  void a.startAnalytics();
  a.identifyUser("u2");
  await settle();
  expect(ph.init).not.toHaveBeenCalled();
});
