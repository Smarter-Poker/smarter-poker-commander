# Finish Commander Rendered Depth

## Scope And Ownership

Resume the owner-provided Club Commander UI handoff after merged PR #347. Finish the remaining Members-reference depth on the dashboard, controls, page headers, menus and dialogs; preserve existing navigation, authorization, venue data and approved artwork. Deliver through the existing protected GitHub PR and Vercel Git integration, then verify the actual production release and affected direct/proxied behavior.

Owner: the current ChatGPT continuation. Base: `77cab4bd50edc1d74b03060f3b7c82140aa6d324`, which includes #347 and the later promotions, security and title-case changes. The old local branch `design/commander-rendered-control-depth` is absent remotely, and the prior Mac worktree is unavailable here. This continuation reconstructs only the demonstrated unfinished changes against current main. No engine, database, financial or unrelated feature changes are assigned. The shared menu's legacy upgrade popup was identified during the requested popup audit; its authoritative upstream repair and consumer installation are a necessary dependency of this UI work.

## Recovered Findings

- Dashboard metrics still form a flat strip; room controls explicitly remove their shared shadows.
- Shared page headers crop the scene with `object-fit: cover` and paint both a host outline and a separate bezel.
- The production staff census stops on a stale membership-plan placeholder instead of exercising the current accessible field.
- Selected floor-map controls, two nested seat-action panels and the shared waitlist action factory replaced raised shadows with glow-only inline shadows.
- Color swatches painted the larger touch target instead of just the circular color face.
- The shared menu's upgrade popup had a separate legacy inline design and lacked dialog semantics. Its upstream repair preserves the existing subscription destination and close actions while adding normal keyboard/dialog behavior.

## Acceptance

- Full header scene at phone and desktop widths, readable title and exactly one raised rim.
- Directional upper highlights and lower shadows on visible dashboard controls, including expanded mobile actions.
- Shared materials reach affected menu, dialog and selected-control states without painting transparent backdrops or color-swatch hit areas.
- Focused regression proof, full applicable local test/build checks, exact-head required CI, protected squash merge, production READY, expected health identity, and live staff/page proof.

## Policy And Access Evidence

Read the portable owner policy, operating law, hardening standard and reference index, plus AGENTS.md, CLAUDE.md, AGENT-PLAYBOOK.md, PUBLISHING.md and the uploaded handoff on 2026-12-11. Policy reader receipt: version 2.9, freshly reread after resumption at 2026-12-11T17:51:49.283Z, manifest SHA-256 `a659f31c5c1c2b0864889508079a635dd5fe2fc98decfbfc9d3f9c80dd45ec3b`. This is a Linux task workspace, not the owner's Mac. GitHub connector grants repository push access. Required ruleset is 21185144 with pull request, squash and `build`; it has no bypass actors.

Baseline production is READY at deployment `dpl_AdoDirpJov98Q8gPMmZtTFRWXJDr`, direct and proxied health version `77cab4bd`. Baseline main CI 48820564048 passed. Production probe 48834365748 passes login, player pages and business date but fails the staff census at the stale membership-plan selector.

## Implemented And Preliminary Verification

- Headers retain full original artwork with `contain`, one decorative bezel, a lower cast shadow and no edge masks. The original scene assets remain intact.
- Metrics now have separated raised faces, and the dashboard refresh, disclosure, search-clear and room controls use the shared material tokens.
- Inline control/panel shadow overrides now include their authoritative key/panel tokens while preserving semantic colors and glows. Swatches keep the 44px transparent hit area and put relief on the circle.
- The staff census uses the accessible Plan Name field. It measures every visible header and opens the corresponding navigation/help surfaces at 390px and 1440px. PIN/admin gates remain explicitly classified as gates; unlocked examples are separately rendered with the isolated local API fixture.
- New dashboard regression failed on the original metric strip at both widths (0px separation), then passed after the source repair. Focused Cobalt cases: 7 passed; waitlist swatch/Add Game cases: 3 passed; final header-only checks after blend polish: 4 passed. Full unit suite: 291 files and 3,389 cases passed. Local auth/security-floor checks: 50 passed, with one pre-existing live JWKS observation skipped because its public endpoint timed out. Hosted required checks still need to run on the final candidate.
- Shared popup source landed through protected commander-shared PR #128 at `8b69edcc1c7bb3bd498ac0411ca8f51b1c5c7325`, with 194 upstream tests and required Package Integrity passing. The two new component files are synced byte-for-byte; only the reviewed Layout delta is applied to the consumer, retaining its existing historical overrides and unchanged divergence allowance. The consumer's real browser check then exposed React 18's initial-focus timing; the authoritative shared-source follow-up landed through protected PR #129 at `4802432408b7a86ebd5245488f8b3a0b91006359`. It explicitly focuses the dismiss button after `showModal()`, and passed all 194 upstream tests plus required PR and protected-main Package Integrity checks. That exact component is now installed with its recorded provenance for the final consumer browser check.

