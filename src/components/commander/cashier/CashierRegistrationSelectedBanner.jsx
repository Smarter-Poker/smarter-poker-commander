import { QrCode, Loader2, CheckCircle2, AlertTriangle, Printer } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import CashierTitle31Notices from './CashierTitle31Notices';
import CashierWalkUpFields from './CashierWalkUpFields';
import CashierVoucherBanner from './CashierVoucherBanner';
import { initialsFor } from './cashierRegistrationRules';
import { REBUY_PRINT_TEXT } from '../../../lib/commander/rebuyReceipt';
import dlg from './CashierDialogs.module.css';

export default function CashierRegistrationSelectedBanner({
  selectedPlayer,
  playerDisplayName,
  qrPayload,
  photoUrl,
  changingPlayer,
  onToggleChangePlayer,
  memberAlerts,
  title31Row,
  title31Unconfirmed,
  title31UnlinkedTotal,
  scanPanel,
  showWalkUp = true,
  walkUpName,
  setWalkUpName,
  walkUpPhone,
  setWalkUpPhone,
  errorMsg,
  voucherLoading,
  voucherInfo,
  setVoucherInfo,
  setVoucherToken,
  onClearVoucher,
  voucherTargetId,
  setVoucherTargetId,
  tournaments,
  submitting,
  handleRedeemSatelliteVoucher,
  successMsg,
  lastSeatTicket,
  printingSeatTicket,
  handlePrintSeatTicket,
  rebuyReceipt = null,
  onReprintRebuy,
  onNextPlayer,
  onClose,
}) {
  return (
    <>
      <SatinPanel depth="inset" className={`${dlg.panel} ${dlg.panelStack} ${dlg.tLead}`}>
        {selectedPlayer ? (
          <>
            <div className={`${dlg.noticeRow} ${dlg.noticeBetween}`}>
              <div className={dlg.noticeRow}>
                <div className={dlg.avatar}>
                  {photoUrl ? (
                    <img src={photoUrl} alt={playerDisplayName} />
                  ) : (
                    <span>{initialsFor(playerDisplayName)}</span>
                  )}
                </div>
                <div className={dlg.playerCopy}>
                  <p className={dlg.playerName}>{playerDisplayName}</p>
                  <p className={`${dlg.playerMeta} ${dlg.mono}`}>
                    {selectedPlayer.member_number || qrPayload || 'No Member Card'}
                  </p>
                </div>
              </div>
              <SatinButton
                variant="secondary"
                onClick={onToggleChangePlayer}
                data-testid="cashier-seat-tourn-change-player"
                className={dlg.touch}
              >
                <QrCode className="w-4 h-4" aria-hidden="true" /> {changingPlayer ? 'Keep Player' : 'Change Player'}
              </SatinButton>
            </div>

            {memberAlerts.length > 0 && (
              <div className={dlg.badges}>
                {memberAlerts.map((al) => (
                  <span
                    key={al.code}
                    className={`${dlg.badge} ${al.severity === 'danger' ? dlg.badgeDanger : ''}`}
                  >
                    {al.label}
                  </span>
                ))}
              </div>
            )}

            <CashierTitle31Notices
              title31Row={title31Row}
              title31Unconfirmed={title31Unconfirmed}
              title31UnlinkedTotal={title31UnlinkedTotal}
            />
            {changingPlayer && scanPanel}
          </>
        ) : (
          <>
            {scanPanel}
            {showWalkUp && (
              <CashierWalkUpFields
                walkUpName={walkUpName}
                setWalkUpName={setWalkUpName}
                walkUpPhone={walkUpPhone}
                setWalkUpPhone={setWalkUpPhone}
              />
            )}
          </>
        )}
      </SatinPanel>

      {errorMsg && (
        <div role="alert" className={`${dlg.notice} ${dlg.noticeDanger} ${dlg.tErr}`}>
          <AlertTriangle className="w-4 h-4" />
          <span className={dlg.noticeDangerText}>{errorMsg}</span>
        </div>
      )}

      {(voucherLoading || voucherInfo?.ticket) && (
        <CashierVoucherBanner
          voucherInfo={voucherInfo}
          setVoucherInfo={setVoucherInfo}
          setVoucherToken={setVoucherToken}
          onClearVoucher={onClearVoucher}
          voucherLoading={voucherLoading}
          voucherTargetId={voucherTargetId}
          setVoucherTargetId={setVoucherTargetId}
          tournaments={tournaments}
          submitting={submitting}
          handleRedeemSatelliteVoucher={handleRedeemSatelliteVoucher}
        />
      )}

      {successMsg && (
        <div role="status" className={`${dlg.notice} ${dlg.noticeColumn} ${dlg.tOk}`}>
          <div className={dlg.noticeRow}>
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span className={dlg.strong}>{successMsg}</span>
          </div>
          {rebuyReceipt && <p role={rebuyReceipt.where === 'none' ? 'alert' : undefined} data-testid="cashier-rebuy-print-state">{REBUY_PRINT_TEXT[rebuyReceipt.where]}</p>}
          <div className={dlg.noticeActions}>
            <SatinButton variant="primary" onClick={onNextPlayer} data-testid="cashier-next-player" className={dlg.touch}>Next Player</SatinButton>
            {rebuyReceipt && (
              <SatinButton variant={rebuyReceipt.where === 'none' ? 'primary' : 'secondary'} onClick={onReprintRebuy} data-testid="cashier-print-rebuy-btn" className={dlg.touch}>
                <Printer className="w-3.5 h-3.5" aria-hidden="true" /> Print Rebuy Receipt
              </SatinButton>
            )}
            {lastSeatTicket && (
              <SatinButton
                variant="secondary"
                disabled={printingSeatTicket}
                onClick={() => handlePrintSeatTicket(lastSeatTicket)}
                data-testid="cashier-print-seat-ticket-btn"
                className={dlg.touch}
              >
                {printingSeatTicket
                  ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  : <Printer className="w-3.5 h-3.5" aria-hidden="true" />}
                {printingSeatTicket ? 'Printing Ticket...' : 'Print Seat Ticket'}
              </SatinButton>
            )}
            <SatinButton variant="ghost" onClick={() => onClose?.()} className={dlg.touch}>Done</SatinButton>
          </div>
        </div>
      )}
    </>
  );
}
