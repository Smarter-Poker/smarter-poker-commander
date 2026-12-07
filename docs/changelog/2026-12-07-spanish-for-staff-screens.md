# Spanish for staff screens (2026-12-07)

## What was missing

Players could use the kiosk, lobby, check-in and waitlist status in four
languages. Staff could not: about a hundred staff screens have their English
written straight into the page.

## What changed

- The staff menu has a language row: it shows `Español` on an English device
  and `English` on a Spanish one. A screen with no menu (a dealer tablet) can
  be set with `?lang=es` or `?lang=en`. The choice is stored on the device.
- `src/lib/commander/staffTranslate.js` translates the PAGE in place. When the
  device is in Spanish, every piece of visible text that has an entry in the
  Spanish dictionary is swapped, and swapped again whenever the page changes.
  It only changes the text of existing nodes and four attributes
  (placeholder, title, aria-label, alt). It never adds, removes or wraps a
  node, which is why it is safe alongside React. Switching back restores every
  original exactly.
- `src/lib/commander/i18n/staff-es.json`: about 11,000 phrases, pulled from
  every staff screen and every API message, translated to the same Title Case
  Spanish the player screens already use. It is a lazy chunk; an English
  device never downloads it.
- Text with no entry stays as it is: player names, numbers, money, brands. One
  word entries that are also common first names (Chip, Rich, Grant, Bill...)
  were deliberately left out so a player's name is never translated.
- Player screens and room TVs keep their own four-language switch and are not
  touched by this.

## Known limits

A sentence the code builds in one piece with a value inside it (for example a
name in the middle of a sentence) has no single dictionary entry and stays in
English. Counts at the start or end of a phrase ("Table 5", "3 Players
Waiting") are handled.

## Checks

`tests/unit/staffSpanish.law.test.js`, and
`scripts/check-staff-spanish.mjs` (real browser: translate, no page error,
restore exactly).
