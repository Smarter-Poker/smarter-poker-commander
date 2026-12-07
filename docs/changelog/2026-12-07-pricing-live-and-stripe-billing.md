# Pricing is live, and rooms pay through Stripe (2026-12-07)

## Owner decision

Home Game $49 a month, Charity $199 a month, Club $299 a month. The first
month of any plan is $1.

## How it works

Commander holds no Stripe key; the World Hub holds the platform's Stripe
account (it already sells VIP memberships through it). Commander asks the hub
through `/api/internal/commander-billing` with a relay ticket signed over the
exact request (`src/lib/commander/billingRelay.js`), the same way email works.

- **Sign-up**: the room is created as before (no card on the sign-up page),
  then the last screen offers "Pay $1 And Start", which is Stripe Checkout.
  `create-subscription.js` no longer has any path that takes a card itself;
  the old path could mark a room 'active' with nothing paid if a caller
  sent `skipPayment: false` once pricing was on.
- **Settings, Plan & Billing** (a panel on the Settings page, owner only,
  behind the Settings PIN; `src/components/commander/settings/PlanBillingPanel.jsx`):
  shows the plan, status, next charge and last payment; starts a plan
  (Stripe Checkout) for a room without one; opens Stripe's billing page to
  change the card, see invoices or cancel (cancel takes effect at the end of
  the paid month). Stripe returns to `/commander/settings?billing=...`. It is
  a panel rather than its own screen because every screen needs its own
  painted header and the reuse cap is already reached.
- **Stripe's word**: Stripe sends events to the hub's store webhook. Events
  tagged `app=club_commander` are handed to `/api/internal/billing-event`
  (relay ticket) and written by `src/lib/commander/billingState.js`. If
  Commander does not confirm, the hub's webhook fails and Stripe retries.
- The first month is $1 for each room that has never had a paid plan.

## Existing rooms

Nothing is locked. The two live rooms keep working; Plan & Billing shows
"No Plan Yet" and offers the $1 first month.
