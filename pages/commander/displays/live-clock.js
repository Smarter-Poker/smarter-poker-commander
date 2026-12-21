import VenueBrandMark from '../../../src/components/commander/displays/VenueBrandMark';
import { venueDisplayBrand } from '../../../src/lib/commander/venueDisplayBrand';
/**
 * Auto-Following Live Tournament Clock Board
 * Route: /commander/displays/live-clock
 *
 * Wall TVs pointed here (or set to "Live Tournament Clock (Auto-Follow)" in
 * /commander/displays) automatically detect whichever tournament is currently
 * running / final_table / break / registering at the room and jump straight
 * to its full clock-display with &auto_follow=1. When that event finishes,
 * clock-display returns here and seamlessly picks up the next event (or shows
 * the branded upcoming tournament countdown board until cards are in the air).
 */
import { useEffect, useState, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import { Trophy, Clock, Calendar } from 'lucide-react';
import SEOHead from '../../../src/components/seo/SEOHead';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { saveTvBoardSnapshot, loadTvBoardSnapshot } from '../../../src/lib/commander/tvOfflineCache';
import { tvClockUrl, formatCountdown } from '../../../src/lib/commander/tvClockHandoff';
import { updateServerClockOffset, getServerClockOffsetMs } from '../../../src/lib/commander/tvClockSync';
import { getTvCredential } from '../../../src/lib/commander/deviceCredentialClient';
import useDisplayHeartbeat, { buildScreenUrl } from '../../../src/hooks/useDisplayHeartbeat';
import useWakeLock from '../../../src/hooks/useWakeLock';
import useClientNow from '../../../src/hooks/useClientNow';
import { normalizeFallbackScreen } from '../../../src/lib/commander/displayPrefs';
import { apiData, asArray, readJson } from '../../../src/lib/commander/apiShape';
import { useVenueBilingualMode } from '../../../src/lib/commander/tvBilingual';
import { useTvScreen } from '../../../src/lib/commander/tvScreen';
import TvDisplayShell from '../../../src/components/commander/displays/TvDisplayShell';
import DisplayPreviewBackButton from '../../../src/components/commander/displays/DisplayPreviewBackButton';
import FloorStatusStrip from '../../../src/components/commander/displays/FloorStatusStrip';

function formatMoney(n) {
  const num = Number(n) || 0;
  return num > 0 ? `$${num.toLocaleString()}` : '';
}

function formatStartTime(iso) {
  if (!iso) return 'TBA';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'TBA';
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

export default function LiveTournamentClockDisplay() {
  const router = useRouter();
  useWakeLock();
  const isPreview = router.query.preview === '1' || router.query.preview === 'true';
  const fallbackMode = String(router.query.fallback || '').trim().toLowerCase();
  const [venueId, setVenueId] = useState('');
  const [brandRecord, setBrandRecord] = useState(null);
  const { name:venueName, logo_url:venueLogo, custom_logo_url:venueFallbackLogo } = venueDisplayBrand(brandRecord, venueId);
  const [activeTournament, setActiveTournament] = useState(null);
  const [upcoming, setUpcoming] = useState([]);
  const [loading, setLoading] = useState(true);
  const [nowMs] = useClientNow({ asNumber: true, intervalMs: 1000 });
  const [syncError, setSyncError] = useState('');
  const currentRead = useRef(0);
  const redirectedRef = useRef('');

  useEffect(() => {
    if (!router.isReady) return;
    const fromQuery = router.query.venue_id || router.query.venue || '';
    if (fromQuery) {
      setVenueId(String(fromQuery));
      return;
    }
    try {
      const staff = JSON.parse(localStorage.getItem('commander_staff') || 'null');
      if (staff?.venue_id) {
        setVenueId(String(staff.venue_id));
        return;
      }
      const tvCred = getTvCredential(null);
      if (tvCred?.venue_id) {
        setVenueId(String(tvCred.venue_id));
        return;
      }
      const paired = JSON.parse(localStorage.getItem('commander_paired_tv_v1') || 'null');
      if (paired?.venue_id) {
        setVenueId(String(paired.venue_id));
        return;
      }
    } catch { /* ignore */ }
    setLoading(false);
  }, [router.isReady, router.query.venue_id, router.query.venue]);

  const { deviceId, deviceConfig } = useDisplayHeartbeat({
    venueId: venueId || null,
    currentScreen: 'live_clock',
    disabled: isPreview,
    screenReady: !loading && !syncError && Boolean(venueId),
  });
  const { staleLabel, markGood, markError } = useTvScreen();
  const bilingual = useVenueBilingualMode(venueId || null, router.query.bilingual || router.query.lang);
  const tr = bilingual.tr;

  // Hydrate immediately from reboot-resilient offline snapshot if booting during a Wi-Fi blip.
  useEffect(() => {
    if (!venueId) return;
    const cached = loadTvBoardSnapshot('live_clock', venueId);
    redirectedRef.current = '';
    setSyncError('');
    setActiveTournament(null);
    setBrandRecord(cached?.payload?.brandRecord || null);
    setUpcoming(asArray(cached?.payload?.upcoming));
    setLoading(!cached?.payload);
    return () => { currentRead.current++; };
  }, [venueId]);

  const fetchLiveClock = useCallback(async (signal) => {
    if (!venueId) return;
    const read = ++currentRead.current;
    const startedAt = Date.now();
    try {
      const res = await commanderFetch(
        `/api/commander/displays/live-clock?venue_id=${encodeURIComponent(venueId)}`,
        { cache: 'no-store', signal }
      );
      const json = await readJson(res);
      if (signal?.aborted || read !== currentRead.current) return;
      const payload = apiData(json);
      if (!res.ok || !json?.success || String(payload?.venue_id) !== String(venueId)) {
        throw new Error('Invalid Tournament Schedule');
      }
      // A cached API timestamp represents the previous request, not this one.
      if (payload.server_now_ms > 0 && !Number(res.headers.get('Age')) && !/HIT|STALE/i.test(res.headers.get('x-vercel-cache') || '')) {
        updateServerClockOffset(startedAt, payload.server_now_ms);
      }
      setSyncError('');
      setBrandRecord({id:payload.venue_id,name:payload.venue_name,logo_url:payload.venue_logo_url,custom_logo_url:payload.venue_custom_logo_url});
      const active = payload?.active_tournament || null;
      const upcomingList = asArray(payload?.upcoming_tournaments);
      setActiveTournament(active);
      setUpcoming(upcomingList);
      saveTvBoardSnapshot('live_clock', venueId, {
        brandRecord: { id: payload.venue_id, name: payload.venue_name, logo_url: payload.venue_logo_url, custom_logo_url: payload.venue_custom_logo_url },
        upcoming: upcomingList,
      });
      setLoading(false);
      markGood();

      if (!isPreview && active?.id && !redirectedRef.current) {
        redirectedRef.current = active.id;
        const url = tvClockUrl({ venueId, deviceId: deviceId || router.query.device_id, tournamentId: active.id, query: router.query });
        const opened = await router.replace(url).catch(() => false);
        if (!opened && redirectedRef.current === active.id) {
          redirectedRef.current = '';
          markError('CLOCK_NAVIGATION_FAILED');
          setSyncError('Unable To Open Clock. Retrying On Next Update.');
        }
      }
    } catch {
      if (signal?.aborted || read !== currentRead.current) return;
      setLoading(false);
      markError('SCHEDULE_UNAVAILABLE');
      setSyncError('Reconnecting To Tournament Schedule');
    }
  }, [venueId, isPreview, deviceId, router, markGood, markError]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    fetchLiveClock(ctrl.signal);
    return () => ctrl.abort();
  }, [venueId, fetchLiveClock]);

  useCommanderSync(isPreview ? null : venueId, () => fetchLiveClock(), {
    entities: ['tournaments', 'settings'],
    poll: { fastMs: 15000, slowMs: 30000 },
  });

  const nextEvent = activeTournament || upcoming[0] || null;
  const totalBuyin = nextEvent ? (Number(nextEvent.buyin_amount) || 0) + (Number(nextEvent.buyin_fee) || 0) : 0;
  const configFallback = normalizeFallbackScreen(fallbackMode || deviceConfig?.config?.fallback_screen || '');
  const showEmbeddedFallback = Boolean(
    !isPreview
    && !loading
    && !activeTournament
    && !syncError
    && configFallback
    && venueId
  );
  const embeddedFallbackUrl = showEmbeddedFallback
    ? (() => {
        const base = buildScreenUrl(configFallback, null, venueId);
        return base ? `${base}${base.includes('?') ? '&' : '?'}preview=1&muted=1` : '';
      })()
    : '';

  return (
    <>
      <SEOHead
        title="Live Tournament Clock | Club Commander"
        description="Auto-following poker room tournament clock display."
        noindex={true}
      />
      <TvDisplayShell
        screenName="Live Tournament Clock"
        venueId={venueId || null}
        venueName={venueName || ''}
        deviceId={deviceId}
        deviceConfig={deviceConfig}
        queryOrientation={router.query.orientation}
        staleLabel={tr(syncError || staleLabel)}
        isPreview={isPreview}
      >
        <div
          className="h-screen w-screen overflow-hidden flex flex-col justify-between select-none"
          data-tv-live-clock-board="1"
          style={{ height: 'var(--commander-public-viewport, 100vh)', background: '#040D18', color: '#F2F7FF' }}
        >
          {/* Header */}
          <header style={{
            padding: 'var(--clock-pad, 28px 48px 20px)',
            borderBottom: '2px solid #1054AE',
            background: '#0A1829',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
              {isPreview && <DisplayPreviewBackButton />}
              <VenueBrandMark logo={venueLogo} fallbackLogo={venueFallbackLogo} name={venueName || 'Club Commander'} className="h-12 w-12 shrink-0 object-contain" />
              <div>
                <div style={{ fontSize: 16, fontWeight: 800, letterSpacing: 2.5, textTransform: 'uppercase', color: '#BDD0E2' }}>
                  {venueName || 'Club Commander'}
                </div>
                <h1 style={{ fontSize: 'var(--clock-title, 38px)', fontWeight: 900, color: '#FFFFFF', margin: 0, lineHeight: 1.05 }}>
                  {tr('Live Tournament Clock')}
                </h1>
              </div>
              {bilingual.badgeLabel && (
                <span data-tv-bilingual-badge={bilingual.mode} className="text-lg font-extrabold px-2.5 py-0.5 rounded-full bg-[#040D18]/60 border border-[#445E77] text-[#F2F7FF]">
                  {bilingual.badgeLabel}
                </span>
              )}
            </div>
            <div style={{
              padding: '10px 20px',
              borderRadius: 999,
              background: '#122B46',
              border: '1px solid #445E77',
              fontSize: 18,
              fontWeight: 800,
              color: '#F2F7FF',
            }}>
              {syncError ? tr('Reconnecting') : tr('Auto-Follow Active')}
            </div>
          </header>

          {/* Main Schedule / Countdown Area */}
          <main style={{ flex: 1, minHeight: 0, padding: showEmbeddedFallback ? '16px 24px' : 'var(--clock-pad, 32px 48px)', display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 28 }}>
            {showEmbeddedFallback && embeddedFallbackUrl ? (
              <div
                data-tv-smart-fallback={configFallback}
                style={{ flex: 1, minHeight: 0, position: 'relative', borderRadius: 20, overflow: 'hidden', border: '2px solid #445E77', background: '#040D18' }}
              >
                <iframe
                  src={embeddedFallbackUrl}
                  title={`Auto-Fallback: ${configFallback}`}
                  sandbox="allow-same-origin allow-scripts"
                  style={{ width: '100%', height: '100%', border: 0, pointerEvents: 'none' }}
                />
              </div>
            ) : nextEvent ? (
              <>
                <div style={{
                  background: '#0A1829',
                  border: '2px solid #1054AE',
                  borderRadius: 22,
                  padding: '32px 40px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 32,
                }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 18, fontWeight: 800, letterSpacing: 2, textTransform: 'uppercase', color: '#BDD0E2', marginBottom: 8 }}>
                      {activeTournament ? tr('Live Event In Progress') : tr('Next Scheduled Tournament')}
                    </div>
                    <div style={{ fontSize: 48, fontWeight: 900, color: '#FFFFFF', lineHeight: 1.1, marginBottom: 12 }}>
                      {nextEvent.name}
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, fontSize: 22, fontWeight: 700, color: '#BDD0E2' }}>
                      {totalBuyin > 0 && <span>Buy-In: <strong style={{ color: '#FFFFFF' }}>{formatMoney(totalBuyin)}</strong></span>}
                      {Number(nextEvent.guaranteed_pool) > 0 && (
                        <span>Guaranteed: <strong style={{ color: '#FFFFFF' }}>{formatMoney(nextEvent.guaranteed_pool)}</strong></span>
                      )}
                      {Number(nextEvent.starting_chips) > 0 && (
                        <span>Starting Stack: <strong style={{ color: '#FFFFFF' }}>{Number(nextEvent.starting_chips).toLocaleString()}</strong></span>
                      )}
                    </div>
                  </div>

                  <div style={{ textAlign: 'right', flexShrink: 0 }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 18, fontWeight: 700, color: '#BDD0E2', marginBottom: 6 }}>
                      <Clock size={20} aria-hidden="true" />
                      <span>{activeTournament ? 'Launching Live Clock' : `Starts At ${formatStartTime(nextEvent.scheduled_start)}`}</span>
                    </div>
                    <div style={{ fontSize: 64, fontWeight: 900, color: '#FFFFFF', fontVariantNumeric: 'tabular-nums', lineHeight: 1 }}>
                      {activeTournament ? 'LIVE' : formatCountdown(nextEvent.scheduled_start, nowMs ? nowMs + getServerClockOffsetMs() : nowMs)}
                    </div>
                  </div>
                </div>

                {upcoming.length > (activeTournament ? 0 : 1) && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 18 }}>
                    {upcoming.slice(activeTournament ? 0 : 1, activeTournament ? 3 : 4).map((ev) => {
                      const bi = (Number(ev.buyin_amount) || 0) + (Number(ev.buyin_fee) || 0);
                      return (
                        <div key={ev.id} style={{
                          background: '#0A1829',
                          border: '1px solid #445E77',
                          borderRadius: 16,
                          padding: '18px 22px',
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 16, fontWeight: 700, color: '#BDD0E2', marginBottom: 6 }}>
                            <Calendar size={16} aria-hidden="true" />
                            <span>{formatStartTime(ev.scheduled_start)}</span>
                          </div>
                          <div style={{ fontSize: 24, fontWeight: 800, color: '#FFFFFF', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginBottom: 6 }}>
                            {ev.name}
                          </div>
                          <div style={{ fontSize: 18, fontWeight: 700, color: '#BDD0E2' }}>
                            {bi > 0 ? formatMoney(bi) : 'Open Entry'}
                            {Number(ev.guaranteed_pool) > 0 ? ` · ${formatMoney(ev.guaranteed_pool)} GTD` : ''}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            ) : (
              <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
                <Trophy size={72} color="#1054AE" aria-hidden="true" />
                <div style={{ fontSize: 'var(--clock-title, 42px)', fontWeight: 900, color: '#FFFFFF' }}>
                  {loading
                    ? 'Checking Tournament Schedule...'
                    : !venueId
                      ? 'Pair This Wall TV To Begin'
                      : tr(syncError || 'Standing By For Next Tournament')}
                </div>
                <div style={{ fontSize: 22, color: '#BDD0E2', maxWidth: 760 }}>
                  {!venueId
                    ? 'Open commander.smarter.poker/tv On This Screen Or Launch From Displays Hub To Connect Your Room.'
                    : 'This Display Automatically Switches To The Live Tournament Clock As Soon As Registration Opens Or Cards Are In The Air.'}
                </div>
              </div>
            )}
          </main>

          <FloorStatusStrip venueId={venueId || null} deviceConfig={deviceConfig} showPoweredBy={true} />
        </div>
      </TvDisplayShell>
    </>
  );
}
