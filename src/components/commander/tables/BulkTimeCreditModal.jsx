/**
 * Bulk Seated-Player Outage / Promo Card-Time Credit Modal
 *
 * Manager-only modal mounted lazily from /commander/tables via next/dynamic({ ssr: false }).
 * Uses SatinDialog (`id="bulk-time-credit"`), SatinButton, SatinChip, and strict 4-digit
 * StaffPinModal (`purpose="override"`, `pinLength={4}`, `requiredRoles={MANAGER_ROLES}`).
 * Persists `batch_operation_id` in sessionStorage so network drops retry safely without
 * double-crediting any seated player.
 */
import { useState, useEffect, useMemo } from 'react';
import { Clock, Lock, CheckCircle2, AlertTriangle, RotateCcw, X } from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../shared/Satin';
import StaffPinModal from '../shared/StaffPinModal';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, extractErrorMessage, readJson } from '../../../lib/commander/apiShape';
import { MANAGER_ROLES } from '../../../lib/commander/roleGuard';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';

const PRESET_MINUTES = [
  { label: '15m', minutes: 15 },
  { label: '30m', minutes: 30 },
  { label: '1h', minutes: 60 },
  { label: '2h', minutes: 120 },
];

const BATCH_STORAGE_PREFIX = 'commander.bulk_time_credit.';

function generateBatchUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return '00000000-0000-4000-8000-000000000000'.replace(/[0]/g, () => Math.floor(Math.random() * 16).toString(16));
}

function buildBatchStorageKey(venueId, scope, minutes, reason) {
  return `${BATCH_STORAGE_PREFIX}${JSON.stringify([venueId, scope, minutes, reason])}`;
}

function findPendingBatch(venueId) {
  if (typeof window === 'undefined' || !window.sessionStorage || !venueId) return null;
  try {
    for (let i = 0; i < window.sessionStorage.length; i += 1) {
      const key = window.sessionStorage.key(i);
      if (!key || !key.startsWith(BATCH_STORAGE_PREFIX)) continue;
      const rawMeta = key.slice(BATCH_STORAGE_PREFIX.length);
      const parsed = JSON.parse(rawMeta);
      if (Array.isArray(parsed) && String(parsed[0]) === String(venueId)) {
        const batchId = window.sessionStorage.getItem(key);
        if (batchId) {
          return {
            slot: key,
            batchOperationId: batchId,
            scope: String(parsed[1] || 'all'),
            minutes: Number(parsed[2]) || 30,
            reason: String(parsed[3] || ''),
          };
        }
      }
    }
  } catch {
    // Ignore restricted storage errors.
  }
  return null;
}

