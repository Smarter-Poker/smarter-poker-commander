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
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../src/components/seo/SEOHead';

function TvIcon({ size = 24, color = 'currentColor', ...rest }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...rest}>
      <rect width="20" height="15" x="2" y="7" rx="2" ry="2" />
      <polyline points="17 2 12 7 7 2" />
    </svg>
  );
}

function CheckCircle2Icon({ size = 24, color = 'currentColor', ...rest }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...rest}>
      <circle cx="12" cy="12" r="10" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

function RefreshCwIcon({ size = 24, color = 'currentColor', ...rest }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...rest}>
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
      <path d="M8 16H3v5" />
    </svg>
  );
}

function SmartphoneIcon({ size = 24, color = 'currentColor', ...rest }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...rest}>
      <rect width="14" height="20" x="5" y="2" rx="2" ry="2" />
      <path d="M12 18h.01" />
    </svg>
  );
}

const JackpotCelebrationOverlay = dynamic(
  () => import('../src/components/commander/displays/JackpotCelebrationOverlay'),
  { ssr: false }
);
import { useQrImage } from '../src/lib/commander/useQrImage';
import {
  DEVICE_CREDENTIAL_HEADER,
  clearAllTvCredentials,
  clearTvCredentialIfCurrent,
  tvCredentialHeaders,
  getDeviceCredential,
  getTvCredential,
  reconnectTvCredential,
  setTvCredential,
  storeDeviceCredential,
} from '../src/lib/commander/deviceCredentialClient';
import { detectTvBrandFromUA, tvPairChannelName, TV_PAIR_TTL_MS } from '../src/lib/commander/tvPairing';
import { apiData } from '../src/lib/commander/apiShape';
import useWakeLock from '../src/hooks/useWakeLock';
import { TV_PAIR_POLL_MS } from '../src/lib/requestPace/publicRoomBudget.mjs';
import { useTvBurnInShield } from '../src/lib/commander/tvBurnInShield';

const loadTvBurnInShield = () => import('../src/lib/commander/tvBurnInShield');

const PAIRED_TV_STORAGE_KEY = 'commander_paired_tv_v1';
const PENDING_CODE_STORAGE_KEY = 'commander_pending_pair_code_v1';
const PENDING_TIME_KEY = PENDING_CODE_STORAGE_KEY + '_issued';
const PENDING_SECRET_KEY = 'commander_pending_pair_secret_v1';
const AUTO_RETRY_FIRST_MS = 5000;
const AUTO_RETRY_MAX_MS = 60000;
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
      const age = Date.now() - Number(sessionStorage.getItem(PENDING_TIME_KEY));
      if (age >= 0 && age < TV_PAIR_TTL_MS && /^[2-9A-HJ-NP-Z]{6}$/.test(existing)) return existing;
    } catch { /* ignore */ }
  }
  const fresh = generatePairingCode();
  try {
    sessionStorage.setItem(PENDING_CODE_STORAGE_KEY, fresh);
    sessionStorage.setItem(PENDING_TIME_KEY, String(Date.now()));
    sessionStorage.removeItem(PENDING_SECRET_KEY);
  } catch { /* session storage unavailable */ }
  return fresh;
}

