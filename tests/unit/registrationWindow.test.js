/**
 * One rule for who may still buy in (2026-12-24). The cage refused every
 * buy-in once an event ran, because a column nothing ever set said "closed",
 * and each route kept its own list of statuses.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { lateRegistrationIsOpen, registrationRefusal } from '../../src/lib/commander/registrationWindow';
import { evaluateTournamentKioskEligibility } from '../../pages/api/kiosk/tournament-register';
import { liveTournamentRow } from '../../src/lib/commander/liveTournaments';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', async (actual) => ({ ...await actual(), applyRateLimit: () => true }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => undefined) }));
const { default: register } = await import('../../pages/api/tournaments/[id]/register');

const rows = [{ small_blind: 100 }, { small_blind: 200 }, { is_break: true }, { small_blind: 300 }, { small_blind: 400 }];
const event = (extra) => ({ status: 'running', late_reg_open: null, late_registration_levels: 3, blind_structure: rows, current_level: 0, ...extra });
const code = (extra) => registrationRefusal(event(extra))?.code ?? 'open';

describe('the rule', () => {
  it.each([
    [{}, 'open'],
    [{ current_level: 3 }, 'open'], // level 3: the break before it does not count
    [{ current_level: 4 }, 'LATE_REG_CLOSED'],
    [{ status: 'paused' }, 'open'],
    [{ status: 'paused', current_level: 4 }, 'LATE_REG_CLOSED'],
    [{ late_reg_open: false }, 'LATE_REG_CLOSED'],
    [{ status: 'paused', late_reg_open: false }, 'LATE_REG_CLOSED'],
    [{ status: 'registration', current_level: 4 }, 'open'],
    [{ status: 'final_table' }, 'REGISTRATION_CLOSED'],
    [{ status: 'completed' }, 'REGISTRATION_CLOSED'],
  ])('%o is %s', (extra, expected) => {
    expect(code(extra)).toBe(expected);
    expect(evaluateTournamentKioskEligibility(event(extra)).eligible).toBe(expected === 'open');
  });

  it('late registration is only a thing once play has begun', () => {
    expect(lateRegistrationIsOpen(event())).toBe(true);
    expect(lateRegistrationIsOpen(event({ status: 'scheduled' }))).toBe(false);
  });

  it('the cage sells a paused event while it takes entries, not one bagged long after', () => {
    expect(liveTournamentRow(event({ status: 'paused' }), []).registration_open).toBe(true);
    expect(liveTournamentRow(event({ status: 'paused', current_level: 4 }), []).registration_open).toBe(false);
  });

  it('every buy-in route asks this rule', () => {
    for (const file of ['tournaments/[id]/register', 'tournaments/[id]/entries', 'kiosk/tournament-register', 'tournaments/[id]/clock']) {
      const src = readFileSync(`pages/api/${file}.js`, 'utf8');
      expect(src, file).toContain('registrationRefusal(tournament)');
      expect(src, file).not.toMatch(/late_reg_open\s*[!=]==/);
    }
  });
});

describe('the cage', () => {
  const T = '22222222-2222-4222-8222-222222222290';
  const TD = staffRow('b0000000-0000-4000-8000-000000000090', 90, 'manager');
  const seed = (extra) => {
    const db = harness.reset({
      commander_staff: [TD], commander_tournament_entries: [], commander_cash_transactions: [], commander_audit_logs: [], commander_members: [],
      commander_tables: [{ id: 't1', venue_id: 90, tournament_id: T, table_number: 1, max_seats: 9, status: 'in_use' }], commander_print_jobs: [],
      commander_venue_settings: [{ venue_id: 90, desk_customization: {}, updated_at: '2026-12-24T00:00:00.000Z' }], poker_venues: [{ id: 90, name: 'Room' }],
      commander_tournaments: [{ ...event(extra), id: T, venue_id: 90, name: 'Nightly', buyin_amount: 100, buyin_fee: 20, starting_chips: 20000, tournament_type: 'freezeout', settings: {} }],
    });
    db.uniqueKeys = { commander_tournament_entries: ['id'] };
    db.rpcHandlers.commander_claim_open_seat = (a) => {
      Object.assign(db.tables.commander_tournament_entries.find((e) => e.id === a.p_entry_id), { table_number: 1, seat_number: 4, status: 'seated' });
      return { data: [{ table_number: 1, seat_number: 4 }], error: null };
    };
  };
  const buy = async () => call(register, { method: 'POST', query: { id: T }, headers: await staffHeader(TD), body: { player_name: 'Walk Up', payment_method: 'cash', idempotency_key: 'k1' } });
  const entry = () => harness.db.tables.commander_tournament_entries[0];
  beforeEach(() => seed());

  it.each(['running', 'paused'])('takes a late buy-in and seats it while the event is %s', async (status) => {
    seed({ status });
    expect((await buy()).statusCode).toBe(201);
    expect(entry()).toMatchObject({ status: 'seated', table_number: 1 });
    expect(harness.db.tables.commander_cash_transactions[0]).toMatchObject({ type: 'buy_in', amount: 120 });
  });

  it('gives no chair on a night that is already bagged', async () => {
    seed({ status: 'paused', day_end_chip_counts: { 'e-1': 41000 } });
    expect((await buy()).statusCode).toBe(201);
    expect(entry().status).toBe('registered');
  });

  it('takes nothing after the last late registration level', async () => {
    seed({ current_level: 4 });
    const res = await buy();
    expect([res.statusCode, res.body.error.code]).toEqual([400, 'LATE_REG_CLOSED']);
    expect(harness.db.tables.commander_cash_transactions).toHaveLength(0);
  });
});
