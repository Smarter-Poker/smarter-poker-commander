import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  calculateDealerStaffingForecast,
  computePreFlightReadiness,
  computeTaxThresholdFlags,
  computeConsolationTickets,
  computeRolloverHours,
  isWithinOffPeakWindow,
  detectAntiStallingFlag,
  generateSeatDrawAssignments,
  computeFreerollRoi,
} from '../../src/lib/commander/freerollOperations';
import {
  buildFlyerSpec,
  buildChipWorksheetHtml,
  escapeHtml,
} from '../../src/lib/commander/freerollExports';
import {
  DOUBLE_QUALIFIER_POLICIES,
  MULTI_FLIGHT_MODES,
  normalizeFreerollSettings,
} from '../../src/lib/commander/freerollTemplates';
import { QUALIFICATION_COLUMNS } from '../../src/lib/commander/rewardPointsRetirement';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Commander Free Rolls Phase 2 — Operations Math & Exports', () => {
  it('computes dealer staffing forecast from RSVPs and pending show-up heuristics', () => {
    const forecast = calculateDealerStaffingForecast({
      qualifiedCount: 30,
      confirmedRsvpCount: 18,
      declinedRsvpCount: 4,
      seatsPerTable: 9,
    });
    expect(forecast.qualifiedCount).toBe(30);
    expect(forecast.confirmedRsvpCount).toBe(18);
    expect(forecast.declinedRsvpCount).toBe(4);
    expect(forecast.pendingRsvpCount).toBe(8);
    // 18 * 0.92 + 8 * 0.55 = 16.56 + 4.4 = 20.96 -> 21
    expect(forecast.expectedPlayers).toBe(21);
    expect(forecast.tablesNeeded).toBe(3);
    expect(forecast.dealersRecommended).toBe(4); // 3 tables + 1 relief
  });

  it('flags 1099-MISC ($600+) and W-2G ($5,000+) prize payout thresholds accurately', () => {
    const small = computeTaxThresholdFlags(500, { preset: 'top_3' });
    expect(small.has1099).toBe(false);
    expect(small.hasW2g).toBe(false);

    const mid = computeTaxThresholdFlags(2000, {
      preset: 'custom',
      custom_splits: [50, 30, 20],
    });
    expect(mid.has1099).toBe(true);
    expect(mid.hasW2g).toBe(false);
    expect(mid.places1099Count).toBe(2); // $1000 and $600

    const large = computeTaxThresholdFlags(20000, {
      preset: 'custom',
      custom_splits: [40, 25, 20, 15],
    });
    expect(large.hasW2g).toBe(true);
    expect(large.placesW2gCount).toBe(2); // $8000 and $5000
    expect(large.maxSinglePayout).toBe(8000);
  });

  it('computes consolation raffle tickets only for non-qualifiers below threshold and enforces cap', () => {
    const cfg = { enabled: true, hours_per_ticket: 2, max_tickets: 10 };
    expect(computeConsolationTickets(20, 20, cfg)).toBe(0); // met threshold
    expect(computeConsolationTickets(7.5, 20, cfg)).toBe(3);
    expect(computeConsolationTickets(40, 50, cfg)).toBe(10); // capped at 10
    expect(computeConsolationTickets(10, 20, { enabled: false })).toBe(0);
  });

  it('computes excess hour rollover above threshold with percentage and cap', () => {
    const cfg = { enabled: true, percent: 50, max_hours_cap: 10 };
    expect(computeRolloverHours(15, 20, cfg)).toBe(0);
    expect(computeRolloverHours(30, 20, cfg)).toBe(5); // 50% of 10 excess hours
    expect(computeRolloverHours(60, 20, cfg)).toBe(10); // 50% of 40 = 20 -> capped at 10
    expect(computeRolloverHours(60, 20, { enabled: false })).toBe(0);
  });

  it('evaluates off-peak weekday and late-night multiplier windows', () => {
    // The schedule is read on the venue's clock (New York is UTC-5 in December).
    const NY = 'America/New_York';
    expect(isWithinOffPeakWindow('2026-12-14T16:30:00Z', 'Mon-Thu 10AM-4PM', NY)).toBe(true); // 11:30 AM
    expect(isWithinOffPeakWindow('2026-12-14T11:30:00Z', 'Mon-Thu 10AM-4PM', NY)).toBe(false); // 6:30 AM
    expect(isWithinOffPeakWindow('2026-12-14T23:30:00Z', 'Mon-Thu 10AM-4PM', NY)).toBe(false); // 6:30 PM
    expect(isWithinOffPeakWindow('2026-12-14T07:30:00Z', 'Late Night 1AM-6AM', NY)).toBe(true); // 2:30 AM
    expect(isWithinOffPeakWindow('invalid', 'Mon-Thu')).toBe(false);
  });

  it('flags anti-stalling micro-session and high-away-ratio patterns cleanly', () => {
    expect(
      detectAntiStallingFlag([
        { duration_minutes: 120 },
        { duration_minutes: 90 },
      ])
    ).toBeNull();

    const stalled = detectAntiStallingFlag([
      { duration_minutes: 5 },
      { duration_minutes: 7 },
      { duration_minutes: 8 },
      { duration_minutes: 9 },
    ]);
    expect(stalled).toMatch(/Micro-Sessions/i);

    const awayFlag = detectAntiStallingFlag([
      { duration_minutes: 180, total_paused_minutes: 90 },
    ]);
    expect(awayFlag).toMatch(/Away Ratio/i);
  });

  it('generates balanced, unique table and seat draw assignments', () => {
    const players = Array.from({ length: 20 }, (_, i) => ({
      id: `q-${i + 1}`,
      player_name: `Player ${i + 1}`,
    }));
    const assignments = generateSeatDrawAssignments(players, 9);
    expect(assignments).toHaveLength(20);
    const seenSeats = new Set(assignments.map((a) => `${a.seat_draw_table}-${a.seat_draw_seat}`));
    expect(seenSeats.size).toBe(20);
    const tableCounts = new Map();
    for (const a of assignments) {
      expect(a.seat_draw_table).toBeGreaterThanOrEqual(1);
      expect(a.seat_draw_table).toBeLessThanOrEqual(3);
      expect(a.seat_draw_seat).toBeGreaterThanOrEqual(1);
      expect(a.seat_draw_seat).toBeLessThanOrEqual(9);
      tableCounts.set(a.seat_draw_table, (tableCounts.get(a.seat_draw_table) || 0) + 1);
    }
    const counts = Array.from(tableCounts.values());
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
  });

  it('computes Pre-Flight Readiness and Promo ROI accurately', () => {
    const freeroll = {
      id: 'fr-1',
      name: 'Sunday $5K Free Roll',
      prize_pool: 5000,
      frozen_at: '2026-12-13T17:00:00Z',
      settings: {
        linked_tournament_id: 't-1',
        sponsor: { enabled: true, name: 'Ace Coffee', contribution_amount: 1000 },
        payout_config: { preset: 'top_10_pct' },
      },
    };
    const cleanRows = [
      { id: '1', is_qualified: true, hours_logged: 30, dealer_addon_paid: true, dealer_addon_amount: 10, attendance: { checked_in_at: '2026-12-13T18:00:00Z' } },
      { id: '2', is_qualified: true, hours_logged: 25, dealer_addon_paid: true, dealer_addon_amount: 10, attendance: { checked_in_at: '2026-12-13T18:05:00Z' } },
    ];
    const ready = computePreFlightReadiness(freeroll, cleanRows);
    expect(ready.tournamentLinked).toBe(true);
    expect(ready.snapshotFrozen).toBe(true);
    expect(ready.payoutsVerified).toBe(true);
    expect(ready.readyToDeal).toBe(true);
    expect(ready.flaggedCount).toBe(0);

    const flaggedReadiness = computePreFlightReadiness(freeroll, [
      ...cleanRows,
      { id: '3', is_qualified: false, hours_logged: 10, audit_flag: 'Review: 4 Micro-Sessions (<10m)' },
    ]);
    expect(flaggedReadiness.flaggedCount).toBe(1);
    expect(flaggedReadiness.readyToDeal).toBe(false);

    const roi = computeFreerollRoi(freeroll, cleanRows, { estimatedHourlyRoomRevenue: 12 });
    expect(roi.netHouseCost).toBe(4000);
    expect(roi.sponsorContribution).toBe(1000);
    expect(roi.totalHoursLogged).toBe(55);
    expect(roi.dealerAddonRevenue).toBe(20);
    expect(roi.showUpRatePct).toBe(100);
    expect(roi.estimatedRoomRevenue).toBe(660);
    expect(roi.roiRatio).toBe(0.17);
  });

  it('escapes HTML safely in printable podium chip worksheets and builds 1080x1350 flyer specs', () => {
    expect(escapeHtml('<script>alert("x")</script>')).toBe('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    const freeroll = {
      name: 'Monthly <VIP> Free Roll',
      prize_pool: 10000,
      qualification_type: 'cash_hours',
      qualification_threshold: 25,
      settings: {
        sponsor: { enabled: true, name: 'Club Sponsor', tagline: 'Best Action In Town' },
      },
    };
    const html = buildChipWorksheetHtml(
      freeroll,
      [
        { id: '2', player_name: 'Zoe <b>Ace</b>', is_qualified: true, starting_chips: 20000, bonus_chips: 2000 },
        { id: '1', player_name: 'Alex King', is_qualified: true, starting_chips: 15000, bonus_chips: 0 },
      ],
      'Diamond <Club>'
    );
    expect(html).not.toContain('<b>Ace</b>');
    expect(html).toContain('Zoe &lt;b&gt;Ace&lt;/b&gt;');
    expect(html).toContain('Diamond &lt;Club&gt;');
    expect(html.indexOf('Alex King')).toBeLessThan(html.indexOf('Zoe &lt;b&gt;Ace&lt;/b&gt;'));

    const spec = buildFlyerSpec(freeroll, 'Diamond Club');
    expect(spec.width).toBe(1080);
    expect(spec.height).toBe(1350);
    expect(spec.prizeCallout).toBe('$10,000 GTD');
    expect(spec.sponsor?.enabled).toBe(true);
    expect(spec.sponsor?.name).toBe('Club Sponsor');
  });

  it('normalizes Phase 2 settings safely and rejects prototype pollution keys', () => {
    expect(DOUBLE_QUALIFIER_POLICIES.map((p) => p.value)).toEqual([
      'bonus_chips',
      'defer_next',
      'club_voucher',
      'single_seat_only',
    ]);
    expect(MULTI_FLIGHT_MODES.map((m) => m.value)).toEqual([
      'single_day',
      'best_stack_forward',
      'multi_bag_bonus',
    ]);
    const malicious = JSON.parse('{"__proto__":{"polluted":true},"sponsor":{"enabled":true,"name":"SafeCo"}}');
    const normalized = normalizeFreerollSettings(malicious);
    expect(({}).polluted).toBeUndefined();
    expect(normalized.sponsor.name).toBe('SafeCo');
    expect(normalized.hour_rollover).toBeDefined();
    expect(normalized.rsvp).toBeDefined();
    expect(normalized.tax_reporting).toBeDefined();
  });
});

