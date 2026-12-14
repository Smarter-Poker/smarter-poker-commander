# Table Tablet: five themes and dealer controls

## Authorized scope

On December 14, 2026 the owner selected the original blue/silver Table Tablet
concept as the default for the current venue and new accounts. Under the club
name, show the actual tournament entry cost and event name, for example
`$400 Nightly Bounty`. Provide five total designs. A hold on any occupied
player card opens that player's existing actions in both tournament and cash
modes. Club cash tables show time remaining and validate club membership;
casino, charity and home-game venues do not require cash time or memberships.

Owned release branch: `feat/tablet-five-themes-release-20261214`.
Starting revision: `773386dc93dd403af50db43525c5657ad6b838f7`.
Owner: this task. Components: Commander client/API and additive chip-count
storage if required. No engine replacement or engine maintenance dependency.

## Acceptance

- Original cobalt design is the shared missing/unknown-setting default.
- Exactly five persisted designs: Cobalt Edge, Midnight Reserve, Arena Command,
  Emerald Club and Arctic Steel, used in the fullscreen fleet view and tablets.
- Event title uses buy-in plus entry fee; bounty is already part of buy-in.
- Player cards retain staff authorization and existing bust, move, chip-count,
  verification and service handlers; hold cancels on scroll and fires once.
- Cash membership/time policy follows the authoritative venue type. Excluded
  venues retain ordinary table operations and tournament/decision clocks.
- Cash chip counts are informational table records, with occupant/concurrency
  checks and no fabricated success.
- Local applicable checks, protected CI/merge, Vercel publication and live
  evidence are distinct requirements; none is claimed complete until observed.

## Reference receipt

Read root AGENTS.md, CLAUDE.md, AGENT-PLAYBOOK.md, PUBLISHING.md,
docs/design/COMMANDER-SATIN-STANDARD.md and all four portable policies.
Policy reader emitted at 2026-12-14T19:15:07.933Z, version 2.9,
manifest SHA-256 a659f31c5c1c2b0864889508079a635dd5fe2fc98decfbfc9d3f9c80dd45ec3b.
This workspace is the cloud executor, so Mac-only storage paths do not apply.

## Current evidence

- Fresh isolated clone and branch; GitHub connector has repository push access.
- Vercel project `smarter-poker-commander` verified with its existing production
  domain `commander.smarter.poker` and READY production deployment.
- Locked dependencies installed locally with `npm ci`.
- Implementation and focused checks in progress. No publication claim yet.

## Findings and repair

The supplied fullscreen screen is owned by table-tablets.js and
TabletFleetPanels.jsx. The separate dealer route previously attached hold only
to tournament portraits; the full card needs one shared pointer gesture.
Several cash reads and scan paths applied time/membership requirements without
consistent venue classification. A shared venue policy repairs those owners.
Theme selection uses the existing atomic tablet_ops JSON setting, so it needs
no theme schema migration and preserves separate saved backgrounds.

## Owner additions during implementation

- Remove Brush and Dealer Break from cash and tournament tablet controls.
- Restyle the decision countdown, flash during its final ten seconds, and add
  sound and haptic feedback with device preferences.
- Expose tournament Shot Clock configuration at creation. Only opted-in
  tournaments show dealer shot-clock controls; keep expiry visible until an
  explicit dealer action. Preserve ordinary tournament level clocks.

Resumption receipt: full required repository, publishing, design and four
portable policies reread after context compaction. Reader emitted at
2026-12-14T19:27:04.389Z with unchanged policy 2.9 hashes and the starting
revision above. Production schema inspected read-only at
2026-12-14T19:28:53Z: both cash tables have RLS enabled and neither has chip
count columns. Current database time was 13:28 America/Chicago, outside DDL
freeze. Exact migration installation remains pending qualification.

Resumption receipt: root read the full portable policies and the applicable
repository, publishing, design and checkpoint sources at
2026-12-14T20:12:44.776Z. Policy 2.9 and the manifest hash above are unchanged.
The production build passed after increasing this task's local Node heap to
6 GB; the initial attempt exhausted the default local heap. The first-load
check found the public tablet 2.90 kB over budget; reducing eager code is in
progress. Browser acceptance runs against the production build on port 3199.
The first Supabase installation request expired at its tool confirmation;
this is not installation evidence. The qualified migrations remain pending.

