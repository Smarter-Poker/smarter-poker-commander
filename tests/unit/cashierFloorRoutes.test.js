/** The routes behind the Cashier's floor view (2026-12-24), through the real handlers. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/tableTabletAuth', async (real) => ({ ...await real(), broadcastTableSync: vi.fn() }));

const { default: liveToday } = await import('../../pages/api/tournaments/live-today.js');
const { default: tableCashRoute } = await import('../../pages/api/cashier/table-cash.js');
const { default: receiptCopies } = await import('../../pages/api/print-jobs/receipt-copies.js');
const { default: printJobs } = await import('../../pages/api/print-jobs/index.js');
const { default: cashier } = await import('../../pages/api/cashier.js');

const CASHIER = staffRow('aaaaaaaa-0000-4000-8000-000000000001', 12, 'cashier');
const OWNER = staffRow('aaaaaaaa-0000-4000-8000-000000000002', 12, 'owner');
const DEALER = staffRow('aaaaaaaa-0000-4000-8000-000000000003', 12, 'dealer');
const id = (n) => `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
const T = id(100);
const as = async (staff, handler, method, o = {}) => call(handler, { method, headers: await staffHeader(staff), ...o });
const addon = (n, entry, o = {}) => ({ id: id(n), venue_id: 12, tournament_id: T, type: 'buy_in', amount: 25, payment_method: 'cash', voided_at: null, created_at: ago(5), player_name: 'Ada', notes: `Tournament Add-on: Ada (ID: ${entry})`, ...o });

beforeEach(() => {
  harness.reset({
    commander_staff: [CASHIER, OWNER, DEALER],
    poker_venues: [{ id: 12, timezone: 'America/Chicago', state: 'TX', name: 'Club' }],
    commander_venue_settings: [{ venue_id: 12, desk_customization: {} }],
    commander_tournaments: [{ id: T, venue_id: 12, name: 'Turbo', status: 'running', actual_start: ago(60), scheduled_start: ago(60), buyin_amount: 100, buyin_fee: 20, allows_rebuys: true, rebuy_amount: 40, rebuy_end_level: 6, max_rebuys: 2, current_level: 1 }],
    commander_tournament_entries: [
      { id: id(1), tournament_id: T, player_name: 'Ada', status: 'active', metadata: { addon_table: 4 } },
      { id: id(2), tournament_id: T, player_name: 'Bo', status: 'eliminated', eliminated_at: ago(3), rebuy_count: 0, metadata: { member_id: 'm-2' } },
    ],
    commander_cash_transactions: [addon(1, id(1)), addon(2, id(1), { payment_method: 'chips' })],
    commander_table_cash_received: [], commander_print_stations: [], commander_print_jobs: [], commander_audit_logs: [],
  });
});

describe('live-today', () => {
  it('carries who busted, the cash at the tables, the room printer and the room\'s copies', async () => {
    harness.db.tables.commander_print_jobs.push({ id: 'j', venue_id: 12, job_type: 'addon', status: 'queued', created_at: ago(4) }, { id: 'old', venue_id: 12, job_type: 'addon', status: 'queued', created_at: ago(9 * 60) });
    const { data } = (await as(CASHIER, liveToday, 'GET', { query: { venue_id: 12 } })).body;
    expect(data.tournaments[0].just_busted).toEqual([expect.objectContaining({ id: id(2), player_name: 'Bo' })]);
    expect(data.table_cash).toEqual({ total: 25, ids: [id(1)], tables: [{ table: 4, amount: 25 }] });
    expect(data.room_printer).toEqual({ online: false, waiting: 1 });
  });
  it('one part that cannot be read never takes the tournaments with it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    harness.db.failTables.commander_table_cash_received = true;
    harness.db.failTables.commander_print_stations = true;
    const res = await as(CASHIER, liveToday, 'GET', { query: { venue_id: 12 } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({ table_cash: null, room_printer: { online: null } });
    expect(res.body.data.tournaments).toHaveLength(1);
  });
});

describe('a station says it is there by asking for its jobs', () => {
  it('is recorded, and a slip queued after that is answered as printing', async () => {
    const queue = () => as(CASHIER, printJobs, 'POST', { body: { job_type: 'rebuy', tournament_id: T, receipts: [{ playerName: 'Ada' }], table_number: null } });
    expect((await queue()).body.data.room_printer_online).toBe(false);
    await as(OWNER, printJobs, 'GET', { query: { venue_id: '12', status: 'queued', station_key: 'st-1', auto_print: '1' } });
    expect(harness.db.tables.commander_print_stations).toEqual([expect.objectContaining({ venue_id: 12, station_key: 'st-1', auto_print: true })]);
    const sent = await queue();
    expect(sent.body.data.room_printer_online).toBe(true);
    // No table is no table: 0 hid the slip from every station that prints for some tables only.
    expect(sent.body.data.job.table_number).toBeNull();
  });
});

describe('cash from the tables', () => {
  it('is received by a cage role, through the one function, with the ids it was shown', async () => {
    const seen = [];
    harness.db.rpcHandlers.commander_receive_table_cash = (a) => { seen.push(a); return { data: { received: 1, total: 25, drawer_id: null }, error: null }; };
    const res = await as(CASHIER, tableCashRoute, 'POST', { body: { venue_id: 12, transaction_ids: [id(1), id(1)] } });
    expect(res.statusCode).toBe(200);
    expect(seen).toEqual([{ p_venue: 12, p_transactions: [id(1)], p_actor: CASHIER.id }]);
    expect((await as(DEALER, tableCashRoute, 'POST', { body: { venue_id: 12, transaction_ids: [id(1)] } })).statusCode).toBe(403);
    expect((await as(CASHIER, tableCashRoute, 'POST', { body: { venue_id: 99, transaction_ids: [id(1)] } })).statusCode).toBe(403);
    expect((await as(CASHIER, tableCashRoute, 'POST', { body: { venue_id: 12, transaction_ids: ['x'] } })).statusCode).toBe(400);
    expect(seen).toHaveLength(1);
  });
});

describe('receipt copies', () => {
  it('two or three, for the room, changed by those who print receipts', async () => {
    const saved = () => harness.db.tables.commander_venue_settings[0].desk_customization.receipt_copies;
    expect((await as(DEALER, receiptCopies, 'GET')).body.data).toEqual({ copies: null });
    for (const copies of [1, 4, '3', null]) expect((await as(CASHIER, receiptCopies, 'POST', { body: { copies } })).statusCode, String(copies)).toBe(400);
    expect((await as(DEALER, receiptCopies, 'POST', { body: { copies: 3 } })).statusCode).toBe(403);
    expect(saved()).toBeUndefined();
    expect((await as(CASHIER, receiptCopies, 'POST', { body: { copies: 3 } })).body.data).toEqual({ copies: 3 });
    expect(saved()).toBe(3);
    expect((await as(DEALER, receiptCopies, 'GET')).statusCode).toBe(200);
  });
});

describe('voiding an add-on at the Cashier', () => {
  it('asks the function that undoes the entry too, never a plain ledger void', async () => {
    const seen = [];
    harness.db.rpcHandlers.commander_void_tournament_charge = (a) => { seen.push(a); return { data: { transaction: { ...addon(1, id(1)), voided_at: ago(0) }, entry: { player_name: 'Ada', status: 'active', table_number: 4, seat_number: 2 }, kind: 'addon', undone: true }, error: null }; };
    const res = await as(OWNER, cashier, 'PATCH', { body: { transaction_id: id(1), void_reason: 'Wrong Player' } });
    expect(res.statusCode).toBe(200);
    expect(seen).toEqual([{ p_venue: 12, p_tx: id(1), p_actor: OWNER.id, p_reason: 'Wrong Player' }]);
    expect(res.body.tournament_charge).toMatchObject({ kind: 'addon', undone: true, player_name: 'Ada' });
    expect(harness.db.writes.filter((w) => w.table === 'commander_cash_transactions')).toEqual([]);
  });
});
