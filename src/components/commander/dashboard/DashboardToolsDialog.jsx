import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, Lock, Search, X } from 'lucide-react';
import { SatinDialog } from '../shared/Satin';
import DisplayWallArtwork from './DisplayWallArtwork';
import PokerToolArtwork from './PokerToolArtwork';
import FloorAttention from '../floor/FloorAttention';
import styles from './DashboardToolsDialog.module.css';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';
const approvedHeroCategories = new Set(['tournaments', 'floor', 'staff']);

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
  "reports": "Access And Manage All Core Reports In One Central Place.",
  "reports-tournament-results": "View Detailed Tournament Results, Payouts And Standings.",
  "reports-daily-summary": "See Key Operational Totals, Activity And Performance For Today.",
  "reports-revenue": "Analyze Revenue, Fees, Rake And Overall Financial Performance.",
  "reports-staff-activity": "Review Staff Logins, Actions And Operational Activity.",
  "reports-player-activity": "Track Player Logins, Sessions, Play And Overall Activity.",
  "analytics": "Explore Performance Trends, KPIs And Operational Insights.",
  "reports-analytics-daily": "View Daily Analytics With Key Metrics And Trend Comparisons.",
  "reports-table-utilization": "Analyze Table Usage, Occupancy And Productivity By Time Period.",
  "reports-waitlist-metrics": "Monitor Waitlist Volume, Wait Times And Seating Conversions.",
  "reports-tax-compliance": "Manage Tax Reporting, W-2G Forms And Player Tax Records.",
  "activity": "View A Live Stream Of Key Room Events, Actions And System Logs.",
  "churn-prediction": "Identify At-Risk Players And Forecast Potential Player Churn.",
  "settings": "Configure Room Preferences, Features And System Behavior.",
  "system-info": "View System Status, Version Details And Operational Health.",
  "close-day": "Run End-Of-Day Processing, Reconcile Totals And Finalize Activity.",
  "exports": "Export Reports And Data To CSV, Excel Or Other Supported Formats.",
  "downloads": "Access Generated Files, Reports And System Exports.",
  "responsible-gaming": "Manage Responsible Gaming Tools, Limits And Player Protections.",
  "reputation": "View And Manage Player Reputation, Ratings And Standing History."
};

// Tools with popup art of their own. Kept here, not in PokerToolArtwork, so the dashboard's first load does not carry it.
const approvedPopupArt = new Set(['reports', 'reports-tournament-results', 'reports-daily-summary', 'reports-revenue', 'reports-staff-activity', 'reports-player-activity', 'analytics', 'reports-analytics-daily', 'reports-table-utilization', 'reports-waitlist-metrics', 'reports-tax-compliance', 'activity', 'churn-prediction', 'settings', 'system-info', 'close-day', 'exports', 'downloads', 'responsible-gaming', 'reputation', 'cashier', 'comps', 'displays', 'displays-announcements', 'displays-combined', 'displays-filter-clock', 'displays-leaderboard', 'displays-promotions', 'displays-waitlist', 'floor', 'floor-calls', 'incidents', 'kiosk', 'leaderboard-builder', 'leagues', 'leagues-tab-freerolls', 'member-import', 'members', 'membership-plans', 'poker-room', 'schedule', 'shift-handoff', 'staff', 'streaming', 'table-assignments', 'tables', 'time-billing', 'time-clock', 'tournament-controls', 'tournament-maintenance', 'tournament-settings', 'tournaments', 'waitlist-desk']);

