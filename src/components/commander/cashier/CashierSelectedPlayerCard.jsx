/**
 * Persistent Selected Player & Walk-Up Status Strip inside 01 Scan Player Card.
 * Surfaces active member balances, ID expiry notice, live tournament entries,
 * and immediate USB/HID scanner feedback without shifting the station grid.
 */
import { History, Printer, X } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { isMemberIdExpired } from '../../../lib/commander/memberIdExpired';
import { formatCurrency } from './cashierPageBasics';
import styles from './CobaltCashier.module.css';

export default function CashierSelectedPlayerCard({
  selectedPlayer,
  activeSession = null,
  showClubFeatures,
  scanFeedback = null,
  onLoadHistory,
  onPrintCard,
  onSwitchPlayer,
  onClearPlayer,
  entriesSlot = null,
}) {
  const selectedMembershipInfo = (() => {
    if (!selectedPlayer || !showClubFeatures) return null;
    const tier = selectedPlayer.membership_tier
      ? selectedPlayer.membership_tier.charAt(0).toUpperCase() + selectedPlayer.membership_tier.slice(1)
      : 'None';
    const expDate = selectedPlayer.membership_expires ? new Date(selectedPlayer.membership_expires) : null;
    const isExpired = selectedPlayer.membership_status === 'expired' || (expDate && expDate.getTime() < Date.now());
    const isSuspended = selectedPlayer.membership_status === 'suspended' || selectedPlayer.membership_status === 'banned';
    return { tier, expDate, isExpired, isSuspended };
  })();

  return (
    <SatinPanel as="section" depth="inset" className={styles.player} aria-label="Selected Player Status">
      {selectedPlayer ? (
        <div className={styles.playerRow}>
          <div className={styles.playerIdentity}>
            <span className={styles.playerAvatar} aria-hidden="true">{(selectedPlayer.player_name?.[0] || '?').toUpperCase()}</span>
            <div>
              <p className={styles.playerName}>{selectedPlayer.player_name}</p>
              <div className={styles.playerDetails}>
                {selectedPlayer.member_number && <span>Card #{selectedPlayer.member_number}</span>}
                {isMemberIdExpired(selectedPlayer) && <span className={styles.idExpired} data-testid="cashier-id-expired" role="status">ID Expired · Capture An Updated ID</span>}
                {selectedMembershipInfo && (
                  <span>
                    {selectedMembershipInfo.isSuspended
                      ? 'Restricted'
                      : selectedMembershipInfo.isExpired
                        ? `${selectedMembershipInfo.tier} Expired`
                        : selectedMembershipInfo.tier}
                  </span>
                )}
                {showClubFeatures && (
                  <span>
                    Time: <strong>{Math.floor((selectedPlayer.time_balance_minutes || 0) / 60)}h {(selectedPlayer.time_balance_minutes || 0) % 60}m</strong>
                  </span>
                )}
                <span>Comps: <strong>{formatCurrency(selectedPlayer.comp_balance || 0)}</strong></span>
                {activeSession && (activeSession.table_number || activeSession.total_bought_in > 0 || activeSession.total_cashed_out > 0) && (
                  <span data-testid="cashier-player-active-session">
                    {activeSession.table_number
                      ? `Table #${activeSession.table_number}${activeSession.seat_number ? ` · Seat #${activeSession.seat_number}` : ''}`
                      : 'Session'}
                    {(activeSession.total_bought_in > 0 || activeSession.total_cashed_out > 0) && (
                      <>
                        {' · In '}
                        <strong>{formatCurrency(activeSession.total_bought_in || 0)}</strong>
                        {activeSession.total_cashed_out > 0 && (
                          <>
                            {' / Out '}
                            <strong>{formatCurrency(activeSession.total_cashed_out)}</strong>
                          </>
                        )}
                      </>
                    )}
                  </span>
                )}
                {scanFeedback?.text && (
                  <span className={styles.scanFeedbackInline} data-scan-tone={scanFeedback.tone || 'info'} data-testid="cashier-scan-feedback">
                    {scanFeedback.text}
                  </span>
                )}
              </div>
            </div>
          </div>
          <div className={styles.playerActions}>
            <SatinButton className="px-3 py-1.5" size="sm" onClick={onLoadHistory}><History size={15} /> History</SatinButton>
            <SatinButton className="px-3 py-1.5" size="sm" onClick={onPrintCard}><Printer size={15} /> Print Card</SatinButton>
            <SatinButton className="px-3 py-1.5" size="sm" onClick={onSwitchPlayer}>Switch Player</SatinButton>
            <SatinButton className="px-2.5 py-1.5" variant="ghost" size="sm" aria-label="Clear Selected Player" onClick={onClearPlayer}>
              <X size={17} />
            </SatinButton>
          </div>
          {entriesSlot}
        </div>
      ) : (
        <div className={styles.playerEmpty}>
          <span
            className={styles.walkupDot}
            data-scan-tone={scanFeedback?.tone || undefined}
            aria-hidden="true"
          />
          <span>
            <strong className={styles.walkupMode}>Walk-Up Mode</strong>
            {' · '}
            {scanFeedback?.text ? (
              <span data-testid="cashier-scan-feedback">{scanFeedback.text}</span>
            ) : (
              'No Player Selected'
            )}
          </span>
        </div>
      )}
    </SatinPanel>
  );
}
