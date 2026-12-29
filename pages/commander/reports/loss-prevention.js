/**
 * Visual FinCEN Title 31 & Cashier Loss-Prevention Dashboard (Phase 2 - Item #2)
 * /commander/reports/loss-prevention
 *
 * 7/14/30-day rolling window radar for:
 *  - 24h Rolling $10,000 FinCEN CTR Triggers
 *  - $8,000 Near-Threshold Structuring Watch Alerts
 *  - Split Cash-Out Flags (>= 2 cash-outs in 24h totaling >= $5,000)
 *  - High-Void Cashier Velocity & Manual Comp / Card-Time Outliers
 *  - Cashier Drawer Variance Summary & Live Penny-Exact Ledger Invariant Badge
 *  - 1-Click ADP / Gusto Formula-Safe Payroll CSV Download (`?format=payroll_csv`)
 */
import { useState, useEffect, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import {
  ShieldAlert,
  ShieldCheck,
  AlertTriangle,
  Download,
  RefreshCw,
  DollarSign,
  Users,
  Clock,
  Loader2,
  Building2,
  Video,
  Lock,
  ExternalLink,
  ArrowRight,
  FileText,
} from 'lucide-react';
import SEOHead from '../../../src/components/seo/SEOHead';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace from '../../../src/components/commander/shared/CobaltWorkspace';
import PageBar from '../../../src/components/commander/shared/PageBar';
import LoadError from '../../../src/components/commander/shared/LoadError';
import { SatinPanel, SatinButton, SatinChip } from '../../../src/components/commander/shared/Satin';
import { busEmit } from '../../../src/engine/EventBus';
import useVisibilityPolling from '../../../src/hooks/useVisibilityPolling';
import { getStaffData, getToken, getStaffSession } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../src/lib/commander/apiShape';
import { resolveLossPreventionNvrBookmarkUrl } from '../../../src/lib/commander/surveillanceBookmark';

export { resolveLossPreventionNvrBookmarkUrl };

const DAY_WINDOWS = [
  { days: 7, label: '7 Days' },
  { days: 14, label: '14 Days' },
  { days: 30, label: '30 Days' },
];

const PhysicalSafeLockersPanel = dynamic(
  () => import('../../../src/components/commander/cashier/PhysicalSafeLockersPanel'),
  { ssr: false }
);
const AbandonedChipBagsPanel = dynamic(
  () => import('../../../src/components/commander/cashier/AbandonedChipBagsPanel'),
  { ssr: false }
);
const CounterfeitSerialRadarBanner = dynamic(
  () => import('../../../src/components/commander/cashier/CounterfeitSerialRadarBanner'),
  { ssr: false }
);
const FinancialHoldsConsolePanel = dynamic(
  () => import('../../../src/components/commander/cashier/FinancialHoldsConsolePanel'),
  { ssr: false }
);

function fmtUsd(val) {
  const n = asNumber(val, 0);
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function LossPreventionReportPage() {
  useEffect(() => { busEmit.sessionStart('commander-reports-loss-prevention'); }, []);
  const router = useRouter();

  const [days, setDays] = useState(7);
  const [report, setReport] = useState(null);
  const [collusionGraph, setCollusionGraph] = useState(null);
  const [duressAlerts, setDuressAlerts] = useState([]);
  const [financialHolds, setFinancialHolds] = useState([]);
  const [acknowledgingAlertId, setAcknowledgingAlertId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [downloadingPayroll, setDownloadingPayroll] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [downloadError, setDownloadError] = useState('');
  const [venueId, setVenueId] = useState(null);
  const [staffRole, setStaffRole] = useState('');
  const [downloadingFormat, setDownloadingFormat] = useState('');
  const [showCounterfeitConsole, setShowCounterfeitConsole] = useState(true);

  useEffect(() => {
    try {
      const staff = getStaffData();
      if (staff?.venue_id) setVenueId(staff.venue_id);
      if (staff?.role) setStaffRole(String(staff.role).trim().toLowerCase());
    } catch { /* ignore */ }
  }, []);

  const fetchRadar = useCallback(async (windowDays = days, signal = undefined, silent = false) => {
    if (!silent) setLoading(true);
    setDownloadError('');
    try {
      if (!getToken() && !getStaffSession()) {
        router.replace('/commander/login');
        return;
      }
      const qs = new URLSearchParams({
        days: String(windowDays),
        format: 'json',
        ...(venueId ? { venue_id: String(venueId) } : {}),
      });
      const fetchOpts = signal ? { signal } : {};
      const venueParam = venueId ? { venue_id: String(venueId) } : {};
      const collusionQs = new URLSearchParams({ days: String(windowDays), ...venueParam });
      const venueOnlyQs = new URLSearchParams(venueParam);
      const holdsQs = new URLSearchParams({ status: 'active', ...venueParam });

      const [res, collusionRes, duressRes, holdsRes] = await Promise.all([
        commanderFetch(`/api/commander/reports/loss-prevention?${qs.toString()}`, fetchOpts),
        commanderFetch(`/api/commander/reports/collusion-graph?${collusionQs.toString()}`, fetchOpts).catch(() => null),
        commanderFetch(`/api/commander/cashier/duress-alerts?${venueOnlyQs.toString()}`, fetchOpts).catch(() => null),
        commanderFetch(`/api/commander/cashier/financial-holds?${holdsQs.toString()}`, fetchOpts).catch(() => null),
      ]);
      const [json, collusionJson, duressJson, holdsJson] = await Promise.all([
        readJson(res),
        collusionRes ? readJson(collusionRes) : Promise.resolve(null),
        duressRes ? readJson(duressRes) : Promise.resolve(null),
        holdsRes ? readJson(holdsRes) : Promise.resolve(null),
      ]);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setReport(null);
        setLoadError(apiError(res, json, 'FinCEN Title 31 & Loss Prevention'));
        return;
      }
      setReport(asObject(apiData(json)));
      if (collusionRes && !apiFailed(collusionRes, collusionJson)) {
        setCollusionGraph(asObject(apiData(collusionJson)));
      }
      if (duressRes && !apiFailed(duressRes, duressJson)) {
        setDuressAlerts(asArray(apiData(duressJson).alerts));
      }
      if (holdsRes && !apiFailed(holdsRes, holdsJson)) {
        setFinancialHolds(asArray(apiData(holdsJson).holds));
      }
      setLoadError('');
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) return;
      setReport(null);
      setLoadError('Could Not Load FinCEN Title 31 & Cashier Loss-Prevention Report');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [days, router, venueId]);

  useEffect(() => {
    const ctrl = new AbortController();
    fetchRadar(days, ctrl.signal);
    return () => ctrl.abort();
  }, [days, fetchRadar]);

  useVisibilityPolling(() => { fetchRadar(days, undefined, true); }, 60000, { enabled: Boolean(venueId) });

  const handleDownloadPayrollCsv = async () => {
    if (downloadingPayroll) return;
    setDownloadingPayroll(true);
    setDownloadError('');
    try {
      const qs = new URLSearchParams({
        days: String(days),
        format: 'payroll_csv',
        ...(venueId ? { venue_id: String(venueId) } : {}),
      });
      const res = await commanderFetch(`/api/commander/reports/loss-prevention?${qs.toString()}`);
      if (!res.ok) {
        setDownloadError('Could Not Export ADP / Gusto Payroll CSV');
        return;
      }
      const csv = await res.text();
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `commander-payroll-${report?.venue_id || venueId || 'venue'}-${days}d.csv`;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => {
        try { URL.revokeObjectURL(url); } catch { /* ignore */ }
      }, 1000);
    } catch {
      setDownloadError('Network Error Exporting Payroll CSV');
    } finally {
      setDownloadingPayroll(false);
    }
  };

  const handleDownloadRegulatoryExport = async (format, ext, mimeType) => {
    if (downloadingFormat) return;
    setDownloadingFormat(format);
    setDownloadError('');
    try {
      const activeVid = report?.venue_id || venueId;
      const qs = new URLSearchParams({
        format,
        days: String(days),
        ...(activeVid ? { venue_id: String(activeVid) } : {}),
      });
      const res = await commanderFetch(`/api/commander/compliance/efiling-export?${qs.toString()}`);
      if (!res.ok) {
        const errJson = await readJson(res);
        setDownloadError(apiError(res, errJson, 'Regulatory E-Filing Export'));
        return;
      }
      const text = await res.text();
      const blob = new Blob([text], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `commander-${format}-${activeVid || 'venue'}.${ext}`;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => {
        try { URL.revokeObjectURL(url); } catch { /* ignore */ }
      }, 1000);
    } catch {
      setDownloadError('Network Error Downloading Regulatory E-Filing File');
    } finally {
      setDownloadingFormat('');
    }
  };

  const fincen = asObject(report?.fincen_title31);
  const lp = asObject(report?.loss_prevention);
  const drawers = asObject(report?.drawer_variance_summary || lp.drawer_variance_summary);
  const nvrCameraMap = report?.nvr_camera_map && typeof report.nvr_camera_map === 'object'
    ? report.nvr_camera_map
    : null;
  const invariants = report?.ledger_invariants || null;
  const ledgerHealthy = invariants ? invariants.healthy === true : true;

  const ctrList = asArray(fincen.ctr_required);
  const structuringList = asArray(fincen.structuring_watch);
  const splitCashOuts = asArray(lp.split_cash_out_flags || fincen.split_cash_out_flags);
  const voidFlags = asArray(lp.staff_void_flags);
  const compFlags = asArray(lp.staff_comp_flags);
  const timeFlags = asArray(lp.high_manual_time_adjustments);
  const flaggedDrawers = asArray(drawers.flagged_drawers);
  const flaggedPairs = asArray(collusionGraph?.flagged_pairs);
  const openDuressAlerts = duressAlerts.filter((a) => !a.acknowledged_at);

  const handleAcknowledgeDuressAlert = async (alertId) => {
    if (!alertId || acknowledgingAlertId) return;
    setAcknowledgingAlertId(alertId);
    setDownloadError('');
    try {
      const res = await commanderFetch('/api/commander/cashier/duress-alerts', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: alertId,
          ...(venueId ? { venue_id: venueId } : {}),
          resolution_notes: 'Reviewed And Acknowledged On Loss-Prevention Radar',
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setDownloadError(apiError(json, 'Could Not Acknowledge Silent Duress Alert'));
        return;
      }
      await fetchRadar(days);
    } catch {
      setDownloadError('Network Error Acknowledging Silent Duress Alert');
    } finally {
      setAcknowledgingAlertId(null);
    }
  };

  return (
    <CommanderLayout title="Loss Prevention & Title 31 | Commander" backHref="/commander/reports">
      <CobaltWorkspace section="reports">
        <SEOHead
          title="Commander - FinCEN Title 31 & Loss Prevention"
          description="Visual FinCEN Title 31 CTR Structuring & Cashier Loss-Prevention Dashboard."
          noindex={true}
        />
        <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
          <PageBar
            title="FinCEN Title 31 &amp; Cashier Loss-Prevention Radar"
            summary="Rolling 24-Hour $10,000 CTR Triggers, $8,000 Near-Threshold Structuring Watch, Split Cash-Outs, Cashier Void Velocity, Drawer Variance, And ADP / Gusto Payroll Export."
            status={report?.period_start ? `${report.period_start} To ${report.period_end}` : `${days} Days`}
            className="bg-[#0D192E] border-b border-[#1E3A5F] px-4 py-2"
          >
            <div className="flex flex-wrap items-center gap-2 ml-auto">
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => router.push('/commander/enterprise')}
                className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
              >
                <Building2 className="w-4 h-4" />
                Enterprise HQ
              </SatinButton>
              <SatinButton
                variant="primary"
                size="sm"
                disabled={downloadingPayroll}
                onClick={handleDownloadPayrollCsv}
                data-testid="loss-prevention-payroll-csv-btn"
                className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
              >
                <Download className="w-4 h-4" />
                {downloadingPayroll ? 'Exporting CSV...' : 'ADP / Gusto Payroll CSV'}
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => fetchRadar(days)}
                disabled={loading}
                aria-label="Refresh Loss-Prevention Radar"
                className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
              >
                <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} />
              </SatinButton>
            </div>
          </PageBar>

          <div className="max-w-7xl mx-auto px-4 py-5 space-y-5">
            {/* Window Selector + Ledger Invariant Badge */}
            <SatinPanel depth="raised" className="p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Lookback Window">
                {DAY_WINDOWS.map((w) => (
                  <SatinChip
                    key={w.days}
                    selected={days === w.days}
                    onClick={() => setDays(w.days)}
                    className="min-h-[44px] px-4 text-xs font-semibold"
                  >
                    {w.label}
                  </SatinChip>
                ))}
              </div>

              <div
                data-testid="loss-prevention-ledger-badge"
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold border ${
                  ledgerHealthy
                    ? 'bg-[#102238] border-[#0C55C0] text-[#F2F7FF]'
                    : 'bg-[#0D192E] border-[#EF4444] text-[#EF4444]'
                }`}
              >
                {ledgerHealthy ? <ShieldCheck className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
                {ledgerHealthy
                  ? 'Ledger Invariants Verified: Penny-Exact'
                  : 'Ledger Invariant Alert - Immediate Audit Required'}
              </div>
            </SatinPanel>

            {downloadError && (
              <SatinPanel depth="inset" className="p-3 border border-[#EF4444] text-xs text-[#F2F7FF] flex items-center justify-between">
                <span>{downloadError}</span>
                <SatinButton variant="ghost" size="sm" onClick={() => setDownloadError('')} className="px-2 py-1 text-xs">
                  Dismiss
                </SatinButton>
              </SatinPanel>
            )}

            {loading ? (
              <SatinPanel depth="raised" className="py-16 flex items-center justify-center gap-2">
                <Loader2 className="w-6 h-6 animate-spin text-[#F2F7FF]" />
                <span className="text-sm text-[#BDD0E2]">Scanning Rolling 24-Hour Cash Aggregation &amp; Cage Velocity...</span>
              </SatinPanel>
            ) : loadError ? (
              <LoadError message={loadError} onRetry={() => fetchRadar(days)} />
            ) : (
              <>
                {/* Top Summary Radar Metrics */}
                <section aria-label="Compliance Summary" className="grid grid-cols-2 md:grid-cols-5 gap-3">
                  <RadarMetric
                    label="Mandatory $10K CTRs"
                    value={String(ctrList.length)}
                    sub="24h Rolling >= $10,000"
                    danger={ctrList.length > 0}
                  />
                  <RadarMetric
                    label="$8K Structuring Watch"
                    value={String(structuringList.length)}
                    sub="$8,000-$9,999 Or >= 3 Splits"
                    danger={structuringList.length > 0}
                  />
                  <RadarMetric
                    label="Split Cash-Out Flags"
                    value={String(splitCashOuts.length)}
                    sub=">= 2 Cash-Outs >= $5,000 / 24h"
                    danger={splitCashOuts.length > 0}
                  />
                  <RadarMetric
                    label="High-Void Cashiers"
                    value={String(voidFlags.length)}
                    sub=">= 3 Voids Or >= $1,000"
                    danger={voidFlags.length > 0}
                  />
                  <RadarMetric
                    label="Net Drawer Variance"
                    value={fmtUsd(drawers.net_variance_usd)}
                    sub={`${asNumber(drawers.flagged_drawers_count, 0)} Flagged Drawer(s)`}
                    danger={asNumber(drawers.flagged_drawers_count, 0) > 0}
                  />
                </section>

                {/* 1. Mandatory $10,000 FinCEN CTR Triggers */}
                <SatinPanel depth="raised" className="p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
                        <ShieldAlert className="w-5 h-5 text-[#EF4444]" />
                        24-Hour Rolling $10,000 FinCEN CTR Triggers ({ctrList.length})
                      </h2>
                      <p className="text-xs text-[#BDD0E2]">
                        Patrons Crossing $10,000.00 In Physical Currency In Or Out Within Any Rolling 24-Hour Window Require FinCEN Form 112.
                      </p>
                    </div>
                  </div>
                  {ctrList.length === 0 ? (
                    <SatinPanel depth="inset" className="p-4 text-xs text-[#BDD0E2]">
                      Zero Patrons Crossed The $10,000 Rolling 24-Hour Currency Threshold In This Window.
                    </SatinPanel>
                  ) : (
                    <div className="space-y-2">
                      {ctrList.map((row) => (
                        <SatinPanel key={row.patron_key} depth="row" className="p-3 flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <div className="font-bold text-[#F2F7FF]">{row.player_name}</div>
                            <div className="text-xs text-[#BDD0E2]">
                              Direction: <strong className="uppercase text-[#F2F7FF]">{row.trigger_direction}</strong>
                              {' · '}{row.tx_count_24h} Cash Transaction(s)
                            </div>
                          </div>
                          <div className="text-right text-xs">
                            <div className="font-bold text-[#EF4444]">
                              In {fmtUsd(row.rolling_24h_cash_in)} · Out {fmtUsd(row.rolling_24h_cash_out)}
                            </div>
                            {row.window_end_at && (
                              <div className="text-[#BDD0E2]">Peak: {new Date(row.window_end_at).toLocaleString('en-US')}</div>
                            )}
                          </div>
                        </SatinPanel>
                      ))}
                    </div>
                  )}
                </SatinPanel>

                {/* 2. $8,000 Near-Threshold Structuring Alerts & Split Cash-Out Flags */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <SatinPanel depth="raised" className="p-4 space-y-3">
                    <div>
                      <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 text-[#0C55C0]" />
                        $8,000 Near-Threshold Structuring Watch ({structuringList.length})
                      </h2>
                      <p className="text-xs text-[#BDD0E2]">
                        Rolling 24-Hour Currency Between $8,000-$9,999.99 Or 3+ Split Transactions Totaling $6,000+.
                      </p>
                    </div>
                    {structuringList.length === 0 ? (
                      <SatinPanel depth="inset" className="p-4 text-xs text-[#BDD0E2]">
                        No Near-Threshold Structuring Patterns Detected.
                      </SatinPanel>
                    ) : (
                      <div className="space-y-2">
                        {structuringList.map((row) => (
                          <SatinPanel key={row.patron_key} depth="row" className="p-3 flex items-center justify-between gap-2 text-xs">
                            <div>
                              <div className="font-bold text-[#F2F7FF]">{row.player_name}</div>
                              <div className="text-[#BDD0E2]">{row.tx_count_24h} Cash Transaction(s) In 24h</div>
                            </div>
                            <div className="text-right font-bold text-[#F2F7FF]">
                              In {fmtUsd(row.rolling_24h_cash_in)} / Out {fmtUsd(row.rolling_24h_cash_out)}
                            </div>
                          </SatinPanel>
                        ))}
                      </div>
                    )}
                  </SatinPanel>

                  <SatinPanel depth="raised" className="p-4 space-y-3">
                    <div>
                      <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
                        <DollarSign className="w-4 h-4 text-[#0C55C0]" />
                        Split Cash-Out Velocity Flags ({splitCashOuts.length})
                      </h2>
                      <p className="text-xs text-[#BDD0E2]">
                        Patrons With 2 Or More Separate Cash-Outs Within 24 Hours Totaling $5,000 Or More.
                      </p>
                    </div>
                    {splitCashOuts.length === 0 ? (
                      <SatinPanel depth="inset" className="p-4 text-xs text-[#BDD0E2]">
                        No Split Cash-Out Clusters Detected.
                      </SatinPanel>
                    ) : (
                      <div className="space-y-2">
                        {splitCashOuts.map((row) => (
                          <SatinPanel key={row.patron_key} depth="row" className="p-3 flex items-center justify-between gap-2 text-xs">
                            <div>
                              <div className="font-bold text-[#F2F7FF]">{row.player_name}</div>
                              <div className="text-[#BDD0E2]">{row.cash_out_count_24h} Cash-Outs Within 24h</div>
                            </div>
                            <div className="font-bold text-[#EF4444]">{fmtUsd(row.rolling_24h_cash_out)}</div>
                          </SatinPanel>
                        ))}
                      </div>
                    )}
                  </SatinPanel>
                </div>

                {/* 3. High-Void Cashier Velocity, Comp Outliers & Manual Time Adjustments */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <SatinPanel depth="raised" className="p-4 space-y-3">
                    <div>
                      <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
                        <Users className="w-4 h-4 text-[#0C55C0]" />
                        Cashier Void &amp; Comp Velocity Anomalies ({voidFlags.length + compFlags.length})
                      </h2>
                      <p className="text-xs text-[#BDD0E2]">
                        Staff Exceeding Void Thresholds (3+ Voids Or $1,000+) Or High Manual Comp Awards ($250+).
                      </p>
                    </div>
                    {voidFlags.length === 0 && compFlags.length === 0 ? (
                      <SatinPanel depth="inset" className="p-4 text-xs text-[#BDD0E2]">
                        Zero Cashier Void Or Comp Velocity Anomalies In This Period.
                      </SatinPanel>
                    ) : (
                      <div className="space-y-2">
                        {voidFlags.map((v) => {
                          const clipUrl = resolveLossPreventionNvrBookmarkUrl(nvrCameraMap, v);
                          return (
                            <SatinPanel key={`void-${v.actor}`} depth="row" className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div>
                                <div className="font-bold text-[#F2F7FF]">{v.actor}</div>
                                <div className="text-[#BDD0E2]">High Void Velocity ({v.void_count} Voids)</div>
                              </div>
                              <div className="flex items-center gap-2">
                                <div className="font-bold text-[#EF4444]">{fmtUsd(v.void_amount_usd)} Voided</div>
                                {clipUrl && (
                                  <a
                                    href={clipUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    data-testid="loss-prevention-nvr-camera-link"
                                    className="min-h-[44px] px-3 py-2 rounded-lg bg-[#102238] border border-[#0C55C0] text-[#F2F7FF] font-semibold inline-flex items-center gap-1.5"
                                  >
                                    <Video className="w-3.5 h-3.5" aria-hidden="true" />
                                    Open Camera (T-30s)
                                  </a>
                                )}
                              </div>
                            </SatinPanel>
                          );
                        })}
                        {compFlags.map((c) => {
                          const clipUrl = resolveLossPreventionNvrBookmarkUrl(nvrCameraMap, c);
                          return (
                            <SatinPanel key={`comp-${c.actor}`} depth="row" className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div>
                                <div className="font-bold text-[#F2F7FF]">{c.actor}</div>
                                <div className="text-[#BDD0E2]">Manual Comp Issuance ({c.award_count} Awards)</div>
                              </div>
                              <div className="flex items-center gap-2">
                                <div className="font-bold text-[#F2F7FF]">{fmtUsd(c.award_amount_usd)} Comps</div>
                                {clipUrl && (
                                  <a
                                    href={clipUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    data-testid="loss-prevention-nvr-camera-link"
                                    className="min-h-[44px] px-3 py-2 rounded-lg bg-[#102238] border border-[#0C55C0] text-[#F2F7FF] font-semibold inline-flex items-center gap-1.5"
                                  >
                                    <Video className="w-3.5 h-3.5" aria-hidden="true" />
                                    Open Camera (T-30s)
                                  </a>
                                )}
                              </div>
                            </SatinPanel>
                          );
                        })}
                      </div>
                    )}
                  </SatinPanel>

                  {/* 4. Drawer Variance Summary & High Manual Time Adjustments */}
                  <SatinPanel depth="raised" className="p-4 space-y-3">
                    <div>
                      <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
                        <Clock className="w-4 h-4 text-[#0C55C0]" />
                        Drawer Variance Summary &amp; High Card-Time Grants
                      </h2>
                      <p className="text-xs text-[#BDD0E2]">
                        Closed Drawers: {asNumber(drawers.closed_drawers, 0)} · Open Drawers: {asNumber(drawers.open_drawers, 0)} · Absolute Variance: {fmtUsd(drawers.abs_variance_usd)}
                      </p>
                    </div>
                    {flaggedDrawers.length === 0 && timeFlags.length === 0 ? (
                      <SatinPanel depth="inset" className="p-4 text-xs text-[#BDD0E2]">
                        Zero Drawer Variances (&gt;= $5) And Zero High Manual Card-Time Adjustments (&gt;= 180m).
                      </SatinPanel>
                    ) : (
                      <div className="space-y-2">
                        {flaggedDrawers.map((d) => (
                          <SatinPanel key={`drw-${d.id}`} depth="row" className="p-3 flex items-center justify-between gap-2 text-xs">
                            <div>
                              <div className="font-bold text-[#F2F7FF]">{d.staff_name} ({d.business_date})</div>
                              <div className="text-[#BDD0E2]">{d.variance_note || `Expected ${fmtUsd(d.expected_cash)} · Counted ${fmtUsd(d.counted_cash)}`}</div>
                            </div>
                            <div className="font-bold text-[#EF4444]">Variance {fmtUsd(d.variance)}</div>
                          </SatinPanel>
                        ))}
                        {timeFlags.slice(0, 8).map((t) => {
                          const clipUrl = resolveLossPreventionNvrBookmarkUrl(nvrCameraMap, t);
                          return (
                            <SatinPanel key={`tm-${t.id}`} depth="row" className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div>
                                <div className="font-bold text-[#F2F7FF]">{t.actor_name}</div>
                                <div className="text-[#BDD0E2]">{t.reason || 'Manual Card-Time Adjustment'}</div>
                              </div>
                              <div className="flex items-center gap-2">
                                <div className="font-bold text-[#F2F7FF]">
                                  {t.delta_minutes > 0 ? `+${t.delta_minutes}m` : `${t.delta_minutes}m`}
                                </div>
                                {clipUrl && (
                                  <a
                                    href={clipUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    data-testid="loss-prevention-nvr-camera-link"
                                    className="min-h-[44px] px-3 py-2 rounded-lg bg-[#102238] border border-[#0C55C0] text-[#F2F7FF] font-semibold inline-flex items-center gap-1.5"
                                  >
                                    <Video className="w-3.5 h-3.5" aria-hidden="true" />
                                    Open Camera (T-30s)
                                  </a>
                                )}
                              </div>
                            </SatinPanel>
                          );
                        })}
                      </div>
                    )}
                  </SatinPanel>
                </div>

                {/* 5. Silent Duress Alerts & Active Cashier Financial Holds Overview */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4" data-testid="loss-prevention-duress-holds-grid">
                  <SatinPanel depth="raised" className="p-4 space-y-3">
                    <div>
                      <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
                        <ShieldAlert className="w-4 h-4 text-[#EF4444]" />
                        Silent Cage &amp; Front-Desk Duress Alerts ({openDuressAlerts.length} Open)
                      </h2>
                      <p className="text-xs text-[#BDD0E2]">
                        Panic PIN Authentications Triggering Covert Surveillance Bookmarks And Owner Notifications.
                      </p>
                    </div>
                    {duressAlerts.length === 0 ? (
                      <SatinPanel depth="inset" className="p-4 text-xs text-[#BDD0E2]">
                        Zero Silent Duress Alerts Triggered For This Venue.
                      </SatinPanel>
                    ) : (
                      <div className="space-y-2">
                        {duressAlerts.slice(0, 6).map((alert) => {
                          const isOpen = !alert.acknowledged_at;
                          const clipUrl = typeof alert.nvr_clip_url === 'string' && alert.nvr_clip_url.startsWith('https://')
                            ? alert.nvr_clip_url
                            : '';
                          return (
                            <SatinPanel key={alert.id} depth="row" className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div className="space-y-0.5">
                                <div className="font-bold text-[#F2F7FF]">
                                  {alert.staff_name || 'Staff Member'} · {String(alert.surface || alert.trigger_surface || 'Station').toUpperCase()}
                                  {alert.station_id ? ` (${alert.station_id})` : ''}
                                </div>
                                <div className="text-[#BDD0E2]">
                                  {alert.created_at ? new Date(alert.created_at).toLocaleString('en-US') : 'Recorded'}
                                  {isOpen ? ' · Unacknowledged Critical Alert' : ' · Acknowledged'}
                                </div>
                              </div>
                              <div className="flex items-center gap-2">
                                {clipUrl && (
                                  <a
                                    href={clipUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#102238] border border-[#0C55C0] text-[#F2F7FF] font-semibold"
                                  >
                                    <Video className="w-3.5 h-3.5" />
                                    NVR T - 30s
                                  </a>
                                )}
                                {isOpen && (
                                  <SatinButton
                                    variant="primary"
                                    size="sm"
                                    disabled={acknowledgingAlertId === alert.id}
                                    onClick={() => handleAcknowledgeDuressAlert(alert.id)}
                                    className="min-h-[44px] px-3 text-xs font-bold"
                                  >
                                    {acknowledgingAlertId === alert.id ? 'Saving...' : 'Acknowledge'}
                                  </SatinButton>
                                )}
                              </div>
                            </SatinPanel>
                          );
                        })}
                      </div>
                    )}
                  </SatinPanel>

                  <SatinPanel depth="raised" className="p-4 space-y-3">
                    <div>
                      <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
                        <Lock className="w-4 h-4 text-[#0C55C0]" />
                        Active Cashier Financial Holds ({financialHolds.length})
                      </h2>
                      <p className="text-xs text-[#BDD0E2]">
                        Delinquent Markers, NSF / Returned ACH, And Chargeback Holds Blocking Waitlist, Tournament, And Comp Access.
                      </p>
                    </div>
                    {financialHolds.length === 0 ? (
                      <SatinPanel depth="inset" className="p-4 text-xs text-[#BDD0E2]">
                        Zero Active Cashier Financial Holds Blocking Patron Access.
                      </SatinPanel>
                    ) : (
                      <div className="space-y-2">
                        {financialHolds.slice(0, 8).map((hold) => (
                          <SatinPanel key={hold.id} depth="row" className="p-3 flex items-center justify-between gap-2 text-xs">
                            <div>
                              <div className="font-bold text-[#F2F7FF]">
                                {String(hold.hold_type || 'financial_hold').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())}
                              </div>
                              <div className="text-[#BDD0E2]">{hold.reason || 'Active Cage Hold'}</div>
                            </div>
                            <div className="font-bold text-[#EF4444]">
                              {fmtUsd(asNumber(hold.amount_cents, 0) / 100)}
                            </div>
                          </SatinPanel>
                        ))}
                      </div>
                    )}
                  </SatinPanel>
                </div>

                {/* 6. Co-Seating Collusion / Bum-Hunt Graph & ONVIF / NVR T - 30s Surveillance Links */}
                <SatinPanel depth="raised" className="p-4 space-y-3" data-testid="loss-prevention-collusion-graph">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
                        <Video className="w-4 h-4 text-[#0C55C0]" />
                        Co-Seating Collusion &amp; Bum-Hunt Pair Graph ({flaggedPairs.length})
                      </h2>
                      <p className="text-xs text-[#BDD0E2]">
                        Flags Patron Pairs With 4+ Shared Sessions And &gt;= 65% Jaccard Overlap Or Synchronized Departures Within 5 Minutes, Linked To ONVIF / NVR T - 30s Video Clips.
                      </p>
                    </div>
                    <span className="text-xs font-semibold px-3 py-1 rounded-full bg-[#102238] border border-[#1E3A5F] text-[#BDD0E2]">
                      {collusionGraph?.nvr_configured ? 'NVR Camera Map Active' : 'NVR Camera Map Optional In Settings'}
                    </span>
                  </div>

                  {flaggedPairs.length === 0 ? (
                    <SatinPanel depth="inset" className="p-4 text-xs text-[#BDD0E2]">
                      Zero Statistically Abnormal Co-Seating Or Bum-Hunt Pair Overlaps Detected Over The Past {days} Days.
                    </SatinPanel>
                  ) : (
                    <div className="space-y-2">
                      {flaggedPairs.map((pair) => {
                        const clipUrl = typeof pair.nvr_clip_url === 'string' && pair.nvr_clip_url.startsWith('https://')
                          ? pair.nvr_clip_url
                          : '';
                        const playerAName = pair.player_a?.name || pair.player_a_name || 'Patron A';
                        const playerBName = pair.player_b?.name || pair.player_b_name || 'Patron B';
                        const pairKey = pair.pair_key || `${playerAName}::${playerBName}`;
                        return (
                          <SatinPanel
                            key={pairKey}
                            depth="row"
                            className="p-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                          >
                            <div className="space-y-0.5">
                              <div className="font-bold text-[#F2F7FF]">
                                {playerAName} &amp; {playerBName}
                                {pair.latest_table_number ? ` · Table ${pair.latest_table_number}` : ''}
                              </div>
                              <div className="text-[#BDD0E2]">
                                Shared Sessions: <strong className="text-[#F2F7FF]">{pair.shared_sessions}</strong>
                                {' · '}Jaccard Overlap: <strong className="text-[#F2F7FF]">{Math.round(asNumber(pair.jaccard_overlap, 0) * 100)}%</strong>
                                {' · '}Sync Departures (&lt;= 5m): <strong className="text-[#F2F7FF]">{asNumber(pair.synchronized_departures, 0)}</strong>
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <span
                                className={`px-2.5 py-1 rounded-full font-bold uppercase ${
                                  pair.risk_level === 'critical' || pair.risk_level === 'high'
                                    ? 'bg-[#EF4444]/20 text-[#FCA5A5]'
                                    : 'bg-[#102238] text-[#F2F7FF]'
                                }`}
                              >
                                {pair.risk_level === 'critical' ? 'Critical Risk' : 'High Risk'}
                              </span>
                              {clipUrl && (
                                <a
                                  href={clipUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  data-testid="collusion-nvr-clip-link"
                                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#102238] border border-[#0C55C0] text-[#F2F7FF] font-semibold"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                  Open NVR Clip (T - 30s)
                                </a>
                              )}
                            </div>
                          </SatinPanel>
                        );
                      })}
                    </div>
                  )}
                </SatinPanel>

                {/* 7. Direct Regulatory E-Filing Exports (FinCEN CTR XML 2.0, IRS FIRE Pub. 1220, Form 5754) */}
                <SatinPanel depth="raised" className="p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
                        <FileText className="w-4 h-4 text-[#0C55C0]" />
                        Direct FinCEN BSA &amp; IRS FIRE Regulatory E-Filing Exports
                      </h2>
                      <p className="text-xs text-[#BDD0E2]">
                        Download Upload-Ready FinCEN CTR Batch XML (Schema 2.0), 750-Character Fixed-Width IRS FIRE Pub. 1220 W-2G Files, And Multi-Winner Form 5754 Split Schedules.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <SatinButton
                      variant="primary"
                      size="sm"
                      disabled={Boolean(downloadingFormat)}
                      onClick={() => handleDownloadRegulatoryExport('fincen_ctr_xml', 'xml', 'application/xml;charset=utf-8;')}
                      data-testid="efiling-fincen-ctr-xml-btn"
                      className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
                    >
                      <Download className="w-4 h-4" />
                      {downloadingFormat === 'fincen_ctr_xml' ? 'Building CTR XML...' : 'FinCEN CTR Batch XML 2.0'}
                    </SatinButton>
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      disabled={Boolean(downloadingFormat)}
                      onClick={() => handleDownloadRegulatoryExport('irs_fire_1220', 'txt', 'text/plain;charset=us-ascii;')}
                      data-testid="efiling-irs-fire-1220-btn"
                      className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
                    >
                      <Download className="w-4 h-4" />
                      {downloadingFormat === 'irs_fire_1220' ? 'Building FIRE 1220...' : 'IRS FIRE Pub. 1220 (750-Char)'}
                    </SatinButton>
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      disabled={Boolean(downloadingFormat)}
                      onClick={() => handleDownloadRegulatoryExport('form_5754_csv', 'csv', 'text/csv;charset=utf-8;')}
                      data-testid="efiling-form-5754-csv-btn"
                      className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
                    >
                      <Download className="w-4 h-4" />
                      {downloadingFormat === 'form_5754_csv' ? 'Building Form 5754...' : 'IRS Form 5754 Split Schedule CSV'}
                    </SatinButton>
                  </div>
                </SatinPanel>

                {/* 8. Confidential FinCEN SAR (Form 111) Vault Link Tile - STRICTLY Owner / Manager / Admin Only */}
                {['owner', 'manager', 'admin'].includes(staffRole) && (
                  <SatinPanel
                    depth="raised"
                    data-testid="loss-prevention-sar-vault-tile"
                    className="p-4 border border-[#0C55C0] flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="space-y-1">
                      <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
                        <Lock className="w-4 h-4 text-[#0C55C0]" />
                        Confidential FinCEN SAR (Form 111) 30-Day Case Vault &amp; OFAC Screener
                      </h2>
                      <p className="text-xs text-[#BDD0E2]">
                        31 U.S.C. 5318(g)(2) No-Tipping-Off Isolated Case Dossiers, 30-Day Statutory Countdown, And $10,000+ OFAC Sanctions Screening.
                      </p>
                    </div>
                    <SatinButton
                      variant="primary"
                      size="sm"
                      onClick={() => router.push('/commander/sar-vault')}
                      className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
                    >
                      Open Confidential SAR Vault
                      <ArrowRight className="w-4 h-4" />
                    </SatinButton>
                  </SatinPanel>
                )}

                {/* 9A. Cashier Financial Holds Full Write, Offset & Dual-Custody Waive Console */}
                {(report?.venue_id || venueId) && (
                  <FinancialHoldsConsolePanel
                    venueId={report?.venue_id || venueId}
                    onChanged={() => fetchRadar(days)}
                  />
                )}

                {/* 9. Cage Counterfeit Bill Serial-Prefix & Sister-Club Flash Radar */}
                {(report?.venue_id || venueId) && (
                  <div className="space-y-2">
                    <div className="flex justify-end">
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        onClick={() => setShowCounterfeitConsole((v) => !v)}
                        className="min-h-[44px] px-3 text-xs font-semibold"
                      >
                        {showCounterfeitConsole ? 'Hide Counterfeit Quick-Report' : 'Counterfeit Bill Quick-Report'}
                      </SatinButton>
                    </div>
                    {showCounterfeitConsole && (
                      <CounterfeitSerialRadarBanner
                        venueId={report?.venue_id || venueId}
                        allowReportWhenEmpty={true}
                      />
                    )}
                  </div>
                )}

                {/* 10. Abandoned Table-Chip Seal-Bag & Lost-Property Custody */}
                {(report?.venue_id || venueId) && (
                  <AbandonedChipBagsPanel venueId={report?.venue_id || venueId} />
                )}

                {/* 11. Physical Numbered Safe-Deposit & Chip Lockers Dual-Key Custody */}
                {(report?.venue_id || venueId) && (
                  <PhysicalSafeLockersPanel venueId={report?.venue_id || venueId} />
                )}
              </>
            )}
          </div>
        </main>
      </CobaltWorkspace>
    </CommanderLayout>
  );
}

function RadarMetric({ label, value, sub, danger = false }) {
  return (
    <SatinPanel depth="raised" className="p-3.5 space-y-1">
      <div className="text-xs font-semibold text-[#BDD0E2]">{label}</div>
      <div className={`text-2xl font-extrabold ${danger ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>{value}</div>
      <div className="text-[11px] text-[#BDD0E2]">{sub}</div>
    </SatinPanel>
  );
}
