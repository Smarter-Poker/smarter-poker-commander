/**
 * The Cashier page's side of the expired-ID stop (2026-12-22).
 *
 * When the server refuses Title 31 cash for a member whose ID has expired
 * (409 ID_EXPIRED_UPDATE_REQUIRED), the action that was refused is kept here
 * and the ID Expired dialog opens. Manager Override asks for a manager or
 * owner PIN through the page's own keypad (requestPinFor with an
 * `id_override` action, which the page's requiresManagerDualCustody treats as
 * manager-only) and then sends the refused action ONCE with that PIN session
 * and the reason. Capture Updated ID saves the ID and Try Again sends the
 * action again with no override. Nothing is kept for the next action.
 */
import { useState } from 'react';
import dynamic from 'next/dynamic';

const CashierIdExpiredStopDialog = dynamic(() => import('./CashierIdExpiredStopDialog'), { ssr: false });

export const ID_OVERRIDE_PIN_PROMPT = 'Manager Or Owner PIN Required To Override An Expired ID';

export default function useCashierIdExpiredStop({ requestPinFor, setPinError, setSelectedPlayer, pinStep }) {
  // { memberId, memberName, action (a cashier action to send again) | retry (the registration dialog's) }
  const [stop, setStop] = useState(null);

  /** Options for a cashier action: the one-send override, and where a refusal goes. */
  const opts = (action, idOverride = null) => ({
    idExpiredOverride: idOverride,
    onIdExpiredStop: (info) => setStop({ ...info, action, retry: null }),
  });

  /** Runs the refused action once with the manager's PIN session and the reason. */
  const runOverride = async (overrideAction, staff, executeAction) => {
    const refused = overrideAction?.stop;
    setStop(null);
    const override = { reason: overrideAction?.reason, staff };
    if (refused?.retry) await refused.retry(override);
    else if (refused?.action) await executeAction(refused.action, staff, override);
  };

  const seatProps = { onIdExpiredStop: (info) => setStop({ ...info, action: null }), suspended: Boolean(stop) };

  const dialog = stop ? (
    <CashierIdExpiredStopDialog
      stop={stop}
      hidden={pinStep}
      onClose={() => setStop(null)}
      onRequestManagerOverride={(reason) => {
        requestPinFor({ type: 'id_override', reason, stop });
        setPinError(ID_OVERRIDE_PIN_PROMPT);
      }}
      onTryAgain={() => {
        const refused = stop;
        setStop(null);
        if (refused.retry) refused.retry(null);
        else if (refused.action) requestPinFor(refused.action);
      }}
      onIdSaved={(memberId, patch) => setSelectedPlayer((prev) => (prev && String(prev.id) === String(memberId)
        ? {
          ...prev,
          ...(patch.id_expiry !== undefined ? { id_expiry: patch.id_expiry } : {}),
          id_expired: typeof patch.id_expired === 'boolean' ? patch.id_expired : undefined,
        }
        : prev))}
    />
  ) : null;

  return { idStop: stop, opts, runOverride, seatProps, dialog };
}
