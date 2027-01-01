import { lazy, memo, Suspense, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentType } from "react";
import { Navigate, Route, Routes, useLocation, useNavigationType } from "react-router";
import { useConvexAuth } from "@convex-dev/auth/react";
import { AppDataProvider } from "@/lib/app";
import { fixtureOn, useStore } from "@/lib/store";
import { DevDataToggle } from "@/components/DevDataToggle";
import { settingsOf } from "../shared/views";
import { toast } from "sonner";
import { awayTooLong, clearFailures, clearUnlock, isLocked, markHidden, markUnlocked } from "@/lib/passcode";
import { useMutation } from "convex/react";
import { api } from "../convex/_generated/api";
import Onboarding from "@/pages/auth/Onboarding";
import Lock from "@/pages/auth/Lock";
import AppShell from "@/components/shell/AppShell";
import LedgerRoute from "@/pages/transactions/LedgerRoute";
import { useMediaQuery, WIDE } from "@/lib/media";
import TransactionEditor from "@/pages/transactions/TransactionEditor";
import { SplitLayout } from "@/components/shell/SplitLayout";
import { useUsageTracking } from "@/lib/usage";
import { identifyUser } from "@/lib/analytics";
import { isSuperadmin } from "../shared/admin";
import { Logo } from "@/components/shell/Logo";
import { cn } from "@/lib/utils";

// Only the ledger, the entry form and the shell load with the app. Every other screen is fetched the
// first time it is opened (from the service worker's cache once installed), so a cold start parses a
// fraction of the code. The other tabs' screens are fetched a moment after the ledger is up.
/**
 * A screen loaded on first use. When its chunk cannot be fetched (a deploy between the app's load and
 * the first visit to that screen renamed the files), the app reloads once into the new version instead
 * of showing the error screen; the second failure in a row is a real one and is left to the boundary.
 */
function screen<T extends ComponentType<object>>(load: () => Promise<{ default: T }>) {
  const RETRIED = "unmoney:chunkRetried";
  return lazy(() => screenLoading.track(load()).then((m) => { sessionStorage.removeItem(RETRIED); return m; }, (e: unknown) => {
    if (sessionStorage.getItem(RETRIED)) throw e;
    sessionStorage.setItem(RETRIED, "1");
    window.location.reload();
    return new Promise<{ default: T }>(() => {});
  }));
}

/**
 * How many screens' code is on its way. Opening a screen is a transition, which keeps the current
 * screen up while the next one's code arrives: on a slow connection a tap would otherwise look dead
 * for seconds. ScreenLoadingBar shows while this is above zero. The prefetch below isn't counted.
 */
const screenLoading = (() => {
  let count = 0;
  const listeners = new Set<() => void>();
  // a lazy screen starts loading while React renders it: tell the bar afterwards, not mid-render
  const change = (d: number) => { count += d; queueMicrotask(() => listeners.forEach((l) => l())); };
  return {
    track<T>(p: Promise<T>): Promise<T> { change(1); return p.finally(() => change(-1)); },
    subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
    busy: () => count > 0,
  };
})();

/** A thin bar along the top while a screen's code downloads, after a moment so a fast load never shows it. */
function ScreenLoadingBar() {
  const busy = useSyncExternalStore(screenLoading.subscribe, screenLoading.busy);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!busy) return;
    const t = setTimeout(() => setShown(true), 250);
    return () => { clearTimeout(t); setShown(false); };
  }, [busy]);
  if (!busy || !shown) return null;
  return (
    <div role="progressbar" aria-label="Loading" className="fixed inset-x-0 top-0 z-[100] h-[3px] overflow-hidden">
      <div className="h-full w-1/3 bg-primary animate-[screen-loading_1s_linear_infinite] motion-reduce:w-full motion-reduce:animate-none motion-reduce:opacity-60" />
    </div>
  );
}

