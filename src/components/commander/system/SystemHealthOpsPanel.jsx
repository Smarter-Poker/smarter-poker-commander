/**
 * Live Operations & Compliance Health Panel (R4 Item #12)
 * Lazy-loaded inside /commander/system-info via next/dynamic({ ssr: false }).
 *
 * Reads GET /api/commander/reports/system-health-ops and surfaces:
 *  - Overall status + missed-heartbeat alert banners
 *  - Audit Hash-Chain Health
 *  - Scheduled Job Heartbeats
 *  - Title 31 CTR Filing Deadlines
 *  - Export Storage Usage & Unpurged Expired Files
 *  - Accounting Sync Status (QuickBooks Online / Xero)
 */
import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import {
  ShieldCheck,
  Clock,
  FileText,
  HardDrive,
  BookOpen,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Loader2,
  ExternalLink,
} from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import dynamic from 'next/dynamic';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asObject, readJson } from '../../../lib/commander/apiShape';

const ScannerHardwarePanel = dynamic(
  () => import('../settings/ScannerHardwarePanel'),
  { ssr: false }
);

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
}

function formatOpsTimestamp(raw) {
  if (!raw) return 'Never Recorded';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return 'Unavailable';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatProviderName(provider) {
  const p = String(provider || '').toLowerCase();
  if (p === 'quickbooks') return 'QuickBooks Online';
  if (p === 'xero') return 'Xero';
  return p ? p.toUpperCase() : 'Accounting';
}

function StatusPill({ status }) {
  if (status === 'critical') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold border bg-[#2A0A0A] border-[#EF4444]/60 text-[#FCA5A5]">
        <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
        Critical
      </span>
    );
  }
  if (status === 'degraded' || status === 'warning') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold border bg-[#1054AE]/15 border-[#1054AE]/50 text-[#F2F7FF]">
        <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
        Degraded
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold border bg-[#0C55C0]/15 border-[#1054AE]/50 text-[#F2F7FF]">
      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
      Healthy
    </span>
  );
}

export default function SystemHealthOpsPanel({ venueId }) {
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const loadHealth = useCallback(async ({ manual = false, signal } = {}) => {
    if (!venueId) return;
    if (manual) setRefreshing(true);
    else setLoading(true);
    try {
      const res = await commanderFetch(
        `/api/commander/reports/system-health-ops?venue_id=${encodeURIComponent(venueId)}`,
        signal ? { signal } : {}
      );
      if (res.status === 403) {
        if (signal?.aborted) return;
        setForbidden(true);
        setReport(null);
        setErrorMsg('');
        return;
      }
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Live Operations Health'));
        setReport(null);
        return;
      }
      setForbidden(false);
      setErrorMsg('');
      setReport(apiData(json));
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setErrorMsg('Could Not Load Live Operations Health');
      setReport(null);
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    const controller = new AbortController();
    loadHealth({ manual: false, signal: controller.signal });
    return () => {
      controller.abort();
    };
  }, [venueId, loadHealth]);

  // Non-managers cannot view manager-only System Health Ops, but still need the
  // Socket Mobile S740 Diagnostics Tester, Bench Checklist, and Setup Sheet.
  if (forbidden) {
    return (
      <section className="bg-[#0A1829] rounded-2xl border border-[#445E77] p-4">
        <ScannerHardwarePanel />
      </section>
    );
  }

  const alerts = asArray(report?.alerts);
  const missedHeartbeats = asArray(report?.missed_heartbeat_alerts);
  const auditChain = asObject(report?.audit_chain);
  const cronHeartbeats = asObject(report?.cron_heartbeats);
  const cronJobs = asArray(cronHeartbeats.jobs);
  const ctrFilings = asObject(report?.ctr_filings);
  const exportStorage = asObject(report?.export_storage);
  const accountingSync = asObject(report?.accounting_sync);
  const connectedProviders = asArray(accountingSync.connected_providers);
  const recentAcctFailures = asArray(accountingSync.recent_failures);

  return (
    <section
      className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden"
      data-system-health-ops=""
      aria-label="Live Operations And Compliance Health"
    >
      <div className="p-4 border-b border-[#445E77] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 bg-[#0C55C0]/15 border border-[#1054AE]/30 rounded-lg flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 className="font-semibold text-white">Live Operations &amp; Compliance Health</h2>
            <p className="text-xs text-[#BDD0E2]">
              Audit Hash Chain, Scheduled Job Heartbeats, CTR Deadlines, Export Storage, And Accounting Sync
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {report && <StatusPill status={report.overall_status} />}
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => loadHealth({ manual: true })}
            disabled={loading || refreshing}
            aria-label="Refresh Live Operations Health"
            className="min-h-[44px] px-3 inline-flex items-center gap-1.5 text-xs font-semibold"
          >
            <RefreshCw className={`w-4 h-4 ${loading || refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </SatinButton>
        </div>
      </div>

      {loading && !report ? (
        <div className="p-6 flex items-center justify-center gap-2 text-sm text-[#BDD0E2]">
          <Loader2 className="w-5 h-5 animate-spin text-[#F2F7FF]" aria-hidden="true" />
          Checking Live Operations Health...
        </div>
      ) : errorMsg ? (
        <div role="alert" className="p-4 bg-[#2A0A0A] border-t border-[#EF4444]/40 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-sm text-[#FCA5A5]">
            <AlertTriangle className="w-5 h-5 shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => loadHealth({ manual: true })}
            className="min-h-[44px] px-3 text-xs font-semibold"
          >
            Retry Health Check
          </SatinButton>
        </div>
      ) : (
        <div className="divide-y divide-[#445E77]">
          {/* Missed-Heartbeat & Active Compliance Alert Banners */}
          {(missedHeartbeats.length > 0 || alerts.length > 0) && (
            <div className="p-4 space-y-2 bg-[#0D192E]" data-ops-alerts="">
              {alerts.map((alert) => {
                const isCritical = alert.severity === 'critical';
                return (
                  <div
                    key={alert.id || alert.title}
                    role="alert"
                    className={`rounded-xl px-3.5 py-3 border flex items-start gap-2.5 text-xs ${
                      isCritical
                        ? 'bg-[#2A0A0A] border-[#EF4444]/60 text-[#FCA5A5]'
                        : 'bg-[#1054AE]/10 border-[#1054AE]/50 text-[#F2F7FF]'
                    }`}
                  >
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="font-bold text-white">{alert.title}</p>
                      <p className="mt-0.5 text-[#BDD0E2]">{alert.detail}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* 1. Audit Chain Health */}
          <div className="p-4 space-y-3" data-ops-section="audit-chain">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                <h3 className="text-sm font-bold text-white">Audit Hash-Chain Health</h3>
              </div>
              <StatusPill status={auditChain.status} />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <MetricTile
                label="Latest Chain Seq"
                value={auditChain.latest_chain_seq != null ? `#${Number(auditChain.latest_chain_seq).toLocaleString()}` : 'None'}
                mono
              />
              <MetricTile
                label="Last Verified"
                value={formatOpsTimestamp(auditChain.last_verified_at)}
              />
              <MetricTile
                label="Anchor Age"
                value={auditChain.anchor_age_hours != null ? `${auditChain.anchor_age_hours} Hr` : 'Pending'}
                mono
              />
              <MetricTile
                label="Integrity State"
                value={auditChain.broken ? 'Broken Chain' : auditChain.unverified ? 'Unverified' : 'Verified'}
                tone={auditChain.broken ? 'critical' : auditChain.unverified ? 'warning' : 'healthy'}
              />
            </div>
            {auditChain.latest_entry_hash && (
              <p className="text-xs text-[#9FB3C8] font-mono truncate">
                Head Fingerprint: {String(auditChain.latest_entry_hash).slice(0, 24)}
              </p>
            )}
          </div>

          {/* 2. Scheduled Job Heartbeats */}
          <div className="p-4 space-y-3" data-ops-section="cron-heartbeats">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                <h3 className="text-sm font-bold text-white">Scheduled Job Heartbeats</h3>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-[#9FB3C8]">
                  {Number(cronHeartbeats.failed_count || 0)} Failed Runs
                </span>
                <StatusPill status={cronHeartbeats.status} />
              </div>
            </div>
            <div className="space-y-2">
              {cronJobs.map((job) => (
                <div
                  key={job.job_name}
                  className="rounded-xl bg-[#040D18] border border-[#2A4560] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-white">{job.label}</p>
                    <p className="text-xs text-[#9FB3C8] font-mono truncate">{job.job_name}</p>
                    {job.last_error && (
                      <p className="text-xs text-[#FCA5A5] mt-0.5">{job.last_error}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-3 text-xs shrink-0">
                    <span className="text-[#BDD0E2] tabular-nums">
                      {job.age_minutes != null
                        ? `${Math.round(job.age_minutes)} Min Ago`
                        : job.age_hours != null
                          ? `${job.age_hours} Hr Ago`
                          : 'Never Ran'}
                    </span>
                    <StatusPill status={job.status} />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* 3. CTR Filing Deadline Health */}
          <div className="p-4 space-y-3" data-ops-section="ctr-deadlines">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                <h3 className="text-sm font-bold text-white">CTR Filing Deadline Health</h3>
              </div>
              <div className="flex items-center gap-2">
                <Link
                  href="/commander/reports/daily-summary"
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#F2F7FF] hover:underline min-h-[44px] px-2"
                >
                  Open Daily Summary
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </Link>
                <StatusPill status={ctrFilings.status} />
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <MetricTile label="Open CTRs" value={String(ctrFilings.open_count ?? 0)} mono />
              <MetricTile
                label="Day-12 Warning"
                value={String(ctrFilings.warning_count ?? 0)}
                tone={Number(ctrFilings.warning_count) > 0 ? 'warning' : 'healthy'}
                mono
              />
              <MetricTile
                label="Day-15 Overdue"
                value={String(ctrFilings.overdue_count ?? 0)}
                tone={Number(ctrFilings.overdue_count) > 0 ? 'critical' : 'healthy'}
                mono
              />
              <MetricTile label="Next Due Date" value={ctrFilings.next_due_date || 'None Open'} mono />
            </div>
          </div>

          {/* 4. Export Storage Usage */}
          <div className="p-4 space-y-3" data-ops-section="export-storage">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <HardDrive className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                <h3 className="text-sm font-bold text-white">Export Storage Usage</h3>
              </div>
              <StatusPill status={exportStorage.status} />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <MetricTile label="Active Jobs" value={String(exportStorage.active_jobs ?? 0)} mono />
              <MetricTile label="Stored Bytes" value={formatBytes(exportStorage.total_stored_bytes)} mono />
              <MetricTile
                label="Failed Jobs"
                value={String(exportStorage.failed_jobs ?? 0)}
                tone={Number(exportStorage.failed_jobs) > 0 ? 'warning' : 'healthy'}
                mono
              />
              <MetricTile
                label="Unpurged Expired"
                value={String(exportStorage.unpurged_expired_count ?? 0)}
                tone={Number(exportStorage.unpurged_expired_count) > 0 ? 'warning' : 'healthy'}
                mono
              />
            </div>
            {exportStorage.oldest_unpurged_expired_job && (
              <p className="text-xs text-[#F2F7FF]">
                Oldest Unpurged Expired Job: {exportStorage.oldest_unpurged_expired_job.export_type} (Expired {exportStorage.oldest_unpurged_expired_job.expired_hours} Hr Ago)
              </p>
            )}
          </div>

          {/* 5. Accounting Sync Status */}
          <div className="p-4 space-y-3" data-ops-section="accounting-sync">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                <h3 className="text-sm font-bold text-white">Accounting Sync Status</h3>
              </div>
              <StatusPill status={accountingSync.status} />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <MetricTile
                label="Connected Books"
                value={connectedProviders.length > 0
                  ? connectedProviders.map((p) => formatProviderName(p.provider)).join(', ')
                  : 'None Connected'}
              />
              <MetricTile label="Posted Days" value={String(accountingSync.posted_count ?? 0)} mono />
              <MetricTile
                label="Recent Failures"
                value={String(accountingSync.unresolved_failed_count ?? 0)}
                tone={Number(accountingSync.unresolved_failed_count) > 0 ? 'critical' : 'healthy'}
                mono
              />
              <MetricTile label="Last Posted" value={formatOpsTimestamp(accountingSync.last_posted_at)} />
            </div>
            {recentAcctFailures.length > 0 && (
              <div className="space-y-1.5">
                {recentAcctFailures.slice(0, 3).map((fail, idx) => (
                  <div
                    key={fail.id || idx}
                    className="rounded-lg bg-[#2A0A0A] border border-[#EF4444]/40 px-3 py-2 text-xs text-[#FCA5A5] flex items-center justify-between gap-2"
                  >
                    <span>
                      {formatProviderName(fail.provider)} · {fail.business_date || 'Unknown Date'}
                    </span>
                    <span className="truncate">{fail.error || 'Post Failed'}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="px-4 py-2.5 bg-[#040D18] flex flex-wrap items-center justify-between gap-2 text-xs text-[#9FB3C8]">
            <span>Evaluated At {formatOpsTimestamp(report?.evaluated_at)}</span>
            {report?.business_today && <span>Business Day {report.business_today}</span>}
          </div>
        </div>
      )}

      <ScannerHardwarePanel />
    </section>
  );
}

function MetricTile({ label, value, mono = false, tone = 'neutral' }) {
  const valueClass = tone === 'critical'
    ? 'text-[#FCA5A5]'
    : tone === 'warning'
      ? 'text-[#F2F7FF]'
      : tone === 'healthy'
        ? 'text-[#F2F7FF]'
        : 'text-white';
  return (
    <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3 min-w-0">
      <p className="text-xs text-[#9FB3C8] truncate">{label}</p>
      <p className={`text-sm font-bold mt-1 truncate ${valueClass} ${mono ? 'font-mono tabular-nums' : ''}`}>
        {value}
      </p>
    </div>
  );
}
