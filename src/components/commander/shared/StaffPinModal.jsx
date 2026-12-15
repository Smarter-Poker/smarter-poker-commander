/**
 * Unified Touch & Keyboard Staff PIN Verification Modal
 *
 * Uses SatinDialog (`id="staff-pin-verify"`) with a strictly 4-digit
 * touch-friendly 0-9 keypad and hardware keyboard listener (0-9, Backspace,
 * Delete, Enter; Escape is handled by SatinDialog) so iPad/touch terminals
 * never trigger the soft keyboard while desktop staff can type directly.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { Delete, Loader2, Lock, RotateCcw, Shield, X } from 'lucide-react';
import { SatinButton, SatinDialog } from './Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asObject, extractErrorMessage, readJson } from '../../../lib/commander/apiShape';
import { hasRole } from '../../../lib/commander/roleGuard';
import { cacheVerifiedStaffPin } from '../../../lib/commander/staffPinCache';
import { STAFF_PIN_ENTRY_MAX } from '../../../lib/commander/staffPinRules';
import { isHardwareWedgeBurstActive } from '../../../lib/commander/hardwareWedgeState';

const STAFF_PIN_LENGTH = STAFF_PIN_ENTRY_MAX;

function extractErr(json, fallback) {
  return extractErrorMessage(json, fallback);
}

const KEYPAD_DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

export default function StaffPinModal({
  open = false,
  onClose,
  onDismiss,
  onVerified,
  venueId,
  title = 'Verify Staff PIN',
  subtitle = 'Enter 4-Digit PIN',
  requiredRoles = null,
  roleErrorMessage = 'Insufficient Role Permissions',
  purpose = '',
  autoSubmit = false,
  cachePin = false,
  closeOnVerified = true,
  confirmLabel = 'Confirm PIN',
  cancelLabel = 'Cancel',
  className = '',
  sheetClassName = '',
}) {
  const effectiveAutoSubmit = Boolean(autoSubmit);
  const showConfirmButton = !effectiveAutoSubmit;
  const closeHandler = onClose || onDismiss;

  const [digits, setDigits] = useState('');
  const [error, setError] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [retryableError, setRetryableError] = useState(false);

  const digitsRef = useRef('');
  const verifyingRef = useRef(false);
  const isMountedRef = useRef(true);

  digitsRef.current = digits;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (open) {
      setDigits('');
      setError('');
      setVerifying(false);
      setRetryableError(false);
      digitsRef.current = '';
      verifyingRef.current = false;
    }
  }, [open]);

  const handleClose = useCallback(() => {
    if (verifyingRef.current) return;
    setDigits('');
    setError('');
    setRetryableError(false);
    digitsRef.current = '';
    closeHandler?.();
  }, [closeHandler]);

  const submitPin = useCallback(async (candidateDigits) => {
    if (verifyingRef.current) return;
    const clean = String(candidateDigits ?? digitsRef.current).replace(/\D/g, '');
    if (clean.length !== STAFF_PIN_LENGTH) {
      setError('Enter A 4-Digit Staff PIN');
      return;
    }
    if (venueId === null || venueId === undefined || String(venueId).trim() === '') {
      setError('Venue ID Is Missing. Please Reload And Try Again.');
      return;
    }

    verifyingRef.current = true;
    setVerifying(true);
    setError('');
    setRetryableError(false);

    try {
      let res;
      try {
        res = await commanderFetch('/api/commander/staff/verify-pin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            venue_id: venueId,
            pin_code: clean,
            ...(purpose ? { purpose } : {}),
          }),
        });
      } catch {
        if (!isMountedRef.current) return;
        setError('Server Error Checking PIN. Try Again.');
        setRetryableError(true);
        return;
      }

      if (!isMountedRef.current) return;

      if (res.status >= 500) {
        setError('Server Error Checking PIN. Try Again.');
        setRetryableError(true);
        return;
      }

      const json = await readJson(res);
      if (!isMountedRef.current) return;

      if (res.status === 429) {
        setError(extractErr(json, 'Too Many Failed PIN Attempts. Please Wait And Try Again.'));
        setRetryableError(true);
        return;
      }

      if (!res.ok) {
        setError(extractErr(json, 'PIN Verification Failed. Try Again.'));
        setDigits('');
        digitsRef.current = '';
        return;
      }

      const payload = apiData(json);
      const verifiedStaff = asObject(payload.staff);
      if (!json?.success || !payload.valid || !verifiedStaff.id) {
        setError('Invalid Staff PIN');
        setDigits('');
        digitsRef.current = '';
        return;
      }

      if (Array.isArray(requiredRoles) && requiredRoles.length > 0 && !hasRole(verifiedStaff, requiredRoles)) {
        setError(roleErrorMessage || 'Insufficient Role Permissions');
        setDigits('');
        digitsRef.current = '';
        return;
      }

      if (cachePin) {
        cacheVerifiedStaffPin(venueId, verifiedStaff);
      }

      if (typeof onVerified === 'function') {
        try {
          const result = await onVerified(verifiedStaff, clean);
          if (!isMountedRef.current) return;
          setDigits('');
          digitsRef.current = '';
          setError('');
          if (closeOnVerified && result !== false) {
            closeHandler?.();
          }
        } catch (cbErr) {
          if (!isMountedRef.current) return;
          const cbMessage = typeof cbErr?.message === 'string' && cbErr.message.trim()
            ? cbErr.message.trim()
            : 'Action Failed. Please Try Again.';
          setError(cbMessage);
          setDigits('');
          digitsRef.current = '';
        }
        return;
      }

      setDigits('');
      digitsRef.current = '';
      setError('');
      if (closeOnVerified) {
        closeHandler?.();
      }
    } finally {
      verifyingRef.current = false;
      if (isMountedRef.current) {
        setVerifying(false);
      }
    }
  }, [
    venueId,
    purpose,
    requiredRoles,
    roleErrorMessage,
    cachePin,
    onVerified,
    closeOnVerified,
    closeHandler,
  ]);

  const appendDigit = useCallback((digit) => {
    if (verifyingRef.current) return;
    const current = digitsRef.current;
    const base = retryableError && current.length >= STAFF_PIN_LENGTH ? '' : current;
    if (base.length >= STAFF_PIN_LENGTH) return;

    const next = base + digit;
    digitsRef.current = next;
    setDigits(next);
    setError('');
    setRetryableError(false);

    if (effectiveAutoSubmit && next.length === STAFF_PIN_LENGTH) {
      submitPin(next);
    }
  }, [effectiveAutoSubmit, retryableError, submitPin]);

  const deleteLastDigit = useCallback(() => {
    if (verifyingRef.current) return;
    const next = digitsRef.current.slice(0, -1);
    digitsRef.current = next;
    setDigits(next);
    setError('');
    setRetryableError(false);
  }, []);

  const clearDigits = useCallback(() => {
    if (verifyingRef.current) return;
    digitsRef.current = '';
    setDigits('');
    setError('');
    setRetryableError(false);
  }, []);

  useEffect(() => {
    if (!open) return undefined;

    const onKeyDown = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isHardwareWedgeBurstActive()) return;
      const target = e.target;
      if (target && typeof target === 'object') {
        const tag = String(target.tagName || '').toUpperCase();
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
          return;
        }
      }
      if (verifyingRef.current) return;

      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        appendDigit(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        deleteLastDigit();
      } else if (e.key === 'Delete') {
        e.preventDefault();
        clearDigits();
      } else if (e.key === 'Enter') {
        const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
        const activeTag = String(activeEl?.tagName || '').toUpperCase();
        if (activeTag === 'BUTTON' || activeTag === 'A') {
          return;
        }
        if (digitsRef.current.length === STAFF_PIN_LENGTH) {
          e.preventDefault();
          submitPin(digitsRef.current);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, appendDigit, deleteLastDigit, clearDigits, submitPin]);

  const dots = [0, 1, 2, 3];
  const canSubmit = digits.length === STAFF_PIN_LENGTH;
  const displaySubtitle = subtitle || 'Enter 4-Digit PIN';

  return (
    <SatinDialog
      id="staff-pin-verify"
      open={Boolean(open)}
      onDismiss={verifying ? undefined : handleClose}
      disableEscape={verifying}
      label={title || 'Verify Staff PIN'}
      className={className}
      sheetClassName={`w-full max-w-sm ${sheetClassName}`.trim()}
    >
      <div className="p-4 border-b border-[#445E77] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-full bg-[#1054AE]/15 border border-[#445E77] flex items-center justify-center flex-shrink-0">
            <Lock className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h3 className="text-base font-bold text-white truncate">
              {title || 'Verify Staff PIN'}
            </h3>
            <p className="text-xs text-[#BDD0E2] truncate">{displaySubtitle}</p>
          </div>
        </div>
        <SatinButton
          variant="ghost"
          size="sm"
          onClick={handleClose}
          disabled={verifying}
          aria-label="Close PIN Dialog"
          className="min-w-[44px] min-h-[44px] flex items-center justify-center flex-shrink-0"
        >
          <X className="w-5 h-5" aria-hidden="true" />
        </SatinButton>
      </div>

      <div className="p-5 space-y-4">
        <div
          className="flex items-center justify-center gap-3 py-2"
          role="status"
          aria-live="polite"
          aria-label={`${digits.length} Of ${STAFF_PIN_LENGTH} Digits Entered`}
        >
          {dots.map((idx) => {
            const filled = idx < digits.length;
            return (
              <span
                key={idx}
                className={`w-4 h-4 rounded-full border-2 transition-colors ${
                  filled
                    ? 'bg-[#1054AE] border-[#F2F7FF]'
                    : 'border-[#5A7590]'
                }`}
              />
            );
          })}
        </div>

        {error ? (
          <div
            role="alert"
            className="rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2.5 text-center space-y-2"
          >
            <p className="text-xs font-semibold text-[#FCA5A5]">{error}</p>
            {retryableError && canSubmit && !verifying ? (
              <SatinButton
                variant="primary"
                size="sm"
                onClick={() => submitPin(digits)}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-1.5 text-xs font-semibold"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                Try Again
              </SatinButton>
            ) : null}
          </div>
        ) : null}

        {verifying ? (
          <div className="flex flex-col items-center justify-center gap-2 py-8">
            <Loader2 className="w-7 h-7 text-[#F2F7FF] animate-spin" aria-hidden="true" />
            <p className="text-xs font-medium text-[#BDD0E2]">Verifying PIN...</p>
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-2.5" role="group" aria-label="PIN Keypad">
            {KEYPAD_DIGITS.map((d) => (
              <SatinButton
                key={d}
                variant="secondary"
                size="lg"
                onClick={() => appendDigit(d)}
                disabled={verifying}
                className="min-h-[54px] text-lg font-bold justify-center"
              >
                {d}
              </SatinButton>
            ))}
            <SatinButton
              variant="ghost"
              size="lg"
              onClick={clearDigits}
              disabled={verifying || digits.length === 0}
              className="min-h-[54px] text-xs font-semibold justify-center"
            >
              Clear
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="lg"
              onClick={() => appendDigit('0')}
              disabled={verifying}
              className="min-h-[54px] text-lg font-bold justify-center"
            >
              0
            </SatinButton>
            <SatinButton
              variant="ghost"
              size="lg"
              onClick={deleteLastDigit}
              disabled={verifying || digits.length === 0}
              aria-label="Backspace"
              className="min-h-[54px] flex items-center justify-center"
            >
              <Delete className="w-5 h-5" aria-hidden="true" />
            </SatinButton>
          </div>
        )}

        <div className="flex gap-2.5 pt-1">
          <SatinButton
            variant="secondary"
            size="md"
            onClick={handleClose}
            disabled={verifying}
            className="flex-1 min-h-[44px] justify-center text-sm font-semibold"
          >
            {cancelLabel || 'Cancel'}
          </SatinButton>
          {showConfirmButton ? (
            <SatinButton
              variant="primary"
              size="md"
              onClick={() => submitPin(digits)}
              disabled={verifying || !canSubmit}
              className="flex-1 min-h-[44px] flex items-center justify-center gap-1.5 text-sm font-semibold"
            >
              <Shield className="w-4 h-4" aria-hidden="true" />
              {confirmLabel || 'Confirm PIN'}
            </SatinButton>
          ) : null}
        </div>
      </div>
    </SatinDialog>
  );
}
