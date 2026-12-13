import { describe, expect, it, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {} } }));
import handler from '../../pages/api/waitlist/open-game';

const operator = staffRow('01ae7471-cea7-456a-8fe7-49835e627d8f', 12, 'manager');
const signer = staffRow('f3566048-6d11-4ec0-8eff-23fe5f2b0c85', 12, 'brush', { pin: '1987' });
const outside = staffRow('26aa8462-ae48-43c2-a145-16a6e2059509', 13, 'manager', { pin: '2725' });
const restricted = staffRow('2e6cab02-9c23-4310-b18d-a5ebe827713f', 12, 'dealer', { pin: '3894' });
const id = 'adbdffec-11e5-475a-83a5-244580fd63f5';
const add = async overrides => call(handler, { method: 'POST', headers: await staffHeader(operator),
  body: { venue_id: 12, request_id: id, game_type: 'BIG O', stakes: 'Spread Limit', ...overrides } });
let limiter;
let open;
beforeEach(() => {
  const db = harness.reset({ commander_staff: [operator, signer, outside, restricted] });
  limiter = installPinLimiter(db);
  open = vi.fn(() => ({ data: { game_types: ['BIG O::Spread Limit'] }, error: null }));
  db.rpcHandlers.commander_waitlist_open_game = open;
});

describe('Waitlist Desk Add Game signer', () => {
  it('uses the staff member whose PIN is entered and never passes PINs or claimed signer IDs into receipts', async () => {
    expect((await add({ staff_pin: signer.pin, staff_id: operator.id })).statusCode).toBe(200);
    const params = open.mock.calls[0][0];
    expect(params).toMatchObject({ p_key: id, p_signer: signer.id, p_type: 'BIG O', p_stakes: 'Spread Limit', p_label: 'BIG O::Spread Limit' });
    expect(JSON.stringify(params)).not.toContain(signer.pin);
  });
  it('rejects missing/invalid/foreign/unauthorized PINs before any list, table or audit write', async () => {
    for (const input of [undefined, '1', '198706', '0000', outside.pin, restricted.pin]) {
      expect([400,403]).toContain((await add({ staff_pin: input })).statusCode);
    }
    expect(open).not.toHaveBeenCalled();
  });
  it('does not count syntax mistakes and refuses checking a PIN if budgets are unavailable', async () => {
    await add({ staff_pin: 'x' });
    expect(limiter.pinChecks).toBe(0);
    limiter.down = true;
    expect((await add({ staff_pin: signer.pin })).statusCode).toBe(503);
    expect(limiter.pinChecks).toBe(0);
    expect(open).not.toHaveBeenCalled();
  });
  it('refuses the wrong venue before checking a PIN and enforces supervisor authority on a physical table start', async () => {
    expect((await add({ venue_id: 13, staff_pin: outside.pin })).statusCode).toBe(403);
    expect(limiter.pinChecks).toBe(0);
    expect((await add({ table_number: 3, staff_pin: signer.pin })).statusCode).toBe(403);
    expect(open).not.toHaveBeenCalled();
  });
  it('never acknowledges a missing database outcome', async () => {
    open.mockReturnValue({ data: null, error: null });
    expect((await add({ staff_pin: signer.pin })).statusCode).toBe(500);
  });
});
