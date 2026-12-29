// @vitest-environment jsdom
import * as React from 'react';
import * as runtime from 'react/jsx-runtime';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import * as apiShape from '../../src/lib/commander/apiShape';
import * as credentials from '../../src/lib/commander/tabletCredentialClient';
import * as tabletHooks from '../../src/lib/commander/tabletDeviceHooks';
import * as clock from '../../src/hooks/useClientNow';
import * as concierge from '../../src/lib/commander/tableConcierge';
import * as strip from '../../src/components/commander/tablets/TabletStatusStrip';
import * as broadcasts from '../../src/lib/commander/tabletBroadcastClient';

let reload;
let broadcast;
const router = { isReady: true, query: { tableNumber: '4', venue: '52' } };
const channel = { on: () => channel, subscribe: () => channel };
const nothing = () => null;
// Render the Pages Router .js file with JSX using the same approach as the
// TV credential tests. Keep the actual credential store and guarded fetch.
const deps = {
  react: React, 'react/jsx-runtime': runtime, 'next/router': { useRouter: () => router },
  'next/dynamic': { default: () => nothing },
  'lucide-react': new Proxy({}, { get: () => nothing }),
  SEOHead: { default: nothing }, InlineStyle: { default: nothing },
  EventBus: { busEmit: { sessionStart: nothing } }, useClientNow: clock,
  useCommanderSync: { useCommanderSync: (_, refresh) => { reload = refresh; } },
  clientAuth: { getStaffData: nothing, getStaffSession: nothing },
  apiShape, tableConcierge: concierge, useEscapeToClose: { default: nothing },
  deviceCredentialClient: credentials, tabletDeviceHooks: tabletHooks,
  tabletTelemetry: { collectTabletTelemetry: async () => null },
  tabletBroadcastClient: { ...broadcasts, subscribeTableSync: (_, __, ___, notify) => { broadcast = notify; } },
  tabletOfflineQueue: { clearTabletOfflineQueue: nothing }, offlineQueue: { clearOfflineQueue: nothing },
  tabletKioskGuard: { useTabletKioskGuard: () => ({}) }, TabletStatusStrip: { ...strip, default: nothing },
  useIdlePrivacyClear: { useIdlePrivacyClear: nothing, DEFAULT_IDLE_PRIVACY_MS: 45000 },
  Satin: {
    SatinButton: 'button',
    SatinDialog: ({ open, children, ariaLabel }) => (open ? React.createElement('div', { role: 'dialog', 'aria-label': ariaLabel }, children) : null),
  }, staffPinRules: { STAFF_PIN_ENTRY_MAX: 4 },
  PlayerTableLeaguesDrawer: { default: nothing },
  supabase: { supabase: { channel: () => channel, removeChannel: nothing } },
};
const page = {};
const compiled = ts.transpileModule(readFileSync('pages/commander/player/[tableNumber].js', 'utf8'), {
  fileName: 'player.jsx', compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
new Function('require', 'exports', compiled.outputText)(id => deps[id] || deps[id.split('/').pop()], page);
const Display = page.default;

const roster = [];
const queues = [];
const snapshot = (name, chips = 100, seat = 2) => Response.json({ success: true, data: {
  access: 'device', table: { table_number: 4, venue_id: 52, mode: 'tournament' },
  players: [{ session_id: 'tournament-' + name, player_name: name, seat_number: seat, current_chips: chips }],
} });
beforeEach(() => {
  router.query.tableNumber = '4';
  roster.length = queues.length = 0;
  credentials.storeDeviceCredential(52, 'paired', null, 4);
  vi.stubGlobal('fetch', vi.fn(url => new Promise(resolve => {
    if (url.includes('/tablet-data?')) roster.push(resolve);
    else if (url.includes('/table-concierge?')) queues.push(resolve);
    else throw new Error('Unexpected request ' + url);
  })));
});
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });
async function open() {
  const view = render(React.createElement(Display));
  await act(async () => { roster[0](snapshot('Original')); });
  expect(screen.getByLabelText('Seat 2 - Original')).toBeTruthy();
  return view;
}
it('ignores old polls and updates a selected occupant only while that occupant remains in the seat', async () => {
  await open();
  fireEvent.click(screen.getByLabelText('Seat 2 - Original'));
  reload();
  reload();
  await act(async () => { roster[2](snapshot('Original', 900)); });
  expect(screen.getByRole('dialog').textContent).toContain('900');
  await act(async () => { roster[1](snapshot('Delayed')); });
  expect(screen.getByLabelText('Seat 2 - Original')).toBeTruthy();
  reload();
  await act(async () => { roster[3](snapshot('Replacement')); });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByLabelText('Seat 2 - Replacement')).toBeTruthy();
});
it('does not restore private data or leave actionable controls after an unpair during fetch', async () => {
  await open();
  reload();
  act(() => broadcast({ event_type: 'device_revoked', table_number: 4 }));
  expect(screen.getByRole('alertdialog')).toBeTruthy();
  await act(async () => {
    roster[1](snapshot('Delayed'));
    queues[0](Response.json({ success: true, data: { requests: [{ id: '1', label: 'Delayed note' }] } }));
  });
  expect(screen.getByRole('alertdialog')).toBeTruthy();
  expect(document.body.textContent).not.toContain('Delayed');
  expect(screen.queryByLabelText('Dealer Mode')).toBeNull();
  expect(screen.queryByLabelText('Concierge Quick Note')).toBeNull();
  fireEvent.click(screen.getByText('Enter Manager PIN'));
  expect(screen.getByTestId('player-pin-modal')).toBeTruthy();
});
it('removes the previous table immediately when navigating, even if the next request fails', async () => {
  const view = await open();
  router.query.tableNumber = '6';
  view.rerender(React.createElement(Display));
  expect(document.body.textContent).not.toContain('Original');
  await act(async () => { roster[1](Response.json({ success: false }, { status: 503 })); });
  expect(document.body.textContent).not.toContain('Original');
});