export default function BulkTimeCreditModal({
  open = true,
  venueId,
  tables = [],
  sessions = {},
  onClose,
  onComplete,
}) {
  const [minutesInput, setMinutesInput] = useState('30');
  const [tableScope, setTableScope] = useState('all'); // 'all' | String(tableNumber)
  const [reason, setReason] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [summary, setSummary] = useState(null);
  const [pendingBatch, setPendingBatch] = useState(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg('');
    setSummary(null);
    setPendingBatch(findPendingBatch(venueId));
  }, [open, venueId]);

  const activeTableChoices = useMemo(() => {
    const map = new Map();
    for (const t of Array.isArray(tables) ? tables : []) {
      const tNum = Number(t?.table_number ?? t?.number);
      if (!Number.isInteger(tNum) || tNum < 1) continue;
      const tSessions = Array.isArray(sessions?.[tNum]) ? sessions[tNum] : [];
      const linkedCount = tSessions.filter((s) => Boolean(s?.member_id)).length;
      const isLive = t?.status === 'in_use' || tSessions.length > 0;
      if (isLive) {
        map.set(tNum, {
          tableNumber: tNum,
          label: t?.table_name ? `Table ${tNum} - ${t.table_name}` : `Table ${tNum}`,
          seatedCount: tSessions.length,
          linkedCount,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.tableNumber - b.tableNumber);
  }, [tables, sessions]);

  const totalEstimatedSeated = useMemo(() => {
    if (tableScope === 'all') {
      return activeTableChoices.reduce((sum, t) => sum + t.linkedCount, 0);
    }
    const found = activeTableChoices.find((t) => String(t.tableNumber) === String(tableScope));
    return found ? found.linkedCount : 0;
  }, [activeTableChoices, tableScope]);

  const parsedMinutes = Number(minutesInput);
  const isValidMinutes = Number.isInteger(parsedMinutes) && parsedMinutes >= 1 && parsedMinutes <= 1440;

  const getOrCreateBatchSlot = (scopeVal, minsVal, reasonVal) => {
    const slot = buildBatchStorageKey(venueId, scopeVal, minsVal, reasonVal);
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        const existing = window.sessionStorage.getItem(slot);
        if (existing) return { slot, batchOperationId: existing };
        const fresh = generateBatchUuid();
        window.sessionStorage.setItem(slot, fresh);
        return { slot, batchOperationId: fresh };
      }
    } catch {
      // Fallback if sessionStorage is unavailable
    }
    return { slot: null, batchOperationId: generateBatchUuid() };
  };

  const clearBatchSlot = (slot) => {
    try {
      if (slot && typeof window !== 'undefined' && window.sessionStorage) {
        window.sessionStorage.removeItem(slot);
      }
    } catch {
      // Ignore cleanup errors
    }
    setPendingBatch(findPendingBatch(venueId));
  };

  const handleOpenPin = (overrideBatch = null) => {
    if (submitting) return;
    if (overrideBatch) {
      setTableScope(overrideBatch.scope);
      setMinutesInput(String(overrideBatch.minutes));
      setReason(overrideBatch.reason);
      setErrorMsg('');
      setShowPin(true);
      return;
    }
    if (!isValidMinutes) {
      setErrorMsg('Enter A Whole Number Of Minutes Between 1 And 1440');
      return;
    }
    setErrorMsg('');
    setShowPin(true);
  };

  const handleManagerVerified = async (verifiedStaff) => {
    const trimmedReason = reason.trim();
    const { slot, batchOperationId } = getOrCreateBatchSlot(tableScope, parsedMinutes, trimmedReason);
    setPendingBatch(findPendingBatch(venueId));
    setSubmitting(true);
    setErrorMsg('');

    try {
      const headers = { 'Content-Type': 'application/json' };
      if (verifiedStaff && typeof verifiedStaff === 'object' && verifiedStaff.sig) {
        headers['x-staff-override'] = JSON.stringify(verifiedStaff);
      }
      const res = await commanderFetch('/api/commander/members/bulk-time-credit', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          venue_id: venueId,
          minutes: parsedMinutes,
          ...(trimmedReason ? { reason: trimmedReason } : {}),
          table_number: tableScope === 'all' ? null : Number(tableScope),
          batch_operation_id: batchOperationId,
          override_staff_session: verifiedStaff?.sig ? verifiedStaff : undefined,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const msg = extractErrorMessage(json, 'Bulk Time Credit Failed');
        if (res.status === 400 || res.status === 403) {
          clearBatchSlot(slot);
        }
        setErrorMsg(msg);
        throw new Error(msg);
      }

      const resultData = apiData(json);
      clearBatchSlot(slot);
      setSummary(resultData);
      broadcastChange('members');
      broadcastChange('tables');
      onComplete?.(resultData);
    } finally {
      setSubmitting(false);
    }
  };

  const scopeTitle = tableScope === 'all' ? 'All Active Tables' : `Table ${tableScope}`;

  return (
    <>
      <SatinDialog
        id="bulk-time-credit"
        open={Boolean(open)}
        onDismiss={submitting || showPin ? undefined : onClose}
        disableEscape={submitting || showPin}
        pauseFocusTrap={showPin}
        label="Bulk Seated-Player Time Credit"
        sheetClassName="w-full max-w-md p-5 space-y-4"
      >
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#445E77]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#1054AE]/20 border border-[#445E77] flex items-center justify-center flex-shrink-0">
              <Clock className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-[#F2F7FF]">Bulk Time Credit</h2>
              <p className="text-xs text-[#BDD0E2]">
                Credit Prepaid Card Minutes To Seated Members
              </p>
            </div>
          </div>
          <SatinButton
            variant="ghost"
            size="sm"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close Bulk Time Credit Modal"
            className="min-w-[44px] min-h-[44px] flex items-center justify-center flex-shrink-0"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </SatinButton>
        </div>

        {pendingBatch && !summary && (
          <SatinPanel depth="inset" className="rounded-xl p-3 border border-[#1054AE]/60 space-y-2">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-[#F2F7FF] flex-shrink-0 mt-0.5" aria-hidden="true" />
              <div className="min-w-0">
                <p className="text-xs font-bold text-[#F2F7FF]">
                  Previous Bulk Credit Unconfirmed - Retry Safely With Same Key Or Discard
                </p>
                <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                  {pendingBatch.minutes}m For {pendingBatch.scope === 'all' ? 'All Active Tables' : `Table ${pendingBatch.scope}`}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <SatinButton
                variant="primary"
                size="sm"
                disabled={submitting}
                onClick={() => handleOpenPin(pendingBatch)}
                className="inline-flex items-center gap-1.5 text-xs"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" /> Retry Safely
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={submitting}
                onClick={() => clearBatchSlot(pendingBatch.slot)}
                className="text-xs"
              >
                Discard Pending Key
              </SatinButton>
            </div>
          </SatinPanel>
        )}

        {summary ? (
          <div className="space-y-4">
            <SatinPanel depth="inset" className="rounded-xl p-4 border border-[#1054AE] space-y-3">
              <div className="flex items-center gap-2 text-[#F2F7FF]">
                <CheckCircle2 className="w-5 h-5 flex-shrink-0" aria-hidden="true" />
                <p className="text-sm font-bold">Bulk Time Credit Complete</p>
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-lg bg-[#040D18] border border-[#445E77] p-2.5">
                  <p className="text-[#9FB3C8]">Members Credited</p>
                  <p className="text-base font-bold text-[#F2F7FF]">{summary.credited_count || 0}</p>
                </div>
                <div className="rounded-lg bg-[#040D18] border border-[#445E77] p-2.5">
                  <p className="text-[#9FB3C8]">Total Minutes</p>
                  <p className="text-base font-bold text-[#F2F7FF]">{summary.total_minutes_credited || 0}m</p>
                </div>
                <div className="rounded-lg bg-[#040D18] border border-[#445E77] p-2.5">
                  <p className="text-[#9FB3C8]">Replayed (Safe)</p>
                  <p className="text-base font-bold text-[#F2F7FF]">{summary.replayed_count || 0}</p>
                </div>
                <div className="rounded-lg bg-[#040D18] border border-[#445E77] p-2.5">
                  <p className="text-[#9FB3C8]">Failed</p>
                  <p className="text-base font-bold text-[#F2F7FF]">{summary.failed_count || 0}</p>
                </div>
              </div>
              {Array.isArray(summary.affected_tables) && summary.affected_tables.length > 0 && (
                <p className="text-xs text-[#BDD0E2]">
                  Affected Tables: {summary.affected_tables.map((t) => `#${t}`).join(', ')}
                </p>
              )}
              {summary.credited_count === 0 && summary.replayed_count === 0 && (
                <p className="text-xs text-[#BDD0E2]">
                  No Linked Seated Members Found For {scopeTitle}.
                </p>
              )}
            </SatinPanel>
            <div className="flex justify-end gap-2">
              <SatinButton
                variant="secondary"
                size="md"
                onClick={() => setSummary(null)}
                className="min-h-[44px] px-4 text-sm font-semibold"
              >
                Credit Another Batch
              </SatinButton>
              <SatinButton
                variant="primary"
                size="md"
                onClick={onClose}
                className="min-h-[44px] px-5 text-sm font-semibold"
              >
                Done
              </SatinButton>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="space-y-2">
              <p className="text-xs font-semibold text-[#BDD0E2]">Target Tables</p>
              <select
                aria-label="Target Tables"
                value={tableScope}
                onChange={(e) => setTableScope(e.target.value)}
                disabled={submitting}
                className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-[#132A42] border border-[#5A7590] text-sm font-semibold text-[#F2F7FF] outline-none focus:border-[#1054AE]"
              >
                <option value="all">
                  All Active Tables ({activeTableChoices.length} Active)
                </option>
                {activeTableChoices.map((t) => (
                  <option key={t.tableNumber} value={String(t.tableNumber)}>
                    {t.label} ({t.linkedCount} Linked / {t.seatedCount} Seated)
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-[#9FB3C8]">
                Estimated Linked Members In Scope: {totalEstimatedSeated}
              </p>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-semibold text-[#BDD0E2]">Credit Amount (Minutes)</p>
              <div className="grid grid-cols-4 gap-2" role="group" aria-label="Quick Time Presets">
                {PRESET_MINUTES.map((preset) => (
                  <SatinChip
                    key={preset.minutes}
                    selected={Number(minutesInput) === preset.minutes}
                    onClick={() => {
                      setMinutesInput(String(preset.minutes));
                      setErrorMsg('');
                    }}
                    className="px-1.5 py-2 justify-center text-xs font-bold"
                  >
                    {preset.label}
                  </SatinChip>
                ))}
              </div>
              <input
                type="number"
                min="1"
                max="1440"
                step="1"
                value={minutesInput}
                onChange={(e) => {
                  setMinutesInput(e.target.value);
                  setErrorMsg('');
                }}
                placeholder="Custom Minutes (1-1440)"
                aria-label="Custom Minutes"
                disabled={submitting}
                className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-[#132A42] border border-[#5A7590] text-sm font-semibold text-[#F2F7FF] outline-none focus:border-[#1054AE]"
              />
            </div>

            <label className="block text-xs font-semibold text-[#BDD0E2]">
              Reason (Optional)
              <input
                type="text"
                maxLength={240}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Outage Compensation Or Promo Bonus"
                disabled={submitting}
                className="block w-full mt-1.5 min-h-[44px] px-3 py-2 rounded-xl bg-[#132A42] border border-[#5A7590] text-sm text-[#F2F7FF] outline-none focus:border-[#1054AE]"
              />
            </label>

            {errorMsg && (
              <div
                role="alert"
                className="rounded-xl border border-[#EF4444]/50 bg-[#EF4444]/10 px-3 py-2 text-xs font-semibold text-[#FCA5A5]"
              >
                {errorMsg}
              </div>
            )}

            <div className="flex items-center justify-between pt-2 border-t border-[#445E77]/60 gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#F2F7FF]">
                <Lock className="w-3.5 h-3.5" aria-hidden="true" /> Manager PIN Required
              </span>
              <div className="flex items-center gap-2">
                <SatinButton
                  variant="secondary"
                  size="md"
                  onClick={onClose}
                  disabled={submitting}
                  className="min-h-[44px] px-4 text-sm font-semibold"
                >
                  Cancel
                </SatinButton>
                <SatinButton
                  variant="primary"
                  size="md"
                  disabled={submitting || !isValidMinutes}
                  onClick={() => handleOpenPin(null)}
                  className="min-h-[44px] px-4 text-sm font-semibold"
                >
                  {submitting ? 'Applying...' : 'Credit With Manager PIN'}
                </SatinButton>
              </div>
            </div>
          </div>
        )}
      </SatinDialog>

      <StaffPinModal
        open={showPin}
        onClose={() => setShowPin(false)}
        venueId={venueId}
        title="Verify Manager PIN"
        subtitle={`Credit ${parsedMinutes || 0}m To Seated Members (${scopeTitle})`}
        purpose="override"
        pinLength={4}
        requiredRoles={MANAGER_ROLES}
        roleErrorMessage="Manager PIN Required For Bulk Time Credit"
        cachePin={false}
        onVerified={handleManagerVerified}
      />
    </>
  );
}