describe('Commander Free Rolls Phase 2 — Security & Wiring Contracts', () => {
  it('enforces fail-closed self-exclusion across all player-facing and mutation routes', () => {
    for (const rel of [
      'pages/api/freerolls/[id]/qualifications.js',
      'pages/api/freerolls/[id]/sync.js',
      'pages/api/freerolls/[id]/seed-tournament.js',
      'pages/api/freerolls/[id]/operations.js',
      'pages/api/freerolls/my.js',
    ]) {
      const src = read(rel);
      expect(src, `${rel} must import selfExclusionGuard`).toContain('selfExclusionGuard');
      expect(src, `${rel} must fail closed with 503 on exclusion lookup failure`).toContain('EXCLUSION_CHECK_UNAVAILABLE');
    }
  });

  it('wires atomic FOR UPDATE RPCs, sister-venue ownership verification, role guards, and safe logo URL checks', () => {
    const qualSrc = read('pages/api/freerolls/[id]/qualifications.js');
    expect(qualSrc).toContain("rpc('commander_freeroll_award_bonus'");
    expect(qualSrc).toContain('getUser(req, res)');

    const seedSrc = read('pages/api/freerolls/[id]/seed-tournament.js');
    expect(seedSrc).toContain("rpc('commander_freeroll_seed_entry'");
    expect(seedSrc).not.toContain("registration_method: 'freeroll_qualifier'");

    const syncSrc = read('pages/api/freerolls/[id]/sync.js');
    expect(syncSrc).toContain('verifySameOperatorSisterVenues');
    expect(syncSrc).toContain('points_redeemed');
    expect(syncSrc).toContain('preservedBonusChips');

    const opsSrc = read('pages/api/freerolls/[id]/operations.js');
    expect(opsSrc).toContain("rpc('commander_freeroll_redeem_points'");
    expect(opsSrc).toContain('W2G_WRITE_ROLES');
    expect(opsSrc).toContain('verifyVenueOwnedFreerollRefs');
    expect(opsSrc).toContain('checkPlayerSelfExclusion');
    expect(opsSrc).toContain("notification_type: 'promotion'");
    expect(opsSrc).toContain('commander_tax_events');
    expect(opsSrc).toContain('businessDateKey');
    expect(opsSrc).not.toContain('.toISOString().slice(');

    const mySrc = read('pages/api/freerolls/my.js');
    expect(mySrc).toContain('KIOSK_FREEROLL_WRITE_ROLES');
    expect(mySrc).toContain("rpc('commander_freeroll_award_bonus'");

    const pubSrc = read('pages/api/freerolls/public.js');
    expect(pubSrc).toContain('canReadPrivateForVenue');
    expect(pubSrc).toContain('sanitizeSafeLogoUrl');

    const rpcSql = read('supabase/migrations/20261213220000_commander_freerolls_phase2_atomic_rpcs.sql');
    expect(rpcSql.startsWith('-- @live-proof:')).toBe(true);
    expect(rpcSql).toContain('commander_freeroll_award_bonus');
    expect(rpcSql).toContain('commander_freeroll_seed_entry');
    expect(rpcSql).toContain('commander_freeroll_redeem_points');
    expect(rpcSql).toContain('FOR UPDATE');
  });

  it('masks player names on public/TV wallboard and exposes zero PII', () => {
    const pubSrc = read('pages/api/freerolls/public.js');
    expect(pubSrc).toContain('displayPlayerName');
    expect(pubSrc).not.toContain('player_email');
    expect(pubSrc).not.toContain('phone');

    const tvSrc = read('pages/commander/displays/freerolls.js');
    expect(tvSrc).toContain('/api/commander/freerolls/public');
    expect(tvSrc).toContain('displayPlayerName');
    expect(tvSrc).toContain("currentScreen: 'freerolls'");
  });

  it('wires Phase 2 UI components cleanly across owner, player, kiosk, and display hub pages', () => {
    expect(read('pages/commander/freerolls.js')).toContain('FreerollOpsPanel');
    expect(read('pages/commander/freerolls.js')).toContain('/api/commander/freerolls/templates');
    expect(read('pages/commander/my-promos.js')).toContain('PlayerFreerollProgressPanel');
    expect(read('pages/commander/kiosk.js')).toContain('PlayerFreerollProgressPanel');
    expect(read('pages/commander/displays/index.js')).toContain('/commander/displays/freerolls');
    expect(read('src/lib/commander/displayRegistration.js')).toContain("'freerolls'");
    expect(read('src/hooks/useDisplayHeartbeat.js')).toContain("freerolls: '/commander/displays/freerolls'");
    expect(read('src/lib/commander/displayHubOptions.js')).toContain("value: 'freerolls'");
  });

  it('keeps QUALIFICATION_COLUMNS synchronized with Phase 2 migration and hardens SQL grants/locks', () => {
    for (const col of [
      'rsvp_status',
      'early_bird_awarded',
      'dealer_addon_paid',
      'points_redeemed',
      'points_refunded',
      'raffle_tickets',
      'audit_flag',
      'override_reason',
      'seeded_entry_id',
      'seat_draw_table',
      'seat_draw_seat',
    ]) {
      expect(QUALIFICATION_COLUMNS).toContain(col);
    }

    const sql = read('supabase/migrations/20261213210000_commander_freerolls_phase2_suite.sql');
    expect(sql.startsWith('-- @live-proof:')).toBe(true);
    expect(sql).toContain("SET LOCAL lock_timeout = '5s';");
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('REVOKE ALL ON TABLE public.commander_freeroll_templates FROM PUBLIC, anon, authenticated, service_role');
    expect(sql).toContain('REVOKE ALL ON TABLE public.commander_freeroll_snapshots FROM PUBLIC, anon, authenticated, service_role');
    expect(sql).toContain('SECURITY INVOKER');
    expect(sql).toContain("SET search_path = ''");
    expect(sql).toContain('FOR UPDATE');
  });
});
