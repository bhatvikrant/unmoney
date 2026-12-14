/**
 * A payment card drawn like the real thing: the card's colour as its background, bank name, chip,
 * its network's logo, masked number with the last 4 digits, and the card's name. In the editor the same card is the
 * form: the bank, the digits and the name are typed straight onto it.
 */
import { type CSSProperties, type ReactNode } from "react";
import { Check, Nfc, Pipette } from "lucide-react";
import { cn } from "@/lib/utils";
import { CARD_COLORS, CARD_NETWORKS, cardColorOf } from "../../shared/defaults";
import { bankLogoUrl, bankSlug } from "@/lib/banks";

/** A bank's mark on a white tile, since the marks are drawn for a light background. */
export function BankLogo({ slug, className }: { slug: string; className?: string }) {
  return (
    <span aria-hidden className={cn("inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[5px] bg-white ring-1 ring-black/10", className)}>
      <img src={bankLogoUrl(slug)} alt="" draggable={false} className="size-[78%] object-contain" />
    </span>
  );
}

/** Ink that reads on `hex`: near-white on deep colours, near-black on light ones. */
function inkOn(hex: string): { ink: string; soft: string } {
  const n = Number.parseInt(hex.slice(1), 16);
  const lin = (c: number) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const lum = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return lum > 0.4 ? { ink: "#1c1917", soft: "rgb(28 25 23 / 0.35)" } : { ink: "#ffffff", soft: "rgb(255 255 255 / 0.4)" };
}

/** A glow for a card of colour `hex`: lighter, more vivid, its hue turned by `turn` degrees. Greys stay grey. */
function glow(hex: string, turn: number, alpha: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b), l = max - d / 2;
  const h = d === 0 ? 0 : max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  return `hsl(${Math.round(h * 60 + turn)} ${Math.round(Math.min(1, s * 1.6) * 100)}% ${Math.round(Math.min(0.92, l + 0.14) * 100)}% / ${alpha})`;
}

/**
 * The card's background, lit like tinted glass: its colour deepening toward the bottom right, a glow
 * from the top right and a fainter one from the bottom left, each a neighbouring hue of the colour.
 * The lighting follows opensourceui.in's credit-card-glass, which has one fixed colour.
 */
function surface(color: string): CSSProperties {
  const { ink, soft } = inkOn(color);
  return {
    color: ink,
    ["--ink-soft" as string]: soft,
    backgroundColor: color,
    backgroundImage: [
      `radial-gradient(70% 85% at 105% -15%, ${glow(color, -25, 0.7)}, transparent 70%)`,
      `radial-gradient(75% 95% at -10% 125%, ${glow(color, 25, 0.4)}, transparent 70%)`,
      // under white ink the base is darker than the colour and the glows bring the colour back, so the text never loses contrast to them
      ink === "#ffffff"
        ? `linear-gradient(135deg, color-mix(in oklab, ${color} 85%, black) 0%, color-mix(in oklab, ${color} 45%, black) 100%)`
        : `linear-gradient(135deg, ${color} 0%, color-mix(in oklab, ${color} 72%, black) 100%)`,
    ].join(", "),
  };
}

/**
 * What the last-4 field holds after an edit: digits only, at most 4. A whole card number pasted
 * in keeps its last 4; an extra digit typed onto a full field is ignored.
 */
function lastDigits(raw: string, prev: string): string {
  const d = raw.replace(/\D/g, "");
  if (d.length <= 4) return d;
  return d.length - prev.length > 1 ? d.slice(-4) : d.slice(0, 4);
}

type Editable = {
  onChange: (field: "name" | "bankName" | "last4", value: string) => void;
  autoFocus?: boolean;
};

/**
 * The network's mark as it sits on a card; nothing for no network or one this version does not know.
 * Visa's shape is from Simple Icons (CC0) and takes the card's ink; RuPay and Amex are plain lettering.
 */
function NetworkLogo({ network }: { network?: string }) {
  const name = CARD_NETWORKS.find((n) => n.value === network)?.name;
  if (!name) return null;
  if (network === "mastercard") return (
    <svg role="img" aria-label={name} viewBox="0 0 40 26" className="h-6 w-auto">
      <circle cx="13" cy="13" r="12" fill="#eb001b" /><circle cx="27" cy="13" r="12" fill="#f79e1b" />
      <path d="M20 3.25a12 12 0 0 1 0 19.5a12 12 0 0 1 0-19.5z" fill="#ff5f00" />
    </svg>
  );
  if (network === "visa") return (
    <svg role="img" aria-label={name} viewBox="0 8 24 8" fill="currentColor" className="h-4 w-auto">
      <path d="M9.112 8.262L5.97 15.758H3.92L2.374 9.775c-.094-.368-.175-.503-.461-.658C1.447 8.864.677 8.627 0 8.479l.046-.217h3.3a.904.904 0 01.894.764l.817 4.338 2.018-5.102zm8.033 5.049c.008-1.979-2.736-2.088-2.717-2.972.006-.269.262-.555.822-.628a3.66 3.66 0 011.913.336l.34-1.59a5.207 5.207 0 00-1.814-.333c-1.917 0-3.266 1.02-3.278 2.479-.012 1.079.963 1.68 1.698 2.04.756.367 1.01.603 1.006.931-.005.504-.602.725-1.16.734-.975.015-1.54-.263-1.992-.473l-.351 1.642c.453.208 1.289.39 2.156.398 2.037 0 3.37-1.006 3.377-2.564m5.061 2.447H24l-1.565-7.496h-1.656a.883.883 0 00-.826.55l-2.909 6.946h2.036l.405-1.12h2.488zm-2.163-2.656l1.02-2.815.588 2.815zm-8.16-4.84l-1.603 7.496H8.34l1.605-7.496z" />
    </svg>
  );
  return <span className="text-sm leading-none font-extrabold tracking-tight italic">{network === "amex" ? "AMEX" : name}</span>;
}

