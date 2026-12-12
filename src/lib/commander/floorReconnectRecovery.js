/**
 * Shared Staff Console Write-Recovery Hook & Banner (Wave 2 — Lane 3)
 *
 * Tracks interrupted floor writes (network drop / timeout mid-request),
 * automatically reconciles against the server when `window` fires `online`,
 * and either confirms the action landed or surfaces a safe one-tap Retry Action
 * preserving the original idempotency / operation key.
 */
import { createElement, useCallback, useEffect, useRef, useState } from 'react';
import { SatinButton, SatinPanel } from '../../components/commander/shared/Satin';

export const WRITE_RECOVERY_STATUS = Object.freeze({
  INTERRUPTED: 'interrupted',
  RECONCILING: 'reconciling',
  CONFIRMED: 'confirmed',
  NEEDS_RETRY: 'needs_retry',
});

const NETWORK_ERROR_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'ERR_NETWORK',
  'NETWORK_ERROR',
  'FETCH_ERROR',
]);

const NETWORK_MESSAGE_RE = /failed to fetch|networkerror|network request failed|load failed|err_network|econnreset|econnrefused|etimedout|timeout|timed out|offline|connection\s+(?:lost|dropped|reset|closed|interrupted)/i;

/**
 * Pure helper distinguishing network/timeout drops from 4xx server rejections.
 */
export function isNetworkInterruptionError(err) {
  if (!err) return false;
  const rawStatus = typeof err === 'object' ? (err.status ?? err.statusCode ?? err.response?.status) : null;
  const status = typeof rawStatus === 'number' ? rawStatus : Number(rawStatus);
  if (Number.isFinite(status) && status > 0) {
    // 4xx client / business-rule rejections are authoritative server answers,
    // never network interruptions.
    if (status >= 400 && status < 500) return false;
    // Gateway / upstream timeout drops are recoverable transport interruptions.
    if (status === 502 || status === 503 || status === 504) return true;
  }

  if (typeof err === 'string') {
    return NETWORK_MESSAGE_RE.test(err);
  }

  if (typeof err !== 'object') return false;

  if (err.name === 'TimeoutError') return true;

  const code = String(err.code || err.cause?.code || '').trim().toUpperCase();
  if (code && NETWORK_ERROR_CODES.has(code)) return true;

  // Browser fetch() rejects with TypeError on dropped connections.
  if (err instanceof TypeError) return true;

  const message = String(err.message || err.cause?.message || '');
  if (NETWORK_MESSAGE_RE.test(message)) return true;

  if (typeof navigator !== 'undefined' && navigator.onLine === false && err.name !== 'AbortError') {
    return true;
  }

  return false;
}

/**
 * React hook for staff console write interruption tracking and automatic
 * reconnect reconciliation.
 */
export function useFloorWriteRecovery({ onReconcile } = {}) {
  const [state, setState] = useState(null);
  const stateRef = useRef(null);
  const onReconcileRef = useRef(onReconcile);
  const reconcilingRef = useRef(false);
  const mountedRef = useRef(true);

  onReconcileRef.current = onReconcile;

  const commitState = useCallback((next) => {
    stateRef.current = next;
    if (mountedRef.current) setState(next);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const recordInterrupted = useCallback((input = {}) => {
    const entry = {
      actionLabel: String(input.actionLabel || 'Floor Action').trim() || 'Floor Action',
      operationKey: input.operationKey || null,
      interruptedAt: Number.isFinite(Number(input.interruptedAt)) ? Number(input.interruptedAt) : Date.now(),
      status: WRITE_RECOVERY_STATUS.INTERRUPTED,
      message: input.message || 'Connection Interrupted — Waiting To Reconnect...',
      meta: input.meta ?? null,
    };
    commitState(entry);
    return entry;
  }, [commitState]);

  const markConfirmed = useCallback((message = 'Action Confirmed After Reconnect') => {
    const current = stateRef.current;
    if (!current) {
      commitState({
        actionLabel: 'Floor Action',
        operationKey: null,
        interruptedAt: Date.now(),
        status: WRITE_RECOVERY_STATUS.CONFIRMED,
        message,
        meta: null,
      });
      return;
    }
    commitState({
      ...current,
      status: WRITE_RECOVERY_STATUS.CONFIRMED,
      message,
    });
  }, [commitState]);

  const markNeedsRetry = useCallback((message = 'Action Did Not Land — Tap Retry Action To Resend Safely') => {
    const current = stateRef.current;
    if (!current) return;
    commitState({
      ...current,
      status: WRITE_RECOVERY_STATUS.NEEDS_RETRY,
      message,
    });
  }, [commitState]);

  const clear = useCallback(() => {
    commitState(null);
  }, [commitState]);

  const reconcileNow = useCallback(async () => {
    const pending = stateRef.current;
    if (!pending) return null;
    if (
      pending.status !== WRITE_RECOVERY_STATUS.INTERRUPTED
      && pending.status !== WRITE_RECOVERY_STATUS.NEEDS_RETRY
    ) {
      return pending;
    }
    if (reconcilingRef.current) return pending;

    reconcilingRef.current = true;
    const reconcilingState = {
      ...pending,
      status: WRITE_RECOVERY_STATUS.RECONCILING,
      message: 'Connection Interrupted — Confirming Whether Action Landed...',
    };
    commitState(reconcilingState);

    try {
      const fn = onReconcileRef.current;
      if (typeof fn !== 'function') {
        const retryState = {
          ...pending,
          status: WRITE_RECOVERY_STATUS.NEEDS_RETRY,
          message: 'Connection Restored — Tap Retry Action To Resend Safely',
        };
        commitState(retryState);
        return retryState;
      }

      const outcome = await fn(pending);
      // Respect dismiss or replacement that happened while reconciling.
      if (!stateRef.current || stateRef.current.operationKey !== pending.operationKey) {
        return stateRef.current;
      }

      const confirmed = outcome === true || (outcome && typeof outcome === 'object' && outcome.confirmed === true);
      const customMessage = outcome && typeof outcome === 'object' && typeof outcome.message === 'string'
        ? outcome.message.trim()
        : '';

      if (confirmed) {
        const confirmedState = {
          ...pending,
          status: WRITE_RECOVERY_STATUS.CONFIRMED,
          message: customMessage || 'Action Confirmed After Reconnect',
        };
        commitState(confirmedState);
        return confirmedState;
      }

      const retryState = {
        ...pending,
        status: WRITE_RECOVERY_STATUS.NEEDS_RETRY,
        message: customMessage || 'Action Could Not Be Confirmed — Tap Retry Action To Resend Safely',
      };
      commitState(retryState);
      return retryState;
    } catch {
      if (!stateRef.current || stateRef.current.operationKey !== pending.operationKey) {
        return stateRef.current;
      }
      const retryState = {
        ...pending,
        status: WRITE_RECOVERY_STATUS.NEEDS_RETRY,
        message: 'Could Not Confirm Action Yet — Tap Retry Action To Resend Safely',
      };
      commitState(retryState);
      return retryState;
    } finally {
      reconcilingRef.current = false;
    }
  }, [commitState]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const handleOnline = () => {
      if (stateRef.current?.status === WRITE_RECOVERY_STATUS.INTERRUPTED) {
        reconcileNow();
      }
    };
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('online', handleOnline);
    };
  }, [reconcileNow]);

  return {
    state,
    recordInterrupted,
    reconcileNow,
    markConfirmed,
    markNeedsRetry,
    clear,
    dismiss: clear,
  };
}

