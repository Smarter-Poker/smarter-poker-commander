/**
 * Print-Station Failure Banner & 1-Tap Reprint Drawer (Phase 4 Item #14)
 *
 * Reads queued/failed print jobs from /api/commander/print-jobs?fields=summary
 * and surfaces a compact alert pill when any job has an error or has been stuck
 * queued for more than 5 minutes. Opens a SatinDialog drawer with 1-tap
 * Reprint Slip and Dismiss / Void Job controls.
 */
import { useState, useEffect, useCallback } from 'react';
import { Printer, AlertTriangle, RefreshCw, X, Loader2, Trash2 } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { SatinButton, SatinDialog } from './Satin';

export const STUCK_PRINT_MINUTES = 5;

/**
 * Pure predicate: returns true if a print job has a non-empty error or has
 * remained stuck in queued/printing status for at least `stuckMinutes`.
 */
export function isPrintJobStuckOrFailed(job, nowMs = Date.now(), stuckMinutes = STUCK_PRINT_MINUTES) {
  if (!job || typeof job !== 'object') return false;
  const status = String(job.status || '').toLowerCase();
  if (status === 'voided' || status === 'printed') return false;
  if (job.error !== null && job.error !== undefined && String(job.error).trim() !== '') {
    return true;
  }
  const thresholdMs = Math.max(1, Number(stuckMinutes) || STUCK_PRINT_MINUTES) * 60 * 1000;
  if (status === 'queued') {
    const createdMs = job.created_at ? Date.parse(job.created_at) : NaN;
    return Number.isFinite(createdMs) && (nowMs - createdMs) >= thresholdMs;
  }
  if (status === 'printing') {
    const refIso = job.claimed_at || job.created_at;
    const refMs = refIso ? Date.parse(refIso) : NaN;
    return Number.isFinite(refMs) && (nowMs - refMs) >= thresholdMs;
  }
  return false;
}

export function filterAlertPrintJobs(jobs = [], nowMs = Date.now(), stuckMinutes = STUCK_PRINT_MINUTES) {
  return (Array.isArray(jobs) ? jobs : []).filter((job) => isPrintJobStuckOrFailed(job, nowMs, stuckMinutes));
}

