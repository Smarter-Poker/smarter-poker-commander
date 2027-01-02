/**
 * Lazy-loaded authentication helper modals for /commander/login.
 * Kept in its own chunk via next/dynamic({ ssr: false }) so /commander/login
 * stays strictly within its 164.8 kB (+5%) first-load JS budget.
 *
 * Modes:
 *  - 'forgot': Password reset via supabase.auth.resetPasswordForEmail
 *  - 'pin': Staff Quick-PIN Login via POST /api/commander/staff/verify-pin
 */
import { useState, useEffect } from 'react';
import { X, Mail, KeyRound, Loader2, CheckCircle2, Delete, ArrowRight } from 'lucide-react';
import { SatinDialog } from '../shared/Satin';
import { supabase } from '../../../lib/supabase';
import { storeCommanderSession, consumeReturnUrl } from '../../../lib/commander/staffSession';
import { clearAdminPinSession, purgeSensitiveOperatorState } from '../../../lib/commanderLogout';
import { safeRedirectPath } from '../../../lib/commander/safeRedirectPath';
import { apiData } from '../../../lib/commander/apiShape';
import { submitOnPadEnter } from '../../../lib/commander/usePinPadKeys';
import { isEnterableStaffPin, STAFF_PIN_ENTRY_MESSAGE } from '../../../lib/commander/staffPinRules';

const KEYPAD_DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'back'];

