# Bespoke `#SmarterDesign` Poker-Room Header Art for Core Commander Screens

Date: 2026-11-28 (Central)
Scope: 8 bespoke Club Commander poker-room header artwork sets (scene `1080x500` WebP, responsive `640x296` WebP, and `352x352` circular medallion seal WebP — 24 new assets) replacing borrowed Training/PNM/Toke header artwork on 9 core operational staff routes plus the Dashboard `Tables & Floor` section card.

## Upgraded Routes & Artwork Mapping

| Route(s) | Previous Art | Bespoke Commander Art | Scene (1080x500) | 640px Copy (640x296) | Seal (352x352) |
| --- | --- | --- | ---: | ---: | ---: |
| `/commander/tables` (+ Dashboard `Tables & Floor` seal) | `pnm-live` | `commander-tables` | 71.2 KB | 29.7 KB | 18.2 KB |
| `/commander/waitlist/desk` | `toke-venues` | `commander-waitlist-desk` | 34.7 KB | 13.1 KB | 14.1 KB |
| `/commander/floor-calls` | `training-live-hud-sync` | `commander-floor-calls` | 44.2 KB | 19.6 KB | 11.1 KB |
| `/commander/dealer-rotation`, `/commander/td/[tournamentId]/dealers` | `training-category-spins` | `commander-dealer-rotation` | 47.8 KB | 19.7 KB | 14.8 KB |
| `/commander/close-day` | `training-daily-challenge` | `commander-close-day` | 56.2 KB | 20.6 KB | 15.2 KB |
| `/commander/td/[tournamentId]` | `training-lobby` | `commander-td-control` | 71.4 KB | 28.4 KB | 22.4 KB |
| `/commander/td/[tournamentId]/chips` | `training-equity-calculator` | `commander-chip-counts` | 46.5 KB | 20.6 KB | 15.0 KB |
| `/commander/table-vibes` | `training-study-group` | `commander-table-vibes` | 40.2 KB | 16.3 KB | 17.9 KB |

## Compliance & Cleanup

- **Palette / Hue Law:** Every scene and seal was visually inspected and HSV-audited to enforce 100% pure `#SmarterDesign` midnight navy, cobalt, ice cyan, and brushed chrome with zero yellow, gold, amber, purple, pink, or green drift (`commander-chip-counts-scene` and `commander-close-day-scene` stray accent pixels cooled into gunmetal/cobalt/ice cyan).
- **Speed & Responsive SrcSet:** All 8 new scenes are registered in `HEADER_SCENE_640` (`src/components/commander/shared/headerSceneVariants.js`) with `1080` natural width and `<35 KB` `640px` responsive copies, every full scene `<90 KB`, and every seal `<25 KB`.
- **Zero Orphans:** Removed all 22 replaced art files (`pnm-live-*`, `toke-venues-*`, `training-live-hud-sync-*`, `training-category-spins-*`, `training-daily-challenge-*`, `training-lobby-*`, `training-equity-calculator-*`, `training-study-group-*`) and removed the 6 obsolete `HEADER_SCENE_640` keys so `smarterdesign.law.test.js` and `staffScreensSpeed.law.test.js` pass with zero orphaned files and unchanged reuse count (3/3).
