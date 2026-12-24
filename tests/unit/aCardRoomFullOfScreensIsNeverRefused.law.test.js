/**
 * LOAD-MODEL-CARD-ROOM-1 (2026-12-21) - law test. A request cap is proven
 * with a card room full of screens and players, never with one caller.
 * (Commander port of World Hub __tests__/many-players-at-full-pace-are-never-refused.law.test.mjs.)
 *
 * WHAT PEOPLE SAW: a TV waiting to be paired that took up to a minute to wake
 * after staff claimed it (its 3 s poll was capped at 10 a minute); wall
 * screens, dealer tablets and the public waiting list going blank with "Too
 * Many Requests" in a big room; the sixth member on the house Wi-Fi refused
 * at self check-in.
 *
 * THE CAUSE: src/lib/apiRateLimit.js counts a caller that proves nothing by
 * network address, at the route's cap, and every one of these caps was sized
 * for ONE caller. A card room is one address for all of its screens and
 * guests. Paired screens carried proof (a signed x-device-credential) that
 * the limiter never looked at. Relayed Home Games lookups were all counted on
 * smarter.poker's own address.
 *
 * HOW IT GOT IN: every cap was chosen, and every test proved it, with one
 * simulated caller; no cap file stated how many callers share an address.
 *
 * THE RULE, driven against the REAL limiter with a simulated clock:
 *   (a) 200 paired devices behind ONE address, each at a full one-device cap
 *       for five minutes: nobody is refused; a forged or tampered credential
 *       proves nothing and is counted by address as before;
 *   (b) for every route sized for a room, the room at its designed worst-case
 *       pace (every screen at the fastest screen timer, every person at their
 *       full allowance) is never refused, and one more caller IS refused, so
 *       the room cannot shrink or be overstated without this file changing;
 *   (c) the room at three times the pace IS refused, and a proven caller at
 *       three times one caller's pace IS refused;
 *   (d) a made-up Bearer per request never widens a room;
 *   (e) 200 people looking up club codes through smarter.poker's relay (one
 *       relay address) are counted on their own vouched addresses.
 * Plus wiring pins: each route applies the budget's cap, each page polls at
 * the budget's timer.
 *
 * Red on the old code: copy the changed sources aside, `git checkout --`
 * them, delete src/lib/requestPace/, run this file (it fails), copy back.
 */
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const REPO = resolve(__dirname, '../..');
const read = (rel) => readFileSync(join(REPO, rel), 'utf8');
const ENV = { COMMANDER_STAFF_SESSION_SECRET: 'law-fixture-staff-session-secret-0123456789', SUPABASE_JWT_SECRET: 'law-fixture-jwt-secret-0123456789abcdef' };
const saved = {};
// The simulated day. Passed in, never read from the wall clock.
const SIM_START = Date.UTC(2027, 0, 4, 20, 0, 0);
const SIMULATED_MS = 5 * 60_000;
const DEVICES = 200;

let limiter; let room; let budget; let device; let relay; let streamSettings;

