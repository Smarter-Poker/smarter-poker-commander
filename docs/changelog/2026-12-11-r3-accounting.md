# Post the day's journal to QuickBooks Online or Xero (2026-12-11, round 3 lane 8)

## What changed

Owners and managers can now post a closed business day's balanced journal
straight into QuickBooks Online (as a Journal Entry) or Xero (as a posted
Manual Journal) from **Data Exports > Accounting & Room Snapshot**, instead of
downloading the CSV and importing it. The two CSV download tiles stay exactly
as they were.

Each provider has a card:

- **Needs App Keys** until the server has that provider's app keys (see
  below). The card names the settings to add and its Connect button is
  disabled. Every accounting route refuses with `NOT_CONFIGURED` too.
- **Connect**: an owner or manager signs in to Intuit or Xero and chooses the
  company / organisation.
- **Connected To <organisation>**: **Map Accounts** (a dialog with each
  Commander account and a list of the provider's accounts), **Post <date>'s
  Journal**, the last post result (posted with the provider's reference, or
  failed with the reason and "Post Again To Retry"), and **Disconnect**
  (owner only).

The date offered is today once Close Day is recorded, otherwise the previous
business day. A day that is still open cannot be posted (it would lock in an
unfinished day, and a day posts once).

## Where the figures come from

The server computes the journal itself; the browser sends only the provider,
venue and date.

- The money half of `GET /api/close-day?include_summary=1` (cage Z-report,
  tournament fees / buy-ins / entries / events run, comps awarded net of
  reversals) moved unchanged into `src/lib/commander/dayMoneySummary.js`
  (`computeDayMoneySummary`). Close Day calls it, and so does the post route,
  so both always read the same figure for the same day. A unit test pins the
  route's output to what the previous code returned on a fixture day.
- `journalSummaryFromDayMoney` in `src/lib/commander/accountingExport.js` is
  the one mapping from those figures to journal inputs (it is the mapping the
  Exports page used to do inline; the page now calls it), with the Close Day
  cash variance recorded for that date.
- `buildAccountingJournalLines` builds the balanced lines (each line now also
  carries `account_key`, the Commander account it books to). The post route
  refuses unless debits equal credits to the cent.

## Safety rules of the post

- One pending-or-posted record per venue, provider and day (a partial unique
  index). A second press is refused (`ALREADY_POSTED` / `POST_IN_PROGRESS`).
- The pending record is written before anything is sent. An expired token is
  refreshed (and the rotated pair stored) before the journal is sent.
- A provider rejection is recorded as failed with its reason and the day can
  be posted again. When the provider may have acted (no answer, 5xx, 429) the
  retry reuses the same idempotency key (QuickBooks `requestid`, Xero
  `Idempotency-Key`), so the provider treats it as the same request.
- Refused before anything is written: an unmapped Commander account, a day
  with no money lines, a day not yet closed, a future date.
- A posted record cannot be changed or deleted (database trigger).

## Tokens

- Stored only as AES-256-GCM ciphertext (`ACCOUNTING_TOKEN_KEY`), bound to the
  venue, provider and token kind; a database CHECK refuses anything that is
  not that ciphertext shape. No route returns a token and no log line prints
  one.
- The OAuth `state` is HMAC-SHA256 signed (venue, provider, staff id, nonce,
  10 minute expiry) with a separate subkey of the same secret. The callback
  also re-checks that the staff member is still an active owner or manager of
  that venue.
- Disconnect asks the provider to revoke the refresh token (best effort),
  clears both tokens and records `disconnected_at`. The account map and the
  posting history are kept.

## Database

`supabase/migrations/20261211228000_commander_accounting_connections.sql`
(not installed by this change): `commander_accounting_connections` and
`commander_accounting_posts`, RLS on, service_role only, no anon /
authenticated grants (revoked explicitly, since Supabase's default privileges
grant them). Proof: `scripts/ci/test-accounting-connections.sh` on PostgreSQL
17 (in the `build` job).

## Turning it on: register the apps

The redirect URI for **both** providers is exactly:

    https://commander.smarter.poker/api/commander/accounting/callback

(`${COMMANDER_PUBLIC_ORIGIN}/api/commander/accounting/callback`; it must match
character for character, https, no trailing slash.)

### Server settings (Vercel project `smarter-poker-commander`, Production)

| Name | Value |
| --- | --- |
| `COMMANDER_PUBLIC_ORIGIN` | `https://commander.smarter.poker` |
| `ACCOUNTING_TOKEN_KEY` | output of `openssl rand -base64 32` (keep it; changing it means every venue connects again) |
| `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET` | from the Intuit app below |
| `QBO_ENVIRONMENT` | leave empty for production; `sandbox` only with Intuit development keys |
| `XERO_CLIENT_ID`, `XERO_CLIENT_SECRET` | from the Xero app below |
| `XERO_SCOPES` | leave empty (see the Xero note) |

Redeploy after setting them. A provider whose two keys are missing keeps
showing Needs App Keys; the other provider works on its own.

### Intuit (QuickBooks Online)

1. Sign in at https://developer.intuit.com with the account that will own the
   app, open **Dashboard > Create An App**, choose **QuickBooks Online And
   Payments**, name it (for example "Club Commander").
2. Scopes: tick **Accounting** (`com.intuit.quickbooks.accounting`) only.
3. Open **Keys & Credentials**. Under **Development**, add the redirect URI
   above (Intuit also accepts it for development) and copy the Client ID and
   Client Secret if you want to test against a sandbox company first (then set
   `QBO_ENVIRONMENT=sandbox`).
4. For real companies switch to **Production**: complete Intuit's production
   settings (app details, privacy policy and end-user licence URLs, the
   compliance questionnaire), add the same redirect URI under Production
   redirect URIs, and copy the **production** Client ID and Client Secret into
   `QBO_CLIENT_ID` / `QBO_CLIENT_SECRET` with `QBO_ENVIRONMENT` empty.

### Xero

1. Sign in at https://developer.xero.com, open **My Apps > New App**.
2. Integration type: **Web App**. Company or application URL:
   `https://commander.smarter.poker`. Redirect URI: the URI above.
3. Create the app, open **Configuration**, copy the **Client Id**, press
   **Generate A Secret** and copy it (it is shown once) into
   `XERO_CLIENT_ID` / `XERO_CLIENT_SECRET`.
4. Scopes: an app created on or after 2 March 2026 may only request Xero's
   granular scopes, so Commander asks for
   `offline_access accounting.manualjournals accounting.settings.read`
   by default (manual journals, the chart of accounts, and a refresh token).
   Only an older app still on broad scopes would set `XERO_SCOPES` to
   `offline_access accounting.transactions accounting.settings.read`.
5. Check the app's Xero plan allows the number of organisations you will
   connect.

### First use

1. On **Data Exports**, press **Connect** on the provider and sign in.
2. Press **Map Accounts** and choose, for each Commander account, the account
   in your books (Xero lists only accounts that have a code, since a manual
   journal names its account by code). Accounts marked Needed are used by the
   day on offer and must be mapped before saving.
3. After Close Day, press **Post <date>'s Journal**.

## Tests

- `tests/unit/accountingDayMoney.test.js`: the extracted summary equals the
  previous listCloses output; the shared mapping equals the old page mapping.
- `tests/unit/accountingTokens.test.js`: encryption binding, tampered and
  expired state refused.
- `tests/unit/accountingProviders.test.js`: each provider's endpoints, auth,
  bodies, journal payloads and token refresh against a fetch double.
- `tests/unit/accountingRoutes.test.js`: every route on the real auth with the
  in-memory database (unmapped, empty day, not closed, double post, provider
  failure recorded and retryable, uncertain failure reuses the key, refresh,
  disconnect).
- `tests/e2e/accounting-connections.spec.ts`: the cards in the not configured
  and connected states, the Map Accounts dialog's keyboard behaviour, and that
  a post sends only provider, venue and date.
