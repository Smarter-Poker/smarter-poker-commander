/**
 * Cashier Connected Surfaces Unit & Source-Contract Suite
 *
 * Verifies:
 *  1. Connected Cage Closeout Realtime Sync ('cashier' entity wiring & broadcasts)
 *     in close-day.js, shift-handoff.js, and reports/daily-summary.js.
 *  2. Customer Counter Display (/commander/displays/cashier-customer) bilingual
 *     EN/ES toggle ('commander_cashier_display_lang', default 'en') and all-6-tool
 *     3D Cobalt artwork mapping via resolveSnapshotIllustration.
 *  3. 3D Cobalt & Satin visual parity, decomposition (< 950 lines), zero raw flat
 *     buttons, zero em/en dashes, and zero emojis across verify-receipt.js,
 *     shift-handoff.js + src/components/commander/shift-handoff/*, and close-day.js.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { asArray } from '../../src/lib/commander/apiShape.js';
import ShiftHandoffCageSummary from '../../src/components/commander/shift-handoff/ShiftHandoffCageSummary.jsx';
import ShiftHandoffCreateSection, {
  ShiftHandoffLiveRoomPreview,
} from '../../src/components/commander/shift-handoff/ShiftHandoffCreateSection.jsx';
import ShiftHandoffHistoryList from '../../src/components/commander/shift-handoff/ShiftHandoffHistoryList.jsx';
import {
  buildShiftHandoffPrintHtml,
  describePausedTournamentStatus,
  formatMoney,
  formatSignedMinutes,
  formatSignedMoney,
  outstandingItems,
} from '../../src/components/commander/shift-handoff/shiftHandoffUtils.js';

globalThis.React = React;
const h = React.createElement;

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function loadResolveSnapshotIllustration() {
  const src = read('pages/commander/displays/cashier-customer.js');
  const start = src.indexOf('export function resolveSnapshotIllustration(');
  expect(start, 'resolveSnapshotIllustration must be exported in cashier-customer.js').toBeGreaterThan(-1);
  const end = src.indexOf('\nfunction normalizeSnapshot(', start);
  expect(end).toBeGreaterThan(start);
  const fnBody = src.slice(start, end).replace(/^export\s+/, '');
  return new Function('asArray', `${fnBody}\nreturn resolveSnapshotIllustration;`)(asArray);
}

const CONNECTED_FILES = [
  'pages/commander/displays/cashier-customer.js',
  'pages/commander/verify-receipt.js',
  'pages/commander/shift-handoff.js',
  'pages/commander/close-day.js',
  'pages/commander/reports/daily-summary.js',
  'src/components/commander/shift-handoff/shiftHandoffUtils.js',
  'src/components/commander/shift-handoff/ShiftHandoffCageSummary.jsx',
  'src/components/commander/shift-handoff/ShiftHandoffCreateSection.jsx',
  'src/components/commander/shift-handoff/ShiftHandoffHistoryList.jsx',
];

describe('1. Connected Cage Closeout Realtime Sync', () => {
  it('close-day.js subscribes to cashier, tournaments, and floor_calls and broadcasts cashier on close/reopen', () => {
    const src = read('pages/commander/close-day.js');
    const syncMatch = src.match(/useCommanderSync\([\s\S]*?entities:\s*\[([^\]]+)\]/);
    expect(syncMatch, 'close-day.js must call useCommanderSync with entities').toBeTruthy();
    for (const entity of ['tables', 'games', 'waitlist', 'settings', 'cashier', 'tournaments', 'floor_calls']) {
      expect(syncMatch[1]).toContain(`'${entity}'`);
    }
    const cashierBroadcasts = src.match(/broadcastChange\(['"]cashier['"]\)/g) || [];
    expect(cashierBroadcasts.length).toBeGreaterThanOrEqual(2);
  });

  it('shift-handoff.js subscribes to staff, cashier, tables, tournaments, floor_calls, and settings', () => {
    const src = read('pages/commander/shift-handoff.js');
    const syncMatch = src.match(/useCommanderSync\([\s\S]*?entities:\s*\[([^\]]+)\]/);
    expect(syncMatch, 'shift-handoff.js must call useCommanderSync with entities').toBeTruthy();
    for (const entity of ['staff', 'cashier', 'tables', 'tournaments', 'floor_calls', 'settings']) {
      expect(syncMatch[1]).toContain(`'${entity}'`);
    }
  });

  it('reports/daily-summary.js subscribes to cashier for live Z-Report silent refresh', () => {
    const src = read('pages/commander/reports/daily-summary.js');
    const syncMatch = src.match(/useCommanderSync\([\s\S]*?entities:\s*\[([^\]]+)\]/);
    expect(syncMatch, 'daily-summary.js must call useCommanderSync with entities').toBeTruthy();
    expect(syncMatch[1]).toContain("'cashier'");
    expect(src).toContain('{ silent: true }');
  });
});

describe('2. Customer Counter Display Bilingual EN/ES Toggle & All-6-Tool Art Mapping', () => {
  it('exports channel and language storage constants and defaults to English with Title Case Spanish copy', () => {
    const src = read('pages/commander/displays/cashier-customer.js');
    expect(src).toContain("export const CASHIER_DISPLAY_CHANNEL = 'commander_cashier_customer_display'");
    expect(src).toContain("export const CASHIER_DISPLAY_LANG_KEY = 'commander_cashier_display_lang'");
    expect(src).toContain("useState('en')");
    expect(src).toContain('data-testid="cashier-display-lang-toggle"');
    expect(src).toContain('aria-label="Switch Display Language"');
    expect(src).toContain('aria-label="Toggle Fullscreen"');

    // Default English contracts preserved
    expect(src).toContain('Welcome To The Poker Cage');
    expect(src).toContain('Please Verify Your Receipt Before Leaving The Cage');
    expect(src).toContain('Local Mirror');
    expect(src).toContain('Cross-Device Live');

    // Title Case Spanish translations wired
    expect(src).toContain('Espejo Local');
    expect(src).toContain('En Vivo Multi-Pantalla');
    expect(src).toContain('Bienvenido A La Caja De Poker');
    expect(src).toContain('Verifique Su Recibo Antes De Retirarse De La Caja');
    expect(src).toContain('Escanee Para Recibo Digital Verificado');
    expect(src).toContain('Escanee Para Guardar Tarjeta Digital');
  });

  it('maps all 6 Cashier tools plus chip_fill/table_credit to existing cashier-station 3D Cobalt artwork', () => {
    const resolveSnapshotIllustration = loadResolveSnapshotIllustration();
    const cases = [
      [{ type: 'buy_in' }, 'tool-cash-buyin.webp'],
      [{ type: 'cash_out' }, 'tool-cash-out-chips.webp'],
      [{ type: 'add_time' }, 'tool-add-time.webp'],
      [{ type: 'time' }, 'tool-add-time.webp'],
      [{ type: 'membership' }, 'tool-update-membership.webp'],
      [{ type: 'tournament_reg' }, 'tool-tournament-registration.webp'],
      [{ type: 'register' }, 'tool-tournament-registration.webp'],
      [{ type: 'tournament_payout' }, 'tool-tournament-cash-out.webp'],
      [{ type: 'payout' }, 'tool-tournament-cash-out.webp'],
      [{ type: 'chip_fill' }, 'daily-cage-drawer.webp'],
      [{ type: 'table_credit' }, 'daily-cage-drawer.webp'],
      [{ title: 'Walk-Up Inquiry' }, 'scan-player-card.webp'],
    ];

    for (const [snapshot, expectedArt] of cases) {
      expect(resolveSnapshotIllustration(snapshot), JSON.stringify(snapshot)).toBe(expectedArt);
      const artDiskPath = path.join(ROOT, 'public/images/commander/cashier-station', expectedArt);
      expect(fs.existsSync(artDiskPath), `Missing artwork on disk: ${expectedArt}`).toBe(true);
    }
  });
});

describe('3. 3D Cobalt & Satin Parity + Decomposition Across verify-receipt, shift-handoff, and close-day', () => {
  it('verify-receipt.js uses SatinPanel, SatinButton, SatinInput, Cobalt cage art with mixBlendMode screen, and noindex SEOHead', () => {
    const src = read('pages/commander/verify-receipt.js');
    expect(src).toContain('SatinPanel');
    expect(src).toContain('SatinButton');
    expect(src).toContain('SatinInput');
    expect(src).toContain('daily-cage-drawer.webp');
    expect(src).toContain('hero-cage-desk-640.webp');
    expect(src).toContain("mixBlendMode: 'screen'");
    expect(src).toContain('noindex={true}');
    expect(src).not.toContain('maximum-scale=1');
    expect(src).toContain('seatSlipReferenceFromHash');
    expect(src).toContain('data-testid="verify-receipt-form"');
    expect(src).toContain('data-testid="verify-receipt-error"');
    expect(src).toContain('data-testid="verify-receipt-result"');
    expect(src).toContain('data-testid="verify-card-time-result"');
    expect(src).toContain('data-testid="verify-receipt-supervisor-actions"');
  });

  it('shift-handoff.js is decomposed below 950 lines and renders 3D Cobalt Cage Snapshot linking to /commander/cashier', () => {
    const src = read('pages/commander/shift-handoff.js');
    const lineCount = src.split('\n').length;
    expect(lineCount).toBeLessThan(950);
    expect(src).toContain("router.push('/commander/cashier')");
    expect(src).toContain('ShiftHandoffCageSummary');
    expect(src).toContain('ShiftHandoffCreateSection');
    expect(src).toContain('ShiftHandoffHistoryList');

    const cageHtml = renderToStaticMarkup(
      h(ShiftHandoffCageSummary, {
        livePreview: { tables_count: 4 },
        liveCage: {
          opening_bank_recorded: true,
          opening_bank: 5000,
          net_drop: 1850,
          total_buy_ins: 3200,
          total_cash_outs: 1350,
          cash_in: 3200,
          cash_out_cash: 1350,
          promo_payout_cash: 0,
          outstanding_card_minutes: 240,
          drawers: [{ staff_name: 'Morgan', status: 'open', opening_cash: 5000 }],
        },
        expectedDrawer: 6850,
        devicePending: 0,
        showCountInputs: true,
        onOpenCashier: () => {},
        onPrintThermalZTape: () => {},
      }),
    );
    expect(cageHtml).toContain('daily-cage-drawer.webp');
    expect(cageHtml).toContain('Open Cashier Station');
    expect(cageHtml).toContain('data-testid="shift-handoff-cage-station-card"');
    expect(cageHtml).toContain('cmd-satin-panel');
    expect(cageHtml).toContain('cmd-satin-btn');

    const previewHtml = renderToStaticMarkup(
      h(ShiftHandoffLiveRoomPreview, {
        livePreview: { tables_count: 3, total_players: 24, waitlist_count: 5, incidents_count: 0 },
        onCopyLiveIssues: () => {},
        onOpenTournaments: () => {},
      }),
    );
    expect(previewHtml).toContain('Live Snapshot Preview');

    const createHtml = renderToStaticMarkup(
      h(ShiftHandoffCreateSection, {
        staffRoster: [{ id: 's1', display_name: 'Taylor Floor', role: 'floor' }],
        selectedIncomingId: '',
        setSelectedIncomingId: () => {},
        customIncomingName: '',
        setCustomIncomingName: () => {},
        notes: '',
        setNotes: () => {},
        issues: '',
        setIssues: () => {},
        vipAlerts: '',
        setVipAlerts: () => {},
        pendingActions: '',
        setPendingActions: () => {},
        submitting: false,
        onSubmit: () => {},
      }),
    );
    expect(createHtml).toContain('Submit Handoff');
    expect(createHtml).toContain('cmd-satin-textarea');

    const historyHtml = renderToStaticMarkup(
      h(ShiftHandoffHistoryList, {
        loading: false,
        loadError: '',
        filteredHandoffs: [
          {
            id: 'ho-1',
            outgoing_staff_name: 'Alex',
            incoming_staff_name: 'Taylor',
            status: 'pending',
            open_tables_count: 4,
            active_players_count: 31,
            waitlist_count: 6,
            open_incidents_count: 0,
            notes: 'Quiet swing shift.',
          },
        ],
        historySearch: '',
        setHistorySearch: () => {},
        historyFilter: 'all',
        setHistoryFilter: () => {},
        expandedId: 'ho-1',
        setExpandedId: () => {},
        acknowledgingId: null,
        onPrintThermalZTape: () => {},
        onPrintHandoff: () => {},
        onOpenAckModal: () => {},
      }),
    );
    expect(historyHtml).toContain('Acknowledge Handoff (PIN Sign-Off)');
    expect(historyHtml).toContain('Print Handoff');

    expect(formatMoney(1250.5)).toBe('$1,250.50');
    expect(formatSignedMoney(-45)).toBe('-$45.00');
    expect(formatSignedMinutes(30)).toBe('+30m');
    expect(describePausedTournamentStatus({ hand_for_hand: true })).toBe('Hand-For-Hand');
    expect(outstandingItems([{ severity: 'high', description: 'Chip dispute' }], [])).toEqual(['[HIGH Incident] Chip dispute']);
    const printHtml = buildShiftHandoffPrintHtml({
      outgoing_staff_name: 'Alex',
      incoming_staff_name: 'Taylor',
      status: 'acknowledged',
      open_tables_count: 4,
      active_players_count: 30,
      waitlist_count: 2,
      open_incidents_count: 0,
      cage_snapshot: { total_buy_ins: 4000, total_cash_outs: 1500, net_drop: 2500, expected_cash_drawer: 7500, opening_bank_recorded: true, opening_bank: 5000 },
    });
    expect(printHtml).toContain('Shift Handoff Report');
    expect(printHtml).toContain('$2,500.00');
  });

  it('close-day.js stays under 850 lines and renders 3D Cobalt Cage Reconciliation banner with Open Cashier Station shortcut', () => {
    const src = read('pages/commander/close-day.js');
    expect(src.split('\n').length).toBeLessThan(850);
    expect(src).toContain('daily-cage-drawer.webp');
    expect(src).toContain("mixBlendMode: 'screen'");
    expect(src).toContain('data-testid="close-day-cage-reconciliation-banner"');
    expect(src).toContain('Open Cashier Station');
    expect(src).toContain("router.push('/commander/cashier')");
    expect(src).toContain('SatinPanel');
    expect(src).toContain('SatinButton');
  });

  it('enforces zero raw <button>, zero em/en dashes, and zero emojis across all connected cashier files', () => {
    for (const rel of CONNECTED_FILES) {
      const raw = read(rel);
      const codeOnly = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      expect(codeOnly, `${rel} must not contain raw <button>`).not.toMatch(/<button\b/);
      expect(raw, `${rel} must not contain em-dash or en-dash`).not.toMatch(/[\u2013\u2014]/);
      expect(raw, `${rel} must not contain emojis`).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});