## Qualification and installation progress

- The exact chip-count and move-preservation migrations passed the isolated
  PostgreSQL 17.5 proof, including repeat installation, existing floor-operation
  invariants, stale counts and occupant identity. Production prerequisites
  matched the four reviewed function definitions before installation.
- Supabase installed `commander_cash_chip_counts` as `20261214202026` and
  `commander_cash_chip_moves` as `20261214202254`. Durable history stores the
  exact qualified SQL SHA-256 values, respectively
  `6fea4fd4f6caa16199fd4e81e7f49e9835e49052a019e0cc12a247a9df7a4e9d` and
  `44102e3a60cbcab1565e5be408e042a80f69d6a66811583f7cb4a8608ebda42c`.
  Readback at 20:24:34 UTC confirmed columns, enabled identity triggers, all
  seven function bodies, service-only business RPC grants, preserved RLS,
  and no missing occupancy identifiers. Production's default service grant
  on the two trigger functions is being explicitly narrowed in the next
  qualified migration; no client role can execute them.
- A controlled request interleaving reproduced a lost count in the legacy
  untimed move helper: a concurrent save committed 200, but the move copied
  an earlier count of 100. Existing floor move RPCs do not cover same-table
  and physical-only seats. A narrow atomic untimed-move RPC is therefore an
  in-scope dependency, preserving the existing API and move semantics.
- Actual Chromium browser acceptance passed nine cases, including cash
  full-card hold and the shot-clock 30/11/10/paused/expired/next-player flow.
  The tournament geometry assertion sampled its entrance animation; it now
  waits for the real transform to settle before asserting exact bounds.
  Final execution includes a separate Call Clock final-ten-seconds case.
- Sound/haptic preferences now retain the user's current choice when browser
  storage is unavailable; the reproduced preference and ancestor-scroll
  gesture regressions passed the focused 68-test suite.
- Both direct and World Hub-proxied production health were healthy at
  20:25:30 UTC on the prior `773386dc` release. Browser extension access is
  unavailable in this execution context; live signed-in census evidence
  must come from the existing authorized probe workflow.

The final candidate will be committed in the owned linked worktree
`tablet-release`, branch `feat/tablet-five-themes-release-20261214`, with the
normal hooks and the verified configured GitHub identity. The implementation
checkout and its task-owned dependencies are preserved until handoff.
Final local checks, protected CI, merge, deployment and live proof remain
pending; this checkpoint is not a publication claim.

## Final candidate preflight

All three helpers handed back their work and stopped writes before the root
copied the candidate into the owned linked release worktree. All copied source
hashes matched. Task-owned dependencies and the prior build were moved, not
symlinked or shared. Full policies were reread at 20:38:38.793 UTC with the
unchanged 2.9 manifest above; repository, publishing and design sources remain
unchanged from the complete resumption read.

The third qualified migration `commander_atomic_untimed_tablet_move` installed
as `20261214203150`; its durable statement SHA-256 is
`95e149567a02e95b10546dcfb0a6104ec84463dc7b3337b2106cbcf1113beeb5`.
Readback at 20:33:48 UTC matched its normalized body
`d5d2a71ad39fe34cc62edb08702a5e31ba7d87301716a48f1a12aa65dcf71937`,
arguments, search path and service-only execution grants. The original
seven-function, five-column and two-trigger checks all now pass. Production
catalog preflight at 20:37:33 UTC matched all 71 RPC contracts used by the
existing Vercel production gate. API visibility remains a provider build check.

Focused backend checks passed 279/279; the final frontend action-payload checks
passed 63/63. Full final-candidate tests and build are next. The native
two-connection move/count race test is wired into the existing floor CI;
local SQL qualification used PGlite PostgreSQL 17.5 and does not claim that
independent-connection test ran locally.

