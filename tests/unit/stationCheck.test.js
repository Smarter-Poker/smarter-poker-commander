// @vitest-environment jsdom
/** Station Check (2026-12-18): the rules, the route and the window. */
import { readFileSync } from 'node:fs';
import { createElement as h, act } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memoryDb';
import { STATION_STEPS, deviceName, latestByStation, readStationCheck } from '../../src/lib/commander/stationCheck';
import { HARDWARE_SCAN_EVENT } from '../../src/lib/commander/hardwareWedgeState';

const boundary = vi.hoisted(() => ({ client: null, staff: null, fetch: null, printed: { printed: true }, job: null, kicks: [] }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({ from: (...a) => boundary.client.from(...a) }) }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'k' }));
vi.mock('../../src/lib/commander/auth', () => ({ guardStaff: async () => boundary.staff }));
vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: (...a) => boundary.fetch(...a) }));
vi.mock('../../src/lib/commander/escposPrinter', () => ({
  kickLanCashDrawer: async () => { boundary.kicks.push(1); return { kicked: true }; }, recordServerPrintAudit: async () => ({}),
}));
vi.mock('../../src/lib/commander/receiptTemplates', () => ({ autoPrintReceipt: async (job) => { boundary.job = job; return boundary.printed; } }));
vi.mock('../../src/components/commander/shared/StaffPinModal', () => ({
  // The real one closes itself after it verifies; a late close must not undo the answer.
  default: ({ open, onVerified, onClose }) => (open ? h('button', { onClick: () => { onVerified({ id: 's', display_name: 'Sam' }); onClose(); } }, 'Verify PIN') : null),
}));
const { default: handler } = await import('../../pages/api/cashier/station-check');
const { default: Modal } = await import('../../src/components/commander/cashier/CashierStationCheckModal');

const all = (status = 'pass') => STATION_STEPS.map(({ id }) => ({ id, status, detail: '' }));

describe('what counts as a finished check', () => {
  it('needs a name and every step once, and keeps nothing it was not asked for', () => {
    expect(readStationCheck({ station: ' ', results: all() }).error).toBe('Name This Station');
    expect(readStationCheck({ station: 'Desk', results: all().slice(1) }).error).toBe('Answer Every Step First');
    expect(readStationCheck({ station: 'Desk', results: [...all().slice(1), all()[1]] }).error).toBeTruthy();
    expect(readStationCheck({ station: 'Desk', results: all('maybe') }).error).toBeTruthy();
    const { check } = readStationCheck({ station: 'Desk', device: 'iPad', results: all().map((r) => ({ ...r, card: 'M1010' })) });
    expect(JSON.stringify(check)).not.toContain('M1010');
  });
  it('shows the newest check of each station, whatever the case of its name', () => {
    const row = (station, created_at, status) => ({ created_at, actor_name: 'Sam', metadata: { station, results: all(status) } });
    const list = latestByStation([row('desk', '2026-12-01', 'fail'), row('Desk', '2026-12-02', 'pass'), row('Bar', '2026-12-01', 'fail')]);
    expect(list.map((s) => [s.station, s.failed.length])).toEqual([['Desk', 0], ['Bar', STATION_STEPS.length]]);
  });
  it.each([
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605 Version/18.0 Safari/605', 5, 'iPad, Safari'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/537 Chrome/140 Safari/537', 0, 'Mac, Chrome'],
    ['Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537 Chrome/140 Safari/537 Edg/140', 0, 'Windows, Edge'],
  ])('names the device', (ua, touch, name) => expect(deviceName(ua, touch)).toBe(name));
});

describe('the route', () => {
  let db;
  const call = async (method, body, staff = { id: 's', venue_id: 7, role: 'cashier', display_name: 'Sam' }) => {
    boundary.staff = staff; boundary.client = db.client;
    const res = { code: 200, headersSent: false, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; this.headersSent = true; return this; } };
    await handler({ method, query: { venue_id: 7 }, body, headers: {}, socket: { remoteAddress: String(Math.random()) } }, res);
    return res;
  };
  beforeEach(() => { db = createMemoryDb({ commander_activity_log: [] }); });
  it('saves one row naming what to fix, and reads it back', async () => {
    const results = all().map((r) => (r.id === 'printer' ? { ...r, status: 'fail' } : r));
    expect((await call('POST', { venue_id: 7, station: 'Front Desk iPad', device: 'iPad, Safari', results })).code).toBe(201);
    expect(db.tables.commander_activity_log[0]).toMatchObject({ venue_id: 7, event_type: 'station_check', message: 'Station Check: Front Desk iPad, 1 To Fix', detail: 'No Receipt Came Out' });
    db.tables.commander_activity_log[0].created_at = new Date().toISOString();
    expect((await call('GET')).body.data.stations).toMatchObject([{ station: 'Front Desk iPad', failed: ['No Receipt Came Out'] }]);
  });
  it('refuses another venue, a role outside the cage and a half check', async () => {
    expect((await call('POST', { venue_id: 8, station: 'X', results: all() })).code).toBe(403);
    expect((await call('POST', { venue_id: 7, station: 'X', results: all() }, { id: 'd', venue_id: 7, role: 'dealer' })).code).toBe(403);
    expect((await call('POST', { venue_id: 7, station: 'X', results: [] })).code).toBe(400);
    expect(db.tables.commander_activity_log).toHaveLength(0);
  });
});

