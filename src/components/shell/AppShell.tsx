import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useCallback, useMemo } from "react";
import { Bookmark, ChartPie, Mail, PiggyBank, ReceiptText, Search, Settings, Sparkles, StickyNote, WalletCards } from "lucide-react";
import { cn } from "@/lib/utils";
import { MONTH_SHORT, parts, todayISO } from "../../../shared/dates";
import { useAdoptAccountKinds, useApp, useAutoRefreshRates, useCatchUpRepeats } from "@/lib/app";
import { Avatar } from "./Avatar";
import { SyncLine } from "./SyncStatus";
import { useIosInstallHint } from "@/lib/pwa";
import { MoneyManagerPrompt, usePendingImportToasts } from "@/components/MoneyManagerPrompt";
import { useBudgetAlerts } from "@/lib/budgetAlerts";
import { useLeaveTo } from "@/lib/nav";

/** A small dot on the Stats tab while a budget of the current period is over. */
function OverDot({ className }: { className?: string }) {
  return <span className={cn("absolute -top-0.5 -right-1 size-2 rounded-full bg-expense ring-2 ring-background", className)} role="status" aria-label="A budget is over" />;
}
import { useGmailCheckOnFocus } from "@/pages/transactions/GmailNudge";
import { useView } from "@/lib/store";

const tabs = [
  { to: "/", icon: ReceiptText, label: "Trans." },
  { to: "/stats", icon: ChartPie, label: "Stats" },
  { to: "/payment-methods", icon: WalletCards, label: "Payment methods" },
  { to: "/settings", icon: Settings, label: "More" },
];

/** The desktop sidebar's second group: pages a tab only reaches in two or more clicks. */
const shortcuts = [
  { to: "/search", icon: Search, label: "Search" },
  { to: "/budget", icon: PiggyBank, label: "Budget" },
  { to: "/bookmarks", icon: Bookmark, label: "Bookmarks" },
  { to: "/notes", icon: StickyNote, label: "Notes" },
  { to: "/recaps", icon: Sparkles, label: "Recaps" },
  { to: "/gmail", icon: Mail, label: "Gmail review" },
];

const under = (pathname: string, pages: string[]) => pages.some((p) => pathname === p || pathname.startsWith(`${p}/`));

/** The tab a page is reached from: Notes from Stats' switcher; Recaps, Import and Gmail review from More. */
function isActive(pathname: string, to: string) {
  if (to === "/") return pathname === "/" || pathname.startsWith("/t/") || under(pathname, ["/search", "/bookmarks"]);
  if (to === "/stats") return under(pathname, ["/stats", "/budget", "/notes"]);
  if (to === "/settings") return under(pathname, ["/settings", "/recaps", "/import", "/gmail", "/upcoming", "/sips"]);
  return pathname.startsWith(to);
}

/** How many Gmail drafts wait, on the More tab. */
function ReviewCount({ n }: { n: number }) {
  return <span className="absolute -top-1.5 -right-2.5 min-w-4 rounded-full bg-primary px-1 text-center text-[10px] leading-4 font-medium text-primary-foreground tabular" aria-label={`${n} from Gmail to review`}>{n > 99 ? "99+" : n}</span>;
}

