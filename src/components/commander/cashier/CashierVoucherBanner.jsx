/** A scanned satellite voucher: whose it is, what it is worth, and Redeem. */
import { X, Loader2, Ticket } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { SatinSelect } from '../shared/SatinForms';
import dlg from './CashierDialogs.module.css';

export default function CashierVoucherBanner({
  voucherInfo, setVoucherInfo, setVoucherToken, onClearVoucher, voucherLoading, voucherTargetId, setVoucherTargetId, tournaments, submitting, handleRedeemSatelliteVoucher,
}) {
  return (
    <div
      data-testid="cashier-satellite-voucher-banner"
      className={`${dlg.notice} ${dlg.noticeColumn} ${dlg.tVoucher}`}
    >
      {voucherLoading ? (
        <div className={dlg.noticeRow}>
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Verifying Satellite Seat Voucher...</span>
        </div>
      ) : (
        <>
          <div className={`${dlg.noticeRow} ${dlg.noticeBetween}`}>
            <div>
              <p className={`${dlg.noticeTitle} ${dlg.noticeRow}`}>
                <Ticket className="w-4 h-4 shrink-0" />
                <span>{voucherInfo.ticket.voucher_code}</span>
                {voucherInfo.signatureVerified && (
                  <span className={`${dlg.badge} ${dlg.badgeSolid}`}>
                    Signed QR
                  </span>
                )}
              </p>
              <p className={dlg.noticeCopy}>
                Holder: <strong className={dlg.strong}>{voucherInfo.ticket.player_name || 'Unassigned'}</strong>
                {' · '}Seat Value: <strong className={dlg.strong}>${Number(voucherInfo.ticket.buyin_value || 0).toLocaleString()}</strong>
                {' · '}Status: <strong className={`${dlg.strong} uppercase`}>{voucherInfo.ticket.status || 'issued'}</strong>
              </p>
            </div>
            <SatinButton
              variant="ghost"
              size="lg"
              onClick={() => {
                setVoucherInfo(null);
                setVoucherToken('');
                onClearVoucher?.();
              }}
              aria-label="Clear Satellite Voucher"
              className={dlg.iconKey}
            >
              <X className="w-4 h-4" />
            </SatinButton>
          </div>
          {String(voucherInfo.ticket.status || '').toLowerCase() !== 'redeemed' && (
            <div className={dlg.group}>
              {((voucherInfo.eligibleTournaments?.length > 0 ? voucherInfo.eligibleTournaments : tournaments).length > 1) && !voucherInfo.ticket.target_tournament_id && (
                <SatinSelect
                  aria-label="Target Tournament For Satellite Voucher"
                  value={voucherTargetId}
                  onChange={(e) => setVoucherTargetId(e.target.value)}
                  className={dlg.field}
                >
                  <option value="">Select Target Tournament...</option>
                  {(voucherInfo.eligibleTournaments?.length > 0 ? voucherInfo.eligibleTournaments : tournaments).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} (${Number(t.buyin_amount || 0).toLocaleString()})
                    </option>
                  ))}
                </SatinSelect>
              )}
              <SatinButton
                type="button"
                variant="primary"
                size="lg"
                disabled={submitting}
                onClick={handleRedeemSatelliteVoucher}
                data-testid="cashier-redeem-satellite-voucher-btn"
                className={dlg.block}
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Redeem Satellite Voucher & Register'}
              </SatinButton>
            </div>
          )}
        </>
      )}
    </div>
  );
}
