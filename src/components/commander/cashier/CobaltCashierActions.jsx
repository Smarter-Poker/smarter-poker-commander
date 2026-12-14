import {
  QrCode, Clock, Crown, Trophy, Receipt, ArrowUpRight, Banknote,
  ChevronRight, ChevronDown, SlidersHorizontal,
} from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import styles from './CobaltCashier.module.css';

const ACTIONS = [
  { id: 'addtime', label: 'Add Time', detail: "Add To A Player's Seat Time Balance", Icon: Clock, clubOnly: true },
  { id: 'register_tournament', label: 'Tournament Registration', detail: 'Enter, Re-Enter, Rebuy Or Add On', Icon: Trophy },
  { id: 'membership', label: 'Update Membership', detail: 'Renew Or Change A Membership Plan', Icon: Crown, clubOnly: true },
  { id: 'buyin', label: 'Cash Game Buy In', detail: 'Issue Chips And Print A Receipt', Icon: Receipt },
  { id: 'cash_out', label: 'Cash Out Chips', detail: 'Redeem Cash Game Chips', Icon: ArrowUpRight },
  { id: 'tournament_cash_out', label: 'Tournament Cash Out', detail: 'Review And Pay Recorded Tournament Winnings', Icon: Banknote },
];

export default function CobaltCashierActions({ showClubFeatures, scanning, onScan, onAction, children }) {
  const actions = ACTIONS.filter(action => !action.clubOnly || showClubFeatures);
  return (
    <section className={styles.actions} aria-label="Cashier Actions" data-cashier-mode={showClubFeatures ? 'club' : 'standard'}>
      <SatinButton
        variant={scanning ? 'danger' : 'primary'}
        size="lg"
        className={styles.scanHero}
        onClick={onScan}
        aria-label={scanning ? 'Stop Scanning' : 'Scan Player Card'}
        data-cashier-action="scan"
        data-priority="1"
      >
        <span className={styles.scanNumber} aria-hidden="true">01</span>
        <QrCode className={styles.scanIcon} aria-hidden="true" />
        <span className={styles.scanText}>
          <strong>{scanning ? 'Stop Scanning' : 'Scan Player Card'}</strong>
          <span>Scan A Card Or Find A Player To Get Started</span>
        </span>
        <ChevronRight className={styles.scanArrow} aria-hidden="true" />
      </SatinButton>
      {children}
      <div className={styles.priorityGrid}>
        {actions.map(({ id, label, detail, Icon }, index) => (
          <SatinButton
            key={id}
            variant="card"
            size="lg"
            className={styles.priorityTile}
            aria-label={label}
            onClick={() => onAction(id)}
            data-cashier-action={id}
            data-priority={index + 2}
          >
            <span className={styles.actionIcon} aria-hidden="true"><Icon size={27} /></span>
            <span className={styles.actionCopy}><strong>{label}</strong><span>{detail}</span></span>
            <span className={styles.priorityNumber} aria-hidden="true">{String(index + 2).padStart(2, '0')}</span>
            <ChevronRight className={styles.actionArrow} size={18} aria-hidden="true" />
          </SatinButton>
        ))}
      </div>
    </section>
  );
}

/** Keep tools mounted while folded so an in-progress drawer/queue draft is retained. */
export function CashierMoreTools({ expanded, onToggle, children, alertCount = 0 }) {
  return (
    <SatinPanel as="section" className={styles.moreTools} aria-label="Additional Cashier Tools">
      <SatinButton
        variant="secondary"
        size="lg"
        onClick={onToggle}
        aria-expanded={expanded}
        aria-controls="cashier-more-tools"
        className={styles.moreToggle}
      >
        <SlidersHorizontal size={21} aria-hidden="true" />
        <span>More Cashier Tools</span>
        {alertCount > 0 && <span className={styles.alertCount}>{alertCount} Alerts</span>}
        <ChevronDown className={expanded ? styles.expandedChevron : ''} size={20} aria-hidden="true" />
      </SatinButton>
      <div id="cashier-more-tools" className={styles.moreBody} hidden={!expanded}>
        {children}
      </div>
    </SatinPanel>
  );
}
