/**
 * System Information Page
 * /commander/system-info
 * TC equivalent: "System Information" tile - version, diagnostics, Realtime probe, Display/Print fleet & Support Export
 */
import { useState, useEffect, useCallback, useRef } from 'react';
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
const SystemDiagnosticsPanels = dynamic(
  () => import('../../src/components/commander/system/SystemDiagnosticsPanels'),
  { ssr: false }
);
const DistributionHealthCard = dynamic(
  () => import('../../src/components/commander/DistributionHealthCard'),
  { ssr: false }
);
const SystemPrintFleetCard = dynamic(
  () => import('../../src/components/commander/system/SystemPrintFleetCard'),
  { ssr: false }
);
import {
  Server, Clock, RefreshCw, Loader2, HelpCircle,
  Layout, Gamepad2, ExternalLink, Copy, Check, Download,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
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
            innerClassName="max-w-3xl mx-auto"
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

          <main className="max-w-3xl mx-auto px-4 py-6 space-y-6">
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
              <>
                {/* P1 #3: Support Diagnostics Export Bar */}
                <div className="bg-[#0A1829] rounded-2xl border border-[#445E77] p-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-white">Support Diagnostics Bundle</p>
                    <p className="text-xs text-[#BDD0E2]">
                      Redacted JSON Snapshot Of Version, SHA, Health Checks, And Hardware Fleet
                    </p>
                    {diagNotice && <p role="status" className="mt-1 text-xs font-semibold text-[#F2F7FF]">{diagNotice}</p>}
                  </div>
                  <div className="flex items-center gap-2">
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
                  </div>
                </div>

                <GoLiveReadinessCard venueId={staff?.venue_id} />

                <SystemHealthOpsPanel venueId={staff?.venue_id} />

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
                  <section className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
                    <div className="p-4 border-b border-[#445E77] flex items-center gap-3">
                      <div className="w-10 h-10 bg-[#0C55C0]/10 rounded-lg flex items-center justify-center">
                        <Server className="w-5 h-5 text-[#F2F7FF]" />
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
                        <div className="w-10 h-10 bg-[#1054AE]/10 rounded-lg flex items-center justify-center">
                          <Layout className="w-5 h-5 text-[#F2F7FF]" />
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
                </SystemDiagnosticsPanels>

                {/* Resource Counts (clean gap-px separator grid) */}
                <section className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
                  <div className="p-4 border-b border-[#445E77] flex items-center gap-3">
                    <div className="w-10 h-10 bg-[#1054AE]/10 rounded-lg flex items-center justify-center">
                      <Gamepad2 className="w-5 h-5 text-[#F2F7FF]" />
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
                    <div className="w-10 h-10 bg-[#1054AE]/10 rounded-lg flex items-center justify-center">
                      <HelpCircle className="w-5 h-5 text-[#F2F7FF]" />
                    </div>
                    <h2 className="font-semibold text-white">Support &amp; Troubleshooting</h2>
                  </div>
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
        <span className="px-2.5 py-1 rounded-full text-xs font-medium bg-[#1054AE]/10 text-[#F2F7FF] uppercase">
          {value}
        </span>
      ) : (
        <span className={`text-sm text-white ${mono ? 'font-mono' : ''}`}>{value}</span>
      )}
    </div>
  );
}
