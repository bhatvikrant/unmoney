import { useRef, useState } from "react";
import { useReducedMotion } from "framer-motion";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Label, Pie, PieChart, ReferenceLine, Sector, usePlotArea, XAxis, YAxis } from "recharts";
import type { PieSectorDataItem } from "recharts/types/polar/Pie";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { useApp } from "@/lib/app";
import { toMajor } from "../../../shared/money";
import { colorAt, colouredCount } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { play } from "@/lib/sound";
import { RollingNumber } from "@/components/motion/RollingNumber";

export { colorAt, colouredCount, SERIES_SLOTS } from "@/lib/theme";

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const axisTick = (v: number) => (v === 0 ? "0" : compact.format(v));

/** One tooltip row: a swatch, the series name, and the amount in the app's money format. */
function Row({ color, name, value, hint }: { color: string; name: string; value: string; hint?: string }) {
  return (
    <div className="flex w-full items-center gap-2">
      <span className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: color }} />
      <span className="text-muted-foreground">{name}</span>
      {hint ? <span className="text-muted-foreground">· {hint}</span> : null}
      <span className="ml-auto pl-3 font-medium tabular text-foreground">{value}</span>
    </div>
  );
}

const pieConfig = { amount: { label: "Amount" } } satisfies ChartConfig;

export function CategoryPie({ items: all }: { items: { id: string; name: string; amount: number; pct: number }[] }) {
  // a category that refunds outweighed in the period has nothing to draw
  const items = all.filter((i) => i.amount > 0);
  const { fmt } = useApp();
  const n = colouredCount(items.length);
  const top = items.slice(0, n);
  const rest = items.slice(n).reduce((s, i) => s + i.amount, 0);
  // not "Other": that is also a default category, and two slices would share the name
  const data = rest ? [...top, { id: "rest", name: `${items.length - top.length} more`, amount: rest, pct: 0 }] : top;
  if (!data.length) return <div className="h-52 flex items-center justify-center text-sm text-muted-foreground">Nothing recorded in this period</div>;
  const total = data.reduce((s, d) => s + d.amount, 0);
  return (
    <ChartContainer config={pieConfig} className="mx-auto aspect-square h-60 w-full max-w-60">
      <PieChart>
        <ChartTooltip
          cursor={false}
          content={<ChartTooltipContent hideLabel formatter={(_v, _n, item) => <Row color={item.payload?.fill} name={item.payload?.name} value={fmt(item.payload?.amount)} hint={`${Math.round(((item.payload?.amount ?? 0) / total) * 100)}%`} />} />}
        />
        {/* 12 o'clock, clockwise: the same order as the list below */}
        <Pie data={data} dataKey="amount" nameKey="name" startAngle={90} endAngle={-270} innerRadius={64} outerRadius={92} paddingAngle={data.length > 1 ? 2 : 0} cornerRadius={3} minAngle={3} strokeWidth={0} isAnimationActive={false}
          activeShape={({ outerRadius = 0, ...props }: PieSectorDataItem) => <Sector {...props} outerRadius={outerRadius + 6} />}>
          {data.map((d, i) => <Cell key={d.id} fill={colorAt(i, items.length)} />)}
          <Label content={({ viewBox }) => {
            if (!viewBox || !("cx" in viewBox) || !("cy" in viewBox)) return null;
            const cx = Number(viewBox.cx), cy = Number(viewBox.cy);
            return (
              <text x={cx} y={cy} textAnchor="middle" dominantBaseline="middle">
                <tspan x={cx} y={cy - 8} className="fill-muted-foreground text-[11px]">Total</tspan>
                <tspan x={cx} y={cy + 12} className="fill-foreground text-[15px] font-semibold">{fmt(total)}</tspan>
              </text>
            );
          }} />
        </Pie>
      </PieChart>
    </ChartContainer>
  );
}

const barConfig = { major: { label: "Amount" } } satisfies ChartConfig;

/** As `columnAt`, for a line: its first and last points sit on the edges of the plot area, so the nearest point. */
function pointAt(e: React.MouseEvent<HTMLElement>, n: number, clamp = false) {
  const plot = e.currentTarget.querySelector(".recharts-cartesian-grid")?.getBoundingClientRect();
  // half a step past either edge is still the point on it
  const slack = plot && n > 1 ? plot.width / (n - 1) / 2 : 0;
  if (!plot || !plot.width || !n || (!clamp && (e.clientX < plot.left - slack || e.clientX > plot.right + slack))) return null;
  return Math.max(0, Math.min(n - 1, Math.round(((e.clientX - plot.left) / plot.width) * (n - 1))));
}

/**
 * The column under the pointer, from where it is in the plot area; outside it, null, or with `clamp` the nearest one.
 * Not the chart's own active index: on a touch screen its events carry the state from before the move, one column behind.
 */
