import { useEffect, useRef } from 'react';
import { ArrowRight, Lock, X } from 'lucide-react';
import DisplayWallArtwork from './DisplayWallArtwork';
import PokerToolArtwork from './PokerToolArtwork';
import FloorAttention from '../floor/FloorAttention';
import styles from './DashboardToolsDialog.module.css';

const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';

const toolDescriptions = {
  "waitlist-desk": "Live Waiting List, Check-Ins And Player Status.",
  "members": "View, Edit And Manage Player Accounts.",
  "kiosk": "Self Check-In, Join Waitlist And Update Info.",
  "member-import": "Add Or Update Multiple Members At Once.",
  "membership-plans": "Create And Manage Membership Types And Benefits.",
  "displays-waitlist": "Configure Player Call Boards And Waiting List Displays.",
  "tournaments": "Create, Edit And Manage All Tournaments.",
  "tournament-settings": "Build And Save Tournament Setups For Quick Use.",
  "displays-filter-clock": "Manage And Customize Tournament Clocks.",
  "leagues": "Setup, Manage And Track Poker Leagues.",
  "leagues-tab-freerolls": "Create And Manage Free Roll Events.",
  "tournament-maintenance": "View, Schedule And Manage All Events.",
  "tournament-controls": "Live Event Control And Tournament Operations.",
  "tables": "Manage Tables, Dealers And Sections.",
  "table-assignments": "Seat, Move And Assign Tables.",
  "floor": "Live Room Layout And Table Status.",
  "floor-calls": "View And Manage Floor Requests.",
  "dealer-rotation": "Manage Dealer Rotation And Pushes.",
  "table-tablets": "Manage Dealer Tablets And Table Sessions.",
  "cashier": "Player Transactions, Time And More.",
  "staff": "Add, Edit And Manage Staff Accounts.",
  "time-clock": "Track Staff Time And Attendance.",
  "poker-room": "Room Settings, Rules And Operations.",
  "schedule": "Create, Assign And Manage Shifts.",
  "shift-handoff": "Transfer Active Shift Responsibilities.",
  "time-billing": "Configure Time Rates, Packages And Billing.",
  "incidents": "Report, Track And Resolve Room Incidents.",
  "room-presets": "Manage Daily Room Presets.",
  "displays": "Manage TV Screens, Layouts And Content.",
  "comps": "Create And Manage Player Comps And Rewards.",
  "displays-announcements": "Send Announcements On TVs And Tablets.",
  "displays-promotions": "Show Room Promotions And Specials.",
  "leaderboard-builder": "Build Custom Leaderboards For Cash And Tournaments.",
  "displays-leaderboard": "Display Rankings On Room TVs.",
  "displays-combined": "Create Multi-Content Boards.",
  "streaming": "Manage Live Streams And Sources.",
  "notifications": "Manage Room Notifications.",
  "promotions": "Manage Room Promotions And Events.",
  "displays-dealers": "Preview Dealer Rotation Displays.",
  "high-hands": "Manage High Hand Promotions.",
  "reports": "Access Room Reports And Tools.",
  "reports-tournament-results": "Review Tournament Results And Finishes.",
  "reports-daily-summary": "Review Daily Room Activity.",
  "reports-revenue": "Review Revenue And Collections.",
  "reports-staff-activity": "Review Staff Activity.",
  "reports-player-activity": "Review Player Activity.",
  "analytics": "Explore Room Performance.",
  "reports-analytics-daily": "Review Daily Analytics.",
  "reports-table-utilization": "Review Table Occupancy.",
  "reports-waitlist-metrics": "Review Waiting Times And Demand.",
  "reports-tax-compliance": "Review Tax Reporting And Compliance.",
  "activity": "Review Room Activity Feed.",
  "churn-prediction": "Review Player Retention Signals.",
  "settings": "Manage Room Settings.",
  "system-info": "View System Status And Diagnostics.",
  "close-day": "Review And Close The Business Day.",
  "exports": "Manage Data Exports.",
  "downloads": "Access Generated Files.",
  "responsible-gaming": "Manage Responsible Gaming Tools.",
  "reputation": "Manage Room Reputation."
};

