import { useId, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { cn } from "@/lib/utils";
import { useLeaveTo } from "@/lib/nav";
import type { AiFeature } from "../../../shared/aiCost";
import { Info, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

/**
 * "How it works", beside an AI feature: opens that feature's section of the public features page
 * (pages/features/FeaturesPage.tsx). `newTab`: for a screen that holds work nothing else keeps (a
 * statement picked and matched in Import), which leaving would throw away: the page opens beside it.
 */
export function AiHow({ feature, className, newTab }: { feature: AiFeature; className?: string; newTab?: boolean }) {
  const leaveTo = useLeaveTo();
  const to = `/features#${feature}`;
  const cls = cn("whitespace-nowrap underline underline-offset-2 hover:text-foreground", className);
  if (newTab) return <Link to={to} target="_blank" rel="noopener" onClick={(e) => e.stopPropagation()} className={cls}>How it works</Link>;
  // through the leave guard: a half-filled entry asks before it is dropped
  return <Link to={to} onClick={(e) => { e.stopPropagation(); leaveTo(to, e); }} className={cls}>How it works</Link>;
}

/** Small (i) icon: explains on hover (desktop) and on tap (touch). */
export function InfoHint({ text, label = "What does this do?" }: { text: ReactNode; label?: string }) {
  const [open, setOpen] = useState(false);
  const [tip, setTip] = useState(false);
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  return (
    <TooltipProvider delayDuration={150}>
      <Popover open={open} onOpenChange={setOpen}>
        <Tooltip open={tip && !open} onOpenChange={setTip}>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label={label}
                onClick={stop}
                onKeyDown={stop}
                className="tap-target inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Info className="size-3.5" />
              </button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="top" align="start" className="max-w-72 text-left leading-snug">{text}</TooltipContent>
        </Tooltip>
        <PopoverContent side="top" align="start" className="w-72 p-3 text-xs leading-snug">{text}</PopoverContent>
      </Popover>
    </TooltipProvider>
  );
}

export function EmptyState({ title, hint, action, className }: { title: string; hint?: string; action?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col items-center justify-center text-center py-16 px-6 text-muted-foreground", className)}>
      <div className="text-sm font-medium text-foreground">{title}</div>
      {hint ? <div className="text-xs mt-1 max-w-xs">{hint}</div> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

/** `onHold`: holding the button down (or a right-click) does something else, e.g. the quick-add sheet; the click after the hold is swallowed. */
export function Fab({ onClick, onHold, label = "Add", className, icon, title }: { onClick: (e: MouseEvent<HTMLButtonElement>) => void; onHold?: () => void; label?: string; className?: string; icon?: ReactNode; title?: string }) {
  const press = useRef<{ timer: number; fired: boolean }>({ timer: 0, fired: false });
  const cancel = () => window.clearTimeout(press.current.timer);
  const hold = onHold ? {
    onPointerDown: () => { press.current.fired = false; cancel(); press.current.timer = window.setTimeout(() => { press.current.fired = true; navigator.vibrate?.(10); onHold(); }, 450); },
    onPointerUp: cancel, onPointerLeave: cancel, onPointerCancel: cancel,
    onContextMenu: (e: MouseEvent) => { e.preventDefault(); cancel(); if (!press.current.fired) onHold(); press.current.fired = true; },
  } : {};
  return (
    <Button
      aria-label={label}
      title={title}
      data-fab=""
      onClick={(e) => { if (press.current.fired) { press.current.fired = false; return; } onClick(e); }}
      {...hold}
      className={cn("fixed bottom-[calc(var(--tabbar-h)+1.5rem)] right-4 md:bottom-8 md:right-8 z-30 size-14 rounded-full shadow-lg", onHold && "select-none [-webkit-touch-callout:none]", className)}
      size="icon"
    >
      {icon ?? <Plus className="size-6" />}
    </Button>
  );
}

export function SegmentedTabs<T extends string>({ value, onChange, items, className }: {
  value: T; onChange: (v: T) => void; items: { value: T; label: string }[]; className?: string;
}) {
  return (
    <div className={cn("scroll-fade-x flex border-b overflow-x-auto overflow-y-hidden no-scrollbar", className)}>
      {items.map((it) => (
        <button
          key={it.value}
          type="button"
          aria-pressed={value === it.value}
          onClick={() => onChange(it.value)}
          className={cn(
            "px-4 py-2 text-sm whitespace-nowrap border-b-2 -mb-px transition-colors pointer-coarse:min-h-11",
            value === it.value ? "border-primary text-foreground" : "border-transparent text-muted-foreground",
          )}
        >
          {it.label}
        </button>
      ))}
    </div>
  );
}

export function Row({ label, value, onClick, right, className, hint, info, active, icon, iconClassName }: {
  label: ReactNode; value?: ReactNode; onClick?: () => void; className?: string; hint?: ReactNode;
  /** What sits at the right; as a function it gets the label's id, so a switch or select there can say `aria-labelledby={id}`. */
  right?: ReactNode | ((labelId: string) => ReactNode);
  /** Leading icon in a small tinted square, for rows in a menu of pages. */
  icon?: ReactNode;
  /** Overrides the icon square's colours (a filled square for a row that stands apart). */
  iconClassName?: string;
  /** The row's page is open beside the list (wide screens). */
  active?: boolean;
  /** Longer explanation shown behind an (i) icon next to the label. */
  info?: ReactNode;
}) {
  const labelId = useId();
  const inner = (
    <>
      {icon ? <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-foreground [&_svg]:size-4", iconClassName)}>{icon}</span> : null}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-sm">
          <span id={labelId} className="min-w-0">{label}</span>
          {info ? <InfoHint text={info} /> : null}
        </div>
        {hint ? <div className="text-xs text-muted-foreground">{hint}</div> : null}
      </div>
      {value !== undefined ? <div className="text-sm text-muted-foreground truncate max-w-[55%]">{value}</div> : null}
      {typeof right === "function" ? right(labelId) : right}
    </>
  );
  const cls = cn("flex items-center gap-3 px-4 py-3 border-b last:border-b-0 w-full text-left", onClick && "hover:bg-accent/50 active:bg-accent", active && "bg-accent", className);
  if (!onClick) return <div className={cls}>{inner}</div>;
  // A div with role=button (not <button>) so the info icon and other controls can sit inside it.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(); }
  };
  return <div role="button" tabIndex={0} aria-current={active || undefined} className={cn(cls, "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring")} onClick={onClick} onKeyDown={onKey}>{inner}</div>;
}

export function Section({ title, children, className }: { title?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("mt-4", className)}>
      {title ? <div className="px-4 pb-1 text-xs uppercase tracking-wide text-muted-foreground">{title}</div> : null}
      <div className="bg-card border-y md:border md:rounded-lg md:mx-4">{children}</div>
    </section>
  );
}

/** A small pulsing dot: work still going on, out of sight (Gmail being read on the server). Still when motion is reduced. */
export function LiveDot({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cn("relative flex size-2 shrink-0", className)}>
      <span className="absolute inline-flex size-full rounded-full bg-chart-1 opacity-60 motion-safe:animate-ping" />
      <span className="relative inline-flex size-2 rounded-full bg-chart-1" />
    </span>
  );
}
