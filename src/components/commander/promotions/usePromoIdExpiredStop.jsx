/**
 * The payout screens' side of the expired-ID stop on prize payouts
 * (2026-12-23, src/lib/commander/promoPayoutIdStop.js). One hook for every
 * screen that pays a high hand, a promotion award or a bad beat jackpot:
 *
 *   const idStop = usePromoIdExpiredStop();
 *   payload = { ...payload, ...idOverridePayload(idOverride) };
 *   if (idStop.ask(json, { detail, retry: (ov) => send({ ..., idOverride: ov }) })) return;
 *     (ask also closes the dialog when the answer asks for dual custody)
 *   if (!res.ok && idOverride) { idStop.fail(msg); return; }
 *   on success: idStop.close();     render: {idStop.modal}
 *
 * The refusal paid nothing, so the retry is the same payout sent once more
 * with the reason and the manager PIN. Nothing is kept for the next payout.
 */
import { useState } from 'react';
import dynamic from 'next/dynamic';
import { isIdExpiredStop, ID_EXPIRED_OVERRIDE_REASON_FIELD } from '../cashier/expiredIdStopClient';

const isDualCustodyAnswer = (json) => (json?.code || json?.error?.code) === 'DUAL_CUSTODY_REQUIRED';

const PromoIdExpiredModal = dynamic(() => import('./PromoIdExpiredModal'), { ssr: false });

/** The request fields an override adds; none without one. */
export function idOverridePayload(idOverride) {
  if (!idOverride?.reason || !idOverride?.pin) return {};
  return { [ID_EXPIRED_OVERRIDE_REASON_FIELD]: idOverride.reason, id_override_pin: idOverride.pin };
}

export default function usePromoIdExpiredStop() {
  const [challenge, setChallenge] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const close = () => { setChallenge(null); setError(''); setBusy(false); };

  /** True (and the dialog opens) when this answer is the expired-ID stop. */
  const ask = (json, { detail = '', retry } = {}) => {
    if (!isIdExpiredStop(json)) {
      // The override passed and the payout now asks for its second staff:
      // that dialog takes over, carrying the override with it.
      if (isDualCustodyAnswer(json)) close();
      return false;
    }
    setError(challenge ? (json?.error?.message || json?.error || 'The ID Is Still Expired') : '');
    setBusy(false);
    setChallenge({ detail, retry });
    return true;
  };

  const fail = (message) => { setBusy(false); setError(message || 'Override Failed'); };

  const modal = challenge ? (
    <PromoIdExpiredModal
      open
      detail={challenge.detail}
      busy={busy}
      error={error}
      onCancel={close}
      onSubmit={async (override) => {
        setBusy(true);
        setError('');
        try {
          await challenge.retry?.(override);
        } finally {
          setBusy(false);
        }
      }}
    />
  ) : null;

  return { ask, fail, close, active: Boolean(challenge), modal };
}
