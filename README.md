# UnMoney

A web rebuild of Money Manager (Realbyte) with every feature unlocked and no paywall. Installable as a PWA, works fully offline, and syncs across devices through Convex.

## Stack

- Vite + React 19 + TypeScript, React Router, Tailwind 4, shadcn/ui, Framer Motion, Recharts
- Convex: database, reactive queries, file storage for receipt photos, hourly cron for repeat schedules
- Convex Auth: Google sign-in only

## Run it

```bash
npm install
npx convex dev        # first run: creates/links a Convex project and writes .env.local
npm run dev           # http://localhost:5173
```

`npx convex dev` keeps pushing the functions in `convex/` while you edit. Leave it running in a second terminal.

### Auth setup (once per deployment)

```bash
npx @convex-dev/auth --web-server-url http://localhost:5173
```

This sets `SITE_URL`, `JWT_PRIVATE_KEY` and `JWKS` on the deployment.

Sign-in is Google only. Create an OAuth client (Web application) in Google Cloud with the redirect URI `https://<your-deployment>.convex.site/api/auth/callback/google`, then:

```bash
npx convex env set AUTH_GOOGLE_ID <client id>
npx convex env set AUTH_GOOGLE_SECRET <client secret>
```

### Signing in without Google (local only)

A test cannot drive Google's sign-in, so, as in UnFuel and UnSplit, a local deployment can take an email and a password instead. `convex/auth.ts` adds the provider only when the deployment has `E2E_AUTH=1` and runs on 127.0.0.1, so it cannot be switched on in the cloud, and the sign-in page exposes `window.__e2eSignIn` only in Vite dev builds and builds made with `VITE_E2E_AUTH=1`. [un-testers](https://github.com/bhatvikrant/un-testers) signs its AI testers in this way.

```bash
npx convex env set E2E_AUTH 1
```

then, in the browser console on the sign-in page:

```js
await __e2eSignIn({ email: "you@example.com", password: "any-8-chars", flow: "signUp", name: "You" })
```

### Demo data (dev only)

```bash
npx convex run seed:demo '{"email":"you@example.com"}'
```

## Split on UnSplit

