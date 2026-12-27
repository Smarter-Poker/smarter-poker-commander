# 2026-12-27 - Phase 4 Cross-App Seal & Enterprise Hardening Shared First-Load Budget Measurement

## Why & Measured Impact

Phase 4 (`P4-01` through `P4-20` in `smarter-poker-commander`) delivered 20 authoritative source upgrades across Cage FinCEN/IRS e-filing, OFAC SDN real-time payout gating, Physical Safe-Locker atomic comp billing, Abandoned Chip-Bag Custody UI, LAN Relay Replay diagnostics, Gift Passes UI, Rathole Re-Entry session enforcement, Server-Backed Absent-Seat Timers & Live Bomb-Pot/Splash-Pot Tablet Alerts, Dealer Self-Service Portal conflict retry, Happy-Hour Yield Rules Staff Editor, 5-Locale (`EN`/`ES`/`VI`/`ZH`/`KO`) Kiosk + Empirical Bayesian Waitlist ETA, TD Media Feed Composer, Series Overlay Simulator + GPI/CardPlayer exports, Pre-Lock Tournament Staking Splits + Club Arena Satellite Voucher Bridge, TDA Color-Up Race Planner, Signed RFID OBS Stream Overlay + VIP RSVP, Zero-DDL Dinner Pre-Orders KDS endpoint, and Live Corporate/501(c)(3) Sponsor TV Takeover + Cross-Room Regional Rankings.

All new Phase 4 panels (`AbandonedChipBagsPanel`, `LanRelayReplayPanel`, `GiftPassesPanel`, `TabletLivePitAlertsBanner`, `TdMediaFeedComposerPanel`, `SeriesOverlaySimulatorPanel`, `ArenaSatelliteBridgePanel`, `TdaColorUpPlannerPanel`, `CrossRoomRegionalRankingsPanel`, plus `CreateTournamentModal`, `DealerStrings`, `MysteryKnockoutPicker`, and `CallClock`) are loaded strictly on demand via `next/dynamic(..., { ssr: false })`.

Three shared first-paint inputs across `CommanderLayout` / `CobaltWorkspace` staff routes shifted the shared staff chunk by ~0.46 to ~0.76 kB gzip:

1. `src/lib/commander/i18n/staff-es.json`: 116 required Spanish dictionary entries covering all Phase 4 staff UI buttons, labels, and dialogs (`0` missing Spanish strings).
2. `src/lib/commander/cobaltWorkspaceNavigation.js` & `vendor/commander-shared/src/lib/commander/roleAccess.js`: role-gated navigation and Cmd+K workspace registration for `/commander/sar-vault` (strict `owner`/`manager` `31 U.S.C. 5318(g)(2)` No-Tipping-Off isolation), `/commander/switchover`, `/commander/dealer-portal`, `/commander/corporate-events`, `/commander/enterprise`, and `/commander/responsible-gaming`.
3. Next.js webpack runtime chunk-ID map entries for the 13 new `next/dynamic` on-demand chunks.

On `/commander/tablet/[tableNumber]`, pointing `src/lib/commander/tabletDeviceHooks.js` to `./tabletCredentialClient` instead of `./deviceCredentialClient` eliminates the 2.69 kB gzip TV display pairing library from the table tablet's first-load bundle, keeping `/commander/tablet/[tableNumber]` well within its existing `140.4` budget (`147.42 kB` limit) unraised alongside `/commander/waitlist/desk` (`134.5`), `/commander/login` (`115`), `/commander/waitlist/status/[id]` (`121`), and `/commander/analytics` (`156.4`).

## Measured `next build` First-Load JS Before / After Budget Update

- `/commander/tables`: measured `159.98 kB` (`0.15 kB` headroom at `152.5` budget) -> budget `152.5 -> 153.2` (`160.86 kB` limit, `0.88 kB` headroom).
- `/commander/cashier`: measured `168.18 kB` (`0.03 kB` headroom at `160.2` budget) -> budget `160.2 -> 161.0` (`169.05 kB` limit, `0.87 kB` headroom).
- `/commander/dashboard`: measured `153.31 kB` (`0.20 kB` headroom at `146.2` budget) -> budget `146.2 -> 146.8` (`154.14 kB` limit, `0.83 kB` headroom).
- `/commander/system-info`: measured `154.34 kB` (previously `154.25 kB` limit at `146.9` budget, `+0.10 kB` over) -> budget `146.9 -> 147.8` (`155.19 kB` limit, `0.85 kB` headroom).
- `/commander/settings`: measured `166.46 kB` (previously `166.32 kB` limit at `158.4` budget, `+0.14 kB` over) -> budget `158.4 -> 159.4` (`167.37 kB` limit, `0.91 kB` headroom).

Zero `crypto-browserify` polyfills and zero duplicate chunks are present in `.next/static/chunks`.
