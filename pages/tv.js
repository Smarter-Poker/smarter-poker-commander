/**
 * Zero-Typing Wall TV Pairing Page
 * Route: https://commander.smarter.poker/tv
 *
 * Open this 28-character URL on any Amazon Fire TV Stick, Apple TV, Smart TV,
 * or wall monitor.
 * - If this TV was already paired, immediately verifies its stored floor device
 *   credential and launches its assigned display board.
 * - Otherwise generates a crisp 6-character code + QR code so staff can scan
 *   with a phone or type the 6 characters in /commander/displays -> Pair TV.
 *   The TV receives its signed device credential automatically and launches.
 */
import { useEffect, useState, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import { Tv, CheckCircle2, RefreshCw, Smartphone } from 'lucide-react';
import SEOHead from '../src/components/seo/SEOHead';
import { useQrImage } from '../src/lib/commander/useQrImage';
import {
  DEVICE_CREDENTIAL_HEADER,
  clearAllTvCredentials,
  clearTvCredentialIfCurrent,
  tvCredentialHeaders,
  getDeviceCredential,
  getTvCredential,
  setTvCredential,
  storeDeviceCredential,
} from '../src/lib/commander/deviceCredentialClient';
import { detectTvBrandFromUA, tvPairChannelName } from '../src/lib/commander/tvPairing';
import { supabase } from '../src/lib/supabase';
import { buildScreenUrl } from '../src/hooks/useDisplayHeartbeat';
import { apiData } from '../src/lib/commander/apiShape';
import useWakeLock from '../src/hooks/useWakeLock';

const PAIRED_TV_STORAGE_KEY = 'commander_paired_tv_v1';
const PENDING_CODE_STORAGE_KEY = 'commander_pending_pair_code_v1';
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function generatePairingCode() {
  const bytes = new Uint8Array(6);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 6; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  for (let i = 0; i < 6; i += 1) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

function readOrCreatePendingCode(forceFresh = false) {
  if (typeof window === 'undefined') return '';
  if (!forceFresh) {
    try {
      const existing = sessionStorage.getItem(PENDING_CODE_STORAGE_KEY) || '';
      if (/^[2-9A-HJ-NP-Z]{6}$/.test(existing)) return existing;
    } catch { /* ignore */ }
  }
  const fresh = generatePairingCode();
  try { sessionStorage.setItem(PENDING_CODE_STORAGE_KEY, fresh); } catch { /* ignore */ }
  return fresh;
}

export default function TvPairingPage() {
  const router = useRouter();
  useWakeLock();
  const [pairCode, setPairCode] = useState('');
  const [origin, setOrigin] = useState('');
  const [status, setStatus] = useState('checking'); // checking | waiting | paired | resuming
  const [pairedInfo, setPairedInfo] = useState(null);
  const launchedRef = useRef(false);
  const announcedCodeRef = useRef('');
  const pollClaimRef = useRef(null);

  const rawVenueParam = router.query.v ?? router.query.venue ?? router.query.venue_id;
  const venueParamStr = Array.isArray(rawVenueParam) ? String(rawVenueParam[0] || '').trim() : String(rawVenueParam || '').trim();
  const requestedVenueId = /^\d+$/.test(venueParamStr) && Number(venueParamStr) > 0 ? Number(venueParamStr) : null;

  const resetPairing = useCallback(() => {
    launchedRef.current = false;
    announcedCodeRef.current = '';
    clearAllTvCredentials();
    const nextCode = readOrCreatePendingCode(true);
    setPairCode(nextCode);
    setPairedInfo(null);
    setStatus('waiting');
  }, []);

  // 1. On mount: resume already-paired TV immediately, or enter zero-typing code pairing.
  useEffect(() => {
    if (!router.isReady || typeof window === 'undefined') return undefined;
    setOrigin(window.location.origin);

    const forceReset = router.query.reset === '1' || router.query.reset === 'true';
    if (forceReset) {
      resetPairing();
      return undefined;
    }

    let cancelled = false;
    const attemptResume = async (retryFreshCredential = true) => {
      try {
        const raw = localStorage.getItem(PAIRED_TV_STORAGE_KEY);
        const saved = raw ? JSON.parse(raw) : null;
        const tvCred = getTvCredential(null);
        if (!tvCred && saved?.device_id && saved?.venue_id) {
          const legacyToken = getDeviceCredential(saved.venue_id, null);
          if (legacyToken) {
            setTvCredential({ token: legacyToken, device_id: saved.device_id, venue_id: saved.venue_id, device_name: saved.device_name || '', source: 'tv_short' });
          }
        }
        const resumeDeviceId = tvCred?.device_id || saved?.device_id || '';
        const resumeVenueId = tvCred?.venue_id || saved?.venue_id || '';
        const resumeHeaders = tvCredentialHeaders(resumeDeviceId, resumeVenueId);
        if (resumeDeviceId && resumeVenueId) {
          setStatus('resuming');
          const res = await fetch(
            `/api/commander/displays/${encodeURIComponent(resumeDeviceId)}/config`,
            {
              headers: resumeHeaders,
              cache: 'no-store',
            }
          );
          if (cancelled) return;
          if (res.ok) {
            const json = await res.json().catch(() => null);
            const display = apiData(json)?.display || null;
            if (display) {
              const mode = String(display.display_mode || 'waitlist').toLowerCase();
              const screen = mode === 'rotation'
                ? (Array.isArray(display.rotation_screens) && display.rotation_screens[0] ? display.rotation_screens[0] : 'waitlist')
                : mode;
              const target = buildScreenUrl(
                screen,
                display.device_id,
                display.venue_id,
                display.clock_tournament_id,
                display.config?.stream_overlay || null
              ) || `/commander/displays/waitlist?device_id=${encodeURIComponent(display.device_id)}&venue_id=${encodeURIComponent(display.venue_id)}`;
              launchedRef.current = true;
              router.replace(target).catch(() => {});
              return;
            }
          } else if (res.status === 401 || res.status === 404) {
            clearTvCredentialIfCurrent(resumeDeviceId, resumeVenueId, resumeHeaders[DEVICE_CREDENTIAL_HEADER]);
            if (retryFreshCredential) {
              const current = getTvCredential(null);
              const latest = tvCredentialHeaders(current?.device_id || resumeDeviceId, current?.venue_id || resumeVenueId);
              if (latest[DEVICE_CREDENTIAL_HEADER] && latest[DEVICE_CREDENTIAL_HEADER] !== resumeHeaders[DEVICE_CREDENTIAL_HEADER]) {
                return attemptResume(false);
              }
            }
          }
        }
      } catch { /* fall through to pairing screen */ }

      if (!cancelled) {
        setPairCode(readOrCreatePendingCode(false));
        setStatus('waiting');
      }
    };

    attemptResume();
    return () => { cancelled = true; };
  }, [router.isReady, router.query.reset, router, resetPairing]);

  // 2. Poll GET /api/commander/displays/pair every 3s while awaiting staff claim.
  useEffect(() => {
    if (status !== 'waiting' || !pairCode || launchedRef.current) return undefined;
    const deviceId = `tv-${pairCode.toLowerCase()}`;
    let cancelled = false;
    let inFlight = false;

    const pollClaim = async () => {
      if (cancelled || inFlight || launchedRef.current) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      inFlight = true;
      try {
        const res = await fetch(
          `/api/commander/displays/pair?code=${encodeURIComponent(pairCode)}&device_id=${encodeURIComponent(deviceId)}`,
          { cache: 'no-store' }
        );
        if (!res.ok || cancelled) return;
        const json = await res.json().catch(() => null);
        const data = apiData(json);
        if (data?.paired && data.device_credential && data.venue_id && data.device_id) {
          launchedRef.current = true;
          setTvCredential({
            token: data.device_credential,
            source: 'tv_short',
            device_id: data.device_id,
            venue_id: data.venue_id,
            device_name: data.device_name || '',
            expires_at: data.expires_at || null,
          });
          storeDeviceCredential(data.venue_id, data.device_credential, data.expires_at || null, null);
          try {
            localStorage.setItem(PAIRED_TV_STORAGE_KEY, JSON.stringify({
              device_id: data.device_id,
              venue_id: data.venue_id,
              device_name: data.device_name || '',
            }));
            sessionStorage.removeItem(PENDING_CODE_STORAGE_KEY);
          } catch { /* ignore */ }
          setPairedInfo({
            ...data,
            target_url: data.target_url || `/commander/displays/waitlist?device_id=${encodeURIComponent(data.device_id)}&venue_id=${encodeURIComponent(data.venue_id)}`,
          });
          setStatus('paired');
        } else if (!cancelled && announcedCodeRef.current !== pairCode) {
          // Announce this waiting /tv screen once so staff "Search For TVs"
          // discovers Fire TV Sticks and native Kiosk APKs automatically.
          announcedCodeRef.current = pairCode;
          const w = Math.round(window.innerWidth || window.screen?.width || 0);
          const h = Math.round(window.innerHeight || window.screen?.height || 0);
          fetch('/api/commander/displays/pair', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'announce',
              source: 'tv_short',
              preferred_code: pairCode,
              preferred_device_id: deviceId,
              ...(requestedVenueId ? { venue_id: requestedVenueId } : {}),
              screen_resolution: w > 0 && h > 0 ? `${w}x${h}` : '',
              orientation: h > w ? 'portrait' : 'landscape',
              tv_label: detectTvBrandFromUA(typeof navigator !== 'undefined' ? navigator.userAgent : ''),
            }),
          }).catch(() => {});
        }
      } catch { /* retry next tick */ } finally {
        inFlight = false;
      }
    };

    pollClaimRef.current = pollClaim;
    pollClaim();
    const timer = setInterval(pollClaim, 3000);
    return () => {
      cancelled = true;
      pollClaimRef.current = null;
      clearInterval(timer);
    };
  }, [status, pairCode, requestedVenueId]);

  // 2b. Subscribe to Realtime claimed broadcast so /tv wakes up in <1s when staff pairs it.
  useEffect(() => {
    if (status !== 'waiting' || !pairCode || launchedRef.current) return undefined;
    if (!supabase || typeof supabase.channel !== 'function') return undefined;
    const chName = tvPairChannelName(pairCode);
    if (!chName) return undefined;
    let channel = null;
    try {
      channel = supabase.channel(chName);
      channel
        .on('broadcast', { event: 'claimed' }, () => {
          pollClaimRef.current?.();
        })
        .subscribe();
    } catch {
      channel = null;
    }
    return () => {
      if (channel && typeof supabase.removeChannel === 'function') {
        try { supabase.removeChannel(channel); } catch { /* ignore */ }
      }
    };
  }, [status, pairCode]);

  // 3. Dedicated post-pair launch effect (never cancelled by status -> 'paired' transition).
  useEffect(() => {
    if (status !== 'paired' || !pairedInfo?.target_url) return undefined;
    const t = setTimeout(() => {
      router.replace(pairedInfo.target_url).catch(() => {});
    }, 800);
    return () => clearTimeout(t);
  }, [status, pairedInfo, router]);

  const deviceId = pairCode ? `tv-${pairCode.toLowerCase()}` : '';
  const claimUrl = origin && pairCode
    ? `${origin}/commander/displays?claim_tv=${encodeURIComponent(pairCode)}&device_id=${encodeURIComponent(deviceId)}`
    : '';
  const qrUrl = useQrImage(claimUrl);
  const formattedCode = pairCode ? `${pairCode.slice(0, 3)} ${pairCode.slice(3)}` : '--- ---';

  return (
    <>
      <SEOHead
        title="Pair Wall TV | Club Commander"
        description="Connect a poker room wall TV or Fire TV Stick to Club Commander in seconds."
        noindex={true}
      />
      <main
        className="h-screen w-screen overflow-hidden flex flex-col justify-between select-none"
        data-tv-pairing-screen="1"
        style={{
          background: '#040D18',
          color: '#F2F7FF',
          padding: '44px 64px 36px',
        }}
      >
        {/* Top Bar */}
        <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
            <div style={{
              width: 58,
              height: 58,
              borderRadius: 14,
              background: '#0A1829',
              border: '2px solid #1054AE',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}>
              <Tv size={32} color="#F2F7FF" aria-hidden="true" />
            </div>
            <div>
              <div style={{ fontSize: 15, fontWeight: 800, letterSpacing: 3, textTransform: 'uppercase', color: '#BDD0E2' }}>
                Smarter.Poker Club Commander
              </div>
              <h1 style={{ fontSize: 36, fontWeight: 900, color: '#FFFFFF', lineHeight: 1.1, margin: 0 }}>
                Wall TV Quick Pairing
              </h1>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            {requestedVenueId && (
              <div
                data-testid="tv-room-link-badge"
                style={{
                  padding: '10px 16px',
                  borderRadius: 999,
                  background: '#1054AE',
                  border: '1px solid #445E77',
                  fontSize: 16,
                  fontWeight: 800,
                  color: '#FFFFFF',
                }}
              >
                Room Link Active
              </div>
            )}
            <div style={{
              padding: '10px 18px',
              borderRadius: 999,
              background: '#0A1829',
              border: '1px solid #445E77',
              fontSize: 18,
              fontWeight: 700,
              color: '#BDD0E2',
            }}>
              commander.smarter.poker/tv
            </div>
          </div>
        </header>

        {/* Center Pairing Workspace */}
        {status === 'paired' ? (
          <section style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', gap: 18 }}>
            <CheckCircle2 size={84} color="#1054AE" aria-hidden="true" />
            <div style={{ fontSize: 48, fontWeight: 900, color: '#FFFFFF' }}>
              TV Paired Successfully
            </div>
            <div style={{ fontSize: 26, fontWeight: 700, color: '#BDD0E2' }}>
              Launching {pairedInfo?.device_name || 'Your Room Display'}...
            </div>
          </section>
        ) : status === 'resuming' || status === 'checking' ? (
          <section style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', gap: 16 }}>
            <Tv size={68} color="#1054AE" aria-hidden="true" />
            <div style={{ fontSize: 36, fontWeight: 800, color: '#FFFFFF' }}>
              {status === 'resuming' ? 'Reconnecting Paired Wall TV...' : 'Preparing Pairing Code...'}
            </div>
          </section>
        ) : (
          <section style={{ flex: 1, display: 'grid', gridTemplateColumns: '1.25fr 0.75fr', gap: 48, alignItems: 'center', minHeight: 0, padding: '24px 0' }}>
            {/* Left: Pairing Code + Instructions */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 26 }}>
              <div>
                <div style={{ fontSize: 20, fontWeight: 800, letterSpacing: 2, textTransform: 'uppercase', color: '#BDD0E2', marginBottom: 12 }}>
                  Pairing Code
                </div>
                <div
                  data-tv-pair-code={pairCode}
                  style={{
                    display: 'inline-block',
                    padding: '22px 44px',
                    borderRadius: 20,
                    background: '#0A1829',
                    border: '3px solid #1054AE',
                    fontSize: 92,
                    fontWeight: 900,
                    letterSpacing: 10,
                    color: '#FFFFFF',
                    fontFamily: 'monospace',
                    lineHeight: 1,
                    boxShadow: '0 14px 40px rgba(0,0,0,0.6)',
                  }}
                >
                  {formattedCode}
                </div>
              </div>

              <ol style={{ display: 'flex', flexDirection: 'column', gap: 14, listStyle: 'none', margin: 0, padding: 0, fontSize: 24, lineHeight: 1.35, color: '#F2F7FF' }}>
                <li style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                  <span style={{ width: 38, height: 38, borderRadius: 999, background: '#1054AE', color: '#FFFFFF', fontWeight: 900, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>1</span>
                  <span>Scan The QR Code With Any Staff Phone Or Open <strong>Displays</strong> In Club Commander.</span>
                </li>
                <li style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                  <span style={{ width: 38, height: 38, borderRadius: 999, background: '#1054AE', color: '#FFFFFF', fontWeight: 900, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>2</span>
                  <span>Enter The 6-Character Code Above And Choose Waitlist, Live Clock, Or Auto-Rotate.</span>
                </li>
                <li style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                  <span style={{ width: 38, height: 38, borderRadius: 999, background: '#1054AE', color: '#FFFFFF', fontWeight: 900, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>3</span>
                  <span>This TV Stays Awake And Remembers Its Pairing. Open Commander TV After Restarting The Fire Stick.</span>
                </li>
              </ol>

              <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                <button
                  type="button"
                  className="cmd-satin-btn"
                  data-variant="secondary"
                  onClick={resetPairing}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 10,
                    minHeight: 48,
                    padding: '10px 20px',
                    borderRadius: 12,
                    fontSize: 18,
                    fontWeight: 700,
                    color: '#F2F7FF',
                    cursor: 'pointer',
                  }}
                >
                  <RefreshCw size={18} aria-hidden="true" />
                  <span>New Code</span>
                </button>
                <span style={{ fontSize: 18, color: '#BDD0E2', fontWeight: 600 }}>
                  Waiting For Staff Confirmation...
                </span>
              </div>
            </div>

            {/* Right: Giant Scan-To-Pair QR Card */}
            <div style={{
              background: '#0A1829',
              border: '2px solid #445E77',
              borderRadius: 24,
              padding: 32,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 18,
              textAlign: 'center',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 22, fontWeight: 800, color: '#FFFFFF' }}>
                <Smartphone size={24} color="#1054AE" aria-hidden="true" />
                <span>Scan With Staff Phone</span>
              </div>
              {qrUrl ? (
                <img
                  src={qrUrl}
                  alt="Scan To Pair Wall TV"
                  style={{ width: 320, height: 320, borderRadius: 16, background: '#FFFFFF', padding: 14 }}
                />
              ) : (
                <div style={{ width: 320, height: 320, borderRadius: 16, background: '#040D18', border: '1px solid #354D66', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#BDD0E2', fontSize: 18 }}>
                  Generating QR...
                </div>
              )}
              <div style={{ fontSize: 16, color: '#BDD0E2', fontWeight: 600 }}>
                Device ID: <span style={{ color: '#FFFFFF', fontFamily: 'monospace' }}>{deviceId}</span>
              </div>
            </div>
          </section>
        )}

        {/* Bottom Footer Row */}
        <footer style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          borderTop: '1px solid #354D66',
          paddingTop: 16,
          fontSize: 18,
          color: '#BDD0E2',
        }}>
          <span>Press OK On Fire TV Remote For Fullscreen · Press Menu For Diagnostics</span>
          <span style={{ fontWeight: 700, color: '#F2F7FF' }}>Powered By Smarter.Poker</span>
        </footer>
      </main>
    </>
  );
}