const loadStats = () => import("@/pages/stats/StatsPage");
const loadAccounts = () => import("@/pages/accounts/AccountsPage");
const loadSettings = () => import("@/pages/settings/SettingsPage");
const SignIn = screen(() => import("@/pages/auth/SignIn"));
const RecapPage = screen(() => import("@/pages/recap/RecapPage"));
const RecapsPage = screen(() => import("@/pages/recap/RecapsPage"));
const SearchPage = screen(() => import("@/pages/transactions/SearchPage"));
const BookmarksPage = screen(() => import("@/pages/transactions/BookmarksPage"));
const NotesPage = screen(() => import("@/pages/transactions/NotesPage"));
const UnSplitReturn = screen(() => import("@/pages/transactions/UnSplitReturn"));
const UnSplitDeleted = screen(() => import("@/pages/transactions/UnSplitDeleted"));
const StatsPage = screen(loadStats);
const CategoryDetail = screen(() => import("@/pages/stats/CategoryDetail"));
const BudgetPage = screen(() => import("@/pages/stats/BudgetPage"));
const BudgetSettings = screen(() => import("@/pages/stats/BudgetSettings"));
const AccountsPage = screen(loadAccounts);
const AccountDetail = screen(() => import("@/pages/accounts/AccountDetail"));
const AccountEditor = screen(() => import("@/pages/accounts/AccountEditor"));
const AccountOrder = screen(() => import("@/pages/accounts/AccountOrder"));
const SettingsPage = screen(loadSettings);
const CategoriesSettings = screen(() => import("@/pages/settings/CategoriesSettings"));
const CategoryTidyUp = screen(() => import("@/pages/settings/CategoryTidyUp"));
const CurrencySettings = screen(() => import("@/pages/settings/CurrencySettings"));
const SubCurrencySettings = screen(() => import("@/pages/settings/SubCurrencySettings"));
const RepeatSettings = screen(() => import("@/pages/settings/RepeatSettings"));
const PasscodeSettings = screen(() => import("@/pages/settings/PasscodeSettings"));
const PeriodSettings = screen(() => import("@/pages/settings/PeriodSettings"));
const StyleSettings = screen(() => import("@/pages/settings/StyleSettings"));
const BackupSettings = screen(() => import("@/pages/settings/BackupSettings"));
const ImportPage = screen(() => import("@/pages/settings/ImportPage"));
const AccountGroupSettings = screen(() => import("@/pages/settings/AccountGroupSettings"));
const DeletedAccounts = screen(() => import("@/pages/settings/DeletedAccounts"));
const TransferExpenseSettings = screen(() => import("@/pages/settings/TransferExpenseSettings"));
const PaymentMethodsSettings = screen(() => import("@/pages/settings/PaymentMethodsSettings"));
const AiSettings = screen(() => import("@/pages/settings/AiSettings"));
const PreferencesSettings = screen(() => import("@/pages/settings/PreferencesSettings"));
const GmailSettings = screen(() => import("@/pages/settings/GmailSettings"));
const UnFuelSettings = screen(() => import("@/pages/settings/UnFuelSettings"));
const GmailReviewPage = screen(() => import("@/pages/transactions/GmailReviewPage"));
const UpcomingPage = screen(() => import("@/pages/transactions/UpcomingPage"));
const SipsPage = screen(() => import("@/pages/transactions/SipsPage"));
const PrivacyPage = screen(() => import("@/pages/legal/PrivacyPage"));
const FeaturesPage = screen(() => import("@/pages/features/FeaturesPage"));
// Its own chunk (AdminPage-*.js), left out of the service worker's precache (vite.config.ts): only the superadmin ever downloads it.
const AdminPage = screen(() => import("@/pages/admin/AdminPage"));

/** When the mark fades in, counted from the start of the page load: the same 300 ms as index.html's boot screen. */
const MARK_AT_MS = 300;

/**
 * Shown while there is nothing to show yet. The text waits a moment: a warm start is over before it
 * could be read, and a flash of "Loading…" between the splash and the ledger reads as a stutter.
 * The mark is index.html's boot screen carried on, in the same place: on a slow first load the app
 * mark stays up from the first paint until the first screen, instead of going blank in between.
 */
function Splash({ text = "Loading…", delay = 400 }: { text?: string; delay?: number }) {
  const [show, setShow] = useState(!delay);
  // still before the boot screen's mark appeared: fade in when it would have; after that, it is already up
  const [fadeIn] = useState(() => { const left = MARK_AT_MS - performance.now(); return left > 0 ? left : null; });
  useEffect(() => {
    if (!delay) return;
    const t = setTimeout(() => setShow(true), delay);
    return () => clearTimeout(t);
  }, [delay]);
  return (
    <div className="min-h-dvh flex items-center justify-center">
      <div className="relative">
        {/* boot-in: the keyframes in index.html */}
        <span className={cn("block", fadeIn !== null && "animate-[boot-in_200ms_ease-out_both]")} style={fadeIn !== null ? { animationDelay: `${fadeIn}ms` } : undefined}>
          <Logo wordmark={false} size={56} />
        </span>
        <p className="absolute left-1/2 top-full mt-4 w-72 -translate-x-1/2 text-center text-sm text-muted-foreground">{show ? text : null}</p>
      </div>
    </div>
  );
}

