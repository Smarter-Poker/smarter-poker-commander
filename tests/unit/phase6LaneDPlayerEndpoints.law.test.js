/**
 * Phase 6 Lane D — Player Ecosystem Endpoints Law Suite (P6-14 through P6-18)
 *
 * Verifies:
 *   - P6-14: `/api/public/league-career` career earnings + Hall of Fame + seasons payload (zero PII / zero avatars).
 *   - P6-15: `/api/public/calendar-feed` strict RFC 5545 iCalendar output (CRLF `\r\n`, text escaping, UTC timestamps, `Cache-Control: public, max-age=300`).
 *   - P6-16: `/api/waitlist/ack-call` Bearer auth (401), strict ownership (`player_id === user.id`, 403), and idempotent `webpush_ack_at` stamp (200).
 *   - P6-17: RFID broadcast stream embargo safety (`embargo_until > now` never returned or leaked across `/api/hands/game/[gameId]`, `/api/hands/[handId]`, and `/api/hands/sessions`).
 *   - P6-18: `/api/public/express-preregister` Bearer auth (401), idempotent existing member pass return (200), new member creation using ONLY verified `commander-schema-manifest.json` columns (201), and valid Cage/Kiosk-scannable `CMD-<venueId>-<hex>` QR code.
 */
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key-phase6-lane-d';
process.env.COMMANDER_STAFF_SESSION_SECRET = process.env.COMMANDER_STAFF_SESSION_SECRET || 'unit-test-staff-session-secret-0123456789abcdef';

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

let mockSb = null;

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: vi.fn(() => mockSb),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => mockSb),
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: vi.fn(() => true),
  LIMITS: { read: 'read', write: 'write', auth: 'auth' },
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

import calendarFeedHandler, {
  escapeIcsText,
  formatIcsUtcTimestamp,
  buildPublicCalendarIcs,
} from '../../pages/api/public/calendar-feed';
import ackCallHandler from '../../pages/api/waitlist/ack-call';
import expressPreregisterHandler, {
  validateExpressPreregisterInput,
} from '../../pages/api/public/express-preregister';
import gameHandsHandler from '../../pages/api/hands/game/[gameId]';
import singleHandHandler from '../../pages/api/hands/[handId]/index';
import handSessionsHandler from '../../pages/api/hands/sessions';
import {
  extractHandEmbargoUntil,
  isRfidHandEmbargoCleared,
  extractEmbargoClearedShowdownCards,
} from '../../src/lib/commander/rfidHandEmbargo';
import { buildAllTimeVenueLeaderboard } from '../../src/lib/commander/leaguePhase7';
import { publicCareerRow, publicHallOfFameRow } from '../../pages/api/public/league-career';
import { parseScanPayload, assertCardMatchesVenue } from '../../src/lib/commander/memberQrLookup';

const ROOT = join(__dirname, '..', '..');
const MANIFEST = JSON.parse(
  readFileSync(join(ROOT, 'scripts/ci/commander-schema-manifest.json'), 'utf8')
);
const MANIFEST_TABLES = MANIFEST.tables || MANIFEST;

function createMockRes() {
  const headers = {};
  const res = {
    statusCode: 200,
    headers,
    headersSent: false,
    body: undefined,
    ended: false,
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v;
      return res;
    },
    getHeader(k) {
      return headers[String(k).toLowerCase()];
    },
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(payload) {
      res.body = payload;
      res.headersSent = true;
      return res;
    },
    send(payload) {
      res.body = payload;
      res.headersSent = true;
      return res;
    },
    end(payload) {
      if (payload !== undefined) res.body = payload;
      res.ended = true;
      res.headersSent = true;
      return res;
    },
  };
  return res;
}

/**
 * Fluent chainable PostgREST table builder for deterministic handler testing.
 */
function makeQueryChain(result) {
  const chain = {
    select: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    neq: vi.fn(() => chain),
    in: vi.fn(() => chain),
    is: vi.fn(() => chain),
    gte: vi.fn(() => chain),
    lte: vi.fn(() => chain),
    lt: vi.fn(() => chain),
    ilike: vi.fn(() => chain),
    or: vi.fn(() => chain),
    order: vi.fn(() => chain),
    limit: vi.fn(() => chain),
    range: vi.fn(() => chain),
    maybeSingle: vi.fn(async () => result),
    single: vi.fn(async () => result),
    then: (onFulfilled, onRejected) => Promise.resolve(result).then(onFulfilled, onRejected),
  };
  return chain;
}

