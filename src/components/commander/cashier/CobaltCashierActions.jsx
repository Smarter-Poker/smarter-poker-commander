import {
  ArrowRight, ChevronDown, SlidersHorizontal,
} from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import styles from './CobaltCashier.module.css';

const ACTIONS = [
  { id: 'addtime', label: 'Add Time', detail: "Add To Player's Seat Time Balance.", image: 'tool-add-time.webp', image2x: 'tool-add-time-256.webp', hotkey: 'T', clubOnly: true },
  { id: 'register_tournament', label: 'Tournament Registration', detail: 'Enter, Re-Enter, Rebuy Or Add On.', image: 'tool-tournament-registration.webp', image2x: 'tool-tournament-registration-256.webp', hotkey: 'R' },
  { id: 'membership', label: 'Update Membership', detail: 'Renew Or Change Membership Plan.', image: 'tool-update-membership.webp', image2x: 'tool-update-membership-256.webp', hotkey: 'M', clubOnly: true },
  { id: 'buyin', label: 'Cash Game Buy In', detail: 'Issue Chips And Print A Receipt.', image: 'tool-cash-buyin.webp', image2x: 'tool-cash-buyin-256.webp', hotkey: 'B' },
  { id: 'cash_out', label: 'Cash Out Chips', detail: 'Redeem Cash Game Chips.', image: 'tool-cash-out-chips.webp', image2x: 'tool-cash-out-chips-256.webp', hotkey: 'O' },
  { id: 'tournament_cash_out', label: 'Tournament Cash Out', detail: 'Review & Pay Tournament Winnings.', image: 'tool-tournament-cash-out.webp', image2x: 'tool-tournament-cash-out-256.webp', hotkey: 'P' },
];

const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';
const STATION_ART_ROOT = `${ASSET_PREFIX}/images/commander/cashier-station`;

export default function CobaltCashierActions({
  showClubFeatures,
  scanning,
  hasPlayer = false,
  onScan,
  onAction,
  children,
  preorderBanner,
  scanCamera,
}) {
  const actions = ACTIONS.filter(action => !action.clubOnly || showClubFeatures);
  return (
    <section className={styles.actions} aria-label="Cashier Actions" data-cashier-mode={showClubFeatures ? 'club' : 'standard'}>
      <SatinPanel depth="raised" className={styles.scanCard} aria-label="Scan Player Card" data-cashier-part="scan-card">
        <div className={styles.scanMain}>
          <span className={styles.artWell} aria-hidden="true">
            <img
              className={styles.scanIllustration}
              src={`${STATION_ART_ROOT}/scan-player-card.webp`}
              srcSet={`${STATION_ART_ROOT}/scan-player-card.webp 160w, ${STATION_ART_ROOT}/scan-player-card-256.webp 256w`}
              sizes="86px"
              alt=""
              width="86"
              height="80"
              {...{ fetchpriority: 'high' }}
              decoding="async"
            />
          </span>
          <div className={styles.scanCopy}>
            <div className={styles.scanHeading}>
              <span className={styles.scanNumber} aria-hidden="true">01</span>
              <h2>Scan Player Card</h2>
              <kbd className={styles.hotkeyHint} aria-hidden="true">/</kbd>
            </div>
            <p className={styles.scanLead}>Scan Player Card, Phone, Or Find Player To Get Started</p>
            {children && <div className={styles.scanChildren}>{children}</div>}
          </div>
          <SatinButton
            variant={scanning ? 'danger' : 'primary'}
            size="sm"
            className={styles.scanOpen}
            onClick={onScan}
            aria-label={scanning ? 'Stop Scanning' : hasPlayer ? 'Switch Player' : 'Scan Player Card'}
            data-cashier-action="scan"
            data-priority="1"
          >
            <span>{scanning ? 'Stop Scanning' : hasPlayer ? 'Switch Player' : 'Open Scanner'}</span>
            <ArrowRight size={14} aria-hidden="true" />
          </SatinButton>
        </div>
        {preorderBanner}
        {scanCamera}
      </SatinPanel>

      <div className={styles.toolHeading} data-cashier-part="tool-heading">
        <h2>Choose A Tool</h2>
      </div>

      <div className={styles.priorityGrid}>
        {actions.map(({ id, label, detail, image, image2x, hotkey }, index) => (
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
            <kbd className={`${styles.hotkeyHint} ${styles.tileHotkey}`} aria-hidden="true">{hotkey}</kbd>
            <span className={styles.tileArtWell} aria-hidden="true">
              <img
                className={styles.actionImage}
                src={`${STATION_ART_ROOT}/${image}`}
                srcSet={`${STATION_ART_ROOT}/${image} 160w, ${STATION_ART_ROOT}/${image2x} 256w`}
                sizes="74px"
                alt=""
                width="74"
                height="74"
                loading="eager"
                decoding="async"
              />
            </span>
            <span className={styles.actionContent}>
              <strong>{label}</strong>
              <span className={styles.actionDetail}>{detail}</span>
              <span className={styles.actionOpen} data-dark-surface="">
                <span>Open Tool</span>
                <ArrowRight size={13} aria-hidden="true" />
              </span>
            </span>
          </SatinButton>
        ))}
      </div>
    </section>
  );
}

/** Keep tools mounted while folded so an in-progress drawer/queue draft is retained. */
export function CashierMoreTools({ expanded, onToggle, children, alertCount = 0 }) {
  return (
    <SatinPanel as="section" className={styles.moreTools} aria-label="Additional Cashier Tools" data-cashier-part="more-tools">
      <SatinButton
        variant="secondary"
        size="lg"
        onClick={onToggle}
        aria-expanded={expanded}
        aria-controls="cashier-more-tools"
        className={styles.moreToggle}
      >
        <SlidersHorizontal size={18} aria-hidden="true" />
        <span>More Cashier Tools</span>
        {alertCount > 0 && <span className={styles.alertCount}>{alertCount} Alerts</span>}
        <ChevronDown className={expanded ? styles.expandedChevron : ''} size={18} aria-hidden="true" />
      </SatinButton>
      <div id="cashier-more-tools" className={styles.moreBody} hidden={!expanded}>
        {children}
      </div>
    </SatinPanel>
  );
}
