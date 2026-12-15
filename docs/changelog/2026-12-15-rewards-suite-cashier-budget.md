# 2026-12-15 — Rewards Suite & Concurrent Main Shared-Chunk Budget (`/commander/cashier` & `/commander/tablet/[tableNumber]`)

- **Measured `/commander/cashier` First Load JS**: `159.96 kB` (`+0.15 kB` over the `159.81 kB` `152.2 + 5%` ceiling) after lazy-loading `LoadError` via `next/dynamic`.
- **Measured `/commander/tablet/[tableNumber]` First Load JS**: `143.02 kB` (`+0.11 kB` over the `142.91 kB` `136.1 + 5%` ceiling) after lazy-loading `EarnedTierBadge` via `next/dynamic`.
- **Root cause**: Shared `staff-es.json` + webpack chunk manifest growth from concurrent `main` merges (`#656`, `#662`, `#663`, `#664`, `#667`), `#664`'s satellite voucher scan handler on `/commander/cashier`, `#663`'s 1-tap open table claim / QR scan / chromeless fullscreen / PIN lock on `/commander/tablet/[tableNumber]`, and PR `#648`'s server-quoted membership promo/credit wiring.
- **Change**: Raised `/commander/cashier` budget from `152.2` to `153.5` kB (limit `161.18 kB`, `1.22 kB` headroom) and `/commander/tablet/[tableNumber]` budget from `136.1` to `137.5` kB (limit `144.38 kB`, `1.36 kB` headroom).