describe('P6-14 — All-Time League Career Earnings & Hall of Fame Contract', () => {
  it('aggregates career_earnings alongside points, titles, final tables, and formats zero-PII Hall of Fame rows', () => {
    const rows = buildAllTimeVenueLeaderboard({
      standingRows: [
        {
          league_id: 'lg-1',
          player_key: 'p:u1',
          player_name: 'Daniel Negreanu',
          points: 620,
          events_played: 12,
          wins: 3,
          cashes: 7,
          earnings: 4200,
          final_tables: 5,
          knockouts: 14,
        },
        {
          league_id: 'lg-2',
          player_key: 'p:u1',
          player_name: 'Daniel Negreanu',
          points: 480,
          events_played: 10,
          wins: 2,
          cashes: 5,
          earnings: 3300,
          final_tables: 4,
          knockouts: 9,
        },
      ],
      hallOfFame: [
        {
          id: 'hof-1',
          league_id: 'lg-1',
          league_name: 'Texas Tuesday Tour',
          season_label: 'Fall 2026',
          champion_key: 'p:u1',
          champion_name: 'Daniel Negreanu',
          points: 620,
          prize_won: 5000,
          podium: [
            { place: 1, player_name: 'Daniel Negreanu', points: 620, prize: 5000 },
            { place: 2, player_name: 'Phil Ivey', points: 540, prize: 2500 },
          ],
          archived_at: '2026-12-01T00:00:00.000Z',
        },
      ],
      shortNameFn: (n) => {
        const parts = String(n || '').trim().split(/\s+/);
        return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : parts[0];
      },
    });

    expect(rows).toHaveLength(1);
    const pubRow = publicCareerRow(rows[0]);
    expect(pubRow.player_name).toBe('Daniel N.');
    expect(pubRow.career_points).toBe(1100);
    expect(pubRow.career_earnings).toBe(7500);
    expect(pubRow.earnings).toBe(7500);
    expect(pubRow.career_final_tables).toBe(9);
    expect(pubRow.titles).toBe(1);

    const hof = publicHallOfFameRow({
      id: 'hof-1',
      league_id: 'lg-1',
      league_name: 'Texas Tuesday Tour',
      season_label: 'Fall 2026',
      champion_name: 'Daniel Negreanu',
      points: 620,
      prize_won: 5000,
      podium: [{ place: 1, player_name: 'Daniel Negreanu', points: 620, prize: 5000 }],
      archived_at: '2026-12-01T00:00:00.000Z',
    });
    expect(hof.champion_name).toBe('Daniel N.');
    expect(hof.podium[0].player_name).toBe('Daniel N.');
    expect(hof.prize_won).toBe(5000);
  });
});

