/**
 * System Information Page
 * /commander/system-info
 * TC equivalent: "System Information" tile - version, diagnostics, Realtime probe, Display/Print fleet & Support Export
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';

const TestBatchReview = dynamic(() => import('../../src/components/commander/system/TestBatchReview'), { ssr: false });
const DeviceActions = dynamic(() => import('../../src/components/commander/system/DeviceActions'), { ssr: false });
const VenueScannerHealthDashboard = dynamic(
  () => import('../../src/components/commander/settings/VenueScannerHealthDashboard'),
  { ssr: false }
);
const SystemInfoDetails = dynamic(
  () => import('../../src/components/commander/system/SystemInfoDetails'),
  {
    ssr: false,
    loading: ({ error, retry }) => error
      ? <LoadError message="Could Not Load System Information" onRetry={retry} />
      : <div className="py-16 text-center"><Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF] mx-auto" /></div>,
  }
);
import { RefreshCw, Loader2 } from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace from '../../src/components/commander/shared/CobaltWorkspace';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import { useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip } from '../../src/components/commander/shared/Satin';
import { apiData, apiFailed, apiError, asArray, asObject, isPlainObject } from '../../src/lib/commander/apiShape';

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
      pending: printObj.pending == null ? null : Number(printObj.pending) || 0,
      failed: Number(printObj.failed) || 0,
      last_printed_at: printObj.last_printed_at || null,
    },
  };
}

const DEFAULT_CHECKUP_SNAPSHOT = {
  status: 'pending',
  readinessScore: 0,
  passedCount: 0,
  failedCount: 0,
  warnedCount: 0,
  items: [],
};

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
  const [realtimeProbeSeq, setRealtimeProbeSeq] = useState(0);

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

  const runRealtimeProbe = useCallback(() => {
    setRealtimeProbeSeq((n) => n + 1);
  }, []);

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
      if (signal?.aborted) return;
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
      if (!signal?.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!staff) return undefined;
    const controller = new AbortController();
    fetchInfo({ showRefresh: false, signal: controller.signal });
    return () => {
      controller.abort();
    };
  }, [staff, fetchInfo]);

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
      realtime_probe: realtimeProbeRef.current,
      hardware_checkup: hardwareCheckupRef.current,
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

  return (
    <CommanderLayout title={`System Info | ${venueName || 'Commander'}`} backHref="/commander/dashboard?card=reports">
      <CobaltWorkspace section="reports">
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
            className="bg-[#0A1829] border-b border-[#445E77] sticky top-0 z-30 px-4 py-1.5"
            innerClassName="max-w-7xl mx-auto"
          >
            <div className="flex items-center gap-2 ml-auto">
              <SatinChip
                selected={autoRefresh}
                onClick={() => setAutoRefresh((v) => !v)}
                aria-pressed={autoRefresh}
                className="min-h-[44px] px-3 text-xs font-semibold"
              >
                {autoRefresh ? 'Auto 30s: On' : 'Auto 30s: Off'}
              </SatinChip>
              <SatinButton
                variant="ghost"
                size="sm"
                onClick={() => {
                  fetchInfo({ showRefresh: true });
                  runRealtimeProbe();
                }}
                disabled={refreshing}
                aria-label="Refresh"
                className="w-11 h-11 min-w-[44px] min-h-[44px] p-0 flex items-center justify-center"
              >
                <RefreshCw className={`w-5 h-5 text-[#BDD0E2] ${refreshing ? 'animate-spin' : ''}`} />
              </SatinButton>
            </div>
          </PageBar>

          <main className="max-w-7xl mx-auto px-4 py-5 space-y-5">
            {loading ? (
              <div className="py-16 text-center">
                <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF] mx-auto" />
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
              <SystemInfoDetails
                info={info}
                staff={staff}
                diagNotice={diagNotice}
                copiedDiag={copiedDiag}
                handleCopyDiagnostics={handleCopyDiagnostics}
                handleDownloadDiagnostics={handleDownloadDiagnostics}
                realtimeProbeSeq={realtimeProbeSeq}
                handleRealtimeProbeChange={handleRealtimeProbeChange}
                handleHardwareCheckupChange={handleHardwareCheckupChange}
                fetchInfo={fetchInfo}
              />
            )}
            {/* Device and owner tools sit below the room's health, and still show when it cannot load. */}
            {staff && <VenueScannerHealthDashboard venueId={staff.venue_id} />}
            {staff && <DeviceActions key={staff.venue_id} venueName={venueName} />}
            {staff?.role === 'owner' && <TestBatchReview key={'batch-' + staff.venue_id} staff={staff} />}
          </main>
        </div>
      </>
    </CobaltWorkspace>
    </CommanderLayout>
  );
}
