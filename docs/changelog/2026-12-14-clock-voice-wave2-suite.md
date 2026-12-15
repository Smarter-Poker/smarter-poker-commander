# 2026-12-14 — Tournament Clock & Studio Voice Wave 2 Master Suite

## Summary
Implemented, wired, and regression-hardened all 21 Wave 2 operational, audio, broadcast, hardware, and compliance upgrades for Club Commander's Tournament Clock and Studio Voice PA system:

- **Studio Audio & Room Acoustics (`paAudioEnhancer.js`, `offlineAudioCache.js`, `blindSpeechStitcher.js`, `announcementVoices.js`, `tvAudio.js`, `TvAudioUnlockBanner.jsx`, `TvTakeoverOverlay.jsx`):**
  - Client-side Web Audio room-acoustics EQ/compressor presets (`Standard`, `Crowded Room`, `Large Hall`) and configurable pre-announcement chimes (`None`, `Classic Chime`, `WSOP Bell`, `Soft Gong`).
  - Dynamic studio + spoken bilingual blind-level announcements (`Level 12. Blinds are 1,000 and 2,000...`).
  - Offline-first Cache API pre-caching (`commander-pa-audio-v2`) for active voice packs.
  - Browser autoplay-blocked self-healing banner (`Tap To Enable Room Audio`) + heartbeat telemetry (`audio_blocked`, `drift_ms`, `last_pa_played_at`) and remote per-TV volume (0–100%), mute, and test-chime controls.
- **Floor Safety, Compliance & Hardware (`clock.js`, `pause-all.js`, `readiness.js`, `break-alert.js`, `displays/[deviceId]/config.js`, `settings.js`, `streamDeckProfile.js`, `roomReadinessCheck.js`, `paScheduler.js`, `colorUpDisplay.js`):**
  - 30-second **Undo Last Clock Action** safety net and timestamped **Tournament Clock Audit Log** (CSV + Print).
  - Confirmed emergency room-wide **Pause All Running Clocks**, **Resume All**, and **Sync Break Across Room**.
  - 1-click **Pre-Tournament Room Readiness Check**, **1-Click Stream Deck / Companion Profile Export**, **Room PA Scheduler** (`PA_PRIORITY.PROMO`), and exact chip denomination **Color-Up Race-Off Visuals** (`Racing Off Green 25 Chips`).
- **Multi-Surface Wiring (`TdWave2OperationsDrawer.jsx`, `td/[tournamentId]/clock.js`, `AnnouncerClockSettingsPanel.jsx`, `clock-display.js`, `phone.js`, `stream-overlay.js`, `TabletFleetPanels.jsx`):**
  - Lazy-loaded TD Wave 2 Operations Drawer (Readiness, Per-TV Remote Audio, Room Controls, Audit Log).
  - QR Phone View 1-tap `EN / ES` language toggle and Web Push break-ending alert registration.
  - Broadcast `?events=1` OBS milestone event stream (`BroadcastChannel('commander-obs-events')` + `postMessage`) aligned to `?delay_sec=`.
  - Table shot-clock coupling that auto-pauses active table shot clocks with a `"Tournament Clock Paused"` lock badge when the tournament clock pauses.
