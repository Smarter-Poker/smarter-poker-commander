/**
 * Table Maintenance & Equipment Log Modal
 *
 * Allows floor / manager / dualrate staff to report a hardware/table issue
 * (taking the table out of service into maintenance), resolve an active issue
 * back to available, and review recent equipment maintenance history.
 *
 * Uses Satin primitives (SatinPanel, SatinButton, SatinChip), 44px touch
 * targets, 100% Title Case labels, and #SMARTERDESIGN palette.
 */
import { useState, useEffect, useCallback } from 'react';
import { Wrench, X, CheckCircle2, AlertTriangle, Clock, Loader2 } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';

export const MAINTENANCE_CATEGORY_OPTIONS = [
  { key: 'shuffler_jam', label: 'Shuffler Jam' },
  { key: 'felt_damage', label: 'Felt Damage' },
  { key: 'tablet_mount', label: 'Tablet Mount' },
  { key: 'power_usb', label: 'Power / USB' },
  { key: 'chip_tray', label: 'Chip Tray' },
  { key: 'lighting', label: 'Lighting' },
  { key: 'other', label: 'Other' },
];

export function formatMaintenanceCategory(key) {
  const hit = MAINTENANCE_CATEGORY_OPTIONS.find((c) => c.key === key);
  return hit ? hit.label : 'Other';
}

function formatStamp(iso) {
  if (!iso) return 'Unknown Time';
  try {
    return new Date(iso).toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return String(iso);
  }
}