## Final Local Qualification

- Protected shared PR #130 (`97ba413631b834a4a51021d0bf409d6e3987c4ed`) moves the upgrade dialog and its CSS behind a dynamic import. The first compiled Tables bundle exceeded the existing 5% first-load cap by about 0.1 kB; the cap is unchanged. Loading is cancellable and a failed chunk uses the existing workspace error boundary and Retry. The upstream suite now has 195 passing cases, with required PR and main checks green. Consumer tests cover delayed cancellation and failed-chunk recovery in the actual browser.
- Final local unit/static validation before the lazy-loading delta: 291 Vitest files / 3,389 cases passed; auth contracts 38 passed and one live JWKS observation skipped on timeout; security floor 12 passed; global header 3 passed; policy scenarios 18 passed. Vendor drift and the upstream ratchet pass with only the seven existing allowed divergences. Affected qualification is repeated after the dynamic import changes.
- The compiled staff census passed at 390px and 1440px with 400 screenshots: 53 unlocked headers, 16 staff PIN gate states and three admin PIN gate states, covering 72 of 85 registered routes. Thirteen record-dependent routes are absent from the synthetic fixture and remain for the authenticated production census. No production records were modified. All visible header, navigation and help assertions passed. Build ID `FUeVwV_bDHecQgZ9q4iuW`; relevant header/spec hashes were unchanged through the pass. The subsequent dynamic import delta is qualified separately.

- The final source unit/static run after the lazy import passed 291 files / 3,392 Vitest cases, all 39 auth integrity cases (including live JWKS), all 12 security-floor cases, three global-header cases and all 13 module-law cases. No final skips remain. The menu JSX guard now resolves actual TypeScript symbols rather than searching declaration text; new negative cases retain protection against undeclared and out-of-scope components, comments and string decoys.
- The broad compiled-browser run passed 172/173 cases and exposed a real 1px overflow in wrapped metric text at 320px with text enlarged to 200%. Increasing the shared metric line height from 1.2 to 1.25 gives the Inter glyphs sufficient room while retaining equal label/value sizing and exact centering. The Admin Leads action row now wraps within the narrow viewport as well. Existing fit assertions are unchanged and now report individual dimensions; page and action containment are additionally checked.
- The first rebuild after lazy loading passed all eight existing first-load budgets. Tables dropped from 208.2 kB to 207.9 kB against the unchanged 208.1 kB limit. The final rebuild including the metric/toolbar correction passed the same eight budgets. All 26 affected compiled-browser cases passed with zero retries: delayed-load cancellation, failed-chunk recovery, keyboard/focus/subscription actions, raised controls, swatches, complete header scenes, and all six metric cases including 320px/200% text and whole-page/action containment. The 136 directly affected source/skin unit checks also passed after that final correction.

- The final compiled candidate (`86Mzdwk2zVLMoLCPJ22x0`) passed API resilience across all 86 routes in both phone-width and empty-object modes: 172 page loads, zero failures. Existing overflow baselines/tolerances were unchanged. The source/build hashes were unchanged through verification.

## Integration With Current Main

Before submission, protected main advanced to `d6e22e82b0e75240072df33a570d6fad971f8867` through #352 and #348. The continuation integrated those changes with a normal merge, preserving both histories and all concurrent features. The pre-rebase guard correctly refused to rewrite an unpushed commit; no hook was bypassed. The only overlapping file, the Cobalt browser suite, merged cleanly.

The integrated source at `e87300b200c48db422d3ff6d44af7128aad9dfee` passed 294 Vitest files / 3,405 cases, all 39 auth cases, all 12 security-floor cases and all 13 module-law cases, with no skips. Both vendor guards passed. The integrated production build (`YvoqONUOhp57qz0lYPPdZ`) passed all eight unchanged first-load budgets. All 27 affected browser cases passed, and the five newly inherited UI routes passed both resilience modes (10 loads, zero failures), retaining the earlier complete unchanged-route evidence. These inherited feature/schema changes are not attributed to the UI continuation.

All scoped local implementation and qualification are complete. Required exact-head hosted CI, protected consumer merge, the existing Vercel Git publication, and signed-in production verification remain delivery steps. Their observed run/deployment/health identities are recorded in the release pull request before the owner receives a completion claim.
