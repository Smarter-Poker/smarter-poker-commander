import dynamic from 'next/dynamic';
import { Lock, X } from 'lucide-react';
import { PageHeaderSlotContext } from '@smarter-poker/commander-shared/components/commander/shared/PageHeaderSlot';
import { SatinButton } from '../shared/Satin';
import styles from './CobaltCashier.module.css';

const CashierStationHelp = dynamic(() => import('./CashierStationHelp'), { ssr: false });

const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';
const HERO_640 = `${ASSET_PREFIX}/images/commander/cashier-station/hero-cage-desk-640.webp`;
const HERO_1120 = `${ASSET_PREFIX}/images/commander/cashier-station/hero-cage-desk.webp`;
const noImageHeader = () => null;

export function CashierHeaderSlot({ children }) {
  return (
    <PageHeaderSlotContext.Provider value={noImageHeader}>
      {children}
    </PageHeaderSlotContext.Provider>
  );
}

export default function CashierStationShell({
  onClose,
  practice = false,
  stationName = 'Station 01',
  shiftLabel = '',
  shiftTone = 'active',
  drawerLabel = '',
  pinCached = false,
  verifiedStaff = null,
  onLockPin = null,
  children,
}) {
  const resolvedStation = String(stationName || '').trim() || 'Station 01';
  const resolvedShift = shiftLabel || (practice ? 'Practice Shift' : 'Shift Active');
  const resolvedTone = practice ? 'practice' : shiftTone;

  return (
    <div className={styles.stationOuter} data-practice-station={practice || undefined}>
      <section className={styles.stationFrame} aria-labelledby="cashier-station-title" data-cashier-station="">
        <header className={styles.stationHero} data-cashier-part="hero" data-dark-surface="">
          <picture className={styles.stationPicture}>
            <source
              srcSet={`${HERO_640} 640w, ${HERO_1120} 1120w`}
              sizes="(min-width: 1080px) 1040px, calc(100vw - 20px)"
            />
            <img
              className={styles.stationScene}
              src={HERO_1120}
              alt=""
              aria-hidden="true"
              width="1120"
              height="486"
              {...{ fetchpriority: 'high' }}
              decoding="async"
            />
          </picture>
          <div className={styles.stationTopbar}>
            <span className={styles.stationEyebrow}>Room Tools · Cashier</span>
            <div className={styles.stationTopActions}>
              {pinCached && verifiedStaff && onLockPin && (
                <div className={styles.pinBanner} data-testid="cashier-pin-cached-banner">
                  <span className={styles.pinBannerLabel}>
                    <Lock size={11} aria-hidden="true" />
                    <span>{`PIN Active: ${verifiedStaff.display_name || verifiedStaff.name || 'Staff'}`}</span>
                  </span>
                  <SatinButton
                    variant="danger"
                    size="sm"
                    className={styles.pinLockBtn}
                    onClick={onLockPin}
                    aria-label="Lock Cached Staff PIN"
                    title="Lock Cached Staff PIN"
                  >
                    Lock PIN
                  </SatinButton>
                </div>
              )}
              {!practice && <CashierStationHelp />}
              {!practice && onClose && (
                <SatinButton
                  variant="secondary"
                  size="sm"
                  className={styles.stationClose}
                  onClick={onClose}
                  aria-label="Close Cashier Station"
                  title="Close Cashier Station"
                >
                  <X size={18} aria-hidden="true" />
                </SatinButton>
              )}
            </div>
          </div>
          <div className={styles.stationTitleBlock}>
            <h1 id="cashier-station-title" className={styles.stationTitle}>
              <span className={styles.stationChip} aria-hidden="true">
                <svg viewBox="0 0 28 28" width="23" height="23" fill="none">
                  <circle cx="14" cy="14" r="12" fill="#1358b8" stroke="#dfeeff" strokeWidth="1.6" />
                  <circle cx="14" cy="14" r="7.5" fill="#0b3672" stroke="#bcdbff" strokeWidth="1.3" strokeDasharray="3.1 2.2" />
                  <circle cx="14" cy="14" r="3.3" fill="#eaf5ff" />
                  <path
                    d="M14 2.2v3M14 22.8v3M2.2 14h3M22.8 14h3M5.7 5.7l2.2 2.2M20.1 20.1l2.2 2.2M22.3 5.7l-2.2 2.2M7.9 20.1l-2.2 2.2"
                    stroke="#eaf5ff"
                    strokeWidth="2.1"
                    strokeLinecap="round"
                  />
                </svg>
              </span>
              <span>Cashier Station</span>
            </h1>
            <p className={styles.stationSubtitle}>Cage Operations, Player Accounts &amp; Transactions</p>
            <span className={styles.stationShift} data-shift-tone={resolvedTone} data-testid="cashier-station-shift">
              <span className={styles.stationShiftId}>{`${resolvedStation} · `}</span>
              <span className={styles.stationShiftActive}>{resolvedShift}</span>
              {drawerLabel ? <span className={styles.stationShiftDrawer}>{` · ${drawerLabel}`}</span> : null}
            </span>
          </div>
        </header>
        <div className={styles.stationBody} data-cashier-part="content">
          {children}
        </div>
      </section>
    </div>
  );
}
