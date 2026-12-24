import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  computeProgressivePool,
  computeNoShowReliability,
  computeSeriesTrendMetrics,
  computeMultiFlightBagMerge,
  buildOfficialHouseRulesSpec,
} from '../../src/lib/commander/freerollOperations';
import { buildOfficialHouseRulesHtml } from '../../src/lib/commander/freerollExports';
import {
  createSignedRsvpToken,
  verifySignedRsvpToken,
  buildRsvpDeepLink,
} from '../../src/lib/commander/freerollDelivery';
import { QUALIFICATION_COLUMNS } from '../../src/lib/commander/rewardPointsRetirement';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Commander Free Rolls Phase 3 — Operations, Tokens & Rules Engine', () => {
  const prevSecret = process.env.FREEROLL_RSVP_SIGNING_SECRET;

  beforeEach(() => {
    process.env.FREEROLL_RSVP_SIGNING_SECRET = 'phase3-unit-test-hmac-secret-key';
  });

  afterEach(() => {
    if (prevSecret === undefined) delete process.env.FREEROLL_RSVP_SIGNING_SECRET;
    else process.env.FREEROLL_RSVP_SIGNING_SECRET = prevSecret;
  });

  it('computes progressive live prize pool with hourly accrual and cap', () => {
    const fr = {
      prize_pool: 5000,
      settings: { progressive_pool: { enabled: true, rate_per_hour: 2.5, cap: 2000 } },
    };
    const mid = computeProgressivePool(fr, 400);
    expect(mid.enabled).toBe(true);
    expect(mid.accruedAmount).toBe(1000);
    expect(mid.effectivePrizePool).toBe(6000);

    const capped = computeProgressivePool(fr, 1500);
    expect(capped.accruedAmount).toBe(2000);
    expect(capped.effectivePrizePool).toBe(7000);

    const disabled = computeProgressivePool({ prize_pool: 3000, settings: {} }, 500);
    expect(disabled.enabled).toBe(false);
    expect(disabled.effectivePrizePool).toBe(3000);
  });

  it('computes player show-up reliability and consecutive repeat no-show flags', () => {
    const history = [
      { id: '1', scheduled_date: '2026-12-13T18:00:00Z', is_qualified: true, rsvp_status: 'no_show' },
      { id: '2', scheduled_date: '2026-12-06T18:00:00Z', is_qualified: true, rsvp_status: 'no_show' },
      { id: '3', scheduled_date: '2026-11-29T18:00:00Z', is_qualified: true, checked_in_at: '2026-11-29T17:45:00Z' },
      { id: '4', scheduled_date: '2026-11-22T18:00:00Z', is_qualified: true, checked_in_at: '2026-11-22T17:50:00Z' },
    ];
    const rel = computeNoShowReliability(history, { enabled: true, max_consecutive_no_shows: 2 });
    expect(rel.totalQualified).toBe(4);
    expect(rel.totalCheckedIn).toBe(2);
    expect(rel.totalNoShows).toBe(2);
    expect(rel.consecutiveNoShows).toBe(2);
    expect(rel.showUpRatePct).toBe(50);
    expect(rel.flaggedRepeatNoShow).toBe(true);
  });

  it('computes series-over-series lift and multi-flight bag consolidation', () => {
    const trend = computeSeriesTrendMetrics([
      { id: 'w1', name: 'Week 1', scheduled_date: '2026-12-01T18:00:00Z', prize_pool: 2000, total_hours_logged: 200, qualified_count: 20, checked_in_count: 16, addon_collected: 160 },
      { id: 'w2', name: 'Week 2', scheduled_date: '2026-12-08T18:00:00Z', prize_pool: 2000, total_hours_logged: 250, qualified_count: 25, checked_in_count: 22, addon_collected: 220 },
    ]);
    expect(trend.eventCount).toBe(2);
    expect(trend.hoursDeltaPct).toBe(25);
    expect(trend.latest.show_up_rate_pct).toBe(88);

    const merged = computeMultiFlightBagMerge(
      [
        { freeroll_id: 'f1', player_id: 'p1', player_name: 'Alice', bagged_chips: 45000 },
        { freeroll_id: 'f2', player_id: 'p1', player_name: 'Alice', bagged_chips: 72000 },
        { freeroll_id: 'f1', player_id: 'p2', player_name: 'Bob', bagged_chips: 60000 },
      ],
      'multi_bag_bonus',
      500
    );
    expect(merged).toHaveLength(2);
    expect(merged[0].player_name).toBe('Alice');
    expect(merged[0].best_bag).toBe(72000);
    expect(merged[0].bags_count).toBe(2);
    expect(merged[0].multi_bag_bonus).toBe(500);
  });

  it('signs and verifies 1-tap RSVP HMAC tokens and rejects tampered tokens', () => {
    const token = createSignedRsvpToken({
      freerollId: '11111111-1111-4111-8111-111111111111',
      qualificationId: '22222222-2222-4222-8222-222222222222',
      playerId: '33333333-3333-4333-8333-333333333333',
      venueId: 42,
      status: 'confirmed',
    });
    expect(token).toBeTruthy();
    const verified = verifySignedRsvpToken(token);
    expect(verified).toMatchObject({
      freerollId: '11111111-1111-4111-8111-111111111111',
      qualificationId: '22222222-2222-4222-8222-222222222222',
      playerId: '33333333-3333-4333-8333-333333333333',
      venueId: 42,
      status: 'confirmed',
    });
    expect(verifySignedRsvpToken(`${token}tampered`)).toBeNull();
    expect(buildRsvpDeepLink(token)).toContain('/commander/my-promos?rsvp_token=');
  });

  it('generates XSS-escaped Official Promotional House Rules sheet from live settings', () => {
    const fr = {
      name: 'Sunday <script>x</script> $5K',
      prize_pool: 5000,
      qualification_type: 'cash_hours',
      qualification_threshold: 20,
      settings: {
        sponsor: { enabled: true, name: 'Ace <b>Sponsor</b>' },
      },
    };
    const spec = buildOfficialHouseRulesSpec(fr, 'Club <Room>');
    expect(spec.prizePool).toBe(5000);
    const html = buildOfficialHouseRulesHtml(fr, 'Club <Room>');
    expect(html).not.toContain('<script>x</script>');
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(html).toContain('Club &lt;Room&gt;');
    expect(html).toContain('Ace &lt;b&gt;Sponsor&lt;/b&gt;');
  });
});

