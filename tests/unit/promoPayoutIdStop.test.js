/**
 * Expired-ID stop on promotion prize payouts (2026-12-23): high hands, award
 * create-and-pay, award pay and bad beat jackpot shares. Real routes over the
 * in-memory database, real staff PIN verification (fn_verify_staff_pin).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { installDeskPatch } from './helpers/cmdRpcHarness';
import { businessDateKey } from '../../src/lib/commander/businessDate';

const mockSendWebPush = vi.fn(async () => ({ sent: 1, failed: 0 }));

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
vi.mock('../../src/lib/commander/webPushSender', () => ({ sendWebPushToPlayer: (...args) => mockSendWebPush(...args) }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: vi.fn(async () => 'America/Chicago'),
  fetchVenueRolloverHour: vi.fn(async () => 0),
  fetchVenueBusinessContext: vi.fn(async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 })),
}));
vi.mock('../../src/lib/commander/bigWinTakeover', () => ({
  announceBigWin: vi.fn(async () => ({ sent: true })),
  readBigWinsEnabled: vi.fn(async () => true),
  BIG_WIN_SETTING_PATH: ['promotions', 'tv_big_wins'],
}));

const { default: highHandsIndex } = await import('../../pages/api/high-hands/index.js');
const { default: highHandId } = await import('../../pages/api/high-hands/[id].js');
const { default: promotionsIndex } = await import('../../pages/api/promotions/index.js');
const { default: promoAwards } = await import('../../pages/api/promotions/[id]/awards.js');
const { default: promoAwardId } = await import('../../pages/api/promotions/[id]/awards/[awardId].js');
const { default: promoDrawing } = await import('../../pages/api/promotions/[id]/drawing.js');
const { default: promoLedger } = await import('../../pages/api/promotions/ledger.js');
const { default: jackpotLedger } = await import('../../pages/api/promotions/jackpot-ledger.js');
const { default: closeDayHandler } = await import('../../pages/api/close-day.js');
const { default: leaderboardEntries } = await import('../../pages/api/leaderboards/[id]/entries.js');

const {
  validateFeltPhotoProof,
  draftPromoW2gTaxEvent,
  computePromoFundSolvency,
  DEFAULT_DUAL_CUSTODY_PROMO_THRESHOLD,
} = await import('../../src/lib/commander/promotionCompliance.js');
const { extractProofPhotoTag, stripPaidTag } = await import('../../src/lib/commander/handScore.js');
const { computeDayMoneySummary, computeDayPromotionsTieOut } = await import('../../src/lib/commander/dayMoneySummary.js');
const { buildAccountingJournalLines } = await import('../../src/lib/commander/accountingExport.js');
const { canDo, rolesFor } = await import('../../src/lib/commander/promotionRoles.js');

const VENUE = 55;
const PIN_MGR1 = '1111';
const PIN_MGR2 = '2222';
const PIN_CASHIER = '3333';
const PIN_FLOOR = '4444';

const MANAGER_1 = { ...staffRow('mgr-1', VENUE, 'manager'), display_name: 'Manager One', pin_code: PIN_MGR1 };
const MANAGER_2 = { ...staffRow('mgr-2', VENUE, 'manager'), display_name: 'Manager Two', pin_code: PIN_MGR2 };
const CASHIER = { ...staffRow('cash-1', VENUE, 'cashier'), display_name: 'Cage Cashier', pin_code: PIN_CASHIER };
const ADMIN = { ...staffRow('adm-1', VENUE, 'admin'), display_name: 'Club Admin', pin_code: '5555' };
const FLOOR = { ...staffRow('flr-1', VENUE, 'floor'), display_name: 'Floor Staff', pin_code: PIN_FLOOR };

const TINY_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function seed(extra = {}) {
  const db = resetWithExtras({
    commander_staff: [MANAGER_1, MANAGER_2, CASHIER, ADMIN, FLOOR],
    commander_venue_settings: [{ venue_id: VENUE, desk_customization: {}, updated_at: new Date(Date.now() - 600000).toISOString() }],
    commander_venues: [{ id: VENUE, name: 'Test Card Club' }],
    commander_members: [],
    commander_self_exclusions: [],
    commander_promotions: [],
    commander_promotion_awards: [],
    commander_high_hands: [],
    commander_progressive_jackpots: [],
    commander_jackpot_ledger: [],
    commander_cash_transactions: [],
    commander_tax_events: [],
    commander_print_jobs: [],
    commander_notifications: [],
    commander_player_preferences: [],
    commander_floor_operation_receipts: [],
    commander_comp_redemptions: [],
    commander_member_comp_log: [],
    commander_day_closes: [],
    commander_room_openings: [],
    commander_table_sessions: [],
    commander_tables: [],
    commander_games: [],
    commander_tournaments: [],
    commander_tournament_entries: [],
    commander_activity_log: [],
    commander_audit_logs: [],
    profiles: [],
    ...extra,
  });
  db.uniqueKeys = {
    commander_floor_operation_receipts: ['venue_id', 'request_id'],
  };
  installDeskPatch(db);
  db.rpcHandlers.fn_verify_staff_pin = async (params) => {
    const match = (db.tables.commander_staff || []).find(
      (s) => String(s.venue_id) === String(params?.p_venue_id)
        && s.is_active !== false
        && String(s.pin_code || '') === String(params?.p_pin || '')
    );
    return { data: match ? match.id : null, error: null };
  };
  // Mirror Postgres `created_at timestamptz not null default now()` on receipts table
  const realFrom = db.client.from;
  db.client.from = (tableName) => {
    const builder = realFrom(tableName);
    if (tableName === 'commander_floor_operation_receipts') {
      const realInsert = builder.insert;
      builder.insert = (payload) => {
        const stamped = Array.isArray(payload)
          ? payload.map((r) => ({ created_at: new Date().toISOString(), ...r }))
          : { created_at: new Date().toISOString(), ...payload };
        return realInsert.call(builder, stamped);
      };
    }
    return builder;
  };
  // Stand-in for public.log_audit_event (12 arguments, the last two defaulted,
  // as production has it): one row per call, returning its id.
  db.tables.commander_audit_logs = db.tables.commander_audit_logs || [];
  db.rpcHandlers.log_audit_event = async (args) => {
    const id = `audit-${db.tables.commander_audit_logs.length + 1}`;
    db.tables.commander_audit_logs.push({ id, action: args.p_action, venue_id: args.p_venue_id, staff_id: args.p_staff_id, metadata: args.p_metadata });
    return { data: id, error: null };
  };
  return db;
}

beforeEach(() => {
  mockSendWebPush.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});


const EXPIRED = 'aaaaaaaa-0000-4000-8000-0000000000e1';
const CURRENT = 'aaaaaaaa-0000-4000-8000-0000000000c1';
const members = () => [
  { id: EXPIRED, venue_id: VENUE, first_name: 'Ed', last_name: 'Expired', membership_status: 'active', id_expiry: '2020-01-31' },
  { id: CURRENT, venue_id: VENUE, first_name: 'Cara', last_name: 'Current', membership_status: 'active', id_expiry: '2099-12-31' },
];
const now = () => new Date().toISOString();
const cash = () => harness.db.tables.commander_cash_transactions;
const audited = () => JSON.stringify([...(harness.db.tables.commander_activity_log || []), ...(harness.db.tables.commander_audit_logs || [])]);
const key = () => `${Math.random().toString(16).slice(2, 10)}-1111-4111-8111-111111111111`;

const seedHand = () => seed({
  commander_members: members(),
  commander_promotions: [{ id: 'p-hh', venue_id: VENUE, name: 'Hourly HH', promotion_type: 'high_hand', status: 'active' }],
  commander_high_hands: [{ id: 'hh-1', venue_id: VENUE, promotion_id: 'p-hh', player_name: 'Ed Expired', hand_rank: '8', notes: 'Quads', prize_amount: 100, status: 'verified', verified_at: now(), created_at: now() }],
});
const payHand = async (body = {}, who = MANAGER_1) => call(highHandId, {
  method: 'PUT', query: { id: 'hh-1' }, headers: { ...(await staffHeader(who)), 'idempotency-key': key() },
  body: { action: 'pay', prize_amount: 100, promotion_id: 'p-hh', member_id: EXPIRED, ...body },
});

describe('expired ID stops a cash prize payout', () => {
  it('high hand: refused with 409 and nothing paid', async () => {
    seedHand();
    const res = await payHand();
    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ success: false, code: 'ID_EXPIRED_UPDATE_REQUIRED', member_id: EXPIRED });
    expect(cash()).toHaveLength(0);
    expect(harness.db.tables.commander_high_hands[0].status).toBe('verified');
  });

  it('high hand: an override the audit log cannot record is refused and pays nothing', async () => {
    seedHand();
    const saved = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    try {
      const res = await payHand({ id_expired_override_reason: 'Passport shown at the window', id_override_pin: PIN_MGR2 });
      expect(res.statusCode).toBe(503);
      expect(res.body.code).toBe('ID_EXPIRED_OVERRIDE_NOT_RECORDED');
      expect(cash()).toHaveLength(0);
    } finally {
      if (saved !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = saved;
    }
  });

  it('high hand: a manager PIN with a reason pays once, audited; the next payout is stopped again', async () => {
    seedHand();
    process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'unit-service-role';
    const res = await payHand({ id_expired_override_reason: 'Passport shown at the window', id_override_pin: PIN_MGR2 });
    expect(res.statusCode).toBe(200);
    expect(cash()).toHaveLength(1);
    expect(audited()).toMatch(/id_expired_override/);
    expect(audited()).toMatch(/Passport shown at the window/);
    // Nothing is kept on the member: a new hand for the same member is stopped again.
    harness.db.tables.commander_high_hands.push({ id: 'hh-2', venue_id: VENUE, promotion_id: 'p-hh', player_name: 'Ed Expired', hand_rank: '8', notes: 'Quads', prize_amount: 100, status: 'verified', verified_at: now(), created_at: now() });
    const next = await call(highHandId, {
      method: 'PUT', query: { id: 'hh-2' }, headers: { ...(await staffHeader(MANAGER_1)), 'idempotency-key': key() },
      body: { action: 'pay', prize_amount: 100, promotion_id: 'p-hh', member_id: EXPIRED },
    });
    expect(next.statusCode).toBe(409);
    expect(cash()).toHaveLength(1);
  });

  it('high hand: a reason without a PIN, a wrong PIN, or a cashier PIN is refused and pays nothing', async () => {
    seedHand();
    const noPin = await payHand({ id_expired_override_reason: 'Passport shown' });
    expect(noPin.statusCode).toBe(403);
    expect(noPin.body.code).toBe('MANAGER_APPROVAL_REQUIRED');
    const wrong = await payHand({ id_expired_override_reason: 'Passport shown', id_override_pin: '9999' });
    expect(wrong.statusCode).toBe(403);
    expect(wrong.body.code).toBe('INVALID_OVERRIDE_PIN');
    const cashier = await payHand({ id_expired_override_reason: 'Passport shown', id_override_pin: PIN_CASHIER });
    expect(cashier.statusCode).toBe(403);
    expect(cashier.body.code).toBe('MANAGER_APPROVAL_REQUIRED');
    expect(cash()).toHaveLength(0);
  });

  it('high hand: a member with a current ID is paid as before', async () => {
    seedHand();
    const res = await payHand({ member_id: CURRENT });
    expect(res.statusCode).toBe(200);
    expect(cash()).toHaveLength(1);
  });

  it('award pay: a cash award to an expired member is stopped; a non-cash prize is not', async () => {
    seed({
      commander_members: members(),
      commander_promotions: [
        { id: 'p-cash', venue_id: VENUE, name: 'Promo', promotion_type: 'other', prize_type: 'cash', status: 'active' },
        { id: 'p-merch', venue_id: VENUE, name: 'Merch', promotion_type: 'other', prize_type: 'merchandise', status: 'active' },
      ],
      commander_promotion_awards: [
        { id: 'aw-c', promotion_id: 'p-cash', venue_id: VENUE, status: 'approved', prize_value: 50, player_name: 'Ed', award_type: 'other', metadata: { member_id: EXPIRED } },
        { id: 'aw-m', promotion_id: 'p-merch', venue_id: VENUE, status: 'approved', prize_value: 50, player_name: 'Ed', award_type: 'other', metadata: { member_id: EXPIRED } },
      ],
    });
    const pay = async (awardId, promo) => call(promoAwardId, {
      method: 'PUT', query: { id: promo, awardId }, headers: { ...(await staffHeader(MANAGER_1)), 'idempotency-key': key() }, body: { action: 'pay' },
    });
    const stopped = await pay('aw-c', 'p-cash');
    expect(stopped.statusCode).toBe(409);
    expect(stopped.body.code).toBe('ID_EXPIRED_UPDATE_REQUIRED');
    expect(harness.db.tables.commander_promotion_awards.find((a) => a.id === 'aw-c').status).toBe('approved');
    const merch = await pay('aw-m', 'p-merch');
    expect(merch.statusCode).toBe(200);
    expect(cash()).toHaveLength(0);
  });

  it('award create and pay: stopped before the award row is written', async () => {
    seed({
      commander_members: members(),
      commander_promotions: [{ id: 'p-cash', venue_id: VENUE, name: 'Promo', promotion_type: 'other', prize_type: 'cash', status: 'active' }],
    });
    const res = await call(promoAwards, {
      method: 'POST', query: { id: 'p-cash' }, headers: { ...(await staffHeader(MANAGER_1)), 'idempotency-key': key() },
      body: { player_name: 'Ed Expired', member_id: EXPIRED, prize_value: 50, mark_paid: true },
    });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('ID_EXPIRED_UPDATE_REQUIRED');
    expect(harness.db.tables.commander_promotion_awards).toHaveLength(0);
    expect(cash()).toHaveLength(0);
  });

  it('bad beat jackpot: an expired loser stops the payout and the pool is untouched', async () => {
    seed({
      commander_members: members(),
      commander_progressive_jackpots: [{ id: 'jp', venue_id: VENUE, name: 'Main Bad Beat', current_amount: 1000, seed_amount: 200, status: 'active' }],
    });
    const res = await call(promotionsIndex, {
      method: 'POST', headers: { ...(await staffHeader(MANAGER_1)), 'idempotency-key': key() },
      body: {
        resource: 'jackpot', action: 'payout_jackpot', venue_id: VENUE, jackpot_id: 'jp', payout_amount: 1000,
        loser_name: 'Ed Expired', loser_member_id: EXPIRED, winner_name: 'Cara', winner_member_id: CURRENT,
        table_number: 4, table_seats: 5, loser_pct: 50, winner_pct: 25, table_pct: 25, approver_pin: PIN_MGR2, photo_data_url: TINY_PNG_DATA_URL,
      },
    });
    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ code: 'ID_EXPIRED_UPDATE_REQUIRED', member_id: EXPIRED });
    expect(harness.db.tables.commander_progressive_jackpots[0].current_amount).toBe(1000);
    expect(cash()).toHaveLength(0);
  });
});

describe('a bad beat jackpot leaves the cage as one row per recipient (2026-12-23)', () => {
  const jackpotBody = (extra = {}) => ({
    resource: 'jackpot', action: 'payout_jackpot', venue_id: VENUE, jackpot_id: 'jp', payout_amount: 1000,
    loser_name: 'Cara Current', loser_member_id: CURRENT, winner_name: 'Walk In', table_number: 4, table_seats: 5,
    loser_pct: 50, winner_pct: 25, table_pct: 25, approver_pin: PIN_MGR2, photo_data_url: TINY_PNG_DATA_URL, ...extra,
  });
  const seedJackpot = () => seed({
    commander_members: members(),
    commander_progressive_jackpots: [{ id: 'jp', venue_id: VENUE, name: 'Main Bad Beat', current_amount: 1000, seed_amount: 200, status: 'active' }],
  });

  it('loser, winner and table share rows sum to the payout; the loser\'s row carries the loser\'s member', async () => {
    seedJackpot();
    const res = await call(promotionsIndex, { method: 'POST', headers: { ...(await staffHeader(MANAGER_1)), 'idempotency-key': key() }, body: jackpotBody() });
    expect(res.statusCode).toBe(200);
    expect(res.body.data?.cage_recorded ?? res.body.cage_recorded).toBe(true);
    const rows = cash();
    expect(rows.map((r) => r.idempotency_key.split(':').pop()).sort()).toEqual(['loser', 'table', 'winner']);
    expect(rows.every((r) => r.type === 'cash_out' && r.payment_method === 'cash')).toBe(true);
    expect(rows.reduce((t, r) => t + Number(r.amount), 0)).toBe(1000);
    const loser = rows.find((r) => r.idempotency_key.endsWith(':loser'));
    expect(loser.amount).toBe(500);
    expect(loser.notes).toContain(`[MEMBER:${CURRENT}]`);
    // A name typed by hand ties no member: the winner and table share rows carry none.
    expect(rows.filter((r) => /\[MEMBER:/.test(r.notes))).toHaveLength(1);
  });

  it('the W-2G draft for the loser names the loser\'s account, now that the screen sends the member', async () => {
    const LOSER_USER = 'bbbbbbbb-0000-4000-8000-0000000000u1';
    seed({
      commander_members: members().map((m) => (m.id === CURRENT ? { ...m, user_id: LOSER_USER } : m)),
      commander_progressive_jackpots: [{ id: 'jp', venue_id: VENUE, name: 'Main Bad Beat', current_amount: 4000, seed_amount: 200, status: 'active' }],
    });
    const res = await call(promotionsIndex, { method: 'POST', headers: { ...(await staffHeader(MANAGER_1)), 'idempotency-key': key() }, body: jackpotBody({ payout_amount: 4000 }) });
    expect(res.statusCode).toBe(200);
    const drafts = harness.db.tables.commander_tax_events || [];
    const loserDraft = drafts.find((d) => String(d.notes || '').includes(':loser'));
    expect(loserDraft, 'a W-2G draft for the 2000 loser share').toBeTruthy();
    expect(loserDraft.player_id).toBe(LOSER_USER);
    expect(Number(loserDraft.gross_amount)).toBe(2000);
  });
});

describe('the jackpot payout writes its cage cash one row per recipient, never one row for the whole payout', () => {
  it('every cage row in the jackpot payout is keyed by splitPayoutKey', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('pages/api/promotions/index.js', 'utf8');
    const start = src.indexOf("const cageSourceKey = `bbj:${jackpot_id}:${payoutStamp}`;");
    expect(start).toBeGreaterThan(0);
    const block = src.slice(start, src.indexOf('const split = {', start));
    const writes = block.match(/recordPromoPayout\(getSupabase\(\), \{[\s\S]*?\}\)\)/g) || [];
    expect(writes.length).toBe(1);
    expect(writes[0]).toMatch(/sourceKey: splitPayoutKey\(cageSourceKey, p\.part\)/);
    expect(writes[0]).toMatch(/memberId: p\.memberId/);
    expect(block).not.toMatch(/sourceKey: cageSourceKey[,\s]/);
  });
});

describe('the promotions ledger counts a split jackpot payout once', () => {
  it('from its cage rows; a share with no cage row is counted from the ledger row', async () => {
    const { splitPayoutBase, splitPayoutKey } = await import('../../src/lib/commander/splitPayoutKey');
    expect(splitPayoutBase('bbj:jp:1:loser')).toBe('bbj:jp:1');
    expect(splitPayoutBase('bbj:jp:1')).toBe('bbj:jp:1');
    expect(splitPayoutBase('high-hand:hh-1')).toBe('high-hand:hh-1');
    expect(splitPayoutKey('bbj:jp:1', 'table')).toBe('bbj:jp:1:table');
    expect(() => splitPayoutKey('bbj:jp:1', 'house')).toThrow(/unknown part/);
  });
});

describe('the payout stop, directly', () => {
  it('awardPaysCageCash: high hand and bad beat awards are paid at their own routes; non-cash prizes move no cash', async () => {
    const { awardPaysCageCash } = await import('../../src/lib/commander/promoPayoutIdStop');
    expect(awardPaysCageCash('other', 'cash')).toBe(true);
    expect(awardPaysCageCash('other', null)).toBe(true);
    expect(awardPaysCageCash('other', 'merchandise')).toBe(false);
    expect(awardPaysCageCash('high_hand', 'cash')).toBe(false);
    expect(awardPaysCageCash('bad_beat', 'cash')).toBe(false);
  });

  it('a payout already in the cage is never refused (a lost answer is replayed, not paid twice)', async () => {
    seed({ commander_members: members() });
    harness.db.tables.commander_cash_transactions.push({ id: 'c1', venue_id: VENUE, type: 'cash_out', amount: 100, idempotency_key: 'promo-payout:high-hand:hh-9' });
    const { refusePromoPayoutIfIdExpired } = await import('../../src/lib/commander/promoPayoutIdStop');
    const sent = {};
    const res = { status(c) { sent.status = c; return this; }, json(b) { sent.body = b; return this; } };
    const out = await refusePromoPayoutIfIdExpired(harness.client(), { body: {} }, res, {
      venueId: VENUE, actorStaff: MANAGER_1, route: 'test', winners: [{ memberId: EXPIRED, amount: 100 }], recordedKey: 'promo-payout:high-hand:hh-9',
    });
    expect(out.ok).toBe(true);
    expect(sent.status).toBeUndefined();
  });

  it('every caller names the cage key it writes, or the stop throws', async () => {
    const { refusePromoPayoutIfIdExpired } = await import('../../src/lib/commander/promoPayoutIdStop');
    await expect(refusePromoPayoutIfIdExpired(harness.client(), { body: {} }, {}, { venueId: VENUE, winners: [] })).rejects.toThrow(/recordedKey is required/);
  });

  it('every payout route stops before dual custody and before its first write', async () => {
    const { readFileSync } = await import('node:fs');
    for (const f of ['pages/api/high-hands/[id].js', 'pages/api/promotions/[id]/awards.js', 'pages/api/promotions/[id]/awards/[awardId].js', 'pages/api/promotions/index.js']) {
      const src = readFileSync(f, 'utf8');
      const stop = src.indexOf('refusePromoPayoutIfIdExpired(getSupabase()');
      expect(stop, f).toBeGreaterThan(0);
      const dual = src.indexOf('enforcePromoDualCustody(getSupabase()', stop - 1);
      expect(dual, `${f}: dual custody after the stop`).toBeGreaterThan(stop);
      expect(src.slice(stop, dual), f).not.toMatch(/\.(insert|update|upsert)\(|\.rpc\('fn_commander_promo_payout_atomic'/);
    }
  });
});
