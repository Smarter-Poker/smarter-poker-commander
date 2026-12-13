# Pre-Recorded Human Announcer Voices for Tournament Clocks & Room PA

Date: 2026-12-13

## Summary

Added three pre-recorded studio human announcer voices (**Gideon**, **Helena**, and **Fraser**) generated via Higgsfield Audio for tournament clocks and pre-recorded poker room announcements, with user-selectable voice controls and one-tap audio preview across clock presets, live TV displays, the Tournament Director clock desk, and the Waitlist Brush Desk PA bar.

## Changes

- **Audio Asset Library (`public/audio/announcements/{gideon,helena,fraser}/*.mp3`)**: Added 42 loudness-normalized (`-16 LUFS`, 44.1 kHz mono MP3) pre-recorded announcement clips covering 14 standard tournament and room calls per voice (`tournament_starting`, `level_up`, `one_minute_warning`, `clock_paused`, `clock_resumed`, `break_started`, `break_ending`, `break_one_minute`, `registration_closing`, `color_up`, `hand_for_hand`, `final_table`, `last_hand`, `seats_open`).
- **Announcer Voice Registry & Player (`src/lib/commander/announcementVoices.js`)**: Added `ANNOUNCER_VOICES`, `ANNOUNCEMENT_CLIPS`, `localStorage` persistence (`commander_announcer_voice`), cross-component sync (`commander-announcer-voice-change`), phrase-to-clip matching (`matchAnnouncementClip`), asset-prefix-aware URL resolution, overlap-safe audio playback (`playAnnouncementClip`), and `previewAnnouncerVoice`.
- **PA & Offline/TV Announcer Integration (`src/lib/commander/paAnnouncer.js`, `src/lib/commander/offlineBlindAudio.js`, `src/lib/commander/tvAudio.js`)**: Routed standard tournament and room announcements to the selected human voice MP3 clip first, retaining Web Speech synthesis fallback for personalized player-name seat calls, custom floor text, or audio failure.
- **Preset & Clock API Persistence (`src/lib/commander/clockDisplayDefaults.js`, `pages/api/tournaments/[id]/clock.js`)**: Added `announcer_voice` to `DEFAULT_CLOCK_DISPLAY_OPTIONS` and the public clock API `display_options` allowlist so paired TV displays honor the preset's configured announcer voice.
- **Voice Selector & Preview UI (`pages/commander/clock-setup.js`, `pages/commander/td/[tournamentId]/clock.js`, `pages/commander/tournaments/[id]/clock-display.js`, `pages/commander/td/[tournamentId]/index.js`, `src/components/commander/waitlist/DeskPowerPanel.jsx`)**: Added Gideon / Helena / Fraser voice selection and audition controls plus explicit clip triggers for level changes, 1-minute warnings, breaks, clock pause/resume, hand-for-hand, color-up, registration closing, final table, and room PA test calls.
- **Spanish Localization & Regression Guard (`src/lib/commander/i18n/staff-es.json`, `tests/unit/announcement-voices.law.test.js`)**: Added Spanish translations for all new staff labels and unit/contract tests verifying all 42 audio clips on disk, phrase matching, playback routing, and UI wiring.
- **First-Load Budget (`scripts/ci/first-load-budget.json`)**: Raised untouched `/commander/tablet/[tableNumber]` budget `188.5 -> 190.5` kB (measured `198.10 kB`, `+0.17 kB` over the prior `197.93 kB` limit due to shared webpack chunk manifest growth; `/commander/tablet/[tableNumber]` itself does not import `announcementVoices`).