describe('P6-15 — RFC 5545 Public Calendar Feed (.ics)', () => {
  it('escapes commas, semicolons, backslashes, and newlines and uses strict CRLF line endings', () => {
    expect(escapeIcsText(' Lodge, Austin; Room #1\nDoors Open 6:00 PM\\Sharp')).toBe(
      ' Lodge\\, Austin\\; Room #1\\nDoors Open 6:00 PM\\\\Sharp'
    );
    expect(formatIcsUtcTimestamp('2026-12-30T19:30:00.000Z')).toBe('20261230T193000Z');

    const ics = buildPublicCalendarIcs({
      calendarName: 'Lodge Card Club, Austin; Schedule',
      now: new Date('2026-12-28T12:00:00.000Z'),
      events: [
        {
          uid: 'tournament-1111@commander.smarter.poker',
          start: '2026-12-30T19:00:00.000Z',
          summary: '$50,000 GTD Monster Stack; Day 1A',
          location: 'Lodge Card Club, Round Rock, TX',
          description: 'Buy-In: $300 + $40\nLate Reg Level 9',
          url: 'https://smarter.poker/hub/commander/tournament-hub?id=1111',
        },
      ],
    });

    expect(ics.endsWith('\r\n')).toBe(true);
    // Every line break must be CRLF (\r\n), never bare \n
    const strippedCrlf = ics.replace(/\r\n/g, '');
    expect(strippedCrlf.includes('\n')).toBe(false);
    expect(ics).toContain('BEGIN:VCALENDAR\r\n');
    expect(ics).toContain('VERSION:2.0\r\n');
    expect(ics).toContain('BEGIN:VEVENT\r\n');
    expect(ics).toContain('SUMMARY:$50\\,000 GTD Monster Stack\\; Day 1A\r\n');
    expect(ics).toContain('LOCATION:Lodge Card Club\\, Round Rock\\, TX\r\n');
    expect(ics).toContain('DESCRIPTION:Buy-In: $300 + $40\\nLate Reg Level 9\r\n');
    expect(ics).toContain('END:VEVENT\r\nEND:VCALENDAR\r\n');
  });

  it('serves venue_id and tournament_id .ics feeds with Content-Type text/calendar and Cache-Control max-age=300', async () => {
    const tid = '11111111-2222-3333-4444-555555555555';
    mockSb = {
      from: vi.fn((table) => {
        if (table === 'poker_venues') {
          return makeQueryChain({
            data: {
              id: 1996,
              name: 'Texas Card House, Austin',
              address: '13376 Research Blvd',
              city: 'Austin',
              state: 'TX',
              is_active: true,
              is_suppressed: false,
            },
            error: null,
          });
        }
        if (table === 'commander_tournaments') {
          return makeQueryChain({
            data: [
              {
                id: tid,
                venue_id: 1996,
                name: 'Nightly $15,000 GTD; Bounty',
                description: 'Doors Open Early, 20m Levels',
                scheduled_start: '2026-12-29T01:00:00.000Z',
                buyin_amount: 200,
                buyin_fee: 30,
                guaranteed_pool: 15000,
                tournament_type: 'bounty',
                variant: 'nlh',
                status: 'scheduled',
              },
            ],
            error: null,
          });
        }
        return makeQueryChain({ data: null, error: null });
      }),
    };

    // 400 when missing params
    const badRes = createMockRes();
    await calendarFeedHandler({ method: 'GET', query: {}, headers: {} }, badRes);
    expect(badRes.statusCode).toBe(400);

    // 200 RFC 5545 feed for venue_id
    const okRes = createMockRes();
    await calendarFeedHandler({ method: 'GET', query: { venue_id: '1996' }, headers: {} }, okRes);
    expect(okRes.statusCode).toBe(200);
    expect(okRes.getHeader('content-type')).toBe('text/calendar; charset=utf-8');
    expect(okRes.getHeader('cache-control')).toBe('public, max-age=300');
    expect(String(okRes.body)).toContain('BEGIN:VCALENDAR\r\n');
    expect(String(okRes.body)).toContain('SUMMARY:Nightly $15\\,000 GTD\\; Bounty\r\n');
    expect(String(okRes.body)).toContain(`UID:venue-1996-tournament-${tid}@commander.smarter.poker\r\n`);
  });
});

