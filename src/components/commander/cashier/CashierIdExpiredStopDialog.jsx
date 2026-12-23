/**
 * ID EXPIRED - TITLE 31 CASH STOP (2026-12-22)
 *
 * Opens when the server refuses Title 31 cash for a member whose ID has
 * expired (409 ID_EXPIRED_UPDATE_REQUIRED, src/lib/commander/expiredIdStop.js).
 * Nothing was recorded. Two ways on:
 *  - Capture Updated ID: the Scan Or Enter ID window the member page and the
 *    Members desk use (MemberIdScannerModal, saved by memberIdSave.js). Once
 *    it is saved, Try Again sends the same transaction with no override.
 *  - Manager Override: a reason (3 characters or more), then the cashier's
 *    own PIN keypad asks for a manager or owner PIN. The transaction is sent
 *    once with that PIN session and the reason; the server records the
 *    override in the audit log. Nothing is remembered for the next one.
 * NO EMOJIS - Lucide icons only.
 */
import { useState } from 'react';
import dynamic from 'next/dynamic';
import { IdCard, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { SatinTextarea } from '../shared/SatinForms';
import { saveMemberIdEntry } from '../../../lib/commander/memberIdSave';
import { isUsableOverrideReason, ID_EXPIRED_OVERRIDE_REASON_MIN } from './expiredIdStopClient';
import dlg from './CashierDialogs.module.css';

const MemberIdScannerModal = dynamic(() => import('../members/MemberIdScannerModal'), { ssr: false });

export default function CashierIdExpiredStopDialog({
  stop,
  hidden = false,
  onClose,
  onRequestManagerOverride,
  onTryAgain,
  onIdSaved,
}) {
  const [step, setStep] = useState('choose'); // choose | reason | capture | saved
  const [reason, setReason] = useState('');
  if (!stop) return null;
  const memberName = stop.memberName || 'This Member';
  const canCapture = Boolean(stop.memberId);

  const handleSaveId = async (patch, { idImages } = {}) => {
    const outcome = await saveMemberIdEntry(stop.memberId, patch, { idImages });
    if (outcome.ok) {
      onIdSaved?.(stop.memberId, outcome.memberPatch || {});
      setStep('saved');
    }
    return outcome;
  };

  if (step === 'capture') {
    return (
      <MemberIdScannerModal
        isOpen={!hidden}
        onClose={() => setStep('choose')}
        onSave={handleSaveId}
        cameraAvailable={false}
        memberName={memberName}
      />
    );
  }

  return (
    <SatinDialog
      id="cashier-id-expired-stop"
      open={!hidden}
      onDismiss={onClose}
      tone="danger"
      labelledBy="cashier-id-expired-stop-title"
      className={`fixed inset-0 ${dlg.scrim}`}
      sheetClassName={`${dlg.sheet} ${dlg.sheetNarrow}`}
    >
      <div className={dlg.head}>
        <h3 id="cashier-id-expired-stop-title" className={dlg.title}>
          <span className={dlg.headIcon}><ShieldAlert className="w-5 h-5" aria-hidden="true" /></span>
          ID Expired
        </h3>
        <SatinButton variant="secondary" className={dlg.close} onClick={onClose} aria-label="Close">
          <X className="w-4 h-4" aria-hidden="true" />
        </SatinButton>
      </div>
      <div className={dlg.body} data-testid="cashier-id-expired-stop">
        {step === 'saved' ? (
          <>
            <p className={dlg.hint}>Updated ID Saved. Nothing Was Recorded Yet: Press Try Again To Finish The Transaction.</p>
            <div className={dlg.footRow}>
              <SatinButton className="px-4 py-2" variant="secondary" onClick={onClose}>Cancel</SatinButton>
              <SatinButton className="px-4 py-2" variant="primary" data-testid="cashier-id-expired-try-again" onClick={() => onTryAgain?.()}>
                Try Again
              </SatinButton>
            </div>
          </>
        ) : step === 'reason' ? (
          <form
            className={dlg.stack}
            onSubmit={(event) => {
              event.preventDefault();
              if (isUsableOverrideReason(reason)) onRequestManagerOverride?.(reason.trim());
            }}
          >
            <label className={dlg.fieldLabel} htmlFor="cashier-id-expired-reason">Reason For The Override</label>
            <SatinTextarea
              id="cashier-id-expired-reason"
              data-testid="cashier-id-expired-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={200}
              rows={3}
              autoFocus
              className="w-full px-3 py-2.5 text-sm resize-y"
            />
            <p className={dlg.hint}>{`At Least ${ID_EXPIRED_OVERRIDE_REASON_MIN} Characters. A Manager Or Owner PIN Is Asked Next, And The Override Is Recorded For This Transaction Only.`}</p>
            <div className={dlg.footRow}>
              <SatinButton className="px-4 py-2" type="button" variant="secondary" onClick={() => setStep('choose')}>Back</SatinButton>
              <SatinButton className="px-4 py-2"
                type="submit"
                variant="danger"
                data-testid="cashier-id-expired-continue-pin"
                disabled={!isUsableOverrideReason(reason)}
              >
                Continue To Manager PIN
              </SatinButton>
            </div>
          </form>
        ) : (
          <>
            <p className={dlg.hint}>
              {`The ID On File For ${memberName} Has Expired. Cash That Counts Toward Title 31 Cannot Be Taken Or Paid Until An Updated ID Is Captured. Nothing Was Recorded.`}
            </p>
            <div className={`${dlg.footRow} ${dlg.footChoices}`}>
              {canCapture && (
                <SatinButton className="px-4 py-2" variant="primary" data-testid="cashier-id-expired-capture" onClick={() => setStep('capture')}>
                  <IdCard className="w-4 h-4" aria-hidden="true" /> Capture Updated ID
                </SatinButton>
              )}
              <SatinButton className="px-4 py-2" variant="secondary" data-testid="cashier-id-expired-override" onClick={() => setStep('reason')}>
                <ShieldCheck className="w-4 h-4" aria-hidden="true" /> Manager Override
              </SatinButton>
            </div>
          </>
        )}
      </div>
    </SatinDialog>
  );
}
