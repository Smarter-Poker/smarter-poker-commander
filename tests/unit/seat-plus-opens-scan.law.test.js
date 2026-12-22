// @vitest-environment jsdom
/**
 * The + on an open seat (owner report 2026-12-22: "it currently silently
 * fails"). Renders the real pages and windows, and pins each cause:
 *  A. table list: the + had no handler, so the tap only opened the table.
 *  B. no camera: an empty black box, with the reason in a toast behind it.
 *  C. the scan window closed before the request, so a refusal was lost.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import TabletSeatScanModal from '../../src/components/commander/tablets/TabletSeatScanModal';
import { HARDWARE_SCAN_EVENT, classifyHardwareScan } from '../../src/lib/commander/hardwareWedge';
import {
  autoSubmitSeatCode, hardwareSeatScan, seatScanCode, TOURNAMENT_SCAN_HINT,
} from '../../src/lib/commander/seatScanInput';

const TICKET = 'TKT-V1.eyJlIjoiQWJDIn0.CMD-ab_9Z';
const state = vi.hoisted(() => ({ scan: null, scanCalls: [], router: null }));
state.router = { isReady: true, query: { venue: '42' }, pathname: '/commander/table-tablets', asPath: '/commander/table-tablets', push: async () => true, replace: async () => true, events: { on: vi.fn(), off: vi.fn() } };

vi.mock('next/router', () => ({ useRouter: () => state.router }));
vi.mock('next/head', () => ({ default: () => null }));
vi.mock('next/dynamic', async () => {
  const { default: Modals } = await import('../../src/components/commander/tablets/TableTabletModals');
  const Chrome = ({ fullscreenTable, renderTableVisual }) => React.createElement(
    'section', { 'aria-label': 'Open Table' }, fullscreenTable ? renderTableVisual(fullscreenTable, true) : null,
  );
  return { default: (loader) => {
    const src = loader.toString();
    if (src.includes('TableTabletModals')) return Modals;
    if (src.includes('FullscreenTableChrome')) return Chrome;
    return () => null;
  } };
});
vi.mock('../../src/components/commander/shared/CommanderLayout', () => ({ default: ({ children }) => children }));
vi.mock('../../src/components/commander/shared/PageBar', () => ({ default: () => null }));
vi.mock('../../src/components/seo/SEOHead', () => ({ default: () => null }));
vi.mock('../../src/lib/supabase', () => ({ supabase: null }));
vi.mock('../../src/lib/commander/useCommanderSync', () => ({ useCommanderSync: vi.fn(), broadcastChange: vi.fn() }));
vi.mock('../../src/lib/commander/clientAuth', async (load) => ({
  ...(await load()), getStaffSession: () => JSON.stringify({ id: 'staff-1', venue_id: '42', role: 'owner' }), getVenueId: () => '42', getToken: () => 'token',
}));
vi.mock('../../src/lib/commander/commanderFetch', () => {
  const answer = async (url, init) => {
    const path = String(url);
    if (path.includes('/player-scan-in')) {
      state.scanCalls.push(JSON.parse(init.body));
      return state.scan();
    }
    if (path.includes('/api/commander/tables?')) return { success: true, data: [
      { id: 't5', venue_id: '42', table_number: 5, max_seats: 9, status: 'in_use', mode: 'tournament', tournament_id: 'ev-1', seats: [] },
      { id: 't7', venue_id: '42', table_number: 7, max_seats: 9, status: 'in_use', mode: 'cash', seats: [] },
    ] };
    if (path.includes('/sessions-batch')) return { success: true, data: { 7: [] } };
    if (path.includes('/floor-view')) return { success: true, data: { tournament: { id: 'ev-1', name: 'Noon Turbo' }, stats: {}, tables: [{ table_number: 5, players: [] }] } };
    return { success: true, data: {} };
  };
  const commanderFetch = vi.fn(async (url, init) => {
    const out = await answer(url, init);
    return out instanceof Response ? out : new Response(JSON.stringify(out));
  });
  const commanderFetchJSON = vi.fn(answer);
  return { commanderFetch, commanderFetchJSON, default: commanderFetch };
});

const PAGE = 'pages/commander/table-tablets.js';
const source = readFileSync(PAGE, 'utf8');
async function loadPage() {
  const specifiers = ts.createSourceFile(PAGE, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
    .statements.filter(ts.isImportDeclaration).map((node) => node.moduleSpecifier.text);
  const loaded = { 'react/jsx-runtime': await import('react/jsx-runtime') };
  for (const name of new Set(specifiers)) {
    if (name.endsWith('.css')) loaded[name] = { default: new Proxy({}, { get: (_t, key) => String(key) }) };
    else loaded[name] = await import(/* @vite-ignore */ name.replace(/^\.\.\/\.\.\//, `${process.cwd()}/`));
  }
  const out = ts.transpileModule(source, {
    fileName: 'table-tablets.jsx',
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  const mod = { exports: {} };
  new Function('require', 'exports', 'module', out.outputText)((name) => {
    if (!loaded[name]) return { __esModule: true, default: () => null };
    return { __esModule: true, ...loaded[name] };
  }, mod.exports, mod);
  return mod.exports.default;
}
const Page = await loadPage();

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
const noCamera = () => Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' });
const setCamera = (getUserMedia) => Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });

beforeEach(() => {
  state.scanCalls = [];
  state.scan = () => reply({ success: true, data: { player_name: 'Ava Stone', seat_number: 6, mode: 'tournament' } });
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.localStorage.setItem('commander_staff', JSON.stringify({ id: 'staff-1', venue_id: '42', role: 'owner' }));
  setCamera(vi.fn(async () => { throw noCamera(); }));
  vi.stubGlobal('fetch', vi.fn(async () => reply({ success: true, data: {} })));
  window.PointerEvent = window.MouseEvent;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const listPlus = (table, seat) => screen.findByRole('button', { name: `Table ${table} Seat ${seat} Open - Scan A Player In` }, { timeout: 5000 });
async function openFromList(table = 5, seat = 6) {
  render(React.createElement(Page));
  fireEvent.click((await listPlus(table, seat)).querySelector('.tt-open-plus'));
  return screen.findByTestId('seat-scan-window');
}
// B and C go through the open table, so each fails on its own cause, not on A.
async function openFromTable() {
  render(React.createElement(Page));
  fireEvent.click((await screen.findAllByText('Open Seat', {}, { timeout: 5000 }))[0].closest('.tt-landscape'));
  fireEvent.click(await screen.findByRole('button', { name: 'Seat 6 Open Seat' }));
  const field = await screen.findByPlaceholderText('Member Number Or QR Code...');
  return field.closest('[data-testid="seat-scan-window"]') || document.body;
}
const codeField = (scope) => within(scope).getByRole('textbox');

describe('A. the + in the table list', () => {
  it('opens the scan for that exact table and seat, with the table behind it', async () => {
    const win = await openFromList(5, 6);
    expect(win.getAttribute('aria-label')).toBe('Scan A Player Into Table 5 Seat 6');
    expect(win.textContent).toContain(TOURNAMENT_SCAN_HINT);
    expect(screen.getByRole('region', { name: 'Open Table' })).toBeTruthy();
  });

  it.each(['Enter', ' '])('opens with the %j key too', async (key) => {
    render(React.createElement(Page));
    fireEvent.keyDown(await listPlus(7, 2), { key });
    expect((await screen.findByTestId('seat-scan-window')).getAttribute('aria-label')).toBe('Scan A Player Into Table 7 Seat 2');
  });

  it('leaves the rest of the card opening only the table', async () => {
    render(React.createElement(Page));
    const seat = await listPlus(5, 6);
    fireEvent.click(seat.closest('.tt-landscape'));
    expect(await screen.findByRole('region', { name: 'Open Table' })).toBeTruthy();
    expect(screen.queryByTestId('seat-scan-window')).toBeNull();
    // And the + on the open table goes to the scan.
    fireEvent.click(screen.getByRole('button', { name: 'Seat 6 Open Seat' }));
    expect(await screen.findByTestId('seat-scan-window')).toBeTruthy();
  });
});

describe('B. a computer with no camera', () => {
  it('says so inside the window, retries for real, and has the code field ready', async () => {
    const win = await openFromTable();
    const panel = await within(win).findByTestId('seat-scan-no-camera');
    expect(panel.textContent).toContain('No Camera Found');
    expect(win.querySelector('video')).toBeNull();
    expect(document.activeElement).toBe(codeField(win));

    const before = navigator.mediaDevices.getUserMedia.mock.calls.length;
    fireEvent.click(within(win).getByRole('button', { name: 'Try Camera Again' }));
    await waitFor(() => expect(within(win).getByTestId('seat-scan-no-camera').textContent).toContain('Checked Again.'));
    expect(navigator.mediaDevices.getUserMedia.mock.calls.length).toBeGreaterThan(before);
  });
});

describe('C. a scan is answered inside the window', () => {
  it('stays open and busy, sends one request for two scans, and closes on success', async () => {
    let finish;
    state.scan = () => new Promise((resolve) => { finish = resolve; });
    const win = await openFromTable();
    const field = codeField(win);
    fireEvent.change(field, { target: { value: TICKET } });
    fireEvent.keyDown(field, { key: 'Enter' });
    fireEvent.keyDown(field, { key: 'Enter' });
    window.dispatchEvent(new CustomEvent(HARDWARE_SCAN_EVENT, { detail: classifyHardwareScan('CMD-42-abc12345'), cancelable: true }));
    expect(await within(win).findByTestId('seat-scan-busy')).toBeTruthy();
    expect(state.scanCalls).toEqual([{ qr_code: TICKET, table_number: 5, seat_number: 6, venue_id: '42' }]);
    finish(reply({ success: true, data: { player_name: 'Ava Stone', seat_number: 6, mode: 'tournament' } }));
    await waitFor(() => expect(screen.queryByTestId('seat-scan-window')).toBeNull());
  });

  it.each([
    ['a plain reason', { success: false, error: 'No Time On Card' }, 'No Time On Card'],
    ['a coded reason', { success: false, error: { code: 'SEAT_OCCUPIED', message: 'Seat 6 At Table 5 Is Occupied By Lee' } }, 'Seat 6 At Table 5 Is Occupied By Lee'],
  ])('shows %s and is ready for the next scan', async (_label, body, text) => {
    state.scan = () => reply(body, 409);
    const win = await openFromTable();
    window.dispatchEvent(new CustomEvent(HARDWARE_SCAN_EVENT, { detail: classifyHardwareScan('CMD-42-abc12345'), cancelable: true }));
    expect((await within(win).findByTestId('seat-scan-error')).textContent).toBe(text);
    expect(document.activeElement).toBe(codeField(win));
    state.scan = () => reply({ success: true, data: { player_name: 'Ava Stone', seat_number: 6 } });
    fireEvent.change(codeField(win), { target: { value: '00042' } });
    fireEvent.click(within(win).getByRole('button', { name: 'Seat & Verify' }));
    await waitFor(() => expect(screen.queryByTestId('seat-scan-window')).toBeNull());
    expect(state.scanCalls).toHaveLength(2);
  });
});

describe('the locked table tablet window', () => {
  const open = (fetchFn, props = {}) => render(React.createElement(TabletSeatScanModal, {
    open: true, tableNumber: 5, venueId: '42', initialSeat: 6, openSeats: [6], mode: 'tournament', fetchFn, onClose: vi.fn(), ...props,
  }));

  it('names both things to scan, offers the camera again, and focuses the code field', async () => {
    open(vi.fn());
    expect(screen.getByTestId('seat-scan-hint').textContent).toBe(TOURNAMENT_SCAN_HINT);
    fireEvent.click(await screen.findByRole('button', { name: 'Try Camera Again' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Checked Again.'));
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
  });

  it('sends a receipt code unchanged and keeps a refusal on screen', async () => {
    const fetchFn = vi.fn(async () => reply({ success: false, error: { code: 'X', message: 'This Receipt Was Already Used' } }, 409));
    open(fetchFn);
    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: TICKET } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(await screen.findByText('This Receipt Was Already Used')).toBeTruthy();
    expect(JSON.parse(fetchFn.mock.calls[0][1].body)).toMatchObject({ qr_code: TICKET, table_number: 5, seat_number: 6 });
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
  });
});

describe('codes', () => {
  it('never rewrites a receipt code, and never drops a scan without a word', () => {
    expect(seatScanCode(` ${TICKET} `)).toBe(TICKET);
    expect(autoSubmitSeatCode(TICKET)).toBe(TICKET);
    expect(autoSubmitSeatCode('Ava')).toBe('');
    expect(hardwareSeatScan(classifyHardwareScan(TICKET))).toEqual({ code: TICKET });
    expect(hardwareSeatScan({ kind: 'aamva_id', raw: '@ANSI' }).refusal).toMatch(/ID Barcode/);
    expect(hardwareSeatScan({ kind: 'scanner_command', raw: '#FNB#' })).toBeNull();
  });
});

describe('source law: the dealer and locked tablets', () => {
  const dealer = readFileSync('pages/commander/dealer/[tableNumber].js', 'utf8');
  const tablet = readFileSync('pages/commander/tablet/[tableNumber].js', 'utf8');

  it('the dealer tablet + leads with the scan and keeps alternates and moves one tap away', () => {
    expect(dealer).toContain('onClick={() => openScanner(pos.seat, { tournamentScan: Boolean(tournamentMode) })}');
    expect(dealer).not.toContain('tournamentMode ? setEmptySeatAction(pos.seat)');
    expect(dealer).toContain('Seat An Alternate Or Move A Player Here');
    expect(dealer).toContain('closeScanner(); setEmptySeatAction(seat);');
    expect(dealer).toContain('Seat Alternate Here');
    expect(dealer).toContain('Move A Player Here');
  });

  it('a + the tablet cannot act on says why', () => {
    expect(tablet).toContain('Preview Mode. Open This Table On Its Own Tablet To Seat A Player.');
    expect(tablet).toMatch(/Is Held For \$\{incomingHold\.player_name/);
    expect(tablet).not.toContain('} else if (!preview && !incomingHold) {');
  });

  it('a receipt scanned at a cash table asks the server where to go, not the member lookup', () => {
    const submit = dealer.slice(dealer.indexOf('const submitScannedPayload = '), dealer.indexOf('const submitScannedPayloadRef'));
    expect(submit).toMatch(/isTournamentReceiptCode\(normalized\)\) \{[\s\S]*tournamentPlayerScanIn\(normalized, cur\.targetSeat\);[\s\S]*lookupMember\(normalized\);/);
  });

  it('no screen tells staff to sync the dealer roster by hand', () => {
    expect(readFileSync('src/components/commander/tablets/TabletSeatScanModal.jsx', 'utf8')).not.toContain('Open Dealers To Sync');
  });
});
