/**
 * The keyboard of every on-screen PIN pad (2026-12-18).
 *
 * One listener, so no pad can decide for itself what a card scan is: pads that
 * dropped every key of a "hardware burst" lost digits 2 to 4 of a PIN typed at
 * number-pad speed (see pinBurst.js). Mark the keys with {...PIN_PAD_KEYS}:
 * Enter on one of them submits the PIN, it never presses the digit that was
 * tapped last. tests/unit/pinPads.law.test.js holds every pad to this hook.
 */
import { useEffect, useRef } from 'react';
import { createPinBurst } from './pinBurst';
import { isHardwareWedgeBurstActive } from './hardwareWedgeState';

export const PIN_PAD_KEYS = { 'data-pin-pad': '' };

/** As long as a burst lasts: a longer scan shows its next key before this. */
export const PIN_SETTLE_MS = 260;

/** For a pad beside a real <input> in a form: Enter on a key submits the form. */
export function submitOnPadEnter(e) {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  e.currentTarget.closest('form')?.requestSubmit();
}

/**
 * @param {object} pad
 * @param {boolean} pad.active the pad is on screen and takes the keyboard
 * @param {boolean} [pad.busy] a PIN is being checked; keys are ignored
 * @param {string} pad.digits
 * @param {(next: string) => void} pad.onDigits
 * @param {(digits: string) => void} pad.onSubmit
 * @param {number} [pad.length]
 * @param {boolean} [pad.autoSubmit] submit on the last digit, once no further key follows it
 * @param {boolean} [pad.restart] a digit typed on a full pad starts a new PIN
 */
export function usePinPadKeys(pad) {
  const latest = useRef(pad);
  latest.current = pad;
  const digitsRef = useRef(pad.digits);
  digitsRef.current = pad.digits;
  const burstRef = useRef(null);
  if (!burstRef.current) burstRef.current = createPinBurst(pad.length);

  useEffect(() => {
    if (!pad.active) return undefined;
    let settle = null;

    const onKeyDown = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const { busy, onDigits, onSubmit, length = 4, autoSubmit, restart } = latest.current;
      const target = e.target;
      if (busy || target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/i.test(target?.tagName || '')) return;
      // A window open over the pad has the keyboard; the pad is behind it.
      const front = target?.closest?.('[aria-modal="true"]');
      if (front && !front.querySelector('[data-pin-pad]')) return;
      const pending = settle !== null;
      clearTimeout(settle);
      settle = null;

      const key = String(e.key || '');
      const isDigit = /^\d$/.test(key);
      const burst = isHardwareWedgeBurstActive();
      const shown = digitsRef.current;
      const from = restart && isDigit && !burst && shown.length >= length ? '' : shown;
      const show = (next) => {
        e.preventDefault();
        if (next === digitsRef.current) return;
        digitsRef.current = next;
        onDigits(next);
      };

      const next = burstRef.current.read(key, from, burst);
      if (next !== null) show(next);
      else if (isDigit) e.preventDefault();
      else if (key === 'Backspace') show(shown.slice(0, -1));
      else if (key === 'Delete') show('');
      else if (key === 'Enter') {
        // Cancel, Close and Confirm keep their own Enter; a digit key does not.
        if (!target?.closest?.('button,a') || target.closest('[data-pin-pad]')) {
          e.preventDefault();
          if (shown.length === length) onSubmit(shown);
          return;
        }
      }

      // Digits kept after a failed check wait for Enter or a new PIN.
      if (autoSubmit && digitsRef.current.length === length && (pending || digitsRef.current !== shown)) {
        settle = setTimeout(() => {
          settle = null;
          const full = digitsRef.current;
          if (full.length === length && !latest.current.busy) latest.current.onSubmit(full);
        }, PIN_SETTLE_MS);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      clearTimeout(settle);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [pad.active]);
}