export default function DashboardToolsDialog({ card, staff, tier, onClose, onSelect, isLocked, badges }) {
  const dialogRef = useRef(null);
  const containTab = (event) => {
    if (event.key !== 'Tab') return;
    const controls = [...dialogRef.current.querySelectorAll('button:not([disabled]), a[href], summary')].filter(control => control.getClientRects().length);
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };
  useEffect(() => {
    const dialog = dialogRef.current;
    const opener = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    if (!dialog.open) dialog.showModal();
    document.body.style.overflow = 'hidden';
    return () => {
      if (dialog.open) dialog.close();
      document.body.style.overflow = previousOverflow;
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog ref={dialogRef} className={styles.dialog} aria-labelledby="dashboard-tools-title" aria-describedby="dashboard-tools-description" data-tools-category={card.id} onKeyDown={containTab} onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => { if (event.target === dialogRef.current) onClose(); }}>
      <div className={styles.content}>
        <header className={styles.heading} data-cobalt-tools-hero="" data-dark-surface="">
          {card.id === 'displays' ? <DisplayWallArtwork assetPrefix={ASSET_PREFIX} className={styles.displayWall} /> : <picture className={styles.artwork}>
            <source srcSet={`${ASSET_PREFIX}/images/commander/cobalt-edge/${card.image}-480.webp 480w, ${ASSET_PREFIX}/images/commander/cobalt-edge/${card.image}-960.webp 960w`} sizes="(min-width: 1008px) 980px, calc(100vw - 28px)" />
            <img src={`${ASSET_PREFIX}/images/commander/cobalt-edge/${card.image}-960.webp`} alt="" width="960" height="400" decoding="async" draggable={false} />
          </picture>}
          <span className={styles.categoryPill}>Room Tools</span>
          <button type="button" onClick={onClose} className={styles.close} aria-label="Close Tools" autoFocus><X size={22} aria-hidden="true" /></button>
          <div className={styles.heroCopy}>
            <h2 id="dashboard-tools-title">{card.title}</h2>
            <p id="dashboard-tools-description">{card.subtitle}</p>
          </div>
        </header>
        <div className={styles.body} data-cobalt-tools-scroll="">
          {card.id === 'floor' && <FloorAttention staff={staff} tier={tier} />}
          <div className={styles.sectionHeading}>
            <h3>Choose A Tool</h3>
            <span>{card.features.length} {card.features.length === 1 ? 'Tool' : 'Tools'}</span>
          </div>
          <div className={styles.tools}>
            {card.features.map(feature => {
              const locked = isLocked(feature);
              const count = badges[feature.href.split('?')[0]] || 0;
              return (
                <button key={feature.href} type="button" className={styles.tool} data-cobalt-tool-card="" data-feature-href={feature.href} onClick={() => onSelect(feature)} aria-label={locked ? `${feature.label} (Upgrade Required)` : feature.label}>
                  <span className={styles.illustration}><PokerToolArtwork feature={feature} popup className={styles.toolArtwork} /></span>
                  <span className={styles.toolCopy}><span className={styles.toolLabel} data-cobalt-tool-title="">{feature.label}</span>
                  <span className={styles.toolDescription}>{toolDescriptions[feature.art]}</span>
                  <span className={styles.toolMeta}>
                    {locked ? <span className={styles.lock}><Lock size={12} aria-hidden="true" />Upgrade Required</span> : <><span className={styles.openLabel}>Open Tool</span>{count > 0 && <span className={styles.badge} aria-label={`${count} Active`}>{count > 99 ? '99+' : count}<span aria-hidden="true"> Active</span></span>}</>}
                    <span className={styles.arrow} aria-hidden="true"><ArrowRight size={16} /></span>
                  </span></span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </dialog>
  );
}