Resumption receipt: root freshly read all four portable policies, AGENTS.md,
CLAUDE.md, AGENT-PLAYBOOK.md, PUBLISHING.md, the Satin standard and this
checkpoint after compaction at 2026-12-14T20:46:30.157Z. Policy 2.9 hashes
remain unchanged. Origin/main remains 773386dc93dd403af50db43525c5657ad6b838f7.
The first final full suite passed 7,291 assertions and timed out on five
assertions in four files. Root and helpers are diagnosing the actual awaited
work and resource contention before rerunning unchanged assertions.

The bounded-worker rerun passed 7,293 tests; three API cases still timed out.
Inspection proved these successful writes awaited the shared audit writer,
whose direct Supabase client bypassed the tests' local-client mocks. Three
test files now replace only that external audit boundary and assert exact
audit intent; real staff activity writes and production audit behavior are
unchanged. The focused 73-test suite passed in 2.24 seconds. No assertion,
timeout, required check or security boundary was weakened. Desk feedback
passed unchanged with bounded concurrency.

The final production rebuild was terminated by SIGKILL during server
compilation. The host had 2.48 GB memory available of 10.2 GB and no swap;
this is not a compiler-error result. A task-owned transient webpack cache
under /tmp is linked from the ignored build cache because the shared
workspace volume has less than 1 GB free. No other task's files were changed.
The complete suite with corrected audit boundaries is running before a
resource-bounded build retry. Global-header checks passed 3/3 and vendor
drift checks A-D passed.

The next run passed all 7,296 unit tests in 620 files (195.57 seconds).
Automatic approval review then rejected collection of that running command
because older helpers could contact production Supabase. Root did not retry
the rejected poll. A safer local launcher is verified: an unshared user and
network namespace with no external routes, a localhost
Supabase URL and dummy keys. Final npm test will use that isolation. The
existing optional live-JWKS drift check is unavailable in isolated local
runs; actual provider authentication/probe evidence remains required.

Final requested-behavior check found the cash badge warning CSS had no
consumer. The final ten-second marker is being connected to the already
adjusted club cash countdown on fleet, dealer and public tablets, with
paused, meal-break, expired and no-clock exclusions. This is the last
identified request gap before final-candidate revalidation.

Cash countdown warning is now connected in all three tablet views and the
dealer seat/list/action readouts. It uses already adjusted seconds, requires
an explicit paid-time flag and flashes only from 10 through 1 while active.
Focused checks passed 53/53, including real public-page regressions that
failed before the fix. Final browser acceptance also asserts the cash badge
animation. No additional production-code changes are pending.

The fully isolated unit run exposed three environment-only failures because
the first launcher supplied build-only JWT/URL flags, enabling side effects
that the original unit environment intentionally leaves disabled. Those
launcher flags were removed, with no test or production-source edits; the
affected 28 tests now pass inside the same network isolation. The network
namespace has only loopback and no external route.

The isolated production-build attempt could not download its configured
Google font and the host also terminated its server worker. The new build
uses localhost database endpoints and dummy keys while allowing its normal
public font downloads. Node heap is bounded at 2.5 GB and SWC native threads
at two; no compiler input, assertion or build stage is omitted.

## Candidate handoff to protected checks

Final local compilation is resource-blocked: three final attempts were
terminated by SIGKILL in the server compiler, including the bounded
2.5 GB heap / two native-thread attempt (42.85 seconds, peak child RSS
1,795,844 kB). The host reports OOM kills and no swap; source compiler errors
were not reported. The earlier successful bundle predates the last changes
and will not be represented as the final artifact. All available local
checks continue. The existing required CI build will produce the exact
candidate artifact for the remaining browser/first-load proof; no alternate
publisher, disabled check, raised budget or production change is used.

The final isolated npm test uses the original unit-test environment plus
dummy database key and two workers, in a kernel network namespace with only
loopback and no external route. The last launcher-only environment failures
passed in the 28-test isolated diagnostic after removing build-specific
configuration. All helpers have stopped source writes. Origin/main was
rechecked and remains the original 773386dc revision.

## Local candidate evidence