it('only accepts a pairing for the requested slot, and never after unpair or fresh pairing', async () => {
  credentials.clearDeviceCredential(52, 4);
  const attempts = [];
  vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => attempts.push(resolve))));
  const pair = () => credentials.pairDevice({ venueId: 52, tableNumber: 4, staffSession: { venue_id: '52' } });
  const reply = (token, table = 4) => Response.json({ success: true, data: { venue_id: 52, table_number: table, token } });
  const revoked = pair();
  credentials.clearDeviceCredential('52', '4');
  attempts[0](reply('revoked'));
  expect(await revoked).toBe(false);
  expect(credentials.getDeviceCredential(52, 4)).toBe('');
  const wrong = pair();
  attempts[1](reply('wrong', 5));
  expect(await wrong).toBe(false);
  expect(credentials.getDeviceCredential(52, 5)).toBe('');
  const older = pair();
  const newer = pair();
  credentials.clearDeviceCredential(52, 6);
  attempts[3](reply('new'));
  attempts[2](reply('old'));
  expect(await newer).toBe(true);
  expect(await older).toBe(false);
  expect(credentials.getDeviceCredential(52, 4)).toBe('new');
  const stale = pair();
  credentials.storeDeviceCredential(52, 'QR', null, 4);
  attempts[4](reply('stale'));
  expect(await stale).toBe(false);
  expect(credentials.getDeviceCredential(52, 4)).toBe('QR');
});

it('discards private service drafts when a seat changes hands', async () => {
  await open();
  fireEvent.click(screen.getByLabelText('Seat 2 - Original'));
  fireEvent.click(screen.getByText('Order Service'));
  const notes = screen.getByPlaceholderText(/Water, Coffee/);
  fireEvent.change(notes, { target: { value: 'A private note' } });
  reload();
  await act(async () => { roster[1](snapshot('Replacement')); });
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByLabelText('Seat 2 - Replacement'));
  fireEvent.click(screen.getByText('Order Service'));
  expect(screen.getByPlaceholderText(/Water, Coffee/).value).toBe('');
});