function columnAt(e: React.MouseEvent<HTMLElement>, n: number, clamp = false) {
  const plot = e.currentTarget.querySelector(".recharts-cartesian-grid")?.getBoundingClientRect();
  if (!plot || !plot.width || !n || (!clamp && (e.clientX < plot.left || e.clientX > plot.right))) return null;
  return Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - plot.left) / plot.width) * n)));
}

/** How far a finger goes sideways before it is sliding along the chart. Less is a tap, or a scroll of the page that began here. */
const SLIDE_PX = 8;

/**
 * A finger on a chart, for what follows it: `onAt` is told of each column it reaches, and `onScrub` of the same ones
 * once the finger is sliding along the chart, then once more with `done` when it lifts (iOS sends no click after a
 * slide). A page scroll that began on the chart picks nothing: `onAt` gets null.
 */
function useFinger(at: (e: React.PointerEvent<HTMLElement>, clamp: boolean) => number | null, onAt: (i: number | null) => void, onScrub?: (index: number, done: boolean) => void) {
  const finger = useRef<{ i: number; x: number; sliding: boolean } | null>(null);
  const track = (e: React.PointerEvent<HTMLElement>) => {
    if (!e.isPrimary) return;
    // a slide that began on the chart keeps the first or last column when it runs past the edge
    const i = at(e, finger.current !== null);
    if (i === null) return;
    const f = finger.current ?? { i: -1, x: e.clientX, sliding: false };
    if (!finger.current) { finger.current = f; e.currentTarget.setPointerCapture(e.pointerId); }
    const began = !f.sliding && Math.abs(e.clientX - f.x) >= SLIDE_PX;
    if (began) f.sliding = true;
    const moved = i !== f.i;
    f.i = i;
    if (moved) onAt(i);
    if (f.sliding && (began || moved)) onScrub?.(i, false);
  };
  const lift = (e: React.PointerEvent<HTMLElement>) => {
    const f = finger.current;
    if (!e.isPrimary || !f) return;
    finger.current = null;
    // the browser took the touch over to scroll the page
    if (e.type === "pointercancel" && !f.sliding) { if (onScrub) onAt(null); return; }
    onScrub?.(f.i, true);
  };
  return { track, lift };
}

/**
 * The light band behind a column. Not the tooltip's own cursor: on iOS a tap on a bar redraws the bar under the finger,
 * so the mouse events that move that cursor never come, and the band stayed behind on the last column.
 */
function Lane({ index, n }: { index: number; n: number }) {
  const plot = usePlotArea();
  if (!plot || !n) return null;
  const width = plot.width / n;
  return <rect data-lane x={plot.x + index * width} y={plot.y} width={width} height={plot.height} className="pointer-events-none fill-muted" fillOpacity={0.5} />;
}

/** `onPick`: tapping a bar (anywhere in its column, so a tiny bar is still easy to hit) opens that period. */
/** `limit` draws the dashed line; `limits` (one per bar, else `limit`) decides which bars are over. */
/** `onScrub`: a finger is on this bar, for what follows the chart as it slides; `done` once it lifts. Goes with `selected`. */
/** `selected`: the bar being looked at; the others are dimmed. */
/**
 * A figure above the chart follows your finger or pointer across the bars, rolling to each bar's
 * amount with a quiet tick, and dims the other bars, with a light band behind the one shown; it rests on the selected bar, or the latest.
 * It takes a tooltip's place. Only a move to another bar changes state, so a drag redraws the chart
 * once per bar.
 */