export default function AppShell() {
  useCatchUpRepeats();
  useAdoptAccountKinds();
  useAutoRefreshRates();
  const nav = useNavigate();
  const leaveTo = useLeaveTo();
  useIosInstallHint(useCallback(() => nav("/settings"), [nav]));
  usePendingImportToasts();
  const budgetOver = useBudgetAlerts();
  useGmailCheckOnFocus();
  // drafts from Gmail waiting to be reviewed: a count on More, where the way to them is
  const drafts = useView().drafts;
  const toReview = useMemo(() => drafts.filter((d) => d.status === "open").length, [drafts]);
  const { pathname } = useLocation();
  const { user } = useApp();
  const { d, m } = parts(todayISO());
  const today = `${d} ${MONTH_SHORT[m - 1]}`;
  return (
    <div className="flex min-h-dvh bg-background page-pattern">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:ring-2 focus:ring-ring">Skip to content</a>
      <aside className="hidden md:flex w-56 shrink-0 flex-col border-r bg-sidebar pr-3 pl-[max(0.75rem,env(safe-area-inset-left))] py-5 gap-1 sticky top-0 h-dvh self-start overflow-y-auto overscroll-contain">
        <div className="px-3 pb-4 text-lg font-semibold tracking-tight">UnMoney</div>
        <nav aria-label="Main" className="flex flex-col gap-1">
        {tabs.map((t) => (
          <NavLink
            key={t.to}
            to={t.to}
            onClick={(e) => leaveTo(t.to, e)}
            className={cn(
              "flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors",
              isActive(pathname, t.to) ? "bg-sidebar-accent text-sidebar-accent-foreground" : "text-muted-foreground hover:bg-sidebar-accent/60",
            )}
          >
            <span className="relative"><t.icon className="size-4" />{t.to === "/stats" && budgetOver ? <OverDot /> : null}</span>
            {t.to === "/" ? "Transactions" : t.label}
            {t.to === "/settings" && toReview ? <span className="ml-auto text-xs tabular text-muted-foreground" aria-label={`${toReview} from Gmail to review`}>{toReview}</span> : null}
          </NavLink>
        ))}
        <div className="mt-4 px-3 pb-1 text-xs uppercase tracking-wide text-muted-foreground">Shortcuts</div>
        {shortcuts.map((t) => (
          <NavLink key={t.to} to={t.to} onClick={(e) => leaveTo(t.to, e)}
            className={cn("flex items-center gap-3 rounded-md px-3 py-1.5 text-sm transition-colors", under(pathname, [t.to]) ? "text-foreground" : "text-muted-foreground hover:bg-sidebar-accent/60")}>
            <t.icon className="size-4" />
            {t.label}
            {t.to === "/gmail" && toReview ? <span className="ml-auto text-xs tabular">{toReview}</span> : null}
          </NavLink>
        ))}
        </nav>
        <SyncLine className="mt-auto" />
        <NavLink to="/settings" onClick={(e) => leaveTo("/settings", e)} className="flex items-center gap-3 rounded-md px-3 py-2 text-sm hover:bg-sidebar-accent/60">
          <Avatar seed={user?.email || user?.name || ""} src={user?.image} size={32} />
          <span className="min-w-0 truncate text-muted-foreground">{user?.name || user?.email || "Account"}</span>
        </NavLink>
      </aside>
      {/* With a FAB on the page, keep room below the last row so the button never sits on it */}
      <main id="main" tabIndex={-1} className="flex-1 min-w-0 pb-[calc(var(--tabbar-h)+1.5rem)] md:pb-0 has-[[data-fab]]:pb-[calc(var(--tabbar-h)+6rem)] md:has-[[data-fab]]:pb-26 outline-none">
        <Outlet />
        <MoneyManagerPrompt />
      </main>
      <nav aria-label="Tabs" className="md:hidden fixed inset-x-0 bottom-0 z-40 border-t bg-background safe-bottom">
        <div className="grid h-14 grid-cols-4">
          {tabs.map((t) => {
            const active = isActive(pathname, t.to);
            return (
              <NavLink key={t.to} to={t.to} onClick={(e) => leaveTo(t.to, e)} aria-label={t.to === "/" ? "Transactions" : undefined} className={cn("flex flex-col items-center justify-center gap-0.5 text-[11px]", active ? "text-primary" : "text-muted-foreground")}>
                <span className="relative"><t.icon className="size-5" strokeWidth={active ? 2.4 : 1.8} />{t.to === "/settings" && toReview ? <ReviewCount n={toReview} /> : null}{t.to === "/stats" && budgetOver ? <OverDot /> : null}</span>
                {/* one line even at 320px, where "Payment methods" is a few pixels wider than its column: wrapping pushed its icon out of line */}
                <span className="whitespace-nowrap">{t.to === "/" ? today : t.label}</span>
              </NavLink>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