Expenses can be handed to [UnSplit](https://github.com/bhatvikrant/unsplit) to share with others: select entries and tap Split (or open one and tap "Split on UnSplit"). The apps share nothing but the user's Google account, so the handoff is a URL fragment each way: UnMoney opens UnSplit's `/expenses/new` with the entries, UnSplit comes back to `/unsplit/return` with the expense it made, and the entries get a link to it. See [docs/specs/unsplit-split.md](docs/specs/unsplit-split.md). Set `VITE_UNSPLIT_URL` to use a local UnSplit. The other way, **Add to UnMoney** on an UnSplit expense opens `/t/new` here with what you paid, the day and time it was added (`time=HH:mm`, shown when the ledger keeps times), the description, and `unsplit=<expense id>`: the saved entry gets the same link to the expense, and an expense that already has its entry opens that entry instead. When such an expense is deleted on UnSplit, it sends the browser to `/unsplit/deleted?expense=<id>`, which opens the linked entry on its delete question.

## Fill-ups from UnFuel

[UnFuel](https://github.com/bhatvikrant/unfuel) is the fuel log: mileage and cost per kilometre from a photo of the bill and the odometer. More › UnFuel makes a link (and asks which payment method and category fill-ups go to); pasted into UnFuel (More › UnMoney), each fill-up sent from there is added here as an expense, on a button or for every one. UnFuel's server posts to `POST /unfuel/<token>` on the Convex site (`convex/unFuel.ts`), and the expense is added through the same reducer the app uses, once per fill-up. See [docs/specs/unfuel-link.md](docs/specs/unfuel-link.md). Set `VITE_UNFUEL_URL` to point the page's link at a local UnFuel.

## Deploy

Live at https://unmoney.vikrantbhat.com (moved from https://unmoney.vercel.app, which 308-redirects there; see below). Backend: Convex production deployment `brilliant-cheetah-609` (same project as the dev deployment); frontend: Vercel project `unmoney`. This is what was run to get there:

```bash
npx convex deploy                                   # creates the prod deployment and pushes convex/
npx @convex-dev/auth --prod --web-server-url https://unmoney.vercel.app   # SITE_URL, JWT_PRIVATE_KEY, JWKS on prod
npm i -g vercel && vercel login && vercel link       # Vercel project "unmoney"
npx convex deployment token create vercel --prod    # prints a prod deploy key
vercel env add CONVEX_DEPLOY_KEY production         # paste that key
vercel deploy --prod
vercel git connect                                  # link github.com/bhatvikrant/unmoney
```

The Vercel project is connected to the GitHub repo, so every push to `main` builds and deploys to production; other branches get preview deployments.

Each branch's preview build also gets its own Convex preview deployment (`preview/<branch>`, created by `npx convex deploy` with the preview deploy key in Vercel's Preview env; `scripts/convex-preview-env.mjs` then sets its env vars). Convex only garbage-collects those days later, so `.github/workflows/delete-convex-preview.yml` deletes the merged branch's one as soon as its PR merges. It needs a `CONVEX_ACCESS_TOKEN` repo secret: in the Convex dashboard go to Team settings › Access tokens, create one, then `gh secret set CONVEX_ACCESS_TOKEN`. To clean up by hand (uses your `npx convex login` token):

```bash
node scripts/delete-convex-preview.mjs feat/some-branch              # add --dry-run to only list
git branch -r --merged main | sed 's#.*origin/##' | grep -v '^main$' | xargs node scripts/delete-convex-preview.mjs
```

`vercel.json` sets the build command to `npx convex deploy --cmd 'npm run build'`, so every Vercel build pushes `convex/` to production and bakes the production `VITE_CONVEX_URL` into the bundle (it needs `CONVEX_DEPLOY_KEY` in the Vercel env). It also rewrites every path to `index.html` so React Router deep links work, and sets the security headers: no framing, no MIME sniffing, and a Content-Security-Policy. The policy lists every outside host the app talks to (Convex, Google profile pictures, the exchange-rate feed), so a new one must be added there or the browser blocks it. It names the one inline script in `index.html` by its hash: `src/lib/csp.test.ts` fails, and prints the new hash, when that script is edited. The live site may talk to its own Convex deployment only, and a production build for another one fails (`scripts/vite-csp.ts`); previews (`unmoney-*.vercel.app`) get the same policy with any Convex deployment, as each branch has its own. The receipt reader's engine is served from `/ocr/` (`scripts/vite-ocr.ts`), not a CDN.

Once, after the deploy that added `fileOwners`: record who owns the photos and import files uploaded before it (until this runs, those older files stay readable by any signed-in user who has their id):

```bash
npx convex run --prod files:backfillOwners
```

Once, after the deploy that added `unusedSince` (and after `backfillOwners`): look for photos whose entries were deleted before photos were cleaned up. Every photo is checked against its owner's entries in 14 days, and the ones no entry holds are deleted:

```bash
npx convex run --prod files:recheckAll
```

Once, after the deploy that added `convex/refile.ts`: file the entries that earlier category moves left under their old category. The app already shows them in the right place; this puts right what is stored. Take a backup, look at the count, then run it. It writes only an entry's two category ids, deletes nothing, and can be run again. The count is in the deployment's logs:

```bash
npx convex export --prod --path backup.zip
npx convex run --prod refile:everyone                       # counts only
npx convex run --prod refile:everyone '{"dryRun": false}'
```

If the production URL ever changes, update it on the backend: `npx convex env set --prod SITE_URL https://<new host>`.

### Custom domain

Production runs on `https://unmoney.vikrantbhat.com`: a Vercel project domain, with a DNS-only `CNAME unmoney → <id>.vercel-dns-017.com` record in Cloudflare (`vercel domains verify unmoney.vikrantbhat.com` prints the exact target). Convex's prod `SITE_URL` is set to it, so sign-in and the Gmail callback come back there. Google's sign-in and Gmail redirect URIs live on `brilliant-cheetah-609.convex.site` and did not change.

`unmoney.vercel.app` is retired: `vercel.json` 308-redirects every path on that host to the same path on the new one, except `/sw.js` and the Search Console file `googlee7fb4d922eff4e5f.html`. Browsers that opened the app there keep a service worker that answers navigations from its cache, so they would never see the redirect, and a redirected worker script can't update. So on the old host `middleware.ts` (Vercel Routing Middleware, matched to `/sw.js` only) serves a stand-in worker that clears the caches, unregisters itself and sends each open tab to the new host. People land signed out there once (the session lives in the old origin's storage) and sign in with Google again.

