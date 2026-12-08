# 2026-12-08 Room ownership at registration, staff PIN guessing, and staff auth hardening

Branch `security/c1-room-ownership-and-staff-auth-2026-12-08`. Findings from the
private security review (lanes 2 and 3). Nothing here was applied to production
by this branch: it is source and tests only, no migration.

## 1. Registration could take over a room that already had an owner (F3.1, Critical)

**Cause.** `pages/api/create-subscription.js` looked an existing `poker_venues`
row up by exact name and street address and then, with the service role,
rewrote `claimed_by`, the subscription's `owner_id`, billing email and Stripe
ids, and inserted an owner staff row for whoever sent the request. The
new-account path needs no sign-in. The only refusal in front of it matched the
address narrowed by the caller's own city and state, so a wrong city skipped it.

**Fix.** `resolveVenueClaim` decides ownership on the same rows the lookup
returns, before any write (account creation included):

- no matching row: a new room;
- unclaimed row (no `claimed_by`, `is_claimed` not true, no subscription row,
  no staff rows): may be claimed, through one conditional update
  (`claimed_by IS NULL`), so two racing registrations cannot both win;
- claimed row: only the signed-in current owner (bearer token verified, id from
  the token) may re-run registration for it. The caller must match every owner
  marker the room carries; a room that is claimed with no identifiable owner is
  refused. Everyone else gets `409 VENUE_ALREADY_CLAIMED`;
- a failed ownership read, or more than one matching row, refuses.

An existing subscription's `owner_id` is never rewritten, and its Stripe ids are
no longer overwritten with null on a re-run. The city-scoped duplicate-address
refusal is unchanged (a test pins it); it is no longer the control.

**Callers traced.** `pages/commander/register.js` is the only caller (new
account, and existing account with a bearer token). Siblings checked and not
affected: `onboarding/request.js` (inserts a lead only), `check-access.js`,
`check-subscription.js`, `my-commander-accounts.js`, `billingState.js` (all read
ownership, none take it from the request).

**Left.** An unclaimed directory listing can still be claimed by a brand-new,
unverified account that types its exact name and address. That is the existing
product flow and was kept; a verified claim flow is a product decision. Past
takeovers, if any, can be looked for by comparing `poker_venues.claimed_at` and
`commander_subscriptions.owner_id` with each room's first owner staff row.

## 2. Staff PIN login could be guessed by an anonymous caller (F2.2, High)

