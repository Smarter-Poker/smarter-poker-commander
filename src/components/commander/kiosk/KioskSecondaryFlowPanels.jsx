/**
 * KioskSecondaryFlowPanels - Lazy-loaded secondary non-frame-0 kiosk steps
 * (`checkin_phone` keypad lookup and `waitlist_ticket` confirmation view)
 * extracted from `pages/commander/kiosk.js` (P4-08).
 */
import { Loader2, Phone } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { KioskIcon } from './KioskChrome';
import { KioskNumericKeypad } from './KioskSecondaryOverlays';
import { t } from '../../../lib/commander/i18n';

export default function KioskSecondaryFlowPanels({
  panel,
  checkinPhone = '',
  setCheckinPhone,
  liveFormatPhone,
  handlePhoneCheckIn,
  submitting = false,
  scanError = '',
  noMatchPrompt = null,
  onJoinWaitlistFromPhoneMiss,
  lang = 'en',
  successMeta = null,
  statusQrImg = '',
  successMsg = '',
  checkinIsWaitlisted = false,
  printingReceipt = false,
  printStatus = '',
  onDone,
}) {
  if (panel === 'checkin_phone') {
    return (
      <div className="w-full max-w-md space-y-3">
        <div className="text-center mb-1">
          <div className="w-16 h-16 rounded-full bg-[#0C55C0]/20 flex items-center justify-center mx-auto mb-2">
            <Phone className="w-8 h-8 text-[#F2F7FF]" />
          </div>
          <h2 className="reference-title phone-companion">Search By Phone</h2>
          <label htmlFor="kiosk-search-phone">Telephone Number</label>
        </div>

        <input
          type="tel"
          inputMode="numeric"
          id="kiosk-search-phone"
          value={checkinPhone}
          onChange={(e) => setCheckinPhone(liveFormatPhone(e.target.value))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handlePhoneCheckIn();
          }}
          placeholder="555-123-4567"
          className="w-full bg-[#132A42] border-2 border-[#1054AE]/50 rounded-xl px-5 py-4 text-white text-2xl font-mono text-center placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1054AE]"
        />

        <KioskNumericKeypad value={checkinPhone} onChange={setCheckinPhone} />

        <SatinButton
          variant="primary"
          type="button"
          onClick={handlePhoneCheckIn}
          disabled={checkinPhone.replace(/\D/g, '').length < 7 || submitting}
          className="companion-face face-check-phone w-full py-4 rounded-2xl text-white text-xl font-semibold active:bg-[#0A4AA8] disabled:opacity-50 flex items-center justify-center gap-2"
        >
          {submitting ? <Loader2 className="w-5 h-5 animate-spin" /> : <KioskIcon name="checkin" className="w-6 h-6" />}
          Check In
        </SatinButton>

        {scanError && (
          <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-xl p-4 text-center space-y-3">
            <p className="text-[#EF4444] text-sm font-semibold">{scanError}</p>
            {noMatchPrompt && (
              <SatinButton
                variant="primary"
                type="button"
                onClick={onJoinWaitlistFromPhoneMiss}
                className="w-full py-2.5 rounded-lg text-white text-sm font-semibold"
              >
                Join Waitlist Instead
              </SatinButton>
            )}
          </div>
        )}
      </div>
    );
  }

  if (panel === 'waitlist_ticket') {
    return (
      <section className="kiosk-outcome kiosk-waitlist-outcome">
        <h2 className="reference-title queued-companion">Waiting List Confirmation</h2>
        <div className="kiosk-outcome-strip kiosk-queue-strip">
          {successMeta?.position != null && (
            <div className="kiosk-outcome-item kiosk-position-state">
              <span aria-hidden="true" className="kiosk-outcome-icon kiosk-position-icon" />
              <div>
                <span>{t(lang, 'yourPosition', 'Your Position')}</span>
                <strong>#{successMeta.position}</strong>
              </div>
            </div>
          )}
          {statusQrImg && (
            <div className="kiosk-outcome-item kiosk-ticket-code">
              <img src={statusQrImg} alt="Track Live Waitlist Position QR Code" />
            </div>
          )}
          {successMeta?.estimatedWait != null && (
            <div className="kiosk-outcome-item kiosk-estimate-state">
              <span>{t(lang, 'estimatedWait', 'Estimated Wait')}</span>
              <strong>
                <span aria-hidden="true" className="kiosk-outcome-icon kiosk-hourglass-icon" />
                {successMeta.estimatedWait} Min
              </strong>
            </div>
          )}
        </div>
        <p className="kiosk-outcome-caption">
          {String(successMsg || '').replace(/\s*\n\s*/g, ' · ')}
          {successMeta?.unconfirmed?.length > 0 && (
            <small role="alert">
              Please Check With The Desk. Unconfirmed Games: {successMeta.unconfirmed.join(', ')}
            </small>
          )}
          {successMeta?.smsSent && <small>SMS Seat Alerts Enabled</small>}
          {!checkinIsWaitlisted && <small>Tap New Member On The Home Screen To Register, Or See The Desk.</small>}
          <small role="status" aria-live="polite">
            {printingReceipt ? 'Sending Your Receipt To The Printer...' : printStatus}
          </small>
        </p>
        <SatinButton
          variant="primary"
          type="button"
          style={{ minHeight: 48 }}
          onClick={onDone}
          className="kiosk-outcome-done companion-face face-done"
        >
          {t(lang, 'done', 'Done')}
        </SatinButton>
      </section>
    );
  }

  return null;
}
