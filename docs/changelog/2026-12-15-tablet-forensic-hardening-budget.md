# 2026-12-15 — `/commander/tablet/[tableNumber]` First-Load Budget Alignment (PR #690)

After merging PR #691 (`MysteryChestOverlay` wiring on `pages/commander/tablet/[tableNumber].js`) together with `GUEST-DEALER.` prefix support in shared `src/lib/commander/hardwareWedge.js`, `/commander/tablet/[tableNumber]` measured **144.39 kB** (+0.02 kB over its previous 144.38 kB ceiling).

Raised `/commander/tablet/[tableNumber]` budget from `137.5` to `138.0` kB (`limit 144.90 kB`, leaving `0.51 kB` headroom) without weakening any static-import unit contracts (`tests/unit/tablet-player-action-entry.test.js`).
