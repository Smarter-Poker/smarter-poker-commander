/**
 * Public Mobile Lobby Counter Member Self-Pre-Fill Page
 * Route: /commander/prefill?venue=<id>
 *
 * Player scans the counter QR on their own phone while waiting in line, enters
 * their Email, Phone, and optional Name, and receives a single-use 6-character
 * code + scannable QR valid for 15 minutes at the front desk.
 * Strictly zero staff auth required, zero existing-member PII exposed.
 *
 * v2 (2026-12-13): when the club collects a Club Rules & Waiver at enrollment,
 * the player can read it here (same text and version Add Member shows), tick
 * I Agree and sign on a signature pad. The signature is optional; it travels
 * with the pre-fill code and expires with it, and the desk then skips the
 * waiver step for this player.
 */
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import {
  Mail, Phone, User, ShieldCheck, AlertTriangle, Loader2, QrCode, Check, RotateCcw, Clock, PenTool,
} from 'lucide-react';
import { suggestEmailCorrection } from '@smarter-poker/commander-shared/lib/commander/emailTypoCheck.mjs';
import SEOHead from '../../src/components/seo/SEOHead';
import { qrImageUrl } from '../../src/lib/commander/qrSymbol';
import { apiData, readJson } from '../../src/lib/commander/apiShape';
import { SatinButton } from '../../src/components/commander/shared/Satin';
import { PREFILL_WAIVER_MAX_DATA_URL, isPrefillSignatureShapeOk } from '../../src/lib/commander/prefillWaiver';
import useVisibilityPolling from '../../src/hooks/useVisibilityPolling';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MIN_SIGNATURE_STROKE_PX = 24;

/** Encode the pad as a PNG data URL under the server cap (downscaled if needed). */
function encodeSignatureCanvas(canvas) {
  if (!canvas || typeof canvas.toDataURL !== 'function') return null;
  let url = canvas.toDataURL('image/png');
  if (url.length <= PREFILL_WAIVER_MAX_DATA_URL) return url;
  const scaled = document.createElement('canvas');
  const ratio = 600 / canvas.width;
  scaled.width = 600;
  scaled.height = Math.max(60, Math.round(canvas.height * ratio));
  const ctx = scaled.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, scaled.width, scaled.height);
  ctx.drawImage(canvas, 0, 0, scaled.width, scaled.height);
  url = scaled.toDataURL('image/png');
  return url.length <= PREFILL_WAIVER_MAX_DATA_URL ? url : null;
}

function WaiverSignaturePad({ padRef, onInkChange, disabled }) {
  const canvasRef = useRef(null);
  const drawingRef = useRef(false);
  const lastRef = useRef(null);
  const strokeRef = useRef(0);
  const [hasInk, setHasInk] = useState(false);

  const paintBlank = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
    canvas.width = Math.max(280, Math.round((rect.width || 320) * dpr));
    canvas.height = Math.max(100, Math.round((rect.height || 140) * dpr));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }, []);

  // A pad that has just appeared is blank, whatever the page remembers: after a
  // failed "Generate New Code" the form comes back with a new pad, and a stale
  // "has ink" would send an empty white picture as the player's signature.
  useEffect(() => {
    paintBlank();
    onInkChange(false);
  }, [paintBlank, onInkChange]);

  const clear = useCallback(() => {
    paintBlank();
    strokeRef.current = 0;
    setHasInk(false);
    onInkChange(false);
  }, [paintBlank, onInkChange]);

  useEffect(() => {
    if (!padRef) return undefined;
    padRef.current = {
      encode: () => (strokeRef.current >= MIN_SIGNATURE_STROKE_PX ? encodeSignatureCanvas(canvasRef.current) : null),
      clear,
    };
    return () => { padRef.current = null; };
  }, [padRef, clear]);

  const point = (e) => {
    const c = canvasRef.current;
    const r = c.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (c.width / (r.width || 1)), y: (e.clientY - r.top) * (c.height / (r.height || 1)) };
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
    const c = canvasRef.current;
    const p = point(e);
    const l = lastRef.current || p;
    const ctx = c.getContext('2d');
    const scale = c.width / (c.getBoundingClientRect().width || c.width);
    ctx.strokeStyle = '#0A1829';
    ctx.lineWidth = 2.5 * scale;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(l.x, l.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    strokeRef.current += Math.hypot(p.x - l.x, p.y - l.y) / (scale || 1);
    if (!hasInk && strokeRef.current >= MIN_SIGNATURE_STROKE_PX) {
      setHasInk(true);
      onInkChange(true);
    }
    lastRef.current = p;
  };
  const up = () => { drawingRef.current = false; lastRef.current = null; };

  return (
    <div className="space-y-1.5">
      <div className="relative rounded-lg overflow-hidden border border-[#5A7590] bg-white">
        <canvas
          ref={canvasRef}
          data-testid="prefill-waiver-signature-canvas"
          aria-label="Signature Pad"
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          style={{ touchAction: 'none' }}
          className="block w-full h-36"
        />
        {!hasInk && (
          <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-[#5A7590]">
            Sign Here With Your Finger
          </span>
        )}
      </div>
      <div className="flex justify-end">
        <SatinButton
          variant="ghost"
          size="sm"
          type="button"
          data-testid="prefill-waiver-clear-button"
          onClick={clear}
          className="px-3 py-1.5 text-xs min-h-[44px]"
        >
          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" /> Clear Signature
        </SatinButton>
      </div>
    </div>
  );
}

