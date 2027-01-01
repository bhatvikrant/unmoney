/**
 * /privacy — the privacy policy, outside the app shell and the sign-in gate so Google's reviewers
 * (and anyone signed out) can read it. Written to match what the code does: convex/gmail.ts,
 * shared/gmail/ai.ts, convex/account.ts, convex/sync.ts (pruneDrafts), src/lib/analytics.ts and
 * convex/lib/posthog.ts (PostHog). Change it when they change.
 */
import { useEffect, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { Logo } from "@/components/shell/Logo";
import { Button } from "@/components/ui/button";
import { useGoBack } from "@/lib/nav";
import { applyTheme, savedTheme } from "@/lib/theme";
import { ASK_MAX_ROWS } from "../../../shared/askAi";

/** Also the support and developer contact on Google's consent screen (docs/google-verification.md). */
const CONTACT_EMAIL = "vik.bhat223@gmail.com";
const UPDATED = "1 January 2027";
const USER_DATA_POLICY = "https://developers.google.com/terms/api-services-user-data-policy";
const LIMITED_USE = "https://developers.google.com/terms/api-services-user-data-policy#additional_requirements_for_specific_api_scopes";

export default function PrivacyPage() {
  const goBack = useGoBack();
  // Opened on its own, nothing has applied a theme yet: keep the mode index.html painted with (the system’s when signed out).
  useEffect(() => {
    if (!document.documentElement.dataset.colorset) applyTheme(savedTheme(), "neutral", "A");
  }, []);
  // the tab and the history say which page this is, as PageHeader does for the app’s screens
  useEffect(() => {
    const before = document.title;
    document.title = "Privacy policy · UnMoney";
    return () => { document.title = before; };
  }, []);

  return (
    <div className="min-h-dvh bg-background">
      <header className="sticky top-0 z-10 border-b border-border bg-background pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex h-14 max-w-2xl items-center gap-2 px-4">
          <Button variant="ghost" size="sm" className="-ml-2" onClick={() => goBack("/")}>
            <ChevronLeft className="size-4" aria-hidden="true" />
            Back
          </Button>
          <Logo size={24} className="ml-auto" />
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-4 pt-8 pb-16 text-sm leading-relaxed text-foreground/90">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">Privacy policy</h1>
        <p className="mt-1 text-muted-foreground">Last updated {UPDATED}</p>

        <p className="mt-6">
          UnMoney is an expense tracker. You sign in with Google, record your income, expenses and transfers, and the app keeps
          them in step across your devices. If you choose, it can also read the mail your bank, cards and shops send about
          payments and turn each one into a draft entry for you to check. This page says what UnMoney collects, what it does
          with it, who else sees it, and how to remove it.
        </p>

        <Section title="In short">
          <ul className="list-disc space-y-1.5 pl-5">
            <li>Your data is used for one thing: showing you your own ledger. It is never sold, never used for ads, and never shared except with the services that run the app, listed below.</li>
            <li>Gmail access is read-only and optional. It is asked for separately, only when you turn it on.</li>
            <li>UnMoney never stores the mail itself, only what it read from it (amount, date, merchant, card digits) and the mail’s id.</li>
            <li>You can disconnect Gmail or delete your account at any time, from inside the app.</li>
          </ul>
        </Section>

        <Section title="What UnMoney collects">
          <Sub title="When you sign in with Google">
            Your name, email address and profile picture, from Google’s basic profile. They identify your account and are shown
            on the More page. UnMoney does not see your Google password.
          </Sub>
          <Sub title="What you put in">
            The entries, payment methods, categories, budgets, repeats, notes, bookmarks and receipt photos you add, and your
            settings. A passcode, if you set one, is kept only as a salted hash. A copy of your ledger is also kept in your
            browser so the app works offline; signing out clears it.
          </Sub>
          <Sub title="Reading the amount off a photo">
            When you attach a photo to an entry with no amount yet, UnMoney reads the total off it on your device, with the
            open-source Tesseract engine. The photo is not sent anywhere to be read, unless you turn on “Read photos with AI”
            (see “Reading mail and photos with Claude” below). The first time, your browser downloads the
            engine and its English model (about 5 MB) from the jsDelivr CDN, which sees only that request, like any other download.
          </Sub>
          <Sub title="If you connect Gmail">
            Gmail is connected from More › Gmail, through a second Google consent screen that asks for read-only access to your
            mail (the <code className="rounded bg-muted px-1 py-0.5 text-[12px]">gmail.readonly</code> scope). See the next section.
          </Sub>
          <Sub title="How you use the app">
            Counts that help keep UnMoney running well: when the app is opened and for how long, which screens are visited, the
            device type, operating system and browser, whether it is the installed app, the app version, your time zone, and
            roughly how much data it syncs. On the server UnMoney also counts how many entries, payment methods, photos and so
            on each account has, and how much space they take. These are only counts and sizes: never your amounts, notes,
            category or merchant names. They stay in UnMoney’s own database, are seen only by UnMoney’s developer, and are not
            shared with anyone or used for advertising.
          </Sub>
          <Sub title="Product analytics and crash reports">
            This is off unless you turn on More › Preferences › Usage reports. UnMoney then uses PostHog to see how the app is
            used and to find bugs: which screens are opened, which buttons are tapped, and the errors the app runs into. Your
            screen is never recorded. The text on screen is not sent, so PostHog does not receive your amounts, notes,
            merchant, category or payment-method names, receipt photos or anything read from your mail. Web addresses are sent
            without their search terms or filters. You are known to PostHog by an account id, not your name or email. You can
            turn it off again at any time, signing out turns it off, and so does your browser’s Do Not Track setting. Errors on
            UnMoney’s server are reported to PostHog either way, without saying whose account they came from.
          </Sub>
        </Section>

        <Section title="Gmail: what is read and what is kept">
          <p>
            Once connected, UnMoney checks your mailbox about once an hour, and when you tap Check now. Each check searches for
            mail about money: from the senders listed on the Gmail settings page (banks, cards, payment apps, shops), mail Gmail
            files under Purchases if you leave that on, and mail whose subject mentions a payment. For each new match it reads
            the sender, subject, date and text, works out whether it describes a payment, and if so writes a draft entry.
          </p>
          <p className="mt-3">
            The access is read-only. UnMoney cannot send, delete, label or change anything in your mailbox.
          </p>
          <p className="mt-3">What is stored, in UnMoney’s database:</p>
          <ul className="mt-1.5 list-disc space-y-1.5 pl-5">
            <li>For each draft: the mail’s Gmail id and thread id, the sender, the subject cut to 120 characters, when it arrived, and the fields read from it (type, amount, currency, date, time, merchant, which payment method and category it seems to belong to, and the last four digits of a card or account when the mail names them). When Claude read the mail (see below), also its one-line summary of what the mail says happened, at most 80 characters.</li>
            <li>On a saved entry: the Gmail id of the mail it came from, so the entry can link back to it in Gmail.</li>
            <li>For the connection: your Gmail address, Google’s refresh token encrypted with AES-256-GCM, your sender list and options, which card digits you matched to which payment method, and a log of the last ten checks (when, how many mails, how many drafts, how many were set aside as not payments and of what kind, and any error).</li>
          </ul>
          <p className="mt-3">
            What is not stored: the text of your mail, attachments, other headers, and anything from mail that turned out not
            to be a payment. Mail text is held in memory only while a check runs. The short-lived access tokens Google issues for
            each check are never stored.
          </p>
        </Section>

        <Section title="How Gmail data is used">
          <p>
            Only to show you your own draft entries, so you can check them and save the right ones to your ledger. Nothing from
            Gmail counts in your balances or stats until you save it, and you decide every time. Gmail data is not used for
            advertising, not used to build profiles, not used to judge creditworthiness or for lending, and not used to train
            AI or machine-learning models, UnMoney’s or anyone else’s.
          </p>
          <p className="mt-3">
            No one at UnMoney reads your mail or the drafts made from it, unless you ask us to (for example, to look into a
            draft that was read wrong), it is needed for security (such as investigating abuse), or the law requires it. The
            commands UnMoney has for looking into one person’s mail don’t run without a written reason, which is saved in an
            access log before any mail is fetched.
          </p>
        </Section>

        <Section title="Reading mail and photos with Claude">
          <p>
            Nothing described in this section happens unless two things are true: the superadmin has enabled AI for your
            account, and you have agreed to it in More › AI. It is off until then. UnMoney’s server checks both before each
            request to Anthropic, a company in the United States. You can turn AI off on the same page at any time; what was
            already sent can’t be called back. UnMoney keeps the date you agreed, the version of the text you agreed to and the
            date you turned it off, until you delete your account.
          </p>
          <p className="mt-3">
            Most bank and shop mail is read by rules that run on UnMoney’s server. When a mail looks like a payment but no rule
            can read it, its sender, subject, date received and up to 2,500 characters of its text are sent to Anthropic’s API,
            where the Claude model picks out the amount, date and merchant, says in one line what the mail is about, and sets
            aside mail that names an amount but is not a payment (an autopay being set up, a declined payment, a bill). With
            them go the names of your categories and payment methods (with the last four digits of cards and accounts), so the
            answer uses your own names. The same API
            suggests category clean-ups in More › Categories › Tidy up, when you ask for it, from your category names, how
            much each is used and its most common notes. When the first service or other upkeep entry arrives from UnFuel,
            the names of your expense categories and which one your fuel goes to are sent to it, to pick the category it
            goes to or name a new one; no entries or amounts go with them.
          </p>
          <p className="mt-3">
            If you turn on “Read photos with AI” in More › Preferences (it is off until you do), a photo you attach to an
            entry is sent to the same API, reduced in size, to suggest the entry’s note, description, category and date. With it
            go the names of your categories and the notes and descriptions you use most, so the suggestion is in your own
            words. The photo is passed through to Anthropic and not kept by UnMoney for this; the copy saved with your entry
            is stored as before. Turn the setting off and photos are again read only on your device.
          </p>
          <p className="mt-3">
            With that setting on, an expense that has a photo can be split by what each person had. Only when you tap “Read
            items from the photo” while splitting it, the entry’s first photo is sent to the same API, reduced in size, with
            the code of your currency and nothing else. Claude lists the items, taxes, other charges and total printed on the
            bill; UnMoney checks that they add up and works out the shares itself. The names of the people you split with are
            not sent to Anthropic.
          </p>
          <p className="mt-3">
            When you open a monthly or yearly recap, a summary of that period is sent to the same API: your
            currency, what you spent and received in the period and in up to five months (or two years) before it, the names
            of your ten largest expense categories with what went out under each, your budgets’ limits and whether they
            held, and the up to five notes you logged most often with how many times and what they came to. UnMoney also
            works out what stands out, in a month against the months before and in a year across its months (a category that
            jumped, a habit that grew), and sends those findings, which can include the notes and amounts of the few largest
            entries behind one and the name of the month one turns on. Dates,
            payment methods, descriptions and photos are not sent. This happens without a further tap; Preferences turns it
            off on a device, and a recap then gets insights only when you ask for them on it.
            The insights and suggested budgets that come back are kept with your account, so opening the recap again does
            not send anything, and are deleted with it. A suggested budget changes nothing until you tap “Set”.
          </p>
          <p className="mt-3">
            Search runs on your device. Only when you type a question in Search and tap Ask AI is that question sent to the
            same API, to be answered from your entries. With it go today’s date, your currency, the days your month and week
            start on, and the names of your categories, payment methods and tags. To answer, Claude asks UnMoney’s server to
            look entries up, and is sent what each lookup finds: totals, and up to {ASK_MAX_ROWS} entries with their date,
            amount (and the amount in the currency paid, when another), category, payment method, note, description and tags.
            Asked about regular payments, it is also sent your SIPs and repeating entries. Photos are never sent. UnMoney
            works out every amount in the answer; a line with an amount Claude wrote itself is left out. The answer is not
            kept. Typing in Search without tapping Ask AI sends nothing.
          </p>
          <p className="mt-3">
            A new entry can be filled in from a sentence you type or dictate, such as “450 swiggy dinner hdfc yesterday”.
            Where the browser can listen, a mic button lets you say the sentence instead: the browser’s own speech recognition
            turns your voice into text, on your device or on the servers of the company that makes the browser (Google for
            Chrome, Apple for Safari), and UnMoney never receives the audio.
            Nothing is sent until you tap “Fill in”, or tap the mic and finish speaking. Then that sentence and today’s date go to the same API, with the names of
            your categories and payment methods (with their kind, bank and the last four digits of cards and accounts), the
            codes of your currencies, and the notes you use most with the category each went under. No entries, amounts or
            balances from your ledger are sent. The answer only fills in the form: nothing is saved until you save it.
          </p>
          <p className="mt-3">
            When you import a bank statement and tap “Suggest categories with AI” (nothing is sent until you do), the bank’s
            description of each row that is new to UnMoney, up to 120 characters of it, is sent to the same API with whether
            the row was money out, money in or a refund, to suggest a note and a category for it. A bank’s description can
            name the shops and people you paid. With them go the names of your categories and the notes you use most. The
            rows’ amounts, dates and balances are not sent, and the file itself stays on your device. If UnMoney cannot tell
            which column of a statement is which and you tap “Match the columns with AI”, the file’s header row and the
            first 5 rows under it (as they are, amounts and dates included, each cell cut to 40 characters) are sent so Claude
            can say which column holds the date, the description and the amount. The rest of the file is read on your device.
          </p>
          <p className="mt-3">
            On the From Gmail page, Tidy groups the entries read from your mail, and “Ask AI” there (nothing is sent until
            you tap it) asks Claude whether to import, check or skip each group, for up to 25 groups at a time. For each group
            it sends the merchant or sender name, the senders’ addresses, its dates, count and total, the date, amount, note
            and one-line summary of up to 6 of its mails, up to 3 entries from your ledger that look like the same payments
            (their date, amount, note, payment method name and category), and how you saved that name before (how many
            entries, when the last one was, a typical amount and the category you usually use). With them go the names of
            your categories, your main currency and the first and last dates in your ledger. The answer only shows on the
            groups: nothing is imported, linked or dismissed until you do it.
          </p>
          <p className="mt-3">
            In an opened Tidy group, “Pick with AI” (nothing is sent until you tap it) asks Claude for the category and
            payment method of the entries the mail and your saved entries left on a fallback, up to 120 at a time. For each
            it sends the date, amount, note, sender’s address and one-line summary, the bank, last four digits and channel
            the mail named, and up to 3 entries from your ledger with a similar name (their date, amount, note, category and
            payment method). With them go your category names, your payment methods’ names, kinds, banks and last four
            digits, your main currency, and your 60 latest entries’ date, amount, note, category and payment method. The
            picks only show on the entries until you import them.
          </p>
          <p className="mt-3">
            Anthropic processes this only to return the answer to UnMoney. Under Anthropic’s commercial terms, data sent
            through its API is not used to train its models, and it is deleted after a limited retention period. UnMoney checks
            every answer against your real categories and payment methods before it becomes a draft or fills in a form.
          </p>
        </Section>

        <Section title="Who else handles your data">
          <p>UnMoney does not sell, rent or share your data. These services run the app and handle it on UnMoney’s behalf:</p>
          <ul className="mt-1.5 list-disc space-y-1.5 pl-5">
            <li><strong className="font-medium text-foreground">Convex</strong>: the database and server. Everything listed above is stored here.</li>
            <li><strong className="font-medium text-foreground">Vercel</strong>: serves the web app’s files. It does not receive your ledger or your mail.</li>
            <li><strong className="font-medium text-foreground">Google</strong>: sign-in, and the Gmail API if you connect Gmail.</li>
            <li><strong className="font-medium text-foreground">Anthropic</strong>: reads the mail no rule could read and, if you use them, the photos you attach and the sentences you ask it to fill an entry from, as described above.</li>
            <li><strong className="font-medium text-foreground">PostHog</strong>: product analytics and crash reports, if you turn them on, and errors on UnMoney’s server, as described above. It never receives your ledger or your mail.</li>
          </ul>
          <p className="mt-3">
            Your data could also be disclosed if the law requires it, or passed to a new owner if UnMoney were ever sold or
            merged, in which case you would be told first. There are no ads in the app, and nothing is shared for advertising or
            tracking across other sites. The usage counts described above are UnMoney’s own and never leave its database.
          </p>
        </Section>

        <Section title="How long things are kept">
          <ul className="list-disc space-y-1.5 pl-5">
            <li>Drafts waiting for you: until you save or dismiss them, or disconnect Gmail.</li>
            <li>Drafts you saved or dismissed: deleted 90 days after you did.</li>
            <li>The encrypted Gmail token and connection settings: until you disconnect Gmail or delete your account.</li>
            <li>Your entries (including ones saved from Gmail), and the rest of your ledger: until you delete them or your account.</li>
            <li>Receipt photos: when you remove a photo or delete its entry, the photo is deleted from the server about 14 days later. Until then Undo can still bring it back.</li>
            <li>Usage counts: each app session for 120 days; the daily totals made from them until you delete your account.</li>
            <li>The access log described under Security: one year. If you delete your account, its rows stay but no longer say they were about you, and any reason written in them is removed.</li>
            <li>PostHog analytics and crash reports: up to one year, or until you delete your account. UnMoney then asks PostHog to delete them, which can take a few weeks.</li>
          </ul>
        </Section>

        <Section title="Disconnecting Gmail and deleting your data">
          <p>
            <strong className="font-medium text-foreground">Disconnect Gmail</strong> in More › Gmail. UnMoney tells Google to
            revoke its access, deletes the token and connection, and deletes every draft still waiting. Entries you saved stay in
            your ledger; drafts you already saved or dismissed are deleted on the 90-day schedule above. You can also remove
            UnMoney’s access from your Google Account at{" "}
            <A href="https://myaccount.google.com/connections">myaccount.google.com/connections</A>; UnMoney then stops reading
            your mail and asks you to reconnect, and Disconnect removes what is left.
          </p>
          <p className="mt-3">
            <strong className="font-medium text-foreground">Delete account</strong> at the bottom of the More page. UnMoney
            revokes its Gmail access at Google and deletes your account and everything in it: entries, payment methods,
            categories, photos, drafts, the Gmail connection, usage counts and your sign-in. It also asks PostHog to delete what it holds about you. This cannot be undone, so export a backup first
            (More › Backup &amp; export) if you want one.
          </p>
          <p className="mt-3">If you cannot sign in any more and want your data deleted, write to the address below.</p>
        </Section>

        <Section title="Google API Services User Data Policy">
          <p>
            UnMoney’s use and transfer to any other app of information received from Google APIs will adhere to the{" "}
            <A href={USER_DATA_POLICY}>Google API Services User Data Policy</A>, including the{" "}
            <A href={LIMITED_USE}>Limited Use requirements</A>.
          </p>
          <p className="mt-3">In particular, data from Gmail is:</p>
          <ul className="mt-1.5 list-disc space-y-1.5 pl-5">
            <li>used only to provide the feature you see: draft entries in your own ledger;</li>
            <li>transferred to others only as needed to provide that feature (to Anthropic, for reading mail, as above), to comply with the law, or as part of a merger or sale with your consent;</li>
            <li>never used or transferred for advertising, including personalised or retargeted ads;</li>
            <li>never sold, and never used to determine creditworthiness or for lending;</li>
            <li>never used to develop, improve or train generalised AI or machine-learning models;</li>
            <li>never read by people, except with your consent, for security, or to comply with the law.</li>
          </ul>
        </Section>

        <Section title="Security">
          Data travels over HTTPS. The Gmail refresh token is encrypted before it is stored, with a key held only on the server.
          Mail is read only inside the server’s functions, never in the browser. Each account can reach only its own data.
          A link to a receipt photo is made only for the account that added it, and stops working after an hour.
          <p className="mt-3">
            The person who runs UnMoney has a dashboard with each account’s name, email, devices and usage counts, but no amounts, notes
            or account names. An access log records each time they open one person’s details there, change who has AI, or run a
            command that looks into someone’s mail, and when they open the dashboard itself (at most once an hour). Running the
            service also means they can reach the database directly. That is not in the access log.
          </p>
        </Section>

        <Section title="Children">
          UnMoney is not meant for children under 13 and does not knowingly collect their data.
        </Section>

        <Section title="Changes">
          If this policy changes, the date at the top changes with it. A change in how Gmail data is used will be shown in the
          app before it takes effect.
        </Section>

        <Section title="Contact">
          Questions, or a request to see or delete your data: <A href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</A>.
        </Section>
      </main>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-9">
      <h2 className="mb-2.5 text-base font-semibold tracking-tight text-foreground">{title}</h2>
      {children}
    </section>
  );
}

function Sub({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mt-3 first:mt-0">
      <h3 className="font-medium text-foreground">{title}</h3>
      <p className="mt-0.5">{children}</p>
    </div>
  );
}

function A({ href, children }: { href: string; children: ReactNode }) {
  const external = href.startsWith("http");
  return (
    <a href={href} className="font-medium text-foreground underline underline-offset-2 hover:text-foreground/70" {...(external ? { target: "_blank", rel: "noreferrer" } : {})}>
      {children}
    </a>
  );
}
