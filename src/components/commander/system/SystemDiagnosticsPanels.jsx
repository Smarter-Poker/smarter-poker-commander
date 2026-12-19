/**
 * Lazy-loaded Diagnostics Panels for /commander/system-info
 *
 * Extracted from pages/commander/system-info.js so First Load JS stays lean:
 *  - 5-Minute Room Hardware Checkup (dynamic offlineQueue import)
 *  - Health Checks + Live Supabase Realtime WebSocket Probe
 *  - Display Fleet & Print Station Queue + Remote Fleet Reload
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Link from 'next/link';
import {
  Server, Database, Wifi, Shield, RotateCw,
  CheckCircle, XCircle, AlertTriangle, Loader2, Activity,
  Monitor, Printer, Cpu, HardDrive, ScanLine, Play,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { supabase } from '../../../lib/supabase';
import { SatinButton } from '../shared/Satin';
import { apiError, readJson } from '../../../lib/commander/apiShape';
import {
  HARDWARE_CHECKUP_STEPS,
  evaluateHardwareCheckup,
} from '../../../lib/commander/hardwareCheckup';
import {
  THEME_CHANGE_EVENT,
  clearStoredThemeOverride,
  getThemeDiagnosticsSnapshot,
  syncCurrentDocumentTheme,
} from '@smarter-poker/commander-shared/lib/commander/themeMode';

const HEALTH_LABELS = { api: 'API', database: 'Database', displays: 'Displays', print_queue: 'Print Queue' };

function safeFormatDateTime(raw, options) {
  if (!raw) return 'Unavailable';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return 'Unavailable';
  return d.toLocaleString('en-US', options);
}

function formatOfflineDuration(lastHeartbeat, serverTime) {
  if (!lastHeartbeat) return 'No Heartbeat Recorded';
  const hbMs = new Date(lastHeartbeat).getTime();
  const refMs = serverTime ? new Date(serverTime).getTime() : NaN;
  if (!Number.isFinite(hbMs) || !Number.isFinite(refMs)) return 'Offline Over 2 Min';
  const diffMin = Math.max(2, Math.floor((refMs - hbMs) / 60000));
  if (diffMin >= 60) {
    const hrs = Math.floor(diffMin / 60);
    const remMin = diffMin % 60;
    return `Offline ${hrs}h ${remMin}m`;
  }
  return `Offline ${diffMin} Min`;
}

function StatusBadge({ status }) {
  if (status === 'healthy') {
    return (
      <span className="flex items-center gap-1.5 text-[#F2F7FF] text-sm font-medium">
        <CheckCircle className="w-4 h-4" /> Healthy
      </span>
    );
  }
  if (status === 'error') {
    return (
      <span className="flex items-center gap-1.5 text-[#EF4444] text-sm font-medium">
        <XCircle className="w-4 h-4" /> Error
      </span>
    );
  }
  if (status === 'checking') {
    return (
      <span className="flex items-center gap-1.5 text-[#F2F7FF] text-sm font-medium">
        <Loader2 className="w-4 h-4 animate-spin" /> Checking
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1.5 text-[#F2F7FF] text-sm font-medium">
      <AlertTriangle className="w-4 h-4" /> Warning
    </span>
  );
}

export default function SystemDiagnosticsPanels({
  info,
  venueId,
  realtimeProbeSeq = 0,
  onRealtimeProbeChange,
  onHardwareCheckupChange,
  onRefreshInfo,
  children,
}) {
  const [reloadingFleet, setReloadingFleet] = useState(false);
  const [fleetNotice, setFleetNotice] = useState(null);
  const [themeDiag, setThemeDiag] = useState(null);
  const reloadingFleetRef = useRef(false);
  const checkupAbortRef = useRef(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    const refreshDiag = () => setThemeDiag(getThemeDiagnosticsSnapshot('/commander/system-info'));
    refreshDiag();
    window.addEventListener(THEME_CHANGE_EVENT, refreshDiag);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, refreshDiag);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      checkupAbortRef.current?.abort();
    };
  }, []);

  // Live Supabase Realtime WebSocket Probe
  const [realtimeProbe, setRealtimeProbe] = useState({
    status: 'checking',
    rttMs: null,
    detail: 'Testing WebSocket...',
  });

  // 5-Minute Room Hardware Checkup State
  const [checkupRunning, setCheckupRunning] = useState(false);
  const [checkupResults, setCheckupResults] = useState({});
  const [checkupRanOnce, setCheckupRanOnce] = useState(false);
  const [checkupCompletedAt, setCheckupCompletedAt] = useState('');

  const hardwareCheckup = useMemo(
    () => evaluateHardwareCheckup(checkupResults),
    [checkupResults]
  );

  useEffect(() => {
    onRealtimeProbeChange?.(realtimeProbe);
  }, [realtimeProbe, onRealtimeProbeChange]);

  useEffect(() => {
    onHardwareCheckupChange?.(hardwareCheckup);
  }, [hardwareCheckup, onHardwareCheckupChange]);

  const runRealtimeProbe = useCallback(() => {
    if (typeof window === 'undefined' || !supabase?.channel) {
      setRealtimeProbe({ status: 'warning', rttMs: null, detail: 'Realtime Client Unavailable' });
      return () => {};
    }
    setRealtimeProbe({ status: 'checking', rttMs: null, detail: 'Connecting WebSocket...' });
    const startedAt = performance.now();
    const channelName = `cmd-health-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    let settled = false;
    const ch = supabase.channel(channelName);

    const timeoutId = setTimeout(() => {
      if (settled) return;
      settled = true;
      setRealtimeProbe({
        status: 'error',
        rttMs: null,
        detail: 'WebSocket Timeout (Check Firewall)',
      });
      try { supabase.removeChannel(ch); } catch { /* ignore */ }
    }, 8000);

    ch.subscribe((status) => {
      if (settled) return;
      if (status === 'SUBSCRIBED') {
        settled = true;
        clearTimeout(timeoutId);
        const rtt = Math.max(1, Math.round(performance.now() - startedAt));
        setRealtimeProbe({
          status: 'healthy',
          rttMs: rtt,
          detail: `Connected (${rtt}ms RTT)`,
        });
        try { supabase.removeChannel(ch); } catch { /* ignore */ }
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        settled = true;
        clearTimeout(timeoutId);
        setRealtimeProbe({
          status: 'error',
          rttMs: null,
          detail: `Realtime Status: ${status}`,
        });
        try { supabase.removeChannel(ch); } catch { /* ignore */ }
      }
    });

    return () => {
      settled = true;
      clearTimeout(timeoutId);
      try { supabase.removeChannel(ch); } catch { /* ignore */ }
    };
  }, []);

  useEffect(() => {
    const cleanup = runRealtimeProbe();
    return () => {
      if (typeof cleanup === 'function') cleanup();
    };
  }, [runRealtimeProbe, realtimeProbeSeq]);

  // Read-only checkup: observed service/device status and browser capabilities.
  const runHardwareCheckup = useCallback(async () => {
    checkupAbortRef.current?.abort();
    const controller = new AbortController();
    checkupAbortRef.current = controller;
    const { signal } = controller;
    setCheckupRunning(true);
    try {
      // 1. Live /api/commander/health latency probe
      let networkProbe = { ok: false, latencyMs: null, detail: 'Health Probe Failed' };
      try {
        const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const res = await commanderFetch('/api/commander/health', { signal });
        const elapsed = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0));
        const body = await readJson(res);
        if (signal.aborted) return;
        const healthy = Boolean(res?.ok) && body?.status !== 'degraded';
        networkProbe = {
          ok: healthy,
          latencyMs: elapsed,
          detail: healthy
            ? `${elapsed}ms API Latency · Service OK`
            : `Health Degraded (${elapsed}ms)`,
        };
      } catch (err) {
        if (err?.name === 'AbortError' || signal.aborted) return;
        networkProbe = { ok: false, latencyMs: null, detail: 'Unable To Reach /api/commander/health' };
      }

      // 2. Wall Display & TV Sync probe from loaded fleet + realtime status
      const displayProbe = {
        totalDisplays: info?.displays?.total || 0,
        onlineCount: info?.displays?.online || 0,
        offlineCount: info?.displays?.offline || 0,
        realtimeStatus: realtimeProbe.status,
      };

      // 3. Existing printer connection and API support. Never connect or print.
      const hasNav = typeof navigator !== 'undefined';
      const hasWin = typeof window !== 'undefined';
      const printerProbe = {
        webUsb: hasNav && 'usb' in navigator,
        webSerial: hasNav && 'serial' in navigator,
        browserPrint: hasWin && typeof window.print === 'function',
      };
      try {
        const { isThermalPrinterConnected } = await import('../../../lib/commander/escposPrinter');
        printerProbe.connected = isThermalPrinterConnected() === true;
      } catch {
        printerProbe.probeError = true;
      }

      // 4. API support cannot establish a scanner connection or a successful scan.
      const scannerProbe = {
        webNfc: hasWin && 'NDEFReader' in window,
        mediaDevices: hasNav && Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function'),
        keyboardInput: hasWin && typeof window.addEventListener === 'function',
      };

      // 5. Offline IndexedDB Queue & Local Persistence probe (lazy-loaded on demand)
      let idbProbe = { idbAvailable: false, localStorageAvailable: false, pendingCount: 0 };
      try {
        const { getOfflineQueueStats } = await import('../../../lib/commander/offlineQueue');
        const stats = await getOfflineQueueStats({ readOnly: true });
        idbProbe = {
          idbAvailable: Boolean(stats?.idbAvailable),
          localStorageAvailable: Boolean(stats?.localStorageAvailable),
          pendingCount: Number(stats?.pendingCount) || 0,
        };
      } catch {
        idbProbe = { probeError: true };
      }

      if (signal.aborted || !mountedRef.current) return;
      setCheckupResults({
        network_realtime: networkProbe,
        display_tv_sync: displayProbe,
        thermal_printer: printerProbe,
        barcode_nfc_scanner: scannerProbe,
        offline_idb_storage: idbProbe,
      });
      setCheckupRanOnce(true);
      setCheckupCompletedAt(
        new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' })
      );
    } finally {
      if (!signal.aborted && mountedRef.current) setCheckupRunning(false);
    }
  }, [info?.displays, realtimeProbe.status]);

  async function handleRemoteReloadAll() {
    const vid = info?.venue?.id || venueId;
    if (!vid || reloadingFleet || reloadingFleetRef.current) return;
    reloadingFleetRef.current = true;
    setReloadingFleet(true);
    setFleetNotice(null);
    try {
      const res = await commanderFetch('/api/commander/displays/takeover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: vid, action: 'reload_all' }),
      });
      const json = await readJson(res);
      if (!mountedRef.current) return;
      if (!res.ok || !json?.success) {
        setFleetNotice({ type: 'error', text: apiError(res, json, 'Remote Fleet Reload') });
      } else {
        broadcastChange('displays');
        setFleetNotice({ type: 'success', text: 'Remote Reload Signal Sent To All Displays' });
        onRefreshInfo?.();
      }
    } catch {
      if (mountedRef.current) setFleetNotice({ type: 'error', text: 'Network Error Sending Remote Reload Signal' });
    } finally {
      reloadingFleetRef.current = false;
      if (mountedRef.current) setReloadingFleet(false);
    }
  }

  return (
    <>
      {/* 5-Minute Room Hardware Checkup */}
      <section className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
        <div className="p-4 border-b border-[#445E77] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-[#0C55C0]/15 border border-[#1054AE]/30 rounded-lg flex items-center justify-center shrink-0">
              <Cpu className="w-5 h-5 text-[#F2F7FF]" />
            </div>
            <div>
              <h2 className="font-semibold text-white">5-Minute Room Hardware Checkup</h2>
              <p className="text-xs text-[#BDD0E2]">
                Observed Connections And Browser Capabilities Across Network, TVs, Printing, Scanning, And Storage
              </p>
            </div>
          </div>
          <SatinButton
            variant="primary"
            size="sm"
            onClick={runHardwareCheckup}
            disabled={checkupRunning}
            className="min-h-[44px] px-3.5 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            {checkupRunning ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5" />
            )}
            {checkupRunning
              ? 'Running Checkup...'
              : checkupRanOnce
                ? 'Re-Run Hardware Checkup'
                : 'Run 5-Minute Checkup'}
          </SatinButton>
        </div>

        {/* Readiness Score Summary Bar */}
        <div className="p-4 bg-[#0D192E] border-b border-[#445E77] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-baseline gap-2.5">
              <span className="text-3xl font-bold tabular-nums text-white">
                {checkupRanOnce ? hardwareCheckup.readinessScore : '--'}
              </span>
              <span className="text-xs font-semibold text-[#7F97B0] uppercase tracking-wider">
                / 100 Readiness Score
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {checkupRanOnce ? (
                <span className={`px-3 py-1 rounded-full text-xs font-bold border ${
                  hardwareCheckup.status === 'ready'
                    ? 'bg-[#1054AE]/15 border-[#1054AE]/50 text-[#F2F7FF]'
                    : hardwareCheckup.status === 'degraded'
                      ? 'bg-[#1054AE]/15 border-[#1054AE]/50 text-[#F2F7FF]'
                      : 'bg-[#2A0A0A] border-red-500/50 text-red-400'
                }`}>
                  {hardwareCheckup.status === 'ready'
                    ? 'Checks Passed'
                    : hardwareCheckup.status === 'degraded'
                      ? 'Degraded - Review Notes'
                      : 'Action Required'}
                </span>
              ) : (
                <span className="px-3 py-1 rounded-full text-xs font-semibold bg-[#132A42] border border-[#445E77] text-[#F2F7FF]">
                  Awaiting Run
                </span>
              )}
              <span className="text-xs text-[#BDD0E2] tabular-nums">
                {hardwareCheckup.passedCount} / {HARDWARE_CHECKUP_STEPS.length} Passed
              </span>
            </div>
          </div>

          <p className="text-xs text-[#BDD0E2]">
            Test Prints, Successful Scans, And Persistent Offline Writes Require Separate Verification.
          </p>

          <div className="w-full h-2 rounded-full bg-[#040D18] border border-[#132A42] overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${
                !checkupRanOnce
                  ? 'bg-[#445E77]'
                  : hardwareCheckup.status === 'ready'
                    ? 'bg-[#0C55C0]'
                    : hardwareCheckup.status === 'degraded'
                      ? 'bg-[#1054AE]'
                      : 'bg-red-500'
              }`}
              style={{ width: `${checkupRanOnce ? hardwareCheckup.readinessScore : 0}%` }}
            />
          </div>

          {checkupCompletedAt && (
            <p className="text-xs text-[#7F97B0]">
              Last Checked At {checkupCompletedAt}
            </p>
          )}
        </div>

        {/* Individual 5 Hardware Checkup Steps */}
        <div className="divide-y divide-[#445E77]">
          {hardwareCheckup.items.map((item) => {
            const StepIcon = item.id === 'network_realtime'
              ? Wifi
              : item.id === 'display_tv_sync'
                ? Monitor
                : item.id === 'thermal_printer'
                  ? Printer
                  : item.id === 'barcode_nfc_scanner'
                    ? ScanLine
                    : HardDrive;

            const badgeCls = item.status === 'pass'
              ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
              : item.status === 'warn'
                ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                : item.status === 'fail'
                  ? 'bg-[#2A0A0A] border-red-500/40 text-red-400'
                  : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]';

            const statusText = item.status === 'pass'
              ? 'Pass'
              : item.status === 'warn'
                ? 'Advisory'
                : item.status === 'fail'
                  ? 'Action Required'
                  : 'Pending';

            return (
              <div key={item.id} className="p-4 space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <StepIcon className="w-5 h-5 text-[#F2F7FF] shrink-0 mt-0.5" />
                    <div>
                      <p className="text-sm font-semibold text-white">{item.title}</p>
                      <p className="text-xs text-[#BDD0E2] mt-0.5">{item.detail}</p>
                    </div>
                  </div>
                  <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold border shrink-0 ${badgeCls}`}>
                    {statusText}
                  </span>
                </div>
                {checkupRanOnce && item.remediation && (
                  <div className="ml-8 rounded-lg bg-[#040D18] border border-[#132A42] px-3 py-2 text-xs text-[#BDD0E2]">
                    <span className="font-semibold text-[#F2F7FF]">Remediation: </span>
                    {item.remediation}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {children}

      {/* Health Checks + Live Realtime Probe */}
      <section className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
        <div className="p-4 border-b border-[#445E77] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-[#1054AE]/10 rounded-lg flex items-center justify-center">
              <Activity className="w-5 h-5 text-[#F2F7FF]" />
            </div>
            <h2 className="font-semibold text-white">Health Checks</h2>
          </div>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => runRealtimeProbe()}
            className="min-h-[44px] px-3 text-xs font-medium text-[#F2F7FF]"
          >
            Re-Test Realtime
          </SatinButton>
        </div>
        <div className="divide-y divide-[#445E77]">
          {/* Live Client-Side Supabase Realtime WebSocket Probe */}
          <div className="p-4 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <Wifi className="w-5 h-5 text-[#F2F7FF]" />
              <div>
                <p className="font-medium text-white">Supabase Realtime WebSocket</p>
                <p className="text-xs text-[#BDD0E2]">{realtimeProbe.detail}</p>
              </div>
            </div>
            <StatusBadge status={realtimeProbe.status} />
          </div>

          {Object.entries(info.health || {}).map(([key, check]) => (
            <div key={key} className="p-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                {key === 'database' && <Database className="w-5 h-5 text-[#BDD0E2]" />}
                {key === 'api' && <Server className="w-5 h-5 text-[#BDD0E2]" />}
                {key === 'displays' && <Monitor className="w-5 h-5 text-[#BDD0E2]" />}
                {key === 'print_queue' && <Printer className="w-5 h-5 text-[#BDD0E2]" />}
                {!['database', 'api', 'displays', 'print_queue'].includes(key) && (
                  <Shield className="w-5 h-5 text-[#BDD0E2]" />
                )}
                <div>
                  <p className="font-medium text-white capitalize">{HEALTH_LABELS[key] || key.replace(/_/g, ' ')}</p>
                  {check?.latency_ms > 0 && (
                    <p className="text-xs text-[#BDD0E2]">{check.latency_ms}ms Latency</p>
                  )}
                  {check?.detail && (
                    <p className="text-xs text-[#BDD0E2]">{check.detail}</p>
                  )}
                  {check?.error && (
                    <p className="text-xs text-[#EF4444]">{check.error}</p>
                  )}
                </div>
              </div>
              <StatusBadge status={check?.status} />
            </div>
          ))}
        </div>
      </section>

      {/* P1 #2: Tablet / TV Display Fleet & Print Station Queue */}
      <section className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
        <div className="p-4 border-b border-[#445E77] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-[#0C55C0]/10 rounded-lg flex items-center justify-center">
              <Monitor className="w-5 h-5 text-[#F2F7FF]" />
            </div>
            <div>
              <h2 className="font-semibold text-white">Display Fleet &amp; Print Station</h2>
              <p className="text-xs text-[#BDD0E2]">Live 2-Minute Heartbeat Status And Print Queue Health</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SatinButton
              variant="primary"
              size="sm"
              onClick={handleRemoteReloadAll}
              disabled={reloadingFleet}
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              <RotateCw className={`w-3.5 h-3.5 ${reloadingFleet ? 'animate-spin' : ''}`} />
              {reloadingFleet ? 'Reloading...' : 'Remote Reload All Displays'}
            </SatinButton>
            <Link
              href="/commander/displays"
              className="px-3 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#1B3753] text-xs font-medium text-[#F2F7FF]"
            >
              Open Displays
            </Link>
            <Link
              href="/commander/print-station"
              className="px-3 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#1B3753] text-xs font-medium text-[#F2F7FF]"
            >
              Open Print Station
            </Link>
          </div>
        </div>
        {fleetNotice && (
          <div className={`px-4 py-2.5 text-xs font-semibold border-b ${
            fleetNotice.type === 'success'
              ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
              : 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
          }`}>
            {fleetNotice.text}
          </div>
        )}
        {(info.displays.offline > 0 || info.displays.devices.some((dev) => !dev.online)) && (
          <div
            role="alert"
            className="p-4 bg-[#EF4444]/10 border-b border-[#EF4444]/40 space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="w-5 h-5 text-[#EF4444] shrink-0" />
                <div>
                  <p className="text-sm font-bold text-[#F2F7FF]">
                    Offline Fleet Watchdog Alert
                  </p>
                  <p className="text-xs text-[#BDD0E2]">
                    {info.displays.offline || info.displays.devices.filter((dev) => !dev.online).length}{' '}
                    Display Or Kiosk Offline For More Than 2 Minutes
                  </p>
                </div>
              </div>
              <SatinButton
                variant="danger"
                size="sm"
                onClick={handleRemoteReloadAll}
                disabled={reloadingFleet}
                className="min-h-[44px] px-3 text-xs font-bold flex items-center gap-1.5"
              >
                <RotateCw className={`w-3.5 h-3.5 ${reloadingFleet ? 'animate-spin' : ''}`} />
                {reloadingFleet ? 'Sending Reload...' : 'Remote Reload All Displays'}
              </SatinButton>
            </div>
            <div className="max-h-80 overflow-y-auto space-y-1.5">
              {info.displays.devices
                .filter((dev) => !dev.online)
                .map((dev) => (
                  <div
                    key={`offline-${dev.id}`}
                    className="px-3 py-2 rounded-lg bg-[#040D18]/80 border border-[#EF4444]/35 flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="font-semibold text-[#F2F7FF]">
                      {dev.device_name}{dev.table_number ? ` (Table ${dev.table_number})` : ''}
                    </span>
                    <span className="font-semibold text-[#EF4444]">
                      {formatOfflineDuration(dev.last_heartbeat, info.server_time)}
                    </span>
                  </div>
                ))}
            </div>
          </div>
        )}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-[#445E77]">
          <div className="bg-[#0A1829] p-4 text-center">
            <p className="text-2xl font-bold text-[#F2F7FF]">{info.displays.online}</p>
            <p className="text-xs text-[#BDD0E2] mt-1">Displays Online</p>
          </div>
          <div className="bg-[#0A1829] p-4 text-center">
            <p className={`text-2xl font-bold ${info.displays.offline > 0 ? 'text-[#EF4444]' : 'text-white'}`}>
              {info.displays.offline}
            </p>
            <p className="text-xs text-[#BDD0E2] mt-1">Displays Offline</p>
          </div>
          <div className="bg-[#0A1829] p-4 text-center">
            <p className="text-2xl font-bold text-[#F2F7FF]">{info.print_queue.pending ?? 'Unavailable'}</p>
            <p className="text-xs text-[#BDD0E2] mt-1">Pending Prints</p>
          </div>
          <div className="bg-[#0A1829] p-4 text-center">
            <p className={`text-2xl font-bold ${info.print_queue.failed > 0 ? 'text-[#EF4444]' : 'text-white'}`}>
              {info.print_queue.failed}
            </p>
            <p className="text-xs text-[#BDD0E2] mt-1">Failed Prints</p>
          </div>
        </div>
        {info.displays.devices.length > 0 && (
          <div className="max-h-96 overflow-y-auto divide-y divide-[#445E77] border-t border-[#445E77]">
            {info.displays.devices.map((dev) => (
              <div key={dev.id} className="px-4 py-2.5 flex items-center justify-between text-xs">
                <span className="text-white font-medium">
                  {dev.device_name}{dev.table_number ? ` (Table ${dev.table_number})` : ''}
                </span>
                <div className="flex items-center gap-3">
                  <span className="text-[#9FB3C8]">
                    {dev.last_heartbeat ? safeFormatDateTime(dev.last_heartbeat, { hour: 'numeric', minute: '2-digit' }) : 'Never Seen'}
                  </span>
                  <span className={dev.online ? 'text-[#F2F7FF] font-semibold' : 'text-[#EF4444] font-semibold'}>
                    {dev.online ? 'Online' : 'Offline'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {themeDiag && (
        <section className="cmd-panel overflow-hidden" data-theme-diagnostics="">
          <div className="p-4 border-b border-[#445E77] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Monitor className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
              <h2 className="font-semibold text-white">Appearance &amp; Theme Diagnostics</h2>
            </div>
            {themeDiag.hasExplicitOverride && (
              <SatinButton
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  clearStoredThemeOverride();
                  syncCurrentDocumentTheme();
                  setThemeDiag(getThemeDiagnosticsSnapshot('/commander/system-info'));
                }}
                className="min-h-[44px] sm:min-h-[38px] px-3 text-xs font-semibold"
              >
                Reset Device To Room Default
              </SatinButton>
            )}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-[#445E77]">
            <div className="bg-[#0A1829] p-3.5 text-center">
              <p className="text-sm font-bold text-[#F2F7FF] uppercase">{themeDiag.effectiveTheme}</p>
              <p className="text-xs text-[#BDD0E2] mt-1">Active Surface</p>
            </div>
            <div className="bg-[#0A1829] p-3.5 text-center">
              <p className="text-sm font-bold text-[#F2F7FF] uppercase">{themeDiag.storedOverride || 'Room Default'}</p>
              <p className="text-xs text-[#BDD0E2] mt-1">Device Override</p>
            </div>
            <div className="bg-[#0A1829] p-3.5 text-center">
              <p className="text-sm font-bold text-[#F2F7FF]">
                {themeDiag.highContrast ? 'High Contrast' : themeDiag.nightDim ? 'Night Shift Dim' : 'Standard'}
              </p>
              <p className="text-xs text-[#BDD0E2] mt-1">Comfort Profile</p>
            </div>
            <div className="bg-[#0A1829] p-3.5 text-center">
              <p className="text-sm font-bold text-[#F2F7FF] truncate">
                {themeDiag.autoScheduleEnabled
                  ? (themeDiag.timeZone ? `Auto Schedule (${themeDiag.timeZone})` : 'Auto Schedule')
                  : `Room ${themeDiag.venueDefault}`}
              </p>
              <p className="text-xs text-[#BDD0E2] mt-1">Venue Policy</p>
            </div>
          </div>
        </section>
      )}
    </>
  );
}