beforeAll(async () => {
  for (const [k, v] of Object.entries(ENV)) { saved[k] = process.env[k]; process.env[k] = v; }
  limiter = await import('../../src/lib/apiRateLimit.js');
  room = await import('../../src/lib/requestPace/sharedAddressRoom.mjs');
  budget = await import('../../src/lib/requestPace/publicRoomBudget.mjs');
  device = await import('../../src/lib/commander/deviceCredential.js');
  relay = await import('../../src/lib/home-games/relayClientAddress.js');
  streamSettings = await import('../../src/lib/commander/streamSettings.js');
});
afterAll(() => {
  for (const k of Object.keys(ENV)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});
afterEach(() => { vi.useRealTimers(); });

// ── paces ───────────────────────────────────────────────────────────────────
const every = (gapMs) => ({ gapMs });
const upTo = (count, windowMs = 60_000) => ({ gapMs: Math.floor(windowMs / count) + 1 });
function timeline({ gapMs }, speed = 1) {
  const out = [];
  for (let i = 0; i * (gapMs / speed) < SIMULATED_MS; i += 1) out.push(Math.floor(i * (gapMs / speed)));
  return out;
}

let serial = 0;
const freshAddress = () => { serial += 1; return `203.0.${Math.floor(serial / 250) % 250}.${(serial % 250) + 1}`; };

/**
 * Drive every caller's calls in time order through `check` with a simulated
 * clock. callers: [{ pace, request: () => req }]. Returns the refusal count.
 */
function drive(callers, check, speed = 1) {
  vi.useFakeTimers({ toFake: ['Date'] });
  const offset = (serial += 1) * 7 * SIMULATED_MS; // every scenario on its own stretch of the day
  const events = [];
  callers.forEach((c, idx) => { for (const t of timeline(c.pace, speed)) events.push([t, idx]); });
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let refused = 0;
  for (const [t, idx] of events) {
    vi.setSystemTime(SIM_START + offset + t);
    if (!check(callers[idx].request())) refused += 1;
  }
  vi.useRealTimers();
  return refused;
}

const plain = (url, address, extra = {}) => ({ url, method: 'GET', headers: { 'x-real-ip': address, ...extra }, socket: {} });
const roomCheck = (caps) => (req) => {
  const counted = room.countedCaller(req, caps, limiter.provenCallerKey(req));
  return limiter.rateLimit(counted.request, counted.limit).ok;
};
function tvCredential(n, issuedAt) {
  return device.signDeviceCredential({ kind: 'tv', venue_id: '7', device_id: `tv-law${n}`, issued_at: issuedAt });
}

// ── the rooms ───────────────────────────────────────────────────────────────
// screenGapMs: the fastest timer a signed-out screen reads the route at;
// screens/people: the room the budget states. Every number comes from the
// budget's own exports.
const ROOMS = () => [
  {
    id: 'TV pairing poll', url: '/api/displays/pair',
    caps: { limit: budget.TV_PAIR_POLL_LIMIT, roomLimit: budget.TV_PAIR_POLL_ROOM_LIMIT },
    screenGapMs: budget.TV_PAIR_POLL_MS, screens: budget.TV_PAIR_POLL_ROOM, people: 0, person: budget.TV_PAIR_POLL_LIMIT,
  },
  {
    id: 'public waiting list', url: '/api/waitlist/venue/7',
    caps: { limit: budget.PUBLIC_WAITLIST_LIMIT, roomLimit: budget.PUBLIC_WAITLIST_ROOM_LIMIT },
    screenGapMs: budget.PUBLIC_WAITLIST_POLL_MS, screens: room.CARD_ROOM_SCREENS, people: room.SIGNED_OUT_ROOM_PEOPLE, person: budget.PUBLIC_WAITLIST_LIMIT,
  },
  {
    id: 'public room feed', url: '/api/public/embed-feed',
    caps: { limit: budget.EMBED_FEED_LIMIT, roomLimit: budget.EMBED_FEED_ROOM_LIMIT },
    screenGapMs: budget.EMBED_FEED_SCREEN_GAP_MS, screens: room.CARD_ROOM_SCREENS, people: room.SIGNED_OUT_ROOM_PEOPLE, person: budget.EMBED_FEED_LIMIT,
  },
  {
    id: 'member self check-in', url: '/api/checkin/self',
    caps: { limit: budget.CHECKIN_LIMIT, roomLimit: budget.CHECKIN_ROOM_LIMIT },
    screenGapMs: null, screens: 0, people: room.SIGNED_OUT_ROOM_PEOPLE, person: budget.CHECKIN_LIMIT,
  },
];

function roomCallers(r, address, { extraPeople = 0, extraScreens = 0 } = {}) {
  const callers = [];
  for (let i = 0; i < r.screens + extraScreens; i += 1) callers.push({ pace: every(r.screenGapMs), request: () => plain(r.url, address) });
  for (let i = 0; i < r.people + extraPeople; i += 1) callers.push({ pace: upTo(r.person.max), request: () => plain(r.url, address) });
  return callers;
}

describe('paired floor devices are counted by device (apiRateLimit item 7)', () => {
  it('200 paired TVs behind one address, each at a full one-device cap, are never refused', () => {
    const address = freshAddress();
    const cap = { max: 120, windowMs: 60_000 };
    const issued = SIM_START + (serial + 1) * 7 * SIMULATED_MS;
    const callers = Array.from({ length: DEVICES }, (_, n) => {
      const token = tvCredential(n, issued);
      return { pace: upTo(cap.max), request: () => plain('/api/displays/takeover', address, { 'x-device-credential': token }) };
    });
    expect(drive(callers, (req) => limiter.rateLimit(req, cap).ok)).toBe(0);
  });

  it('one paired TV at three times its cap IS refused', () => {
    const cap = { max: 120, windowMs: 60_000 };
    const token = tvCredential(9001, SIM_START + (serial + 1) * 7 * SIMULATED_MS);
    const address = freshAddress();
    const refused = drive([{ pace: upTo(cap.max), request: () => plain('/api/displays/takeover', address, { 'x-device-credential': token }) }],
      (req) => limiter.rateLimit(req, cap).ok, 3);
    expect(refused).toBeGreaterThan(0);
  });

  it('a tampered credential proves nothing: 200 of them behind one address are counted by that address', () => {
    const address = freshAddress();
    const cap = { max: 120, windowMs: 60_000 };
    const issued = SIM_START + (serial + 1) * 7 * SIMULATED_MS;
    const callers = Array.from({ length: DEVICES }, (_, n) => {
      const [payload] = tvCredential(n, issued).split('.');
      return { pace: upTo(cap.max), request: () => plain('/api/displays/takeover', address, { 'x-device-credential': `${payload}.forged` }) };
    });
    expect(drive(callers, (req) => limiter.rateLimit(req, cap).ok)).toBeGreaterThan(0);
  });

  it('provenCallerKey names a signed device and nothing made up', () => {
    const token = tvCredential(1, Date.now());
    expect(limiter.provenCallerKey(plain('/x', '1.1.1.1', { 'x-device-credential': token }))).toMatch(/^dev:tv:/);
    expect(limiter.provenCallerKey(plain('/x', '1.1.1.1', { 'x-device-credential': 'abc.def' }))).toBe(null);
    expect(limiter.provenCallerKey(plain('/x', '1.1.1.1', { authorization: 'Bearer made-up-token-made-up-token-made-up-token-made-up-token-0' }))).toBe(null);
  });
});

describe('every public route sized for a card room fits the room it states', () => {
  const ROOM_IDS = ['TV pairing poll', 'public waiting list', 'public room feed', 'member self check-in'];
  it('the list of rooms is the list this file names', () => { expect(ROOMS().map((r) => r.id)).toEqual(ROOM_IDS); });
  for (const id of ROOM_IDS) {
    const make = () => ROOMS().find((r) => r.id === id);
    it(`${id}: the room at its designed worst case is never refused`, () => {
      const r = make();
      expect(r.caps.roomLimit.max).toBe(r.screens * (r.screenGapMs ? room.perWindow(r.screenGapMs) : 0) + r.people * r.person.max);
      expect(drive(roomCallers(r, freshAddress()), roomCheck(r.caps))).toBe(0);
    });

    it(`${id}: one more caller than the room IS refused`, () => {
      const r = make();
      const more = r.people > 0 ? { extraPeople: 1 } : { extraScreens: 1 };
      expect(drive(roomCallers(r, freshAddress(), more), roomCheck(r.caps))).toBeGreaterThan(0);
    });

    it(`${id}: the room at three times the pace IS refused`, () => {
      const r = make();
      expect(drive(roomCallers(r, freshAddress()), roomCheck(r.caps), 3)).toBeGreaterThan(0);
    });

    it(`${id}: a proven device is counted alone, at one caller's cap`, () => {
      const r = make();
      const address = freshAddress();
      const token = tvCredential(5000 + serial, SIM_START + (serial + 1) * 7 * SIMULATED_MS);
      const one = [{ pace: upTo(r.person.max), request: () => plain(r.url, address, { 'x-device-credential': token }) }];
      expect(drive(one, roomCheck(r.caps))).toBe(0);
      const token3 = tvCredential(6000 + serial, SIM_START + (serial + 1) * 7 * SIMULATED_MS);
      const fast = [{ pace: upTo(r.person.max), request: () => plain(r.url, address, { 'x-device-credential': token3 }) }];
      expect(drive(fast, roomCheck(r.caps), 3)).toBeGreaterThan(0);
    });

    it(`${id}: a made-up Bearer per request never widens the room`, () => {
      const r = make();
      const address = freshAddress();
      let n = 0;
      const flood = [{ pace: every(Math.floor(60_000 / (r.caps.roomLimit.max + 1))), request: () => plain(r.url, address, { authorization: `Bearer ${'x'.repeat(70)}${(n += 1)}` }) }];
      expect(drive(flood, roomCheck(r.caps))).toBeGreaterThan(0);
    });
  }

  it('every screen of the public room feed polls no faster than the budget says', () => {
    expect(streamSettings.AUTO_DETECT_RETRY_MS).toBeGreaterThanOrEqual(budget.EMBED_FEED_SCREEN_GAP_MS);
  });
});

describe('Home Games lookups relayed by smarter.poker are counted on the caller', () => {
  it('200 people behind smarter.poker\'s one relay address, each at a full lookup allowance, are never refused', () => {
    const relayAddress = freshAddress();
    const cap = { max: 120, windowMs: 60_000 };
    const callers = Array.from({ length: DEVICES }, () => {
      const client = freshAddress();
      return {
        pace: upTo(cap.max),
        request: () => {
          const req = { url: '/api/home-games/join/ABC234', method: 'GET', query: { code: 'ABC234' }, socket: {}, headers: { 'x-real-ip': relayAddress } };
          req.headers[relay.RELAY_CLIENT_HEADER] = relay.signRelayClient({ address: client, code: 'ABC234', nowMs: Date.now() });
          return relay.requestAsRelayedClient(req);
        },
      };
    });
    expect(drive(callers, (req) => limiter.rateLimit(req, cap).ok)).toBe(0);
  });

  it('an unsigned relay claim is counted on the address this site sees, as before', () => {
    const relayAddress = freshAddress();
    const cap = { max: 120, windowMs: 60_000 };
    const callers = Array.from({ length: 2 }, () => ({
      pace: upTo(cap.max),
      request: () => relay.requestAsRelayedClient({ url: '/api/home-games/join/ABC234', method: 'GET', query: { code: 'ABC234' }, socket: {}, headers: { 'x-real-ip': relayAddress, [relay.RELAY_CLIENT_HEADER]: 'v1.1.AAAA.' + '0'.repeat(64) } }),
    }));
    expect(drive(callers, (req) => limiter.rateLimit(req, cap).ok)).toBeGreaterThan(0);
  });
});

describe('wiring: the routes apply the budget caps and the pages poll at the budget timers', () => {
  const pins = [
    ['pages/api/displays/pair.js', /TV_PAIR_POLL_LIMIT[\s\S]*TV_PAIR_POLL_ROOM_LIMIT/],
    ['pages/api/displays/pair.js', /action === 'poll' \? !applyTvPairPollLimit/],
    ['pages/api/waitlist/venue/[venueId].js', /countedCaller\(req, \{ limit: PUBLIC_WAITLIST_LIMIT, roomLimit: PUBLIC_WAITLIST_ROOM_LIMIT \}/],
    ['pages/api/public/embed-feed.js', /countedCaller\(req, \{ limit: EMBED_FEED_LIMIT, roomLimit: EMBED_FEED_ROOM_LIMIT \}/],
    ['pages/api/checkin/self.js', /countedCaller\(req, \{ limit: CHECKIN_LIMIT, roomLimit: CHECKIN_ROOM_LIMIT \}/],
    ['pages/api/home-games/join/[code].js', /applyRateLimit\(requestAsRelayedClient\(req\), res, LIMITS\.read\)/],
    ['pages/tv.js', /setInterval\(pollClaim, TV_PAIR_POLL_MS\)/],
    ['pages/commander/displays/pair.js', /const POLL_INTERVAL_MS = TV_PAIR_POLL_MS;/],
    ['src/hooks/usePublicWaitlistAccess.js', /setInterval\(refresh, PUBLIC_WAITLIST_POLL_MS\)/],
    ['pages/commander/displays/embed.js', /const POLL_INTERVAL_MS = EMBED_DISPLAY_POLL_MS;/],
    ['pages/commander/desk-display.js', /const STATUS_POLL_MS = DESK_DISPLAY_POLL_MS;/],
    ['pages/commander/check-in/[code].js', /setInterval\(\(\) => fetchMember\(ctrl\.signal\), CHECKIN_PAGE_POLL_MS\)/],
  ];
  for (const [file, pattern] of pins) {
    it(`${file} is wired to the budget`, () => { expect(read(file)).toMatch(pattern); });
  }
  it('no public pairing poll is capped at the sign-in cap any more', () => {
    expect(read('pages/api/displays/pair.js')).not.toMatch(/device_id !== undefined\) \{\s*if \(!applyRateLimit\(req, res, LIMITS\.auth\)\)/);
  });
});
