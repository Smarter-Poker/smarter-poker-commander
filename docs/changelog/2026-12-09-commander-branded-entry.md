# December 9, 2026: Commander entry pages match the Smarter.Poker landing design

## Authorized scope and ownership

After confirming that the renewed domain was working again, the owner asked
for Club Commander's landing page to look like the current Smarter.Poker
landing page. The supplied screenshot shows the expired-link state of
`/auth/sso`. This change covers that entry screen, its loading/success states,
the connected password/SSO login page, and the public Commander marketing hero.

The owned linked worktree is `commander-entry`, on
`fix/commander-branded-entry-20261209`, based on
`88ccce86da25b5aa2fbccc9fbed1f14df98f73da`. That base contains the separately
merged domain-diagnostics repair, PR #282, verified READY on Vercel with a
matching production health response. The owner confirmed domain recovery;
Google accepted parent NS and apex A cache flushes, and Cloudflare accepted a
parent NS purge request during that recovery.

This is a non-engine client presentation change. Existing session authority,
ticket lifetime/consumption, staff permissions, billing, database schema,
vendor code, staff interiors, and publication route remain their current owners.

Root read all four portable policies with the maintained reader at
`2026-12-09T17:40:07.015Z`, plus AGENTS, AGENT-PLAYBOOK, CLAUDE, PUBLISHING, and
the login-bridge runbook. Policy version: 2.9. Manifest SHA-256:
`a659f31c5c1c2b0864889508079a635dd5fe2fc98decfbfc9d3f9c80dd45ec3b`.
No additional nested instructions were found for the affected local paths.

After context resumption, root freshly read the same four policies at
`2026-12-09T17:55:54.170Z`, then the same repository references and this
checkpoint. Version and manifest hash were unchanged. The shell writer also
read the complete policy set at `2026-12-09T17:47:14.725Z` with the same hash.

## Observed causes and design reference

The SSO page limits its entire content to 384 pixels and its logo to 192 pixels,
then centers that column in the viewport. It has no shared site header. This
causes the large empty area and disconnected appearance in the owner's image.

The password page is a separate full-screen raster interface. Its real controls
use percentage coordinates over baked labels, with `h-screen overflow-hidden`.
Small text, short hit targets, stretched artwork, and clipped content follow
from that geometry on mobile or short windows.

The reference is the actual production World Hub glass-bridge design at commit
`4d6117f2ab09a4bc60e2316c3053cc6e81b2116c`, observed on the live homepage and in
`styles/glass-bridge.css`, `pages/index.js`, and `BridgeAuthShell.js`.
Its chrome headline, navy/cyan palette, responsive glass-bridge artwork, and
electric-blue CTA are reused in a locally scoped Commander presentation shell.
The three image blobs are copied from that exact source revision, without
modifying World Hub or the approved Commander global header.

## Maintained implementation

- A shared entry shell owns the real heading, responsive art, content layout,
  status/form styling, focus treatment, and optional legal footer.
- SSO loading, error, and success use the same branded shell. Error recovery
  navigates to the existing Hub bridge for a fresh ticket, with the existing
  manual login alternative. It never forwards or retries the old ticket.
- The login page uses real, labelled form fields and visible buttons in normal
  document flow. Existing password, Google, session restore, SSO, remember-me,
  password reset, and staff PIN handlers are retained.
- The marketing hero uses the same shell while preserving existing pricing,
  registration, demo, walkthrough, lead-form, and legal behavior.
- `/auth/sso` receives the existing approved standalone site header. The
  shared header and staff interiors are not redesigned.
- Raw Commander art URLs use `NEXT_PUBLIC_COMMANDER_ASSET_PREFIX`, including
  the illustrated CTA, so the Hub rewrite does not request missing Hub assets.

## Acceptance and verification

Required proof includes the expired/used-link recovery destination, preserved
matching-session fast path, labelled keyboard/touch controls, phone and desktop
layout, short-screen scrolling, and correctly selected mobile art. The existing
authentication, global-header, route, billing, security, lazy-modal, and first-load
JavaScript gates remain applicable. The old single raster-image size assertion
is replaced with bounded responsive assets from the approved reference.