function generatePollSecret() {
  const bytes = new Uint8Array(32);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 32; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

function readStoredPollSecret(code) {
  if (typeof window === 'undefined' || !code) return '';
  try {
    const raw = sessionStorage.getItem(PENDING_SECRET_KEY);
    if (!raw) return '';
    const parsed = JSON.parse(raw);
    if (parsed && parsed.code === code && typeof parsed.secret === 'string' && parsed.secret.length >= 16) {
      return parsed.secret;
    }
  } catch { /* ignore */ }
  return '';
}

function storePollSecret(code, secret) {
  if (typeof window === 'undefined' || !code || typeof secret !== 'string' || secret.length < 16) return;
  try {
    sessionStorage.setItem(PENDING_SECRET_KEY, JSON.stringify({ code, secret }));
  } catch { /* ignore */ }
}

function ensurePollSecret(code) {
  const existing = readStoredPollSecret(code);
  if (existing) return existing;
  const fresh = generatePollSecret();
  storePollSecret(code, fresh);
  return fresh;
}

export default function TvPairingPage() {
  const router = useRouter();
  useWakeLock();
  const [pairCode, setPairCode] = useState('');
  const [origin, setOrigin] = useState('');
  const [status, setStatus] = useState('checking');
  const launchedRef = useRef(false);
  const [resumeAttempt, setResumeAttempt] = useState(0);
  const autoRetriesRef = useRef(0);
  const renewedAtRef = useRef(0);
  const retryResume = useCallback(() => {
    launchedRef.current = false;
    setStatus('checking');
    setResumeAttempt(value => value + 1);
  }, []);
  useEffect(() => {
    if (status !== 'interrupted') return undefined;
    window.addEventListener('online', retryResume);
    return () => window.removeEventListener('online', retryResume);
  }, [status, retryResume]);
  const [pairedInfo, setPairedInfo] = useState(null);
  const [activeCelebration, setActiveCelebration] = useState(null);
  const announcedCodeRef = useRef('');
  const pollSecretRef = useRef('');
  const pollClaimRef = useRef(null);
  const burnInShield = useTvBurnInShield({ enabled: true });
  const [burnInOrbit, setBurnInOrbit] = useState({
    dx: -2,
    dy: -2,
    transform: 'translate3d(-2px, -2px, 0)',
  });
  const [afterHoursDim, setAfterHoursDim] = useState({
    isAfterHours: false,
    opacity: 1,
    brightnessFilter: 'none',
  });
  const refreshTvBurnInShield = useCallback((nowMs = Date.now()) => {
    loadTvBurnInShield()
      .then((mod) => {
        if (typeof mod?.computeBurnInPixelOrbit === 'function') {
          setBurnInOrbit(mod.computeBurnInPixelOrbit(nowMs));
        }
        if (typeof mod?.computeAfterHoursDimState === 'function') {
          setAfterHoursDim(mod.computeAfterHoursDimState({ now: new Date(nowMs) }));
        }
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    refreshTvBurnInShield(Date.now());
  }, [refreshTvBurnInShield]);

  const rawVenueParam = router.query.v ?? router.query.venue ?? router.query.venue_id;
  const venueParamStr = Array.isArray(rawVenueParam) ? String(rawVenueParam[0] || '').trim() : String(rawVenueParam || '').trim();
  const requestedVenueId = /^\d+$/.test(venueParamStr) && Number(venueParamStr) > 0 ? Number(venueParamStr) : null;

  // Set when a display screen sent this TV here because its pairing could not be recovered.
  const rawLost = router.query.device_id;
  const lostDeviceId = router.query.lost === '1' && typeof rawLost === 'string' && /^[a-zA-Z0-9._:-]{2,128}$/.test(rawLost.trim()) ? rawLost.trim() : '';
  const lostPairing = router.query.lost === '1';

  // Nobody stands at a wall TV with a remote. A connection that failed (a stick starting before the
  // Wi-Fi does, a server hiccup) is tried again by itself, soon at first and then once a minute.
  useEffect(() => {
    if (status !== 'interrupted' && status !== 'unavailable') return undefined;
    const wait = Math.min(AUTO_RETRY_MAX_MS, AUTO_RETRY_FIRST_MS * 2 ** Math.min(autoRetriesRef.current, 6));
    const timer = setTimeout(() => {
      autoRetriesRef.current += 1;
      if (status === 'interrupted') { retryResume(); return; }
      // The code on screen was never registered: announce the same code again.
      announcedCodeRef.current = '';
      setStatus('waiting');
    }, wait);
    return () => clearTimeout(timer);
  }, [status, retryResume]);

  const resetPairing = useCallback(() => {
    launchedRef.current = false;
    announcedCodeRef.current = '';
    pollSecretRef.current = '';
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
    if (forceReset && !resumeAttempt) {
      resetPairing();
      return undefined;
    }

    let cancelled = false;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    const attemptResume = async (retryFreshCredential = true) => {
      try {
        let saved;
        try { saved = JSON.parse(localStorage.getItem(PAIRED_TV_STORAGE_KEY) || 'null'); } catch { /* Prefer the canonical credential. */ }
        let tvCred = getTvCredential(null);
        // Nothing usable in browser storage: the saved pairing may still stand (tvReconnect.js).
        if (!tvCred && !(saved?.device_id && saved?.venue_id && getDeviceCredential(saved.venue_id, null))) {
          const recovered = await reconnectTvCredential({ deviceId: lostDeviceId || null, force: true });
          if (cancelled) return;
          if (recovered.ok) tvCred = getTvCredential(null);
        }
        if (!tvCred && saved?.device_id && saved?.venue_id) {
          const legacyToken = getDeviceCredential(saved.venue_id, null);
          if (legacyToken) {
            setTvCredential({ token: legacyToken, device_id: saved.device_id, venue_id: saved.venue_id, device_name: saved.device_name || '', source: 'tv_short' });
          }
        }
        const resumeDeviceId = tvCred?.device_id || saved?.device_id || '';
        const resumeVenueId = tvCred?.venue_id || saved?.venue_id || '';
        const resumeHeaders = tvCredentialHeaders(resumeDeviceId, resumeVenueId);
        if (resumeDeviceId && resumeVenueId && resumeHeaders[DEVICE_CREDENTIAL_HEADER]) {
          setStatus('resuming');
          const res = await fetch(
            `/api/commander/displays/${encodeURIComponent(resumeDeviceId)}/config`,
            {
              signal: controller.signal,
              headers: resumeHeaders,
              cache: 'no-store',
            }
          );
          if (cancelled) return;
          if (res.ok) {
            const json = await res.json().catch(() => null);
            const payloadData = apiData(json);
            const display = payloadData?.display || null;
            const candidateCelebration = payloadData?.active_celebration
              || display?.active_celebration
              || display?.config?.active_celebration
              || null;
            if (
              candidateCelebration?.tv_celebration_until
              && Date.parse(String(candidateCelebration.tv_celebration_until)) > Date.now()
            ) {
              setActiveCelebration(candidateCelebration);
            }
            if (cancelled) return;
            if (display && display.device_id === resumeDeviceId && String(display.venue_id) === String(resumeVenueId)) {
              const mode = String(display.display_mode || 'waitlist').toLowerCase();
              const screen = mode === 'rotation'
                ? (Array.isArray(display.rotation_screens) && display.rotation_screens[0] ? display.rotation_screens[0] : 'waitlist')
                : mode;
              const { buildScreenUrl } = await import('../src/hooks/useDisplayHeartbeat');
              const target = buildScreenUrl(
                screen,
                display.device_id,
                display.venue_id,
                display.clock_tournament_id,
                display.config?.stream_overlay || null
              ) || `/commander/displays/waitlist?device_id=${encodeURIComponent(display.device_id)}&venue_id=${encodeURIComponent(display.venue_id)}`;
              launchedRef.current = true;
              const navigated = await router.replace(target);
              if (!navigated && !cancelled) setStatus('interrupted');
              return;
            }
          }
          if (res.status !== 401 && res.status !== 404) {
            setStatus('interrupted');
            return;
          }
          clearTvCredentialIfCurrent(resumeDeviceId, resumeVenueId, resumeHeaders[DEVICE_CREDENTIAL_HEADER]);
          if (retryFreshCredential) {
            const current = getTvCredential(null);
            const latest = tvCredentialHeaders(current?.device_id || resumeDeviceId, current?.venue_id || resumeVenueId);
            if (latest[DEVICE_CREDENTIAL_HEADER] && latest[DEVICE_CREDENTIAL_HEADER] !== resumeHeaders[DEVICE_CREDENTIAL_HEADER]) {
              return attemptResume(false);
            }
          }
        }
      } catch {
        if (!cancelled) setStatus('interrupted');
        return;
      }

      if (!cancelled) {
        setPairCode(readOrCreatePendingCode(false));
        setStatus('waiting');
      }
    };

    attemptResume().finally(() => clearTimeout(timeout));
    return () => { cancelled = true; clearTimeout(timeout); controller.abort(); };
  }, [router.isReady, router.query.reset, router, resetPairing, resumeAttempt, lostDeviceId]);

  // 2. Poll GET /api/commander/displays/pair every 3s while awaiting staff claim.
  useEffect(() => {
    if (status !== 'waiting' || !pairCode || launchedRef.current) return undefined;
    const deviceId = `tv-${pairCode.toLowerCase()}`;
    let cancelled = false;
    let inFlight = false;
    let issuedAt;
    try { issuedAt = Number(sessionStorage.getItem(PENDING_TIME_KEY)); } catch { /* session-only code */ }
    const expires = setTimeout(() => {
      if (cancelled || launchedRef.current) return;
      // A fresh code replaces an expired one on screen. Saved pairings are not touched.
      announcedCodeRef.current = '';
      pollSecretRef.current = '';
      renewedAtRef.current = Date.now();
      setPairCode(readOrCreatePendingCode(true));
    }, Math.max(0, (Math.max(issuedAt || 0, renewedAtRef.current) || Date.now()) + TV_PAIR_TTL_MS - Date.now()));

    const pollClaim = async () => {
      refreshTvBurnInShield(Date.now());
      if (cancelled || inFlight || launchedRef.current) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      inFlight = true;
      try {
        let activeSecret = pollSecretRef.current || ensurePollSecret(pairCode);
        if (activeSecret && !pollSecretRef.current) {
          pollSecretRef.current = activeSecret;
        }

        const res = await fetch(
          `/api/commander/displays/pair?code=${encodeURIComponent(pairCode)}&device_id=${encodeURIComponent(deviceId)}`,
          {
            cache: 'no-store',
            credentials: 'same-origin',
            headers: activeSecret ? { 'x-tv-poll-secret': activeSecret } : {},
          }
        );
        if (!res.ok || cancelled) return;
        const json = await res.json().catch(() => null);
        if (cancelled) return;
        const data = apiData(json);
        const pollCelebration = data?.active_celebration || data?.high_hand_celebration || null;
        if (
          pollCelebration?.tv_celebration_until
          && Date.parse(String(pollCelebration.tv_celebration_until)) > Date.now()
        ) {
          setActiveCelebration(pollCelebration);
        }
        if (data?.paired && data.device_credential && data.venue_id && data.device_id) {
          launchedRef.current = true;
          const stored = setTvCredential({
            token: data.device_credential,
            source: 'tv_short',
            device_id: data.device_id,
            venue_id: data.venue_id,
            device_name: data.device_name || '',
            expires_at: data.expires_at || null,
          });
          if (!stored) {
            launchedRef.current = false;
            setStatus('storage');
            return;
          }
          storeDeviceCredential(data.venue_id, data.device_credential, data.expires_at || null, null);
          try {
            localStorage.setItem(PAIRED_TV_STORAGE_KEY, JSON.stringify({
              device_id: data.device_id,
              venue_id: data.venue_id,
              device_name: data.device_name || '',
            }));
            sessionStorage.removeItem(PENDING_CODE_STORAGE_KEY);
            sessionStorage.removeItem(PENDING_SECRET_KEY);
          } catch { /* ignore */ }
          pollSecretRef.current = '';
          setPairedInfo({
            ...data,
            target_url: data.target_url || `/commander/displays/waitlist?device_id=${encodeURIComponent(data.device_id)}&venue_id=${encodeURIComponent(data.venue_id)}`,
          });
          setStatus('paired');
        } else if (!cancelled && announcedCodeRef.current !== pairCode) {
          // H-35: Announce this waiting /tv screen once with our cryptographic
          // poll_secret so staff "Search For TVs" discovers Fire TV Sticks and
          // subsequent claim polls stay bound to this TV browser session.
          announcedCodeRef.current = pairCode;
          const w = Math.round(window.innerWidth || window.screen?.width || 0);
          const h = Math.round(window.innerHeight || window.screen?.height || 0);
          const announced = await fetch('/api/commander/displays/pair', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              ...(activeSecret ? { 'x-tv-poll-secret': activeSecret } : {}),
            },
            body: JSON.stringify({
              action: 'announce',
              source: 'tv_short',
              preferred_code: pairCode,
              preferred_device_id: deviceId,
              ...(activeSecret ? { poll_secret: activeSecret } : {}),
              ...(requestedVenueId ? { venue_id: requestedVenueId } : {}),
              screen_resolution: w > 0 && h > 0 ? `${w}x${h}` : '',
              orientation: h > w ? 'portrait' : 'landscape',
              tv_label: detectTvBrandFromUA(typeof navigator !== 'undefined' ? navigator.userAgent : ''),
            }),
          }).catch(() => null);
          if (cancelled) return;
          if (announced?.status === 409) {
            announcedCodeRef.current = '';
            pollSecretRef.current = '';
            setPairCode(readOrCreatePendingCode(true));
            return;
          }
          if (!announced?.ok) {
            setStatus('unavailable');
            return;
          }
          const annJson = await announced.json().catch(() => null);
          const annData = apiData(annJson);
          if (typeof annData?.poll_secret === 'string' && annData.poll_secret.length >= 16) {
            activeSecret = annData.poll_secret;
            pollSecretRef.current = activeSecret;
            storePollSecret(pairCode, activeSecret);
          }
          autoRetriesRef.current = 0;
        }
      } catch { /* retry next tick */ } finally {
        inFlight = false;
      }
    };

    pollClaimRef.current = pollClaim;
    pollClaim();
    const timer = setInterval(pollClaim, TV_PAIR_POLL_MS);
    return () => {
      cancelled = true;
      pollClaimRef.current = null;
      clearInterval(timer);
      clearTimeout(expires);
    };
  }, [status, pairCode, requestedVenueId, refreshTvBurnInShield]);

  // 2b. Subscribe to Realtime claimed broadcast post-mount so /tv wakes up in <1s without synchronous @supabase/supabase-js cold-boot weight.
  useEffect(() => {
    if (status !== 'waiting' || !pairCode || launchedRef.current) return undefined;
    const chName = tvPairChannelName(pairCode);
    if (!chName) return undefined;
    let cancelled = false;
    let activeSupabase = null;
    let channel = null;
    import('../src/lib/supabase')
      .then((mod) => {
        const sb = mod?.supabase || null;
        if (cancelled || launchedRef.current || !sb || typeof sb.channel !== 'function') return;
        activeSupabase = sb;
        try {
          channel = sb.channel(chName);
          channel
            .on('broadcast', { event: 'claimed' }, () => {
              if (!cancelled) pollClaimRef.current?.();
            })
            .subscribe();
        } catch {
          channel = null;
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (channel && activeSupabase && typeof activeSupabase.removeChannel === 'function') {
        try { activeSupabase.removeChannel(channel); } catch { /* ignore */ }
      }
      channel = null;
    };
  }, [status, pairCode]);

  // 3. Dedicated post-pair launch effect (never cancelled by status -> 'paired' transition).
  useEffect(() => {
    if (status !== 'paired' || !pairedInfo?.target_url) return undefined;
    const t = setTimeout(() => {
      router.replace(pairedInfo.target_url).then(ok => {
        if (!ok) setStatus('interrupted');
      }).catch(() => setStatus('interrupted'));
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
      <style dangerouslySetInnerHTML={{ __html: `
        html, body { overflow: hidden; }
        .cmd-pair-board > header,
        .cmd-pair-board > section,
        .cmd-pair-board > footer {
          transform: var(--tv-burnin-orbit, translate3d(0px, 0px, 0));
          will-change: transform;
        }
        @media (orientation: portrait) {
          .cmd-pair-board {
            --pair-columns: minmax(0, 1fr);
          }
          .cmd-pair-board .cmd-pair-steps img {
            width: min(52vw, 32vh) !important;
            height: min(52vw, 32vh) !important;
          }
        }
      ` }} />
      <main
        className="cmd-pair-board h-screen w-screen overflow-hidden flex flex-col justify-between select-none"
        data-tv-pairing-screen="1"
        data-tv-burn-in-shield={burnInShield.active ? 'active' : 'off'}
        data-tv-burnin-orbit={burnInOrbit.transform}
        data-tv-after-hours-dim={afterHoursDim.isAfterHours ? 'true' : 'false'}
        style={{
          background: '#040D18',
          color: '#F2F7FF',
          padding: 'calc(3vh + 2px) calc(3vw + 2px)',
          opacity: afterHoursDim.opacity,
          filter: afterHoursDim.brightnessFilter,
          '--tv-burnin-orbit': burnInShield.orbitStyle.transform || burnInOrbit.transform,
          ...burnInShield.orbitStyle,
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
              <TvIcon size={32} color="#F2F7FF" aria-hidden="true" />
            </div>
            <div>
              <div style={{ fontSize: 15, fontWeight: 800, letterSpacing: 3, textTransform: 'uppercase', color: '#BDD0E2' }}>
                Smarter.Poker Club Commander
              </div>
              <h1 style={{ fontSize: 'clamp(22px, 3.5vw, 36px)', fontWeight: 900, color: '#FFFFFF', lineHeight: 1.1, margin: 0 }}>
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
        {['interrupted', 'storage', 'unavailable'].includes(status) ? (
          <section role="alert" style={{ textAlign: 'center', fontSize: 26 }}>
            <p>{status === 'interrupted'
              ? 'Reconnecting By Itself. Check Wi-Fi If This Stays On Screen.'
              : status === 'storage' ? 'Allow Site Storage Before Pairing This TV.'
              : 'Getting A Code. Check Wi-Fi If This Stays On Screen.'}</p>
            <button type="button" autoFocus className="cmd-satin-btn" style={{ marginTop: 20, padding: 18 }}
              onClick={status === 'interrupted' ? retryResume : resetPairing}>
              {status === 'interrupted' ? 'Retry Connection' : 'New Code'}
            </button>
          </section>
        ) : status === 'paired' ? (
          <section style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', gap: 18 }}>
            <CheckCircle2Icon size={84} color="#1054AE" aria-hidden="true" />
            <div style={{ fontSize: 48, fontWeight: 900, color: '#FFFFFF' }}>
              TV Paired Successfully
            </div>
            <div style={{ fontSize: 26, fontWeight: 700, color: '#BDD0E2' }}>
              Launching {pairedInfo?.device_name || 'Your Room Display'}...
            </div>
          </section>
        ) : status === 'resuming' || status === 'checking' ? (
          <section style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', gap: 16 }}>
            <TvIcon size={68} color="#1054AE" aria-hidden="true" />
            <div style={{ fontSize: 36, fontWeight: 800, color: '#FFFFFF' }}>
              {status === 'resuming' ? 'Reconnecting Paired Wall TV...' : 'Preparing Pairing Code...'}
            </div>
          </section>
        ) : (
          <section className="cmd-pair-steps" style={{ flex: 1, display: 'grid', gridTemplateColumns: 'var(--pair-columns, minmax(0, 1.25fr) minmax(0, 0.75fr))', gap: '3vw', alignItems: 'center', minHeight: 0, padding: '2vh 0' }}>
            {/* Left: Pairing Code + Instructions */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '2vh' }}>
              <div>
                <div style={{ fontSize: 20, fontWeight: 800, letterSpacing: 2, textTransform: 'uppercase', color: '#BDD0E2', marginBottom: 12 }}>
                  Pairing Code
                </div>
                <div
                  data-tv-pair-code={pairCode}
                  style={{
                    display: 'inline-block',
                    padding: '2vh 3vw',
                    borderRadius: 20,
                    background: '#0A1829',
                    border: '3px solid #1054AE',
                    fontSize: 'min(7vw, 11vh)',
                    fontWeight: 900,
                    letterSpacing: '0.5vw', whiteSpace: 'nowrap',
                    color: '#FFFFFF',
                    fontFamily: 'monospace',
                    lineHeight: 1,
                    boxShadow: '0 14px 40px rgba(0,0,0,0.6)',
                  }}
                >
                  {formattedCode}
                </div>
              </div>

              <ol style={{ display: 'flex', flexDirection: 'column', gap: '1.5vh', listStyle: 'none', margin: 0, padding: 0, fontSize: 'clamp(15px, min(4.8vw, 2.7vh), 28px)', lineHeight: 1.35, color: '#F2F7FF' }}>
                <li style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                  <span style={{ width: 38, height: 38, borderRadius: 999, background: '#1054AE', color: '#FFFFFF', fontWeight: 900, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>1</span>
                  <span>{lostPairing
                    ? <>This Screen Lost Its Pairing. Open <strong>Displays</strong> In Club Commander And Press <strong>Reconnect</strong> On This TV.</>
                    : <>Scan With A Staff Phone Or Open <strong>Displays</strong> In Club Commander.</>}</span>
                </li>
                <li style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                  <span style={{ width: 38, height: 38, borderRadius: 999, background: '#1054AE', color: '#FFFFFF', fontWeight: 900, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>2</span>
                  <span>{lostPairing ? 'Enter This Code. Its Name, Screen And Settings Are Kept.' : 'Enter This Code And Choose A Screen.'}</span>
                </li>
                <li style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                  <span style={{ width: 38, height: 38, borderRadius: 999, background: '#1054AE', color: '#FFFFFF', fontWeight: 900, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>3</span>
                  <span>Open Commander TV After Restarting The Fire Stick.</span>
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
                  <RefreshCwIcon size={18} aria-hidden="true" />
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
              padding: '2vh',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '2vh',
              textAlign: 'center',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 22, fontWeight: 800, color: '#FFFFFF' }}>
                <SmartphoneIcon size={24} color="#1054AE" aria-hidden="true" />
                <span>Scan With Staff Phone</span>
              </div>
              {qrUrl ? (
                <img
                  src={qrUrl}
                  alt="Scan To Pair Wall TV"
                  style={{ width: 'min(26vw, 44vh)', height: 'min(26vw, 44vh)', borderRadius: 16, background: '#FFFFFF', padding: 14 }}
                />
              ) : (
                <div style={{ width: 'min(26vw, 44vh)', height: 'min(26vw, 44vh)', borderRadius: 16, background: '#040D18', border: '1px solid #354D66', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#BDD0E2', fontSize: 18 }}>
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
          paddingTop: '1.5vh',
          fontSize: 'clamp(13px, 1.5vw, 18px)',
          color: '#BDD0E2',
        }}>
          <span>Press OK On Fire TV Remote For Fullscreen · Press Menu For Diagnostics</span>
          <span style={{ fontWeight: 700, color: '#F2F7FF' }}>Powered By Smarter.Poker</span>
        </footer>
        {activeCelebration && Date.parse(String(activeCelebration.tv_celebration_until || '')) > Date.now() && (
          <JackpotCelebrationOverlay
            celebration={activeCelebration}
            onExpired={() => setActiveCelebration(null)}
          />
        )}
      </main>
    </>
  );
}