export function CardFace({ kind, name, bankName, last4, color, network, edit, footer, className }: {
  kind: string; name: string; bankName?: string; last4?: string; color: string;
  /** One of CARD_NETWORKS; its logo sits at the right of the chip. */
  network?: string;
  /** Makes the bank, digits and name editable in place. */
  edit?: Editable;
  /** Shown bottom right, e.g. the balance. */
  footer?: ReactNode;
  className?: string;
}) {
  const bank = bankSlug(bankName, name);
  const field = "min-w-0 bg-transparent [color:inherit] outline-none border-b border-dashed border-[var(--ink-soft)] focus:border-solid focus:border-current placeholder:text-current placeholder:opacity-55 transition-colors";
  return (
    <div style={surface(color)} className={cn("relative isolate flex aspect-[1.586/1] w-full max-w-[340px] flex-col overflow-hidden rounded-2xl p-5 shadow-lg ring-1 ring-foreground/10 select-none", edit && "select-auto", className)}>
      {/* two faint rings, the way many cards are printed */}
      <div aria-hidden className="pointer-events-none absolute -right-16 -bottom-20 -z-10 size-56 rounded-full border-[28px] border-white/[0.06]" />
      <div aria-hidden className="pointer-events-none absolute -right-4 -bottom-28 -z-10 size-56 rounded-full border-[18px] border-white/[0.05]" />

      <div className="flex items-start justify-between gap-3">
        {edit ? (
          <label className="tap-target flex min-w-0 flex-1 items-center gap-2">{bank ? <BankLogo slug={bank} className="size-6" /> : null}<input aria-label="Bank name" placeholder="Bank name" value={bankName ?? ""} maxLength={40} onChange={(e) => edit.onChange("bankName", e.target.value)} className={cn(field, "w-full text-base font-semibold")} /></label>
        ) : (
          <span className="flex min-w-0 items-center gap-2">
            {bank ? <BankLogo slug={bank} className="size-6" /> : null}
            <span className="truncate text-base font-semibold">{bankName || " "}</span>
          </span>
        )}
        <span className="shrink-0 pt-1 text-[10px] font-medium uppercase tracking-[0.2em] opacity-75">{kind === "debitCard" ? "Debit" : "Credit"}</span>
      </div>

      <div className="mt-auto flex items-center gap-2.5">
        <div aria-hidden className="h-7 w-9 rounded-md bg-gradient-to-br from-amber-200 via-yellow-400 to-amber-500 shadow-inner ring-1 ring-black/15 relative overflow-hidden">
          <div className="absolute inset-x-0 top-1/2 h-px bg-black/20" /><div className="absolute inset-y-0 left-1/2 w-px bg-black/20" />
        </div>
        <Nfc aria-hidden className="size-5 opacity-70" />
        <span className="ml-auto flex shrink-0 items-center"><NetworkLogo network={network} /></span>
      </div>

      <div className="mt-3 flex items-center gap-[0.6em] font-mono text-lg tracking-[0.14em] tabular-nums">
        <span aria-hidden className="opacity-70">••••</span><span aria-hidden className="opacity-70">••••</span><span aria-hidden className="opacity-70">••••</span>
        {edit ? (
          <label className="tap-target flex shrink-0"><input aria-label="Last 4 digits of the card" placeholder="1234" inputMode="numeric" autoComplete="off" value={last4 ?? ""}
            onChange={(e) => edit.onChange("last4", lastDigits(e.target.value, last4 ?? ""))} className={cn(field, "w-[calc(4ch+0.8em)] tracking-[0.14em]")} /></label>
        ) : (
          <span>{last4 || <span className="opacity-70">••••</span>}</span>
        )}
      </div>

      <div className="mt-2 flex items-end justify-between gap-3">
        {edit ? (
          // On a touch screen the field is 16px text drawn at three quarters: iOS zooms the page for anything smaller, and a transform does not count.
          // Each field sits in a label, whose touch area reaches past the thin line of text.
          <label className="tap-target flex min-w-0 flex-1"><input aria-label="Name" placeholder="Card name" value={name} autoFocus={edit.autoFocus} onChange={(e) => edit.onChange("name", e.target.value)} className={cn(field, "w-full text-xs font-medium uppercase tracking-wider placeholder:normal-case placeholder:tracking-normal pointer-coarse:w-[133.34%] pointer-coarse:shrink-0 pointer-coarse:origin-left pointer-coarse:scale-75 pointer-coarse:text-base pointer-coarse:leading-none")} /></label>
        ) : (
          <span className="truncate text-xs font-medium uppercase tracking-wider">{name}</span>
        )}
        {footer ? <span className="shrink-0 text-right">{footer}</span> : null}
      </div>
    </div>
  );
}

