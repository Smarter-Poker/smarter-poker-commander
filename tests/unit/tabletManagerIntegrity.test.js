import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RevokeConfirmModal } from '../../src/components/commander/tablets/TabletFleetPanels.jsx';
import { apiData, apiError, asArray } from '../../src/lib/commander/apiShape';

const source = readFileSync('pages/commander/table-tablets.js', 'utf8');
// Next treats .js pages as JSX. Exercise the real request callbacks with isolated state holders.
function callback(name, end, env) {
  const start = source.indexOf('const ' + name + ' = ');
  const finish = source.indexOf(end, start);
  expect(start).toBeGreaterThan(-1);
  expect(finish).toBeGreaterThan(start);
  return new Function(...Object.keys(env), source.slice(start, finish) + '\nreturn ' + name)(...Object.values(env));
}
function room() {
  const state = {
    apiData, apiError, asArray, venueId: 'room', useCallback: fn => fn, isTournamentTable: new Function(source.slice(
      source.indexOf('function isTournamentTable('), source.indexOf('function formatStakes(')
    ) + '\nreturn isTournamentTable')(),
    lastFetchAt: { current: 111 }, tableRead: { current: 0 }, setTables: vi.fn(), setLoadError: vi.fn(),
    setLoading: vi.fn(), markLoaded: vi.fn(), keepLastGood: vi.fn(() => true), setDealerMap: vi.fn(),
    commanderFetchJSON: vi.fn(), commanderFetch: vi.fn(async () => ({ ok: true, success: true, data: {} })), readJson: async r => r,
  };
  return { ...state, fetch: callback('fetchAll', '// Fetch tablet online', state) };
}
describe('Table Tablets manager live reads', () => {
  it('a failed or malformed refresh cannot rewind the cash timers or clear the room', async () => {
    const r = room();
    r.commanderFetchJSON.mockResolvedValueOnce({ success: false }).mockResolvedValueOnce({ success: true, data: {} });
    await r.fetch();
    await r.fetch();
    expect(r.lastFetchAt.current).toBe(111);
    expect(r.setTables).not.toHaveBeenCalled();
    expect(r.keepLastGood).toHaveBeenCalledTimes(2);
  });
  it('a slow previous refresh cannot replace a newer seat map', async () => {
    const r = room();
    let resolve;
    r.commanderFetchJSON.mockReturnValueOnce(new Promise(done => { resolve = done; }))
      .mockResolvedValueOnce({ success: true, data: { tables: [{ table_number: 5 }] } });
    const slow = r.fetch();
    await r.fetch();
    resolve({ success: true, data: { tables: [{ table_number: 2 }] } });
    await slow;
    expect(r.setTables).toHaveBeenCalledTimes(1);
    expect(r.setTables).toHaveBeenCalledWith([{ table_number: 5 }]);
  });
  it('keeps tournament entries scoped to their tournament even with overlapping table numbers', async () => {
    const r = room();
    const tables = ['a', 'b'].map((tournament_id, i) => ({ tournament_id, table_number: i + 1, mode: i === 0 ? 'cash' : 'tournament', status: 'in_use' }));
    r.commanderFetchJSON.mockResolvedValueOnce({ success: true, data: { tables } });
    r.commanderFetch.mockImplementation(async url => ({ ok: true, success: true, data: {
      tables: [1, 2].map(table_number => ({ table_number, players: [{ seat_number: 1, entry_id: url.includes('/a/') ? 'A' : 'B' }] })),
    } }));
    await r.fetch();
    expect(r.setTables.mock.calls[0][0].map(t => t.seats[0].entry_id)).toEqual(['A', 'B']);
  });
  it('reads untimed seats too and respects a confirmed empty session list', async () => {
    const r = room();
    r.commanderFetchJSON.mockResolvedValueOnce({ success: true, data: { tables: [
      { table_number: 1, status: 'in_use', seats: [{ seat_number: 2, player_name: 'Old' }] },
      { table_number: 2, status: 'in_use' },
    ] } });
    r.commanderFetch.mockResolvedValueOnce({ ok: true, success: true, data: {
      1: [], 2: [{ seat_number: 1, player_name: 'New', avatar_url: 'pic', is_untimed_seat: true, time_remaining: null }],
    } });
    await r.fetch();
    expect(r.commanderFetch.mock.calls[0][0]).toContain('include_untimed=1');
    const [a,b] = r.setTables.mock.calls[0][0];
    expect(a.seats).toEqual([]);
    expect(b.seats[0]).toMatchObject({ player_name: 'New', avatar_url: 'pic', time_remaining: null, is_untimed_seat: true });
  });
  it('shows an unavailable roster instead of an empty table on partial failure', async () => {
    const r = room();
    r.commanderFetchJSON.mockResolvedValueOnce({ success: true, data: { tables: [
      { table_number: 2, status: 'in_use' }, { table_number: 3, status: 'available' },
    ] } });
    r.commanderFetch.mockResolvedValueOnce({ ok: true, success: false });
    await r.fetch();
    const [active, idle] = r.setTables.mock.calls[0][0];
    expect(active._seatsUnavailable).toBe(true);
    expect(idle._seatsUnavailable).toBeUndefined();
  });
  it('warns about all affected device types before room-wide revocation', () => {
    const html = renderToStaticMarkup(React.createElement(RevokeConfirmModal, { target: { scope: 'all' } }));
    for (const kind of ['Tablet', 'Kiosk', 'TV']) expect(html).toContain(kind);
  });
});

