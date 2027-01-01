/**
 * One component per recap card kind (monthly spec §4.1–4.3, yearly spec §4). Every number comes
 * from shared/recap.ts; these only lay it out: a lead-in label with the card's tint square, one
 * big number or headline, a line or two of context, a visual that fills the middle, and a
 * footnote at the bottom. The card lets taps through to the zones beneath it; its buttons and
 * links catch them, and so do the parts that open their entries in the drawer (a category, a day's
 * bar, a note: see drill.ts). The cards a month and a year share switch their copy on `card.scope`.
 */
import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { ArrowDown, ArrowUp, Check, ChevronRight, Download, Share2, WandSparkles } from "lucide-react";
import { toast } from "sonner";
import { useApp } from "@/lib/app";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Money } from "@/components/shell/Money";
import { colorAt } from "@/lib/theme";
import { longMonth, monthLabel } from "@/lib/format";
import { useOp, useView } from "@/lib/store";
import { useToday } from "@/lib/today";
import { play } from "@/lib/sound";
import { RollingNumber } from "@/components/motion/RollingNumber";
import { diffDays, MONTH_LONG, MONTH_SHORT, WEEKDAY_SHORT, parts, weekday, type ISODate } from "../../../shared/dates";
import { monthKeyForDate, monthRange, parseMonthKey, shiftMonthKey as shiftMonth, type MonthKey, type Range } from "../../../shared/period";
import { pctChange, type RecapBudgetRow, type RecapBudgetYearRow, type RecapCard, type RecapDrill, type RecapStrip } from "../../../shared/recap";
import type { Id } from "../../../convex/_generated/dataModel";
import { fillMoney, RECAP_ONE_OFFS_MAX, type RecapAiCard, type RecapInsights, type StoryCard } from "../../../shared/recapAi";
import type { FindingChart, FindingType } from "../../../shared/recapFindings";
import { statsByCategory, type Tx } from "../../../shared/views";
import { decodeDrill, useDrill, useHints } from "./drill";
import { emWidth } from "./fit";
import { MARK, posterImage, posterRows, type Poster, type PosterRow } from "./poster";
import { Logo } from "@/components/shell/Logo";
import { useOverText, useShortMoney } from "@/lib/budgetText";

/** The chart hue each card is tinted with, in the order the cards run. */
const TINT: Record<StoryCard["kind"], string> = {
  cover: "var(--chart-rest)", total: "var(--chart-8)", categories: "var(--chart-1)", biggest: "var(--chart-2)", days: "var(--chart-4)",
  repeat: "var(--chart-7)", changes: "var(--chart-5)", inout: "var(--chart-3)", budgets: "var(--chart-3)", invested: "var(--chart-6)", closer: "var(--chart-rest)",
  months: "var(--chart-4)", top5: "var(--chart-7)", calendar: "var(--chart-8)", clock: "var(--chart-6)", methods: "var(--chart-3)", new: "var(--chart-4)", personality: "var(--chart-7)",
  insight: "var(--chart-1)", ideas: "var(--chart-3)",
};
/** Text drawn on a solid chart colour: a fixed near-black in both themes (spec §4.2). */
const ON_CHART = "#000";
/** Text on the income and expense colours: white in the light theme, black in the dark one, where those colours are brighter (white was 3.3:1 there). */
const ON_SIGNAL = "text-white dark:text-black";
const REST = "var(--chart-rest)";

export { longMonth };
export const dayLabel = (d: ISODate) => `${WEEKDAY_SHORT[weekday(d)]} ${parts(d).d} ${MONTH_SHORT[parts(d).m - 1]}`;
const shortDay = (d: ISODate) => `${parts(d).d} ${MONTH_SHORT[parts(d).m - 1]}`;
/** "1–30 Sep", or "25 Sep – 24 Oct" when the logical month straddles two calendar months. */
function rangeLabel(r: Range): string {
  const a = parts(r.from), b = parts(r.to);
  return a.m === b.m ? `${a.d}–${b.d} ${MONTH_SHORT[a.m - 1]}` : `${a.d} ${MONTH_SHORT[a.m - 1]} – ${b.d} ${MONTH_SHORT[b.m - 1]}`;
}
/** "25 Jan 2026 – 24 Jan 2027": a logical year that straddles two calendar years (month start day ≠ 1). */
const yearRangeLabel = (r: Range) => `${shortDay(r.from)} ${parts(r.from).y} – ${shortDay(r.to)} ${parts(r.to).y}`;
/** "8 pm" */
const hourLabel = (h: number) => `${h % 12 || 12} ${h < 12 ? "am" : "pm"}`;
/** "8–9 pm", or "11 am – 12 pm" across noon or midnight. */
export function hourRange(h: number): string {
  const next = (h + 1) % 24;
  return h < 12 === next < 12 ? `${h % 12 || 12}–${next % 12 || 12} ${h < 12 ? "am" : "pm"}` : `${hourLabel(h)} – ${hourLabel(next)}`;
}
/** "05:40" → "5:40 am" */
function timeLabel(t: string): string {
  const [h, m] = t.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}
/** The Stats page for a month key or a year key. */
const statsPath = (key: string) => (/^\d{4}$/.test(key) ? `/stats?period=yearly&year=${key}` : `/stats?month=${key}`);
const pct = (n: number) => `${Math.round(n * 100)}%`;
/** "34% kept", or "120% spent" when more went out than came in: a negative share kept reads badly. */
const keptText = (keptPct: number) => (keptPct < 0 ? `${100 - keptPct}% spent` : `${keptPct}% kept`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const joinAnd = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

// ---- the shared bones ----

/** The card surface: the page background with one chart hue mixed in (9%, 14% in dark mode; srgb, see the spec). */
export function CardFrame({ kind, children, className }: { kind: StoryCard["kind"]; children: ReactNode; className?: string }) {
  return (
    <section
      style={{ "--tint": TINT[kind] } as CSSProperties}
      className={cn(
        // a size container, so what is in it can go by the card's own width and height inside its padding (`/card`)
        "flex h-full flex-col select-none px-6 pt-14 pb-7 text-foreground [container:card/size]",
        "bg-[color-mix(in_srgb,var(--tint)_9%,var(--background))] dark:bg-[color-mix(in_srgb,var(--tint)_14%,var(--background))]",
        className,
      )}
    >
      {children}
    </section>
  );
}
const Label = ({ children }: { children: ReactNode }) => (
  <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">
    <i className="size-1.5 shrink-0 rounded-[2px]" style={{ background: "var(--tint)" }} />{children}
  </div>
);
/** The card's big number: 60px, or as large as fits the card on one line. */
const Num = ({ text, className }: { text: string; className?: string }) => (
  <div className="@container mt-1 mb-2.5">
    <div className={cn("font-semibold leading-none tracking-[-0.04em] whitespace-nowrap tabular", className)} style={{ fontSize: `min(60px, ${(100 / emWidth(text)).toFixed(2)}cqi)` }}>{text}</div>
  </div>
);
const H = ({ children, className, xl }: { children: ReactNode; className?: string; xl?: boolean }) => (
  <h2 className={cn("mb-1.5 font-semibold", xl ? "text-[44px] leading-none tracking-[-0.035em]" : "text-2xl leading-[1.15] tracking-[-0.02em]", className)}>{children}</h2>
);
const Ctx = ({ children, className }: { children: ReactNode; className?: string }) => <p className={cn("my-0.5 text-[15px] text-muted-foreground", className)}>{children}</p>;
const B = ({ children, className }: { children: ReactNode; className?: string }) => <b className={cn("font-medium text-foreground", className)}>{children}</b>;
/** The middle of the card: whatever is in it is vertically centred in the space the top and the footnote leave. */
const Vis = ({ children, className }: { children: ReactNode; className?: string }) => <div className={cn("flex min-h-0 flex-1 flex-col justify-center", className)}>{children}</div>;
const Foot = ({ children }: { children: ReactNode }) => <div className="mt-3.5 flex items-center justify-between gap-3 text-xs text-muted-foreground">{children}</div>;
const FootLink = ({ children, onClick }: { children: ReactNode; onClick?: () => void }) => (
  <button type="button" onClick={onClick} className="tap-target pointer-events-auto inline-flex shrink-0 items-center gap-1 font-medium text-foreground">{children}<ChevronRight className="size-3.5" /></button>
);
const Tiles = ({ children, three, className }: { children: ReactNode; three?: boolean; className?: string }) => <div className={cn("mt-3.5 grid gap-2", three ? "grid-cols-3 @max-[300px]/card:*:px-[7px] @max-[300px]/card:[&_.tile-value]:text-sm" : "grid-cols-2", className)}>{children}</div>;
function Tile({ label, value, hint, className, drill }: { label: ReactNode; value: ReactNode; hint?: ReactNode; className?: string; drill?: RecapDrill }) {
  const body = (
    <>
      <div className="mb-px flex items-center justify-between text-[10px] font-medium uppercase tracking-[0.06em] text-muted-foreground">{label}{drill ? <ChevronRight className="size-3" /> : null}</div>
      <div className="tile-value truncate text-[17px] font-semibold tracking-[-0.01em]">{value}</div>
      {hint ? <div className="line-clamp-2 text-xs text-muted-foreground">{hint}</div> : null}
    </>
  );
  const box = cn("min-w-0 rounded-lg border bg-card px-[11px] py-[9px]", className);
  return drill ? <Tap drill={drill} className={box}>{body}</Tap> : <div className={box}>{body}</div>;
}
/**
 * A part of a card that opens its entries in the drawer. It catches the tap the zones beneath the
 * card would take, so a tap on it never steps to the next card (a swipe still does).
 */
function Tap({ drill, children, className, style, label, hint }: {
  drill: RecapDrill; children?: ReactNode; className?: string; style?: CSSProperties; label?: string;
  /** Point at this one with a pulsing dot while hints are on: true for its centre, or the dot's position classes. */
  hint?: boolean | string;
}) {
  const open = useDrill();
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => open(drill)}
      style={style}
      className={cn("pointer-events-auto relative cursor-pointer text-left transition-opacity hover:opacity-85 active:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset", className)}
    >
      {children}
      {hint ? <HintDot className={typeof hint === "string" ? hint : undefined} /> : null}
    </button>
  );
}
/**
 * A pulsing white dot over one tappable part of a card, so the first recap shows what can be
 * tapped. One per card, each time a recap opens, until a drawer is opened in it (RecapPage turns them off).
 */
