# Club Commander UI Alignment — Solid Satin Surfaces, Add Player Royal Blue (`#1054AE`), World Hub Global Header, and Seamless Header Scene Transitions (2026-12-12)

Implements all four owner UI alignment directives across every Club Commander page, sub-page, modal, popup, and vendored shared component:

1. **Solid-middle satin surfaces with slight top/bottom edge shading only**:
   - Flattened `--sd-navy`, `--sd-cobalt`, `--sd-control`, `--sd-danger-key`, `--sd-key-light`, nested panels, table rows, inputs, modal/dialog faces (`DashboardToolsDialog`, `SettingsPage`, `VenueRewards` tier plates, `CommanderEntryShell`, TV displays, and inline `135deg` fills) so every frame and button matches the approved Members reference with a solid center and crisp top/bottom edge relief only.
2. **Global baby-blue removal -> Waitlist Desk "Add Player" royal blue (`#1054AE`)**:
   - Synced upstream `Smarter-Poker/commander-shared` PR #139 (`0264f5b0`) via `scripts/sync-vendor-from-upstream.sh` (`SD_BLUE = '#1054AE'`).
   - Removed all unauthorized baby-blue/cyan/sky swatches (`#86DAFF`, `#22D3EE`, `#38BDF8`, `#5AA9FF`, `#3A8FC0`, `#1981EC`) from `SD_SWATCHES`, `sdPaletteRuntime.js`, and `scripts/smarterdesign-palette.mjs`; runtime `normalizeSdColor()` now automatically maps legacy saved baby-blue venue settings (such as Waitlist Desk headers) to `#1054AE` on read.
   - Replaced all baby-blue fills, borders, rings, and RGBA tints across Commander pages, components, and stylesheets with `#1054AE` (and `#F2F7FF` / `#FFFFFF` for legible text), pinned permanently by `tests/unit/noBabyBlue.law.test.js`.
3. **World Hub Global Header on every Club Commander page & sub-page**:
   - Replaced `CobaltDashboardHeader` with `ApprovedWorldHubHeader` + `approvedHeaderSkin` and immutable quilted-leather/chrome-atlas assets (`public/images/global-header/`), preserving the branding-only `publicScreen` header for locked public TV/kiosk displays and keeping Commander's navigation drawer and live profile avatar.
4. **Seamless right-side photorealistic scene transitions on every page image header**:
   - Updated `.cmd-sd-header__scene` to fill the right-side header band cleanly (`min-width: min(calc(38% - var(--cmd-header-rim)), 480px); width: auto; max-width: calc(57% - var(--cmd-header-rim)); object-fit: cover; object-position: right center;`) with a multi-stop horizontal alpha `mask-image` (`transparent 0%` through `#000 58%`) so every right-side image stays visible and flows smoothly into the dark navy banner with zero visible vertical box-frame seam.