/** A small card for list rows, in the card's colour, with its bank's mark in the corner when known. */
export function CardThumb({ color, bank, className }: { color: string; bank?: string; className?: string }) {
  return (
    <span aria-hidden style={surface(color)} className={cn("relative inline-block h-[26px] w-10 shrink-0 overflow-hidden rounded-[5px] ring-1 ring-foreground/15", className)}>
      <span className="absolute left-1.5 top-[9px] h-[7px] w-[9px] rounded-[2px] bg-gradient-to-br from-amber-200 to-amber-500" />
      {bank ? <BankLogo slug={bank} className="absolute top-[3px] right-[3px] size-3 rounded-[3px] ring-0" /> : null}
    </span>
  );
}

/** A payment method's mark in list rows: a card as a small card, anything else named after a known bank as its logo. */
export function MethodThumb({ account: a }: { account: { kind: string; name: string; bankName?: string; color?: string } }) {
  const card = a.kind === "card" || a.kind === "debitCard";
  const bank = bankSlug(card ? a.bankName : undefined, a.name);
  if (card) return <CardThumb color={cardColorOf(a)} bank={bank} />;
  return bank ? <BankLogo slug={bank} className="h-[26px] w-10" /> : null;
}

/** Which network's logo the card shows, or none ("" here). */
export function CardNetworkPicker({ value, onChange }: { value: string; onChange: (network: string) => void }) {
  return (
    <div role="radiogroup" aria-label="Card network" className="flex flex-wrap items-center justify-center gap-1">
      {[{ value: "", name: "No logo" }, ...CARD_NETWORKS].map((n) => (
        <button key={n.value} type="button" role="radio" aria-checked={n.value === value} onClick={() => onChange(n.value)}
          className={cn("tap-target h-8 rounded-md border px-2 text-sm transition-colors", n.value === value ? "border-primary bg-accent/40 text-foreground" : "text-muted-foreground hover:bg-accent/40 active:bg-accent")}>
          {n.name}
        </button>
      ))}
    </div>
  );
}

/** The colours a card can take, plus any colour from the system picker. */
export function CardColorPicker({ value, onChange }: { value: string; onChange: (hex: string) => void }) {
  const isPreset = CARD_COLORS.some((c) => c.value === value.toLowerCase());
  const swatch = "tap-target relative size-8 shrink-0 rounded-full ring-1 ring-foreground/15 transition-transform hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
  return (
    <div role="radiogroup" aria-label="Card colour" className="flex flex-wrap items-center justify-center gap-2.5">
      {CARD_COLORS.map((c) => {
        const on = c.value === value.toLowerCase();
        return (
          <button key={c.value} type="button" role="radio" aria-checked={on} aria-label={c.name} title={c.name} onClick={() => onChange(c.value)}
            className={cn(swatch, on && "ring-2 ring-foreground ring-offset-2 ring-offset-background")} style={{ backgroundColor: c.value }}>
            {on ? <Check className="absolute inset-0 m-auto size-4" style={{ color: inkOn(c.value).ink }} /> : null}
          </button>
        );
      })}
      {/* The real colour input sits invisibly over the swatch: iOS only opens its picker on a direct tap, not a scripted click. */}
      <label title="Pick any colour"
        className={cn(swatch, "flex cursor-pointer items-center justify-center bg-[conic-gradient(from_180deg,#ef4444,#eab308,#22c55e,#06b6d4,#6366f1,#d946ef,#ef4444)] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring", !isPreset && "ring-2 ring-foreground ring-offset-2 ring-offset-background")}>
        <span className="pointer-events-none flex size-5 items-center justify-center rounded-full" style={!isPreset ? { backgroundColor: value } : { backgroundColor: "white" }}>
          <Pipette className="size-3" style={{ color: !isPreset ? inkOn(value).ink : "#1c1917" }} />
        </span>
        <input type="color" aria-label="Pick any colour" value={value} onChange={(e) => onChange(e.target.value)}
          className="absolute inset-0 size-full cursor-pointer appearance-none rounded-full opacity-0" />
      </label>
    </div>
  );
}
