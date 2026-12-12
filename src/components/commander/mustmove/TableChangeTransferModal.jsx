/**
 * Lazy-Loaded Table-Change Seat Transfer Preview Modal
 *
 * Loaded via `next/dynamic({ ssr: false })` from `pages/commander/must-move.js`.
 * Fetches live source seat + destination open seats (`GET ?preview_transfer_id=ID`),
 * lets staff pick destination table (when `'any'` or switching) and an open seat (44px+),
 * and executes the atomic transfer via `PATCH /api/commander/floor/table-changes`
 * using a stable idempotency `request_id` (`floorOperationKey`).
 */
import { useState, useEffect, useCallback } from 'react';
import {
  AlertTriangle,
  Armchair,
  ArrowRight,
  ArrowRightLeft,
  CheckCircle2,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { floorOperationKey, finishFloorOperation } from '../../../lib/commander/floorOperationKey';
import { isNetworkInterruptionError } from '../../../lib/commander/floorReconnectRecovery';

function extractErr(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

export default function TableChangeTransferModal({
  open = false,
  venueId,
  requestItem = null,
  onClose,
  onTransferred,
  onInterrupted,
}) {
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);
  const [selectedTargetTable, setSelectedTargetTable] = useState('');
  const [selectedSeat, setSelectedSeat] = useState(null);

  const loadPreview = useCallback(async (targetTableOverride = null, signal = null) => {
    if (!venueId || !requestItem?.id) return null;
    setLoading(true);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams({
        venue_id: String(venueId),
        preview_transfer_id: String(requestItem.id),
      });
      if (targetTableOverride != null && String(targetTableOverride).trim() !== '') {
        params.set('target_table_number', String(targetTableOverride));
      }
      const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch(`/api/commander/floor/table-changes?${params.toString()}`, fetchOpts);
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setErrorMsg(extractErr(json, `Failed To Load Transfer Preview (${res.status})`));
        return null;
      }
      const data = apiData(json);
      const nextPreview = data?.transfer_preview || null;
      setPreview(nextPreview);
      if (nextPreview) {
        const resolvedTable = nextPreview.target_table_number != null ? String(nextPreview.target_table_number) : '';
        setSelectedTargetTable(resolvedTable);
        const seats = asArray(nextPreview.open_seats);
        setSelectedSeat((prevSeat) => (prevSeat != null && seats.includes(prevSeat) ? prevSeat : (seats[0] ?? null)));
      }
      return nextPreview;
    } catch (err) {
      if (err?.name === 'AbortError') return null;
      console.warn('[TableChangeTransferModal] preview error:', err);
      setErrorMsg('Network Error Loading Seat Transfer Preview');
      return null;
    } finally {
      setLoading(false);
    }
  }, [venueId, requestItem?.id]);

  useEffect(() => {
    if (!open || !requestItem?.id) return undefined;
    const controller = new AbortController();
    setPreview(null);
    setSelectedSeat(null);
    setSelectedTargetTable(requestItem.to_table != null ? String(requestItem.to_table) : '');
    loadPreview(requestItem.to_table ?? null, controller.signal);
    return () => controller.abort();
  }, [open, requestItem?.id, requestItem?.to_table, loadPreview]);

  if (!open || !requestItem) return null;

  const openSeats = asArray(preview?.open_seats);
  const candidateTargets = asArray(preview?.candidate_targets);
  const effectiveTargetNum = selectedTargetTable ? Number(selectedTargetTable) : (preview?.target_table_number ?? null);
  const canConfirmSeatMove = Boolean(
    !loading
    && !submitting
    && preview?.can_execute_seat_move
    && effectiveTargetNum != null
    && selectedSeat != null
    && openSeats.includes(selectedSeat)
  );

  const handleChangeTargetTable = (nextVal) => {
    setSelectedTargetTable(nextVal);
    setSelectedSeat(null);
    if (nextVal) {
      loadPreview(Number(nextVal));
    }
  };

  const executeTransfer = async ({ markOnly = false } = {}) => {
    if (submitting || !venueId || !requestItem?.id) return;
    setSubmitting(true);
    setErrorMsg(null);

    const intent = markOnly
      ? { id: requestItem.id, action: 'complete', mark_only: true }
      : {
          id: requestItem.id,
          action: 'complete',
          target_table_number: effectiveTargetNum,
          destination_seat_number: selectedSeat,
          source_seat_number: preview?.source_seat_number ?? null,
        };
    const opKey = floorOperationKey(venueId, 'table_change_transfer', intent);

    const payloadBody = markOnly
      ? {
          venue_id: venueId,
          id: requestItem.id,
          action: 'complete',
          mark_only: true,
          request_id: opKey,
        }
      : {
          venue_id: venueId,
          id: requestItem.id,
          action: 'complete',
          target_table_number: effectiveTargetNum,
          destination_seat_number: selectedSeat,
          execute_seat_move: true,
          request_id: opKey,
        };

    try {
      const res = await commanderFetch('/api/commander/floor/table-changes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payloadBody),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setErrorMsg(extractErr(json, `Seat Transfer Failed (${res.status})`));
        // Refresh live seat state after any 409 conflict so staff sees current open seats
        if (res.status === 409) {
          await loadPreview(effectiveTargetNum);
        }
        return;
      }
      finishFloorOperation(venueId, 'table_change_transfer');
      const data = apiData(json);
      if (typeof onTransferred === 'function') {
        onTransferred(data);
      }
      if (typeof onClose === 'function') {
        onClose();
      }
    } catch (err) {
      console.warn('[TableChangeTransferModal] execute error:', err);
      if ((isNetworkInterruptionError(err) || err) && typeof onInterrupted === 'function') {
        onInterrupted({
          actionLabel: 'Table-Change Seat Transfer',
          operationKey: opKey,
          meta: {
            kind: 'table_change_transfer',
            body: payloadBody,
          },
        });
      }
      setErrorMsg('Connection Interrupted While Moving Seat. Check Room State Or Retry Safely.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      onClick={() => !submitting && onClose && onClose()}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9100,
        background: 'rgba(4, 13, 24, 0.8)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <SatinPanel
        as="section"
        depth="raised"
        role="region"
        aria-label="Table-Change Seat Transfer"
        onClick={(e) => e.stopPropagation()}
        style={{ width: '100%', maxWidth: 520, maxHeight: '88vh', overflowY: 'auto', padding: 20 }}
      >
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 16, fontWeight: 800, color: '#F2F7FF' }}>
            <ArrowRightLeft size={18} color="#86DAFF" />
            <span>Table-Change Seat Transfer</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <SatinButton
              variant="ghost"
              size="sm"
              disabled={loading || submitting}
              onClick={() => loadPreview(effectiveTargetNum)}
              aria-label="Refresh Seat Transfer Preview"
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center"
            >
              <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            </SatinButton>
            <SatinButton
              variant="ghost"
              size="sm"
              disabled={submitting}
              onClick={onClose}
              aria-label="Close Seat Transfer Modal"
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center"
            >
              <X size={16} />
            </SatinButton>
          </div>
        </div>

        {/* Player & Source Seat Card */}
        <SatinPanel depth="inset" style={{ padding: 12, marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: 15, fontWeight: 800, color: '#F2F7FF' }}>
                {requestItem.player_name}
              </div>
              <div style={{ fontSize: 12, color: '#9FB3C8', marginTop: 2 }}>
                Requested: Table {requestItem.from_table} → {requestItem.to_table ? `Table ${requestItem.to_table}` : 'Any Table'} · {requestItem.game_type} {requestItem.stakes}
              </div>
            </div>
            {preview?.source_seat_number != null && (
              <span
                style={{
                  padding: '4px 10px',
                  borderRadius: 6,
                  background: 'rgba(90,169,255,0.16)',
                  border: '1px solid rgba(90,169,255,0.4)',
                  color: '#86DAFF',
                  fontSize: 12,
                  fontWeight: 800,
                }}
              >
                Current: T{requestItem.from_table} Seat {preview.source_seat_number}
              </span>
            )}
          </div>
        </SatinPanel>

        {/* Loading State */}
        {loading && !preview && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '24px 0', color: '#86DAFF', fontSize: 13, fontWeight: 700 }}>
            <Loader2 size={18} className="animate-spin" />
            <span>Checking Live Open Seats...</span>
          </div>
        )}

        {/* Error / Conflict Alert */}
        {errorMsg && (
          <div
            role="alert"
            style={{
              padding: 12,
              borderRadius: 10,
              background: 'rgba(239,68,68,0.12)',
              border: '1px solid rgba(239,68,68,0.45)',
              color: '#FCA5A5',
              fontSize: 12,
              fontWeight: 700,
              marginBottom: 14,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <AlertTriangle size={15} style={{ flexShrink: 0 }} />
            <span>{errorMsg}</span>
          </div>
        )}

        {preview && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* Destination Table Selector */}
            <div>
              <label htmlFor="tc-dest-table" style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#BDD0E2', marginBottom: 6 }}>
                Destination Table
              </label>
              {candidateTargets.length > 0 ? (
                <select
                  id="tc-dest-table"
                  aria-label="Select Destination Table"
                  value={selectedTargetTable}
                  disabled={loading || submitting}
                  onChange={(e) => handleChangeTargetTable(e.target.value)}
                  style={{
                    width: '100%',
                    minHeight: 44,
                    padding: '0 12px',
                    borderRadius: 8,
                    background: '#040D18',
                    border: '1px solid #3A5873',
                    color: '#F2F7FF',
                    fontSize: 13,
                    fontWeight: 600,
                  }}
                >
                  {!selectedTargetTable && <option value="">Choose Destination Table</option>}
                  {candidateTargets.map((cand) => (
                    <option key={cand.game_id} value={String(cand.table_number)}>
                      Table {cand.table_number} - {cand.game_type} {cand.stakes} ({cand.open_seats.length} Open)
                    </option>
                  ))}
                </select>
              ) : (
                <div style={{ fontSize: 12, color: '#9FB3C8', padding: '8px 10px', borderRadius: 8, background: '#061220', border: '1px solid #2A4560' }}>
                  No Other Active Cash Games Are Open In The Room Right Now.
                </div>
              )}
            </div>

            {/* Live Open Destination Seats */}
            <div>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#BDD0E2', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Armchair size={14} color="#86DAFF" />
                <span>
                  {effectiveTargetNum != null
                    ? `Open Seats At Table ${effectiveTargetNum} (${openSeats.length})`
                    : 'Open Destination Seats'}
                </span>
              </div>

              {openSeats.length > 0 ? (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {openSeats.map((seatNum) => (
                    <SatinChip
                      key={seatNum}
                      selected={selectedSeat === seatNum}
                      disabled={submitting}
                      onClick={() => setSelectedSeat(seatNum)}
                      className="min-h-[44px] min-w-[74px] px-3 text-xs font-bold inline-flex items-center justify-center"
                    >
                      Seat {seatNum}
                    </SatinChip>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 12, color: '#FCA5A5', fontWeight: 600 }}>
                  {preview.reason || 'No Open Seats Available At The Selected Table.'}
                </div>
              )}
            </div>

            {/* Unavailability Warning (e.g., player not seated at origin table) */}
            {!preview.can_execute_seat_move && preview.reason && openSeats.length > 0 && (
              <div
                role="status"
                style={{
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: 'rgba(34,211,238,0.1)',
                  border: '1px solid rgba(34,211,238,0.4)',
                  color: '#22D3EE',
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                {preview.reason}. You Can Still Mark This Queue Request Moved If The Player Already Relocated.
              </div>
            )}

            {/* Move Confirmation Summary */}
            {canConfirmSeatMove && (
              <SatinPanel depth="inset" style={{ padding: 12 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: '#9FB3C8', textTransform: 'uppercase', marginBottom: 4 }}>
                  Atomic Seat Move Summary
                </div>
                <div style={{ fontSize: 13, fontWeight: 800, color: '#F2F7FF', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span>{requestItem.player_name}</span>
                  <span style={{ color: '#9FB3C8' }}>T{requestItem.from_table} S{preview.source_seat_number}</span>
                  <ArrowRight size={14} color="#22D3EE" />
                  <span style={{ color: '#86DAFF' }}>Table {effectiveTargetNum} Seat {selectedSeat}</span>
                </div>
              </SatinPanel>
            )}

            {/* Action Buttons */}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
              <SatinButton
                variant="primary"
                disabled={!canConfirmSeatMove}
                onClick={() => executeTransfer({ markOnly: false })}
                className="flex-1 min-h-[44px] px-4 text-xs font-bold inline-flex items-center justify-center gap-1.5"
              >
                {submitting ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                <span>{submitting ? 'Moving Seat...' : 'Confirm Seat Move'}</span>
              </SatinButton>

              {!preview.can_execute_seat_move && (
                <SatinButton
                  variant="secondary"
                  disabled={submitting || loading}
                  onClick={() => executeTransfer({ markOnly: true })}
                  className="min-h-[44px] px-3.5 text-xs font-bold"
                >
                  Mark Moved Only
                </SatinButton>
              )}

              <SatinButton
                variant="ghost"
                disabled={submitting}
                onClick={onClose}
                className="min-h-[44px] px-3.5 text-xs font-bold"
              >
                Cancel
              </SatinButton>
            </div>
          </div>
        )}
      </SatinPanel>
    </div>
  );
}
