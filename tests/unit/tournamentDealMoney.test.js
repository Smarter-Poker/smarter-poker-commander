/**
 * Whose money a tournament deal is (2026-12-24).
 *
 * The deal screen posted `payouts` to an action that wanted `players`, so every
 * deal was refused and quietly saved another way: nothing recorded what was
 * agreed, the money "saved for 1st" sat inside the chip leader's share win or
 * lose, and the saved table was read by place although it is in chip order.
 * Real handlers, real auth.js, in-memory database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {}, default: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), logAudit: vi.fn(async () => null), AuditActions: {} }));
vi.mock('../../src/lib/commander/dedicatedLedgerAdapter', () => ({
  readDedicatedRows: async () => ({ available: false, rows: [] }),
  insertDedicatedRow: vi.fn(async () => ({ available: false })),
  toCents: (n) => Math.round(Number(n) * 100),
  fromCents: (n) => Number(n) / 100,
  toVenueIdInt: (v) => Number(v),
  toUuidOrNull: (v) => v || null,
}));
vi.mock('../../src/lib/commander/twilio', () => ({ sendSMS: vi.fn(), isTwilioConfigured: () => false }));
vi.mock('../../src/lib/commander/pushNotifications', () => ({ sendPushNotification: vi.fn(), isOneSignalConfigured: () => false }));
vi.mock('../../src/lib/commander/socialAutoPost', () => ({ publishVenueSocialEvent: vi.fn() }));
vi.mock('../../src/lib/commander/leagueStandings', () => ({ applyTournamentToLeagues: vi.fn() }));
vi.mock('../../src/lib/commander/taxEvents', () => ({ recordTournamentTaxEvent: vi.fn(async () => null) }));
vi.mock('../../src/lib/commander/tournamentAutoBreak', () => ({ checkAndExecuteAutoBreak: vi.fn(async () => null) }));
vi.mock('../../src/lib/commander/alternateNotifications', () => ({ notifyNextAlternates: vi.fn() }));
vi.mock('../../src/lib/commander/releaseEventTables', () => ({ releaseEventTables: vi.fn(async () => null) }));
vi.mock('../../src/lib/commander/tournamentBounty', () => ({ applyKnockoutBounty: vi.fn(async () => ({ awarded: false })) }));


const { default: payout } = await import('../../pages/api/tournaments/[id]/payout.js');
const { default: eliminate } = await import('../../pages/api/tournaments/[id]/eliminate.js');
const { dealPayoutTable, recordedDealAmount, dealSavedForFirst } = await import('../../src/lib/commander/recordedDeal');
const { prizePoolCounts } = await import('../../src/lib/commander/prizePoolCounts');
const { milestoneSeatNextStep } = await import('../../src/lib/commander/milestoneSeat');

const FLOOR = staffRow('floor-a', 12, 'floor', { display_name: 'Frankie Floor' });
const CASHIER = staffRow('cash-a', 12, 'cashier');
const entry = (id) => harness.db.tables.commander_tournament_entries.find((e) => e.id === id);
const event = () => harness.db.tables.commander_tournaments[0];

function installClaim(db) {
  db.rpcHandlers.commander_claim_finish_position = (a) => {
    const live = db.tables.commander_tournament_entries.filter((e) => e.tournament_id === a.p_tournament_id && ['active', 'seated', 'registered'].includes(e.status));
    const e = live.find((x) => x.id === a.p_entry_id);
    if (!e) return { data: [], error: null };
    const place = live.length;
    Object.assign(e, {
      status: 'eliminated', finish_position: place, eliminated_by: a.p_eliminated_by,
      eliminated_at: new Date().toISOString(),
    });
    return { data: [{ finish_position: place, remaining_after: live.length - 1, entry: { ...e } }], error: null };
  };
}


// Ten paid entries at $200: a $2,000 pool. Three players left, in chip order.
function seed(settings = {}) {
  const db = resetWithExtras({
    commander_staff: [FLOOR, CASHIER],
    commander_tournaments: [{
      id: 't-1', venue_id: 12, name: 'Deal Event', status: 'running', buyin_amount: 200, buyin_fee: 20,
      rebuy_amount: 0, addon_amount: 0, guaranteed_pool: 0, actual_prizepool: null, final_payouts: null,
      payout_structure: [{ position: 1, percentage: 50 }, { position: 2, percentage: 30 }, { position: 3, percentage: 20 }],
      settings: { clock_state: { isRunning: true, levelStartedAt: '2026-12-24T01:00:00.000Z' }, ...settings },
      updated_at: '2026-12-24T01:00:00.000Z',
    }],
    commander_tournament_entries: Array.from({ length: 10 }, (_, i) => ({
      id: `e-${i + 1}`, tournament_id: 't-1', player_name: `Player ${i + 1}`, player_id: null,
      status: i < 3 ? 'seated' : 'eliminated', finish_position: i < 3 ? null : 13 - i,
      current_chips: i < 3 ? 50000 - i * 10000 : 0, rebuy_count: 0, addon_taken: false, payout_amount: null, metadata: {},
    })),
    commander_print_jobs: [], poker_venues: [{ id: 12, name: 'Fixture Club' }],
    commander_venue_settings: [{ venue_id: 12 }], commander_activity_log: [], commander_audit_logs: [],
  });
  installClaim(db);
  return db;
}
const applyDeal = async (body = {}, row = FLOOR) => call(payout, {
  method: 'PUT', query: { id: 't-1' }, headers: await staffHeader(row),
  body: {
    deal_only: true, denomination: 1, send_slips: false, deal: { mode: 'icm', saved_for_first: 200 },
    payouts: [
      { entry_id: 'e-1', position: 1, amount: 700, chips: 50000 },
      { entry_id: 'e-2', position: 2, amount: 600, chips: 40000 },
      { entry_id: 'e-3', position: 3, amount: 500, chips: 30000 },
    ],
    ...body,
  },
});
const bust = async (entryId) => call(eliminate, {
  method: 'POST', query: { id: 't-1' }, headers: await staffHeader(FLOOR), body: { entry_id: entryId },
});

describe('recording a deal', () => {
  beforeEach(() => { seed(); });

  it('allowed: one save records the shares, the agreement and the money left to play for, and leaves the clock alone', async () => {
    const res = await applyDeal();
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({ updated: 3, deal_recorded: true, saved_for_first: 200 });
    expect(event().settings.approved_deal).toMatchObject({ mode: 'icm', saved_for_first: 200, total_pool: 2000 });
    expect(event().settings.approved_deal.players.map((p) => [p.entry_id, p.chips, p.amount]))
      .toEqual([['e-1', 50000, 700], ['e-2', 40000, 600], ['e-3', 30000, 500]]);
    expect(event().settings.clock_state).toEqual({ isRunning: true, levelStartedAt: '2026-12-24T01:00:00.000Z' });
    expect(entry('e-1').status).toBe('seated');
  });

  it('a clock change made while the deal is saved is kept', async () => {
    const real = harness.db.rpcHandlers.fn_commander_record_tournament_payouts;
    harness.db.rpcHandlers.fn_commander_record_tournament_payouts = (args) => {
      Object.assign(event(), { settings: { ...event().settings, clock_state: { isRunning: false } }, updated_at: '2026-12-24T01:05:00.000Z' });
      return real(args);
    };
    expect((await applyDeal()).statusCode).toBe(200);
    expect(event().settings.clock_state).toEqual({ isRunning: false });
    expect(event().settings.approved_deal.saved_for_first).toBe(200);
  });

  it('restricted: shares plus the saved money over the pool are refused, and nothing is written', async () => {
    const res = await applyDeal({ deal: { mode: 'icm', saved_for_first: 201 } });
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('PAYOUTS_EXCEED_PRIZE_POOL');
    expect(entry('e-1').payout_amount).toBeNull();
    expect(event().final_payouts).toBeNull();
    expect(event().settings.approved_deal).toBeUndefined();
  });

  it('restricted: a cashier cannot approve a deal, and a player outside the event cannot be in one', async () => {
    expect((await applyDeal({}, CASHIER)).statusCode).toBe(403);
    const res = await applyDeal({ payouts: [{ entry_id: 'e-1', position: 1, amount: 700 }, { entry_id: 'nobody', position: 2, amount: 100 }] });
    expect(res.statusCode).toBe(404);
    expect(entry('e-1').payout_amount).toBeNull();
    expect(event().settings.approved_deal).toBeUndefined();
  });

  it('clearing the deal clears what was agreed', async () => {
    await applyDeal();
    const res = await applyDeal({ payouts: [], clear: true, deal: undefined });
    expect(res.statusCode).toBe(200);
    expect(event().settings.approved_deal).toBeUndefined();
    expect(event().settings.clock_state.isRunning).toBe(true);
  });
});

describe('playing out a deal', () => {
  beforeEach(async () => { seed(); await applyDeal(); });

  it('the saved money goes to whoever wins, not to the chip leader', async () => {
    expect((await bust('e-1')).statusCode).toBe(200); // the chip leader is third
    expect(entry('e-1')).toMatchObject({ finish_position: 3, payout_amount: 700 });
    expect((await bust('e-3')).statusCode).toBe(200);
    expect(entry('e-3')).toMatchObject({ finish_position: 2, payout_amount: 500 });
    expect(entry('e-2')).toMatchObject({ status: 'winner', finish_position: 1, payout_amount: 800 });
    const total = harness.db.tables.commander_tournament_entries.reduce((s, e) => s + (Number(e.payout_amount) || 0), 0);
    expect(total).toBe(2000);
  });

  it('saving the places decided so far keeps the shares of the players still in', async () => {
    await bust('e-1');
    const res = await applyDeal({ deal: undefined, payouts: [{ entry_id: 'e-1', position: 3, amount: 700 }] });
    expect(res.statusCode).toBe(200);
    expect(event().final_payouts.map((r) => r.entry_id).sort()).toEqual(['e-1', 'e-2', 'e-3']);
    expect(event().settings.approved_deal.saved_for_first).toBe(200);
  });

  it('the payouts screen is told what was recorded for the finisher, by player', async () => {
    await bust('e-1');
    const res = await call(payout, { method: 'GET', query: { id: 't-1', mode: 'calculate' }, headers: await staffHeader(FLOOR) });
    const third = res.body.data.calculated_payouts.find((r) => r.position === 3);
    expect(third).toMatchObject({ entry_id: 'e-1', recorded_amount: 700 });
    expect(res.body.data.saved_for_first).toBe(200);
  });

  it('the public table shows finishers at their place, the rest on the open places, and adds up to the pool', () => {
    const deal = event().final_payouts;
    const rows = dealPayoutTable(deal, [
      { id: 'e-1', finish_position: 3, payout_amount: 700 }, { id: 'e-2' }, { id: 'e-3' },
    ], dealSavedForFirst(event()));
    expect(rows).toEqual([{ position: 1, amount: 800 }, { position: 2, amount: 500 }, { position: 3, amount: 700 }]);
  });
});

describe('a recorded share is found by player', () => {
  const rows = [{ entry_id: 'a', position: 1, amount: 700 }, { entry_id: 'b', position: 2, amount: 600 }];
  it('never by the place in the list', () => {
    expect(recordedDealAmount(rows, { entry_id: 'b', position: 1 })).toBe(600);
    expect(recordedDealAmount(rows, { entry_id: 'c', position: 1 })).toBeNull();
    expect(recordedDealAmount([{ position: 1, amount: 50 }], { entry_id: 'c', position: 1 })).toBe(50);
  });
  it('every screen that shows a deal goes through it', async () => {
    const { readFileSync } = await import('node:fs');
    for (const f of ['payouts', 'results']) {
      const text = readFileSync(`pages/commander/td/[tournamentId]/${f}.js`, 'utf8');
      expect(text).toContain('recordedDealAmount(');
      expect(text).not.toMatch(/dealTable\??\.?\[|final_payouts\.forEach/);
    }
    const screen = readFileSync('pages/commander/td/[tournamentId]/payouts.js', 'utf8');
    expect(screen).toContain('deal: { mode, saved_for_first: reserve }');
    expect(screen).toContain('settings_patch: { payout_denomination: next }');
    expect(screen).not.toMatch(/i === 0 \? reserve|apply_deal|existingSettings/);
    const route = readFileSync('pages/api/tournaments/[id]/payout.js', 'utf8');
    expect(route).not.toMatch(/\.update\(\{ settings:/);
  });
});

describe('one prize pool on every screen', () => {
  it('a waiting alternate and a cancelled entry are not in the pool', () => {
    expect(prizePoolCounts([
      { status: 'seated', rebuy_count: 1 }, { status: 'eliminated', addon_taken: true },
      { status: 'alternate', rebuy_count: 3, addon_taken: true }, { status: 'cancelled', rebuy_count: 5, addon_taken: true },
    ])).toEqual({ entries: 2, rebuys: 1, addons: 1 });
  });

  it('an alternate is never projected into a paid place, and the bust pays from the same pool the screen shows', async () => {
    seed();
    harness.db.tables.commander_tournament_entries.push(
      { id: 'alt', tournament_id: 't-1', player_name: 'Alt', status: 'alternate', current_chips: 90000, rebuy_count: 0 },
      { id: 'gone', tournament_id: 't-1', player_name: 'Gone', status: 'cancelled', rebuy_count: 4, addon_taken: true, current_chips: 0 },
    );
    const res = await call(payout, { method: 'GET', query: { id: 't-1', mode: 'calculate' }, headers: await staffHeader(FLOOR) });
    expect(res.body.data).toMatchObject({ prize_pool: 2000, total_entries: 10, total_rebuys: 0 });
    expect(res.body.data.calculated_payouts.map((r) => r.entry_id)).toEqual(['e-1', 'e-2', 'e-3']);
    expect((await bust('e-3')).body.data.payoutAmount).toBe(400);
  });

  it('no tournament route counts the field for the pool on its own', async () => {
    const { readFileSync, readdirSync } = await import('node:fs');
    const dir = 'pages/api/tournaments/[id]';
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.js'))) {
      const text = readFileSync(`${dir}/${f}`, 'utf8');
      expect(text.match(/collectedPrizePool\([^()]*\{\s*entries:/g) || [], f).toEqual([]);
    }
  });
});

describe('a milestone satellite seat', () => {
  beforeEach(() => { seed({ milestone_chip_target: 50000 }); });
  const claim = async () => call(payout, {
    method: 'POST', query: { id: 't-1' }, headers: await staffHeader(FLOOR), body: { action: 'claim_milestone_seat', entry_id: 'e-1' },
  });

  it('two taps award one seat and one voucher', async () => {
    const both = await Promise.all([claim(), claim()]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.statusCode === 200).body.data.voucher.voucher_code).toMatch(/^SAT-[0-9A-F]{8}$/);
  });

  it('the screens print the real code and say when nobody was entered in the target event', async () => {
    const { data } = (await claim()).body;
    expect(data.auto_registered).toBe(false);
    expect(milestoneSeatNextStep(data)).toMatch(/Not Entered Yet/);
    expect(milestoneSeatNextStep({ auto_registered: true })).toBe('Entered In The Target Event');
    const { readFileSync } = await import('node:fs');
    for (const f of ['players', 'chips']) {
      const text = readFileSync(`pages/commander/td/[tournamentId]/${f}.js`, 'utf8');
      expect(text).toContain('d.voucher?.voucher_code');
      expect(text).not.toContain("'AWARDED'");
    }
  });
});

describe('the W-2G line is $5,000 net or more, everywhere', () => {
  it('no screen or route compares a tournament net with "> 5000"', async () => {
    const { execSync } = await import('node:child_process');
    const hits = execSync("grep -rnE '(net|Net|NET)[A-Za-z_)]* > 5[,_]?000' pages src vendor/commander-shared/src --include=*.js --include=*.jsx || true").toString().trim();
    expect(hits).toBe('');
  });
});