export default function LoginAuthModals({ mode, initialEmail = '', onClose }) {
  // Forgot Password state
  const [resetEmail, setResetEmail] = useState(initialEmail);
  const [resetLoading, setResetLoading] = useState(false);
  const [resetSent, setResetSent] = useState(false);
  const [resetError, setResetError] = useState('');

  // Staff Quick-PIN state
  const [venueId, setVenueId] = useState('');
  const [venueName, setVenueName] = useState('');
  const [pinCode, setPinCode] = useState('');
  const [pinLoading, setPinLoading] = useState(false);
  const [pinError, setPinError] = useState('');

  useEffect(() => {
    setResetEmail(initialEmail || '');
    setResetSent(false);
    setResetError('');
    setPinCode('');
    setPinError('');

    if (mode === 'pin' && typeof window !== 'undefined') {
      try {
        const storedVenue = JSON.parse(localStorage.getItem('commander_venue') || '{}');
        const activeId = localStorage.getItem('commander_active_venue_id');
        if (storedVenue?.id) {
          setVenueId(String(storedVenue.id));
          setVenueName(storedVenue.name || '');
        } else if (activeId) {
          setVenueId(String(activeId));
        }
      } catch {
        // Ignore unavailable storage
      }
    }
  }, [mode, initialEmail]);

  useEffect(() => {
    if (!mode) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, onClose]);

  if (!mode) return null;

  async function handleForgotSubmit(e) {
    e.preventDefault();
    const cleaned = resetEmail.trim();
    if (!cleaned || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
      setResetError('Please Enter A Valid Email Address');
      return;
    }
    if (cleaned.toLowerCase() === 'demo@clubjaqk.com') {
      setResetError('Sample Account Credentials Are Fixed (demo@clubjaqk.com / ClubJAQK247! / PIN: 1234).');
      return;
    }

    setResetLoading(true);
    setResetError('');
    try {
      const redirectTo =
        typeof window !== 'undefined'
          ? `${window.location.origin}/commander/login`
          : 'https://commander.smarter.poker/commander/login';
      const { error } = await supabase.auth.resetPasswordForEmail(cleaned, { redirectTo });
      if (error) {
        setResetError(error.message || 'Could Not Send Reset Email. Please Try Again.');
      } else {
        setResetSent(true);
      }
    } catch (err) {
      setResetError(err?.message || 'Network Error Sending Reset Email.');
    } finally {
      setResetLoading(false);
    }
  }

  async function handlePinSubmit(e) {
    e.preventDefault();
    const cleanVenue = venueId.trim();
    const cleanPin = pinCode.trim();
    if (!cleanVenue) {
      setPinError('Please Enter Your Venue ID');
      return;
    }
    if (!isEnterableStaffPin(cleanPin)) {
      setPinError(STAFF_PIN_ENTRY_MESSAGE);
      return;
    }

    setPinLoading(true);
    setPinError('');
    try {
      const res = await fetch('/api/commander/staff/verify-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: cleanVenue, pin_code: cleanPin }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        const msg =
          typeof json?.error === 'string'
            ? json.error
            : json?.error?.message || `PIN Verification Failed (${res.status})`;
        setPinError(msg);
        setPinCode('');
        return;
      }

      const payload = apiData(json);
      if (!payload.valid || !payload.staff) {
        setPinError('Invalid Staff PIN For This Venue');
        setPinCode('');
        return;
      }

      // Shared floor terminal PIN switch: revoke any prior HttpOnly admin PIN
      // grant and purge previous operator's cage/player/EIN/IndexedDB/SW state
      // before installing the new staff session.
      await clearAdminPinSession();
      await purgeSensitiveOperatorState({ preserveReturnUrl: true });

      const pinStaffSession = {
        ...payload.staff,
        auth_type: 'pin',
        pin_verified: true,
      };
      const resolvedVenue = payload.venue && typeof payload.venue === 'object'
        ? payload.venue
        : { id: payload.staff.venue_id, name: venueName || 'My Venue' };
      const savedSession = storeCommanderSession({
        subscription: {
          venue_id: payload.staff.venue_id,
          status: 'active',
          tier: payload.tier || 'club',
          venue: resolvedVenue,
        },
        staff_session: pinStaffSession,
        user: {
          id: payload.staff.user_id || payload.staff.id,
          user_metadata: { full_name: payload.staff.display_name || payload.staff.role },
        },
        security_gate_enabled: payload.security_gate_enabled,
      });
      try {
        localStorage.setItem(
          'commander_staff',
          JSON.stringify({
            ...savedSession,
            auth_type: 'pin',
            pin_verified: true,
            permissions: payload.permissions || payload.staff.permissions || {},
          })
        );
      } catch {
        // Ignore unavailable storage
      }
      const safeDest = safeRedirectPath(consumeReturnUrl(), '/commander/dashboard', {
        allowedPrefixes: ['/commander'],
        disallowPrefixes: ['/commander/login'],
      });
      window.location.href = safeDest;
    } catch (err) {
      setPinError(err?.message || 'Network Error Verifying PIN.');
    } finally {
      setPinLoading(false);
    }
  }

  function handleKeypadPress(key) {
    if (pinLoading) return;
    if (key === 'clear') {
      setPinCode('');
      return;
    }
    if (key === 'back') {
      setPinCode((prev) => prev.slice(0, -1));
      return;
    }
    setPinCode((prev) => (prev.length < 6 ? prev + key : prev));
  }

  return (
    <SatinDialog
      id="login-auth-modal"
      open={true}
      onDismiss={() => onClose?.()}
      label={mode === 'forgot' ? 'Reset Password' : 'Staff Quick-PIN Login'}
      className="z-[1100] overflow-y-auto bg-black/80 backdrop-blur-sm p-4"
      sheetClassName="flex max-h-[calc(100dvh-2rem)] w-full max-w-md flex-col rounded-2xl bg-[#0A1829] border border-[#445E77] !p-0 shadow-2xl overflow-hidden font-sans"
    >
        <div className="flex shrink-0 items-center justify-between px-5 py-4 border-b border-[#445E77]">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-[#0C55C0]/20 flex items-center justify-center">
              {mode === 'forgot' ? (
                <Mail className="w-5 h-5 text-[#F2F7FF]" />
              ) : (
                <KeyRound className="w-5 h-5 text-[#F2F7FF]" />
              )}
            </div>
            <h2 className="text-lg font-bold text-[#F2F7FF]">
              {mode === 'forgot' ? 'Reset Your Password' : 'Staff Quick-PIN Login'}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => onClose?.()}
            aria-label="Close Modal"
            className="flex min-h-11 min-w-11 shrink-0 items-center justify-center p-2 rounded-lg text-[#BDD0E2] hover:text-white hover:bg-[#132A42] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="min-h-0 overflow-y-auto overscroll-contain p-5">
          {mode === 'forgot' ? (
            resetSent ? (
              <div className="text-center py-4 space-y-4">
                <div className="w-14 h-14 rounded-full bg-[#0C55C0]/15 border border-[#1054AE]/40 flex items-center justify-center mx-auto">
                  <CheckCircle2 className="w-7 h-7 text-[#F2F7FF]" />
                </div>
                <div>
                  <p className="text-[#F2F7FF] font-semibold text-base mb-1">Reset Link Sent</p>
                  <p className="text-sm text-[#BDD0E2]">
                    Check <span className="text-white font-medium">{resetEmail}</span> For Your Password Reset Link.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onClose?.()}
                  className="w-full py-3 rounded-xl bg-[#0C55C0] hover:bg-[#0A4AA8] text-white font-semibold text-sm transition-colors"
                >
                  Back To Sign In
                </button>
              </div>
            ) : (
              <form onSubmit={handleForgotSubmit} className="space-y-4">
                <p className="text-sm text-[#BDD0E2]">
                  Enter Your Account Email Address And We Will Send A Password Reset Link.
                </p>
                <div>
                  <label htmlFor="cmd-reset-email" className="block text-sm font-medium text-[#F2F7FF] mb-1.5">
                    Email Address
                  </label>
                  <input
                    id="cmd-reset-email"
                    type="email"
                    value={resetEmail}
                    onChange={(e) => setResetEmail(e.target.value)}
                    placeholder="owner@pokerroom.com"
                    autoComplete="email"
                    required
                    className="w-full px-3.5 py-2.5 rounded-lg bg-[#132A42] border border-[#5A7590] text-white placeholder-[#9FB3C8] focus:outline-none focus:border-[#1054AE] text-sm"
                  />
                </div>
                {resetError && (
                  <div className="p-3 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/30 text-[#FCA5A5] text-sm">
                    {resetError}
                  </div>
                )}
                <div className="flex gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => onClose?.()}
                    className="flex-1 py-2.5 rounded-lg bg-[#132A42] hover:bg-[#1B3753] text-[#F2F7FF] text-sm font-medium transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={resetLoading || !resetEmail.trim()}
                    className="flex-1 py-2.5 rounded-lg bg-[#0C55C0] hover:bg-[#0A4AA8] text-white text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-50 transition-colors"
                  >
                    {resetLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                    Send Reset Link
                  </button>
                </div>
              </form>
            )
          ) : (
            <form onSubmit={handlePinSubmit} className="space-y-4">
              <p className="text-sm text-[#BDD0E2]">
                Sign In On A Shared Floor Terminal Using Your Venue ID And 4-Digit Staff PIN.
              </p>

              <div>
                <label htmlFor="cmd-pin-venue" className="block text-sm font-medium text-[#F2F7FF] mb-1">
                  Venue ID {venueName ? `(${venueName})` : ''}
                </label>
                <input
                  id="cmd-pin-venue"
                  type="text"
                  inputMode="numeric"
                  value={venueId}
                  onChange={(e) => setVenueId(e.target.value)}
                  placeholder="Enter Venue ID"
                  required
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#132A42] border border-[#5A7590] text-white placeholder-[#9FB3C8] focus:outline-none focus:border-[#1054AE] text-sm"
                />
              </div>

              <div>
                <label htmlFor="cmd-pin-code" className="block text-sm font-medium text-[#F2F7FF] mb-1">
                  Staff PIN
                </label>
                <input
                  id="cmd-pin-code"
                  type="password"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={pinCode}
                  onChange={(e) => setPinCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="4-Digit PIN"
                  maxLength={6}
                  required
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#132A42] border border-[#5A7590] text-white text-center text-xl tracking-[0.4em] placeholder:tracking-normal placeholder:text-sm placeholder-[#9FB3C8] focus:outline-none focus:border-[#1054AE]"
                />
              </div>

              {/* Touch-Friendly Numeric Keypad */}
              <div className="grid grid-cols-3 gap-2" onKeyDown={submitOnPadEnter}>
                {KEYPAD_DIGITS.map((digit) => (
                  <button
                    key={digit}
                    type="button"
                    onClick={() => handleKeypadPress(digit)}
                    className="h-11 rounded-lg bg-[#132A42] hover:bg-[#1B3753] border border-[#445E77] text-[#F2F7FF] font-semibold text-base flex items-center justify-center transition-colors"
                  >
                    {digit === 'back' ? (
                      <Delete className="w-4 h-4" />
                    ) : digit === 'clear' ? (
                      <span className="text-xs text-[#BDD0E2]">Clear</span>
                    ) : (
                      digit
                    )}
                  </button>
                ))}
              </div>

              {pinError && (
                <div className="p-3 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/30 text-[#FCA5A5] text-sm">
                  {pinError}
                </div>
              )}

              <button
                type="submit"
                disabled={pinLoading || !venueId.trim() || pinCode.length < 4}
                className="w-full py-3 rounded-xl bg-[#0C55C0] hover:bg-[#0A4AA8] text-white font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-50 transition-colors"
              >
                {pinLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowRight className="w-4 h-4" />}
                Unlock Terminal
              </button>
            </form>
          )}
        </div>
    </SatinDialog>
  );
}
