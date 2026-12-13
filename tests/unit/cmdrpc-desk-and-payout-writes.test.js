/**
 * Lane CMD-RPC (2026-12-10): desk_customization and tournament payout writes
 * go through the Club Arena functions fn_commander_desk_patch (migration
 * 20261210071232) and fn_commander_record_tournament_payouts (20261210071238).
 *
 * Desk: about eighteen routes read the whole desk_customization value, changed
 * one key and wrote the whole value back, so a save that started from an older
 * copy erased what another route had saved in between (a chip fill, a raised
 * device credential version). Each route now patches only its key under the
 * row lock; a route whose new value was computed from the old one patches only
 * onto the version it read and answers 409 otherwise.
 *
 * Payouts: payout.js read the recorded total, compared it with the ceiling and
 * wrote, in separate requests; eliminate.js wrote payout_amount with no check.
 * Two saves at the same moment could together record more than the prize pool.
 * Every payout write now runs the check and the write in one locked call.
 *
 * Real handlers, real auth.js, in-memory database with stand-ins implementing
 * the two functions' documented semantics (helpers/cmdRpcHarness.js).
 * Pre-fix run: CMDRPC_PRE=<copy of the tree before this lane> runs the same
 * cases against the old routes; the race cases fail there.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { promoteNextAlternate } from '../../src/lib/commander/tournamentSeating';
import { raceOnRead } from './helpers/cmdcHarness';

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
vi.mock('../../src/lib/commander/tournamentSeating', () => ({ promoteNextAlternate: vi.fn(async () => null) }));
vi.mock('../../src/lib/commander/alternateNotifications', () => ({ notifyNextAlternates: vi.fn() }));
vi.mock('../../src/lib/commander/releaseEventTables', () => ({ releaseEventTables: vi.fn(async () => null) }));
vi.mock('../../src/lib/commander/tournamentBounty', () => ({ applyKnockoutBounty: vi.fn(async () => ({ awarded: false })) }));

const route = (rel) => (process.env.CMDRPC_PRE ? `${process.env.CMDRPC_PRE}/${rel}` : `../../${rel}`);
const { default: takeover } = await import(route('pages/api/displays/takeover.js'));
const { default: houseRules } = await import(route('pages/api/tables/house-rules.js'));
const { default: payout } = await import(route('pages/api/tournaments/[id]/payout.js'));
const { default: printJob } = await import(route('pages/api/print-jobs/[id].js'));
const { default: eliminate } = await import(route('pages/api/tournaments/[id]/eliminate.js'));
const { raiseDeviceCredentialVersion } = await import(route('src/lib/commander/deviceCredential.js'));

const MANAGER = staffRow('mgr-a', 12, 'manager', { display_name: 'Morgan Manager' });
const FLOOR = staffRow('floor-a', 12, 'floor', { display_name: 'Frankie Floor' });
const FILL = { id: 'fill-1', ticket_number: 'FILL-AAAA', amount: 300, status: 'requested' };

function seedDesk(tcConfig = {}) {
  const db = resetWithExtras({
    commander_staff: [MANAGER, FLOOR],
    commander_venue_settings: [{
      venue_id: 12, updated_at: '2026-12-10T18:00:00.000Z',
      desk_customization: { theme: 'cobalt', tc_config: { device_credential_version: 4, ...tcConfig } },
    }],
    commander_activity_log: [],
    commander_audit_logs: [],
  });
  db.uniqueKeys = { commander_venue_settings: ['venue_id'] };
  return db;
}

const desk = () => harness.db.tables.commander_venue_settings[0].desk_customization;

// Another route saves its own key between this request's read and its write.
function otherRouteSaves(change) {
  return raceOnRead(harness.db, 'commander_venue_settings', (rows) => {
    const row = rows[0];
    const next = JSON.parse(JSON.stringify(row.desk_customization));
    change(next.tc_config);
    row.desk_customization = next;
    row.updated_at = '2026-12-10T18:00:05.000Z';
  });
}

describe('a desk save writes only its own key', () => {
  beforeEach(() => { seedDesk(); });

  it('restricted: a TV takeover saved from an older copy no longer erases a chip fill or lowers the device credential version', async () => {
    const fired = otherRouteSaves((tc) => { tc.chip_fills = [FILL]; tc.device_credential_version = 5; });
    const res = await call(takeover, {
      method: 'POST', headers: await staffHeader(MANAGER),
      body: { venue_id: 12, action: 'trigger', kind: 'announcement', headline: 'Bad Beat Hit', duration_seconds: 20 },
    });
    expect(fired()).toBe(true);
    expect(res.statusCode).toBe(200);
    const tc = desk().tc_config;
    expect(tc.tv_takeover.headline).toBe('Bad Beat Hit');
    // Saved in between by the other route, and kept.
    expect(tc.chip_fills).toEqual([FILL]);
    expect(tc.device_credential_version).toBe(5);
    expect(desk().theme).toBe('cobalt');
  });

  it('restricted: a table rule computed from an older copy is refused (409) and the rule saved in between stays', async () => {
    seedDesk({ table_house_rules: {} });
    otherRouteSaves((tc) => { tc.table_house_rules = { 3: ['straddle'] }; });
    const res = await call(houseRules, {
      method: 'POST', headers: await staffHeader(FLOOR),
      body: { venue_id: 12, table_number: 4, rules: { bomb_pots: true } },
    });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('DESK_CHANGED');
    expect(desk().tc_config.table_house_rules).toEqual({ 3: ['straddle'] });
  });

  it('allowed: with nothing saved in between, the table rule is recorded and every other key is kept', async () => {
    seedDesk({ table_house_rules: { 3: ['straddle'] }, chip_fills: [FILL] });
    const res = await call(houseRules, {
      method: 'POST', headers: await staffHeader(FLOOR),
      body: { venue_id: 12, table_number: 4, rules: { bomb_pots: true } },
    });
    expect(res.statusCode).toBe(200);
    expect(desk().tc_config.table_house_rules).toEqual({ 3: ['straddle'], 4: ['bomb_pots'] });
    expect(desk().tc_config.chip_fills).toEqual([FILL]);
    expect(desk().tc_config.device_credential_version).toBe(4);
  });

  it('restricted: raising the device credential version cannot be lost to a save in between; it retries from a fresh read', async () => {
    otherRouteSaves((tc) => { tc.chip_fills = [FILL]; });
    const out = await raiseDeviceCredentialVersion(harness.client(), 12);
    expect(out.version).toBe(5);
    expect(desk().tc_config.device_credential_version).toBe(5);
    expect(desk().tc_config.chip_fills).toEqual([FILL]);
  });

  it('allowed: a room with no settings row gets one', async () => {
    harness.db.tables.commander_venue_settings = [];
    const res = await call(houseRules, {
      method: 'POST', headers: await staffHeader(FLOOR),
      body: { venue_id: 12, table_number: 4, rules: { bomb_pots: true } },
    });
    expect(res.statusCode).toBe(200);
    expect(harness.db.tables.commander_venue_settings).toHaveLength(1);
    expect(desk().tc_config.table_house_rules).toEqual({ 4: ['bomb_pots'] });
  });
});

// ── Tournament payouts ──

// Ten 200 entries: 2,000 collected, no guarantee, no saved structure.
const field = () => Array.from({ length: 10 }, (_, i) => ({
  id: `e-${i + 1}`, tournament_id: 't-1', player_id: null, player_name: `Player ${i + 1}`,
  status: 'active', rebuy_count: 0, addon_taken: false, payout_amount: null, finish_position: null, metadata: {},
}));

function seedTournament(tournament = {}) {
  return resetWithExtras({
    commander_staff: [FLOOR, MANAGER],
    commander_tournaments: [{
      id: 't-1', venue_id: 12, name: 'Friday 200', status: 'running', tournament_type: 'freezeout',
      buyin_amount: 200, buyin_fee: 20, rebuy_amount: 0, addon_amount: 0, guaranteed_pool: 0,
      actual_prizepool: 0, payout_structure: [], settings: {}, final_payouts: null, ...tournament,
    }],
    commander_tournament_entries: field(),
    commander_tournament_points: [],
    commander_tournament_leaderboards: [],
    commander_notifications: [],
    commander_activity_log: [],
  });
}

const entry = (id) => harness.db.tables.commander_tournament_entries.find((e) => e.id === id);
const recordedTotal = () => harness.db.tables.commander_tournament_entries
  .filter((e) => e.status !== 'cancelled')
  .reduce((s, e) => s + Math.max(0, Number(e.payout_amount) || 0), 0);

/**
 * Another payout save commits right after this request read the entries for
 * its prize pool check (the first list read of commander_tournament_entries),
 * i.e. after the check and before the write, which is the window the old
 * route left open.
 */