Local verification, exact candidate/tree, protected checks, merge, deployment,
and direct/proxied live observations are recorded as they complete. At this
checkpoint, private locked dependency installation has passed; integrated
source, tests, visual validation, and publication are in progress.

The browser regression was first run against the unchanged SSO presentation:
it reached the expired-link panel and failed because the fresh Hub recovery
link was absent. The retained baseline log is `baseline-test.log` in the
task's private `entry-regression-evidence` directory. The browser launched
successfully with a fresh context and `/tmp/chromium`; this was an actual
missing-control assertion, not an environment or network failure.

The two deterministic expired/used-ticket browser cases now pass. They run
inside the existing required build check against its actual local production
build, using the same installed Chrome used by API resilience. The existing
production bridge workflow also observes shared shell, asset, and app-wrapper
changes. No new schedule or release loop is introduced. Existing WebKit and
mobile Safari projects retain their installed browser selection.

Integrated visual checks covered the entry, SSO error, and marketing routes at
393-pixel, 1440-pixel, and 844-by-390 viewports. The first pass reproduced a
connected modal defect: a 613-pixel PIN card was vertically centered above a
390-pixel window, and the existing sticky header covered modal controls.
The shared login-modal owner now bounds the card to the viewport, retains a
44-pixel Close button in a non-scrolling header, scrolls its body, and renders
above the page header. All other modal source is unchanged. The focused phone
and short-window rerun passed 35 checks; no real credentials were submitted.

The separate global-header law exposed stale baseline assumptions: both the
base and candidate have 112 Commander pages, while the test pinned 109 and did
not recognize three intentionally headerless public displays added earlier.
The repaired census evaluates the app's actual public-screen policy and
checks every discovered staff route against actual JSX or its real fallback
header owner. A comment mentioning CommanderLayout no longer counts as a
rendered layout. Negative checks reject missing ownership and malformed route
sets. This existing law now runs in the required build check as well.

The first production-build attempt stopped before compilation because the
shared scratch volume was full. Only this task's regenerable Next cache was
removed. The owned source is retained; root is relocating its clean committed
worktree with Git to private temporary storage before retrying the build.

## Final local candidate and remaining provider evidence

All source was first committed with the normal pre-commit hook as `ac40d38`.
Cross-device `git worktree move` returned EXDEV without moving the tree. Root
created an identical clean linked checkout, transferred only its own locked
dependencies, removed the old clean worktree with Git, and attached the same
branch at `/tmp/commander-entry-bcb823237c59`. Dependency storage is private to
this task at `entry-private-runtime`; it is not tracked or shared with another
writer. No other checkout, cache, or running operation was changed.

The available machine then killed the production webpack worker for memory.
A bounded 1024 MiB heap proved insufficient for the server compiler; 1536 MiB
still received SIGKILL from the constrained machine. This is recorded as an
unavailable local full-build result, not a passing build. The normal required
hosted production build, first-load budget, structural probe, browser checks,
and security scan remain blocking. No build configuration, budget, assertion,
or release protection was relaxed to address the environment limit.

Local results on the integrated source:

- All 178 Vitest files and 2,032 unit tests passed.
- All 39 authentication integrity checks passed, including the live JWKS
  algorithm check on the final run; the earlier offline skip was resolved.
- All 12 security-floor/passive-scan contract checks passed. The CI source
  contract caught the initial multiline test-step spelling; the existing
  `run: npm test` step was retained and header coverage got its own step.
- Both global-header tests passed, checking all discovered staff routes and
  retaining the intentional public-screen exclusions.
- The normal pre-push hook passed policy/scenario/configuration checks and
  verified 936 modules. Its exact-candidate receipt is renewed after the final
  documentation/CI-only follow-up commit.
- Desktop, phone, and short-window visual evidence is retained in the private
  task evidence directories; both modal types now retain reachable controls.

Both recovery cases passed before the environment reached its capacity limit.
The two new short-screen modal cases also passed with zero retries under the
actual maintained Playwright configuration. A combined local rerun suffered
Chromium page-process crashes and an ENOSPC diagnostic while recording traces;
that run is not recorded as an all-green result. The same four assertions
remain blocking against the production build in hosted CI. Protected
publication and direct / proxied live verification are pending at this source
checkpoint; the release PR records their final provider outcomes.