function HintDot({ className }: { className?: string }) {
  if (!useHints()) return null;
  return (
    <span aria-hidden="true" className={cn("pointer-events-none absolute z-10 flex size-2.5 animate-in fade-in-0 duration-700", className ?? "top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2")}>
      <span className="absolute inline-flex size-full rounded-full bg-white opacity-75 motion-safe:animate-ping" />
      <span className="relative inline-flex size-2.5 rounded-full bg-white shadow-[0_0_0_1.5px_rgba(0,0,0,0.25)]" />
    </span>
  );
}
/** Where a hint dot sits for a row: in the card's left gutter, level with the row. */
const GUTTER = "-left-[18px] top-1/2 -translate-y-1/2";
/** For a bar: near its foot, centred. */
const BAR_FOOT = "bottom-2 left-1/2 -translate-x-1/2";
/** A legend row that opens its entries: the three cells of `legendRow` on the Legend's own columns. */
const TapRow = ({ drill, children, hint, label, className }: { drill: RecapDrill; children: ReactNode; hint?: boolean | string; label?: string; className?: string }) => (
  <Tap drill={drill} hint={hint} label={label} className={cn("col-span-3 -mx-1.5 grid grid-cols-subgrid items-center rounded px-1.5 py-px pointer-coarse:py-3", className)}>{children}</Tap>
);
/** For a TapRow whose entries open from somewhere else on the card as well: tight when the card is short. */
const SHORT_ROW = "[@container_card_(max-height:600px)]:pointer-coarse:py-1";
const Swatch = ({ color }: { color: string }) => <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: color }} />;
/** A legend row: swatch, name, amount; three cells of the grid that holds them. */
const legendRow = (key: string, color: string, name: ReactNode, amount: ReactNode, muted = false) => [
  <Swatch key={`${key}-s`} color={color} />,
  <span key={`${key}-n`} className={cn("truncate", muted && "text-muted-foreground")}>{name}</span>,
  <span key={`${key}-a`} className={cn("text-right tabular", muted && "text-muted-foreground")}>{amount}</span>,
];
const Legend = ({ children, className }: { children: ReactNode; className?: string }) => <div className={cn("grid grid-cols-[auto_1fr_auto] items-center gap-x-2.5 gap-y-[5px] text-[13px]", className)}>{children}</div>;
/** The month's colour signature: the top three categories at their share, the rest grey. Same order and colours as card 3 and Stats. */
function Strip({ strip, className }: { strip: RecapStrip; className?: string }) {
  if (!strip.length) return null;
  return (
    <div className={cn("flex h-2.5 gap-0.5 overflow-hidden rounded-[3px]", className)}>
      {strip.map((c, i) => <i key={c.id} className="block h-full" style={{ width: pct(c.pct), background: colorAt(i, strip.length + 1) }} />)}
      <i className="block h-full flex-1" style={{ background: REST }} />
    </div>
  );
}
/** A change in spending: less is drawn in the income colour, more in the expense colour. */
function Delta({ change }: { change: number }) {
  const { pct: p, less } = pctChange(change);
  if (p === 0) return <B>the same as</B>;
  return (
    <span className={cn("inline-flex items-center gap-1 font-medium", less ? "text-income" : "text-expense")}>
      {less ? <ArrowDown className="size-4" /> : <ArrowUp className="size-4" />}{p}% {less ? "less" : "more"} than
    </span>
  );
}

/**
 * Dragging a finger or the pointer across a row of bars, as on Stats: `at` is the bar under it, and
 * each move to another bar plays the same quiet tick. Only that move changes state, so a drag
 * re-renders the card once per bar, not once per pixel. Spread `bind` on the element the bars sit in.
 */
function useScrub(n: number) {
  const [at, setAt] = useState<number | null>(null);
  // A finger cannot pick one bar out of thirty by a tap. On a touch screen a touch picks the bar under it,
  // which stays picked: tapping that bar again, or the callout above it (44px to a finger), opens it.
  const touch = useRef({ on: false, again: false });
  const pick = (e: React.PointerEvent<HTMLElement>) => {
    if ((e.target as Element).closest(".scrub-callout")) return at;
    const r = e.currentTarget.getBoundingClientRect();
    const i = Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * n)));
    if (i !== at) { setAt(i); play("tick"); }
    return i;
  };
  const bind = {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      touch.current.on = e.pointerType === "touch";
      if (touch.current.on) touch.current.again = pick(e) === at;
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => { pick(e); },
    onPointerLeave: (e: React.PointerEvent<HTMLElement>) => { if (e.pointerType !== "touch") setAt(null); },
    onPointerCancel: (e: React.PointerEvent<HTMLElement>) => { if (e.pointerType !== "touch") setAt(null); },
    // the first touch on a bar only picks it
    onClickCapture: (e: React.MouseEvent<HTMLElement>) => {
      if (touch.current.on && !touch.current.again && !(e.target as Element).closest(".scrub-callout")) { e.stopPropagation(); e.preventDefault(); }
    },
    // a drag that starts on the bars is theirs, not a swipe to the next card (useSwipe leaves an open row alone)
    "data-swipe-row": "open",
  };
  return { at, bind };
}
/** A bar that is not the one being scrubbed steps back. For the element that holds the bar. */
const dimmed = (scrub: { at: number | null }, i: number) => (scrub.at !== null && scrub.at !== i ? "opacity-40" : "");
/** What rides above bar `i` of `n`: its label and its figure, rolling as the scrub moves. It hangs towards the middle, so it never runs off the card. */
function Callout({ i, n, label, value, className, drill }: { i: number; n: number; label: string; value?: string; className?: string;
  /** What the bar opens: the callout is then a button for it, the way in for a finger (useScrub). */
  drill?: RecapDrill;
}) {
  const right = i > n * 0.6;
  const style = right ? { right: pct((n - i - 0.5) / n) } : { left: pct((i + 0.5) / n) };
  const text = <>{right ? "" : "← "}{label}{value ? <> · <RollingNumber value={value} className="font-medium text-foreground" /></> : null}{right ? " →" : ""}</>;
  const cls = cn("absolute top-0 text-[11px] whitespace-nowrap text-muted-foreground", className);
  if (drill) return <Tap drill={drill} label={`${label}: see its entries`} className={cn("scrub-callout tap-target z-10", cls)} style={style}>{text}</Tap>;
  return <span className={cn("pointer-events-none", cls)} style={style}>{text}</span>;
}

// ---- the cards ----

type Props<K extends RecapCard["kind"]> = { card: Extract<RecapCard, { kind: K }>; month: MonthKey; onClose?: () => void };

export function CoverCard({ card, month }: Props<"cover">) {
  if (card.scope === "year") {
    const straddles = parts(card.range.from).d !== 1;
    return (
      <CardFrame kind="cover">
        <Vis>
          <Label>Your year in money</Label>
          <div className="mb-1.5 text-[88px] font-semibold leading-none tracking-[-0.05em]">{month}</div>
          {card.title ? <Ctx className="text-[17px] font-medium text-foreground">{card.title}</Ctx> : null}
          <Ctx className="mt-[18px]"><B>{plural(card.entries, "entry", "entries")}</B> across {plural(card.days, "day")}</Ctx>
          <Ctx>{straddles ? `${yearRangeLabel(card.range)} · ` : ""}{plural(card.count, "card")} · under a minute</Ctx>
        </Vis>
        <Strip strip={card.strip} />
        <Foot><span>UnMoney</span><span className="inline-flex items-center gap-1 font-medium text-foreground">Tap to start<ChevronRight className="size-3.5" /></span></Foot>
      </CardFrame>
    );
  }
  const { y } = parseMonthKey(month);
  return (
    <CardFrame kind="cover">
      <Vis>
        <Label>Your recap</Label>
        <H xl>{longMonth(month)}</H>
        <H xl className="mt-0.5 font-medium text-muted-foreground">{y}</H>
        {card.title ? <Ctx className="mt-3 text-[17px] font-medium text-foreground">{card.title}</Ctx> : null}
        <Ctx className="mt-[18px]"><B>{plural(card.entries, "entry", "entries")}</B> across {plural(card.days, "day")}</Ctx>
        <Ctx>{rangeLabel(card.range)} · {plural(card.count, "card")} · about 30 seconds</Ctx>
      </Vis>
      <Strip strip={card.strip} />
      <Foot><span>UnMoney</span><span className="inline-flex items-center gap-1 font-medium text-foreground">Tap to start<ChevronRight className="size-3.5" /></span></Foot>
    </CardFrame>
  );
}

export function TotalCard({ card, month }: Props<"total">) {
  const { fmt } = useApp();
  const year = card.scope === "year";
  const max = Math.max(card.amount, card.prev ?? 0, 1);
  const bar = (label: string, amount: number, now: boolean) => (
    <div className="my-1.5 grid grid-cols-[44px_1fr_auto] items-center gap-2.5 text-[13px]">
      <span className={now ? "font-medium text-foreground" : "text-muted-foreground"}>{label}</span>
      <i className={cn("block h-[26px] rounded", now ? "bg-expense" : "opacity-45")} style={{ width: pct(amount / max), background: now ? undefined : REST }} />
      <span className={cn("font-medium tabular", !now && "text-muted-foreground")}>{fmt(amount)}</span>
    </div>
  );
  return (
    <CardFrame kind="total">
      <Vis>
        <Label>You spent</Label>
        <Num text={fmt(card.amount)} className="text-expense" />
        {card.change !== undefined && card.prevLabel ? <Ctx className="flex items-center gap-1"><Delta change={card.change} /> {card.prevLabel}</Ctx> : null}
        {year && card.perMonth !== undefined
          ? <Ctx>about <B><Money amount={card.perMonth} /> a month</B> · <Money amount={card.perDay} /> a day</Ctx>
          : <Ctx>about <B><Money amount={card.perDay} /> a day</B></Ctx>}
        <div className="mt-7">
          {card.prev !== undefined && card.prevLabel ? bar(year ? card.prevLabel : card.prevLabel.slice(0, 3), card.prev, false) : null}
          {bar(year ? month : longMonth(month).slice(0, 3), card.amount, true)}
        </div>
      </Vis>
      <Foot><span>The same figure as Expenses on Stats{year ? ", Annually" : ""}</span></Foot>
    </CardFrame>
  );
}

