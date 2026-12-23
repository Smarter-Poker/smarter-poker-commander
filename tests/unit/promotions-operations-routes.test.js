/**
 * Promotions operations (2026-12-11, lane 3): the real route handlers on the
 * in-memory database with the real auth.js.
 *  - High Hands list: an ended period is reported Ready To Award, read twice,
 *    and nothing is paid or written.
 *  - Promotions Now, the ledger, the results and the room setting.
 *  - A Bad Beat Jackpot payout and a Close Period award put a takeover on the
 *    TVs through the existing takeover route, unless the room turned it off.
 *  - A drawing keeps its dispute record.
 *  - The award route takes a role stored in any case.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { installDeskPatch } from './helpers/cmdRpcHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/promotionTotals', () => ({ recomputePromotionTotals: vi.fn(async () => null) }));
vi.mock('../../src/lib/commander/socialAutoPost', () => ({ publishVenueSocialEvent: vi.fn(async () => null) }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: vi.fn(async () => 'America/Chicago'),
  fetchVenueBusinessContext: vi.fn(async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 })),
}));

const { default: highHands } = await import('../../pages/api/high-hands/index.js');
const { default: highHandOne } = await import('../../pages/api/high-hands/[id].js');
const { default: promotions } = await import('../../pages/api/promotions/index.js');
const { default: promotionsNow } = await import('../../pages/api/promotions/now.js');
const { default: ledger } = await import('../../pages/api/promotions/ledger.js');
const { default: results } = await import('../../pages/api/promotions/results.js');
const { default: drawingRoute } = await import('../../pages/api/promotions/[id]/drawing.js');
const { default: awardOne } = await import('../../pages/api/promotions/[id]/awards/[awardId].js');
const { verifyDrawingRecord } = await import('../../src/lib/commander/drawingRecord');

const VENUE = 12;
const MANAGER = staffRow('mgr-a', VENUE, 'manager');
const MANAGER_CAPS = staffRow('mgr-caps', VENUE, 'Manager');
const FLOOR = staffRow('floor-a', VENUE, 'floor');

const minutesAgo = (m) => new Date(Date.now() - m * 60000).toISOString();

function seed(extra = {}) {
  const db = resetWithExtras({
    commander_staff: [MANAGER, MANAGER_CAPS, FLOOR],
    commander_venue_settings: [{ venue_id: VENUE, desk_customization: { dual_custody_promo_threshold: 0 }, updated_at: minutesAgo(1000) }],
    commander_promotions: [],
    commander_high_hands: [],
    commander_promotion_awards: [],
    commander_progressive_jackpots: [],
    commander_cash_transactions: [],
    commander_activity_log: [],
    profiles: [],
    ...extra,
  });
  installDeskPatch(db);
  return db;
}

// A five-minute interval running all day: a boundary is never more than five
// minutes away, and a period started 20 minutes ago has ended.
const hhPromo = (settings = {}) => ({
  id: 'hhp', venue_id: VENUE, name: 'High Hand', promotion_type: 'high_hand', status: 'active', is_active: true,
  prize_value: 200, start_time: null, end_time: null,
  settings: { interval_minutes: 5, period_started_at: minutesAgo(20), ...settings },
});
const hand = (id, rank, createdMinutesAgo, extra = {}) => ({
  id, venue_id: VENUE, promotion_id: 'hhp', player_name: `Player ${id}`, hand_rank: String(rank), notes: `Hand ${id}`,
  verified: true, verified_at: minutesAgo(createdMinutesAgo), status: 'verified', created_at: minutesAgo(createdMinutesAgo), prize_amount: null, ...extra,
});

describe('high-hand period: Ready To Award on read, never paid on read', () => {
  beforeEach(() => {
    // This fixture is one ended interval within a single room business day.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T18:02:00Z'));
    seed({ commander_promotions: [hhPromo()], commander_high_hands: [hand('a', 8, 15), hand('b', 6, 14)] });
  });
  afterEach(() => vi.useRealTimers());

  it('reports the ended period with its winner and writes nothing, read after read', async () => {
    const before = harness.db.writes.length;
    const first = await call(highHands, { method: 'GET', headers: await staffHeader(MANAGER) });
    const second = await call(highHands, { method: 'GET', headers: await staffHeader(MANAGER) });
    expect(first.statusCode).toBe(200);
    expect(first.body.period.state).toBe('ready_to_award');
    expect(first.body.period.winner.id).toBe('a');
    expect(first.body.period.prize_pool).toBe(200);
    expect(second.body.period.state).toBe('ready_to_award');
    expect(harness.db.writes.length).toBe(before);
    expect(harness.db.tables.commander_cash_transactions).toHaveLength(0);
    expect(harness.db.tables.commander_high_hands.every((h) => h.status !== 'paid')).toBe(true);
  });

  it('Promotions Now offers Award Winner for it, enabled only for an owner or manager', async () => {
    const res = await call(promotionsNow, { method: 'GET', headers: await staffHeader(MANAGER) });
    expect(res.statusCode).toBe(200);
    const item = res.body.data.attention.find((a) => a.kind === 'ready_to_award');
    expect(item).toMatchObject({ hand_id: 'a', action: 'highhand.close_period', amount: 200 });
    expect(res.body.data.permissions['highhand.close_period']).toBe(true);
    const floor = await call(promotionsNow, { method: 'GET', headers: await staffHeader(FLOOR) });
    expect(floor.body.data.permissions['highhand.close_period']).toBe(false);
    expect(res.body.data.tv_big_wins).toBe(true);
  });
});

describe('Promotions Now with nothing to do', () => {
  beforeEach(() => seed());
  it('returns empty lists', async () => {
    const res = await call(promotionsNow, { method: 'GET', headers: await staffHeader(MANAGER) });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.attention).toEqual([]);
    expect(res.body.data.high_hand).toBe(null);
  });
});

describe('big wins on the TVs through the existing takeover route', () => {
  const bbjSeed = (desk = {}) => seed({
    commander_venue_settings: [{ venue_id: VENUE, desk_customization: { dual_custody_promo_threshold: 0, ...desk }, updated_at: minutesAgo(1000) }],
    commander_progressive_jackpots: [{ id: 'jp', venue_id: VENUE, name: 'Bad Beat Jackpot', current_amount: 10000, seed_amount: 2000, status: 'active' }],
  });
  const payout = async () => call(promotions, {
    method: 'POST',
    headers: await staffHeader(MANAGER),
    body: { resource: 'jackpot', venue_id: VENUE, action: 'payout_jackpot', jackpot_id: 'jp', payout_amount: 10000, loser_pct: 50, winner_pct: 25, table_pct: 25, loser_name: 'Ana Loser', table_number: 4 },
  });
  const takeover = () => harness.db.tables.commander_venue_settings[0].desk_customization?.tc_config?.tv_takeover;

  it('a Bad Beat payout puts "Bad Beat Jackpot Hit" on the TVs', async () => {
    bbjSeed();
    const res = await payout();
    expect(res.statusCode).toBe(200);
    expect(res.body.tv_takeover).toMatchObject({ sent: true });
    expect(takeover()).toMatchObject({ kind: 'bbj', headline: 'Bad Beat Jackpot Hit', subtext: 'Ana Loser - Table 4', amount: '$10,000' });
    const log = harness.db.tables.commander_activity_log.find((l) => l.event_type === 'tv_takeover_trigger');
    expect(log).toBeTruthy();
  });

  it('a room that turned it off gets no takeover, and the payout still succeeds', async () => {
    bbjSeed({ promotions: { tv_big_wins: false } });
    const res = await payout();
    expect(res.statusCode).toBe(200);
    expect(res.body.tv_takeover).toMatchObject({ sent: false, skipped: true });
    expect(takeover()).toBeUndefined();
  });

  it('a second payout click is refused and announces nothing more', async () => {
    bbjSeed();
    await payout();
    const rows = harness.db.tables.commander_cash_transactions.length;
    expect(rows).toBeGreaterThan(0);
    const again = await payout();
    expect(again.statusCode).toBe(400);
    expect(harness.db.tables.commander_cash_transactions).toHaveLength(rows);
  });

  it('Close Period And Award Winner announces the winner; a second click pays nothing', async () => {
    seed({ commander_promotions: [hhPromo()], commander_high_hands: [hand('a', 8, 15)] });
    const body = { action: 'pay', prize_amount: 200, promotion_id: 'hhp', close_period: true };
    const res = await call(highHandOne, { method: 'PUT', query: { id: 'a' }, headers: await staffHeader(MANAGER), body });
    expect(res.statusCode).toBe(200);
    expect(res.body.tv_takeover).toMatchObject({ sent: true });
    expect(takeover()).toMatchObject({ kind: 'high_hand', headline: 'High Hand Winner' });
    const again = await call(highHandOne, { method: 'PUT', query: { id: 'a' }, headers: await staffHeader(MANAGER), body });
    expect(again.statusCode).toBe(400);
    expect(harness.db.tables.commander_cash_transactions).toHaveLength(1);
  });

  it('a manager can turn it off; floor cannot', async () => {
    seed();
    const floor = await call(promotions, { method: 'POST', headers: await staffHeader(FLOOR), body: { resource: 'settings', venue_id: VENUE, tv_big_wins: false } });
    expect(floor.statusCode).toBe(403);
    const mgr = await call(promotions, { method: 'POST', headers: await staffHeader(MANAGER), body: { resource: 'settings', venue_id: VENUE, tv_big_wins: false } });
    expect(mgr.statusCode).toBe(200);
    const read = await call(promotions, { method: 'GET', query: { resource: 'settings' }, headers: await staffHeader(MANAGER) });
    expect(read.body.data.tv_big_wins).toBe(false);
  });
});

describe('role comparison ignores case', () => {
  it('an award is approved by a staff row stored as "Manager"', async () => {
    seed({
      commander_promotions: [{ id: 'p1', venue_id: VENUE, name: 'Promo', promotion_type: 'other', prize_type: 'cash', status: 'active' }],
      commander_promotion_awards: [{ id: 'aw1', promotion_id: 'p1', venue_id: VENUE, status: 'pending', prize_value: 50, player_name: 'Ana', award_type: 'other' }],
    });
    const res = await call(awardOne, { method: 'PUT', query: { id: 'p1', awardId: 'aw1' }, headers: await staffHeader(MANAGER_CAPS), body: { action: 'approve' } });
    expect(res.statusCode).toBe(200);
    expect(harness.db.tables.commander_promotion_awards[0].status).toBe('approved');
    const floor = await call(awardOne, { method: 'PUT', query: { id: 'p1', awardId: 'aw1' }, headers: await staffHeader(FLOOR), body: { action: 'pay' } });
    expect(floor.statusCode).toBe(403);
  });
});

describe('drawing dispute record', () => {
  it('a draw stores the entrants, tickets, method and receipt, and the list says it checks', async () => {
    seed({
      commander_promotions: [{
        id: 'd1', venue_id: VENUE, name: 'Friday Drawing', promotion_type: 'drawing', prize_type: 'cash', prize_value: 0, status: 'active', updated_at: minutesAgo(5),
        settings: { drawing: { entries: [
          { key: 'n:ana', player_name: 'Ana', manual_tickets: 2, qualifying_tickets: 0 },
          { key: 'n:bo', player_name: 'Bo', manual_tickets: 1, qualifying_tickets: 0 },
        ], draws: [{ id: 'old', drawn_at: minutesAgo(9000), seed: 'ab', total_tickets: 1, ticket_index: 0, winner: { key: 'n:zed', player_name: 'Zed' } }] } },
      }],
      commander_self_exclusions: [],
    });
    const res = await call(drawingRoute, { method: 'POST', query: { id: 'd1' }, headers: await staffHeader(MANAGER), body: { action: 'draw' } });
    expect(res.statusCode).toBe(200);
    const last = res.body.data.last_draw;
    expect(last.record.entrants.map((e) => [e.player_name, e.tickets])).toEqual([['Ana', 2], ['Bo', 1]]);
    expect(verifyDrawingRecord(last.record).ok).toBe(true);
    const list = await call(drawingRoute, { method: 'GET', query: { id: 'd1' }, headers: await staffHeader(MANAGER) });
    const fresh = list.body.data.draws.find((d) => d.id === last.id);
    expect(fresh.record_check).toMatchObject({ present: true, ok: true, winner_matches: true });
    expect(list.body.data.draws.find((d) => d.id === 'old').record_check).toEqual({ present: false });
  });
});

describe('ledger and results routes', () => {
  it('the ledger lists cage payouts and awards for the day; floor can read, a dealer cannot', async () => {
    const now = new Date().toISOString();
    seed({
      commander_staff: [MANAGER, FLOOR, staffRow('dealer-a', VENUE, 'dealer')],
      commander_promotions: [{ id: 'p1', venue_id: VENUE, name: 'Promo One' }],
      commander_promotion_awards: [{ id: 'aw', venue_id: VENUE, promotion_id: 'p1', player_name: 'Ana', prize_value: 75, status: 'paid', created_at: now, paid_at: now, approved_at: now, approved_by: 'mgr-a' }],
      commander_cash_transactions: [
        { id: 'c1', venue_id: VENUE, amount: 75, player_name: 'Ana', idempotency_key: 'promo-payout:award:aw', notes: '[PROMO PAYOUT] Promo One', created_at: now, processed_by: 'mgr-a' },
        { id: 'c2', venue_id: VENUE, amount: 999, player_name: 'Not A Promo', idempotency_key: 'buyin:x', created_at: now },
      ],
    });
    const res = await call(ledger, { method: 'GET', headers: await staffHeader(FLOOR) });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.report.cage_paid_out).toBe(75);
    expect(res.body.data.rows.map((r) => r.event).sort()).toEqual(['Award Paid', 'Award Recorded', 'Cage Payout']);
    expect(res.body.data.rows.find((r) => r.event === 'Cage Payout').by).toBe('manager mgr-a');
    const dealer = await call(ledger, { method: 'GET', headers: await staffHeader(staffRow('dealer-a', VENUE, 'dealer')) });
    expect(dealer.statusCode).toBe(403);
    const bad = await call(ledger, { method: 'GET', query: { from: '2026-12-10', to: '2026-12-01' }, headers: await staffHeader(FLOOR) });
    expect(bad.statusCode).toBe(400);
  });

  it('results compare a windowed promotion and name the sources read', async () => {
    seed({
      commander_promotions: [{ id: 'hh', venue_id: VENUE, name: 'Happy Hour', promotion_type: 'happy_hour', status: 'active', start_time: '16:00', end_time: '18:00', days_of_week: [3], created_at: minutesAgo(60 * 24 * 10) }],
      commander_table_sessions: [],
      commander_waitlist_history: [],
      commander_waitlist: [],
    });
    const res = await call(results, { method: 'GET', headers: await staffHeader(MANAGER) });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.results[0]).toMatchObject({ id: 'hh', baseline: 'same_weekday' });
    expect(res.body.data.sources.seat_sessions.rows).toBe(0);
    const floor = await call(results, { method: 'GET', headers: await staffHeader(FLOOR) });
    expect(floor.statusCode).toBe(403);
  });
});

describe('TVs see a windowed promotion only during its hours', () => {
  it('status=active leaves out a promotion outside its hours; status=all lists it with running_now', async () => {
    // A window that closed an hour ago and opens again tomorrow.
    seed({
      commander_promotions: [
        { id: 'closed', venue_id: VENUE, name: 'Window Closed', promotion_type: 'happy_hour', status: 'active', is_active: true, start_time: '00:00', end_time: '00:01', created_at: minutesAgo(10) },
        { id: 'allday', venue_id: VENUE, name: 'All Day', promotion_type: 'splash_pot', status: 'active', is_active: true, created_at: minutesAgo(10) },
      ],
    });
    const tv = await call(promotions, { method: 'GET', query: { status: 'active' }, headers: await staffHeader(MANAGER) });
    const ids = tv.body.data.promotions.map((p) => p.id);
    // Unless the test runs in the first minute after midnight Central.
    expect(ids).toContain('allday');
    const all = await call(promotions, { method: 'GET', query: { status: 'all' }, headers: await staffHeader(MANAGER) });
    expect(all.body.data.promotions.map((p) => p.id).sort()).toEqual(['allday', 'closed']);
    const closed = all.body.data.promotions.find((p) => p.id === 'closed');
    expect(typeof closed.running_now).toBe('boolean');
    if (!closed.running_now) expect(ids).not.toContain('closed');
    expect(harness.db.writes.filter((w) => w.table === 'commander_promotions')).toHaveLength(0);
  });
});
