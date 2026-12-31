# Home Game is $1 a month for three months, then $29 (2026-12-30)

## Owner decision

Home Game: $1 a month on a card for the first three months, then $29 a month.
Listing a home game is this plan; there is no separate free listing. Charity
($199) and Club ($299) keep their $1 first month.

## How it works

- `tierConfig.js` (commander-shared#249) carries `price` and `introMonths` for
  each plan. Every screen and `create-subscription.js` read them; no price is
  typed on a page any more.
- The World Hub makes the charge: its coupon takes $28 off each of the first
  three invoices (`src/lib/commanderPlans.mjs`, `commanderBilling.mjs` there).
- A room that already pays keeps the price it signed up at.
- The sign-up page said "No Credit Card Required" beside a paid plan. It now
  says the card is paid through Stripe.

Law: `tests/unit/billing.law.test.js`.