export function CategoriesCard({ card, month }: Props<"categories">) {
  const nav = useNavigate();
  const { fmt } = useApp();
  const year = card.scope === "year";
  const n = card.top.length + card.rest.count;
  const lead = card.top[0];
  const second = card.top[1];
  const topTwo = lead.pct + (second?.pct ?? 0);
  const rest: RecapDrill = { kind: "rest", exclude: card.top.map((t) => t.id) };
  return (
    <CardFrame kind="categories">
      <Label>Where it went</Label>
      {year ? (
        <>
          <H className="line-clamp-2">{lead.name}{second ? `, then ${second.name}` : ""}</H>
          <Ctx>Together <B>{topTwo >= 0.48 && topTwo <= 0.52 ? "half the year" : `${pct(topTwo)} of the year`}</B></Ctx>
        </>
      ) : (
        <>
          <H>{lead.name} took the biggest slice</H>
          <Ctx><B><Money amount={lead.amount} /></B> · {plural(card.lead.count, "entry", "entries")} · {fmt(card.lead.avg)} each on average</Ctx>
        </>
      )}
      <Vis>
        <div className="my-3.5 mb-3 flex max-h-[280px] min-h-[190px] flex-1 flex-col gap-[3px] overflow-hidden rounded-lg">
          {card.top.map((t, i) => (
            <Tap key={t.id} drill={{ kind: "category", id: t.id }} hint={i === 0} label={`${t.name}: see its entries`} className="flex min-h-6 items-center justify-between px-3 text-sm font-medium pointer-coarse:min-h-11 [@container_card_(max-height:500px)]:pointer-coarse:min-h-8" style={{ flex: Math.max(t.pct, 0.02), background: colorAt(i, n), color: ON_CHART }}>
              <span className="min-w-0 truncate">{t.name}</span><span className="ml-2 font-normal">{pct(t.pct)}</span>
            </Tap>
          ))}
          {card.rest.count ? (
            <Tap drill={rest} label="See the other categories" className="flex min-h-6 items-center justify-between px-3 text-sm font-medium text-foreground pointer-coarse:min-h-11 [@container_card_(max-height:500px)]:pointer-coarse:min-h-8" style={{ flex: Math.max(card.rest.pct, 0.02), background: REST }}>
              <span className="min-w-0 truncate">{plural(card.rest.count, "other category", "other categories")}</span><span className="ml-2 font-normal">{pct(card.rest.pct)}</span>
            </Tap>
          ) : null}
        </div>
        {/* on a short card the legend closes up (its rows open what the bars do) so every bar fits at 44px, 32px on the very shortest */}
        <Legend>
          {card.top.slice(0, 3).map((t, i) => <TapRow key={t.id} drill={{ kind: "category", id: t.id }} className={SHORT_ROW}>{legendRow(t.id, colorAt(i, n), t.name, fmt(t.amount))}</TapRow>)}
          {!year && card.rest.count ? <TapRow drill={rest} className={SHORT_ROW}>{legendRow("rest", REST, "Everything else", fmt(card.rest.amount), true)}</TapRow> : null}
        </Legend>
      </Vis>
      <Foot><span>{plural(n, "category", "categories")} · tap one for its entries</span><FootLink onClick={() => nav(statsPath(month))}>Open Stats</FootLink></Foot>
    </CardFrame>
  );
}

export function BiggestCard({ card }: Props<"biggest">) {
  const nav = useNavigate();
  const drill = useDrill();
  const { fmt, accountName, categoryLabel } = useApp();
  const title = (tx: Tx) => tx.note.trim() || categoryLabel(tx) || (tx.type === "transfer" ? `Transfer to ${accountName(tx.toAccountId)}` : "Uncategorised");
  const line = (tx: Tx) => [tx.type === "transfer" ? "Transfer" : categoryLabel(tx) || "Uncategorised", accountName(tx.accountId), dayLabel(tx.date)].join(" · ");
  const year = card.scope === "year";
  // card.amount is what counted (a transfer's amount plus its fee), the same figure the closer shows
  const rows = [{ tx: card.tx, note: title(card.tx), amount: card.amount }, ...card.runnersUp];
  const together = rows.length === 1 ? "The one entry" : rows.length === 2 ? "Top two together" : "Top three together";
  const period = year ? "the year" : "the month";
  return (
    <CardFrame kind="biggest">
      <Vis>
        <Label>Biggest single spend</Label>
        <Num text={fmt(card.amount)} className="text-expense" />
        <H className="line-clamp-2">{title(card.tx)}</H>
        <Ctx><B>{pct(card.share)}</B> of {period} in one entry{year ? ` · ${dayLabel(card.tx.date)}` : ""}</Ctx>
        <div className="mt-[22px] overflow-hidden rounded-lg border bg-card">
          {rows.map((r, i) => (
            <button key={r.tx._id} type="button" onClick={() => nav(`/t/${r.tx._id}`)} className="pointer-events-auto relative flex w-full items-center gap-3 border-b px-3 py-2.5 text-left last:border-b-0 hover:bg-accent/40 active:bg-accent">
              {i === 0 ? <HintDot className="top-1/2 left-1 -translate-y-1/2" /> : null}
              <span className="w-4 text-center text-xs text-muted-foreground">{i + 1}</span>
              <div className={cn("min-w-0 flex-1 text-sm", i === 0 && "font-medium")}><span className="block truncate">{r.note}</span><small className="line-clamp-2 text-xs font-normal text-muted-foreground">{line(r.tx)}</small></div>
              <Money amount={r.amount} kind="expense" className="text-sm" />
            </button>
          ))}
        </div>
      </Vis>
      {year
        ? <Foot><span>Your ten largest: {pct(card.topShare)} of the year</span><FootLink onClick={() => drill({ kind: "largest", count: 10 })}>See all ten</FootLink></Foot>
        : <Foot><span>{together}: {pct(card.topShare)} of the month</span><FootLink onClick={() => drill({ kind: "largest", count: 10 })}>Top ten</FootLink></Foot>}
    </CardFrame>
  );
}

export function DaysCard({ card }: Props<"days">) {
  const { fmt } = useApp();
  const days = card.perDay;
  const scrub = useScrub(days.length);
  const bi = days.findIndex((d) => d.date === card.busiest);
  const busiest = days[bi];
  const max = Math.max(1, ...days.map((d) => d.amount));
  const at = (f: number) => parts(days[Math.round((days.length - 1) * f)].date).d;
  // the busiest day is named until a drag across the bars names another, with what it came to
  const named = days[scrub.at ?? bi];
  return (
    <CardFrame kind="days">
      <Label>Your days</Label>
      <H>Busiest: {dayLabel(card.busiest)}</H>
      <Ctx className="truncate"><B><Money amount={busiest.amount} /></B> in {plural(busiest.count, "entry", "entries")}{card.busiestNotes.length ? ` · ${joinAnd(card.busiestNotes)}` : ""}</Ctx>
      <Vis>
        <div {...scrub.bind} className="relative my-1.5 flex h-[150px] items-end gap-[3px]">
          <Callout i={scrub.at ?? bi} n={days.length} label={`${WEEKDAY_SHORT[weekday(named.date)]} ${parts(named.date).d}`} value={scrub.at !== null ? fmt(named.amount) : undefined} drill={{ kind: "day", date: named.date }} />
          {days.map((d, i) => {
            const wk = weekday(d.date) === 0 || weekday(d.date) === 6;
            const zero = d.amount === 0;
            // the whole column is the button, so a short bar is as easy to hit as a tall one
            return (
              <Tap key={d.date} drill={{ kind: "day", date: d.date }} hint={d.date === card.busiest && BAR_FOOT} label={dayLabel(d.date)} className={cn("flex h-full min-w-0 flex-1 items-end", dimmed(scrub, i))}>
                <i
                  className={cn("bar-grow-y block w-full rounded-t-[2px]", zero ? "opacity-40" : d.date === card.busiest ? "bg-expense" : wk ? "bg-expense opacity-55" : "bg-expense opacity-40")}
                  style={{ height: zero ? 3 : `${Math.max(2, Math.round((d.amount / max) * 100))}%`, background: zero ? REST : undefined, "--i": i / 3 } as CSSProperties}
                />
              </Tap>
            );
          })}
        </div>
        <div className="flex justify-between text-[11px] text-muted-foreground">
          <span>{shortDay(days[0].date)}</span><span>{at(0.25)}</span><span>{at(0.5)}</span><span>{at(0.75)}</span><span>{shortDay(days[days.length - 1].date)}</span>
        </div>
        <Tiles three>
          <Tile label="No-spend" value={plural(card.noSpend, "day")} />
          <Tile label="Weekends" value={pct(card.weekendShare)} hint="of spend" />
          <Tile label="Per day" value={card.entriesPerDay.toFixed(1)} hint="entries" />
        </Tiles>
      </Vis>
      <Foot><span>Lighter bars are weekends · drag across, or tap a bar for that day</span></Foot>
    </CardFrame>
  );
}

export function RepeatCard({ card }: Props<"repeat">) {
  const { fmt } = useApp();
  const note = card.note;
  const bars = note ? [{ text: note.text, count: note.count }, ...card.nextNotes] : [];
  return (
    <CardFrame kind="repeat">
      <Vis>
        <Label>On repeat</Label>
        {note ? (
          <>
            <H xl className="line-clamp-2">“{note.text}”</H>
            <Ctx className="mt-1.5"><B>{note.count} times</B> · {fmt(note.amount)} altogether · {fmt(Math.round(note.amount / note.count))} each</Ctx>
            <div className="mt-[22px]">
              {bars.map((b, i) => (
                <Tap key={b.text} drill={{ kind: "note", text: b.text }} hint={i === 0} label={`“${b.text}”: see its entries`} className="my-1.5 grid w-full grid-cols-[72px_1fr_28px] items-center gap-2.5 text-[13px] pointer-coarse:my-0 pointer-coarse:min-h-11">
                  <span className={cn("truncate", i === 0 ? "font-medium text-foreground" : "text-muted-foreground")}>{b.text}</span>
                  <i className={cn("block h-[22px] rounded", i === 0 ? "opacity-100" : "opacity-35")} style={{ width: pct(b.count / note.count), background: "var(--tint)" }} />
                  <span className="text-right font-medium tabular">{b.count}</span>
                </Tap>
              ))}
            </div>
          </>
        ) : (
          <>
            <H>{plural(card.scheduled!.count, "scheduled entry", "scheduled entries")}</H>
            <Ctx><B><Money amount={card.scheduled!.amount} /></B> added on schedule</Ctx>
          </>
        )}
        <Tiles>
          {card.account ? <Tile label="Most used method" value={card.account.name} hint={`${pct(card.account.share)} of spend`} drill={{ kind: "account", id: card.account.id }} /> : null}
          {card.scheduled ? <Tile label="Scheduled" value={<Money amount={card.scheduled.amount} />} hint={plural(card.scheduled.count, "repeat")} drill={{ kind: "scheduled" }} /> : null}
        </Tiles>
      </Vis>
      <Foot><span>Notes matched ignoring case</span></Foot>
    </CardFrame>
  );
}

