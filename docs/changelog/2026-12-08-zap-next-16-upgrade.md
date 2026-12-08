# 2026-12-08: Next.js 14.2.35 to 16.5.1 (ZAP scan remediation)

## Why

An OWASP ZAP scan of production on 2026-12-08 (retire.js rule) raised a HIGH
finding: the shipped Next.js runtime was 14.2.35. `npm audit` rates it
critical, with a vulnerable range of `<=16.3.0-preview.10`. 14.2.35 is the last
14.x release, so no patch exists inside 14. The root fix is the upgrade to the
current patched release line.

## What changed

| Package | Before | After |
| --- | --- | --- |
| `next` | 14.2.35 | 16.5.1 |
| `eslint-config-next` | 14.2.35 | 16.5.1 |
| `react`, `react-dom` | 18.3.1 | 18.3.1 (unchanged) |
| `vitest` | 2.1.9 | 2.1.9 (unchanged, see below) |

`npm audit fix` (non-major only) also moved the transitive packages the audit
named: axios, form-data, follow-redirects, ws, nanoid, js-yaml,
brace-expansion, minimatch, cross-spawn, browserslist,
baseline-browser-mapping, source-map-js, qs, fflate, postcss (8.5.23) and
glob (through eslint-config-next 16.5.1).

`npm audit --omit=dev`: 16 findings before (1 critical, 9 high, 6 moderate),
2 after (both moderate: `satori` through `@vercel/og`, fixed only by the
`@vercel/og` 1.x major).

### Decisions

- **React stays on 18.3.1.** The installed Next 16 upgrade guide says the Pages
  Router supports React 18 and 19, and this app is Pages Router only. Next 16
  prints a deprecation notice: React 18 support ends in Next 17. Moving to
  React 19 is a separate change (it reaches into `vendor/commander-shared`).
- **The build stays on webpack.** Next 16 builds with Turbopack by default.
  `package.json` (`build`, `dev`) and `vercel.json` (`buildCommand`) now pass
  `--webpack`, as the World Hub does. The first-load budget script and the
  login-bridge probe read the webpack build, `experimental.cpus` is a webpack
  option, and a bundler switch is its own change with its own proof.
- **`middleware.ts` keeps its name and its runtime.** Next 16 deprecates the
  `middleware` file name in favor of `proxy`, which runs on Node only. The
  admin PIN gate runs on the edge runtime today; renaming it would move a
  security gate to a different runtime inside a dependency upgrade. The build
  prints a deprecation notice. Law tests, scripts and a workflow path filter
  name `middleware.ts`.
- **vitest stays on 2.1.9.** The remaining dev-only advisories (tinypool,
  esbuild, vite, @vitest/mocker) are fixed only by vitest 5.1.2. vitest 5
  needs Node `^22.12.0 || ^24.0.0 || >=26.0.0` and CI runs Node 20; it also
  needs `vite` as an explicit peer. It did not start on this tree, so it was
  reverted. None of these packages ship in the production build.

### `next.config.js`

- `swcMinify` removed (SWC is the only minifier since Next 15; the key no
  longer exists).
- `experimental.serverComponentsExternalPackages` moved to the top-level
  `serverExternalPackages` (same three packages).
- `experimental.outputFileTracingExcludes` moved to the top-level
  `outputFileTracingExcludes` (same globs).
- `experimental.cpus: 2` kept (still experimental in 16).
- `assetPrefix`, `env`, `transpilePackages`, `output: 'standalone'`,
  `poweredByHeader: false`, rewrites, redirects and the headers/CSP block are
  untouched.

### Other files

- `package.json`: `engines.node` is now `>=20.9.0` (Next 16 minimum). New
  script `test:security-floor`, appended to `npm test`.
- `tsconfig.json`: rewritten by `next build` itself on Next 16 (`jsx` becomes
  `react-jsx`, a mandatory change it makes on every build). Committed so a
  build leaves the tree clean.
- `next-env.d.ts`: untracked and added to `.gitignore`. Next 16 writes it with
  different contents from `next dev` and from `next build`, so a tracked copy
  was modified by whichever ran last. The installed Next TypeScript docs say to
  ignore it and remove it from Git. Next recreates it on every run.
