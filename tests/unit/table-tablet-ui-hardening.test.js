/**
 * Lane 2 Hardening & Wiring Test Suite:
 * Table Tablets, Dealer Tablet, Player Display, QR Scan-In & Tournament Verification
 *
 * Covers:
 *  1. `tabletBroadcastClient.js` realtime broadcast filtering, 200ms debounce, and clean unmount
 *  2. `useCardWedgeScanner.js` original-case preservation for CMD-/STAFF-/MBR-/SP- tokens
 *  3. `TabletQrSeatModal.jsx` SSR rendering, outcome labeling, 4 scan inputs, and safe error handling
 *  4. `TabletActionModals.jsx` null-safe status replaceAll, responsive grid, and Verify Player Active CTA
 *  5. `TabletFloorToolsBar.jsx` & `TableConciergeQueuePanel.jsx` paired device auth, apiError(), dynamic seats
 *  6. `pages/commander/tablet/[tableNumber].js` verification UX, lazy QR modal, PIN handoff & audited bug fixes
 *  7. `pages/commander/dealer/[tableNumber].js` verification UX, tournament QR scan-in & all audited bug fixes
 *  8. `pages/commander/player/[tableNumber].js` PIN handoff, tournament chips/verification & visibility throttling
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

globalThis.React = React;

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const {
  subscribeTableSync,
  matchesTableSyncPayload,
  tableSyncChannelName,
  TABLE_SYNC_EVENT,
} = await import('../../src/lib/commander/tabletBroadcastClient.js');
const { parseCardWedgeInput } = await import('../../src/lib/commander/useCardWedgeScanner.js');
const {
  default: TabletQrSeatModal,
  resolveScanInOutcomeLabel,
} = await import('../../src/components/commander/tablets/TabletQrSeatModal.jsx');
const { default: TabletActionModals } = await import('../../src/components/commander/tablets/TabletActionModals.jsx');
const { default: TabletFloorToolsBar } = await import('../../src/components/commander/tablet/TabletFloorToolsBar.jsx');

describe('1. tabletBroadcastClient.js — Realtime Broadcast subscription, filtering & cleanup', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns safe no-op unsubscribe when supabase or venueId is missing', () => {
    const unsub1 = subscribeTableSync(null, 42, 3, vi.fn());
    const unsub2 = subscribeTableSync({ channel: vi.fn() }, '', 3, vi.fn());
    const unsub3 = subscribeTableSync({ channel: vi.fn() }, 42, 3, null);
    expect(() => unsub1()).not.toThrow();
    expect(() => unsub2()).not.toThrow();
    expect(() => unsub3()).not.toThrow();
  });

  it('subscribes to commander-table-sync-${venueId}, filters by table_number, debounces 200ms, and cleans up via removeChannel', () => {
    let broadcastHandler = null;
    const mockChannel = {
      on: vi.fn((kind, filter, cb) => {
        if (kind === 'broadcast' && filter?.event === TABLE_SYNC_EVENT) {
          broadcastHandler = cb;
        }
        return mockChannel;
      }),
      subscribe: vi.fn(() => mockChannel),
    };
    const mockSupabase = {
      channel: vi.fn(() => mockChannel),
      removeChannel: vi.fn(),
    };

    const onEvent = vi.fn();
    const unsub = subscribeTableSync(mockSupabase, 77, 5, onEvent);

    expect(mockSupabase.channel).toHaveBeenCalledWith(tableSyncChannelName(77));
    expect(mockSupabase.channel).toHaveBeenCalledWith('commander-table-sync-77');
    expect(mockChannel.on).toHaveBeenCalledWith('broadcast', { event: 'table_sync' }, expect.any(Function));
    expect(mockChannel.subscribe).toHaveBeenCalledTimes(1);

    // Other table events must be ignored
    broadcastHandler({ payload: { venue_id: 77, table_number: 9, reason: 'seat_other' } });
    vi.advanceTimersByTime(250);
    expect(onEvent).not.toHaveBeenCalled();

    // Burst of matching table events coalesces into a single debounced call after 200ms
    broadcastHandler({ payload: { venue_id: 77, table_number: 5, reason: 'first' } });
    vi.advanceTimersByTime(100);
    broadcastHandler({ payload: { venue_id: 77, table_number: '5', reason: 'second' } });
    vi.advanceTimersByTime(199);
    expect(onEvent).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ reason: 'second' }));

    // Venue-wide event (table_number: null) matches every table
    broadcastHandler({ payload: { venue_id: 77, table_number: null, reason: 'venue_wide' } });
    vi.advanceTimersByTime(200);
    expect(onEvent).toHaveBeenCalledTimes(2);
    expect(onEvent).toHaveBeenLastCalledWith(expect.objectContaining({ reason: 'venue_wide' }));

    // Unsubscribe cancels pending debounce timer and calls removeChannel
    broadcastHandler({ payload: { venue_id: 77, table_number: 5, reason: 'after_unsub' } });
    unsub();
    vi.advanceTimersByTime(300);
    expect(onEvent).toHaveBeenCalledTimes(2);
    expect(mockSupabase.removeChannel).toHaveBeenCalledWith(mockChannel);

    // Pure matcher sanity
    expect(matchesTableSyncPayload({ table_number: null }, 5)).toBe(true);
    expect(matchesTableSyncPayload({ table_number: 5 }, '5')).toBe(true);
    expect(matchesTableSyncPayload({ table_number: 4 }, 5)).toBe(false);
  });
});

describe('2. useCardWedgeScanner.js — Case preservation for QR tokens', () => {
  it('preserves original case for CMD-, STAFF-, MBR-, and SP- tokens while keeping MEM- uppercase', () => {
    expect(parseCardWedgeInput('CMD-1996-ab12Cd34')).toMatchObject({
      valid: true,
      kind: 'member_code',
      value: 'CMD-1996-ab12Cd34',
    });
    expect(parseCardWedgeInput('STAFF-42-xYz987')).toMatchObject({
      valid: true,
      kind: 'member_code',
      value: 'STAFF-42-xYz987',
    });
    expect(parseCardWedgeInput('MBR-101-kLmNoP')).toMatchObject({
      valid: true,
      kind: 'member_code',
      value: 'MBR-101-kLmNoP',
    });
    expect(parseCardWedgeInput('SP-88-aBcDeF')).toMatchObject({
      valid: true,
      kind: 'member_code',
      value: 'SP-88-aBcDeF',
    });
    expect(parseCardWedgeInput('mem-9001')).toMatchObject({
      valid: true,
      kind: 'member_code',
      value: 'MEM-9001',
    });
  });
});

describe('3. TabletQrSeatModal.jsx — Unified Cash & Tournament QR scan-in modal', () => {
  it('renders accessible SatinDialog in Cash and Tournament modes with Satin controls and all 4 scan methods wired', () => {
    const cashHtml = renderToStaticMarkup(
      React.createElement(TabletQrSeatModal, {
        open: true,
        mode: 'cash',
        tableNumber: 4,
        seatNumber: 3,
        maxSeats: 9,
        occupiedSeats: [1, 2],
        venueId: 77,
        onClose: () => {},
      })
    );
    expect(cashHtml).toContain('data-satin-dialog="tablet-qr-seat"');
    expect(cashHtml).toContain('Scan Player QR - Seat &amp; Start Cash Session');
    expect(cashHtml).toContain('Open Camera Scanner');
    expect(cashHtml).toContain('Manual Member / QR Code');
    expect(cashHtml).toContain('Seat Player');
    expect(cashHtml).toContain('cmd-satin-btn');

    const tournHtml = renderToStaticMarkup(
      React.createElement(TabletQrSeatModal, {
        open: true,
        mode: 'tournament',
        tableNumber: 7,
        seatNumber: 5,
        maxSeats: 9,
        occupiedSeats: [1],
        venueId: 77,
        tournamentName: 'Sunday Main Event',
        onClose: () => {},
      })
    );
    expect(tournHtml).toContain('Verify Player');
    expect(tournHtml).toContain('Sunday Main Event');
    expect(tournHtml).not.toContain('Register');

    expect(resolveScanInOutcomeLabel('tournament', {})).toBe('Registered & Verified');
    expect(resolveScanInOutcomeLabel('tournament', { already_registered: true })).toBe('Verified Active');
    expect(resolveScanInOutcomeLabel('cash', {})).toBe('Seated');

    const modalSrc = read('src/components/commander/tablets/TabletQrSeatModal.jsx');
    expect(modalSrc).toContain('/api/commander/dealer/player-scan-in');
    expect(modalSrc).toContain('X-Idempotency-Key');
    expect(modalSrc).toContain('HARDWARE_SCAN_EVENT');
    expect(modalSrc).toContain('isWebNfcSupported');
    expect(modalSrc).toContain('registerQrFallback');
    expect(modalSrc).toContain('decodeQrFromSource');
    expect(modalSrc).toContain('facingMode');
    expect(modalSrc).toContain('apiError(');
    expect(modalSrc).toContain('track.stop()');
  });
});

describe('4. Shared Tablet Components — TabletActionModals, TabletFloorToolsBar & TableConciergeQueuePanel', () => {
  it('TabletActionModals renders Verify Player Active SatinButton for unverified tournament seats and safely handles missing status', () => {
    const html = renderToStaticMarkup(
      React.createElement(TabletActionModals, {
        tableNum: 3,
        maxSeats: 9,
        data: {
          access: 'device',
          pairing_label: 'T3',
          floor_call: { status: null },
          recent_service_requests: [{ id: 'r1', request_type: 'food', status: 'in_progress_now', created_at: '2026-12-13T00:00:00Z' }],
        },
        preview: false,
        now: Date.now(),
        formatTime: (s) => `${s}s`,
        seatTimerPresets: [{ kind: 'tmw', label: 'Away / TMW (15m)', shortLabel: 'TMW', durationSec: 900 }],
        seatTimers: {},
        activeSeatModal: {
          number: 2,
          player: {
            entry_id: 'ent-1',
            player_name: 'Jordan Ace',
            is_tournament_player: true,
            pending_verification: true,
            verified: false,
          },
        },
        setActiveSeatModal: () => {},
        startSeatTimer: () => {},
        clearSeatTimer: () => {},
        callFloorToPickUp: () => {},
        pickupCallSeat: null,
        printingSlip: false,
        handlePrintSeatSlip: () => {},
        verifyTournamentPlayer: () => {},
        verifyingEntryId: '',
        serviceOpen: true,
        setServiceOpen: () => {},
        serviceType: 'food',
        setServiceType: () => {},
        serviceSeat: '',
        setServiceSeat: () => {},
        serviceNotes: '',
        setServiceNotes: () => {},
        serviceBusy: false,
        submitServiceRequest: () => {},
        pinOpen: false,
        setPinOpen: () => {},
        pinPurpose: 'dealer',
        pinValue: '',
        setPinValue: () => {},
        pinError: '',
        setPinError: () => {},
        pinBusy: false,
        verifyPinAndSwitch: () => {},
      })
    );
    expect(html).toContain('Receipt Or ID Checked');
    expect(html).toContain('cmd-satin-btn');
    expect(html).toContain('in progress now');

    const src = read('src/components/commander/tablets/TabletActionModals.jsx');
    expect(src).toContain(".replaceAll('_', ' ')");
    expect(src).toContain('repeat(auto-fit, minmax(110px, 1fr))');
  });

  it('TabletFloorToolsBar supports paired deviceCredentialFetch for seat-change, staff-only +1h top-up gated on hasStaffSession, safe apiError(), dynamic maxSeats, and onCardScanned', () => {
    const html6 = renderToStaticMarkup(
      React.createElement(TabletFloorToolsBar, {
        venueId: 77,
        tableNumber: 2,
        maxSeats: 6,
        sessions: [{ id: 's1', seat_number: 1, player_name: 'Sam', time_remaining: 60 }],
        onCardScanned: () => {},
      })
    );
    expect(html6).toContain('RFID / Card Wedge Ready');
    expect(html6).not.toContain('+1h');

    const src = read('src/components/commander/tablet/TabletFloorToolsBar.jsx');
    expect(src).toContain('deviceCredentialFetch');
    expect(src).toContain('apiError(');
    expect(src).toContain('maxSeats = 9');
    expect(src).toContain('End Seats (1 / {seatCount})');
    expect(src).not.toContain('setFeedback(j?.error');
    expect(src).not.toContain('setFeedback(json?.error');
    // Finding 1: +1h financial time top-up is strictly staff-only
    expect(src).toContain('const [hasStaffSession, setHasStaffSession] = useState(false)');
    expect(src).toContain('setHasStaffSession(Boolean(getStaffSession()))');
    expect(src).toContain('{hasStaffSession && alert.session_id &&');
    const topUpStart = src.indexOf('const handleQuickTopUp');
    const topUpEnd = src.indexOf('const handleSubmitSeatChange');
    const topUpBlock = src.slice(topUpStart, topUpEnd);
    expect(topUpBlock).toContain('commanderFetch(`/api/commander/dealer/sessions/${encodeURIComponent(sessionId)}/add-time`');
    expect(topUpBlock).not.toContain('resolveFetch()');
  });

  it('TableConciergeQueuePanel attaches deviceCredentialFetch on GET and uses staff-only commanderFetch directly on PATCH', () => {
    const src = read('src/components/commander/floor/TableConciergeQueuePanel.jsx');
    expect(src).toContain('deviceCredentialFetch');
    expect(src).toContain('deviceCredentialFetch(venueId, tableNumber)');
    expect(src).toContain("commanderFetch('/api/commander/player/table-concierge'");
    expect(src).toContain('Staff Sign-In Required To Update Concierge Requests');
    const patchStart = src.indexOf('const handleUpdateStatus');
    const patchEnd = src.indexOf('const orderedRequests');
    const patchBlock = src.slice(patchStart, patchEnd);
    expect(patchBlock).not.toContain('deviceCredentialFetch(');
    expect(patchBlock).toContain("await commanderFetch('/api/commander/player/table-concierge', reqOpts)");
  });
});

describe('5. pages/commander/tablet/[tableNumber].js — Verification UX, Lazy QR Modal & Audited Fixes', () => {
  const src = read('pages/commander/tablet/[tableNumber].js');

  it('lazy-loads unified TabletSeatScanModal via next/dynamic({ ssr: false }) without redundant TabletQrSeatModal', () => {
    expect(src).toMatch(/const\s+TabletSeatScanModal\s*=\s*dynamic\([\s\S]*?tablets\/TabletSeatScanModal['"][\s\S]*?ssr:\s*false/);
    expect(src).not.toMatch(/^import\s+TabletSeatScanModal\b/m);
    expect(src).not.toContain('TabletQrSeatModal');
    expect(src).not.toContain('Scan QR');
    expect(src).toContain('<TabletSeatScanModal');
    expect(src).toContain('initialCode={seatScanInitialCode}');
    expect(src).toContain('onCardScanned=');
  });

  it('implements cage-registered tournament verification UX and double-tap-safe verifyTournamentPlayer', () => {
    expect(src).toContain('<TabletTournamentPanels');
    expect(src).toContain('unverifiedCount={unverifiedCount}');
    expect(read('src/components/commander/tablets/TabletTournamentPanels.jsx')).toContain('Awaiting Verification ({unverifiedCount})');
    expect(src).toContain('Pending Verify');
    expect(src).toContain('/entries/${encodeURIComponent(entryId)}/verify');
    expect(src).toContain("method: 'dealer_tap'");
    expect(src).toContain('Verified Active');
    expect(src).toContain("broadcastChange('tournaments')");
    expect(src).toContain("broadcastChange('tables')");
    expect(src).toContain('verifyTournamentPlayer={verifyTournamentPlayer}');
  });

  it('fixes PIN-to-Dealer auth handoff, standalone paired auth, callFloorToPickUp, realtime sync, timer color, preview & a11y', () => {
    // PIN-to-Dealer handoff mints short-TTL override session, sets kiosk marker, persists commander_staff before router.push
    const pinStart = src.indexOf('const verifyPinAndSwitch');
    const pinEnd = src.indexOf('const startSeatTimer');
    const pinBlock = src.slice(pinStart, pinEnd);
    expect(pinBlock).toContain("purpose: 'override'");
    expect(pinBlock).toContain("window.localStorage.setItem('commander_staff'");
    expect(pinBlock).toContain("window.sessionStorage.setItem('commander_kiosk_pin_handoff', '1')");
    expect(pinBlock.indexOf("window.localStorage.setItem('commander_staff'"))
      .toBeLessThan(pinBlock.indexOf('router.push(`/commander/dealer/${tableNumber}${targetQuery}`)'));
    expect(pinBlock.indexOf("window.sessionStorage.setItem('commander_kiosk_pin_handoff', '1')"))
      .toBeLessThan(pinBlock.indexOf('router.push(`/commander/dealer/${tableNumber}${targetQuery}`)'));
    expect(pinBlock).toContain("pinPurpose === 'dealer' && playerActionTarget");
    // Audit PIN holds session strictly in ephemeral React state and returns before touching localStorage
    expect(pinBlock.indexOf("if (pinPurpose === 'audit')")).toBeLessThan(
      pinBlock.indexOf("window.localStorage.setItem('commander_staff'")
    );

    // Auto-clear kiosk PIN handoff session immediately on mount of /tablet/[tableNumber]
    const mountEnd = src.indexOf('const router = useRouter()');
    const mountBlock = src.slice(src.indexOf('export default function TabletDisplay'), mountEnd);
    expect(mountBlock).toContain("window.sessionStorage.getItem('commander_kiosk_pin_handoff') === '1'");
    expect(mountBlock).toContain("window.localStorage.removeItem('commander_staff')");
    expect(mountBlock).toContain("window.sessionStorage.removeItem('commander_kiosk_pin_handoff')");

    // Standalone paired-tablet auth via createGuardedTabletFetch + pinPurpose('pair') on 401/403
    expect(src).toContain('const buildGuardedFetch = useCallback');
    expect(src).toContain("setPinPurpose('pair')");

    // callFloorToPickUp routes to /api/commander/floor-call with resilientWrite and finishFloorOperation in finally
    const pickupStart = src.indexOf('const callFloorToPickUp');
    const pickupEnd = src.indexOf('const toggleHouseRule');
    const pickupBlock = src.slice(pickupStart, pickupEnd);
    expect(pickupBlock).toContain("'/api/commander/floor-call'");
    expect(pickupBlock).toContain('resilientWrite(');
    expect(pickupBlock).toContain('finishFloorOperation');
    expect(pickupBlock).toMatch(/finally\s*\{[\s\S]*finishOp\(/);

    // Sync & Realtime broadcast
    expect(src).toContain("entities: ['tables', 'games', 'dealers', 'floor_calls', 'tournaments', 'sessions']");
    expect(src).toContain('subscribeTableSync');

    // Timer color warning (#FCA5A5) distinct from normal (#1054AE), no redundant '#F2F7FF' : '#F2F7FF', Service disabled in preview, keyboard seats, single online listener
    expect(src).toMatch(/if\s*\(\s*seconds\s*<=\s*900\s*\)\s*return\s*'#FCA5A5'/);
    expect(src).not.toContain("'#F2F7FF' : '#F2F7FF'");
    expect(src).toContain('useTabletOnlineStatus({\n        onReconnect:');
    expect(src).not.toContain("window.addEventListener('online', reconnect)");
    expect(src).toContain("role={!isOccupied && isTournamentTable ? undefined : isPendingVerify ? 'group' : 'button'}");
    expect(src).toContain('tabIndex={!isOccupied && isTournamentTable ? undefined : isOccupied || !preview ? 0 : -1}');
    expect(src).toContain("e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)");
  });
});

describe('6. pages/commander/dealer/[tableNumber].js — Verification UX, Tournament QR Scan-In & Audited Fixes', () => {
  const src = read('pages/commander/dealer/[tableNumber].js');

  it('implements tournament verification badges, one-tap Verify, non-danger seat styling, and Tournament QR Scan-In', () => {
    expect(src).toContain('Awaiting Verification ({unverifiedCount})');
    expect(src).toContain('Pending Verify');
    expect(src).toContain('Receipt Or ID Checked');
    expect(src).toContain('/entries/${encodeURIComponent(entryId)}/verify');
    expect(src).not.toContain('Register &amp; Seat');
    expect(src).toContain('/api/commander/dealer/player-scan-in');
    expect(src).toContain('tournamentPlayerScanMode');
    expect(src).toContain('submitScannedPayloadRef.current');
    // Occupied seat button must NOT be hardcoded variant="danger"
    expect(src).not.toContain('<SatinButton variant="danger"\n                      aria-label={`Seat ${pos.seat}');
    expect(src).toContain('const seatVariant = isPendingVerify');
  });

  it('fixes all audited Dealer Tablet bugs (serverSnapshotRef, breakDealerIdRef, removeAllPlayers, dealerScanIn, toggleHouseRule, BUST confirm, chips 0, stale races, Escape, handCount, preview, dead import, broadcast sync)', () => {
    // 1. serverSnapshotRef updates when time_remaining or session_status changes
    expect(src).toContain('const playerSnapshotKey = seatedPlayers');
    expect(src).toContain('[seatedPlayers, playerSnapshotKey]');

    // 2. breakDealerIdRef preserves dealer id across End Break
    expect(src).toContain('const breakDealerIdRef = useRef(null)');
    expect(src).toContain("action === 'return' ? breakDealerIdRef.current : null");

    // 3. removeAllPlayers routes is_untimed_seat to player-unseat and reports failures
    const remAllStart = src.indexOf('const removeAllPlayers');
    const remAllEnd = src.indexOf('const [closingTable');
    const remAllBlock = src.slice(remAllStart, remAllEnd);
    expect(remAllBlock).toContain('player.is_untimed_seat');
    expect(remAllBlock).toContain("'/api/commander/dealer/player-unseat'");
    expect(remAllBlock).toContain('Failed To Remove Players');

    // 4. dealerScanIn uses resolveVenueId() and parses JSON error via apiError()
    const scanInStart = src.indexOf('const dealerScanIn');
    const scanInEnd = src.indexOf('// Tournament unified QR scan-in');
    const scanInBlock = src.slice(scanInStart, scanInEnd);
    expect(scanInBlock).toContain('resolveVenueId()');
    expect(scanInBlock).toContain('apiError(json');

    // 5. toggleHouseRule reverts on failure and NEVER fakes Enabled Locally
    const houseStart = src.indexOf('const toggleHouseRule');
    const houseEnd = src.indexOf('if (loading) return');
    const houseBlock = src.slice(houseStart, houseEnd);
    expect(houseBlock).toContain('setHouseRules(prevRules)');
    expect(src).not.toContain('Enabled Locally');

    // 6. Seated Players list confirms BUST via tournamentActionPlayer & never renders literal 0 chips
    expect(src).not.toContain('bustOutPlayer(player); }}');
    expect(src).toContain('setTournamentActionPlayer(player); }}');
    expect(src).toContain('{Number(player.current_chips) > 0 && (');

    // 7. Only server-classified club cash seating requires a positive time balance.
    expect(src).toContain("scannedMember.has_time_clock === true && (scannedMember.time_balance_minutes || 0) <= 0");
    expect(src).toContain('scannedMember.membership_required === true && !scannedMember.membership_active');

    // 8. dealerPushMenu in useEscapeToClose + hand count rollback + high hand success check + no dead useWakeLock + subscribeTableSync + 10s poll
    expect(src).toContain('[dealerPushMenu, () => setDealerPushMenu(false)]');
    expect(src).toContain('setHandCount(h => Math.max(0, h - 1))');
    expect(src).toContain('if (!res.ok || json?.success === false)');
    expect(src).not.toContain("from '../../../src/hooks/useWakeLock'");
    expect(src).toContain('subscribeTableSync(supabase, effectiveVenueId, tableNumber');
    expect(src).toContain('fastMs: 10000');
    expect(src).toContain('createGuardedTabletFetch');

    // 9. Finding 9.1: screenLocked requires verified Staff PIN (purpose: 'override') and Exit clears kiosk PIN handoff
    expect(src).not.toContain('onClick={() => setScreenLocked(false)}');
    expect(src).not.toContain('onClick={() => setScreenLocked(!screenLocked)}');
    const unlockStart = src.indexOf('const verifyUnlockPin');
    const unlockEnd = src.indexOf('const requestFloor');
    const unlockBlock = src.slice(unlockStart, unlockEnd);
    expect(unlockBlock).toContain("'/api/commander/staff/verify-pin'");
    expect(unlockBlock).toContain("purpose: 'override'");
    expect(unlockBlock).toContain('setScreenLocked(false)');

    const exitStart = src.indexOf('const clearKioskPinHandoff');
    const exitEnd = src.indexOf('const verifyUnlockPin');
    const exitBlock = src.slice(exitStart, exitEnd);
    expect(exitBlock).toContain("window.sessionStorage.getItem('commander_kiosk_pin_handoff') === '1'");
    expect(exitBlock).toContain("window.localStorage.removeItem('commander_staff')");
    expect(exitBlock).toContain("window.sessionStorage.removeItem('commander_kiosk_pin_handoff')");
    expect(src).toContain('onClick={handleExitDealer}');
  });
});

describe('7. pages/commander/player/[tableNumber].js — PIN Handoff, Tournament Chips/Verify & Visibility Throttling', () => {
  const src = read('pages/commander/player/[tableNumber].js');

  it('persists short-TTL override commander_staff with kiosk handoff marker, auto-clears on mount, renders tournament chips & Pending Verification/Active, and pauses polls when hidden', () => {
    const pinStart = src.indexOf('const handleVerifyDealerPin');
    const pinEnd = src.indexOf('const goFullscreen');
    const pinBlock = src.slice(pinStart, pinEnd);
    expect(pinBlock).toContain("purpose: 'override'");
    expect(pinBlock).toContain("window.localStorage.setItem('commander_staff'");
    expect(pinBlock).toContain("window.sessionStorage.setItem('commander_kiosk_pin_handoff', '1')");
    expect(pinBlock.indexOf("window.localStorage.setItem('commander_staff'"))
      .toBeLessThan(pinBlock.indexOf('router.push(`/commander/dealer/${tableNumber}`)'));
    expect(pinBlock.indexOf("window.sessionStorage.setItem('commander_kiosk_pin_handoff', '1')"))
      .toBeLessThan(pinBlock.indexOf('router.push(`/commander/dealer/${tableNumber}`)'));
    // Audit PIN holds session strictly in ephemeral React state and returns before touching localStorage
    expect(pinBlock.indexOf("if (pinPurpose === 'audit')")).toBeLessThan(
      pinBlock.indexOf("window.localStorage.setItem('commander_staff'")
    );

    const mountStart = src.indexOf('export default function PlayerTableDisplay');
    const mountEnd = src.indexOf('const router = useRouter()');
    const mountBlock = src.slice(mountStart, mountEnd);
    expect(mountBlock).toContain("window.sessionStorage.getItem('commander_kiosk_pin_handoff') === '1'");
    expect(mountBlock).toContain("window.localStorage.removeItem('commander_staff')");
    expect(mountBlock).toContain("window.sessionStorage.removeItem('commander_kiosk_pin_handoff')");

    expect(src).toContain('Pending Verification');
    expect(src).toContain('Chip Stack');
    expect(src).toContain('formatChipsCompact');
    expect(src).toContain('subscribeTableSync(supabase, effectiveVenueId, tableNumber');
    expect(src).toContain("entities: ['tables', 'dealers', 'high_hands', 'tournaments']");
    expect(src).toContain('createGuardedTabletFetch');
    expect(src).toMatch(/if\s*\(\s*seconds\s*<=\s*900\s*\)\s*return\s*'#FCA5A5'/);
    expect(src.match(/document\.hidden/g)?.length || 0).toBeGreaterThanOrEqual(3);
  });
});
