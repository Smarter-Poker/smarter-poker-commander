/**
 * /commander/admin/pin-entry
 *
 * Server-side PIN gate for Commander Admin. After submission, POSTs to
 * /api/admin/pin-verify which sets the HttpOnly session cookie. On
 * success, redirects to ?next=... or /commander/admin.
 *
 * Wave 5E hardening:
 *  - Uses fresh supabase.auth.getSession() (with refreshSession() fallback)
 *    so users idle > 1h never get stuck on a stale localStorage JWT.
 *  - Full #SMARTERDESIGN dark card UI, noindex SEOHead, touch-friendly keypad,
 *    show/hide PIN toggle, and lockout remaining-minutes messaging.
 */
import { useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { returnToPreviousPage } from '../../../src/lib/commander/returnToPreviousPage';
import { extractSafeRedirectParam } from '../../../src/lib/commander/safeRedirectPath';
import { useRouter } from 'next/router';
import Link from 'next/link';
import { Shield, Eye, EyeOff, Delete, ArrowLeft, Loader2, Lock } from 'lucide-react';
import SEOHead from '../../../src/components/seo/SEOHead';
import { supabase } from '../../../src/lib/supabase';
import { extractErrorMessage } from '../../../src/lib/commander/apiShape';
import { SatinButton } from '../../../src/components/commander/shared/Satin';
function submitOnPadEnter(e: KeyboardEvent<HTMLElement>) {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  e.currentTarget.closest('form')?.requestSubmit();
}

const KEYPAD_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'back'];

async function getFreshAccessToken(): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    if (data?.session?.access_token) return data.session.access_token;
    const { data: refreshed } = await supabase.auth.refreshSession();
    if (refreshed?.session?.access_token) return refreshed.session.access_token;
  } catch {
    // Fall through to null
  }
  return null;
}

