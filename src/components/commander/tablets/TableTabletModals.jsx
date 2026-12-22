import React, { useEffect } from 'react';
import {
    Loader2,
    Trophy,
    Clock,
    Timer,
    ScanLine,
    Camera,
    X,
    CheckCircle,
    Unlock,
    ShieldCheck,
    AlertTriangle,
    ArrowRightLeft,
    Coins,
    Skull,
    XCircle,
    UtensilsCrossed,
    Plus,
    UserMinus,
    Bell,
} from 'lucide-react';
import { apiData, apiError } from '../../../lib/commander/apiShape';
import { SatinButton, SatinDialog } from '../shared/Satin';
import CashChipCountEditor from './CashChipCountEditor';
import MysteryKnockoutPicker, { isMysteryBounty } from './MysteryKnockoutPicker';
import SeatPortrait from './SeatPortrait';
import { CASH_SCAN_HINT, TOURNAMENT_SCAN_HINT, autoSubmitSeatCode, focusScanField } from '../../../lib/commander/seatScanInput';

const SEAT_CAMERA_LIVE = { state: 'live', message: '' };

function isTournamentTable(table) {
    const mode = table?.mode || table?.table_purpose || 'cash';
    return mode === 'tournament';
}

function handleBackdropKey(e, onClose) {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') {
        e.preventDefault();
        onClose();
    }
}

