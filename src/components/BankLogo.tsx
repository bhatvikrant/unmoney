/** A known bank's mark wherever a payment method is shown: on its own, or before the method's name in a line of text. */
import { cn } from "@/lib/utils";
import { useApp } from "@/lib/app";
import { bankLogoUrl, methodBank } from "@/lib/banks";

/** A bank's mark on a white tile, since the marks are drawn for a light background. */
export function BankLogo({ slug, className }: { slug: string; className?: string }) {
  return (
    <span aria-hidden className={cn("inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[5px] bg-white ring-1 ring-black/10", className)}>
      {/* fetched only when on screen and decoded off the main thread; the tile's fixed size means nothing moves when it lands */}
      <img src={bankLogoUrl(slug)} alt="" loading="lazy" decoding="async" draggable={false} width={32} height={32} className="size-[78%] object-contain" />
    </span>
  );
}

/** The method's bank mark at text size, or nothing when no known bank is named. */
export function MethodLogo({ account, className }: { account?: { kind?: string; name: string; bankName?: string }; className?: string }) {
  const bank = account && methodBank(account);
  return bank ? <BankLogo slug={bank} className={cn("size-4 rounded-[4px]", className)} /> : null;
}

/** A method's name with its mark as one inline label, for a dropdown option (the closed dropdown shows the same). */
export function MethodLabel({ account, children }: { account: { kind?: string; name: string; bankName?: string }; children?: React.ReactNode }) {
  return <span><MethodLogo account={account} className="mr-1.5 align-[-0.2em]" />{account.name}{children}</span>;
}

/**
 * A method's name with its bank's mark before it, to sit in a line of text: the mark is inline,
 * so a truncating parent still ends the name in an ellipsis.
 */
export function MethodName({ id, fallback }: { id?: string; fallback?: string }) {
  const { accountById, accountName } = useApp();
  if (!id) return <>{fallback ?? ""}</>;
  return <><MethodLogo account={accountById.get(id)} className="mr-1 size-[1.15em] rounded-[3px] align-[-0.2em]" />{accountName(id)}</>;
}

/** "From → To" for a transfer, or the one method, each with its mark. */
export function MethodRoute({ from, to }: { from?: string; to?: string }) {
  return to ? <><MethodName id={from} /> → <MethodName id={to} /></> : <MethodName id={from} />;
}
