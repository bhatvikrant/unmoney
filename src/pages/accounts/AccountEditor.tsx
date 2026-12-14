import { useOp, useView } from "@/lib/store";
import { useMemo, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import { toast } from "sonner";
import { Archive, ArchiveRestore } from "lucide-react";
import type { Id } from "../../../convex/_generated/dataModel";
import { useApp } from "@/lib/app";
import { useOnce } from "@/lib/once";
import { PageHeader, Page } from "@/components/shell/PageHeader";
import { useGoBack } from "@/lib/nav";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ConfirmDialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DeletePaymentMethodDialog } from "./DeletePaymentMethodDialog";
import { amountInput, LOCALE_DECIMAL } from "@/lib/format";
import { toMinor } from "../../../shared/money";
import { ACCOUNT_KINDS, cardColorOf, type AccountKind } from "../../../shared/defaults";
import { CardColorPicker, CardFace, CardNetworkPicker } from "@/components/CardFace";
import { NO_GROUP, NO_GROUP_NAME } from "../../../shared/views";
import { drawsFromLinked } from "../../../shared/ledger";
import { suggestMethods, type MethodSuggestion } from "../../../shared/gmail/suggest";
import { MethodLabel } from "@/components/BankLogo";

/** Select value for "no linked account" (a Select item cannot have an empty value). */
const NONE = "none";

/** The form fields a suggestion from Gmail fills in. */
const fillOf = (s: MethodSuggestion) => ({ ...(s.kind ? { kind: s.kind as AccountKind } : {}), ...(s.bankName ? { bankName: s.bankName } : {}), ...(s.last4 ? { last4: s.last4 } : {}) });

