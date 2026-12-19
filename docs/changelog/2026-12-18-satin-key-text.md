# Satin keys: text size and weight come from the standard

Date: 2026-12-18

## What was seen
Keys side by side had different words. On one error card "Retry" was 14px bold
and "Dashboard" beside it 16px regular. About 1,300 keys have no text class,
and all of them wore whatever the page around them wore.

## Why
The same cause as the padding (`2026-12-18-satin-button-padding.md`).
`commander-satin-primitives.css` wrote each size's words inside `:where()`,
which has no specificity. Tailwind's reset says `button { font-size: 100%;
font-weight: inherit; line-height: inherit; color: inherit }`, which has the
specificity of one element, so the reset always won.

It stayed unseen because the checks opened every page with an empty room. Rows
and their keys were never drawn, and no check read a key's words.

## The fix
- Each size and variant now only names its words (`--cmd-satin-size`,
  `-weight`, `-leading`, `-ink`). One pair of rules applies them at the reset's
  own weight, later in the bundle. Any one class, module or inline style wins.
- Small 13px, regular 14px, large 16px, chips 13px; weight 600, line height 1.2.
  A card key inherits size and line height, because its content owns them.
- On a phone (under 640px) every key and chip is at least 44px tall. Small keys
  were 32px and regular keys 40px. Keys that set a lower height of their own
  (`h-9`, `min-h-[38px]`) now set it from 640px up. Tablet trays, TV and clock
  screens keep theirs.

## What the populated pages showed, and what was fixed
- Membership Plans always said "No Promo Codes Yet". The page read a list with a
  helper that returns an empty object for a list. It lists the codes now.
- Chip Counts on a phone: "Bag Tags QR" was cut off in its key and a player's
  name was squeezed to one letter. The keys wrap, and the count sits below the name.
- Membership Plans on a phone: four-line keys. They wrap onto a second row.
- Poker Room: table tiles ran table, seats and stakes together in one line under
  the game badge. They stack again.
- TV Displays: long pick lists and unbreakable key rows pushed the page 99px
  sideways on a phone and 164px on a tablet.
- Floor Calls on a phone: "Requested" touched both edges of its step.
- TD Reports on a phone: "Corrections" was wider than its tab.
- Plain buttons with a satin face and no padding, now padded or satin keys: the
  guides' previous and next keys, Refresh on Pilots and Poker Room, Sample CSV
  Template, and the table heading on Tables.

- Accessibility, on rows no check had drawn before: white words on the alert red
  (a deeper red now), cobalt names of called players and staff roles on dark
  rows, overdue badges on Dealer Rotation, lists that scroll but could not be
  reached by keyboard, unnamed price fields on Time Billing, and names on
  status dots and skill stars that a screen reader ignored.

## Guards
- `tests/unit/satinButtonPadding.law.test.js`: the four text rules tie the reset
  and lose to one class, no size writes its words where the reset wins, the
  sizes match the standard, and phone keys are 44px. Seven of its checks fail on
  the old sheet.
- `tests/e2e/staff-accessibility.spec.ts` opens every staff route with a busy room
  (`tests/e2e/populatedRoom.ts`) at 390 and 1440px. `unstandardKeyWords` fails a
  key whose size, weight, line height or colour is neither the standard's nor
  asked for by a rule or style of its caller.
- `tests/unit/membershipPromoCodesList.test.js` fails on the old list reader.
