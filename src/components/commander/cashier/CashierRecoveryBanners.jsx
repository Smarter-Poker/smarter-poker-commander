/** The offline, retry and unprinted-receipt notices. Loaded just after the page, never when they are first needed. */
import { Printer, RefreshCw, WifiOff, X } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import styles from './CobaltCashier.module.css';

export default function CashierRecoveryBanners({
  isOffline, failedPrintTx, reprintingLastReceipt, onReprintLastReceipt, onDismissFailedPrint,
  networkRetryAttempt, retryingNetworkAttempt, onRetryNetworkAttempt, onDismissNetworkRetry,
}) {
  return (
    <>
      {(isOffline || networkRetryAttempt) && (
        <SatinPanel
          depth="inset"
          role="alert"
          data-testid="cashier-network-recovery-banner"
          className={styles.recoveryBanner}
        >
          <div className={styles.recoveryCopy}>
            <WifiOff size={16} aria-hidden="true" />
            <div>
              <strong>
                {isOffline
                  ? 'Network Connection Offline'
                  : `Connection Restored · ${networkRetryAttempt?.label || 'Pending Cage Attempt'}`}
              </strong>
              <span>
                {isOffline
                  ? 'Active Idempotency Keys Are Preserved. Wait For Connectivity Before Submitting Cage Writes.'
                  : 'Replay Safely With The Original Idempotency Key So The Patron Is Never Charged Twice.'}
              </span>
            </div>
          </div>
          {networkRetryAttempt && !isOffline && onRetryNetworkAttempt && (
            <div className={styles.recoveryActions}>
              <SatinButton
                variant="primary"
                size="sm"
                className="px-3 py-1.5"
                disabled={retryingNetworkAttempt}
                onClick={onRetryNetworkAttempt}
                data-testid="cashier-retry-same-attempt-btn"
              >
                <RefreshCw size={14} className={retryingNetworkAttempt ? 'animate-spin' : ''} aria-hidden="true" />
                {retryingNetworkAttempt ? 'Retrying...' : 'Retry Same Attempt'}
              </SatinButton>
              {onDismissNetworkRetry && (
                <SatinButton
                  variant="ghost"
                  size="sm"
                  className="px-2.5 py-1.5"
                  onClick={onDismissNetworkRetry}
                  aria-label="Dismiss Network Retry Banner"
                >
                  <X size={15} aria-hidden="true" />
                </SatinButton>
              )}
            </div>
          )}
        </SatinPanel>
      )}
      {failedPrintTx && onReprintLastReceipt && (
        <SatinPanel
          depth="inset"
          role="status"
          data-testid="cashier-reprint-recovery-banner"
          className={styles.recoveryBanner}
        >
          <div className={styles.recoveryCopy}>
            <Printer size={16} aria-hidden="true" />
            <div>
              <strong>Thermal Receipt Did Not Auto-Print</strong>
              <span>
                {`${failedPrintTx.player_name || 'Patron'} Receipt Is Recorded On The Ledger And Ready To Reprint.`}
              </span>
            </div>
          </div>
          <div className={styles.recoveryActions}>
            <SatinButton
              variant="primary"
              size="sm"
              className="px-3 py-1.5"
              disabled={reprintingLastReceipt}
              onClick={onReprintLastReceipt}
              data-testid="cashier-reprint-last-btn"
            >
              <Printer size={14} aria-hidden="true" />
              {reprintingLastReceipt ? 'Reprinting...' : 'Reprint Last Receipt'}
            </SatinButton>
            {onDismissFailedPrint && (
              <SatinButton
                variant="ghost"
                size="sm"
                className="px-2.5 py-1.5"
                onClick={onDismissFailedPrint}
                aria-label="Dismiss Reprint Notice"
              >
                <X size={15} aria-hidden="true" />
              </SatinButton>
            )}
          </div>
        </SatinPanel>
      )}
    </>
  );
}
