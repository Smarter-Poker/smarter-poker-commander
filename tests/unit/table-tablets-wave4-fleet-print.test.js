/**
 * Wave 4 Lane 4 Unit & Contract Suite:
 * - 80mm Star TSP100III Seat Assignment & Table Move Slips (receiptTemplates.js)
 * - Printable All-Tables Pairing QR Wall Sheet (FleetPairingQrSheetModal.jsx)
 * - Fleet Telemetry Badges & Quick Power Actions (table-tablets.js & TabletFleetPanels.jsx)
 * - Move Slip Print, Runner Queue & Mark Absent / Blinded-Off (TableTabletModals.jsx & table-tablets.js)
 * - Cage & TD Auto-Print Seat Tickets (CashierSeatAndTournamentModal.jsx & cashier/[tournamentId]/register.js)
 * - TD Tables & TD Players Visibility + Batch Verify (td/[tournamentId]/tables.js & players.js)
 * - #SMARTERDESIGN Palette, Zero Em-Dash, Title Case & Satin Primitive Invariants
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

globalThis.React = React;

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const {
  formatSeatAssignmentSlip,
  formatTableMoveSlip,
} = await import('../../src/lib/commander/receiptTemplates.js');
const {
  buildEscPosReceipt,
  buildStarGraphicReceipt,
} = await import('../../src/lib/commander/escposPrinter.js');
const {
  default: FleetPairingQrSheetModal,
  formatCountdownMmSs,
  normalizePairingSheetItems,
} = await import('../../src/components/commander/tablets/FleetPairingQrSheetModal.jsx');
const {
  default: TabletFleetPanels,
  extractDeviceTelemetry,
} = await import('../../src/components/commander/tablets/TabletFleetPanels.jsx');
const {
  default: TableTabletModals,
} = await import('../../src/components/commander/tablets/TableTabletModals.jsx');
const { migrate: migratePalette } = await import('../../scripts/smarterdesign-palette.mjs');

describe('1. 80mm Thermal Seat Assignment & Table Move Slips (receiptTemplates.js)', () => {
  it('formatSeatAssignmentSlip outputs 80mm thermal HTML, QR SVG/payload, and Star TSP100III / ESC-POS payload', () => {
    const slip = formatSeatAssignmentSlip({
      venueName: 'Smarter Poker Club',
      tournamentName: 'Friday Night Deepstack',
      playerName: 'Jordan Ace',
      tableNumber: 7,
      seatNumber: 4,
      startingChips: 25000,
      buyinAmount: 250,
      qrCode: 'CMD-1996-AbC12345',
      registeredAt: '2026-12-13T04:00:00Z',
    });

    expect(slip.title).toContain('Jordan Ace');
    expect(slip.html).toContain('size: 80mm auto');
    expect(slip.html).toContain('Smarter Poker Club');
    expect(slip.html).toContain('Friday Night Deepstack');
    expect(slip.html).toContain('Jordan Ace');
    expect(slip.html).toContain('25,000 Chips');
    expect(slip.html).toContain('$ 250.00');
    expect(slip.html).toContain('CMD-1996-AbC12345');
    expect(slip.html).toContain('<svg');
    expect(slip.html).toContain('Present To Table Dealer For Verification');

    expect(slip.thermal).toMatchObject({
      venueName: 'Smarter Poker Club',
      subtitle: 'Friday Night Deepstack',
      centeredName: 'Jordan Ace',
      qrCode: 'CMD-1996-AbC12345',
      highlightBoxes: [
        { label: 'Table', value: '7' },
        { label: 'Seat', value: '4' },
      ],
    });
    expect(slip.thermalReceipts).toHaveLength(1);

    const escpos = buildEscPosReceipt(slip.thermal);
    const star = buildStarGraphicReceipt(slip.thermal);
    expect(escpos).toBeInstanceOf(Uint8Array);
    expect(escpos.length).toBeGreaterThan(80);
    expect(star).toBeInstanceOf(Uint8Array);
    expect(star.length).toBeGreaterThan(500);
  });

  it('formatSeatAssignmentSlip HTML-escapes player-supplied values safely', () => {
    const slip = formatSeatAssignmentSlip({
      venueName: 'Club <script>alert(1)</script>',
      tournamentName: 'Event "Bounty"',
      playerName: 'O\'Connor & <Bob>',
      tableNumber: 2,
      seatNumber: 9,
      startingChips: 15000,
      qrCode: 'CMD-1-XYZ',
    });

    expect(slip.html).not.toContain('<script>');
    expect(slip.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(slip.html).toContain('O&#39;Connor &amp; &lt;Bob&gt;');
  });

  it('formatTableMoveSlip outputs 80mm thermal move slip with route arrow and dealer verification prompt', () => {
    const slip = formatTableMoveSlip({
      venueName: 'Smarter Poker Club',
      tournamentName: 'Sunday Main Event',
      playerName: 'Taylor River',
      fromTable: 4,
      fromSeat: 8,
      toTable: 2,
      toSeat: 3,
      movedAt: '2026-12-13T04:15:00Z',
    });

    expect(slip.title).toContain('Table 4 Seat 8 -> Table 2 Seat 3');
    expect(slip.html).toContain('size: 80mm auto');
    expect(slip.html).toContain('Table 4 Seat 8 -&gt; Table 2 Seat 3');
    expect(slip.html).toContain('Present To Destination Dealer For Verification');
    expect(slip.html).toContain('Sunday Main Event');
    expect(slip.html).toContain('Taylor River');

    expect(slip.thermal).toMatchObject({
      venueName: 'Smarter Poker Club',
      subtitle: 'Sunday Main Event',
      centeredName: 'Taylor River',
      highlightBoxes: [
        { label: 'Table', value: '2' },
        { label: 'Seat', value: '3' },
      ],
    });
    expect(slip.thermal.lines).toContain('Table 4 Seat 8 -> Table 2 Seat 3');
    expect(slip.thermal.footer).toContain('Present To Destination Dealer For Verification');

    const escpos = buildEscPosReceipt(slip.thermal);
    const star = buildStarGraphicReceipt(slip.thermal);
    expect(escpos.length).toBeGreaterThan(60);
    expect(star.length).toBeGreaterThan(400);
  });
});

describe('2. FleetPairingQrSheetModal.jsx: Printable All-Tables Pairing QR Wall Sheet', () => {
  it('renders SatinDialog with id="fleet-pairing-qr-sheet", role="dialog", table chips, and @media print CSS', () => {
    const html = renderToStaticMarkup(
      React.createElement(FleetPairingQrSheetModal, {
        open: true,
        tables: [
          { id: 't1', table_number: 1, table_name: 'Feature Table' },
          { id: 't2', table_number: 2, table_name: 'Table 2' },
          { id: 't3', table_number: 3, table_name: 'Table 3' },
        ],
        venueId: 1996,
        venueName: 'Smarter Poker Club',
        onClose: () => {},
      })
    );

    expect(html).toContain('data-satin-dialog="fleet-pairing-qr-sheet"');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('Pairing QR Wall Sheet');
    expect(html).toContain('Table 1');
    expect(html).toContain('Table 2');
    expect(html).toContain('Table 3');
    expect(html).toContain('@media print');
    expect(html).toContain('Generate Pairing QR Sheet');
  });

  it('normalizes bulk pairing sheet responses using ?pair= and short non-secret pairing_label (never printing raw secret codes)', () => {
    expect(formatCountdownMmSs(900)).toBe('15:00');
    expect(formatCountdownMmSs(65)).toBe('01:05');
    expect(formatCountdownMmSs(-10)).toBe('00:00');

    const normalized = normalizePairingSheetItems(
      {
        expires_at: '2026-12-13T04:30:00Z',
        expires_in_seconds: 900,
        items: [
          { table_number: 5, table_name: 'Table 5', pairing_code: 'SECRET-CODE-5555' },
          {
            table_number: 2,
            table_name: 'Feature',
            pairing_code: 'SECRET-CODE-2222',
            pairing_label: 'T02-EF56',
            pairing_url: 'https://smarter.poker/commander/tablet/2?venue=1996&pair=SECRET-CODE-2222',
          },
        ],
      },
      1996
    );
    expect(normalized).toHaveLength(2);
    expect(normalized[0].table_number).toBe(2);
    expect(normalized[1].table_number).toBe(5);
    expect(normalized[0].pairing_label).toBe('T02-EF56');
    expect(normalized[1].pairing_label).toBe('Table 5 - 15m QR');
    expect(normalized[0].qr_url).toContain('?venue=1996&pair=SECRET-CODE-2222');
    expect(normalized[1].qr_url).toContain('?venue=1996&pair=SECRET-CODE-5555');
    expect(normalized[1].qr_url).not.toContain('pair_token');
    expect(normalized[0].pairing_code).toBeUndefined();
    expect(normalized[1].pairing_code).toBeUndefined();

    const src = read('src/components/commander/tablets/FleetPairingQrSheetModal.jsx');
    expect(src).toContain("action: 'fleet_pairing_sheet'");
    expect(src).toContain('/api/commander/dealer/device-token');
    expect(src).toContain('window.print()');
    expect(src).toContain("from '../../../lib/commander/qrSymbol'");
    expect(src).not.toContain("from 'qrcode'");
    expect(src).toContain('Print QR Wall Sheet');
    expect(src).toContain('Codes Expire In 15 Minutes');
    expect(src).toContain("params.set('pair'");
    expect(src).not.toContain('pair_token');
    expect(src).not.toContain('{item.pairing_code}');
    expect(src).not.toMatch(/<style[^>]*>\{/);
  });
});

describe('3. Fleet Telemetry Badges, Quick Power Actions & Runner/Absent Modals', () => {
  it('extractDeviceTelemetry normalizes low battery, charging, sync mode, and camera permission states cleanly', () => {
    const lowBatDevice = extractDeviceTelemetry({
      device_id: 'paired-1996-table-1-v1-abc12345-1700000000',
      is_online: true,
      low_battery: true,
      sync_degraded: true,
      telemetry: {
        battery_pct: 12,
        battery_charging: false,
        sync_mode: 'polling',
        camera_permission: 'denied',
      },
    });
    expect(lowBatDevice).toMatchObject({
      pct: 12,
      charging: false,
      lowBattery: true,
      syncMode: 'polling',
      syncDegraded: true,
      cameraPermission: 'denied',
    });

    const healthyDevice = extractDeviceTelemetry({
      pairing_id: 'def67890',
      is_online: true,
      low_battery: false,
      sync_degraded: false,
      telemetry: {
        battery_pct: 84,
        battery_charging: true,
        sync_mode: 'live',
        camera_permission: 'granted',
      },
    });
    expect(healthyDevice).toMatchObject({
      pct: 84,
      charging: true,
      lowBattery: false,
      syncMode: 'live',
      syncDegraded: false,
      cameraPermission: 'granted',
    });

    const offlineDevice = extractDeviceTelemetry({
      device_id: 'dev-3',
      is_online: false,
      telemetry: null,
    });
    expect(offlineDevice).toMatchObject({
      pct: null,
      charging: null,
      lowBattery: false,
      syncMode: 'offline',
      cameraPermission: null,
    });

    const src = read('pages/commander/table-tablets.js');
    expect(src).toContain('export function mergeDeviceTokenTelemetry(');
    expect(src).toContain('export function summarizeTableTelemetry(');
    expect(src).toContain('low_battery');
    expect(src).toContain('sync_degraded');
    expect(src).toContain('battery_charging');
    expect(src).toContain('camera_permission');
  });

  it('TabletFleetPanels renders 12% Low battery pill, Charging badge, Live/Polling/Offline chips, and Camera indicators', () => {
    const html = renderToStaticMarkup(
      React.createElement(TabletFleetPanels, {
        tables: [
          { id: 't1', table_number: 1 },
          { id: 't2', table_number: 2 },
        ],
        venueId: 1996,
        displayStatus: {
          1: [{
            device_id: 'dev-1',
            pairing_label: 'T1LOW',
            is_online: true,
            last_heartbeat: new Date().toISOString(),
            low_battery: true,
            sync_degraded: true,
            telemetry: { battery_pct: 12, battery_charging: false, sync_mode: 'polling', camera_permission: 'denied' },
          }],
          2: [{
            device_id: 'dev-2',
            pairing_label: 'T2LIVE',
            is_online: true,
            last_heartbeat: new Date().toISOString(),
            low_battery: false,
            sync_degraded: false,
            telemetry: { battery_pct: 84, battery_charging: true, sync_mode: 'live', camera_permission: 'granted' },
          }],
        },
        registryError: false,
        canUnpair: true,
        canManageFleet: true,
        pingTimestamps: {},
        pingingTable: null,
        activeDirectives: [],
      })
    );

    expect(html).toContain('12% Low');
    expect(html).toContain('Polling');
    expect(html).toContain('Camera Denied');
    expect(html).toContain('84% Charging');
    expect(html).toContain('Live');
    expect(html).toContain('Camera Ready');
  });

  it('TableTabletModals surfaces open rebuy_runner / addon_runner tickets, Incoming Move / Blinded Off pills, and Mark Absent / Blinded-Off alongside Verify', () => {
    const html = renderToStaticMarkup(
      React.createElement(TableTabletModals, {
        haptic: () => {},
        tables: [{ table_number: 3, mode: 'tournament', tournament_id: 'tourn-1', max_seats: 9, seats: [] }],
        showPlayerMenu: {
          number: 5,
          tableNumber: 3,
          taken: {
            entry_id: 'ent-5',
            tournament_id: 'tourn-1',
            player_name: 'Casey Flush',
            current_chips: 20000,
            status: 'seated',
            pending_verification: true,
            incoming_move: true,
            absent_marked: false,
          },
        },
        setShowPlayerMenu: () => {},
        playerActionLoading: false,
        setMovingPlayer: () => {},
        setCrossTableMoveFor: () => {},
        requestConfirm: () => {},
        bustTournamentPlayer: () => {},
        rebuyTournamentPlayer: () => {},
        addonTournamentPlayer: () => {},
        restoreTournamentEntry: () => {},
        updateTournamentChipCount: () => {},
        onVerifyTournamentPlayer: () => {},
        onMarkAbsentTournamentPlayer: () => {},
        runnerRequests: [
          {
            id: 'run-1',
            request_type: 'chips',
            runner_type: 'rebuy_runner',
            status: 'pending',
            details: {
              runner_type: 'rebuy_runner',
              entry_id: 'ent-5',
              table_number: 3,
              seat_number: 5,
              player_name: 'Casey Flush',
              amount: 100,
              chips: 10000,
            },
          },
          {
            id: 'run-2',
            request_type: 'chips',
            status: 'acknowledged',
            details: {
              runner_type: 'addon_runner',
              table_number: 3,
              seat_number: 2,
              player_name: 'Morgan Turn',
              amount: 50,
              chips: 15000,
            },
          },
        ],
        onCompleteRunnerRequest: () => {},
        removePlayer: () => {},
        callSessionAction: () => {},
        fetchAll: () => {},
        setToast: () => {},
        chipCountInput: null,
        setChipCountInput: () => {},
        setAddTimeMinutes: () => {},
        setAddTimeModal: () => {},
        tournamentNotice: null,
        setTournamentNotice: () => {},
        restoreConfirm: null,
        setRestoreConfirm: () => {},
        seatScanner: null,
        seatScannerVideoRef: { current: null },
        manualSeatCode: '',
        setManualSeatCode: () => {},
        handleSeatScan: () => {},
        closeSeatScanner: () => {},
        addTimeModal: null,
        addTimeMinutes: '60',
        submitAddTimeModal: () => {},
        crossTableMoveFor: null,
        moveTournamentPlayer: () => {},
        highHandModal: false,
        setHighHandModal: () => {},
        hhPlayerName: '',
        setHhPlayerName: () => {},
        hhDescription: '',
        setHhDescription: () => {},
        hhBusy: false,
        submitTrayHighHand: () => {},
        scanningTable: null,
        closeDealerScan: () => {},
        scanResult: null,
        scanError: '',
        scanCameraActive: false,
        videoRef: { current: null },
        streamRef: { current: null },
        stopDealerCamera: () => {},
        startDealerCamera: () => {},
        manualDealerCode: '',
        setManualDealerCode: () => {},
        handleDealerScan: () => {},
        showPinModal: false,
        setShowPinModal: () => {},
        pinValue: '',
        setPinValue: () => {},
        pinError: '',
        setPinError: () => {},
        pinLoading: false,
        handleUnlockAttempt: () => {},
      })
    );

    expect(html).toContain('Incoming Move');
    expect(html).toContain('Pending Verify');
    expect(html).toContain('Verify Player Active');
    expect(html).toContain('Mark Absent / Blinded-Off');
    expect(html).toContain('Open Runner Queue (2)');
    expect(html).toContain('Rebuy Runner');
    expect(html).toContain('Add-On Runner');
    expect(html).toContain('Mark Complete');
  });

  it('pages/commander/table-tablets.js lazy-loads FleetPairingQrSheetModal, wires fleet_power_mode, move_order Print Move Slip, telemetry, runner queue, and mark absent', () => {
    const src = read('pages/commander/table-tablets.js');
    expect(src).toMatch(/FleetPairingQrSheetModal\s*=\s*dynamic\([\s\S]*?FleetPairingQrSheetModal['"][\s\S]*?ssr:\s*false/);
    expect(src).not.toMatch(/^import\s+FleetPairingQrSheetModal\b/m);
    expect(src).toContain('/api/commander/dealer/device-token?venue_id=');
    expect(src).toContain("action: 'fleet_power_mode'");
    expect(src).toContain('Pairing QR Sheet');
    expect(src).toContain('Dim Idle');
    expect(src).toContain('Wake All');
    expect(src).toContain('move_order');
    expect(src).toContain('formatTableMoveSlip');
    expect(src).toContain('Print Move Slip');
    expect(src).toContain('Incoming Move');
    expect(src).toContain('Blinded Off');
    expect(src).toContain('verify-batch');
    expect(src).toContain('absent_entry_ids');
    expect(src).toContain('/api/commander/dealer/tablet-data?table=');
  });
});

describe('4. Cage & TD Auto-Print Seat Tickets & TD Tables / Players Enhancements', () => {
  it('CashierSeatAndTournamentModal wires formatSeatAssignmentSlip, Print Seat Ticket button, auto_print_seat_ticket setting, and preserves PR #468/#469/#479 contracts', () => {
    const src = read('src/components/commander/cashier/CashierSeatAndTournamentModal.jsx');
    expect(src).toContain('formatSeatAssignmentSlip');
    expect(src).toContain('autoPrintReceipt');
    expect(src).toContain('Print Seat Ticket');
    expect(src).toContain('desk_customization?.tablet_ops?.auto_print_seat_ticket === true');
    expect(src).toContain('/api/commander/settings');
    expect(src).toContain('player_id:');
    expect(src).toContain('player_name: playerDisplayName');
    expect(src).not.toMatch(/<SatinButton[^>]*\btone=/);
    expect(src).not.toMatch(/<SatinChip[^>]*\bactive=/);
  });

  it('cashier/[tournamentId]/register.js wires formatSeatAssignmentSlip, inline Print Seat Ticket SatinButton, auto_print_seat_ticket, and keeps e.currentTarget?.value', () => {
    const src = read('pages/commander/cashier/[tournamentId]/register.js');
    expect(src).toContain('formatSeatAssignmentSlip');
    expect(src).toContain('Print Seat Ticket');
    expect(src).toContain('extractTabletOps(payload)?.auto_print_seat_ticket === true');
    expect(src).toContain('e.currentTarget?.value');
    expect(src).not.toMatch(/<SatinButton[^>]*\btone=/);
  });

  it('td/[tournamentId]/tables.js displays Incoming Move, Blinded Off, Pending Verify pills and one-tap Verify Table batch API', () => {
    const src = read('pages/commander/td/[tournamentId]/tables.js');
    expect(src).toContain('Incoming Move');
    expect(src).toContain('Blinded Off');
    expect(src).toContain('Pending Verify');
    expect(src).toContain('Verify Table');
    expect(src).toContain('/tables/${encodeURIComponent(tableNumber)}/verify-batch');
    expect(src).toContain('verify_entry_ids');
  });

  it('td/[tournamentId]/players.js displays Incoming Move, Blinded Off, Bounties: N, and Pending Verify quick filter chip', () => {
    const src = read('pages/commander/td/[tournamentId]/players.js');
    expect(src).toContain('Incoming Move');
    expect(src).toContain('Blinded Off');
    expect(src).toContain('Bounties: {player.bounties_collected}');
    expect(src).toContain('bounties_collected > 0');
    expect(src).toContain("key: 'pending_verify'");
    expect(src).toContain('<SatinChip');
    expect(src).not.toMatch(/<SatinChip[^>]*\bactive=/);
  });
});

describe('5. #SMARTERDESIGN Palette, Zero Em-Dash & Satin Guardrails Across All Lane 4 Files', () => {
  const OWNED_FILES = [
    'pages/commander/table-tablets.js',
    'src/components/commander/tablets/TabletFleetPanels.jsx',
    'src/components/commander/tablets/TableTabletModals.jsx',
    'src/components/commander/tablets/FleetPairingQrSheetModal.jsx',
    'src/components/commander/cashier/CashierSeatAndTournamentModal.jsx',
    'pages/commander/cashier/[tournamentId]/register.js',
    'pages/commander/td/[tournamentId]/tables.js',
    'pages/commander/td/[tournamentId]/players.js',
    'src/lib/commander/receiptTemplates.js',
  ];

  it('every owned file passes #SMARTERDESIGN palette rules with zero prohibited hues and zero em-dashes', () => {
    for (const rel of OWNED_FILES) {
      const src = read(rel);
      expect(migratePalette(src), `${rel} has non-SMARTERDESIGN color`).toBe(src);
      expect(src, `${rel} contains prohibited amber/green hex`).not.toMatch(/#(F59E0B|22C55E|10B981)\b/i);
      expect(src, `${rel} contains em-dash`).not.toContain('\u2014');
      expect(src, `${rel} uses SatinButton tone=`).not.toMatch(/<SatinButton[^>]*\btone=/);
      expect(src, `${rel} uses SatinChip active=`).not.toMatch(/<SatinChip[^>]*\bactive=/);
    }
  });
});
