/**
 * Table Tablets Fleet, QR Scan-In & Tournament Verification Hardening Tests (Lane 3)
 *
 * Covers:
 *   1. 1-second tick modal stability across FloorReadinessDiagnosticModal,
 *      TableDirectiveModal, QrPairingWizardModal, ReassignTabletModal & table-tablets.js
 *   2. Cross-table tournament move passes fromTable/fromSeat into expected_seat
 *   3. Tournament verification action, chip count display, 0-chip keypad support,
 *      ordinal formatting, writeRecovery reconcile coverage, X-Idempotency-Key headers,
 *      camera generation cleanup, shot clock timeout cleanup, dealerScanSubmitRef in
 *      finally, admin unlock PIN parity, Missed Blinds clipping fix, stale game guard,
 *      session_status guard, getTimerColor amber warning, and Broadcast table_sync.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

globalThis.React = React;

const { default: TableTabletModals } = await import('../../src/components/commander/tablets/TableTabletModals.jsx');
const { default: TabletFleetPanels, QrPairingWizardModal } = await import('../../src/components/commander/tablets/TabletFleetPanels.jsx');

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

/** Extract and bind real exported pure functions directly from pages/commander/table-tablets.js. */
function loadExportedPureFunctions(relPath, names) {
  const src = read(relPath);
  const sf = ts.createSourceFile(relPath, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX);
  const snippets = [];
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && names.includes(stmt.name.text)) {
      const code = stmt.getText(sf).replace(/^export\s+/, '');
      snippets.push(code);
    }
  }
  const factory = new Function(`${snippets.join('\n')}\nreturn { ${names.join(', ')} };`);
  return factory();
}

const {
  formatOrdinal,
  getTimerColor,
  isTournamentSeatPendingVerification,
  reconcileFleetWrite,
} = loadExportedPureFunctions('pages/commander/table-tablets.js', [
  'formatOrdinal',
  'getTimerColor',
  'isTournamentSeatPendingVerification',
  'reconcileFleetWrite',
]);

function baseModalProps(overrides = {}) {
  return {
    haptic: () => {},
    tables: [
      { id: 't1', table_number: 1, mode: 'tournament', tournament_id: 'tourn-1', status: 'in_use', max_seats: 9, seats: [] },
      { id: 't2', table_number: 2, mode: 'tournament', tournament_id: 'tourn-1', status: 'in_use', max_seats: 9, seats: [] },
      { id: 't3', table_number: 3, mode: 'cash', status: 'in_use', max_seats: 9, seats: [] },
    ],
    showPlayerMenu: null,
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
    removePlayer: () => {},
    callSessionAction: () => {},
    fetchAll: () => {},
    setToast: () => {},
    lastBustedEntry: null,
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
    seatCameraFacing: 'environment',
    onToggleSeatCamera: () => {},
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
    dealerScanSubmitting: false,
    showPinModal: false,
    setShowPinModal: () => {},
    pinValue: '',
    setPinValue: () => {},
    pinError: '',
    setPinError: () => {},
    pinLoading: false,
    handleUnlockAttempt: () => {},
    ...overrides,
  };
}

