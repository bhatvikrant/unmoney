import { useLocation, useSearchParams } from "react-router";
import { useMemo, useRef, useState } from "react";
import { useAction } from "convex/react";
import { ConvexError } from "convex/values";
import { SlidersHorizontal, CheckSquare, Loader2, Sparkles } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { useStore, useView } from "@/lib/store";
import { byDateDesc, txSearch, txTags } from "../../../shared/views";
import { todayISO } from "../../../shared/dates";
import { ASK_TIMEOUT_MS, type AskAnswer } from "../../../shared/askAi";
import { useApp } from "@/lib/app";
import { PageHeader, Page } from "@/components/shell/PageHeader";
import { TransactionList } from "@/components/tx/TransactionList";
import { BulkBar } from "@/components/tx/BulkActions";
import { useBulkSelect } from "@/components/tx/useBulkSelect";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Money } from "@/components/shell/Money";
import { AiHow } from "@/components/shell/misc";
import { sumKinds } from "../../../shared/ledger";
import { cn } from "@/lib/utils";
import { MethodLabel } from "@/components/BankLogo";

const FILTERS = ["from", "to", "type", "account", "category", "tag", "min", "max"];
/** A typed amount as a number, or nothing when the box is empty or holds no amount. */
const amountOf = (s: string) => (s.trim() && Number(s) >= 0 ? Number(s) : undefined);