/** "Shopping doubled", "Travel is new", "Transport: 40% less". */
function moverHeadline(m: { name: string; before: number; after: number }): string {
  if (m.before === 0) return `${m.name} is new`;
  if (m.after === 0) return `${m.name} dropped to nothing`;
  const ratio = m.after / m.before;
  if (ratio >= 2.95) return `${m.name} tripled`;
  if (ratio >= 1.95) return `${m.name} doubled`;
  if (ratio <= 0.52 && ratio >= 0.48) return `${m.name} halved`;
  const { pct: p, less } = pctChange(ratio - 1);
  return `${m.name}: ${p}% ${less ? "less" : "more"}`;
}

export function ChangesCard({ card }: Props<"changes">) {
  const { fmt } = useApp();
  const year = card.scope === "year";
  const [first, ...others] = card.movers;
  // the line is about the other movers: the headline already says what the first one did
  const firstRose = first.after > first.before;
  const fallers = others.filter((m) => m.after < m.before).map((m) => m.name);
  const risers = others.filter((m) => m.after > m.before).map((m) => m.name);
  const biggest = Math.max(1, ...card.movers.map((m) => Math.abs(m.after - m.before)));
  const line = fallers.length ? `${joinAnd(fallers)} fell${firstRose ? "" : " too"}` : risers.length ? `${joinAnd(risers)} rose${firstRose ? " too" : ""}` : "Nothing else moved by much";
  return (
    <CardFrame kind="changes">
      <Label>What changed since {card.prevLabel}</Label>
      <H className="line-clamp-2">{moverHeadline(first)}</H>
      <Ctx className="truncate">{line}</Ctx>
      <Vis>
        {card.movers.map((m) => {
          const up = m.after > m.before;
          // a year shows a rise of 2× or more as "N×" (spec §4.2, card 10)
          const delta = m.before === 0 ? "new" : m.after === 0 ? "gone" : year && m.after / m.before >= 2 ? `${(m.after / m.before).toFixed(1).replace(/\.0$/, "")}×` : `${up ? "+" : "−"}${pctChange(m.pct!).pct}%`;
          return (
            <Tap key={m.id} drill={{ kind: "category", id: m.id }} hint={m === first && GUTTER} label={`${m.name}: see its entries`} className="grid w-full grid-cols-[1fr_96px_auto] items-center gap-3 border-b py-2.5 last:border-b-0">
              <div className="min-w-0 text-[15px]"><span className="block truncate">{m.name}</span><small className="block text-xs text-muted-foreground tabular">{fmt(m.before)} → {fmt(m.after)}</small></div>
              <div className="relative h-[18px]">
                <span className="absolute top-0 bottom-0 left-1/2 w-px bg-muted-foreground/50" />
                <i className={cn("absolute top-[3px] block h-3 rounded-[3px]", up ? "left-1/2 bg-expense" : "right-1/2 bg-income")} style={{ width: pct((Math.abs(m.after - m.before) / biggest) * 0.5) }} />
              </div>
              <span className={cn("text-right text-sm font-medium whitespace-nowrap tabular", up ? "text-expense" : "text-income")}>{delta}</span>
            </Tap>
          );
        })}
      </Vis>
      <Foot><span>Only moves above {year ? "2% of the year’s" : "5% of the month’s"} total</span></Foot>
    </CardFrame>
  );
}

export function InOutCard({ card }: Props<"inout">) {
  const { fmt } = useApp();
  const year = card.scope === "year";
  const spentShare = Math.min(1, card.spent / card.income);
  const over = card.keptPct < 0;
  const foot = year
    ? (card.prevKeptPct !== undefined ? `Last year: ${keptText(card.prevKeptPct)}` : "No income recorded the year before")
    : (card.prevKeptPct !== undefined ? `Last month: ${keptText(card.prevKeptPct)}` : "No income recorded the month before");
  return (
    <CardFrame kind="inout">
      <Vis>
        <Label>In vs out</Label>
        <Num text={`${over ? 100 - card.keptPct : card.keptPct}%`} />
        <H className="-mt-1">of what came in, {over ? "spent" : "kept"}</H>
        <div className="my-3.5 mb-2.5 flex h-12 gap-1 overflow-hidden rounded-md">
          <i className={cn("flex h-full items-center overflow-hidden bg-expense px-2.5 text-[13px] font-medium whitespace-nowrap", ON_SIGNAL)} style={{ width: spentShare < 1 ? pct(spentShare) : undefined, flex: spentShare < 1 ? undefined : 1 }}>Spent {fmt(card.spent)}</i>
          {spentShare < 1 ? <i className={cn("flex h-full flex-1 items-center overflow-hidden bg-income px-2.5 text-[13px] font-medium whitespace-nowrap", ON_SIGNAL)}>Kept</i> : null}
        </div>
        <Legend className="mb-1.5">
          <TapRow drill={{ kind: "income" }} hint="-left-2 top-1/2 -translate-y-1/2">{legendRow("in", "var(--income)", "Income", <Money amount={card.income} kind="income" />)}</TapRow>
          {legendRow("out", "var(--expense)", "Spent", <Money amount={card.spent} kind="expense" />)}
          {legendRow("kept", REST, "Kept", <Money amount={card.income - card.spent} />)}
        </Legend>
        {year && card.bestMonth ? (
          <Tiles>
            <Tile label="Best month" value={longMonth(card.bestMonth.month)} hint={keptText(card.bestMonth.keptPct)} drill={{ kind: "month", month: card.bestMonth.month }} />
          </Tiles>
        ) : null}
      </Vis>
      <Foot><span>{foot}</span></Foot>
    </CardFrame>
  );
}

/**
 * What went into SIPs: the total, each SIP's share (tap for its payments) and the change from the
 * month or year before. SIPs are not spending, so this is the only card that counts them.
 */
export function InvestedCard({ card }: Props<"invested">) {
  const { fmt } = useApp();
  const year = card.scope === "year";
  const top = card.sips.slice(0, 4);
  const rest = card.sips.slice(4);
  const vs = card.prev !== undefined && card.prevLabel ? (() => {
    const { pct: p, less } = pctChange((card.total - card.prev) / card.prev);
    return p === 0 ? `The same as ${card.prevLabel}` : `${p}% ${less ? "less" : "more"} than ${card.prevLabel} (${fmt(card.prev)})`;
  })() : `Nothing went into SIPs the ${year ? "year" : "month"} before`;
  return (
    <CardFrame kind="invested">
      <Vis>
        <Label>Invested</Label>
        <Num text={fmt(card.total)} />
        <H className="-mt-1">into {plural(card.sips.length, "SIP")}</H>
        <Ctx>{plural(card.count, "payment")}, not counted as spending{year && card.perMonth ? ` · about ${fmt(card.perMonth)} a month` : ""}</Ctx>
        <Legend className="mt-4">
          {top.map((s, i) => (
            <TapRow key={s.id} drill={{ kind: "sip", id: s.id }} label={`${s.name}: see its payments`} hint={i === 0 ? "-left-2 top-1/2 -translate-y-1/2" : undefined}>
              {legendRow(s.id, colorAt(i, top.length + 1), <>{s.name} <span className="text-muted-foreground">×{s.count}</span></>, <Money amount={s.amount} />)}
            </TapRow>
          ))}
          {rest.length ? legendRow("rest", REST, `${plural(rest.length, "more SIP")}`, <Money amount={rest.reduce((n, s) => n + s.amount, 0)} />, true) : null}
        </Legend>
      </Vis>
      <Foot><span>{vs}</span></Foot>
    </CardFrame>
  );
}

/**
 * One budget's month: name and what was left (or how far over), a bar of spending against the limit
 * (past it, the overshoot in full colour beyond the line), and the day it went over or its run of months.
 */
function BudgetRow({ row, hint, unit = "month" }: { row: RecapBudgetRow; hint?: boolean; unit?: "month" | "year" }) {
  const { fmt } = useApp();
  const overText = useOverText();
  const over = row.spent > row.limit;
  const used = row.limit > 0 ? row.spent / row.limit : 1;
  const line = over ? row.limit / row.spent : undefined;
  const notes = [
    over ? `${Math.round(used * 100)}%` : `${Math.round(used * 100)}% of ${fmt(row.limit)}`,
    row.was !== undefined ? `${row.was > row.limit - row.carry ? "cut" : "raised"} from ${fmt(row.was)}` : null,
    row.overOn ? `over on ${shortDay(row.overOn)}` : null,
    row.streak >= 2 ? `${over ? "over" : "held"} ${row.streak} ${unit}s running` : null,
  ].filter(Boolean).join(" · ");
  const body = (
    <>
      <div className="flex items-baseline justify-between gap-3 text-[13px]">
        <span className="truncate font-medium">{row.name}</span>
        <span className={cn("shrink-0 font-medium tabular", over ? "text-expense" : "text-budget-left")}>{over ? overText(row) : `${fmt(row.limit - row.spent)} left`}</span>
      </div>
      <div className="relative mt-1 flex h-2.5 overflow-hidden rounded-full bg-foreground/10">
        {line !== undefined
          ? <><i className="block h-full bg-expense/45" style={{ width: pct(line) }} /><i className="block h-full flex-1 bg-expense" /><i className="absolute inset-y-0 w-0.5 bg-foreground" style={{ left: pct(line) }} /></>
          : <i className="block h-full rounded-full bg-budget-left" style={{ width: pct(Math.min(1, used)) }} />}
      </div>
      <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{notes}</div>
    </>
  );
  return row.id === "total" ? <div>{body}</div> : <Tap drill={{ kind: "category", id: row.id }} hint={hint ? GUTTER : undefined} className="-mx-1.5 block w-[calc(100%+12px)] rounded px-1.5 py-0.5">{body}</Tap>;
}