export default function TableMaintenanceModal({
  open = true,
  table,
  venueId,
  onClose,
  onSuccess,
  onError,
}) {
  const tableId = table?.id || null;
  const tableNumber = table?.table_number ?? table?.number ?? '';

  const [category, setCategory] = useState('shuffler_jam');
  const [note, setNote] = useState('');
  const [resolutionNote, setResolutionNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [loadingLog, setLoadingLog] = useState(false);
  const [localError, setLocalError] = useState('');
  const [liveIssue, setLiveIssue] = useState(null);
  const [history, setHistory] = useState([]);
  const [recentEvents, setRecentEvents] = useState([]);

  const loadMaintenanceLog = useCallback(async (signal) => {
    if (!open || !tableId) return;
    setLoadingLog(true);
    try {
      const qs = new URLSearchParams({ table_id: String(tableId) });
      if (venueId) qs.set('venue_id', String(venueId));
      const res = await commanderFetch(`/api/commander/tables/maintenance?${qs.toString()}`, signal ? { signal } : {});
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setLocalError(apiError(res, json, 'Maintenance Log'));
        return;
      }
      const payload = apiData(json);
      const tbl = asArray(payload.tables).find((t) => String(t.table_id) === String(tableId)) || null;
      setLiveIssue(tbl?.maintenance_issue || null);
      setHistory(asArray(tbl?.maintenance_history));
      setRecentEvents(asArray(payload.recent_events));
      setLocalError('');
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setLocalError('Could Not Load Maintenance Log');
      }
    } finally {
      if (!signal?.aborted) setLoadingLog(false);
    }
  }, [open, tableId, venueId]);

  useEffect(() => {
    if (!open || !tableId) return undefined;
    const initIssue = table?.features?.maintenance_issue && !table.features.maintenance_issue.resolved_at
      ? table.features.maintenance_issue
      : null;
    setLiveIssue(initIssue);
    setHistory(asArray(table?.features?.maintenance_history));
    setLocalError('');
    setNote('');
    setResolutionNote('');
    const ctrl = new AbortController();
    loadMaintenanceLog(ctrl.signal);
    return () => ctrl.abort();
  }, [open, tableId, table, loadMaintenanceLog]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (typeof onClose === 'function') onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open || !table) return null;

  const activeIssue = liveIssue || (table?.features?.maintenance_issue && !table.features.maintenance_issue.resolved_at
    ? table.features.maintenance_issue
    : null);
  const isInMaintenance = Boolean(activeIssue) || table.status === 'maintenance';

  const handleOpenIssue = async (e) => {
    e.preventDefault();
    if (submitting || !tableId) return;
    setSubmitting(true);
    setLocalError('');
    try {
      const res = await commanderFetch('/api/commander/tables/maintenance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId || undefined,
          table_id: tableId,
          category,
          note: note.trim(),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        const msg = apiError(res, json, 'Open Maintenance Issue');
        setLocalError(msg);
        if (typeof onError === 'function') onError(msg);
        return;
      }
      broadcastChange('tables');
      const msg = `Table ${tableNumber} Placed In Maintenance (${formatMaintenanceCategory(category)})`;
      if (typeof onSuccess === 'function') onSuccess(msg);
      if (typeof onClose === 'function') onClose();
    } catch {
      const msg = 'Could Not Save Maintenance Issue. Please Try Again.';
      setLocalError(msg);
      if (typeof onError === 'function') onError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleResolveIssue = async (e) => {
    e.preventDefault();
    if (submitting || !tableId) return;
    setSubmitting(true);
    setLocalError('');
    try {
      const res = await commanderFetch('/api/commander/tables/maintenance', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId || undefined,
          table_id: tableId,
          action: 'resolve',
          resolution_note: resolutionNote.trim(),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        const msg = apiError(res, json, 'Resolve Maintenance Issue');
        setLocalError(msg);
        if (typeof onError === 'function') onError(msg);
        return;
      }
      broadcastChange('tables');
      const msg = `Table ${tableNumber} Maintenance Resolved And Returned To Floor`;
      if (typeof onSuccess === 'function') onSuccess(msg);
      if (typeof onClose === 'function') onClose();
    } catch {
      const msg = 'Could Not Resolve Maintenance Issue. Please Try Again.';
      setLocalError(msg);
      if (typeof onError === 'function') onError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center bg-[#040D18]/80 p-4 backdrop-blur-xs"
      onClick={onClose}
      data-maintenance-modal=""
    >
      <SatinPanel
        depth="raised"
        aria-label={`Table ${tableNumber} Maintenance Log`}
        className="w-full max-w-lg max-h-[88vh] overflow-y-auto rounded-2xl border border-[#445E77] p-5 text-[#F2F7FF]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="mb-4 flex items-center justify-between gap-3 border-b border-[#2A4560] pb-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Wrench className="h-5 w-5 shrink-0 text-[#EF4444]" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="text-base font-bold text-white truncate">
                Table {tableNumber} Maintenance Log
              </h2>
              <p className="text-xs text-[#9FB3C8]">
                {table.table_name && table.table_name !== `Table ${tableNumber}` ? `${table.table_name} · ` : ''}
                Equipment Issues &amp; Repair History
              </p>
            </div>
          </div>
          <SatinButton
            variant="ghost"
            onClick={onClose}
            aria-label="Close Maintenance Log"
            style={{ minWidth: 44, minHeight: 44, padding: 0 }}
          >
            <X className="h-5 w-5 text-[#BDD0E2]" aria-hidden="true" />
          </SatinButton>
        </div>

        {localError && (
          <div
            role="alert"
            className="mb-4 flex items-center gap-2 rounded-xl border border-[#EF4444]/50 bg-[#EF4444]/15 px-3 py-2.5 text-sm font-semibold text-[#EF4444]"
          >
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{localError}</span>
          </div>
        )}

        {/* Active Issue Resolution View OR Report New Issue Form */}
        {isInMaintenance ? (
          <form onSubmit={handleResolveIssue} className="mb-5 space-y-3">
            <SatinPanel depth="inset" className="rounded-xl border border-[#EF4444]/40 p-3.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#EF4444]/50 bg-[#EF4444]/20 px-2.5 py-1 text-xs font-bold text-[#EF4444]">
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                  {activeIssue ? formatMaintenanceCategory(activeIssue.category) : 'Under Maintenance'}
                </span>
                {activeIssue?.reported_at && (
                  <span className="text-xs text-[#9FB3C8]">
                    Reported {formatStamp(activeIssue.reported_at)}
                  </span>
                )}
              </div>
              {activeIssue?.note ? (
                <p className="text-sm text-[#F2F7FF]">{activeIssue.note}</p>
              ) : (
                <p className="text-xs text-[#9FB3C8]">No Additional Issue Details Recorded.</p>
              )}
              {activeIssue?.reported_by_name && (
                <p className="text-xs text-[#86DAFF]">Reported By {activeIssue.reported_by_name}</p>
              )}
            </SatinPanel>

            <div>
              <label
                htmlFor="maintenance-resolution-note"
                className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#BDD0E2]"
              >
                Resolution Note (Optional)
              </label>
              <textarea
                id="maintenance-resolution-note"
                rows={2}
                maxLength={500}
                value={resolutionNote}
                onChange={(e) => setResolutionNote(e.target.value)}
                placeholder="Describe Repair Completed Or Parts Replaced"
                className="w-full rounded-xl border border-[#445E77] bg-[#040D18] px-3 py-2.5 text-sm text-[#F2F7FF] placeholder-[#93A9C0] focus:border-[#1981EC] focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              <SatinButton
                type="submit"
                variant="primary"
                disabled={submitting}
                style={{ flex: 1, minHeight: 44, gap: 6, fontWeight: 700, fontSize: 13 }}
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                )}
                {submitting ? 'Resolving...' : 'Resolve & Return To Floor'}
              </SatinButton>
              <SatinButton
                variant="secondary"
                onClick={onClose}
                style={{ minHeight: 44, padding: '0 16px', fontWeight: 600, fontSize: 13 }}
              >
                Cancel
              </SatinButton>
            </div>
          </form>
        ) : (
          <form onSubmit={handleOpenIssue} className="mb-5 space-y-3.5">
            <div>
              <span className="mb-2 block text-xs font-semibold uppercase tracking-wide text-[#BDD0E2]">
                Issue Category
              </span>
              <div className="flex flex-wrap gap-2">
                {MAINTENANCE_CATEGORY_OPTIONS.map((opt) => (
                  <SatinChip
                    key={opt.key}
                    selected={category === opt.key}
                    tone={category === opt.key ? 'danger' : 'default'}
                    onClick={() => setCategory(opt.key)}
                    style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700 }}
                  >
                    {opt.label}
                  </SatinChip>
                ))}
              </div>
            </div>

            <div>
              <label
                htmlFor="maintenance-issue-note"
                className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#BDD0E2]"
              >
                Equipment Issue Details
              </label>
              <textarea
                id="maintenance-issue-note"
                rows={3}
                maxLength={500}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Describe Hardware Issue, Shuffler Fault, Or Felt Damage"
                className="w-full rounded-xl border border-[#445E77] bg-[#040D18] px-3 py-2.5 text-sm text-[#F2F7FF] placeholder-[#93A9C0] focus:border-[#1981EC] focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              <SatinButton
                type="submit"
                variant="danger"
                disabled={submitting}
                style={{ flex: 1, minHeight: 44, gap: 6, fontWeight: 700, fontSize: 13 }}
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Wrench className="h-4 w-4" aria-hidden="true" />
                )}
                {submitting ? 'Saving...' : 'Place Table In Maintenance'}
              </SatinButton>
              <SatinButton
                variant="secondary"
                onClick={onClose}
                style={{ minHeight: 44, padding: '0 16px', fontWeight: 600, fontSize: 13 }}
              >
                Cancel
              </SatinButton>
            </div>
          </form>
        )}

        {/* Recent Hardware History */}
        <div className="border-t border-[#2A4560] pt-4">
          <div className="mb-2.5 flex items-center justify-between">
            <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#86DAFF]">
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              Recent Hardware History ({history.length})
            </h3>
            {loadingLog && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#86DAFF]" aria-hidden="true" />}
          </div>

          {history.length === 0 && recentEvents.length === 0 ? (
            <p className="text-xs text-[#9FB3C8]">No Past Maintenance Records For This Table.</p>
          ) : history.length > 0 ? (
            <ol className="space-y-2 max-h-52 overflow-y-auto pr-1">
              {history.map((item, idx) => (
                <li key={`${item.resolved_at || item.reported_at || idx}-${idx}`}>
                  <SatinPanel depth="row" className="rounded-xl border border-[#2A4560] p-3 text-xs space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-white">
                        {item.category_label || formatMaintenanceCategory(item.category)}
                      </span>
                      <span className="text-[#86DAFF]">
                        Resolved {formatStamp(item.resolved_at)}
                      </span>
                    </div>
                    {item.note && <p className="text-[#BDD0E2]">Issue: {item.note}</p>}
                    {item.resolution_note && <p className="text-[#5AA9FF]">Resolution: {item.resolution_note}</p>}
                    <p className="text-[#9FB3C8]">
                      Reported By {item.reported_by_name || 'Staff'} · Resolved By {item.resolved_by_name || 'Staff'}
                    </p>
                  </SatinPanel>
                </li>
              ))}
            </ol>
          ) : (
            <ol className="space-y-2 max-h-52 overflow-y-auto pr-1">
              {recentEvents.slice(0, 10).map((ev) => (
                <li key={ev.id}>
                  <SatinPanel depth="row" className="rounded-xl border border-[#2A4560] p-3 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-white">
                        {ev.action === 'table_maintenance_resolved' ? 'Maintenance Resolved' : 'Maintenance Opened'}
                      </span>
                      <span className="text-[#86DAFF]">{formatStamp(ev.created_at)}</span>
                    </div>
                    <p className="text-[#9FB3C8]">
                      {ev.metadata?.category_label || formatMaintenanceCategory(ev.metadata?.category)} · By {ev.actor_name}
                    </p>
                  </SatinPanel>
                </li>
              ))}
            </ol>
          )}
        </div>
      </SatinPanel>
    </div>
  );
}