function formatCountdownMMSS(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function extractErrText(json, fallback) {
  if (!json || typeof json !== 'object') return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

export default function LobbyMemberPrefillPage() {
  const router = useRouter();
  const venueId = useMemo(() => {
    const raw = router.query?.venue ?? router.query?.venue_id;
    const str = Array.isArray(raw) ? raw[0] : String(raw || '').trim();
    return /^\d+$/.test(str) ? str : '';
  }, [router.query?.venue, router.query?.venue_id]);

  const [loadingVenue, setLoadingVenue] = useState(true);
  const [venueName, setVenueName] = useState('');
  const [venueError, setVenueError] = useState('');
  const [canRetry, setCanRetry] = useState(false);
  const [venueRetryNonce, setVenueRetryNonce] = useState(0);

  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [result, setResult] = useState(null);
  const [secondsLeft, setSecondsLeft] = useState(null);

  // Optional pre-signed Club Rules & Waiver ({ version, text } from the club, or null).
  const [waiver, setWaiver] = useState(null);
  const [waiverAgree, setWaiverAgree] = useState(false);
  const [waiverHasInk, setWaiverHasInk] = useState(false);
  const [padNonce, setPadNonce] = useState(0);
  const padRef = useRef(null);
  // Signature captured at the last submit, reused by "Generate New Code".
  const signedWaiverRef = useRef(null);

  const fetchVenuePrefillConfig = useCallback(async (signal, { silent = false } = {}) => {
    if (!router.isReady || !venueId) return;
    if (!silent) {
      setLoadingVenue(true);
      setVenueError('');
      setCanRetry(false);
    }
    try {
      const res = await fetch(`/api/commander/public/member-prefill?venue=${encodeURIComponent(venueId)}`, {
        cache: 'no-store',
        ...(signal ? { signal } : {}),
      });
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (!res.ok || !json?.success) {
        if (!silent) {
          setCanRetry(res.status >= 500 || res.status === 429 || res.status === 0);
          setVenueError(extractErrText(json, 'Club Not Found Or Not Enabled For Lobby Pre-Fill.'));
        }
        return;
      }
      const d = apiData(json);
      setVenueName(d.venue_name || 'Club Commander');
      const w = d.waiver && typeof d.waiver === 'object' ? d.waiver : null;
      const nextWaiver = w && typeof w.version === 'string' && typeof w.text === 'string'
        ? { version: w.version, text: w.text }
        : null;
      setWaiver((prev) => {
        if (prev?.version === nextWaiver?.version && prev?.text === nextWaiver?.text) return prev;
        return nextWaiver;
      });
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError' || silent) return;
      setCanRetry(true);
      setVenueError('Could Not Reach Club Registration Server. Please Try Again.');
    } finally {
      if (!silent && !signal?.aborted) setLoadingVenue(false);
    }
  }, [router.isReady, venueId]);

  useEffect(() => {
    if (!router.isReady) return undefined;
    if (!venueId) {
      setLoadingVenue(false);
      setCanRetry(false);
      setVenueError('Missing Or Invalid Club Link. Scan The Front Desk QR Code To Start.');
      return undefined;
    }
    const controller = new AbortController();
    fetchVenuePrefillConfig(controller.signal, { silent: false });
    return () => {
      controller.abort();
    };
  }, [router.isReady, venueId, venueRetryNonce, fetchVenuePrefillConfig]);

  useVisibilityPolling(
    () => fetchVenuePrefillConfig(undefined, { silent: true }),
    60000,
    { enabled: Boolean(router.isReady && venueId && !result && !venueError) }
  );

  // Live 1-second wall-clock countdown driven by result.expiresAt (visibility-aware with immediate catch-up)
  const deadlineMs = useMemo(() => {
    if (!result) return null;
    const parsedExpiry = result.expiresAt ? Date.parse(result.expiresAt) : NaN;
    return Number.isFinite(parsedExpiry)
      ? parsedExpiry
      : (result.createdAtMs || Date.now()) + 15 * 60 * 1000;
  }, [result]);

  const syncRemaining = useCallback(() => {
    if (deadlineMs == null) {
      setSecondsLeft(null);
      return 0;
    }
    const remaining = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
    setSecondsLeft(remaining);
    return remaining;
  }, [deadlineMs]);

  useEffect(() => {
    syncRemaining();
  }, [syncRemaining]);

  useVisibilityPolling(syncRemaining, 1000, {
    enabled: Boolean(result && (secondsLeft === null || secondsLeft > 0)),
    minCatchUpGapMs: 0,
  });

  const emailSuggestion = useMemo(() => suggestEmailCorrection(email), [email]);
  const phoneDigitsLen = phone.replace(/\D/g, '').length;
  const formValid = EMAIL_RE.test(email.trim()) && phoneDigitsLen >= 10 && phoneDigitsLen <= 15;
  const isCodeExpired = Boolean(result && secondsLeft !== null && secondsLeft <= 0);

  const qrDataUrl = useMemo(() => {
    if (!result?.qr_payload) return '';
    try {
      return qrImageUrl(result.qr_payload, { quietZone: 2 });
    } catch {
      return '';
    }
  }, [result?.qr_payload]);

  const resetWaiverPad = useCallback(() => {
    signedWaiverRef.current = null;
    setWaiverAgree(false);
    setWaiverHasInk(false);
    setPadNonce((n) => n + 1);
  }, []);

  const submitPrefill = useCallback(async ({ reuseSignature = false } = {}) => {
    if (submitting || !venueId) return;
    let waiverFields = {};
    if (reuseSignature) {
      if (signedWaiverRef.current) waiverFields = signedWaiverRef.current;
    } else if (waiver && (waiverAgree || waiverHasInk)) {
      if (!waiverAgree) {
        setResult(null);
        setFormError('Tick I Agree To Pre-Sign The Waiver, Or Clear Your Signature To Sign At The Desk');
        return;
      }
      if (!waiverHasInk) {
        setResult(null);
        setFormError('Sign The Waiver, Or Untick I Agree To Sign At The Desk');
        return;
      }
      if (!firstName.trim() || !lastName.trim()) {
        setResult(null);
        setFormError('Enter Your First And Last Name To Sign The Waiver');
        return;
      }
      const sig = padRef.current?.encode?.() || null;
      if (!sig || !isPrefillSignatureShapeOk(sig)) {
        setResult(null);
        setFormError('Signature Image Is Too Large. Clear It And Sign Again.');
        return;
      }
      waiverFields = { waiver_accepted: true, waiver_version: waiver.version, waiver_signature: sig };
      signedWaiverRef.current = waiverFields;
    } else {
      signedWaiverRef.current = null;
    }
    if (!EMAIL_RE.test(email.trim())) {
      setResult(null);
      setFormError('Enter A Valid Email Address');
      return;
    }
    if (phoneDigitsLen < 10 || phoneDigitsLen > 15) {
      setResult(null);
      setFormError('Enter A Complete Phone Number (10 To 15 Digits)');
      return;
    }
    setSubmitting(true);
    setFormError('');
    try {
      const res = await fetch('/api/commander/public/member-prefill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({
          venue_id: Number(venueId),
          email: email.trim(),
          phone: phone.trim(),
          first_name: firstName.trim() || undefined,
          last_name: lastName.trim() || undefined,
          ...waiverFields,
        }),
      });
      const json = await readJson(res);
      if (res.status === 409 && json?.code === 'WAIVER_VERSION_CHANGED') {
        const w = json?.data?.waiver;
        setWaiver(w && typeof w.version === 'string' && typeof w.text === 'string' ? { version: w.version, text: w.text } : null);
        resetWaiverPad();
        setResult(null);
        setFormError(extractErrText(json, 'The Club Updated Its Waiver. Please Read The New Version And Sign Again.'));
        return;
      }
      if (!res.ok || !json?.success) {
        setResult(null);
        setFormError(extractErrText(json, 'Could Not Save Pre-Fill Registration. Please Try Again.'));
        return;
      }
      const d = apiData(json);
      if (!d.code) {
        setResult(null);
        setFormError('Could Not Generate Pre-Fill Code. Please Try Again.');
        return;
      }
      setResult({
        code: d.code,
        expiresAt: d.expires_at || '',
        createdAtMs: Date.now(),
        venueName: d.venue_name || venueName || 'Club Commander',
        qr_payload: d.qr_payload || `PREFILL:${venueId}:${d.code}`,
        waiverPresigned: Boolean(d.waiver_presigned),
        waiverVersion: d.waiver_version || '',
      });
    } catch {
      setResult(null);
      setFormError('Network Error. Please Try Again.');
    } finally {
      setSubmitting(false);
    }
  }, [submitting, venueId, email, phone, phoneDigitsLen, firstName, lastName, venueName, waiver, waiverAgree, waiverHasInk, resetWaiverPad]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    await submitPrefill();
  };

  return (
    <>
      <SEOHead
        title={venueName ? `${venueName} - Fast Member Sign-Up` : 'Fast Member Sign-Up | Club Commander'}
        description="Enter Your Contact Details For Faster Front-Desk Member Check-In."
        noindex={true}
      />

      <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] flex flex-col items-center justify-center p-4">
        <div className="w-full max-w-md space-y-4">
          <div className="text-center space-y-1">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#0A1829] border border-[#445E77] text-xs font-semibold text-[#BDD0E2]">
              <QrCode className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
              <span>Lobby Member Pre-Fill</span>
            </div>
            <h1 className="text-xl font-bold text-[#F2F7FF]">
              {venueName || 'Club Member Sign-Up'}
            </h1>
            <p className="text-xs text-[#BDD0E2]">
              Enter Your Contact Details Now For Faster Front-Desk Check-In
            </p>
          </div>

          {loadingVenue ? (
            <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-8 text-center">
              <Loader2 className="w-7 h-7 animate-spin mx-auto mb-3 text-[#F2F7FF]" aria-hidden="true" />
              <p className="text-sm text-[#BDD0E2]">Loading Club Registration...</p>
            </div>
          ) : venueError ? (
            <div className="bg-[#0A1829] border border-[#EF4444]/60 rounded-2xl p-6 text-center space-y-3" role="alert">
              <AlertTriangle className="w-8 h-8 text-[#EF4444] mx-auto" aria-hidden="true" />
              <h2 className="text-base font-bold text-[#F2F7FF]">Registration Link Unavailable</h2>
              <p className="text-sm text-[#BDD0E2]">{venueError}</p>
              {canRetry && (
                <div className="pt-1">
                  <SatinButton
                    variant="primary"
                    size="sm"
                    type="button"
                    data-testid="prefill-venue-retry-button"
                    onClick={() => setVenueRetryNonce((n) => n + 1)}
                    className="min-h-[44px] px-6 text-xs font-semibold mx-auto"
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" /> Retry
                  </SatinButton>
                </div>
              )}
            </div>
          ) : result && isCodeExpired ? (
            <div
              role="alert"
              data-testid="prefill-expired-card"
              className="bg-[#0A1829] border border-[#EF4444]/60 rounded-2xl p-6 text-center space-y-4 shadow-2xl"
            >
              <AlertTriangle className="w-8 h-8 text-[#EF4444] mx-auto" aria-hidden="true" />
              <div className="space-y-1">
                <h2 className="text-base font-bold text-[#F2F7FF]">Pre-Fill Code Expired</h2>
                <p className="text-sm text-[#BDD0E2]">
                  Your 15-Minute Front-Desk Code Has Expired. Tap Below To Generate A Fresh Code.
                </p>
              </div>
              <SatinButton
                variant="primary"
                size="sm"
                type="button"
                disabled={submitting}
                data-testid="prefill-generate-new-code-button"
                onClick={() => submitPrefill({ reuseSignature: true })}
                className="w-full min-h-[48px] justify-center text-sm font-bold"
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <RotateCcw className="w-4 h-4" aria-hidden="true" />}
                {submitting ? 'Generating Code...' : 'Generate New Code'}
              </SatinButton>
            </div>
          ) : result ? (
            <div
              data-testid="prefill-success-card"
              className="bg-[#0A1829] border border-[#1054AE] rounded-2xl p-6 text-center space-y-4 shadow-2xl"
            >
              <div className="flex flex-wrap items-center justify-center gap-2">
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#1054AE]/25 border border-[#1054AE] text-xs font-semibold text-[#F2F7FF]">
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Ready For Front Desk</span>
                </div>
                {secondsLeft !== null && (
                  <div
                    data-testid="prefill-countdown"
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#132A42] border border-[#445E77] text-xs font-mono font-semibold text-[#F2F7FF]"
                  >
                    <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Expires In {formatCountdownMMSS(secondsLeft)}</span>
                  </div>
                )}
                {result.waiverPresigned && (
                  <div
                    data-testid="prefill-waiver-presigned-badge"
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#2D53D3]/25 border border-[#2D53D3] text-xs font-semibold text-[#F2F7FF]"
                  >
                    <PenTool className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Waiver Signed{result.waiverVersion ? ` (Version ${result.waiverVersion})` : ''}</span>
                  </div>
                )}
              </div>

              <div>
                <p className="text-xs uppercase tracking-wider text-[#9FB3C8] mb-1">Your 6-Character Code</p>
                <p
                  data-testid="prefill-generated-code"
                  className="text-4xl font-mono font-black tracking-[0.25em] text-[#F2F7FF] select-all"
                >
                  {result.code}
                </p>
              </div>

              {qrDataUrl && (
                <div className="w-48 h-48 bg-white rounded-xl p-2.5 mx-auto border-2 border-[#445E77] flex items-center justify-center">
                  <img
                    src={qrDataUrl}
                    alt="Lobby Pre-Fill QR Code"
                    className="w-full h-full block"
                    style={{ imageRendering: 'pixelated' }}
                  />
                </div>
              )}

              <p className="text-sm font-semibold text-[#F2F7FF]">
                Show This Code Or QR To The Front Desk (Valid 15 Minutes)
              </p>
              <p className="text-xs text-[#9FB3C8]">
                Single-Use At {result.venueName}. Staff Will Scan Your Physical ID At The Desk To Finish Enrollment.
              </p>

              <SatinButton
                variant="secondary"
                size="sm"
                type="button"
                onClick={() => {
                  setResult(null);
                  setEmail('');
                  setPhone('');
                  setFirstName('');
                  setLastName('');
                  setFormError('');
                  resetWaiverPad();
                }}
                className="w-full min-h-[44px] justify-center text-xs"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" /> Start Another Pre-Fill
              </SatinButton>
            </div>
          ) : (
            <form
              onSubmit={handleSubmit}
              data-testid="prefill-form"
              className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-5 space-y-4"
            >
              {formError && (
                <div role="alert" className="p-3 bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-lg flex items-center gap-2 text-xs text-[#FCA5A5]">
                  <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
                  <span>{formError}</span>
                </div>
              )}

              <div>
                <label htmlFor="prefill-email" className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                  <Mail className="w-3.5 h-3.5" aria-hidden="true" /> Email Address *
                </label>
                <input
                  id="prefill-email"
                  type="email"
                  required
                  maxLength={254}
                  autoComplete="email"
                  value={email}
                  onChange={(e) => { setEmail(e.target.value); setFormError(''); }}
                  placeholder="player@example.com"
                  className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-base focus:border-[#1054AE] focus:outline-none"
                />
                {emailSuggestion && (
                  <div className="mt-1.5">
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      type="button"
                      data-testid="prefill-email-typo-pill"
                      onClick={() => setEmail(emailSuggestion.suggestedEmail)}
                      className="px-3 py-1.5 text-xs"
                    >
                      Did You Mean {emailSuggestion.suggestedEmail}?
                    </SatinButton>
                  </div>
                )}
              </div>

              <div>
                <label htmlFor="prefill-phone" className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                  <Phone className="w-3.5 h-3.5" aria-hidden="true" /> Mobile Phone *
                </label>
                <input
                  id="prefill-phone"
                  type="tel"
                  required
                  maxLength={32}
                  autoComplete="tel"
                  value={phone}
                  onChange={(e) => { setPhone(e.target.value); setFormError(''); }}
                  placeholder="(555) 123-4567"
                  className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-base focus:border-[#1054AE] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="prefill-first-name" className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                    <User className="w-3.5 h-3.5" aria-hidden="true" /> First Name {waiverAgree ? '*' : '(Optional)'}
                  </label>
                  <input
                    id="prefill-first-name"
                    type="text"
                    maxLength={80}
                    autoComplete="given-name"
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    placeholder="First Name"
                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-base focus:border-[#1054AE] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="prefill-last-name" className="block text-xs text-[#BDD0E2] mb-1">
                    Last Name {waiverAgree ? '*' : '(Optional)'}
                  </label>
                  <input
                    id="prefill-last-name"
                    type="text"
                    maxLength={80}
                    autoComplete="family-name"
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    placeholder="Last Name"
                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-base focus:border-[#1054AE] focus:outline-none"
                  />
                </div>
              </div>

              {waiver && (
                <div
                  data-testid="prefill-waiver-section"
                  className="rounded-xl border border-[#445E77] bg-[#040D18] p-3.5 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-[#F2F7FF] flex items-center gap-1.5">
                      <PenTool className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                      Club Rules &amp; Waiver
                    </p>
                    <span className="text-[11px] font-mono text-[#9FB3C8]" data-testid="prefill-waiver-version">
                      Version {waiver.version}
                    </span>
                  </div>
                  <p className="text-xs text-[#BDD0E2]">
                    Optional: Sign Now And You Can Skip The Waiver At The Front Desk.
                  </p>
                  <div
                    data-testid="prefill-waiver-text"
                    className="max-h-40 overflow-y-auto rounded-lg bg-[#0A1829] border border-[#445E77] p-3 text-sm text-[#BDD0E2] whitespace-pre-wrap leading-relaxed"
                  >
                    {waiver.text}
                  </div>
                  <label className="flex items-start gap-3 text-sm text-[#F2F7FF] cursor-pointer select-none min-h-[44px]">
                    <input
                      type="checkbox"
                      checked={waiverAgree}
                      onChange={(e) => { setWaiverAgree(e.target.checked); setFormError(''); }}
                      data-testid="prefill-waiver-agree"
                      className="w-5 h-5 mt-0.5 shrink-0 text-base accent-[#2D53D3]"
                    />
                    <span>I Have Read And Agree To The Club Rules &amp; Waiver</span>
                  </label>
                  <WaiverSignaturePad
                    key={padNonce}
                    padRef={padRef}
                    disabled={submitting}
                    onInkChange={setWaiverHasInk}
                  />
                </div>
              )}

              <SatinButton
                variant="primary"
                type="submit"
                disabled={submitting || !formValid}
                data-testid="prefill-submit-button"
                className="w-full min-h-[48px] justify-center text-sm font-bold"
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <QrCode className="w-4 h-4" aria-hidden="true" />}
                {submitting ? 'Generating Code...' : 'Get Front-Desk Code'}
              </SatinButton>

              <div className="flex items-start gap-2 text-[11px] text-[#9FB3C8] pt-1">
                <ShieldCheck className="w-4 h-4 text-[#F2F7FF] shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  Your Pre-Fill Code Expires Automatically After 15 Minutes Or Single Use At The Front Desk.
                </span>
              </div>
            </form>
          )}
        </div>
      </main>
    </>
  );
}
