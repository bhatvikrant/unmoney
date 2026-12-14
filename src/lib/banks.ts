/**
 * Which bank a name like "HDFC Millennia" or "Axis Bank savings" belongs to, so its logo can show.
 * The logos are the banks' square marks from github.com/praveenpuglia/indian-banks, in public/banks/<slug>.png
 * (the slug is the bank's IFSC prefix, lowercase). UPI apps have their own: gpay is Google Pay's mark and bhim is
 * cut from BHIM's logo, both from Wikimedia Commons; phonepe and amazonpay are from Simple Icons (CC0); cred is
 * CRED's own site icon. Paytm UPI uses Paytm Payments Bank's. Each is rendered from its SVG (in git history) to a 96px
 * PNG: a phone paints a few hundred SVGs slowly enough to drop frames on a long list, and 96px is sharp at 3x.
 */

/** Slug and the words that name the bank. Order matters: a longer name sits before any shorter one inside it. */
const BANKS: [slug: string, aliases: string[]][] = [
  ["sbin", ["sbi", "state bank of india", "state bank"]],
  ["sibl", ["south indian bank", "sib"]],
  ["ioba", ["indian overseas bank", "iob"]],
  ["cbin", ["central bank of india", "central bank"]],
  ["ubin", ["union bank of india", "union bank", "ubi"]],
  ["bofa", ["bank of america", "bofa"]],
  ["mahb", ["bank of maharashtra", "mahabank"]],
  ["bkid", ["bank of india", "boi"]],
  ["idib", ["indian bank"]],
  ["barb", ["bank of baroda", "baroda"]],
  ["punb", ["punjab national bank", "pnb"]],
  ["psib", ["punjab and sind bank", "punjab and sind", "punjab sind"]],
  ["cnrb", ["canara bank", "canara"]],
  ["ucba", ["uco bank", "uco"]],
  ["hdfc", ["hdfc"]],
  ["icic", ["icici"]],
  ["utib", ["axis"]],
  ["kkbk", ["kotak"]],
  ["yesb", ["yes bank"]],
  ["indb", ["indusind"]],
  ["idfb", ["idfc"]],
  ["ibkl", ["idbi"]],
  ["ratn", ["rbl", "ratnakar"]],
  ["fdrl", ["federal bank", "federal"]],
  ["bdbl", ["bandhan"]],
  ["ciub", ["city union bank", "city union", "cub"]],
  ["csbk", ["csb bank", "csb", "catholic syrian"]],
  ["dcbl", ["dcb bank", "dcb"]],
  ["dlxb", ["dhanlaxmi", "dhanalakshmi", "dhanlakshmi"]],
  ["jaka", ["jammu and kashmir bank", "j and k bank", "jk bank", "j k bank"]],
  ["karb", ["karnataka bank"]],
  ["kvbl", ["karur vysya", "kvb"]],
  ["tmbl", ["tamilnad mercantile", "tmb"]],
  ["aubl", ["au small finance", "au bank", "au sfb"]],
  ["esfb", ["equitas"]],
  ["esmf", ["esaf"]],
  ["ujvn", ["ujjivan"]],
  ["jsfb", ["jana small finance", "jana bank"]],
  ["sury", ["suryoday"]],
  ["utks", ["utkarsh"]],
  ["nesf", ["slice"]],
  ["clbl", ["capital small finance", "capital bank"]],
  ["unba", ["unity small finance", "unity bank"]],
  ["smcb", ["shivalik"]],
  ["airp", ["airtel"]],
  ["fino", ["fino"]],
  ["ipos", ["india post", "ippb"]],
  ["jiop", ["jio"]],
  ["pytm", ["paytm"]],
  ["hsbc", ["hsbc"]],
  ["scbl", ["standard chartered", "stanchart", "scb"]],
  ["citi", ["citibank", "citi"]],
  ["dbss", ["dbs", "digibank"]],
  ["deut", ["deutsche"]],
  ["barc", ["barclays"]],
  ["stcb", ["sbm bank", "sbm"]],
  ["gpay", ["google pay", "gpay", "g pay"]],
  ["phonepe", ["phonepe", "phone pe"]],
  ["bhim", ["bhim"]],
  ["amazonpay", ["amazon pay", "amazonpay", "amazon upi"]],
  ["cred", ["cred"]],
];

/** Lowercase words with single spaces round them, "&" read as "and", so aliases match whole words only. */
const words = (s: string) => ` ${s.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim()} `;

/** Each name's match, so a long list of rows naming the same few methods scans the aliases once per name. */
const matched = new Map<string, string | null>();

/** The bank one name names, or null. */
function slugOf(name: string): string | null {
  let slug = matched.get(name);
  if (slug === undefined) {
    const w = words(name);
    slug = BANKS.find(([, aliases]) => aliases.some((a) => w.includes(` ${a} `)))?.[0] ?? null;
    // shortcut: kept for the session; names are a user's few methods, plus what is typed into the card editor
    matched.set(name, slug);
  }
  return slug;
}

/** The logo's slug for the first of `names` that names a known bank, or undefined. */
export function bankSlug(...names: (string | undefined)[]): string | undefined {
  for (const name of names) {
    const slug = name ? slugOf(name) : null;
    if (slug) return slug;
  }
  return undefined;
}

/** The bank a payment method belongs to: a card by its bank name, then its own name; anything else by its name. */
export function methodBank(a: { kind?: string; name: string; bankName?: string }): string | undefined {
  return bankSlug(a.kind === "card" || a.kind === "debitCard" ? a.bankName : undefined, a.name);
}

export const bankLogoUrl = (slug: string) => `/banks/${slug}.png`;
