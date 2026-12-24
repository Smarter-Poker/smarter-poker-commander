// Signed-out callers who share one network address: a card room's wall
// screens and the players on its guest Wi-Fi, or a home game on one
// connection. One source for every Commander route that signed-out callers
// use at a designed pace. Imports nothing, so pages and routes can both load it.
//
// LOAD-MODEL-CARD-ROOM-1 (2026-12-21), the Commander port of World Hub
// LOAD-MODEL-MANY-PLAYERS-1 (src/lib/requestPace/sharedAddressRoom.mjs there).
// Root cause: src/lib/apiRateLimit.js counts a caller that proves nothing by
// network address alone, at the route's cap, and every public cap here was
// sized for ONE caller. A card room is one address for every unpaired TV,
// every embed or desk display and every player reading the board on the
// house Wi-Fi, so the second screen (or the sixth phone) using the page
// exactly as built was refused. The caps were sized when the only caller
// anyone pictured was one person on their own connection.
//
// The fix: such a route states its room, and its cap for a caller that is
// not proven is computed from the client's own pacing times the room. A
// proven caller (staff session, paired device credential, verified platform
// sign-in; apiRateLimit.js provenCallerKey) keeps the one-caller cap, counted
// by who it is, so one caller going three times the designed pace is still
// refused.

/**
 * How many signed-out PEOPLE behind one address a public route is sized for:
 * a home-game table and a few more on one connection. The same number World
 * Hub uses, so "a room" means the same thing on both sites. Signed-in players
 * are counted by account and never by this room.
 */
export const SIGNED_OUT_ROOM_PEOPLE = 10;

/**
 * How many signed-out SCREENS one card room runs behind its address: wall TVs
 * not yet paired (or reading a public feed without their credential), embed
 * and desk displays and a stream PC. A large room runs 20 to 40 screens;
 * 40 is the top of that (decided 2026-12-21). Paired screens are counted by
 * device (apiRateLimit.js item 7) and never by this room.
 */
export const CARD_ROOM_SCREENS = 40;

/** The most calls a timer `gapMs` apart can put into one window: the window is closed at both ends. */
export function perWindow(gapMs, windowMs = 60_000) {
    return Math.floor(windowMs / gapMs) + 1;
}

/** A cap for a room: one caller's cap times the number of callers. */
export function sharedRoomLimit(personLimit, people = SIGNED_OUT_ROOM_PEOPLE) {
    return Object.freeze({ ...personLimit, max: personLimit.max * people });
}

/**
 * A card room's cap: every screen at the fastest screen timer, plus a room of
 * signed-out people each at their own allowance.
 */
export function cardRoomLimit({ screenGapMs, personLimit, screens = CARD_ROOM_SCREENS, people = SIGNED_OUT_ROOM_PEOPLE }) {
    const windowMs = personLimit.windowMs || 60_000;
    return Object.freeze({
        ...personLimit,
        max: screens * perWindow(screenGapMs, windowMs) + people * personLimit.max,
    });
}

/**
 * Which request and which cap the limiter should count this caller under.
 * `proven` is provenCallerKey(req): a proven caller is counted by who it is at
 * the one-caller `limit`. Anyone else is counted by network address at the
 * room cap, with the Authorization header left out of what the limiter sees:
 * a token that proves nothing must not open a counter of its own (or the
 * address headroom the limiter gives a token), or a made-up token per request
 * would multiply the room cap. The handler itself still sees the real request.
 */
export function countedCaller(req, { limit, roomLimit }, proven) {
    if (proven || !roomLimit) return { request: req, limit };
    const { authorization: _ignored, Authorization: _ignoredToo, ...headers } = req?.headers || {};
    const request = Object.create(req);
    request.headers = headers;
    return { request, limit: roomLimit };
}
