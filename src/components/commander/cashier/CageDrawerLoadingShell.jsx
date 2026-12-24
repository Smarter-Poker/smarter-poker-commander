import { ChevronDown } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import styles from './CobaltCashier.module.css';

const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';

export default function CageDrawerLoadingShell() {
  return (
    <SatinPanel as="section" className={styles.drawerPanel} aria-label="Daily Cage Drawer Reconciliation" data-cashier-part="drawer">
      <div className={styles.drawerHead}>
        <SatinButton type="button" variant="ghost" size="sm" disabled className={styles.drawerToggle}>
          <span>Daily Cage Drawer</span>
          <ChevronDown className={styles.drawerChevron} size={15} aria-hidden="true" />
        </SatinButton>
        <div className={styles.drawerActions}>
          <div className={styles.expectedCash}>
            <span>Expected Cash</span>
            <strong>$0</strong>
          </div>
        </div>
      </div>
      <div className={styles.drawerSummary}>
        <span className={styles.drawerArtWell} aria-hidden="true">
          <img
            className={styles.drawerIllustration}
            src={`${ASSET_PREFIX}/images/commander/cashier-station/daily-cage-drawer.webp`}
            srcSet={`${ASSET_PREFIX}/images/commander/cashier-station/daily-cage-drawer.webp 160w, ${ASSET_PREFIX}/images/commander/cashier-station/daily-cage-drawer-320.webp 320w`}
            sizes="108px"
            alt=""
            width="108"
            height="86"
            loading="eager"
            decoding="async"
          />
        </span>
        <dl className={styles.drawerMetrics}>
          {['Buy-Ins', 'Cash-Outs', 'Net Chip Drop', 'Voids'].map((label) => (
            <div className={styles.drawerMetric} key={label}>
              <dt>{label}</dt>
              <dd>{label === 'Voids' ? '0' : '$0'}</dd>
            </div>
          ))}
        </dl>
      </div>
    </SatinPanel>
  );
}
