import { useRef, useState } from "react";
import { Link } from "react-router";
import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import { AI_CONSENT_VERSION } from "../../../shared/aiConsent";
import { useStore } from "@/lib/store";
import { PageHeader, Page } from "@/components/shell/PageHeader";
import { Row, Section } from "@/components/shell/misc";
import { Button } from "@/components/ui/button";

const dateOf = (at: number) => new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });

/**
 * Where a person agrees to AI or takes it back. AI takes two yeses, shown here as two rows: the
 * superadmin's (admin.setAi) and their own. What they agree to is the text on this page: when it comes
 * to cover something more, change AI_CONSENT_VERSION (shared/aiConsent.ts) so everyone is asked again.
 */
export default function AiSettings() {
  const { user, status } = useStore();
  const agree = useMutation(api.aiConsent.agree);
  const withdraw = useMutation(api.aiConsent.withdraw);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  // a copy saved by an older version of the app does not say: nothing is claimed until the server has
  const known = user?.aiEnabled !== undefined;
  const enabled = !!user?.aiEnabled;
  const agreedAt = user?.aiAgreedAt;
  const agreed = agreedAt !== undefined;

  async function change() {
    if (busy) return;
    setBusy(true);
    try {
      if (agreed) await withdraw({});
      else await agree({ version: AI_CONSENT_VERSION });
      // the button has moved: show, and say, where things stand now
      heading.current?.focus();
    } catch (e) {
      toast.error(e instanceof ConvexError ? String(e.data) : "Couldn’t save that. Try again.");
    } finally {
      setBusy(false);
    }
  }

  // to agree it comes after the text; to take it back it is at the top, with nothing to scroll past
  const button = (
    <div className="px-4 pt-4">
      <Button size="lg" variant={agreed ? "outline" : "default"} className="w-full md:w-auto" disabled={busy || !known || !status.connected} aria-describedby={status.connected ? undefined : "ai-offline"} onClick={() => void change()}>
        {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
        {agreed ? (busy ? "Turning off…" : enabled ? "Turn off AI" : "Take back my agreement") : busy ? "Saving…" : enabled ? "Agree and turn on AI" : "Agree to AI"}
      </Button>
      {!status.connected ? <p id="ai-offline" className="mt-2 text-xs text-muted-foreground">Go online to change this.</p> : null}
    </div>
  );

  return (
    <>
      <PageHeader back="/settings" title="AI" />
      <Page className="pb-8">
        <div className="px-4 pt-5" role="status">
          <h2 ref={heading} tabIndex={-1} className="scroll-mt-20 text-lg font-semibold text-balance focus:outline-none">{!known ? "AI" : enabled && agreed ? "AI is on" : "AI is off"}</h2>
          <p className="mt-1 text-sm text-muted-foreground text-pretty">
            {!known ? (status.connected ? "Checking your account…" : "Go online to see whether AI is on.")
              : !enabled
              ? <>AI is not enabled for your account by the superadmin. {agreed ? "You have agreed to it, and it starts working once they enable it." : "You can agree to it now, and it starts working once they enable it."} Until then nothing is sent.</>
              : agreed ? "Your data goes to Anthropic’s Claude as described below. You can turn this off at any time."
              : "The superadmin has enabled AI for your account. Nothing is sent unless you agree below."}
          </p>
        </div>
        {agreed ? button : null}

        <Section title="Both are needed">
          <Row label="Enabled by the superadmin" value={!known ? undefined : enabled ? "Yes" : "No"} />
          <Row label="Agreed by you" hint={agreed ? `On ${dateOf(agreedAt)}` : undefined} value={!known ? undefined : agreed ? "Yes" : "No"} />
        </Section>

        <Section title="What you agree to">
          <div className="space-y-4 px-4 py-4 text-sm leading-relaxed text-muted-foreground [&_strong]:font-medium [&_strong]:text-foreground">
            <p><strong>Who gets it.</strong> UnMoney sends some of your data to Anthropic, a company in the United States, whose Claude model reads it and answers.</p>
            <div>
              <p><strong>What can be sent.</strong> It depends on the feature:</p>
              <ul className="mt-1.5 list-disc space-y-1.5 pl-5">
                <li>your entries: dates, amounts, notes, descriptions, categories, tags and payment methods, with totals, budgets, SIPs and repeats</li>
                <li>the names of your payment methods and the last four digits of cards and accounts</li>
                <li>mail about payments that no rule could read, if you connect Gmail: sender, subject, date and up to 2,500 characters</li>
                <li>receipt photos, only if you also turn on “Read photos with AI”</li>
                <li>rows from a statement you import, and questions or sentences you type for AI</li>
              </ul>
            </div>
            <p><strong>What runs without a tap.</strong> Opening a recap, checking Gmail, attaching a photo once photo reading is on, and the first service sent from UnFuel. Everything else waits until you tap its AI button.</p>
            <p><strong>What Anthropic does with it.</strong> Under its commercial terms it does not train its models on this data, and deletes it after a limited time.</p>
            <p><strong>If you say no.</strong> The rest of UnMoney works the same. You can turn AI off here whenever you like. What was already sent can’t be called back, and entries AI helped fill in stay.</p>
            <p>
              <Link to="/features" className="tap-target underline underline-offset-2 hover:text-foreground">What each feature sends</Link>
              {" · "}
              <Link to="/privacy" className="tap-target underline underline-offset-2 hover:text-foreground">Privacy policy</Link>
            </p>
          </div>
        </Section>

        {agreed ? null : button}
      </Page>
    </>
  );
}
