import { useState, useMemo } from 'react';
import {
  CheckSquare,
  Award,
  Shuffle,
  AlertTriangle,
  Ticket,
  Coins,
  CalendarCheck,
  Printer,
  ChevronDown,
  ChevronUp,
  Clock,
  ShieldAlert,
} from 'lucide-react';
import { qualificationReason, rosterStatus, playerStackSummary } from '../../lib/commander/freerollRoster';
import { normalizeFreerollSettings } from '../../lib/commander/freerollTemplates';
import { broadcastChange } from '../../lib/commander/useCommanderSync';
import { commanderFetch } from '../../lib/commander/commanderFetch';
import { SatinButton } from './shared/Satin';

function formatSessionTimestamp(iso) {
  if (!iso) return 'Recorded Session';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function broadcastFreerollSync(freerollId, action = 'roster_update') {
  if (typeof BroadcastChannel === 'undefined') return;
  const payload = { type: 'freeroll_updated', freeroll_id: freerollId, action, ts: Date.now() };
  for (const ch of ['commander_sync', 'commander-sync']) {
    try {
      const bc = new BroadcastChannel(ch);
      bc.postMessage(payload);
      bc.close();
    } catch {
      // Ignore BroadcastChannel errors
    }
  }
}

function formatDisputeCreditHours(minutes) {
  const mins = Math.max(0, Number(minutes) || 0);
  const hrs = Math.round((mins / 60) * 10) / 10;
  return `+${hrs}h Dispute Credit`;
}

export default function FreerollRoster({
  event,
  rows,
  venueName = 'Poker Room',
  onRefresh,
  onRemove,
  onToast,
}) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('All');
  const [busyId, setBusyId] = useState(null);
  const [bulkBusy, setBulkBusy] = useState(null);
  const [error, setError] = useState('');
  const [expandedSessions, setExpandedSessions] = useState({});
  const [printingId, setPrintingId] = useState(null);

  const settings = useMemo(() => normalizeFreerollSettings(event?.settings), [event?.settings]);

  const visible = rows.filter(
    (row) =>
      (filter === 'All' || rosterStatus(row) === filter) &&
      (row.player_name || '').toLowerCase().includes(search.trim().toLowerCase())
  );

  const frozen = ['cancelled', 'completed'].includes(event?.status);
  const isBusy = busyId !== null || bulkBusy !== null;

  const bulkCheckInIds = useMemo(
    () => rows.filter((r) => r.is_qualified && !r.attendance?.checked_in_at).map((r) => r.id),
    [rows]
  );

  async function sendPatch(row, payload, successMsg = '') {
    setBusyId(row.id);
    setError('');
    try {
      const response = await commanderFetch(`/api/commander/freerolls/${event.id}/qualifications`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qualification_id: row.id, ...payload }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.error?.message || result.error || 'Could Not Update Roster');
      }
      if (successMsg && onToast) onToast('success', successMsg);
      broadcastChange('freeroll-attendance');
      broadcastFreerollSync(event.id, payload.action || 'patch');
    } catch (err) {
      setError(err.message || 'Could Not Update Roster');
    } finally {
      await onRefresh(event.id);
      setBusyId(null);
    }
  }

  async function sendRowOperation(row, action, successMsg) {
    setBusyId(row.id);
    setError('');
    try {
      const response = await commanderFetch(`/api/commander/freerolls/${event.id}/operations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, qualification_id: row.id }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.error?.message || result.error || 'Could Not Complete Operation');
      }
      if (onToast) onToast('success', result.message || successMsg);
      broadcastChange('freeroll-attendance');
      broadcastFreerollSync(event.id, action);
    } catch (err) {
      setError(err.message || 'Could Not Complete Operation');
    } finally {
      await onRefresh(event.id);
      setBusyId(null);
    }
  }

  async function sendBulkPatch(action, extraPayload = {}, successMsg = '') {
    setBulkBusy(action);
    setError('');
    try {
      const response = await commanderFetch(`/api/commander/freerolls/${event.id}/qualifications`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extraPayload }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.error?.message || result.error || 'Could Not Run Bulk Roster Action');
      }
      if (onToast) onToast('success', result.message || successMsg || 'Bulk Roster Action Completed');
      broadcastChange('freeroll-attendance');
      broadcastFreerollSync(event.id, action);
    } catch (err) {
      setError(err.message || 'Could Not Run Bulk Roster Action');
    } finally {
      await onRefresh(event.id);
      setBulkBusy(null);
    }
  }

  const toggleSessionBreakdown = (rowId) => {
    setExpandedSessions((prev) => ({ ...prev, [rowId]: !prev[rowId] }));
  };

  async function handlePrintThermalTicket(row, stack) {
    if (printingId) return;
    setPrintingId(row.id);
    try {
      const { printFreerollSeatVoucherThermal } = await import('../../lib/commander/freerollExports');
      const result = await printFreerollSeatVoucherThermal({
        freeroll: event,
        playerName: row.player_name || 'Verified Member',
        tierLabel: stack.tierLabel,
        startingChips: stack.startingChips,
        bonusChips: stack.bonusChips,
        seatDrawTable: row.seat_draw_table || null,
        seatDrawSeat: row.seat_draw_seat || null,
        venueName,
      });
      if (onToast) {
        if (result?.ok) {
          onToast('success', `Seat Ticket Sent For ${row.player_name || 'Player'}`);
        } else {
          onToast('error', 'Could Not Open Thermal Seat Ticket');
        }
      }
    } catch {
      if (onToast) onToast('error', 'Could Not Print Thermal Seat Ticket');
    } finally {
      setPrintingId(null);
    }
  }

  return (
    <section aria-label="Free Roll Roster" className="space-y-2">
      {/* Bulk Action Toolbar */}
      {!frozen && rows.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F]">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#9FB3C8]">
            Floor Bulk Actions
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <SatinButton
              variant="primary"
              size="sm"
              disabled={isBusy || bulkCheckInIds.length === 0}
              onClick={() =>
                sendBulkPatch(
                  'bulk_check_in',
                  { qualification_ids: bulkCheckInIds },
                  `Checked In ${bulkCheckInIds.length} Qualified Players`
                )
              }
              className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
            >
              <CheckSquare className="w-3.5 h-3.5" />
              {bulkBusy === 'bulk_check_in' ? 'Checking In...' : 'Bulk Check-In'}
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={isBusy}
              onClick={() =>
                sendBulkPatch('bulk_early_bird', {}, 'Early Bird Bonus Chips Awarded')
              }
              className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
            >
              <Award className="w-3.5 h-3.5" />
              {bulkBusy === 'bulk_early_bird' ? 'Awarding...' : 'Award Early Bird'}
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={isBusy}
              onClick={() =>
                sendBulkPatch('bulk_seat_draw', {}, 'Balanced Table And Seat Draw Generated')
              }
              className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
            >
              <Shuffle className="w-3.5 h-3.5" />
              {bulkBusy === 'bulk_seat_draw' ? 'Drawing...' : 'Auto Seat Draw'}
            </SatinButton>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <input
          type="search"
          aria-label="Search Roster By Player Name"
          placeholder="Search Player Name"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="cmd-input min-w-0 flex-1 p-2 text-sm"
        />
        <select
          aria-label="Filter Roster Status"
          className="cmd-input p-2 text-sm"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          {['All', 'Qualified', 'Registered', 'Checked In', 'Alternate', 'In Progress'].map((status) => (
            <option key={status} value={status}>
              {status}
            </option>
          ))}
        </select>
      </div>

      {error && (
        <p role="alert" className="text-xs text-[#EF4444] bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg px-3 py-2">
          {error}
        </p>
      )}

      {visible.map((row) => {
        const status = rosterStatus(row);
        const stack = playerStackSummary(event, row);
        const hasRedeemedPoints = Number(row.points_redeemed) > 0 && !row.points_refunded;
        const rsvpLabel =
          row.rsvp_status === 'confirmed'
            ? 'RSVP: Confirmed'
            : row.rsvp_status === 'declined'
              ? 'RSVP: Declined'
              : row.rsvp_status === 'no_show'
                ? 'RSVP: No-Show'
                : null;
        const rsvpTone =
          row.rsvp_status === 'confirmed'
            ? 'bg-[#1054AE]/20 text-[#F2F7FF] border-[#1054AE]/50'
            : 'bg-[#EF4444]/10 text-[#EF4444] border-[#EF4444]/40';

        const hasLowIntegrityScore =
          row.integrity_score !== undefined &&
          row.integrity_score !== null &&
          Number.isFinite(Number(row.integrity_score)) &&
          Number(row.integrity_score) < 90;
        const integrityFlags = Array.isArray(row.integrity_flags)
          ? row.integrity_flags.filter(Boolean)
          : [];
        const showIntegrityBadge = hasLowIntegrityScore || integrityFlags.length > 0;
        const integritySummary = [
          hasLowIntegrityScore ? `Integrity ${Math.round(Number(row.integrity_score))}%` : null,
          integrityFlags.length > 0 ? integrityFlags.join(', ') : null,
        ]
          .filter(Boolean)
          .join(' · ');

        const disputeAdjustedMins = Math.max(0, Number(row.dispute_adjusted_minutes) || 0);

        return (
          <div className="cmd-panel flex flex-wrap items-center gap-3 p-3" key={row.id}>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                {row.seat_priority ? (
                  <span className="text-xs font-bold text-[#9FB3C8] bg-[#0D192E] border border-[#1E3A5F] rounded px-1.5 py-0.5">
                    #{row.seat_priority}
                  </span>
                ) : null}
                <strong className="break-words text-white">{row.player_name || 'Unnamed Player'}</strong>
                {stack.tierLabel && stack.tierLabel !== 'Standard' ? (
                  <span className="text-[11px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded bg-[#1054AE]/20 text-[#F2F7FF] border border-[#1054AE]/40">
                    {stack.tierLabel}
                  </span>
                ) : null}
                {rsvpLabel ? (
                  <span className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${rsvpTone}`}>
                    {rsvpLabel}
                  </span>
                ) : null}
                {row.seat_draw_table && row.seat_draw_seat ? (
                  <span
                    data-testid={`roster-seat-badge-${row.id}`}
                    className="text-[11px] font-bold px-2 py-0.5 rounded bg-[#2D53D3]/20 text-[#F2F7FF] border border-[#2D53D3]/50"
                  >
                    T{row.seat_draw_table}-S{row.seat_draw_seat}
                  </span>
                ) : null}
                {disputeAdjustedMins > 0 ? (
                  <span
                    data-testid={`roster-dispute-credit-badge-${row.id}`}
                    className="text-[11px] font-semibold px-2 py-0.5 rounded bg-[#1054AE]/25 text-[#F2F7FF] border border-[#1054AE]/60"
                  >
                    {formatDisputeCreditHours(disputeAdjustedMins)}
                  </span>
                ) : null}
                {showIntegrityBadge ? (
                  <span
                    data-testid={`roster-integrity-badge-${row.id}`}
                    title={integritySummary}
                    className="text-[11px] font-semibold px-2 py-0.5 rounded bg-[#EF4444]/10 text-[#EF4444] border border-[#EF4444]/40 inline-flex items-center gap-1"
                  >
                    <ShieldAlert className="w-3 h-3" />
                    {integritySummary}
                  </span>
                ) : null}
                {row.early_bird_awarded || row.early_bird ? (
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-[#1054AE]/20 text-[#F2F7FF] border border-[#1054AE]/40">
                    Early Bird
                  </span>
                ) : null}
                {row.dealer_addon_paid ? (
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-[#1565D0]/20 text-[#F2F7FF] border border-[#1565D0]/50">
                    Dealer Add-On Paid
                    {Number(row.dealer_addon_amount) > 0 ? ` ($${Number(row.dealer_addon_amount)})` : ''}
                  </span>
                ) : null}
                {row.seeded_entry_id ? (
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-[#2D53D3]/30 text-[#FFFFFF] border border-[#2D53D3]/60">
                    Seeded
                  </span>
                ) : null}
                {Number(row.raffle_tickets) > 0 ? (
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-[#0D192E] text-[#BDD0E2] border border-[#1E3A5F] inline-flex items-center gap-1">
                    <Ticket className="w-3 h-3" />
                    {row.raffle_tickets} {Number(row.raffle_tickets) === 1 ? 'Ticket' : 'Tickets'}
                  </span>
                ) : null}
                {row.audit_flag ? (
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-[#EF4444]/10 text-[#EF4444] border border-[#EF4444]/40 inline-flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3" />
                    {row.audit_flag}
                  </span>
                ) : null}
                {Number(row.bagged_chips) > 0 ? (
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-[#2D53D3]/25 text-[#F2F7FF] border border-[#2D53D3]/50">
                    Bag: {Number(row.bagged_chips).toLocaleString()}
                  </span>
                ) : null}
                {row.deferred_to_freeroll_id ? (
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-[#132240] text-[#BDD0E2] border border-[#1E3A5F]">
                    Deferred
                  </span>
                ) : null}
                {Number(row.voucher_claimed_amount) > 0 ? (
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-[#1054AE]/25 text-[#F2F7FF] border border-[#1054AE]/50">
                    Voucher: ${Number(row.voucher_claimed_amount).toLocaleString()}
                  </span>
                ) : null}
              </div>

              <p className="text-sm text-[#A9BDD1] mt-0.5">{qualificationReason(event, row)}</p>

              <div className="flex flex-wrap items-center gap-3 mt-1 text-xs text-[#9FB3C8]">
                <span>
                  Stack: <strong className="text-[#F2F7FF]">{stack.totalChips.toLocaleString()}</strong>
                  {stack.bonusChips > 0
                    ? ` (${stack.startingChips.toLocaleString()} + ${stack.bonusChips.toLocaleString()} Bonus)`
                    : ''}
                </span>
                {Number(row.points_earned) > 0 && event?.qualification_type !== 'high_hand' ? (
                  <span>{Number(row.points_earned).toLocaleString()} Pts</span>
                ) : null}
                {Number(row.hours_logged) > 0 && event?.qualification_type !== 'cash_hours' ? (
                  <span>{Number(row.hours_logged)} Hrs</span>
                ) : null}
                {hasRedeemedPoints ? (
                  <span className="text-[#F2F7FF] font-semibold">
                    Redeemed: {Number(row.points_redeemed).toLocaleString()} Pts
                  </span>
                ) : null}
              </div>

              {row.override_reason ? (
                <p className="text-xs text-[#9FB3C8] mt-1">
                  Override Reason: <span className="text-[#BDD0E2]">{row.override_reason}</span>
                </p>
              ) : null}
            </div>

            <span className="px-2 py-0.5 rounded text-xs font-semibold uppercase bg-[#0D192E] border border-[#1E3A5F] text-[#F2F7FF]">
              {status}
            </span>

            <div className="flex flex-wrap items-center gap-1.5">
              {!frozen && row.is_qualified && ['Qualified', 'Registered'].includes(status) && (
                <button
                  type="button"
                  className="sd-button"
                  disabled={isBusy}
                  onClick={() => sendPatch(row, { action: status === 'Qualified' ? 'register' : 'check_in' })}
                >
                  {status === 'Qualified' ? 'Register' : 'Check In'}
                </button>
              )}

              {!frozen && row.is_qualified && !row.attendance?.checked_in_at && (
                <button
                  type="button"
                  className="sd-button"
                  disabled={isBusy}
                  onClick={() => sendPatch(row, { action: 'toggle_alternate', is_alternate: !row.is_alternate })}
                >
                  {row.is_alternate ? 'Promote Seat' : 'Alternate'}
                </button>
              )}

              {!frozen && row.rsvp_status === 'pending' && (
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={isBusy}
                  onClick={() =>
                    sendPatch(
                      row,
                      { action: 'record_rsvp', rsvp_status: 'confirmed' },
                      `RSVP Confirmed For ${row.player_name || 'Player'}`
                    )
                  }
                  className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
                >
                  <CalendarCheck className="w-3 h-3" /> Confirm RSVP
                </SatinButton>
              )}

              {!frozen && settings.bonus_chips.dealer_addon_enabled && !row.dealer_addon_paid && (
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={isBusy}
                  onClick={() =>
                    sendPatch(
                      row,
                      { action: 'record_dealer_addon' },
                      `Dealer Add-On Recorded For ${row.player_name || 'Player'}`
                    )
                  }
                  className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
                >
                  <Coins className="w-3 h-3" /> Dealer Add-On
                </SatinButton>
              )}

              {!frozen && settings.points_redemption_mode === 'redeem_points' && (
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={isBusy}
                  onClick={() =>
                    sendRowOperation(
                      row,
                      hasRedeemedPoints ? 'refund_points' : 'redeem_points',
                      hasRedeemedPoints
                        ? `Points Refunded For ${row.player_name || 'Player'}`
                        : `Points Redeemed For ${row.player_name || 'Player'}`
                    )
                  }
                  className="px-2.5 py-1 rounded-lg text-xs font-semibold"
                >
                  {hasRedeemedPoints ? 'Refund Pts' : 'Redeem Pts'}
                </SatinButton>
              )}

              {!row.attendance?.registered_at && (
                <button
                  type="button"
                  className="sd-button"
                  disabled={isBusy}
                  onClick={() => onRemove(event.id, row)}
                  aria-label={`Remove ${row.player_name || 'Player'}`}
                >
                  Remove
                </button>
              )}

              {status === 'Checked In' && (
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={isBusy || printingId === row.id}
                  onClick={() => handlePrintThermalTicket(row, stack)}
                  className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
                >
                  <Printer className="w-3 h-3" />
                  {printingId === row.id ? 'Printing...' : 'Thermal Ticket'}
                </SatinButton>
              )}

              {Array.isArray(row.session_breakdown) && row.session_breakdown.length > 0 && (
                <SatinButton
                  variant="ghost"
                  size="sm"
                  onClick={() => toggleSessionBreakdown(row.id)}
                  className="px-2 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
                >
                  <Clock className="w-3 h-3" />
                  Session Breakdown ({row.session_breakdown.length})
                  {expandedSessions[row.id] ? (
                    <ChevronUp className="w-3 h-3" />
                  ) : (
                    <ChevronDown className="w-3 h-3" />
                  )}
                </SatinButton>
              )}
            </div>

            {Array.isArray(row.session_breakdown) &&
              row.session_breakdown.length > 0 &&
              expandedSessions[row.id] && (
                <div
                  data-testid={`session-breakdown-${row.id}`}
                  className="w-full mt-2 pt-2.5 border-t border-[#1E3A5F] space-y-1.5"
                >
                  <p className="text-[11px] font-bold uppercase tracking-wider text-[#A9BDD1]">
                    Verified Contributing Sessions ({row.session_breakdown.length})
                  </p>
                  <div className="space-y-1 max-h-48 overflow-y-auto">
                    {row.session_breakdown.map((sess, idx) => {
                      const mins = Number(sess.duration_minutes ?? sess.minutes ?? 0);
                      const offPeakMult = Number(sess.off_peak_multiplier ?? 1);
                      const offPeakCredit = Number(sess.off_peak_credit ?? sess.bonus_minutes ?? 0);
                      const isOffPeak = Boolean(sess.off_peak || sess.is_off_peak || offPeakMult > 1 || offPeakCredit > 0);
                      const sessPoints = Number(sess.points ?? sess.points_earned ?? 0);
                      const tableLabel = sess.table_number
                        ? `Table ${sess.table_number}`
                        : sess.table_name || 'Cash Table';
                      return (
                        <div
                          key={sess.session_id || sess.id || idx}
                          className="p-2 rounded-lg bg-[#0D192E] border border-[#1E3A5F] flex flex-wrap items-center justify-between gap-2 text-xs text-[#BDD0E2]"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-white">
                              {formatSessionTimestamp(sess.check_in_at || sess.started_at || sess.date || sess.created_at)}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-[#132240] border border-[#1E3A5F] text-[11px]">
                              {tableLabel}
                            </span>
                            {(sess.stakes || sess.game_type) && (
                              <span className="text-[11px] text-[#9FB3C8]">
                                {[sess.stakes, sess.game_type].filter(Boolean).join(' · ')}
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-[11px]">
                            <span className="font-semibold text-white">{mins} Min</span>
                            {isOffPeak && (
                              <span className="px-1.5 py-0.5 rounded bg-[#1054AE]/25 border border-[#1054AE]/50 text-[#F2F7FF] font-semibold">
                                {offPeakMult > 1
                                  ? `Off-Peak ${offPeakMult}x`
                                  : offPeakCredit > 0
                                    ? `Off-Peak +${offPeakCredit}m`
                                    : 'Off-Peak Credit'}
                              </span>
                            )}
                            {sessPoints > 0 && (
                              <span className="font-semibold text-[#F2F7FF]">
                                {sessPoints.toLocaleString()} Pts
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
          </div>
        );
      })}

      {!visible.length && (
        <p role="status" className="text-sm text-[#9FB3C8] p-3 text-center">
          No Players Match This Search Or Status.
        </p>
      )}
    </section>
  );
}