/** Twelve squares for one budget's year: held in the income colour, over in the expense colour, faint before it existed. */
function BudgetYearRowView({ row }: { row: RecapBudgetYearRow }) {
  const { fmt } = useApp();
  const short = useShortMoney();
  const months = row.held + row.over;
  const body = (
    <>
      <div className="flex items-baseline justify-between gap-3 text-[13px]">
        <span className="truncate font-medium">{row.name}</span>
        <span className={cn("shrink-0 tabular", row.over ? "text-expense" : "text-muted-foreground")}>{row.over ? `over in ${row.over} · ${fmt(row.overBy)}` : months > 1 ? `held all ${months}` : "held"}</span>
      </div>
      <div className="mt-1 grid grid-cols-12 gap-[3px]">
        {row.months.map((o, i) => <i key={i} title={MONTH_SHORT[i]} className={cn("block h-3 rounded-[3px]", o === "over" ? "bg-expense" : o === "held" ? "bg-budget-left" : "bg-foreground/10")} />)}
      </div>
      {row.change ? (
        <div className="mt-0.5 text-[11px] text-muted-foreground">
          {short(row.change.from)} → {short(row.change.to)} from {MONTH_SHORT[row.change.month]} · spent {short(row.change.avgBefore)} a month before, {short(row.change.avgAfter)} after
        </div>
      ) : null}
    </>
  );
  return row.id === "total" ? <div>{body}</div> : <Tap drill={{ kind: "category", id: row.id }} className="-mx-1.5 block w-[calc(100%+12px)] rounded px-1.5 py-0.5">{body}</Tap>;
}

/** The two most telling facts about a month's budgets, for the tiles under its rows. */
function budgetFacts(rows: RecapBudgetRow[], prev: { held: number; total: number } | undefined, held: number, prevName: string, fmt: (n: number) => string) {
  const facts: { label: string; value: string; hint: string }[] = [];
  const isOver = (r: RecapBudgetRow) => r.spent > r.limit;
  const again = rows.filter((r) => isOver(r) && r.streak >= 2).sort((a, b) => b.streak - a.streak)[0];
  if (again) facts.push({ label: "Again", value: again.name, hint: `over ${again.streak} months running` });
  const run = rows.filter((r) => !isOver(r) && r.streak >= 2).sort((a, b) => b.streak - a.streak)[0];
  if (run) facts.push({ label: "On a run", value: run.name, hint: `held ${run.streak} months running` });
  const close = rows.filter((r) => !isOver(r) && r.limit > 0 && r.spent / r.limit >= 0.9).sort((a, b) => b.spent / b.limit - a.spent / a.limit)[0];
  if (close) facts.push({ label: "Close call", value: close.name, hint: `${fmt(close.limit - close.spent)} to spare` });
  if (prev) facts.push({ label: `vs ${prevName}`, value: `${prev.held} of ${prev.total} held`, hint: held > prev.held ? `${plural(held - prev.held, "more", "more")} held now` : held < prev.held ? `${plural(prev.held - held, "fewer", "fewer")} held now` : "the same as now" });
  const roomy = rows.filter((r) => !isOver(r) && r.limit > 0).sort((a, b) => a.spent / a.limit - b.spent / b.limit)[0];
  if (roomy) facts.push({ label: "Most room", value: roomy.name, hint: `${Math.round((roomy.spent / roomy.limit) * 100)}% used` });
  return facts.slice(0, 2);
}

export function BudgetsCard({ card, month }: Props<"budgets">) {
  const nav = useNavigate();
  const { fmt } = useApp();
  const b = card.budgets;
  if (card.scope === "year") {
    const rows = card.yearRows ?? [];
    const annual = card.annual ?? [];
    // annual budgets alone: the year's card reads like a month's, with runs counted in years
    if (!rows.length) {
      const worstA = annual.find((r) => r.spent > r.limit);
      return (
        <CardFrame kind="budgets">
          <Vis>
            <Label>Annual budgets</Label>
            <H>{b.held === b.total ? (b.total === 1 ? "Your annual budget held" : `All ${b.total} annual budgets held`) : `${b.held} of ${b.total} held`}</H>
            <Ctx>{worstA
              ? <><B>{worstA.name}</B> went over by <B><Money amount={worstA.spent - worstA.limit} kind="expense" /></B>{worstA.overOn ? <> on {shortDay(worstA.overOn)}</> : null}</>
              : <>with <B className="text-budget-left"><Money amount={annual.reduce((s, r) => s + Math.max(0, r.limit - r.spent), 0)} /></B> to spare</>}</Ctx>
            <div className="mt-4 space-y-2.5">{annual.slice(0, 5).map((r, i) => <BudgetRow key={r.id} row={r} unit="year" hint={i === 0} />)}</div>
          </Vis>
          <Foot><span>Your annual budgets</span><FootLink onClick={() => nav(`/budget?period=yearly&year=${month}`)}>Budget</FootLink></Foot>
        </CardFrame>
      );
    }
    const steady = rows.filter((r) => !r.over && r.held >= 3).sort((x, y) => y.held - x.held)[0];
    const worst = rows.find((r) => r.over);
    const longest = rows.filter((r) => r.run >= 2).sort((x, y) => y.run - x.run)[0];
    const overBy = rows.filter((r) => r.id !== "total").reduce((s, r) => s + r.overBy, 0);
    // the sentence above already names the one that never went over
    const showLongest = !!longest && !(worst && steady && steady.id === longest.id);
    return (
      <CardFrame kind="budgets">
        <Vis>
          <Label>Budgets</Label>
          <H>{b.held} of {b.total} {b.total === 1 ? "month" : "months"} within budget</H>
          <Ctx>
            {worst ? <><B>{worst.name}</B> went over in {plural(worst.over, "month")}, <B><Money amount={worst.overBy} kind="expense" /></B> in all</> : "Every budget held in every month"}
            {steady && worst ? <>; <B>{steady.name}</B> never did</> : null}
          </Ctx>
          <div className="mt-4 space-y-2.5">{rows.slice(0, annual.length ? 3 : 5).map((r) => <BudgetYearRowView key={r.id} row={r} />)}</div>
          <div className="mt-1 grid grid-cols-12 gap-[3px] text-center text-[9px] text-muted-foreground" aria-hidden="true">{MONTH_SHORT.map((m, i) => <span key={i}>{m[0]}</span>)}</div>
          {annual.length ? (
            <>
              <div className="mt-4 mb-1.5 text-[10px] font-medium uppercase tracking-[0.06em] text-muted-foreground">Annual budgets</div>
              <div className="space-y-2.5">{annual.slice(0, 2).map((r) => <BudgetRow key={r.id} row={r} unit="year" />)}</div>
            </>
          ) : null}
          {!annual.length && (showLongest || overBy) ? (
            <Tiles>
              {showLongest ? <Tile label="Longest run" value={longest.name} hint={`held ${longest.run} months in a row`} /> : null}
              {overBy ? <Tile label="Over in all" value={fmt(overBy)} hint="across category budgets" /> : null}
            </Tiles>
          ) : null}
        </Vis>
        <Foot><span>Each monthly budget, month by month</span><FootLink onClick={() => nav("/budget")}>Budget</FootLink></Foot>
      </CardFrame>
    );
  }
  const rows = card.rows ?? [];
  const worst = rows.find((r) => r.spent > r.limit);
  const total = rows.find((r) => r.id === "total");
  const spare = total ? total.limit - total.spent : rows.reduce((s, r) => s + Math.max(0, r.limit - r.spent), 0);
  const early = worst?.overOn && card.end ? diffDays(worst.overOn, card.end) : 0;
  const facts = budgetFacts(rows, card.prev, b.held, longMonth(shiftMonth(month, -1)), fmt);
  return (
    <CardFrame kind="budgets">
      <Vis>
        <Label>Budgets</Label>
        <H>{b.held === b.total ? (b.total === 1 ? "Your budget held" : `All ${b.total} budgets held`) : `${b.held} of ${b.total} held`}</H>
        <Ctx>
          {worst
            ? <><B>{worst.name}</B> went over by <B><Money amount={worst.spent - worst.limit} kind="expense" /></B>{early > 0 ? <>, {plural(early, "day")} before the month was out</> : null}</>
            : <>with <B className="text-budget-left"><Money amount={spare} /></B> to spare</>}
        </Ctx>
        <div className="mt-4 space-y-2.5">{rows.slice(0, 4).map((r, i) => <BudgetRow key={r.id} row={r} hint={i === rows.findIndex((x) => x.id !== "total")} />)}</div>
        {rows.length > 4 ? <div className="mt-1.5 text-xs text-muted-foreground">and {plural(rows.length - 4, "more", "more")}{rows.slice(4).every((r) => r.spent <= r.limit) ? ", all held" : ""}</div> : null}
        {facts.length ? <Tiles>{facts.map((f) => <Tile key={f.label} label={f.label} value={f.value} hint={f.hint} />)}</Tiles> : null}
      </Vis>
      <Foot><span>{rows.some((r) => r.carry) ? "Limits include what carried over" : "Your monthly budgets"}</span><FootLink onClick={() => nav(`/budget?month=${month}`)}>Budget</FootLink></Foot>
    </CardFrame>
  );
}

