// Real session signing, device revocation, table binding and route. Postgres
// transaction invariants are tested separately against the actual function.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { signDeviceCredential } = await import('../../src/lib/commander/deviceCredential');
const { default: handler } = await import('../../pages/api/tournaments/[id]/mystery-chests');

const event = '11111111-1111-4111-8111-111111111101';
const drawId = '22222222-2222-4222-8222-222222222202';
const director = staffRow('staff-floor', 101, 'floor');
const outside = staffRow('staff-owner', 202, 'owner');
const dealer = staffRow('staff-dealer', 101, 'dealer');
const cashier = staffRow('staff-cashier', 101, 'cashier');
const pick = { action: 'pick', pick: 0, draw_id: drawId, table_number: 4 };
const tablet = (table = 4, version = 2, venue = 101) => ({
  'x-device-credential': signDeviceCredential({ venue_id: venue, table_number: table, version, kind: 'tablet' }),
});
const post = (headers, body = pick) => call(handler, { method: 'POST', query: { id: event }, headers, body: { ...body } });
const read = () => call(handler, { query: { id: event, action: 'pick', pick: 2 } });
const rpcName = 'commander_mystery_chests';

describe('Mystery chest displays and controls', () => {
  let db;
  let state;
  beforeEach(() => {
    db = harness.reset({
      commander_staff: [director, outside, dealer, cashier],
      commander_tournaments: [{ id: event, venue_id: 101 }],
      commander_dealer_rotations: [{ venue_id: 101, dealer_id: 'dealer-a', table_number: 4, ended_at: null }],
      commander_dealers: [{ id: 'dealer-a', venue_id: 101, employee_id: dealer.id, is_active: true }],
      commander_venue_settings: [101, 202].map(venue_id => ({
        venue_id, desk_customization: { tc_config: { device_credential_version: 2 } },
      })),
    });
    state = {
      pending: 1, currency: 'USD', privateHistory: ['secret'],
      draw: {
        id: drawId, playerName: 'Alex Porter', tableNumber: 4, paused: false, remaining: 14,
        selected: null, prizes: [1000, 750, 25], actor: 'secret', winnerId: 'secret',
      },
    };
    db.rpcHandlers[rpcName] = () => ({ data: state, error: null });
  });

  it('concurrent public clocks share a read only until settled, with no write parameters or hidden values', async () => {
    const responses = await Promise.all(Array.from({ length: 48 * 11 }, read));
    expect(db.rpcCalls).toEqual([{ fn: rpcName, args: { p_action: 'status', p_tournament_id: event } }]);
    for (const res of responses) {
      expect(res.headers['cache-control']).toContain('no-store');
      expect(res.body.data).toEqual({
        pending: 1, currency: 'USD',
        draw: { id: drawId, playerName: 'Alex P.', tableNumber: 4, paused: false, remaining: 14,
          selected: null, prizes: null, expiresAt: null },
      });
    }
    state.draw.selected = 0;
    state.draw.expiresAt = '2027-01-01T00:00:15Z';
    const revealed = await read();
    expect(db.rpcCalls).toHaveLength(2);
    expect(revealed.body.data.draw).toMatchObject({ selected: 0, prizes: [1000, 750, 25], expiresAt: state.draw.expiresAt });
  });

  it('does not serve an older in-flight snapshot to a client checking a committed pick', async () => {
    let finishOlderRead;
    const oldState = new Promise(resolve => { finishOlderRead = () => resolve({ data: state }); });
    const updated = { ...state, draw: { ...state.draw, selected: 1 } };
    let first = true;
    db.rpcHandlers[rpcName] = () => {
      if (!first) return { data: updated };
      first = false;
      return oldState;
    };
    const pending = read();
    const write = await post(tablet());
    expect(write.body.data.draw.selected).toBe(1);
    const confirmation = read();
    finishOlderRead();
    expect((await pending).body.data.draw.selected).toBeNull();
    expect((await confirmation).body.data.draw.selected).toBe(1);
  });

  it('returns no hidden prizes for a partial response and permits missing alternatives in the last draw', async () => {
    state.draw.selected = 2;
    state.draw.prizes = [100, 500];
    expect((await read()).body.data.draw.prizes).toBeNull();
    state.draw.prizes = [null, null, 125];
    expect((await read()).body.data.draw.prizes).toEqual([null, null, 125]);
  });

  it('passes only table, pick and draw to the transaction from a verified, bound tablet', async () => {
    const answer = await post(tablet(), { ...pick, player: 'spoof', amount: 9000, actor: 'Director' });
    expect(answer.statusCode).toBe(200);
    expect(db.rpcCalls).toEqual([{ fn: rpcName, args: {
      p_tournament_id: event, p_draw_id: drawId, p_action: 'pick', p_pick: 0,
      p_table_number: 4, p_actor: expect.stringMatching(/^tablet:/),
    } }]);
  });

  it('never upgrades wrong-table, revoked or mismatched device access via the manager left signed in', async () => {
    const staff = await staffHeader(director);
    expect((await post({ ...staff, ...tablet(8) })).statusCode).toBe(403);
    expect((await post({ ...staff, ...tablet(4, 1) })).statusCode).toBe(401);
    expect((await post({ ...staff, ...tablet(4, 2, 202) })).statusCode).toBe(403);
    expect((await post({ ...staff, ...tablet() }, { ...pick, table_number: null })).statusCode).toBe(403);
    const kiosk = signDeviceCredential({ kind: 'kiosk', venue_id: 101, version: 2 });
    expect((await post({ 'x-device-credential': kiosk })).statusCode).toBe(403);
    expect(db.rpcCalls).toHaveLength(0);
  });

  it('rejects an anonymous pick, unauthorized room and cashier', async () => {
    expect((await post({})).statusCode).toBe(401);
    expect((await post(await staffHeader(outside))).statusCode).toBe(403);
    expect((await post(await staffHeader(cashier))).statusCode).toBe(403);
    expect(db.rpcCalls).toHaveLength(0);
  });

  it('checks actual rotation and linked employee for a PIN-only dealer, rejecting a stale assignment', async () => {
    const headers = await staffHeader(dealer);
    expect((await post(headers)).statusCode).toBe(200);
    expect(db.rpcCalls[0].args).toMatchObject({ p_table_number: 4, p_actor: 'staff:staff-dealer' });
    expect((await post(headers, { ...pick, table_number: 8 })).statusCode).toBe(403);
    db.tables.commander_dealers[0].employee_id = 'someone else';
    expect((await post(headers)).statusCode).toBe(403);
    db.tables.commander_dealers[0].employee_id = dealer.id;
    db.tables.commander_dealer_rotations[0].ended_at = '2026-01-01';
    expect((await post(headers)).statusCode).toBe(403);
    expect(db.rpcCalls).toHaveLength(1);
  });

  it.each(['pause', 'resume', 'next'])('limits %s to directors and binds it to the expected draw', async action => {
    const body = { action, draw_id: drawId };
    expect((await post(tablet(), { ...body, table_number: 4 })).statusCode).toBe(403);
    expect((await post(await staffHeader(dealer), body)).statusCode).toBe(403);
    expect((await post(await staffHeader(director), body)).statusCode).toBe(200);
    expect(db.rpcCalls).toEqual([{ fn: rpcName, args: {
      p_tournament_id: event, p_action: action, p_draw_id: drawId,
      p_pick: null, p_table_number: null, p_actor: 'staff:staff-floor',
    } }]);
  });

  it('allows director selection without a table, propagates stale and paused responses, and never retries a failed write', async () => {
    const headers = await staffHeader(director);
    const body = { action: 'pick', draw_id: drawId, pick: 1 };
    expect((await post(headers, body)).statusCode).toBe(200);
    expect(db.rpcCalls[0].args).toMatchObject({ p_pick: 1, p_table_number: null });
    for (const code of ['PAUSED', 'DRAW_CHANGED', 'WRONG_TABLE', 'ALREADY_REVEALED']) {
      db.rpcHandlers[rpcName] = () => ({ data: { error: code } });
      const response = await post(headers, body);
      expect(response.statusCode).toBe(code === 'WRONG_TABLE' ? 403 : 409);
      expect(response.body.error.code).toBe(code);
    }
    db.rpcHandlers[rpcName] = () => ({ error: { message: 'private' } });
    const failed = await post(headers, body);
    expect(failed.statusCode).toBe(503);
    expect(JSON.stringify(failed.body)).not.toContain('private');
    expect(db.rpcCalls).toHaveLength(6);
  });

  it('rejects non-integer and out-of-range picks, missing IDs, unexpected actions and verbs', async () => {
    const headers = await staffHeader(director);
    for (const index of [-1, 3, 1.5, '0', null]) {
      expect((await post(headers, { ...pick, pick: index })).statusCode).toBe(400);
    }
    expect((await post(headers, { ...pick, draw_id: '' })).statusCode).toBe(409);
    expect((await post(headers, { ...pick, action: 'status' })).statusCode).toBe(400);
    expect((await call(handler, { method: 'PATCH' })).statusCode).toBe(405);
    expect(db.rpcCalls).toHaveLength(0);
  });
});
