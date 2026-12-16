/**
 * On the ledger, under the recap card: how many drafts from Gmail wait in the month shown, with
 * the way to the review page; or, when the connection broke, the way to reconnect. One tappable
 * line, never a card or a dialog, so the ledger keeps the screen (spec §6.1).
 */
import { useEffect, useMemo, useRef } from "react";
import { useNavigate } from "react-router";
import { useAction, useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { ChevronRight, Mail, X } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { useOp, useView } from "@/lib/store";
import { useApp } from "@/lib/app";
import { draftMatches, draftsRange } from "../../../shared/views";
import { progressOf } from "../../../shared/gmail/backfill";
import { cn } from "@/lib/utils";
import { LiveDot } from "@/components/shell/misc";

export function GmailNudge({ from, to }: { from: string; to: string }) {
  const nav = useNavigate();
  const view = useView();
  // online only: offline the card says what the local copy knows and nothing about the connection
  const status = useQuery(api.gmail.status);
  const here = useMemo(() => draftsRange(view, from, to).length, [view, from, to]);
  // only the month shown: a match in some other month is not this screen's business
  const matched = useMemo(() => {
    const m = draftMatches(view);
    return view.drafts.filter((d) => m.has(d._id) && d.proposal.date >= from && d.proposal.date <= to).length;
  }, [view, from, to]);
  const update = useMutation(api.gmail.updateSettings);
  const { settings } = useApp();
  const patchSettings = useOp("settings.update");
  const dismiss = () => {
    void patchSettings({ patch: { gmailNudgeHidden: true } });
    toast("Gmail line hidden", { description: "Turn it back on in Settings › Preferences.", action: { label: "Undo", onClick: () => void patchSettings({ patch: { gmailNudgeHidden: false } }) } });
  };
  if (status?.connected && status.status === "reauth") {
    return <Strip tone="warn" label="Gmail needs reconnecting" action="Reconnect" onClick={() => nav("/settings/gmail")} />;
  }
  // stopped after failing several times in a row (a warning), or paused by the user (a quiet reminder)
  if (status?.connected && status.status === "paused") {
    const resume = () => update({ paused: false }).then(() => toast.success("Gmail checks resumed"), () => toast.error("Could not resume. Try again from Settings › Gmail."));
    return status.lastError
      ? <Strip tone="warn" label={`Gmail checks stopped: ${status.lastError}`} action="Resume" onClick={() => void resume()} />
      : <Strip tone="muted" label="Gmail checks paused" action="Resume" onClick={() => void resume()} />;
  }
  // closed by the person: the warnings above still show, since they need doing
  if (settings.gmailNudgeHidden) return null;
  // reading back to a year, with nothing to review here yet: how far it has got
  const b = status?.backfill;
  if (!here && !matched && b?.state === "running" && status?.status === "ok") {
    const pct = b.total === null ? null : Math.min(99, Math.floor(progressOf(b) * 100));
    return <Strip tone="muted" live label={`Reading Gmail back to ${b.year}${pct !== null ? ` · ${pct}%` : "…"}`} extra={b.found ? `${b.found} found` : undefined} action="Details" onClick={() => nav("/settings/gmail")} onDismiss={dismiss} />;
  }
  if (!here && !matched) return null;
  const label = here ? `${here} ${here === 1 ? "entry" : "entries"} found in Gmail` : `Gmail found ${matched} you may already have`;
  // the "may already be added" count rides along, muted, so the strip stays one line
  // still reading back to a year: more is on its way, so the strip pulses and says so
  const live = b?.state === "running" && status?.status === "ok";
  const extra = here && matched ? `+${matched} maybe added` : live ? "still reading" : undefined;
  return <Strip label={label} extra={extra} live={live} action="Review" onClick={() => nav("/gmail")} onDismiss={dismiss} />;
}

const CHECK_AFTER_MS = 15 * 60_000;

/**
 * New money mail without waiting for the hourly check: when the app opens or comes back to the
 * front and the last check is over 15 minutes old, check now (the server allows one a minute).
 */
export function useGmailCheckOnFocus() {
  const status = useQuery(api.gmail.status);
  const syncNow = useAction(api.gmail.syncNow);
  const latest = useRef(status);
  const tried = useRef(0);
  useEffect(() => { latest.current = status; }, [status]);
  const ready = !!status?.connected && status.status === "ok";
  useEffect(() => {
    if (!ready) return;
    const check = () => {
      const s = latest.current;
      if (document.visibilityState !== "visible" || !s?.connected || s.status !== "ok" || s.syncing) return;
      const now = Date.now();
      if (now - (s.lastSyncAt ?? 0) < CHECK_AFTER_MS || now - tried.current < CHECK_AFTER_MS) return;
      tried.current = now;
      void syncNow().catch(() => {});
    };
    check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => { document.removeEventListener("visibilitychange", check); window.removeEventListener("focus", check); };
  }, [ready, syncNow]);
}

/**
 * One tappable line, shaped like the "Filtered" strip under the summary bar: the whole row is the
 * target. Tinted amber like the other Gmail notices (red when it is a warning, grey when it only
 * reminds), whatever the accent, so it does not read as a day header.
 */
function Strip({ label, extra, action, tone, live, onClick, onDismiss }: { label: string; extra?: string; action: string; tone?: "warn" | "muted"; live?: boolean; onClick: () => void; onDismiss?: () => void }) {
  const warn = tone === "warn", muted = tone === "muted";
  // the warning's red is mixed into the card colour, not laid over the page: over a tinted page its text fell under 4.5:1
  return (
    <div className={cn("flex w-full items-stretch border-b text-xs", warn ? "bg-[color-mix(in_oklch,var(--destructive)_10%,var(--card))] text-destructive active:bg-destructive/20" : muted ? "bg-muted/40 text-muted-foreground active:bg-muted" : "bg-amber-50 active:bg-amber-100 dark:bg-amber-950/30 dark:active:bg-amber-950/50")}>
      <button type="button" onClick={onClick} className="flex min-w-0 flex-1 items-center gap-2 px-4 py-2 text-left pointer-coarse:min-h-11">
        {live ? <LiveDot className="mx-[3px]" /> : <Mail className={cn("size-3.5 shrink-0", !warn && !muted && "text-amber-600 dark:text-amber-400")} />}
        <span className="truncate font-medium tabular">{label}</span>
        {extra ? <span className="shrink-0 text-muted-foreground">· {extra}</span> : null}
        <span className="ml-auto flex shrink-0 items-center text-muted-foreground">{action}<ChevronRight className="size-3.5" /></span>
      </button>
      {onDismiss ? (
        <button type="button" onClick={onDismiss} aria-label="Hide this line" className="-ml-2 flex shrink-0 items-center px-3 text-muted-foreground hover:text-foreground pointer-coarse:min-w-11 pointer-coarse:justify-center">
          <X className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}