describe('Commander Free Rolls Phase 3 — Security, Cron & Room-Wide Wiring Contracts', () => {
  it('registers Vercel hourly cron and hardens /api/cron/freeroll-automation with timingSafeEqual', () => {
    const vercel = JSON.parse(read('vercel.json'));
    expect(vercel.crons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: '/api/cron/freeroll-automation', schedule: '0 * * * *' }),
      ])
    );

    const cronSrc = read('pages/api/cron/freeroll-automation.js');
    expect(cronSrc).toContain('CRON_SECRET');
    expect(cronSrc).toContain('timingSafeEqual');
    expect(cronSrc).toContain('getExcludedPlayerIdsForVenue');
    expect(cronSrc).toContain('deliverFreerollNotifications');
  });

  it('wires atomic batch seeding, deferral/voucher RPC, PIN cryptographic check, and logo magic-byte guard', () => {
    expect(read('pages/api/freerolls/[id]/seed-tournament.js')).toContain('commander_freeroll_seed_batch');
    expect(read('pages/api/freerolls/my.js')).toContain('commander_freeroll_defer_or_voucher');
    expect(read('pages/api/freerolls/my.js')).toContain('verifySignedRsvpToken');
    expect(read('pages/api/freerolls/[id]/operations.js')).toContain('deliverFreerollNotifications');
    expect(read('pages/api/freerolls/[id]/operations.js')).toContain('sync_tournament_results');
    expect(read('pages/api/freerolls/[id]/operations.js')).toContain('merge_flights');
    expect(read('pages/api/freerolls/upload-logo.js')).toContain('SUPERVISOR_ROLES');
    expect(read('pages/api/freerolls/member-history.js')).toContain('computeNoShowReliability');
    expect(read('pages/api/public/venue-offerings.js')).toContain('public_freerolls');

    const qualSrc = read('pages/api/freerolls/[id]/qualifications.js');
    expect(qualSrc).toContain('verifyPin');
    expect(qualSrc).not.toContain('req.body?.manager_pin_staff_id');
  });

  it('wires all Phase 3 room-wide UI hooks, public embed, offline cache, and CI Postgres proof', () => {
    expect(read('pages/commander/freerolls.js')).toContain('FreerollPodiumScanner');
    expect(read('pages/commander/freerolls.js')).toContain('StaffPinModal');
    expect(read('pages/commander/freerolls.js')).toContain('saveOfflineFreerollRoster');
    expect(read('pages/commander/freerolls/public/[id].js')).toContain('/api/commander/freerolls/public');
    expect(read('pages/commander/rewards/[venueId].js')).toContain('public_freerolls');
    expect(read('pages/commander/displays/waitlist.js')).toContain('ActiveFreerollTicker');
    expect(read('pages/commander/waitlist/status/[id].js')).toContain('ActiveFreerollTicker');
    expect(read('pages/commander/dealer/[tableNumber].js')).toContain('ActiveFreerollTicker');
    expect(read('pages/commander/members/[id].js')).toContain('MemberFreerollHistoryCard');
    expect(read('pages/commander/td/[tournamentId]/index.js')).toContain('Boss');
    expect(read('.github/workflows/ci.yml')).toContain('bash scripts/ci/test-freerolls-concurrency.sh');

    for (const col of ['deferred_to_freeroll_id', 'voucher_claimed_amount', 'session_breakdown', 'bagged_chips', 'source_flight_id']) {
      expect(QUALIFICATION_COLUMNS).toContain(col);
    }

    const sql = read('supabase/migrations/20261213230000_commander_freerolls_phase3_master_suite.sql');
    expect(sql.startsWith('-- @live-proof: EXISTS')).toBe(true);
    expect(sql).toContain('idx_commander_player_sessions_venue_checkin');
    expect(sql).toContain('commander_freeroll_seed_batch');
    expect(sql).toContain('commander_freeroll_defer_or_voucher');
    expect(sql).toContain('SECURITY INVOKER');
    expect(sql).toContain("SET search_path = ''");
    expect(sql).toContain('FOR UPDATE');
  });
});
