# Commander publishing

**Non-engine delivery: push, publish, verify and finish without waiting for `:55`.** Apply the maintenance cutover only to an actual engine replacement or a specifically identified dependency on new engine behavior. A Club Arena client using existing engine APIs, an unrelated pending engine release, and a generic engine-health check do not create that dependency. Required checks and normal client publication/live proof still apply.

Read `AGENTS.md`, `AGENT-PLAYBOOK.md` and `docs/agent-policy/OPERATING-LAW.md`. Own the assigned delivery: recover the existing worktree/branch/PR, commit explicit paths with normal hooks, push, pass the current required checks and complete protected squash merge. Preserve actual dependencies, product rules and other tasks' work. No autopilot, human approval label or numbered queue is required.

The existing application uses Vercel Git source deployment for `smarter-poker-commander`. Verify the configured project/domain and actual deployment record before acting. Production is `https://commander.smarter.poker`; World Hub proxies the Commander paths. For a runtime release, require the applicable successful production deployment, expected commit at `https://commander.smarter.poker/api/health`, and affected behavior on the direct/proxied paths as relevant. Do not substitute Club Arena's publisher, a laptop/prebuilt upload, or a new project.

The tracked `ci.yml` runs the vendor drift and upstream synchronization checks, installation, blocking lint, tests and build. Use actual current branch-protection results; do not infer green checks from a workflow file. `vercel.json` intentionally ignores some changes outside application inputs. A docs-only merge is source publication, not a new runtime deployment; do not add dummy application changes to force one.

CI layout (2026-12-12): `ci.yml` runs `verify` and `postgres` in parallel; `verify` holds the guardrails, install, lint, `npm test`, the single shared `npm run build` (uploaded as an artifact with prebuild WASM/OCR assets), the first-load budget, the login-bridge probe, entry recovery and the ZAP scan. `postgres` runs the recorded room opening PostgreSQL invariants; add a new proof script as one more line in that job's "Recorded room opening PostgreSQL invariants" step. Once `verify` passes, `browser (1/6)` to `browser (6/6)` and `device (1/4)` to `device (4/4)` download the shared build artifact and run their Playwright specs (`scripts/ci/browser-specs.txt` / device specs) and API resilience routes (`RESILIENCE_SHARD`) without rebuilding `.next`. `build`, the one check branch protection requires, waits for all four (`verify`, `postgres`, `browser`, `device`) and is red unless every one succeeded. Read the result of `build`; a shard name is only where to look when it is red.

Shared code is installed from `file:vendor/commander-shared`. When that code is assigned, land upstream first, then sync the reviewed consumer files and lockfile under the existing drift rules. An upstream merge or package publication alone does not update the consumer.

A failed deployment enters immediate recovery: compare the last successful equivalent, fix the actual blocker, rerun affected/required checks and retry the existing eligible stage promptly. Establish uncertain remote outcomes first. Do not add a watcher or recurring retry. Retain source, checks, merge, provider and live evidence separately. Preserve credentials, existing schedules and required production safeguards.

## Publication timing

Push ready changes, run checks, complete protected merge, build and stage as soon as their prerequisites pass, throughout the hour. Do not hold these stages until `:55`. World Hub and Club Arena client publication have no hourly gate. Only game-engine activation uses its certified maintenance window; the immutable image must be prepared beforehand, followed by immediate live identity, behavior and rollback-budget verification at cutover. Commander and shared-package delivery retain their own component rules above. See the operating law for failed-attempt recovery.

## Before submission

Run the applicable local prechecks on the final candidate before push, as required by `docs/agent-policy/OWNER-POLICY.md`. Include source contracts reading changed Markdown/workflows/scripts and qualification manifests, not only imported-code tests. Resolve missing or stale owned dependencies and actual failures before submission; never defer an available local check to the first hosted run. Record exact input and results in the task checkpoint. Hosted CI, protected merge, publisher admission and applicable live proof remain mandatory.

## Access prerequisites and continued ownership

Check required provider access, reporter identity and secret-store metadata before dependent hosted work. Follow the owner policy for necessary credential repairs without another human approval. A missing input or tool-required handoff applies only to the steps that require it: continue local checks, integration, other running checks and independent publication yourself. Do not stop at a pending question or intermediate milestone; retain the exact owning operation and finish all executable work. Never print secrets or substitute a different reporter to satisfy a trusted check.

## Production database dependencies

Before merging a dependent consumer, check the shared database clock and current DDL guard (23:45 to 04:15 America/Chicago). Keep additive migrations backward compatible. Land schema first where possible, install the exact reviewed migration once outside the freeze, and verify history, definition, service grants and API visibility before releasing the consumer. Existing compatible releases can proceed during the freeze.

The Vercel production build checks Commander RPC names, named inputs and execution privileges against the production catalog. A missing or ambiguous dependency, unavailable database or invalid response stops the build. Inspect the manifest and actual database state, resolve the cause, then redeploy the eligible Git revision through Vercel. Never bypass the check. Verify the serving version and affected routes separately.