describe('P6-16 — Authenticated Waitlist Seat-Call Seen Receipt (/api/waitlist/ack-call)', () => {
  beforeEach(() => {
    mockSb = null;
  });

  it('returns 401 when unauthenticated, 403 when waitlist row belongs to another user, and 200 idempotently on valid owner', async () => {
    let storedRow = {
      id: 'wl-entry-101',
      venue_id: 1996,
      player_id: 'user-owner-1',
      status: 'called',
      webpush_ack_at: null,
      sms_failover_due_at: '2026-12-28T16:00:00.000Z',
    };
    let updateCalls = 0;

    mockSb = {
      auth: {
        getUser: vi.fn(async (tok) => {
          if (tok === 'valid-owner-jwt') return { data: { user: { id: 'user-owner-1' } }, error: null };
          if (tok === 'attacker-jwt') return { data: { user: { id: 'user-attacker-9' } }, error: null };
          return { data: { user: null }, error: new Error('Invalid JWT') };
        }),
      },
      from: vi.fn((table) => {
        expect(table).toBe('commander_waitlist');
        const builder = {
          select: vi.fn((cols) => {
            for (const col of String(cols).split(',').map((c) => c.trim())) {
              expect(MANIFEST_TABLES.commander_waitlist).toHaveProperty(col);
            }
            return builder;
          }),
          eq: vi.fn(() => builder),
          is: vi.fn(() => builder),
          order: vi.fn(() => builder),
          limit: vi.fn(() => builder),
          maybeSingle: vi.fn(async () => ({ data: { ...storedRow }, error: null })),
          update: vi.fn((patch) => {
            updateCalls += 1;
            for (const col of Object.keys(patch)) {
              expect(MANIFEST_TABLES.commander_waitlist).toHaveProperty(col);
            }
            storedRow = { ...storedRow, ...patch };
            return makeQueryChain({ data: { ...storedRow }, error: null });
          }),
        };
        return builder;
      }),
    };

    // 1. 401 when missing Bearer token
    const res401 = createMockRes();
    await ackCallHandler({ method: 'POST', headers: {}, body: { waitlist_id: 'wl-entry-101' } }, res401);
    expect(res401.statusCode).toBe(401);

    // 2. 403 when authenticated as different user
    const res403 = createMockRes();
    await ackCallHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer attacker-jwt' },
        body: { waitlist_id: 'wl-entry-101' },
      },
      res403
    );
    expect(res403.statusCode).toBe(403);
    expect(updateCalls).toBe(0);

    // 3. 200 first acknowledgment stamps webpush_ack_at and clears sms_failover_due_at
    const resFirst = createMockRes();
    await ackCallHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer valid-owner-jwt' },
        body: { waitlist_id: 'wl-entry-101', venue_id: 1996 },
      },
      resFirst
    );
    expect(resFirst.statusCode).toBe(200);
    expect(resFirst.body.success).toBe(true);
    expect(resFirst.body.data.already_acknowledged).toBe(false);
    const firstTimestamp = resFirst.body.data.webpush_ack_at;
    expect(typeof firstTimestamp).toBe('string');
    expect(storedRow.sms_failover_due_at).toBe(null);
    expect(updateCalls).toBe(1);

    // 4. 200 repeat call is strictly idempotent: preserves original timestamp without issuing another DB update
    const resRepeat = createMockRes();
    await ackCallHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer valid-owner-jwt' },
        body: { waitlist_id: 'wl-entry-101', venue_id: 1996 },
      },
      resRepeat
    );
    expect(resRepeat.statusCode).toBe(200);
    expect(resRepeat.body.data.already_acknowledged).toBe(true);
    expect(resRepeat.body.data.webpush_ack_at).toBe(firstTimestamp);
    expect(updateCalls).toBe(1);
  });
});