### Google sign-in in production

"Continue with Google" fails until this is set up. In Google Cloud, create an OAuth client (Web application) with this redirect URI:

```
https://brilliant-cheetah-609.convex.site/api/auth/callback/google
```

Then set the credentials on the production deployment:

```bash
npx convex env set --prod AUTH_GOOGLE_ID <client id>
npx convex env set --prod AUTH_GOOGLE_SECRET <client secret>
```

(For the dev deployment use the same steps without `--prod` and the `fortunate-bass-165.convex.site` redirect URI.)

## Offline

The app never waits for the network. Every screen renders from a local copy of your data in IndexedDB, and every add, edit or delete is applied to that copy immediately and queued. The queue is sent to Convex whenever the connection is up; the sidebar (desktop) and the dot on the **More** tab (phone) show "Offline", "Syncing" or "Synced", and the top of the **More** tab says the same in words.

How it fits together:

- `shared/ops.ts` is the single source of truth for writes: a catalogue of ops (`transactions.create`, `accounts.update`, …) and a pure reducer that applies one to a snapshot of a user's documents. The browser runs it on the local copy; `convex/sync.ts` runs the same reducer on the real documents and writes the difference. New documents get deterministic temporary ids (`tmp_<opId>_<n>`) on both sides, and the server reports the real id each one received.
- `shared/views.ts` holds the read models (ledger, stats, budgets, search, exports) as pure functions over that snapshot, so nothing needs a server query.
- `src/lib/store.tsx` keeps the replica, the queue and the id map in IndexedDB (`src/lib/db.ts`), reads the server's tables once on a new device (`sync.table`; entries a page at a time through `sync.transactionsPage`, so no single query outgrows Convex's read limits) and from then on follows only what changed (`sync.changes`, by change number), replays queued ops on top, and drains the queue in order with the idempotent `sync.apply` mutation (`syncOps` table). A rejected op (for example a category deleted on another device meanwhile) is undone locally and reported in a toast.
- On the server, an op loads only the entries it touches (`txScope` in `shared/ops.ts`: by id, by series, by account or by day), never the whole ledger. Actions that touch every entry (restore, delete all entries, change main currency) run as one server op up to 5,000 entries; beyond that the app splits them into one small op plus the entries in chunks of 500 by id (`src/lib/bulk.ts`), and after a chunked wipe or restore the server sweeps away older entries the device had not seen (`sync.sweepEntries`). Those screens, and imports, report success only once the server has confirmed every op.
- Receipt photos are queued too: the file is kept in IndexedDB and uploaded when online. Photos already seen are cached by the service worker.
- A photo is shown by a signed link to `/photo/<id>` on the Convex site that works for an hour (`convex/lib/photoLinks.ts`, signed with `JWT_PRIVATE_KEY`). Convex's own file links open for anyone and never stop, so the app is never given one.
- A photo no entry holds any more is deleted 14 days later, by a nightly job that first reads the owner's entries to make sure (`convex/files.ts` `sweepUnused`). The wait is for Undo, safety copies and devices that were offline. An upload the app never claimed goes after a day.
- A backup carries the receipt photos (`src/lib/backupFile.ts`): they are fetched when it is downloaded, so one made offline has the entries only and says how many photos it left out. Restoring queues each photo in the file that this account does not already have as a new upload and points the restored entries at it, which works offline like any other photo (offline it cannot ask what the account has, so it uploads them all).
- The service worker (`vite-plugin-pwa`) precaches the app shell, so the app opens with no connection at all. The first load on a new device, and signing in still need a connection. When a new version is deployed, the app shows a "new version is ready" toast and reloads into it when you tap Reload (queued changes are in IndexedDB, so nothing is lost); installed apps check for a new version hourly and whenever they come back to the front. A copy more than 24 hours behind the deployed version updates itself the next time nothing is being typed (`src/lib/pwa.ts`, `ForcedUpdate`), never while offline.

