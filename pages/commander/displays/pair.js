/**
 * Fullscreen Room TV Pairing Receiver
 * /commander/displays/pair
 *
 * Open this page on the room's Fire Stick, in Commander TV or Silk:
 *
 *   1. If opened with ?invite=<token> (from a one-time QR or link):
 *      atomically redeems the one-time invite, stores the signed TV device
 *      credential in localStorage, and launches directly into the assigned
 *      room display with zero login required.
 *
 *   2. Otherwise: announces this TV as a live discoverable display, shows a
 *      large room-readable 6-character pairing code + scannable QR code, and
 *      listens via Supabase Realtime + 3s poll until staff clicks
 *      "Connect & Pair" from /commander/displays, then auto-launches!
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/router';
import { Tv, Wifi, CheckCircle2, RefreshCw, AlertTriangle, Maximize2, ArrowRight } from 'lucide-react';
import SEOHead from '../../../src/components/seo/SEOHead';
import { qrSymbol } from '../../../src/lib/commander/qrSymbol';
import { apiData } from '../../../src/lib/commander/apiShape';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import {
  setTvCredential,
  getTvCredential,
  getTvCredentialHeaders,
  clearAllTvCredentials,
} from '../../../src/lib/commander/deviceCredentialClient';
import {
  formatPairCode,
  tvPairChannelName,
  detectTvBrandFromUA,
} from '../../../src/lib/commander/tvPairing';
import useWakeLock from '../../../src/hooks/useWakeLock';
import useVisibilityPolling from '../../../src/hooks/useVisibilityPolling';
import { busEmit } from '../../../src/engine/EventBus';
import { SatinButton } from '../../../src/components/commander/shared/Satin';
import { TV_PAIR_POLL_MS } from '../../../src/lib/requestPace/publicRoomBudget.mjs';

// The route's cap is computed from this pace (publicRoomBudget.mjs).
const POLL_INTERVAL_MS = TV_PAIR_POLL_MS;

function buildWaitlistScreenUrl(deviceId, venueId) {
  const params = new URLSearchParams();
  if (deviceId) params.set('device_id', String(deviceId));
  if (venueId) params.set('venue_id', String(venueId));
  const qs = params.toString();
  return qs ? `/commander/displays/waitlist?${qs}` : '/commander/displays/waitlist';
}

function readScreenMetrics() {
  if (typeof window === 'undefined') {
    return { resolution: '', orientation: 'landscape' };
  }
  const w = Math.round(window.innerWidth || window.screen?.width || 0);
  const h = Math.round(window.innerHeight || window.screen?.height || 0);
  return {
    resolution: w > 0 && h > 0 ? `${w}x${h}` : '',
    orientation: h > w ? 'portrait' : 'landscape',
  };
}

function PairQrSvg({ target, size = 200 }) {
  const symbol = useMemo(() => (target ? qrSymbol(target) : null), [target]);
  if (!symbol) return null;
  return (
    <svg
      role="img"
      aria-label="Scan With Staff Phone Or Tablet To Pair This TV"
      width={size}
      height={size}
      viewBox={`-4 -4 ${symbol.width} ${symbol.width}`}
      shapeRendering="crispEdges"
      className="rounded-xl shadow-lg"
    >
      <rect x="-4" y="-4" width={symbol.width} height={symbol.width} fill="#FFFFFF" />
      <path d={symbol.path} fill="#040D18" />
    </svg>
  );
}

export default function TvPairReceiverPage() {
  const router = useRouter();
  useWakeLock();
  useEffect(() => { busEmit.sessionStart('commander-displays-pair'); }, []);

  const [phase, setPhase] = useState('starting'); // 'starting' | 'redeeming' | 'waiting' | 'paired' | 'error'
  const [session, setSession] = useState(null); // { code, formatted_code, poll_secret, expires_at, tv_brand }
  const [pairedInfo, setPairedInfo] = useState(null); // { device_name, venue_name, redirect_url }
  const [errorMsg, setErrorMsg] = useState('');
  const [metrics, setMetrics] = useState({ resolution: '', orientation: 'landscape' });
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [existingCred, setExistingCred] = useState(null);
  const [origin, setOrigin] = useState('https://commander.smarter.poker');
  const [isFullscreen, setIsFullscreen] = useState(false);

  const pollInFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const sessionRef = useRef(null);
  sessionRef.current = session;

  useEffect(() => {
    mountedRef.current = true;
    setOrigin(window.location.origin);
    setMetrics(readScreenMetrics());
    try {
      const stored = getTvCredential(null);
      if (stored?.device_id && stored?.venue_id) {
        setExistingCred(stored);
      } else {
        const pairedShort = JSON.parse(localStorage.getItem('commander_paired_tv_v1') || 'null');
        setExistingCred(pairedShort?.device_id && pairedShort?.venue_id ? pairedShort : null);
      }
    } catch {
      setExistingCred(null);
    }
    const onResize = () => setMetrics(readScreenMetrics());
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    window.addEventListener('resize', onResize);
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      mountedRef.current = false;
      window.removeEventListener('resize', onResize);
      document.removeEventListener('fullscreenchange', onFs);
    };
  }, []);

  const completePairingAndLaunch = useCallback((data) => {
    if (!data?.device_credential || !data?.device_id) {
      setErrorMsg('Received Incomplete Pairing Response. Generating A New Code.');
      setPhase('error');
      return;
    }
    setTvCredential({
      token: data.device_credential,
      device_id: data.device_id,
      venue_id: data.venue_id,
      device_name: data.device_name || '',
      expires_at: data.expires_at || null,
    });
    const targetUrl = data.redirect_url || buildWaitlistScreenUrl(data.device_id, data.venue_id);
    setPairedInfo({
      device_name: data.device_name || data.device_id,
      venue_name: data.venue_name || '',
      display_mode: data.display_mode || 'rotation',
      redirect_url: targetUrl,
    });
    setPhase('paired');
    setTimeout(() => {
      if (!mountedRef.current) return;
      if (targetUrl) {
        router.replace(targetUrl).catch(() => {
          if (typeof window !== 'undefined') window.location.assign(targetUrl);
        });
      }
    }, 900);
  }, [router]);

  const startWaitingSession = useCallback(async (venueParam, bannerMessage = '') => {
    if (!mountedRef.current) return;
    setPhase('starting');
    setErrorMsg(bannerMessage || '');
    const currentMetrics = readScreenMetrics();
    setMetrics(currentMetrics);

    try {
      const payload = {
        action: 'announce',
        screen_resolution: currentMetrics.resolution,
        orientation: currentMetrics.orientation,
        tv_label: detectTvBrandFromUA(typeof navigator !== 'undefined' ? navigator.userAgent : ''),
      };
      if (venueParam) payload.venue_id = venueParam;

      const res = await commanderFetch('/api/commander/displays/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getTvCredentialHeaders() },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!mountedRef.current) return;

      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Could Not Connect To Pairing Service');
        setErrorMsg(msg);
        setPhase('error');
        return;
      }

      const d = apiData(json);
      setSession({
        code: d.code,
        formatted_code: d.formatted_code || formatPairCode(d.code),
        poll_secret: d.poll_secret,
        expires_at: d.expires_at,
        tv_brand: d.tv_brand || 'Smart TV Browser',
        venue_scoped: Boolean(d.venue_scoped),
      });
      setPhase('waiting');
    } catch {
      if (!mountedRef.current) return;
      setErrorMsg('Network Error Starting TV Pairing. Check Wi-Fi And Tap Retry.');
      setPhase('error');
    }
  }, []);

  // Boot flow once router query is ready: either redeem ?invite=... or announce a live code.
  useEffect(() => {
    if (!router.isReady) return;
    const rawInvite = typeof router.query.invite === 'string' ? router.query.invite.trim() : '';
    const wasUnpaired = router.query.unpaired === '1';
    const rawVenue = typeof router.query.venue === 'string'
      ? router.query.venue.trim()
      : (typeof router.query.venue_id === 'string' ? router.query.venue_id.trim() : '');

    if (rawInvite) {
      let cancelled = false;
      setPhase('redeeming');
      setErrorMsg('');
      const currentMetrics = readScreenMetrics();
      commanderFetch('/api/commander/displays/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getTvCredentialHeaders() },
        body: JSON.stringify({
          action: 'redeem_invite',
          invite_token: rawInvite,
          screen_resolution: currentMetrics.resolution,
          orientation: currentMetrics.orientation,
        }),
      })
        .then(async (res) => {
          const json = await res.json().catch(() => null);
          if (cancelled || !mountedRef.current) return;
          if (res.ok && json?.success) {
            completePairingAndLaunch(apiData(json));
            return;
          }
          // Expired or already-used invite: fall back seamlessly to a fresh 6-char pairing code.
          const msg = typeof json?.error === 'string'
            ? json.error
            : (json?.error?.message || 'Pairing Link Expired. Use The Code Below To Pair This TV.');
          startWaitingSession(rawVenue, msg);
        })
        .catch(() => {
          if (cancelled || !mountedRef.current) return;
          startWaitingSession(rawVenue, 'Could Not Verify Pairing Link. Use The Code Below To Pair This TV.');
        });
      return () => { cancelled = true; };
    }

    if (wasUnpaired) {
      clearAllTvCredentials();
      setExistingCred(null);
    }

    startWaitingSession(
      rawVenue,
      wasUnpaired ? 'This TV Was Unpaired By Staff. Use The Pairing Code Or QR Code Below To Reconnect.' : ''
    );
    return undefined;
  }, [router.isReady, router.query.invite, router.query.unpaired, router.query.venue, router.query.venue_id, completePairingAndLaunch, startWaitingSession]);

  const pollOnce = useCallback(async () => {
    const active = sessionRef.current;
    if (!active?.code || !active?.poll_secret || pollInFlightRef.current) return;
    pollInFlightRef.current = true;
    try {
      const currentMetrics = readScreenMetrics();
      const res = await commanderFetch('/api/commander/displays/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getTvCredentialHeaders() },
        body: JSON.stringify({
          action: 'poll',
          code: active.code,
          poll_secret: active.poll_secret,
          screen_resolution: currentMetrics.resolution,
          orientation: currentMetrics.orientation,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!mountedRef.current) return;

      if (res.status === 404 || res.status === 410) {
        const rawVenue = typeof router.query.venue === 'string'
          ? router.query.venue.trim()
          : (typeof router.query.venue_id === 'string' ? router.query.venue_id.trim() : '');
        startWaitingSession(rawVenue);
        return;
      }
      if (res.ok && json?.success) {
        const d = apiData(json);
        if (d.status === 'paired' && d.device_credential) {
          completePairingAndLaunch(d);
        }
      }
    } catch {
      // Transient network hiccup; next poll retries automatically.
    } finally {
      pollInFlightRef.current = false;
    }
  }, [completePairingAndLaunch, router.query.venue, router.query.venue_id, startWaitingSession]);

  useVisibilityPolling(() => {
    pollOnce();
  }, POLL_INTERVAL_MS, { enabled: Boolean(phase === 'waiting' && session?.code) });

  // Lazy-load Supabase Realtime for <1s instant handoff
  // (keeps ~58 kB Supabase SDK off Fire TV First-Load JS).
  useEffect(() => {
    if (phase !== 'waiting' || !session?.code) return undefined;

    let disposed = false;
    let sbClient = null;
    let channel = null;

    import('../../../src/lib/supabase')
      .then((mod) => {
        if (disposed) return;
        const sb = mod?.supabase || mod?.default || null;
        if (!sb || typeof sb.channel !== 'function') return;
        sbClient = sb;
        try {
          const chName = tvPairChannelName(session.code);
          channel = sb.channel(chName, { config: { broadcast: { self: false } } });
          channel.on('broadcast', { event: 'claimed' }, () => {
            if (!disposed) pollOnce();
          });
          channel.subscribe();
        } catch {
          channel = null;
        }
      })
      .catch(() => { /* 3s poll fallback remains active */ });

    return () => {
      disposed = true;
      if (channel && sbClient && typeof sbClient.removeChannel === 'function') {
        try { sbClient.removeChannel(channel); } catch { /* ignore */ }
      }
    };
  }, [phase, session?.code, pollOnce]);

  // Countdown timer for current code expiry.
  useEffect(() => {
    if (phase !== 'waiting' || !session?.expires_at) return undefined;
    const update = () => {
      const exp = Date.parse(session.expires_at);
      const rem = Number.isFinite(exp) ? Math.max(0, Math.floor((exp - Date.now()) / 1000)) : 0;
      setSecondsLeft(rem);
    };
    update();
    const t = setInterval(update, 1000);
    return () => clearInterval(t);
  }, [phase, session?.expires_at]);

  const toggleFullscreen = () => {
    if (typeof document === 'undefined') return;
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  };

  const staffScanUrl = session?.code
    ? `${origin}/commander/displays?pair_code=${encodeURIComponent(session.code)}`
    : '';
  const mins = Math.floor(secondsLeft / 60);
  const secs = String(secondsLeft % 60).padStart(2, '0');

  return (
    <>
      <SEOHead
        title="Commander - Pair Room TV"
        description="Connect This TV To Club Commander Display Management."
        noindex={true}
      />
      <main
        data-testid="tv-pair-receiver"
        className="min-h-screen w-full bg-[#040D18] text-[#F2F7FF] flex flex-col justify-between p-6 sm:p-10 select-none"
        style={{
          backgroundImage: 'radial-gradient(circle at 20% 15%, rgba(16, 84, 174, 0.24), transparent 55%), radial-gradient(circle at 80% 85%, rgba(12, 85, 192, 0.16), transparent 50%)',
        }}
      >
        {/* Top bar */}
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-[#445E77]/40 pb-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-[#1054AE]/25 border border-[#1054AE]/60 flex items-center justify-center">
              <Tv className="w-6 h-6 text-[#F2F7FF]" aria-hidden="true" />
            </div>
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#BDD0E2]">Club Commander</p>
              <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-white">Room TV Pairing</h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {phase === 'waiting' && (
              <span
                role="status"
                data-testid="tv-pair-status-badge"
                className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[#1054AE]/20 border border-[#1054AE]/60 text-xs sm:text-sm font-bold text-[#F2F7FF]"
              >
                <Wifi className="w-4 h-4 animate-pulse text-[#F2F7FF]" aria-hidden="true" />
                Discoverable · Waiting For Staff
              </span>
            )}
            <SatinButton
              variant="secondary"
              type="button"
              onClick={toggleFullscreen}
              className="px-3 py-2 rounded-lg text-xs font-semibold text-[#BDD0E2] hover:text-white flex items-center gap-1.5"
            >
              <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
              {isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
            </SatinButton>
          </div>
        </header>

        {/* Center stage */}
        <section className="flex-1 flex items-center justify-center py-6">
          {phase === 'paired' && pairedInfo ? (
            <div
              data-testid="tv-pair-connected"
              className="max-w-2xl w-full bg-[#0A1829] border-2 border-[#1054AE] rounded-3xl p-8 sm:p-12 text-center space-y-5 shadow-2xl"
            >
              <div className="w-20 h-20 rounded-full bg-[#1054AE]/25 border-2 border-[#1054AE] flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-11 h-11 text-[#F2F7FF]" aria-hidden="true" />
              </div>
              <h2 className="text-3xl sm:text-4xl font-black text-white">TV Connected</h2>
              <p className="text-lg sm:text-xl text-[#BDD0E2]">
                Paired As <span className="font-bold text-white">{pairedInfo.device_name}</span>
                {pairedInfo.venue_name ? <> · {pairedInfo.venue_name}</> : null}
              </p>
              <p className="text-sm text-[#9FB3C8]">Launching Live Room Display...</p>
            </div>
          ) : phase === 'starting' || phase === 'redeeming' ? (
            <div className="text-center space-y-4">
              <RefreshCw className="w-12 h-12 text-[#F2F7FF] animate-spin mx-auto" aria-hidden="true" />
              <p className="text-xl font-bold text-white">
                {phase === 'redeeming' ? 'Connecting This TV To Your Poker Room...' : 'Preparing TV Pairing Code...'}
              </p>
            </div>
          ) : phase === 'error' ? (
            <div className="max-w-xl w-full bg-[#0A1829] border border-[#EF4444]/60 rounded-2xl p-8 text-center space-y-4">
              <AlertTriangle className="w-12 h-12 text-[#EF4444] mx-auto" aria-hidden="true" />
              <h2 className="text-2xl font-bold text-white">Could Not Start Pairing</h2>
              <p className="text-sm text-[#BDD0E2]">{errorMsg || 'Check Internet Connection And Try Again.'}</p>
              <SatinButton
                variant="primary"
                type="button"
                onClick={() => startWaitingSession(router.query.venue || router.query.venue_id || '')}
                className="px-6 py-3 rounded-xl text-white font-bold text-sm inline-flex items-center gap-2"
              >
                <RefreshCw className="w-4 h-4" aria-hidden="true" />
                Retry Pairing
              </SatinButton>
            </div>
          ) : (
            <div className="max-w-5xl w-full grid grid-cols-1 lg:grid-cols-5 gap-6 items-center">
              {/* Left: Giant 6-character code */}
              <div className="lg:col-span-3 bg-[#0A1829] border border-[#445E77] rounded-3xl p-6 sm:p-10 space-y-6 shadow-2xl">
                {errorMsg && (
                  <p role="alert" className="text-xs font-semibold text-[#F2F7FF] bg-[#132A42] border border-[#EF4444]/60 rounded-lg px-3 py-2">
                    {errorMsg}
                  </p>
                )}
                <div className="space-y-2">
                  <p className="text-xs sm:text-sm font-bold uppercase tracking-[0.2em] text-[#9FB3C8]">
                    Step 1 · Open Commander Displays On Any Staff Device
                  </p>
                  <p className="text-sm sm:text-base text-[#BDD0E2]">
                    Tap <span className="font-bold text-white">Pair TV Device</span> To Find This TV Automatically, Or Enter This Code:
                  </p>
                </div>

                <div className="bg-[#040D18] border-2 border-[#1054AE] rounded-2xl py-6 px-4 text-center">
                  <div
                    data-testid="tv-pair-code"
                    className="font-mono font-black tracking-[0.18em] text-white"
                    style={{ fontSize: 'clamp(2.5rem, 7vw, 5.25rem)', lineHeight: 1.05 }}
                  >
                    {session?.formatted_code || '---'}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm text-[#9FB3C8]">
                  <span>
                    Device: <strong className="text-[#F2F7FF]">{session?.tv_brand || 'Smart TV'}</strong>
                    {metrics.resolution ? <> · <span className="font-mono text-[#F2F7FF]">{metrics.resolution}</span></> : null}
                  </span>
                  <div className="flex items-center gap-3">
                    <span>Code Refreshes In <strong className="font-mono text-[#F2F7FF]">{mins}:{secs}</strong></span>
                    <button
                      type="button"
                      onClick={() => startWaitingSession(router.query.venue || router.query.venue_id || '')}
                      className="px-2.5 py-1 rounded-md border border-[#445E77] text-xs font-semibold text-[#BDD0E2] hover:text-white inline-flex items-center gap-1"
                    >
                      <RefreshCw className="w-3 h-3" aria-hidden="true" /> New Code
                    </button>
                  </div>
                </div>
              </div>

              {/* Right: Instant QR Scan */}
              <div className="lg:col-span-2 bg-[#0A1829] border border-[#445E77] rounded-3xl p-6 sm:p-8 flex flex-col items-center text-center space-y-4 shadow-2xl">
                <p className="text-xs font-bold uppercase tracking-[0.18em] text-[#9FB3C8]">
                  Or Scan With Staff Phone
                </p>
                <div className="p-3 bg-white rounded-2xl">
                  <PairQrSvg target={staffScanUrl} size={196} />
                </div>
                <p className="text-xs sm:text-sm text-[#BDD0E2] leading-relaxed">
                  Point Any Staff Phone Or Tablet Camera At This QR Code To Pair And Assign This TV In One Tap.
                </p>
              </div>
            </div>
          )}
        </section>

        {/* Bottom bar: optional resume for already-paired TV */}
        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-[#445E77]/40 pt-4 text-xs text-[#9FB3C8]">
          <span>Keep This Screen Open Until Connected. The TV Launches Automatically Once Paired.</span>
          {existingCred?.device_id && existingCred?.venue_id && phase === 'waiting' && (
            <SatinButton
              variant="secondary"
              type="button"
              onClick={() => {
                const resumeUrl = buildWaitlistScreenUrl(existingCred.device_id, existingCred.venue_id);
                if (resumeUrl) router.replace(resumeUrl);
              }}
              className="px-3 py-1.5 rounded-lg text-[#F2F7FF] font-semibold inline-flex items-center gap-1.5"
            >
              Resume {existingCred.device_name || existingCred.device_id}
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </SatinButton>
          )}
        </footer>
      </main>
    </>
  );
}
