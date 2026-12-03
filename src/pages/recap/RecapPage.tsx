/**
 * /recap/:key — a monthly (YYYY-MM) or yearly (YYYY) recap as a run of full-screen story cards,
 * outside the app shell. Tap the right of the card (or →, or swipe left) for the next card, the
 * left (←, swipe right) for the previous one; × and Esc close. On a wide screen the card sits
 * centred, 420×560, with arrow buttons either side. The card shown is in the URL (?card=n,
 * replaced rather than pushed), so Back from an entry opened off a card lands on that card.
 * Tapping part of a card (a category, a day's bar, a note) opens its entries in a drawer over the
 * card; that is in the URL too (?drill=), so Back from an entry reopens the drawer.
 *
 * Like a story, each card moves on by itself after CARD_MS, its progress segment filling as it
 * goes; the last card waits. Holding the card down (finger or mouse) pauses it, and letting go
 * carries on from where it was, without the release counting as a tap. It also waits while the
 * drawer is open, while the tab is in the background, and while paused with the button (or Space).
 *
 * On a phone, pulling the story down closes it, the way a story does: it follows the finger,
 * shrinking and rounding its corners over a darkening backdrop, and goes on a long enough pull or
 * a flick; anything less springs back. A pull is never also a tap.
 *
 * For an account with AI, a recap gets its insights when it is opened, unasked (Preferences turns
 * that off per device), and the cards join the story when the answer arrives: Claude's name for the
 * period on the cover, the findings it chose and the budgets to try before the closing card
 * (shared/recapAi.ts storyCards). "AI insights" in the top bar opens all of it in one sheet
 * (RecapInsights); a sheen crosses it while the insights are being written and once when they land
 * (index.css .ai-insights). It is only there once the server has answered whether an answer is
 * stored, so offline the recap is unchanged.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Navigate, useParams, useSearchParams } from "react-router";
import { useAction, useQuery } from "convex/react";
import { animate, AnimatePresence, motion, useMotionValue, useReducedMotion, useTransform, type Transition } from "framer-motion";
import { ChevronLeft, ChevronRight, Pause, Play, WandSparkles, X } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { useStore, useView } from "@/lib/store";
import { useGoBack } from "@/lib/nav";
import { useShortcuts, useSwipe } from "@/lib/shortcuts";
import { useMediaQuery, WIDE } from "@/lib/media";
import { useToday } from "@/lib/today";
import { markRecapSeen, markRecapYearSeen, recapAiAuto } from "@/lib/recap";
import { useApp } from "@/lib/app";
import { monthLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/shell/misc";
import { monthKey, monthRange, yearRange } from "../../../shared/period";
import { monthRecap, yearRecap, RECAP_MIN_ENTRIES, RECAP_YEAR_MIN_MONTHS, type RecapDrill } from "../../../shared/recap";
import { settingsOf, statsEntries } from "../../../shared/views";
import { addDays } from "../../../shared/dates";
import { buildRecapFacts, storyCards } from "../../../shared/recapAi";
import { RecapCardView } from "./cards";
import { RecapDrawer } from "./RecapDrawer";
import { RecapInsights } from "./RecapInsights";
import { decodeDrill, DrillContext, encodeDrill, HintContext } from "./drill";

const SLIDE = 16;
/** How long each card stays before the next one comes in by itself. */
const CARD_MS = 5000;
/** A press held this long is a pause, not a tap: letting go does not step. */
const HOLD_MS = 300;
/** A pull down past this many px, or faster than PULL_FLICK px/ms, closes the story. */
const PULL_CLOSE = 140;
const PULL_FLICK = 0.6;
/** Insights are written again unasked (the entries changed) only for a recap whose period ended this recently: an edit to an old entry does not use up the month's runs on every old recap opened. */
const AUTO_DAYS = 31;
const variants = {
  enter: (dir: number) => ({ opacity: 0, x: dir * SLIDE }),
  center: { opacity: 0.999, x: 0 },
  exit: (dir: number) => ({ opacity: 0, x: -dir * SLIDE }),
};

