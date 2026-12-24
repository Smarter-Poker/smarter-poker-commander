/**
 * Customer-Facing Counter Screen (2026-12-13).
 *
 * An iPad on the counter, paired to ONE staff desk with a 6-character code
 * the staff screen shows (Add Member -> Counter Screen). No staff login.
 * While staff enroll a player, this screen shows the player only:
 *   - their own name and contact, to tap "Looks Right" or flag a correction,
 *   - the Club Rules & Waiver with a signature pad (the signature goes back
 *     to the staff enrollment exactly like the desk's own pad),
 *   - an optional live selfie, and
 *   - their finished Digital Member Card QR.
 * When idle it shows the club welcome screen. Everything it receives passes
 * sanitizeDeskSnapshot, so no ID numbers, dates of birth, addresses, ID
 * images, staff names, other members or drawer totals can ever reach it.
 * Player data lives in React state only and is never written to storage.
 * The only thing stored on the iPad is its signed pairing token.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, AlertTriangle, Camera, PenTool, Loader2, RotateCcw } from 'lucide-react';
import SEOHead from '../../src/components/seo/SEOHead';
import { SatinButton, SatinBadge, SatinChip } from '../../src/components/commander/shared/Satin';
import { apiData } from '../../src/lib/commander/apiShape';
import useWakeLock from '../../src/hooks/useWakeLock';
import { qrImageUrl } from '../../src/lib/commander/qrSymbol';
import { SUPPORTED_LANGS, LANG_LABELS, getCommanderLang, setCommanderLang } from '../../src/lib/commander/i18n';
import { deskT } from '../../src/lib/commander/deskDisplayI18n';
import { DESK_DISPLAY_POLL_MS } from '../../src/lib/requestPace/publicRoomBudget.mjs';
import {
  createDeskDisplayChannel,
  sanitizeDeskSnapshot,
  normalizeDeskPairCode,
  DESK_FLAG_FIELDS,
  MAX_SIGNATURE_DATA_URL,
  MAX_SELFIE_DATA_URL,
} from '../../src/lib/commander/deskDisplayMirror';

const TOKEN_KEY = 'commander_desk_display_token';
const DEVICE_API = '/api/commander/desk-display/device';
// The public feed's cap is computed from this pace (publicRoomBudget.mjs).
const STATUS_POLL_MS = DESK_DISPLAY_POLL_MS;
const COMPLETE_TO_IDLE_MS = 120000;
const MIN_STROKE_PX = 40;
const BLUE = '#2D53D3';

function readToken() {
  try { return window.localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
}
function writeToken(token) {
  try {
    if (token) window.localStorage.setItem(TOKEN_KEY, token);
    else window.localStorage.removeItem(TOKEN_KEY);
  } catch { /* storage unavailable */ }
}

async function postDevice(body, token) {
  const res = await fetch(DEVICE_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { 'x-desk-display-token': token } : {}) },
    body: JSON.stringify(body),
    credentials: 'omit',
    cache: 'no-store',
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, ok: res.ok && json?.success !== false, data: json?.data || null, error: json?.error || null };
}

function money(n) {
  if (n === null || n === undefined) return '';
  return `$${Number(n).toFixed(2)}`;
}

function isCounterTournamentLateRegOpen(tourney) {
  if (!tourney || typeof tourney !== 'object') return false;
  if (typeof tourney.late_reg_open === 'boolean') return tourney.late_reg_open;
  if (typeof tourney.late_registration_open === 'boolean') return tourney.late_registration_open;
  const cs = tourney.clock_state || tourney.settings?.clock_state || {};
  if (typeof cs.late_reg_open === 'boolean') return cs.late_reg_open;
  const lateLevels = Number(tourney.late_registration_levels) || 0;
  if (lateLevels <= 0) return false;
  const currentIdx = Math.max(0, Number(tourney.current_level) || 0);
  const structure = Array.isArray(tourney.blind_structure) ? tourney.blind_structure : [];
  if (structure.length > 0) {
    let playCount = 0;
    for (let i = 0; i <= currentIdx && i < structure.length; i += 1) {
      if (!structure[i]?.is_break && !structure[i]?.isBreak) playCount += 1;
    }
    return playCount <= lateLevels;
  }
  return currentIdx < lateLevels;
}

