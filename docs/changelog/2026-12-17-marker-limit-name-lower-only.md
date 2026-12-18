# Marker credit limit found by name can lower a cap, never raise it

Date: 2026-12-17

## What broke and why

`resolveServerMarkerLimit` (pages/api/cashier/vault-markers.js) looked up a
per-player marker limit by member id and then, failing that, by the typed
player name. A limit stored under a name applied to anyone who typed that
name. Two players can share a name, so a namesake's higher credit limit
could become the other player's cap: the same identity-by-name class (C2 in
docs/postmortems/2026-12-17-cashier-repair.md) as the box, marker and link
defects fixed earlier today.

Production check (2026-12-17): no venue has any per-player limit map stored
(`member_marker_limits`, `marker_limits`, `marker_config.member_limits`), and
nothing in this codebase writes one, so no live cap changes. The hole was
latent.

## Fix

- A limit keyed by member id applies as before (capped by the venue maximum)
  and always wins over a name key.
- A limit found only by name is applied as
  `min(name limit, venue default, venue maximum)`: it can tighten a cap, never
  loosen it. `source` is `name_policy_lower_only` so the audit trail says so.
- The lookup now reports how it matched (`{ limit, matchedBy }`); the
  canonical-candidate sort reads `.limit`.

## Guard

tests/unit/r6MoneyAuthSecurity.test.js pins all four cases: name above the
default is held to the default, name below it lowers it, member id raises it,
member id is capped by the venue maximum.