export default function DashboardToolsDialog({ card, staff, tier, onClose, onSelect, isLocked, badges }) {
  const dialogRef = useRef(null);
  const [filter, setFilter] = useState(null);
  const active = filter?.category === card.id;
  const matches = active ? filter.matches : null;
  const count = matches?.size ?? card.features.length;
  function findTools(event) {
    const value = event.currentTarget.value;
    const needle = value.trim().toLowerCase();
    // The staff translator localizes rendered text. Keep all tools mounted so
    // refining the query can also find previously hidden localized titles.
    const matches = new Set();
    for (const node of dialogRef.current.querySelectorAll('[data-feature-href]')) {
      const title = node.querySelector('[data-cobalt-tool-title]').textContent;
      const description = node.querySelector('[data-tool-description]').textContent;
      if (`${title} ${description}`.toLowerCase().includes(needle)) matches.add(node.dataset.featureHref);
    }
    setFilter({ category: card.id, value, matches: needle ? matches : null });
  }
  const heroImage = approvedHeroCategories.has(card.id) ? `${card.image}-approved` : card.image;
  const containTab = (event) => {
    if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey) return;
    // WebKit can skip buttons after the search field. Walk the visible
    // controls in both directions, including after filtering the list.
    const controls = [...dialogRef.current.querySelectorAll('button:enabled, input:enabled, a[href], summary')]
      .filter(control => control.tabIndex >= 0 && control.getClientRects().length);
    const index = controls.indexOf(document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    controls[(index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length].focus();
  };
  const syncSheetRef = useCallback((contentNode) => {
    const sheet = contentNode?.parentElement || null;
    dialogRef.current = sheet;
    if (sheet) {
      sheet.setAttribute('data-tools-category', card.id);
      sheet.setAttribute('aria-describedby', 'dashboard-tools-description');
    }
  }, [card.id]);
  useIsomorphicLayoutEffect(() => {
    const sheet = dialogRef.current;
    if (sheet) {
      sheet.setAttribute('data-tools-category', card.id);
      sheet.setAttribute('aria-describedby', 'dashboard-tools-description');
    }
  }, [card.id]);
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);
  return (
    <SatinDialog
      id="dashboard-tools-dialog"
      open
      onDismiss={onClose}
      labelledBy="dashboard-tools-title"
      className="!items-center !p-0"
      sheetClassName={styles.dialog}
    >
      <div ref={syncSheetRef} className={styles.content} onKeyDown={containTab}>
        <header className={styles.heading} data-cobalt-tools-hero="" data-dark-surface="">
          {card.id === 'reports' ? <picture className={styles.artwork}>
            <img src={`${ASSET_PREFIX}/images/commander/cobalt-dashboard-tools/reports-hero.webp`} alt="" width="1394" height="194" decoding="async" draggable={false} />
          </picture> : card.id === 'displays' ? <DisplayWallArtwork assetPrefix={ASSET_PREFIX} className={styles.displayWall} /> : <picture className={styles.artwork}>
            <source srcSet={`${ASSET_PREFIX}/images/commander/cobalt-edge/${heroImage}-480.webp 480w, ${ASSET_PREFIX}/images/commander/cobalt-edge/${heroImage}-960.webp 960w`} sizes="(min-width: 1008px) 980px, calc(100vw - 28px)" />
            <img src={`${ASSET_PREFIX}/images/commander/cobalt-edge/${heroImage}-960.webp`} alt="" width="960" height="400" decoding="async" draggable={false} />
          </picture>}
          <span className={styles.categoryPill}>Room Tools</span>
          <button type="button" onClick={onClose} className={styles.close} aria-label="Close Tools" autoFocus><X size={22} aria-hidden="true" /></button>
          <div className={styles.heroCopy}>
            <h2 id="dashboard-tools-title">{card.id === 'reports' && <span className={styles.reportTitleArt} aria-hidden="true" style={{ backgroundImage: `url("${ASSET_PREFIX}/images/commander/cobalt-dashboard-tools/reports-title.webp")` }} />}{card.id !== 'reports' && <span className={styles.categoryTitleArt} data-cobalt-category-title-art="" aria-hidden="true" style={{ backgroundImage: `url("${ASSET_PREFIX}/images/commander/cobalt-edge/${card.id}-approved-icon.webp")` }} />}{card.title}</h2>
            <p id="dashboard-tools-description">{card.subtitle}</p>
          </div>
        </header>
        <div className={styles.body} data-cobalt-tools-scroll="">
          {card.id === 'floor' && <FloorAttention staff={staff} tier={tier} />}
          <div className={styles.sectionHeading}>
            <h3>Choose A Tool</h3>
            <label className={styles.findTool}>
              <Search size={17} aria-hidden="true" />
              <input type="search" aria-label="Find A Tool" placeholder="Find A Tool"
                value={active ? filter.value : ''} onChange={findTools} />
            </label>
            <span aria-live="polite">{count} {count === 1 ? 'Tool' : 'Tools'}</span>
          </div>
          {matches?.size === 0 && <p className={styles.noMatches}>No Tools Match Your Search.</p>}
          <div className={styles.tools}>
            {card.features.map(feature => {
              const locked = isLocked(feature);
              const count = badges[feature.href.split('?')[0]] || 0;
              return (
                <button key={feature.href} type="button" className={styles.tool} data-cobalt-tool-card="" data-feature-href={feature.href} hidden={matches && !matches.has(feature.href)} onClick={() => onSelect(feature)} aria-label={locked ? `${feature.label} (Upgrade Required)` : feature.label}>
                  <span className={styles.illustration}><PokerToolArtwork feature={feature} folder={approvedPopupArt.has(feature.art) ? 'cobalt-dashboard-tools' : undefined} className={styles.toolArtwork} /></span>
                  <span className={styles.toolCopy}><span className={styles.toolLabel} data-cobalt-tool-title="">{feature.label}</span>
                  <span className={styles.toolDescription} data-tool-description="">{toolDescriptions[feature.art]}</span>
                  <span className={styles.toolMeta} data-cobalt-tool-action="">
                    {locked ? <span className={styles.lock}><Lock size={12} aria-hidden="true" />Upgrade Required</span> : <><span className={styles.openLabel}>Open Tool</span>{count > 0 && <span className={styles.badge} aria-label={`${count} Active`}>{count > 99 ? '99+' : count}<span aria-hidden="true"> Active</span></span>}</>}
                    <span className={styles.arrow} aria-hidden="true"><ArrowRight size={16} /></span>
                  </span></span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </SatinDialog>
  );
}