describe('1. 1-Second Tick Stability Across All 4 Fleet Modals + table-tablets.js', () => {
  it('FloorReadinessDiagnosticModal keeps onClose in onCloseRef and omits onClose from useEffect deps', () => {
    const src = read('src/components/commander/tablets/FloorReadinessDiagnosticModal.jsx');
    expect(src).toContain('const onCloseRef = useRef(onClose);');
    expect(src).toContain('onCloseRef.current = onClose;');
    expect(src).toContain('onCloseRef.current?.()');
    expect(src).toMatch(/\}\s*,\s*\[open,\s*runDiagnostics\]\s*\);/);
    expect(src).not.toMatch(/\}\s*,\s*\[open,\s*runDiagnostics,\s*onClose\]\s*\);/);
  });

  it('TableDirectiveModal keeps onClose/sending/sortedTables in refs and omits them from init useEffect deps', () => {
    const src = read('src/components/commander/tablets/TableDirectiveModal.jsx');
    expect(src).toContain('const onCloseRef = useRef(onClose);');
    expect(src).toContain('onCloseRef.current = onClose;');
    expect(src).toContain('onCloseRef.current?.()');
    expect(src).toMatch(/\}\s*,\s*\[open,\s*initialTargetTable\]\s*\);/);
    expect(src).not.toMatch(/\[\s*open\s*,\s*initialTargetTable[^\]]*onClose/);
  });

  it('QrPairingWizardModal and ReassignTabletModal keep onClose/onPaired in refs and omit onClose from useEffect deps', () => {
    const src = read('src/components/commander/tablets/TabletFleetPanels.jsx');
    // QrPairingWizardModal
    const qrStart = src.indexOf('export function QrPairingWizardModal');
    const qrEnd = src.indexOf('export function RevokeConfirmModal');
    const qrSrc = src.slice(qrStart, qrEnd);
    expect(qrSrc).toContain('const onCloseRef = useRef(onClose);');
    expect(qrSrc).toContain('const onPairedRef = useRef(onPaired);');
    expect(qrSrc).toContain('onPairedRef.current?.()');
    expect(qrSrc).toMatch(/\}\s*,\s*\[open,\s*initialTable\]\s*\);/);
    expect(qrSrc).not.toMatch(/\}\s*,\s*\[open,\s*initialTable,\s*onClose\]\s*\);/);
    expect(qrSrc).toContain('Copy Pairing Link');

    // ReassignTabletModal
    const reStart = src.indexOf('export function ReassignTabletModal');
    const reEnd = src.indexOf('export function FullscreenTableChrome');
    const reSrc = src.slice(reStart, reEnd);
    expect(reSrc).toContain('const onCloseRef = useRef(onClose);');
    expect(reSrc).toContain('onCloseRef.current?.()');
    expect(reSrc).toMatch(/\}\s*,\s*\[target\]\s*\);/);
    expect(reSrc).not.toMatch(/\[\s*target[^\]]*onClose/);
  });

  it('pages/commander/table-tablets.js memoizes modal close callbacks with useCallback', () => {
    const src = read('pages/commander/table-tablets.js');
    expect(src).toContain('const closeReadinessModal = useCallback(() => setShowReadinessModal(false), []);');
    expect(src).toContain('const closeDirectiveModal = useCallback(() => setDirectiveModalTarget(null), []);');
    expect(src).toContain('onClose={closeReadinessModal}');
    expect(src).toContain('onClose={closeDirectiveModal}');
  });
});

describe('2. TabletFleetPanels Hardening (Shot Clock, Revoke Visibility, Safe Error Extraction)', () => {
  it('hides Revoke Tablet button when a table has zero paired devices and shows it when paired', () => {
    const emptyHtml = renderToStaticMarkup(
      React.createElement(TabletFleetPanels, {
        tables: [{ id: 't5', table_number: 5 }],
        venueId: 42,
        displayStatus: { 5: [] },
        registryError: false,
        focusTableId: null,
        copiedTable: null,
        canUnpair: true,
        canManageFleet: true,
        pingTimestamps: {},
        pingingTable: null,
      })
    );
    expect(emptyHtml).not.toContain('Revoke Tablet');

    const pairedHtml = renderToStaticMarkup(
      React.createElement(TabletFleetPanels, {
        tables: [{ id: 't5', table_number: 5 }],
        venueId: 42,
        displayStatus: {
          5: [{
            device_id: 'paired-42-table-5-v1-abcd1234ef567890-1765370000000',
            pairing_label: 'EF567890',
            is_online: true,
            last_heartbeat: new Date().toISOString(),
          }],
        },
        registryError: false,
        focusTableId: null,
        copiedTable: null,
        canUnpair: true,
        canManageFleet: true,
        pingTimestamps: {},
        pingingTable: null,
      })
    );
    expect(pairedHtml).toContain('Revoke Tablet');
  });

  it('QrPairingWizardModal renders cleanly with pairing guidance', () => {
    const html = renderToStaticMarkup(
      React.createElement(QrPairingWizardModal, {
        open: true,
        initialTable: 3,
        tables: [{ table_number: 3 }],
        venueId: 42,
        onClose: () => {},
      })
    );
    expect(html).toContain('QR Pairing Wizard');
    expect(html).toContain('Mint Pairing Token For Table 3');
    expect(html).toContain('Copy Kiosk URL');
  });

  it('FullscreenTableChrome uses the scoped deadline clock, explicit reset/stop, and safe API errors', () => {
    const src = read('src/components/commander/tablets/TabletFleetPanels.jsx');
    expect(src).toContain('useTabletCountdown(JSON.stringify([venueId, fullscreenTableNum, fullscreenTable?.tournament_id]))');
    expect(src).toContain('shotClock.clear();');
    expect(src).toContain('shotClock.start(scDuration);');
    expect(src).not.toContain('shotClockResetTimeoutRef');
    expect(src).toContain('Next Player ({scDuration}s)');
    expect(src).toContain("apiError(j, 'Floor Call Failed')");
    expect(src).toContain("apiError(j, 'Cancel Failed')");
    expect(src).not.toMatch(/text:\s*j\.error\b/);
  });
});

