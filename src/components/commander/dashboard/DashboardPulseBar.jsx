/**
 * Dashboard Live Room Pulse Bar, Quick-Launch Console & Keyboard Feature Search
 * Lazy-loaded via next/dynamic from pages/commander/dashboard.js to stay within
 * the First Load JS budget (195.2 kB + 5%).
 * NO EMOJIS - Lucide icons only. #SMARTERDESIGN compliant.
 */
import { useState, useEffect, useCallback, useRef, useId } from 'react';
import Link from 'next/link';
import { roomDayStatus } from '../../../lib/commander/roomDayStatus';
import { useRouter } from 'next/router';
import {
  BellRing,
  ChevronDown,
  ClipboardList,
  CircleAlert,
  Coins,
  Trophy,
  Users,
  Clock,
  PlusCircle,
  RefreshCw,
  Repeat,
  Search,
  X,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { useCommanderSync } from '../../../lib/commander/useCommanderSync';
import { canRoleAccessRoute } from '../../../lib/commander/roleAccess';
import { apiData, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';
import { isHardwareWedgeBurstActive } from '../../../lib/commander/hardwareWedgeState';
import styles from './DashboardPulseBar.module.css';

const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';
const PULSE_ARTWORK = { seated: 'players', tables: 'tables', tournaments: 'tournaments', waitlist: 'waitlist' };

const ACTIVE_TOURNAMENT_STATUSES = new Set([
  'registration',
  'running',
  'paused',
  'break',
  'hand_for_hand',
  'final_table',
]);

const QUICK_LAUNCH_ACTIONS = [
  { label: 'Open Cash Game', href: '/commander/open-game', Icon: PlusCircle },
  { label: 'Add Walk-In', href: '/commander/waitlist/desk', Icon: ClipboardList },
  { label: 'Floor Calls', href: '/commander/floor-calls', Icon: BellRing },
  { label: 'Clock-In / Out', href: '/commander/time-clock', Icon: Clock },
  { label: 'Shift Handoff', href: '/commander/shift-handoff', Icon: Repeat },
];

function formatCurrency(val) {
  if (val === null || val === undefined || !Number.isFinite(val)) return '--';
  const sign = val < 0 ? '-' : '';
  const abs = Math.abs(val);
  return `${sign}$${abs.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}

export default function DashboardPulseBar({
  venueId,
  staffRole = 'dealer',
  searchQuery = '',
  onSearchChange,
  onQuickJump,
  matchCount = 0,
  topMatchLabel = '',
  onPulseUpdate,
  hardStop = null,
  roomControls = null,
}) {
  const router = useRouter();
  const searchInputRef = useRef(null);
  const disclosureId = useId();
  const [moreActionsOpen, setMoreActionsOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [coreDataReady, setCoreDataReady] = useState(null);
  const focusSearchOnOpen = useRef(false);
  const [pulse, setPulse] = useState({
    roomOpen: null,
    openTables: null,
    seatedPlayers: null,
    waitlistDepth: null,
    activeFloorCalls: null,
    activeTournaments: null,
    dailyCageNet: null,
    openIncidents: 0,
    pendingHandoffs: 0,
    fleetLowBattery: 0,
    fleetPrinterAlert: 0,
  });

  const fetchPulse = useCallback(async (signal) => {
    if (!venueId) return;
    setLoading(true);
    const opts = signal ? { signal } : {};
    const safeGet = async (url) => {
      try {
        const res = await commanderFetch(url, opts);
        if (!res.ok) return null;
        return await readJson(res);
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        return null;
      }
    };

    try {
      const [
        tablesJson,
        waitlistJson,
        floorCallsJson,
        tournamentsJson,
        cashierJson,
        incidentsJson,
        handoffsJson,
        settingsJson,
        fleetJson,
      ] = await Promise.all([
        safeGet(`/api/commander/tables?venue_id=${venueId}`),
        safeGet(`/api/commander/waitlist?venue_id=${venueId}`),
        safeGet(`/api/commander/floor-calls?venue_id=${venueId}`),
        safeGet(`/api/commander/tournaments?venue_id=${venueId}`),
        safeGet(`/api/commander/cashier?venue_id=${venueId}&date=today&limit=1`),
        safeGet('/api/commander/incidents?status=open'),
        safeGet(`/api/commander/shift-handoff?venue_id=${venueId}&status=pending`),
        safeGet(`/api/commander/settings?venue_id=${venueId}`),
        safeGet(`/api/system/hardware-fleet?venue_id=${venueId}`),
      ]);

      if (signal?.aborted) return;

      const tables = tablesJson ? asArray(apiData(tablesJson).tables) : null;
      const openTables = tables
        ? tables.filter((t) => t.status === 'in_use').length
        : null;
      const seatedPlayers = tables
        ? tables.reduce((sum, t) => {
            const seatLen = asArray(t.seats).length;
            return sum + asNumber(t.seated_count, seatLen);
          }, 0)
        : null;

      const waitlist = waitlistJson
        ? (Array.isArray(waitlistJson.data) ? waitlistJson.data : asArray(apiData(waitlistJson).entries))
        : null;
      const waitlistDepth = waitlist ? waitlist.length : null;

      const floorCalls = floorCallsJson
        ? (Array.isArray(floorCallsJson.data) ? floorCallsJson.data : asArray(apiData(floorCallsJson).calls))
        : null;
      const activeFloorCalls = floorCalls ? floorCalls.length : null;

      const tournaments = tournamentsJson ? asArray(apiData(tournamentsJson).tournaments) : null;
      const activeTournaments = tournaments
        ? tournaments.filter((t) => ACTIVE_TOURNAMENT_STATUSES.has(t.status)).length
        : null;

      const cashierSummary = cashierJson ? asObject(apiData(cashierJson).summary) : null;
      const dailyCageNet = cashierSummary && cashierSummary.net_drop !== undefined
        ? asNumber(cashierSummary.net_drop, null)
        : null;

      const openIncidents = incidentsJson ? asArray(apiData(incidentsJson).incidents).length : null;
      const pendingHandoffs = handoffsJson
        ? asArray(apiData(handoffsJson).handoffs).filter((h) => h.status === 'pending').length
        : null;

      const settingsData = settingsJson ? apiData(settingsJson) : null;
      const roomOpen = settingsData && settingsData.room_open !== undefined
        ? settingsData.room_open !== false
        : null;

      const fleetSummary = fleetJson ? asObject(apiData(fleetJson).summary) : null;
      const fleetLowBattery = fleetSummary
        ? asNumber(fleetSummary.low_battery, asNumber(fleetSummary.low_battery_count, 0))
        : 0;
      const fleetPrinterAlert = fleetSummary
        ? asNumber(fleetSummary.printer_alert, asNumber(fleetSummary.printer_alert_count, 0))
        : 0;

      setCoreDataReady([tablesJson, waitlistJson, tournamentsJson, settingsJson].every(json => json && json.success !== false && json.ok !== false)
        && Array.isArray(apiData(tablesJson).tables)
        && (Array.isArray(waitlistJson.data) || Array.isArray(apiData(waitlistJson).entries))
        && Array.isArray(apiData(tournamentsJson).tournaments)
        && typeof settingsData.room_open === 'boolean');

      setPulse((prev) => {
        const next = {
          roomOpen: roomOpen !== null ? roomOpen : (prev?.roomOpen ?? null),
          openTables: openTables !== null ? openTables : (prev?.openTables ?? null),
          seatedPlayers: seatedPlayers !== null ? seatedPlayers : (prev?.seatedPlayers ?? null),
          waitlistDepth: waitlistDepth !== null ? waitlistDepth : (prev?.waitlistDepth ?? null),
          activeFloorCalls: activeFloorCalls !== null ? activeFloorCalls : (prev?.activeFloorCalls ?? null),
          activeTournaments: activeTournaments !== null ? activeTournaments : (prev?.activeTournaments ?? null),
          dailyCageNet: dailyCageNet !== null ? dailyCageNet : (prev?.dailyCageNet ?? null),
          openIncidents: openIncidents !== null ? openIncidents : (prev?.openIncidents ?? 0),
          pendingHandoffs: pendingHandoffs !== null ? pendingHandoffs : (prev?.pendingHandoffs ?? 0),
          fleetLowBattery,
          fleetPrinterAlert,
        };
        return next;
      });
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setCoreDataReady(false);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId]);

  // Notify the dashboard only after React commits the pulse. An updater may
  // be replayed during render; writing parent state from it is not safe.
  useEffect(() => {
    if (typeof onPulseUpdate !== 'function') return;
    onPulseUpdate({
      '/commander/floor-calls': pulse.activeFloorCalls || 0,
      '/commander/incidents': pulse.openIncidents || 0,
      '/commander/shift-handoff': pulse.pendingHandoffs || 0,
      '/commander/waitlist/desk': pulse.waitlistDepth || 0,
    });
  }, [onPulseUpdate, pulse.activeFloorCalls, pulse.openIncidents, pulse.pendingHandoffs, pulse.waitlistDepth]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    fetchPulse(ctrl.signal);
    const timer = setInterval(() => fetchPulse(), 45000);
    return () => {
      ctrl.abort();
      clearInterval(timer);
    };
  }, [venueId, fetchPulse]);

  useCommanderSync(
    venueId || null,
    () => fetchPulse(),
    { entities: ['tables', 'games', 'waitlist', 'floor_calls', 'tournaments', 'settings', 'staff'] }
  );

  useEffect(() => {
    setMoreActionsOpen(false);
  }, [venueId, staffRole]);

  useEffect(() => {
    if (moreActionsOpen && focusSearchOnOpen.current) {
      focusSearchOnOpen.current = false;
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }
  }, [moreActionsOpen]);

  // '/' focuses dashboard search. Global shortcuts belong to CommanderPowerHost.
  useEffect(() => {
    const handleKeyDown = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase();
      const isEditable = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable;
      if (e.key === '/' && !isEditable && !e.metaKey && !e.ctrlKey && !e.altKey && !isHardwareWedgeBurstActive()) {
        e.preventDefault();
        if (searchInputRef.current?.getClientRects().length) {
          searchInputRef.current.focus();
          searchInputRef.current.select();
        } else {
          focusSearchOnOpen.current = true;
          setMoreActionsOpen(true);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const metrics = [
    {
      key: 'tables',
      label: 'Open Tables', displayLabel: 'Tables Active', Icon: Coins,
      value: pulse.openTables !== null ? String(pulse.openTables) : '--',
      href: '/commander/tables',
      alert: false,
    },
    {
      key: 'seated',
      label: 'Seated Players', displayLabel: 'Players In Room', Icon: Users,
      value: pulse.seatedPlayers !== null ? String(pulse.seatedPlayers) : '--',
      href: '/commander/floor',
      alert: false,
    },
    {
      key: 'waitlist',
      label: 'Waitlist Depth', displayLabel: 'On Waitlist', Icon: Users,
      value: pulse.waitlistDepth !== null ? String(pulse.waitlistDepth) : '--',
      href: '/commander/waitlist/desk',
      alert: false,
    },
    {
      key: 'floor_calls',
      label: 'Active Floor Calls', Icon: BellRing,
      value: pulse.activeFloorCalls !== null ? String(pulse.activeFloorCalls) : '--',
      href: '/commander/floor-calls',
      alert: (pulse.activeFloorCalls || 0) > 0,
    },
    {
      key: 'tournaments',
      label: 'Active Tournaments', displayLabel: 'Tournaments', Icon: Trophy,
      value: pulse.activeTournaments !== null ? String(pulse.activeTournaments) : '--',
      href: '/commander/tournaments',
      alert: false,
    },
    {
      key: 'cage',
      label: 'Daily Cage Net', Icon: Coins,
      value: formatCurrency(pulse.dailyCageNet),
      href: '/commander/cashier',
      alert: false,
      negative: pulse.dailyCageNet !== null && pulse.dailyCageNet < 0,
    },
  ];

  const allowedQuickActions = QUICK_LAUNCH_ACTIONS.filter((a) => canRoleAccessRoute(staffRole, a.href));

  const navigateIfAllowed = (href) => {
    if (canRoleAccessRoute(staffRole, href)) {
      router.push(href).catch(() => {});
    }
  };

  const dayStatus = roomDayStatus(pulse);
  const coreMetrics = ['seated', 'tables', 'tournaments', 'waitlist'].map(key => metrics.find(metric => metric.key === key));
  const extraMetrics = metrics.filter(metric => !coreMetrics.includes(metric));
  const primaryActions = allowedQuickActions.slice(0, 2);
  const additionalActions = allowedQuickActions.slice(2);
  const hasRoomControls = Boolean(venueId && roomControls);
  // Feature search remains available even for a restricted staff role.
  const additionalActionsId = `${disclosureId}-actions`;
  const roomControlsId = `${disclosureId}-room-controls`;
  const disclosedIds = [
    `${disclosureId}-operations`,
    additionalActions.length > 0 ? additionalActionsId : null,
    hasRoomControls ? roomControlsId : null,
  ].filter(Boolean).join(' ');
  const showHardStop = Boolean(hardStop && hardStop.enabled !== false && hardStop.timeFormatted);
  const hasFleetAlert = (pulse.fleetLowBattery || 0) > 0 || (pulse.fleetPrinterAlert || 0) > 0;
  const fleetAlertParts = [];
  if ((pulse.fleetLowBattery || 0) > 0) fleetAlertParts.push(`${pulse.fleetLowBattery} Low Battery`);
  if ((pulse.fleetPrinterAlert || 0) > 0) fleetAlertParts.push(`${pulse.fleetPrinterAlert} Printer Alert`);
  const hardStopWarning = showHardStop && Number.isFinite(hardStop.minutesLeft) && hardStop.minutesLeft <= 30;
  const hardStopUrgent = hardStopWarning && hardStop.minutesLeft <= 15;
  const roomStatusClass = dayStatus?.tone === 'is-open'
    ? styles.roomOpen
    : dayStatus?.tone === 'is-warning'
      ? styles.roomWarning
      : styles.roomClosed;

  const renderAction = (act, primary = false) => {
    const { Icon } = act;
    return (
      <button key={act.href} type="button" className={`${styles.quickAction} ${primary ? styles.primaryAction : ''}`} onClick={() => navigateIfAllowed(act.href)}>
        <Icon size={17} aria-hidden="true" /><span>{act.label}</span>
      </button>
    );
  };

  const renderMetric = (m) => {
    const accessible = canRoleAccessRoute(staffRole, m.href);
    const { Icon } = m;
    return <button key={m.key} type="button" onClick={() => navigateIfAllowed(m.href)} disabled={!accessible}
      className={`${styles.metric} ${m.alert ? styles.metricAlert : ''}`} aria-label={`${m.label}: ${m.value}`}>
      {PULSE_ARTWORK[m.key] ? <img className={styles.metricArt} src={`${ASSET_PREFIX}/images/commander/cobalt-edge/pulse-${PULSE_ARTWORK[m.key]}.webp`} alt="" width="37" height="30" /> : <Icon size={27} aria-hidden="true" />}
      <span className={styles.metricText}><span className={`${styles.metricValue} ${m.alert || m.negative ? styles.negativeValue : ''}`}>{m.value}</span>
        <span className={styles.metricLabel}>{m.displayLabel || m.label}</span></span>
    </button>;
  };

  return (
    <section className={styles.pulse} aria-label="Live Room Pulse And Quick Search">
      {venueId ? (
        <>
          <header className={styles.header}>
            <h2 className={styles.title}><img className={styles.pulseArt} src={`${ASSET_PREFIX}/images/commander/cobalt-edge/pulse-ecg-approved.webp`} alt="" width="47" height="42" />Live Room Pulse</h2>
            {dayStatus && (
              <span className={`${styles.roomStatus} ${roomStatusClass}`} title={dayStatus.hint || undefined}>
                {dayStatus.tone === 'is-open' && coreDataReady === true ? <img className={styles.roomOnlineArt} src={`${ASSET_PREFIX}/images/commander/cobalt-edge/pulse-room-open-approved.webp`} alt="" width="15" height="15" /> : <span className={styles.roomDot} aria-hidden="true" />}{dayStatus.tone === 'is-open' && coreDataReady === true ? 'Room Online' : dayStatus.label}
              </span>
            )}
            {showHardStop && (
              <span className={`${styles.hardStop} ${hardStopWarning ? styles.hardStopWarning : ''} ${hardStopUrgent ? styles.hardStopUrgent : ''}`} role="status" title={`All Games Close At ${hardStop.timeFormatted}`}>
                <Clock size={14} aria-hidden="true" />
                <span>
                  {hardStopWarning ? `Hard Stop In ${hardStop.minutesLeft} Min. (${hardStop.timeFormatted})` : `Hard Stop ${hardStop.timeFormatted}`}
                </span>
              </span>
            )}
            {hasFleetAlert && (
              <Link
                href="/commander/system-info"
                data-testid="pulse-hardware-fleet-alert"
                className={styles.fleetAlertPill}
                title="View Floor Hardware Fleet Alerts In System Info"
              >
                <CircleAlert size={13} aria-hidden="true" />
                <span>{fleetAlertParts.join(' · ')}</span>
              </Link>
            )}
          </header>

          <div className={styles.metrics} aria-busy={loading}>
            {coreMetrics.map(renderMetric)}
          </div>
        </>
      ) : null}

      <button className={`${styles.moreToggle} ${venueId ? styles.statusToggle : ''}`} type="button" aria-label={moreActionsOpen ? 'Fewer Actions' : 'More Actions'} title={moreActionsOpen ? 'Fewer Actions' : 'More Actions: Refresh, Quick Launch And Room Controls'} aria-expanded={moreActionsOpen} aria-controls={disclosedIds} onClick={() => { if (moreActionsOpen) onSearchChange?.(''); setMoreActionsOpen(open => !open); }}>
        {venueId && <span className={styles.dataStatus} aria-live="polite">
          {coreDataReady ? <img className={styles.statusArt} src={`${ASSET_PREFIX}/images/commander/cobalt-edge/pulse-online.webp`} alt="" width="32" height="32" /> : <CircleAlert size={24} aria-hidden="true" />}
          <span>{coreDataReady === true ? 'Room Data Online' : coreDataReady === false ? 'Room Data Limited' : 'Checking Room Data'}</span>
        </span>}
        <span className={styles.moreToggleLabel}>{moreActionsOpen ? 'Fewer Actions' : 'More Actions'}</span><ChevronDown size={16} className={moreActionsOpen ? styles.chevronOpen : ''} aria-hidden="true" />
      </button>
      <div className={styles.operations} id={`${disclosureId}-operations`} hidden={!moreActionsOpen}>
      {venueId && <div className={styles.extraMetrics} aria-busy={loading}>{extraMetrics.map(renderMetric)}</div>}
      <div className={styles.toolbar}>
        {venueId && <button type="button" className={styles.refresh} onClick={() => fetchPulse()} disabled={loading} aria-label="Refresh Room Pulse" title="Refresh Room Pulse">
          <RefreshCw size={15} className={loading ? styles.spinning : ''} aria-hidden="true" /><span>{loading ? 'Refreshing' : 'Refresh'}</span>
        </button>}
        {(allowedQuickActions.length > 0) && (
          <div className={styles.actions}>
            {primaryActions.length > 0 && (
              <div className={styles.primaryActions} role="group" aria-label="Quick Launch Actions">
                {primaryActions.map((act, index) => renderAction(act, index === 0))}
              </div>
            )}
            {additionalActions.length > 0 && (
              <div id={additionalActionsId} className={`${styles.additionalActions} ${moreActionsOpen ? styles.actionsExpanded : ''}`} role="group" aria-label="More Quick Launch Actions">
                {additionalActions.map((act) => renderAction(act))}
              </div>
            )}
          </div>
        )}

        <div className={styles.search} data-search-shell="">
          <Search size={17} className={styles.searchIcon} aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange?.(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                onSearchChange?.('');
                e.currentTarget.blur();
              } else if (e.key === 'Enter' && searchQuery.trim()) {
                e.preventDefault();
                onQuickJump?.();
              }
            }}
            placeholder="Quick-Jump Features (Press /)"
            aria-label="Quick-Jump Features"
            data-bare-input=""
            className={styles.searchInput}
          />
          {searchQuery ? (
            <button
              type="button"
              className={styles.searchClear}
              onClick={() => onSearchChange?.('')}
              aria-label="Clear Search"
            >
              <X size={14} aria-hidden="true" />
            </button>
          ) : (
            <kbd className={styles.searchKey} aria-hidden="true">/</kbd>
          )}
        </div>
      </div>

      {hasRoomControls && (
        <div id={roomControlsId} className={`${styles.roomControls} ${moreActionsOpen ? styles.controlsExpanded : ''}`} role="group" aria-label="Room Controls">
          {roomControls}
        </div>
      )}

      {searchQuery.trim() ? (
        <div className={styles.searchHint} role="status">
          {matchCount > 0 ? (
            <span>
              Showing {matchCount} Matching Feature{matchCount === 1 ? '' : 's'}. Press Enter To Open <strong>{topMatchLabel}</strong>.
            </span>
          ) : (
            <span>No Features Matched &ldquo;{searchQuery.trim()}&rdquo;.</span>
          )}
        </div>
      ) : null}
      </div>
    </section>
  );
}