Conflicts are resolved last-writer-wins per op: two devices editing the same entry offline end up with whichever synced last.

To try it: build (`npm run build`), serve `dist/` (`npm run preview`), open it once signed in, then switch the browser to offline in DevTools (Network › Offline) or turn off Wi-Fi, reload, and keep using the app.

## Install on a phone

UnMoney is a PWA: installed, it opens full screen from the home screen with its own icon and works offline.

- **Android (Chrome, Edge, Samsung Internet):** the browser offers to install it; Settings › Install app shows the same prompt. Long-press the icon for the Add transaction and Stats shortcuts.
- **iPhone / iPad:** in Safari (or Chrome / Edge on iOS 16.4+), Share › Add to Home Screen. The app shows this hint once, and Settings › Install app explains it. The installed app has its own storage on iOS, so sign in once inside it.

Icons in `public/` are generated from `public/icon.svg` with `npm run icons` (`pwa-assets.config.ts`); the manifest is configured in `vite.config.ts`, the service worker is `src/sw.ts`, and `src/lib/pwa.ts` registers the worker and tracks install state.

## Gmail sync

More › Gmail connects a mailbox (a second Google consent, separate from sign-in, with the read-only Gmail scope). An hourly cron and "Check now" search it for money mail, read each new one with the rules in `shared/gmail/` (and Claude for the rest), and write draft entries that show as grey rows on their days in the ledger. Tapping one opens the entry form filled in; "Save entry" makes it a real entry, "Not an entry" dismisses it; `/gmail` lists everything waiting. Nothing counts in balances or stats until saved. Tokens are stored encrypted; mail bodies are never stored. The design is in [docs/specs/gmail-sync.md](docs/specs/gmail-sync.md).

Setup, once per deployment:

```bash
npx convex env set GMAIL_TOKEN_KEY "$(openssl rand -base64 32)"        # add --prod for production
```

and in Google Cloud add a second redirect URI to the same OAuth client: `https://<deployment>.convex.site/gmail/callback`. The Gmail scope is a restricted one: until the consent screen passes Google's verification (privacy policy, demo video, CASA assessment), Google shows an "unverified app" warning that Advanced › Continue gets past, and caps the app at 100 users. Keep the consent screen's publishing status at "In production", not "Testing": in Testing, refresh tokens expire after 7 days. The steps to get verified (consent screen fields, scope justification, demo video, CASA) are in [docs/google-verification.md](docs/google-verification.md); the privacy policy it points to is `/privacy` ([src/pages/legal/PrivacyPage.tsx](src/pages/legal/PrivacyPage.tsx)).

### Your own domain on Google's screens

Google's sign-in and Gmail consent screens name the host of the address Google sends people back to. By default that is the Convex deployment (`<deployment>.convex.site`). To show the app's own domain instead:

