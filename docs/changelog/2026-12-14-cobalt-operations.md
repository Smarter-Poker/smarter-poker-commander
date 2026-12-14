# Cobalt Commander Operations Upgrade

## Assignment And Ownership

Owner approved Cobalt Command for Cashier and all destinations in Staff & Operations (9), Promotions & Displays (12), and Reports & System (20). Root owns integration and delivery. Checkout: `/workspace/scratch/ab01b721c12d/commander-cobalt`; branch: `feat/commander-cobalt-operations-20261214`; starting main: `773386dc93dd403af50db43525c5657ad6b838f7`.

Cashier priority: Scan Player Card, Add Time, Tournament Registration, Update Membership, Cash Game Buy In, Cash Out Chips, Tournament Cash Out. Retain all existing secondary operations under More Cashier Tools. Charity, casino, and home-game venues omit membership/seat-time controls; canonical venue type owns the distinction. Preserve the single masthead, existing authorization, financial writers, device pairing/privacy, exports, filters, working forms, and print output.

Scope excludes unrelated tablet/dealer changes, new financial rules, database migrations, production transactions, engine releases, and vendor package changes. Separate agents own Cashier, Reports, and Promotions & Displays. Root owns local shared components, the other eight Staff & Operations pages, integration, and release. No competing checkout is edited.

## Current Reference Reading

Root read root AGENTS, AGENT-PLAYBOOK, CLAUDE, PUBLISHING, COMMANDER-SATIN-STANDARD, and all four portable policies. Policy reader emitted at `2026-12-14T20:37:45.556Z`, policy version 2.9, manifest SHA256 `a659f31c5c1c2b0864889508079a635dd5fe2fc98decfbfc9d3f9c80dd45ec3b`. Owner policy `b9478d0331314413d8e12c41210b63479cdcabc1f86ed3fdcb3251efa36e6349`; operating law `a8bc3c04dce3354ebdd51a89c0b7d715af3344edcc794d33f6b3ad64506961d5`; hardening `d5fc451ce5caf6d6b5e64597a13883e1246581678fe53c962339d0a66136993e`; reference index `adce89c3f838f2f373cd504a00329d53906404d1dd42a647f672af6c16f95555`. Reports agent reread at `2026-12-14T20:40:15Z`, same version and manifest.

Root resumed and reread the current references at `2026-12-14T20:49:12.274Z`, version 2.9, same manifest/file hashes and base revision. Cashier agent reader: `2026-12-14T20:39:28.744Z`; Promotions & Displays agent reader: `2026-12-14T20:45:45.516Z`, both version 2.9 and the same manifest.

Root reread the complete policies, repository references, publishing/design standards and this checkpoint at `2026-12-14T21:15:38.484Z`; version 2.9, same manifest/file hashes and base revision. Promotions & Displays agent reread at `2026-12-14T21:04:43.713Z`.

## Acceptance And Evidence

- Implement exact 41-destination catalog with consistent Cobalt materials and responsive hierarchy.
- Preserve the full cashier tool inventory, exact action order, selection state, and real tournament payout workflow.
- Verify club and non-club modes using canonical venue configuration, including unknown/loading and venue-switch states.
- Preserve TV device output and provide Cobalt staff-preview controls for the five display destinations.
- Validate all twenty Reports & System destinations, including Analytics Daily.
- Run focused behavior tests, required full local tests/build/budget/lint and ordinary hooks on the final candidate.
- Submit through existing protected PR/build/squash route; verify Vercel source deployment, serving health identity, and affected direct/proxied behavior with live census evidence.

## Implemented Behavior

All 41 destinations use Cobalt materials and responsive content while preserving the original page masthead. Management pages use a shared local workspace with section navigation and a searchable tool palette; Cashier has its dedicated action layout, and TV destinations have staff-preview controls. The authoritative workspace catalog is checked against the dashboard's 9/12/20 destinations. Tool artwork is loaded when the palette opens. Operational disclosures retain their mounted subtree and drafts; the palette does not replace the working page.

Staff pages now have focused directories, operational summaries, filter panels, room shortcuts, and grouped settings. Reports Hub exposes all 20 destinations with search and categories, retains report date context, and preserves Manual Time Adjustments and End Of Shift shortcuts. Report output, freshness, presets, filters, exports and existing handlers remain connected. Seven promotion/display management pages use Cobalt workflow controls and summaries. Five TV preview/manage destinations receive staff-only display controls, omitted on paired public screens and embedded previews.

Cashier has one scan hero and six club priority actions, or four standard-venue actions. Canonical `poker_venues.venue_type` is included in the existing authenticated settings response; it is not made editable. Unknown settings hide club-only controls. The full existing More inventory, queue, scan defaults and hardware actions remain. Tournament Cash Out reads paginated history and recorded awards, matches a player by identity rather than name, rejects stale venue/event responses, and invokes the existing cage payment UI/writer. No new financial endpoint, database migration or vendor change is introduced.