/**
 * Accessible recovery banner rendered in staff consoles when a floor write was
 * interrupted by a connection drop. Uses SatinPanel and SatinButton (>= 44px).
 */
export function FloorWriteRecoveryBanner({ state, onRetry, onDismiss, className = '' }) {
  if (!state || typeof state !== 'object') return null;

  const status = state.status;
  const isConfirmed = status === WRITE_RECOVERY_STATUS.CONFIRMED;
  const isReconciling = status === WRITE_RECOVERY_STATUS.RECONCILING;
  const isNeedsRetry = status === WRITE_RECOVERY_STATUS.NEEDS_RETRY;
  const isInterrupted = status === WRITE_RECOVERY_STATUS.INTERRUPTED;

  const borderClass = isConfirmed
    ? 'border-[#5AA9FF]/60'
    : isNeedsRetry
      ? 'border-[#EF4444]/60'
      : 'border-[#22D3EE]/60';

  const headingText = isConfirmed
    ? 'Action Confirmed'
    : isReconciling
      ? 'Confirming Action'
      : isNeedsRetry
        ? 'Action Needs Retry'
        : 'Connection Interrupted';

  const headingColor = isConfirmed
    ? 'text-[#5AA9FF]'
    : isNeedsRetry
      ? 'text-[#FCA5A5]'
      : 'text-[#86DAFF]';

  const bodyText = state.message
    || (isConfirmed
      ? 'Action Confirmed After Reconnect'
      : isReconciling
        ? 'Connection Interrupted — Confirming Whether Action Landed...'
        : isNeedsRetry
          ? 'Action Could Not Be Confirmed — Tap Retry Action To Resend Safely'
          : 'Connection Interrupted — Waiting To Reconnect...');

  const buttons = [];
  if ((isNeedsRetry || isInterrupted) && typeof onRetry === 'function') {
    buttons.push(
      createElement(
        SatinButton,
        {
          key: 'retry',
          variant: 'primary',
          size: 'sm',
          className: 'min-h-[44px] px-3 text-xs font-bold',
          onClick: () => onRetry(state),
        },
        'Retry Action',
      ),
    );
  }
  if (!isReconciling && typeof onDismiss === 'function') {
    buttons.push(
      createElement(
        SatinButton,
        {
          key: 'dismiss',
          variant: 'ghost',
          size: 'sm',
          className: 'min-h-[44px] px-3 text-xs font-semibold',
          onClick: () => onDismiss(),
        },
        'Dismiss',
      ),
    );
  }

  return createElement(
    SatinPanel,
    {
      depth: 'inset',
      role: isNeedsRetry ? 'alert' : 'status',
      'aria-live': 'polite',
      'data-recovery-status': status,
      className: `mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border ${borderClass} px-3.5 py-2.5 text-sm ${className}`.trim(),
    },
    createElement(
      'div',
      { className: 'min-w-0 flex-1' },
      createElement(
        'p',
        { className: `text-xs font-bold uppercase tracking-wide ${headingColor}` },
        state.actionLabel ? `${headingText} · ${state.actionLabel}` : headingText,
      ),
      createElement(
        'p',
        { className: 'mt-0.5 text-xs text-[#F2F7FF]' },
        bodyText,
      ),
    ),
    buttons.length > 0
      ? createElement('div', { className: 'flex flex-wrap items-center gap-2 shrink-0' }, ...buttons)
      : null,
  );
}