export default function RecapPage() {
  const { key = "" } = useParams();
  if (!/^\d{4}(-(0[1-9]|1[0-2]))?$/.test(key)) return <Navigate to="/stats" replace />;
  // keyed, so each recap starts afresh (its hint dots, its timer), even one opened from another
  return <Recap key={key} month={key} />;
}

function Recap({ month }: { month: string }) {
  const view = useView();
  const { userId, user, status: sync } = useStore();
  const { categoryById } = useApp();
  const ask = useAction(api.recapAi.ask);
  const goBack = useGoBack();
  const wide = useMediaQuery(WIDE);
  const still = useReducedMotion();
  const today = useToday();
  const [params, setParams] = useSearchParams();
  const year = /^\d{4}$/.test(month) ? Number(month) : null;
  const monthStartDay = settingsOf(view)?.monthStartDay ?? 1;
  const range = year !== null ? yearRange(year, monthStartDay) : monthRange(month, monthStartDay);
  // a month (or year) still running has no recap yet: a bookmark or Back lands on the Recaps list instead, and nothing is marked seen
  const finished = range.to < today;
  const recap = useMemo(() => (!finished ? null : year !== null ? yearRecap(view, year) : monthRecap(view, month)), [view, month, year, finished]);
  // the stored AI insights for this recap: undefined until the server answers (and while offline), null when never asked for
  const stored = useQuery(api.recapAi.get, userId && recap ? { key: month } : "skip");
  const [insights, setInsights] = useState(false);
  const [dir, setDir] = useState(1);
  // what holds the timer: a finger or the mouse held down on the card, the button (or Space), a hidden tab
  const [held, setHeld] = useState(false);
  // reduced motion: the cards wait to be tapped instead of moving on by themselves every few seconds
  const [stopped, setStopped] = useState(!!still);
  const [hidden, setHidden] = useState(() => document.hidden);
  const press = useRef({ at: 0, long: false });
  // the pull to close: where the finger went down, whether it is a pull or a sideways swipe, its speed
  const pull = useRef<{ x: number; y: number; mode?: "pull" | "side"; lastY: number; lastT: number; vy: number } | null>(null);
  const pulled = useRef(false);
  // the progress bar's box while a finger slides along it
  const bar = useRef<DOMRect | null>(null);
  const pullY = useMotionValue(0);
  const pullScale = useTransform(pullY, [0, 600], [1, 0.82]);
  const pullRadius = useTransform(pullY, [0, 60], [0, 28]);
  const backdrop = useTransform(pullY, [0, 1, 500], [0, 1, 0.4]);
  // the dots that point at tappable parts: on each time a recap opens, off for the rest of it once a
  // drawer has been opened. Back from an entry opened in a drawer is the same viewing, so they stay off.
  const [hints, setHints] = useState(() => !params.get("drill"));
  useEffect(() => {
    const h = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", h);
    return () => document.removeEventListener("visibilitychange", h);
  }, []);
  // What Claude wrote, as the story shows it. An answer that arrives while the last card is up waits for the
  // story to move, so cards never slide in under the person; a URL that asks for a later card lets it in at once.
  const [ai, setAi] = useState(stored);
  const cards = useMemo(() => {
    if (!recap) return [];
    // a category deleted or archived since is not offered a budget
    const budgets = (ai?.budgets ?? []).filter((b) => { const c = categoryById.get(b.categoryId); return !!c && !c.deletedAt && !c.archivedAt; });
    return storyCards(recap.cards, ai, budgets);
  }, [recap, ai, categoryById]);
  const n = cards.length;
  const asked = Math.max(0, Math.trunc(Number(params.get("card")) || 0));
  const at = Math.min(asked, Math.max(0, n - 1));
  if (stored !== ai && (at < n - 1 || asked > at || n < 2)) setAi(stored);

  // Insights unasked, for an account with AI: when none are stored, or (a recap that has just finished) the
  // entries have changed since. A failure is silent; the sheet still asks.
  const auto = !!recap && !!user?.ai && recapAiAuto(userId);
  const recent = range.to >= addDays(today, -AUTO_DAYS);
  const tried = useRef("");
  const [writing, setWriting] = useState(false);
  useEffect(() => {
    if (!auto || stored === undefined || (stored && !recent) || !sync.connected || sync.pending) return;
    const hash = buildRecapFacts(view, month)?.hash;
    if (!hash || stored?.hash === hash || tried.current === hash) return;
    tried.current = hash;
    setWriting(true);
    void ask({ key: month }).catch(() => {}).finally(() => setWriting(false));
  }, [auto, recent, stored, view, month, sync.connected, sync.pending, ask]);

  // Opening a recap counts as having seen it: the ledger card for that month goes away. The year's card carried December too.
  useEffect(() => {
    if (!userId || !recap) return;
    if (year !== null) { markRecapYearSeen(userId, year); markRecapSeen(userId, monthKey(year, 12)); } else markRecapSeen(userId, month);
  }, [userId, recap, month, year]);

  const card = cards[at];
  const drill = decodeDrill(params.get("drill"), card);
  const openDrill = (d: RecapDrill | null) => {
    if (d) setHints(false);
    setParams({ ...(at ? { card: String(at) } : {}), ...(d ? { drill: encodeDrill(d) } : {}) }, { replace: true });
  };

  const close = () => goBack(year !== null ? `/stats?period=yearly&year=${year}` : `/stats?month=${month}`);
  const go = (i: number) => { setDir(i > at ? 1 : -1); setParams(i ? { card: String(i) } : {}, { replace: true }); };
  const next = () => (at < n - 1 ? go(at + 1) : close());
  const prev = () => { if (at > 0) go(at - 1); };
  useShortcuts({ ArrowRight: next, ArrowLeft: prev, Escape: close, " ": () => setStopped((v) => !v) });
  const swipe = useSwipe(next, prev);
  const paused = held || stopped || hidden || !!drill || insights;
  // holding pauses; a release after a long hold is not a tap on the zone beneath. A long press
  // must not select text (iOS) or open the context menu (Android) either: select-none and the
  // callout style cover most of it, and the story refuses to start a selection at all.
  const noSelect = useCallback((el: HTMLDivElement | null) => { el?.addEventListener("selectstart", (e) => e.preventDefault()); }, []);
  const holdProps = {
    ref: noSelect,
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      window.getSelection()?.removeAllRanges();
      press.current = { at: e.timeStamp, long: false };
      pulled.current = false;
      pull.current = !wide && e.pointerType === "touch" ? { x: e.clientX, y: e.clientY, lastY: e.clientY, lastT: e.timeStamp, vy: 0 } : null;
      setHeld(true);
    },
    onPointerMove: (e: React.PointerEvent) => {
      const p = pull.current;
      if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      // decided once, on the first 10 px: mostly down is a pull, anything else is left to the swipe
      if (!p.mode && Math.hypot(dx, dy) > 10) p.mode = dy > 0 && dy > Math.abs(dx) * 1.2 ? "pull" : "side";
      if (p.mode !== "pull") return;
      pulled.current = true;
      if (e.timeStamp > p.lastT) p.vy = (e.clientY - p.lastY) / (e.timeStamp - p.lastT);
      p.lastY = e.clientY;
      p.lastT = e.timeStamp;
      pullY.set(Math.max(0, dy));
    },
    onPointerUp: (e: React.PointerEvent) => { press.current.long = e.timeStamp - press.current.at >= HOLD_MS; setHeld(false); endPull(); },
    onPointerCancel: () => { setHeld(false); endPull(); },
    onPointerLeave: () => setHeld(false),
    // a pull ends in a click on whatever it started on; it was not one
    onClickCapture: (e: React.MouseEvent) => { if (pulled.current) { e.stopPropagation(); e.preventDefault(); pulled.current = false; } },
  };
  function endPull() {
    const p = pull.current;
    pull.current = null;
    if (p?.mode !== "pull") return;
    setTimeout(() => { pulled.current = false; }, 100);
    if (pullY.get() > PULL_CLOSE || p.vy > PULL_FLICK) {
      setStopped(true);
      // thrown, not dropped: it leaves at about the speed the finger had, easing out (the curve starts at 1.7 times its average speed)
      const left = window.innerHeight - pullY.get();
      const duration = Math.min(0.3, Math.max(0.12, (1.7 * left) / Math.max(p.vy * 1000, 1)));
      void animate(pullY, window.innerHeight, still ? { duration: 0 } : { duration, ease: "easeOut" }).then(close);
    } else {
      void animate(pullY, 0, still ? { duration: 0 } : { type: "spring", stiffness: 500, damping: 40 });
    }
  }
  const tap = (step: () => void) => () => {
    if (press.current.long) { press.current.long = false; return; }
    step();
  };

  if (!finished) return <Navigate to="/recaps" replace />;
  if (!recap || !n) {
    const entries = year === null ? statsEntries(view, range.from, range.to, "expense").length : 0;
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center bg-background">
        {year !== null
          ? <EmptyState title={`${year} has fewer than ${RECAP_YEAR_MIN_MONTHS} months with a recap`} hint={`A year’s recap needs ${RECAP_YEAR_MIN_MONTHS} months with at least ${RECAP_MIN_ENTRIES} expense entries each.`} action={<Button variant="outline" onClick={close}>Close</Button>} />
          : <EmptyState title={entries ? `Only ${entries} ${entries === 1 ? "entry" : "entries"} in ${monthLabel(month)}` : `Nothing recorded in ${monthLabel(month)}`} hint={`A recap needs at least ${RECAP_MIN_ENTRIES} expense entries in the month.`} action={<Button variant="outline" onClick={close}>Close</Button>} />}
      </div>
    );
  }

  const transition: Transition = still ? { duration: 0 } : { duration: 0.22, ease: "easeOut" };
  const last = at === n - 1;
  // the last card waits, and so does the one with a slider to play with
  const waits = last || card?.kind === "ideas";
  // one button per card: the done ones solid, the current one filling over CARD_MS (a waiting one full), with a taller hit area than its 3 px
  // To a finger the bar is one control, 44px tall: a segment alone is too narrow to aim at, so sliding along the
  // bar shows the card under the finger. `data-swipe-row` keeps that slide from also being a swipe to the next card.
  // The bar is measured once, as the finger lands (`bar`): the last card has one button fewer beside it, so the
  // bar grows there, and measuring on every move made the slide flip between the last two cards.
  const slide = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = bar.current;
    if (e.pointerType !== "touch" || !r) return;
    const i = Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * n)));
    if (i !== at) go(i);
  };
  const segments = (
    <div className="flex flex-1 gap-[3px]" role="group" aria-label={`Card ${at + 1} of ${n}`} data-swipe-row="open" onPointerDown={(e) => { bar.current = e.currentTarget.getBoundingClientRect(); }} onPointerMove={slide}>
      {cards.map((_, i) => (
        <button
          key={i}
          type="button"
          aria-label={`Card ${i + 1} of ${n}`}
          aria-current={i === at ? "step" : undefined}
          onClick={() => go(i)}
          className={cn(
            "relative block h-[3px] flex-1 cursor-pointer rounded-[2px] after:absolute after:inset-x-0 after:-inset-y-2 pointer-coarse:after:-inset-y-[21px]",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
            i < at || (i === at && waits) ? "bg-foreground" : "bg-foreground/15",
          )}
        >
          {i === at && !waits ? (
            <span
              key={at}
              className="absolute inset-0 origin-left rounded-[2px] bg-foreground"
              style={{ animation: `recap-fill ${CARD_MS}ms linear forwards`, animationPlayState: paused ? "paused" : "running" }}
              onAnimationEnd={next}
            />
          ) : null}
        </button>
      ))}
    </div>
  );
  const closeButton = (
    <>
      {stored !== undefined && user?.ai ? (
        <Button variant="ghost" size="sm" className="ai-insights h-8 gap-1 rounded-full bg-foreground/5 px-2.5" data-writing={writing || undefined} aria-busy={writing} title={writing ? "Writing AI insights" : undefined} onClick={() => setInsights(true)}>
          <WandSparkles className="size-4" />AI insights
          {/* keyed by the answer, so the sheen crosses once more when new insights land */}
          <span key={stored?.at ?? 0} aria-hidden="true" className="ai-sheen" />
        </Button>
      ) : null}
      {!last ? (
        <Button variant="ghost" size="icon" aria-label={stopped ? "Play" : "Pause"} aria-pressed={stopped} title={stopped ? "Play (Space)" : "Pause (Space)"} onClick={() => setStopped((v) => !v)}>
          {stopped ? <Play className="size-4" /> : <Pause className="size-4" />}
        </Button>
      ) : null}
      <Button variant="ghost" size="icon" aria-label="Close" title="Close (Esc)" onClick={close}><X className="size-4" /></Button>
    </>
  );
  const zone = "absolute top-12 bottom-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

  const story = (
    <div {...swipe} {...holdProps} className="relative h-full w-full touch-none overflow-hidden bg-background select-none [-webkit-touch-callout:none] [-webkit-tap-highlight-color:transparent]">
      {/* tap zones: right 65% next, left 35% back. They sit under the card, whose text lets taps through (pointer-events-none) while its buttons and links catch them. */}
      <button type="button" aria-label="Previous card" onClick={tap(prev)} className={cn(zone, "left-0 w-[35%]")} />
      <button type="button" aria-label={at < n - 1 ? "Next card" : "Done"} onClick={tap(next)} className={cn(zone, "right-0 w-[65%]")} />
      {/* a live region around the cards, so a screen reader reads each new card as it comes in */}
      <div aria-live="polite" className="pointer-events-none absolute inset-0">
        <AnimatePresence initial={false} custom={dir}>
          <motion.div key={at} custom={dir} variants={variants} initial={still ? "center" : "enter"} animate="center" exit="exit" transition={transition} className="pointer-events-none absolute inset-0">
            <RecapCardView card={card!} month={month} onClose={close} />
          </motion.div>
        </AnimatePresence>
      </div>
      {!wide ? <div className="absolute inset-x-0 top-0 z-30 flex items-center gap-1 px-3 pt-3">{segments}{closeButton}</div> : null}
    </div>
  );

  // outside the story, so a drag in the drawer is not a swipe to the next card
  const drawer = (
    <>
      <RecapDrawer drill={drill} recapKey={month} range={recap.range} onDrill={openDrill} onClose={() => openDrill(null)} />
      {stored !== undefined ? <RecapInsights recapKey={month} stored={stored} writing={writing} open={insights} onOpenChange={setInsights} /> : null}
    </>
  );
  if (!wide) {
    return (
      <DrillContext.Provider value={openDrill}>
        <HintContext.Provider value={hints}>
          <div className="relative h-dvh safe-bottom bg-background">
            <motion.div aria-hidden="true" className="pointer-events-none fixed inset-0 bg-black" style={{ opacity: backdrop }} />
            <motion.div className="relative h-full overflow-hidden" style={{ y: pullY, scale: pullScale, borderRadius: pullRadius }}>{story}</motion.div>
          </div>
          {drawer}
        </HintContext.Provider>
      </DrillContext.Provider>
    );
  }
  return (
    <DrillContext.Provider value={openDrill}>
    <HintContext.Provider value={hints}>
    <div className="relative flex min-h-dvh items-center justify-center gap-6 bg-background px-4">
      <div className="absolute top-3 right-3 flex items-center gap-2"><div className="w-36">{segments}</div>{closeButton}</div>
      <Button variant="outline" size="icon-lg" className="rounded-full" aria-label="Previous card" title="Previous (←)" disabled={at === 0} onClick={prev}><ChevronLeft className="size-5" /></Button>
      <div className="h-[560px] w-[420px] shrink-0 overflow-hidden rounded-[20px] border shadow-card">{story}</div>
      <Button variant="outline" size="icon-lg" className="rounded-full" aria-label={at < n - 1 ? "Next card" : "Done"} title="Next (→)" onClick={next}><ChevronRight className="size-5" /></Button>
      <div className="absolute inset-x-0 bottom-3 text-center text-[11px] text-muted-foreground"><kbd className="rounded border px-1">←</kbd> <kbd className="rounded border px-1">→</kbd> step · <kbd className="rounded border px-1">Space</kbd> pauses · <kbd className="rounded border px-1">Esc</kbd> closes</div>
    </div>
    {drawer}
    </HintContext.Provider>
    </DrillContext.Provider>
  );
}
