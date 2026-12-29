import { expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { apiData, asArray, apiError } from '../../src/lib/commander/apiShape';

const dealer = readFileSync('pages/commander/dealer/[tableNumber].js', 'utf8');
const tablet = readFileSync('pages/commander/tablet/[tableNumber].js', 'utf8');
const table = { table_number: 3, venue_id: '7', mode: 'tournament', tournament_id: 't1' };
const snapshot = (players, access = 'device') => Response.json({ success: true, data: { table, access, players } });
const seated = { entry_id: 'old', seat_number: 4, player_name: 'Old', verified: false, tournament_id: 't1', locked: true };
const replacement = { entry_id: 'new', seat_number: 4, player_name: 'New', verified: true, current_chips: 55 };

// Exercise the actual poll callbacks, controlling the order that requests finish.
function mount(source, name) {
  const fn = source.slice(source.indexOf('const ' + name + ' = useCallback(async (signal) =>'));
  const callback = fn.slice(fn.indexOf('async (signal)'), fn.indexOf('}, [router.isReady') + 1);
  const fetch = vi.fn();
  let players = [seated];
  const bindings = {
    ...Object.fromEntries([...callback.matchAll(/\b(set[A-Z]\w+)\(/g)].map(([, setter]) => [setter, vi.fn()])),
    apiData, apiError, asArray, fetch, commanderFetch: fetch, readJson: r => r.json(),
    console: { warn: vi.fn() }, router: { isReady: true }, table, tableNumber: '3',
    isPreview: true, preview: true, venueId: '7', venue: '7', queryVenue: '7',
    buildTabletAuthHeaders: () => ({}), requestScope: 'scope',
    clearRevokedState: vi.fn(), resetRevokedState: vi.fn(),
    isRevokedRef: { current: false }, syncSequence: { current: 0 }, dataSequence: { current: 0 }, lastFetchAt: { current: 0 },
    lastKnownVenueIdRef: { current: '7' }, rosterRevision: { current: 0 },
    appliedRosterRevision: { current: 0 }, rosterTournament: { current: 't1' },
    setSeatedPlayers: next => { players = typeof next === 'function' ? next(players) : next; },
  };
  const helpers = dealer.slice(dealer.indexOf('function isTournamentSeatPending'), dealer.indexOf('function extractGlobalTimeBankBonus'));
  const poll = runInNewContext(helpers + '\n(' + callback + ')', bindings);
  return { bindings, poll, fetch, players: () => players };
}

it('uses the current entry in a reused chair, tracks moved and departed players, and accepts an empty roster', async () => {
  const m = mount(dealer, 'fetchTabletSync');
  m.fetch.mockResolvedValueOnce(snapshot([replacement, { ...seated, seat_number: 7, verified: true }]));
  await m.poll();
  expect(m.players()).toMatchObject([{ ...replacement, session_id: 'new' }, { entry_id: 'old', seat_number: 7, verified: true }]);
  expect(m.players()[0].locked).toBeUndefined();
  m.fetch.mockResolvedValueOnce(snapshot([replacement]));
  await m.poll();
  expect(m.players()).toHaveLength(1);
  m.fetch.mockResolvedValueOnce(snapshot([]));
  await m.poll();
  expect(m.players()).toEqual([]);
  expect(m.bindings.console.warn).not.toHaveBeenCalled();
});

it('never overwrites staff seats from a redacted public view, an errored response or an older request than the floor view', async () => {
  const m = mount(dealer, 'fetchTabletSync');
  m.fetch.mockResolvedValueOnce(snapshot([{ seat_number: 4, verified: true }], 'public'));
  await m.poll();
  m.fetch.mockResolvedValueOnce(Response.json({ success: false }, { status: 503 }));
  await m.poll();
  m.fetch.mockResolvedValueOnce(snapshot([replacement]));
  const pending = m.poll();
  m.bindings.appliedRosterRevision.current = 50;
  await pending;
  expect(m.players()).toEqual([seated]);
  expect(m.bindings.console.warn).not.toHaveBeenCalled();
});

it('tablet polls cannot revert a newer response or restore the pre-revocation roster', async () => {
  const m = mount(tablet, 'fetchData');
  let release;
  m.fetch.mockReturnValueOnce(new Promise(resolve => { release = resolve; })).mockResolvedValueOnce(snapshot([replacement]));
  const old = m.poll();
  await m.poll();
  release(snapshot([seated]));
  await old;
  expect(m.bindings.console.warn).not.toHaveBeenCalled();
  expect(m.bindings.setData).toHaveBeenCalledTimes(1);
  expect(m.bindings.setData).toHaveBeenCalledWith(expect.objectContaining({ players: [replacement] }));
  m.fetch.mockResolvedValueOnce(snapshot([seated]));
  const late = m.poll();
  m.bindings.dataSequence.current++;
  await late;
  expect(m.bindings.setData).toHaveBeenCalledTimes(1);
  expect(m.bindings.clearRevokedState).toHaveBeenCalledTimes(1);
  expect(m.bindings.console.warn).not.toHaveBeenCalled();
  expect(tablet.slice(tablet.indexOf('const wipeLocalTabletState ='), tablet.indexOf('const wipeLocalTabletStateRef ='))).toContain('dataSequence.current++');
  const wipe = dealer.slice(dealer.indexOf('const wipeLocalDealerState ='), dealer.indexOf('wipeLocalDealerStateRef.current = wipeLocalDealerState'));
  expect(wipe).toContain('fetchSeqRef.current++');
  expect(wipe).toContain('syncSequence.current++');
});

function chipControl(chipEntryValue, response) {
  const send = vi.fn().mockResolvedValue(response);
  const state = {
    isPreview: false, chipEntryPlayer: { ...seated, current_chips: 55 }, chipEntryValue,
    tournamentMode: { tournament_id: 't1' }, chipWriteBusy: { current: false },
    setSavingChips: vi.fn(), setToast: vi.fn(), setChipEntryPlayer: vi.fn(), setChipEntryValue: vi.fn(),
    createDealerFetch: () => send, readJson: r => r.json().catch(() => null), apiData,
    apiMessage: (json, msg) => json?.error || msg, fetchTable: vi.fn(), broadcastChange: vi.fn(),
  };
  const source = dealer.slice(dealer.indexOf('const updatePlayerChips ='), dealer.indexOf('const removeAllPlayers ='));
  const save = runInNewContext(source + '\nupdatePlayerChips', state);
  return { state, save, send };
}

it.each(['1.7', '1e4', '-1', '2000000001'])('rejects an invalid chip count %s before sending a truncated value', async value => {
  const m = chipControl(value, Response.json({ success: true }));
  await m.save();
  expect(m.send).not.toHaveBeenCalled();
});

it('sends the observed stack once, allowing zero and requiring a matching receipt', async () => {
  const m = chipControl('0', Response.json({ success: true, data: { entry_id: 'old', current_chips: 0 } }));
  await Promise.all([m.save(), m.save()]);
  expect(m.send).toHaveBeenCalledTimes(1);
  expect(JSON.parse(m.send.mock.calls[0][1].body)).toEqual({ chips: 0, expected_chips: 55 });
  expect(m.state.setChipEntryPlayer).toHaveBeenCalledWith(null);
});

it.each([{}, { success: true, data: { entry_id: 'other', current_chips: 100 } }])('keeps an unconfirmed chip change open', async body => {
  const m = chipControl('100', Response.json(body));
  await m.save();
  expect(m.state.setChipEntryPlayer).not.toHaveBeenCalled();
  expect(m.state.setToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
});

it.each([['dealer', dealer], ['tablet', tablet]])('%s invalidates pending QR and PIN decisions on remote unpair', (page, source) => {
  const start = source.indexOf('const wipeLocal');
  const pair = source.indexOf('pairAttemptedRef.current = attemptKey');
  expect(source.slice(start, pair)).toContain('credentialEpoch.current++');
  const redemption = source.slice(pair, source.indexOf('const stored = storeDeviceCredential', pair));
  expect(redemption).toContain('credentialEpoch.current === epoch');
  expect(redemption).toContain('if (!currentAttempt()) return');
  expect(redemption).toContain('Number(targetTable) === Number(tableNumber)');
  const pinMatch = source.match(/\b(?:commanderFetch|fetch)\('\/api\/commander\/staff\/verify-pin'/);
  const pin = pinMatch && typeof pinMatch.index === 'number' ? pinMatch.index : -1;
  expect(pin).toBeGreaterThanOrEqual(0);
  const request = source.indexOf('await pairDevice(', pin);
  expect(source.slice(pin, request)).toContain('epoch !== credentialEpoch.current');
  expect(source.slice(request, request + 350)).toContain('epoch !== credentialEpoch.current');
});