function otherPayoutCommitsAfterTheCheckRead(entryId, amount) {
  const db = harness.db;
  const baseFrom = db.client.from;
  let fired = false;
  db.client.from = (name) => {
    const b = baseFrom(name);
    if (name !== 'commander_tournament_entries' || fired) return b;
    let isSelect = true;
    let single = false;
    for (const op of ['insert', 'update', 'upsert', 'delete']) {
      const orig = b[op];
      b[op] = (...args) => { isSelect = false; return orig.apply(b, args); };
    }
    const baseMaybe = b.maybeSingle;
    b.maybeSingle = (...a) => { single = true; return baseMaybe.apply(b, a); };
    const baseThen = b.then;
    b.then = (ok, bad) => baseThen.call(b, (res) => {
      if (isSelect && !single && !fired) {
        fired = true;
        const other = db.tables.commander_tournament_entries.find((e) => e.id === entryId);
        other.payout_amount = amount;
        other.payout_position = 2;
      }
      return ok(res);
    }, bad);
    return b;
  };
  return () => fired;
}

const record = async (entryId, place, amount) => call(payout, {
  method: 'POST', query: { id: 't-1' }, headers: await staffHeader(FLOOR),
  body: { entry_id: entryId, place, amount, send_slips: false },
});

describe('two payout saves at the same moment cannot together pass the prize pool', () => {
  beforeEach(() => { seedTournament(); });

  it('restricted: a payout that fit when checked is refused once another save has taken the room under the lock', async () => {
    const fired = otherPayoutCommitsAfterTheCheckRead('e-2', 1500);
    const res = await record('e-1', 1, 600);
    expect(fired()).toBe(true);
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('PAYOUTS_EXCEED_PRIZE_POOL');
    expect(entry('e-1').payout_amount).toBeNull();
    expect(recordedTotal()).toBe(1500);
  });

  it('restricted: a deal that fit when checked is refused whole once another save has taken the room', async () => {
    otherPayoutCommitsAfterTheCheckRead('e-3', 1500);
    const res = await call(payout, {
      method: 'PUT', query: { id: 't-1' }, headers: await staffHeader(FLOOR),
      body: { deal_only: true, denomination: 1, send_slips: false, payouts: [
        { entry_id: 'e-1', position: 1, amount: 300 },
        { entry_id: 'e-2', position: 2, amount: 300 },
      ] },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('PAYOUTS_EXCEED_PRIZE_POOL');
    expect(entry('e-1').payout_amount).toBeNull();
    expect(entry('e-2').payout_amount).toBeNull();
    expect(recordedTotal()).toBe(1500);
  });

  it('allowed: a payout within the pool is recorded through the locked function with its place and status', async () => {
    const res = await record('e-1', 1, 1200);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.entry.id).toBe('e-1');
    expect(entry('e-1')).toMatchObject({ payout_amount: 1200, payout_position: 1, finish_position: 1, status: 'winner' });
    const calls = harness.db.rpcCalls.filter((c) => c.fn === 'fn_commander_record_tournament_payouts');
    expect(calls).toHaveLength(1);
    expect(calls[0].args.p_ceiling).toBe(2000);
  });

  it('allowed: a deal within the pool records every row in one call', async () => {
    const res = await call(payout, {
      method: 'PUT', query: { id: 't-1' }, headers: await staffHeader(FLOOR),
      body: { deal_only: true, denomination: 1, send_slips: false, payouts: [
        { entry_id: 'e-1', position: 1, amount: 1200 },
        { entry_id: 'e-2', position: 2, amount: 800 },
      ] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.updated).toBe(2);
    expect(entry('e-1').payout_amount).toBe(1200);
    expect(entry('e-2').payout_amount).toBe(800);
    // deal_only leaves status and finishing place alone.
    expect(entry('e-1').status).toBe('active');
    expect(harness.db.rpcCalls.filter((c) => c.fn === 'fn_commander_record_tournament_payouts')).toHaveLength(1);
  });
});

// eliminate.js: the bust's payout goes through the same locked function.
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

const bust = async (entryId) => call(eliminate, {
  method: 'POST', query: { id: 't-1' }, headers: await staffHeader(FLOOR), body: { entry_id: entryId },
});

describe('alternate promotion during late registration', () => {
  it.each([
    [2, 2, true],
    [3, 2, false],
    [2, null, false],
  ])('uses the playing level at structure row %i with cutoff %s', async (current_level, late_registration_levels, promotes) => {
    const db = seedTournament({
      current_level, late_registration_levels,
      blind_structure: [{ level: 1 }, { is_break: true }, { level: 2 }, { level: 3 }],
    });
    installClaim(db);
    promoteNextAlternate.mockClear();
    const response = await bust('e-2');
    expect(response.statusCode).toBe(200);
    expect(entry('e-2').status).toBe('eliminated');
    expect(promoteNextAlternate).toHaveBeenCalledTimes(promotes ? 1 : 0);
  });
});

describe('a bust records its payout under the same lock', () => {
  beforeEach(() => {
    const db = seedTournament();
    installClaim(db);
    db.tables.commander_print_jobs = [];
    db.tables.poker_venues = [{ id: 12, name: 'Fixture Club' }];
    db.tables.commander_venue_settings = [{ venue_id: 12, club_logo_url: '/fixture.png' }];
    db.uniqueKeys = { ...db.uniqueKeys, commander_print_jobs: ['id'] };
    // Heads up: two players left, eight already out of the money (ten
    // entries pay two places).
    db.tables.commander_tournament_entries.forEach((e, i) => { if (i >= 2) { e.status = 'eliminated'; e.finish_position = 10 - (i - 2); } });
  });

  it('allowed: second place and the winner are paid the table amounts through the function', async () => {
    const res = await bust('e-2');
    expect(res.statusCode).toBe(200);
    expect(res.body.data.finishPosition).toBe(2);
    expect(res.body.data.payoutAmount).toBeGreaterThan(0);
    expect(res.body.data.payoutWriteFailure).toBeNull();
    expect(res.body.data.winner_warning).toBeUndefined();
    expect(entry('e-2').payout_amount).toBe(res.body.data.payoutAmount);
    expect(entry('e-1')).toMatchObject({ status: 'winner', finish_position: 1, payout_position: 1 });
    expect(recordedTotal()).toBe(2000);
    const calls = harness.db.rpcCalls.filter((c) => c.fn === 'fn_commander_record_tournament_payouts');
    expect(calls).toHaveLength(2);
    expect(calls[0].args.p_rows).toEqual([{ entry_id: 'e-2', payout_amount: res.body.data.payoutAmount, payout_position: 2 }]);
    expect(calls[1].args.p_rows[0]).toMatchObject({ entry_id: 'e-1', payout_position: 1, finish_position: 1, status: 'winner' });
    expect(harness.db.tables.commander_tournaments[0].status).toBe('completed');
  });

  it('queues branded payout-due slips once for the recorded bust and winner', async () => {
    const res = await bust('e-2');
    const { payout_receipt, winner_payout_receipt } = res.body.data;
    const jobs = harness.db.tables.commander_print_jobs;
    expect(jobs).toHaveLength(2);
    expect(jobs.map(({ id }) => id)).toEqual([payout_receipt.id, winner_payout_receipt.id]);
    expect(jobs[0]).toMatchObject({
      job_type: 'payout', status: 'queued', source: 'tournament_bust_payout', venue_id: 12,
      payload: {
        tournament_bust_payout: { entry_id: 'e-2', position: 2, amount: entry('e-2').payout_amount },
        receipts: [{ title: 'TOURNAMENT PAYOUT DUE', venue_name: 'Fixture Club', venue_logo_url: '/fixture.png' }],
      },
    });
    const retry = await call(eliminate, {
      method: 'POST', query: { id: 't-1' }, headers: await staffHeader(FLOOR),
      body: { entry_id: 'e-2', retry_payout_receipt: true },
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.body.data.payout_receipt.id).toBe(payout_receipt.id);
    expect(jobs).toHaveLength(2);
  });

  it('blocks an already restored slip from claim and later reprint', async () => {
    const res = await bust('e-2');
    const { payout_receipt } = res.body.data;
    const job = harness.db.tables.commander_print_jobs.find(row => row.id === payout_receipt.id);
    Object.assign(entry('e-2'), { status: 'active', eliminated_at: null, finish_position: null, payout_amount: null });
    const beforePrint = await call(printJob, {
      method: 'POST', query: { id: job.id }, headers: await staffHeader(FLOOR), body: { action: 'claim' },
    });
    expect(beforePrint.statusCode).toBe(409);
    expect(job.status).toBe('voided');
    const reprint = await call(printJob, {
      method: 'POST', query: { id: job.id }, headers: await staffHeader(FLOOR), body: { action: 'reprint' },
    });
    expect(reprint.statusCode).toBe(409);
    expect(harness.db.tables.commander_print_jobs).toHaveLength(2);
  });

  it('closes an uncertain due-slip review as void only after the payout changes', async () => {
    const { body } = await bust('e-2');
    const job = harness.db.tables.commander_print_jobs.find(row => row.id === body.data.payout_receipt.id);
    const request = async (body) => call(printJob, {
      method: 'POST', query: { id: job.id }, headers: await staffHeader(FLOOR), body,
    });
    expect((await request({ action: 'claim' })).statusCode).toBe(200);
    const claimed_at = job.claimed_at;
    expect((await request({ action: 'review', claimed_at, copy_count: 1, sent: 0, uncertain: true })).statusCode).toBe(200);
    expect((await request({ action: 'void_stale_payout', claimed_at })).statusCode).toBe(409);
    Object.assign(entry('e-2'), { status: 'active', eliminated_at: null, finish_position: null, payout_amount: null });
    expect((await request({ action: 'void_stale_payout', claimed_at: '2026-12-12T12:00:00Z' })).statusCode).toBe(409);
    expect((await request({ action: 'void_stale_payout', claimed_at })).statusCode).toBe(200);
    expect(job.status).toBe('voided');
    expect(job.printed_at).toBeFalsy();
  });

  it('checks the live ledger before claiming even if the payout status update was interrupted', async () => {
    const res = await bust('e-2');
    const { payout_receipt } = res.body.data;
    harness.db.tables.commander_cash_transactions = [{
      id: 'live-payment', venue_id: 12, tournament_id: 't-1', type: 'cash_out',
      amount: entry('e-2').payout_amount, idempotency_key: 'tournament-payout:e-2', voided_at: null,
    }];
    const claim = await call(printJob, {
      method: 'POST', query: { id: payout_receipt.id }, headers: await staffHeader(FLOOR), body: { action: 'claim' },
    });
    expect(claim.statusCode).toBe(409);
    expect(harness.db.tables.commander_print_jobs.find(row => row.id === payout_receipt.id).status).toBe('voided');
  });

  it('restricted: a bust payout that would take the recorded total over the pool is not written, and the bust stands', async () => {
    // Another save records 1,990 on a finished entry between the bust's pool
    // read and its write.
    otherPayoutCommitsAfterTheCheckRead('e-5', 1990);
    const res = await bust('e-2');
    expect(res.statusCode).toBe(200);
    expect(entry('e-2').status).toBe('eliminated');
    expect(res.body.data.payoutWriteFailure.code).toBe('PAYOUTS_EXCEED_PRIZE_POOL');
    expect(entry('e-2').payout_amount).toBeNull();
    expect(harness.db.tables.commander_print_jobs).toHaveLength(0);
    // The winner cannot be paid over the pool either, so the event is left
    // running with a warning rather than completed.
    expect(res.body.data.winner_warning).toMatch(/Winner Could Not Be Recorded/);
    expect(recordedTotal()).toBe(1990);
  });
});