describe('P6-17 — RFID Stream Hand Embargo Safety (embargo_until > now NEVER returned)', () => {
  it('blocks un-elapsed and malformed RFID embargo timestamps while allowing elapsed stream hands', () => {
    const nowMs = Date.parse('2026-12-28T18:00:00.000Z');
    const futureHand = {
      id: 'h-future',
      rfid_captured: true,
      player_cards: {
        source: 'pokergfx_rfid',
        embargo_until: '2026-12-28T18:10:00.000Z',
        seats: [{ seat: 1, cards: ['As', 'Ks'], shown: true, email: 'leak@example.com' }],
      },
    };
    const elapsedHand = {
      id: 'h-elapsed',
      rfid_captured: true,
      player_cards: {
        source: 'pokergfx_rfid',
        embargo_until: '2026-12-28T17:55:00.000Z',
        seats: [
          { seat: 1, cards: ['As', 'Ks'], shown: true, email: 'secret@example.com', player_id: 'u-1' },
          { seat: 2, cards: ['7d', '2c'], folded: true },
        ],
      },
    };
    const corruptedEmbargoHand = {
      id: 'h-corrupt',
      rfid_captured: true,
      player_cards: { embargo_until: 'not-a-timestamp' },
    };

    expect(extractHandEmbargoUntil(futureHand)).toBe('2026-12-28T18:10:00.000Z');
    expect(isRfidHandEmbargoCleared(futureHand, nowMs)).toBe(false);
    expect(extractEmbargoClearedShowdownCards(futureHand, nowMs)).toEqual([]);
    expect(isRfidHandEmbargoCleared(corruptedEmbargoHand, nowMs)).toBe(false);

    expect(isRfidHandEmbargoCleared(elapsedHand, nowMs)).toBe(true);
    const showdown = extractEmbargoClearedShowdownCards(elapsedHand, nowMs);
    expect(showdown).toEqual([{ seat: 1, cards: ['As', 'Ks'], shown: true }]);
  });

  it('never leaks embargo_until > now hands in /api/hands/game/[gameId], /api/hands/[handId], or /api/hands/sessions', async () => {
    const futureIso = new Date(Date.now() + 10 * 60_000).toISOString();
    const pastIso = new Date(Date.now() - 10 * 60_000).toISOString();

    const embargoedHand = {
      id: 'hand-under-embargo',
      game_id: 'game-1',
      venue_id: 1996,
      hand_number: 42,
      rfid_captured: true,
      board: ['Ah', 'Kd', 'Qs', 'Jc', 'Th'],
      pot_size: 1200,
      player_seat_map: { 'player-1': 1 },
      player_cards: {
        source: 'pokergfx_rfid',
        embargo_until: futureIso,
        seats: [{ seat: 1, cards: ['As', 'Ks'], shown: true }],
      },
      winners: [{ seat: 1, player_id: 'player-1', hand_name: 'Royal Flush', shown: true }],
      created_at: new Date().toISOString(),
    };

    const releasedHand = {
      id: 'hand-embargo-cleared',
      game_id: 'game-1',
      venue_id: 1996,
      hand_number: 41,
      rfid_captured: true,
      board: ['2c', '7d', '9s', 'Jh', 'Qd'],
      pot_size: 450,
      player_seat_map: { 'player-1': 1 },
      player_cards: {
        source: 'pokergfx_rfid',
        embargo_until: pastIso,
        seats: [{ seat: 1, cards: ['Qc', 'Qh'], shown: true }],
      },
      winners: [{ seat: 1, player_id: 'player-1', hand_name: 'Three Queens', shown: true }],
      created_at: pastIso,
    };

    mockSb = {
      auth: {
        getUser: vi.fn(async () => ({ data: { user: { id: 'player-1' } }, error: null })),
      },
      from: vi.fn((table) => {
        if (table === 'commander_games') {
          return makeQueryChain({
            data: {
              id: 'game-1',
              game_type: 'NLH',
              stakes: '$2/$5',
              status: 'closed',
              started_at: pastIso,
              ended_at: new Date().toISOString(),
              commander_tables: { id: 'tbl-1', table_number: 1, venue_id: 1996, poker_venues: { id: 1996, name: 'Lodge' } },
            },
            error: null,
          });
        }
        if (table === 'commander_hand_history') {
          const chain = makeQueryChain({ data: [embargoedHand, releasedHand], error: null });
          chain.maybeSingle = vi.fn(async () => ({ data: embargoedHand, error: null }));
          return chain;
        }
        if (table === 'commander_seats') {
          return makeQueryChain({ data: [{ game_id: 'game-1' }], count: 1, error: null });
        }
        if (table === 'commander_staff') {
          return makeQueryChain({ data: [], error: null });
        }
        if (table === 'poker_venues') {
          return makeQueryChain({ data: { id: 1996, claimed_by: 'other-owner', primary_contact_id: null }, error: null });
        }
        if (table === 'commander_members') {
          return makeQueryChain({ data: [], error: null });
        }
        return makeQueryChain({ data: [], error: null });
      }),
    };

    // 1. /api/hands/game/[gameId]?source=rfid returns ONLY the embargo-cleared hand (never hand #42)
    const gameRes = createMockRes();
    await gameHandsHandler(
      {
        method: 'GET',
        query: { gameId: 'game-1', source: 'rfid' },
        headers: { authorization: 'Bearer valid-jwt' },
      },
      gameRes
    );
    expect(gameRes.statusCode).toBe(200);
    expect(gameRes.body.data.hands).toHaveLength(1);
    expect(gameRes.body.data.hands[0].id).toBe('hand-embargo-cleared');
    expect(gameRes.body.data.hands[0].rfid_captured).toBe(true);
    expect(gameRes.body.data.hands[0].has_showdown_cards).toBe(true);

    // 2. /api/hands/[handId] returns 403 RFID_EMBARGO_ACTIVE when querying an un-elapsed RFID hand directly
    const detailRes = createMockRes();
    await singleHandHandler(
      {
        method: 'GET',
        query: { handId: 'hand-under-embargo' },
        headers: { authorization: 'Bearer valid-jwt' },
      },
      detailRes
    );
    expect(detailRes.statusCode).toBe(403);
    expect(detailRes.body.error.code).toBe('RFID_EMBARGO_ACTIVE');

    // 3. /api/hands/sessions counts ONLY embargo-cleared hands
    mockSb.from = vi.fn((table) => {
      if (table === 'commander_seats') return makeQueryChain({ data: [{ game_id: 'game-1' }], error: null });
      if (table === 'commander_games') {
        return makeQueryChain({
          data: [
            {
              id: 'game-1',
              game_type: 'NLH',
              stakes: '$2/$5',
              started_at: pastIso,
              ended_at: new Date().toISOString(),
              commander_tables: { id: 'tbl-1', table_number: 1, venue_id: 1996, poker_venues: { id: 1996, name: 'Lodge' } },
            },
          ],
          error: null,
        });
      }
      if (table === 'commander_hand_history') {
        return makeQueryChain({ data: [embargoedHand, releasedHand], error: null });
      }
      return makeQueryChain({ data: [], error: null });
    });
    const sessRes = createMockRes();
    await handSessionsHandler(
      {
        method: 'GET',
        query: { source: 'rfid' },
        headers: { authorization: 'Bearer valid-jwt' },
      },
      sessRes
    );
    expect(sessRes.statusCode).toBe(200);
    expect(sessRes.body.data.sessions).toHaveLength(1);
    expect(sessRes.body.data.sessions[0].hands_played).toBe(1);
    expect(sessRes.body.data.sessions[0].rfid_hands_count).toBe(1);
  });
});

