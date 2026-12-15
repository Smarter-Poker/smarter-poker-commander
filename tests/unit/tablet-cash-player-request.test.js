import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { floorOperationKey, finishFloorOperation } from '../../src/lib/commander/floorOperationKey';

const fleet = readFileSync('pages/commander/table-tablets.js', 'utf8');
const dealer = readFileSync('pages/commander/dealer/[tableNumber].js', 'utf8');
// Exercise the real page callbacks, isolating only their surrounding React state.
function callback(source, name, end, state) {
  const start = source.indexOf(`const ${name} = `);
  const finish = source.indexOf(end, start);
  expect(start).toBeGreaterThan(-1);
  expect(finish).toBeGreaterThan(start);
  return new Function(...Object.keys(state), `${source.slice(start, finish)}\nreturn ${name}`)(...Object.values(state));
}
const player = (untimed = true) => ({
  table_number: 4, seat_number: 3, player_name: 'Selected Player', current_chips: 100,
  is_untimed_seat: untimed, session_id: untimed ? 'physical-seat-3' : 'session-original',
  occupancy_id: untimed ? 'occupancy-original' : null,
});
const menu = (p) => ({ tableNumber: 4, number: 3, taken: p });
const success = () => ({ ok: true, success: true, data: {} });
function stateFor(selected = player()) {
  const fetch = vi.fn(async () => success());
  const state = {
    venueId: 'room', effectiveVenueId: 'room', tableNumber: '4', isPreview: false,
    showPlayerMenu: menu(selected), movingPlayer: null, crossTableMoveFor: null, addTimeModal: null,
    seatedPlayers: [{ ...player(), occupancy_id: 'replacement', session_id: 'replacement' }],
    addTimePlayer: selected, addTimeMinutes: '30',
    commanderFetch: fetch, createDealerFetch: () => fetch, parseApiResponse: async r => r, readJson: async r => r,
    floorOperationKey, finishFloorOperation, broadcastChange: vi.fn(), apiData: r => r.data,
    apiMessage: (r, fallback) => r.error || fallback, maybePromptStaffPinOnAuthError: vi.fn(),
    setPlayerActionLoading: vi.fn(), setCashActionBusy: vi.fn(), setToast: vi.fn(), fetchAll: vi.fn(), fetchTable: vi.fn(),
    setShowPlayerMenu: vi.fn(), setAddTimePlayer: vi.fn(), setCashMoveSeatFor: vi.fn(), setAddTimeModal: vi.fn(),
    setRemovingPlayer: vi.fn(), setAddingTime: vi.fn(), unseatSubmitRef: { current: false },
  };
  return { state, fetch };
}
function actionFor(kind, state) {
  return kind === 'fleet'
    ? callback(fleet, 'callSessionAction', 'const removePlayer', state)
    : callback(dealer, 'handleCashSessionAction', '// Tournament: Bust', state);
}
function send(kind, action, selected, type, extra = {}) {
  return kind === 'fleet' ? action(4, 3, type, extra) : action(selected, type, extra);
}

beforeEach(() => {
  const values = new Map();
  vi.stubGlobal('sessionStorage', { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) });
  vi.stubGlobal('crypto', { randomUUID });
});
afterEach(() => vi.unstubAllGlobals());

describe.each(['fleet', 'dealer'])('%s cash actions retain the selected sitting', kind => {
  it.each([true, false])('binds every lifecycle action when untimed=%s', async untimed => {
    const selected = player(untimed);
    const { state, fetch } = stateFor(selected);
    const action = actionFor(kind, state);
    for (const type of ['pause', 'resume', 'meal_break', 'missed_blinds', 'add_time', 'move']) {
      await send(kind, action, selected, type, { target_seat: 7 });
      const body = JSON.parse(fetch.mock.calls.at(-1)[1].body);
      expect(body[untimed ? 'expected_occupancy_id' : 'expected_session_id']).toBe(untimed ? 'occupancy-original' : 'session-original');
      expect(body[untimed ? 'expected_session_id' : 'expected_occupancy_id']).toBeNull();
    }
  });
  it.each([
    { ok: false, success: false, error: 'Retry' },
    { ok: true, data: {} },
  ])('keeps the move ID after an unconfirmed response %j and carries no stale chip-count condition', async response => {
    const selected = player();
    const { state, fetch } = stateFor(selected);
    fetch.mockResolvedValueOnce(response);
    const action = actionFor(kind, state);
    await send(kind, action, selected, 'move', { target_table: 8, target_seat: 7, expected_chip_count: 100 });
    await send(kind, action, selected, 'move', { target_table: 8, target_seat: 7, expected_chip_count: 100 });
    const [first, retry] = fetch.mock.calls.map(([, options]) => JSON.parse(options.body));
    expect(first.request_id).toMatch(/^[a-f0-9-]{36}$/);
    expect(retry.request_id).toBe(first.request_id);
    expect(first).not.toHaveProperty('expected_chip_count');
    expect(retry).toMatchObject({ expected_occupancy_id: 'occupancy-original', target_table: 8, target_seat: 7 });
  });
  it('does not submit a selected player without a stable identity', async () => {
    const selected = { ...player(), occupancy_id: null };
    const { state, fetch } = stateFor(selected);
    await send(kind, actionFor(kind, state), selected, 'move', { target_seat: 7 });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('fleet cash action entry paths', () => {
  it('copies the selected seat into Add Time before the player menu closes', () => {
    const { state } = stateFor(player(false));
    const open = callback(fleet, 'openAddTimeModal', 'const submitAddTimeModal', state);
    open({ tableNumber: 4, seatNumber: 3, playerName: 'Selected Player' });
    expect(state.setAddTimeModal).toHaveBeenCalledWith({
      tableNumber: 4, seatNumber: 3, playerName: 'Selected Player', seat: state.showPlayerMenu,
    });
    expect(fleet).toContain('setAddTimeModal={openAddTimeModal}');
    open(null);
    expect(state.setAddTimeModal).toHaveBeenLastCalledWith(null);
  });
  it.each(['movingPlayer', 'crossTableMoveFor', 'addTimeModal'])('retains the original player after the menu closes for %s', async field => {
    const selected = player();
    const { state, fetch } = stateFor(selected);
    state[field] = { seat: state.showPlayerMenu };
    state.showPlayerMenu = null;
    await actionFor('fleet', state)(4, 3, field === 'addTimeModal' ? 'add_time' : 'move', { target_table: 8, target_seat: 7 });
    expect(JSON.parse(fetch.mock.calls[0][1].body).expected_occupancy_id).toBe('occupancy-original');
  });
  it('guards unseat with the menu player even if the roster contains a replacement', async () => {
    const { state, fetch } = stateFor();
    await callback(fleet, 'removePlayer', '// ── Tournament-specific actions', state)(4, 3);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ expected_occupancy_id: 'occupancy-original' });
  });
});

describe('dealer selected-player removal', () => {
  it.each([true, false])('uses the selected player object when untimed=%s', async untimed => {
    const selected = player(untimed);
    const { state, fetch } = stateFor(selected);
    await callback(dealer, 'removePlayer', 'const addTime =', state)(selected);
    const [url, options] = fetch.mock.calls[0];
    if (untimed) {
      expect(url).toBe('/api/commander/dealer/player-unseat');
      expect(JSON.parse(options.body)).toMatchObject({ expected_occupancy_id: 'occupancy-original' });
    } else {
      expect(url).toBe('/api/commander/dealer/sessions/session-original/end');
    }
  });
});