New text has Spanish dictionary coverage. Print resets, authorization, account/ID restrictions and existing transaction safeguards are preserved.

## Validation Progress And Repairs

- Initial shared/settings tests: 24 passed, including all four canonical venue types reaching cashier roles without manager-only settings.
- Cashier focused suites initially passed 99 tests; independent review identified a non-club card-preview/printed-badge mismatch, assigned to the cashier owner for a maintained fix and regression.
- Initial complete `npm test` run: 604 files passed, 9 failed; 7,128 tests passed, 10 failed. Source-contract failures were diagnosed against moved report catalogs, the intentionally gated cashier keyboard shortcut, loading text and the existing split-page size requirement. Assertions are updated to inspect the connected new owner, not removed. The unauthorized fallback focus color was replaced with the approved shared token.
- Three initial timeouts were traced to existing unit harnesses sending audit requests through a separate vendored SDK client. Those tests now isolate that boundary and assert the emitted audit payload. The two affected suites run in about one second each rather than waiting on failed network calls. The 5-file repair check passes 97 tests.
- Promotions/Displays first browser checks passed TV Displays, Comps and Leaderboard Builder at 390px and 1440px. The development server then stopped; subsequent refused connections are not application proof. Remaining checks use a production build with a single owned server lifecycle. No production records are mutated by the synthetic browser fixtures.

Automatic approval review rejected a subsequent full-test poll because existing tests could reach the real Supabase host through separate SDK clients. This did not authorize continuation against that host. The maintained unit setup now assigns fixture credentials/loopback configuration and rejects external fetch/socket transport, with a real loopback regression proving allowed local transport. The full local command is also preloaded with that guard, including the Node auth/security suites. No production backend is required for synthetic tests. Final full tests/build/budget/hooks, protected integration, deployment and live verification remain pending.

- The isolated run exposed two dealer-rotation harnesses that had implicitly disabled broadcast by omitting the URL. These now mock the existing broadcast boundary and assert the actual venue/reason/table payload, retaining strict unexpected-fetch rejection. All 16 focused tests pass; no dealer production source changed.
- Non-club printed player cards now use the same PLAYER/earned-badge decision as their preview. The actual print dispatcher path is regression-tested.
- Promotions handles its actual empty analytics state with zero-count summaries. A browser regression opens an empty venue and creates its first promotion through fixtures.
- Final isolated `npm test` returned exit 0: 615 Vitest files and 7,155 tests passed, 38 authentication integrity tests passed, and all 12 security-floor tests passed. The existing optional live JWKS drift check was skipped because external networking was deliberately blocked; this is not claimed as local live-auth proof. Command preloaded `tests/setup/noExternalNetwork.cjs`, supplied the fixture service key and loopback Supabase URL. Log: `/workspace/scratch/ab01b721c12d/cobalt-npm-test-isolated-final.log`.
- Full `npx eslint -c eslint.undef.config.mjs src pages` and `git diff --check` passed. The first production build exhausted the default approximately 2 GB V8 heap in the server compiler; 4 GB and bounded 3 GB attempts were killed by the environment. Next's documented compiler memory optimization was also tried and killed, then reverted. No build stage/check is disabled and no Next configuration change remains. Local compilation is unavailable under the observed memory constraint; the existing draft-PR CI build will supply the exact artifact for local budget/browser validation before integration. None of the killed local builds is claimed as passing.
- Local compilation is network-isolated. The real Rajdhani CSS and all six original upstream WOFF2 files were downloaded separately from Google Fonts, hashed, and supplied through Next's local font-response input; the official loader emitted the same 109,340 font bytes and matching hashes without external requests. This changes only local dependency resolution, not app/backend behavior. The cache and manifest are under `/workspace/scratch/ab01b721c12d/cobalt-rajdhani-cache/`; Vercel/CI use their ordinary font resolution.
- The shared 20 GB workspace also reached its disk limit. Only this task's 426 MB failed `.next` output was removed; other worktrees, dependencies and caches were preserved. The exact CI artifact may be held in owned `/tmp/commander-cobalt-ab01b721c12d/` storage for local review. The Reports sweep now captures every report/system page body at 390px and 1440px while preserving its original accessibility assertions.

## Access And Release Baseline

Authenticated GitHub connector is available; local GitHub CLI reports no logged-in host. Linked worktree and configured Smarter-Poker author identity are available. Private dependencies copied into this owned worktree, not symlinked to another task. GitHub ruleset requires aggregate `build`, squash merge, no additional human approval. Existing Vercel project `prj_vIeaVMjyHZIPgBzTZuzcaPwFlpbP`, team `team_SVD8r7AOPH065G3usBxVvrBc`; baseline production `dpl_EPwGH4AcrkxviEwRbi4jGnEqjbUU` reported READY at main `773386d`. Exact current provider state must be reread before delivery.