export default function TableTabletModals({
    haptic,
    tables,
    showPlayerMenu,
    setShowPlayerMenu,
    playerActionLoading,
    setMovingPlayer,
    setCrossTableMoveFor,
    requestConfirm,
    bustTournamentPlayer,
    rebuyTournamentPlayer,
    addonTournamentPlayer,
    restoreTournamentEntry,
    updateTournamentChipCount,
    onUpdateCashChipCount,
    onVerifyTournamentPlayer,
    onMarkAbsentTournamentPlayer,
    runnerRequests = [],
    onCompleteRunnerRequest,
    runnerActionId = null,
    removePlayer,
    callSessionAction,
    fetchAll,
    setToast,
    lastBustedEntry,
    chipCountInput,
    setChipCountInput,
    setAddTimeMinutes,
    setAddTimeModal,
    tournamentNotice,
    setTournamentNotice,
    restoreConfirm,
    setRestoreConfirm,
    seatScanner,
    seatScannerVideoRef,
    seatCameraFacing = 'environment',
    onToggleSeatCamera,
    manualSeatCode,
    setManualSeatCode,
    handleSeatScan,
    seatSubmitRef,
    closeSeatScanner,
    seatCamera = SEAT_CAMERA_LIVE,
    onRetrySeatCamera,
    seatScanError = '',
    seatScanBusy = false,
    addTimeModal,
    addTimeMinutes,
    submitAddTimeModal,
    crossTableMoveFor,
    moveTournamentPlayer,
    highHandModal,
    setHighHandModal,
    hhPlayerName,
    setHhPlayerName,
    hhDescription,
    setHhDescription,
    hhBusy,
    submitTrayHighHand,
    scanningTable,
    closeDealerScan,
    scanResult,
    scanError,
    scanCameraActive,
    videoRef,
    streamRef,
    stopDealerCamera,
    startDealerCamera,
    dealerCameraFacing = 'user',
    onToggleDealerCamera,
    dealerTorchSupported = false,
    dealerTorchOn = false,
    onToggleDealerTorch,
    dealerCameraPaused = false,
    onUndoDealerPush,
    undoingDealerPush = false,
    manualDealerCode,
    setManualDealerCode,
    handleDealerScan,
    dealerScanSubmitting = false,
    showPinModal,
    setShowPinModal,
    pinValue,
    setPinValue,
    pinError,
    setPinError,
    pinLoading,
    handleUnlockAttempt,
}) {
    const closePlayerMenu = React.useCallback(() => {
        haptic('light');
        setChipCountInput(null);
        setShowPlayerMenu(null);
    }, [haptic, setChipCountInput, setShowPlayerMenu]);
    const chipPadRef = React.useRef(null);
    const chipPadOpen = Boolean(showPlayerMenu && chipCountInput != null
        && tables.some(t => (t.table_number || t.number) === showPlayerMenu.tableNumber && isTournamentTable(t)));
    useEffect(() => {
        // Bring the keypad into view once on narrow screens, not after each digit.
        if (chipPadOpen) chipPadRef.current?.scrollIntoView?.({ block: 'nearest' });
    }, [chipPadOpen]);
    // Attach the dealer scanner MediaStream once when scanCameraActive flips true
    // (or when the camera lens is flipped) without re-assigning srcObject on every
    // 1-second table countdown tick.
    useEffect(() => {
        if (!scanCameraActive || !videoRef?.current || !streamRef?.current) return;
        const el = videoRef.current;
        if (el.srcObject !== streamRef.current) {
            el.srcObject = streamRef.current;
        }
        el.play?.().catch?.(() => {});
    }, [scanCameraActive, dealerCameraFacing, videoRef, streamRef]);

    // The code field is ready the moment the seat scan opens and again after a
    // refusal, so a plugged-in scanner always has somewhere to type.
    const seatCodeInputRef = React.useRef(null);
    const seatScanKey = seatScanner ? `${seatScanner.tableNumber}:${seatScanner.seatNumber}` : '';
    useEffect(() => {
        if (seatScanKey && !seatScanBusy) focusScanField(seatCodeInputRef.current);
    }, [seatScanKey, seatScanBusy]);
    // Scanners that send no Enter: submit a complete, recognised code by itself.
    const lastAutoSeatCodeRef = React.useRef('');
    const submitSeatCode = (raw) => {
        const code = String(raw || '').trim();
        if (code && !playerActionLoading && !seatSubmitRef?.current) {
            if (seatSubmitRef) seatSubmitRef.current = true;
            lastAutoSeatCodeRef.current = code;
            handleSeatScan(code, seatScanner.tableNumber, seatScanner.seatNumber);
        }
    };
    const submitSeatCodeRef = React.useRef(submitSeatCode);
    submitSeatCodeRef.current = submitSeatCode;
    useEffect(() => {
        const typed = String(manualSeatCode || '').trim();
        if (!typed) { lastAutoSeatCodeRef.current = ''; return undefined; }
        if (typed === lastAutoSeatCodeRef.current) return undefined;
        lastAutoSeatCodeRef.current = ''; // new text: the same card may be scanned again
        if (!seatScanKey || seatScanBusy || !autoSubmitSeatCode(typed)) return undefined;
        const timer = setTimeout(() => submitSeatCodeRef.current(typed), 260);
        return () => clearTimeout(timer);
    }, [manualSeatCode, seatScanKey, seatScanBusy]);

    // A secondary overlay owns Escape and focus until it closes. The player
    // sheet otherwise delegates both to the shared dialog stack.
    const secondaryOverlayOpen = Boolean(
        showPinModal || scanningTable || highHandModal || crossTableMoveFor ||
        addTimeModal || seatScanner || restoreConfirm || tournamentNotice
    );
    useEffect(() => {
        if (!secondaryOverlayOpen) return undefined;
        const onKeyDown = (e) => {
            if (e.key !== 'Escape') return;
            if (showPinModal) { haptic('light'); setShowPinModal(false); }
            else if (scanningTable) { haptic('light'); closeDealerScan(); }
            else if (highHandModal) { setHighHandModal(false); }
            else if (crossTableMoveFor) { setCrossTableMoveFor(null); }
            else if (addTimeModal) { setAddTimeModal(null); }
            else if (seatScanner) { haptic(); closeSeatScanner(); }
            else if (restoreConfirm) { haptic('light'); setRestoreConfirm(null); }
            else if (tournamentNotice) { haptic('light'); setTournamentNotice(null); }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [
        showPinModal, scanningTable, highHandModal, crossTableMoveFor, addTimeModal,
        seatScanner, restoreConfirm, tournamentNotice, secondaryOverlayOpen,
        haptic, setShowPinModal, closeDealerScan, setHighHandModal, setCrossTableMoveFor,
        setAddTimeModal, closeSeatScanner, setRestoreConfirm, setTournamentNotice,
    ]);

    return (
        <>
            {/* ── PLAYER ACTION MENU (fullscreen mode) ── */}
            {showPlayerMenu && (
                <SatinDialog id="tablet-player-actions" label="Player Actions"
                    className="tt-player-menu-layer" sheetClassName={chipPadOpen ? 'tt-player-menu tt-player-menu--editing' : 'tt-player-menu'}
                    onDismiss={secondaryOverlayOpen ? undefined : closePlayerMenu}
                    disableEscape={secondaryOverlayOpen} pauseFocusTrap={secondaryOverlayOpen}>
                    <div className="tt-player-menu__header" data-dark-surface="true" data-scrollable="true">
                            <SeatPortrait player={showPlayerMenu.taken} seat={showPlayerMenu.number} />
                            <div>
                                <h3>{showPlayerMenu.taken?.player_name || 'Player'}</h3>
                                <p>Seat {showPlayerMenu.number} · Table {showPlayerMenu.tableNumber}</p>
                            </div>
                            {(() => {
                                const hdrTable = tables.find(t => (t.table_number || t.number) === showPlayerMenu.tableNumber);
                                const isTournHdr = hdrTable && isTournamentTable(hdrTable);
                                const taken = showPlayerMenu.taken || {};
                                const pendingVerify = Boolean(
                                    isTournHdr && (
                                        taken.pending_verification
                                        || taken.verified === false
                                        || taken.status === 'registered'
                                        || taken.status === 'seated'
                                    )
                                );
                                const incomingMove = Boolean(isTournHdr && taken.incoming_move);
                                const blindedOff = Boolean(isTournHdr && taken.absent_marked);
                                if (!isTournHdr && taken.current_chips == null) return null;
                                return (
                                    <div className="tt-player-menu__badges">
                                        {taken.current_chips != null && (
                                            <span style={{ padding: '3px 10px', borderRadius: 999, fontSize: 12, fontWeight: 700, background: 'rgba(16, 84, 174, 0.22)', border: '1px solid rgba(16, 84, 174, 0.6)', color: '#F2F7FF', fontFamily: 'monospace' }}>
                                                {Number(taken.current_chips).toLocaleString()} Chips
                                            </span>
                                        )}
                                        {incomingMove && (
                                            <span style={{ padding: '3px 10px', borderRadius: 999, fontSize: 12, fontWeight: 800, background: 'rgba(16, 84, 174, 0.28)', border: '1px solid #1054AE', color: '#F2F7FF' }}>
                                                Incoming Move
                                            </span>
                                        )}
                                        {blindedOff && (
                                            <span style={{ padding: '3px 10px', borderRadius: 999, fontSize: 12, fontWeight: 800, background: 'rgba(239, 68, 68, 0.22)', border: '1px solid rgba(239, 68, 68, 0.75)', color: '#FCA5A5' }}>
                                                Blinded Off
                                            </span>
                                        )}
                                        {pendingVerify && (
                                            <span style={{ padding: '3px 10px', borderRadius: 999, fontSize: 12, fontWeight: 800, background: 'rgba(239, 68, 68, 0.18)', border: '1px solid rgba(239, 68, 68, 0.7)', color: '#FCA5A5' }}>
                                                Pending Verify
                                            </span>
                                        )}
                                    </div>
                                );
                            })()}
                            <SatinButton className="tt-player-menu__close" size="sm" variant="secondary"
                                aria-label="Close Player Action Menu" onClick={closePlayerMenu}>
                                <X size={20} aria-hidden="true" />
                            </SatinButton>
                        </div>
                    <div className="tt-player-menu__body" data-dark-surface="true" data-scrollable="true">
                        <div className="tt-player-menu__actions">
                            {(() => {
                                const menuTable = tables.find(t => (t.table_number || t.number) === showPlayerMenu.tableNumber);
                                const isTournMenu = menuTable && isTournamentTable(menuTable);
                                const taken = showPlayerMenu.taken || {};
                                const entryId = taken.entry_id;
                                const tournId = taken.tournament_id || menuTable?.tournament_id;
                                const pName = taken.player_name || 'Player';
                                const hasTimeClock = taken.has_time_clock === true;
                                const needsVerify = Boolean(
                                    isTournMenu && (
                                        taken.pending_verification
                                        || taken.verified === false
                                        || taken.status === 'registered'
                                        || taken.status === 'seated'
                                    )
                                );
                                const mystery = isTournMenu && isMysteryBounty(menuTable._tournamentData || menuTable.tournament);
                                if (showPlayerMenu.pickingKnockout) {
                                    return (
                                        <MysteryKnockoutPicker
                                            key={`${tournId}:${entryId}:${showPlayerMenu.number}`}
                                            player={{ ...taken, seat_number: showPlayerMenu.number }}
                                            players={mystery && menuTable.tournament_id === tournId ? menuTable.seats : []}
                                            tableNumber={showPlayerMenu.tableNumber}
                                            tournamentId={tournId}
                                            busy={playerActionLoading}
                                            onBack={() => setShowPlayerMenu({ ...showPlayerMenu, pickingKnockout: false })}
                                            onConfirm={(knockout) => {
                                                setShowPlayerMenu(null);
                                                bustTournamentPlayer(tournId, entryId, pName, knockout);
                                            }}
                                        />
                                    );
                                }
                                const iconSize = 16;
                                const actions = isTournMenu ? [
                                    { label: 'Move Player (This Table)', icon: React.createElement(ArrowRightLeft, { size: iconSize }), color: '#F2F7FF', action: () => { setMovingPlayer({ seat: showPlayerMenu, player_name: pName, tableNumber: showPlayerMenu.tableNumber }); setShowPlayerMenu(null); setToast({ type: 'success', text: 'Tap An Empty Seat To Move ' + pName }); } },
                                    { label: 'Move To Another Table', icon: React.createElement(ArrowRightLeft, { size: iconSize }), color: '#F2F7FF', action: () => { setCrossTableMoveFor({ seat: showPlayerMenu, player_name: pName, tableNumber: showPlayerMenu.tableNumber, fromTable: showPlayerMenu.tableNumber, fromSeat: showPlayerMenu.number, isTourn: true, entryId, tournId }); setShowPlayerMenu(null); } },
                                    {
                                        label: 'Bust Player',
                                        icon: React.createElement(Skull, { size: iconSize }),
                                        color: '#EF4444',
                                        action: () => {
                                            if (mystery) {
                                                setChipCountInput(null);
                                                setShowPlayerMenu({ ...showPlayerMenu, pickingKnockout: true });
                                                return;
                                            }
                                            const menuSnapshot = showPlayerMenu;
                                            setShowPlayerMenu(null);
                                            requestConfirm({
                                                title: `Bust ${pName}?`,
                                                message: `Eliminate ${pName} From Seat ${menuSnapshot.number} At Table ${menuSnapshot.tableNumber}?`,
                                                confirmLabel: 'Bust Player',
                                                danger: true,
                                                onConfirm: async () => {
                                                    if (entryId && tournId) {
                                                        await bustTournamentPlayer(tournId, entryId, pName);
                                                    } else {
                                                        setToast({ type: 'error', text: 'Missing Entry Data - Try Refreshing' });
                                                    }
                                                },
                                            });
                                        },
                                    },
                                    { label: 'Update Chip Count', icon: React.createElement(Coins, { size: iconSize }), color: '#F2F7FF', action: () => { setChipCountInput(''); } },
                                    { label: 'Rebuy', icon: React.createElement(Coins, { size: iconSize }), color: '#F2F7FF', action: async () => { if (entryId && tournId) { await rebuyTournamentPlayer(tournId, entryId, pName); } else { setToast({ type: 'error', text: 'Missing Entry Data - Try Refreshing' }); } } },
                                    { label: 'Add-On', icon: React.createElement(Coins, { size: iconSize }), color: '#F2F7FF', action: async () => { if (entryId && tournId) { await addonTournamentPlayer(tournId, entryId, pName); } else { setToast({ type: 'error', text: 'Missing Entry Data - Try Refreshing' }); } } },
                                    ...(lastBustedEntry && lastBustedEntry.tournament_id === tournId
                                        ? [{ label: `Undo Bust, ${lastBustedEntry.player_name}`, icon: React.createElement(Clock, { size: iconSize }), color: '#9FB3C8', action: async () => { await restoreTournamentEntry(lastBustedEntry.tournament_id, lastBustedEntry.entry_id, lastBustedEntry.player_name); } }]
                                        : []),
                                ] : [
                                    { label: 'Move Seat (This Table)', icon: React.createElement(ArrowRightLeft, { size: iconSize }), color: '#F2F7FF', action: () => { setMovingPlayer({ seat: showPlayerMenu, player_name: pName, tableNumber: showPlayerMenu.tableNumber }); setShowPlayerMenu(null); setToast({ type: 'success', text: 'Tap An Empty Seat To Move ' + pName }); } },
                                    { label: 'Move To Another Table', icon: React.createElement(ArrowRightLeft, { size: iconSize }), color: '#F2F7FF', action: () => { setCrossTableMoveFor({ seat: showPlayerMenu, player_name: pName, tableNumber: showPlayerMenu.tableNumber, fromTable: showPlayerMenu.tableNumber, fromSeat: showPlayerMenu.number, isTourn: false }); setShowPlayerMenu(null); } },
                                    { label: 'Remove Player', icon: React.createElement(XCircle, { size: iconSize }), color: '#EF4444', action: () => removePlayer(showPlayerMenu.tableNumber, showPlayerMenu.number) },
                                    ...(showPlayerMenu.taken?.session_status === 'paused' || showPlayerMenu.taken?.session_status === 'meal_break'
                                        ? [{ label: hasTimeClock ? 'Resume Timer' : 'Back In Play', icon: React.createElement(Clock, { size: iconSize }), color: '#F2F7FF', action: async () => { const json = await callSessionAction(showPlayerMenu.tableNumber, showPlayerMenu.number, 'resume'); if (json.success) { setToast({ type: 'success', text: `${apiData(json).player_name} ${hasTimeClock ? 'Resumed' : 'Back In Play'}` }); } else { setToast({ type: 'error', text: apiError(json, 'Resume Failed') }); } setShowPlayerMenu(null); fetchAll(); } }]
                                        : [{ label: hasTimeClock ? 'Pause Timer' : 'Mark Away', icon: React.createElement(Timer, { size: iconSize }), color: '#F2F7FF', action: async () => { const json = await callSessionAction(showPlayerMenu.tableNumber, showPlayerMenu.number, 'pause'); if (json.success) { setToast({ type: 'success', text: `${apiData(json).player_name} ${hasTimeClock ? 'Paused' : 'Marked Away'}` }); } else { setToast({ type: 'error', text: apiError(json, 'Pause Failed') }); } setShowPlayerMenu(null); fetchAll(); } }]
                                    ),
                                    { label: 'Missed Blinds', icon: React.createElement(AlertTriangle, { size: iconSize }), color: '#EF4444', action: async () => { const json = await callSessionAction(showPlayerMenu.tableNumber, showPlayerMenu.number, 'missed_blinds'); if (json.success) { const count = apiData(json).missed_blinds_count; if (count >= 3) { setToast({ type: 'error', text: `${apiData(json).player_name} Removed - 3 Missed Blinds` }); await removePlayer(showPlayerMenu.tableNumber, showPlayerMenu.number); } else { setToast({ type: 'success', text: `Missed Blind #${count} For ${apiData(json).player_name}` }); } fetchAll(); } else { setToast({ type: 'error', text: apiError(json, 'Failed') }); } setShowPlayerMenu(null); } },
                                    { label: hasTimeClock ? '30-Min Meal Break' : 'Meal Break', icon: React.createElement(UtensilsCrossed, { size: iconSize }), color: '#F2F7FF', action: async () => { const json = await callSessionAction(showPlayerMenu.tableNumber, showPlayerMenu.number, 'meal_break'); if (json.success) { setToast({ type: 'success', text: `${hasTimeClock ? '30-Min Meal Break' : 'Meal Break'} For ${apiData(json).player_name}` }); } else { setToast({ type: 'error', text: apiError(json, 'Failed') }); } setShowPlayerMenu(null); fetchAll(); } },
                                    ...(hasTimeClock ? [{ label: 'Add Time', icon: React.createElement(Plus, { size: iconSize }), color: '#F2F7FF', action: () => { setAddTimeMinutes('60'); setAddTimeModal({ tableNumber: showPlayerMenu.tableNumber, seatNumber: showPlayerMenu.number, playerName: pName }); setShowPlayerMenu(null); } }] : []),
                                ];
                                const openRunnerTickets = (Array.isArray(runnerRequests) ? runnerRequests : []).filter((req) => {
                                    if (!req || ['completed', 'cancelled'].includes(String(req.status || '').toLowerCase())) return false;
                                    const runnerKind = String(req.runner_type || req.details?.runner_type || req.request_type || '').toLowerCase();
                                    if (runnerKind !== 'rebuy_runner' && runnerKind !== 'addon_runner') return false;
                                    const reqTable = Number(req.details?.table_number ?? req.table_number);
                                    const reqEntryId = req.details?.entry_id ?? req.entry_id;
                                    if (entryId && reqEntryId && String(reqEntryId) === String(entryId)) return true;
                                    return !Number.isFinite(reqTable) || reqTable === Number(showPlayerMenu.tableNumber);
                                });
                                return (
                                    <>
                                        {!isTournMenu && typeof onUpdateCashChipCount === 'function' && (
                                            <CashChipCountEditor
                                                player={taken}
                                                disabled={playerActionLoading}
                                                onSave={(count) => onUpdateCashChipCount(showPlayerMenu, count)}
                                                onSaved={(saved) => setShowPlayerMenu((current) => (
                                                    current?.tableNumber === showPlayerMenu.tableNumber
                                                    && current?.number === showPlayerMenu.number
                                                    && current?.taken?.session_id === taken.session_id
                                                    && current?.taken?.occupancy_id === taken.occupancy_id
                                                    && current?.taken?.member_id === taken.member_id
                                                        ? { ...current, taken: { ...current.taken, current_chips: saved.current_chips } }
                                                        : current
                                                ))}
                                            />
                                        )}
                                        {openRunnerTickets.length > 0 && (
                                            <div
                                                data-testid="open-runner-queue"
                                                className="tt-player-menu__runners"
                                                style={{
                                                    padding: '10px 12px',
                                                    borderRadius: 12,
                                                    background: 'rgba(16, 84, 174, 0.14)',
                                                    border: '1px solid rgba(16, 84, 174, 0.5)',
                                                    display: 'flex',
                                                    flexDirection: 'column',
                                                    gap: 8,
                                                }}
                                            >
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 800, color: '#F2F7FF', textTransform: 'uppercase', letterSpacing: 0.4 }}>
                                                    <Bell size={14} color="#F2F7FF" aria-hidden="true" />
                                                    <span>Open Runner Queue ({openRunnerTickets.length})</span>
                                                </div>
                                                {openRunnerTickets.map((ticket) => {
                                                    const runnerKind = String(ticket.runner_type || ticket.details?.runner_type || ticket.request_type || '').toLowerCase();
                                                    const isAddon = runnerKind === 'addon_runner';
                                                    const det = ticket.details || {};
                                                    const amountNum = Number(det.amount);
                                                    const chipsNum = Number(det.chips);
                                                    const statusLabel = String(ticket.status || 'pending')
                                                        .replaceAll('_', ' ')
                                                        .replace(/\b\w/g, (ch) => ch.toUpperCase());
                                                    return (
                                                        <div
                                                            key={ticket.id}
                                                            style={{
                                                                padding: '8px 10px',
                                                                borderRadius: 8,
                                                                background: '#061321',
                                                                border: '1px solid #2A4560',
                                                                display: 'flex',
                                                                alignItems: 'center',
                                                                justifyContent: 'space-between',
                                                                gap: 8,
                                                            }}
                                                        >
                                                            <div style={{ minWidth: 0, flex: 1 }}>
                                                                <div style={{ fontSize: 12, fontWeight: 800, color: '#F2F7FF' }}>
                                                                    {isAddon ? 'Add-On Runner' : 'Rebuy Runner'} · {statusLabel}
                                                                </div>
                                                                <div style={{ fontSize: 11, color: '#BDD0E2', marginTop: 2 }}>
                                                                    {det.player_name || pName}
                                                                    {det.seat_number ? ` · Seat ${det.seat_number}` : ''}
                                                                    {Number.isFinite(amountNum) && amountNum > 0 ? ` · $${amountNum.toLocaleString()}` : ''}
                                                                    {Number.isFinite(chipsNum) && chipsNum > 0 ? ` · ${chipsNum.toLocaleString()} Chips` : ''}
                                                                </div>
                                                            </div>
                                                            {typeof onCompleteRunnerRequest === 'function' && (
                                                                <SatinButton
                                                                    variant="secondary"
                                                                    size="sm"
                                                                    disabled={runnerActionId === ticket.id}
                                                                    onClick={() => { haptic(); onCompleteRunnerRequest(ticket.id, showPlayerMenu.tableNumber); }}
                                                                    style={{ minHeight: 44, flexShrink: 0 }}
                                                                >
                                                                    {runnerActionId === ticket.id ? 'Saving...' : 'Mark Complete'}
                                                                </SatinButton>
                                                            )}
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        )}
                                        {needsVerify && typeof onVerifyTournamentPlayer === 'function' && (
                                            <SatinButton
                                                variant="primary"
                                                size="md"
                                                disabled={playerActionLoading}
                                                data-testid="verify-player-active-btn"
                                                onClick={() => { haptic('heavy'); onVerifyTournamentPlayer(showPlayerMenu); }}
                                            >
                                                <CheckCircle size={18} color="#F2F7FF" aria-hidden="true" />
                                                <span>Verify Player Active</span>
                                            </SatinButton>
                                        )}
                                        {isTournMenu && typeof onMarkAbsentTournamentPlayer === 'function' && (
                                            <SatinButton
                                                variant={taken.absent_marked ? 'secondary' : 'danger'}
                                                size="md"
                                                disabled={playerActionLoading || Boolean(taken.absent_marked)}
                                                className="tt-player-menu__absent"
                                                data-testid="mark-absent-blinded-off-btn"
                                                onClick={() => { haptic('heavy'); onMarkAbsentTournamentPlayer(showPlayerMenu); }}
                                            >
                                                <UserMinus size={18} color="#F2F7FF" aria-hidden="true" />
                                                <span>{taken.absent_marked ? 'Blinded Off (Marked Absent)' : 'Mark Absent / Blinded-Off'}</span>
                                            </SatinButton>
                                        )}
                                        {actions.map((btn, i) => (
                                            <button
                                                key={i}
                                                type="button"
                                                onClick={() => { haptic(); btn.action(); }}
                                                disabled={playerActionLoading}
                                                className="tt-player-menu__action"
                                                style={{ borderLeftColor: btn.color }}
                                            >
                                                <span style={{ color: btn.color, display: 'inline-flex', alignItems: 'center' }}>{btn.icon}</span>
                                                <span>{btn.label}</span>
                                            </button>
                                        ))}
                                    </>
                                );
                            })()}
                        </div>
                        {chipPadOpen && (() => {
                            const appendDigit = (d) => { const raw = (chipCountInput || '').replace(/[^0-9]/g, '') + d; if (raw.length > 10) return; setChipCountInput(parseInt(raw, 10).toLocaleString()); };
                            const backspace = () => { const raw = (chipCountInput || '').replace(/[^0-9]/g, ''); if (!raw) return; const trimmed = raw.slice(0, -1); setChipCountInput(trimmed ? parseInt(trimmed, 10).toLocaleString() : ''); };
                            const clearAll = () => setChipCountInput('');
                            const rawDigits = (chipCountInput || '').replace(/[^0-9]/g, '');
                            const rawVal = rawDigits === '' ? '' : parseInt(rawDigits, 10);
                            const chipDisabled = rawVal === '' || Number.isNaN(rawVal) || playerActionLoading;
                            const kBtn = { minHeight: 56, borderRadius: 10, border: '1px solid #2A4560', background: '#132A42', color: '#F2F7FF', fontSize: 22, fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'background 0.1s' };
                            return (
                                <div ref={chipPadRef} className="tt-player-menu__keypad">
                                    <div style={{ padding: '14px 16px', borderRadius: 12, border: '2px solid #1054AE', background: '#040D18', marginBottom: 10, textAlign: 'center', minHeight: 52, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                        <span style={{ fontSize: chipCountInput !== '' ? 28 : 16, fontWeight: 800, color: chipCountInput !== '' ? '#F2F7FF' : '#9FB3C8', letterSpacing: 2, fontVariantNumeric: 'tabular-nums' }}>
                                            {chipCountInput !== '' ? chipCountInput : 'Enter Chip Count'}
                                        </span>
                                    </div>
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                                        {[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => (
                                            <button key={n} type="button" onClick={() => { haptic('light'); appendDigit(String(n)); }} style={kBtn}>{n}</button>
                                        ))}
                                        <button type="button" aria-label="Clear Chip Count" onClick={() => { haptic('light'); clearAll(); }} style={{ ...kBtn, color: '#EF4444', fontSize: 14, fontWeight: 800 }}>CLR</button>
                                        <button type="button" onClick={() => { haptic('light'); appendDigit('0'); }} style={kBtn}>0</button>
                                        <button type="button" aria-label="Backspace" onClick={() => { haptic('light'); backspace(); }} style={{ ...kBtn, color: '#F2F7FF', fontSize: 18 }}>⌫</button>
                                    </div>
                                    <button
                                        type="button"
                                        disabled={chipDisabled}
                                        onClick={async () => {
                                            if (rawVal === '' || Number.isNaN(rawVal)) return;
                                            haptic();
                                            const eId = showPlayerMenu.taken?.entry_id;
                                            const tId = showPlayerMenu.taken?.tournament_id || tables.find(t => (t.table_number || t.number) === showPlayerMenu?.tableNumber)?.tournament_id;
                                            const pN = showPlayerMenu.taken?.player_name || 'Player';
                                            if (eId && tId) {
                                                await updateTournamentChipCount(tId, eId, rawVal, pN);
                                            } else {
                                                setToast({ type: 'error', text: 'Missing Entry Data - Try Refreshing' });
                                            }
                                            setChipCountInput(null);
                                            setShowPlayerMenu(null);
                                        }}
                                        style={{ width: '100%', marginTop: 10, padding: '14px', borderRadius: 12, background: (rawVal === '' || Number.isNaN(rawVal)) ? '#2A4560' : '#1054AE', border: 'none', color: (rawVal === '' || Number.isNaN(rawVal)) ? '#9FB3C8' : '#F2F7FF', fontSize: 16, fontWeight: 800, cursor: chipDisabled ? 'not-allowed' : 'pointer', transition: 'background 0.2s' }}
                                    >
                                        {playerActionLoading ? 'Saving...' : `Save - ${rawVal !== '' && !Number.isNaN(rawVal) ? rawVal.toLocaleString() : '0'} Chips`}
                                    </button>
                                </div>
                            );
                        })()}
                    </div>
                    <button type="button" className="tt-player-menu__cancel" onClick={closePlayerMenu}>
                        Cancel
                    </button>
                </SatinDialog>
            )}

            {/* ── TOURNAMENT NOTICE (auto-break, promoted alternate, restore) ── */}
            {tournamentNotice && (
                <div
                    style={{ position: 'fixed', inset: 0, zIndex: 10004, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                >
                    <div
                        role="button"
                        tabIndex={0}
                        aria-label="Close Tournament Notice"
                        onClick={() => { haptic('light'); setTournamentNotice(null); }}
                        onKeyDown={(e) => handleBackdropKey(e, () => { haptic('light'); setTournamentNotice(null); })}
                        style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.8)' }}
                    />
                    <div
                        style={{ position: 'relative', background: '#0A1829', borderRadius: 20, padding: 24, width: '90%', maxWidth: 380, border: '2px solid #2A4560', boxShadow: '0 20px 60px rgba(0,0,0,0.6)' }}
                    >
                        <h3 style={{ margin: '0 0 12px', fontSize: 18, fontWeight: 800, color: '#F2F7FF' }}>{tournamentNotice.title}</h3>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 20 }}>
                            {(tournamentNotice.lines || []).map((line, i) => (
                                <p key={i} style={{ margin: 0, fontSize: 14, color: '#BDD0E2', lineHeight: 1.45 }}>{line}</p>
                            ))}
                        </div>
                        <div style={{ display: 'flex', gap: 10 }}>
                            {lastBustedEntry && (
                                <button
                                    type="button"
                                    onClick={() => { haptic(); restoreTournamentEntry(lastBustedEntry.tournament_id, lastBustedEntry.entry_id, lastBustedEntry.player_name); }}
                                    disabled={playerActionLoading}
                                    style={{ flex: 1, padding: '13px', borderRadius: 12, background: '#2A4560', border: '1px solid #445E77', color: '#F2F7FF', fontSize: 14, fontWeight: 700, cursor: 'pointer' }}
                                >
                                    Undo Bust
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => { haptic('light'); setTournamentNotice(null); }}
                                style={{ flex: 1, padding: '13px', borderRadius: 12, background: '#1054AE', border: 'none', color: '#F2F7FF', fontSize: 14, fontWeight: 700, cursor: 'pointer' }}
                            >
                                Got It
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* ── UNDO BUST CONFIRMATION (409 PAYOUT_RECORDED) ── */}
            {restoreConfirm && (
                <div
                    style={{ position: 'fixed', inset: 0, zIndex: 10005, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                >
                    <div
                        role="button"
                        tabIndex={0}
                        aria-label="Close Undo Bust Confirmation"
                        onClick={() => { haptic('light'); setRestoreConfirm(null); }}
                        onKeyDown={(e) => handleBackdropKey(e, () => { haptic('light'); setRestoreConfirm(null); })}
                        style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.85)' }}
                    />
                    <div
                        style={{ position: 'relative', background: '#0A1829', borderRadius: 20, padding: 24, width: '90%', maxWidth: 380, border: '2px solid #2A4560', boxShadow: '0 20px 60px rgba(0,0,0,0.6)', textAlign: 'center' }}
                    >
                        <div style={{ width: 56, height: 56, borderRadius: '50%', margin: '0 auto 12px', background: 'rgba(16, 84, 174,0.1)', border: '2px solid rgba(16, 84, 174,0.3)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <AlertTriangle size={28} color="#1054AE" />
                        </div>
                        <h3 style={{ margin: '0 0 8px', fontSize: 18, fontWeight: 800, color: '#F2F7FF' }}>Payout Already Recorded</h3>
                        <p style={{ margin: '0 0 20px', fontSize: 14, color: '#BDD0E2', lineHeight: 1.45 }}>{restoreConfirm.message}</p>
                        <div style={{ display: 'flex', gap: 10 }}>
                            <button
                                type="button"
                                onClick={() => { haptic('light'); setRestoreConfirm(null); }}
                                style={{ flex: 1, padding: '13px', borderRadius: 12, background: '#2A4560', border: 'none', color: '#F2F7FF', fontSize: 14, fontWeight: 700, cursor: 'pointer' }}
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={() => { haptic('heavy'); restoreTournamentEntry(restoreConfirm.tournament_id, restoreConfirm.entry_id, restoreConfirm.player_name, true); }}
                                disabled={playerActionLoading}
                                style={{ flex: 1, padding: '13px', borderRadius: 12, background: '#EF4444', border: 'none', color: '#F2F7FF', fontSize: 14, fontWeight: 700, cursor: 'pointer' }}
                            >
                                Undo Anyway
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* ── SEAT SCANNER MODAL (Camera + Front/Back Toggle + Hardware Wedge + Manual Fallback) ── */}
            {seatScanner && (() => {
                const scannerTable = tables.find(t => (t.table_number || t.number) === seatScanner.tableNumber);
                const isScannerTourn = Boolean(seatScanner.isTournament || (scannerTable && isTournamentTable(scannerTable)));
                return (
                    <div
                        role="group"
                        aria-label={`Scan A Player Into Table ${seatScanner.tableNumber} Seat ${seatScanner.seatNumber}`}
                        aria-busy={seatScanBusy}
                        data-testid="seat-scan-window"
                        style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.92)', zIndex: 10003, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'safe center', overflowY: 'auto', padding: 20 }}
                    >
                        <div style={{ textAlign: 'center', marginBottom: 14, maxWidth: 440 }}>
                            <div style={{ marginBottom: 8, display: 'flex', justifyContent: 'center' }}><ScanLine size={36} color="#1054AE" /></div>
                            <h3 style={{ fontSize: 20, fontWeight: 800, color: '#F2F7FF', margin: 0 }}>
                                {isScannerTourn ? 'Scan Player QR - Register, Seat & Verify' : 'Scan Player QR - Seat & Start Session'}
                            </h3>
                            <p style={{ fontSize: 13, color: '#9FB3C8', margin: '6px 0 0' }}>
                                Table {seatScanner.tableNumber} · Seat {seatScanner.seatNumber}
                            </p>
                            <p style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF', margin: '6px 0 0' }}>
                                {isScannerTourn ? TOURNAMENT_SCAN_HINT : CASH_SCAN_HINT}
                            </p>
                        </div>
                        {seatScanError && !seatScanBusy && (
                            <div role="alert" data-testid="seat-scan-error" style={{ width: '100%', maxWidth: 400, marginBottom: 12, padding: '12px 14px', borderRadius: 12, background: '#2A0A0A', border: '1px solid #EF4444', color: '#F2F7FF', fontSize: 14, fontWeight: 700, textAlign: 'center' }}>
                                {seatScanError}
                            </div>
                        )}
                        {seatScanBusy ? (
                            <div role="status" data-testid="seat-scan-busy" style={{ width: '100%', maxWidth: 400, padding: '34px 20px', borderRadius: 16, border: '1px solid #445E77', background: '#0A1829', color: '#F2F7FF', fontSize: 16, fontWeight: 700, textAlign: 'center' }}>
                                {isScannerTourn ? 'Checking The Entry And Seating The Player...' : 'Checking The Card And Seating The Player...'}
                            </div>
                        ) : seatCamera?.state === 'error' ? (
                            <div data-testid="seat-scan-no-camera" style={{ width: '100%', maxWidth: 400, padding: 20, borderRadius: 16, border: '1px solid #445E77', background: '#0A1829', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, textAlign: 'center' }}>
                                <p role="status" style={{ margin: 0, fontSize: 14, fontWeight: 600, color: '#F2F7FF' }}>{seatCamera.message}</p>
                                <SatinButton variant="secondary" size="md" onClick={() => { haptic('light'); onRetrySeatCamera?.(); }} style={{ minHeight: 44 }}>
                                    <Camera size={15} aria-hidden="true" /> Try Camera Again
                                </SatinButton>
                            </div>
                        ) : (
                            <>
                                <div style={{ width: '100%', maxWidth: 400, aspectRatio: '4/3', borderRadius: 16, overflow: 'hidden', border: '3px solid #1054AE', position: 'relative', background: '#040D18' }}>
                                    <video ref={seatScannerVideoRef} style={{ width: '100%', height: '100%', objectFit: 'cover' }} autoPlay playsInline muted />
                                    {seatCamera?.state === 'starting' && (
                                        <div role="status" style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#BDD0E2', fontSize: 14, fontWeight: 700 }}>
                                            Looking For A Camera...
                                        </div>
                                    )}
                                </div>
                                {typeof onToggleSeatCamera === 'function' && (
                                    <div style={{ width: '100%', maxWidth: 400, marginTop: 10, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                                        <SatinButton
                                            variant="secondary"
                                            size="sm"
                                            onClick={() => { haptic('light'); onToggleSeatCamera(); }}
                                            data-testid="toggle-seat-camera-btn"
                                            style={{ minHeight: 44 }}
                                        >
                                            <Camera size={15} aria-hidden="true" />
                                            {seatCameraFacing === 'environment' ? 'Rear Camera (Switch To Front)' : 'Front Camera (Switch To Rear)'}
                                        </SatinButton>
                                        <span style={{ fontSize: 11, fontWeight: 700, color: '#BDD0E2', padding: '4px 10px', borderRadius: 999, background: 'rgba(16, 84, 174, 0.16)', border: '1px solid rgba(16, 84, 174, 0.45)' }}>
                                            Plugged-In Scanner Ready
                                        </span>
                                    </div>
                                )}
                            </>
                        )}
                        <div style={{ width: '100%', maxWidth: 400, marginTop: 12, display: 'flex', gap: 8 }}>
                            <input
                                ref={seatCodeInputRef}
                                type="text"
                                aria-label="Player Card, Member Number Or QR Code"
                                autoComplete="off"
                                autoCapitalize="off"
                                spellCheck={false}
                                value={manualSeatCode}
                                disabled={seatScanBusy}
                                onChange={e => setManualSeatCode(e.target.value)}
                                onKeyDown={e => {
                                    if (e.key !== 'Enter') return;
                                    e.preventDefault();
                                    submitSeatCode(e.currentTarget.value);
                                }}
                                placeholder="Member Number Or QR Code..."
                                style={{ flex: 1, minWidth: 0, padding: '12px 14px', borderRadius: 10, background: '#0A1829', border: '1px solid #445E77', color: '#F2F7FF', fontSize: 14 }}
                            />
                            <SatinButton
                                variant="primary"
                                size="md"
                                disabled={!String(manualSeatCode || '').trim() || playerActionLoading || seatScanBusy}
                                onClick={() => { haptic(); submitSeatCode(manualSeatCode); }}
                                style={{ minHeight: 44 }}
                            >
                                {seatScanBusy ? 'Checking...' : isScannerTourn ? 'Seat & Verify' : 'Seat'}
                            </SatinButton>
                        </div>
                        <SatinButton
                            variant="danger"
                            size="md"
                            onClick={() => { haptic(); closeSeatScanner(); }}
                            style={{ marginTop: 12, minHeight: 44, padding: '12px 44px' }}
                        >
                            Cancel
                        </SatinButton>
                    </div>
                );
            })()}

            {/* ── INLINE ADD TIME MODAL (replaces blocking window.prompt) ── */}
            {addTimeModal && (
                <div style={{ position: 'fixed', inset: 0, zIndex: 10006, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
                    <div
                        role="button"
                        tabIndex={0}
                        aria-label="Close Add Time Modal"
                        onClick={() => setAddTimeModal(null)}
                        onKeyDown={(e) => handleBackdropKey(e, () => setAddTimeModal(null))}
                        style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.85)' }}
                    />
                    <div style={{ position: 'relative', background: '#0A1829', border: '2px solid #445E77', borderRadius: 18, padding: 24, width: '100%', maxWidth: 360, display: 'flex', flexDirection: 'column', gap: 14 }}>
                        <h3 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: '#F2F7FF' }}>Add Time - {addTimeModal.playerName}</h3>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                            {[30, 60, 120, 180].map(m => (
                                <button
                                    key={m}
                                    type="button"
                                    onClick={() => setAddTimeMinutes(String(m))}
                                    style={{
                                        padding: '12px 0',
                                        borderRadius: 10,
                                        cursor: 'pointer',
                                        border: `1px solid ${addTimeMinutes === String(m) ? '#1054AE' : '#445E77'}`,
                                        background: addTimeMinutes === String(m) ? '#1054AE' : '#132A42',
                                        color: '#F2F7FF',
                                        fontSize: 14,
                                        fontWeight: 700,
                                    }}
                                >
                                    +{m >= 60 ? `${m / 60}h` : `${m}m`}
                                </button>
                            ))}
                        </div>
                        <input
                            type="number"
                            inputMode="numeric"
                            value={addTimeMinutes}
                            onChange={e => setAddTimeMinutes(e.target.value)}
                            placeholder="Minutes To Add"
                            style={{ padding: '12px 14px', borderRadius: 10, background: '#040D18', border: '1px solid #445E77', color: '#F2F7FF', fontSize: 18, fontFamily: 'monospace', textAlign: 'center' }}
                        />
                        <div style={{ display: 'flex', gap: 10 }}>
                            <button type="button" onClick={() => setAddTimeModal(null)} style={{ flex: 1, padding: '12px', borderRadius: 10, background: '#132A42', border: 'none', color: '#BDD0E2', fontSize: 14, fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
                            <button type="button" onClick={submitAddTimeModal} disabled={playerActionLoading} style={{ flex: 1, padding: '12px', borderRadius: 10, background: '#1054AE', border: 'none', color: '#F2F7FF', fontSize: 14, fontWeight: 700, cursor: 'pointer' }}>Add Time</button>
                        </div>
                    </div>
                </div>
            )}

            {/* ── CROSS-TABLE MOVE PICKER MODAL (Cash & Tournament Balancing) ── */}
            {crossTableMoveFor && (
                <div style={{ position: 'fixed', inset: 0, zIndex: 10006, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
                    <div
                        role="button"
                        tabIndex={0}
                        aria-label="Close Move Player Modal"
                        onClick={() => setCrossTableMoveFor(null)}
                        onKeyDown={(e) => handleBackdropKey(e, () => setCrossTableMoveFor(null))}
                        style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.85)' }}
                    />
                    <div data-scrollable="true" style={{ position: 'relative', background: '#0A1829', border: '2px solid #445E77', borderRadius: 18, padding: 22, width: '100%', maxWidth: 420, maxHeight: '82vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
                        <h3 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: '#F2F7FF' }}>Move {crossTableMoveFor.player_name}</h3>
                        <p style={{ margin: 0, fontSize: 13, color: '#BDD0E2' }}>Select Target Table And Open Seat</p>
                        {tables
                            .filter(t => t.status === 'in_use' && (crossTableMoveFor.isTourn ? (isTournamentTable(t) && t.tournament_id === crossTableMoveFor.tournId) : !isTournamentTable(t)))
                            .map(t => {
                                const targetNum = t.table_number || t.number;
                                const tMax = t.max_seats || 9;
                                const taken = new Set((t.seats || []).map(s => s.seat_number));
                                const openSeats = Array.from({ length: tMax }, (_, i) => i + 1)
                                    .filter(s => !taken.has(s))
                                    .filter(s => !(targetNum === crossTableMoveFor.tableNumber && s === crossTableMoveFor.seat.number));
                                return (
                                    <div key={targetNum} style={{ background: '#040D18', border: '1px solid #445E77', borderRadius: 12, padding: 12 }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                                            <span style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF' }}>Table {targetNum}</span>
                                            <span style={{ fontSize: 12, color: '#BDD0E2' }}>{openSeats.length} Open</span>
                                        </div>
                                        {openSeats.length === 0 ? (
                                            <span style={{ fontSize: 12, color: '#9FB3C8' }}>No Open Seats</span>
                                        ) : (
                                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 6 }}>
                                                {openSeats.map(s => (
                                                    <button
                                                        key={s}
                                                        type="button"
                                                        disabled={playerActionLoading}
                                                        onClick={async () => {
                                                            haptic();
                                                            if (crossTableMoveFor.isTourn && crossTableMoveFor.entryId && crossTableMoveFor.tournId) {
                                                                const fromTable = crossTableMoveFor.fromTable ?? crossTableMoveFor.tableNumber;
                                                                const fromSeat = crossTableMoveFor.fromSeat ?? crossTableMoveFor.seat?.number;
                                                                await moveTournamentPlayer(
                                                                    crossTableMoveFor.tournId,
                                                                    crossTableMoveFor.entryId,
                                                                    targetNum,
                                                                    s,
                                                                    crossTableMoveFor.player_name,
                                                                    fromTable,
                                                                    fromSeat
                                                                );
                                                            } else {
                                                                const json = await callSessionAction(crossTableMoveFor.tableNumber, crossTableMoveFor.seat.number, 'move', { target_table: targetNum, target_seat: s });
                                                                if (json.success) {
                                                                    setToast({ type: 'success', text: `${crossTableMoveFor.player_name} Moved To Table ${targetNum} Seat ${s}` });
                                                                    fetchAll();
                                                                } else {
                                                                    setToast({ type: 'error', text: apiError(json, 'Move Failed') });
                                                                }
                                                            }
                                                            setCrossTableMoveFor(null);
                                                        }}
                                                        style={{ padding: '10px 0', borderRadius: 8, background: '#1054AE', border: 'none', color: '#F2F7FF', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}
                                                    >
                                                        S{s}
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        <button type="button" onClick={() => setCrossTableMoveFor(null)} style={{ padding: '12px', borderRadius: 10, background: '#132A42', border: 'none', color: '#BDD0E2', fontSize: 14, fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
                    </div>
                </div>
            )}

            {/* ── HIGH HAND ALERT MODAL ── */}
            {highHandModal && (
                <div style={{ position: 'fixed', inset: 0, zIndex: 10006, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
                    <div
                        role="button"
                        tabIndex={0}
                        aria-label="Close High Hand Alert Modal"
                        onClick={() => setHighHandModal(false)}
                        onKeyDown={(e) => handleBackdropKey(e, () => setHighHandModal(false))}
                        style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.85)' }}
                    />
                    <div style={{ position: 'relative', background: '#0A1829', border: '2px solid rgba(16, 84, 174,0.5)', borderRadius: 18, padding: 24, width: '100%', maxWidth: 380, display: 'flex', flexDirection: 'column', gap: 12 }}>
                        <h3 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: '#F2F7FF', display: 'flex', alignItems: 'center', gap: 8 }}>
                            <Trophy size={20} /> High Hand Alert
                        </h3>
                        <input
                            type="text"
                            value={hhPlayerName}
                            onChange={e => setHhPlayerName(e.target.value)}
                            placeholder="Player Name"
                            style={{ padding: '12px 14px', borderRadius: 10, background: '#040D18', border: '1px solid #445E77', color: '#F2F7FF', fontSize: 14 }}
                        />
                        <input
                            type="text"
                            value={hhDescription}
                            onChange={e => setHhDescription(e.target.value)}
                            placeholder="Hand Description (Example: Aces Full Of Kings)"
                            style={{ padding: '12px 14px', borderRadius: 10, background: '#040D18', border: '1px solid #445E77', color: '#F2F7FF', fontSize: 14 }}
                        />
                        <div style={{ display: 'flex', gap: 10 }}>
                            <button type="button" onClick={() => setHighHandModal(false)} style={{ flex: 1, padding: '12px', borderRadius: 10, background: '#132A42', border: 'none', color: '#BDD0E2', fontSize: 14, fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
                            <button
                                type="button"
                                onClick={submitTrayHighHand}
                                disabled={hhBusy || !hhPlayerName.trim() || !hhDescription.trim()}
                                style={{ flex: 1, padding: '12px', borderRadius: 10, background: '#1054AE', border: 'none', color: '#F2F7FF', fontSize: 14, fontWeight: 700, cursor: 'pointer', opacity: (hhBusy || !hhPlayerName.trim() || !hhDescription.trim()) ? 0.5 : 1 }}
                            >
                                {hhBusy ? 'Sending...' : 'Submit Alert'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* ── DEALER SCAN-IN MODAL ── */}
            {scanningTable && (
                <div style={{ position: 'fixed', inset: 0, zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <div
                        role="button"
                        tabIndex={0}
                        aria-label="Close Dealer Scan Modal"
                        onClick={() => { haptic('light'); closeDealerScan(); }}
                        onKeyDown={(e) => handleBackdropKey(e, () => { haptic('light'); closeDealerScan(); })}
                        style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.8)' }}
                    />
                    <div style={{
                        position: 'relative',
                        background: '#0A1829',
                        borderRadius: 16,
                        width: '90%',
                        maxWidth: 400,
                        padding: 24,
                        border: '2px solid #2A4560',
                        boxShadow: '0 20px 60px rgba(0,0,0,0.5)',
                    }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
                            <div>
                                <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#F2F7FF' }}>Dealer Scan-In</h3>
                                <p style={{ margin: 0, fontSize: 12, color: '#BDD0E2' }}>Table {scanningTable}</p>
                            </div>
                            <button type="button" onClick={() => { haptic('light'); closeDealerScan(); }} aria-label="Close Dealer Scan" style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4 }}>
                                <X size={20} color="#BDD0E2" />
                            </button>
                        </div>

                        {scanError && (
                            <div style={{ padding: '8px 12px', background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)', borderRadius: 8, marginBottom: 12, fontSize: 12, color: '#EF4444' }}>
                                {scanError}
                            </div>
                        )}

                        {scanResult ? (
                            <div style={{ textAlign: 'center', padding: '20px 0' }}>
                                <CheckCircle size={48} color="#1054AE" style={{ margin: '0 auto 12px' }} />
                                <p style={{ fontSize: 18, fontWeight: 700, color: '#F2F7FF', margin: '0 0 4px' }}>{scanResult.dealer_name}</p>
                                <p style={{ fontSize: 13, color: '#F2F7FF', fontWeight: 600, margin: 0 }}>
                                    {scanResult.queued
                                        ? `Queued For Table ${scanResult.table_number}, Will Sync On Reconnect`
                                        : scanResult.already_active
                                            ? `Already Dealing At Table ${scanResult.table_number}`
                                            : `Assigned To Table ${scanResult.table_number}`}
                                </p>
                                {scanResult.push_string_warning && (
                                    <div style={{ marginTop: 12, padding: '8px 12px', borderRadius: 8, background: 'rgba(239,68,68,0.16)', border: '1px solid rgba(239,68,68,0.5)', color: '#FCA5A5', fontSize: 12, fontWeight: 600 }}>
                                        {scanResult.push_string_warning}
                                    </div>
                                )}
                                {!scanResult.queued && !scanResult.already_active && typeof onUndoDealerPush === 'function' && (
                                    <button
                                        type="button"
                                        disabled={undoingDealerPush}
                                        onClick={() => { haptic('light'); onUndoDealerPush(); }}
                                        style={{ marginTop: 14, padding: '8px 16px', background: '#2A4560', color: '#F2F7FF', border: '1px solid #445E77', borderRadius: 8, cursor: undoingDealerPush ? 'not-allowed' : 'pointer', fontWeight: 600, fontSize: 12 }}
                                    >
                                        {undoingDealerPush ? 'Undoing...' : 'Wrong Table? Undo Push'}
                                    </button>
                                )}
                            </div>
                        ) : (
                            <>

                                {scanCameraActive ? (
                                    <div style={{ textAlign: 'center' }}>
                                        <div style={{ position: 'relative', borderRadius: 12, overflow: 'hidden', background: '#040D18', marginBottom: 12 }}>
                                            <video
                                                ref={videoRef}
                                                autoPlay
                                                playsInline
                                                muted
                                                style={{ width: '100%', display: 'block', borderRadius: 12, background: '#040D18' }}
                                            />
                                            {/* High-contrast dim-room QR framing reticle */}
                                            <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
                                                <div style={{ width: 160, height: 160, border: '2px solid rgba(242,247,255,0.85)', borderRadius: 12, boxShadow: '0 0 0 9999px rgba(4,13,24,0.35)' }} />
                                            </div>
                                            {dealerCameraPaused && (
                                                <div style={{ position: 'absolute', inset: 0, background: 'rgba(4,13,24,0.86)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
                                                    <p style={{ margin: 0, fontSize: 13, fontWeight: 700, color: '#F2F7FF' }}>Camera Paused</p>
                                                    <button
                                                        type="button"
                                                        onClick={() => { haptic('light'); startDealerCamera(); }}
                                                        style={{ padding: '8px 18px', background: '#1054AE', color: '#F2F7FF', border: 'none', borderRadius: 8, cursor: 'pointer', fontWeight: 700, fontSize: 13 }}
                                                    >
                                                        Resume Camera
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                        <div style={{ display: 'flex', justifyContent: 'center', flexWrap: 'wrap', gap: 8 }}>
                                            {typeof onToggleDealerCamera === 'function' && (
                                                <button
                                                    type="button"
                                                    onClick={() => { haptic('light'); onToggleDealerCamera(); }}
                                                    style={{ padding: '8px 14px', background: '#132A42', color: '#F2F7FF', border: '1px solid #445E77', borderRadius: 8, cursor: 'pointer', fontWeight: 600, fontSize: 12 }}
                                                >
                                                    {dealerCameraFacing === 'user' ? 'Switch To Rear Camera' : 'Switch To Front Camera'}
                                                </button>
                                            )}
                                            {dealerTorchSupported && typeof onToggleDealerTorch === 'function' && (
                                                <button
                                                    type="button"
                                                    onClick={() => { haptic('light'); onToggleDealerTorch(); }}
                                                    style={{ padding: '8px 14px', background: dealerTorchOn ? '#1054AE' : '#132A42', color: '#F2F7FF', border: '1px solid #445E77', borderRadius: 8, cursor: 'pointer', fontWeight: 600, fontSize: 12 }}
                                                >
                                                    {dealerTorchOn ? 'Light On' : 'Torch'}
                                                </button>
                                            )}
                                            <button
                                                type="button"
                                                onClick={() => { haptic(); stopDealerCamera(); }}
                                                style={{ padding: '8px 18px', background: '#2A4560', color: '#F2F7FF', border: 'none', borderRadius: 8, cursor: 'pointer', fontWeight: 600, fontSize: 12 }}
                                            >
                                                Cancel
                                            </button>
                                        </div>
                                    </div>
                                ) : (
                                    <div style={{ textAlign: 'center' }}>
                                        <div style={{ width: 64, height: 64, background: 'rgba(16, 84, 174,0.1)', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 12px' }}>
                                            <ScanLine size={32} color="#1054AE" />
                                        </div>
                                        <p style={{ fontSize: 13, color: '#BDD0E2', marginBottom: 16 }}>Scan Dealer QR Code To Assign</p>
                                        <button
                                            type="button"
                                            onClick={() => startDealerCamera()}
                                            style={{ padding: '10px 24px', background: '#1054AE', color: '#F2F7FF', border: 'none', borderRadius: 10, cursor: 'pointer', fontWeight: 700, fontSize: 14, display: 'inline-flex', alignItems: 'center', gap: 6 }}
                                        >
                                            <Camera size={16} /> Open Scanner
                                        </button>
                                    </div>
                                )}

                                <div style={{ borderTop: '1px solid #2A4560', marginTop: 16, paddingTop: 14 }}>
                                    <p style={{ fontSize: 12, color: '#BDD0E2', margin: '0 0 8px' }}>Or Enter Employee Number / QR Code:</p>
                                    <div style={{ display: 'flex', gap: 8 }}>
                                        <input
                                            type="text"
                                            value={manualDealerCode}
                                            onChange={e => setManualDealerCode(e.target.value)}
                                            onKeyDown={e => { if (e.key === 'Enter' && !dealerScanSubmitting && manualDealerCode.trim()) handleDealerScan(manualDealerCode.trim()); }}
                                            placeholder="Employee Code Or QR..."
                                            style={{ flex: 1, padding: '10px 12px', borderRadius: 8, background: '#040D18', border: '1px solid #445E77', color: '#F2F7FF', fontSize: 13 }}
                                        />
                                        <button
                                            type="button"
                                            disabled={dealerScanSubmitting || !manualDealerCode.trim()}
                                            onClick={() => { if (!dealerScanSubmitting && manualDealerCode.trim()) handleDealerScan(manualDealerCode.trim()); }}
                                            style={{ padding: '10px 14px', borderRadius: 8, background: '#1054AE', border: 'none', color: '#F2F7FF', fontSize: 13, fontWeight: 700, cursor: (dealerScanSubmitting || !manualDealerCode.trim()) ? 'not-allowed' : 'pointer', opacity: (dealerScanSubmitting || !manualDealerCode.trim()) ? 0.5 : 1 }}
                                        >
                                            {dealerScanSubmitting ? 'Assigning...' : 'Assign'}
                                        </button>
                                    </div>
                                </div>
                            </>
                        )}
                    </div>
                </div>
            )}

            {/* ── PIN UNLOCK MODAL ── */}
            {showPinModal && (
                <div style={{ position: 'fixed', inset: 0, zIndex: 20000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <div
                        role="button"
                        tabIndex={0}
                        aria-label="Close PIN Unlock Modal"
                        onClick={() => { haptic('light'); setShowPinModal(false); }}
                        onKeyDown={(e) => handleBackdropKey(e, () => { haptic('light'); setShowPinModal(false); })}
                        style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.85)' }}
                    />
                    <div data-scrollable="true" style={{
                        position: 'relative',
                        background: '#0A1829',
                        borderRadius: 20,
                        width: '90%',
                        maxWidth: 360,
                        maxHeight: '94dvh',
                        overflowY: 'auto',
                        boxSizing: 'border-box',
                        padding: 32,
                        border: '2px solid #2A4560',
                        boxShadow: '0 20px 60px rgba(0,0,0,0.6)',
                    }}>
                        <div style={{ textAlign: 'center', marginBottom: 24 }}>
                            <div style={{
                                width: 64,
                                height: 64,
                                borderRadius: '50%',
                                margin: '0 auto 12px',
                                background: 'rgba(239,68,68,0.1)',
                                border: '2px solid rgba(239,68,68,0.3)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                            }}>
                                <ShieldCheck size={32} color="#EF4444" />
                            </div>
                            <h3 style={{ margin: 0, fontSize: 20, fontWeight: 800, color: '#F2F7FF' }}>Unlock Tablet</h3>
                            <p style={{ margin: '6px 0 0', fontSize: 13, color: '#9FB3C8' }}>
                                Enter Owner, Manager, Or Admin PIN Or Scan Manager Badge To Unlock
                            </p>
                        </div>

                        <div style={{ display: 'flex', justifyContent: 'center', gap: 10, marginBottom: 20 }}>
                            {[0, 1, 2, 3].map(i => (
                                <div
                                    key={i}
                                    style={{
                                        width: 40,
                                        height: 48,
                                        borderRadius: 10,
                                        background: pinValue.length > i ? '#1054AE' : '#2A4560',
                                        border: `2px solid ${pinValue.length > i ? '#1054AE' : '#445E77'}`,
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        transition: 'all 0.15s',
                                    }}
                                >
                                    {pinValue.length > i && (
                                        <div style={{ width: 12, height: 12, borderRadius: '50%', background: '#F2F7FF' }} />
                                    )}
                                </div>
                            ))}
                        </div>

                        {pinError && (
                            <div style={{
                                padding: '8px 12px',
                                marginBottom: 16,
                                borderRadius: 10,
                                background: 'rgba(239,68,68,0.1)',
                                border: '1px solid rgba(239,68,68,0.3)',
                                color: '#EF4444',
                                fontSize: 13,
                                fontWeight: 600,
                                textAlign: 'center',
                            }}>
                                {pinError}
                            </div>
                        )}

                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginBottom: 16 }}>
                            {[1, 2, 3, 4, 5, 6, 7, 8, 9, null, 0, 'del'].map((key, idx) => (
                                <button
                                    key={idx}
                                    type="button"
                                    aria-label={key === 'del' ? 'Backspace' : undefined}
                                    onClick={() => {
                                        haptic('light');
                                        if (key === null) return;
                                        if (key === 'del') { setPinValue(v => v.slice(0, -1)); setPinError(''); }
                                        else if (pinValue.length < 4) { setPinValue(v => v + key); setPinError(''); }
                                    }}
                                    style={{
                                        padding: '16px 0',
                                        borderRadius: 12,
                                        background: key === null ? 'transparent' : '#2A4560',
                                        border: key === null ? 'none' : '1px solid #445E77',
                                        color: '#F2F7FF',
                                        fontSize: key === 'del' ? 14 : 22,
                                        fontWeight: 700,
                                        cursor: key === null ? 'default' : 'pointer',
                                        visibility: key === null ? 'hidden' : 'visible',
                                        transition: 'background 0.15s',
                                    }}
                                >
                                    {key === 'del' ? '⌫' : key}
                                </button>
                            ))}
                        </div>

                        <button
                            type="button"
                            onClick={() => { haptic('heavy'); handleUnlockAttempt(); }}
                            disabled={pinLoading || pinValue.length !== 4}
                            style={{
                                width: '100%',
                                padding: '14px',
                                borderRadius: 12,
                                background: pinValue.length === 4 ? '#EF4444' : '#2A4560',
                                color: '#F2F7FF',
                                border: 'none',
                                fontSize: 16,
                                fontWeight: 700,
                                cursor: pinValue.length === 4 ? 'pointer' : 'not-allowed',
                                opacity: pinLoading ? 0.7 : 1,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: 8,
                                transition: 'all 0.2s',
                            }}
                        >
                            {pinLoading ? (
                                <><Loader2 size={18} style={{ animation: 'spin 1s linear infinite' }} /> Verifying...</>
                            ) : (
                                <><Unlock size={18} /> Unlock Tablet</>
                            )}
                        </button>

                        <button
                            type="button"
                            onClick={() => { setShowPinModal(false); setPinValue(''); setPinError(''); }}
                            style={{
                                width: '100%',
                                padding: '10px',
                                marginTop: 8,
                                background: 'transparent',
                                border: 'none',
                                borderRadius: 8,
                                color: '#9FB3C8',
                                fontSize: 13,
                                fontWeight: 600,
                                cursor: 'pointer',
                            }}
                        >
                            Cancel
                        </button>
                    </div>
                </div>
            )}
        </>
    );
}
