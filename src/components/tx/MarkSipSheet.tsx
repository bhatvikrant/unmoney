import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useOp, useView } from "@/lib/store";
import { dateLabel } from "@/lib/format";
import { knowsAccount, newSipOf, rhythmText, sipArgs, sipFor, sipsOf, similarPayments, type GmailPayment } from "../../../shared/sips";
import type { Id } from "../../../convex/_generated/dataModel";
import type { Snapshot } from "../../../shared/ops";
import { BottomSheet } from "@/components/shell/BottomSheet";
import { Money } from "@/components/shell/Money";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { AccountPicker } from "@/components/tx/pickers";
import { MethodName } from "@/components/BankLogo";

const keyOf = (p: GmailPayment) => (p.entry?._id ?? p.draft!._id) as string;
const stateOf = (p: GmailPayment) => (p.entry ? "saved" : p.draft!.status === "open" ? "waiting in Gmail review" : "dismissed");

/**
 * Undo for adding payments to a SIP: the SIP goes (when this made it) or the payments come out of it,
 * and drafts it saved are as they were again (waiting, or dismissed) with the entries made from them gone.
 * Reads the store when Undo is tapped, not when the toast was made.
 */
export function useSipUndo() {
  const view = useView();
  const latest = useRef(view);
  latest.current = view;
  const remove = useOp("sips.remove");
  const unmark = useOp("sips.unmark");
  const reopen = useOp("drafts.reopen");
  const dismiss = useOp("drafts.dismiss");
  return (made: { sipId: string; created: boolean; payments: GmailPayment[] }) => async () => {
    const snap: Snapshot = latest.current;
    const draftIds = made.payments.flatMap((p) => (p.draft ? [p.draft._id] : []));
    const saved = snap.drafts.filter((d) => draftIds.includes(d._id) && d.status === "accepted" && d.transactionId);
    try {
      if (made.created) await remove({ id: made.sipId });
      else await unmark({ ids: made.payments.flatMap((p) => (p.entry ? [p.entry._id] : [])) });
      if (saved.length) {
        await reopen({ ids: saved.map((d) => d._id), transactionIds: saved.map((d) => d.transactionId!) });
        const wasDismissed = made.payments.flatMap((p) => (p.draft?.status === "dismissed" ? [p.draft._id] : []));
        if (wasDismissed.length) await dismiss({ ids: wasDismissed });
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn’t undo");
    }
  };
}

/**
 * "Mark as SIP" on payments the user picked (an entry or a draft read from Gmail, or several ticked
 * in the list): every earlier payment with the same name and exact amount (of the picked one's day
 * of the month, when they keep several), ticked, to untick any that aren't part of it. Makes a SIP of them, or adds them to the SIP they already belong to
 * (resuming it if it was marked cancelled). Mount it with a `key` per pick so it starts fresh.
 */
export function MarkSipSheet({ picked, open, onOpenChange, onDone }: {
  picked: { note: string; amount: number; date: string }[]; open: boolean; onOpenChange: (o: boolean) => void; onDone?: () => void;
}) {
  const view = useView();
  const create = useOp("sips.create");
  const mark = useOp("sips.mark");
  const undo = useSipUndo();
  const payments = useMemo(() => similarPayments(view, picked), [view, picked]);
  const existing = useMemo(() => picked.map((p) => sipFor(sipsOf(view), { type: "expense", ...p }, true)).find(Boolean), [view, picked]);
  const [off, setOff] = useState<Set<string>>(() => new Set());
  const [name, setName] = useState(() => existing?.name ?? newSipOf(view, payments).name);
  const [busy, setBusy] = useState(false);
  const [accountId, setAccountId] = useState<Id<"accounts"> | undefined>();
  const [picking, setPicking] = useState(false);
  const chosen = payments.filter((p) => !off.has(keyOf(p)));
  const { rhythm, day } = newSipOf(view, chosen);
  // no saved entry, no mail that named a bank, and no SIP that knows one: ask which bank paid
  const needsAccount = !!chosen.length && !knowsAccount(view, chosen, existing);

  async function save() {
    if (!chosen.length || busy || (needsAccount && !accountId)) return;
    setBusy(true);
    try {
      const args = { ...sipArgs(chosen), accountId: needsAccount ? accountId : undefined };
      if (existing) {
        await mark({ id: existing.id, ...args, resume: !!existing.stoppedAt });
        toast(`${chosen.length === 1 ? "Payment" : `${chosen.length} payments`} added to ${existing.name}${existing.stoppedAt ? ", running again" : ""}`, {
          duration: 8000, action: { label: "Undo", onClick: () => void undo({ sipId: existing.id, created: false, payments: chosen })() },
        });
      } else {
        const sipId = await create({ name: name.trim() || chosen[0].note, ...args, rhythm, day });
        toast(`${name.trim() || chosen[0].note} is a SIP now. Its payments, and later ones from Gmail, stay off the daily list.`, {
          duration: 8000, action: { label: "Undo", onClick: () => void undo({ sipId, created: true, payments: chosen })() },
        });
      }
      onOpenChange(false);
      onDone?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn’t save");
    } finally {
      setBusy(false);
    }
  }

  const title = existing ? `Add to ${existing.name}` : "Mark as SIP";
  const description = payments.length
    ? `${payments.length} payment${payments.length === 1 ? "" : "s"} from Gmail with this name and amount${rhythm ? `, ${rhythmText(rhythm, chosen.map((p) => p.date))}` : ""}. Untick any that aren’t part of it.`
    : "Only payments read from Gmail can be SIPs.";
  return (
    <BottomSheet open={open} onOpenChange={onOpenChange} title={title} description={description}>
      <form className="space-y-3 px-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {!existing ? (
          <div className="flex items-center gap-2">
            <label htmlFor="mark-sip-name" className="w-16 shrink-0 text-sm text-muted-foreground">Name</label>
            <Input id="mark-sip-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="e.g. Parag Parikh Flexi Cap" />
          </div>
        ) : null}
        {needsAccount ? (
          <div className="flex items-center gap-2">
            <span className="w-16 shrink-0 text-sm text-muted-foreground">Paid from</span>
            <Button type="button" variant="outline" className="h-9 flex-1 justify-start" onClick={() => setPicking(true)}>
              {accountId ? <span className="truncate"><MethodName id={accountId} /></span> : "Pick the bank account"}
            </Button>
          </div>
        ) : null}
        <div className="divide-y rounded-md border">
          {payments.map((p) => {
            const k = keyOf(p);
            const on = !off.has(k);
            return (
              <label key={k} className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm">
                <Checkbox checked={on} onCheckedChange={(v) => setOff((s) => { const n = new Set(s); if (v) n.delete(k); else n.add(k); return n; })} aria-label={`Include ${dateLabel(p.date, { year: true })}`} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{dateLabel(p.date, { year: true })}</span>
                  <span className="block truncate text-xs text-muted-foreground">{p.note} · {stateOf(p)}{p.entry ? <> · <MethodName id={p.entry.accountId} /></> : null}</span>
                </span>
                <Money amount={p.amount} />
              </label>
            );
          })}
        </div>
        {needsAccount && !accountId ? <p className="px-1 text-xs text-muted-foreground">The mails didn’t say which bank account these came from.</p> : null}
        <Button type="submit" className="h-11 w-full" disabled={!chosen.length || busy || (!existing && !name.trim()) || (needsAccount && !accountId)}>
          {existing ? `Add ${chosen.length} to ${existing.name}` : `Make it a SIP · ${chosen.length} payment${chosen.length === 1 ? "" : "s"}`}
        </Button>
      </form>
      <AccountPicker open={picking} onOpenChange={setPicking} onPick={setAccountId} title="Paid from" />
    </BottomSheet>
  );
}

/** What MarkSipSheet takes for an entry or a draft. */
export const pickOf = (x: { note: string; amount: number; date: string } | { proposal: { note: string; amount: number; date: string } }) =>
  "proposal" in x ? { note: x.proposal.note, amount: x.proposal.amount, date: x.proposal.date } : { note: x.note, amount: x.amount, date: x.date };