function resolveCounterTournamentBadge(tourney) {
  const status = String(tourney?.status || '').trim().toLowerCase();
  const cs = (tourney?.clock_state && typeof tourney.clock_state === 'object')
    ? tourney.clock_state
    : ((tourney?.settings?.clock_state && typeof tourney.settings.clock_state === 'object') ? tourney.settings.clock_state : {});
  const onBreak = status === 'break' || Boolean(cs.on_break || tourney?.on_break);
  const isPaused = status === 'paused' || Boolean(cs.status === 'paused' || cs.isPaused || tourney?.is_paused);
  const pauseReason = cs.pause_reason || cs.pauseReason || tourney?.pause_reason || tourney?.pauseReason || null;
  if (onBreak) return { label: 'On Break', tone: 'default' };
  if (isPaused) return { label: pauseReason ? `Paused · ${pauseReason}` : 'Paused', tone: 'danger' };
  if (status === 'final_table') return { label: 'Final Table', tone: 'default' };
  if (status === 'registering' || status === 'registration') return { label: 'Reg Open', tone: 'default' };
  if (status === 'running' || status === 'hand_for_hand') {
    if (isCounterTournamentLateRegOpen(tourney)) return { label: 'Late Reg Open', tone: 'default' };
    if (status === 'hand_for_hand' || cs.hand_for_hand) return { label: 'Hand For Hand', tone: 'danger' };
    return { label: 'In Progress', tone: 'default' };
  }
  return { label: 'Upcoming', tone: 'default' };
}

/** Encode the signature canvas as a small PNG (downscaled if needed). */
function encodeSignature(canvas) {
  if (!canvas) return null;
  let url = canvas.toDataURL('image/png');
  if (url.length <= MAX_SIGNATURE_DATA_URL) return url;
  const scaled = document.createElement('canvas');
  const ratio = 600 / canvas.width;
  scaled.width = 600;
  scaled.height = Math.max(1, Math.round(canvas.height * ratio));
  scaled.getContext('2d').drawImage(canvas, 0, 0, scaled.width, scaled.height);
  url = scaled.toDataURL('image/png');
  return url.length <= MAX_SIGNATURE_DATA_URL ? url : null;
}

function SignaturePad({ lang, onSubmit, disabled }) {
  const canvasRef = useRef(null);
  const drawingRef = useRef(false);
  const lastRef = useRef(null);
  const strokeRef = useRef(0);
  const [hasInk, setHasInk] = useState(false);
  const [agree, setAgree] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.max(300, Math.round(rect.width));
    canvas.height = Math.max(120, Math.round(rect.height));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }, []);

  const point = (e) => {
    const c = canvasRef.current;
    const r = c.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (c.width / r.width), y: (e.clientY - r.top) * (c.height / r.height) };
  };
  const down = (e) => {
    if (disabled) return;
    e.preventDefault();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    drawingRef.current = true;
    lastRef.current = point(e);
  };
  const move = (e) => {
    if (!drawingRef.current) return;
    const p = point(e);
    const l = lastRef.current || p;
    const ctx = canvasRef.current.getContext('2d');
    ctx.strokeStyle = '#0A1829';
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(l.x, l.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    strokeRef.current += Math.hypot(p.x - l.x, p.y - l.y);
    if (strokeRef.current >= MIN_STROKE_PX) setHasInk(true);
    lastRef.current = p;
  };
  const up = () => { drawingRef.current = false; lastRef.current = null; };
  const clear = () => {
    const c = canvasRef.current;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, c.width, c.height);
    strokeRef.current = 0;
    setHasInk(false);
    setErr('');
  };
  const submit = () => {
    const sig = encodeSignature(canvasRef.current);
    if (!sig) { setErr(deskT(lang, 'signature_too_large')); return; }
    onSubmit(sig);
  };

  return (
    <div className="space-y-3">
      <label className="flex items-start gap-3 text-lg text-[#F2F7FF] select-none">
        <input
          type="checkbox"
          checked={agree}
          onChange={(e) => setAgree(e.target.checked)}
          data-testid="desk-waiver-agree"
          className="w-7 h-7 mt-0.5 accent-[#2D53D3]"
        />
        <span>{deskT(lang, 'waiver_agree')}</span>
      </label>
      <div className="relative rounded-xl overflow-hidden border-2 border-[#445E77] bg-white">
        <canvas
          ref={canvasRef}
          data-testid="desk-signature-canvas"
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          style={{ touchAction: 'none' }}
          className="block w-full h-44"
        />
        {!hasInk && (
          <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-lg text-[#5A7590]">
            {deskT(lang, 'sign_here')}
          </span>
        )}
      </div>
      {err && <p role="alert" className="text-[#FCA5A5]">{err}</p>}
      <div className="flex gap-3">
        <SatinButton variant="secondary" size="lg" type="button" onClick={clear} className="flex-1 min-h-[56px] text-lg">
          {deskT(lang, 'clear')}
        </SatinButton>
        <SatinButton variant="primary" size="lg"
          type="button"
          data-testid="desk-submit-signature"
          disabled={!agree || !hasInk || disabled}
          onClick={submit}
         
          className="flex-[2] min-h-[56px] text-lg font-semibold disabled:opacity-40"
        >
          {deskT(lang, 'submit_signature')}
        </SatinButton>
      </div>
    </div>
  );
}