export default function AccountEditor() {
  const { id } = useParams();
  const nav = useNavigate();
  const goBack = useGoBack();
  const { settings, accounts, groups } = useApp();
  const existing = id ? accounts.find((a) => a._id === id) : undefined;
  const liveGroups = groups.filter((g) => !g.deletedAt).sort((a, b) => a.order - b.order);
  const initial = useMemo(() => ({
    name: existing?.name ?? "",
    kind: (existing?.kind ?? "bank") as AccountKind,
    groupId: (existing?.groupId ?? NO_GROUP) as string,
    amount: existing ? amountInput(existing.initialBalance, settings.decimals) : "0",
    includeInTotals: existing?.includeInTotals ?? true,
    hidden: existing?.hidden ?? false,
    transferAsExpense: existing?.transferAsExpense ?? false,
    description: existing?.description ?? "",
    billingAccountId: (existing?.billingAccountId ?? "") as string,
    settlementDay: String(existing?.settlementDay ?? 1),
    paymentDay: String(existing?.paymentDay ?? 15),
    creditLimit: existing?.creditLimit !== undefined ? amountInput(existing.creditLimit, settings.decimals) : "",
    trackDue: !existing?.noDueTracking,
    linkedAccountId: (existing?.linkedAccountId ?? "") as string,
    bankName: existing?.bankName ?? "",
    last4: existing?.last4 ?? "",
    color: existing?.color ?? "",
    network: existing?.network ?? "",
  }), [existing, settings.decimals]);
  // what the mail saved to this method says it is, where it has no type, bank or digits (shared/gmail/suggest.ts)
  const view = useView();
  const hint = useMemo(() => (id ? suggestMethods(view).find((s) => s.accountId === id) : undefined), [view, id]);
  // "Fill in" on the Gmail page opens this form with the suggestion already in it; nothing is saved until Save
  const fillOnOpen = (useLocation().state as { fill?: boolean } | null)?.fill;
  const [f, setF] = useState(() => ({ ...initial, ...(hint && fillOnOpen ? fillOf(hint) : {}) }));
  const filled = !!hint && Object.entries(fillOf(hint)).every(([k, v]) => f[k as keyof typeof f] === v);
  const [confirm, setConfirm] = useState(false);
  // why Save was refused, kept on the form until the next try (a toast is gone before the field is found)
  const [error, setError] = useState("");
  const [saving, once] = useOnce();
  const create = useOp("accounts.create");
  const update = useOp("accounts.update");
  const kind = f.kind;
  const isCard = kind === "card" || kind === "debitCard";
  const transferable = !["cash", "bank", "card", "debitCard", "upi"].includes(kind);
  const linked = drawsFromLinked({ kind, linkedAccountId: f.linkedAccountId && f.linkedAccountId !== NONE ? f.linkedAccountId : undefined });
  // Something a card can bill or a linked method can draw from: not a card, and not itself drawing from another account.
  // Archived methods are not offered, unless one is already the billing or linked account.
  const others = accounts.filter((a) => a._id !== id && a.kind !== "card" && !a.linked && (!a.archivedAt || a._id === f.billingAccountId || a._id === f.linkedAccountId));
  const setArchived = useOp("accounts.setArchived");
  const ask = useConfirm();
  async function toggleArchived() {
    const name = existing?.name ?? "this payment method";
    const ok = existing?.archivedAt
      ? await ask({ title: `Unarchive ${name}?`, description: "It shows again when you add entries.", action: "Unarchive", destructive: false })
      : await ask({ title: `Archive ${name}?`, description: "It stops showing when you add entries; its entries and balance stay as they are. You can unarchive it at any time.", action: "Archive", destructive: false });
    if (!ok) return;
    try {
      await setArchived({ ids: [id as Id<"accounts">], archived: !existing?.archivedAt });
      nav("/payment-methods");
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not change it"); }
  }

  async function save() {
    setError("");
    try {
      const args = {
        name: f.name, kind, groupId: f.groupId === NO_GROUP ? undefined : (f.groupId as Id<"accountGroups">), initialBalance: toMinor(f.amount, settings.decimals, LOCALE_DECIMAL), includeInTotals: f.includeInTotals, hidden: f.hidden,
        transferAsExpense: !!transferable && f.transferAsExpense, description: f.description || undefined,
        billingAccountId: kind === "card" && f.billingAccountId ? (f.billingAccountId as Id<"accounts">) : undefined,
        settlementDay: kind === "card" ? Number(f.settlementDay) : undefined, paymentDay: kind === "card" ? Number(f.paymentDay) : undefined,
        creditLimit: kind === "card" ? (f.creditLimit.trim() ? toMinor(f.creditLimit, settings.decimals, LOCALE_DECIMAL) : null) : undefined,
        noDueTracking: kind === "card" ? !f.trackDue : undefined,
        linkedAccountId: (kind === "debitCard" || kind === "upi") && f.linkedAccountId && f.linkedAccountId !== NONE ? (f.linkedAccountId as Id<"accounts">) : undefined,
        bankName: isCard ? f.bankName.trim() || undefined : undefined,
        last4: isCard || kind === "bank" ? f.last4 || undefined : undefined,
        color: isCard ? f.color || undefined : undefined,
        network: isCard ? f.network || null : undefined,
      };
      if (args.last4 && args.last4.length !== 4) throw new Error("Enter all 4 last digits, or leave them empty");
      if (id) await update({ id: id as Id<"accounts">, ...args }); else await create(args);
      goBack("/payment-methods");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save"); }
  }

  if (id && !existing) return <><PageHeader back="/payment-methods" title="" /><div className="p-8 text-center text-sm text-muted-foreground">Payment method not found</div></>;
  return (
    <>
      <PageHeader back title={id ? "Edit payment method" : "New payment method"} right={<Button size="sm" type="submit" form="payment-method-form" disabled={!f.name.trim() || saving}>Save</Button>} />
      <Page>
        {/* a form, so Enter in any field saves; every other button in it says type="button", or Enter would press the first of them */}
        <form id="payment-method-form" className="p-4 space-y-4 pb-10" onSubmit={(e) => { e.preventDefault(); void once(save); }}>
        {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
        {hint ? (
          <div className="flex items-center gap-3 rounded-lg border bg-muted/40 px-3 py-2 text-sm" role="status">
            <span className="min-w-0 flex-1">
              {filled ? "Filled in from your Gmail. Save to keep it." : `Looks like ${hint.looks}. Fill in?`}
              <span className="block text-xs text-muted-foreground">From the mail you saved to this payment method.</span>
            </span>
            {filled ? null : <Button type="button" variant="outline" size="sm" onClick={() => setF((p) => ({ ...p, ...fillOf(hint) }))}>Fill in</Button>}
          </div>
        ) : null}
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5"><Label>Type</Label>
            <Select value={f.kind} onValueChange={(v) => setF({ ...f, kind: v as AccountKind })}><SelectTrigger className="w-full" aria-label="Type"><SelectValue /></SelectTrigger><SelectContent>{ACCOUNT_KINDS.map((k) => <SelectItem key={k.kind} value={k.kind}>{k.label}</SelectItem>)}</SelectContent></Select>
          </div>
          <div className="space-y-1.5"><Label>Group</Label>
            <Select value={f.groupId} onValueChange={(v) => setF({ ...f, groupId: v })}><SelectTrigger className="w-full" aria-label="Group"><SelectValue /></SelectTrigger><SelectContent>{liveGroups.map((g) => <SelectItem key={g._id} value={g._id}>{g.name}</SelectItem>)}<SelectItem value={NO_GROUP}>{NO_GROUP_NAME}</SelectItem></SelectContent></Select>
          </div>
        </div>
        {isCard ? (
          // The card is the form: name, bank and last digits are typed onto it.
          <div className="space-y-3">
            <CardFace kind={kind} name={f.name} bankName={f.bankName} last4={f.last4} color={f.color || cardColorOf({ kind })} network={f.network} className="mx-auto"
              edit={{ autoFocus: !id, onChange: (field, value) => setF((p) => ({ ...p, [field]: value })) }} />
            <p className="text-center text-xs text-muted-foreground">Tap the card to type its name. Bank and last 4 digits are optional, just to tell your cards apart.</p>
            <div className="flex justify-center"><CardColorPicker value={f.color || cardColorOf({ kind })} onChange={(color) => setF((p) => ({ ...p, color }))} /></div>
            <CardNetworkPicker value={f.network} onChange={(network) => setF((p) => ({ ...p, network }))} />
          </div>
        ) : (
          <div className="space-y-1.5"><Label htmlFor="pm-name">Name</Label><Input id="pm-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus={!id} /></div>
        )}
        {kind === "bank" ? (
          <div className="space-y-1.5"><Label htmlFor="pm-last4">Account number, last 4 digits (optional)</Label>
            <Input id="pm-last4" inputMode="numeric" autoComplete="off" maxLength={4} placeholder="1234" value={f.last4} onChange={(e) => setF({ ...f, last4: e.target.value.replace(/\D/g, "").slice(0, 4) })} className="w-28 tabular" />
            <p className="text-xs text-muted-foreground">Tells your accounts apart, and lets Gmail match alerts like “A/c XX1234” to this account.</p>
          </div>
        ) : null}
        {/* a debit card or linked UPI spends from its bank: no balance of its own */}
        {linked ? null : (
          <div className="space-y-1.5"><Label htmlFor="pm-balance">Opening balance ({settings.mainCurrency})</Label><Input id="pm-balance" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /><p className="text-xs text-muted-foreground">The balance before your first entry here. A negative amount records a liability (loan, overdraft, card debt).</p></div>
        )}
        {kind === "card" ? (
          <div className="rounded-lg border p-3 space-y-3">
            <div className="text-sm font-medium">Credit card</div>
            <div className="space-y-1.5"><Label>Billing account</Label>
              <Select value={f.billingAccountId} onValueChange={(v) => setF({ ...f, billingAccountId: v })}><SelectTrigger className="w-full"><SelectValue placeholder="Pick the account that pays this card" /></SelectTrigger><SelectContent>{others.map((a) => <SelectItem key={a._id} value={a._id}><MethodLabel account={a} /></SelectItem>)}</SelectContent></Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5"><Label>Settlement day</Label><Input type="number" inputMode="numeric" min={1} max={31} value={f.settlementDay} onChange={(e) => setF({ ...f, settlementDay: e.target.value })} /></div>
              <div className="space-y-1.5"><Label>Payment day</Label><Input type="number" inputMode="numeric" min={1} max={31} value={f.paymentDay} onChange={(e) => setF({ ...f, paymentDay: e.target.value })} /></div>
            </div>
            <p className="text-xs text-muted-foreground">Spending from the settlement day onward is “outstanding”; everything before it is “payable” on the payment day.</p>
            <div className="space-y-1.5"><Label htmlFor="pm-limit">Credit limit (optional)</Label><Input id="pm-limit" inputMode="decimal" placeholder="Shows available credit" value={f.creditLimit} onChange={(e) => setF({ ...f, creditLimit: e.target.value })} /></div>
            <div className="flex items-start justify-between gap-3">
              <div>
                <Label htmlFor="pm-track-due">Track due date</Label>
                <p className="text-xs text-muted-foreground mt-0.5">Shows “Due” or “Overdue” and lists the bill under Card bills. Turn off if you pay this card outside UnMoney.</p>
              </div>
              <Switch id="pm-track-due" checked={f.trackDue} onCheckedChange={(v) => setF({ ...f, trackDue: v })} />
            </div>
          </div>
        ) : null}
        {kind === "debitCard" || kind === "upi" ? (
          <div className="rounded-lg border p-3 space-y-3">
            <div className="text-sm font-medium">{kind === "upi" ? "UPI" : "Debit card"}</div>
            <div className="space-y-1.5"><Label>Linked bank account{kind === "upi" ? " (optional)" : ""}</Label>
              <Select value={f.linkedAccountId || (kind === "upi" ? NONE : "")} onValueChange={(v) => setF({ ...f, linkedAccountId: v })}><SelectTrigger className="w-full"><SelectValue placeholder="Pick" /></SelectTrigger><SelectContent>{kind === "upi" ? <SelectItem value={NONE}>None, it holds its own balance</SelectItem> : null}{others.map((a) => <SelectItem key={a._id} value={a._id}><MethodLabel account={a} /></SelectItem>)}</SelectContent></Select>
            </div>
            <p className="text-xs text-muted-foreground">{kind === "upi" && (!f.linkedAccountId || f.linkedAccountId === NONE)
              ? "Without a linked account this UPI works like a wallet with its own balance."
              : `Spending on this ${kind === "upi" ? "UPI" : "card"} is taken from the linked account. It only shows this month’s usage itself.`}</p>
          </div>
        ) : null}
        <div className="rounded-lg border divide-y">
          {linked ? null : <label className="flex items-center justify-between px-3 py-2.5 text-sm"><span>Include in totals</span><Switch checked={f.includeInTotals} onCheckedChange={(v) => setF({ ...f, includeInTotals: v })} /></label>}
          <label className="flex items-center justify-between px-3 py-2.5 text-sm"><span>Hide from lists</span><Switch checked={f.hidden} onCheckedChange={(v) => setF({ ...f, hidden: v })} /></label>
          {transferable ? <label className="flex items-center justify-between px-3 py-2.5 text-sm"><span>Count transfers in as expenses<div className="text-xs text-muted-foreground">For savings, insurance, investments and loans</div></span><Switch checked={f.transferAsExpense} onCheckedChange={(v) => setF({ ...f, transferAsExpense: v })} /></label> : null}
        </div>
        <div className="space-y-1.5"><Label>Description</Label><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
        {id ? (
          <div className="space-y-2">
            <Button type="button" variant="outline" className="w-full" onClick={() => void toggleArchived()}>{existing?.archivedAt ? <><ArchiveRestore className="size-4" />Unarchive payment method</> : <><Archive className="size-4" />Archive payment method</>}</Button>
            {!existing?.archivedAt ? <p className="text-center text-xs text-muted-foreground">For a method you no longer use: it stops showing when you add entries, and its entries and balance stay as they are.</p> : null}
            <Button type="button" variant="outline" className="w-full text-destructive" onClick={() => setConfirm(true)}>Delete payment method</Button>
          </div>
        ) : null}
        </form>
      </Page>
      <DeletePaymentMethodDialog method={confirm ? { _id: id as Id<"accounts">, name: f.name } : null} onOpenChange={setConfirm} onDeleted={() => nav("/payment-methods")} />
    </>
  );
}