describe('Table identity and fleet actions', () => {
  it('an existing kiosk lock stays scoped to this venue, table and immutable ID', () => {
    const resolve = callback('resolveTabletSelection', 'function isTournamentTable', {});
    const lock = { table_number: '2', id: 'original' };
    const fresh = { table_number: 2, id: 'original', venue_id: 17 };
    expect(resolve([fresh], lock, '17')).toBe(fresh);
    expect(resolve([fresh], { table_number: 2 }, '17')).toBe(fresh); // Older saved lock
    expect(resolve([fresh], lock, '18')).toBeNull();
    expect(resolve([{ ...fresh, id: 'replacement' }], lock, 17)).toBeNull();
    expect(resolve([], lock, 17)).toBeNull();
    expect(resolve([{ ...fresh, table_number: 8 }], lock, 17)).toBeNull();
  });
  it('dim rechecks idle state at write time and reports a skipped table', async () => {
    const state = {
      venueId: 17, powerModeBusy: '', asArray, apiData, apiError,
      tables: [{ table_number: 1, status: 'in_use' }, { table_number: 2, status: 'available' }],
      setPowerModeBusy: vi.fn(), setToast: vi.fn(), floorOperationKey: vi.fn(), finishFloorOperation: vi.fn(),
      commanderFetch: vi.fn(async () => ({ ok: true, success: true, data: { count: 0 } })),
      parseApiResponse: async r => r, broadcastChange: vi.fn(), fetchDisplayStatus: vi.fn(),
    };
    await callback('handleFleetPowerMode', 'const handlePrintMoveSlip', state)('dim');
    expect(JSON.parse(state.commanderFetch.mock.calls[0][1].body)).toMatchObject({ mode: 'dim', idle_only: true, table_numbers: [2] });
    expect(state.setToast).toHaveBeenCalledWith({ type: 'info', text: 'No Idle Tables To Dim' });
  });
});

it('only a confirmed same-room manager PIN with a successful lock removal returns to management', async () => {
  const state = {
    pinValue: '1234', venueId: 17, unlockRead: { current: 0 },
    commanderFetch: vi.fn(), parseApiResponse: async r => r, apiData, apiError,
    localStorage: { removeItem: vi.fn() }, setPinLoading: vi.fn(), setPinError: vi.fn(),
    setPinValue: vi.fn(), setTableLock: vi.fn(), setFullscreenTable: vi.fn(), setShowPinModal: vi.fn(), playSuccess: vi.fn(),
  };
  const unlock = callback('handleUnlockAttempt', 'const fetchAll', state);
  const reply = (role, venue_id, valid = true) => ({ success: true, data: { valid, staff: { role, venue_id } } });
  for (const result of [reply('owner', 19), reply('dealer', 17), reply('owner', 17, false)]) {
    state.commanderFetch.mockResolvedValueOnce(result);
    await unlock();
  }
  expect(state.localStorage.removeItem).not.toHaveBeenCalled();
  state.commanderFetch.mockResolvedValue(reply('manager', 17));
  const pending = unlock();
  state.unlockRead.current++; // dialog closed while the PIN was being checked
  await pending;
  expect(state.localStorage.removeItem).not.toHaveBeenCalled();
  state.localStorage.removeItem.mockImplementationOnce(() => { throw new Error('Storage unavailable'); });
  await unlock();
  expect(state.setTableLock).not.toHaveBeenCalled();
  expect(state.setPinError).toHaveBeenCalledWith('Could Not Unlock Tablet');
  await unlock();
  expect(state.localStorage.removeItem).toHaveBeenCalledWith('tablet_locked_table');
  expect(state.setTableLock).toHaveBeenCalledWith(null);
});
