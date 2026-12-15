/**
 * Activity Feed
 * /commander/activity
 *
 * Live operational event stream across the poker room:
 * - Dedicated commander_activity_log events
 * - Incidents & floor calls
 * - Table opens and closes, member check-ins and staff clock punches
 *   (room_events from the activity route, each one a real row with its own time)
 * - Seated sessions
 * - Time billing alerts (low time / expired)
 * - Waitlist joins & calls
 * - Cashier transactions (time purchases, buy-ins, cash-outs, voids)
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  RefreshCw, Loader2, UserCheck, LogIn, LogOut, Clock, AlertTriangle,
  Users, DollarSign, Bell, Play, Pause, Timer, XCircle, Search, Download, Radio, ClipboardList,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace, { CobaltSection } from '../../src/components/commander/shared/CobaltWorkspace';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip } from '../../src/components/commander/shared/Satin';
import ReportEmptyState from '../../src/components/commander/reports/ReportEmptyState';
import ReportFreshnessBar from '../../src/components/commander/reports/ReportFreshnessBar';
import useVenueTimeZone from '../../src/hooks/useVenueTimeZone';
import { useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffData } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, readJson } from '../../src/lib/commander/apiShape';
import { businessDateKey } from '../../src/lib/commander/businessDate';
import useClientNow from '../../src/hooks/useClientNow';

const EVENT_TYPES = {
  check_in: { icon: UserCheck, color: '#F2F7FF', label: 'Check-In' },
  check_out: { icon: LogOut, color: '#BDD0E2', label: 'Check-Out' },
  seated: { icon: Users, color: '#F2F7FF', label: 'Seated' },
  removed: { icon: XCircle, color: '#EF4444', label: 'Removed' },
  time_purchased: { icon: DollarSign, color: '#F2F7FF', label: 'Time Purchase' },
  time_expired: { icon: Timer, color: '#EF4444', label: 'Time Expired' },
  time_low: { icon: Clock, color: '#F2F7FF', label: 'Low Time' },
  table_opened: { icon: Play, color: '#F2F7FF', label: 'Table Opened' },
  table_closed: { icon: Pause, color: '#BDD0E2', label: 'Table Closed' },
  waitlist_added: { icon: Clock, color: '#F2F7FF', label: 'Waitlist Join' },
  waitlist_called: { icon: Bell, color: '#F2F7FF', label: 'Waitlist Call' },
  buy_in: { icon: DollarSign, color: '#F2F7FF', label: 'Buy-In' },
  cash_out: { icon: DollarSign, color: '#F2F7FF', label: 'Cash-Out' },
  cashier_void: { icon: XCircle, color: '#EF4444', label: 'Voided' },
  incident: { icon: AlertTriangle, color: '#EF4444', label: 'Incident' },
  floor_call: { icon: AlertTriangle, color: '#F2F7FF', label: 'Floor Call' },
  announcement: { icon: Bell, color: '#F2F7FF', label: 'Announcement' },
  win_back_outreach: { icon: Bell, color: '#F2F7FF', label: 'Win-Back' },
  churn_snoozed: { icon: Clock, color: '#93A9C0', label: 'Snoozed' },
  clock_in: { icon: LogIn, color: '#F2F7FF', label: 'Clock-In' },
  clock_out: { icon: LogOut, color: '#BDD0E2', label: 'Clock-Out' },
  // Staff changes recorded by recordStaffAction (incidents, handoffs, schedule,
  // dealers, room presets, logo, claim links).
  staff_action: { icon: ClipboardList, color: '#F2F7FF', label: 'Staff Action' },
};

const CATEGORY_TABS = [
  { key: 'all', label: 'All' },
  { key: 'players', label: 'Players' },
  { key: 'tables', label: 'Tables' },
  { key: 'time', label: 'Time' },
  { key: 'waitlist', label: 'Waitlist' },
  { key: 'cashier', label: 'Cashier' },
  { key: 'alerts', label: 'Alerts' },
  { key: 'staff', label: 'Staff' },
];

export function matchesActivityCategory(event, filterKey) {
  if (filterKey === 'all') return true;
  if (filterKey === 'players') return ['check_in', 'check_out', 'seated', 'removed', 'win_back_outreach'].includes(event.type);
  if (filterKey === 'tables') return ['table_opened', 'table_closed', 'seated', 'removed'].includes(event.type);
  if (filterKey === 'time') return ['time_purchased', 'time_expired', 'time_low'].includes(event.type);
  if (filterKey === 'waitlist') return ['waitlist_added', 'waitlist_called'].includes(event.type);
  if (filterKey === 'cashier') return ['time_purchased', 'buy_in', 'cash_out', 'cashier_void'].includes(event.type);
  if (filterKey === 'staff') return ['staff_action', 'clock_in', 'clock_out'].includes(event.type);
  if (filterKey === 'alerts') return ['incident', 'floor_call', 'time_expired', 'time_low', 'cashier_void'].includes(event.type);
  return true;
}

function extractTableNumber(text, explicitTable) {
  if (explicitTable !== undefined && explicitTable !== null && explicitTable !== '') {
    const n = parseInt(explicitTable, 10);
    if (Number.isFinite(n)) return n;
  }
  const m = String(text || '').match(/\[Table\s+(\d+)\]|Table\s+(\d+)/i);
  if (m) {
    const n = parseInt(m[1] || m[2], 10);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function formatRelativeTime(dateStr, nowDate) {
  if (!dateStr) return '';
  const ts = new Date(dateStr);
  if (Number.isNaN(ts.getTime())) return '';
  if (!nowDate) return '';
  const diff = Math.floor((nowDate.getTime() - ts.getTime()) / 1000);
  if (diff < 60) return 'Just Now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m Ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h Ago`;
  const sameYear = ts.getFullYear() === nowDate.getFullYear();
  return ts.toLocaleDateString('en-US', sameYear
    ? { month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: 'numeric' });
}

function csvCell(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  let safe = str;
  if (/^[=+\-@\t\r]/.test(safe)) safe = `'${safe}`;
  if (safe.includes(',') || safe.includes('"') || safe.includes('\n') || safe !== str) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Normalize and merge responses from all live activity endpoints using apiShape.
 * Exported for unit regression testing.
 */
