/**
 * Staff Streaming Page: Feature Table Tracker
 * Marks which feature tables are on air, keeps their overlay and RFID delay
 * settings, generates OBS / vMix overlay URLs, and pushes /commander/displays/stream-overlay
 * to paired room TVs. Commander never carries video: the broadcast itself runs in OBS or vMix.
 * #SMARTERDESIGN theme
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Video,
  Play,
  Square,
  Settings,
  Loader2,
  X,
  Copy,
  RefreshCw,
  Radio,
  Tv,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../src/components/commander/shared/PageBar';
import CobaltWorkspace, { CobaltMetrics, CobaltToolLink } from '../../src/components/commander/shared/CobaltWorkspace';
import cobaltStyles from '../../src/components/commander/displays/CobaltDisplayControls.module.css';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import { SatinButton, SatinPanel } from '../../src/components/commander/shared/Satin';
import { busEmit } from '../../src/engine/EventBus';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { apiData, asArray, asObject, asNumber, readJson } from '../../src/lib/commander/apiShape';
import useClientNow from '../../src/hooks/useClientNow';
import useVisibilityPolling from '../../src/hooks/useVisibilityPolling';
import { startStreamBody } from '../../src/lib/commander/streamSettings';
import {
  extractApiError,
  buildTournamentStreamOverlayPath,
  mergeOverlayConfig,
} from '../../src/components/commander/streaming/streamOverlayUtils';
import { broadcastTvSignal } from '../../src/lib/commander/tvRealtime';

const TournamentOverlayFeedPanel = dynamic(() => import('../../src/components/commander/streaming/TournamentOverlayFeedPanel'), { ssr: false });
const StreamOverlayUrlGenerator = dynamic(() => import('../../src/components/commander/streaming/StreamOverlayUrlGenerator'), { ssr: false });
const ClockOverlayLinkPanel = dynamic(() => import('../../src/components/commander/streaming/ClockOverlayLinkPanel'), { ssr: false });
const StreamCard = dynamic(() => import('../../src/components/commander/streaming/StreamCard'), { ssr: false });
const StreamConfigureModal = dynamic(() => import('../../src/components/commander/streaming/StreamConfigureModal'), { ssr: false });
const ObsBridgePanel = dynamic(() => import('../../src/components/commander/streaming/ObsBridgePanel'), { ssr: false });
const StreamHealthPanel = dynamic(() => import('../../src/components/commander/streaming/StreamHealthPanel'), { ssr: false });
const StreamRosterPreview = dynamic(() => import('../../src/components/commander/streaming/StreamRosterPreview'), { ssr: false });
const StreamBroadcastHistory = dynamic(() => import('../../src/components/commander/streaming/StreamBroadcastHistory'), { ssr: false });
const RfidSmartTablePanel = dynamic(() => import('../../src/components/commander/streaming/RfidSmartTablePanel'), { ssr: false });
const RfidIngestConsolePanel = dynamic(() => import('../../src/components/commander/streaming/RfidIngestConsolePanel'), { ssr: false });
const FeatureLineupBuilderPanel = dynamic(() => import('../../src/components/commander/streaming/FeatureLineupBuilderPanel'), { ssr: false });

const STREAM_OVERLAY_ROUTE = '/commander/displays/stream-overlay';
const OVERLAY_BG_OPTIONS = [
  { id: 'transparent', label: 'Transparent Alpha' },
  { id: 'chroma', label: 'Blue Chroma Key (#0000FF)' },
];

const STREAMING_HELP_STEPS = [
  {
    title: 'The Stream Runs In OBS Or vMix',
    body: 'Commander Does Not Send Video Anywhere. Start And End The Broadcast In OBS Studio Or vMix; This Page Tracks Which Feature Tables Are On Air And Gives You Their Overlays.',
  },
  {
    title: 'Mark Table Live And Mark Table Off Air',
    body: 'Mark Table Live Records That A Table Is On Air So Overlays And Staff Screens Show It. Mark Table Off Air Clears That Record. Neither Button Starts Or Stops The Video.',
  },
  {
    title: 'Configure Feature Table',
    body: 'Tap Settings On Any Table To Set Its Broadcast Title, Overlay Elements And RFID Security Delay. Platforms And The RTMP Endpoint Are Notes For Your Crew; Enter The Real Stream Key In OBS Or vMix.',
  },
  {
    title: 'Copy OBS Browser-Source URL',
    body: 'Use Copy Overlay URL To Paste A Live Transparent Table Graphic Directly Into OBS Studio Or vMix.',
  },
  {
    title: 'Push Feature Table Overlay To TV',
    body: 'Use OBS / Broadcast Bridge Config To Switch Any Paired Wall TV To The Feature Table Overlay In One Tap.',
  },
];

export default function StreamingPage() {
  useEffect(() => { busEmit.sessionStart('commander-streaming'); }, []);
  const router = useRouter();
  const { requestConfirm, ConfirmDialog } = useConfirmAction();
  const [nowMs, setNowMs] = useClientNow({ asNumber: true });

  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [origin, setOrigin] = useState('');
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [streams, setStreams] = useState([]);
  const [recentBroadcasts, setRecentBroadcasts] = useState([]);
  const [summary, setSummary] = useState({ total_tables: 0, live_count: 0, configured_count: 0 });
  const [configuring, setConfiguring] = useState(null);
  const [selectedTableId, setSelectedTableId] = useState(null);
  const [busyTableId, setBusyTableId] = useState(null);
  const [showHistory, setShowHistory] = useState(false);
  const [healthVersion, setHealthVersion] = useState(0);
  const busyRef = useRef(false);
  const streamsLoadedRef = useRef(false);

  const [tournaments, setTournaments] = useState([]);
  const [loadingTournaments, setLoadingTournaments] = useState(false);
  const [overlayTournamentId, setOverlayTournamentId] = useState('');
  const [overlayBg, setOverlayBg] = useState('transparent');
  const [overlayPosition, setOverlayPosition] = useState('bottom');
  const [overlayCopied, setOverlayCopied] = useState(false);
  const [overlayMetaFlags, setOverlayMetaFlags] = useState({ showVariant: true, showFlight: true, showMixedGame: true, showLimits: true, showMysteryBounties: true, showLiveClock: true });

  const [toast, setToast] = useState(null);
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    if (typeof window !== 'undefined') setOrigin(window.location.origin);
  }, []);

  useEffect(() => {
    const storedStaff = getStaffSession();
    if (!storedStaff) {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
      return;
    }
    try {
      const staffData = JSON.parse(storedStaff);
      if (!staffData.venue_id) {
        router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
        return;
      }
      setStaff(staffData);
      setVenueId(staffData.venue_id);
    } catch {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
  }, [router]);

  const fetchStreams = useCallback(async (signal = null, silent = false) => {
    if (!venueId) return;
    if (!silent) setRefreshing(true);
    setLoadError(null);
    try {
      const safeSignal = signal instanceof AbortSignal ? signal : undefined;
      const res = await commanderFetch(`/api/commander/streaming?venue_id=${venueId}`, {
        ...(safeSignal ? { signal: safeSignal } : {}),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success !== true) {
        if (!silent || !streamsLoadedRef.current) {
          setLoadError(extractApiError(json, `Failed To Load Streams (${res.status})`));
        }
        return;
      }
      streamsLoadedRef.current = true;
      const payload = apiData(json);
      const list = asArray(payload.streams);
      setStreams(list);
      setRecentBroadcasts(asArray(payload.recent_broadcasts));
      const sum = asObject(payload.summary);
      setSummary({
        total_tables: asNumber(sum.total_tables, list.length),
        live_count: asNumber(sum.live_count, list.filter((s) => s.status === 'live').length),
        configured_count: asNumber(sum.configured_count, 0),
      });
      setSelectedTableId((prev) => {
        if (prev && list.some((s) => s.table_id === prev)) return prev;
        const firstLive = list.find((s) => s.status === 'live');
        return firstLive?.table_id || list[0]?.table_id || null;
      });
    } catch (err) {
      if (err?.name === 'AbortError') return;
      console.warn('Fetch streams failed:', err);
      if (!silent || !streamsLoadedRef.current) {
        setLoadError('Could Not Load Streaming Tables. Please Try Again.');
      }
    } finally {
      setInitialLoading(false);
      setRefreshing(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    fetchStreams(ctrl.signal, false);
    return () => ctrl.abort();
  }, [venueId, fetchStreams]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    setLoadingTournaments(true);
    commanderFetch(`/api/commander/tournaments?venue_id=${encodeURIComponent(venueId)}&limit=50`, {
      signal: ctrl.signal,
    })
      .then((res) => readJson(res).then((json) => ({ res, json })))
      .then(({ res, json }) => {
        if (ctrl.signal.aborted) return;
        if (res.ok && json?.success) {
          const list = asArray(apiData(json).tournaments).filter(
            (t) => !['cancelled', 'completed'].includes(String(t.status || '').toLowerCase())
          );
          setTournaments(list);
          setOverlayTournamentId((prev) => {
            if (prev) return prev;
            const live = list.find((t) =>
              ['running', 'final_table', 'paused', 'break'].includes(String(t.status || '').toLowerCase())
            );
            return live?.id ? String(live.id) : (list[0]?.id ? String(list[0].id) : '');
          });
        }
      })
      .catch((err) => {
        if (err?.name !== 'AbortError') console.warn('Fetch tournaments for stream overlay failed:', err);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoadingTournaments(false);
      });
    return () => ctrl.abort();
  }, [venueId]);

  useCommanderSync(venueId || '', () => fetchStreams(null, true), {
    entities: ['streaming'],
  });
  useVisibilityPolling(() => fetchStreams(null, true), 15000, { enabled: Boolean(venueId) });
  useVisibilityPolling(() => setNowMs(Date.now()), 1000, { enabled: Boolean(venueId) });

  async function handleStartStream(stream) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusyTableId(stream.table_id);
    try {
      const res = await commanderFetch(`/api/commander/streaming/${stream.table_id}/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(startStreamBody(venueId, stream)),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success !== true) {
        setToast({ type: 'error', text: extractApiError(json, `Failed To Mark Table Live (${res.status})`) });
        await fetchStreams(null, true);
        return;
      }
      setToast({ type: 'success', text: `Table ${stream.table_number} Marked Live` });
      await syncAutoSwitchLobbyTv(stream, 'live');
      setHealthVersion((v) => v + 1);
      await fetchStreams(null, true);
      broadcastChange('streaming');
    } catch (err) {
      console.warn('Start stream failed:', err);
      setToast({ type: 'error', text: 'Failed To Mark Table Live. Please Try Again.' });
    } finally {
      busyRef.current = false;
      setBusyTableId(null);
    }
  }

  async function executeStopStream(stream) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusyTableId(stream.table_id);
    try {
      const res = await commanderFetch(`/api/commander/streaming/${stream.table_id}/stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success !== true) {
        setToast({ type: 'error', text: extractApiError(json, `Failed To Mark Table Off Air (${res.status})`) });
        await fetchStreams(null, true);
        return;
      }
      setToast({ type: 'success', text: `Table ${stream.table_number} Marked Off Air` });
      await syncAutoSwitchLobbyTv(stream, 'off_air');
      setHealthVersion((v) => v + 1);
      await fetchStreams(null, true);
      broadcastChange('streaming');
    } catch (err) {
      console.warn('Stop stream failed:', err);
      setToast({ type: 'error', text: 'Failed To Mark Table Off Air. Please Try Again.' });
    } finally {
      busyRef.current = false;
      setBusyTableId(null);
    }
  }

  function handleStopStream(stream) {
    if (busyRef.current) return;
    requestConfirm({
      title: `Mark Table ${stream.table_number} Off Air?`,
      message: 'This Only Updates Commander. End The Broadcast Itself In OBS Or vMix.',
      confirmLabel: 'Mark Table Off Air',
      variant: 'danger',
      onConfirm: () => executeStopStream(stream),
    });
  }

  async function handleSaveConfig(tableId, config) {
    try {
      const res = await commanderFetch(`/api/commander/streaming/${tableId}/config`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, ...config }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success !== true) {
        const msg = extractApiError(json, `Failed To Save Stream Settings (${res.status})`);
        setToast({ type: 'error', text: msg });
        return msg;
      }
      setConfiguring(null);
      setToast({ type: 'success', text: 'Stream Settings Saved' });
      setHealthVersion((v) => v + 1);
      await fetchStreams(null, true);
      broadcastChange('streaming');
      return null;
    } catch (err) {
      console.warn('Save config failed:', err);
      const msg = 'Failed To Save Streaming Config. Please Try Again.';
      setToast({ type: 'error', text: msg });
      return msg;
    }
  }

  async function syncAutoSwitchLobbyTv(stream, mode) {
    const merged = mergeOverlayConfig(stream?.overlay_config);
    if (!merged.autoSwitchLobbyTv || !merged.lobbyTvDeviceId || !venueId) return;
    try {
      const res = await commanderFetch('/api/commander/streaming/health', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'sync_lobby_tv',
          device_id: merged.lobbyTvDeviceId,
          mode,
          table_number: stream.table_number,
          tournament_id: overlayTournamentId || undefined,
          bg: overlayBg,
          position: overlayPosition,
        }),
      });
      if (res?.ok) {
        broadcastChange('displays');
        broadcastTvSignal(venueId, 'config', { device_id: merged.lobbyTvDeviceId });
      }
    } catch { /* non-fatal lobby TV sync */ }
  }

  function handleCopyObsUrl(url, tableNumber) {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url)
        .then(() => setToast({ type: 'success', text: `Table ${tableNumber} OBS Overlay URL Copied` }))
        .catch(() => setToast({ type: 'error', text: 'Could Not Copy URL To Clipboard' }));
    } else {
      setToast({ type: 'error', text: 'Clipboard Unavailable In This Browser' });
    }
  }

  const liveStreams = useMemo(() => streams.filter((s) => s.status === 'live'), [streams]);
  const offlineStreams = useMemo(() => streams.filter((s) => s.status !== 'live'), [streams]);
  const selectedStream = useMemo(
    () => streams.find((s) => s.table_id === selectedTableId) || streams[0] || null,
    [streams, selectedTableId]
  );

  const tournamentOverlayPath = useMemo(() => {
    const base = buildTournamentStreamOverlayPath({
      tournamentId: overlayTournamentId,
      venueId,
      bg: overlayBg,
      position: overlayPosition,
    }) || STREAM_OVERLAY_ROUTE;
    const [routePath, existingQs = ''] = base.split('?');
    const params = new URLSearchParams(existingQs);
    [['variant', 'showVariant'], ['flight', 'showFlight'], ['mixed', 'showMixedGame'], ['limits', 'showLimits'], ['mystery', 'showMysteryBounties'], ['clock', 'showLiveClock']]
      .forEach(([q, k]) => params.set(q, overlayMetaFlags[k] ? '1' : '0'));
    return `${routePath}?${params.toString()}`;
  }, [overlayTournamentId, venueId, overlayBg, overlayPosition, overlayMetaFlags]);
  const tournamentOverlayFullUrl = `${origin || 'https://commander.smarter.poker'}${tournamentOverlayPath}`;

  function handleCopyTournamentOverlayUrl() {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(tournamentOverlayFullUrl)
        .then(() => {
          setOverlayCopied(true);
          setToast({ type: 'success', text: 'OBS Broadcast Overlay URL Copied' });
          setTimeout(() => setOverlayCopied(false), 2000);
        })
        .catch(() => setToast({ type: 'error', text: 'Could Not Copy URL To Clipboard' }));
    } else {
      setToast({ type: 'error', text: 'Clipboard Unavailable In This Browser' });
    }
  }

  function renderStreamCard(stream) {
    const isLive = stream.status === 'live';
    const isBusy = busyTableId === stream.table_id;
    return (
      <StreamCard
        key={stream.table_id}
        stream={stream}
        venueId={venueId}
        origin={origin}
        nowMs={nowMs}
        isSelected={selectedStream?.table_id === stream.table_id}
        onSelect={setSelectedTableId}
        renderCopyAction={(obsUrl) => (
          <SatinButton
            variant="ghost"
            size="sm"
            onClick={() => handleCopyObsUrl(obsUrl, stream.table_number)}
            className="flex-1 min-h-[44px] px-3 text-xs font-semibold flex items-center justify-center gap-1.5"
          >
            <Copy className="w-3.5 h-3.5" />
            Copy OBS Overlay URL
          </SatinButton>
        )}
        renderPrimaryActions={() => (
          <>
            {isLive ? (
              <SatinButton
                variant="danger"
                disabled={isBusy}
                onClick={() => handleStopStream(stream)}
                className="flex-1 min-h-[44px] py-2 text-sm font-semibold flex items-center justify-center gap-1.5"
              >
                {isBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Square className="w-4 h-4" />}
                Mark Table Off Air
              </SatinButton>
            ) : (
              <SatinButton
                variant="primary"
                disabled={isBusy}
                onClick={() => handleStartStream(stream)}
                className="flex-1 min-h-[44px] py-2 text-sm font-semibold flex items-center justify-center gap-1.5"
              >
                {isBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                Mark Table Live
              </SatinButton>
            )}
            <SatinButton
              variant="secondary"
              disabled={isBusy}
              onClick={() => setConfiguring(stream)}
              aria-label={`Configure Stream Settings For Table ${stream.table_number}`}
              className="min-h-[44px] min-w-[44px] px-4 flex items-center justify-center"
            >
              <Settings className="w-4 h-4" />
            </SatinButton>
          </>
        )}
      />
    );
  }

  if (!staff) {
    return (
      <CommanderLayout title="Streaming" backHref="/commander/dashboard?card=displays">
        <div className="cmd-page flex items-center justify-center">
          <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
        </div>
      </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title="Streaming" backHref="/commander/dashboard?card=displays">
      <SEOHead
        title="Commander - Streaming"
        description="Club Commander Feature Table Tracker And OBS Or vMix Overlay URLs."
        noindex={true}
      />

      <CobaltWorkspace section="displays" className={cobaltStyles.workspace}>
        <PageBar
          title="Feature Table Tracker"
          summary="Mark Which Feature Tables Are On Air And Copy Their OBS Or vMix Overlays."
          steps={STREAMING_HELP_STEPS}
          status={`${summary.live_count} On Air | ${summary.total_tables} Tables`}
        >
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => fetchStreams(null, false)}
            disabled={refreshing}
            className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </SatinButton>
        </PageBar>

        <main className={`${cobaltStyles.content} space-y-6`}>
          {venueId && ['owner', 'manager', 'admin'].includes(staff.role) && (
            <section aria-label="Room Camera" className="space-y-2">
              <h2 className="text-lg font-bold text-white">Stream The Room</h2>
              <p className="text-sm text-[#BDD0E2]">Preview A Camera On Smarter.Poker Before Sharing Video With Signed-In Viewers.</p>
              <SatinButton variant="primary" size="lg" className="px-4"
                onClick={() => window.location.assign(`https://smarter.poker/room-live?venue=${encodeURIComponent(venueId)}`)}>
                Open Room Camera
              </SatinButton>
            </section>
          )}
          <div className="space-y-1">
            <h2 className="text-lg font-bold text-white">Feature Table Tracker</h2>
            <p data-stream-honesty className="text-sm text-[#BDD0E2]">
              The Actual Stream Runs In OBS Or vMix. Commander Does Not Send Video; It Tracks Which Tables Are On Air And Builds The Overlay URLs You Add To OBS Or vMix.
            </p>
          </div>
          <CobaltMetrics items={[
            { label: 'Tables On Air', value: initialLoading ? 'Loading...' : summary.live_count, icon: Radio },
            { label: 'Configured Tables', value: initialLoading ? 'Loading...' : summary.configured_count, icon: Tv },
            { label: 'Total Tables', value: initialLoading ? 'Loading...' : summary.total_tables, icon: Video },
          ]} />
          <nav aria-label="Streaming Tools" className={cobaltStyles.streamTools}>
            <CobaltToolLink href="#broadcast-overlay" label="Set Up OBS Overlay" description="Prepare A Broadcast URL For OBS Or vMix" icon={Video} />
            <CobaltToolLink href="#obs-bridge" label="OBS Bridge & TV Push" description="Connect Your Overlay To Room Screens" icon={Tv} />
            <CobaltToolLink href="#feature-table-streams" label="Manage Feature Tables" description="Configure Tables And Track What Is On Air" icon={Radio} />
          </nav>

          <StreamOverlayUrlGenerator
            title="OBS / vMix Broadcast Overlay URL Generator"
            bgOptions={OVERLAY_BG_OPTIONS}
            tournaments={tournaments}
            loadingTournaments={loadingTournaments}
            overlayTournamentId={overlayTournamentId}
            onChangeTournamentId={setOverlayTournamentId}
            overlayBg={overlayBg}
            onChangeBg={setOverlayBg}
            overlayPosition={overlayPosition}
            onChangePosition={setOverlayPosition}
            tournamentOverlayPath={tournamentOverlayPath}
            tournamentOverlayFullUrl={tournamentOverlayFullUrl}
            overlayCopied={overlayCopied}
            onCopyUrl={handleCopyTournamentOverlayUrl}
          />

          <ClockOverlayLinkPanel tournaments={tournaments} tournamentId={overlayTournamentId} onChangeTournament={setOverlayTournamentId} origin={origin} onNotify={setToast} />

          <TournamentOverlayFeedPanel
            tournaments={tournaments}
            overlayTournamentId={overlayTournamentId}
            overlayBg={overlayBg}
            overlayPosition={overlayPosition}
            overlayMetaFlags={overlayMetaFlags}
            onToggleFlag={(key) => setOverlayMetaFlags((prev) => ({ ...prev, [key]: !prev[key] }))}
          />

          <ObsBridgePanel
            venueId={venueId}
            origin={origin}
            streams={streams}
            selectedStream={selectedStream}
            overlayTournamentId={overlayTournamentId}
            overlayBg={overlayBg}
            overlayPosition={overlayPosition}
            onSaveStreamConfig={handleSaveConfig}
            onNotify={setToast}
          />

          <StreamHealthPanel venueId={venueId} streamsVersion={healthVersion} />

          <RfidSmartTablePanel venueId={venueId} onNotify={setToast} />

          <RfidIngestConsolePanel
            venueId={venueId}
            origin={origin}
            selectedTableId={selectedTableId}
            onNotify={setToast}
          />

          <FeatureLineupBuilderPanel venueId={venueId} onNotify={setToast} />

          {initialLoading ? (
            <div className="flex justify-center py-12">
              <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
            </div>
          ) : loadError ? (
            <LoadError message={loadError} onRetry={() => fetchStreams(null, false)} />
          ) : (
            <>
              <StreamRosterPreview
                stream={selectedStream}
                venueId={venueId}
                origin={origin}
                onCopyUrl={handleCopyObsUrl}
                onConfigure={setConfiguring}
              />

              <h2 id="feature-table-streams" className="scroll-mt-24 text-lg font-bold">Feature Tables</h2>
              {liveStreams.length > 0 && (
                <section>
                  <h2 className="font-semibold text-white mb-3 flex items-center gap-2">
                    <span className="w-2.5 h-2.5 bg-[#EF4444] rounded-full animate-pulse" />
                    On Air Now ({liveStreams.length})
                  </h2>
                  <div className="grid md:grid-cols-2 gap-4">
                    {liveStreams.map(renderStreamCard)}
                  </div>
                </section>
              )}

              {offlineStreams.length > 0 && (
                <section>
                  <h2 className="font-semibold text-white mb-3">Available Tables ({offlineStreams.length})</h2>
                  <div className="grid md:grid-cols-2 gap-4">
                    {offlineStreams.map(renderStreamCard)}
                  </div>
                </section>
              )}

              {streams.length === 0 && (
                <SatinPanel depth="raised" className="p-8 text-center">
                  <Video className="w-12 h-12 text-[#7F97B0] mx-auto mb-3" />
                  <p className="text-[#BDD0E2] font-medium">No Tables Configured For Streaming</p>
                  <p className="text-xs text-[#93A9C0] mt-1">Add Tables In Floor Management To Track Them As Feature Tables.</p>
                </SatinPanel>
              )}

              <StreamBroadcastHistory
                recentBroadcasts={recentBroadcasts}
                showHistory={showHistory}
                onToggleHistory={() => setShowHistory((prev) => !prev)}
              />
            </>
          )}
        </main>

        {configuring && (
          <StreamConfigureModal
            stream={configuring}
            venueId={venueId}
            origin={origin}
            staffRole={staff?.role}
            onSave={handleSaveConfig}
            onClose={() => setConfiguring(null)}
            onCopyUrl={handleCopyObsUrl}
          />
        )}
      </CobaltWorkspace>

      {toast && (
        <div
          role="status"
          className={`fixed bottom-6 right-6 z-50 px-5 py-3 rounded-xl text-white text-sm font-semibold shadow-xl flex items-center gap-2 max-w-sm ${
            toast.type === 'success' ? 'bg-[#0C55C0]' : 'bg-[#EF4444]'
          }`}
        >
          <span>{toast.text}</span>
          <SatinButton
            variant="ghost"
            size="sm"
            onClick={() => setToast(null)}
            aria-label="Dismiss Notification"
            className="ml-2 min-h-[44px] sm:min-h-[36px] min-w-[36px] px-1.5 flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </SatinButton>
        </div>
      )}

      <ConfirmDialog />
    </CommanderLayout>
  );
}
