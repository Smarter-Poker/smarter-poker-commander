# Pages No Longer Fall Back To A Serif Font

74 Commander pages, including Open Cash Game, the Tournament Director screens (Dealer Rotation, Clock, Tables, Players, Chips, Results), the TV displays, the admin PIN screen and the waitlist status page, used the Tailwind class `font-['Inter']`. It compiles to `font-family: 'Inter'` with no fallback. The app never loads an Inter web font (only Rajdhani through next/font), so on any device without Inter installed, which includes iPads and Android tablets, those pages were drawn in the browser's default serif.

All 74 now use `font-sans`, the Tailwind stack the rest of the app already uses (Inter when installed, then the system UI font).

Guard: `tests/unit/noBareWebFont.law.test.js` fails on any quoted single-family `font-[...]` class in `pages` or `src`. It failed before this change and passes after.
