import { useCallback, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { Server, Clock, HelpCircle, Layout, Gamepad2, ExternalLink, Copy, Check, Download, ShieldCheck, Activity, Loader2 } from 'lucide-react';
import { CobaltSection, CobaltMetrics } from '../shared/CobaltWorkspace';
import { SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData } from '../../../lib/commander/apiShape';
import { buildSupportDiagnostics } from './supportDiagnostics';

const SystemSecurityOpsPanel = dynamic(
  () => import('../ops/SystemSecurityOpsPanel'),
  { ssr: false }
);
const GoLiveReadinessCard = dynamic(
  () => import('./GoLiveReadinessCard'),
  { ssr: false }
);
const SystemHealthOpsPanel = dynamic(
  () => import('./SystemHealthOpsPanel'),
  { ssr: false }
);
const SystemDiagnosticsPanels = dynamic(
  () => import('./SystemDiagnosticsPanels'),
  { ssr: false }
);
const DistributionHealthCard = dynamic(
  () => import('../DistributionHealthCard'),
  { ssr: false }
);
const SystemPrintFleetCard = dynamic(
  () => import('./SystemPrintFleetCard'),
  { ssr: false }
);
const LanRelayReplayPanel = dynamic(
  () => import('./LanRelayReplayPanel'),
  { ssr: false }
);
const VenueSnapshotsPanel = dynamic(
  () => import('./VenueSnapshotsPanel'),
  { ssr: false }
);
const CredentialExpiryRadarCard = dynamic(
  () => import('./CredentialExpiryRadarCard'),
  { ssr: false }
);
const RegulatorVerificationPanel = dynamic(
  () => import('../compliance/RegulatorVerificationPanel'),
  { ssr: false }
);
const HardwareFleetWidget = dynamic(
  () => import('../HardwareFleetWidget'),
  { ssr: false }
);
const OutboundWebhooksPanel = dynamic(
  () => import('./OutboundWebhooksPanel'),
  { ssr: false }
);
const OrphanMediaSweepPanel = dynamic(
  () => import('./OrphanMediaSweepPanel'),
  { ssr: false }
);
const GoLiveReadinessChecklist = dynamic(
  () => import('./GoLiveReadinessChecklist'),
  { ssr: false }
);
const SandboxIsolationAuditCard = dynamic(
  () => import('./SandboxIsolationAuditCard'),
  { ssr: false }
);
const StripeCatalogProvisionerCard = dynamic(
  () => import('./StripeCatalogProvisionerCard'),
  { ssr: false }
);
function safeFormatDateTime(raw, options) {
  if (!raw) return 'Unavailable';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return 'Unavailable';
  return d.toLocaleString('en-US', options);
}

function safeFormatDate(raw) {
  if (!raw) return 'Unavailable';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return 'Unavailable';
  return d.toLocaleDateString('en-US');
}

const DEFAULT_CHECKUP_SNAPSHOT = {
  status: 'pending',
  readinessScore: 0,
  passedCount: 0,
  failedCount: 0,
  warnedCount: 0,
  items: [],
};

/** Populated diagnostics stay deferred until the authenticated system response is ready. */
export default function SystemInfoDetails({
  info,
  staff,
  venueName,
  realtimeProbeSeq,
  fetchInfo,
}) {
  const [copiedDiag, setCopiedDiag] = useState(false);
  const [diagNotice, setDiagNotice] = useState('');
  const [sealingEpoch, setSealingEpoch] = useState(false);
  const [sealStatusMsg, setSealStatusMsg] = useState('');
  const [rehearsalBusy, setRehearsalBusy] = useState(false);
  const [rehearsalResult, setRehearsalResult] = useState(null);
  const [rehearsalError, setRehearsalError] = useState('');
  const [sloCanaryBusy, setSloCanaryBusy] = useState(false);
  const [sloCanaryResult, setSloCanaryResult] = useState(null);
  const [sloCanaryError, setSloCanaryError] = useState('');
  const [drSnapshotBusy, setDrSnapshotBusy] = useState(false);
  const [drSnapshotNotice, setDrSnapshotNotice] = useState('');
  const [deviceInventoryBusy, setDeviceInventoryBusy] = useState(false);
  const [deviceInventorySummary, setDeviceInventorySummary] = useState(null);
  const [showGoLiveChecklist, setShowGoLiveChecklist] = useState(false);
  const [showHardwareWatchdog, setShowHardwareWatchdog] = useState(false);
  const [showPartnerWebhooks, setShowPartnerWebhooks] = useState(false);
  const [showOrphanMediaSweep, setShowOrphanMediaSweep] = useState(false);
  const [showSandboxAudit, setShowSandboxAudit] = useState(false);
  const staffRoleLower = String(staff?.role || '').toLowerCase();
  const isOwner = staffRoleLower === 'owner';
  const isOwnerOrAdmin = ['owner', 'admin'].includes(staffRoleLower);
  const isManagerOrOwner = ['owner', 'manager', 'admin'].includes(staffRoleLower);

  async function handleRunSloCanary() {
    if (sloCanaryBusy) return;
    setSloCanaryBusy(true);
    setSloCanaryError('');
    try {
      const targetVenue = info?.venue?.id || staff?.venue_id || '';
      const qs = targetVenue ? `?venue_id=${encodeURIComponent(String(targetVenue))}` : '';
      const res = await commanderFetch(`/api/commander/system/canary-slo${qs}`);
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setSloCanaryError(
          typeof json?.error === 'string'
            ? json.error
            : 'Could Not Execute Read-Only SLO Canary Check.'
        );
        return;
      }
      setSloCanaryResult(json.data || null);
    } catch {
      setSloCanaryError('Network Error Running Read-Only SLO Canary Check.');
    } finally {
      setSloCanaryBusy(false);
    }
  }

  async function handleRunMorningRehearsal() {
    if (rehearsalBusy) return;
    setRehearsalBusy(true);
    setRehearsalError('');
    try {
      const res = await commanderFetch('/api/commander/system/morning-rehearsal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: info?.venue?.id || staff?.venue_id }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setRehearsalError(
          typeof json?.error === 'string'
            ? json.error
            : 'Could Not Execute Morning Pre-Opening Rehearsal.'
        );
        return;
      }
      setRehearsalResult(json.data || null);
    } catch {
      setRehearsalError('Network Error Running Morning Pre-Opening Rehearsal.');
    } finally {
      setRehearsalBusy(false);
    }
  }

  async function handleSealProductionEpoch() {
    if (!isOwner || sealingEpoch) return;
    setSealingEpoch(true);
    setSealStatusMsg('');
    try {
      const res = await commanderFetch('/api/commander/system-info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'seal_production_epoch' }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setSealStatusMsg(
          typeof json?.error === 'string'
            ? json.error
            : 'Unable To Seal Production Epoch - Verify Ledger Invariants First.'
        );
        return;
      }
      setSealStatusMsg('Production Epoch Sealed And Recorded In Hash-Chained Audit Ledger.');
      if (typeof fetchInfo === 'function') fetchInfo({ showRefresh: true });
    } catch {
      setSealStatusMsg('Network Error While Sealing Production Epoch.');
    } finally {
      setSealingEpoch(false);
    }
  }

  async function handleDownloadPayrollCsv() {
    try {
      const res = await commanderFetch('/api/commander/reports/loss-prevention?days=14&format=payroll_csv');
      if (!res.ok) return;
      const csv = await res.text();
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `commander-payroll-${info?.venue?.id || staff?.venue_id || 'venue'}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch { /* ignore */ }
  }

  async function handleDownloadDrSnapshot() {
    if (drSnapshotBusy) return;
    setDrSnapshotBusy(true);
    setDrSnapshotNotice('');
    try {
      const targetVenue = info?.venue?.id || staff?.venue_id || '';
      const qs = targetVenue
        ? `?venue_id=${encodeURIComponent(String(targetVenue))}&download=1`
        : '?download=1';
      const res = await commanderFetch(`/api/commander/reports/dr-snapshot${qs}`);
      if (!res.ok) {
        setDrSnapshotNotice('Could Not Download DR Snapshot.');
        return;
      }
      const payload = await res.text();
      const blob = new Blob([payload], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `commander-dr-snapshot-venue-${targetVenue || 'venue'}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setDrSnapshotNotice('DR Snapshot Downloaded.');
    } catch {
      setDrSnapshotNotice('Could Not Download DR Snapshot.');
    } finally {
      setDrSnapshotBusy(false);
    }
  }

  async function handleRefreshDeviceInventory() {
    if (deviceInventoryBusy) return;
    setDeviceInventoryBusy(true);
    try {
      const targetVenue = info?.venue?.id || staff?.venue_id || '';
      const qs = targetVenue ? `?venue_id=${encodeURIComponent(String(targetVenue))}` : '';
      const res = await commanderFetch(`/api/commander/system/device-inventory${qs}`);
      const json = await res.json().catch(() => null);
      const payload = apiData(json);
      if (res.ok && json?.success && payload?.summary) {
        setDeviceInventorySummary(payload.summary);
      }
    } catch { /* ignore */ } finally {
      setDeviceInventoryBusy(false);
    }
  }

  // Latest diagnostics snapshots synced from the lazy SystemDiagnosticsPanels bundle
  const realtimeProbeRef = useRef({
    status: 'checking',
    rttMs: null,
    detail: 'Testing WebSocket...',
  });
  const hardwareCheckupRef = useRef(DEFAULT_CHECKUP_SNAPSHOT);

  const handleRealtimeProbeChange = useCallback((probe) => {
    realtimeProbeRef.current = probe;
  }, []);

  const handleHardwareCheckupChange = useCallback((checkup) => {
    hardwareCheckupRef.current = checkup;
  }, []);

  const diagnostics = () => buildSupportDiagnostics({
    info, staff, venueName, realtimeProbe: realtimeProbeRef.current, hardwareCheckup: hardwareCheckupRef.current,
  });

  async function handleCopyDiagnostics() {
    try {
      const payload = JSON.stringify(diagnostics(), null, 2);
      await navigator.clipboard.writeText(payload);
      setCopiedDiag(true);
      setTimeout(() => setCopiedDiag(false), 2500);
    } catch {
      // Clipboard refused (permission, insecure frame): hand over the file and say so.
      handleDownloadDiagnostics();
      setDiagNotice('Copy Was Blocked By This Browser, So The File Was Downloaded Instead.');
      setTimeout(() => setDiagNotice(''), 6000);
    }
  }

  function handleDownloadDiagnostics() {
    const payload = JSON.stringify(diagnostics(), null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `commander-diagnostics-venue-${info?.venue?.id || staff?.venue_id || 'unknown'}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  return (
    <>
      <CobaltSection title="Production Ledger Seal &amp; FinCEN / Payroll Controls">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <p className="text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" />
              {info?.production_seal?.sealed_at
                ? `Production Sealed By ${info.production_seal.sealed_by || 'Owner'} (${safeFormatDateTime(info.production_seal.sealed_at)})`
                : 'Production Epoch Ready To Seal'}
            </p>
            <p className="text-xs text-[#BDD0E2]">
              {info?.ledger_invariants
                ? info.ledger_invariants.healthy
                  ? 'Live Penny-Exact Ledger Invariants Verified: 0 Negative Balances, 0 Orphaned Payouts.'
                  : 'Ledger Invariant Alert Detected - Review Cashier And Tournament Ledgers Before Sealing.'
                : 'Verifies Live Comp, Time, And Tournament Payout Invariants Across The Room.'}
            </p>
            {sealStatusMsg && (
              <p role="status" className="text-xs font-semibold text-[#F2F7FF]">
                {sealStatusMsg}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={sloCanaryBusy}
              onClick={handleRunSloCanary}
              data-testid="slo-canary-check-btn"
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              {sloCanaryBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Activity className="w-4 h-4" />}
              {sloCanaryBusy ? 'Checking SLO...' : 'Check Latency SLO Canary'}
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={rehearsalBusy}
              onClick={handleRunMorningRehearsal}
              data-testid="morning-rehearsal-btn"
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              {rehearsalBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Activity className="w-4 h-4" />}
              {rehearsalBusy ? 'Running Rehearsal...' : 'Run Morning Pre-Opening Rehearsal'}
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={handleDownloadPayrollCsv}
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              <Download className="w-4 h-4" />
              ADP / Gusto Payroll CSV
            </SatinButton>
            {isOwner && (
              <SatinButton
                variant="primary"
                size="sm"
                disabled={sealingEpoch}
                onClick={handleSealProductionEpoch}
                className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
              >
                <ShieldCheck className="w-4 h-4" />
                {sealingEpoch ? 'Verifying & Sealing...' : 'Seal Production Epoch'}
              </SatinButton>
            )}
          </div>
        </div>
        {rehearsalError && (
          <p role="alert" className="mt-3 text-xs font-semibold text-[#EF4444]">
            {rehearsalError}
          </p>
        )}
        {sloCanaryError && (
          <p role="alert" className="mt-3 text-xs font-semibold text-[#EF4444]">
            {sloCanaryError}
          </p>
        )}
        {sloCanaryResult && (
          <div
            role="status"
            data-testid="slo-canary-result"
            className="mt-3 p-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-[#F2F7FF]">
                Read-Only Canary Latency p95: {sloCanaryResult.slo_budget?.observed_p95_ms ?? 0} ms / {sloCanaryResult.slo_budget?.target_p95_ms ?? 120} ms
              </span>
              <span
                className={
                  sloCanaryResult.verdict === 'fail'
                    ? 'font-bold text-[#EF4444]'
                    : sloCanaryResult.verdict === 'warn'
                      ? 'font-semibold text-[#F2F7FF]'
                      : 'text-[#BDD0E2]'
                }
              >
                {sloCanaryResult.verdict === 'pass'
                  ? 'SLO Budget Healthy'
                  : sloCanaryResult.verdict === 'fail'
                    ? 'SLO Canary Failure'
                    : 'SLO Latency Warning'}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
              {(Array.isArray(sloCanaryResult.probes) ? sloCanaryResult.probes : []).map((pr) => (
                <div key={pr.id} className="p-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] space-y-0.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-semibold text-[#F2F7FF] truncate">{pr.label}</span>
                    <span
                      className={`text-[10px] font-bold uppercase ${
                        pr.status === 'fail'
                          ? 'text-[#EF4444]'
                          : pr.status === 'warn'
                            ? 'text-[#F2F7FF]'
                            : 'text-[#BDD0E2]'
                      }`}
                    >
                      {pr.status === 'fail' ? 'Fail' : pr.status === 'warn' ? 'Warn' : 'Pass'}
                    </span>
                  </div>
                  <div className={pr.status === 'fail' ? 'font-bold text-[#EF4444]' : 'text-[#BDD0E2]'}>
                    {pr.latency_ms} ms
                  </div>
                  {pr.detail && (
                    <div className="text-[11px] text-[#BDD0E2] break-words">{pr.detail}</div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
        {rehearsalResult && (
          <div
            role="status"
            data-testid="morning-rehearsal-result"
            className="mt-3 p-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-[#F2F7FF]">
                Morning Pre-Opening Rehearsal Score: {rehearsalResult.readiness_score} / 100
              </span>
              <span className="text-[#BDD0E2]">
                {rehearsalResult.probe_cleaned_up ? 'Synthetic Canary Probe Cleaned' : 'Probe Cleanup Pending'}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
              {(Array.isArray(rehearsalResult.checks) ? rehearsalResult.checks : []).map((chk) => (
                <div key={chk.id} className="p-2 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
                  <div className="font-semibold text-[#F2F7FF]">{chk.label}</div>
                  <div className={chk.status === 'failed' ? 'text-[#EF4444]' : 'text-[#BDD0E2]'}>{chk.detail}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </CobaltSection>

      {/* P1 #3: Support Diagnostics Export Bar */}
      <CobaltSection title="Support Diagnostics Bundle">
        <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs text-[#BDD0E2]">
            Redacted JSON Snapshot Of Version, SHA, Health Checks, And Hardware Fleet
          </p>
          {diagNotice && <p role="status" className="mt-1 text-xs font-semibold text-[#F2F7FF]">{diagNotice}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SatinButton
            variant="primary"
            size="sm"
            onClick={handleCopyDiagnostics}
            className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
          >
            {copiedDiag ? <Check className="w-4 h-4 text-[#F2F7FF]" /> : <Copy className="w-4 h-4" />}
            {copiedDiag ? 'Copied JSON' : 'Copy Support Diagnostics'}
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={handleDownloadDiagnostics}
            aria-label="Download Diagnostics JSON"
            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
          >
            <Download className="w-4 h-4" />
            Export JSON
          </SatinButton>
          {isManagerOrOwner && (
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={drSnapshotBusy}
              onClick={handleDownloadDrSnapshot}
              data-testid="download-dr-snapshot-btn"
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              {drSnapshotBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              {drSnapshotBusy ? 'Building DR Snapshot...' : 'Download DR Snapshot'}
            </SatinButton>
          )}
        </div>
        </div>
        {drSnapshotNotice && (
          <p role="status" className="mt-2 text-xs font-semibold text-[#F2F7FF]">
            {drSnapshotNotice}
          </p>
        )}
        <div
          data-testid="active-device-inventory-row"
          className="mt-3 pt-3 border-t border-[#1E3A5F] flex flex-wrap items-center justify-between gap-2 text-xs"
        >
          <div className="flex flex-wrap items-center gap-3 text-[#BDD0E2]">
            <span className="font-semibold text-[#F2F7FF]">Active Device Inventory</span>
            {deviceInventorySummary ? (
              <>
                <span>Total: {deviceInventorySummary.total ?? 0}</span>
                <span>Online: {deviceInventorySummary.online ?? 0}</span>
                <span>Low Battery: {deviceInventorySummary.low_battery ?? 0}</span>
                <span>Offline Printers: {deviceInventorySummary.offline_printers ?? 0}</span>
              </>
            ) : (
              <span>Check Fleet Devices</span>
            )}
          </div>
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={deviceInventoryBusy}
            onClick={handleRefreshDeviceInventory}
            data-testid="refresh-device-inventory-btn"
            className="min-h-[44px] px-3 text-xs font-semibold"
          >
            {deviceInventoryBusy ? 'Refreshing...' : 'Refresh Inventory'}
          </SatinButton>
        </div>
      </CobaltSection>

      <GoLiveReadinessCard venueId={staff?.venue_id} />

      {(info?.venue?.id || staff?.venue_id) && (
        <CobaltSection title="Operator Pre-Opening, Fleet &amp; Storage Maintenance">
          <div className="flex flex-wrap items-center gap-2">
            <SatinButton
              variant={showGoLiveChecklist ? 'primary' : 'secondary'}
              size="sm"
              aria-expanded={showGoLiveChecklist}
              data-testid="sysinfo-toggle-golive-checklist"
              onClick={() => setShowGoLiveChecklist((prev) => !prev)}
              className="min-h-[44px] px-3 text-xs font-semibold"
            >
              {showGoLiveChecklist ? 'Hide Go-Live Checklist' : 'Pre-Opening Go-Live Checklist'}
            </SatinButton>
            <SatinButton
              variant={showHardwareWatchdog ? 'primary' : 'secondary'}
              size="sm"
              aria-expanded={showHardwareWatchdog}
              data-testid="sysinfo-toggle-hardware-fleet"
              onClick={() => setShowHardwareWatchdog((prev) => !prev)}
              className="min-h-[44px] px-3 text-xs font-semibold"
            >
              {showHardwareWatchdog ? 'Hide Hardware Watchdog' : 'Floor Hardware Watchdog'}
            </SatinButton>
            <SatinButton
              variant={showSandboxAudit ? 'primary' : 'secondary'}
              size="sm"
              pressed={showSandboxAudit}
              aria-expanded={showSandboxAudit}
              data-testid="sysinfo-toggle-sandbox-audit"
              onClick={() => setShowSandboxAudit((prev) => !prev)}
              className="min-h-[44px] px-3 text-xs font-semibold"
            >
              {showSandboxAudit ? 'Hide Sandbox Isolation Audit' : 'Sandbox Isolation Audit'}
            </SatinButton>
            {isManagerOrOwner && (
              <>
                <SatinButton
                  variant={showPartnerWebhooks ? 'primary' : 'secondary'}
                  size="sm"
                  aria-expanded={showPartnerWebhooks}
                  data-testid="sysinfo-toggle-outbound-webhooks"
                  onClick={() => setShowPartnerWebhooks((prev) => !prev)}
                  className="min-h-[44px] px-3 text-xs font-semibold"
                >
                  {showPartnerWebhooks ? 'Hide Partner Webhooks' : 'Outbound Partner Webhooks'}
                </SatinButton>
                <SatinButton
                  variant={showOrphanMediaSweep ? 'primary' : 'secondary'}
                  size="sm"
                  aria-expanded={showOrphanMediaSweep}
                  data-testid="sysinfo-toggle-orphan-media-sweep"
                  onClick={() => setShowOrphanMediaSweep((prev) => !prev)}
                  className="min-h-[44px] px-3 text-xs font-semibold"
                >
                  {showOrphanMediaSweep ? 'Hide Orphan Media Sweep' : 'Orphan Media Sweep'}
                </SatinButton>
              </>
            )}
          </div>
        </CobaltSection>
      )}

      {showGoLiveChecklist && (info?.venue?.id || staff?.venue_id) && (
        <GoLiveReadinessChecklist venueId={info?.venue?.id || staff?.venue_id} />
      )}

      {showHardwareWatchdog && (info?.venue?.id || staff?.venue_id) && (
        <HardwareFleetWidget venueId={info?.venue?.id || staff?.venue_id} />
      )}

      {showSandboxAudit && (info?.venue?.id || staff?.venue_id) && (
        <SandboxIsolationAuditCard venueId={info?.venue?.id || staff?.venue_id} />
      )}

      {isManagerOrOwner && showPartnerWebhooks && (info?.venue?.id || staff?.venue_id) && (
        <OutboundWebhooksPanel venueId={info?.venue?.id || staff?.venue_id} />
      )}

      {isManagerOrOwner && showOrphanMediaSweep && (info?.venue?.id || staff?.venue_id) && (
        <OrphanMediaSweepPanel venueId={info?.venue?.id || staff?.venue_id} />
      )}

      <SystemHealthOpsPanel venueId={staff?.venue_id} />

      {isOwner && <CredentialExpiryRadarCard />}

      {isOwnerOrAdmin && <StripeCatalogProvisionerCard staffRole={staffRoleLower} />}

      {isManagerOrOwner && (info?.venue?.id || staff?.venue_id) && (
        <RegulatorVerificationPanel venueId={info?.venue?.id || staff?.venue_id} />
      )}

      {(info?.venue?.id || staff?.venue_id) && (
        <VenueSnapshotsPanel
          venueId={info?.venue?.id || staff?.venue_id}
          staffRole={staffRoleLower}
        />
      )}

      {isManagerOrOwner && (info?.venue?.id || staff?.venue_id) && (
        <LanRelayReplayPanel venueId={info?.venue?.id || staff?.venue_id} />
      )}

      <SystemPrintFleetCard />

      {/* Lazy Hardware Checkup + Health Checks / Realtime Probe + Display/Print Fleet */}
      <SystemDiagnosticsPanels
        info={info}
        venueId={staff?.venue_id}
        realtimeProbeSeq={realtimeProbeSeq}
        onRealtimeProbeChange={handleRealtimeProbeChange}
        onHardwareCheckupChange={handleHardwareCheckupChange}
        onRefreshInfo={() => fetchInfo({ showRefresh: true })}
      >
        {/* Version & Platform */}
        <CobaltSection title="Platform & Build" icon={Server}>
          <div className="divide-y divide-[#445E77]">
            <InfoRow label="Platform" value={info.platform || 'Club Commander Cloud'} />
            <InfoRow label="Version" value={`v${info.version || '1.0.0'}`} mono />
            <InfoRow label="Commit SHA" value={info.commit_sha || 'Local Build'} mono />
            <InfoRow label="Build Date" value={safeFormatDate(info.build_date)} />
            <InfoRow label="Environment" value={info.environment || 'production'} badge />
            <InfoRow label="Server Time" value={safeFormatDateTime(info.server_time)} />
            <InfoRow label="Availability" value={info.uptime_note || 'Cloud-Hosted'} />
          </div>
        </CobaltSection>

        {/* Venue */}
        {info.venue && (
          <CobaltSection title="Venue" icon={Layout}>
            <div className="divide-y divide-[#445E77]">
              <InfoRow label="Name" value={info.venue.name} />
              <InfoRow label="Venue ID" value={String(info.venue.id)} mono />
              {info.venue.timezone && <InfoRow label="Timezone" value={info.venue.timezone} mono />}
              <InfoRow label="Created" value={safeFormatDate(info.venue.created_at)} />
            </div>
          </CobaltSection>
        )}
      </SystemDiagnosticsPanels>

      <CobaltSection title="Room Resources" icon={Gamepad2}>
        <CobaltMetrics items={[
          { label: 'Tables', value: info.counts.tables ?? 0 },
          { label: 'Active Staff', value: info.counts.active_staff ?? 0 },
          { label: 'Active Games', value: info.counts.active_games ?? 0 },
          { label: 'Members', value: info.counts.total_members ?? 0 },
        ]} />
      </CobaltSection>

      {/* Recent System Log (P0 #4: null-safe action & timestamp formatting) */}
      {info.recent_log.length > 0 && (
        <CobaltSection title="Recent System Log" icon={Clock}>
          <div className="divide-y divide-[#445E77] max-h-80 overflow-y-auto">
            {info.recent_log.map((entry, idx) => (
              <div key={entry?.id || idx} className="p-3 px-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm text-white font-medium capitalize">
                    {String(entry?.action || 'Unknown').replace(/_/g, ' ')}
                  </span>
                  <span className="text-xs text-[#BDD0E2]">
                    {safeFormatDateTime(entry?.created_at, {
                      month: 'short',
                      day: 'numeric',
                      hour: 'numeric',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
                {entry?.performed_by_name && (
                  <p className="text-xs text-[#BDD0E2]">By {entry.performed_by_name}</p>
                )}
              </div>
            ))}
          </div>
        </CobaltSection>
      )}

      {/* Self-Serve Distribution Health, Atomic Sync & Fill-This-Table Broadcast */}
      <DistributionHealthCard />

      {/* First-Party Telemetry, Daily Regulatory Packet ZIP & Device Kill Switch */}
      <SystemSecurityOpsPanel />

      {/* Support */}
      <CobaltSection title="Support & Troubleshooting" icon={HelpCircle}>
        <div className="divide-y divide-[#445E77]">
          <Link
            href="/commander/docs/troubleshooting"
            className="p-4 flex items-center justify-between hover:bg-[#040D18] transition-colors"
          >
            <span className="text-sm text-white">Troubleshooting Guide</span>
            <ExternalLink className="w-4 h-4 text-[#F2F7FF]" />
          </Link>
          <a
            href="mailto:support@smarter.poker"
            className="p-4 flex items-center justify-between hover:bg-[#040D18] transition-colors"
          >
            <span className="text-sm text-white">Email Support</span>
            <span className="text-xs text-[#BDD0E2]">support@smarter.poker</span>
          </a>
          <div className="p-4 flex items-center justify-between">
            <span className="text-sm text-white">Staff User</span>
            <span className="text-xs text-[#BDD0E2]">
              {staff?.display_name || staff?.name || 'Unknown'} (<span className="capitalize">{String(staff?.role || 'Staff').replace(/_/g, ' ')}</span>)
            </span>
          </div>
        </div>
      </CobaltSection>
    </>
  );
}

function InfoRow({ label, value, badge, mono }) {
  return (
    <div className="p-4 flex items-center justify-between gap-4">
      <span className="text-sm text-[#BDD0E2]">{label}</span>
      {badge ? (
        <span className="px-2.5 py-1 rounded-full text-xs font-medium bg-[#1054AE]/10 text-[#F2F7FF] uppercase">
          {value}
        </span>
      ) : (
        <span className={`text-sm text-white ${mono ? 'font-mono' : ''}`}>{value}</span>
      )}
    </div>
  );
}
