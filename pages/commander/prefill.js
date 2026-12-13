/**
 * Public Mobile Lobby Counter Member Self-Pre-Fill Page
 * Route: /commander/prefill?venue=<id>
 *
 * Player scans the counter QR on their own phone while waiting in line, enters
 * their Email, Phone, and optional Name, and receives a single-use 6-character
 * code + scannable QR valid for 15 minutes at the front desk.
 * Strictly zero staff auth required, zero existing-member PII exposed.
 */
import { useState, useEffect, useMemo, useCallback } from 'react';
import { useRouter } from 'next/router';
import {
  Mail, Phone, User, ShieldCheck, AlertTriangle, Loader2, QrCode, Check, RotateCcw, Clock,
} from 'lucide-react';
import { suggestEmailCorrection } from '@smarter-poker/commander-shared/lib/commander/emailTypoCheck.mjs';
import SEOHead from '../../src/components/seo/SEOHead';
import { qrImageUrl } from '../../src/lib/commander/qrSymbol';
import { apiData, readJson } from '../../src/lib/commander/apiShape';
import { SatinButton } from '../../src/components/commander/shared/Satin';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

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

  useEffect(() => {
    if (!router.isReady) return undefined;
    if (!venueId) {
      setLoadingVenue(false);
      setCanRetry(false);
      setVenueError('Missing Or Invalid Club Link. Scan The Front Desk QR Code To Start.');
      return undefined;
    }
    let active = true;
    const controller = new AbortController();
    setLoadingVenue(true);
    setVenueError('');
    setCanRetry(false);
    fetch(`/api/commander/public/member-prefill?venue=${encodeURIComponent(venueId)}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (res) => ({ ok: res.ok, status: res.status, json: await readJson(res) }))
      .then(({ ok, status, json }) => {
        if (!active) return;
        if (!ok || !json?.success) {
          setCanRetry(status >= 500 || status === 429 || status === 0);
          setVenueError(extractErrText(json, 'Club Not Found Or Not Enabled For Lobby Pre-Fill.'));
          return;
        }
        const d = apiData(json);
        setVenueName(d.venue_name || 'Club Commander');
      })
      .catch((err) => {
        if (!active || err?.name === 'AbortError') return;
        setCanRetry(true);
        setVenueError('Could Not Reach Club Registration Server. Please Try Again.');
      })
      .finally(() => {
        if (active) setLoadingVenue(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [router.isReady, venueId, venueRetryNonce]);

  // Live 1-second wall-clock countdown driven by result.expiresAt
  useEffect(() => {
    if (!result) {
      setSecondsLeft(null);
      return undefined;
    }
    const parsedExpiry = result.expiresAt ? Date.parse(result.expiresAt) : NaN;
    const deadlineMs = Number.isFinite(parsedExpiry)
      ? parsedExpiry
      : (result.createdAtMs || Date.now()) + 15 * 60 * 1000;
    const syncRemaining = () => {
      const remaining = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
      setSecondsLeft(remaining);
      return remaining;
    };
    if (syncRemaining() <= 0) return undefined;
    const timer = setInterval(() => {
      if (syncRemaining() <= 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [result]);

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

  const submitPrefill = useCallback(async () => {
    if (submitting || !venueId) return;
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
        }),
      });
      const json = await readJson(res);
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
      });
    } catch {
      setResult(null);
      setFormError('Network Error. Please Try Again.');
    } finally {
      setSubmitting(false);
    }
  }, [submitting, venueId, email, phone, phoneDigitsLen, firstName, lastName, venueName]);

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
                onClick={submitPrefill}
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
                    <User className="w-3.5 h-3.5" aria-hidden="true" /> First Name (Optional)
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
                    Last Name (Optional)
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