/** First load on this device needs the server once; after that the local copy is used. */
function FirstFetch() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 4000);
    return () => clearTimeout(t);
  }, []);
  return <Splash delay={0} text={slow ? "Connecting… UnMoney needs a connection the first time it loads on a device." : "Loading your data…"} />;
}

/**
 * The passcode lock: asked for on a fresh load and again after the app has been in the
 * background for longer than the chosen time. A forgotten passcode is removed once the user has
 * signed in with Google again (see Lock).
 */
function usePasscodeLock(settings: ReturnType<typeof settingsOf>) {
  const { status } = useStore();
  const hasPin = !!(settings?.passcodeHash && settings.passcodeSalt);
  const lockAfter = settings?.lockAfter ?? "always";
  // Unlocked from the start when the last unlock is within the window (a reload, the update toast's
  // reload, a restored tab): otherwise the window running out mid-use would drop the lock screen over a half-typed entry.
  const [unlocked, setUnlocked] = useState(() => !isLocked(lockAfter));
  const resetRequested = hasPin && !!settings?.passcodeResetRequestedAt;

  // "Forgot it?": the server removes the passcode once this is a session begun after the request,
  // i.e. after a real Google sign-in. The lock stays until then; nothing here unlocks on its own.
  const resetPasscode = useMutation(api.passcode.resetAfterSignIn);
  const asked = useRef(false);
  useEffect(() => {
    if (!resetRequested || !status.live || asked.current) return;
    asked.current = true;
    resetPasscode().then(
      (r) => {
        if (r !== "reset") return;
        clearFailures();
        markUnlocked();
        toast.success("Passcode removed. You can set a new one in Settings › Passcode.");
      },
      () => { asked.current = false; },
    );
  }, [resetRequested, status.live, resetPasscode]);

  useEffect(() => {
    if (!hasPin) return;
    const onChange = () => {
      if (document.visibilityState === "hidden") markHidden();
      else if (awayTooLong(lockAfter)) {
        clearUnlock();
        setUnlocked(false);
      }
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, [hasPin, lockAfter]);

  const locked = hasPin && !unlocked && isLocked(lockAfter);
  return { locked, unlock: () => setUnlocked(true), resetRequested };
}

function Gate() {
  const { view, user, userId } = useStore();
  const settings = settingsOf(view);
  const lock = usePasscodeLock(settings);
  useUsageTracking();
  useEffect(() => { if (userId) identifyUser(userId); }, [userId]);
  // the other tabs' code, once the ledger has had a moment to settle, so the first tap on them is instant
  useEffect(() => {
    // Stats brings the charts library with it: evaluated in a quiet moment, not on top of the first taps
    const load = () => { void loadStats(); void loadAccounts(); void loadSettings(); };
    const t = setTimeout(() => ("requestIdleCallback" in window ? requestIdleCallback(load, { timeout: 5000 }) : load()), 1500);
    return () => clearTimeout(t);
  }, []);
  if (!settings?.onboarded) return <Onboarding />;
  const s = settings;
  // Replaces the app rather than covering it: an open dialog would otherwise sit on top of the lock.
  if (lock.locked) return <Lock hash={s.passcodeHash!} salt={s.passcodeSalt!} resetRequested={lock.resetRequested} onUnlock={lock.unlock} />;
  return <SignedIn settings={s} user={user} />;
}

/**
 * Everything behind sign-in, onboarding and the lock. Memoised: Gate renders again for every change in
 * the store (sync status, the queue), and without this each one re-rendered every screen under it. The
 * screens still render when what they read changes (useView, useApp, the router).
 */
const SignedIn = memo(function SignedIn({ settings: s, user }: { settings: NonNullable<ReturnType<typeof settingsOf>>; user: ReturnType<typeof useStore>["user"] }) {
  return (
    <AppDataProvider settings={s} user={user}>
      <Routes>
        {/* full screen, beside the shell: no sidebar or tab bar behind the story cards */}
        <Route path="recap/:key" element={<RecapPage />} />
        {/* the server answers only the superadmin too (convex/admin.ts); here it keeps everyone else from fetching the page's code */}
        <Route path="admin" element={isSuperadmin(user?.email) ? <AdminPage /> : <Navigate to="/" replace />} />
        <Route element={<AppShell />}>
          <Route index element={<LedgerRoute />} />
          <Route path="t/new" element={<LedgerRoute />} />
          <Route path="t/:id" element={<LedgerRoute />} />
          {/* On a wide screen each list opens its items in a panel beside it (SplitLayout); on a phone they are screens of their own. */}
          <Route path="search" element={<SplitLayout list={<SearchPage />} label="Entry" width={440} />}>
            <Route path="t/new" element={<TransactionEditor />} />
            <Route path="t/:id" element={<TransactionEditor />} />
          </Route>
          <Route path="bookmarks" element={<SplitLayout list={<BookmarksPage />} label="Entry" width={440} keyParams={["bookmark"]} />}>
            <Route path="t/new" element={<TransactionEditor />} />
            <Route path="t/:id" element={<TransactionEditor />} />
          </Route>
          <Route path="notes" element={<NotesPage />} />
          <Route path="gmail" element={<SplitLayout list={<GmailReviewPage />} label="Entry" width={440} keyParams={["draft"]} />}>
            <Route path="t/new" element={<TransactionEditor />} />
            <Route path="t/:id" element={<TransactionEditor />} />
          </Route>
          {/* back from UnSplit with the expense it made from entries chosen here */}
          <Route path="unsplit/return" element={<UnSplitReturn />} />
          {/* from UnSplit after an expense added here was deleted there: its entry opens on the delete question */}
          <Route path="unsplit/deleted" element={<UnSplitDeleted />} />
          <Route path="recaps" element={<RecapsPage />} />
          <Route path="upcoming" element={<UpcomingPage />} />
          <Route path="sips" element={<SipsPage />} />
          <Route path="stats" element={<SplitLayout list={<StatsPage />} label="Category" />}>
            <Route path="c/:id" element={<CategoryDetail />} />
          </Route>
          <Route path="budget" element={<SplitLayout list={<BudgetPage />} label="Budget settings" />}>
            <Route path="settings" element={<BudgetSettings />} />
          </Route>
          <Route path="payment-methods" element={<SplitLayout list={<AccountsPage />} label="Payment method" />}>
            <Route path="new" element={<AccountEditor />} />
            <Route path="order" element={<AccountOrder />} />
            <Route path=":id" element={<AccountDetail />} />
            <Route path=":id/edit" element={<AccountEditor />} />
          </Route>
          <Route path="accounts/*" element={<Moved from="/accounts" to="/payment-methods" />} />
          <Route path="settings" element={<SplitLayout list={<SettingsPage />} label="Setting" />}>
            <Route path="categories" element={<CategoriesSettings />} />
            <Route path="categories/tidy" element={<CategoryTidyUp />} />
            <Route path="currency" element={<CurrencySettings />} />
            <Route path="sub-currencies" element={<SubCurrencySettings />} />
            <Route path="repeats" element={<RepeatSettings />} />
            <Route path="passcode" element={<PasscodeSettings />} />
            <Route path="period" element={<PeriodSettings />} />
            <Route path="style" element={<StyleSettings />} />
            <Route path="backup" element={<BackupSettings />} />
            <Route path="groups" element={<AccountGroupSettings />} />
            <Route path="deleted-payment-methods" element={<DeletedAccounts />} />
            <Route path="account-groups" element={<Navigate to="/settings/groups" replace />} />
            <Route path="deleted-accounts" element={<Navigate to="/settings/deleted-payment-methods" replace />} />
            <Route path="transfer-expense" element={<TransferExpenseSettings />} />
            <Route path="payment-methods" element={<PaymentMethodsSettings />} />
            <Route path="preferences" element={<PreferencesSettings />} />
            <Route path="ai" element={<AiSettings />} />
            <Route path="gmail" element={<GmailSettings />} />
            <Route path="unfuel" element={<UnFuelSettings />} />
          </Route>
          <Route path="import" element={<ImportPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </AppDataProvider>
  );
});

export default function App() {
  // Above every early return, so the privacy page, sign-in and onboarding get it too.
  // One Suspense boundary for every lazy screen: navigating is a transition, so a screen still
  // loading leaves the current one up rather than flashing the splash.
  return (
    <>
      <ScrollToTop />
      <ScreenLoadingBar />
      {import.meta.env.DEV ? <DevDataToggle /> : null}
      <Suspense fallback={<Splash />}>
        <Screens />
      </Suspense>
    </>
  );
}

function Screens() {
  const { ready, hasLocal, status } = useStore();
  const { isLoading, isAuthenticated } = useConvexAuth();
  const { pathname } = useLocation();
  // public, signed in or not: Google's verification links to it
  if (pathname === "/privacy") return <PrivacyPage />;
  // public too: what each AI feature does and sends, linked from sign-in and from the features themselves
  if (pathname === "/features") return <FeaturesPage />;
  if (!ready) return <Splash />;
  // A copy of the ledger on this device: use it, whatever the network is doing.
  if (hasLocal) {
    if (!isAuthenticated && !isLoading && !fixtureOn) return <SignIn />;
    return <Gate />;
  }
  if (isLoading) return <Splash />;
  if (!isAuthenticated) return <SignIn />;
  if (!status.live) return <FirstFetch />;
  return <Gate />;
}

/** An old address (bookmarks, the installed app's history) sent on to where that page lives now. */
function Moved({ from, to }: { from: string; to: string }) {
  const { pathname, search, hash } = useLocation();
  return <Navigate to={`${to}${pathname.slice(from.length)}${search}${hash}`} replace />;
}

/** Lists that open their items beside them on a wide screen (the ledger and the SplitLayout routes). */
const SPLIT_SECTIONS = ["/search", "/bookmarks", "/stats", "/budget", "/payment-methods", "/settings"];
function splitSectionOf(pathname: string): string | undefined {
  if (pathname === "/" || pathname.startsWith("/t/")) return "/";
  return SPLIT_SECTIONS.find((s) => pathname === s || pathname.startsWith(`${s}/`));
}

const SCROLL_KEY = "unmoney:scroll";
function readScrolls(): Record<string, number> {
  try { return JSON.parse(sessionStorage.getItem(SCROLL_KEY) ?? "{}"); } catch { return {}; }
}

/**
 * A new page starts at the top; back/forward returns to where that page was left. On a wide screen,
 * opening or switching items beside a list leaves the list where it was.
 */
function ScrollToTop() {
  const location = useLocation();
  const { pathname, key, state } = location;
  const navType = useNavigationType();
  const isWide = useMediaQuery(WIDE);
  // Read through a ref so crossing the breakpoint doesn't count as a page change.
  const wide = useRef(isWide);
  useLayoutEffect(() => { wide.current = isWide; }, [isWide]);
  const prev = useRef(pathname);
  const keyRef = useRef(key);
  const scrolls = useRef<Record<string, number>>(readScrolls());

  // The browser's own restoration runs before the new page has rendered, so it lands in the wrong place.
  useEffect(() => {
    if ("scrollRestoration" in history) history.scrollRestoration = "manual";
  }, []);

  // Remember each entry's position as it scrolls: by the time the route changes, the old page is gone.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => {
      scrolls.current[keyRef.current] = window.scrollY;
      clearTimeout(timer);
      timer = setTimeout(() => {
        try { sessionStorage.setItem(SCROLL_KEY, JSON.stringify(scrolls.current)); } catch { /* storage unavailable */ }
      }, 200);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => { window.removeEventListener("scroll", onScroll); clearTimeout(timer); };
  }, []);

  useLayoutEffect(() => {
    keyRef.current = key;
    const section = splitSectionOf(prev.current);
    const moved = prev.current !== pathname;
    prev.current = pathname;
    if (wide.current && section && section === splitSectionOf(pathname)) return;
    // The keyboard and a screen reader go to the new page too (the link that was pressed is gone, or is in the
    // menu), unless something on the page already took focus, such as Search's box.
    const main = document.getElementById("main");
    if (moved && main && !main.contains(document.activeElement)) main.focus({ preventScroll: true });
    // picking a bar or a point of a chart changes the period under it, not the page: the chart stays under the finger
    if (!moved && navType !== "POP" && (state as { keepScroll?: boolean } | null)?.keepScroll) { scrolls.current[key] = window.scrollY; return; }
    const target = navType === "POP" ? scrolls.current[key] ?? 0 : 0;
    window.scrollTo(0, target);
    if (!target) return;
    // The page may still be growing (charts, long lists); keep trying for a moment until it is tall enough.
    let frame = 0;
    let tries = 0;
    const retry = () => {
      if (Math.abs(window.scrollY - target) < 2 || ++tries > 30) return;
      window.scrollTo(0, target);
      frame = requestAnimationFrame(retry);
    };
    frame = requestAnimationFrame(retry);
    const stop = () => cancelAnimationFrame(frame);
    window.addEventListener("wheel", stop, { once: true, passive: true });
    window.addEventListener("touchstart", stop, { once: true, passive: true });
    return () => {
      stop();
      window.removeEventListener("wheel", stop);
      window.removeEventListener("touchstart", stop);
    };
  }, [key, pathname, navType, state]);
  return null;
}
