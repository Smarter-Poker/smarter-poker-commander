/**
 * System Information Page
 * /commander/system-info
 * TC equivalent: "System Information" tile - version, diagnostics, Realtime probe, Display/Print fleet & Support Export
 */
import { useState, useEffect, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';

const TestBatchReview = dynamic(() => import('../../src/components/commander/system/TestBatchReview'), { ssr: false });
const DeviceActions = dynamic(() => import('../../src/components/commander/system/DeviceActions'), { ssr: false });
const VenueScannerHealthDashboard = dynamic(
  () => import('../../src/components/commander/settings/VenueScannerHealthDashboard'),
  { ssr: false }
);
const BlackoutCrashBinderPanel = dynamic(
  () => import('../../src/components/commander/system/BlackoutCrashBinderPanel'),
  { ssr: false }
);
const HardwareFleetWidget = dynamic(
  () => import('../../src/components/commander/HardwareFleetWidget'),
  { ssr: false }
);
const LaunchReadinessChecklist = dynamic(
  () => import('../../src/components/commander/LaunchReadinessChecklist'),
  { ssr: false }
);
const EmergencyPaperSheet = dynamic(
  () => import('../../src/components/commander/EmergencyPaperSheet'),
  { ssr: false }
);
const ProbeHealthStrip = dynamic(
  () => import('../../src/components/commander/ProbeHealthStrip'),
  { ssr: false }
);
const LoadError = dynamic(
  () => import('../../src/components/commander/shared/LoadError'),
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
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import { useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import PageBar from '../../src/components/commander/shared/PageBar';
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

export default function SystemInfoPage() {
  useEffect(() => {
    import('../../src/engine/EventBus')
      .then(({ busEmit }) => busEmit.sessionStart('commander-system-info'))
      .catch(() => {});
  }, []);
  const router = useRouter();
  const [info, setInfo] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [staff, setStaff] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [loadError, setLoadError] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [realtimeProbeSeq, setRealtimeProbeSeq] = useState(0);
  const [showEmergencyPaper, setShowEmergencyPaper] = useState(false);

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
              {staff && (
                <SatinButton
                  variant={showEmergencyPaper ? 'primary' : 'secondary'}
                  size="sm"
                  data-testid="launch-emergency-paper-sheet"
                  onClick={() => setShowEmergencyPaper((v) => !v)}
                  className="min-h-[44px] px-3 text-xs font-semibold"
                >
                  {showEmergencyPaper ? 'Hide Emergency Paper Sheet' : 'Emergency Paper Floor Sheet'}
                </SatinButton>
              )}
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
                venueName={venueName}
                realtimeProbeSeq={realtimeProbeSeq}
                fetchInfo={fetchInfo}
              />
            )}
            {/* Device and owner tools sit below the room's health, and still show when it cannot load. */}
            {staff && ['owner', 'manager', 'admin'].includes(String(staff.role || '').toLowerCase()) && (
              <ProbeHealthStrip />
            )}
            {staff && showEmergencyPaper && <EmergencyPaperSheet venueId={staff.venue_id} />}
            {staff && <LaunchReadinessChecklist venueId={staff.venue_id} />}
            {staff && <HardwareFleetWidget venueId={staff.venue_id} />}
            {staff && <BlackoutCrashBinderPanel venueId={staff.venue_id} venueName={venueName} />}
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