export function normalizeActivitySources({
  activityJson,
  incidentsJson,
  membersJson,
  sessionsJson,
  waitlistJson,
  cashierJson,
}) {
  const allEvents = [];
  const seenIds = new Set();
  const pushEvent = (evt) => {
    if (!evt || !evt.id || seenIds.has(evt.id)) return;
    seenIds.add(evt.id);
    allEvents.push(evt);
  };

  // 1. Dedicated commander_activity_log events
  const activityRows = asArray(activityJson?.events).length > 0
    ? asArray(activityJson?.events)
    : asArray(activityJson?.data);
  activityRows.slice(0, 100).forEach(a => {
    const tNum = extractTableNumber(a.detail || a.message, a.table_number);
    pushEvent({
      id: `act-${a.id}`,
      type: EVENT_TYPES[a.event_type] ? a.event_type : 'announcement',
      message: a.message || 'Activity Logged',
      detail: a.detail || (tNum ? `Table ${tNum}` : ''),
      tableNumber: tNum,
      timestamp: a.created_at,
      actor: a.actor_name || null,
    });
  });

  // 1b. Room events read by the activity route: table opens and closes,
  // check-ins newest first, staff clock punches.
  const hasRoomEvents = Array.isArray(activityJson?.room_events);
  asArray(activityJson?.room_events).forEach(r => {
    if (!r || !r.id || !EVENT_TYPES[r.event_type]) return;
    const tNum = extractTableNumber('', r.table_number);
    pushEvent({
      id: `room-${r.id}`,
      type: r.event_type,
      message: r.message || EVENT_TYPES[r.event_type].label,
      detail: r.detail || '',
      tableNumber: tNum,
      timestamp: r.created_at,
      actor: r.actor_name || null,
    });
  });

  // 2. Incidents & floor calls (apiShape: data.incidents OR array fallback)
  const incidentList = asArray(apiData(incidentsJson).incidents).length > 0
    ? asArray(apiData(incidentsJson).incidents)
    : asArray(incidentsJson?.data);
  incidentList.slice(0, 30).forEach(i => {
    const sev = String(i.severity || i.priority || '').toLowerCase();
    const isHigh = sev === 'high' || sev === 'critical' || i.incident_type === 'dispute';
    const tNum = extractTableNumber(i.description, i.table_number);
    const labelType = i.incident_type ? String(i.incident_type).replace(/_/g, ' ') : 'Incident Reported';
    pushEvent({
      id: `inc-${i.id}`,
      type: isHigh ? 'incident' : 'floor_call',
      message: i.description || labelType,
      detail: [tNum ? `Table ${tNum}` : '', i.incident_status ? `Status: ${i.incident_status}` : ''].filter(Boolean).join(' • '),
      tableNumber: tNum,
      timestamp: i.created_at,
      actor: i.reported_by_name || null,
    });
  });

  // 3. Member check-ins from a member list, only for a response that carries
  // no room_events (the route supplies them newest first, see 1b).
  const memberList = hasRoomEvents ? [] : asArray(apiData(membersJson).members).length > 0
    ? asArray(apiData(membersJson).members)
    : asArray(membersJson?.data);
  memberList.filter(m => m.last_visit).slice(0, 25).forEach(m => {
    const fullName = [m.first_name, m.last_name].filter(Boolean).join(' ').trim() || 'Member';
    pushEvent({
      id: `ci-${m.id}`,
      type: 'check_in',
      message: `${fullName} Checked In`,
      detail: m.membership_tier ? `${m.membership_tier} Member` : '',
      tableNumber: null,
      timestamp: m.last_visit,
      actor: null,
    });
  });

  // 4. Time Billing Sessions (seated, low time, expired)
  const sessionList = asArray(apiData(sessionsJson).sessions).length > 0
    ? asArray(apiData(sessionsJson).sessions)
    : asArray(sessionsJson?.data);
  sessionList.slice(0, 30).forEach(s => {
    const tNum = extractTableNumber('', s.table_number);
    const seatDetail = tNum
      ? `Table ${tNum}${s.seat_number ? ` Seat ${s.seat_number}` : ''}`
      : '';
    const remaining = s.time_remaining_minutes != null ? Number(s.time_remaining_minutes) : null;

    if (s.status === 'expired' || (s.status === 'active' && remaining !== null && remaining <= 0)) {
      pushEvent({
        id: `texp-${s.id}`,
        type: 'time_expired',
        message: `${s.player_name || 'Player'} Time Expired`,
        detail: seatDetail,
        tableNumber: tNum,
        timestamp: s.ended_at || s.updated_at || s.started_at,
        actor: null,
      });
    } else if (s.status === 'active' && remaining !== null && remaining <= 15) {
      pushEvent({
        id: `tlow-${s.id}`,
        type: 'time_low',
        message: `${s.player_name || 'Player'} Low Time (${remaining}m Left)`,
        detail: seatDetail,
        tableNumber: tNum,
        timestamp: s.updated_at || s.started_at,
        actor: null,
      });
    } else if (s.status === 'active') {
      pushEvent({
        id: `sess-${s.id}`,
        type: 'seated',
        message: `${s.player_name || 'Player'} Seated`,
        detail: seatDetail,
        tableNumber: tNum,
        timestamp: s.started_at || s.created_at,
        actor: null,
      });
    }
  });

  // 5. Waitlist entries
  const waitlistRows = asArray(apiData(waitlistJson).entries).length > 0
    ? asArray(apiData(waitlistJson).entries)
    : asArray(waitlistJson?.data);
  waitlistRows.slice(0, 25).forEach(w => {
    pushEvent({
      id: `wl-${w.id}`,
      type: w.status === 'called' ? 'waitlist_called' : 'waitlist_added',
      message: `${w.player_name || w.name || 'Player'} ${w.status === 'called' ? 'Called From' : 'Joined'} Waitlist`,
      detail: [w.game_type, w.stakes].filter(Boolean).join(' '),
      tableNumber: null,
      timestamp: w.last_called_at || w.updated_at || w.created_at,
      actor: null,
    });
  });

  // 6. Cashier transactions (time purchases, buy-ins, cash-outs, voids)
  const cashierRows = asArray(apiData(cashierJson).transactions).length > 0
    ? asArray(apiData(cashierJson).transactions)
    : asArray(cashierJson?.transactions);
  cashierRows.slice(0, 30).forEach(tx => {
    const amt = parseFloat(tx.amount) || 0;
    const tNum = extractTableNumber(tx.notes, tx.table_number);
    const isVoid = Boolean(tx.voided_at) || tx.type === 'void';
    let type = 'buy_in';
    let actionLabel = 'Buy-In';
    if (isVoid) {
      type = 'cashier_void';
      actionLabel = 'Voided Transaction';
    } else if (tx.type === 'time_purchase') {
      type = 'time_purchased';
      actionLabel = 'Time Purchase';
    } else if (tx.type === 'cash_out') {
      type = 'cash_out';
      actionLabel = 'Cash-Out';
    } else if (tx.type === 'membership') {
      type = 'check_in';
      actionLabel = 'Membership Payment';
    }
    pushEvent({
      id: `cash-${tx.id}`,
      type,
      message: `${tx.player_name || 'Guest'} - ${actionLabel} ($${amt.toLocaleString()})`,
      detail: [tNum ? `Table ${tNum}` : '', tx.payment_method ? String(tx.payment_method).toUpperCase() : ''].filter(Boolean).join(' • '),
      tableNumber: tNum,
      timestamp: tx.voided_at || tx.created_at,
      actor: tx.processed_by_name || null,
    });
  });

  allEvents.sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime());
  return allEvents.slice(0, 120);
}