- `next.config.js` also sets `agentRules: false` and
  `experimental.agentUpgrade: false`. From Next 16, `next dev` appends two
  managed blocks to the root `AGENTS.md` and re-adds them on every run. Here
  `AGENTS.md` is the owner-policy entrypoint, so both writers are off. The
  floor test pins both switches and that `AGENTS.md` carries no such block.
- `tests/unit/wave-t-social-ops-compliance.law.test.js`: the test's own VAPID
  key helper used `ECDH#getPrivateKey()`, which drops leading zero bytes, so
  about 1 run in 256 produced a 31-byte key and the test failed at random in
  the required check (it did during this change; 77 short keys in 20000
  generated). The helper now left-pads to the fixed 32 bytes. No assertion
  changed and `src/lib/commander/webPushSender.js` is untouched.
- `scripts/ci/first-load-budget.json`: see the next section.
- `CLAUDE.md`: names Next.js 16.

## First-load budget

Next's own client runtime (`main-*.js`) grew from 38.9 kB to 44.3 kB gzip.
Three budgeted routes that already sat at 4 to 5 percent over their
2026-11-28 budgets before this change crossed the 5 percent line:

| Route | Next 14 build | Next 16 build | Delta |
| --- | --- | --- | --- |
| /commander/tables | 204.0 | 205.9 | +1.9 |
| /commander/waitlist/desk | 196.4 | 199.6 | +3.2 |
| /commander/cashier | 213.4 | 215.2 | +1.8 |
| /commander/dashboard | 204.7 | 207.0 | +2.3 |
| /commander/login | 166.6 | 169.9 | +3.3 |
| /commander/system-info | 207.3 | 209.3 | +2.0 |
| /commander/tablet/[tableNumber] | 194.5 | 197.7 | +3.2 |
| /commander/waitlist/status/[id] | 176.3 | 179.8 | +3.5 |

Both columns were measured by `scripts/check-first-load-budget.mjs` on the same
application source, one build per Next version. Each budget was raised by its
own delta and nothing more, so the headroom each route had (or had already
used) before the upgrade is exactly what it has now. The framework runtime is
not application code and cannot be trimmed from this repo. The crypto polyfill
check is unchanged and passes.

Cashier (215.2 of 215.8) and dashboard (207.0 of 207.4) are still at the edge
of their tolerance, as they were before. That is application growth since
2026-11-28 and is not addressed here.

## Regression protection

`tests/integrity/next-security-floor.test.mjs` (node:test, run by `npm test`,
which the required `build` check runs) fails when:

- `package-lock.json` resolves `next`, or any nested copy of it, below 16.5.1;
- the `next` range in `package.json` admits a version below 16.5.1, or the
  lockfile's record of that range no longer matches;
- `npm test` stops running this file;
- `package.json` `build` and `vercel.json` `buildCommand` choose different
  bundlers (CI would then prove a build production does not ship).

Run against the pre-upgrade tree it fails with
`package-lock.json resolves next@14.2.35, below the security floor 16.5.1`.

## Behavior to know about after this upgrade

- `next/image` defaults changed in Next 16: optimized images are cached for
  4 hours instead of 60 seconds, and only quality 75 is generated. Three pages
  use `next/image` (register, downloads, members), none sets `quality`.
- Node 20.9 or newer is required at build and run time.
- Security headers from `next.config.js` are byte-identical before and after
  on every path checked (see the verification record in the pull request).

## How this class of finding is handled

1. Confirm the finding against the lockfile (`npm audit --package-lock-only`),
   not against memory.
2. If the patched release is a major, read the upgrade guide that ships inside
   the installed package (`node_modules/next/dist/docs/`), not an older one.
3. Capture the response headers of a production build before the upgrade and
   diff them after it.
4. Run `npm ci`, the build, `npm test`, the budget check and the local
   login-bridge probe on the exact final tree.
5. Raise the floor in `tests/integrity/next-security-floor.test.mjs` in the
   same change.