1. In Google Cloud › Google Auth Platform › Clients, add two redirect URIs to the OAuth client, keeping the old ones: `https://unmoney.vikrantbhat.com/api/auth/callback/google` and `https://unmoney.vikrantbhat.com/api/gmail/callback`.
2. Deploy a build with the two `/api/...` rewrites in `vercel.json` (they pass those paths on to the production deployment).
3. Only then: `npx convex env set --prod CUSTOM_AUTH_SITE_URL https://unmoney.vikrantbhat.com`. Convex Auth uses it for sign-in and `convex/gmail.ts` for the Gmail consent. Setting it before step 1 breaks sign-in with `redirect_uri_mismatch`; `npx convex env remove --prod CUSTOM_AUTH_SITE_URL` goes back.

A mailbox connected before the switch keeps working: its refresh token does not depend on the redirect address. The screens say "UnMoney" rather than a domain once Google has verified the app's branding ([docs/google-verification.md](docs/google-verification.md)); with the app's own domain in use, only `vikrantbhat.com` needs to be an authorized domain there.

To see what a check would make of your own inbox without writing anything: `npx convex run gmail:dryRun '{"userId":"<your users id>","reason":"Checking my own inbox"}'`.

`gmail:dryRun`, `gmail:readMail` and `gmail:auditMail` read a real person's mail, so they need a `reason` (15 characters or more) and write it to the access log before they fetch anything. The log is on the superadmin page, under Access log. Say what the problem is, not who the person is: the row already has that, and it is taken out if they delete their account.

A connection keeps the sender list it was made with, so senders added to `DEFAULT_SENDERS` (`shared/gmail/query.ts`) reach existing connections only after a one-off run, once the new code is deployed:

```bash
npx convex run gmail:addNewDefaultSenders        # add --prod for production
```

It appends every default missing from each connection's list and leaves the rest alone; a default the user had removed comes back, so check the list in More › Gmail afterwards. It returns how many connections it changed.

## Superadmin dashboard

`/admin` is a dashboard of who uses UnMoney and how: active users, opens, session length, retention by sign-up week, when people open the app and log entries, platforms and installed-vs-browser, app versions still in use, screens visited, feature adoption, Gmail sync health, bandwidth and storage per user, and a users table with a drill-down per user. Filters (period, user, platform, installed or browser, include yourself) live in the address. Only `SUPERADMIN_EMAIL` in `shared/admin.ts` can open it: the route redirects everyone else before the page's chunk is requested, every function in `convex/admin.ts` refuses anyone else, and the chunk (`AdminPage-*.js`) is left out of the service worker's precache (`vite.config.ts`), so nobody else ever downloads it. More › Superadmin links to it for that account.

Where the numbers come from:

- **Usage** (`src/lib/usage.ts` → `convex/usage.ts`): every signed-in app sends its session's running totals about once a minute while on screen (time on screen, screens visited, sync bytes measured as JSON, upload sizes, photos fetched from the network, device, OS, browser, installed or not, app version, time zone). The server adds what grew since the last ping into `usageDaily` (one row per device per local day), so a retry counts nothing twice. Sessions are kept 120 days; daily rows until the account is deleted.
- **Storage** (`admin.refreshStats`, weekly cron and the dashboard's refresh button): every user's documents counted and sized with Convex's `getDocumentSize`, files by their stored size, plus which features they use. Counts only: no amounts, notes or names.

Bandwidth is an estimate made on the devices, not Convex's bill; the Convex dashboard's Usage page has the real totals.

## Import from Money Manager

More › Import from Money Manager reads Money Manager's Excel export (Settings › Backup › Export to Excel), as well as CSV and TSV. Every file goes through the same review: a dry run shows what will be added, which accounts and categories get created, which rows are skipped and which entries are already there.

- **Dates and amounts**: whether the file writes 31/12 or 12/31, and 1,234.50 or 1.234,50, is read from all of its rows (a day above 12, an amount ending in a comma and two digits), falling back to the browser's locale. The review shows what was picked and lets you change it. Impossible dates are reported as skipped rows, never stored.
- **Android**: the installed app is a share target, so the exported file can be shared straight to UnMoney. `src/sw.ts` receives it.
- **iPhone**: iOS gives web apps no share-sheet entry, so a "Send to UnMoney" Shortcut posts the file to the user's import link (`POST /import/<token>` on the Convex site, `convex/imports.ts`). The file waits in the app until the user reviews it.
- **First launch**: a new account with no entries is asked once whether it is coming from Money Manager.

The import page links to a signed shortcut at `public/send-to-unmoney.shortcut` when that file exists, and otherwise shows how to make the shortcut by hand. Signing needs a Mac signed into iCloud:

```bash
python3 scripts/build-shortcut.py
```

## Tests

```bash
npm test
```

Runs the Convex functions in `convex/*.test.ts` against an in-memory backend ([convex-test](https://docs.convex.dev/testing/convex-test)) with Convex's real per-function read and write limits switched on, and the pure logic in `shared/*.test.ts` and `src/**/*.test.ts`. `.github/workflows/ci.yml` runs lint, these tests and the build on every pull request and on `main`.

```bash
npx playwright install chromium   # once
npm run test:e2e
```

Runs the app itself in a browser (`e2e/*.spec.ts`, [Playwright](https://playwright.dev)): the production build, its service worker and its offline queue, with more than one phone on the same account. `e2e/stack.ts` starts a throwaway Convex backend on 127.0.0.1:3310 and the app on localhost:4390, both gone again at the end. It works on a copy of `convex/` in `.e2e/`, so it never reads `.env.local` or touches a real deployment. Every test signs up a new user with made-up data. The logs are in `.e2e/*.log`. CI runs them in a job of their own, `e2e`.

What these tests are there to keep true:

| Rule | Where it is tested |
| --- | --- |
| Moving a category changes no total, on any screen, online or offline | `shared/filing.test.ts`, `shared/categoryMove*.test.ts`, `convex/categoryMove.test.ts`, `e2e/category-moves.spec.ts` |
| An entry saved on one device is never lost, whatever another deleted, merged or moved meanwhile | "two devices working offline" in `convex/categoryMove.test.ts`, `e2e/deleted-while-offline.spec.ts`, `shared/accounts.test.ts` |
| The form and schedules take nothing deleted | `e2e/deleted-while-offline.spec.ts`, `shared/accounts.test.ts` |
| `refile:everyone` writes nothing on a dry run, and only where an entry is filed otherwise | `convex/categoryMove.test.ts`, `e2e/category-moves.spec.ts` |

## Layout

```
convex/        schema, auth, every query/mutation, cron
shared/        pure helpers used by both sides: dates, periods, money, ledger rules, defaults
src/           React app (pages/, components/, lib/)
replica/       recon map, feature matrix and architecture notes from the rebuild
```

## Features

Transactions (income / expense / transfer with fees), daily / calendar / weekly / monthly / summary views, custom month start day and week start day, carry-over, search with filters and bulk edit, filters by account and category, bookmarks, repeat schedules and installments, daily notes, stats by category with trends, budgets (total and per category, weekly / monthly / yearly, per-period overrides), accounts in groups with assets vs liabilities, credit cards with settlement and payment days (payable / outstanding, Pay), debit cards linked to a bank account, loans and overdrafts, hide / exclude / reorder accounts, deleted-account restore, transfer-as-expense, subcategories, sub-currencies with editable rates and custom currencies, passcode lock, light / dark / accent themes, CSV / TSV / Excel (.xlsx) import (incl. Money Manager), CSV / TSV export, backup and restore (JSON, or a zip of the JSON plus receipt photos when there are any, so a restore into another account brings the photos back), PWA install.

On screens 1024px and wider, lists open their items in a panel beside them: entries beside the ledger, search results and bookmarks; payment methods, settings pages, stats categories and budget settings beside their lists. On a phone each is a screen of its own.
