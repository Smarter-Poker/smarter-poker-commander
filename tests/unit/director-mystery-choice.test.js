// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import React from 'react';
import * as jsx from 'react/jsx-runtime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ts from 'typescript';
import * as api from '../../src/lib/commander/apiShape';

const tournament = { id: 'event', venue_id: 42, tournament_type: 'mystery_bounty' };
const entries = [
  ['caught', 3, 1], ['winner', 3, 5], ['remote', 6, 2], ['gone', 3, 4, 'eliminated'],
].map(([entry_id, table_number, seat_number, status = 'active']) => ({
  entry_id, table_number, seat_number, status, player_name: entry_id, member_id: entry_id,
}));
const roster = {
  tournament, entries, stats: { bounty_per_entry: 0 },
  entries_page: { offset: 0, total: entries.length, returned: entries.length, has_more: false },
  tables: [{ table_number: 3, players: entries.slice(0, 2), player_count: 2 }],
};
const router = { isReady: true, query: {}, push: vi.fn(), replace: vi.fn() };
const fetcher = vi.fn(async url => ({
  ok: true, json: async () => ({ success: true, data: url.includes('members/scan')
    ? { member: { id: 'caught', first_name: 'Test' } } : roster }),
}));
const safety = {
  confirmFloor: () => true, forgetFloor: vi.fn(),
  write: vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: {} }) })),
};
const shell = ({ children }) => children ?? null;
const button = ({ children, onClick, disabled, title }) => React.createElement('button', { onClick, disabled, title }, children);
const support = {
  ...api, useRouter: () => router, useConfirmationClub: () => ({ name: 'Club' }),
  useDirectorFloorSafety: () => safety, useDirectorTables: () => ({ destinations: [], empty: [] }),
  useConfirmAction: () => ({ ConfirmDialog: () => null }), busEmit: { sessionStart: vi.fn() },
  commanderFetch: fetcher, broadcastChange: vi.fn(), pickNextAlternateToSeat: () => null,
  calculateOverlayRadar: () => ({ status: 'no_guarantee' }), computeTableBreakingOrder: tables => tables,
  detectMilestoneQualifiers: () => [], assignmentLabel: () => '', ticketNumber: () => '',
  HARDWARE_SCAN_EVENT: 'card', isSatelliteVoucherScan: () => false, isMemberCardScan: () => true,
  playScanTone: vi.fn(), recordScanTelemetry: vi.fn(), SatinDialog: shell, SatinButton: button, SatinPanel: shell, SatinChip: button,
};
// Render the real .js page handlers and hooks. Replace unrelated Next layout,
// realtime and print integrations with a local room and an in-memory router.
function load(file) {
  const code = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const out = {};
  const require = id => {
    if (id === 'react') return React;
    if (id === 'react/jsx-runtime') return jsx;
    const def = id === 'next/dynamic' ? () => () => null
      : id.endsWith('useClubBranding') ? () => ({ clubName: 'Club' })
      : id.endsWith('useTournamentRealtime') ? () => ({})
      : id.endsWith('useTournamentToolSwitches') ? () => ({ isOn: () => false })
      : id.endsWith('.css') ? {} : shell;
    return new Proxy({ default: def, ...support }, { get: (obj, key) => obj[key] ?? (() => null) });
  };
  new Function('require', 'exports', code)(require, out);
  return out.default;
}
const Players = load('pages/commander/td/[tournamentId]/players.js');
const Tables = load('pages/commander/td/[tournamentId]/tables.js');
const Qr = load('src/components/commander/td/TdQrActionBar.jsx');

beforeEach(() => {
  vi.clearAllMocks();
  router.query = { tournamentId: 'event' };
});
afterEach(cleanup);
describe('Director mystery knockout', () => {
  it('preselects the scanned entry for review without eliminating anyone', async () => {
    render(React.createElement(Qr, { tournamentId: 'event', tournament, venueId: 42 }));
    fireEvent(window, new CustomEvent('card', { detail: { code: 'member-token' } }));
    fireEvent.click(await screen.findByText('Eliminate'));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/commander/td/event/players?knockout=caught'));
    expect(fetcher.mock.calls.some(([url]) => url.endsWith('/eliminate'))).toBe(false);
  });
  it('sends a tables shortcut to confirmation without recording a bust', async () => {
    router.query.table = '3';
    render(React.createElement(Tables));
    fireEvent.click((await screen.findAllByTitle('Eliminate'))[0]);
    expect(router.push).toHaveBeenCalledWith('/commander/td/event/players?knockout=caught');
    expect(safety.write).not.toHaveBeenCalled();
  });
  it('filters eligible winners and requires a separate confirmation', async () => {
    router.query.knockout = 'caught';
    render(React.createElement(Players));
    const select = await screen.findByRole('combobox', { name: /Knockout Winner/ });
    expect([...select.options].map(o => o.value)).toEqual(['', 'winner']);
    expect(safety.write).not.toHaveBeenCalled();
    fireEvent.change(select, { target: { value: 'winner' } });
    fireEvent.click(screen.getByText('Confirm'));
    await waitFor(() => expect(safety.write).toHaveBeenCalledTimes(1));
    expect(JSON.parse(safety.write.mock.calls[0][1].body)).toMatchObject({
      entry_id: 'caught', eliminated_by_id: 'winner', expected_seat: { table: 3, seat: 1 },
    });
  });
  it('allows a blank winner before activation and asks again if the vault opened meanwhile', async () => {
    router.query.knockout = 'caught';
    safety.write.mockResolvedValueOnce({
      ok: false, json: async () => ({ success: false, error: { code: 'MYSTERY_WINNER_REQUIRED' } }),
    });
    render(React.createElement(Players));
    fireEvent.click(await screen.findByText('Confirm'));
    expect(await screen.findByText(/Mystery Bounties Are Live\. Choose/)).toBeTruthy();
    expect(JSON.parse(safety.write.mock.calls[0][1].body).eliminated_by_id).toBeNull();
    fireEvent.click(screen.getByText('Cancel'));
    expect(safety.write).toHaveBeenCalledTimes(1);
  });
  it('does not open a stale link to an eliminated entry', async () => {
    router.query.knockout = 'gone';
    render(React.createElement(Players));
    await waitFor(() => expect(router.replace).toHaveBeenCalled());
    expect(screen.queryByRole('combobox', { name: /Knockout Winner/ })).toBeNull();
    expect(safety.write).not.toHaveBeenCalled();
  });
});
