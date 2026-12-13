/**
 * TabletBatchVerifyModal (Wave 4)
 * Lazy-loaded via next/dynamic({ ssr: false }) on /tablet/[tableNumber] and /dealer/[tableNumber].
 *
 * Lists all Pending Verify, Absent / Blinded-Off, and Incoming Move seats at a tournament table
 * with 44px touch checkboxes (pre-checked = Present, unchecked = Absent / Blinded-Off),
 * individual Verify / Mark Absent toggles, and primary "Verify All Present (N)" calling:
 *   POST /api/commander/tournaments/${tournamentId}/tables/${tableNumber}/verify-batch
 * with `X-Idempotency-Key` and automatic offline queuing on network/5xx errors.
 */
import { useState, useEffect, useMemo, useRef } from 'react';
import { AlertTriangle, CheckCircle2, CheckSquare, Square, Loader2, UserX, X } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { apiData, apiError } from '../../../lib/commander/apiShape';
import {
  createTabletIdempotencyKey,
  enqueueTabletAction,
  isTabletNetworkError,
} from '../../../lib/commander/tabletOfflineQueue';

export function isBatchVerifiableSeat(player) {
  if (!player) return false;
  return Boolean(
    player.pending_verification === true
    || player.verified === false
    || player.absent_marked === true
    || player.incoming_move === true
  );
}