**Cause.** `pages/api/staff/verify-pin.js` allowed 25 failures per 5 minutes per
venue with a 2 minute lock (about 5,000 guesses a day against four-digit PINs,
where any staff member's PIN is a hit), and both limiters failed open.

**Callers traced.** Quick-PIN login (`LoginAuthModals.jsx`), the table and
player tablets (`tablet/[tableNumber].js`, `player/[tableNumber].js`) and the
PIN unlock in the vendored `CommanderLayout.jsx` send no session at all. The
override prompts (cashier, close-day, comps, time-billing, table-tablets,
displays/tables, members, CageComplianceDrawer, vendored MemberDetailPanel) go
through `commanderFetch` and carry the signed staff session. So a session
cannot be required without breaking sign-in.

**Fix.** Each attempt is placed as one of:

- `staff`: valid signed `x-staff-session` for this venue;
- `device`: carries the HttpOnly `cmd_pin_dev_<venue>` cookie this route sets
  when a correct PIN is entered on that browser (signed with the staff-session
  secret, bound to the venue, 90 days, renewed on each success). It only selects
  a failure budget; it is never a credential;
- `unknown`: neither.

Unknown callers share one failure budget per venue across all addresses, in
three escalating tiers: more than 6 in 10 minutes locks 15 minutes; more than
15 in an hour locks 2 hours; more than 30 in a day locks 24 hours. A simulated
attacker guessing every 20 seconds for 48 hours tested 8,640 PINs before and at
most 70 after. Devices and staff sessions have their own budget (more than 8 in
10 minutes locks that device 10 minutes; more than 60 in a day locks it 12
hours), so a room's own typos never lock the room and an outsider cannot lock
its working terminals. A limiter that cannot answer, or a failure that cannot be
counted, returns 503 for everyone but a verified staff session. A wrong PIN, an
unknown venue and a malformed venue id get the identical answer. Each lock
writes one `PIN LOGIN LOCKED` line at error level.

**What a room's staff will notice.**

- Nothing on a terminal that has signed someone in by PIN since this shipped.
- On a browser that has never had a correct PIN (new device, cleared cookies,
  private window), wrong PINs draw on the venue's shared budget. If that budget
  is locked, by an attack or by many typos on such browsers, Quick-PIN there
  shows "Too Many Failed PIN Attempts. Try Again In N Minutes, Or Sign In With
  Your Email." Email sign-in and already-enrolled terminals keep working.
- The first day after release every terminal is "unknown" until its first
  correct PIN.
- A terminal with more than 8 wrong PINs in 10 minutes is locked for 10 minutes.

**Left.**

- PINs stay four digits. Seven PIN fields are capped at four characters and both tablets require exactly four
  (`staff.js` x3, `close-day.js` x2, `comps.js`, `CageComplianceDrawer.jsx`) and
  two tests pin the four-digit rule, so the set rule was not moved to six.
- The vendored PIN unlock sends no session header, so during a venue lock it is
  refused on a browser with no device cookie. Fix upstream in commander-shared
  by sending the stored staff session with that request.
- The other `fn_verify_staff_pin` callers (`time-clock.js`, `kiosk/buy-time.js`,
  `cashier/vault-markers.js`, `cashier/fills.js`) were not changed.
- A lock is logged, not paged.

## 3. Staff claim codes (F2.9)

`pages/api/staff/generate-claim.js`: the code was 6 hex characters (24 bits)
valid 7 days. It is now 8 characters from a 30-letter upper-case alphabet with
no look-alikes (about 39 bits; `staff_claim_tokens.token` is `varchar(8)` and
the redeem route upper-cases input), valid 24 hours. Only an owner may issue a
code for an owner row (a manager could issue one and redeem it). Issuing a code
still expires the earlier unused one.

**Left (World Hub, `pages/api/employee/claim.js`).** Redemption still has only
an in-memory limiter, no failed-attempt lock, and a non-atomic check then
update. It needs a durable per-account attempt lock that fails closed and a
single conditional update (`where claimed_by is null and expires_at > now()`).
A 128-bit link token needs the column widened first.

## 4. Permission grants (F3.9)

`PATCH /api/staff/[id]` wrote any `permissions` object from a manager-level
session onto any non-owner row, the caller's own included. New rule in
`src/lib/commander/staffPermissionRules.js`: an owner may set anything; nobody
else may raise their own permissions or change their own role, grant a
permission they do not hold, or grant `manage_billing`, `all` or an unknown key.
The staff page resends the whole object on every edit, so only real grants are
judged; resending unchanged values and switching a permission off still work.

**Left.** `POST /api/staff` (`pages/api/staff/index.js:327`) stores a
caller-supplied `permissions` object on a new row with no such check, so a
manager can create a staff member who has `manage_billing` and a PIN the
manager chose. `permissionChangeRefusal` can be called there with an empty
stored row.

## 5. SMS reply webhook (F3.7)

`pages/api/waitlist/sms-reply.js` skipped the Twilio signature check when
`TWILIO_AUTH_TOKEN` was unset. It now refuses with 500
`WEBHOOK_NOT_CONFIGURED`, like `webhooks/twilio/inbound.js`.

## 6. Service-role key (F3.11)

New `src/lib/commander/serviceRoleKey.js`: `requireServiceRoleKey(label)` logs
at error level and throws at call time when the key is missing. Used by
`auth.js`, `staffAudit.js`, `venueSettings.js` and the six routes above. Read at
call time, never at import, so the CI build and its secret-less `next start`
probe still load every route.

**Left.** About 330 files under `pages/api` still build their client with
"service key or anon key"; they are outside this branch's files.

## 7. Stripe webhook (F3.12)

`pages/api/webhooks/stripe/events.js` kept handled event ids in process memory.
It now claims each event with the `claim_stripe_webhook_event` /
`complete_stripe_webhook_event` functions the shared database already has (the
World Hub store webhook uses them), under the id `commander:<event id>` so the
two endpoints never skip each other's events. Answers: 200 duplicate when done,
409 while another worker holds the 60 second lease, 503 when the claim cannot
be read. No migration. The two functions were added to
`scripts/ci/commander-schema-manifest.json` from their definitions in the
2026-12-03 schema snapshot; they were not read from the live database.
`hardening-security-and-contracts.law.test.js` pinned the old helper by name and
now pins the database claim.

## 8. Staff session outliving the platform session (F2.8): not changed

It cannot be done inside `auth.js` alone. The signature covers five fields
(`canonicalSessionString`), so adding a session id means a versioned canonical
form, and the issuers (`check-subscription.js`, `staff-session/renew.js`,
`my-commander-accounts.js`) must supply it. Recommended design: for
account-derived sessions put the Supabase `session_id` claim in the signed
payload (new canonical version; old sessions stay valid until their 24 hour
TTL), and have `verifyStaffSession` confirm that session is still live through
one security-definer function on `auth.sessions`, cached for about a minute per
session id. When it is gone the answer is 401, which is exactly the case
CLAUDE.md 3.4 reserves for a real sign-in, and `commanderFetch` still re-mints
silently while the platform session lives. PIN sessions have no parent session
and keep their 12 hour TTL.

## Tests

`tests/unit/roomOwnershipAtRegistration.test.js`, `staffPinGuessing.test.js`,
`staffClaimCodes.test.js`, `staffPermissionGrants.test.js`,
`smsReplyFailsClosed.test.js`, `stripeWebhookIdempotency.test.js`,
`serviceRoleKeyRequired.test.js`, sharing `tests/unit/helpers/memoryDb.js` (an
in-memory database that applies filters, so a test can assert rows). Each
restricted case was run against the pre-fix file and failed there. These are
handler tests over a mock database; nothing was run against a real database,
a browser or production.
