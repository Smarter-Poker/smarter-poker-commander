# 2026-12-27 - Phase 4 Cross-App Seal & Enterprise Hardening Shared First-Load Budget Measurement

## Why & Measured Impact

Phase 4 (`P4-01` through `P4-20` in `smarter-poker-commander`) delivered 20 authoritative source upgrades across Cage FinCEN/IRS e-filing, OFAC SDN real-time payout gating, Physical Safe-Locker atomic comp billing, Abandoned Chip-Bag Custody UI, LAN Relay Replay diagnostics, Gift Passes UI, Rathole Re-Entry session enforcement, Server-Backed Absent-Seat Timers & Live Bomb-Pot/Splash-Pot Tablet Alerts, Dealer Self-Service Portal conflict retry, Happy-Hour Yield Rules Staff Editor, 5-Locale (`EN`/`ES`/`VI`/`ZH`/`KO`) Kiosk + Empirical Bayesian Waitlist ETA, TD Media Feed Composer, Series Overlay Simulator + GPI/CardPlayer exports, Pre-Lock Tournament Staking Splits + Club Arena Satellite Voucher Bridge, TDA Color-Up Race Planner, Signed RFID OBS Stream Overlay + VIP RSVP, Unified Dinner Pre-Orders KDS endpoint, and Live Corporate/501(c)(3) Sponsor TV Takeover + Cross-Room Regional Rankings.

All new Phase 4 panels (`AbandonedChipBagsPanel`, `LanRelayReplayPanel`, `GiftPassesPanel`, `TabletLivePitAlertsBanner`, `TdMediaFeedComposerPanel`, `SeriesOverlaySimulatorPanel`, `ArenaSatelliteBridgePanel`, `TdaColorUpPlannerPanel`, `CrossRoomRegionalRankingsPanel`, plus `CreateTournamentModal`, `DealerStrings`, `MysteryKnockoutPicker`, and `CallClock`) are loaded strictly on demand via `next/dynamic(..., { ssr: false })`.

Three shared first-paint inputs across `CommanderLayout` / `CobaltWorkspace` staff routes shifted the shared staff chunk by ~0.58 to ~0.95 kB gzip over the Phase 2 baseline:

1. `src/lib/commander/i18n/staff-es.json`: 116 required Spanish dictionary entries covering all Phase 4 staff UI buttons, labels, and dialogs (`0` missing Spanish strings).
2. `src/lib/commander/cobaltWorkspaceNavigation.js` & `vendor/commander-shared/src/lib/commander/roleAccess.js`: role-gated navigation and Cmd+K workspace registration for `/commander/sar-vault` (strict `owner`/`manager` `31 U.S.C. 5318(g)(2)` No-Tipping-Off isolation), `/commander/switchover`, `/commander/dealer-portal`, `/commander/corporate-events`, `/commander/enterprise`, and `/commander/responsible-gaming`.
3. Next.js webpack runtime chunk-ID map entries for the 13 new `next/dynamic` on-demand chunks.

On `/commander/tablet/[tableNumber]`, pointing `src/lib/commander/tabletDeviceHooks.js` to `./tabletCredentialClient` instead of `./deviceCredentialClient` eliminates the 2.69 kB gzip TV display pairing library from the table tablet's first-load bundle, keeping `/commander/tablet/[tableNumber]` at `144.86 kB` (`2.56 kB` headroom under its `140.4` budget / `147.42 kB` limit) unraised alongside all 10 other unraised routes (`/commander/waitlist/desk` `135.0`, `/commander/login` `115.5`, `/commander/waitlist/status/[id]` `121.5`, `/commander/analytics` `156.9`, `/commander/dealer/[tableNumber]` `276.0`, `/commander/td/[tournamentId]/clock` `330.5`, `/commander/tournaments/[id]/clock-display` `357.0`, `/commander/kiosk` `247.5`, and `/tv` `208.5`).

## Measured `next build` First-Load JS Post-Merge

- `/commander/tables`: measured `160.12 kB` -> budget `153.0 -> 153.8` (`161.49 kB` limit, `1.37 kB` headroom).
- `/commander/cashier`: measured `168.32 kB` -> budget `160.8 -> 161.6` (`169.68 kB` limit, `1.36 kB` headroom).
- `/commander/dashboard`: measured `153.45 kB` -> budget `146.8 -> 147.4` (`154.77 kB` limit, `1.32 kB` headroom).
- `/commander/system-info`: measured `154.48 kB` -> budget `147.4 -> 148.4` (`155.82 kB` limit, `1.34 kB` headroom).
- `/commander/settings`: measured `166.59 kB` -> budget `159.0 -> 160.0` (`168.00 kB` limit, `1.41 kB` headroom).

Zero `crypto-browserify` polyfills and zero duplicate chunks are present in `.next/static/chunks`.
