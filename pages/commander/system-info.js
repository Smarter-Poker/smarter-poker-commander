/**
 * System Information Page
 * /commander/system-info
 * TC equivalent: "System Information" tile - version, diagnostics, Realtime probe, Display/Print fleet & Support Export
 */
import { useState, useEffect, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import Link from 'next/link';
import SEOHead from '../../src/components/seo/SEOHead';

const TestBatchReview = dynamic(() => import('../../src/components/commander/system/TestBatchReview'), { ssr: false });
const DeviceActions = dynamic(() => import('../../src/components/commander/system/DeviceActions'), { ssr: false });
const SystemSecurityOpsPanel = dynamic(
  () => import('../../src/components/commander/ops/SystemSecurityOpsPanel'),
  { ssr: false }
);
const GoLiveReadinessCard = dynamic(
  () => import('../../src/components/commander/system/GoLiveReadinessCard'),
  { ssr: false }
);
const SystemHealthOpsPanel = dynamic(
  () => import('../../src/components/commander/system/SystemHealthOpsPanel'),
  { ssr: false }
);
const DistributionHealthCard = dynamic(
  () => import('../../src/components/commander/DistributionHealthCard'),
  { ssr: false }
);
import {
  Server, Database, Wifi, Shield, Clock, RefreshCw, RotateCw,
  CheckCircle, XCircle, AlertTriangle, Loader2, HelpCircle, Activity,
  Users, Layout, Gamepad2, ExternalLink, Copy, Check, Monitor, Printer, Download,
  Cpu, HardDrive, ScanLine, Play,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch, commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { supabase } from '../../src/lib/supabase';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { apiData, apiFailed, apiError, asArray, asObject, isPlainObject } from '../../src/lib/commander/apiShape';
import {
  HARDWARE_CHECKUP_STEPS,
  evaluateHardwareCheckup,
} from '../../src/lib/commander/hardwareCheckup';
import { getOfflineQueueStats } from '../../src/lib/commander/offlineQueue';

/** One shape for the system-info answer, whatever the server sent. */
function normaliseInfo(json) {
  const d = apiData(json);
  const displaysObj = asObject(d.displays);
  const printObj = asObject(d.print_queue);
  return {
    ...d,
    counts: asObject(d.counts),
    health: asObject(d.health),
    recent_log: asArray(d.recent_log),
    venue: isPlainObject(d.venue) ? d.venue : null,
    displays: {
      total: Number(displaysObj.total) || 0,
      online: Number(displaysObj.online) || 0,
      offline: Number(displaysObj.offline) || 0,
      devices: asArray(displaysObj.devices),
    },
    print_queue: {
      pending: Number(printObj.pending) || 0,
      failed: Number(printObj.failed) || 0,
      last_printed_at: printObj.last_printed_at || null,
    },
  };
}

const HEALTH_LABELS = { api: 'API', database: 'Database', displays: 'Displays', print_queue: 'Print Queue' };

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

export default function SystemInfoPage() {
  useEffect(() => { busEmit.sessionStart('commander-system-info'); }, []);
  const router = useRouter();
  const [info, setInfo] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [staff, setStaff] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [loadError, setLoadError] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [copiedDiag, setCopiedDiag] = useState(false);
  const [diagNotice, setDiagNotice] = useState('');
  const [reloadingFleet, setReloadingFleet] = useState(false);
  const [fleetNotice, setFleetNotice] = useState(null);

  // Live Supabase Realtime WebSocket Probe
  const [realtimeProbe, setRealtimeProbe] = useState({
    status: 'checking', // 'checking' | 'healthy' | 'error'
    rttMs: null,
    detail: 'Testing WebSocket...',
  });

  // 5-Minute Room Hardware Checkup State
  const [checkupRunning, setCheckupRunning] = useState(false);
  const [checkupResults, setCheckupResults] = useState({});
  const [checkupRanOnce, setCheckupRanOnce] = useState(false);
  const [checkupCompletedAt, setCheckupCompletedAt] = useState('');

  const hardwareCheckup = evaluateHardwareCheckup(checkupResults);

  useEffect(() => {
    const stored = getStaffSession();
    if (!stored) {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
      return;
    }
    try {
      const s = JSON.parse(stored);
      if (!s.venue_id) {
        router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
        return;
      }
      setStaff(s);
      setVenueName(s.venue_name || '');
    } catch {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
  }, [router]);

  // P0 #1: Options object signature so AbortSignal is NEVER coerced to boolean showRefresh
  const fetchInfo = useCallback(async ({ showRefresh = false, signal } = {}) => {
    if (showRefresh) setRefreshing(true);
    try {
      const json = await commanderFetchJSON(
        '/api/commander/system-info',
        signal ? { signal } : {}
      );
      if (apiFailed(null, json) || !isPlainObject(json?.data)) {
        setInfo(null);
        setLoadError(apiError(null, json, 'System Information'));
      } else {
        setInfo(normaliseInfo(json));
        setLoadError('');
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      console.warn(err);
      setInfo(null);
      setLoadError(`Could Not Load System Information${err?.message ? `: ${err.message}` : ''}`);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  // P1 #1: Live Supabase Realtime WebSocket probe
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
    if (!staff) return undefined;
    const controller = new AbortController();
    fetchInfo({ showRefresh: false, signal: controller.signal });
    const cleanupRealtime = runRealtimeProbe();
    return () => {
      controller.abort();
      cleanupRealtime();
    };
  }, [staff, fetchInfo, runRealtimeProbe]);

  useCommanderSync(staff?.venue_id || '', () => fetchInfo({ showRefresh: false }), {
    entities: ['settings', 'displays', 'print_jobs'],
  });

  // Optional 30s auto-refresh
  useEffect(() => {
    if (!autoRefresh || !staff) return undefined;
    const id = setInterval(() => {
      fetchInfo({ showRefresh: true });
    }, 30000);
    return () => clearInterval(id);
  }, [autoRefresh, staff, fetchInfo]);

  // 5-Minute Room Hardware Checkup Runner (live /api/commander/health + IDB + WebUSB/NFC probes)
  const runHardwareCheckup = useCallback(async () => {
    setCheckupRunning(true);
    try {
      // 1. Live /api/commander/health latency probe
      let networkProbe = { ok: false, latencyMs: null, detail: 'Health Probe Failed' };
      try {
        const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const res = await commanderFetch('/api/commander/health');
        const elapsed = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0));
        const body = await res.json().catch(() => null);
        const healthy = Boolean(res?.ok) && body?.status !== 'degraded';
        networkProbe = {
          ok: healthy,
          latencyMs: elapsed,
          detail: healthy
            ? `${elapsed}ms API Latency · Service OK`
            : `Health Degraded (${elapsed}ms)`,
        };
      } catch {
        networkProbe = { ok: false, latencyMs: null, detail: 'Unable To Reach /api/commander/health' };
      }

      // 2. Wall Display & TV Sync probe from loaded fleet + realtime status
      const displayProbe = {
        totalDisplays: info?.displays?.total || 0,
        onlineCount: info?.displays?.online || 0,
        offlineCount: info?.displays?.offline || 0,
        realtimeStatus: realtimeProbe.status,
      };

      // 3. Thermal Printer capability probe (WebUSB / WebSerial / Browser Print)
      const hasNav = typeof navigator !== 'undefined';
      const hasWin = typeof window !== 'undefined';
      const printerProbe = {
        webUsb: hasNav && 'usb' in navigator,
        webSerial: hasNav && 'serial' in navigator,
        browserPrint: hasWin && typeof window.print === 'function',
      };

      // 4. ID Barcode & Web NFC Reader readiness probe
      const scannerProbe = {
        webNfc: hasWin && 'NDEFReader' in window,
        mediaDevices: hasNav && Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function'),
        hidReady: true,
      };

      // 5. Offline IndexedDB Queue & Local Persistence probe
      let idbProbe = { idbAvailable: false, localStorageAvailable: false, pendingCount: 0 };
      try {
        const stats = await getOfflineQueueStats();
        idbProbe = {
          idbAvailable: Boolean(stats?.idbAvailable),
          localStorageAvailable: Boolean(stats?.localStorageAvailable),
          pendingCount: Number(stats?.pendingCount) || 0,
        };
      } catch {
        idbProbe = {
          idbAvailable: hasWin && Boolean(window.indexedDB),
          localStorageAvailable: hasWin && Boolean(window.localStorage),
          pendingCount: 0,
        };
      }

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
      setCheckupRunning(false);
    }
  }, [info?.displays, realtimeProbe.status]);

  function buildSupportDiagnostics() {
    const isStandalone =
      typeof window !== 'undefined' &&
      (window.matchMedia?.('(display-mode: standalone)').matches || window.navigator?.standalone === true);
    return {
      generated_at: new Date().toISOString(),
      version: info?.version || 'unknown',
      commit_sha: info?.commit_sha || 'unknown',
      environment: info?.environment || 'unknown',
      venue_id: info?.venue?.id || staff?.venue_id || null,
      venue_name: info?.venue?.name || venueName || null,
      staff_role: staff?.role || 'unknown',
      health: info?.health || {},
      realtime_probe: realtimeProbe,
      hardware_checkup: hardwareCheckup,
      counts: info?.counts || {},
      displays: {
        total: info?.displays?.total || 0,
        online: info?.displays?.online || 0,
        offline: info?.displays?.offline || 0,
      },
      print_queue: info?.print_queue || {},
      client: typeof navigator !== 'undefined'
        ? {
            online: navigator.onLine,
            standalone_pwa: isStandalone,
            viewport: typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : null,
            user_agent: navigator.userAgent,
          }
        : null,
      recent_log: asArray(info?.recent_log).slice(0, 10).map((entry) => ({
        action: String(entry?.action || 'Unknown'),
        created_at: entry?.created_at || null,
      })),
    };
  }

  async function handleCopyDiagnostics() {
    try {
      const payload = JSON.stringify(buildSupportDiagnostics(), null, 2);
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
    const payload = JSON.stringify(buildSupportDiagnostics(), null, 2);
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

  async function handleRemoteReloadAll() {
    const vid = info?.venue?.id || staff?.venue_id;
    if (!vid) return;
    setReloadingFleet(true);
    setFleetNotice(null);
    try {
      const res = await commanderFetch('/api/commander/displays/takeover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: vid, action: 'reload_all' }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setFleetNotice({ type: 'error', text: apiError(res, json, 'Remote Fleet Reload') });
      } else {
        broadcastChange('displays');
        setFleetNotice({ type: 'success', text: 'Remote Reload Signal Sent To All Displays' });
        fetchInfo({ showRefresh: true });
      }
    } catch {
      setFleetNotice({ type: 'error', text: 'Network Error Sending Remote Reload Signal' });
    } finally {
      setReloadingFleet(false);
    }
  }

  function StatusBadge({ status }) {
    if (status === 'healthy') {
      return (
        <span className="flex items-center gap-1.5 text-[#5AA9FF] text-sm font-medium">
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
        <span className="flex items-center gap-1.5 text-[#86DAFF] text-sm font-medium">
          <Loader2 className="w-4 h-4 animate-spin" /> Checking
        </span>
      );
    }
    return (
      <span className="flex items-center gap-1.5 text-[#22D3EE] text-sm font-medium">
        <AlertTriangle className="w-4 h-4" /> Warning
      </span>
    );
  }

  return (
    <CommanderLayout title={`System Info | ${venueName || 'Commander'}`} backHref="/commander/dashboard?card=reports">
      <>
        <SEOHead
          title="Commander - System Info"
          description="Club Commander Poker Room Management Tool."
          noindex={true}
        />
        <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
          <PageBar
            title="System Information"
            summary="Version, Platform And Health Details For Your Commander Setup. Share This Page With Support When Something Is Not Working. Refresh Reloads The Latest Details."
            status={venueName}
            className="bg-[#0A1829] border-b border-[#445E77] sticky top-0 z-50 px-4 py-1.5"
            innerClassName="max-w-3xl mx-auto"
          >
            <div className="flex items-center gap-2 ml-auto">
              <button
                type="button"
                onClick={() => setAutoRefresh((v) => !v)}
                aria-pressed={autoRefresh}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                  autoRefresh
                    ? 'bg-[#0C55C0] border-[#38BDF8] text-white'
                    : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2] hover:text-white'
                }`}
              >
                {autoRefresh ? 'Auto 30s: On' : 'Auto 30s: Off'}
              </button>
              <button
                type="button"
                onClick={() => {
                  fetchInfo({ showRefresh: true });
                  runRealtimeProbe();
                }}
                disabled={refreshing}
                aria-label="Refresh"
                className="w-11 h-11 flex items-center justify-center hover:bg-[#132A42] rounded-lg"
              >
                <RefreshCw className={`w-5 h-5 text-[#BDD0E2] ${refreshing ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </PageBar>

          <main className="max-w-3xl mx-auto px-4 py-6 space-y-6">
            {loading ? (
              <div className="py-16 text-center">
                <Loader2 className="w-8 h-8 animate-spin text-[#86DAFF] mx-auto" />
              </div>
            ) : !info ? (
              <LoadError
                message={loadError || 'Could Not Load System Information'}
                onRetry={() => {
                  setLoading(true);
                  fetchInfo({ showRefresh: false });
                }}
              />
            ) : (
              <>
                {/* P1 #3: Support Diagnostics Export Bar */}
                <div className="bg-[#0A1829] rounded-2xl border border-[#445E77] p-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-white">Support Diagnostics Bundle</p>
                    <p className="text-xs text-[#BDD0E2]">
                      Redacted JSON Snapshot Of Version, SHA, Health Checks, And Hardware Fleet
                    </p>
                    {diagNotice && <p role="status" className="mt-1 text-xs font-semibold text-[#22D3EE]">{diagNotice}</p>}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleCopyDiagnostics}
                      className="px-3.5 py-2 rounded-lg bg-[#0C55C0] hover:bg-[#0A4AA8] text-white text-xs font-semibold flex items-center gap-1.5 transition-colors"
                    >
                      {copiedDiag ? <Check className="w-4 h-4 text-[#5AA9FF]" /> : <Copy className="w-4 h-4" />}
                      {copiedDiag ? 'Copied JSON' : 'Copy Support Diagnostics'}
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadDiagnostics}
                      aria-label="Download Diagnostics JSON"
                      className="px-3 py-2 rounded-lg bg-[#132A42] hover:bg-[#1B3753] border border-[#445E77] text-[#F2F7FF] text-xs font-semibold flex items-center gap-1.5 transition-colors"
                    >
                      <Download className="w-4 h-4" />
                      Export JSON
                    </button>
                  </div>
                </div>

                <GoLiveReadinessCard venueId={staff?.venue_id} />

                <SystemHealthOpsPanel venueId={staff?.venue_id} />

                {/* 5-Minute Room Hardware Checkup */}
                <section className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
                  <div className="p-4 border-b border-[#445E77] flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 bg-[#0C55C0]/15 border border-[#38BDF8]/30 rounded-lg flex items-center justify-center shrink-0">
                        <Cpu className="w-5 h-5 text-[#86DAFF]" />
                      </div>
                      <div>
                        <h2 className="font-semibold text-white">5-Minute Room Hardware Checkup</h2>
                        <p className="text-xs text-[#BDD0E2]">
                          Live Readiness Diagnostic Across Network, TVs, Thermal Printer, NFC/Barcode, And Offline Storage
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={runHardwareCheckup}
                      disabled={checkupRunning}
                      className="px-3.5 py-2 rounded-lg bg-[#0C55C0] hover:bg-[#1981EC] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 transition-colors"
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
                    </button>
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
                              ? 'bg-[#5AA9FF]/15 border-[#5AA9FF]/50 text-[#5AA9FF]'
                              : hardwareCheckup.status === 'degraded'
                                ? 'bg-[#22D3EE]/15 border-[#22D3EE]/50 text-[#22D3EE]'
                                : 'bg-[#2A0A0A] border-red-500/50 text-red-400'
                          }`}>
                            {hardwareCheckup.status === 'ready'
                              ? 'Room Ready'
                              : hardwareCheckup.status === 'degraded'
                                ? 'Degraded - Review Notes'
                                : 'Action Required'}
                          </span>
                        ) : (
                          <span className="px-3 py-1 rounded-full text-xs font-semibold bg-[#132A42] border border-[#445E77] text-[#86DAFF]">
                            Awaiting Run
                          </span>
                        )}
                        <span className="text-xs text-[#BDD0E2] tabular-nums">
                          {hardwareCheckup.passedCount} / {HARDWARE_CHECKUP_STEPS.length} Passed
                        </span>
                      </div>
                    </div>

                    <div className="w-full h-2 rounded-full bg-[#040D18] border border-[#132A42] overflow-hidden">
                      <div
                        className={`h-full transition-all duration-300 ${
                          !checkupRanOnce
                            ? 'bg-[#445E77]'
                            : hardwareCheckup.status === 'ready'
                              ? 'bg-[#0C55C0]'
                              : hardwareCheckup.status === 'degraded'
                                ? 'bg-[#22D3EE]'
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
                        ? 'bg-[#5AA9FF]/15 border-[#5AA9FF]/40 text-[#5AA9FF]'
                        : item.status === 'warn'
                          ? 'bg-[#22D3EE]/15 border-[#22D3EE]/40 text-[#22D3EE]'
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
                              <StepIcon className="w-5 h-5 text-[#86DAFF] shrink-0 mt-0.5" />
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
                              <span className="font-semibold text-[#22D3EE]">Remediation: </span>
                              {item.remediation}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>

                {/* Version & Platform */}
                <section className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
                  <div className="p-4 border-b border-[#445E77] flex items-center gap-3">
                    <div className="w-10 h-10 bg-[#0C55C0]/10 rounded-lg flex items-center justify-center">
                      <Server className="w-5 h-5 text-[#86DAFF]" />
                    </div>
                    <h2 className="font-semibold text-white">Platform &amp; Build</h2>
                  </div>
                  <div className="divide-y divide-[#445E77]">
                    <InfoRow label="Platform" value={info.platform || 'Club Commander Cloud'} />
                    <InfoRow label="Version" value={`v${info.version || '1.0.0'}`} mono />
                    <InfoRow label="Commit SHA" value={info.commit_sha || 'Local Build'} mono />
                    <InfoRow label="Build Date" value={safeFormatDate(info.build_date)} />
                    <InfoRow label="Environment" value={info.environment || 'production'} badge />
                    <InfoRow label="Server Time" value={safeFormatDateTime(info.server_time)} />
                    <InfoRow label="Availability" value={info.uptime_note || 'Cloud-Hosted'} />
                  </div>
                </section>

                {/* Venue */}
                {info.venue && (
                  <section className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
                    <div className="p-4 border-b border-[#445E77] flex items-center gap-3">
                      <div className="w-10 h-10 bg-[#5AA9FF]/10 rounded-lg flex items-center justify-center">
                        <Layout className="w-5 h-5 text-[#5AA9FF]" />
                      </div>
                      <h2 className="font-semibold text-white">Venue</h2>
                    </div>
                    <div className="divide-y divide-[#445E77]">
                      <InfoRow label="Name" value={info.venue.name} />
                      <InfoRow label="Venue ID" value={String(info.venue.id)} mono />
                      {info.venue.timezone && <InfoRow label="Timezone" value={info.venue.timezone} mono />}
                      <InfoRow label="Created" value={safeFormatDate(info.venue.created_at)} />
                    </div>
                  </section>
                )}

                {/* Health Checks + Live Realtime Probe */}
                <section className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
                  <div className="p-4 border-b border-[#445E77] flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 bg-[#22D3EE]/10 rounded-lg flex items-center justify-center">
                        <Activity className="w-5 h-5 text-[#22D3EE]" />
                      </div>
                      <h2 className="font-semibold text-white">Health Checks</h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => runRealtimeProbe()}
                      className="px-3 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#1B3753] text-xs font-medium text-[#86DAFF] transition-colors"
                    >
                      Re-Test Realtime
                    </button>
                  </div>
                  <div className="divide-y divide-[#445E77]">
                    {/* Live Client-Side Supabase Realtime WebSocket Probe */}
                    <div className="p-4 flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <Wifi className="w-5 h-5 text-[#86DAFF]" />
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
                        <Monitor className="w-5 h-5 text-[#86DAFF]" />
                      </div>
                      <div>
                        <h2 className="font-semibold text-white">Display Fleet &amp; Print Station</h2>
                        <p className="text-xs text-[#BDD0E2]">Live 2-Minute Heartbeat Status And Print Queue Health</p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleRemoteReloadAll}
                        disabled={reloadingFleet}
                        className="px-3 py-1.5 rounded-lg bg-[#0C55C0] hover:bg-[#1981EC] text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-50 transition-colors"
                      >
                        <RotateCw className={`w-3.5 h-3.5 ${reloadingFleet ? 'animate-spin' : ''}`} />
                        {reloadingFleet ? 'Reloading...' : 'Remote Reload All Displays'}
                      </button>
                      <Link
                        href="/commander/displays"
                        className="px-3 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#1B3753] text-xs font-medium text-[#86DAFF]"
                      >
                        Open Displays
                      </Link>
                      <Link
                        href="/commander/print-station"
                        className="px-3 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#1B3753] text-xs font-medium text-[#86DAFF]"
                      >
                        Open Print Station
                      </Link>
                    </div>
                  </div>
                  {fleetNotice && (
                    <div className={`px-4 py-2.5 text-xs font-semibold border-b ${
                      fleetNotice.type === 'success'
                        ? 'bg-[#5AA9FF]/15 border-[#5AA9FF]/40 text-[#5AA9FF]'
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
                        <button
                          type="button"
                          onClick={handleRemoteReloadAll}
                          disabled={reloadingFleet}
                          className="px-3 py-1.5 rounded-lg bg-[#EF4444] hover:bg-[#EF4444]/90 text-xs font-bold text-white flex items-center gap-1.5 disabled:opacity-50"
                        >
                          <RotateCw className={`w-3.5 h-3.5 ${reloadingFleet ? 'animate-spin' : ''}`} />
                          {reloadingFleet ? 'Sending Reload...' : 'Remote Reload All Displays'}
                        </button>
                      </div>
                      <div className="space-y-1.5">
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
                      <p className="text-2xl font-bold text-[#5AA9FF]">{info.displays.online}</p>
                      <p className="text-xs text-[#BDD0E2] mt-1">Displays Online</p>
                    </div>
                    <div className="bg-[#0A1829] p-4 text-center">
                      <p className={`text-2xl font-bold ${info.displays.offline > 0 ? 'text-[#EF4444]' : 'text-white'}`}>
                        {info.displays.offline}
                      </p>
                      <p className="text-xs text-[#BDD0E2] mt-1">Displays Offline</p>
                    </div>
                    <div className="bg-[#0A1829] p-4 text-center">
                      <p className="text-2xl font-bold text-[#86DAFF]">{info.print_queue.pending}</p>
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
                    <div className="divide-y divide-[#445E77] border-t border-[#445E77]">
                      {info.displays.devices.map((dev) => (
                        <div key={dev.id} className="px-4 py-2.5 flex items-center justify-between text-xs">
                          <span className="text-white font-medium">
                            {dev.device_name}{dev.table_number ? ` (Table ${dev.table_number})` : ''}
                          </span>
                          <div className="flex items-center gap-3">
                            <span className="text-[#9FB3C8]">
                              {dev.last_heartbeat ? safeFormatDateTime(dev.last_heartbeat, { hour: 'numeric', minute: '2-digit' }) : 'Never Seen'}
                            </span>
                            <span className={dev.online ? 'text-[#5AA9FF] font-semibold' : 'text-[#EF4444] font-semibold'}>
                              {dev.online ? 'Online' : 'Offline'}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* Resource Counts (clean gap-px separator grid) */}
                <section className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
                  <div className="p-4 border-b border-[#445E77] flex items-center gap-3">
                    <div className="w-10 h-10 bg-[#5AA9FF]/10 rounded-lg flex items-center justify-center">
                      <Gamepad2 className="w-5 h-5 text-[#5AA9FF]" />
                    </div>
                    <h2 className="font-semibold text-white">Resources</h2>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-[#445E77]">
                    {[
                      { label: 'Tables', value: info.counts.tables ?? 0 },
                      { label: 'Active Staff', value: info.counts.active_staff ?? 0 },
                      { label: 'Active Games', value: info.counts.active_games ?? 0 },
                      { label: 'Members', value: info.counts.total_members ?? 0 },
                    ].map((item) => (
                      <div key={item.label} className="bg-[#0A1829] p-4 text-center">
                        <p className="text-2xl font-bold text-white">{item.value}</p>
                        <p className="text-xs text-[#BDD0E2] uppercase mt-1">{item.label}</p>
                      </div>
                    ))}
                  </div>
                </section>

                {/* Recent System Log (P0 #4: null-safe action & timestamp formatting) */}
                {info.recent_log.length > 0 && (
                  <section className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
                    <div className="p-4 border-b border-[#445E77] flex items-center gap-3">
                      <div className="w-10 h-10 bg-[#EF4444]/10 rounded-lg flex items-center justify-center">
                        <Clock className="w-5 h-5 text-[#EF4444]" />
                      </div>
                      <h2 className="font-semibold text-white">Recent System Log</h2>
                    </div>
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
                  </section>
                )}

                {/* Self-Serve Distribution Health, Atomic Sync & Fill-This-Table Broadcast */}
                <DistributionHealthCard />

                {/* First-Party Telemetry, Daily Regulatory Packet ZIP & Device Kill Switch */}
                <SystemSecurityOpsPanel />

                {/* Support */}
                <section className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
                  <div className="p-4 border-b border-[#445E77] flex items-center gap-3">
                    <div className="w-10 h-10 bg-[#5AA9FF]/10 rounded-lg flex items-center justify-center">
                      <HelpCircle className="w-5 h-5 text-[#5AA9FF]" />
                    </div>
                    <h2 className="font-semibold text-white">Support &amp; Troubleshooting</h2>
                  </div>
                  <div className="divide-y divide-[#445E77]">
                    <Link
                      href="/commander/docs/troubleshooting"
                      className="p-4 flex items-center justify-between hover:bg-[#040D18] transition-colors"
                    >
                      <span className="text-sm text-white">Troubleshooting Guide</span>
                      <ExternalLink className="w-4 h-4 text-[#86DAFF]" />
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
                </section>
              </>
            )}
            {/* Device and owner tools sit below the room's health, and still show when it cannot load. */}
            {staff && <DeviceActions key={staff.venue_id} venueName={venueName} />}
            {staff?.role === 'owner' && <TestBatchReview key={'batch-' + staff.venue_id} staff={staff} />}
          </main>
        </div>
      </>
    </CommanderLayout>
  );
}

function InfoRow({ label, value, badge, mono }) {
  return (
    <div className="p-4 flex items-center justify-between gap-4">
      <span className="text-sm text-[#BDD0E2]">{label}</span>
      {badge ? (
        <span className="px-2.5 py-1 rounded-full text-xs font-medium bg-[#5AA9FF]/10 text-[#5AA9FF] uppercase">
          {value}
        </span>
      ) : (
        <span className={`text-sm text-white ${mono ? 'font-mono' : ''}`}>{value}</span>
      )}
    </div>
  );
}