export function CloserCard({ card, month, onClose }: Props<"closer">) {
  const nav = useNavigate();
  const { fmt } = useApp();
  const s = card.summary;
  const year = card.scope === "year";
  const name = year ? month : longMonth(month);
  const y = year ? "" : String(parseMonthKey(month).y);
  const rows = posterRows(s, year, fmt);
  const meta = year ? `${plural(s.entries, "entry", "entries")} · ${plural(s.days, "day")}` : `${rangeLabel(s.range)} · ${plural(s.entries, "entry", "entries")}`;
  const file = usePosterFile({
    title: name, sub: y || undefined, meta, rows, rest: REST,
    strip: s.strip.map((c, i) => ({ pct: c.pct, color: colorAt(i, s.strip.length + 1) })),
  }, `unmoney-recap-${month}.png`);
  // the phone's share sheet takes the image where it can (Messages, WhatsApp, Photos…); everywhere else it is a download
  const canShare = !!file && typeof navigator.canShare === "function" && navigator.canShare({ files: [file] });
  async function share() {
    if (!file) return;
    try { await navigator.share({ files: [file], title: `${year ? name : `${name} ${y}`} · UnMoney` }); }
    catch (e) { if (!(e instanceof DOMException && e.name === "AbortError")) toast.error("Couldn’t share it"); }
  }
  function download() {
    if (!file) return;
    const url = URL.createObjectURL(file);
    const a = document.createElement("a");
    a.href = url;
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  // on a wide screen the card is 560 px tall, so the poster's title tightens a little; on any short card its rows close up until they all fit
  const row = (r: PosterRow) => (
    <div key={r.key} className="flex min-h-[21px] shrink basis-[37px] items-center justify-between gap-3 border-b text-sm last:border-b-0">
      <span className="whitespace-nowrap text-muted-foreground">{r.label}</span>
      <b className={cn("flex min-w-0 justify-end font-medium tabular", r.tone === "income" && "text-income", r.tone === "expense" && "text-expense", r.tone === "budgetLeft" && "text-budget-left")}>{r.name ? <><span className="truncate">{r.name}</span><span className="shrink-0 whitespace-pre"> · {r.value}</span></> : <span className="truncate">{r.value}</span>}</b>
    </div>
  );
  return (
    <CardFrame kind="closer">
      <Label>Keep this one</Label>
      <Vis>
        {/* the poster: the thing to keep, and what Share and Download send as an image (poster.ts draws the same rows) */}
        <div className="relative isolate flex flex-col overflow-hidden rounded-[14px] border bg-card px-4 pt-4 pb-3 shadow-card *:shrink-0 lg:pt-3">
          {/* the watermark: the mark, large and faint, off the bottom-right corner */}
          <svg viewBox="128 160 256 192" aria-hidden="true" className="pointer-events-none absolute -right-6 -bottom-4 -z-10 w-48 fill-foreground opacity-[0.045]"><path d={MARK} /></svg>
          {year
            ? <div className="text-[40px] font-semibold leading-none tracking-[-0.03em] lg:text-[32px]">{name}</div>
            : <div className="text-[30px] font-semibold leading-none tracking-[-0.03em] lg:text-[26px]">{name}<br /><span className="font-medium text-muted-foreground">{y}</span></div>}
          <div className="mt-1.5 mb-3 text-xs text-muted-foreground lg:mb-2">{meta}</div>
          <Strip strip={s.strip} className="mb-1.5" />
          <div className="flex min-h-0 flex-col !shrink">{rows.map(row)}</div>
          {/* the signature, quiet: no rule above it, at half strength */}
          <div className="mt-2.5 flex items-center gap-1.5 text-[11px] text-muted-foreground opacity-60">
            <Logo size={14} wordmark={false} />
            <span className="mr-auto font-semibold tracking-[-0.01em] text-foreground">UnMoney</span>
            <span>unmoney.vikrantbhat.com</span>
          </div>
        </div>
        <div className="pointer-events-auto mt-3.5 flex gap-2 lg:mt-3">
          <Button size="lg" className="h-10 flex-1 lg:h-9" onClick={() => nav(statsPath(month))}>{year ? `Open ${month} in Stats` : "Open in Stats"}</Button>
          {canShare ? <Button size="lg" variant="outline" className="h-10 flex-1 lg:h-9" onClick={() => void share()}><Share2 />Share</Button> : null}
          <Button size="lg" variant="outline" className={cn("h-10 lg:h-9", canShare ? "px-3" : "flex-1")} aria-label="Download image" title="Download image" disabled={!file} onClick={download}>
            <Download />{canShare ? null : "Download"}
          </Button>
        </div>
      </Vis>
      <Foot><span>Every {year ? "year’s recap stays on Recaps" : "month’s recap stays on Stats"}</span><FootLink onClick={onClose}>Done</FootLink></Foot>
    </CardFrame>
  );
}

/**
 * The poster as a PNG file, made once when the card opens: the share sheet on iOS only opens
 * straight from the tap, so the image has to be ready before it.
 */
function usePosterFile(poster: Poster, name: string): File | null {
  const [file, setFile] = useState<File | null>(null);
  const key = JSON.stringify(poster);
  useEffect(() => {
    let live = true;
    posterImage(poster).then((b) => { if (live) setFile(new File([b], name, { type: "image/png" })); }).catch(() => undefined);
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, name]);
  return file;
}

// ---- the year's own cards (yearly spec §4.2) ----

export function MonthsCard({ card }: Props<"months">) {
  const { fmt } = useApp();
  const max = Math.max(1, ...card.perMonth.map((m) => m.amount));
  const priciest = card.perMonth.find((m) => m.month === card.priciest)!;
  const scrub = useScrub(card.perMonth.length);
  return (
    <CardFrame kind="months">
      <Label>Month by month</Label>
      <H>{longMonth(card.priciest)} cost the most</H>
      <Ctx className="truncate"><B><Money amount={priciest.amount} /></B>{card.ratio > 0 && card.lightest !== card.priciest ? <> · {card.ratio.toFixed(1)}× {longMonth(card.lightest)}, your lightest</> : null}</Ctx>
      <Vis>
        {/* the priciest bar is solid expense, the lightest the income colour; both carry their amount above */}
        <div {...scrub.bind} className="my-2.5 mb-1 flex h-[140px] items-end gap-[5px] pt-4">
          {card.perMonth.map((m, i) => {
            const hi = m.month === card.priciest, lo = m.month === card.lightest;
            const h = m.amount ? Math.max(2, Math.round((m.amount / max) * 100)) : 0;
            return (
              <Tap key={m.month} drill={{ kind: "month", month: m.month }} hint={hi && BAR_FOOT} label={longMonth(m.month)} className={cn("relative h-full min-w-0 flex-1", dimmed(scrub, i))}>
                <i className={cn("bar-grow-y absolute inset-x-0 bottom-0 block rounded-t-[3px]", hi ? "bg-expense" : lo ? "bg-income opacity-90" : "bg-expense opacity-40")} style={{ height: `${h}%`, "--i": i } as CSSProperties} />
                {/* the dearest and the lightest carry their amount; a drag across the bars moves it to the bar under the finger */}
                {(scrub.at === null ? hi || lo : scrub.at === i) && m.amount ? <span className="absolute left-1/2 -translate-x-1/2 text-[10px] whitespace-nowrap text-foreground" style={{ bottom: `calc(${h}% + 3px)` }}>{fmt(m.amount)}</span> : null}
              </Tap>
            );
          })}
        </div>
        <div className="grid grid-cols-12 text-center text-[10px] text-muted-foreground">{card.perMonth.map((m) => <span key={m.month}>{MONTH_SHORT[parseMonthKey(m.month).m - 1][0]}</span>)}</div>
        <Tiles three>
          <Tile label="Above average" value={plural(card.aboveAvg, "month")} />
          <Tile label="Quietest" value={MONTH_SHORT[parseMonthKey(card.lightest).m - 1]} drill={{ kind: "month", month: card.lightest }} />
          <Tile label="Swing" value={`±${pct(card.swing)}`} hint="vs the average" />
        </Tiles>
      </Vis>
      <Foot><span>Each month’s spend · drag across, or tap a bar for its entries</span></Foot>
    </CardFrame>
  );
}

export function Top5Card({ card }: Props<"top5">) {
  const { fmt } = useApp();
  const first = card.notes[0];
  const every = card.everyDays === undefined ? "" : card.everyDays < 1.05 ? "about one a day" : `one every ${card.everyDays.toFixed(1)} days`;
  return (
    <CardFrame kind="top5">
      <Label>Your top five</Label>
      <H>The things you logged most</H>
      <Vis>
        <div className="mt-2.5">
          {card.notes.map((n, i) => (
            <Tap key={n.text} drill={{ kind: "note", text: n.text }} hint={i === 0 && GUTTER} label={`“${n.text}”: see its entries`} className="flex w-full items-center gap-3.5 border-b py-2 last:border-b-0 pointer-coarse:min-h-11">
              <span className={cn("w-[30px] shrink-0 text-[28px] font-semibold leading-none tracking-[-0.03em]", i === 0 ? "text-foreground" : "text-muted-foreground")}>{i + 1}</span>
              <div className="min-w-0 flex-1 text-[17px] font-semibold tracking-[-0.01em]">
                <span className="block truncate">{n.text}</span>
                <small className="line-clamp-2 text-xs font-normal text-muted-foreground">{fmt(n.amount)} · {fmt(Math.round(n.amount / n.count))} each</small>
              </div>
              <span className="text-sm font-medium tabular">{n.count}×</span>
              <ChevronRight className="-ml-2 size-4 shrink-0 text-muted-foreground" />
            </Tap>
          ))}
        </div>
      </Vis>
      <Foot><span className="truncate">{first && every ? `${first.text}: ${every}` : "Notes matched ignoring case"}</span></Foot>
    </CardFrame>
  );
}

export function CalendarCard({ card }: Props<"calendar">) {
  const days = card.perDay;
  const max = Math.max(1, ...days.map((d) => d.amount));
  const busiest = days.find((d) => d.date === card.busiest) ?? days[0];
  return (
    <CardFrame kind="calendar">
      <Label>Your year, day by day</Label>
      <H>Busiest: {dayLabel(card.busiest)}</H>
      <Ctx className="truncate"><B><Money amount={busiest.amount} /></B> in {plural(busiest.count, "entry", "entries")}{card.busiestNotes.length ? ` · ${joinAnd(card.busiestNotes)}` : ""}</Ctx>
      <Vis>
        {/* one row per logical month, a cell per day: expense colour by share of the busiest day, grey when nothing was spent */}
        <div className="my-3 mb-1.5 grid grid-cols-[26px_1fr] items-center gap-y-0.5">
          {card.rows.map((row) => {
            const start = diffDays(days[0].date, row.from);
            return (
              <Fragment key={row.month}>
                <span className="text-[10px] leading-none text-muted-foreground">{MONTH_SHORT[parseMonthKey(row.month).m - 1]}</span>
                <span className="grid gap-0.5" style={{ gridTemplateColumns: "repeat(31, minmax(0, 1fr))" }}>
                  {Array.from({ length: 31 }, (_, i) => {
                    const d = i < row.days ? days[start + i] : undefined;
                    if (!d) return <i key={i} className="invisible block aspect-square" />;
                    const zero = d.amount === 0;
                    return (
                      <Tap key={d.date} drill={{ kind: "day", date: d.date }} hint={d.date === card.busiest} label={dayLabel(d.date)} className="block aspect-square">
                        <i
                          className={cn("block size-full rounded-[2px]", zero ? "bg-foreground opacity-[0.07]" : "bg-expense", d.date === card.busiest && "outline-2 outline-offset-1 outline-foreground")}
                          style={zero ? undefined : { opacity: 0.18 + 0.82 * (d.amount / max) }}
                        />
                      </Tap>
                    );
                  })}
                </span>
              </Fragment>
            );
          })}
        </div>
        <div className="flex items-center justify-end gap-1 text-[10px] text-muted-foreground">
          <span>less</span>{[0.2, 0.45, 0.7, 1].map((o) => <i key={o} className="block size-2 rounded-[2px] bg-expense" style={{ opacity: o }} />)}<span>more</span>
        </div>
        <Tiles three>
          <Tile label="No-spend" value={plural(card.noSpend, "day")} />
          <Tile label="Longest streak" value={plural(card.streak, "day")} hint="logging daily" />
          <Tile label="Spend day" value={WEEKDAY_SHORT[card.spendDay.weekday]} hint={`${pct(card.spendDay.share)} of the year`} />
        </Tiles>
      </Vis>
      <Foot><span>Darker days cost more · tap a day for its entries</span></Foot>
    </CardFrame>
  );
}

export function ClockCard({ card }: Props<"clock">) {
  const max = Math.max(1, ...card.perHour);
  const scrub = useScrub(24);
  return (
    <CardFrame kind="clock">
      <Vis>
        <Label>On the clock</Label>
        <H xl>{hourRange(card.peakHour)}</H>
        <Ctx className="mt-1.5">Your spending hour · <B>{pct(card.eveningShare)}</B> of entries after 7 pm</Ctx>
        <div {...scrub.bind} className="relative mt-6 mb-1 flex h-[110px] items-end gap-0.5">
          {scrub.at !== null ? <Callout i={scrub.at} n={24} label={hourRange(scrub.at)} value={plural(card.perHour[scrub.at], "entry", "entries")} className="-top-5" drill={{ kind: "hour", hour: scrub.at }} /> : null}
          {card.perHour.map((v, h) => (
            <Tap key={h} drill={{ kind: "hour", hour: h }} hint={h === card.peakHour && BAR_FOOT} label={hourRange(h)} className={cn("flex h-full min-w-0 flex-1 items-end", dimmed(scrub, h))}>
              <i className={cn("bar-grow-y block w-full rounded-t-[2px]", h === card.peakHour ? "opacity-100" : "opacity-35")} style={{ height: `${Math.max(2, Math.round((v / max) * 100))}%`, background: "var(--tint)", "--i": h / 2 } as CSSProperties} />
            </Tap>
          ))}
        </div>
        <div className="flex justify-between text-[11px] text-muted-foreground"><span>12 am</span><span>6 am</span><span>12 pm</span><span>6 pm</span><span>11 pm</span></div>
        <Tiles>
          <Tile label="Mornings" value={pct(card.morningShare)} hint="before noon" />
          {card.first ? <Tile label="Earliest" value={timeLabel(card.first.time)} hint={`${card.first.note}, ${shortDay(card.first.date)}`} drill={{ kind: "day", date: card.first.date }} /> : null}
        </Tiles>
      </Vis>
      <Foot><span>Entries with a time ({card.timed.toLocaleString()} of {card.total.toLocaleString()}) · drag across, or tap an hour</span></Foot>
    </CardFrame>
  );
}

export function MethodsCard({ card }: Props<"methods">) {
  const { fmt } = useApp();
  const lead = card.top[0];
  const max = Math.max(1, ...card.top.map((m) => m.amount));
  const most = card.mostEntries;
  const foot = !most ? "" : most.id !== lead.id ? `${most.name}: ${plural(most.count, "entry", "entries")}, ${fmt(most.avg)} each on average` : `${lead.name}: ${plural(most.count, "entry", "entries")}`;
  return (
    <CardFrame kind="methods">
      <Vis>
        <Label>Paid with</Label>
        <H xl className="line-clamp-2">{lead.name}</H>
        <Ctx className="mt-1.5"><B>{pct(card.share)}</B> of the year went through one method</Ctx>
        <div className="mt-2.5 grid grid-cols-[1fr_auto] items-center gap-x-2.5 gap-y-1.5 text-[13px]">
          {card.top.map((m) => (
            <Tap key={m.id} drill={{ kind: "account", id: m.id }} hint={m === lead && "-left-2 top-1/2 -translate-y-1/2"} label={`${m.name}: see its entries`} className="col-span-2 -mx-1.5 grid grid-cols-subgrid items-center rounded px-1.5 py-0.5 pointer-coarse:py-3">
              <div className="flex min-w-0 items-center gap-2">
                <i className="block h-2 shrink-0 rounded-[2px]" style={{ width: `max(4px, calc(${(m.amount / max).toFixed(3)} * min(150px, 100cqi - 215px)))`, background: "var(--tint)" }} />
                <span className="truncate">{m.name}</span>
              </div>
              <span className="tabular">{fmt(m.amount)}</span>
            </Tap>
          ))}
        </div>
      </Vis>
      <Foot><span className="line-clamp-2">{foot}</span></Foot>
    </CardFrame>
  );
}

export function NewCard({ card, month }: Props<"new">) {
  const { fmt } = useApp();
  const first = card.items[0];
  const verb = first.kind === "account" ? "paying with" : "logging";
  return (
    <CardFrame kind="new">
      <Vis>
        <Label>New this year</Label>
        <H className="line-clamp-2">You started {verb} {first.name} in {MONTH_LONG[parts(first.first).m - 1]}</H>
        <Ctx><B>{plural(first.count, "entry", "entries")}</B> since · {fmt(first.amount)}</Ctx>
        <div className="mt-5 overflow-hidden rounded-lg border bg-card">
          {card.items.map((it) => (
            <Tap key={`${it.kind}-${it.id}`} hint={it === first && "top-1/2 left-1 -translate-y-1/2"} drill={it.kind === "account" ? { kind: "account", id: it.id } : { kind: "category", id: it.id }} label={`${it.name}: see its entries`} className="flex w-full items-center gap-3 border-b px-3 py-2.5 last:border-b-0">
              <div className="min-w-0 flex-1 text-sm">
                <span className="block truncate">{it.name}</span>
                <small className="block truncate text-xs text-muted-foreground">{it.kind === "account" ? "new method · " : ""}first on {shortDay(it.first)} · {plural(it.count, "entry", "entries")}</small>
              </div>
              <span className="text-sm tabular">{fmt(it.amount)}</span>
              <ChevronRight className="-ml-1.5 size-4 shrink-0 text-muted-foreground" />
            </Tap>
          ))}
        </div>
      </Vis>
      <Foot><span>Categories and methods with no entries before {month}</span></Foot>
    </CardFrame>
  );
}

export function PersonalityCard({ card }: Props<"personality">) {
  return (
    <CardFrame kind="personality">
      <Vis>
        <Label>Your spending personality</Label>
        <H xl>{card.archetype}</H>
        <Ctx className="mt-2">{card.why}</Ctx>
        <div className="mt-[22px]">
          {card.traits.map((t) => (
            <div key={t.label} className="flex items-center gap-2.5 border-b py-[7px] text-[13px] last:border-b-0">
              <i className="block size-2 shrink-0 rounded-[2px]" style={{ background: "var(--tint)", opacity: t.matched ? 1 : 0.3 }} />
              <span className={cn("min-w-0 flex-1 truncate", t.matched ? "text-foreground" : "text-muted-foreground")}>{t.label}</span>
              <b className="font-medium whitespace-nowrap">{t.value}</b>
            </div>
          ))}
        </div>
      </Vis>
      <Foot><span>Picked by fixed rules from these figures</span></Foot>
    </CardFrame>
  );
}

// ---- Claude's cards: a finding it chose, in its words, over the chart the code made for it (shared/recapFindings.ts) ----

const FINDING_LABEL: Record<FindingType, string> = {
  climb: "Climbing", spike: "Out of the ordinary", low: "A light month", drivers: "What was behind it", without: "One-offs",
  pace: "The month’s pace", habit: "On repeat", weekday: "Your week", missing: "Gone quiet",
  peak: "One big month", shift: "A year of two halves", oneoffs: "One-offs", growing: "On repeat", stopped: "Gone quiet",
};

/** Bars oldest first (or one per weekday): the ones the finding is about in the card's hue, the rest grey. Drag across for each bar's figure. */
function BarsChart({ chart }: { chart: Extract<FindingChart, { kind: "bars" }> }) {
  const short = useShortMoney();
  const n = chart.bars.length;
  const scrub = useScrub(n);
  const max = Math.max(1, ...chart.bars.map((b) => b.value));
  const figure = (v: number) => (chart.unit === "money" ? short(v) : `${v}×`);
  // a year's twelve months: closer together, an initial under each (the callout has the whole label)
  const many = n > 8;
  // at rest the figure sits on the last bar the finding is about
  const at = scrub.at ?? chart.bars.findLastIndex((b) => b.on);
  return (
    <div>
      <div {...scrub.bind} className={cn("relative flex h-[170px] items-end pt-6", many ? "gap-1" : "gap-2")}>
        {at >= 0 ? <Callout i={at} n={n} label={chart.bars[at].label} value={figure(chart.bars[at].value)} /> : null}
        {chart.bars.map((b, i) => (
          <span key={i} className={cn("pointer-events-auto flex h-full min-w-0 flex-1 items-end transition-opacity", dimmed(scrub, i))}>
            <i className={cn("bar-grow-y block w-full rounded-t-[4px]", !b.on && "opacity-45")} style={{ height: b.value ? `${Math.max(2, Math.round((b.value / max) * 100))}%` : 3, background: b.on ? "var(--tint)" : REST, "--i": i } as CSSProperties} />
          </span>
        ))}
      </div>
      <div className={cn("mt-1.5 flex text-center text-[11px] text-muted-foreground", many ? "gap-1" : "gap-2")}>{chart.bars.map((b, i) => <span key={i} className="min-w-0 flex-1 truncate">{many ? b.label[0] : b.label}</span>)}</div>
    </div>
  );
}

/** A part of a whole, and what is in the part. */
function SplitChart({ chart }: { chart: Extract<FindingChart, { kind: "split" }> }) {
  const { fmt } = useApp();
  return (
    <div>
      <div className="mb-3.5 flex h-11 gap-1 overflow-hidden rounded-md">
        <i className="bar-grow-x block h-full" style={{ width: pct(chart.total ? chart.part / chart.total : 0), background: "var(--tint)" }} />
        <i className="block h-full flex-1 opacity-45" style={{ background: REST }} />
      </div>
      <Legend>
        {chart.items.flatMap((it, i) => legendRow(`i${i}`, "var(--tint)", it.label, fmt(it.amount)))}
        {chart.total > chart.part ? legendRow("rest", REST, "Everything else", fmt(chart.total - chart.part), true) : null}
      </Legend>
    </div>
  );
}

/** How much of the month's spending had gone by each day: this month against the months before, with the halfway line. */
function PaceChart({ chart }: { chart: Extract<FindingChart, { kind: "line" }> }) {
  const path = (c: number[]) => c.map((share, i) => `${i ? "L" : "M"}${((i / Math.max(1, c.length - 1)) * 100).toFixed(1)} ${(100 - share * 100).toFixed(1)}`).join(" ");
  return (
    <div>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="h-[150px] w-full overflow-visible" role="img" aria-label="The share of the month’s spending gone by each day, this month and in the months before">
        <line x1="0" x2="100" y1="50" y2="50" stroke="var(--muted-foreground)" strokeOpacity="0.5" strokeDasharray="2 3" vectorEffect="non-scaling-stroke" />
        <path d={path(chart.usual)} fill="none" stroke={REST} strokeWidth="2" strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
        <path d={path(chart.now)} fill="none" stroke="var(--tint)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="mt-1 mb-3 flex justify-between text-[11px] text-muted-foreground"><span>Day 1</span><span>dotted line: half spent</span><span>Day {chart.now.length}</span></div>
      <Legend>
        {legendRow("now", "var(--tint)", "This month", "")}
        {legendRow("usual", REST, "The months before", "", true)}
      </Legend>
    </div>
  );
}

/**
 * "A one-off?" under a card about a category's jump in a month. Yes leaves that month out of what is
 * usual for the category in the recaps that follow (their averages, findings and suggested budgets);
 * no keeps it in. Tapping the answer again takes it back. It is kept in settings, so it syncs.
 */
function OneOff({ categoryId, month }: { categoryId: Id<"categories">; month: MonthKey }) {
  const { settings } = useApp();
  const update = useOp("settings.update");
  const all = settings.recapOneOffs ?? [];
  const answer = all.find((o) => o.categoryId === categoryId && o.month === month)?.yes;
  const set = (yes: boolean) => {
    const rest = all.filter((o) => !(o.categoryId === categoryId && o.month === month));
    void update({ patch: { recapOneOffs: [...rest, ...(answer === yes ? [] : [{ categoryId, month, yes }])].slice(-RECAP_ONE_OFFS_MAX) } });
  };
  const choice = (yes: boolean, label: string) => (
    <button type="button" aria-pressed={answer === yes} onClick={() => set(yes)} className={cn("tap-target pointer-events-auto cursor-pointer rounded-full border px-3 py-1 text-xs font-medium", answer === yes ? "border-foreground bg-foreground text-background" : "bg-card text-foreground")}>{label}</button>
  );
  return (
    <div className="mt-3 flex items-center gap-2 text-[13px] text-muted-foreground">
      <span className="mr-auto">{answer === true ? "Left out of what’s usual from now on" : answer === false ? "Counted as usual spending" : "A one-off?"}</span>
      {choice(true, "Yes")}{choice(false, "No")}
    </div>
  );
}

export function InsightCard({ card, month }: { card: RecapAiCard; month: MonthKey }) {
  const { fmt, categoryById } = useApp();
  const drill = decodeDrill(card.drill ?? null, undefined);
  // the question is for a jump in one category in one month: a month's recap, a spike or what was behind it, a category still there
  const jumped = /^\d{4}-\d{2}$/.test(month) && (card.type === "spike" || card.type === "drivers") && drill?.kind === "category" && categoryById.has(drill.id) ? (drill.id as Id<"categories">) : null;
  return (
    <CardFrame kind="insight">
      <Label>{FINDING_LABEL[card.type] ?? "Worth a look"}</Label>
      <H className="line-clamp-3">{fillMoney(card.headline, fmt)}</H>
      <Ctx className="line-clamp-4">{fillMoney(card.text, fmt)}</Ctx>
      <Vis>
        {card.chart.kind === "bars" ? <BarsChart chart={card.chart} /> : card.chart.kind === "split" ? <SplitChart chart={card.chart} /> : <PaceChart chart={card.chart} />}
        {jumped ? <OneOff categoryId={jumped} month={month} /> : null}
      </Vis>
      <Foot>
        <span className="inline-flex items-center gap-1.5"><WandSparkles className="size-3.5 shrink-0" />Found by UnMoney, worded by AI</span>
        {drill ? <Tap drill={drill} hint="-left-4 top-1/2 -translate-y-1/2" className="inline-flex shrink-0 items-center gap-1 font-medium text-foreground">See the entries<ChevronRight className="size-3.5" /></Tap> : null}
      </Foot>
    </CardFrame>
  );
}

/**
 * The budgets Claude suggested, to try before setting one: drag the amount and see which of the last
 * months it would have held, from the ledger as it is now. Nothing changes until "Set" is tapped,
 * and then as the ordinary budget op, from the current month on. This card waits to be stepped past.
 */
export function IdeasCard({ budgets, month }: { budgets: RecapInsights["budgets"]; month: MonthKey }) {
  const view = useView();
  const { fmt, settings, categoryById } = useApp();
  const short = useShortMoney();
  const today = useToday();
  const upsert = useOp("budgets.upsert");
  const [pick, setPick] = useState(0);
  const [tried, setTried] = useState<Record<string, number>>({});
  // this month and the five before it, oldest first; a month with nothing in it (before the ledger began) is left out
  const months = useMemo(() => Array.from({ length: 6 }, (_, i) => shiftMonth(month, i - 5)).map((k) => {
    const r = monthRange(k, settings.monthStartDay);
    const stats = statsByCategory(view, r.from, r.to, "expense");
    return { k, total: stats.total, by: new Map(stats.items.map((it) => [it.id, it.amount])) };
  }).filter((m) => m.total > 0), [view, month, settings.monthStartDay]);
  const b = budgets[Math.min(pick, budgets.length - 1)];
  if (!b) return null;
  const spent = months.map((m) => m.by.get(b.categoryId) ?? 0);
  const unit = 10 ** settings.decimals;
  const top = Math.max(b.amount, ...spent);
  // steps of a tenth of the amount's size: 100 for thousands, 1,000 for tens of thousands
  const step = 10 ** Math.max(0, Math.floor(Math.log10(top / unit)) - 1) * unit;
  const amount = tried[b.categoryId] ?? b.amount;
  const held = spent.filter((s) => s <= amount).length;
  const now = view.budgets.find((x) => x.period === "monthly" && x.categoryId === b.categoryId)?.amount;
  const from = monthKeyForDate(today, settings.monthStartDay);
  return (
    <CardFrame kind="ideas">
      <Label>Try a budget</Label>
      <H className="flex"><span className="truncate">{categoryById.get(b.categoryId)?.name}</span><span className="shrink-0 whitespace-pre"> at <RollingNumber value={short(amount)} /></span></H>
      <Ctx>Would have held <B>{held} of {spent.length}</B> {spent.length === 1 ? "month" : "months"}</Ctx>
      {b.why ? <Ctx className="line-clamp-2 text-[13px]">{fillMoney(b.why, fmt)}</Ctx> : null}
      <Vis>
        {budgets.length > 1 ? (
          <div className="mb-4 flex flex-wrap gap-1.5">
            {budgets.map((x, i) => (
              <button key={x.categoryId} type="button" aria-pressed={i === pick} onClick={() => setPick(i)} className={cn("tap-target pointer-events-auto cursor-pointer rounded-full border px-2.5 py-1 text-xs", i === pick ? "border-foreground bg-foreground text-background" : "bg-card text-muted-foreground")}>
                {categoryById.get(x.categoryId)?.name}
              </button>
            ))}
          </div>
        ) : null}
        <div className="flex gap-1.5">
          {months.map((m, i) => (
            <div key={m.k} className="min-w-0 flex-1 text-center">
              <i className={cn("block h-9 rounded transition-colors", spent[i] <= amount ? "bg-income" : "bg-expense")} title={fmt(spent[i])} />
              <span className="mt-1 block text-[11px] text-muted-foreground">{MONTH_SHORT[parseMonthKey(m.k).m - 1]}</span>
            </div>
          ))}
        </div>
        {/* a drag on the slider is the slider's, not a swipe to the next card (useSwipe leaves an open row alone) */}
        <input
          type="range" data-swipe-row="open" aria-label={`Budget for ${categoryById.get(b.categoryId)?.name}`}
          className="pointer-events-auto mt-5 w-full cursor-pointer accent-foreground"
          min={step} max={Math.ceil((top * 1.2) / step) * step} step={step} value={amount}
          onChange={(e) => { setTried((t) => ({ ...t, [b.categoryId]: Number(e.target.value) })); play("tick"); }}
        />
        <div className="mt-1 flex justify-between text-[11px] text-muted-foreground"><span className="inline-flex items-center gap-1.5"><i className="block size-2 rounded-[2px] bg-income" />held<i className="ml-1.5 block size-2 rounded-[2px] bg-expense" />went over</span><span>{now !== undefined ? `Now ${short(now)}` : "No budget yet"}</span></div>
      </Vis>
      <Foot>
        <span className="inline-flex items-center gap-1.5"><WandSparkles className="size-3.5 shrink-0" />AI suggests {short(b.amount)}</span>
        {now === amount
          ? <span className="inline-flex items-center gap-1 font-medium text-foreground"><Check className="size-3.5" />Set</span>
          : <Button size="sm" className="pointer-events-auto h-8" onClick={() => void upsert({ categoryId: b.categoryId, period: "monthly", amount, from })}>Set from {monthLabel(from)}</Button>}
      </Foot>
    </CardFrame>
  );
}

/** The card for a `kind`. */
export function RecapCardView({ card, month, onClose }: { card: StoryCard; month: MonthKey; onClose: () => void }) {
  switch (card.kind) {
    case "insight": return <InsightCard card={card.card} month={month} />;
    case "ideas": return <IdeasCard budgets={card.budgets} month={month} />;
    case "cover": return <CoverCard card={card} month={month} />;
    case "total": return <TotalCard card={card} month={month} />;
    case "categories": return <CategoriesCard card={card} month={month} />;
    case "biggest": return <BiggestCard card={card} month={month} />;
    case "days": return <DaysCard card={card} month={month} />;
    case "repeat": return <RepeatCard card={card} month={month} />;
    case "changes": return <ChangesCard card={card} month={month} />;
    case "inout": return <InOutCard card={card} month={month} />;
    case "budgets": return <BudgetsCard card={card} month={month} />;
    case "invested": return <InvestedCard card={card} month={month} />;
    case "closer": return <CloserCard card={card} month={month} onClose={onClose} />;
    case "months": return <MonthsCard card={card} month={month} />;
    case "top5": return <Top5Card card={card} month={month} />;
    case "calendar": return <CalendarCard card={card} month={month} />;
    case "clock": return <ClockCard card={card} month={month} />;
    case "methods": return <MethodsCard card={card} month={month} />;
    case "new": return <NewCard card={card} month={month} />;
    case "personality": return <PersonalityCard card={card} month={month} />;
  }
}