export default function PinEntry() {
  const router = useRouter();
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [activeField, setActiveField] = useState<'pin' | 'confirm'>('pin');
  const [showPin, setShowPin] = useState(false);
  const [mode, setMode] = useState<'verify' | 'setup'>('verify');
  const [error, setError] = useState<string | null>(null);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [lockedMinutes, setLockedMinutes] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const loadingRef = useRef(false);

  function handleKeypadPress(key: string) {
    if (loading) return;
    const setter = mode === 'setup' && activeField === 'confirm' ? setConfirmPin : setPin;
    if (key === 'clear') {
      setter('');
      return;
    }
    if (key === 'back') {
      setter((prev) => prev.slice(0, -1));
      return;
    }
    setter((prev) => (prev.length < 12 ? prev + key : prev));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (loading || loadingRef.current) return;
    loadingRef.current = true;
    setError(null);
    setNeedsSignIn(false);
    setLockedMinutes(null);
    setLoading(true);

    try {
      const supaToken = await getFreshAccessToken();
      if (!supaToken) {
        setNeedsSignIn(true);
        setError('You Must Be Signed In First Before Entering Your Admin PIN.');
        return;
      }

      if (mode === 'setup') {
        if (pin !== confirmPin) {
          setError('PINs Do Not Match');
          return;
        }
        const s = await fetch('/api/commander/admin/pin-setup', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${supaToken}`,
          },
          body: JSON.stringify({ pin }),
        });
        if (!s.ok) {
          const j = await s.json().catch(() => ({}));
          setError(extractErrorMessage(j, `PIN Setup Failed (${s.status})`));
          return;
        }
        setConfirmPin('');
        setMode('verify');
        setNotice('Admin PIN Created. Verifying...');
      }

      const r = await fetch('/api/commander/admin/pin-verify', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${supaToken}`,
        },
        body: JSON.stringify({ pin }),
      });

      if (r.ok) {
        const next = router.isReady
          ? extractSafeRedirectParam(router.query, '/commander/admin', {
              allowedPrefixes: ['/commander'],
              disallowPrefixes: ['/commander/admin/pin-entry', '/commander/login'],
            })
          : '/commander/admin';
        router.replace(next);
        return;
      }

      const j = await r.json().catch(() => ({}));
      const errCode = j?.code || (j?.error && typeof j.error === 'object' ? j.error.code : undefined);
      if (r.status === 409 || errCode === 'PIN_NOT_SET') {
        setMode('setup');
        setActiveField('pin');
        setNotice('No Admin PIN Exists For This Account Yet. Create One Now.');
        setError(null);
        return;
      }
      if (r.status === 429 || errCode === 'LOCKED') {
        setLockedMinutes(Number(j?.retry_after_minutes) || 15);
        setError(extractErrorMessage(j, 'Too Many Failed Attempts. Try Again In 15 Minutes.'));
        return;
      }
      setError(extractErrorMessage(j, `Verification Failed (${r.status})`));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network Error');
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }

  return (
    <>
      <SEOHead
        title="Commander - Admin PIN"
        description="Club Commander Admin PIN Verification."
        noindex={true}
      />

      {/* data-admin-pin-gate is how the signed-in census recognises this screen. Other
          pages (Settings carries a kiosk exit PIN field) also have a heading and a
          password box, so the census must not guess from page shape. */}
      <main data-admin-pin-gate className="min-h-screen bg-[#040D18] text-[#F2F7FF] flex items-center justify-center p-4 font-sans">
        <div className="w-full max-w-md cmd-panel p-6 sm:p-8 border border-[#445E77] rounded-2xl shadow-2xl">
          <div className="flex flex-col items-center text-center mb-6">
            <div className="w-14 h-14 rounded-2xl bg-[#0C55C0]/15 border border-[#1054AE]/40 flex items-center justify-center mb-3">
              {lockedMinutes ? (
                <Lock className="w-7 h-7 text-[#EF4444]" />
              ) : (
                <Shield className="w-7 h-7 text-[#F2F7FF]" />
              )}
            </div>
            <h1 className="text-2xl font-bold text-[#F2F7FF]">
              {mode === 'setup' ? 'Create Admin PIN' : 'Admin PIN'}
            </h1>
            <p className="text-sm text-[#BDD0E2] mt-1">
              {mode === 'setup'
                ? 'Choose A 4-12 Character PIN To Protect Commander Admin.'
                : 'Enter Your 4-12 Character PIN To Unlock Commander Admin.'}
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="admin-pin-input" className="block text-sm font-medium text-[#BDD0E2] mb-1.5">
                {mode === 'setup' ? 'New Admin PIN' : 'Admin PIN'}
              </label>
              <div className="relative">
                <input
                  id="admin-pin-input"
                  type={showPin ? 'text' : 'password'}
                  inputMode="numeric"
                  autoComplete={mode === 'setup' ? 'new-password' : 'current-password'}
                  value={pin}
                  onFocus={() => setActiveField('pin')}
                  onChange={(e) => setPin(e.target.value)}
                  autoFocus
                  minLength={4}
                  maxLength={12}
                  disabled={loading}
                  placeholder={mode === 'setup' ? 'Enter New PIN' : 'Enter PIN'}
                  className="cmd-input w-full pr-11 text-center text-lg tracking-[0.25em] placeholder:tracking-normal placeholder:text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowPin((v) => !v)}
                  aria-label={showPin ? 'Hide PIN' : 'Show PIN'}
                  className="absolute right-0 top-1/2 -translate-y-1/2 h-11 w-11 inline-grid place-items-center text-[#9FB3C8] hover:text-white"
                >
                  {showPin ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                </button>
              </div>
            </div>

            {mode === 'setup' && (
              <div>
                <label htmlFor="admin-pin-confirm" className="block text-sm font-medium text-[#BDD0E2] mb-1.5">
                  Confirm Admin PIN
                </label>
                <input
                  id="admin-pin-confirm"
                  type={showPin ? 'text' : 'password'}
                  inputMode="numeric"
                  autoComplete="new-password"
                  value={confirmPin}
                  onFocus={() => setActiveField('confirm')}
                  onChange={(e) => setConfirmPin(e.target.value)}
                  minLength={4}
                  maxLength={12}
                  disabled={loading}
                  placeholder="Confirm PIN"
                  className="cmd-input w-full text-center text-lg tracking-[0.25em] placeholder:tracking-normal placeholder:text-sm"
                />
              </div>
            )}

            {/* Touch-friendly dark numeric keypad for wall/desk tablets */}
            <div className="grid grid-cols-3 gap-2 pt-1" onKeyDown={submitOnPadEnter}>
              {KEYPAD_KEYS.map((key) => (
                <SatinButton variant="secondary"
                  key={key}
                  type="button"
                  onClick={() => handleKeypadPress(key)}
                  disabled={loading}
                  aria-label={key === 'back' ? 'Delete Last Digit' : undefined}
                  className="h-12 rounded-xl hover:bg-[#1B3753] border border-[#445E77] text-[#F2F7FF] font-semibold text-lg flex items-center justify-center transition-colors disabled:opacity-50"
                >
                  {key === 'back' ? (
                    <Delete className="w-5 h-5" aria-hidden="true" />
                  ) : key === 'clear' ? (
                    <span className="text-xs font-medium text-[#BDD0E2]">Clear</span>
                  ) : (
                    key
                  )}
                </SatinButton>
              ))}
            </div>

            {notice && (
              <div className="p-3 rounded-lg bg-[#1054AE]/10 border border-[#1054AE]/30 text-[#F2F7FF] text-sm text-center">
                {notice}
              </div>
            )}

            {error && (
              <div className="p-3 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/30 text-[#FCA5A5] text-sm text-center space-y-2">
                <p>{error}</p>
                {lockedMinutes && (
                  <p className="text-xs text-[#BDD0E2]">
                    Account Temporarily Locked For Approximately {lockedMinutes} Minutes.
                  </p>
                )}
                {needsSignIn && (
                  <Link
                    href="/commander/login"
                    className="inline-block px-4 py-1.5 rounded-lg bg-[#0C55C0] hover:bg-[#0A4AA8] text-white text-xs font-semibold transition-colors"
                  >
                    Go To Commander Login
                  </Link>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={loading || pin.length < 4 || (mode === 'setup' && confirmPin.length < 4)}
              className="cmd-btn cmd-btn-primary w-full py-3.5 text-base font-semibold flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {loading && <Loader2 className="w-5 h-5 animate-spin" />}
              {loading ? 'Verifying...' : mode === 'setup' ? 'Create Admin PIN' : 'Unlock Admin'}
            </button>
          </form>

          <div className="mt-6 pt-4 border-t border-[#445E77] flex items-center justify-between text-sm">
            <button type="button" aria-label="Go Back"
              onClick={() => returnToPreviousPage(router, '/commander/dashboard')}
              className="inline-flex min-h-11 items-center gap-1.5 text-[#BDD0E2] hover:text-white transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
              Back
            </button>
            <Link href="/commander/login" className="inline-flex min-h-11 items-center text-[#F2F7FF] hover:underline">
              Switch Account
            </Link>
          </div>
        </div>
      </main>
    </>
  );
}