export default function ActivityFeed() {
  useEffect(() => { busEmit.sessionStart('commander-activity'); }, []);
  const router = useRouter();
  const venueTimeZone = useVenueTimeZone();
  const [venueId, setVenueId] = useState(null);
  const [dataAsOf, setDataAsOf] = useState(null);
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [missingSources, setMissingSources] = useState([]);
  const [filter, setFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [tableFilter, setTableFilter] = useState('all');
  const [paused, setPaused] = useState(false);
  const [now] = useClientNow({ intervalMs: 30000 });
  const eventsSeqRef = useRef(0);

  useEffect(() => {
    const s = getStaffData();
    if (!s || !s.venue_id) {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      setLoading(false);
      return;
    }
    setVenueId(s.venue_id);
  }, [router]);

  const fetchEvents = useCallback(async (signal = undefined) => {
    if (!venueId) return;
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    const seq = ++eventsSeqRef.current;
    const isCurrent = () => !validSignal?.aborted && seq === eventsSeqRef.current;
    const fetchOpts = validSignal ? { signal: validSignal } : {};
    const swallowNonAbort = (err) => {
      if (err?.name === 'AbortError') throw err;
      return null;
    };
    try {
      const responses = await Promise.all([
        commanderFetch(`/api/commander/activity?venue_id=${venueId}&limit=100&include_room=1`, fetchOpts).catch(swallowNonAbort),
        commanderFetch(`/api/commander/incidents?venue_id=${venueId}&status=all&limit=30`, fetchOpts).catch(swallowNonAbort),
        commanderFetch(`/api/commander/time-billing/sessions?venue_id=${venueId}&limit=30`, fetchOpts).catch(swallowNonAbort),
        commanderFetch(`/api/commander/waitlist?venue_id=${venueId}`, fetchOpts).catch(swallowNonAbort),
        commanderFetch(`/api/commander/cashier?venue_id=${venueId}&date=today&limit=40`, fetchOpts).catch(swallowNonAbort),
      ]);
      if (!isCurrent()) return;

      // The activity log is the feed itself. When it is refused (403) or fails,
      // say so; painting the other sources alone looked like a quiet room.
      const primary = responses[0];
      if (!primary || !primary.ok) {
        const status = primary?.status;
        setLoadError(status === 401 || status === 403
          ? `You Do Not Have Access To The Activity Feed (${status})`
          : (status ? `Could Not Load Activity Feed (${status})` : 'Could Not Load Activity Feed'));
        return;
      }
      const [activityJson, incidentsJson, sessionsJson, waitlistJson, cashierJson] = await Promise.all(
        responses.map(async (res) => {
          if (!res?.ok) return null;
          const json = await readJson(res);
          return apiFailed(res, json) ? null : json;
        })
      );
      if (!isCurrent()) return;
      if (!activityJson) {
        setLoadError('Could Not Read Activity Feed');
        return;
      }

      setLoadError('');
      // A source that did not answer is named; without this a failed cashier
      // or incident read looked exactly like a quiet room.
      const missing = [];
      if (!incidentsJson) missing.push('Incidents');
      if (!sessionsJson) missing.push('Time Sessions');
      if (!waitlistJson) missing.push('Waitlist');
      if (!cashierJson) missing.push('Cashier');
      if (!Array.isArray(activityJson.room_events) || activityJson.room_events_partial) missing.push('Tables, Check-Ins And Staff Clock');
      setMissingSources(missing);
      const merged = normalizeActivitySources({
        activityJson,
        incidentsJson,
        membersJson: null,
        sessionsJson,
        waitlistJson,
        cashierJson,
      });
      setEvents(merged);
      setDataAsOf(new Date().toISOString());
    } catch (err) {
      if (err?.name === 'AbortError' || !isCurrent()) return;
      console.warn(err);
      setLoadError('Could Not Load Activity Feed');
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [venueId]);

  const syncState = useCommanderSync(
    venueId || '',
    () => { if (!paused) fetchEvents(); },
    { entities: ['members', 'tables', 'waitlist', 'incidents'] }
  );

  useEffect(() => {
    if (!venueId || paused) return undefined;
    const controller = new AbortController();
    fetchEvents(controller.signal);
    return () => controller.abort();
  }, [venueId, fetchEvents, paused]);

  const availableTables = useMemo(() => {
    const nums = new Set();
    events.forEach(e => {
      if (e.tableNumber !== null && e.tableNumber !== undefined) nums.add(e.tableNumber);
    });
    return [...nums].sort((a, b) => a - b);
  }, [events]);

  const categoryCounts = useMemo(() => {
    const counts = {};
    for (const tab of CATEGORY_TABS) {
      counts[tab.key] = events.filter(e => matchesActivityCategory(e, tab.key)).length;
    }
    return counts;
  }, [events]);

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return events.filter(e => {
      if (!matchesActivityCategory(e, filter)) return false;
      if (tableFilter !== 'all' && String(e.tableNumber) !== String(tableFilter)) return false;
      if (q) {
        const hay = `${e.message || ''} ${e.detail || ''} ${e.actor || ''} ${e.type || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [events, filter, searchQuery, tableFilter]);

  const handleExportCSV = () => {
    const header = ['Timestamp', 'Category', 'Message', 'Detail', 'Table', 'Staff'];
    const rows = filteredEvents.map(e => [
      e.timestamp || '',
      (EVENT_TYPES[e.type]?.label || e.type || ''),
      e.message || '',
      e.detail || '',
      e.tableNumber ?? '',
      e.actor || '',
    ].map(csvCell).join(','));
    const csv = [header.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `activity_feed_${businessDateKey(new Date())}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <CommanderLayout title="Activity" backHref="/commander/reports">
      <CobaltWorkspace section="reports">
      <SEOHead
        title="Commander - Activity Log"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title="Activity Feed"
          summary="Real-Time Room Events. Filter By Category, Table, Or Search Keyword, Pause Live Updates, Or Export To CSV."
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <span
            className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 ${
              paused
                ? 'bg-[#132A42] text-[#BDD0E2] border border-[#445E77]'
                : syncState?.isLive
                  ? 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/30'
                  : 'bg-[#0C55C0]/15 text-[#F2F7FF] border border-[#1054AE]/30'
            }`}
          >
            <Radio className="w-3.5 h-3.5" aria-hidden="true" />
            {paused ? 'Paused' : syncState?.isLive ? 'Live' : 'Synced'}
          </span>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => setPaused(p => !p)}
            className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            aria-label={paused ? 'Resume Live Stream' : 'Pause Live Stream'}
          >
            {paused ? <Play className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" /> : <Pause className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />}
            {paused ? 'Resume' : 'Pause'}
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={handleExportCSV}
            disabled={Boolean(loadError) || loading || filteredEvents.length === 0}
            className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            aria-label="Export CSV"
          >
            <Download className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
            CSV
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => fetchEvents()}
            className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
            aria-label="Refresh Activity Feed"
          >
            <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </SatinButton>
        </PageBar>

        {/* Freshness & Refresh Bar */}
        <div className="px-4 pt-3">
          <ReportFreshnessBar
            asOf={dataAsOf}
            timeZone={venueTimeZone || ''}
            onRefresh={() => fetchEvents()}
            refreshing={loading}
          />
        </div>

        <CobaltSection
          title="Filter Room Activity"
          className="mx-4 my-3"
          actions={(searchQuery || tableFilter !== 'all' || filter !== 'all') && (
            <SatinButton variant="ghost" size="sm" onClick={() => { setFilter('all'); setTableFilter('all'); setSearchQuery(''); }}>
              Clear Filters
            </SatinButton>
          )}
        >
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-[#93A9C0] absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search Player, Event, Or Staff..."
              aria-label="Search Activity Events"
              className="w-full pl-9 pr-3 py-2 bg-[#0A1829] border border-[#445E77] rounded-xl text-sm text-[#F2F7FF] placeholder-[#93A9C0] focus:border-[#1054AE] focus:outline-none"
            />
          </div>
          <select
            value={tableFilter}
            onChange={e => setTableFilter(e.target.value)}
            aria-label="Filter By Table"
            className="px-3 py-2 bg-[#0A1829] border border-[#445E77] rounded-xl text-sm text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none"
          >
            <option value="all">All Tables</option>
            {availableTables.map(num => (
              <option key={num} value={String(num)}>Table {num}</option>
            ))}
          </select>
        </div>

        {/* Category Filter Tabs */}
        <div className="pt-3 flex gap-2 overflow-x-auto" role="group" aria-label="Activity Categories">
          {CATEGORY_TABS.map(f => (
            <SatinChip
              key={f.key}
              selected={filter === f.key}
              onClick={() => setFilter(f.key)}
              className="min-h-[44px] px-3 py-1.5 text-xs font-semibold whitespace-nowrap flex items-center gap-1.5"
            >
              <span>{f.label}</span>
              <span className="px-1.5 py-0.5 rounded bg-[#040D18]/40 text-xs">
                {categoryCounts[f.key] || 0}
              </span>
            </SatinChip>
          ))}
        </div>

        </CobaltSection>

        {!loading && !loadError && (
          <div className="px-4 pb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-bold text-white">Room Events</h2>
            <span className="text-xs text-[#BDD0E2]" role="status">{filteredEvents.length} Of {events.length} Events</span>
          </div>
        )}

        {!loading && !loadError && missingSources.length > 0 && (
          <div role="status" className="mx-4 mb-3 cmd-panel px-4 py-3 text-sm text-[#BDD0E2] flex flex-wrap items-center justify-between gap-2">
            <span>Some Sources Did Not Load: {missingSources.join(', ')}. The Feed Below Is Incomplete.</span>
            <SatinButton variant="secondary" size="sm" onClick={() => fetchEvents()} className="min-h-[44px] px-3 py-1.5 text-xs font-semibold">Try Again</SatinButton>
          </div>
        )}

        {/* Events List */}
        {loading ? (
          <div className="py-20 flex justify-center">
            <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
          </div>
        ) : loadError ? (
          <div className="px-4 py-6">
            <LoadError message={loadError} onRetry={() => fetchEvents()} />
          </div>
        ) : filteredEvents.length === 0 ? (
          <div className="px-4 pb-8">
            {events.length === 0 ? (
              <ReportEmptyState
                id="activity-feed-empty"
                icon={Radio}
                title="No Room Activity Recorded Yet"
                description="Live Events From Tables, Waitlist Joins, Member Check-Ins, Cashier Transactions, And Staff Actions Will Stream Here Automatically."
                steps={[
                  'Open A Table Or Add Players To The Waitlist Desk.',
                  'Record A Buy-In Or Seat-Time Purchase At The Cashier Cage.',
                  'Clock In Staff Or Handle A Floor Call To See Live Audit Entries.',
                ]}
                actionLabel="Open Floor Map"
                actionHref="/commander/floor"
                secondaryActionLabel="Open Waitlist Desk"
                secondaryActionHref="/commander/waitlist/desk"
              />
            ) : (
              <ReportEmptyState
                id="activity-feed-filtered-empty"
                icon={Radio}
                compact
                title="No Matching Activity Events"
                description="Try Clearing Your Search, Category, Or Table Filter To View All Room Events."
                actionLabel="Clear Filters"
                onAction={() => { setFilter('all'); setTableFilter('all'); setSearchQuery(''); }}
              />
            )}
          </div>
        ) : (
          <div className="px-4 pb-6 space-y-1">
            {filteredEvents.map(event => {
              const config = EVENT_TYPES[event.type] || EVENT_TYPES.check_in;
              const Icon = config.icon;
              return (
                <div key={event.id} className="flex items-start gap-3 py-3 border-b border-[#445E77]/50">
                  <div
                    className="w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0"
                    style={{ backgroundColor: `${config.color}18` }}
                  >
                    <Icon className="w-4 h-4" style={{ color: config.color }} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-medium text-white">{event.message}</p>
                      <span
                        className="text-xs px-2 py-0.5 rounded-full font-medium"
                        style={{ backgroundColor: `${config.color}18`, color: config.color }}
                      >
                        {config.label}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 mt-0.5">
                      {event.detail && <p className="text-xs text-[#BDD0E2]">{event.detail}</p>}
                      {event.actor && (
                        <span className="text-xs px-2 py-0.5 rounded bg-[#132A42] text-[#F2F7FF]">
                          By {event.actor}
                        </span>
                      )}
                    </div>
                  </div>
                  <span className="text-xs text-[#BDD0E2] flex-shrink-0 pt-0.5">
                    {formatRelativeTime(event.timestamp, now)}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </main>
    </CobaltWorkspace>
    </CommanderLayout>
  );
}
