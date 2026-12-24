import { AlertTriangle, Layers, PackageCheck } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import styles from './CobaltCashier.module.css';

/**
 * Above-the-fold operational alert pills when More Cashier Tools is collapsed
 * and waiting chip pre-orders, active chip-runner fill tickets, or Title 31
 * compliance alerts need immediate cage attention.
 */
export default function CashierOperationalAlerts({
  visible,
  preorderCount = 0,
  runnerFillCount = 0,
  title31AlertCount = 0,
  onOpenPreorders,
  onOpenRunnerFills,
  onOpenTitle31,
}) {
  if (!visible || (preorderCount <= 0 && runnerFillCount <= 0 && title31AlertCount <= 0)) {
    return null;
  }
  return (
    <div
      className={styles.operationalAlerts}
      role="region"
      aria-label="Active Cage Alerts"
      data-testid="cashier-operational-alerts"
    >
      {preorderCount > 0 && (
        <SatinButton
          variant="primary"
          size="sm"
          className={styles.operationalAlertPill}
          onClick={onOpenPreorders}
        >
          <PackageCheck size={14} aria-hidden="true" />
          <span>{`${preorderCount} ${preorderCount === 1 ? 'Chip Pre-Order Waiting' : 'Chip Pre-Orders Waiting'}`}</span>
        </SatinButton>
      )}
      {runnerFillCount > 0 && (
        <SatinButton
          variant="secondary"
          size="sm"
          className={styles.operationalAlertPill}
          onClick={onOpenRunnerFills}
        >
          <Layers size={14} aria-hidden="true" />
          <span>{`${runnerFillCount} ${runnerFillCount === 1 ? 'Active Chip Fill' : 'Active Chip Fills'}`}</span>
        </SatinButton>
      )}
      {title31AlertCount > 0 && (
        <SatinButton
          variant="danger"
          size="sm"
          className={styles.operationalAlertPill}
          onClick={onOpenTitle31}
        >
          <AlertTriangle size={14} aria-hidden="true" />
          <span>{`${title31AlertCount} ${title31AlertCount === 1 ? 'Title 31 Alert' : 'Title 31 Alerts'}`}</span>
        </SatinButton>
      )}
    </div>
  );
}
