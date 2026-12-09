# December 9, 2026: domain expiration interrupted the Commander login bridge

## Scope and ownership

This repair covers the reported Commander connection failure, its directly
connected login-monitoring gaps, and proof of recovery. It does not change the
SSO protocol, staff permissions, player data, or deployment route.

The owned branch is `fix/commander-domain-expiry-20261209`, based on
`7aaf5dcb54083186ffb15dfd7d2c00d07a0e1702`. Delivery follows the existing required
checks, protected merge, and `smarter-poker-commander` Vercel Git integration.

Policy 2.9 was read with the repository policy reader at
`2026-12-09T16:55:43.739Z`; manifest SHA-256:
`a659f31c5c1c2b0864889508079a635dd5fe2fc98decfbfc9d3f9c80dd45ec3b`.
The repository entrypoints, publishing instructions, and login-bridge runbook
were also read. This is non-engine work.
The same policy manifest was reread before final publication at
`2026-12-09T17:11:43.599Z`.
After the publication handoff was interrupted, all four portable policies,
repository entrypoints, publishing instructions, this checkpoint, and the
login-bridge runbook were read again at `2026-12-09T17:16:49.161Z`. The policy
manifest remained unchanged. GitHub readback confirmed that the owned remote
branch was created at the expected base; no duplicate branch was created.

## Observed cause

- Namecheap's registrar RDAP reports `smarter.poker` registrar expiration at
  `2026-12-09T15:58:59Z` (9:58:59 AM America/Chicago).
- The registry records a delegation change at `2026-12-09T16:05:48.329Z`.
  Public DNS resolves Commander and other subdomains to registrar parking
  addresses. An unsigned HTTP request to the Commander root displays
  "Domain registration has expired."
- The registry's 2027 expiration is accompanied by `auto renew period`. It is
  not evidence of a completed registrar renewal; the registrar's current
  expiration and the parking page identify the outage.
- Vercel still holds the original DNS zone and the expected nameservers
  `ns1.vercel-dns.com` and `ns2.vercel-dns.com`. Its public-domain diagnostic
  reports `misconfigured: true`.
- The existing production deployment remains READY. Its Vercel deployment URL
  returns HTTP 200 from `/api/health`, reports commit `7aaf5dcb`, and reports the
  required authentication configuration present. `/auth/sso` returns HTML;
  GET `/api/auth/sso-exchange` correctly rejects the unsupported method with
  HTTP 405.
- The existing production monitor opened issue #281 at `2026-12-09T16:20:21Z`,
  but reduced the transport failure to one generic `fetch failed` row.
- The same application commit passed the production login workflow started at
  `2026-12-09T15:42:51Z` (run `48339793548`) and failed the run started at
  `2026-12-09T16:20:04Z` (run `48347672049`). Expiration and delegation changes
  fall between those runs; no intervening application deployment explains this
  failure.

The immediate restoration belongs to the domain registration: renew/reactivate
the existing domain in Namecheap and verify the preserved Vercel delegation.
Rebuilding Commander or changing its SSO URL cannot repair registrar parking.
The account-level reason renewal did not happen is not yet established.

Evidence sources:

- <https://rdap.namecheap.com/domain/smarter.poker>
- <https://rdap.identitydigital.services/rdap/domain/smarter.poker>
- <https://github.com/Smarter-Poker/smarter-poker-commander/issues/281>
- <https://vercel.com/smarter-poker/smarter-poker-commander/5xLb6C6GVtoSSMA9ticUu2Xjrc83>

## Maintained hardening

The existing probe now preserves sanitized endpoint, DNS/TLS/connection/timeout
category, known error code, and elapsed time. Commander and Hub observations
are independent. Failed structural checks prevent the synthetic signed-in leg.
Regression assertions fail on the original probe and pass on the changed source;
the retained tests include a real local socket closing before HTTP responds.

Both production callers use the same bounded Namecheap registrar observation.
It distinguishes expiration, delegation drift, upcoming renewal, and unknown
evidence. The existing incident path warns within 60 days and raises a clearly
labelled renewal risk within 30 days. Confirmed registrar failures withhold probe
credentials and explicitly skip both browser jobs. Unknown evidence cannot
close an unresolved domain incident or masquerade as verified registrar recovery.
The workflow tests execute its actual incident scripts and job conditions.

Full verification exposed a separate, inherited test-isolation defect: three
existing handler suites mocked their route database client but left the audit
writer's separate SDK client active. They attempted an external placeholder
audit RPC and timed out. The tests now mock that canonical boundary, assert the
intended audit payload, and fail on unexpected HTTP. Production code and test
timeouts are unchanged.

## Local validation

All runtime source was frozen before the production build. The only subsequent
code changes repaired those three isolated test suites.

| Check | Observed result |
| --- | --- |
| Locked private dependency installation | Passed |
| Blocking lint and full unit suite | 178 files, 2,032 tests passed |
| Focused login/domain/route suite | 107 tests passed |
| Authentication integrity | 38 passed; the network-only JWKS check initially skipped, then passed separately through the supported network proxy |
| Security-floor and scanner-gate integrity | 12 tests passed |
| Policy scenarios | 18 tests passed |
| Deployment configuration/build-cost laws | 24 tests passed |
| Module/import/route validation | 935 modules passed |
| Vendor drift check | Passed |
| Production build | Passed; 115 static pages generated |
| First-load budgets | Passed on all eight maintained screens |
| Probe against the compiled local application | Passed, with four expected local-secret warnings; signed-in leg explicitly skipped without credentials |
| Fresh registrar response through the maintained parser | Correctly reported expiration and registrar delegation failure; credentials blocked, recovery unverified |
| Credential-free external probe from this environment | Reported two endpoint timeouts and unknown registrar evidence after its bounded lookup deadline; no recovery claimed |

The local server and probe ran in the same isolated execution network, using an
explicit loopback hostname. No runtime application change was needed for the
execution environment's network-interface enumeration restriction.

The reviewed implementation was committed as
`a3dd310864a7cb8a22eb7b0aeee8554b00e62422`, with tree
`190ad6dc7d6063fad6218ef82e3789e7ae618884`. Its normal pre-commit and pre-push
hooks passed, including policy scenarios, table access, Vercel configuration,
and validation of 935 modules. The command-line Git credential is unavailable
in this environment; the connected GitHub integration successfully created the
owned branch. Source publication continues through that authenticated
integration, with the reviewed tree verified before protected integration.

## Remaining restoration and delivery evidence

Completion requires the following, with source publication and live restoration
reported separately:

1. Restore the domain registration and expected nameservers through its existing
   registrar account, then confirm fresh DNS and HTTPS on the canonical origin.
2. Complete the normal protected source publication and verify the corresponding
   Vercel deployment and exact serving revision.
3. Verify a newly generated SSO flow after DNS recovery. Previously issued
   short-lived login links are not recovery evidence.

Registrar access is currently unavailable: no Namecheap connector was found,
and the connected browser tool reports no originating browser context. The
owner was asked for renewal/reactivation or an authenticated browser connection
while independent source work continues. No DNS records have been rewritten.