function SelfieCapture({ lang, onPhoto, onSkip }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const [shot, setShot] = useState('');
  const [failed, setFailed] = useState(false);

  const stop = useCallback(() => {
    if (streamRef.current) streamRef.current.getTracks().forEach((tr) => tr.stop());
    streamRef.current = null;
  }, []);
  const start = useCallback(async () => {
    setFailed(false);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 960 } }, audio: false });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => { start(); return stop; }, [start, stop]);

  const take = () => {
    const v = videoRef.current;
    if (!v) return;
    const vw = v.videoWidth || 640;
    const vh = v.videoHeight || 480;
    const scale = Math.min(1, 480 / Math.max(vw, vh));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(vw * scale));
    c.height = Math.max(1, Math.round(vh * scale));
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    let q = 0.78;
    let url = c.toDataURL('image/jpeg', q);
    while (url.length > MAX_SELFIE_DATA_URL && q > 0.3) {
      q -= 0.12;
      url = c.toDataURL('image/jpeg', q);
    }
    if (url.length > MAX_SELFIE_DATA_URL) return;
    setShot(url);
    stop();
  };
  const retake = () => { setShot(''); start(); };

  if (failed) {
    return (
      <div className="space-y-4 text-center">
        <p className="text-lg text-[#BDD0E2]">{deskT(lang, 'camera_unavailable')}</p>
        <SatinButton variant="secondary" size="lg" type="button" onClick={onSkip} className="min-h-[56px] px-8 text-lg">
          {deskT(lang, 'skip')}
        </SatinButton>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <p className="text-lg text-center text-[#BDD0E2]">{deskT(lang, 'selfie_help')}</p>
      <div className="mx-auto w-72 h-72 rounded-full overflow-hidden border-4" style={{ borderColor: BLUE }}>
        {shot
          ? <img src={shot} alt="" className="w-full h-full object-cover" />
          : <video ref={videoRef} playsInline muted className="w-full h-full object-cover -scale-x-100" />}
      </div>
      <div className="flex gap-3">
        {shot ? (
          <>
            <SatinButton variant="secondary" size="lg" type="button" onClick={retake} className="flex-1 min-h-[56px] text-lg flex items-center justify-center gap-2">
              <RotateCcw className="w-5 h-5" /> {deskT(lang, 'retake')}
            </SatinButton>
            <SatinButton variant="primary" size="lg" type="button" data-testid="desk-use-photo" onClick={() => onPhoto(shot)} className="flex-[2] min-h-[56px] text-lg font-semibold">
              {deskT(lang, 'use_photo')}
            </SatinButton>
          </>
        ) : (
          <>
            <SatinButton variant="secondary" size="lg" type="button" onClick={onSkip} className="flex-1 min-h-[56px] text-lg">
              {deskT(lang, 'skip')}
            </SatinButton>
            <SatinButton variant="primary" size="lg" type="button" data-testid="desk-take-photo" onClick={take} className="flex-[2] min-h-[56px] text-lg font-semibold flex items-center justify-center gap-2">
              <Camera className="w-5 h-5" /> {deskT(lang, 'take_photo')}
            </SatinButton>
          </>
        )}
      </div>
    </div>
  );
}

