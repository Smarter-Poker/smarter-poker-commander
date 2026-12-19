/**
 * Table-To-Cage Chip Runner & Fill / Credit Dual-Signoff Drawer
 * Lazy-loaded via next/dynamic({ ssr: false }) in cashier.js and floor-calls.js.
 *
 * Features:
 *  - Create Table Fill, Table Credit, and Player Chip-Runner tickets
 *  - Status badges: Requested, Dispatched, In Transit, Signed, Cancelled
 *  - 1-tap linear stage advance with Dual-Custody Manager PIN input for amounts >= $1,000
 *  - Direct ESC/POS thermal fill slip printing via escposPrinter.js (with browser print fallback)
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Coins, ArrowRight, CheckCircle2, X, Plus, RefreshCw, Printer,
  Lock, ShieldCheck, AlertTriangle, Loader2, Ban, ArrowDownLeft, Layers,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import useClubBranding from '../../../lib/commander/useClubBranding';
import { autoPrintReceipt, buildCashierReceiptHtml } from '../../../lib/commander/receiptTemplates';
import {
  connectThermalPrinter,
  isThermalPrinterConnected,
  isDirectPrintSupported,
} from '../../../lib/commander/escposPrinter';
import { extractErrorMessage, formatCurrency } from './cashierUtils';
import {
  HARDWARE_SCAN_EVENT,
  isCustodyTicketScan,
  isStaffBadgeScan,
} from '../../../lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../../lib/commander/scanFeedback';

import { buildFillReceiptConfig, DUAL_SIGNOFF_THRESHOLD } from './chipFillReceipt';
import { useDialogFocus } from '../shared/Satin';

const TICKET_TYPES = [
  { key: 'table_fill', label: 'Table Fill', Icon: Layers },
  { key: 'table_credit', label: 'Table Credit', Icon: ArrowDownLeft },
  { key: 'chip_runner', label: 'Chip Runner', Icon: Coins },
];

const STATUS_META = {
  requested: {
    label: 'Requested',
    classes: 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40',
    nextStatus: 'dispatched',
    nextLabel: 'Dispatch',
  },
  dispatched: {
    label: 'Dispatched',
    classes: 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40',
    nextStatus: 'in_transit',
    nextLabel: 'Mark In Transit',
  },
  in_transit: {
    label: 'In Transit',
    classes: 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/45',
    nextStatus: 'verified_signed',
    nextLabel: 'Verify & Sign',
  },
  verified_signed: {
    label: 'Signed',
    classes: 'bg-[#0C55C0]/15 text-[#F2F7FF] border border-[#1054AE]/40',
    nextStatus: null,
    nextLabel: null,
  },
  cancelled: {
    label: 'Cancelled',
    classes: 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40',
    nextStatus: null,
    nextLabel: null,
  },
};

const QUICK_FILL_AMOUNTS = [100, 300, 500, 1000, 2500, 5000];

function getTypeLabel(type) {
  const match = TICKET_TYPES.find((t) => t.key === type);
  return match ? match.label : 'Table Fill';
}

export default function ChipFillRunnerDrawer({
  venueId,
  venueName = '',
  selectedPlayer = null,
  tables = [],
  onClose,
  onNotify,
}) {
  const sheetRef = useDialogFocus({ onDismiss: onClose });
  const { clubName, logoUrl } = useClubBranding();
  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorText, setErrorText] = useState('');
  const [filterTab, setFilterTab] = useState('active'); // 'active' | 'completed' | 'all'
  const [showCreateForm, setShowCreateForm] = useState(false);

  // New Ticket Form
  const [ticketType, setTicketType] = useState('table_fill');
  const [tableNumber, setTableNumber] = useState('');
  const [seatNumber, setSeatNumber] = useState('');
  const [playerName, setPlayerName] = useState(selectedPlayer?.player_name || '');
  const [runnerName, setRunnerName] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Stage Advance / Dual-Custody Co-Sign State
  const [busyTicketId, setBusyTicketId] = useState('');
  const [coSignTicketId, setCoSignTicketId] = useState('');
  const [coSignPin, setCoSignPin] = useState('');
  const [confirmCancelId, setConfirmCancelId] = useState('');

  // Thermal Printer State
  const [printerConnected, setPrinterConnected] = useState(false);
  const [directPrintAvailable, setDirectPrintAvailable] = useState(false);
  const [localToast, setLocalToast] = useState(null);
  const [armedCustodyToken, setArmedCustodyToken] = useState('');

  const notify = useCallback(
    (type, text) => {
      setLocalToast({ type, text });
      if (typeof onNotify === 'function') {
        onNotify({ type, text });
      }
    },
    [onNotify]
  );

  // 2-Scan Table Fill / Credit / Drop-Box Custody Handoff Listener
  // Scan #1: Custody ticket QR (CUST1. / FILL- / CRED- / DROP-) -> arms ticket
  // Scan #2: Runner / Dealer / Floor STAFF- / DLR- badge -> verifies custody via /api/commander/custody/sign-ticket
  useEffect(() => {
    if (!venueId) return undefined;
    const onCustodyScan = async (ev) => {
      if (ev?.defaultPrevented) return;
      const parsed = ev?.detail;
      if (!parsed) return;
      if (isCustodyTicketScan(parsed)) {
        const tok = parsed.token || parsed.code || parsed.raw;
        if (!tok) return;
        ev.preventDefault();
        setArmedCustodyToken(tok);
        playScanTone('alert');
        notify('info', 'Custody Ticket Armed - Now Scan Runner Or Dealer Staff Badge QR To Confirm Handoff');
        return;
      }
      if (armedCustodyToken && isStaffBadgeScan(parsed)) {
        const badgeCode = parsed.code || parsed.raw;
        if (!badgeCode) return;
        ev.preventDefault();
        try {
          const res = await commanderFetch('/api/commander/custody/sign-ticket', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'verify_handoff',
              venue_id: venueId,
              token: armedCustodyToken,
              badge_code: badgeCode,
              stage: 'runner_custody_scan',
            }),
          });
          const json = await readJson(res);
          if (!res.ok || !json?.success) {
            playScanTone('error');
            notify('error', extractErrorMessage(json, 'Custody Ticket Verification Failed'));
            return;
          }
          playScanTone('success');
          recordScanTelemetry({
            venueId,
            eventType: 'custody_scan_handoff',
            message: `2-Scan Custody Confirmed By ${badgeCode}`,
          });
          setArmedCustodyToken('');
          notify('success', `2-Scan Custody Handoff Verified (${badgeCode})`);
          broadcastChange('cashier');
        } catch {
          playScanTone('error');
          notify('error', 'Network Error Verifying Custody Handoff');
        }
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onCustodyScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onCustodyScan);
  }, [venueId, armedCustodyToken, notify]);

  useEffect(() => {
    setDirectPrintAvailable(isDirectPrintSupported());
    setPrinterConnected(isThermalPrinterConnected());
  }, []);

  useEffect(() => {
    if (!localToast) return;
    const t = setTimeout(() => setLocalToast(null), 4000);
    return () => clearTimeout(t);
  }, [localToast]);

  const loadTickets = useCallback(
    async (silent = false) => {
      if (!venueId) {
        setLoading(false);
        return;
      }
      if (!silent) setLoading(true);
      else setRefreshing(true);
      setErrorText('');
      try {
        const res = await commanderFetch(`/api/commander/cashier/fills?venue_id=${encodeURIComponent(venueId)}`);
        const json = await readJson(res);
        if (apiFailed(res, json)) {
          setErrorText(extractErrorMessage(json, 'Failed To Load Chip Fill Tickets'));
          return;
        }
        const data = apiData(json);
        setTickets(asArray(data.tickets));
      } catch (err) {
        console.warn('[ChipFillRunnerDrawer] Load error:', err);
        setErrorText('Network Error Loading Chip Fill Tickets');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [venueId]
  );

  useEffect(() => {
    loadTickets(false);
  }, [loadTickets]);

  const handleCreateTicket = async (e) => {
    if (e?.preventDefault) e.preventDefault();
    if (submitting || !venueId) return;
    const parsedTable = parseInt(tableNumber, 10);
    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedTable) || parsedTable <= 0) {
      notify('error', 'Enter A Valid Table Number');
      return;
    }
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      notify('error', 'Enter A Valid Chip Amount');
      return;
    }

    setSubmitting(true);
    try {
      const res = await commanderFetch('/api/commander/cashier/fills', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create',
          venue_id: venueId,
          ticket_type: ticketType,
          table_number: parsedTable,
          seat_number: seatNumber ? parseInt(seatNumber, 10) : null,
          player_name: playerName.trim() || undefined,
          runner_name: runnerName.trim() || undefined,
          amount: parsedAmount,
          note: note.trim() || undefined,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        notify('error', extractErrorMessage(json, 'Failed To Create Fill Ticket'));
        return;
      }
      const d = apiData(json);
      const nextTickets = asArray(d.tickets);
      setTickets(nextTickets);
      const createdTicket = d.ticket || nextTickets[0] || null;
      setShowCreateForm(false);
      setTableNumber('');
      setSeatNumber('');
      setAmount('');
      setNote('');
      broadcastChange('cashier');
      broadcastChange('floor_calls');
      notify('success', `${getTypeLabel(ticketType)} Requested For Table ${parsedTable}`);
      if (createdTicket) {
        handlePrintSlip(createdTicket).catch(() => {});
      }
    } catch (err) {
      console.warn('[ChipFillRunnerDrawer] Create error:', err);
      notify('error', 'Network Error Creating Fill Ticket');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAdvanceTicket = async (ticket, nextStatus, pinOverride = '') => {
    if (!ticket?.id || !nextStatus || busyTicketId) return;
    const requiresPin =
      nextStatus === 'verified_signed' && Number(ticket.amount) >= DUAL_SIGNOFF_THRESHOLD;

    if (requiresPin && !pinOverride.trim()) {
      setCoSignTicketId(ticket.id);
      setCoSignPin('');
      return;
    }

    setBusyTicketId(ticket.id);
    try {
      const res = await commanderFetch('/api/commander/cashier/fills', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'advance',
          venue_id: venueId,
          ticket_id: ticket.id,
          next_status: nextStatus,
          ...(requiresPin ? { co_sign_pin: pinOverride.trim() } : {}),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        notify('error', extractErrorMessage(json, 'Failed To Update Fill Ticket'));
        return;
      }
      const d = apiData(json);
      setTickets(asArray(d.tickets));
      setCoSignTicketId('');
      setCoSignPin('');
      setConfirmCancelId('');
      broadcastChange('cashier');
      broadcastChange('floor_calls');
      const nextLabel = STATUS_META[nextStatus]?.label || 'Updated';
      notify('success', `${ticket.ticket_number || 'Ticket'} Marked ${nextLabel}`);
    } catch (err) {
      console.warn('[ChipFillRunnerDrawer] Advance error:', err);
      notify('error', 'Network Error Updating Fill Ticket');
    } finally {
      setBusyTicketId('');
    }
  };

  const handleConnectPrinter = async () => {
    const result = await connectThermalPrinter();
    if (result.connected) {
      setPrinterConnected(true);
      const pName = result.printer?.name || 'Thermal Printer';
      notify('success', `${pName} Connected`);
    } else {
      notify('error', result.error || 'Could Not Connect Thermal Printer');
    }
  };

  const handlePrintSlip = async (ticket) => {
    if (ticket.ticket_type === 'table_credit' &&
        (!ticket.receipt_previous_dealer?.dealer_name || !(ticket.authorized_by || ticket.co_sign_actor || ticket.signed_by))) {
      notify('error', 'Record The Previous Dealer And Complete Sign-Off Before Printing The Table Credit');
      return;
    }
    const receiptConfig = { ...buildFillReceiptConfig(
      ticket, venueName || clubName, getTypeLabel(ticket.ticket_type), STATUS_META[ticket.status]?.label || 'Requested',
    ), venueLogoUrl: logoUrl };
    const result = await autoPrintReceipt({
      html: buildCashierReceiptHtml(receiptConfig),
      thermalReceipts: [receiptConfig],
      title: receiptConfig.title,
    });
    const label = ticket.ticket_number || 'Ticket';
    notify(
      result.printed ? 'success' : 'error',
      result.printed ? `Slip Sent To Printer For ${label}` : `Could Not Print Slip For ${label}`,
    );
  };

  const activeCount = useMemo(
    () => tickets.filter((t) => !['verified_signed', 'cancelled'].includes(t.status)).length,
    [tickets]
  );

  const visibleTickets = useMemo(() => {
    if (filterTab === 'active') {
      return tickets.filter((t) => !['verified_signed', 'cancelled'].includes(t.status));
    }
    if (filterTab === 'completed') {
      return tickets.filter((t) => ['verified_signed', 'cancelled'].includes(t.status));
    }
    return tickets;
  }, [tickets, filterTab]);

  const parsedFormAmount = Number(amount) || 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex justify-end"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Chip Fills And Runner Dispatch"
    >
      <div
        ref={sheetRef} tabIndex={-1}
        className="w-full max-w-xl h-full bg-[#040D18] border-l border-[#445E77] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3.5 bg-[#0A1829] border-b border-[#445E77] flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-base font-extrabold text-[#F2F7FF] flex items-center gap-2">
              <Coins className="w-5 h-5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
              <span>Chip Runner &amp; Table Fills</span>
              {activeCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-bold">
                  {activeCount} Active
                </span>
              )}
            </h2>
            <p className="text-xs text-[#9FB3C8] mt-0.5">
              Dual-Custody Manager PIN Required For Fills &amp; Credits $1,000+
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {directPrintAvailable && (
              <button
                type="button"
                onClick={handleConnectPrinter}
                className={`px-2.5 py-2 rounded-lg border text-xs font-bold flex items-center gap-1.5 ${
                  printerConnected
                    ? 'bg-[#0C55C0]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                    : 'bg-[#132A42] border-[#445E77] text-[#F2F7FF]'
                }`}
              >
                <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                {printerConnected ? 'Printer Ready' : 'Connect Printer'}
              </button>
            )}
            <button
              type="button"
              onClick={() => loadTickets(true)}
              aria-label="Refresh Tickets"
              className="p-2 rounded-lg bg-[#132A42] border border-[#445E77] text-[#BDD0E2]"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Drawer"
              className="p-2 rounded-lg bg-[#132A42] border border-[#445E77] text-[#BDD0E2]"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Local Feedback Toast */}
        {localToast && (
          <div
            role="status"
            className={`mx-4 mt-3 px-3 py-2 rounded-lg text-xs font-bold flex items-center gap-2 ${
              localToast.type === 'success' || localToast.type === 'info'
                ? 'bg-[#0C55C0]/15 text-[#F2F7FF] border border-[#1054AE]/40'
                : 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40'
            }`}
          >
            {localToast.type === 'success' || localToast.type === 'info' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
            <span>{localToast.text}</span>
          </div>
        )}

        {/* Toolbar & Filter Tabs */}
        <div className="px-4 py-3 bg-[#0A1829]/60 border-b border-[#2A4560] flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5">
            {[
              { key: 'active', label: `Active (${activeCount})` },
              { key: 'completed', label: 'Completed' },
              { key: 'all', label: `All (${tickets.length})` },
            ].map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setFilterTab(t.key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border ${
                  filterTab === t.key
                    ? 'bg-[#0C55C0] border-[#1054AE] text-[#F2F7FF]'
                    : 'bg-[#040D18] border-[#2A4560] text-[#BDD0E2]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setShowCreateForm((v) => !v)}
            className="px-3 py-1.5 rounded-lg bg-[#0C55C0] text-[#F2F7FF] text-xs font-bold flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            {showCreateForm ? 'Hide Form' : 'New Fill / Runner'}
          </button>
        </div>

        {/* Main Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* Create Form */}
          {showCreateForm && (
            <form
              onSubmit={handleCreateTicket}
              className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-3"
            >
              <div className="grid grid-cols-3 gap-2">
                {TICKET_TYPES.map(({ key, label, Icon }) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setTicketType(key)}
                    className={`py-2.5 px-2 rounded-lg border text-xs font-bold flex items-center justify-center gap-1.5 ${
                      ticketType === key
                        ? 'bg-[#0C55C0]/30 border-[#1054AE] text-[#F2F7FF]'
                        : 'bg-[#040D18] border-[#2A4560] text-[#BDD0E2]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                    {label}
                  </button>
                ))}
              </div>

              {asArray(tables).length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {asArray(tables).slice(0, 12).map((tbl) => {
                    const num = String(tbl.table_number || tbl.number || '');
                    if (!num) return null;
                    return (
                      <button
                        key={num}
                        type="button"
                        onClick={() => setTableNumber(num)}
                        className={`px-2.5 py-1 rounded-md text-xs font-bold border ${
                          String(tableNumber) === num
                            ? 'bg-[#0C55C0] border-[#1054AE] text-[#F2F7FF]'
                            : 'bg-[#040D18] border-[#2A4560] text-[#BDD0E2]'
                        }`}
                      >
                        T{num}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-bold text-[#9FB3C8] mb-1">
                    Table Number *
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="500"
                    value={tableNumber}
                    onChange={(e) => setTableNumber(e.target.value)}
                    placeholder="Table #"
                    required
                    className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-[#F2F7FF] focus:outline-none focus:border-[#1054AE]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#9FB3C8] mb-1">
                    Amount ($) *
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="0.01"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="1000"
                    required
                    className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-[#F2F7FF] font-mono focus:outline-none focus:border-[#1054AE]"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {QUICK_FILL_AMOUNTS.map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => setAmount(String(amt))}
                    className={`px-2.5 py-1 rounded-md text-xs font-bold border ${
                      Number(amount) === amt
                        ? 'bg-[#1054AE]/20 border-[#1054AE] text-[#F2F7FF]'
                        : 'bg-[#040D18] border-[#2A4560] text-[#BDD0E2]'
                    }`}
                  >
                    {formatCurrency(amt)}
                  </button>
                ))}
              </div>

              {parsedFormAmount >= DUAL_SIGNOFF_THRESHOLD && (
                <div className="px-3 py-2 rounded-lg bg-[#1054AE]/10 border border-[#1054AE]/40 text-xs font-bold text-[#F2F7FF] flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Dual-Custody Manager PIN Required On Final Signoff</span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-bold text-[#9FB3C8] mb-1">
                    Seat # (Optional)
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="12"
                    value={seatNumber}
                    onChange={(e) => setSeatNumber(e.target.value)}
                    placeholder="Seat #"
                    className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-[#F2F7FF] focus:outline-none focus:border-[#1054AE]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#9FB3C8] mb-1">
                    Runner Name
                  </label>
                  <input
                    type="text"
                    value={runnerName}
                    onChange={(e) => setRunnerName(e.target.value)}
                    placeholder="Chip Runner Name"
                    className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-[#F2F7FF] focus:outline-none focus:border-[#1054AE]"
                  />
                </div>
              </div>

              {ticketType === 'chip_runner' && (
                <div>
                  <label className="block text-xs font-bold text-[#9FB3C8] mb-1">
                    Player Name
                  </label>
                  <input
                    type="text"
                    value={playerName}
                    onChange={(e) => setPlayerName(e.target.value)}
                    placeholder="Seated Player Name"
                    className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-[#F2F7FF] focus:outline-none focus:border-[#1054AE]"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-[#9FB3C8] mb-1">
                  Chip Breakdown Or Notes
                </label>
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Optional Rack Breakdown Or Note"
                  className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-[#F2F7FF] focus:outline-none focus:border-[#1054AE]"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 rounded-xl bg-[#0C55C0] border border-[#1054AE] text-[#F2F7FF] text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                {submitting ? 'Creating Ticket...' : `Create ${getTypeLabel(ticketType)} Ticket`}
              </button>
            </form>
          )}

          {/* Error Display */}
          {errorText && (
            <div className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs font-bold text-[#EF4444]">
              {errorText}
            </div>
          )}

          {/* Tickets List */}
          {loading ? (
            <div className="py-12 flex items-center justify-center">
              <Loader2 className="w-7 h-7 text-[#F2F7FF] animate-spin" />
            </div>
          ) : visibleTickets.length === 0 ? (
            <div className="py-12 text-center bg-[#0A1829] border border-[#2A4560] rounded-xl px-4">
              <Coins className="w-9 h-9 text-[#445E77] mx-auto mb-2" aria-hidden="true" />
              <p className="text-sm font-bold text-[#F2F7FF]">No Chip Fill Tickets</p>
              <p className="text-xs text-[#9FB3C8] mt-1">
                Create A Table Fill, Table Credit, Or Chip Runner Ticket Above
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {visibleTickets.map((ticket) => {
                const meta = STATUS_META[ticket.status] || STATUS_META.requested;
                const isBusy = busyTicketId === ticket.id;
                const needsDualPin =
                  meta.nextStatus === 'verified_signed' &&
                  Number(ticket.amount) >= DUAL_SIGNOFF_THRESHOLD;
                const showPinBox = coSignTicketId === ticket.id;
                const isTerminal =
                  ticket.status === 'verified_signed' || ticket.status === 'cancelled';

                return (
                  <div
                    key={ticket.id}
                    className="bg-[#0A1829] border border-[#2A4560] rounded-xl p-3.5 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-extrabold text-[#F2F7FF]">
                            Table {ticket.table_number}
                            {ticket.seat_number ? ` · Seat ${ticket.seat_number}` : ''}
                          </span>
                          <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[#132A42] text-[#F2F7FF]">
                            {ticket.ticket_number || 'FILL'}
                          </span>
                          <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${meta.classes}`}>
                            {meta.label}
                          </span>
                        </div>
                        <p className="text-xs text-[#9FB3C8] mt-1">
                          {getTypeLabel(ticket.ticket_type)}
                          {ticket.player_name ? ` · ${ticket.player_name}` : ''}
                          {ticket.runner_name ? ` · Runner: ${ticket.runner_name}` : ''}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-base font-extrabold font-mono text-[#F2F7FF]">
                          {formatCurrency(ticket.amount)}
                        </div>
                        {Number(ticket.amount) >= DUAL_SIGNOFF_THRESHOLD && (
                          <div className="text-[10px] font-bold text-[#F2F7FF] flex items-center justify-end gap-1 mt-0.5">
                            <Lock className="w-3 h-3" aria-hidden="true" />
                            {ticket.co_sign_verified ? 'Dual Co-Signed' : 'Dual PIN $1K+'}
                          </div>
                        )}
                      </div>
                    </div>

                    {ticket.note && (
                      <p className="text-xs text-[#BDD0E2] bg-[#040D18] rounded-lg px-2.5 py-1.5 border border-[#2A4560]">
                        {ticket.note}
                      </p>
                    )}

                    {/* Dual-Custody Manager PIN Input */}
                    {showPinBox && needsDualPin && (
                      <div className="p-3 rounded-lg bg-[#040D18] border border-[#1054AE]/50 space-y-2">
                        <p className="text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5">
                          <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                          <span>Manager Or Owner PIN Required To Sign {formatCurrency(ticket.amount)}</span>
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <input
                            type="password"
                            inputMode="numeric"
                            maxLength={8}
                            value={coSignPin}
                            onChange={(e) => setCoSignPin(e.target.value.replace(/\D/g, ''))}
                            placeholder="Enter Manager PIN"
                            autoFocus
                            className="flex-1 min-w-[180px] px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-[#F2F7FF] font-mono tracking-widest focus:outline-none focus:border-[#1054AE]"
                          />
                          <button
                            type="button"
                            disabled={isBusy || coSignPin.length < 4}
                            onClick={() => handleAdvanceTicket(ticket, 'verified_signed', coSignPin)}
                            className="px-3 py-2 rounded-lg bg-[#0C55C0] text-[#F2F7FF] text-xs font-bold disabled:opacity-50"
                          >
                            {isBusy ? 'Verifying...' : 'Confirm Sign'}
                          </button>
                          <button
                            type="button"
                            onClick={() => { setCoSignTicketId(''); setCoSignPin(''); }}
                            className="px-2.5 py-2 rounded-lg bg-[#132A42] text-[#BDD0E2] text-xs font-bold"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Inline Cancel Confirmation */}
                    {confirmCancelId === ticket.id && !isTerminal && (
                      <div className="p-2.5 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/40 flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[#EF4444]">Cancel This Ticket?</span>
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleAdvanceTicket(ticket, 'cancelled')}
                            className="px-2.5 py-1 rounded-md bg-[#EF4444] text-[#F2F7FF] text-xs font-bold"
                          >
                            Confirm Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmCancelId('')}
                            className="px-2.5 py-1 rounded-md bg-[#132A42] text-[#BDD0E2] text-xs font-bold"
                          >
                            Keep
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Ticket Actions */}
                    <div className="flex items-center gap-2 pt-1 flex-wrap">
                      {meta.nextStatus && !showPinBox && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleAdvanceTicket(ticket, meta.nextStatus)}
                          className="flex-1 py-2 px-3 rounded-lg bg-[#0C55C0] border border-[#1054AE] text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50"
                        >
                          {isBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : needsDualPin ? (
                            <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                          ) : (
                            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                          {meta.nextLabel}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handlePrintSlip(ticket)}
                        className="py-2 px-3 rounded-lg bg-[#132A42] border border-[#445E77] text-[#F2F7FF] text-xs font-bold flex items-center gap-1.5"
                      >
                        <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                        Print Slip
                      </button>
                      {!isTerminal && confirmCancelId !== ticket.id && (
                        <button
                          type="button"
                          onClick={() => setConfirmCancelId(ticket.id)}
                          aria-label="Cancel Ticket"
                          className="py-2 px-2.5 rounded-lg bg-[#132A42] border border-[#EF4444]/40 text-[#EF4444] text-xs font-bold flex items-center gap-1"
                        >
                          <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
