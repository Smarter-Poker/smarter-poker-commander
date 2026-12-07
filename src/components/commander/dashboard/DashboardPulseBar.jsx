/**
 * Dashboard Live Room Pulse Bar, Quick-Launch Console & Keyboard Feature Search
 * Lazy-loaded via next/dynamic from pages/commander/dashboard.js to stay within
 * the First Load JS budget (195.2 kB + 5%).
 * NO EMOJIS - Lucide icons only. #SMARTERDESIGN compliant.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { roomDayStatus } from '../../../lib/commander/roomDayStatus';
import { useRouter } from 'next/router';
import {
  Activity,
  BellRing,
  ClipboardList,
  Clock,
  DollarSign,
  LayoutGrid,
  PlusCircle,
  RefreshCw,
  Repeat,
  Search,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { useCommanderSync } from '../../../lib/commander/useCommanderSync';
import { canRoleAccessRoute } from '../../../lib/commander/roleAccess';
import { apiData, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';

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
}) {
  const router = useRouter();
  const searchInputRef = useRef(null);
  const [loading, setLoading] = useState(false);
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
      } catch {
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
      ] = await Promise.all([
        safeGet(`/api/commander/tables?venue_id=${venueId}`),
        safeGet(`/api/commander/waitlist?venue_id=${venueId}`),
        safeGet(`/api/commander/floor-calls?venue_id=${venueId}`),
        safeGet(`/api/commander/tournaments?venue_id=${venueId}`),
        safeGet(`/api/commander/cashier?venue_id=${venueId}`),
        safeGet('/api/commander/incidents?status=open'),
        safeGet(`/api/commander/shift-handoff?venue_id=${venueId}&status=pending`),
        safeGet(`/api/commander/settings?venue_id=${venueId}`),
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

      const openIncidents = incidentsJson ? asArray(apiData(incidentsJson).incidents).length : 0;
      const pendingHandoffs = handoffsJson
        ? asArray(apiData(handoffsJson).handoffs).filter((h) => h.status === 'pending').length
        : 0;

      const settingsData = settingsJson ? apiData(settingsJson) : null;
      const roomOpen = settingsData && settingsData.room_open !== undefined
        ? settingsData.room_open !== false
        : null;

      setPulse({
        roomOpen,
        openTables,
        seatedPlayers,
        waitlistDepth,
        activeFloorCalls,
        activeTournaments,
        dailyCageNet,
        openIncidents,
        pendingHandoffs,
      });

      if (typeof onPulseUpdate === 'function') {
        onPulseUpdate({
          '/commander/floor-calls': activeFloorCalls || 0,
          '/commander/incidents': openIncidents || 0,
          '/commander/shift-handoff': pendingHandoffs || 0,
          '/commander/waitlist/desk': waitlistDepth || 0,
        });
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId, onPulseUpdate]);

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

  // Keyboard shortcut: '/' or Cmd/Ctrl+K focuses Quick-Jump Feature Search
  useEffect(() => {
    const handleKeyDown = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase();
      const isEditable = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable;
      if ((e.key === '/' && !isEditable && !e.metaKey && !e.ctrlKey && !e.altKey) || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const metrics = [
    {
      key: 'tables',
      label: 'Open Tables',
      value: pulse.openTables !== null ? String(pulse.openTables) : '--',
      href: '/commander/tables',
      Icon: LayoutGrid,
      accent: '#86DAFF',
      alert: false,
    },
    {
      key: 'seated',
      label: 'Seated Players',
      value: pulse.seatedPlayers !== null ? String(pulse.seatedPlayers) : '--',
      href: '/commander/floor',
      Icon: Users,
      accent: '#10B981',
      alert: false,
    },
    {
      key: 'waitlist',
      label: 'Waitlist Depth',
      value: pulse.waitlistDepth !== null ? String(pulse.waitlistDepth) : '--',
      href: '/commander/waitlist/desk',
      Icon: ClipboardList,
      accent: '#22D3EE',
      alert: false,
    },
    {
      key: 'floor_calls',
      label: 'Active Floor Calls',
      value: pulse.activeFloorCalls !== null ? String(pulse.activeFloorCalls) : '--',
      href: '/commander/floor-calls',
      Icon: BellRing,
      accent: (pulse.activeFloorCalls || 0) > 0 ? '#EF4444' : '#86DAFF',
      alert: (pulse.activeFloorCalls || 0) > 0,
    },
    {
      key: 'tournaments',
      label: 'Active Tournaments',
      value: pulse.activeTournaments !== null ? String(pulse.activeTournaments) : '--',
      href: '/commander/tournaments',
      Icon: Trophy,
      accent: '#38BDF8',
      alert: false,
    },
    {
      key: 'cage',
      label: 'Daily Cage Net',
      value: formatCurrency(pulse.dailyCageNet),
      href: '/commander/cashier',
      Icon: DollarSign,
      accent: pulse.dailyCageNet !== null && pulse.dailyCageNet < 0 ? '#EF4444' : '#31A24C',
      alert: false,
    },
  ];

  const allowedQuickActions = QUICK_LAUNCH_ACTIONS.filter((a) => canRoleAccessRoute(staffRole, a.href));

  const navigateIfAllowed = (href) => {
    if (canRoleAccessRoute(staffRole, href)) {
      router.push(href).catch(() => {});
    }
  };

  const dayStatus = roomDayStatus(pulse);

  return (
    <div className="sd-panel cmd-pulse-wrap" aria-label="Live Room Pulse And Quick Search">
      {/* Row 1: Room Status Pill + Live 6-Metric Pulse Strip */}
      {venueId ? (
        <div className="cmd-pulse-top">
          <div className="cmd-pulse-head">
            <span className="cmd-pulse-title">
              <Activity size={15} aria-hidden="true" />
              <span>Live Room Pulse</span>
            </span>
            <div className="cmd-pulse-status-group">
              {dayStatus && (
                <span
                  className={`cmd-room-pill ${dayStatus.tone}`}
                  title={dayStatus.hint || undefined}
                  style={dayStatus.tone === 'is-warning' ? { background: '#22D3EE1f', borderColor: '#22D3EE77', color: '#67E8F9' } : undefined}
                >
                  <span className="cmd-room-dot" aria-hidden="true" />
                  {dayStatus.label}
                </span>
              )}
              <button
                type="button"
                className="cmd-pulse-refresh"
                onClick={() => fetchPulse()}
                disabled={loading}
                aria-label="Refresh Room Pulse"
                title="Refresh Room Pulse"
              >
                <RefreshCw size={14} className={loading ? 'animate-spin' : ''} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="cmd-pulse-grid">
            {metrics.map((m) => {
              const { Icon } = m;
              const accessible = canRoleAccessRoute(staffRole, m.href);
              return (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => navigateIfAllowed(m.href)}
                  disabled={!accessible}
                  className={`cmd-pulse-card ${m.alert ? 'is-alert' : ''}`}
                  aria-label={`${m.label}: ${m.value}`}
                >
                  <span className="cmd-pulse-card__label">
                    <Icon size={14} style={{ color: m.accent }} aria-hidden="true" />
                    <span>{m.label}</span>
                  </span>
                  <span className="cmd-pulse-card__val" style={{ color: m.alert ? '#FCA5A5' : '#F2F7FF' }}>
                    {m.value}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Row 2: Quick-Launch Strip + Keyboard '/' Feature Search */}
      <div className="cmd-pulse-toolbar">
        {allowedQuickActions.length > 0 && (
          <div className="cmd-quick-strip" role="group" aria-label="Quick Launch Actions">
            {allowedQuickActions.map((act) => {
              const { Icon } = act;
              return (
                <button
                  key={act.href}
                  type="button"
                  className="sd-button cmd-quick-btn"
                  onClick={() => router.push(act.href).catch(() => {})}
                >
                  <Icon size={14} aria-hidden="true" />
                  <span>{act.label}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="cmd-jump-search">
          <Search size={15} className="cmd-jump-search__icon" aria-hidden="true" />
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
            className="cmd-jump-search__input"
          />
          {searchQuery ? (
            <button
              type="button"
              className="cmd-jump-search__clear"
              onClick={() => onSearchChange?.('')}
              aria-label="Clear Search"
            >
              <X size={14} aria-hidden="true" />
            </button>
          ) : (
            <kbd className="cmd-jump-search__kbd" aria-hidden="true">/</kbd>
          )}
        </div>
      </div>

      {searchQuery.trim() ? (
        <div className="cmd-jump-hint" role="status">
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
  );
}
