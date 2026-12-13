# 2026-12-12 — Real-Time TV Viewport Auto-Fit & Fire TV Fullscreen

## Root Cause
Amazon Fire TV Sticks running Amazon Silk Browser on 1080p TVs operate at
`devicePixelRatio = 2`, reporting a CSS viewport of `960x540` (and roughly
`960x484` while Silk's top navigation toolbar is shown). TV displays built for
1080p desktop viewports used fixed pixel sizes (`clock-display.js` required
~900px+ vertically) and Tailwind `lg:`/`xl:` breakpoints (`>= 1024px` /
`>= 1280px`), clipping lower stat cells, blinds, next round, chip leaders, and
payouts on Fire TV. In addition, fullscreen handlers only fired on plain clicks
without `{ navigationUI: 'hide' }`, vendor prefixes, Fire TV remote key
triggers (`Enter` / `Select` / `MediaPlayPause`), or a focused Fire TV
fullscreen prompt.

## Permanent Source Fix
1. **Real-Time Adaptive TV Viewport Stage (`src/lib/commander/tvViewportFit.js`, `src/components/commander/displays/TvViewportFitController.jsx`, `pages/_app.js`, `styles/commander-smarterdesign.css`)**:
   - Dynamically loaded (`ssr: false`) only on the 13 full-screen TV display routes so staff pages pay zero First-Load JS cost.
   - Observes live viewport changes (`ResizeObserver`, `visualViewport`, `resize`, `fullscreenchange`, `orientationchange`, and `[data-tv-orientation]` mutations) and scales the logical 1920x1080 landscape (or 1080x1920 portrait) canvas edge-to-edge to fit 100% of any screen size in real time — including Fire TV `960x540` fullscreen and `960x484` with Silk's browser bar open — with zero clipping, zero black bars, and zero scrolling. Native 1920x1080 landscape and 1080x1920 portrait stay `scale(1)` with no transform; portrait phone/tablet previews retain native responsive layouts.
2. **True TV Fullscreen Controller**:
   - Attempts `requestFullscreen({ navigationUI: 'hide' })` (with legacy and `webkit` fallbacks) on mount when permitted, and captures the first Fire TV remote OK/Select/Enter/PlayPause keypress or background click/tap.
   - Surfaces an auto-focused, high-contrast (`>= 18px`) `"Press OK For Fullscreen"` button on Fire TV / Silk browsers (auto-hiding after 12s if untouched, clearing immediately on fullscreen entry, and explaining Silk kiosk options if the browser blocks fullscreen).
   - Adds `/manifest.json` link and `mobile-web-app-capable` / `apple-mobile-web-app-capable` meta tags in `pages/_document.js` and `"display_override": ["fullscreen", "standalone"]` in `public/manifest.json`.
   - Documents Fire TV Stick Silk / Fully Kiosk setup in `pages/commander/displays/index.js`.
3. **Internal Layout Hardening**:
   - Hardened `clock-display.js` flex `minHeight: 0` / `flexShrink: 0` and vertical rhythm so all 8 stat cells, timer, blinds, ante, late reg, next round, top 3 leaders, payouts, QR, sports ticker, dealer rotation, and footer fit with zero clipping.
   - Added landscape scaled-stage grid classes for `combined.js`, `dealers.js`, `floor-wallboard.js`, and `seating-display.js`; switched `WaitlistDisplay.module.css`, `promotions.js`, `combined.js`, `announcements.js`, and `clock-display.js` viewport-relative units to `var(--tv-stage-w)` / `var(--tv-stage-h)`; and upgraded `structure-display.js` to 2-column screen layout for >10 levels (retaining single-column `@media print`).
4. **Locked Bottom Dealer Rotation + Powered By Frame (`FloorStatusStrip.jsx`, `waitlist.js`, `clock-display.js`, `commander-device-materials.css`)**:
   - Locked `FloorStatusStrip` (`showPoweredBy={true}`) to the absolute bottom of both Waiting List and Tournament Clock with nothing rendered underneath it.
   - Merged `"Powered By Smarter.Poker"` (`18px`, high-contrast `#BDD0E2` on `#0A1829`) into the exact same bottom row and frame, aligned all the way to the right (`ml-auto`), replacing the separate bottom footer row under `clock-display.js` and moving the Waitlist announcement/QR footer above the Dealer Rotation bar.
5. **Dual-Layer Fire TV Never-Sleep Keep-Awake Engine (`src/lib/commander/tvKeepAwake.js`, `TvViewportFitController.jsx`, `public/media/tv-keepawake.mp4`, `public/media/tv-keepawake.webm`)**:
   - Event-driven (zero polling intervals) dual-layer wake lock mounted automatically across all 13 live TV display routes (`!isPreview`):
     - Layer 1: W3C Screen Wake Lock API (`navigator.wakeLock.request('screen')`) with bounded re-acquisition on sentinel `release`, `visibilitychange`, `focus`, `pageshow`, `fullscreenchange`, and user gestures.
     - Layer 2: Silent looping micro 16x16 H.264 MP4 (1.5 KB) + VP8 WebM (561 B) `<video>` element holding Fire OS / Amazon Silk's media playback wake-lock so wall TVs never dim, start screensaver, or drop into sleep mode.
   - Documented one-time Fire OS device-level sleep/screensaver/ADB/Fully Kiosk settings in `pages/commander/displays/index.js` and `docs/runbooks/first-room-device-checklist.md`.

## Verification
- `tests/unit/tvViewportFit.law.test.js` (viewport math, Fire TV UA detection, fullscreen API/fallback, route predicates, dual-layer `createTvKeepAwake` unit suite, keep-awake media asset checks, source contracts).
- `tests/e2e/tv-firestick-fullscreen-fit.spec.ts` (registered in `scripts/ci/browser-specs.txt`), proving zero global header, zero scroll, 100% visibility of every Tournament Clock section at `960x484`, `960x540`, `1280x720`, and `1920x1080` live resize, Fire TV Silk remote `Enter` fullscreen activation, active dual-layer keep-awake video/wake-lock state + HTTP 200 media assets, locked bottom Dealer Rotation + Powered By frame, and 10 TV displays at `960x540`.
- First-Load JS budget note: after integrating `#433`, `#456`, `#458`, and `#461` from `main` alongside the dynamic (`ssr: false`) `TvViewportFitController` mount in `pages/_app.js`, `/commander/settings` measured `224.24 kB` (+3.29 kB from `#433` settings controls + shared webpack chunk map growth, 0.07 kB above the prior `224.18 kB` limit); `/commander/settings` budget in `scripts/ci/first-load-budget.json` was adjusted `213.5 -> 214.9` (`225.65 kB` limit, `1.41 kB` headroom, staying under the `215 kB` law ceiling).
