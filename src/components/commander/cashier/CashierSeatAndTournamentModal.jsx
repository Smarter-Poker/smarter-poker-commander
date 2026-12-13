/**
 * Cashier Seat In Cash Game & Tournament QR Registration Modal
 * Lazy-loaded via next/dynamic on /commander/cashier (zero First-Load JS impact).
 *
 * Allows cage/cashier staff to use a scanned member QR card directly to:
 *  1. Seat the player into an active cash game table via POST /api/commander/dealer/player-scan-in
 *  2. Register the player into an open tournament via POST /api/commander/tournaments/[id]/register
 *     (or jump to /commander/td/[id]/register?member_id=... with the scanned player pre-selected)
 *
 * Both routes strictly enforce club/venue isolation (403 CARD_OTHER_VENUE) and
 * fail-closed ban/suspension/self-exclusion compliance checks.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import {
  X, QrCode, Loader2, Armchair, Trophy, CheckCircle2, AlertTriangle, ExternalLink, Printer,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { getMemberCardQrPayload } from '../../../lib/commander/memberCardQr';
import { classifyHardwareScan } from '../../../lib/commander/hardwareWedge';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { CASH_TX_PAYMENT_METHOD_OPTIONS } from '../../../lib/commander/paymentMethods';
import { formatSeatAssignmentSlip, autoPrintReceipt } from '../../../lib/commander/receiptTemplates';
import { SatinButton, SatinChip, SatinDialog } from '../shared/Satin';
import { extractErrorMessage } from './cashierUtils';

const OPEN_REG_STATUSES = new Set(['scheduled', 'registration', 'registering', 'running']);

export default function CashierSeatAndTournamentModal({
  mode = 'seat_cash',
  onChangeMode,
  venueId,
  selectedPlayer = null,
  onSelectPlayer,
  onRequestScan,
  onNotify,
  onClose,
}) {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  // Inline QR scan input fallback if no player is selected yet
  const [scanInput, setScanInput] = useState('');
  const [scanningCode, setScanningCode] = useState(false);
  const scanInputRef = useRef(null);
  const lastAutoScanRef = useRef('');

  // Cash seating state
  const [tables, setTables] = useState([]);
  const [selectedTableNum, setSelectedTableNum] = useState('');
  const [selectedSeatNum, setSelectedSeatNum] = useState('');

  // Tournament registration state
  const [tournaments, setTournaments] = useState([]);
  const [payMethod, setPayMethod] = useState('cash');
  const [autoPrintSeatTicket, setAutoPrintSeatTicket] = useState(false);
  const [venueDisplayName, setVenueDisplayName] = useState('');
  const [lastSeatTicket, setLastSeatTicket] = useState(null);
  const [printingSeatTicket, setPrintingSeatTicket] = useState(false);

  const qrPayload = getMemberCardQrPayload(selectedPlayer);
  const playerDisplayName = selectedPlayer
    ? (selectedPlayer.player_name || `${selectedPlayer.first_name || ''} ${selectedPlayer.last_name || ''}`.trim() || 'Member')
    : '';

  const loadData = useCallback(async () => {
    if (!venueId) return;
    setLoading(true);
    setErrorMsg('');
    try {
      if (mode === 'seat_cash') {
        const res = await commanderFetch(`/api/commander/tables?venue_id=${encodeURIComponent(venueId)}`);
        const json = await readJson(res);
        const list = asArray(apiData(json).tables).length > 0
          ? asArray(apiData(json).tables)
          : asArray(json?.data);
        const cashTables = list
          .filter((t) => t && t.status !== 'maintenance' && t.mode !== 'tournament' && t.table_purpose !== 'tournament')
          .sort((a, b) => Number(a.table_number || 0) - Number(b.table_number || 0));
        setTables(cashTables);
        if (cashTables.length > 0 && !selectedTableNum) {
          setSelectedTableNum(String(cashTables[0].table_number));
        }
      } else {
        const res = await commanderFetch(`/api/commander/tournaments?venue_id=${encodeURIComponent(venueId)}`);
        const json = await readJson(res);
        const list = asArray(apiData(json).tournaments).length > 0
          ? asArray(apiData(json).tournaments)
          : asArray(json?.data);
        const openList = list.filter((t) => t && OPEN_REG_STATUSES.has(String(t.status || '').toLowerCase()));
        setTournaments(openList);
      }
    } catch {
      setErrorMsg(mode === 'seat_cash' ? 'Could Not Load Cash Tables' : 'Could Not Load Tournaments');
    } finally {
      setLoading(false);
    }
  }, [mode, venueId, selectedTableNum]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    setLastSeatTicket(null);
  }, [mode, selectedPlayer?.id]);

  // Read venue tablet_ops.auto_print_seat_ticket preference (non-blocking)
  useEffect(() => {
    if (!venueId) return undefined;
    const controller = new AbortController();
    commanderFetch('/api/commander/settings', { signal: controller.signal })
      .then((res) => (res.ok ? readJson(res) : null))
      .then((json) => {
        if (controller.signal.aborted || !json?.success) return;
        const payload = apiData(json);
        setAutoPrintSeatTicket(payload?.desk_customization?.tablet_ops?.auto_print_seat_ticket === true);
        const vName = payload?.venue_profile?.name || payload?.venue_name || '';
        if (vName) setVenueDisplayName(vName);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [venueId]);

  const handlePrintSeatTicket = useCallback(async (ticketPayload, { silent = false } = {}) => {
    if (!ticketPayload) return false;
    setPrintingSeatTicket(true);
    try {
      const slip = formatSeatAssignmentSlip(ticketPayload);
      const printRes = await autoPrintReceipt(slip);
      if (printRes?.printed) {
        if (!silent) {
          onNotify?.({
            type: 'success',
            text: `Seat Ticket Printed For Table ${ticketPayload.tableNumber}, Seat ${ticketPayload.seatNumber}`,
          });
        }
        return true;
      }
      if (!silent) {
        setErrorMsg('Could Not Print Seat Ticket. Check Printer Connection.');
      }
      return false;
    } catch {
      if (!silent) {
        setErrorMsg('Could Not Print Seat Ticket. Check Printer Connection.');
      }
      return false;
    } finally {
      setPrintingSeatTicket(false);
    }
  }, [onNotify]);

  const lookupByCode = useCallback(async (rawCode) => {
    const trimmed = String(rawCode || '').trim();
    if (!trimmed || !venueId || scanningCode) return;
    setScanningCode(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch('/api/commander/members/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qr_code: trimmed, venue_id: venueId, record_visit: false }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setErrorMsg(extractErrorMessage(json, 'Card Scan Failed'));
        return;
      }
      const member = apiData(json).member;
      if (member) {
        onSelectPlayer?.(member);
        setScanInput('');
      }
    } catch {
      setErrorMsg('Network Error Scanning Card');
    } finally {
      setScanningCode(false);
    }
  }, [venueId, scanningCode, onSelectPlayer]);

  const handleManualCodeScan = async (e) => {
    e.preventDefault();
    const liveVal = scanInputRef.current?.value ?? scanInput;
    await lookupByCode(liveVal);
  };

  // Auto-focus scan input when no player is selected yet
  useEffect(() => {
    if (selectedPlayer) return undefined;
    const t = setTimeout(() => {
      try { scanInputRef.current?.focus(); } catch { /* ignore */ }
    }, 40);
    return () => clearTimeout(t);
  }, [selectedPlayer]);

  // Auto-lookup structured QR codes typed without Enter suffix
  useEffect(() => {
    if (selectedPlayer || scanningCode) return undefined;
    const trimmed = scanInput.trim();
    if (!trimmed) {
      lastAutoScanRef.current = '';
      return undefined;
    }
    if (trimmed === lastAutoScanRef.current) return undefined;
    const parsed = classifyHardwareScan(trimmed);
    if (parsed.kind !== 'member_card' || !parsed.code) return undefined;
    const t = setTimeout(() => {
      lastAutoScanRef.current = trimmed;
      lookupByCode(parsed.code);
    }, 260);
    return () => clearTimeout(t);
  }, [selectedPlayer, scanningCode, scanInput, lookupByCode]);

  const handleSeatInCashGame = async () => {
    if (!selectedPlayer || !qrPayload) {
      setErrorMsg('Scan Or Select A Member Card With A Valid QR Code First');
      return;
    }
    const tableNum = parseInt(selectedTableNum, 10);
    if (!Number.isInteger(tableNum) || tableNum < 1) {
      setErrorMsg('Select A Cash Table');
      return;
    }
    setSubmitting(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const res = await commanderFetch('/api/commander/dealer/player-scan-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          qr_code: qrPayload,
          table_number: tableNum,
          ...(selectedSeatNum ? { seat_number: parseInt(selectedSeatNum, 10) } : {}),
          venue_id: venueId,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setErrorMsg(extractErrorMessage(json, 'Could Not Seat Player'));
        return;
      }
      const d = apiData(json);
      const seatLabel = d.seat_number ? ` Seat ${d.seat_number}` : '';
      const text = `Seated ${d.player_name || playerDisplayName} At Table ${d.table_number || tableNum}${seatLabel}`;
      setSuccessMsg(text);
      onNotify?.({ type: 'success', text });
      broadcastChange('tables');
      broadcastChange('members');
      setTimeout(() => onClose?.(), 900);
    } catch {
      setErrorMsg('Network Error Seating Player');
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickRegisterTournament = async (tournament) => {
    if (!selectedPlayer || (!qrPayload && !selectedPlayer.id && !playerDisplayName)) {
      setErrorMsg('Scan Or Select A Member Card First');
      return;
    }
    setSubmitting(true);
    setErrorMsg('');
    setSuccessMsg('');
    setLastSeatTicket(null);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${encodeURIComponent(tournament.id)}/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(qrPayload ? { qr_code: qrPayload } : {}),
          ...(selectedPlayer.user_id || selectedPlayer.id ? { player_id: selectedPlayer.user_id || selectedPlayer.id } : {}),
          player_name: playerDisplayName,
          ...(selectedPlayer.phone ? { player_phone: selectedPlayer.phone } : {}),
          payment_method: payMethod,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setErrorMsg(extractErrorMessage(json, 'Tournament Registration Failed'));
        return;
      }
      const d = apiData(json);
      const tName = tournament.name || 'Tournament';
      const assignedTable = d?.seat_assignment?.table_number ?? d?.entry?.table_number ?? d?.table_number;
      const assignedSeat = d?.seat_assignment?.seat_number ?? d?.entry?.seat_number ?? d?.seat_number;
      const hasAssignedSeat = Boolean(assignedTable && assignedSeat);
      const text = hasAssignedSeat
        ? `Registered For ${tName} - Table ${assignedTable}, Seat ${assignedSeat} (Sent To Table Tablet For Dealer Verification)`
        : d?.is_alternate
          ? `Registered ${playerDisplayName} For ${tName} (Added To Alternates List)`
          : `Registered ${playerDisplayName} For ${tName}`;
      setSuccessMsg(text);
      onNotify?.({ type: 'success', text });
      broadcastChange('tournaments');
      broadcastChange('tables');
      broadcastChange('members');

      if (hasAssignedSeat) {
        const ticketPayload = {
          venueName: venueDisplayName || d?.venue_name || selectedPlayer?.venue_name || 'Poker Room',
          tournamentName: tName,
          playerName: d?.entry?.player_name || playerDisplayName,
          tableNumber: assignedTable,
          seatNumber: assignedSeat,
          startingChips: d?.entry?.current_chips ?? tournament.starting_chips ?? null,
          buyinAmount: (Number(tournament.buyin_amount) || 0) + (Number(tournament.buyin_fee) || 0),
          qrCode: qrPayload || d?.entry?.id || '',
          registeredAt: d?.entry?.registered_at || new Date().toISOString(),
        };
        setLastSeatTicket(ticketPayload);
        const shouldAutoPrint = Boolean(
          autoPrintSeatTicket
          || d?.auto_print_seat_ticket === true
          || d?.tablet_ops?.auto_print_seat_ticket === true
          || d?.desk_customization?.tablet_ops?.auto_print_seat_ticket === true
        );
        if (shouldAutoPrint) {
          handlePrintSeatTicket(ticketPayload, { silent: true }).catch(() => {});
        }
      } else {
        setTimeout(() => onClose?.(), 1000);
      }
    } catch {
      setErrorMsg('Network Error Registering Player');
    } finally {
      setSubmitting(false);
    }
  };

  const currentTable = tables.find((t) => String(t.table_number) === String(selectedTableNum));
  const maxSeats = Number(currentTable?.max_seats) || 9;

  return (
    <SatinDialog
      id="cashier-seat-and-tournament"
      open={true}
      onDismiss={onClose}
      label={mode === 'seat_cash' ? 'Seat In Cash Game' : 'Tournament Registration'}
      sheetClassName="bg-[#0A1829] border border-[#445E77] rounded-2xl w-full max-w-lg max-h-[88vh] overflow-y-auto p-5 shadow-2xl text-[#F2F7FF]"
    >
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-lg font-bold flex items-center gap-2">
            {mode === 'seat_cash'
              ? <><Armchair className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" /> Seat In Cash Game</>
              : <><Trophy className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" /> Tournament Registration</>}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Modal"
            className="p-1.5 rounded-lg text-[#BDD0E2] hover:bg-[#132A42]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {typeof onChangeMode === 'function' && (
          <div className="grid grid-cols-2 gap-2 mb-4" role="tablist" aria-label="Cashier QR Action Mode">
            <SatinButton
              variant={mode === 'register_tournament' ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => onChangeMode('register_tournament')}
              className="inline-flex items-center justify-center gap-1.5 text-xs"
            >
              <Trophy className="w-3.5 h-3.5" aria-hidden="true" /> Tournament Registration
            </SatinButton>
            <SatinButton
              variant={mode === 'seat_cash' ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => onChangeMode('seat_cash')}
              className="inline-flex items-center justify-center gap-1.5 text-xs"
            >
              <Armchair className="w-3.5 h-3.5" aria-hidden="true" /> Seat In Cash Game
            </SatinButton>
          </div>
        )}

        {/* Selected Player Banner or Quick QR Scan */}
        <div className="bg-[#040D18] border border-[#445E77] rounded-xl p-3.5 mb-4">
          {selectedPlayer ? (
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-bold text-[#F2F7FF] truncate">{playerDisplayName}</p>
                <p className="text-xs font-mono text-[#BDD0E2] truncate">
                  {selectedPlayer.member_number || qrPayload || 'No Card Code'}
                  {typeof selectedPlayer.time_balance_minutes === 'number'
                    ? ` · ${Math.floor(selectedPlayer.time_balance_minutes / 60)}h ${selectedPlayer.time_balance_minutes % 60}m Time`
                    : ''}
                  {typeof selectedPlayer.comp_balance === 'number'
                    ? ` · $${Number(selectedPlayer.comp_balance || 0).toFixed(2)} Comps`
                    : ''}
                </p>
              </div>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => onRequestScan?.()}
                className="inline-flex items-center gap-1.5 shrink-0 text-xs"
              >
                <QrCode className="w-3.5 h-3.5" /> Scan Different Card
              </SatinButton>
            </div>
          ) : (
            <div className="space-y-2.5">
              <p className="text-xs font-semibold text-[#BDD0E2]">
                Scan A Member QR Card (Camera Or Bluetooth / USB Scanner) Or Enter Card Number
              </p>
              <form onSubmit={handleManualCodeScan} className="flex gap-2">
                <input
                  ref={scanInputRef}
                  type="text"
                  value={scanInput}
                  onChange={(e) => setScanInput(e.target.value)}
                  placeholder="Scan QR Code Or Card Number..."
                  className="flex-1 bg-[#132A42] border border-[#5A7590] rounded-lg px-3 py-2 text-sm text-[#F2F7FF] outline-none focus:border-[#1054AE]"
                />
                <SatinButton variant="primary" size="sm" type="submit" disabled={scanningCode || !scanInput.trim()}>
                  {scanningCode ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Lookup'}
                </SatinButton>
              </form>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => onRequestScan?.()}
                className="w-full inline-flex items-center justify-center gap-1.5 text-xs"
              >
                <QrCode className="w-3.5 h-3.5" /> Open Camera QR Scanner
              </SatinButton>
            </div>
          )}
        </div>

        {errorMsg && (
          <div role="alert" className="mb-3 p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/50 text-xs font-semibold text-[#EF4444] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {successMsg && (
          <div role="status" className="mb-3 p-3 rounded-xl bg-[#1054AE]/25 border border-[#1054AE] text-xs font-semibold text-[#F2F7FF] space-y-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{successMsg}</span>
            </div>
            {lastSeatTicket && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={printingSeatTicket}
                  onClick={() => handlePrintSeatTicket(lastSeatTicket)}
                  data-testid="cashier-print-seat-ticket-btn"
                  className="inline-flex items-center gap-1.5 text-xs"
                >
                  {printingSeatTicket
                    ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    : <Printer className="w-3.5 h-3.5" aria-hidden="true" />}
                  {printingSeatTicket ? 'Printing Ticket...' : 'Print Seat Ticket'}
                </SatinButton>
                <SatinButton
                  variant="ghost"
                  size="sm"
                  onClick={() => onClose?.()}
                  className="text-xs"
                >
                  Done
                </SatinButton>
              </div>
            )}
          </div>
        )}

        {loading ? (
          <div className="py-10 flex justify-center">
            <Loader2 className="w-6 h-6 animate-spin text-[#F2F7FF]" />
          </div>
        ) : mode === 'seat_cash' ? (
          <div className="space-y-4">
            {tables.length === 0 ? (
              <p className="text-sm text-[#BDD0E2] text-center py-6">
                No Active Cash Tables Found At This Club.
              </p>
            ) : (
              <>
                <div>
                  <label className="block text-xs font-semibold text-[#BDD0E2] mb-1.5">Select Cash Table</label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {tables.map((t) => {
                      const active = String(t.table_number) === String(selectedTableNum);
                      return (
                        <SatinChip
                          key={t.id || t.table_number}
                          selected={active}
                          onClick={() => {
                            setSelectedTableNum(String(t.table_number));
                            setSelectedSeatNum('');
                          }}
                          className="w-full justify-center py-2 text-xs"
                        >
                          Table {t.table_number}
                          {t.stakes ? ` (${t.stakes})` : ''}
                        </SatinChip>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#BDD0E2] mb-1.5">
                    Seat Number (Optional - Leave Auto For First Open Seat)
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    <SatinChip selected={selectedSeatNum === ''} onClick={() => setSelectedSeatNum('')}>
                      Auto Seat
                    </SatinChip>
                    {Array.from({ length: maxSeats }, (_, idx) => String(idx + 1)).map((seat) => (
                      <SatinChip
                        key={seat}
                        selected={selectedSeatNum === seat}
                        onClick={() => setSelectedSeatNum(seat)}
                      >
                        Seat {seat}
                      </SatinChip>
                    ))}
                  </div>
                </div>

                <SatinButton
                  variant="primary"
                  onClick={handleSeatInCashGame}
                  disabled={submitting || !selectedPlayer || !qrPayload || !selectedTableNum}
                  className="w-full py-3 flex items-center justify-center gap-2 font-bold"
                >
                  {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Armchair className="w-4 h-4" />}
                  {submitting ? 'Seating Player...' : 'Seat Player In Cash Game'}
                </SatinButton>
              </>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-[#BDD0E2] mb-1.5">Payment Method</label>
              <div className="flex flex-wrap gap-1.5">
                {CASH_TX_PAYMENT_METHOD_OPTIONS.map((pm) => (
                  <SatinChip
                    key={pm.value}
                    selected={payMethod === pm.value}
                    onClick={() => setPayMethod(pm.value)}
                  >
                    {pm.label}
                  </SatinChip>
                ))}
              </div>
            </div>

            {tournaments.length === 0 ? (
              <div className="text-center py-6 space-y-3">
                <p className="text-sm text-[#BDD0E2]">No Open Tournaments Available For Registration.</p>
                <SatinButton
                  variant="secondary"
                  onClick={() => {
                    onClose?.();
                    router.push('/commander/tournament-controls');
                  }}
                >
                  Open Tournament Controls
                </SatinButton>
              </div>
            ) : (
              <div className="space-y-2.5">
                {tournaments.map((t) => {
                  const totalBuyIn = (Number(t.buyin_amount) || 0) + (Number(t.buyin_fee) || 0);
                  const regHref = selectedPlayer?.id
                    ? `/commander/td/${encodeURIComponent(t.id)}/register?member_id=${encodeURIComponent(selectedPlayer.id)}`
                    : `/commander/td/${encodeURIComponent(t.id)}/register`;
                  return (
                    <div
                      key={t.id}
                      className="bg-[#040D18] border border-[#445E77] rounded-xl p-3.5 space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-[#F2F7FF] truncate">{t.name || 'Tournament'}</p>
                          <p className="text-xs text-[#BDD0E2]">
                            Buy-In ${totalBuyIn.toLocaleString()} · {String(t.status || 'open').replace(/_/g, ' ').toUpperCase()}
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <SatinButton
                          variant="primary"
                          size="sm"
                          disabled={submitting || !selectedPlayer}
                          onClick={() => handleQuickRegisterTournament(t)}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 text-xs"
                        >
                          {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trophy className="w-3.5 h-3.5" />}
                          {qrPayload ? 'Register By QR' : 'Register Player'}
                        </SatinButton>
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            onClose?.();
                            router.push(regHref);
                          }}
                          className="inline-flex items-center justify-center gap-1.5 text-xs"
                        >
                          <ExternalLink className="w-3.5 h-3.5" /> Full Registration
                        </SatinButton>
                      </div>
                    </div>
                  );
                })}
                <div className="pt-2 border-t border-[#445E77]/60 flex justify-end">
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      onClose?.();
                      router.push('/commander/tournament-controls');
                    }}
                    className="text-xs"
                  >
                    Open Tournament Controls
                  </SatinButton>
                </div>
              </div>
            )}
          </div>
        )}
    </SatinDialog>
  );
}
