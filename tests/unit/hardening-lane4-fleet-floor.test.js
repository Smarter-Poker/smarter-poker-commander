/**
 * Hardening Lane 4 Regression Test Suite (2026-12-13)
 *
 * Covers every permanent hard-coded root-cause fix owned by Lane 4:
 *   1. Brother QL-820NWB label printer routing, no Star fallback, CR80 != label, async printSeatChangeCards
 *   2. Pit Boss Wallboard buildWallboardModel consuming both raw DB calls and floorAttentionRows output
 *   3. Table Tablets fleet console: ?table= runner queue, Dim Idle table_numbers, QrPairingWizardModal ?pair=,
 *      ReassignTabletModal destination filter & post-reassign QR, <=15% battery, static print CSS & wasOpenRef,
 *      ?table= deep-link, manual Enter double-submit guard
 *   4. Cage & TD consoles: CashierSeatAndTournamentModal toggle/venueName/thermalReceipts/no .slice(0,4),
 *      TD tables !queued single print + await + Confirm contrast + ?table=, TD register coordinated print + contrast,
 *      TD players alternate/waitlist filter + formatSeatAssignmentSlip + venueName + warning toast contrast
 *   5. Settings Tablet Ops: dirty-state preservation + hash tab mapping + local-save banner suppression
 *   6. Core Floor Consoles & Light/Dark Contrast: SeatWaitlistBridgeModal one-shot pitSheet/audit refs,
 *      TablesDeepLink ?table=, SeatActionDrawer data-focus="seat-hold", floor.js & tables.js data-dark-surface &
 *      contrast, commander-light-mode.css exclusions & rgba(19,42,66, floor-calls.js contrast & ?table=,
 *      open-game.js tautology / save_preset / seats:[], must-move.js prefill & contrast, close-day.js keydown guard
 *   7. staff-es.json: zero duplicate top-level keys + complete SettingsTabletOpsPanel Spanish coverage
 *   8. Sandbox probe workflow, pokerVenuesSchema is_sandbox, and E2E spec hardening invariants
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import * as espree from 'espree';

import {
  autoPrintReceipt,
  printSeatChangeCards,
} from '../../src/lib/commander/receiptTemplates.js';
import {
  LOCAL_PRINT_BRIDGE_URL,
  printHtmlSilentlyViaDesktop,
  resetLocalPrintBridgeState,
  setSavedSystemPrinter,
  disconnectThermalPrinter,
} from '../../src/lib/commander/escposPrinter.js';
import { autoPrintMemberCard } from '../../src/lib/commander/memberCardPrint.js';
import { floorAttentionRows, floorFeeds } from '../../src/lib/commander/floorAttention.js';
import { asArray } from '../../src/lib/commander/apiShape.js';
import {
  extractDeviceTelemetry,
  ReassignTabletModal,
} from '../../src/components/commander/tablets/TabletFleetPanels.jsx';
import {
  runFloorSandbox,
  restoreBaseline,
} from '../../src/lib/probe/floorSandboxWorkflow.mjs';
import { createSandboxRoom } from './helpers/floorSandboxRoom.js';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function loadBuildWallboardModel() {
  const src = read('pages/commander/displays/floor-wallboard.js');
  const ast = espree.parse(src, {
    ecmaVersion: 'latest',
    sourceType: 'module',
    ecmaFeatures: { jsx: true },
  });
  const keepNames = new Set([
    'DOWN_DURATION_MIN',
    'WARN_DOWN_MIN',
    'titleWords',
    'normalizeStakesKey',
    'buildWallboardModel',
  ]);
  const chunks = [];
  for (const node of ast.body) {
    if (node.type === 'ExportNamedDeclaration' && node.declaration) {
      const decl = node.declaration;
      const name = decl.type === 'FunctionDeclaration' ? decl.id?.name : decl.declarations?.[0]?.id?.name;
      if (keepNames.has(name)) chunks.push(src.slice(decl.start, decl.end));
    } else if (node.type === 'FunctionDeclaration' && keepNames.has(node.id?.name)) {
      chunks.push(src.slice(node.start, node.end));
    } else if (node.type === 'VariableDeclaration') {
      const name = node.declarations?.[0]?.id?.name;
      if (keepNames.has(name)) chunks.push(src.slice(node.start, node.end));
    }
  }
  const sandbox = { module: { exports: {} }, asArray };
  vm.runInNewContext(`${chunks.join('\n')}\nmodule.exports = { buildWallboardModel };`, sandbox);
  return sandbox.module.exports.buildWallboardModel;
}

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
}

describe('1. Brother QL-820NWB Label Printer Routing & Async printSeatChangeCards', () => {
  let prevWindow;
  let prevNavigator;
  let prevFetch;

  beforeEach(() => {
    prevWindow = globalThis.window;
    prevNavigator = globalThis.navigator;
    prevFetch = globalThis.fetch;
    resetLocalPrintBridgeState();
  });

  afterEach(async () => {
    await disconnectThermalPrinter({ forgetLan: true }).catch(() => {});
    resetLocalPrintBridgeState();
    globalThis.window = prevWindow;
    if (prevNavigator === undefined) delete globalThis.navigator;
    else Object.defineProperty(globalThis, 'navigator', { value: prevNavigator, configurable: true });
    globalThis.fetch = prevFetch;
  });

  it('autoPrintReceipt with preferLabelPrinter=true skips Star raw ESC/POS, probes localhost bridge, and prints on Brother QL-820NWB', async () => {
    const storage = makeMemoryStorage();
    globalThis.window = { localStorage: storage };
    Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });

    const calls = [];
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const u = String(url);
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ url: u, method: init.method || 'GET', body });
      if (u === `${LOCAL_PRINT_BRIDGE_URL}/health`) {
        return { ok: true, status: 200, json: async () => ({ ok: true, service: 'club-commander-print-bridge', version: '1.1.5' }) };
      }
      if (u === `${LOCAL_PRINT_BRIDGE_URL}/system-printers`) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            printers: [
              { name: 'Star_TSP143III', displayName: 'Star TSP100III', isStarTsp100: true, isThermalReceiptPrinter: true },
              { name: 'QL-820NWB', displayName: 'Brother QL-820NWB', isStarTsp100: false, isThermalReceiptPrinter: false },
            ],
          }),
        };
      }
      if (u === `${LOCAL_PRINT_BRIDGE_URL}/print-silent`) {
        return { ok: true, status: 200, json: async () => ({ ok: true, printed: true, deviceName: body?.deviceName || '' }) };
      }
      return { ok: false, status: 404, json: async () => ({ ok: false }) };
    });

    const res = await autoPrintReceipt({
      html: '<html><body><div>Member Sticker</div></body></html>',
      thermalReceipts: [{ venueName: 'Club', title: 'STICKER', lines: ['QR'] }],
      title: 'Member Sticker',
      preferLabelPrinter: true,
    });

    expect(res).toMatchObject({ printed: true, method: 'desktop-silent', deviceName: 'QL-820NWB' });
    // Must NEVER send raw bytes to Star TSP100III when preferLabelPrinter === true
    expect(calls.some((c) => c.url.endsWith('/print-raw') || c.url.endsWith('/discover'))).toBe(false);
    expect(calls.some((c) => c.url === `${LOCAL_PRINT_BRIDGE_URL}/health`)).toBe(true);
    const silentCall = calls.find((c) => c.url === `${LOCAL_PRINT_BRIDGE_URL}/print-silent`);
    expect(silentCall?.body?.deviceName).toBe('QL-820NWB');
  });

  it('printHtmlSilentlyViaDesktop with preferLabelPrinter=true returns no_label_printer instead of falling back to Star TSP100III', async () => {
    const printSilent = vi.fn(async () => ({ ok: true, printed: true }));
    const storage = makeMemoryStorage();
    globalThis.window = {
      localStorage: storage,
      clubCommanderLanPrinter: {
        discover: vi.fn(async () => ({ ok: true, printers: [] })),
        probe: vi.fn(async () => ({ ok: false })),
        printRaw: vi.fn(async () => ({ ok: false })),
        listSystemPrinters: vi.fn(async () => ({
          ok: true,
          printers: [
            { name: 'Star_TSP143III', displayName: 'Star TSP100III', isStarTsp100: true, isThermalReceiptPrinter: true },
          ],
        })),
        printSilent,
      },
    };
    setSavedSystemPrinter('Star_TSP143III');

    const res = await printHtmlSilentlyViaDesktop('<html><body>Sticker</body></html>', { preferLabelPrinter: true });
    expect(res.printed).toBe(false);
    expect(res.reason).toBe('no_label_printer');
    expect(printSilent).not.toHaveBeenCalled();
  });

  it('autoPrintMemberCard sets preferLabelPrinter=false for CR80 PVC cards and true only for sticker format', async () => {
    const src = read('src/lib/commander/memberCardPrint.js');
    expect(src).toContain("const isStickerFormat = format !== 'cr80';");
    expect(src).toContain('preferLabelPrinter: isStickerFormat');
    expect(src).not.toContain('preferLabelPrinter: true');

    const printSilent = vi.fn(async (_html, deviceName) => ({ ok: true, printed: true, deviceName }));
    const storage = makeMemoryStorage();
    globalThis.window = {
      localStorage: storage,
      clubCommanderLanPrinter: {
        discover: vi.fn(async () => ({ ok: true, printers: [] })),
        probe: vi.fn(async () => ({ ok: false })),
        printRaw: vi.fn(async () => ({ ok: false })),
        listSystemPrinters: vi.fn(async () => ({
          ok: true,
          printers: [
            { name: 'Star_TSP143III', displayName: 'Star TSP100III', isStarTsp100: true, isThermalReceiptPrinter: true },
            { name: 'Brother_QL_820NWB', displayName: 'Brother QL-820NWB', isStarTsp100: false, isThermalReceiptPrinter: false },
            { name: 'Evolis_Primacy_CR80', displayName: 'Evolis Primacy CR80 Card Printer', isStarTsp100: false, isThermalReceiptPrinter: false },
          ],
        })),
        printSilent,
      },
    };
    setSavedSystemPrinter('Evolis_Primacy_CR80');

    const member = { first_name: 'Jane', last_name: 'Doe', member_number: 'M-101', qr_code: 'CMD-1-101' };
    const cr80Res = await autoPrintMemberCard(member, { venueName: 'Test Club', format: 'cr80', mode: 'browser' });
    expect(cr80Res.printed).toBe(true);
    // CR80 MUST NOT route to Brother QL label printer or Star TSP100III receipt roll!
    expect(printSilent).toHaveBeenCalledWith(expect.any(String), 'Evolis_Primacy_CR80', expect.objectContaining({ pageSizeMicrons: { width: 86000, height: 54000 } }));
  });

  it('printSeatChangeCards returns a Promise<boolean> reflecting actual print outcome', async () => {
    globalThis.window = undefined;
    const emptyPromise = printSeatChangeCards([]);
    expect(typeof emptyPromise.then).toBe('function');
    expect(await emptyPromise).toBe(false);

    const noWindowPromise = printSeatChangeCards([{ player_name: 'Alice', from_table: 1, to_table: 2, to_seat: 3 }]);
    expect(typeof noWindowPromise.then).toBe('function');
    expect(await noWindowPromise).toBe(false);
  });
});

describe('2. Pit Boss Command Wallboard buildWallboardModel', () => {
  const buildWallboardModel = loadBuildWallboardModel();

  it('consumes both raw DB floor call rows and real floorAttentionRows output with wait time, urgency, claimed_by, and table badges', () => {
    const nowMs = Date.parse('2026-12-13T05:15:00Z');
    const createdTenMinAgo = new Date(nowMs - 10 * 60_000).toISOString();
    const createdFourMinAgo = new Date(nowMs - 4 * 60_000).toISOString();

    const callFeed = floorFeeds.find((f) => f.key === 'calls');
    const attentionRows = floorAttentionRows(
      callFeed,
      [
        {
          id: 'call-urgent-1',
          table_number: 4,
          priority: 'urgent',
          reason: 'chip_fill',
          status: 'pending',
          created_at: createdTenMinAgo,
          responded_by_name: null,
        },
        {
          id: 'call-claimed-2',
          table_number: 7,
          priority: 'high',
          reason: 'ruling',
          status: 'acknowledged',
          created_at: createdFourMinAgo,
          responded_by_name: 'Floor Pat',
        },
      ],
      true,
      nowMs,
    );

    const model = buildWallboardModel({
      tables: [
        { id: 't4', table_number: 4, status: 'in_use', max_seats: 9, current_players: 8, game_type: 'NLH', stakes: '2/5' },
        { id: 't7', table_number: 7, status: 'in_use', max_seats: 9, current_players: 6, game_type: 'PLO', stakes: '5/5' },
      ],
      attention: {
        feeds: { calls: { rows: attentionRows } },
      },
      nowMs,
    });

    expect(model.kpis.active_calls).toBe(2);
    expect(model.activeCalls[0]).toMatchObject({
      id: 'call-urgent-1',
      table_number: 4,
      urgency: 'Urgent',
      reason: 'Chip Fill',
      wait_minutes: 10,
      claimed_by: null,
    });
    expect(model.activeCalls[1]).toMatchObject({
      id: 'call-claimed-2',
      table_number: 7,
      urgency: 'High',
      reason: 'Ruling',
      wait_minutes: 4,
      claimed_by: 'Floor Pat',
      status: 'Acknowledged',
    });

    const t4 = model.activeTables.find((t) => t.table_number === 4);
    const t7 = model.activeTables.find((t) => t.table_number === 7);
    expect(t4.active_call_count).toBe(1);
    expect(t4.has_urgent_call).toBe(true);
    expect(t7.active_call_count).toBe(1);
    expect(t7.has_urgent_call).toBe(false);
  });
});

describe('3. Table Tablets Fleet Console, Telemetry & Modals', () => {
  it('standardizes low-battery threshold to <= 15% unplugged in extractDeviceTelemetry', () => {
    expect(extractDeviceTelemetry({ is_online: true, telemetry: { battery_pct: 15, battery_charging: false } }).lowBattery).toBe(true);
    expect(extractDeviceTelemetry({ is_online: true, telemetry: { battery_pct: 16, battery_charging: false } }).lowBattery).toBe(false);
    expect(extractDeviceTelemetry({ is_online: true, telemetry: { battery_pct: 15, battery_charging: true } }).lowBattery).toBe(false);
  });

  it('ReassignTabletModal filters out from_table from select and renders scannable QR + Copy Pairing Link when result is returned', () => {
    const pickHtml = renderToStaticMarkup(
      React.createElement(ReassignTabletModal, {
        target: { device_id: 'dev-1', from_table: 4, pairing_label: 'T04-AB12' },
        tables: [{ table_number: 2 }, { table_number: 4 }, { table_number: 5 }],
        busy: false,
        onConfirm: () => {},
        onClose: () => {},
      }),
    );
    expect(pickHtml).toContain('Table 2');
    expect(pickHtml).toContain('Table 5');
    expect(pickHtml).not.toContain('<option value="4">Table 4</option>');

    // Single-table room disables submit
    const singleHtml = renderToStaticMarkup(
      React.createElement(ReassignTabletModal, {
        target: { device_id: 'dev-1', from_table: 4, pairing_label: 'T04-AB12' },
        tables: [{ table_number: 4 }],
        busy: false,
        onConfirm: () => {},
        onClose: () => {},
      }),
    );
    expect(singleHtml).toContain('No Other Tables Available');
    expect(singleHtml).toContain('disabled=""');

    // Post-reassign QR screen stays open with scannable SVG QR + Copy Pairing Link + countdown
    const qrHtml = renderToStaticMarkup(
      React.createElement(ReassignTabletModal, {
        target: { device_id: 'dev-1', from_table: 4, pairing_label: 'T04-AB12' },
        tables: [{ table_number: 4 }, { table_number: 5 }],
        busy: false,
        result: {
          to_table: 5,
          from_table: 4,
          pairing_url: 'https://smarter.poker/commander/tablet/5?venue=42&pair=CODE123',
          pairing_code: 'CODE123',
          expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
        },
        onConfirm: () => {},
        onClose: () => {},
      }),
    );
    expect(qrHtml).toContain('Pair Reassigned Tablet To Table 5');
    expect(qrHtml).toContain('<svg');
    expect(qrHtml).toContain('Copy Pairing Link');
    expect(qrHtml).toContain('reassign-pairing-countdown');
  });

  it('enforces Dim Idle idle-only targeting, QrPairingWizardModal ?pair=, FleetPairingQrSheet static print & wasOpenRef, ?table= deep-link, and Enter guard', () => {
    const ttSrc = read('pages/commander/table-tablets.js');
    expect(ttSrc).toContain('/api/commander/dealer/tablet-data?table=');
    expect(ttSrc).not.toContain('/api/commander/dealer/tablet-data?table_number=');
    expect(ttSrc).toContain('No Idle Tables To Dim');
    expect(ttSrc).toContain('table_numbers: idleTableNumbers');
    expect(ttSrc).toContain('router.query.table');
    expect(ttSrc).toContain('seatSubmitRef={seatSubmitRef}');

    const panelsSrc = read('src/components/commander/tablets/TabletFleetPanels.jsx');
    expect(panelsSrc).toContain("action: 'fleet_pairing_sheet'");
    expect(panelsSrc).toContain('target={activeQrUrl}');
    expect(panelsSrc).toContain('minted?.pairing_url || kioskUrl');
    expect(panelsSrc).toContain('qr-wizard-countdown');

    const sheetSrc = read('src/components/commander/tablets/FleetPairingQrSheetModal.jsx');
    expect(sheetSrc).toContain('const wasOpenRef = useRef(false);');
    expect(sheetSrc).toContain('position: static !important;');
    expect(sheetSrc).not.toContain('position: fixed !important;');

    const modalsSrc = read('src/components/commander/tablets/TableTabletModals.jsx');
    expect(modalsSrc).toContain('!playerActionLoading && !seatSubmitRef?.current');
  });
});

describe('4. Cage, TD & Settings Tablet Ops Hardening', () => {
  it('CashierSeatAndTournamentModal initializes toggle from venue setting, respects Off, passes venueName + thermalReceipts, and scans all tournaments', () => {
    const src = read('src/components/commander/cashier/CashierSeatAndTournamentModal.jsx');
    expect(src).toContain('userToggledSeatCardRef');
    expect(src).toContain('const venueAutoPrint = payload?.desk_customization?.tablet_ops?.auto_print_seat_ticket === true;');
    expect(src).toContain('buildBuyinThermalPayload');
    expect(src).toContain('venueName: resolvedVenueName');
    expect(src).not.toContain('tournaments.slice(0, 4)');
  });

  it('TD tables, register, and players fix double print, contrast, waitlist filter, venueName, and ?table= deep-link', () => {
    const tdTables = read('pages/commander/td/[tournamentId]/tables.js');
    expect(tdTables).toContain('if (!queued)');
    expect(tdTables).toContain('await printSeatChangeCards(receipts)');
    expect(tdTables).toContain('table: queryTable');
    expect(tdTables).toContain("variant={confirmAction.type === 'eliminate' || confirmAction.color === '#EF4444' ? 'danger' : 'primary'}");
    expect(tdTables).not.toMatch(/type:\s*'seat_draw'[\s\S]{0,200}color:\s*'#F2F7FF'/);

    const tdReg = read('pages/commander/cashier/[tournamentId]/register.js');
    expect(tdReg).toContain('autoPrintTicket && tableNumber && seatNumber');
    expect(tdReg).toContain("buyinPrintRes?.method !== 'browser'");
    expect(tdReg).toContain("color: selectedWaitlist.length > 0 ? '#FFFFFF' : '#BDD0E2'");

    const tdPlayers = read('pages/commander/td/[tournamentId]/players.js');
    expect(tdPlayers).toContain("if (p.status !== 'alternate' && p.status !== 'waitlist') return false;");
    expect(tdPlayers).toContain('formatSeatAssignmentSlip');
    expect(tdPlayers).toContain('venue_name: receiptClubName || resolvedVenueName');
    expect(tdPlayers).not.toContain("toast.type === 'warning' ? '#040D18'");
  });

  it('SettingsTabletOpsPanel preserves dirty edits on poll and settings.js maps floor hashes & suppresses own-save banner', () => {
    const panelSrc = read('src/components/commander/settings/SettingsTabletOpsPanel.jsx');
    expect(panelSrc).toContain('if (isDirtyRef.current) return;');
    expect(panelSrc).toContain('onDirtyChange');
    expect(panelSrc).toContain('onLocalSave');

    const settingsSrc = read('pages/commander/settings.js');
    expect(settingsSrc).toContain("'tablet-ops': 'floor'");
    expect(settingsSrc).toContain("'floor-attention-alerts': 'floor'");
    expect(settingsSrc).toContain("'floor-role-permissions': 'floor'");
    expect(settingsSrc).toContain('lastLocalSubpanelSaveAtRef');
  });
});

describe('5. Core Floor Consoles, Light Mode CSS & Spanish i18n', () => {
  it('guards SeatWaitlistBridgeModal pitSheet/audit one-shot refs, TablesDeepLink ?table=, SeatActionDrawer data-focus="seat-hold", and Light/Dark contrast', () => {
    const bridgeSrc = read('src/components/commander/tables/SeatWaitlistBridgeModal.jsx');
    expect(bridgeSrc).toContain('handledAuditRef');
    expect(bridgeSrc).toContain('handledPitSheetRef');
    expect(bridgeSrc).toContain('printPitSheetRef');
    expect(bridgeSrc).not.toMatch(/router\.query\?\.pitSheet,\s*venueId,\s*handlePrintPitSheet/);

    const deepSrc = read('src/components/commander/tables/TablesDeepLink.jsx');
    expect(deepSrc).toContain('router.query.table');

    const drawerSrc = read('src/components/commander/tables/SeatActionDrawer.jsx');
    expect(drawerSrc).toContain('data-focus="seat-hold"');

    const tablesSrc = read('pages/commander/tables.js');
    expect(tablesSrc).toContain('data-dark-surface=""');
    expect(tablesSrc).toContain("let timerColor = '#F2F7FF';");

    const floorSrc = read('pages/commander/floor.js');
    expect(floorSrc).toContain('data-floor-table-face=""');
    expect(floorSrc).toContain('data-dark-surface=""');
    expect(floorSrc).toContain("NLH: '#F2F7FF'");
    expect(floorSrc).toContain("background: '#1054AE', color: '#FFFFFF'");

    const lightCss = read('styles/commander-light-mode.css');
    expect(lightCss).toContain('[data-floor-table-face], [data-floor-table-face] *');
    expect(lightCss).toContain('.ca-seat-box, .ca-seat-box *');
    expect(lightCss).toContain('background: rgba(19, 42, 66');
  });

  it('hardens floor-calls.js, open-game.js, must-move.js, and close-day.js Step 3 keydown guard', () => {
    const callsSrc = read('pages/commander/floor-calls.js');
    expect(callsSrc).toContain("variant={priorityFilter === p.key ? 'primary' : 'secondary'}");
    expect(callsSrc).not.toContain("p.key === 'high' ? '#040D18'");
    expect(callsSrc).toContain('router.query.table');

    const openSrc = read('pages/commander/open-game.js');
    expect(openSrc).toContain('setLinkMustMove(Boolean(parent) && (appliedPresetMeta ? Boolean(appliedPresetMeta.is_must_move) : true))');
    expect(openSrc).not.toContain('appliedPresetMeta.is_must_move || parent');
    expect(openSrc).toContain("st?.meta?.kind === 'save_preset'");
    expect(openSrc).toContain('resolveTableSeatCount');

    const mmSrc = read('pages/commander/must-move.js');
    expect(mmSrc).toContain('router.query?.from_table');
    expect(mmSrc).toContain('router.query?.to_table');
    expect(mmSrc).not.toContain("color: isLongest ? '#040D18'");
    expect(mmSrc).not.toContain("color: active ? '#040D18'");

    const closeSrc = read('pages/commander/close-day.js');
    expect(closeSrc).toContain('showReopenModal || showVaultMarkersDrawer || showAdjustmentPanel || showHistory');
    expect(closeSrc).toContain("['INPUT', 'TEXTAREA', 'SELECT']");
    expect(closeSrc).toContain('isContentEditable');
  });

  it('staff-es.json has zero duplicate top-level keys and translates every SettingsTabletOpsPanel label/error', () => {
    const raw = read('src/lib/commander/i18n/staff-es.json');
    const seen = new Set();
    const duplicates = [];
    for (const line of raw.split('\n')) {
      const m = line.match(/^\s*"([^"]+)"\s*:/);
      if (!m) continue;
      if (seen.has(m[1])) duplicates.push(m[1]);
      seen.add(m[1]);
    }
    expect(duplicates).toEqual([]);

    const dict = JSON.parse(raw);
    const requiredKeys = [
      'Table Tablet Operations',
      'Control Paired Tablet Walk-Up Registration, Verification Escalations, Ticket Printing, Idle Dimming, And Default Language',
      'Save Tablet Ops',
      'Saving...',
      'Could Not Save Table Tablet Settings',
      'Table Tablet Operations Settings Saved',
      'Network Error Saving Table Tablet Settings',
      'Allow Free-Roll Walk-Up QR Registration On Paired Tablets ($0 Events Only)',
      'Let Dealers Scan Unregistered Members Directly Into $0 Free-Roll Tournaments From A Paired Table Tablet',
      'Unverified Tournament Seat Alert (Minutes)',
      'Flag Seated Tournament Players In Needs Attention If Not Verified By Dealer Within 3 To 60 Minutes',
      'Enter A Whole Number From 3 To 60',
      'Auto-Print Seat Ticket On Cage Tournament Registration',
      'Automatically Queue A Printed Seat Ticket Whenever The Cage Registers And Seats A Tournament Player',
      'Idle Table Tablet Dim Delay (Minutes)',
      'Dim Empty Table Tablets Automatically After 5 To 120 Minutes Of Inactivity To Save Battery',
      'Enter A Whole Number From 5 To 120',
      'Default Table Tablet Language',
      'Choose The Default Interface Language Displayed On Paired Table Tablets',
    ];
    for (const k of requiredKeys) {
      expect(dict[k], `Missing Spanish translation for "${k}"`).toBeTruthy();
      expect(dict[k]).not.toBe(k);
    }
  });
});

describe('6. Sandbox Probe Workflow, Schema & E2E Spec Hardening', () => {
  it('sandbox flag migration defines is_sandbox on poker_venues, commander_tables, and commander_dealers', () => {
    const sql = read('supabase/migrations/20261211203500_commander_floor_sandbox_flag.sql');
    expect(sql).toContain('alter table public.poker_venues add column if not exists is_sandbox boolean');
    expect(sql).toContain('alter table public.commander_tables add column if not exists is_sandbox boolean');
    expect(sql).toContain('alter table public.commander_dealers add column if not exists is_sandbox boolean');
  });

  it('floorSandboxWorkflow fails hard when undo-push preview is ineligible, proves public/device/revoked access, and revokes dangling tokens in restoreBaseline', async () => {
    const VENUE = 4242;

    // 1. Fail hard when undoPreview.eligible !== true
    const roomBadUndo = createSandboxRoom({ venueId: VENUE });
    const wrappedApi = async (method, path, body) => {
      if (method === 'GET' && path.startsWith('/api/commander/dealers/undo-push')) {
        return { status: 200, body: { success: true, data: { eligible: false, available: false, preview: [] } } };
      }
      return roomBadUndo.api(method, path, body);
    };
    await expect(runFloorSandbox({ api: wrappedApi, venueId: VENUE, runTag: 'bad-undo' }))
      .rejects.toThrow(/Expected dealer undo-push preview to be eligible/);

    // 2. Full publicApi verification: public access (no PII), device access before revoke, rejected after revoke
    const room = createSandboxRoom({ venueId: VENUE });
    const publicCalls = [];
    const publicApi = async (method, path, _body, extra = {}) => {
      const cred = extra?.headers?.['x-device-credential'] || null;
      publicCalls.push({ method, path, cred });
      const u = new URL(path, 'http://room.invalid');
      const tNum = Number(u.searchParams.get('table'));
      if (!cred) {
        return {
          status: 200,
          body: {
            success: true,
            data: {
              access: 'public',
              table: { table_number: tNum },
              players: [{ seat_number: 1, player_name: 'Sandbox S.', membership_tier: null }],
              tablet_ops: {},
            },
          },
        };
      }
      const tokenRow = room.state.deviceTokens.find((d) => d.token === cred);
      if (tokenRow && !tokenRow.revoked) {
        return {
          status: 200,
          body: {
            success: true,
            data: {
              access: 'device',
              table: { table_number: tNum },
              players: [],
              tablet_ops: {},
            },
          },
        };
      }
      return { status: 401, body: { success: false, error: { code: 'DEVICE_CREDENTIAL_REVOKED' } } };
    };

    await runFloorSandbox({ api: room.api, publicApi, venueId: VENUE, runTag: 'full-auth-check' });
    expect(publicCalls.some((c) => c.cred === null)).toBe(true);
    expect(publicCalls.filter((c) => c.cred !== null)).toHaveLength(2);

    // 3. restoreBaseline revokes dangling sandbox device tokens
    const roomDangling = createSandboxRoom({ venueId: VENUE });
    await roomDangling.api('POST', '/api/commander/dealer/device-token', { kind: 'tablet', table_number: 2 });
    expect(roomDangling.state.deviceTokens.some((d) => !d.revoked)).toBe(true);
    expect(await restoreBaseline(roomDangling.api, VENUE)).toEqual([]);
    expect(roomDangling.state.deviceTokens.every((d) => d.revoked)).toBe(true);
  });

  it('E2E specs enforce timeout budgets, remove trace:off and root ok() spreads, enforce 400 on missing table, and assert soak/wallboard contracts', () => {
    const reportsSpec = read('tests/e2e/reports-systems-sandbox-probe.spec.ts');
    expect(reportsSpec).toContain('test.setTimeout(10 * 60_000)');
    expect(reportsSpec).toContain('page.setDefaultTimeout(30_000)');

    const floorSandboxSpec = read('tests/e2e/floor-sandbox.spec.ts');
    expect(floorSandboxSpec).toContain("method === 'GET' || body === undefined ? undefined : body");
    expect(floorSandboxSpec).toContain('publicApi');

    const wave4Spec = read('tests/e2e/table-tablets-wave4-workflows.spec.ts');
    expect(wave4Spec).not.toContain("trace: 'off'");
    expect(wave4Spec).not.toContain('...(data && typeof data');
    expect(wave4Spec).toContain("return errRes(401, 'PAIRING_CODE_EXPIRED'");
    expect(wave4Spec).toContain("path === '/dealer/device-token'");
    expect(wave4Spec).toContain('pair=EXPIRED');
    expect(wave4Spec).toContain('completedRunnerIds');

    const qrSpec = read('tests/e2e/table-tablet-qr-and-verify.spec.ts');
    expect(qrSpec).not.toContain('...(data && typeof data');
    expect(qrSpec).toContain('status: 400');

    const soakSpec = read('tests/e2e/tablet-soak.spec.ts');
    expect(soakSpec).not.toContain("trace: 'off'");
    expect(soakSpec).not.toContain('...(data && typeof data');
    expect(soakSpec).toContain('modalCyclesCompleted');
    expect(soakSpec).toContain('toBeGreaterThanOrEqual(1)');

    const resilienceSpec = read('tests/e2e/floor-field-resilience.spec.ts');
    expect(resilienceSpec).not.toContain('...(data && typeof data');
    expect(resilienceSpec).toContain("toHaveAttribute('data-wallboard-density', 'compact'");
    expect(resilienceSpec).toContain('Table 1 Seat 4 Hold Overdue');
    expect(resilienceSpec).toContain('Table 2 Chip Fill Overdue');
  });
});