export default function DeskDisplayPage() {
  useWakeLock();
  const [lang, setLang] = useState('en');
  const [booted, setBooted] = useState(false);
  const [token, setToken] = useState('');
  const [pairing, setPairing] = useState(null); // { venue_id, venue_name, channel_key }
  const [codeInput, setCodeInput] = useState('');
  const [pairBusy, setPairBusy] = useState(false);
  const [pairError, setPairError] = useState('');
  const [snap, setSnap] = useState(() => sanitizeDeskSnapshot({ mode: 'idle' }));
  const [sent, setSent] = useState({}); // { details: 'confirmed'|'flagged', waiver: true, selfie: true } per session
  const [flagOpen, setFlagOpen] = useState(false);
  const [flagFields, setFlagFields] = useState([]);
  const [flagNote, setFlagNote] = useState('');
  const [idleTournaments, setIdleTournaments] = useState([]);
  const channelRef = useRef(null);
  const prevSnapRef = useRef(sanitizeDeskSnapshot({ mode: 'idle' }));

  useEffect(() => {
    setLang(getCommanderLang());
    setToken(readToken());
    setBooted(true);
  }, []);

  const forget = useCallback((notice) => {
    writeToken('');
    setToken('');
    setPairing(null);
    setSnap(sanitizeDeskSnapshot({ mode: 'idle' }));
    if (notice) setPairError(notice);
  }, []);

  // Pairing check on boot and every 30 seconds: an unpaired iPad forgets its token.
  useEffect(() => {
    if (!token) return undefined;
    let stopped = false;
    const check = async () => {
      try {
        const r = await postDevice({ action: 'status' }, token);
        if (stopped) return;
        if (r.ok && r.data?.paired) {
          setPairing((prev) => (prev && prev.channel_key === r.data.channel_key && prev.venue_name === r.data.venue_name
            ? prev
            : { venue_id: r.data.venue_id, venue_name: r.data.venue_name || '', channel_key: r.data.channel_key }));
        } else if (r.status === 401) {
          forget(deskT(getCommanderLang(), 'unpaired_notice'));
        }
      } catch { /* offline: keep the token and ask again */ }
    };
    check();
    const timer = setInterval(check, STATUS_POLL_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { stopped = true; clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [token, forget]);

  // Realtime link to the desk.
  const channelKey = pairing?.channel_key || null;
  const venueId = pairing?.venue_id || null;
  useEffect(() => {
    if (!channelKey || !venueId) return undefined;
    let channel = null;
    let cancelled = false;
    (async () => {
      let supabase = null;
      try { supabase = (await import('../../src/lib/supabase')).supabase; } catch { supabase = null; }
      if (cancelled) return;
      try {
        channel = createDeskDisplayChannel({
          venueId,
          channelKey,
          supabase,
          onStatus: (s) => { if (s === 'SUBSCRIBED') channel?.sendCustomerResponse({ type: 'hello' }); },
          onMessage: ({ event, payload }) => {
            if (event !== 'desk_snapshot') return;
            const prev = prevSnapRef.current;
            if (prev.session_nonce !== payload.session_nonce) {
              setSent({});
              setFlagOpen(false);
              setFlagFields([]);
              setFlagNote('');
            } else {
              // Staff changed what the player confirmed, cleared the signature,
              // or asked for another selfie: ask the player again.
              const detailsChanged = ['first_name', 'last_name', 'email', 'phone'].some((k) => prev[k] !== payload[k]);
              setSent((s) => ({
                ...s,
                ...(detailsChanged ? { details: undefined } : {}),
                ...(prev.waiver_signed && !payload.waiver_signed ? { waiver: false } : {}),
                ...(payload.mode === 'selfie' && prev.mode !== 'selfie' ? { selfie: false } : {}),
              }));
              if (detailsChanged) setFlagOpen(false);
            }
            prevSnapRef.current = payload;
            setSnap(payload);
          },
        });
        channelRef.current = channel;
        channel.sendCustomerResponse({ type: 'hello' });
      } catch {
        channelRef.current = null;
      }
    })();
    return () => {
      cancelled = true;
      if (channel) channel.close();
      channelRef.current = null;
    };
  }, [channelKey, venueId]);

  // A finished card or check-in welcome returns to the welcome screen on its own.
  useEffect(() => {
    if (snap.mode !== 'complete' && snap.mode !== 'checkin') return undefined;
    const delayMs = snap.mode === 'checkin' ? 15000 : COMPLETE_TO_IDLE_MS;
    const timer = setTimeout(() => setSnap((prev) => sanitizeDeskSnapshot({ mode: 'idle', venue_name: prev.venue_name, club_logo_url: prev.club_logo_url })), delayMs);
    return () => clearTimeout(timer);
  }, [snap.mode, snap.session_nonce]);

  // Public active tournament badges on the idle welcome screen (React state only, zero storage).
  useEffect(() => {
    if (!venueId || snap.mode !== 'idle') {
      setIdleTournaments([]);
      return undefined;
    }
    let stopped = false;
    const controller = new AbortController();
    const readPublicTournaments = async () => {
      try {
        const res = await fetch(`/api/commander/public/embed-feed?venue_id=${encodeURIComponent(venueId)}`, {
          credentials: 'omit',
          cache: 'no-store',
          signal: controller.signal,
        });
        const json = await res.json().catch(() => null);
        if (stopped || !res.ok || !json?.success) return;
        const payload = apiData(json);
        const list = Array.isArray(payload?.tournaments) ? payload.tournaments : [];
        const active = list.filter((item) =>
          ['scheduled', 'registering', 'registration', 'running', 'paused', 'break', 'final_table', 'hand_for_hand'].includes(item?.status)
        ).slice(0, 4);
        setIdleTournaments(active);
      } catch { /* offline or empty public feed */ }
    };
    readPublicTournaments();
    const timer = setInterval(readPublicTournaments, STATUS_POLL_MS);
    return () => {
      stopped = true;
      controller.abort();
      clearInterval(timer);
    };
  }, [venueId, snap.mode]);

  const reply = useCallback((response) => {
    const ch = channelRef.current;
    if (!ch) return false;
    return Boolean(ch.sendCustomerResponse({ ...response, session_nonce: snap.session_nonce, sent_at: new Date().toISOString() }));
  }, [snap.session_nonce]);

  const claim = async (e) => {
    e?.preventDefault?.();
    const code = normalizeDeskPairCode(codeInput);
    if (!code) { setPairError(deskT(lang, 'pair_failed')); return; }
    setPairBusy(true);
    setPairError('');
    try {
      const r = await postDevice({ action: 'claim', code });
      if (r.ok && r.data?.token) {
        writeToken(r.data.token);
        setToken(r.data.token);
        setPairing({ venue_id: r.data.venue_id, venue_name: r.data.venue_name || '', channel_key: r.data.channel_key });
        setCodeInput('');
      } else {
        setPairError(deskT(lang, 'pair_failed'));
      }
    } catch {
      setPairError(deskT(lang, 'pair_failed'));
    } finally {
      setPairBusy(false);
    }
  };

  const venueName = snap.venue_name || pairing?.venue_name || '';
  const qrUrl = useMemo(() => {
    if ((snap.mode !== 'complete' && snap.mode !== 'checkin') || !snap.digital_pass_url) return '';
    try { return qrImageUrl(snap.digital_pass_url, { quietZone: 2 }); } catch { return ''; }
  }, [snap.mode, snap.digital_pass_url]);

  const changeLang = (l) => setLang(setCommanderLang(l));
  const fullName = `${snap.first_name} ${snap.last_name}`.trim();

  let body = null;
  if (!booted) {
    body = <Loader2 className="w-10 h-10 animate-spin text-[#F2F7FF]" aria-label="Loading" />;
  } else if (!token || !pairing) {
    body = token ? (
      <p className="text-xl text-[#BDD0E2] flex items-center gap-3"><Loader2 className="w-6 h-6 animate-spin" /> {deskT(lang, 'connecting')}</p>
    ) : (
      <form onSubmit={claim} className="w-full max-w-md space-y-5 text-center" data-testid="desk-pair-form">
        <h1 className="text-3xl font-bold text-[#F2F7FF]">{deskT(lang, 'pair_title')}</h1>
        <p className="text-lg text-[#BDD0E2]">{deskT(lang, 'pair_help')}</p>
        <input
          value={codeInput}
          onChange={(e) => setCodeInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))}
          inputMode="text"
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={6}
          aria-label={deskT(lang, 'pair_help')}
          data-testid="desk-pair-code"
          className="w-full text-center text-4xl font-mono tracking-[0.4em] rounded-xl bg-[#0A1829] border-2 border-[#445E77] text-[#F2F7FF] py-4 focus:outline-none focus:border-[#2D53D3]"
        />
        {pairError && <p role="alert" className="text-[#FCA5A5] text-lg">{pairError}</p>}
        <SatinButton variant="primary" size="lg" type="submit" disabled={pairBusy || codeInput.length !== 6} className="w-full min-h-[60px] text-xl font-semibold disabled:opacity-40" data-testid="desk-pair-submit">
          {pairBusy ? deskT(lang, 'pairing') : deskT(lang, 'pair_button')}
        </SatinButton>
      </form>
    );
  } else if (snap.mode === 'idle') {
    body = (
      <div className="text-center space-y-6 w-full max-w-xl" data-testid="desk-idle">
        {snap.club_logo_url && <img src={snap.club_logo_url} alt="" className="mx-auto max-h-40 max-w-[70%] object-contain" />}
        <h1 className="text-5xl font-bold text-[#F2F7FF]">{deskT(lang, 'welcome_to', { venue: venueName || 'Club' })}</h1>
        <p className="text-2xl text-[#BDD0E2]">{deskT(lang, 'welcome_sub')}</p>
        {idleTournaments.length > 0 && (
          <div className="pt-2 space-y-2 text-left" data-testid="desk-idle-tournaments">
            {idleTournaments.map((item, idx) => {
              const badge = resolveCounterTournamentBadge(item);
              return (
                <div
                  key={item.id || idx}
                  className="px-4 py-3 rounded-2xl bg-[#0A1829] border border-[#445E77] flex items-center justify-between gap-3 flex-wrap"
                >
                  <span className="text-lg font-bold text-[#F2F7FF] truncate">{item.name || 'Tournament'}</span>
                  <SatinBadge tone={badge.tone} className="min-h-[34px] px-3 py-1 text-sm font-bold pointer-events-none">
                    {badge.label}
                  </SatinBadge>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  } else if (snap.mode === 'details') {
    const rows = [['name', fullName], ['email', snap.email], ['phone', snap.phone]];
    body = (
      <div className="w-full max-w-xl space-y-6" data-testid="desk-details">
        <h1 className="text-3xl font-bold text-[#F2F7FF] text-center">{deskT(lang, 'details_title')}</h1>
        <dl className="rounded-2xl bg-[#0A1829] border border-[#445E77] divide-y divide-[#132A42]">
          {rows.map(([k, v]) => (
            <div key={k} className="px-5 py-4">
              <dt className="text-sm uppercase tracking-wide text-[#9FB3C8]">{deskT(lang, k)}</dt>
              <dd className="text-2xl text-[#F2F7FF] break-all" data-testid={`desk-detail-${k}`}>{v || '-'}</dd>
            </div>
          ))}
        </dl>
        {sent.details === 'confirmed' && <p className="text-xl text-center text-[#F2F7FF] flex items-center justify-center gap-2"><Check className="w-6 h-6" /> {deskT(lang, 'thanks_confirmed')}</p>}
        {sent.details === 'flagged' && <p className="text-xl text-center text-[#FCA5A5]">{deskT(lang, 'thanks_flagged')}</p>}
        {!sent.details && !flagOpen && (
          <div className="flex gap-3">
            <SatinButton variant="secondary" size="lg" type="button" onClick={() => setFlagOpen(true)} data-testid="desk-flag-open" className="flex-1 min-h-[60px] text-lg flex items-center justify-center gap-2">
              <AlertTriangle className="w-5 h-5" /> {deskT(lang, 'something_wrong')}
            </SatinButton>
            <SatinButton variant="primary" size="lg"
              type="button"
              data-testid="desk-looks-right"
              onClick={() => { if (reply({ type: 'details_confirmed' })) setSent((p) => ({ ...p, details: 'confirmed' })); }}
              className="flex-[2] min-h-[60px] text-xl font-semibold flex items-center justify-center gap-2"
            >
              <Check className="w-6 h-6" /> {deskT(lang, 'looks_right')}
            </SatinButton>
          </div>
        )}
        {!sent.details && flagOpen && (
          <div className="space-y-4 rounded-2xl bg-[#0A1829] border border-[#445E77] p-5">
            <p className="text-lg text-[#F2F7FF]">{deskT(lang, 'what_wrong')}</p>
            <div className="grid grid-cols-2 gap-2">
              {DESK_FLAG_FIELDS.map((f) => (
                <label key={f} className="flex items-center gap-3 text-lg text-[#F2F7FF]">
                  <input
                    type="checkbox"
                    className="w-6 h-6 accent-[#2D53D3]"
                    data-testid={`desk-flag-${f}`}
                    checked={flagFields.includes(f)}
                    onChange={(e) => setFlagFields((prev) => (e.target.checked ? [...prev, f] : prev.filter((x) => x !== f)))}
                  />
                  {deskT(lang, f)}
                </label>
              ))}
            </div>
            <input
              value={flagNote}
              onChange={(e) => setFlagNote(e.target.value.slice(0, 200))}
              placeholder={deskT(lang, 'note_placeholder')}
              data-testid="desk-flag-note"
              className="w-full rounded-xl bg-[#040D18] border border-[#445E77] text-[#F2F7FF] text-lg px-4 py-3"
            />
            <div className="flex gap-3">
              <SatinButton variant="secondary" size="lg" type="button" onClick={() => setFlagOpen(false)} className="flex-1 min-h-[56px] text-lg">
                {deskT(lang, 'cancel')}
              </SatinButton>
              <SatinButton variant="primary" size="lg"
                type="button"
                data-testid="desk-flag-send"
                disabled={flagFields.length === 0 && !flagNote.trim()}
                onClick={() => { if (reply({ type: 'details_flagged', flagged_fields: flagFields, correction_note: flagNote })) setSent((p) => ({ ...p, details: 'flagged' })); }}
                className="flex-[2] min-h-[56px] text-lg font-semibold disabled:opacity-40"
              >
                {deskT(lang, 'send_to_staff')}
              </SatinButton>
            </div>
          </div>
        )}
      </div>
    );
  } else if (snap.mode === 'waiver') {
    const signed = sent.waiver || snap.waiver_signed;
    body = (
      <div className="w-full max-w-2xl space-y-5" data-testid="desk-waiver">
        <h1 className="text-3xl font-bold text-[#F2F7FF] text-center flex items-center justify-center gap-3"><PenTool className="w-7 h-7" /> {deskT(lang, 'waiver_title')}</h1>
        {snap.plan_name && (
          <p className="text-center text-lg text-[#BDD0E2]">{deskT(lang, 'plan')}: <span className="text-[#F2F7FF] font-semibold">{snap.plan_name}</span>{snap.total_due !== null && ` · ${deskT(lang, 'total_due')} ${money(snap.total_due)}`}</p>
        )}
        <div className="max-h-56 overflow-y-auto rounded-2xl bg-[#0A1829] border border-[#445E77] p-5 text-lg text-[#BDD0E2] whitespace-pre-wrap leading-relaxed" data-testid="desk-waiver-text">
          {snap.waiver_text}
        </div>
        {signed
          ? <p className="text-2xl text-center text-[#F2F7FF] flex items-center justify-center gap-2" data-testid="desk-signed"><Check className="w-7 h-7" /> {deskT(lang, 'signed_thanks')}</p>
          : (
            <SignaturePad
              lang={lang}
              onSubmit={(sig) => {
                if (reply({ type: 'waiver_signed', waiver_accepted: true, waiver_version: snap.waiver_version, waiver_signature: sig })) {
                  setSent((p) => ({ ...p, waiver: true }));
                }
              }}
            />
          )}
      </div>
    );
  } else if (snap.mode === 'selfie') {
    body = (
      <div className="w-full max-w-md space-y-5" data-testid="desk-selfie">
        <h1 className="text-3xl font-bold text-[#F2F7FF] text-center">{deskT(lang, 'selfie_title')}</h1>
        {sent.selfie
          ? <p className="text-2xl text-center text-[#F2F7FF]">{deskT(lang, 'photo_sent')}</p>
          : (
            <SelfieCapture
              lang={lang}
              onPhoto={(photo) => { if (reply({ type: 'selfie_captured', selfie_photo: photo })) setSent((p) => ({ ...p, selfie: true })); }}
              onSkip={() => { reply({ type: 'selfie_skipped' }); setSent((p) => ({ ...p, selfie: true })); }}
            />
          )}
      </div>
    );
  } else if (snap.mode === 'review') {
    body = (
      <div className="w-full max-w-xl space-y-6 text-center" data-testid="desk-review">
        <h1 className="text-3xl font-bold text-[#F2F7FF]">{deskT(lang, 'review_title')}</h1>
        <p className="text-2xl text-[#F2F7FF]">{fullName}</p>
        {snap.plan_name && <p className="text-xl text-[#BDD0E2]">{deskT(lang, 'plan')}: <span className="text-[#F2F7FF] font-semibold">{snap.plan_name}</span></p>}
        {snap.total_due !== null && <p className="text-4xl font-bold text-[#F2F7FF]">{deskT(lang, 'total_due')}: {money(snap.total_due)}</p>}
      </div>
    );
  } else if (snap.mode === 'complete') {
    body = (
      <div className="w-full max-w-md space-y-5 text-center" data-testid="desk-complete">
        <h1 className="text-3xl font-bold text-[#F2F7FF]">{deskT(lang, 'complete_title', { name: snap.first_name || '' })}</h1>
        <div className="rounded-3xl p-6 space-y-4 border-2" style={{ borderColor: BLUE, background: '#0A1829' }}>
          <p className="text-lg font-semibold text-[#F2F7FF]">{venueName}</p>
          {qrUrl && <img src={qrUrl} alt="" data-testid="desk-card-qr" className="mx-auto w-64 h-64 rounded-xl bg-white p-2" />}
          <p className="text-2xl font-bold text-[#F2F7FF]">{fullName}</p>
          {snap.plan_name && <p className="text-lg text-[#BDD0E2]">{snap.plan_name}</p>}
          {snap.member_number && <p className="text-lg text-[#BDD0E2]">{deskT(lang, 'member_number')}: <span className="font-mono text-[#F2F7FF]" data-testid="desk-member-number">{snap.member_number}</span></p>}
        </div>
        {qrUrl && <p className="text-lg text-[#BDD0E2]">{deskT(lang, 'scan_card')}</p>}
      </div>
    );
  } else if (snap.mode === 'checkin') {
    body = (
      <div className="w-full max-w-md space-y-5 text-center" data-testid="desk-checkin">
        <h1 className="text-3xl font-bold text-[#F2F7FF]">{deskT(lang, 'checkin_title', { name: snap.first_name || '' })}</h1>
        <div className="rounded-3xl p-6 space-y-4 border-2" style={{ borderColor: BLUE, background: '#0A1829' }}>
          <p className="text-lg font-semibold text-[#F2F7FF]">{venueName}</p>
          {qrUrl && <img src={qrUrl} alt="" data-testid="desk-checkin-qr" className="mx-auto w-56 h-56 rounded-xl bg-white p-2" />}
          <p className="text-2xl font-bold text-[#F2F7FF]">{fullName}</p>
          {snap.plan_name && <p className="text-lg text-[#BDD0E2]">{snap.plan_name}</p>}
          {snap.member_number && <p className="text-lg text-[#BDD0E2]">{deskT(lang, 'member_number')}: <span className="font-mono text-[#F2F7FF]" data-testid="desk-checkin-member-number">{snap.member_number}</span></p>}
        </div>
        <p className="text-base text-[#BDD0E2]">{deskT(lang, 'checkin_sub')}</p>
      </div>
    );
  }

  return (
    <main className="min-h-[100dvh] w-full bg-[#040D18] flex flex-col" data-desk-display-mode={pairing ? snap.mode : 'unpaired'}>
      <SEOHead title="Counter Screen | Club Commander" description="Customer-Facing Counter Screen." noindex={true} />
      <div className="flex justify-end gap-1 p-3">
        {SUPPORTED_LANGS.map((l) => (
          <SatinChip key={l} selected={lang === l} onClick={() => changeLang(l)} className="min-h-[44px] min-w-[52px] text-sm">
            {LANG_LABELS[l]}
          </SatinChip>
        ))}
      </div>
      <div className="flex-1 flex items-center justify-center px-6 pb-10">{body}</div>
    </main>
  );
}
