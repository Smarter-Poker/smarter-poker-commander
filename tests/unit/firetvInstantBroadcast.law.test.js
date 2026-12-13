/**
 * Zero-Login Fire TV Instant Broadcast — Security & Realtime Law Suite
 *
 * Permanently locks down the complete Staff -> Fire TV broadcast pipeline so a
 * brand-new Fire TV Stick paired via /tv (with NO staff login) can:
 *  1. Read every Wall TV display API (`GET` only) using its signed room-scoped
 *     `kind: 'kiosk'` `x-device-credential` without 401 failures, while:
 *     - strictly enforcing `venue_id` isolation (403 on cross-venue reads),
 *     - failing closed on revoked/invalid/tampered credentials (401),
 *     - refusing all write methods (`POST`/`PUT`/`PATCH`/`DELETE`) with 401,
 *     - stripping PII & admin secrets (phones, emails, PINs, employee IDs,
 *       member numbers, vault/boxes, report emails, role matrices),
 *     - preserving `dealer` staff denial on `high-hands` GET and cash-table
 *       `tablet` `403 TABLE_MISMATCH` on `tournaments/[id]/floor-view`.
 *  2. Auto-inject `x-device-credential` via `commanderFetch` -> `tvDeviceFetch`
 *     on unauthenticated `GET /api/commander/*` reads and clear revoked creds.
 *  3. Deliver Realtime signals reliably via `ack: true` client channels AND
 *     server-side HTTP broadcast (`broadcastTvSignalServer` / `broadcastTvPairClaimServer`).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdg } from './helpers/cmdgHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

import {
  DEVICE_CREDENTIAL_HEADER,
  resolveTvOrStaffRead,
  signDeviceCredential,
} from '../../src/lib/commander/deviceCredential';
import {
  fetchWithPairedTvCredential,
  resolvePairedTvVenueId,
} from '../../src/lib/commander/tvDeviceFetch';
import {
  broadcastTvSignalServer,
  broadcastTvPairClaimServer,
} from '../../src/lib/commander/tvRealtimeServer';

const { default: pairHandler } = await import('../../pages/api/displays/pair.js');
const { default: configHandler } = await import('../../pages/api/displays/[deviceId]/config.js');
const { default: takeoverHandler } = await import('../../pages/api/displays/takeover.js');
const { default: roomBoardHandler } = await import('../../pages/api/displays/room-board.js');
const { default: slidesHandler } = await import('../../pages/api/displays/slides.js');
const { default: waitlistHandler } = await import('../../pages/api/waitlist/index.js');
const { default: tablesHandler } = await import('../../pages/api/tables/index.js');
const { default: houseRulesHandler } = await import('../../pages/api/tables/house-rules.js');
const { default: highHandsHandler } = await import('../../pages/api/high-hands/index.js');
const { default: promotionsHandler } = await import('../../pages/api/promotions/index.js');
const { default: announcementsHandler } = await import('../../pages/api/announcements.js');
const { default: dealersHandler } = await import('../../pages/api/dealers/index.js');
const { default: rotationsHandler } = await import('../../pages/api/dealers/rotations.js');
const { default: pushStringHandler } = await import('../../pages/api/dealers/push-string.js');
const { default: leaderboardsHandler } = await import('../../pages/api/leaderboards/index.js');
const { default: leaderboardEntriesHandler } = await import('../../pages/api/leaderboards/[id]/entries.js');
const { default: leaguesHandler } = await import('../../pages/api/leagues/index.js');
const { default: leagueStandingsHandler } = await import('../../pages/api/leagues/[id]/standings.js');
const { default: seriesPoyHandler } = await import('../../pages/api/tournaments/series-poy.js');
const { default: memberHoursHandler } = await import('../../pages/api/members/hours.js');
const { default: settingsHandler } = await import('../../pages/api/settings.js');
const { default: floorViewHandler } = await import('../../pages/api/tournaments/[id]/floor-view.js');

const ROOT = join(__dirname, '../..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function setupBroadcastFixture() {
  const manager42 = staffRow('mgr-42', 42, 'manager');
  const dealer42 = staffRow('dlr-42', 42, 'dealer');
  const manager99 = staffRow('mgr-99', 99, 'manager');
  const nowIso = new Date().toISOString();
  const futureIso = new Date(Date.now() + 3600_000).toISOString();
  const pastIso = new Date(Date.now() - 3600_000).toISOString();

  resetCmdg({
    commander_staff: [manager42, dealer42, manager99],
    poker_venues: [
      { id: 42, name: 'Ace High Card Club', city: 'Austin', state: 'TX', timezone: 'America/Chicago', is_active: true, is_suppressed: false },
      { id: 99, name: 'Other Poker Room', city: 'Dallas', state: 'TX', timezone: 'America/Chicago', is_active: true, is_suppressed: false },
    ],
    commander_venue_settings: [
      {
        venue_id: 42,
        room_open: true,
        club_logo_url: 'https://cdn.smarter.poker/logo-42.png',
        auto_refresh_interval: 20,
        show_player_names_on_display: true,
        desk_customization: {
          headerColor: '#1054AE',
          tickerMessage: 'Welcome To Ace High',
          display_slides: [{ id: 's1', title: 'Friday Freeroll', active: true }],
          tc_config: {
            device_credential_version: 2,
            kiosk_exit_pin: '8899',
            owner_report_emails: ['owner@secret.example'],
            eod_digest_recipients: ['cfo@secret.example'],
            player_boxes: [{ box: 1, balance: 50000 }],
            jackpot_pools: { bbj: 99000 },
            tv_takeover: {
              id: 'tk-1',
              kind: 'high_hand',
              headline: 'Quad Aces — Table 4',
              subtext: 'Verified By Floor',
              amount: '$500',
              duration_seconds: 30,
              expires_at: futureIso,
              triggered_at: nowIso,
            },
            table_house_rules: { '1': ['Mississippi Straddle', 'Bomb Pot'] },
          },
        },
      },
      {
        venue_id: 99,
        room_open: true,
        desk_customization: { tc_config: { device_credential_version: 1 } },
      },
    ],
    commander_table_displays: [],
    commander_tables: [
      { id: 'tbl-1', venue_id: 42, table_number: 1, table_name: 'Table 1', game_type: 'NLH', stakes: '1/3', status: 'in_use', max_seats: 9, tournament_id: null },
      { id: 'tbl-2', venue_id: 42, table_number: 2, table_name: 'Table 2', game_type: 'NLH', stakes: 'Tournament', status: 'in_use', max_seats: 9, tournament_id: 'tourney-42' },
    ],
    commander_table_seats: [
      { id: 'seat-1', venue_id: 42, table_number: 1, seat_number: 1, status: 'occupied', player_name: 'Jonathan Doe', seated_at: nowIso },
    ],
    commander_table_sessions: [
      { id: 'sess-1', venue_id: 42, table_number: 1, status: 'active' },
    ],
    commander_games: [
      { id: 'game-1', venue_id: 42, table_id: 'tbl-1', game_type: 'NLH', stakes: '1/3', status: 'running', current_players: 8, max_players: 9, is_must_move: false },
    ],
    commander_waitlist: [
      {
        id: 'wl-1',
        venue_id: 42,
        game_type: 'nlh',
        stakes: '1/3',
        player_name: 'Alex Morgan',
        player_phone: '555-019-9999',
        player_email: 'alex@private.example',
        notes: 'VIP comp note',
        member_id: 'mem-secret-1',
        player_id: 'user-secret-1',
        status: 'waiting',
        position: 1,
        created_at: nowIso,
      },
    ],
    commander_high_hands: [
      {
        id: 'hh-1',
        venue_id: 42,
        player_id: 'user-secret-2',
        player_name: 'Sarah Jenkins',
        hand_rank: 8,
        notes: 'Quad Kings',
        prize_amount: 500,
        table_number: 1,
        verified_at: nowIso,
        verified_by: 'staff-secret-id',
        status: 'verified',
        created_at: nowIso,
      },
    ],
    commander_promotions: [
      { id: 'promo-1', venue_id: 42, name: 'Hourly High Hand', promotion_type: 'high_hand', status: 'active', prize_value: 500 },
    ],
    commander_progressive_jackpots: [
      { id: 'jp-1', venue_id: 42, name: 'Bad Beat Jackpot', current_amount: 45000, seed_amount: 10000, status: 'active' },
    ],
    commander_club_announcements: [
      { id: 'ann-active', venue_id: 42, title: 'Drink Specials', message: 'Half off until 9pm', priority: 'high', starts_at: pastIso, expires_at: futureIso, created_at: nowIso },
      { id: 'ann-future', venue_id: 42, title: 'Secret Future Promo', message: 'Not yet live', priority: 'normal', starts_at: futureIso, expires_at: null, created_at: nowIso },
    ],
    commander_dealers: [
      {
        id: 'dlr-row-1',
        venue_id: 42,
        name: 'Chris Dealer',
        employee_id: 'EMP-9988',
        email: 'chris@room.example',
        phone: '555-010-1234',
        pin: '4321',
        is_active: true,
        current_status: 'dealing',
        certified_games: ['nlh'],
      },
    ],
    commander_dealer_rotations: [
      { id: 'rot-1', venue_id: 42, dealer_id: 'dlr-row-1', dealer_name: 'Chris Dealer', table_id: 'tbl-1', table_number: 1, started_at: nowIso, ended_at: null },
    ],
    commander_leaderboards: [
      { id: 'lb-1', venue_id: 42, name: 'Monthly Points', status: 'active', start_date: pastIso, end_date: futureIso },
    ],
    commander_leaderboard_entries: [
      { id: 'lbe-1', leaderboard_id: 'lb-1', player_id: 'p-1', player_name: 'Jamie Rivera', rank: 1, score: 1200 },
    ],
    commander_leagues: [
      { id: 'lg-1', venue_id: 42, name: 'Spring Poker League', status: 'active', venues: [42] },
    ],
    commander_league_standings: [
      { id: 'lgs-1', league_id: 'lg-1', player_id: 'p-1', player_name: 'Jamie Rivera', points: 450, rank: 1 },
    ],
    commander_members: [
      {
        id: 'mem-1',
        venue_id: 42,
        first_name: 'Taylor',
        last_name: 'Sullivan',
        member_number: 'CLUB-00421',
        photo_url: null,
        total_visits: 12,
        total_hours_played: 48.5,
        last_visit: nowIso,
        membership_tier: 'gold',
        membership_status: 'active',
        created_at: pastIso,
      },
    ],
    commander_player_sessions: [],
    commander_tournaments: [
      {
        id: 'tourney-42',
        venue_id: 42,
        name: '7PM $200 Bounty NLH',
        status: 'running',
        tournament_type: 'freezeout',
        buyin_amount: 175,
        buyin_fee: 25,
        starting_chips: 25000,
        current_level: 0,
        actual_start: nowIso,
        scheduled_start: nowIso,
        blind_structure: [{ level: 1, small_blind: 100, big_blind: 200, ante: 200, duration: 20 }],
        settings: {
          clock_state: { isRunning: true, levelStartedAt: nowIso, pausedAt: null, pausedDuration: 0 },
          clock_color: '#1054AE',
          internal_admin_note: 'TOP SECRET TD NOTE',
        },
      },
    ],
    commander_tournament_entries: [
      {
        id: 'ent-1',
        tournament_id: 'tourney-42',
        player_id: 'p-1',
        player_name: 'Morgan Vance',
        status: 'active',
        table_number: 2,
        seat_number: 3,
        current_chips: 32000,
        rebuy_count: 0,
        addon_taken: false,
        metadata: { verified_at: nowIso, verified_by: 'staff-secret-verifier' },
        registered_at: nowIso,
        created_at: nowIso,
      },
      {
        id: 'ent-alt',
        tournament_id: 'tourney-42',
        player_id: 'p-2',
        player_name: 'Alternate Secret',
        status: 'alternate',
        table_number: null,
        seat_number: null,
        current_chips: 0,
        registered_at: nowIso,
        created_at: nowIso,
      },
    ],
    commander_clock_presets: [],
    commander_activity_log: [],
    commander_display_takeovers: [],
    profiles: [],
  });

  return { manager42, dealer42, manager99 };
}

describe('1. Zero-Login Fire TV Read Auth, Venue Isolation, Revocation & PII Redaction', () => {
  let fixtures;
  let tvCred42;
  let tvCred99;
  let cashTabletCred42;

  beforeEach(async () => {
    fixtures = setupBroadcastFixture();

    // Pair a real Wall TV via POST + GET /api/displays/pair to get an authentic kiosk credential
    const claim = await call(pairHandler, {
      method: 'POST',
      headers: await staffHeader(fixtures.manager42),
      body: { code: 'BCAST9', device_name: 'Main Wall TV', display_mode: 'waitlist' },
    });
    expect(claim.statusCode).toBe(201);

    const poll = await call(pairHandler, {
      method: 'GET',
      query: { code: 'BCAST9', device_id: 'tv-bcast9' },
    });
    expect(poll.statusCode).toBe(200);
    expect(poll.body?.data?.paired).toBe(true);
    tvCred42 = poll.body.data.device_credential;
    expect(typeof tvCred42).toBe('string');

    tvCred99 = signDeviceCredential({ kind: 'kiosk', venue_id: 99, version: 1, pairing_id: 'tv-room99' });
    cashTabletCred42 = signDeviceCredential({ kind: 'tablet', venue_id: 42, table_number: 1, version: 2, pairing_id: 'tab-t1' });
  });

  it('serves all paired Wall TV GET feeds with 200 OK and zero staff session while redacting PII & secrets', async () => {
    const tvHeaders = { [DEVICE_CREDENTIAL_HEADER]: tvCred42 };

    // 1. displays/takeover
    const tk = await call(takeoverHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42' } });
    expect(tk.statusCode).toBe(200);
    expect(tk.body?.data?.active_takeover?.headline).toBe('Quad Aces — Table 4');

    // 2. displays/room-board (both full and ?section=floor)
    const rbFloor = await call(roomBoardHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42', section: 'floor' } });
    expect(rbFloor.statusCode).toBe(200);
    expect(rbFloor.body?.data?.dealer_rotation_tables).toEqual([1]);
    const rbFull = await call(roomBoardHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42' } });
    expect(rbFull.statusCode).toBe(200);
    expect(rbFull.body?.data?.jackpots?.[0]?.current_amount).toBe(45000);

    // 3. displays/slides
    const sl = await call(slidesHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42' } });
    expect(sl.statusCode).toBe(200);
    expect(sl.body?.data?.slides?.length).toBe(1);

    // 4. waitlist (PII stripped + ?history=1 refused)
    const wl = await call(waitlistHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42' } });
    expect(wl.statusCode).toBe(200);
    expect(wl.body?.data?.length).toBe(1);
    expect(wl.body.data[0].player_name).toBe('Alex Morgan');
    expect(wl.body.data[0].player_phone).toBeUndefined();
    expect(wl.body.data[0].player_email).toBeUndefined();
    expect(wl.body.data[0].notes).toBeUndefined();
    expect(wl.body.data[0].member_id).toBeUndefined();
    expect(wl.body.data[0].player_id).toBeUndefined();
    const wlHist = await call(waitlistHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42', history: '1' } });
    expect(wlHist.statusCode).toBe(403);

    // 5. tables (seat names shortened to First L.)
    const tb = await call(tablesHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42' } });
    expect(tb.statusCode).toBe(200);
    expect(tb.body?.data?.tables?.length).toBe(2);
    expect(tb.body.data.tables[0].seats[0].player_name).toBe('Jonathan D.');

    // 6. tables/house-rules
    const hr = await call(houseRulesHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42' } });
    expect(hr.statusCode).toBe(200);

    // 7. high-hands (paired TV allowed & redacted, dealer staff STILL denied 403!)
    const hh = await call(highHandsHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42' } });
    expect(hh.statusCode).toBe(200);
    expect(hh.body?.data?.high_hands?.[0]?.player_name).toBe('Sarah J.');
    expect(hh.body?.data?.high_hands?.[0]?.verified_by).toBeUndefined();
    expect(hh.body?.data?.high_hands?.[0]?.player_id).toBeUndefined();
    const hhDealer = await call(highHandsHandler, {
      method: 'GET',
      headers: await staffHeader(fixtures.dealer42),
      query: { venue_id: '42' },
    });
    expect(hhDealer.statusCode).toBe(403);

    // 8. promotions + jackpots (admin ?resource=settings STILL refused 401!)
    const pr = await call(promotionsHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42', status: 'active' } });
    expect(pr.statusCode).toBe(200);
    const jp = await call(promotionsHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42', resource: 'jackpots' } });
    expect(jp.statusCode).toBe(200);
    const prSettings = await call(promotionsHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42', resource: 'settings' } });
    expect(prSettings.statusCode).toBe(401);

    // 9. announcements (scheduled future rows NOT leaked even if ?include_scheduled=1)
    const ann = await call(announcementsHandler, {
      method: 'GET',
      headers: tvHeaders,
      query: { venue_id: '42', include_scheduled: '1' },
    });
    expect(ann.statusCode).toBe(200);
    expect(ann.body?.data?.map((a) => a.id)).toEqual(['ann-active']);

    // 10. dealers, rotations, push-string (employee_id / email / phone / pin stripped!)
    const dlr = await call(dealersHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42' } });
    expect(dlr.statusCode).toBe(200);
    expect(dlr.body?.data?.dealers?.[0]?.name).toBe('Chris Dealer');
    expect(dlr.body.data.dealers[0].employee_id).toBeUndefined();
    expect(dlr.body.data.dealers[0].email).toBeUndefined();
    expect(dlr.body.data.dealers[0].phone).toBeUndefined();
    expect(dlr.body.data.dealers[0].pin).toBeUndefined();

    const rot = await call(rotationsHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42' } });
    expect(rot.statusCode).toBe(200);
    const ps = await call(pushStringHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42' } });
    expect(ps.statusCode).toBe(200);

    // 11. leaderboards, entries, leagues, standings, series-poy, members/hours
    const lb = await call(leaderboardsHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42' } });
    expect(lb.statusCode).toBe(200);
    const lbe = await call(leaderboardEntriesHandler, { method: 'GET', headers: tvHeaders, query: { id: 'lb-1' } });
    expect(lbe.statusCode).toBe(200);
    const lg = await call(leaguesHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42' } });
    expect(lg.statusCode).toBe(200);
    const lgs = await call(leagueStandingsHandler, { method: 'GET', headers: tvHeaders, query: { id: 'lg-1', venue_id: '42' } });
    expect(lgs.statusCode).toBe(200);
    const poy = await call(seriesPoyHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42' } });
    expect(poy.statusCode).toBe(200);
    const poyCsv = await call(seriesPoyHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42', format: 'csv' } });
    expect(poyCsv.statusCode).toBe(403);
    const hrs = await call(memberHoursHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42' } });
    expect(hrs.statusCode).toBe(200);
    expect(hrs.body?.data?.players?.[0]?.first_name).toBe('Taylor');
    expect(hrs.body?.data?.players?.[0]?.last_name).toBe('S.');
    expect(hrs.body?.data?.players?.[0]?.member_number).toBeUndefined();

    // 12. settings (strict safe display subset only — ZERO secrets/PINs/emails/vault!)
    const st = await call(settingsHandler, { method: 'GET', headers: tvHeaders });
    expect(st.statusCode).toBe(200);
    expect(st.body?.data?.venue_profile?.name).toBe('Ace High Card Club');
    expect(st.body?.data?.desk_customization?.headerColor).toBe('#1054AE');
    expect(st.body?.data?.desk_customization?.tc_config).toBeUndefined();
    expect(st.body?.data?.kiosk_exit_pin).toBeUndefined();
    expect(st.body?.data?.has_kiosk_exit_pin).toBeUndefined();
    expect(st.body?.data?.owner_report_emails).toBeUndefined();
    expect(st.body?.data?.eod_digest_recipients).toBeUndefined();
    expect(st.body?.data?.player_boxes).toBeUndefined();
    expect(st.body?.data?.jackpot_pools).toBeUndefined();
    expect(st.body?.data?.twilio_configured).toBeUndefined();

    // 13. tournaments/[id]/floor-view (paired Wall TV allowed with redacted wallboard; cash-table tablet STILL 403!)
    const fv = await call(floorViewHandler, {
      method: 'GET',
      headers: tvHeaders,
      query: { id: 'tourney-42', include: 'tournament,clock,stats,stacks,alerts,tables,alternates,entries,eliminated' },
    });
    expect(fv.statusCode).toBe(200);
    expect(fv.body?.data?.tournament?.name).toBe('7PM $200 Bounty NLH');
    expect(fv.body?.data?.tournament?.settings?.internal_admin_note).toBeUndefined();
    expect(fv.body?.data?.stats?.player_stacks).toEqual([{ name: 'Morgan V.', chips: 32000 }]);
    expect(fv.body?.data?.tables?.[0]?.players?.[0]?.player_name).toBe('Morgan V.');
    expect(fv.body?.data?.tables?.[0]?.players?.[0]?.verified_by).toBeUndefined();
    expect(fv.body?.data?.alternates).toBeUndefined();
    expect(fv.body?.data?.entries).toBeUndefined();
    expect(fv.body?.data?.eliminated).toBeUndefined();

    const fvCashTablet = await call(floorViewHandler, {
      method: 'GET',
      headers: { [DEVICE_CREDENTIAL_HEADER]: cashTabletCred42 },
      query: { id: 'tourney-42' },
    });
    expect(fvCashTablet.statusCode).toBe(403);
    expect(fvCashTablet.body?.error?.code).toBe('TABLE_MISMATCH');
  });

  it('rejects cross-venue, revoked, tampered, and non-GET write attempts with paired TV credentials', async () => {
    const crossHeaders = { [DEVICE_CREDENTIAL_HEADER]: tvCred99 };
    const tvHeaders = { [DEVICE_CREDENTIAL_HEADER]: tvCred42 };
    const badHeaders = { [DEVICE_CREDENTIAL_HEADER]: `${tvCred42}tampered` };

    // Cross-venue -> 403
    expect((await call(takeoverHandler, { method: 'GET', headers: crossHeaders, query: { venue_id: '42' } })).statusCode).toBe(403);
    expect((await call(roomBoardHandler, { method: 'GET', headers: crossHeaders, query: { venue_id: '42' } })).statusCode).toBe(403);
    expect((await call(waitlistHandler, { method: 'GET', headers: crossHeaders, query: { venue_id: '42' } })).statusCode).toBe(403);
    expect((await call(settingsHandler, { method: 'GET', headers: crossHeaders, query: { venue_id: '42' } })).statusCode).toBe(403);
    expect((await call(floorViewHandler, { method: 'GET', headers: crossHeaders, query: { id: 'tourney-42' } })).statusCode).toBe(403);

    // Tampered token -> 401
    expect((await call(takeoverHandler, { method: 'GET', headers: badHeaders, query: { venue_id: '42' } })).statusCode).toBe(401);
    expect((await call(waitlistHandler, { method: 'GET', headers: badHeaders, query: { venue_id: '42' } })).statusCode).toBe(401);

    // Cash-table tablet on room-wide TV feeds -> 403 DEVICE_KIND_FORBIDDEN
    const tabletOnTakeover = await call(takeoverHandler, {
      method: 'GET',
      headers: { [DEVICE_CREDENTIAL_HEADER]: cashTabletCred42 },
      query: { venue_id: '42' },
    });
    expect(tabletOnTakeover.statusCode).toBe(403);
    expect(tabletOnTakeover.body?.error?.code).toBe('DEVICE_KIND_FORBIDDEN');

    // Write methods NEVER accept device credentials -> 401
    expect((await call(takeoverHandler, { method: 'POST', headers: tvHeaders, body: { venue_id: 42, action: 'trigger', kind: 'announcement', headline: 'Hacked' } })).statusCode).toBe(401);
    expect((await call(slidesHandler, { method: 'PUT', headers: tvHeaders, body: { venue_id: 42, slides: [] } })).statusCode).toBe(401);
    expect((await call(waitlistHandler, { method: 'POST', headers: tvHeaders, body: { venue_id: 42, game_type: 'nlh', stakes: '1/3', player_name: 'Bad' } })).statusCode).toBe(401);
    expect((await call(announcementsHandler, { method: 'POST', headers: tvHeaders, body: { venue_id: 42, message: 'Bad' } })).statusCode).toBe(401);
    expect((await call(settingsHandler, { method: 'PUT', headers: tvHeaders, body: { room_open: false } })).statusCode).toBe(401);

    // Unpairing (DELETE /api/displays/[deviceId]/config) immediately revokes the TV credential across all feeds!
    const delRes = await call(configHandler, {
      method: 'DELETE',
      headers: await staffHeader(fixtures.manager42),
      query: { deviceId: 'tv-bcast9' },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.body?.success).toBe(true);

    const revokedTakeover = await call(takeoverHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42' } });
    expect(revokedTakeover.statusCode).toBe(401);
    expect(revokedTakeover.body?.error?.code).toBe('DEVICE_CREDENTIAL_REVOKED');

    const revokedWaitlist = await call(waitlistHandler, { method: 'GET', headers: tvHeaders, query: { venue_id: '42' } });
    expect(revokedWaitlist.statusCode).toBe(401);
    expect(revokedWaitlist.body?.error?.code).toBe('DEVICE_CREDENTIAL_REVOKED');
  });
});

describe('2. Client tvDeviceFetch Auto-Injection & Revocation Cleanup', () => {
  const originalWindow = globalThis.window;
  const originalLocalStorage = globalThis.localStorage;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    const store = new Map();
    const ls = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    globalThis.localStorage = ls;
    globalThis.window = {
      location: { search: '?device_id=tv-bcast9&venue_id=42' },
      localStorage: ls,
    };
  });

  it('auto-attaches x-device-credential on unauthenticated GET, skips POST/staff sessions, and clears revoked creds', async () => {
    try {
      window.localStorage.setItem(
        'commander_device_credentials_v1',
        JSON.stringify({ '42:room': { token: 'signed-tv-tok.sig', expires_at: new Date(Date.now() + 86400_000).toISOString() } })
      );
      window.localStorage.setItem('commander_paired_tv_v1', JSON.stringify({ device_id: 'tv-bcast9', venue_id: '42' }));

      expect(resolvePairedTvVenueId('/api/commander/settings')).toBe('42');

      const seenCalls = [];
      globalThis.fetch = vi.fn(async (url, init) => {
        seenCalls.push({ url, headers: init?.headers });
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      });
      const fallback = vi.fn(async () => new Response(JSON.stringify({ fallback: true }), { status: 200 }));

      // 1. Unauthenticated GET attaches x-device-credential without calling fallback
      const r1 = await fetchWithPairedTvCredential('/api/commander/displays/takeover?venue_id=42', {}, fallback);
      expect(r1.status).toBe(200);
      expect(fallback).not.toHaveBeenCalled();
      expect(seenCalls[0].headers[DEVICE_CREDENTIAL_HEADER]).toBe('signed-tv-tok.sig');

      // 2. POST delegates to fallback (never attaches TV credential to writes)
      await fetchWithPairedTvCredential('/api/commander/displays/takeover', { method: 'POST' }, fallback);
      expect(fallback).toHaveBeenCalledTimes(1);

      // 3. Revoked 401 clears stored credential + commander_paired_tv_v1 cleanly
      globalThis.fetch = vi.fn(async () => new Response(
        JSON.stringify({ success: false, error: { code: 'DEVICE_CREDENTIAL_REVOKED' } }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      ));
      const rRev = await fetchWithPairedTvCredential('/api/commander/waitlist?venue_id=42', {}, fallback);
      expect(rRev.status).toBe(401);
      expect(JSON.parse(window.localStorage.getItem('commander_device_credentials_v1') || '{}')['42:room']).toBeUndefined();
      expect(window.localStorage.getItem('commander_paired_tv_v1')).toBeNull();
    } finally {
      globalThis.window = originalWindow;
      globalThis.localStorage = originalLocalStorage;
      globalThis.fetch = originalFetch;
    }
  });
});

describe('3. Instant Realtime Broadcast Contract (Client ack: true + Server HTTP Broadcast + /tv Pair Wake-Up)', () => {
  it('tvRealtimeServer posts zero-PII Realtime broadcasts to venue and pair topics', async () => {
    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const prevFetch = globalThis.fetch;
    const posted = [];
    try {
      process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://realtime-test.supabase.co';
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
      globalThis.fetch = vi.fn(async (url, init) => {
        posted.push({ url, body: JSON.parse(init.body) });
        return new Response('{}', { status: 202 });
      });

      expect(broadcastTvSignalServer({ venueId: 42, event: 'takeover', payload: { kind: 'high_hand' } })).toBe(true);
      expect(broadcastTvPairClaimServer({ pairCode: 'k7p4mx' })).toBe(true);
      await new Promise((r) => setTimeout(r, 0));

      expect(posted.length).toBe(2);
      expect(posted[0].url).toBe('https://realtime-test.supabase.co/realtime/v1/api/broadcast');
      expect(posted[0].body.messages[0].topic).toBe('commander-tv-venue-42');
      expect(posted[0].body.messages[0].event).toBe('takeover');
      expect(posted[1].body.messages[0].topic).toBe('commander-tv-pair-K7P4MX');
      expect(posted[1].body.messages[0].event).toBe('paired');
      expect(posted[1].body.messages[0].payload.device_credential).toBeUndefined();
    } finally {
      process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
      process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
      globalThis.fetch = prevFetch;
    }
  });

  it('wires ack: true in tvRealtime.js, instant pair wake-up in tv.js + FireTvProControls.jsx, and server broadcast across display mutations', () => {
    const rtSrc = read('src/lib/commander/tvRealtime.js');
    expect(rtSrc).toContain('ack: true');
    expect(rtSrc).toContain('export function broadcastPairClaim(');
    expect(rtSrc).toContain('export function useTvPairRealtime(');

    const tvSrc = read('pages/tv.js');
    expect(tvSrc).toContain('useTvPairRealtime(');

    const ctrlSrc = read('src/components/commander/displays/FireTvProControls.jsx');
    expect(ctrlSrc).toContain('broadcastPairClaim(');

    const hubSrc = read('pages/commander/displays/index.js');
    const resetBlock = hubSrc.slice(hubSrc.indexOf('const handleResetAllTvs ='), hubSrc.indexOf('const handleRemoveDevice ='));
    expect(resetBlock).toContain("broadcastTvSignal(venueId, 'config'");

    expect(read('pages/api/displays/pair.js')).toContain('broadcastTvPairClaimServer(');
    expect(read('pages/api/displays/[deviceId]/config.js')).toContain('broadcastTvSignalServer(');
    expect(read('pages/api/displays/takeover.js')).toContain('broadcastTvSignalServer(');
    expect(read('pages/api/displays/slides.js')).toContain('broadcastTvSignalServer(');
  });

  it('resolveTvOrStaffRead rejects unsigned staff sessions with 401 WITHOUT eagerly invoking getSupabase()', async () => {
    const throwingFactory = vi.fn(() => {
      throw new Error('SUPABASE_SERVICE_ROLE_KEY missing');
    });
    let statusCode = 0;
    let body = null;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { body = payload; return this; },
      setHeader() {},
    };
    const staff = await resolveTvOrStaffRead(
      { method: 'GET', headers: { 'x-staff-session': JSON.stringify({ venue_id: 42, role: 'manager' }) } },
      res,
      throwingFactory
    );
    expect(staff).toBeNull();
    expect(statusCode).toBe(401);
    expect(body?.success).toBe(false);
    expect(throwingFactory).not.toHaveBeenCalled();

    // Ensure no API route calls resolveTvOrStaffRead(..., getSupabase()) eagerly
    for (const rel of [
      'pages/api/settings.js',
      'pages/api/displays/takeover.js',
      'pages/api/displays/room-board.js',
      'pages/api/displays/slides.js',
      'pages/api/waitlist/index.js',
      'pages/api/tables/index.js',
      'pages/api/high-hands/index.js',
      'pages/api/promotions/index.js',
      'pages/api/announcements.js',
      'pages/api/dealers/index.js',
      'pages/api/dealers/rotations.js',
      'pages/api/dealers/push-string.js',
      'pages/api/leaderboards/index.js',
      'pages/api/leaderboards/[id]/entries.js',
      'pages/api/leagues/index.js',
      'pages/api/leagues/[id]/standings.js',
      'pages/api/tournaments/series-poy.js',
      'pages/api/members/hours.js',
    ]) {
      expect(read(rel)).not.toMatch(/resolveTvOrStaffRead\([^)]*getSupabase\(\)/);
    }
  });
});
