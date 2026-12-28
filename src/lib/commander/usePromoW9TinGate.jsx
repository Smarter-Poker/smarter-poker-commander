/**
 * Browser-Safe Pre-Payout IRS 1099-MISC W-9 TIN Gate Hook (P7-14).
 *
 * Patterned after `usePromoIdExpiredStop.jsx` with ZERO Node built-in imports
 * (`node:crypto`, `node:fs`), so it bundles cleanly into all Next.js client
 * pages and components under `pages/commander/**` and `src/components/**`.
 *
 * Intercepts `409` responses carrying `code === 'W9_TIN_REQUIRED_1099_MISC'`,
 * opens `PromoW9TinModal`, and replays the payout callback with either:
 *   - `{ w9_tin }` (encrypted server-side via `tinCrypto` before payout), or
 *   - `{ w9_override_reason, w9_override_pin? }` (audited supervisor override).
 */
import { useState } from 'react';
import dynamic from 'next/dynamic';

export const W9_TIN_REQUIRED_CODE = 'W9_TIN_REQUIRED_1099_MISC';
export const W9_OVERRIDE_FORBIDDEN_CODE = 'W9_OVERRIDE_FORBIDDEN';

const PromoW9TinModal = dynamic(
  () => import('../../components/commander/promotions/PromoW9TinModal'),
  { ssr: false },
);

const isDualCustodyAnswer = (json) =>
  (json?.code || json?.error?.code) === 'DUAL_CUSTODY_REQUIRED';

export function isW9TinRequiredStop(json) {
  if (!json || typeof json !== 'object') return false;
  const code = json.code || json.error?.code || '';
  return code === W9_TIN_REQUIRED_CODE;
}

export function extractW9Summary(json) {
  if (!json || typeof json !== 'object') return null;
  return json.summary || json.data?.summary || null;
}

export function w9GatePayload(w9Resolution) {
  if (!w9Resolution || typeof w9Resolution !== 'object') return {};
  const out = {};
  if (w9Resolution.w9_tin) {
    out.w9_tin = String(w9Resolution.w9_tin).replace(/\D+/g, '').slice(0, 9);
  }
  if (w9Resolution.w9_override_reason) {
    out.w9_override_reason = String(w9Resolution.w9_override_reason).trim();
  }
  if (w9Resolution.w9_override_pin) {
    out.w9_override_pin = String(w9Resolution.w9_override_pin).trim();
  }
  if (w9Resolution.w9_target_member_id) {
    out.w9_target_member_id = w9Resolution.w9_target_member_id;
  }
  if (w9Resolution.w9_target_player_id) {
    out.w9_target_player_id = w9Resolution.w9_target_player_id;
  }
  return out;
}

export default function usePromoW9TinGate() {
  const [challenge, setChallenge] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const close = () => {
    setChallenge(null);
    setError('');
    setBusy(false);
  };

  /**
   * Returns true (and opens `PromoW9TinModal`) when `json` is a `W9_TIN_REQUIRED_1099_MISC` stop.
   */
  const ask = (json, { detail = '', recipientName = '', retry } = {}) => {
    if (!isW9TinRequiredStop(json)) {
      if (isDualCustodyAnswer(json)) close();
      return false;
    }
    const errMsg = typeof json?.error === 'string'
      ? json.error
      : (json?.error?.message || 'Verified W-9 Taxpayer ID Required');
    setError(challenge ? errMsg : '');
    setBusy(false);
    setChallenge({
      detail,
      recipientName: recipientName || json?.recipient_name || '',
      summary: extractW9Summary(json),
      targetMemberId: json?.w9_target_member_id || null,
      targetPlayerId: json?.w9_target_player_id || null,
      retry,
    });
    return true;
  };

  const fail = (message) => {
    setBusy(false);
    setError(message || 'Could Not Verify W-9 Taxpayer ID');
  };

  const modal = challenge ? (
    <PromoW9TinModal
      open
      detail={challenge.detail}
      recipientName={challenge.recipientName}
      summary={challenge.summary}
      targetMemberId={challenge.targetMemberId}
      targetPlayerId={challenge.targetPlayerId}
      busy={busy}
      error={error}
      onCancel={close}
      onSubmit={async (resolution) => {
        setBusy(true);
        setError('');
        try {
          await challenge.retry?.(resolution);
        } finally {
          setBusy(false);
        }
      }}
    />
  ) : null;

  return { ask, fail, close, active: Boolean(challenge), modal };
}