function extractMsg(json, fallback) {
  if (!json || typeof json !== 'object') return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

function formatAgeLabel(iso) {
  if (!iso) return 'Queued';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'Queued';
  const mins = Math.max(0, Math.floor((Date.now() - ms) / 60000));
  if (mins < 1) return 'Just Now';
  if (mins < 60) return `${mins}m Ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m Ago`;
}

export default function PrintQueueAlertDrawer({ venueId, onNotify }) {
  const [alertJobs, setAlertJobs] = useState([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState(null);
  const [drawerError, setDrawerError] = useState('');

  const loadJobs = useCallback(async (signal) => {
    if (!venueId) return;
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    setLoading(true);
    try {
      const res = await commanderFetch(
        `/api/commander/print-jobs?venue_id=${encodeURIComponent(venueId)}&fields=summary&limit=50`,
        validSignal ? { signal: validSignal } : {}
      );
      if (validSignal?.aborted) return;
      if (res.status === 403 || res.status === 404) {
        setAlertJobs([]);
        return;
      }
      const json = await readJson(res);
      if (!res.ok || json?.success === false) return;
      const jobs = asArray(apiData(json).jobs);
      setAlertJobs(filterAlertPrintJobs(jobs));
      setDrawerError('');
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('[PrintQueueAlertDrawer] load failed:', err?.message || err);
      }
    } finally {
      if (!validSignal?.aborted) setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    loadJobs(ctrl.signal);
    return () => ctrl.abort();
  }, [venueId, loadJobs]);

  const handleJobAction = async (job, action) => {
    if (!job?.id || busyAction) return;
    setBusyAction({ id: job.id, action });
    setDrawerError('');
    try {
      const payload = action === 'reprint'
        ? { action, void_original: true }
        : { action };
      const res = await commanderFetch(`/api/commander/print-jobs/${encodeURIComponent(job.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        const msg = extractMsg(json, `Print Queue Action Failed (${res.status})`);
        setDrawerError(msg);
        onNotify?.({ type: 'error', text: msg });
        return;
      }
      const successText = action === 'reprint'
        ? 'Slip Queued For Reprint'
        : 'Print Job Voided';
      onNotify?.({ type: 'success', text: successText });
      await loadJobs();
    } catch (err) {
      const msg = err?.message || 'Could Not Update Print Job';
      setDrawerError(msg);
      onNotify?.({ type: 'error', text: msg });
    } finally {
      setBusyAction(null);
    }
  };

  if (!venueId || alertJobs.length === 0) return null;

  return (
    <>
      <SatinButton
        variant="danger"
        size="sm"
        onClick={() => setOpen(true)}
        data-testid="print-queue-alert-pill"
        className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
      >
        <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
        Print Queue Alert ({alertJobs.length})
      </SatinButton>

      <SatinDialog
        id="print-queue-alert-drawer"
        open={open}
        onDismiss={() => { if (!busyAction) setOpen(false); }}
        disableEscape={Boolean(busyAction)}
        labelledBy="print-queue-alert-title"
        tone="warning"
        sheetClassName="w-full max-w-lg max-h-[85vh] flex flex-col"
      >
        <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
          <div className="flex items-center gap-2">
            <Printer className="w-5 h-5 text-[#EF4444]" aria-hidden="true" />
            <h3 id="print-queue-alert-title" className="text-base font-bold text-white">
              Print Station Alerts ({alertJobs.length})
            </h3>
          </div>
          <div className="flex items-center gap-1.5">
            <SatinButton
              variant="ghost"
              size="sm"
              onClick={() => loadJobs()}
              disabled={loading}
              aria-label="Refresh Print Alerts"
              className="min-w-[44px] min-h-[44px] flex items-center justify-center"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </SatinButton>
            <SatinButton
              variant="ghost"
              size="sm"
              onClick={() => setOpen(false)}
              disabled={Boolean(busyAction)}
              aria-label="Close Print Queue Drawer"
              className="min-w-[44px] min-h-[44px] flex items-center justify-center"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </SatinButton>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {drawerError && (
            <div role="alert" className="p-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#FCA5A5] font-medium">
              {drawerError}
            </div>
          )}

          {alertJobs.map((job) => {
            const isReprinting = busyAction?.id === job.id && busyAction?.action === 'reprint';
            const isVoiding = busyAction?.id === job.id && busyAction?.action === 'void';
            return (
              <div
                key={job.id}
                data-testid="print-queue-alert-row"
                className="p-3 rounded-xl bg-[#040D18] border border-[#445E77] space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-white truncate">
                      {job.title || String(job.job_type || 'Receipt').replace(/_/g, ' ')}
                    </p>
                    <p className="text-xs text-[#BDD0E2] mt-0.5">
                      {String(job.job_type || 'custom').replace(/_/g, ' ')}
                      {job.table_number ? ` · Table ${job.table_number}` : ''}
                      {` · ${formatAgeLabel(job.created_at)}`}
                    </p>
                  </div>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-[#EF4444]/15 border border-[#EF4444]/40 text-[#FCA5A5] font-semibold shrink-0">
                    {job.error ? 'Error' : 'Stuck'}
                  </span>
                </div>

                {job.error && (
                  <p className="text-xs text-[#FCA5A5] bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg px-2.5 py-1.5">
                    {job.error}
                  </p>
                )}

                <div className="flex flex-wrap gap-2">
                  <SatinButton
                    variant="primary"
                    size="sm"
                    disabled={busyAction !== null}
                    onClick={() => handleJobAction(job, 'reprint')}
                    data-testid="print-queue-reprint-btn"
                    className="flex-1 min-h-[44px] px-3 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                  >
                    {isReprinting ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Printer className="w-3.5 h-3.5" aria-hidden="true" />}
                    Reprint Slip
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    disabled={busyAction !== null}
                    onClick={() => handleJobAction(job, 'void')}
                    data-testid="print-queue-void-btn"
                    className="flex-1 min-h-[44px] px-3 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                  >
                    {isVoiding ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />}
                    Dismiss / Void Job
                  </SatinButton>
                </div>
              </div>
            );
          })}
        </div>
      </SatinDialog>
    </>
  );
}
