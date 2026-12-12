/**
 * Unified Room-Wide Floor Audit Trail Modal / Drawer
 *
 * Queries GET /api/commander/floor/audit with Staff, Table, Action Type, and
 * time window filters, and triggers formula-injection-safe RFC 4180 CSV export.
 * Lazy-loaded via next/dynamic(..., { ssr: false }) from /commander/tables & /commander/floor.
 */
import { useCallback, useEffect, useState } from 'react';
import { Download, Loader2, RefreshCw, ShieldCheck, X, AlertTriangle } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';
import { SatinButton, SatinPanel } from '../shared/Satin';

const ACTION_OPTIONS = [
  { key: 'all', label: 'All Floor Actions' },
  { key: 'dealer_swap', label: 'Dealer Swap' },
  { key: 'dealer_undo_push', label: 'Dealer Undo Push' },
  { key: 'dealer_push_string', label: 'Dealer Push String' },
  { key: 'must_move_transfer', label: 'Must-Move Transfer' },
  { key: 'table_change_queue', label: 'Table-Change Queue' },
  { key: 'tablet_revoked', label: 'Tablet Revoked' },
  { key: 'floor_directive', label: 'Floor Directive' },
  { key: 'table_maintenance', label: 'Table Maintenance' },
  { key: 'seat_hold', label: 'Seat Hold' },
  { key: 'permission_edit', label: 'Permission Edit' },
];

const WINDOW_OPTIONS = [
  { hours: 24, label: 'Last 24 Hours' },
  { hours: 72, label: 'Last 72 Hours' },
  { hours: 168, label: 'Last 7 Days' },
];

function formatAuditTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  try {
    return d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return d.toISOString();
  }
}

