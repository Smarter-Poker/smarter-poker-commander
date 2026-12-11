# 2026-12-10: Commander's script-src allows no inline script and no eval

OWASP ZAP (2026-12-08 scan) reported a medium on every Commander page: the
enforced Content-Security-Policy said
`script-src 'self' 'unsafe-inline' 'unsafe-eval' ...`, so it stopped nothing an
injected `<script>` or `onerror=` attribute could do.

## What changed

- `next.config.js`: in production `script-src` is
  `'self' 'wasm-unsafe-eval' https://commander.smarter.poker https://smarter.poker https://js.stripe.com`.
  `'unsafe-inline'` and `'unsafe-eval'` are kept only under `next dev`
  (React Refresh and the Turbopack dev bootstrap). Two directives were added:
  `script-src-attr 'none'` (no inline event-handler attributes) and
  `object-src 'none'`.
- `pages/commander/staff.js`: the staff QR badge print window carried the one
  inline handler in the app (`<img onload="window.print()">`). The print window
  inherits the page's policy, so the handler is now attached from the opener.

## Why it is safe to enforce (measured from the source)

- The production build is `next build --webpack`. The webpack Pages Router
  document emits only `<script src>` tags and the JSON `__NEXT_DATA__` block
  (`type="application/json"`, never executed). The only inline executable
  script Next renders in Pages Router is Turbopack's chunk bootstrap
  (`node_modules/next/dist/pages/_document.js`, `getTurbopackChunkGroupBootstrap`).
- Next's own guide (`node_modules/next/dist/docs/app/guides/content-security-policy.md`):
  "Neither React nor Next.js use eval in production by default."
- No Commander source calls `eval` or `new Function`; the only inline
  `<script>` rendered is JSON-LD (not executed). The one `new Function` in a
  dependency (tesseract's worker) is webpack's `globalThis` fallback inside a
  try/catch, reached only when `globalThis` is missing.

The required `build` check starts the production build (`next start`, which
serves these headers) and drives the dashboard, waitlist, tournament,
every-staff-page and login-bridge Playwright specs against it; a page whose
scripts the policy blocked would not hydrate and those specs would fail.

Pinned by `tests/unit/scriptSrcHasNoInlineOrEval.law.test.js` (fails on the
previous config and staff page).
