// @vitest-environment jsdom
/**
 * Hardening Lane 3 Unit & Behavioral Test Suite:
 * Tablet, Dealer & Player Kiosk UI, Modals, Offline Queue, Kiosk Guard & Light Mode
 *
 * Permanent regression coverage for A2-C1..C5, A2-H1..H6, A1-H7, A2-M1..M6, A2-L1.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { render, fireEvent, act, cleanup } from '@testing-library/react';

globalThis.React = React;

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const {
  enqueueTabletAction,
  getPendingTabletActions,
  flushTabletOfflineQueue,
  clearTabletOfflineQueue,
} = await import('../../src/lib/commander/tabletOfflineQueue.js');

const {
  COMMANDER_HEALTH_URL,
  COMMANDER_HEALTH_SERVICE,
  extractCommanderHealthVersion,
  useTabletKioskGuard,
} = await import('../../src/lib/commander/tabletKioskGuard.js');

const {
  classifyHardwareScan,
  normalizeHardwareToken,
  isStaffBadgeScan,
  isMemberCardScan,
} = await import('../../src/lib/commander/hardwareWedge.js');

const { default: TabletBatchVerifyModal } = await import('../../src/components/commander/tablets/TabletBatchVerifyModal.jsx');
const { default: DealerChipCountModal } = await import('../../src/components/commander/tablets/DealerChipCountModal.jsx');
const { default: TabletActionModals } = await import('../../src/components/commander/tablets/TabletActionModals.jsx');
const { default: TabletFloorToolsBar } = await import('../../src/components/commander/tablet/TabletFloorToolsBar.jsx');
const { default: TabletStatusStrip } = await import('../../src/components/commander/tablets/TabletStatusStrip.jsx');
const { default: TabletWave3Overlays } = await import('../../src/components/commander/tablets/TabletWave3Overlays.jsx');
const { default: TableDirectiveModal } = await import('../../src/components/commander/tablets/TableDirectiveModal.jsx');

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe('1. A2-H1: tabletOfflineQueue.js - per-key flush lock, mid-flush merge & clear race safety', () => {
  it('serializes concurrent flushTabletOfflineQueue calls so no action is replayed twice', async () => {
    enqueueTabletAction(1996, 4, {
      actionType: 'verify',
      url: '/api/commander/tournaments/t1/entries/e1/verify',
      entryId: 'e1',
    });

    let resolveFirstFetch;
    const firstFetchDone = new Promise((resolve) => {
      resolveFirstFetch = resolve;
    });

    const calls = [];
    const fetcher = vi.fn(async (url) => {
      calls.push(url);
      if (calls.length === 1) {
        await firstFetchDone;
      }
      return { status: 503, ok: false };
    });

    const p1 = flushTabletOfflineQueue(1996, 4, fetcher);
    const p2 = flushTabletOfflineQueue(1996, 4, fetcher);

    // Wait a tick and verify only ONE fetch is in flight while locked
    await Promise.resolve();
    expect(fetcher).toHaveBeenCalledTimes(1);

    resolveFirstFetch();
    const [r1, r2] = await Promise.all([p1, p2]);

    // Item failed with 503 so it remains queued, and the concurrent call did NOT replay it twice
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(r1.kept).toBe(1);
    expect(r2.remaining).toBe(1);
    expect(getPendingTabletActions(1996, 4)).toHaveLength(1);
  });

  it('merges items enqueued mid-flush instead of clobbering localStorage', async () => {
    enqueueTabletAction(1996, 5, {
      actionType: 'verify',
      url: '/api/commander/tournaments/t1/entries/e1/verify',
      entryId: 'e1',
    });

    const fetcher = vi.fn(async (url) => {
      if (url.includes('/e1/')) {
        // Enqueue a brand-new action while e1 is mid-flight!
        enqueueTabletAction(1996, 5, {
          actionType: 'verify',
          url: '/api/commander/tournaments/t1/entries/e2/verify',
          entryId: 'e2',
        });
      }
      return { status: 200, ok: true };
    });

    const res = await flushTabletOfflineQueue(1996, 5, fetcher);
    expect(res.succeeded).toBe(1);
    expect(res.remaining).toBe(1);

    const remaining = getPendingTabletActions(1996, 5);
    expect(remaining).toHaveLength(1);
    expect(remaining[0].entryId).toBe('e2');
  });

  it('does not resurrect items when clearTabletOfflineQueue runs during an in-flight flush', async () => {
    enqueueTabletAction(1996, 6, {
      actionType: 'verify',
      url: '/api/commander/tournaments/t1/entries/e1/verify',
      entryId: 'e1',
    });

    const fetcher = vi.fn(async () => {
      // Simulate revocation wipe mid-flush
      clearTabletOfflineQueue(1996, 6);
      return { status: 503, ok: false };
    });

    const res = await flushTabletOfflineQueue(1996, 6, fetcher);
    expect(res.remaining).toBe(0);
    expect(getPendingTabletActions(1996, 6)).toEqual([]);
  });
});

describe('2. A2-H3: tabletKioskGuard.js - /api/commander/health proxy verification & wake idle reset', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('exports /api/commander/health and rejects health JSON without service === smarter-poker-commander', () => {
    expect(COMMANDER_HEALTH_URL).toBe('/api/commander/health');
    expect(COMMANDER_HEALTH_SERVICE).toBe('smarter-poker-commander');
    expect(extractCommanderHealthVersion({ service: 'smarter-poker-commander', version: 'v2.4.1' })).toBe('v2.4.1');
    expect(extractCommanderHealthVersion({ service: 'world-hub', version: 'v9.9.9' })).toBeNull();
    expect(extractCommanderHealthVersion({ version: 'v1.0.0' })).toBeNull();
    expect(extractCommanderHealthVersion(null)).toBeNull();
  });

  it('polls /api/commander/health and allows burn-in dim to re-engage after remote fleet_power_mode wake', async () => {
    const fetchMock = vi.fn(async (url) => ({
      ok: true,
      json: async () => ({
        service: 'smarter-poker-commander',
        version: 'sha-abc123',
        url,
      }),
    }));

    function GuardHarness({ powerModeCommand }) {
      const state = useTabletKioskGuard({
        tableStatus: 'available',
        playerCount: 0,
        preview: false,
        idleDimMinutes: 2,
        powerModeCommand,
        fetchImpl: fetchMock,
      });
      return React.createElement(
        'div',
        null,
        React.createElement('span', { 'data-testid': 'dimmed' }, String(state.dimmed)),
        React.createElement('span', { 'data-testid': 'boot-ver' }, String(state.bootVersion || ''))
      );
    }

    const { getByTestId, rerender } = render(React.createElement(GuardHarness, { powerModeCommand: null }));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledWith('/api/commander/health', { cache: 'no-store' });
    expect(getByTestId('boot-ver').textContent).toBe('sha-abc123');
    expect(getByTestId('dimmed').textContent).toBe('false');

    // Remote dim activates immediately
    rerender(React.createElement(GuardHarness, { powerModeCommand: { mode: 'dim', ts: Date.now() } }));
    expect(getByTestId('dimmed').textContent).toBe('true');

    // Remote wake clears dim AND resets idle timer instead of pinning wake forever
    rerender(React.createElement(GuardHarness, { powerModeCommand: { mode: 'wake', ts: Date.now() + 1 } }));
    expect(getByTestId('dimmed').textContent).toBe('false');

    // Advance 1 min: still awake
    act(() => {
      vi.advanceTimersByTime(60 * 1000);
    });
    expect(getByTestId('dimmed').textContent).toBe('false');

    // Advance past 2 min idle threshold + tick: overnight burn-in dim re-engages!
    act(() => {
      vi.advanceTimersByTime(90 * 1000);
    });
    expect(getByTestId('dimmed').textContent).toBe('true');
  });
});

describe('3. A2-H6: hardwareWedge.js - DLR-, EMP-, STAFF- badge classification', () => {
  it('classifies DLR-, EMP-, and STAFF- badges (direct, noisy, and URL-wrapped) strictly as staff_badge', () => {
    const samples = [
      ['STAFF-MM7LKZLF', 'STAFF-MM7LKZLF'],
      ['DLR-4021', 'DLR-4021'],
      ['EMP-88412', 'EMP-88412'],
      ['?dlr-4021?', 'DLR-4021'],
      ['\x02emp-991a\x03', 'EMP-991a'],
      ['https://smarter.poker/commander/check-in/DLR-9012', 'DLR-9012'],
      ['https://smarter.poker/commander/staff?code=EMP-5511', 'EMP-5511'],
    ];

    for (const [raw, expectedCode] of samples) {
      const parsed = classifyHardwareScan(raw);
      expect(parsed.kind, `raw=${raw}`).toBe('staff_badge');
      expect(parsed.code, `raw=${raw}`).toBe(expectedCode);
      expect(isStaffBadgeScan(parsed), `raw=${raw}`).toBe(true);
      expect(isMemberCardScan(parsed), `raw=${raw}`).toBe(false);
    }

    // Member cards remain member_card with original lowercase hex preserved
    const member = classifyHardwareScan('CMD-1996-ab12Cd34');
    expect(member.kind).toBe('member_card');
    expect(member.code).toBe('CMD-1996-ab12Cd34');
    expect(isMemberCardScan(member)).toBe(true);
    expect(isStaffBadgeScan(member)).toBe(false);
    expect(normalizeHardwareToken('dlr-ab12')).toBe('DLR-ab12');
    expect(normalizeHardwareToken('emp-cd34')).toBe('EMP-cd34');
  });
});

describe('4. A2-C2: TabletBatchVerifyModal preserves dealer checkboxes across 1Hz / 10s prop refreshes', () => {
  it('keeps toggled Absent/Present choices when players prop refreshes while open, adds new seats, prunes removed seats, and resets on reopen', () => {
    const initialPlayers = [
      { entry_id: 'e1', seat_number: 1, player_name: 'Alice Ace', pending_verification: true, verified: false },
      { entry_id: 'e2', seat_number: 2, player_name: 'Bob Bluff', pending_verification: true, verified: false },
      { entry_id: 'e3', seat_number: 3, player_name: 'Cara Call', pending_verification: true, verified: false },
    ];

    const { getByLabelText, queryByLabelText, rerender } = render(
      React.createElement(TabletBatchVerifyModal, {
        open: true,
        onClose: vi.fn(),
        tournamentId: 't1',
        tournamentName: 'Main Event',
        tableNumber: 4,
        venueId: 1996,
        players: initialPlayers,
      })
    );

    const row2Btn = getByLabelText(/Seat 2 Bob Bluff/);
    expect(row2Btn.getAttribute('aria-pressed')).toBe('true');

    // Dealer marks Seat 2 Absent
    fireEvent.click(row2Btn);
    expect(getByLabelText(/Seat 2 Bob Bluff/).getAttribute('aria-pressed')).toBe('false');

    // Simulate 1Hz / 10s parent refresh with brand-new player objects, Seat 3 verified/removed, Seat 4 arrived
    const refreshedPlayers = [
      { entry_id: 'e1', seat_number: 1, player_name: 'Alice Ace', pending_verification: true, verified: false },
      { entry_id: 'e2', seat_number: 2, player_name: 'Bob Bluff', pending_verification: true, verified: false },
      { entry_id: 'e4', seat_number: 4, player_name: 'Dan Deal', incoming_move: true, verified: false },
    ];

    rerender(
      React.createElement(TabletBatchVerifyModal, {
        open: true,
        onClose: vi.fn(),
        tournamentId: 't1',
        tournamentName: 'Main Event',
        tableNumber: 4,
        venueId: 1996,
        players: refreshedPlayers,
      })
    );

    // Seat 2 MUST stay Absent! Seat 4 added as Present, Seat 3 pruned.
    expect(getByLabelText(/Seat 2 Bob Bluff/).getAttribute('aria-pressed')).toBe('false');
    expect(getByLabelText(/Seat 1 Alice Ace/).getAttribute('aria-pressed')).toBe('true');
    expect(getByLabelText(/Seat 4 Dan Deal/).getAttribute('aria-pressed')).toBe('true');
    expect(queryByLabelText(/Seat 3 Cara Call/)).toBeNull();

    // Close and reopen resets selections cleanly to defaults
    rerender(
      React.createElement(TabletBatchVerifyModal, {
        open: false,
        onClose: vi.fn(),
        tournamentId: 't1',
        tournamentName: 'Main Event',
        tableNumber: 4,
        venueId: 1996,
        players: refreshedPlayers,
      })
    );
    rerender(
      React.createElement(TabletBatchVerifyModal, {
        open: true,
        onClose: vi.fn(),
        tournamentId: 't1',
        tournamentName: 'Main Event',
        tableNumber: 4,
        venueId: 1996,
        players: refreshedPlayers,
      })
    );
    expect(getByLabelText(/Seat 2 Bob Bluff/).getAttribute('aria-pressed')).toBe('true');
  });

  it('dealer/[tableNumber].js passes seatedPlayers (NOT 1Hz displayPlayers) to TabletBatchVerifyModal and DealerChipCountModal', () => {
    const dealerSrc = read('pages/commander/dealer/[tableNumber].js');
    const batchIdx = dealerSrc.indexOf('<TabletBatchVerifyModal');
    const batchSlice = dealerSrc.slice(batchIdx, batchIdx + 450);
    expect(batchSlice).toContain('players={seatedPlayers}');
    expect(batchSlice).not.toContain('players={displayPlayers}');

    const chipIdx = dealerSrc.indexOf('<DealerChipCountModal');
    const chipSlice = dealerSrc.slice(chipIdx, chipIdx + 450);
    expect(chipSlice).toContain('players={seatedPlayers}');
    expect(chipSlice).not.toContain('players={displayPlayers}');
  });
});

describe('5. A2-M2/M6: DealerChipCountModal clamps seatIdx when seatedPlayers shrinks while open', () => {
  it('keeps the original count on refresh and clears a draft if another entry takes that seat', async () => {
    const fetchFn = vi.fn(async () => ({
      ok: false, status: 409, json: async () => ({ success: false, error: { message: 'Stack Changed' } }),
    }));
    const onSaved = vi.fn();
    const editor = (entry, chips) => React.createElement(DealerChipCountModal, {
      open: true, tournamentId: 't1', tableNumber: 2, fetchFn, onSaved,
      players: [{ entry_id: entry, seat_number: 1, player_name: entry, current_chips: chips }],
    });
    const { getByText, getByTestId, rerender } = render(editor('first', 15000));
    fireEvent.click(getByText('Clear'));
    fireEvent.click(getByText('5'));
    fireEvent.click(getByText('000'));
    rerender(editor('first', 17000));
    expect(getByTestId('chip-count-draft-value').textContent).toBe('5,000');
    await act(async () => { fireEvent.click(getByText('Save & Finish')); });
    expect(JSON.parse(fetchFn.mock.calls[0][1].body)).toEqual({ chips: 5000, expected_chips: 15000 });
    expect(onSaved).not.toHaveBeenCalled();
    expect(getByText('Stack Changed')).toBeTruthy();
    rerender(editor('second', 24000));
    expect(getByTestId('chip-count-draft-value').textContent).toBe('24,000');
  });

  it('ignores a late success for a player who has since left the lineup', async () => {
    let complete;
    const fetchFn = () => new Promise(resolve => { complete = resolve; });
    const onClose = vi.fn();
    const editor = (entry, chips) => React.createElement(DealerChipCountModal, {
      open: true, tournamentId: 't1', tableNumber: 2, fetchFn, onClose,
      players: [{ entry_id: entry, seat_number: 1, player_name: entry, current_chips: chips }],
    });
    const { getByText, getByTestId, rerender } = render(editor('first', 15000));
    fireEvent.click(getByText('Save & Finish'));
    rerender(editor('second', 24000));
    await act(async () => { complete({ ok: true, json: async () => ({ success: true }) }); });
    expect(onClose).not.toHaveBeenCalled();
    expect(getByTestId('chip-count-draft-value').textContent).toBe('24,000');
  });

  it('never goes blank when seated players shrink below current seatIdx', () => {
    const threePlayers = [
      { entry_id: 'e1', seat_number: 1, player_name: 'Alice Ace', current_chips: 20000 },
      { entry_id: 'e2', seat_number: 2, player_name: 'Bob Bluff', current_chips: 30000 },
      { entry_id: 'e3', seat_number: 3, player_name: 'Cara Call', current_chips: 40000 },
    ];

    const { getByText, rerender } = render(
      React.createElement(DealerChipCountModal, {
        open: true,
        onClose: vi.fn(),
        tournamentId: 't1',
        tableNumber: 2,
        players: threePlayers,
      })
    );

    // Select Seat 3 (index 2)
    fireEvent.click(getByText('S3'));
    expect(getByText(/Seat 3 · Cara Call/)).toBeTruthy();

    // Shrink players down to only Seat 1 while modal stays open
    rerender(
      React.createElement(DealerChipCountModal, {
        open: true,
        onClose: vi.fn(),
        tournamentId: 't1',
        tableNumber: 2,
        players: [threePlayers[0]],
      })
    );

    // Keypad stays visible and clamped cleanly to Seat 1
    expect(getByText(/Seat 1 · Alice Ace/)).toBeTruthy();
    expect(getByText('K (x1,000)')).toBeTruthy();
  });
});

describe('6. A2-C1, A2-M3, A2-M4: TabletActionModals PIN zIndex 70, Audit heading & 44px controls', () => {
  it('renders PIN modal at zIndex 70 (above revoked 55 / Wave 3 50) with Audit heading for pinPurpose=audit', () => {
    const { getByTestId, getByText } = render(
      React.createElement(TabletActionModals, {
        tableNum: 4,
        maxSeats: 9,
        data: { access: 'device', pairing_label: 'T4' },
        preview: false,
        now: Date.now(),
        formatTime: (s) => `${s}s`,
        seatTimerPresets: [],
        seatTimers: {},
        activeSeatModal: null,
        setActiveSeatModal: vi.fn(),
        startSeatTimer: vi.fn(),
        clearSeatTimer: vi.fn(),
        callFloorToPickUp: vi.fn(),
        pickupCallSeat: null,
        printingSlip: false,
        handlePrintSeatSlip: vi.fn(),
        verifyTournamentPlayer: vi.fn(),
        verifyingEntryId: '',
        serviceOpen: false,
        setServiceOpen: vi.fn(),
        serviceType: 'food',
        setServiceType: vi.fn(),
        serviceSeat: '',
        setServiceSeat: vi.fn(),
        serviceNotes: '',
        setServiceNotes: vi.fn(),
        serviceBusy: false,
        submitServiceRequest: vi.fn(),
        pinOpen: true,
        setPinOpen: vi.fn(),
        pinPurpose: 'audit',
        pinValue: '1234',
        setPinValue: vi.fn(),
        pinError: '',
        setPinError: vi.fn(),
        pinBusy: false,
        verifyPinAndSwitch: vi.fn(),
      })
    );

    const modal = getByTestId('tablet-pin-modal');
    expect(Number(modal.style.zIndex)).toBe(70);
    expect(Number(modal.style.zIndex)).toBeGreaterThan(55);
    expect(getByText('Verify Staff PIN For Table Audit')).toBeTruthy();
    expect(getByText('Unlock')).toBeTruthy();
  });
});

describe('7. A2-C4: TabletFloorToolsBar scannerEnabled prop prevents background wedge collisions', () => {
  it('suppresses background card wedge capture when scannerEnabled is false and enables it when true', () => {
    const onCardScanned = vi.fn();

    const { rerender } = render(
      React.createElement(TabletFloorToolsBar, {
        venueId: 1996,
        tableNumber: 4,
        maxSeats: 9,
        sessions: [],
        onCardScanned,
        scannerEnabled: false,
      })
    );

    // Simulate fast keyboard wedge scan while a modal is open (scannerEnabled=false)
    for (const ch of 'CMD-1996-ab12cd34') {
      fireEvent.keyDown(window, { key: ch });
    }
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onCardScanned).not.toHaveBeenCalled();

    // Re-enable scanner when modal closes
    rerender(
      React.createElement(TabletFloorToolsBar, {
        venueId: 1996,
        tableNumber: 4,
        maxSeats: 9,
        sessions: [],
        onCardScanned,
        scannerEnabled: true,
      })
    );

    for (const ch of 'CMD-1996-ab12cd34') {
      fireEvent.keyDown(window, { key: ch });
    }
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onCardScanned).toHaveBeenCalledTimes(1);
    expect(onCardScanned.mock.calls[0][0]).toMatchObject({ valid: true, value: 'CMD-1996-ab12cd34' });
  });

  it('/tablet/[tableNumber].js passes modal-guarded scannerEnabled to TabletFloorToolsBar', () => {
    const tabletSrc = read('pages/commander/tablet/[tableNumber].js');
    expect(tabletSrc).toContain('const anyModalOpen = Boolean(');
    expect(tabletSrc).toContain('scannerEnabled={!preview && !anyModalOpen}');
  });
});

describe('8. A2-H2, A2-M4, A2-M5, A2-H6: Light-mode dark-surface opt-outs, contrast, touch targets & Dealer Push-In banner', () => {
  it('marks dark dim and revoked overlays with data-dark-surface=true and keeps icon strokes currentColor', () => {
    const { getByTestId: getStrip } = render(
      React.createElement(TabletStatusStrip, {
        mode: 'overlays',
        tableNum: 4,
        venueName: 'Test Club',
        preview: false,
        nowMs: Date.now(),
        remoteRevoked: { reason: 'Unpaired', reassignedToTable: 7 },
        onOpenManagerPin: vi.fn(),
        onRePairTablet: vi.fn(),
      })
    );
    const remoteOverlay = getStrip('tablet-remote-revoked-screen');
    expect(remoteOverlay.getAttribute('data-dark-surface')).toBe('true');
    expect(remoteOverlay.style.position).toBe('fixed');

    cleanup();

    const { getByTestId: getDim } = render(
      React.createElement(TabletStatusStrip, {
        mode: 'overlays',
        tableNum: 4,
        venueName: 'Test Club',
        preview: false,
        nowMs: Date.now(),
        tableStatus: 'available',
        playerCount: 0,
        powerModeCommand: { mode: 'dim', ts: Date.now() },
      })
    );
    const dimOverlay = getDim('tablet-kiosk-dim-overlay');
    expect(dimOverlay.getAttribute('data-dark-surface')).toBe('true');
    expect(dimOverlay.style.position).toBe('fixed');

    cleanup();

    const { getByTestId: getW3 } = render(
      React.createElement(TabletWave3Overlays, {
        mode: 'modals',
        tableNum: 4,
        preview: false,
        pingActive: true,
        onDismissPing: vi.fn(),
        revokedState: { revoked: true, reason: 'Revoked', reassignedToTable: null },
        onRePairTablet: vi.fn(),
        onOpenPairPin: vi.fn(),
      })
    );
    expect(getW3('tablet-ping-modal').getAttribute('data-dark-surface')).toBe('true');
    expect(getW3('tablet-revoked-screen').getAttribute('data-dark-surface')).toBe('true');
  });

  it('fixes TableDirectiveModal pending badge contrast (#F2F7FF frost on dark navy, zero baby blue) and currentColor icon', () => {
    const src = read('src/components/commander/tablets/TableDirectiveModal.jsx');
    expect(src).toContain("color: '#F2F7FF'");
    expect(src).not.toContain("color: isAcked ? '#F2F7FF' : '#1054AE'");
    expect(src).not.toContain('#93C5FD');
    expect(src).toContain('color="currentColor"');
  });

  it('TabletSeatScanModal shows Dealer Push-In banner for dealer badges and guards WakeLock sentinel with monotonic token', () => {
    const src = read('src/components/commander/tablets/TabletSeatScanModal.jsx');
    expect(src).toContain('Dealer Push-In: ${seatedBanner.playerName}');
    expect(src).toContain('wakeLockReqIdRef');
    expect(src).toContain('data-camera-scanner="true"');
  });
});

describe('9. Cross-page hardening contracts across /tablet, /dealer, and /player', () => {
  const tablet = read('pages/commander/tablet/[tableNumber].js');
  const dealer = read('pages/commander/dealer/[tableNumber].js');
  const player = read('pages/commander/player/[tableNumber].js');

  it('A2-C1: preserves non-PII lastKnownVenueIdRef across wipes, raises PIN modal zIndex to 70, and supports in-place /player pair PIN recovery', () => {
    for (const [name, src] of [['tablet', tablet], ['dealer', dealer], ['player', player]]) {
      expect(src, name).toContain('lastKnownVenueIdRef');
    }
    expect(dealer).toContain('data-testid="dealer-pin-modal" style={{ zIndex: 100010 }}');
    expect(player).toContain('data-testid="player-pin-modal"');
    expect(player).toContain('zIndex: 70');

    // /player in-place pair PIN recovery re-mints token without redirecting to /dealer
    const pPinStart = player.indexOf('const handleVerifyDealerPin');
    const pPinEnd = player.indexOf('const goFullscreen');
    const pPinBlock = player.slice(pPinStart, pPinEnd);
    expect(pPinBlock).toContain("if (pinPurpose === 'pair')");
    expect(pPinBlock).toContain('pairDevice(');
    expect(pPinBlock.indexOf("if (pinPurpose === 'pair')")).toBeLessThan(
      pPinBlock.indexOf('router.push(`/commander/dealer/${tableNumber}`)')
    );
  });

  it('A2-C3: wires zero-PII wipe into BOTH Realtime device_revoked AND every HTTP 401/403 onRevoked poll/action path', () => {
    // /tablet: fetchData, buildGuardedFetch (used by acknowledgeDirective & submitServiceRequest), and Realtime
    expect(tablet).toContain('wipeLocalTabletStateRef.current?.({ setRemoteBanner: false })');
    const tAckStart = tablet.indexOf('const acknowledgeDirective = useCallback');
    const tAckEnd = tablet.indexOf('const handleSeatHoldAction = useCallback');
    const tAckBlock = tablet.slice(tAckStart, tAckEnd);
    expect(tAckBlock).toContain('buildGuardedFetch()');

    // /dealer: createDealerFetch, fetchTabletSync, acknowledgeDirective, and Realtime
    expect(dealer).toContain('const wipeLocalDealerState = useCallback');
    const dAckStart = dealer.indexOf('const acknowledgeDirective = useCallback');
    const dAckEnd = dealer.indexOf('const seatTimerStorageKey');
    const dAckBlock = dealer.slice(dAckStart, dAckEnd);
    expect(dAckBlock).toContain('wipeLocalDealerStateRef.current?.()');
    const dSyncStart = dealer.indexOf('const fetchTabletSync = useCallback');
    const dSyncEnd = dealer.indexOf('const fetchTableRef = useRef');
    const dSyncBlock = dealer.slice(dSyncStart, dSyncEnd);
    expect(dSyncBlock).toContain('wipeLocalDealerStateRef.current?.()');

    // /player: wipeLocalPlayerState wired into fetchData onRevoked, submitServiceRequest onRevoked, and Realtime
    expect(player).toContain('const wipeLocalPlayerState = useCallback');
    expect(player.match(/wipeLocalPlayerStateRef\.current\?\.\(/g)?.length || 0).toBeGreaterThanOrEqual(4);
  });

  it('A2-C5: wires live telemetry collection (collectTabletTelemetry + appendTelemetryQueryParams) into ALL 3 tablet pages', () => {
    expect(tablet).toContain('collectTabletTelemetry');
    expect(tablet).toContain('appendTelemetryQueryParams');
    expect(dealer).toContain('collectTabletTelemetry');
    expect(dealer).toContain('appendTelemetryQueryParams');
    expect(dealer).toContain('buildTelemetryHeaders');
    expect(player).toContain('collectTabletTelemetry');
    expect(player).toContain('appendTelemetryQueryParams');
    expect(player).toContain('buildTelemetryHeaders');
  });

  it('A2-H1 & A2-H5: /tablet flushes offline queue when venueId resolves, and all 3 pages wait for first payload before locking default_tablet_language', () => {
    expect(tablet).toContain('[tableNumber, venueId, preview, refreshOfflineQueueState, flushScopedOfflineQueue]');

    for (const [name, src] of [['tablet', tablet], ['dealer', dealer], ['player', player]]) {
      expect(src, name).toContain("window.localStorage.getItem('commander_tablet_lang')");
    }
    expect(tablet).toContain('if (!data) return;');
    expect(dealer).toContain('if (tabletOps === null) return;');
    expect(player).toContain('if (tabletOps === null) return;');
  });

  it('A2-H6, A1-H7, A2-H4, A2-M1..M6, A2-L1: ?pair= on /dealer & /player, AuditDrawer & background dealer badge on /dealer, verified merge & Staff PIN prompt, leak guards & /player tournament Realtime', () => {
    // ?pair= redemption on /dealer and /player
    expect(dealer).toContain("action: 'redeem_pairing_code'");
    expect(dealer).toContain('storeDeviceCredential');
    expect(player).toContain("action: 'redeem_pairing_code'");
    expect(player).toContain('storeDeviceCredential');

    // /dealer lazy TabletAuditDrawer & modal-guarded background dealer push-in
    expect(dealer).toContain('TabletAuditDrawer');
    expect(dealer).toContain('/api/commander/tables/dealer-scan');
    expect(dealer).toContain('anyDealerModalOpenRef');

    // A1-H7 & A2-H4: tournament scan-in toast checks already_registered === false || action === registered_and_seated;
    // fetchTabletSync trusts server verified; device-only staff actions prompt Staff PIN
    expect(dealer).toContain("d.already_registered === false || d.action === 'registered_and_seated'");
    expect(dealer).toContain('match.verified !== undefined ? Boolean(match.verified) : existing.verified');
    expect(dealer).toContain('maybePromptStaffPinOnAuthError');

    // A2-M1, A2-M5, A2-L1 on /dealer
    expect(dealer).toContain('cameraGenRef');
    expect(dealer).toContain('floorRequestTimerRef');
    const dimIdx = dealer.indexOf('data-testid="dealer-kiosk-dim-overlay"');
    const dimSlice = dealer.slice(dimIdx, dimIdx + 350);
    expect(dimSlice).toContain('data-dark-surface="true"');
    expect(dimSlice).toContain("position: 'fixed'");
    expect(dimSlice).not.toContain("position: 'absolute'");

    // A2-M2, A2-M6, A2-H2 on /player
    expect(player).toContain('wakeLockReqIdRef');
    expect(player).toContain("table: 'commander_tournament_entries'");
    expect(player).toContain("table: 'commander_tournaments'");
    expect(player.match(/data-dark-surface="true"/g)?.length || 0).toBeGreaterThanOrEqual(2);
  });

  it('MEDIUM-1 & MEDIUM-2 & LOW-4: revoked lockout never auto-dismisses on public 200 polls, clears pending offline queues, and /dealer PIN modal sits above SatinDialog scrim', () => {
    const tablet = read('pages/commander/tablet/[tableNumber].js');
    const dealer = read('pages/commander/dealer/[tableNumber].js');
    const player = read('pages/commander/player/[tableNumber].js');

    // MEDIUM-1: all 3 pages hold synchronous lockout ref and refuse to clear revoked lockout on public 200 polls
    expect(tablet).toContain('if (!preview && isRevokedRef.current && !getDeviceCredential(credentialVenue, tableNumber))');
    expect(tablet).toContain("if (!preview && isRevokedRef.current && d.access === 'public')");
    expect(tablet).toContain("if (d.access === 'device' || d.access === 'staff')");

    expect(player).toContain('if (isRevokedRef.current && !getDeviceCredential(vid, tableNumber))');
    expect(player).toContain("if (isRevokedRef.current && d.access === 'public')");
    expect(player).toContain("if (d.access === 'device' || d.access === 'staff')");

    expect(dealer).toContain("if (!isPreview && (revokedSyncRef.current || revokedStateRef.current?.revoked) && d.access === 'public')");
    expect(dealer).toContain("if (d.access === 'device' || d.access === 'staff')");

    // LOW-4: all 3 pages wipe commander_pending_actions_v1 and legacy offlineQueue on revocation
    for (const src of [tablet, dealer, player]) {
      expect(
        src.includes("k.startsWith('commander_pending_actions_v1')")
        || (src.includes("k === 'commander_pending_actions_v1'") && src.includes("k.startsWith('commander_pending_actions_v1:')"))
      ).toBe(true);
      expect(src).toContain('clearOfflineQueue');
    }

    // MEDIUM-2: /dealer SatinDialog yields while pinModalOpen is true, and PIN modal zIndex exceeds .cmd-satin-scrim (99999)
    expect(dealer).toContain('{revokedState.revoked && !isPreview && !pinModalOpen && (');
    expect(dealer).toContain('data-testid="dealer-pin-modal" style={{ zIndex: 100010 }}');
  });
});
