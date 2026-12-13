# 2026-12-13 — Clock Pause Pro & Human Announcer Voice Hardening

## Summary
Upgrades tournament clock pause controls, multi-TV PA audio reliability, venue defaults, and live audio telemetry across Club Commander.

## Audio & Announcer Voice Enhancements
- **Chime-to-Voice Pre-Roll Sequencing & Overlap Guard:** `playAnnouncementClip` (`src/lib/commander/announcementVoices.js`) now supports `delayMs` with monotonic playback sequencing so door chimes finish cleanly before the studio voice starts (`350ms` in `paAnnouncer.js`, `450ms` in `offlineBlindAudio.js`) and back-to-back calls cancel pending timers cleanly.
- **Offline Voice Pack Preloading:** Added `preloadAnnouncerVoice(voiceId)` using Cache Storage + Blob URLs so paired TVs and TD tablets keep all 14 clips ready through venue Wi-Fi dropouts.
- **Autoplay Lock Detection & One-Tap Audio Arming:** Added `getAudioUnlockState()`, `armRoomAudio()`, and `AUDIO_LOCK_EVENT` with automatic unlock on Fire TV native kiosks (`window.__COMMANDER_NATIVE_TV_KIOSK__ === true`), plus `"Tap To Arm Speakers"` / `"Arm Audio"` recovery controls on `clock-display.js` and `td/[tournamentId]/clock.js`.
- **Announcement Deduplication:** Added `dedupeKey` / `dedupeMs` suppression so Realtime + polling bursts never double-play level, break, pause, or hand-for-hand announcements.
- **Primary PA Single-Speaker Lock:** Wired `resolveTvVoicePolicy` and `isTvSecondaryAudioMuted` into `clock-display.js` so secondary TVs stay silent when Primary PA Leader Election is active.
- **Independent Voice PA Volume & Quiet-Hours Voice Mute:** Added `voice_volume` (`0–100%`) and `quiet_hours.mute_voice` across `displayPrefs.js`, `tvAudio.js`, and `TvAudioProfileEditor.jsx`.
- **Live Audio Telemetry & Fleet Badges:** Added `voice_pa_enabled`, `announcer_voice`, and `last_announcement_at` to `useDisplayHeartbeat`, heartbeat APIs, and `TvWallGridOverview.jsx` tiles (`Primary PA`, `Secondary Muted`, `PA Armed / Audio Locked`).

## Tournament Clock Pause & Director Enhancements
- **Pause Reason Banner, Presets & Audit History:** Extended `pages/api/tournaments/[id]/clock.js` with `pause_reason`, `set_pause_reason` action, `pause_history`, `pausedAt`, and `totalPausedMs`. Added 1-tap `PAUSE_REASON_PRESETS` (`Floor Ruling`, `Chip Color-Up`, `Table Redraw`, `Dealer Change`), live elapsed `Paused MM:SS` timer, and 5-second **Undo Pause / Undo Resume** toasts on `td/[tournamentId]/clock.js` and `td/[tournamentId]/index.js`.
- **Wall TV Pause Reason & Remote Control:** `TournamentClockBoard.jsx` renders `statusDetail` beneath `PAUSED`; `clock-display.js` supports director-gated `Space` / `MediaPlayPause` keyboard/remote shortcuts and 30s/10s end-of-level countdown tones.
- **All 14 Studio Clips On Floor Board:** Expanded Floor Announcements on `td/[tournamentId]/clock.js` to expose all 14 recordings plus `"Also Announce Over Room PA"` in the Broadcast modal.
- **Venue Default Voice & Auto-Pause Guardrails:** Added `default_announcer_voice` and `auto_pause_rules` (`on_final_table`, `on_final_level_end`, `on_emergency`) in `pages/api/settings.js`, lazy-loaded `AnnouncerClockSettingsPanel.jsx` on `/commander/settings`, and enforced them in `clock.js` and `displays/takeover.js`.
- **Clock Pause History In TD Reports:** Exposed `pause_history` and `total_paused_ms` in `pages/api/tournaments/[id]/reports.js` (`activity`) and rendered a **Clock Pause History** summary card on `td/[tournamentId]/reports.js`.
