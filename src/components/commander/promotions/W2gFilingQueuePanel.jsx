/**
 * 1-Click IRS W-2G Pending-TIN & Filing Batch Export Queue Panel
 *
 * #SMARTERDESIGN reusable panel built with SatinPanel, SatinButton, and SatinChip.
 * Connects to GET / POST /api/commander/promotions/w2g-queue for:
 *  - Pending-TIN, Ungenerated, Ready-To-File, and Filed W-2G queue metrics
 *  - Multi-select TIN status recording ('on_file' | 'refused')
 *  - Batch W-2G generated marking
 *  - 1-Click formula-safe IRS W-2G Batch CSV Export
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  FileText,
  Download,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  ShieldCheck,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';
import { triggerTextDownload } from '../../../lib/commander/accountingExport';
import { canDo, reasonFor } from '../../../lib/commander/promotionRoles';
import { assertExportPermission } from '../../../lib/commander/exportPermissions';

function formatMoney(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '$0.00';
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function tinStatusLabel(status) {
  if (status === 'on_file') return 'TIN On File';
  if (status === 'refused') return 'TIN Refused (24% Withholding)';
  return 'Pending TIN';
}

export default function W2gFilingQueuePanel({
  venueId = null,
  year = '',
  staff = null,
  title = 'IRS W-2G Filing Queue',
}) {
  const canWrite = staff ? canDo(staff, 'report.tax.write') : true;
  const canExportCsv = staff ? assertExportPermission(staff, 'w2g').allowed : true;
  const [statusFilter, setStatusFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');
  const [queue, setQueue] = useState(null);
  const [selectedIds, setSelectedIds] = useState([]);

  const loadQueue = useCallback(async (signal) => {
    setLoading(true);
    setErrorMsg('');
    try {
      const params = new URLSearchParams({ status: statusFilter });
      if (venueId) params.set('venue_id', String(venueId));
      if (year) params.set('year', String(year));
      const res = await commanderFetch(
        `/api/commander/promotions/w2g-queue?${params.toString()}`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'W-2G Filing Queue'));
        setQueue(null);
        return;
      }
      setQueue(asObject(apiData(json)));
      setSelectedIds([]);
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setErrorMsg('Unable To Load W-2G Filing Queue');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId, year, statusFilter]);

  useEffect(() => {
    const controller = new AbortController();
    loadQueue(controller.signal);
    return () => controller.abort();
  }, [loadQueue]);

  const events = useMemo(() => asArray(queue?.events), [queue]);
  const selectableEvents = useMemo(() => events.filter((e) => !e.w2g_generated && e.id), [events]);
  const summary = useMemo(() => asObject(queue?.summary), [queue]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const toggleSelect = (id, isFiled = false) => {
    if (isFiled || !canWrite) return;
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleSelectAll = () => {
    if (!canWrite || selectableEvents.length === 0) return;
    if (selectedIds.length === selectableEvents.length && selectableEvents.length > 0) {
      setSelectedIds([]);
    } else {
      setSelectedIds(selectableEvents.map((e) => e.id));
    }
  };

  const runBatchAction = async (payload) => {
    if (busy) return;
    setBusy(true);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const res = await commanderFetch('/api/commander/promotions/w2g-queue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(venueId ? { venue_id: venueId } : {}),
          ...payload,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'W-2G Filing Queue Update'));
        return;
      }
      const data = asObject(apiData(json));
      setNoticeMsg(data.message || 'W-2G Queue Updated');
      await loadQueue();
    } catch {
      setErrorMsg('Unable To Update Selected W-2G Events');
    } finally {
      setBusy(false);
    }
  };

  const handleExportCsv = async () => {
    if (exporting) return;
    setExporting(true);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const params = new URLSearchParams({ status: statusFilter, format: 'csv' });
      if (venueId) params.set('venue_id', String(venueId));
      if (year) params.set('year', String(year));
      const res = await commanderFetch(`/api/commander/promotions/w2g-queue?${params.toString()}`);
      if (!res.ok) {
        const json = await readJson(res).catch(() => null);
        setErrorMsg(apiError(res, json, 'W-2G Batch CSV Export'));
        return;
      }
      const csvText = await res.text();
      const targetYear = queue?.year || year || 'current';
      triggerTextDownload(`w2g-filing-queue-${targetYear}.csv`, csvText, 'text/csv;charset=utf-8;');
      setNoticeMsg('IRS W-2G Batch CSV Downloaded');
    } catch {
      setErrorMsg('Unable To Export W-2G Batch CSV');
    } finally {
      setExporting(false);
    }
  };

  return (
    <SatinPanel
      as="section"
      depth="raised"
      aria-label={title}
      data-w2g-filing-queue-panel="true"
      className="rounded-xl overflow-hidden text-[#F2F7FF]"
    >
      <div className="px-4 py-3.5 bg-[#0D192E] border-b border-[#445E77] flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-8 h-8 rounded-lg bg-[#0A1829] border border-[#1054AE] flex items-center justify-center shrink-0">
            <FileText className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-[#FFFFFF] truncate">{title}</h3>
            <p className="text-xs text-[#BDD0E2]">
              Pending TIN Collection, Batch W-2G Filing, And 1-Click IRS CSV Export
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <SatinButton
            variant="primary"
            size="sm"
            onClick={handleExportCsv}
            disabled={exporting || loading || !canExportCsv}
            title={!canExportCsv ? 'IRS W-2G Queue CSV Export Is Not Permitted For Your Role' : undefined}
            className="min-h-[44px] px-3.5 py-2 text-xs font-bold inline-flex items-center gap-1.5"
          >
            {exporting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>Export W-2G Batch CSV</span>
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => loadQueue()}
            disabled={loading}
            aria-label="Refresh W-2G Filing Queue"
            className="min-h-[44px] px-3 py-2 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </SatinButton>
        </div>
      </div>

      <div className="p-4 space-y-4">
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
          <SatinPanel depth="inset" className="rounded-lg p-3">
            <p className="text-[11px] font-semibold text-[#9FB3C8]">Pending TIN</p>
            <p className="text-lg font-extrabold text-[#FFFFFF] mt-0.5">{asNumber(summary.pending_tin_count, 0)}</p>
          </SatinPanel>
          <SatinPanel depth="inset" className="rounded-lg p-3">
            <p className="text-[11px] font-semibold text-[#9FB3C8]">Ungenerated</p>
            <p className="text-lg font-extrabold text-[#FFFFFF] mt-0.5">{asNumber(summary.ungenerated_count, 0)}</p>
          </SatinPanel>
          <SatinPanel depth="inset" className="rounded-lg p-3">
            <p className="text-[11px] font-semibold text-[#9FB3C8]">Filed W-2G</p>
            <p className="text-lg font-extrabold text-[#FFFFFF] mt-0.5">{asNumber(summary.filed_count, 0)}</p>
          </SatinPanel>
          <SatinPanel depth="inset" className="rounded-lg p-3">
            <p className="text-[11px] font-semibold text-[#9FB3C8]">Total Gross</p>
            <p className="text-base font-extrabold text-[#FFFFFF] mt-0.5 truncate">
              {formatMoney(summary.total_gross_amount)}
            </p>
          </SatinPanel>
          <SatinPanel depth="inset" className="rounded-lg p-3">
            <p className="text-[11px] font-semibold text-[#9FB3C8]">Total Withholding</p>
            <p className="text-base font-extrabold text-[#FFFFFF] mt-0.5 truncate">
              {formatMoney(summary.total_withholding)}
            </p>
          </SatinPanel>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="Filter W-2G Queue">
            {[
              { key: 'all', label: `All (${asNumber(summary.total_count, 0)})` },
              { key: 'pending_tin', label: `Pending TIN (${asNumber(summary.pending_tin_count, 0)})` },
              { key: 'ready_to_file', label: `Ready To File (${asNumber(summary.ready_to_file_count, 0)})` },
              { key: 'ungenerated', label: `Ungenerated (${asNumber(summary.ungenerated_count, 0)})` },
              { key: 'filed', label: `Filed (${asNumber(summary.filed_count, 0)})` },
            ].map((chip) => (
              <SatinChip
                key={chip.key}
                data-testid={`w2g-filter-${chip.key}`}
                selected={statusFilter === chip.key}
                onClick={() => setStatusFilter(chip.key)}
                className="min-h-[44px] px-3 py-1.5 text-xs font-semibold"
              >
                {chip.label}
              </SatinChip>
            ))}
          </div>

          {canWrite && selectedIds.length > 0 && (
            <div className="flex items-center gap-2 flex-wrap">
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => runBatchAction({ action: 'update_tin_status', ids: selectedIds, tin_status: 'on_file' })}
                className="min-h-[44px] px-3 py-1.5 text-xs font-semibold"
              >
                {`Mark TIN On File (${selectedIds.length})`}
              </SatinButton>
              <SatinButton
                variant="danger"
                size="sm"
                disabled={busy}
                onClick={() => runBatchAction({ action: 'update_tin_status', ids: selectedIds, tin_status: 'refused' })}
                className="min-h-[44px] px-3 py-1.5 text-xs font-semibold"
              >
                {`Mark TIN Refused (${selectedIds.length})`}
              </SatinButton>
              <SatinButton
                variant="primary"
                size="sm"
                disabled={busy}
                onClick={() => runBatchAction({ action: 'mark_generated', ids: selectedIds })}
                className="min-h-[44px] px-3 py-1.5 text-xs font-bold"
              >
                {`Mark W-2G Generated (${selectedIds.length})`}
              </SatinButton>
            </div>
          )}
        </div>

        {errorMsg && (
          <div role="alert" className="p-3 rounded-lg bg-[#2A0A0A] border border-[#DC2626] flex items-center gap-2 text-xs text-[#FCA5A5]">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        )}

        {noticeMsg && (
          <div role="status" className="p-3 rounded-lg bg-[#0D192E] border border-[#1054AE] flex items-center gap-2 text-xs text-[#F2F7FF]">
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{noticeMsg}</span>
          </div>
        )}

        {loading ? (
          <div className="py-8 flex flex-col items-center justify-center gap-2 text-[#BDD0E2]">
            <Loader2 className="w-6 h-6 animate-spin" aria-hidden="true" />
            <span className="text-xs font-semibold">Loading W-2G Filing Queue...</span>
          </div>
        ) : events.length === 0 ? (
          <SatinPanel depth="inset" className="rounded-lg p-4 flex items-center gap-3">
            <ShieldCheck className="w-5 h-5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
            <div>
              <p className="text-sm font-bold text-[#FFFFFF]">No Matching W-2G Tax Events</p>
              <p className="text-xs text-[#BDD0E2] mt-0.5">
                All Reportable Payouts For This Filter Are Clear.
              </p>
            </div>
          </SatinPanel>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center justify-between px-2 text-xs text-[#9FB3C8]">
              <SatinButton
                variant="ghost"
                size="sm"
                disabled={!canWrite || selectableEvents.length === 0}
                onClick={toggleSelectAll}
                className="min-h-[44px] px-2.5 py-1 text-xs font-semibold"
              >
                {selectedIds.length === selectableEvents.length && selectableEvents.length > 0 ? 'Clear Selection' : 'Select All Unfiled'}
              </SatinButton>
              <span>{events.length} Events Shown</span>
            </div>

            {events.map((evt) => {
              const isFiled = Boolean(evt.w2g_generated);
              const checked = !isFiled && selectedSet.has(evt.id);
              const hasTin = evt.tin_status === 'on_file' || evt.tin_status === 'refused';
              return (
                <SatinPanel
                  key={evt.id}
                  depth="row"
                  className="rounded-lg p-3 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={isFiled || !canWrite}
                      onChange={() => toggleSelect(evt.id, isFiled)}
                      aria-label={`Select Tax Event For ${evt.player_name || 'Winner'}`}
                      title={isFiled ? 'Filed W-2G Events Are Immutable' : (!canWrite ? reasonFor('report.tax.write') : undefined)}
                      className="mt-1 w-4 h-4 accent-[#1054AE] disabled:opacity-40 disabled:cursor-not-allowed"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold text-[#FFFFFF]">{evt.player_name || 'Unknown Player'}</span>
                        <span className="text-xs px-2 py-0.5 rounded-full bg-[#132A42] text-[#F2F7FF] font-semibold">
                          {evt.event_type_label || 'W-2G Event'}
                        </span>
                        <span
                          className={`text-xs px-2 py-0.5 rounded-full font-semibold ${
                            !hasTin
                              ? 'bg-[#2A0A0A] text-[#FCA5A5] border border-[#DC2626]'
                              : 'bg-[#0D192E] text-[#F2F7FF] border border-[#1054AE]'
                          }`}
                        >
                          {tinStatusLabel(evt.tin_status)}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-[#BDD0E2] mt-0.5">
                        <span>{`Date: ${evt.event_date || '--'}`}</span>
                        <span>{`Gross: ${formatMoney(evt.gross_amount)}`}</span>
                        <span>{`Withheld: ${formatMoney(evt.withholding_amount)}`}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap">
                    {!isFiled && !evt.tin_status && canWrite && (
                      <>
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          onClick={() => runBatchAction({ action: 'update_tin_status', ids: [evt.id], tin_status: 'on_file' })}
                          className="min-h-[44px] px-2.5 py-1.5 text-xs font-semibold"
                        >
                          TIN On File
                        </SatinButton>
                        <SatinButton
                          variant="danger"
                          size="sm"
                          disabled={busy}
                          onClick={() => runBatchAction({ action: 'update_tin_status', ids: [evt.id], tin_status: 'refused' })}
                          className="min-h-[44px] px-2.5 py-1.5 text-xs font-semibold"
                        >
                          TIN Refused
                        </SatinButton>
                      </>
                    )}
                    {!isFiled ? (
                      canWrite ? (
                        <SatinButton
                          variant="primary"
                          size="sm"
                          disabled={busy || !hasTin}
                          onClick={() => runBatchAction({ action: 'mark_generated', ids: [evt.id] })}
                          className="min-h-[44px] px-3 py-1.5 text-xs font-bold"
                        >
                          Mark Generated
                        </SatinButton>
                      ) : (
                        <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-[#132A42] text-[#BDD0E2]">
                          Read Only
                        </span>
                      )
                    ) : (
                      <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-[#0D192E] border border-[#1054AE] text-[#F2F7FF]">
                        Filed
                      </span>
                    )}
                  </div>
                </SatinPanel>
              );
            })}
          </div>
        )}
      </div>
    </SatinPanel>
  );
}