export function TrendBars({ data, color = "var(--expense)", limit, limits, onPick, onScrub, selected }: { data: { label: string; amount: number }[]; color?: string; limit?: number; limits?: number[]; onPick?: (index: number) => void; onScrub?: (index: number, done: boolean) => void; selected?: number }) {
  const { fmt, settings } = useApp();
  const reduce = useReducedMotion();
  const [hover, setHover] = useState<number | null>(null);
  const rows = data.map((d, i) => ({ ...d, major: toMajor(d.amount, settings.decimals), limit: limits?.[i] ?? limit }));
  const fillFor = (d: { amount: number; limit?: number }) => (d.limit === undefined ? color : d.amount > d.limit ? "var(--expense)" : "var(--income)");
  const show = (i: number | null) => { if (i === hover) return; setHover(i); if (i !== null) play("tick"); };
  const finger = useFinger((e, clamp) => columnAt(e, rows.length, clamp), show, onScrub);
  const track = (e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerType === "touch") return finger.track(e);
    const i = columnAt(e, rows.length);
    if (i !== null) show(i);
  };
  const lift = (e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerType !== "touch") return;
    finger.lift(e);
    // the bar it lifted from is the selected one now, and follows the period from here on
    if (onScrub) setHover(null);
  };
  const focus = hover !== null && hover < rows.length ? hover : selected;
  const shown = rows[focus ?? rows.length - 1];
  // the arrow keys walk the bars, opening each where a tap would
  const walk = (e: React.KeyboardEvent<HTMLElement>) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const from = focus ?? rows.length - 1, i = from + step;
    if (!step || i < 0 || i >= rows.length) return;
    if (!onPick) return show(i);
    setHover(null);
    play("tick");
    onPick(i);
  };
  return (
    <div>
      {shown ? (
        <div className="flex items-baseline justify-between px-2 pb-1">
          <span className="text-xs text-muted-foreground">{shown.label}</span>
          <RollingNumber value={fmt(shown.amount)} className="text-xl font-semibold tracking-tight" />
        </div>
      ) : null}
      <ChartContainer config={barConfig} className={cn("h-48 w-full touch-pan-y", onPick && "cursor-pointer")} onClick={onPick ? (e) => { const i = columnAt(e, rows.length); if (i !== null) onPick(i); } : undefined}
        onKeyDown={walk} onPointerDown={track} onPointerMove={track} onPointerUp={lift} onPointerCancel={lift} onPointerLeave={(e) => { if (e.pointerType !== "touch") setHover(null); }}>
        <BarChart accessibilityLayer data={rows} margin={{ top: 12, right: 8, left: 0, bottom: 0 }} barCategoryGap="25%">
          <CartesianGrid vertical={false} />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} minTickGap={16} />
          <YAxis tickLine={false} axisLine={false} width={40} tickFormatter={axisTick} />
          {focus !== undefined ? <Lane index={focus} n={rows.length} /> : null}
          {limit !== undefined ? (
            <ReferenceLine y={toMajor(limit, settings.decimals)} stroke="var(--muted-foreground)" strokeDasharray="4 4" ifOverflow="extendDomain" />
          ) : null}
          {/* bars rise from the baseline on first view */}
          <Bar dataKey="major" fill={color} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={!reduce} animationDuration={450} animationEasing="ease-out">
            {limit !== undefined || focus !== undefined ? rows.map((d, i) => <Cell key={i} fill={limit !== undefined ? fillFor(d) : color} fillOpacity={focus === undefined || focus === i ? 1 : 0.35} />) : null}
          </Bar>
        </BarChart>
      </ChartContainer>
    </div>
  );
}

const lineConfig = { major: { label: "Balance", color: "var(--chart-1)" } } satisfies ChartConfig;

/** `onPick`, `onScrub` and `selected` as on TrendBars, where a point stands for a period: the selected one has a line through it. */
export function BalanceLine({ data, onPick, onScrub, selected }: { data: { label: string; balance: number }[]; onPick?: (index: number) => void; onScrub?: (index: number, done: boolean) => void; selected?: number }) {
  const { fmt, settings } = useApp();
  const finger = useFinger((e, clamp) => pointAt(e, data.length, clamp), (i) => { if (i !== null) play("tick"); }, onScrub);
  const touch = (on: (e: React.PointerEvent<HTMLElement>) => void) => (onScrub ? (e: React.PointerEvent<HTMLElement>) => { if (e.pointerType === "touch") on(e); } : undefined);
  const track = touch(finger.track), lift = touch(finger.lift);
  const mark = selected === undefined ? undefined : data[selected]?.label;
  const rows = data.map((d) => ({ ...d, major: toMajor(d.balance, settings.decimals) }));
  return (
    <ChartContainer config={lineConfig} className={cn("h-44 w-full touch-pan-y", onPick && "cursor-pointer")} onClick={onPick ? (e) => { const i = pointAt(e, data.length); if (i !== null) onPick(i); } : undefined}
      onPointerDown={track} onPointerMove={track} onPointerUp={lift} onPointerCancel={lift}>
      <AreaChart accessibilityLayer data={rows} margin={{ top: 12, right: 12, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id="balance-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--color-major)" stopOpacity={0.3} />
            <stop offset="100%" stopColor="var(--color-major)" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} interval="preserveStartEnd" minTickGap={24} />
        <YAxis tickLine={false} axisLine={false} width={44} tickFormatter={axisTick} domain={["auto", "auto"]} />
        {mark !== undefined ? <ReferenceLine x={mark} stroke="var(--muted-foreground)" strokeDasharray="4 4" /> : null}
        <ChartTooltip cursor={{ stroke: "var(--border)" }} content={<ChartTooltipContent formatter={(_v, _n, item) => <Row color="var(--color-major)" name="Balance" value={fmt(item.payload?.balance ?? 0)} />} />} />
        <Area type="monotone" dataKey="major" stroke="var(--color-major)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" fill="url(#balance-fill)"
          dot={rows.length <= 12 ? { r: 3, fill: "var(--color-major)", stroke: "var(--background)", strokeWidth: 2 } : false}
          activeDot={{ r: 5, fill: "var(--color-major)", stroke: "var(--background)", strokeWidth: 2 }} isAnimationActive={false} />
      </AreaChart>
    </ChartContainer>
  );
}
