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
const screen = id => call(handler, { query: { id, theme: 'noir' } });
const rpcName = 'commander_mystery_chests';

describe('Mystery chest displays and controls', () => {
  let db;
  let state;
  let projections;
  beforeEach(() => {
    db = harness.reset({
      commander_staff: [director, outside, dealer, cashier],
      commander_tournaments: [{ id: event, venue_id: 101, settings: { privateHistory: ['secret'] } }],
      commander_dealer_rotations: [{ venue_id: 101, dealer_id: 'dealer-a', table_number: 4, ended_at: null }],
      commander_dealers: [{ id: 'dealer-a', venue_id: 101, employee_id: dealer.id, is_active: true }],
      commander_venue_settings: [101, 202].map(venue_id => ({
        venue_id, desk_customization: { tc_config: { device_credential_version: 2 } },
      })),
    });
    // MemoryDb filters real rows but does not project JSON fields. Emulate
    // this one PostgREST expression while retaining strict thenable builders.
    projections = [];
    const from = db.client.from;
    db.client.from = table => {
      const query = from(table);
      if (table !== 'commander_tournaments') return query;
      query.abortSignal = () => query;
      const select = query.select;
      query.select = columns => {
        projections.push(columns);
        if (columns.includes('theme:settings->>mystery_chest_theme')) {
          const single = query.maybeSingle;
          query.maybeSingle = () => ({ then: (ok, fail) => single().then(result => {
            if (result.data) result.data.theme = result.data.settings?.mystery_chest_theme;
            return ok(result);
          }, fail) });
        }
        return select(columns);
      };
      return query;
    };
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
    expect(projections).toEqual(['theme:settings->>mystery_chest_theme']);
    for (const res of responses) {
      expect(res.headers['cache-control']).toContain('no-store');
      expect(res.body.data).toEqual({
        pending: 1, currency: 'USD', theme: 'cobalt',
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

  it('prewarms only the saved, allowlisted style in each room, even with no current draw', async () => {
    state.draw = null;
    state.pending = 0;
    const styles = ['cobalt', 'emerald', 'platinum', 'ruby', 'arctic', 'noir', 'https://invalid.example/private', null];
    const ids = styles.map((style, i) => {
      const id = 'aaaaaaaa-1111-4111-8111-11111111110' + i;
      db.tables.commander_tournaments.push({ id, venue_id: i + 1, settings: { mystery_chest_theme: style, hidden: 'secret' } });
      return id;
    });
    const screens = await Promise.all(ids.map(screen));
    expect(screens.map(s => s.body.data)).toEqual(styles.map((theme, i) => ({
      currency: 'USD', pending: 0, draw: null, theme: i < 6 ? theme : 'cobalt',
    })));
    expect(db.writes).toEqual([]);
  });

  it('refreshes the style when a draw arrives and after a short interval without caching any prize state', async () => {
    const id = 'bbbbbbbb-1111-4111-8111-111111111101';
    const settings = { mystery_chest_theme: 'emerald' };
    db.tables.commander_tournaments.push({ id, venue_id: 101, settings });
    const draw = state.draw;
    state.draw = null;
    vi.useFakeTimers();
    try {
      expect((await screen(id)).body.data.theme).toBe('emerald');
      settings.mystery_chest_theme = 'ruby';
      state.draw = draw;
      expect((await screen(id)).body.data.theme).toBe('ruby');
      state.draw.paused = true;
      expect((await screen(id)).body.data.draw.paused).toBe(true);
      expect(projections).toHaveLength(2);
      settings.mystery_chest_theme = 'platinum';
      vi.advanceTimersByTime(3000);
      expect((await screen(id)).body.data.theme).toBe('platinum');
      expect(projections).toHaveLength(3);
      expect(db.rpcCalls).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not lose a settled draw to a style lookup failure, or query settings for an unknown event', async () => {
    const id = 'cccccccc-1111-4111-8111-111111111101';
    db.tables.commander_tournaments.push({ id, venue_id: 101, settings: { mystery_chest_theme: 'arctic' } });
    state.draw.selected = 1;
    db.failTables.commander_tournaments = true;
    const answer = await screen(id);
    expect(answer.statusCode).toBe(200);
    expect(answer.body.data.draw).toMatchObject({ selected: 1, prizes: [1000, 750, 25] });
    expect(answer.body.data).not.toHaveProperty('theme');
    expect(JSON.stringify(answer.body)).not.toContain('forced failure');
    db.failTables.commander_tournaments = false;
    expect((await screen(id)).body.data.theme).toBe('arctic');
    db.rpcHandlers[rpcName] = () => ({ data: { error: 'NOT_FOUND' } });
    expect((await screen(drawId)).statusCode).toBe(404);
    expect(projections).toHaveLength(2);
  });

  it('bounds a stalled theme read and lets the tablet settle while the read is outstanding', async () => {
    state.draw.id = 'dddddddd-1111-4111-8111-111111111101';
    const from = db.client.from;
    let pending;
    db.client.from = table => {
      const query = from(table);
      query.abortSignal = signal => {
        pending = signal;
        // Model a client transport waiting to retry despite cancellation.
        query.maybeSingle = () => new Promise(() => {});
        return query;
      };
      return query;
    };
    vi.useFakeTimers();
    try {
      const poll = read();
      await vi.advanceTimersByTimeAsync(0);
      expect(pending.aborted).toBe(false);
      const winner = { ...state.draw, selected: 0 };
      db.rpcHandlers[rpcName] = () => ({ data: { ...state, draw: winner } });
      const award = await post(tablet(), { ...pick, draw_id: winner.id });
      expect(award.body.data.draw.prizes).toEqual([1000, 750, 25]);
      expect(db.rpcCalls.map(({ args }) => args.p_action)).toEqual(['status', 'pick']);
      await vi.advanceTimersByTimeAsync(550);
      expect(pending.aborted).toBe(true);
      expect((await poll).body.data.draw.prizes).toBeNull();
    } finally {
      vi.useRealTimers();
    }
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
    db.tables.commander_tournaments[0].settings.mystery_chest_theme = 'ruby';
    const answer = await post(tablet(), { ...pick, player: 'spoof', amount: 9000, actor: 'Director', theme: 'emerald' });
    expect(answer.statusCode).toBe(200);
    expect(answer.body.data.theme).toBe('ruby');
    expect(JSON.stringify(answer.body)).not.toContain('secret');
    expect(projections).toEqual(['id, venue_id, theme:settings->>mystery_chest_theme']);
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
