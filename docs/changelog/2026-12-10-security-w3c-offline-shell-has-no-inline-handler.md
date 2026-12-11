# 2026-12-10 W3-C: the offline shell has no inline handler

World Hub now ENFORCES `script-src-attr 'none'`, and Commander pages are also
served on smarter.poker through `/commander/*`. The service worker's offline
recovery shell (`public/sw.js`) carried `onclick="window.location.reload()"`
on its Retry button. A response the worker builds itself carries no policy
header, so it worked, but it is the last inline handler attribute in this repo:
the button is now wired by the shell's own script, and
`tests/unit/wave-b-pwa-audio-sync-speed.test.js` refuses an `on*="` attribute
in `sw.js`. (The staff badge print window's `onload=` was already removed by
#335.)

npm audit --omit=dev: 2 moderate (`satori` via `@vercel/og` 0.x; the fix is
`@vercel/og` 1.x, a major). Not changed.
