/**
 * SystemPrintFleetCard (Lazy-Loaded Workstation Print Fleet & Diagnostics Panel)
 *
 * Mounted dynamically (`ssr: false`) on `/commander/system-info` so the route's
 * First-Load JS budget stays untouched. Reports:
 *  - Running Club Commander Desktop version vs latest published release
 *  - Connected Star TSP100IIIW live port/HTTP health telemetry
 *  - Software Paper-Roll Fuel Gauge & Desktop Disk Spool queue count
 *  - 1-Click Firewall / LAN Diagnostic check & PII-Free Support Bundle copy
 */
import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import {
  Printer, CheckCircle2, AlertTriangle, RefreshCw, Copy, Check, ShieldCheck, Wifi, Download,
} from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import {
  probeLocalPrintBridge,
  getLocalPrintBridgeInfo,
  getConnectedPrinterInfo,
  getLanPrinterStatus,
  getPaperRollStatus,
  getDesktopPrintSpool,
  retryDesktopPrintSpool,
  runLanNetworkDiagnostics,
  buildSanitizedPrintDiagnostics,
  getOfflinePrintAuditQueue,
  flushOfflinePrintAuditQueue,
} from '../../../lib/commander/escposPrinter';

function compareSemver(a, b) {
  const pa = String(a || '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b || '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

export default function SystemPrintFleetCard() {
  const [bridge, setBridge] = useState(null);
  const [printer, setPrinter] = useState(null);
  const [status, setStatus] = useState(null);
  const [roll, setRoll] = useState(null);
  const [spoolCount, setSpoolCount] = useState(0);
  const [offlineAuditCount, setOfflineAuditCount] = useState(0);
  const [latestVersion, setLatestVersion] = useState('');
  const [netDiag, setNetDiag] = useState(null);
  const [busy, setBusy] = useState(false);
  const [diagBusy, setDiagBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState('');

  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      await probeLocalPrintBridge({ force: true }).catch(() => null);
      const b = getLocalPrintBridgeInfo();
      const p = getConnectedPrinterInfo();
      setBridge(b);
      setPrinter(p);
      const targetKey = p?.host || p?.queueName;
      setRoll(getPaperRollStatus(targetKey));
      setOfflineAuditCount(getOfflinePrintAuditQueue().length);

      const [st, sp, rel] = await Promise.all([
        targetKey ? getLanPrinterStatus(p?.host, p?.port || 9100).catch(() => null) : Promise.resolve(null),
        getDesktopPrintSpool().catch(() => null),
        fetch('/api/commander/desktop-release').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);
      if (st) setStatus(st);
      setSpoolCount(Number(sp?.count) || 0);
      const ver = String(rel?.release?.version || rel?.version || rel?.tag || '').replace(/^v/i, '').trim();
      if (ver) setLatestVersion(ver);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const handleNetworkDiag = async () => {
    setDiagBusy(true);
    setNotice('');
    try {
      const res = await runLanNetworkDiagnostics(printer?.host, printer?.port || 9100);
      setNetDiag(res);
      if (!res?.ok) {
        setNotice(res?.error || 'Network Diagnostics Require Club Commander Desktop v1.1.8+.');
      }
    } finally {
      setDiagBusy(false);
    }
  };

  const handleCopyReport = async () => {
    try {
      const report = await buildSanitizedPrintDiagnostics({ includeLiveProbe: true, includeNetworkDiag: true });
      const text = JSON.stringify(report, null, 2);
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setNotice('Sanitized Printer Diagnostic Report Copied (Zero PII).');
        setTimeout(() => setCopied(false), 2500);
      }
    } catch {
      setNotice('Could Not Copy Printer Diagnostic Report.');
    }
  };

  const handleRetrySpool = async () => {
    setBusy(true);
    try {
      const res = await retryDesktopPrintSpool();
      setNotice(
        res?.succeeded > 0
          ? `Printed ${res.succeeded} Spooled Receipt(s).`
          : (res?.error || 'Printer Still Unreachable.')
      );
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const handleFlushAudit = async () => {
    setBusy(true);
    try {
      const res = await flushOfflinePrintAuditQueue();
      setOfflineAuditCount(res.remaining);
      setNotice(`Synced ${res.flushed} Offline Print Audit Record(s).`);
    } finally {
      setBusy(false);
    }
  };

  const updateAvailable = Boolean(
    bridge?.version && latestVersion && compareSemver(bridge.version, latestVersion) < 0
  );

  return (
    <section
      data-testid="system-print-fleet-card"
      className="rounded-xl border border-[#1E3A5F] bg-[#0A1829] p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Printer className="w-5 h-5 text-[#F2F7FF]" />
          <div>
            <h2 className="text-base font-bold text-[#F2F7FF]">Workstation Thermal Print Fleet</h2>
            <p className="text-xs text-[#BDD0E2]">
              Live Club Commander Desktop Bridge, Star TSP100III Health, Paper Roll Gauge, And Disk Spool
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SatinButton variant="ghost" size="sm" onClick={refresh} disabled={busy}>
            <RefreshCw className={`w-3.5 h-3.5 mr-1 ${busy ? 'animate-spin' : ''}`} />
            Refresh
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={handleNetworkDiag}
            disabled={diagBusy}
            data-testid="sysinfo-run-net-diag-btn"
          >
            <Wifi className="w-3.5 h-3.5 mr-1" />
            Firewall Check
          </SatinButton>
          <SatinButton
            variant="primary"
            size="sm"
            onClick={handleCopyReport}
            data-testid="sysinfo-copy-print-diag-btn"
          >
            {copied ? <Check className="w-3.5 h-3.5 mr-1" /> : <Copy className="w-3.5 h-3.5 mr-1" />}
            {copied ? 'Copied Report' : 'Copy Printer Diagnostic Report'}
          </SatinButton>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-lg border border-[#1E3A5F] bg-[#040D18] p-3">
          <div className="text-[11px] uppercase tracking-wider text-[#BDD0E2]">Desktop Bridge</div>
          <div className="mt-1 flex items-center gap-1.5 text-sm font-bold text-[#F2F7FF]">
            {bridge?.available ? (
              <CheckCircle2 className="w-4 h-4 text-[#F2F7FF]" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-[#EF4444]" />
            )}
            <span>{bridge?.available ? `v${bridge.version || '1.1.x'}` : 'Not Detected'}</span>
          </div>
          <div className="mt-1 text-[11px] text-[#BDD0E2]">
            {updateAvailable ? (
              <Link href="/commander/downloads" className="text-[#F2F7FF] underline inline-flex items-center gap-1">
                <Download className="w-3 h-3" /> Update To Version {latestVersion}
              </Link>
            ) : latestVersion ? (
              `Latest Release: Version ${latestVersion}`
            ) : (
              'Mode: Local Companion'
            )}
          </div>
        </div>

        <div className="rounded-lg border border-[#1E3A5F] bg-[#040D18] p-3">
          <div className="text-[11px] uppercase tracking-wider text-[#BDD0E2]">Star Printer Health</div>
          <div className="mt-1 flex items-center gap-1.5 text-sm font-bold text-[#F2F7FF]">
            {status?.online ? (
              <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-[#BDD0E2]" />
            )}
            <span>
              {status?.coverOpen
                ? 'Cover Open'
                : status?.paperOut
                  ? 'Paper Out'
                  : status?.cutterError
                    ? 'Cutter Error'
                    : status?.online
                      ? 'Online Ready'
                      : (printer?.host ? 'Offline' : 'Not Configured')}
            </span>
          </div>
          <div className="mt-1 text-[11px] text-[#BDD0E2] truncate">
            {printer?.host ? `${printer.host}:${printer.port || 9100}` : 'Open Print Station To Connect'}
            {status?.statusSource ? ` (${status.statusSource})` : ''}
          </div>
        </div>

        <div className="rounded-lg border border-[#1E3A5F] bg-[#040D18] p-3">
          <div className="text-[11px] uppercase tracking-wider text-[#BDD0E2]">Thermal Roll Gauge</div>
          <div className="mt-1 text-sm font-bold text-[#F2F7FF]">
            {roll ? `${roll.remainingPct}% Remaining` : '100% Remaining'}
          </div>
          <div className="mt-1.5 h-1.5 w-full rounded-full bg-[#132A42] overflow-hidden">
            <div
              className={`h-full rounded-full ${roll?.lowWarning ? 'bg-[#EF4444]' : 'bg-[#1054AE]'}`}
              style={{ width: `${roll ? roll.remainingPct : 100}%` }}
            />
          </div>
          <div className="mt-1 text-[11px] text-[#BDD0E2]">
            {roll ? `${roll.metersPrinted}m / ${roll.totalMeters}m Printed` : '0m / 70m Printed'}
          </div>
        </div>

        <div className="rounded-lg border border-[#1E3A5F] bg-[#040D18] p-3">
          <div className="text-[11px] uppercase tracking-wider text-[#BDD0E2]">Spool &amp; Offline Audit</div>
          <div className="mt-1 text-sm font-bold text-[#F2F7FF]">
            {spoolCount} Spooled | {offlineAuditCount} Pending Sync
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            {spoolCount > 0 && (
              <button
                type="button"
                onClick={handleRetrySpool}
                className="text-[11px] font-semibold text-[#F2F7FF] underline"
              >
                Retry Spool
              </button>
            )}
            {offlineAuditCount > 0 && (
              <button
                type="button"
                onClick={handleFlushAudit}
                className="text-[11px] font-semibold text-[#F2F7FF] underline"
              >
                Sync Audit
              </button>
            )}
            {spoolCount === 0 && offlineAuditCount === 0 && (
              <span className="text-[11px] text-[#BDD0E2]">All Queues Clear</span>
            )}
          </div>
        </div>
      </div>

      {netDiag && (
        <div className="rounded-lg border border-[#445E77] bg-[#040D18] p-3 text-xs text-[#BDD0E2] space-y-1">
          <div className="font-semibold text-[#F2F7FF]">
            Network Diagnostic ({netDiag.platform || 'workstation'}): UDP 22222 {netDiag.udpBroadcastOk ? 'OK' : 'Blocked'}
            {netDiag.target ? ` | TCP 9100 ${netDiag.target.tcpReachable ? `OK (${netDiag.target.tcpLatencyMs}ms)` : 'Unreachable'}` : ''}
          </div>
          {netDiag.firewallHint && (
            <div className="text-[#EF4444]">{netDiag.firewallHint}</div>
          )}
        </div>
      )}

      {notice && (
        <div className="text-xs font-medium text-[#F2F7FF]">{notice}</div>
      )}
    </section>
  );
}