Application/test candidate ca37824fe7c7e6dbfb45ee937a331dbc116bf604, tree
e4ca86d1ef6de1e3f6a9a70b0856c28e19b8aad2, passed the complete isolated
`npm test` command (exit 0, 295.48 seconds): 620 files / 7,305 unit tests,
38 authentication/integrity tests, and 12 security-floor tests. One existing
optional live-JWKS drift observation was skipped because the network
namespace cannot reach external hosts; provider/live authentication proof
remains pending. This evidence update changes only this checkpoint.

Normal pre-commit passed. The normal pre-push hook passed policy/scenario,
table-access, deploy configuration and module/route checks, including 1,696
modules and the current-main merge comparison. Schema freshness passed
133 tables / 100 RPCs; global-header ownership passed 3/3 and vendor drift
passed A-D. The exact hook receipt is in the owned worktree Git metadata.
Final production build, first-load budget, eleven tablet browser scenarios,
required protected CI, merge, deployment and live census remain pending.

## Protected build and browser correction

PR #657 at head `b5d4ee1588c5d4ece7338c1141180dc567741db7` passed the
`verify` and native PostgreSQL jobs in CI run `49395720957`. The production
build compiled successfully and all unchanged first-load budgets passed;
the public tablet measured 141.98 kB against a 142.91 kB limit. The real
two-connection move/count race passed, including stale-seat refusal and
duplicate receipt replay. Exact build artifact `16810654190` was restored
with SHA-256 `a668eb8b0c0a9d2e3349da20a1f2971da51bcc712edd061365c5b3afa7c4e1e0`.

Root reread the full four portable policies and required repository,
publishing, Satin, login-bridge and checkpoint references at
2026-12-14T21:33:00.247Z. Policy 2.9 and the manifest above are unchanged.
Production readback at 21:34:33 UTC confirmed the installed columns,
functions, identity triggers, migration uniqueness and preserved RLS.

The first protected browser run identified five older fixture/selector
mismatches and one new Call Clock label defect. Club cash fixtures lacked
the API's explicit time/membership policy flags, and three background tests
still selected the former Table Backgrounds label and default background.
The tests now use the actual club contract and Table Designs control, assert
all five designs and the approved Cobalt default, and retain scoped saving,
wrong-club refusal, lost-reply recovery and manager-unlock checks.

The exact production artifact independently passed 10 of the 11 focused
tablet cases in a loopback-only namespace. The Call Clock's implicit label
included the option text, so its exact Player label could not be selected.
A real-component regression reproduced that label text. Stable React IDs
now associate separate visible Player and Duration labels with their
selects. The exact E2E selectors remain intact. Focused component, countdown
and language checks passed 30/30 after the correction. Root inspected the
actual tournament, cash and final-ten-second Shot Clock screenshots and
confirmed readable geometry with unclipped controls.

The new candidate still requires the full applicable local checks, its own
protected build/browser results, merge, Vercel production and live census.
The previous artifact is retained as diagnostic evidence, not as proof of
the corrected candidate.

All five corrected older tablet browser cases passed against the unchanged
production artifact (21.1 seconds), including cash QR seating, membership
alerts, design/background persistence, lost-save recovery and manager
unlock. Their assertions now also cover all five visible designs. The first
CI run's fourth device shard reached its 15-minute limit while the Ubuntu
mirror was still downloading browser dependencies; no device assertion ran
there. The other three device shards and four remaining browser shards
passed. This is a provider download failure, not a passing device result;
the unchanged required device job must execute on the next candidate.

The corrected application/unit candidate `ab9c7590e38f0a09e9e9a6e69d04bfb34a1a1989`
passed the complete isolated `npm test` again: 620 files / 7,306 unit tests,
38 authentication/integrity tests and 12 security-floor tests; exit 0 in
233.33 seconds. The same optional live-JWKS observation remains unavailable
offline. Origin/main is still the original 773386dc revision. Normal
pre-commit passed and the four-file correction is committed.

A visible scanner status badge overlapped the Save Theme area in the picker
screenshot. A targeted extension of the existing design test verified the
badge is intentionally pointer-events:none and an ordinary enabled Save
Theme click succeeds. The exact theme PUT preserves the saved background;
fresh fleet, public and dealer views all retain the chosen Arctic Steel
theme and Emerald background. This is test coverage of the existing save
flow; no additional application or database change was needed.