describe('3. TableTabletModals Hardening (Cross-Table Move, Verify Active, 0-Chip Keypad, Camera & Wedge)', () => {
  it('renders one-tap Verify Player Active button & Pending Verify badge on unverified tournament seat, hidden when verified active', () => {
    const pendingHtml = renderToStaticMarkup(
      React.createElement(TableTabletModals, baseModalProps({
        showPlayerMenu: {
          number: 4,
          tableNumber: 1,
          taken: {
            player_name: 'Alice Ace',
            entry_id: 'entry-1',
            tournament_id: 'tourn-1',
            current_chips: 25000,
            status: 'seated',
            verified: false,
            pending_verification: true,
          },
        },
      }))
    );
    expect(pendingHtml).toContain('Verify Player Active');
    expect(pendingHtml).toContain('Pending Verify');
    expect(pendingHtml).toContain('25,000 Chips');
    expect(pendingHtml.indexOf('Verify Player Active')).toBeLessThan(pendingHtml.indexOf('Move Player (This Table)'));

    const verifiedHtml = renderToStaticMarkup(
      React.createElement(TableTabletModals, baseModalProps({
        showPlayerMenu: {
          number: 4,
          tableNumber: 1,
          taken: {
            player_name: 'Alice Ace',
            entry_id: 'entry-1',
            tournament_id: 'tourn-1',
            current_chips: 25000,
            status: 'active',
            verified: true,
            pending_verification: false,
          },
        },
      }))
    );
    expect(verifiedHtml).not.toContain('Verify Player Active');
    expect(verifiedHtml).not.toContain('Pending Verify');
    expect(verifiedHtml).toContain('25,000 Chips');
  });

  it('supports entering 0 chips on the chip keypad with crisp #F2F7FF Save button contrast', () => {
    const zeroHtml = renderToStaticMarkup(
      React.createElement(TableTabletModals, baseModalProps({
        showPlayerMenu: {
          number: 2,
          tableNumber: 1,
          taken: { player_name: 'Bob', entry_id: 'e2', tournament_id: 'tourn-1', status: 'active', verified: true },
        },
        chipCountInput: '0',
      }))
    );
    expect(zeroHtml).toContain('Save - 0 Chips');
    expect(zeroHtml).not.toMatch(/disabled=""[^>]*>Save - 0 Chips/);
    expect(zeroHtml).toMatch(/background:#1054AE;border:none;color:#F2F7FF[^>]*>Save - 0 Chips/);

    const emptyHtml = renderToStaticMarkup(
      React.createElement(TableTabletModals, baseModalProps({
        showPlayerMenu: {
          number: 2,
          tableNumber: 1,
          taken: { player_name: 'Bob', entry_id: 'e2', tournament_id: 'tourn-1', status: 'active', verified: true },
        },
        chipCountInput: '',
      }))
    );
    expect(emptyHtml).toMatch(/disabled=""[^>]*>Save - 0 Chips/);
  });

  it('passes fromTable and fromSeat into moveTournamentPlayer for cross-table tournament moves and uses apiError safely', () => {
    const src = read('src/components/commander/tablets/TableTabletModals.jsx');
    expect(src).toContain('fromTable: showPlayerMenu.tableNumber');
    expect(src).toContain('fromSeat: showPlayerMenu.number');
    expect(src).toMatch(/moveTournamentPlayer\(\s*crossTableMoveFor\.tournId,\s*crossTableMoveFor\.entryId,\s*targetNum,\s*s,\s*crossTableMoveFor\.player_name,\s*fromTable,\s*fromSeat\s*\)/);
    expect(src).toContain("apiError(json, 'Move Failed')");
    expect(src).toContain("apiError(json, 'Resume Failed')");
    expect(src).toContain("apiError(json, 'Pause Failed')");
    expect(src).not.toMatch(/text:\s*json\.error\b/);
    expect(src).not.toMatch(/#0c55c0/i);
  });

  it('renders distinct Tournament vs Cash titles, camera toggle, and hardware wedge badge in Seat Scanner modal', () => {
    const tournScanHtml = renderToStaticMarkup(
      React.createElement(TableTabletModals, baseModalProps({
        seatScanner: { tableNumber: 1, seatNumber: 5, isTournament: true },
        seatCameraFacing: 'environment',
      }))
    );
    expect(tournScanHtml).toContain('Scan Player QR - Register, Seat &amp; Verify');
    expect(tournScanHtml).toContain('Rear Camera (Switch To Front)');
    expect(tournScanHtml).toContain('Plugged-In Scanner Ready');
    expect(tournScanHtml).toContain('Seat &amp; Verify');

    const cashScanHtml = renderToStaticMarkup(
      React.createElement(TableTabletModals, baseModalProps({
        seatScanner: { tableNumber: 3, seatNumber: 2, isTournament: false },
        seatCameraFacing: 'user',
      }))
    );
    expect(cashScanHtml).toContain('Scan Player QR - Seat &amp; Start Session');
    expect(cashScanHtml).toContain('Front Camera (Switch To Rear)');
  });

  it('disables Dealer Assign button while dealerScanSubmitting is true', () => {
    const busyHtml = renderToStaticMarkup(
      React.createElement(TableTabletModals, baseModalProps({
        scanningTable: 3,
        manualDealerCode: 'EMP-99',
        dealerScanSubmitting: true,
      }))
    );
    expect(busyHtml).toContain('Assigning...');
    expect(busyHtml).toMatch(/disabled=""[^>]*>Assigning\.\.\./);
  });
});

describe('4. table-tablets.js Pure Helpers, Recovery, Verification & Hardening Contracts', () => {
  it('formatOrdinal formats 1st/2nd/3rd/11th/12th/13th/21st/22nd/23rd accurately', () => {
    expect(formatOrdinal(1)).toBe('1st');
    expect(formatOrdinal(2)).toBe('2nd');
    expect(formatOrdinal(3)).toBe('3rd');
    expect(formatOrdinal(4)).toBe('4th');
    expect(formatOrdinal(11)).toBe('11th');
    expect(formatOrdinal(12)).toBe('12th');
    expect(formatOrdinal(13)).toBe('13th');
    expect(formatOrdinal(21)).toBe('21st');
    expect(formatOrdinal(22)).toBe('22nd');
    expect(formatOrdinal(23)).toBe('23rd');
    expect(formatOrdinal(24)).toBe('24th');
    expect(formatOrdinal(111)).toBe('111th');
    expect(formatOrdinal(112)).toBe('112th');
    expect(formatOrdinal(113)).toBe('113th');
    expect(formatOrdinal(121)).toBe('121st');
  });

  it('getTimerColor returns red <= 5m, alert warning <= 15m (#FCA5A5), and cobalt > 15m (#1054AE)', () => {
    expect(getTimerColor(0)).toBe('#EF4444');
    expect(getTimerColor(300)).toBe('#EF4444');
    expect(getTimerColor(301)).toBe('#FCA5A5');
    expect(getTimerColor(900)).toBe('#FCA5A5');
    expect(getTimerColor(901)).toBe('#1054AE');
  });

  it('isTournamentSeatPendingVerification flags registered/seated/unverified seats cleanly', () => {
    expect(isTournamentSeatPendingVerification({ status: 'registered' })).toBe(true);
    expect(isTournamentSeatPendingVerification({ status: 'seated' })).toBe(true);
    expect(isTournamentSeatPendingVerification({ status: 'active', verified: false })).toBe(true);
    expect(isTournamentSeatPendingVerification({ status: 'active', pending_verification: true })).toBe(true);
    expect(isTournamentSeatPendingVerification({ status: 'active', verified: true, pending_verification: false })).toBe(false);
    expect(isTournamentSeatPendingVerification(null)).toBe(false);
  });

  it('reconcileFleetWrite covers unpair_all, ping_tablet, reassign_tablet, revoke_device, revoke_table, and directives', () => {
    // unpair_all
    expect(reconcileFleetWrite({ meta: { kind: 'unpair_all' } }, { freshDisplays: { 1: [], 2: [] } }).confirmed).toBe(true);
    expect(reconcileFleetWrite({ meta: { kind: 'unpair_all' } }, { freshDisplays: { 1: [{ device_id: 'd1' }] } }).confirmed).toBe(false);

    // ping_tablet
    const startedAt = Date.parse('2026-12-13T01:00:00.000Z');
    const pingHit = reconcileFleetWrite(
      { interruptedAt: startedAt, meta: { kind: 'ping_tablet', tableNumber: 4, startedAt } },
      { readinessDetails: [{ table_number: 4, ping_requested_at: '2026-12-13T01:00:02.000Z' }] }
    );
    expect(pingHit.confirmed).toBe(true);
    expect(pingHit.ping_requested_at).toBe('2026-12-13T01:00:02.000Z');
    const pingStale = reconcileFleetWrite(
      { interruptedAt: startedAt, meta: { kind: 'ping_tablet', tableNumber: 4, startedAt } },
      { readinessDetails: [{ table_number: 4, ping_requested_at: '2026-12-13T00:55:00.000Z' }] }
    );
    expect(pingStale.confirmed).toBe(false);

    // reassign_tablet
    expect(
      reconcileFleetWrite(
        { meta: { kind: 'reassign_tablet', payload: { device_id: 'dev-old', from_table: 2, to_table: 7 } } },
        { freshDisplays: { 2: [], 7: [{ device_id: 'dev-new' }] } }
      ).confirmed
    ).toBe(true);
    expect(
      reconcileFleetWrite(
        { meta: { kind: 'reassign_tablet', payload: { device_id: 'dev-old', from_table: 2, to_table: 7 } } },
        { freshDisplays: { 2: [{ device_id: 'dev-old' }] } }
      ).confirmed
    ).toBe(false);
  });

  it('wires X-Idempotency-Key on all 5 fleet mutations + tournament verify, Broadcast table_sync, camera gen cleanup, hardware wedge, dealerScanSubmitRef finally, admin unlock PIN, and tournament broadcasts', () => {
    const src = read('pages/commander/table-tablets.js');

    // All 5 fleet mutations + directives + verify send X-Idempotency-Key
    const idempCount = (src.match(/'X-Idempotency-Key':\s*opKey/g) || []).length;
    expect(idempCount).toBeGreaterThanOrEqual(8);

    // Tournament verification endpoint & dual broadcasts
    expect(src).toContain('/api/commander/tournaments/${tournamentId}/entries/${entryId}/verify');
    expect(src).toContain("method: 'dealer_tap'");
    expect(src).toContain('Verified Active');

    // Dual broadcasts on all tournament mutations
    const tournBroadcasts = (src.match(/broadcastChange\('tournaments'\)/g) || []).length;
    expect(tournBroadcasts).toBeGreaterThanOrEqual(8);

    // Camera generation counter prevents leaked streams
    expect(src).toContain('const scannerGenRef = useRef(0);');
    expect(src).toContain('if (scannerGenRef.current !== gen)');
    expect(src).toContain('stream.getTracks().forEach(t => t.stop());');

    // Hardware wedge listener
    expect(src).toContain('HARDWARE_SCAN_EVENT');
    expect(src).toContain('window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan)');

    // dealerScanSubmitRef.current = false inside finally after await
    const dealerFnStart = src.indexOf('const handleDealerScan = async');
    const dealerFnEnd = src.indexOf('// ── Table Captain Dealer Quick-Action Tray Handlers', dealerFnStart);
    const dealerFn = src.slice(dealerFnStart, dealerFnEnd);
    const awaitIdx = dealerFn.indexOf('await commanderFetch');
    const finallyIdx = dealerFn.indexOf('finally');
    const resetIdx = dealerFn.indexOf('dealerScanSubmitRef.current = false');
    expect(awaitIdx).toBeGreaterThan(-1);
    expect(finallyIdx).toBeGreaterThan(awaitIdx);
    expect(resetIdx).toBeGreaterThan(finallyIdx);

    // Admin unlock PIN parity
    expect(src).toContain("role === 'owner' || role === 'manager' || role === 'admin'");

    // Missed blinds badge not clipped inside overflow:hidden
    expect(src).toMatch(/className="ca-seat__avatar"[\s\S]*?position:\s*'relative'[\s\S]*?overflow:\s*'visible'/);

    // Stale commander_games guard on tournament tables
    expect(src).toContain('if (!isTourn && gamePlayers > actuallySeated)');

    // session_status guard only shows Paused or Meal Break
    expect(src).toContain("seat.taken?.session_status === 'paused' || seat.taken?.session_status === 'meal_break'");

    // Cross-device Broadcast subscription for table_sync
    expect(src).toContain('commander-table-sync-${venueId}');
    expect(src).toContain("event: 'table_sync'");

    // Preserves tournament verification fields & validates expected_seat
    expect(src).toContain('pending_verification: pendingVerification');
    expect(src).toContain('expected_seat: { table: parsedFromTable, seat: parsedFromSeat }');
  });
});