export default function FloorAuditPanel({ open = true, venueId = null, onClose }) {
  const [staffId, setStaffId] = useState('');
  const [tableNumber, setTableNumber] = useState('');
  const [actionType, setActionType] = useState('all');
  const [windowHours, setWindowHours] = useState(24);
  const [entries, setEntries] = useState([]);
  const [staffOptions, setStaffOptions] = useState([]);
  const [partialSources, setPartialSources] = useState([]);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');

  const buildQueryParams = useCallback((extra = {}) => {
    const qs = new URLSearchParams();
    if (venueId) qs.set('venue_id', String(venueId));
    if (staffId) qs.set('staff_id', staffId);
    if (tableNumber.trim()) qs.set('table_number', tableNumber.trim());
    if (actionType && actionType !== 'all') qs.set('action_type', actionType);
    qs.set('since', new Date(Date.now() - windowHours * 60 * 60 * 1000).toISOString());
    qs.set('limit', '200');
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    }
    return qs.toString();
  }, [venueId, staffId, tableNumber, actionType, windowHours]);

  const loadAudit = useCallback(async (signal) => {
    if (!open || !venueId) return;
    setLoading(true);
    setError('');
    try {
      const qs = buildQueryParams();
      const res = await commanderFetch(`/api/commander/floor/audit?${qs}`, signal ? { signal } : {});
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setError(apiError(res, json, 'Floor Audit Trail'));
        setEntries([]);
        return;
      }
      const d = apiData(json);
      setEntries(asArray(d.entries));
      setStaffOptions(asArray(d.staff_options));
      setPartialSources(asArray(d.partial_sources));
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setError('Could Not Load Floor Audit Trail');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [open, venueId, buildQueryParams]);

  useEffect(() => {
    if (!open || !venueId) return undefined;
    const ctrl = new AbortController();
    loadAudit(ctrl.signal);
    return () => ctrl.abort();
  }, [open, venueId, loadAudit]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const handleExportCsv = async () => {
    if (exporting || !venueId) return;
    setExporting(true);
    try {
      const qs = buildQueryParams({ format: 'csv' });
      const res = await commanderFetch(`/api/commander/floor/audit?${qs}`);
      if (!res.ok) {
        setError('Could Not Export Floor Audit CSV');
        return;
      }
      const csvText = await res.text();
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `floor-audit-venue-${venueId}.csv`;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => {
        try { URL.revokeObjectURL(url); } catch { /* ignore */ }
      }, 1000);
    } catch {
      setError('Could Not Export Floor Audit CSV');
    } finally {
      setExporting(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <SatinPanel
        depth="raised"
        role="dialog"
        aria-modal="true"
        aria-labelledby="floor-audit-dialog-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-4xl max-h-[88vh] rounded-t-2xl sm:rounded-2xl border border-[#445E77] flex flex-col overflow-hidden"
        style={{ background: '#0A1829' }}
      >
        {/* Header */}
        <div className="px-4 py-3.5 border-b border-[#2A4560] bg-[#0D192E] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <ShieldCheck size={18} color="#86DAFF" aria-hidden="true" />
            <div className="min-w-0">
              <h2 id="floor-audit-dialog-title" className="text-base font-bold text-white truncate">
                Room-Wide Floor Audit Trail
              </h2>
              <p className="text-xs text-[#BDD0E2]">
                Filter Floor Operations By Staff, Table, And Action Type Or Export Safe CSV
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <SatinButton
              variant="secondary"
              disabled={exporting || loading}
              onClick={handleExportCsv}
              aria-label="Export Floor Audit CSV"
              style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700, color: '#86DAFF' }}
            >
              {exporting ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Download size={14} aria-hidden="true" />}
              Export CSV
            </SatinButton>
            <SatinButton
              variant="ghost"
              onClick={onClose}
              aria-label="Close Floor Audit Trail"
              style={{ minWidth: 44, minHeight: 44, padding: 0 }}
            >
              <X size={18} color="#BDD0E2" aria-hidden="true" />
            </SatinButton>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="px-4 py-3 border-b border-[#2A4560] bg-[#040D18] flex flex-wrap items-end gap-2.5 shrink-0">
          <label className="flex flex-col text-xs font-semibold text-[#BDD0E2] gap-1 min-w-[150px] flex-1">
            Staff Member
            <select
              value={staffId}
              onChange={(e) => setStaffId(e.target.value)}
              className="min-h-11 rounded-xl border border-[#445E77] bg-[#0A1829] px-3 text-sm text-white"
            >
              <option value="">All Staff</option>
              {staffOptions.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col text-xs font-semibold text-[#BDD0E2] gap-1 w-28">
            Table #
            <input
              type="number"
              min={1}
              max={999}
              value={tableNumber}
              onChange={(e) => setTableNumber(e.target.value)}
              placeholder="Any"
              className="min-h-11 rounded-xl border border-[#445E77] bg-[#0A1829] px-3 text-sm text-white"
            />
          </label>
          <label className="flex flex-col text-xs font-semibold text-[#BDD0E2] gap-1 min-w-[170px] flex-1">
            Action Type
            <select
              value={actionType}
              onChange={(e) => setActionType(e.target.value)}
              className="min-h-11 rounded-xl border border-[#445E77] bg-[#0A1829] px-3 text-sm text-white"
            >
              {ACTION_OPTIONS.map((opt) => (
                <option key={opt.key} value={opt.key}>{opt.label}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col text-xs font-semibold text-[#BDD0E2] gap-1 min-w-[130px]">
            Time Window
            <select
              value={windowHours}
              onChange={(e) => setWindowHours(Number(e.target.value))}
              className="min-h-11 rounded-xl border border-[#445E77] bg-[#0A1829] px-3 text-sm text-white"
            >
              {WINDOW_OPTIONS.map((opt) => (
                <option key={opt.hours} value={opt.hours}>{opt.label}</option>
              ))}
            </select>
          </label>
          <SatinButton
            variant="primary"
            disabled={loading}
            onClick={() => loadAudit()}
            aria-label="Refresh Floor Audit Trail"
            style={{ minHeight: 44, padding: '0 14px', gap: 6, fontSize: 12, fontWeight: 700 }}
          >
            {loading ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}
            Refresh
          </SatinButton>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {partialSources.length > 0 && (
            <div role="status" className="rounded-xl border border-[#22D3EE]/50 bg-[#0D192E] px-3 py-2 text-xs font-semibold text-[#86DAFF]">
              Partial Audit Sources Unavailable: {partialSources.join(', ')}.
            </div>
          )}

          {error && (
            <div role="alert" className="rounded-xl border border-[#EF4444]/60 bg-[#2A0A0A] px-3.5 py-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#FCA5A5]">
                <AlertTriangle size={15} aria-hidden="true" />
                <span>{error}</span>
              </div>
              <SatinButton variant="danger" onClick={() => loadAudit()} style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700 }}>
                Retry
              </SatinButton>
            </div>
          )}

          {loading ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-[#BDD0E2]">
              <Loader2 size={24} className="animate-spin text-[#86DAFF]" aria-hidden="true" />
              <span className="text-xs font-semibold">Loading Floor Audit Records...</span>
            </div>
          ) : entries.length === 0 && !error ? (
            <div className="py-10 text-center text-sm text-[#9FB3C8]">
              No Matching Floor Audit Entries In This Window.
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-xs font-semibold text-[#9FB3C8]">
                Showing {entries.length} Floor Audit {entries.length === 1 ? 'Entry' : 'Entries'}
              </p>
              {entries.map((entry) => (
                <SatinPanel
                  key={entry.id}
                  depth="row"
                  className="rounded-xl border border-[#2A4560] px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#132A42] border border-[#1981EC]/60 text-[#86DAFF]">
                        {entry.action_label || entry.action_type}
                      </span>
                      {entry.table_number != null && (
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#0D192E] border border-[#22D3EE]/50 text-[#22D3EE]">
                          Table {entry.table_number}
                        </span>
                      )}
                      <span className="text-xs font-bold text-white truncate">{entry.summary}</span>
                    </div>
                    {entry.details && (
                      <p className="text-xs text-[#BDD0E2] break-words">{entry.details}</p>
                    )}
                  </div>
                  <div className="text-left sm:text-right shrink-0">
                    <p className="text-xs font-semibold text-[#F2F7FF]">{entry.actor_name}</p>
                    <p className="text-[11px] text-[#9FB3C8]">{formatAuditTime(entry.created_at)}</p>
                  </div>
                </SatinPanel>
              ))}
            </div>
          )}
        </div>
      </SatinPanel>
    </div>
  );
}