export default function SearchPage() {
  const { accounts, categories, ledger } = useApp();
  // Kept in the URL, so opening a result and coming back finds the same search.
  const [sp, setSp] = useSearchParams();
  const param = <T extends string>(key: string, fallback: T) => [
    (sp.get(key) ?? fallback) as T,
    (v: string) => {
      // Start from the live URL, not the last render's params (which setSp's updater gets): two
      // changes in one frame (From and To) would otherwise each start from the old URL and the second would drop the first.
      const n = new URLSearchParams(window.location.search);
      if (v && v !== fallback) n.set(key, v); else n.delete(key);
      setSp(n, { replace: true });
    },
  ] as const;
  // What Ask AI last said, in place of the note under the box. It belongs to the text it was asked about, so typing clears it.
  const [aiNote, setAiNote] = useState("");
  // The question Ask AI is waiting on. Typing empties it, so an answer to text no longer in the box is dropped.
  const asked = useRef("");
  // The box keeps its own state: the router updates the URL inside a transition, and an input
  // driven from there would lose keystrokes and its caret. The URL just mirrors it.
  const [urlQ, setUrlQ] = param("q", "");
  const [q, setQState] = useState<string>(urlQ);
  // What Ask AI answered, kept in this history entry's state, so opening an entry and coming back finds it
  // again. Any change to the search replaces the URL without it: the answer belongs to the question as asked.
  const answer = (useLocation().state as { ask?: AskAnswer & { question: string } } | null)?.ask;
  const setQ = (v: string) => { setQState(v); setUrlQ(v); setAiNote(""); asked.current = ""; };
  const [showFilters, setShowFilters] = useState(() => FILTERS.some((k) => sp.has(k)));
  const [from, setFrom] = param("from", "");
  const [to, setTo] = param("to", "");
  const [type, setType] = param<"any" | "income" | "expense" | "transfer">("type", "any");
  // one id as picked from the list, or several joined by commas when Ask AI understood more than one
  const [account, setAccount] = param<string>("account", "any");
  const [category, setCategory] = param<string>("category", "any");
  const [tag, setTag] = param("tag", "any");
  const [min, setMin] = param("min", "");
  const [max, setMax] = param("max", "");
  const view = useView();
  // Ask AI shows only for someone AI works for: enabled by the superadmin, and agreed to (convex/lib/auth.ts aiAccess)
  const { user } = useStore();
  const tags = useMemo(() => txTags(view), [view]);
  const active = !!(q.trim() || from || to || type !== "any" || account !== "any" || category !== "any" || tag !== "any" || min || max || answer);
  const args = useMemo(() => ({
    q: q.trim() || undefined, from: from || undefined, to: to || undefined, type: type === "any" ? undefined : type,
    accountIds: account === "any" ? undefined : account.split(","), categoryIds: category === "any" ? undefined : category.split(","), tag: tag === "any" ? undefined : tag,
    min: amountOf(min), max: amountOf(max),
  }), [q, from, to, type, account, category, tag, min, max]);
  // with an answer, the list is the entries it rests on, as they are now on this device (one deleted since is gone)
  const results = useMemo(() => {
    if (answer) {
      const ids = new Set<string>(answer.ids);
      return view.transactions.filter((t) => ids.has(t._id)).sort(byDateDesc);
    }
    return active ? txSearch(view, args) : undefined;
  }, [view, active, args, answer]);
  const bulk = useBulkSelect();
  // every match counts in the totals and Select all; the list itself draws a page at a time (TransactionList)
  const totals = useMemo(() => sumKinds(results ?? [], ledger), [results, ledger]);

  /**
   * Ask AI: Claude answers the typed question from the person's entries (convex/ai.ts askMoney), in a
   * few lines whose every amount the server worked out, and names the entries it used; they are listed
   * under the answer. Nothing is sent until the button is tapped. Offline, on a slow or failed answer,
   * the typed text stays as it is and is searched the plain way, with one line saying so.
   */
  const askMoney = useAction(api.ai.askMoney);
  const [asking, setAsking] = useState(false);
  async function ask() {
    const question = q.trim();
    const plain = (why: string) => setAiNote(`${why.replace(/\.?$/, ".")} Showing matches for the typed text.`);
    // the answer is at the top of the page
    window.scrollTo(0, 0);
    if (!navigator.onLine) return plain("You’re offline");
    setAsking(true);
    setAiNote("");
    asked.current = question;
    try {
      const a = await Promise.race([
        askMoney({ question, today: todayISO() }),
        new Promise<null>((done) => setTimeout(() => done(null), ASK_TIMEOUT_MS)),
      ]);
      if (asked.current !== question) return;
      if (!a) return plain("AI took too long");
      // the question stays in the box; the filters would only hide entries the answer rests on
      const n = new URLSearchParams();
      n.set("q", question);
      setSp(n, { replace: true, state: { ask: { ...a, question } } });
      setShowFilters(false);
    } catch (e) {
      // a sentence meant for the person (the month's limit, too long, not set up), or the call never got through
      if (asked.current === question) plain(e instanceof ConvexError ? String(e.data) : "AI couldn’t be reached");
    } finally {
      setAsking(false);
    }
  }
  /** Several ids in one filter have no entry of their own in its list: this one stands for them. */
  const several = (ids: string, what: string) => (ids.includes(",") ? <SelectItem value={ids}>{ids.split(",").length} {what}</SelectItem> : null);

  return (
    <>
      <PageHeader back="/" title="Search" right={
        <Button variant="ghost" size="icon" aria-label="Select" className={cn(bulk.active && "text-primary")} onClick={() => (bulk.active ? bulk.exit() : bulk.start())}><CheckSquare className="size-5" /></Button>
      } sub={
        <div className="mx-auto max-w-3xl px-3 pb-2 space-y-2">
          <div className="flex gap-2">
            <Input autoFocus enterKeyHint="search" aria-label="Search notes, tags, categories, payment methods" placeholder="Search notes, tags, categories, payment methods" value={q} onChange={(e) => setQ(e.target.value)} />
            {user?.ai ? <Button variant="outline" className="shrink-0 pointer-coarse:h-11" disabled={!q.trim() || asking} onClick={ask}>{asking ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}Ask AI</Button> : null}
            <Button variant={showFilters ? "secondary" : "outline"} size="icon" className="pointer-coarse:size-11" aria-label="Filters" aria-expanded={showFilters} onClick={() => { setShowFilters(!showFilters); window.scrollTo(0, 0); }}><SlidersHorizontal className="size-4" /></Button>
          </div>
          {results ? <div className="text-xs text-muted-foreground flex gap-3"><span>{results.length} {results.length === 1 ? "result" : "results"}</span><Money amount={totals.income} kind="income" /><Money amount={totals.expense} kind="expense" /></div> : null}
        </div>
      } />
      <Page className={cn(bulk.active && "pb-40")}>
        {/* under the header, not in it: stuck to the top they left a small phone no room for results once the keyboard was up */}
        {user?.ai || showFilters ? (
          <div className="space-y-2 px-3 py-2">
            {user?.ai ? (
              <p role="status" className="text-xs text-muted-foreground">
                {asking ? <span className="inline-flex items-center gap-1.5"><Loader2 className="size-3 animate-spin" />Reading your entries…</span>
                  : aiNote || (answer ? null : <>Ask AI answers a question about your money, like “how much did I spend on my Goa trip”. It sends the question, and the entries it looks up, to Anthropic’s Claude. <AiHow feature="search" /></>)}
              </p>
            ) : null}
            {showFilters ? (
              <div className="grid grid-cols-2 gap-2 text-sm">
                <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
                <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" />
                <Select value={type} onValueChange={(v) => setType(v as typeof type)}><SelectTrigger aria-label="Type"><SelectValue placeholder="Type" /></SelectTrigger><SelectContent><SelectItem value="any">Any type</SelectItem><SelectItem value="income">Income</SelectItem><SelectItem value="expense">Expense</SelectItem><SelectItem value="transfer">Transfer</SelectItem></SelectContent></Select>
                <Select value={account} onValueChange={setAccount}><SelectTrigger aria-label="Payment method"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="any">Any payment method</SelectItem>{several(account, "payment methods")}{accounts.map((a) => <SelectItem key={a._id} value={a._id}><MethodLabel account={a} /></SelectItem>)}</SelectContent></Select>
                <Select value={category} onValueChange={setCategory}><SelectTrigger aria-label="Category"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="any">Any category</SelectItem>{several(category, "categories")}{categories.filter((c) => !c.deletedAt).map((c) => <SelectItem key={c._id} value={c._id}>{c.parentId ? "  ↳ " : ""}{c.name}{c.parentId ? "" : ` (${c.type})`}</SelectItem>)}</SelectContent></Select>
                <Select value={tag} onValueChange={setTag}><SelectTrigger aria-label="Tag"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="any">Any tag</SelectItem>{tags.map((t) => <SelectItem key={t.tag} value={t.tag}>#{t.tag} ({t.count})</SelectItem>)}</SelectContent></Select>
                <Input type="number" inputMode="decimal" min="0" step="any" placeholder="Amount from" value={min} onChange={(e) => setMin(e.target.value)} aria-label="Smallest amount" />
                <Input type="number" inputMode="decimal" min="0" step="any" placeholder="Amount to" value={max} onChange={(e) => setMax(e.target.value)} aria-label="Largest amount" />
              </div>
            ) : null}
          </div>
        ) : null}
        {!active ? <div className="p-10 text-center text-sm text-muted-foreground">Type to search, or open the filters.{user?.ai ? ` Or type a question, like “how many SIPs do I have”, and tap Ask AI.` : ""}</div> : null}
        {active && results === undefined ? <div className="p-8 text-center text-sm text-muted-foreground">Searching…</div> : null}
        {answer ? (
          <div className="bg-card border-b px-4 py-3 space-y-2 text-sm">
            <p className="flex gap-2"><Sparkles className="size-4 shrink-0 mt-0.5 text-primary" aria-hidden /><span>{answer.lead}</span></p>
            {answer.points.length ? <ul className="list-disc pl-10 space-y-1">{answer.points.map((p) => <li key={p}>{p}</li>)}</ul> : null}
            <p className="pl-6 text-xs text-muted-foreground">
              {answer.ids.length ? `Every amount is worked out from your entries. The ${answer.ids.length === 1 ? "entry" : `${answer.ids.length} entries`} it used ${answer.ids.length === 1 ? "is" : "are"} below.` : "Every amount is worked out from your entries."} <AiHow feature="search" />
            </p>
          </div>
        ) : null}
        {results && !(answer && !answer.ids.length) ? <TransactionList txs={results} selectable={bulk.active} selected={bulk.selected} onToggle={bulk.toggle} onLongPress={bulk.start} emptyText="No matches" /> : null}
      </Page>
      <BulkBar bulk={bulk} txs={results ?? []} />
    </>
  );
}