describe('P6-18 — First-Visit Express Door Pre-Registration & Check-In QR Pass', () => {
  beforeEach(() => {
    mockSb = null;
  });

  it('validates input fields and house rules consent cleanly', () => {
    expect(validateExpressPreregisterInput({ first_name: 'Jane', last_name: 'Doe', phone: '5125550199', house_rules_accepted: false }, 'jane@example.com').ok).toBe(false);
    const ok = validateExpressPreregisterInput(
      { first_name: 'Jane', last_name: 'Doe', phone: '(512) 555-0199', house_rules_accepted: true },
      'Jane@Example.com'
    );
    expect(ok.ok).toBe(true);
    expect(ok.value).toEqual({
      first_name: 'Jane',
      last_name: 'Doe',
      phone: '5125550199',
      email: 'jane@example.com',
    });
  });

  it('enforces 401 unauthenticated, creates member using ONLY real schema manifest columns on first visit, and returns existing member idempotently', async () => {
    let insertedMember = null;
    let insertCount = 0;

    mockSb = {
      auth: {
        getUser: vi.fn(async (tok) => {
          if (tok === 'player-jwt-1') {
            return { data: { user: { id: '11111111-1111-4111-8111-111111111111', email: 'alex@smarter.poker' } }, error: null };
          }
          return { data: { user: null }, error: new Error('Unauthorized') };
        }),
      },
      from: vi.fn((table) => {
        expect(MANIFEST_TABLES).toHaveProperty(table);

        if (table === 'poker_venues') {
          return makeQueryChain({
            data: {
              id: 1996,
              name: 'Lodge Card Club',
              city: 'Round Rock',
              state: 'TX',
              venue_type: 'poker_club',
              commander_enabled: true,
              is_active: true,
              is_suppressed: false,
              canonical_venue_id: null,
            },
            error: null,
          });
        }

        if (table === 'commander_self_exclusions') {
          return makeQueryChain({ data: [], error: null });
        }

        if (table === 'commander_members') {
          const state = { filters: {}, isCount: false };
          const chain = {
            select: vi.fn((cols, opts) => {
              for (const rawCol of String(cols).split(',').map((c) => c.trim())) {
                if (rawCol && rawCol !== '*') {
                  expect(MANIFEST_TABLES.commander_members).toHaveProperty(rawCol);
                }
              }
              if (opts?.head) state.isCount = true;
              return chain;
            }),
            eq: vi.fn((col, val) => {
              expect(MANIFEST_TABLES.commander_members).toHaveProperty(col);
              state.filters[col] = val;
              return chain;
            }),
            ilike: vi.fn((col, val) => {
              expect(MANIFEST_TABLES.commander_members).toHaveProperty(col);
              state.filters[`ilike:${col}`] = val;
              return chain;
            }),
            order: vi.fn(() => chain),
            limit: vi.fn(() => chain),
            insert: vi.fn((payload) => {
              insertCount += 1;
              // Every single inserted column MUST exist in commander-schema-manifest.json
              for (const col of Object.keys(payload)) {
                expect(
                  MANIFEST_TABLES.commander_members,
                  `Unmanifested commander_members column: ${col}`
                ).toHaveProperty(col);
              }
              insertedMember = {
                id: '22222222-2222-4222-8222-222222222222',
                card_version: 1,
                created_at: '2026-12-28T16:00:00.000Z',
                ...payload,
              };
              return makeQueryChain({ data: insertedMember, error: null });
            }),
            maybeSingle: vi.fn(async () => ({ data: insertedMember, error: null })),
            then: (onFulfilled, onRejected) => {
              if (state.isCount) {
                return Promise.resolve({ count: 41, error: null }).then(onFulfilled, onRejected);
              }
              if (state.filters.user_id) {
                return Promise.resolve({
                  data: insertedMember ? [insertedMember] : [],
                  error: null,
                }).then(onFulfilled, onRejected);
              }
              return Promise.resolve({ data: [], error: null }).then(onFulfilled, onRejected);
            },
          };
          return chain;
        }

        return makeQueryChain({ data: null, error: null });
      }),
    };

    // 1. 401 when unauthenticated
    const res401 = createMockRes();
    await expressPreregisterHandler(
      { method: 'POST', headers: {}, body: { venue_id: 1996 } },
      res401
    );
    expect(res401.statusCode).toBe(401);

    // 2. 201 on first visit creates pre-populated member with valid CMD-<venueId>-<hex> QR & LODG-00042 member_number
    const resCreate = createMockRes();
    await expressPreregisterHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer player-jwt-1' },
        body: {
          venue_id: 1996,
          first_name: 'Alex',
          last_name: 'Mercer',
          phone: '512-555-0144',
          email: 'alex@smarter.poker',
          house_rules_accepted: true,
        },
      },
      resCreate
    );
    expect(resCreate.statusCode).toBe(201);
    expect(resCreate.body.success).toBe(true);
    expect(resCreate.body.data.already_registered).toBe(false);
    expect(resCreate.body.data.member_number).toBe('LODG-00042');
    expect(resCreate.body.data.qr_code).toMatch(/^CMD-1996-[0-9a-f]{8}$/i);
    // Verify Cage/Kiosk QR parser accepts the generated QR code for venue 1996 and rejects cross-venue
    const parsedQr = parseScanPayload(resCreate.body.data.qr_code);
    expect(parsedQr).toBe(resCreate.body.data.qr_code);
    expect(assertCardMatchesVenue(parsedQr, 1996)).toBeNull();
    expect(assertCardMatchesVenue(parsedQr, 9999)?.code).toBe('CARD_OTHER_VENUE');
    expect(insertCount).toBe(1);

    // 3. 200 idempotent return on repeat POST for same venue_id + user_id (zero duplicate rows created)
    const resRepeat = createMockRes();
    await expressPreregisterHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer player-jwt-1' },
        body: {
          venue_id: 1996,
          first_name: 'Alex',
          last_name: 'Mercer',
          phone: '512-555-0144',
          house_rules_accepted: true,
        },
      },
      resRepeat
    );
    expect(resRepeat.statusCode).toBe(200);
    expect(resRepeat.body.data.already_registered).toBe(true);
    expect(resRepeat.body.data.qr_code).toBe(resCreate.body.data.qr_code);
    expect(resRepeat.body.data.member_number).toBe('LODG-00042');
    expect(insertCount).toBe(1);
  });
});
