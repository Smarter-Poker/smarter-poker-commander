// The pacing of every Commander page that signed-out callers in a card room
// use on a timer, and the caps computed from it (LOAD-MODEL-CARD-ROOM-1,
// 2026-12-21). The pages import their timers from here and the routes import
// their caps from here, so a faster timer is a bigger cap in the same change.
// Load model: tests/unit/aCardRoomFullOfScreensIsNeverRefused.law.test.js.
import { CARD_ROOM_SCREENS, cardRoomLimit, perWindow, sharedRoomLimit } from './sharedAddressRoom.mjs';

const MINUTE = 60_000;

// ── TV pairing: /api/displays/pair poll ─────────────────────────────────────
// A TV waiting to be paired (pages/tv.js, GET ?code&device_id; and
// pages/commander/displays/pair.js, POST action "poll") asks every 3 s whether
// staff claimed it. Before: the GET poll was capped at LIMITS.auth (10 a
// minute) and the POST poll at LIMITS.read (120 a minute), both per address,
// so ONE waiting TV (21 polls a minute) was refused for up to 40 s of every
// minute and a room powering on six TVs together was refused outright.
// The poll is a guessing surface (a claimed, unredeemed 6-character code
// returns a credential), and the answer for "not claimed yet" is the same as
// for a wrong code, so wrong guesses cannot be counted apart: every poll is
// counted per address, at the pace of the room's screens. A correct guess also
// needs the code staff just claimed, before its own TV burns it on its next
// poll (at most one poll gap); 32^6 codes at 840 a minute is out of reach.
export const TV_PAIR_POLL_MS = 3000;
export const TV_PAIR_POLL_LIMIT = Object.freeze({ max: perWindow(TV_PAIR_POLL_MS), windowMs: MINUTE, scope: ':tv-pair-poll' });
export const TV_PAIR_POLL_ROOM = CARD_ROOM_SCREENS;
export const TV_PAIR_POLL_ROOM_LIMIT = sharedRoomLimit(TV_PAIR_POLL_LIMIT, TV_PAIR_POLL_ROOM);

// ── Public waiting list: /api/waitlist/venue/[venueId] ──────────────────────
// Read without credentials by every TV showing the waitlist, combined or
// promotions screen (src/hooks/usePublicWaitlistAccess.js, every 30 s; it
// sends no floor credential on purpose so the read never writes), and by
// players on smarter.poker's public waitlist and venue pages, which refetch on
// every room change. One reader's allowance stays LIMITS.read (120 a minute).
export const PUBLIC_WAITLIST_POLL_MS = 30_000;
export const PUBLIC_WAITLIST_LIMIT = Object.freeze({ max: 120, windowMs: MINUTE });
export const PUBLIC_WAITLIST_ROOM_LIMIT = cardRoomLimit({ screenGapMs: PUBLIC_WAITLIST_POLL_MS, personLimit: PUBLIC_WAITLIST_LIMIT });

// ── Public room feed: /api/public/embed-feed ────────────────────────────────
// Read without credentials by embed displays (pages/commander/displays/
// embed.js, every 20 s), desk displays (pages/commander/desk-display.js, every
// 30 s), the stream overlay's auto-detect (streamSettings AUTO_DETECT_RETRY_MS,
// 30 s) and, once per page load, the public tournament page and clock tiles.
export const EMBED_DISPLAY_POLL_MS = 20_000;
export const DESK_DISPLAY_POLL_MS = 30_000;
export const EMBED_FEED_SCREEN_GAP_MS = Math.min(EMBED_DISPLAY_POLL_MS, DESK_DISPLAY_POLL_MS);
export const EMBED_FEED_LIMIT = Object.freeze({ max: 120, windowMs: MINUTE });
export const EMBED_FEED_ROOM_LIMIT = cardRoomLimit({ screenGapMs: EMBED_FEED_SCREEN_GAP_MS, personLimit: EMBED_FEED_LIMIT });

// ── Member self check-in: /api/checkin/self ─────────────────────────────────
// A member's check-in page (pages/commander/check-in/[code].js) re-reads every
// 30 s and on room changes; one caller's allowance stays the route's 15 a
// minute. Before: 15 a minute per ADDRESS for everybody, the room's door
// kiosk included, so the sixth member on the house Wi-Fi was refused. Wrong
// card codes are still counted per room in Postgres (count only wrong
// guesses), unchanged.
export const CHECKIN_PAGE_POLL_MS = 30_000;
export const CHECKIN_LIMIT = Object.freeze({ max: 15, windowMs: MINUTE, scope: ':selfcheckin' });
export const CHECKIN_ROOM_LIMIT = sharedRoomLimit(CHECKIN_LIMIT);
