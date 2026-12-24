# Satin keys: text size and weight come from the standard

Date: 2026-12-18, finished 2026-12-24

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
  (`h-9`, `min-h-[38px]`) now set it from 640px up. The first pass missed about
  140 of them, mostly in the TV hub's panels, the tablet fleet page and square
  close keys; those are done too. TV screens, table and dealer tablets and the
  clock consoles keep theirs, as do on and off switches.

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

## Finished 2026-12-24

**The check that failed.** Device shard 2 of 4 runs axe over every staff route
with the busy room. On the Tournament Director page it found 11px `#F2F7FF`
words on `#EF4444`, 3.49 to 1 where 4.5 is needed. The skin's rule deepens the
class `bg-[#EF4444]`, but this badge (and 56 more faces, mostly error notices
and tournament panels) writes the red as an inline style, which a class rule
cannot see. They now use `#DC2626` with white words, 4.83 to 1. The class rule
had the same trap one step on: `#F2F7FF` on `#DC2626` is 4.49, so it sets white
words as well. Light mode and the confirm key material know the deeper red.

**Baby blue on Incidents.** The Resolved and Follow-Up badges and the
Resolution panel were tinted `#5AA9FF` and `#22D3EE`. The palette law reads the
settings pickers only, so nothing looked at a page. They use the approved blue
`#2D53D3` at the same opacity.

**Merged with main.** Main had since rebuilt Dealer Rotation and the alternates
desk, made the display statuses badges, and set the 44px phone height for
regular keys and chips. Its versions are kept; this change still adds the 44px
for small keys, which main left at 32px.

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
- The same law test fails a staff or phone page key that sets a height under
  44px, by class or inline, with no wider screen named in front of it.
- `tests/unit/alertRedAndBabyBlue.law.test.js` fails on light words over an inline
  alert red that read under 4.5 to 1, on the skin's rule losing its deeper red
  or white words, and on either baby blue anywhere in `pages` or `src`.