describe('the window', () => {
  let saved; let display; let saveStatus; let behind;
  const click = async (name) => { await act(async () => { fireEvent.click(await screen.findByRole('button', { name })); }); };
  const step = (id) => waitFor(() => expect(screen.getByTestId('station-step').dataset.step).toBe(id));
  beforeEach(() => {
    // The page was listening long before its window opened.
    behind = vi.fn(); window.addEventListener(HARDWARE_SCAN_EVENT, behind);
    localStorage.clear(); saved = []; display = vi.fn(); saveStatus = 201; boundary.kicks.length = 0; boundary.printed = { printed: true }; boundary.job = null;
    boundary.fetch = async (url, opts = {}) => {
      if (opts.method === 'POST') { saved.push(JSON.parse(opts.body)); return new Response(JSON.stringify(saveStatus === 201 ? { success: true, data: {} } : { success: false, error: { message: 'The Station Check Was Not Saved. Try Again' } }), { status: saveStatus }); }
      return new Response(JSON.stringify({ success: true, data: { stations: [] } }), { status: 200 });
    };
    render(h(Modal, { venueId: 7, venueName: 'Room', emitCustomerDisplay: display, onClose: vi.fn() }));
  });
  afterEach(() => { cleanup(); window.removeEventListener(HARDWARE_SCAN_EVENT, behind); });
  const start = async () => { fireEvent.change(screen.getByLabelText('Station Name'), { target: { value: 'Front Desk iPad' } }); await click('Start'); await step('pin'); };
  const pin = async () => { for (const d of '1234') await click(d); await step('scan'); };
  const scan = async () => {
    await act(async () => { document.dispatchEvent(new CustomEvent(HARDWARE_SCAN_EVENT, { detail: { kind: 'member_card', code: 'M1010' }, cancelable: true, bubbles: true })); });
    await step('printer');
    return behind;
  };

  it('walks every step on a working station and saves it', async () => {
    await start(); await pin();
    expect(await scan(), 'the cashier behind does not open the scanned player').not.toHaveBeenCalled();
    await click('Print Test Slip');
    // An iPad prints from the page itself, a station with a printer from the ticket.
    expect(boundary.job.html).toContain('Front Desk iPad');
    expect(boundary.job.thermalReceipts).toHaveLength(1);
    await click('It Printed'); await step('drawer');
    await click('Open The Drawer'); await click('Verify PIN');
    await screen.findByText('Open Signal Sent.');
    expect(boundary.kicks).toHaveLength(1);
    await click('It Opened'); await step('display');
    await click('Show A Number');
    const code = display.mock.calls[0][0].title.match(/\d{3}$/)[0];
    await screen.findByText(`Does The Customer Screen Say Station Check ${code}?`);
    await click('Yes, Same Number');
    await screen.findByText('Saved. This Station Is Ready.');
    expect(display).toHaveBeenLastCalledWith({ clear: true });
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ venue_id: 7, station: 'Front Desk iPad' });
    expect(saved[0].results.map((r) => r.status)).toEqual(Array(6).fill('pass'));
    expect(JSON.stringify(saved[0])).not.toContain('M1010');
    expect(localStorage.getItem('commander_station_name')).toBe('Front Desk iPad');
  });

  it('says what the printer said, records what is broken or unused, and can save again', async () => {
    boundary.printed = { printed: false, error: 'No Printer Found' }; saveStatus = 500;
    await start(); await pin(); await scan();
    await click('Print Test Slip');
    expect((await screen.findByRole('alert')).textContent).toBe('No Printer Found');
    await click('Nothing Came Out'); await step('drawer');
    await click('We Do Not Use This Here'); await step('display');
    await click('We Do Not Use This Here');
    await screen.findByRole('button', { name: 'Save Again' });
    saveStatus = 201;
    await click('Save Again');
    await screen.findByText('Saved. Fix The Marked Steps, Then Check Again.');
    expect(saved[1]).toEqual(saved[0]);
    expect(saved[1].results.map((r) => r.status)).toEqual(['pass', 'pass', 'fail', 'not_used', 'not_used', 'pass']);
  });

  it('a printer that never answers can still be reported', async () => {
    boundary.printed = new Promise(() => {});
    await start(); await pin(); await scan();
    await click('Print Test Slip'); await click('Nothing Came Out'); await step('drawer');
  });

  it('a wrong PIN is tried again, and a pad that keeps losing digits can be reported', async () => {
    await start();
    for (const d of '1244') await click(d);
    await screen.findByText('That Was Not 1 2 3 4. Try Again (1)');
    for (const d of '1244') await click(d);
    await click('It Keeps Losing Digits');
    await step('scan');
    expect(screen.getByLabelText('Results').textContent).toContain('To Fix, 2 Misses');
  });
});

it('scans are sent through the document, so a window on top hears them before the page behind it', () => {
  for (const file of ['src/components/commander/shared/CommanderPowerHost.jsx', 'src/lib/commander/hardwareWedge.js']) {
    const source = readFileSync(file, 'utf8');
    expect(source).toMatch(/document\.dispatchEvent\((ev|new CustomEvent\(HARDWARE_SCAN_EVENT[^)]*bubbles: true)/);
    expect(source).not.toMatch(/window\.dispatchEvent\((ev\)|new CustomEvent\(HARDWARE_SCAN_EVENT)/);
  }
});