export default function TabletBatchVerifyModal({
  open = false,
  onClose,
  tournamentId,
  tournamentName = '',
  tableNumber,
  venueId = '',
  players = [],
  fetchFn = null,
  preview = false,
  onVerified = null,
  onQueuedOffline = null,
}) {
  const candidates = useMemo(() => {
    const list = Array.isArray(players) ? players : [];
    return list
      .filter(isBatchVerifiableSeat)
      .sort((a, b) => (Number(a.seat_number) || 0) - (Number(b.seat_number) || 0));
  }, [players]);

  const [presentMap, setPresentMap] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState('');
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      setErrorText('');
      return;
    }
    const justOpened = !wasOpenRef.current;
    wasOpenRef.current = true;
    if (justOpened) {
      const next = {};
      for (const p of candidates) {
        const eid = String(p.entry_id || p.id || '');
        if (!eid) continue;
        // Pre-check Pending Verify & Incoming Move as Present; Absent / Blinded-Off starts unchecked
        next[eid] = p.absent_marked === true ? false : true;
      }
      setPresentMap(next);
      setErrorText('');
      return;
    }
    // While open remains true, preserve dealer's toggled selections across 1Hz/10s prop refreshes:
    // only seed newly arrived entry IDs with defaults and prune removed entry IDs.
    setPresentMap((prev) => {
      const activeIds = new Set();
      const next = {};
      let changed = false;
      for (const p of candidates) {
        const eid = String(p.entry_id || p.id || '');
        if (!eid) continue;
        activeIds.add(eid);
        if (Object.prototype.hasOwnProperty.call(prev, eid)) {
          next[eid] = prev[eid];
        } else {
          next[eid] = p.absent_marked === true ? false : true;
          changed = true;
        }
      }
      for (const prevId of Object.keys(prev)) {
        if (!activeIds.has(prevId)) {
          changed = true;
          break;
        }
      }
      return changed ? next : prev;
    });
  }, [open, candidates]);

  const toggleSeat = (entryId, forcedVal) => {
    setPresentMap((prev) => ({
      ...prev,
      [entryId]: typeof forcedVal === 'boolean' ? forcedVal : !prev[entryId],
    }));
  };

  const verifyEntryIds = candidates
    .map((p) => String(p.entry_id || p.id || ''))
    .filter((id) => id && presentMap[id] === true);

  const absentEntryIds = candidates
    .map((p) => String(p.entry_id || p.id || ''))
    .filter((id) => id && presentMap[id] === false);

  const submitBatch = async (overrideVerifyIds = null, overrideAbsentIds = null) => {
    if (preview || submitting || !tournamentId || !tableNumber) return;
    const vIds = overrideVerifyIds ?? verifyEntryIds;
    const aIds = overrideAbsentIds ?? absentEntryIds;
    if (vIds.length === 0 && aIds.length === 0) return;

    setSubmitting(true);
    setErrorText('');
    const idempotencyKey = createTabletIdempotencyKey();
    const url = `/api/commander/tournaments/${encodeURIComponent(tournamentId)}/tables/${encodeURIComponent(tableNumber)}/verify-batch`;
    const payload = {
      verify_entry_ids: vIds,
      absent_entry_ids: aIds,
      idempotency_key: idempotencyKey,
    };

    try {
      const send = typeof fetchFn === 'function' ? fetchFn : (...a) => fetch(...a);
      const res = await send(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (isTabletNetworkError(null, res)) {
        enqueueTabletAction(venueId, tableNumber, {
          actionType: 'verify-batch',
          url,
          method: 'POST',
          body: payload,
          entryIds: [...vIds, ...aIds],
          idempotencyKey,
          label: `Verify Roster (${vIds.length} Present, ${aIds.length} Absent) - Table ${tableNumber}`,
        });
        onQueuedOffline?.({ verify_entry_ids: vIds, absent_entry_ids: aIds });
        onClose?.();
        return;
      }
      if (!res.ok || !json?.success) {
        setErrorText(apiError(json, 'Failed To Verify Table Roster.'));
        return;
      }
      onVerified?.(apiData(json));
      onClose?.();
    } catch (err) {
      if (isTabletNetworkError(err)) {
        enqueueTabletAction(venueId, tableNumber, {
          actionType: 'verify-batch',
          url,
          method: 'POST',
          body: payload,
          entryIds: [...vIds, ...aIds],
          idempotencyKey,
          label: `Verify Roster (${vIds.length} Present, ${aIds.length} Absent) - Table ${tableNumber}`,
        });
        onQueuedOffline?.({ verify_entry_ids: vIds, absent_entry_ids: aIds });
        onClose?.();
        return;
      }
      setErrorText('Connection Error - Please Try Again.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  return (
    <SatinDialog
      id="tablet-batch-verify"
      open={open}
      onDismiss={() => { if (!submitting) onClose?.(); }}
      label={`Verify Table ${tableNumber} Roster`}
      sheetClassName="bg-[#0A1829] border border-[#445E77] rounded-2xl w-full max-w-lg max-h-[88vh] overflow-y-auto p-5 shadow-2xl text-[#F2F7FF]"
    >
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="min-w-0">
          <h3 className="text-lg font-extrabold text-[#F2F7FF] truncate">
            Verify Table {tableNumber} Roster
          </h3>
          <p className="text-xs text-[#BDD0E2] truncate">
            {tournamentName ? `${tournamentName} · ` : ''}Checked = Present, Unchecked = Absent / Blinded-Off
          </p>
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          disabled={submitting}
          onClick={() => onClose?.()}
          aria-label="Close Verify Roster"
          style={{ minWidth: 44, minHeight: 44, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
        >
          <X className="w-4 h-4" />
        </SatinButton>
      </div>

      {errorText && (
        <div role="alert" className="mb-3 p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444] text-xs font-bold text-[#FCA5A5] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-[#EF4444]" aria-hidden="true" />
          <span>{errorText}</span>
        </div>
      )}

      {candidates.length === 0 ? (
        <div className="py-8 text-center space-y-2">
          <CheckCircle2 className="w-10 h-10 text-[#F2F7FF] mx-auto" aria-hidden="true" />
          <p className="text-sm font-bold text-[#F2F7FF]">All Seats Verified</p>
          <p className="text-xs text-[#BDD0E2]">No Pending Or Unverified Seats Remain At Table {tableNumber}.</p>
        </div>
      ) : (
        <div className="space-y-2 mb-4">
          {candidates.map((player) => {
            const eid = String(player.entry_id || player.id || '');
            const isPresent = Boolean(presentMap[eid]);
            return (
              <div
                key={eid || player.seat_number}
                className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-[#040D18] border border-[#445E77]"
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <SatinButton
                    variant={isPresent ? 'primary' : 'secondary'}
                    size="sm"
                    disabled={preview || submitting}
                    onClick={() => toggleSeat(eid)}
                    aria-label={`Seat ${player.seat_number} ${player.player_name || 'Player'} ${isPresent ? 'Present' : 'Absent'}`}
                    aria-pressed={isPresent}
                    style={{ minWidth: 44, minHeight: 44, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                  >
                    {isPresent ? <CheckSquare className="w-5 h-5" /> : <Square className="w-5 h-5" />}
                  </SatinButton>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs font-black text-[#BDD0E2]">S{player.seat_number}</span>
                      <span className="text-sm font-bold text-[#F2F7FF] truncate">{player.player_name || 'Player'}</span>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                      {player.incoming_move && (
                        <span className="text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF]">
                          Incoming Move
                        </span>
                      )}
                      {player.absent_marked && (
                        <span className="text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-[#EF4444]/20 border border-[#EF4444] text-[#FCA5A5]">
                          Blinded Off
                        </span>
                      )}
                      {!player.absent_marked && !player.incoming_move && (
                        <span className="text-[10px] font-bold text-[#BDD0E2]">Pending Verify</span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <SatinButton
                    variant={isPresent ? 'primary' : 'secondary'}
                    size="sm"
                    disabled={preview || submitting}
                    onClick={() => toggleSeat(eid, true)}
                    style={{ minHeight: 44 }}
                    className="px-2.5 text-xs font-bold"
                  >
                    Verify
                  </SatinButton>
                  <SatinButton
                    variant={!isPresent ? 'danger' : 'secondary'}
                    size="sm"
                    disabled={preview || submitting}
                    onClick={() => toggleSeat(eid, false)}
                    style={{ minHeight: 44 }}
                    className="px-2.5 text-xs font-bold inline-flex items-center gap-1"
                  >
                    <UserX className="w-3.5 h-3.5" aria-hidden="true" /> Mark Absent
                  </SatinButton>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="flex items-center gap-2 pt-2 border-t border-[#445E77]">
        <SatinButton
          variant="secondary"
          size="md"
          disabled={submitting}
          onClick={() => onClose?.()}
          style={{ minHeight: 48 }}
          className="px-4 text-sm font-bold"
        >
          Cancel
        </SatinButton>
        <SatinButton
          variant="primary"
          size="md"
          disabled={preview || submitting || (verifyEntryIds.length === 0 && absentEntryIds.length === 0)}
          onClick={() => submitBatch()}
          style={{ minHeight: 48, flex: 1 }}
          className="inline-flex items-center justify-center gap-2 text-sm font-extrabold"
        >
          {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
          Verify All Present ({verifyEntryIds.length})
          {absentEntryIds.length > 0 ? ` · ${absentEntryIds.length} Absent` : ''}
        </SatinButton>
      </div>
    </SatinDialog>
  );
}
