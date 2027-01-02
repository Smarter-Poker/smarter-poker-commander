/**
 * Commander Tournament Management Page
 * List, create, launch from venue templates, clone recurring schedules, and manage tournaments
 * SmarterPoker Dark theme • Club Commander standard
 */
import useTournamentToolSwitches from '../../../src/hooks/useTournamentToolSwitches';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import CommanderMetricCard from '../../../src/components/commander/shared/CommanderMetricCard';
import PokerToolArtwork from '../../../src/components/commander/dashboard/PokerToolArtwork';
import styles from '../../../styles/TournamentManager.module.css';
import { useRouter } from 'next/router';
import SEOHead from '../../../src/components/seo/SEOHead';
import {
  Plus, LayoutGrid, MoreHorizontal, ChevronDown, ChevronUp, Loader2, RefreshCw, SlidersHorizontal, Copy, X, Search, Layers, Clock, ArrowRight, Trophy, Calendar
} from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import Pagination from '../../../src/components/commander/shared/Pagination';
import LoadError from '../../../src/components/commander/shared/LoadError';
import { useCommanderSync, broadcastChange } from '../../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffSession } from '../../../src/lib/commander/clientAuth';
import TestDataFilter from '../../../src/components/commander/shared/TestDataFilter';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import PageHelp from '../../../src/components/commander/shared/PageHelp';
import { SatinButton, SatinDialog } from '../../../src/components/commander/shared/Satin';
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import { apiData, asArray, apiFailed, readJson } from '../../../src/lib/commander/apiShape';
import { ACTIVE_STATUSES, UPCOMING_STATUSES, tournamentGroups, filterSchedule, zoneLabel } from '../../../src/lib/commander/tournamentManager';
import { useBusinessDate } from '../../../src/hooks/useVenueTimeZone';
import dynamic from 'next/dynamic';
import { isTournamentDirector } from '../../../src/lib/commander/tournamentRoles';
import { nextVenueLocalStart, parseVenueLocalStart, tournamentStartLabel } from '../../../src/lib/commander/tournamentSchedule';
const PracticeField = dynamic(() => import('../../../src/components/commander/tournaments/PracticeField'), { ssr:false });
const TournamentReadiness = dynamic(() => import('../../../src/components/commander/tournaments/TournamentReadiness'), { ssr: false });
const TournamentScheduleDialog = dynamic(() => import('../../../src/components/commander/tournaments/TournamentScheduleDialog'), { ssr: false });

import { isBountyFormat } from '../../../src/lib/commander/tournamentFormat';
import { estimateTournamentFinishTime } from '../../../src/lib/commander/tournamentOperationsWave3';
import {
  summarizeFestivalSeries,
  detectFestivalTableCapacityConflicts,
} from '../../../src/lib/commander/tournamentAnalytics';

const UnfinishedEventsBanner = dynamic(() => import('../../../src/components/commander/tournaments/UnfinishedEventsBanner'), { ssr: false });
const CopyDayModal = dynamic(() => import('../../../src/components/commander/tournaments/CopyDayModal'), { ssr: false });
const Wave4FestivalComplianceModals = dynamic(
  () => import('../../../src/components/commander/tournaments/Wave4FestivalComplianceModals'),
  { ssr: false }
);
const Wave5GovernanceModals = dynamic(
  () => import('../../../src/components/commander/tournaments/Wave5GovernanceModals'),
  { ssr: false }
);
const Wave6SeriesToolsModal = dynamic(
  () => import('../../../src/components/commander/tournaments/Wave6SeriesToolsModal'),
  { ssr: false }
);
const CreateTournamentModal = dynamic(
  () => import('../../../src/components/commander/modals/CreateTournamentModal'),
  { ssr: false }
);
const SeriesOverlaySimulatorPanel = dynamic(
  () => import('../../../src/components/commander/tournaments/SeriesOverlaySimulatorPanel'),
  { ssr: false }
);
const MultiFlightSeriesModal = dynamic(
  () => import('../../../src/components/commander/tournaments/MultiFlightSeriesModal'),
  { ssr: false }
);

const STATUS = {
  scheduled: 'Scheduled', registration: 'Registration Open', registering: 'Registration Open',
  running: 'Running', paused: 'Paused', break: 'On Break', hand_for_hand: 'Hand For Hand',
  final_table: 'Final Table', completed: 'Completed', cancelled: 'Cancelled',
};

const VIEWS = {
  today: 'Later Today', active: 'Active', future: 'Future Events', upcoming: 'All Upcoming',
  completed: 'Completed (Last 30 Days)', current_future: 'Current & Future',
  waiting: 'Awaiting Start', cancelled: 'Cancelled', all: 'All Tournaments',
};

const METRICS = [
  ['active', 'Active', 'In Progress'],
  ['upcoming', 'Upcoming', 'Today And Beyond'],
  ['completed', 'Completed', 'Last 30 Days'],
];
const CATEGORIES = [
  ['active', 'Active', 'In Progress', 'commander-chip-counts'],
  ['today', 'Upcoming', 'Later Today', 'tournament-calendar'],
  ['future', 'Future Events', 'Tomorrow Onward', 'commander-tables'],
];

const scene = art => (process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '') + '/images/smarterdesign/headers/' + art + '-scene.webp';
const ITEMS_PER_PAGE = 25;

function poolText(t) {
  const prize = t.prize_pool != null ? Number(t.prize_pool) : NaN;
  return Number.isFinite(prize) ? '$' + prize.toLocaleString('en-US', { maximumFractionDigits: 2 }) : 'Unavailable';
}

function stackText(chips) {
  if (chips == null) return 'Unavailable';
  return chips >= 1000 && chips % 1000 === 0 ? chips / 1000 + 'K' : Number(chips).toLocaleString('en-US');
}

function flight(t) {
  return t.flight_label || (t.is_multi_day ? 'Day ' + (t.current_day || 1) + ' / ' + (t.total_days || 2) : '');
}

function EventDetails({ t, start, date, venueTz, finishBadge, canDirect, onOpen, onReady, onSchedule, onClone, onSave, saving, onClose }) {
  const [more, setMore] = useState(false);
  const live = ACTIVE_STATUSES.includes(t.status);
  const upcoming = UPCOMING_STATUSES.includes(t.status);
  const status = STATUS[t.status] || t.status;
  const { isBba, startingBB } = getStructureBadges(t);
  const format = t.tournament_type === 'pko' ? 'PKO' : t.tournament_type?.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  const facts = [
    ['Buy-In + Fee', formatBuyinSummary(t) || 'Unavailable'],
    ['Entries', String(t.total_entries ?? t.current_entries ?? 0) + (t.max_entries > 0 ? ' / ' + t.max_entries : '')],
    ['Prize Pool', poolText(t)],
    ['Starting Stack', stackText(t.starting_chips)],
  ];
  if (t.bounty_amount > 0 && isBountyFormat(t.tournament_type)) facts.push(['Bounty', '$' + t.bounty_amount]);
  if (live) {
    facts.push(['Clock', levelLabel(t)], ['Remaining', t.players_remaining ?? t.current_entries ?? 'Unavailable']);
    if (finishBadge) facts.push(['Projected End', finishBadge]);
  }

  return (
    <>
      <div className={styles.hero}>
        <img src={scene('commander-td-control')} alt="" />
        {onClose && <SatinButton className={styles.close} aria-label="Close Details" onClick={onClose}><X size={18} /></SatinButton>}
        <time dateTime={t.scheduled_start || undefined}>{date && date + ' · '}{start}</time>
        <h3>{t.name}</h3>
        <p>{[flight(t), format, startingBB && startingBB + ' BB', isBba && 'BBA'].filter(Boolean).join('  ·  ')}</p>
      </div>
      <div className={styles.body}>
        <div className={styles.statusRow}>
          <span className={styles.badge} data-live={live || status === 'Registration Open'}>{status === 'Registration Open' ? 'Reg. Open' : status}</span>
          <SatinButton size="sm" aria-label="More Tournament Actions" aria-expanded={more} onClick={() => setMore(!more)}>
            <MoreHorizontal size={17} />
          </SatinButton>
        </div>
        {more && <div className={styles.more}>
          <p>{tournamentStartLabel(t.scheduled_start, venueTz)}</p>
          {canDirect && upcoming && Date.parse(t.scheduled_start) > Date.now() &&
            <SatinButton onClick={onSchedule}>Edit Schedule</SatinButton>}
          <SatinButton onClick={onClone}>Clone Tournament</SatinButton>
          <SatinButton disabled={saving} onClick={onSave}>Save As Venue Template</SatinButton>
        </div>}
        <dl>{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        <SatinButton variant="primary" aria-label={'Open ' + t.name + ' In Director'} onClick={onOpen}>Open In Director</SatinButton>
        {live && (
          <SatinButton
            variant="secondary"
            aria-label={'Open ' + t.name + ' Wall Clock TV'}
            onClick={() => window.open(`/commander/tournaments/${t.id}/clock-display`, '_blank', 'noopener,noreferrer')}
          >
            Open Wall Clock TV
          </SatinButton>
        )}
        {canDirect && (live || upcoming) && <SatinButton aria-label="Event Readiness" onClick={onReady}>Event Readiness</SatinButton>}
      </div>
    </>
  );
}

const FORMAT_FILTERS = [
  { value: 'all', label: 'All Formats' },
  { value: 'freezeout', label: 'Freezeout' },
  { value: 'rebuy', label: 'Rebuy' },
  { value: 'bounty', label: 'Bounty' },
  { value: 'pko', label: 'PKO' },
  { value: 'mystery_bounty', label: 'Mystery Bounty' },
  { value: 'hyper', label: 'Hyper' },
  { value: 'turbo', label: 'Turbo' },
  { value: 'deepstack', label: 'Deepstack' },
  { value: 'satellite', label: 'Satellite' },
];

const RECURRENCE_INTERVALS = [
  { value: 7, label: 'Weekly (Every 7 Days)' },
  { value: 1, label: 'Daily (Every Day)' },
  { value: 14, label: 'Bi-Weekly (Every 14 Days)' },
  { value: 30, label: 'Monthly (Every 30 Days)' },
];

/* ─── Helpers ───────────────────────────────────────────────── */
function extractError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  return fallback;
}

const businessYear = (date, timeZone) => date.toLocaleDateString('en-US', { year: 'numeric', timeZone });

function formatDate(dateStr, timeZone) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return '';
  const opts = { ...(timeZone && businessYear(d, timeZone) !== businessYear(new Date(), timeZone) ? { year: 'numeric' } : {}), weekday: 'short', month: 'short', day: 'numeric' };
  if (timeZone) opts.timeZone = timeZone;
  return d.toLocaleDateString('en-US', opts);
}

function formatBuyinSummary(t) {
  if (t?.buyin_amount == null) return '';
  const buyin = Number(t.buyin_amount);
  const fee = Number(t?.buyin_fee) || 0;
  if (!Number.isFinite(buyin)) return '';
  if (buyin === 0 && fee === 0) return 'Freeroll';
  if (buyin === 0 && fee > 0) return `Freeroll +$${fee}`;
  return fee > 0 ? `$${buyin} + $${fee}` : `$${buyin}`;
}

function parseBlindStructure(raw) {
  let bs = raw;
  if (typeof bs === 'string') { try { bs = JSON.parse(bs); } catch { bs = []; } }
  return Array.isArray(bs) ? bs : [];
}

function getStructureBadges(t) {
  const bs = parseBlindStructure(t?.blind_structure);
  const playLevels = bs.filter(l => l && !l.is_break);
  const firstBb = Number(playLevels[0]?.big_blind) || 0;
  const startingChips = Number(t?.starting_chips) || 0;
  const startingBB = firstBb > 0 && startingChips > 0 ? Math.round(startingChips / firstBb) : 0;
  const anteLevels = playLevels.filter(l => Number(l.ante) > 0);
  const isBba = anteLevels.length > 0 && anteLevels.every(l => Number(l.ante) === Number(l.big_blind));
  return { isBba, startingBB };
}

function levelLabel(t) {
  const bs = parseBlindStructure(t?.blind_structure);
  const idx = t?.current_level || 0;
  if (!bs.length) return `Level ${idx + 1}`;
  const row = bs[idx];
  if (row?.is_break) return row.label || 'Break';
  return `Level ${bs.slice(0, idx + 1).filter(l => !l.is_break).length}`;
}

function projectedFinishLabel(t, nowMs, timeZone) {
  if (!t || !ACTIVE_STATUSES.includes(t.status)) return '';
  const bs = parseBlindStructure(t.blind_structure);
  if (!bs.length) return '';
  const entries = Number(t.total_entries ?? t.current_entries) || Number(t.players_remaining) || 0;
  const startChips = Number(t.starting_chips) || 0;
  const totalChipsInPlay = Number(t.total_chips_in_play) || (entries * startChips);
  if (totalChipsInPlay <= 0) return '';
  const est = estimateTournamentFinishTime({
    totalChipsInPlay,
    blindStructure: bs,
    currentLevelIndex: Number(t.current_level) || 0,
    secondsRemainingInLevel: Number(t.level_seconds_remaining ?? t.seconds_remaining) || 0,
    nowMs,
  });
  if (!est.estimatedFinishIso) return '';
  try {
    const endClock = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || 'UTC',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(est.estimatedFinishIso));
    const hrs = Math.floor((est.estimatedMinutesRemaining || 0) / 60);
    const mins = (est.estimatedMinutesRemaining || 0) % 60;
    const dur = hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
    return `Est. End ${endClock} (${dur})`;
  } catch {
    return est.estimatedMinutesRemaining ? `~${est.estimatedMinutesRemaining}m left` : '';
  }
}

function buildMultiFlightSeriesGroups(tournaments = []) {
  const byId = new Map(tournaments.map((t) => [String(t.id), t]));
  const buckets = new Map();
  for (const t of tournaments) {
    if (!t?.id) continue;
    const key = t.schedule_group_id
      ? `grp:${t.schedule_group_id}`
      : (t.parent_tournament_id ? `parent:${t.parent_tournament_id}` : null);
    if (!key) continue;
    if (!buckets.has(key)) buckets.set(key, new Map());
    buckets.get(key).set(String(t.id), t);
    if (t.parent_tournament_id && byId.has(String(t.parent_tournament_id))) {
      buckets.get(key).set(String(t.parent_tournament_id), byId.get(String(t.parent_tournament_id)));
    }
  }
  const series = [];
  for (const [groupKey, map] of buckets.entries()) {
    const flights = Array.from(map.values());
    if (flights.length < 2) continue;
    flights.sort((a, b) => (Date.parse(a.scheduled_start) || 0) - (Date.parse(b.scheduled_start) || 0));
    const isDay2Row = (f) => (
      Number(f?.current_day) >= 2
      || Boolean(f?.settings?.is_day2_shell)
      || /day\s*2|final\s*day|restart/i.test(`${f?.flight_label || ''} ${f?.name || ''}`)
      || (!f?.parent_tournament_id && flights.some((c) => String(c.parent_tournament_id) === String(f?.id)))
    );
    const day2 = flights.find(isDay2Row) || null;
    const day1Flights = day2 ? flights.filter((f) => String(f.id) !== String(day2.id)) : flights;
    const sourceFlights = day1Flights.length > 0 ? day1Flights : flights;

    const seriesGuarantee = Math.max(
      ...flights.map((f) => Number(f.guaranteed_pool ?? f.guarantee ?? f.settings?.series_guaranteed_pool) || 0),
      0
    );
    const day1EntriesSum = sourceFlights.reduce((s, f) => s + (Number(f.total_entries ?? f.current_entries) || 0), 0);
    const combinedEntries = day1Flights.length > 0
      ? day1EntriesSum
      : Math.max(day1EntriesSum, Number(day2?.total_entries ?? day2?.current_entries) || 0);

    const day1CollectedPool = sourceFlights.reduce((s, f) => {
      const fActual = Number(f.actual_prizepool) || 0;
      if (fActual > 0) return s + fActual;
      const fEntries = Number(f.current_entries) || 0;
      const fBuyin = Math.max(0, (Number(f.buyin_amount) || 0) - (['bounty', 'pko', 'mystery_bounty'].includes(String(f.tournament_type || '').toLowerCase()) ? (Number(f.bounty_amount) || 0) : 0));
      const rawPool = Number(f.prize_pool) || 0;
      const fOwnGtd = Number(f.guaranteed_pool ?? f.guarantee) || 0;
      // Never sum a flight's inherited series guarantee across 3+ flights (prevents 4x guarantee inflation)
      if (rawPool > 0 && fOwnGtd > 0 && rawPool === fOwnGtd && fEntries * fBuyin < fOwnGtd) {
        return s + (fEntries * fBuyin);
      }
      return s + (rawPool > 0 ? rawPool : (fEntries * fBuyin));
    }, 0);
    const day2PinnedPool = Number(day2?.actual_prizepool || day2?.settings?.combined_prizepool) || 0;
    const combinedPrizePool = Math.max(day1CollectedPool, day2PinnedPool, seriesGuarantee);

    const baggedSurvivors = sourceFlights.reduce(
      (s, f) => s + (Number(f.bagged_count ?? f.players_remaining) || 0),
      0
    );
    const baseTitle = (day2?.name || flights[0]?.name || 'Multi-Flight Series')
      .replace(/\s*[-\u2013\u2014·]\s*(day\s*\d+[a-z]?|flight\s*[a-z0-9]+)$/i, '')
      .trim();
    series.push({
      key: groupKey,
      title: baseTitle || 'Multi-Flight Series',
      flights,
      day2Target: day2,
      combinedEntries,
      combinedPrizePool,
      seriesGuarantee,
      baggedSurvivors,
    });
  }
  return series;
}

/* ─── Inline styles ─────────────────────────────────────────── */
const S = {
  page: { minHeight: '100vh', background: '#040D18', color: '#F2F7FF', fontFamily: 'var(--font-inter), sans-serif' },
  panel: {
    background: 'var(--sd-navy)', boxShadow: 'var(--sd-panel-depth)', border: '1px solid #46627d', borderRadius: 14,
    transition: 'border-color 0.18s'
  },
  label: { fontSize: 12, fontWeight: 700, color: '#BDD0E2', textTransform: 'uppercase', letterSpacing: 0.8 },
  input: {
    width: '100%', boxSizing: 'border-box', background: '#132A42', border: '1px solid #3A5873',
    borderRadius: 10, padding: '10px 14px', color: '#F2F7FF', fontSize: 14, fontFamily: 'inherit'
  }
};

/* ─── Page ──────────────────────────────────────────────────── */
export default function CommanderTournamentsPage() {
  const toolSwitches = useTournamentToolSwitches();
  useEffect(() => { busEmit.sessionStart('commander-tournaments-index'); }, []);
  const router = useRouter();
  const { timeZone: venueTz, today: businessToday } = useBusinessDate();

  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [venue, setVenue] = useState(null);
  const [tournaments, setTournaments] = useState([]);
  // Only rendered after the signed staff session loads.
  const [now, setNow] = useState(Date.now);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [localTime, setLocalTime] = useState(false);
  const [compact, setCompact] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [potsModalOpen, setPotsModalOpen] = useState(false);
  const [seriesToolsOpen, setSeriesToolsOpen] = useState(false);
  const [multiFlightOpen, setMultiFlightOpen] = useState(false);
  const includeHistory = filter === 'cancelled' || filter === 'all';
  const [testData, setTestData] = useState('all');
  const tournamentRequest = useRef(0);
  const [formatFilter, setFormatFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showCreateModal, setShowCreate] = useState(false);
  const [page, setPage] = useState(1);

  // Clone modal state
  const [readinessId, setReadinessId] = useState(null);
  const readinessEvent = tournaments.find(event => event.id === readinessId);
  const [editSchedule, setEditSchedule] = useState(null);
  const [cloneModal, setCloneModal] = useState(null);
  const [practice, setPractice] = useState(false);
  const [copyDayOpen, setCopyDayOpen] = useState(false);
  const [cloneStart, setCloneStart] = useState('');
  const [cloneName, setCloneName] = useState('');
  const [cloneFlight, setCloneFlight] = useState('');
  const [cloneCount, setCloneCount] = useState(1);
  const [cloneInterval, setCloneInterval] = useState(7);
  const [cloning, setCloning] = useState(false);
  const cloningRef = useRef(false);

  const [savingTplId, setSavingTplId] = useState(null);
  const savingTplRef = useRef(false);
  const [seriesStripOpen, setSeriesStripOpen] = useState(true);
  const [expandedSeriesKeys, setExpandedSeriesKeys] = useState({});

  // Toast state + auto-dismiss
  const [toast, setToast] = useState(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  // Keep list state on this specific history entry. Returning from an event
  // restores the staff member's search and page, while a new visit starts fresh.
  const [listRestored, setListRestored] = useState(false);
  useEffect(() => {
    let view;
    try {
      view = JSON.parse(sessionStorage.getItem('commander_tournament_list_' + window.history.state?.key));
    } catch { /* Storage may be disabled. */ }
    if (view) {
      setFilter(Object.hasOwn(VIEWS, view.filter) ? view.filter : null);
      setFiltersOpen(Boolean(view.filtersOpen));
      setSelectedId(view.selectedId || null);
      setLocalTime(Boolean(view.localTime));
      setDetailsOpen(Boolean(view.detailsOpen));
      setReadinessId(view.readinessId || null);
      setTestData(['hide', 'only'].includes(view.testData) ? view.testData : 'all');
      setFormatFilter(view.formatFilter || 'all');
      setSearchQuery(typeof view.searchQuery === 'string' ? view.searchQuery : '');
      setPage(Number.isInteger(view.page) ? view.page : 1);
    }
    setListRestored(true);
  }, []);
  useEffect(() => {
    if (listRestored && router.pathname === '/commander/tournaments') {
      try {
        sessionStorage.setItem('commander_tournament_list_' + window.history.state?.key, JSON.stringify({ filter, testData, formatFilter, searchQuery, page, readinessId, selectedId, filtersOpen, localTime, detailsOpen }));
      } catch { /* The list remains usable with storage disabled. */ }
    }
  }, [listRestored, router.pathname, filter, testData, formatFilter, searchQuery, page, readinessId, selectedId, filtersOpen, localTime, detailsOpen]);

  /* ─── Init staff session ─── */
  useEffect(() => {
    const raw = getStaffSession();
    if (!raw) { router.push('/commander/login').catch(() => {}); return; }
    try {
      const s = JSON.parse(raw);
      if (!s.venue_id) { router.push('/commander/login').catch(() => {}); return; }
      setStaff(s);
      setVenueId(s.venue_id);
      if (s.venue_name) setVenue({ id: s.venue_id, name: s.venue_name });
    } catch {
      router.push('/commander/login').catch(() => {});
    }
  }, [router]);

  /* ─── Fetch all venue tournaments (unfiltered so KPI counters are always exact) ─── */
  const fetchTournaments = useCallback(async (showRefreshing = false, signal = undefined) => {
    if (!venueId) return;
    const request = ++tournamentRequest.current;
    if (showRefreshing) setRefreshing(true);
    try {
      const params = new URLSearchParams({ venue_id: String(venueId), view: 'manager' });
      if (includeHistory) params.set('history', '1');
      if (testData !== 'all') params.set('test_data', testData);
      const rows = [];
      for (;;) {
        const res = await commanderFetch('/api/commander/tournaments?' + params, signal ? { signal } : {});
        const json = await readJson(res);
        if (signal?.aborted || request !== tournamentRequest.current) return;
        const data = apiData(json);
        if (apiFailed(res, json) || !Array.isArray(data.tournaments)) {
          setLoadError(extractError(json, 'Could Not Load Tournaments'));
          return;
        }
        rows.push(...data.tournaments.filter(t => t?.id));
        if (!data.next_cursor) break;
        if (typeof data.next_cursor !== 'string' || data.next_cursor <= (params.get('after') || '')) {
          throw new Error('Invalid Tournament Cursor');
        }
        params.set('after', data.next_cursor);
      }
      setLoadError(null);
      setTournaments(rows);
      setNow(Date.now());
    } catch (err) {
      if (err?.name === 'AbortError' || request !== tournamentRequest.current) return;
      console.warn('Fetch tournaments:', err);
      setLoadError('Could Not Load Tournaments');
    } finally {
      if (request === tournamentRequest.current && !signal?.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [venueId, testData, includeHistory]);

  useEffect(() => {
    if (!venueId) return;
    const c = new AbortController();
    setLoading(true);
    fetchTournaments(false, c.signal);
    return () => c.abort();
  }, [venueId, fetchTournaments]);

  /* ─── Real-time sync (never pass entity string as signal/boolean!) ─── */
  useCommanderSync(venueId, () => { fetchTournaments(false); }, { entities: ['tournaments'] });

  const { lists, initial, nextChange } = useMemo(
    () => tournamentGroups(tournaments, now, venueTz || 'UTC'), [tournaments, now, venueTz]
  );
  const multiFlightSeries = useMemo(() => buildMultiFlightSeriesGroups(tournaments), [tournaments]);
  // Reclassify locally at the next start, venue midnight or rolling expiry.
  useEffect(() => {
    const advance = () => setNow(Date.now());
    const timer = setTimeout(advance, Math.max(1, nextChange - Date.now()));
    document.addEventListener('visibilitychange', advance);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', advance); };
  }, [nextChange]);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 720px)');
    const resize = () => { setCompact(media.matches); setDetailsOpen(false); };
    setCompact(media.matches);
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  }, []);

  const view = filter || initial;
  const results = useMemo(() => filterSchedule(lists[view], formatFilter, searchQuery), [lists, view, formatFilter, searchQuery]);
  const totalPages = Math.ceil(results.length / ITEMS_PER_PAGE);
  const currentPage = Math.max(1, Math.min(page, totalPages));
  const paginated = results.slice((currentPage - 1) * ITEMS_PER_PAGE, currentPage * ITEMS_PER_PAGE);
  useEffect(() => {
    if (!loading && !loadError && page !== currentPage) setPage(currentPage);
  }, [currentPage, page, loading, loadError]);
  const selected = paginated.find(t => t.id === selectedId) || paginated[0];
  const choose = (key) => {
    setFilter(key);
    setPage(1);
    setSelectedId(null);
    setDetailsOpen(false);
  };
  const reset = () => {
    setFormatFilter('all');
    setSearchQuery('');
    setTestData('all');
    choose(null);
  };
  const activeFilters = Number(formatFilter !== 'all') + Number(testData !== 'all');
  const zone = localTime ? Intl.DateTimeFormat().resolvedOptions().timeZone : venueTz || 'UTC';
  const timeFormat = useMemo(() => new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hour: 'numeric', minute: '2-digit',
  }), [zone]);
  const timeOf = t => Number.isFinite(Date.parse(t.scheduled_start)) ? timeFormat.format(new Date(t.scheduled_start)) : 'TBD';
  const showDate = view !== 'today' || localTime;
  const dateOf = t => showDate ? formatDate(t.scheduled_start, zone) : '';

  const details = selected && (
    <EventDetails key={selected.id} t={selected} start={timeOf(selected)} date={dateOf(selected)} venueTz={venueTz}
      finishBadge={toolSwitches.isOn('finish_eta') ? projectedFinishLabel(selected, now, zone) : null}
      canDirect={isTournamentDirector(staff)} saving={Boolean(savingTplId)}
      onClose={compact ? () => setDetailsOpen(false) : null}
      onReady={() => { setDetailsOpen(false); setReadinessId(selected.id); }}
      onOpen={() => router.push('/commander/td/' + selected.id)}
      onSchedule={() => { setDetailsOpen(false); setEditSchedule(selected); }}
      onClone={() => { setDetailsOpen(false); openCloneModal(selected); }}
      onSave={() => { setDetailsOpen(false); saveAsTemplate(selected); }} />
  );

  /* ─── Clone handlers ─── */
  const openCloneModal = (t) => {
    setCloneStart(nextVenueLocalStart(t?.scheduled_start, venueTz));
    setCloneName('');
    setCloneFlight('');
    setCloneCount(1);
    setCloneInterval(7);
    setCloneModal(t);
  };

  const submitClone = async () => {
    if (!cloneModal || !cloneStart || cloning || cloningRef.current) return;
    const start = parseVenueLocalStart(cloneStart, venueTz);
    if (!start) {
      setToast({ type: 'error', text: 'Enter A Valid Start Date And Time At The Venue.' });
      return;
    }
    cloningRef.current = true;
    setCloning(true);
    try {
      const body = {
        scheduled_start: start.toISOString(),
        count: cloneCount,
        interval_days: cloneInterval
      };
      if (cloneName.trim()) body.name = cloneName.trim();
      if (cloneModal.is_multi_day && cloneFlight.trim()) body.flight_label = cloneFlight.trim();
      const res = await commanderFetch(`/api/commander/tournaments/${cloneModal.id}/clone`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const json = await readJson(res);
      if (!apiFailed(res, json)) {
        const d = apiData(json);
        const made = asArray(d.tournaments).length || cloneCount;
        setToast({ type: 'success', text: d.message || `${made} Tournament${made === 1 ? '' : 's'} Created.` });
        setCloneModal(null);
        broadcastChange('tournaments');
        fetchTournaments(true);
      } else {
        setToast({ type: 'error', text: extractError(json, 'Clone Failed.') });
      }
    } catch (err) {
      console.warn('Clone error:', err);
      setToast({ type: 'error', text: 'Clone Failed. Please Try Again.' });
    } finally {
      cloningRef.current = false;
      setCloning(false);
    }
  };

  /* ─── Save existing tournament as reusable venue template ─── */
  const saveAsTemplate = async (t) => {
    if (!t?.id || savingTplId || savingTplRef.current) return;
    savingTplRef.current = true;
    setSavingTplId(t.id);
    try {
      const res = await commanderFetch('/api/commander/tournaments/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from_tournament_id: t.id, name: `${t.name || 'Tournament'} Template` })
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', text: extractError(json, 'Failed To Save Template.') });
      } else {
        setToast({ type: 'success', text: `Saved "${t.name || 'Tournament'}" As A Venue Template.` });
      }
    } catch (err) {
      console.warn('Save template error:', err);
      setToast({ type: 'error', text: 'Failed To Save Template.' });
    } finally {
      savingTplRef.current = false;
      setSavingTplId(null);
    }
  };

  /* ─── Loading state (always wrapped in CommanderLayout!) ─── */
  if (!staff || loading) {
    return (
      <CommanderLayout title={`Tournaments | ${venue?.name || 'Commander'}`} backHref="/commander/dashboard?card=tournaments">
        <SEOHead title="Commander - Tournaments" description="Club Commander Tournament Management" noindex={true} />
        <main style={{ ...S.page, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Loader2 size={36} style={{ color: '#F2F7FF', animation: 'spin 1s linear infinite' }} />
        </main>
        <InlineStyle css={`@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`} />
      </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title={`Tournaments | ${venue?.name || 'Commander'}`} backHref="/commander/dashboard?card=tournaments">
      <SEOHead title="Commander - Tournaments" description="Club Commander Tournament Management" noindex={true} />
      <main className={styles.manager}>
        <PageHelp title="Tournaments"
          summary="Select A Tournament To See Details And Open Director. The Upcoming Total Includes All Future Starts. Use Filters For Formats, Test Data And History." />
        <div data-page-bar="" className={styles.actions}>
          <SatinButton onClick={() => fetchTournaments(true)} disabled={refreshing} aria-label="Refresh Tournaments">
            <RefreshCw size={17} style={{ animation: refreshing ? 'spin 1s linear infinite' : 'none' }} /> Refresh
          </SatinButton>
          <SatinButton onClick={() => router.push('/commander/tournament-settings')}><LayoutGrid size={17} /> From Template</SatinButton>
          {isTournamentDirector(staff) && <SatinButton aria-pressed={practice} onClick={() => setPractice(v=>!v)}>Tournament Simulation</SatinButton>}
          <SatinButton onClick={() => setCopyDayOpen(true)}><Copy size={16} /> Copy A Day</SatinButton>
          <SatinButton onClick={() => setPotsModalOpen(true)} data-testid="open-pots-last-call-btn"><Trophy size={16} /> POTS &amp; Last Call</SatinButton>
          <SatinButton onClick={() => setSeriesToolsOpen(true)} data-testid="open-wave6-series-tools-btn"><Calendar size={16} /> Calendar &amp; Embed</SatinButton>
          {isTournamentDirector(staff) && (
            <SatinButton onClick={() => setMultiFlightOpen(true)} data-testid="open-multi-flight-wizard-btn" className="min-h-[44px] px-3">
              <Layers size={16} /> Multi-Flight Series
            </SatinButton>
          )}
          <SatinButton variant="primary" onClick={() => setShowCreate(true)}><Plus size={19} /> Create</SatinButton>
          <SatinButton onClick={() => router.push('/commander/tournament-controls')}
            aria-label="Tournament Director, Open Director" className={styles.director}>
            <PokerToolArtwork feature={{ art: 'tournament-controls', href: '/commander/tournament-controls' }} className={styles.directorArt} />
            Open Director
          </SatinButton>
        </div>

        {practice && isTournamentDirector(staff) && <PracticeField />}
        {loadError && <LoadError message={loadError} onRetry={() => fetchTournaments(true)} />}
        {!loadError && <UnfinishedEventsBanner tournaments={tournaments} nowMs={now} onOpen={id => router.push('/commander/td/' + id)} />}
        {!loadError && (
          <Wave4FestivalComplianceModals
            mode="festival-hub"
            tournaments={tournaments}
            venueId={venueId}
            venueName={venue?.name || 'Club Commander'}
            venueTz={venueTz}
            sandboxAction="launch_sandbox_drill"
            onToast={setToast}
            onDrillLaunched={(created) => {
              broadcastChange('tournaments');
              if (created?.id) {
                router.push('/commander/td/' + created.id);
                return;
              }
              fetchTournaments(true);
            }}
          />
        )}
        <Wave5GovernanceModals
          mode="tournaments-dialog"
          potsOpen={potsModalOpen}
          onClosePots={() => setPotsModalOpen(false)}
          onToast={setToast}
        />
        <Wave6SeriesToolsModal
          open={seriesToolsOpen}
          onClose={() => setSeriesToolsOpen(false)}
          tournaments={tournaments}
          venueId={venueId}
          venueName={venue?.name || 'Club Commander'}
          onToast={setToast}
          onSeriesMutated={() => {
            fetchTournaments(true);
            broadcastChange?.('tournaments');
          }}
        />

        {!loadError && (
          <div style={{ marginBottom: 14 }}>
            <SeriesOverlaySimulatorPanel
              venueId={venueId}
              tournaments={tournaments}
              onNotify={setToast}
            />
          </div>
        )}

        {!loadError && multiFlightSeries.length > 0 && (
          <section
            aria-label="Multi-Flight Series"
            style={{
              background: '#0D192E',
              border: '1px solid #1E3A5F',
              borderRadius: 14,
              padding: '12px 14px',
              marginBottom: 14,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Layers size={17} style={{ color: '#F2F7FF' }} />
                <strong style={{ fontSize: 13, letterSpacing: 0.4, textTransform: 'uppercase', color: '#F2F7FF' }}>
                  Multi-Flight Series ({multiFlightSeries.length})
                </strong>
              </div>
              <SatinButton size="sm" onClick={() => setSeriesStripOpen(v => !v)} aria-expanded={seriesStripOpen}>
                {seriesStripOpen ? <><ChevronUp size={15} /> Collapse</> : <><ChevronDown size={15} /> Expand</>}
              </SatinButton>
            </div>
            {seriesStripOpen && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 290px), 1fr))', gap: 10, marginTop: 12 }}>
                {multiFlightSeries.map((ser) => {
                  const isOpen = Boolean(expandedSeriesKeys[ser.key]);
                  const overlay = ser.seriesGuarantee > 0 ? Math.max(0, ser.seriesGuarantee - ser.combinedPrizePool) : 0;
                  return (
                    <div
                      key={ser.key}
                      style={{
                        minWidth: 0,
                        background: '#132240',
                        border: '1px solid #1E3A5F',
                        borderRadius: 12,
                        padding: 12,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {ser.title}
                          </div>
                          <div style={{ fontSize: 12, color: '#A9BDD1' }}>{ser.flights.length} Linked Flights</div>
                        </div>
                        <SatinButton
                          size="sm"
                          onClick={() => setExpandedSeriesKeys(prev => ({ ...prev, [ser.key]: !prev[ser.key] }))}
                          aria-expanded={isOpen}
                        >
                          {isOpen ? 'Hide Flights' : 'Flights'}
                        </SatinButton>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                        <div style={{ background: '#0A1829', borderRadius: 8, padding: '6px 8px' }}>
                          <div style={{ fontSize: 10, color: '#A9BDD1', textTransform: 'uppercase' }}>Entries</div>
                          <div style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF' }}>{ser.combinedEntries.toLocaleString()}</div>
                        </div>
                        <div style={{ background: '#0A1829', borderRadius: 8, padding: '6px 8px' }}>
                          <div style={{ fontSize: 10, color: '#A9BDD1', textTransform: 'uppercase' }}>Pool / GTD</div>
                          <div style={{ fontSize: 13, fontWeight: 700, color: overlay > 0 ? '#EF4444' : '#F2F7FF' }}>
                            ${ser.combinedPrizePool.toLocaleString()}{ser.seriesGuarantee > 0 ? ` / $${ser.seriesGuarantee.toLocaleString()}` : ''}
                          </div>
                        </div>
                        <div style={{ background: '#0A1829', borderRadius: 8, padding: '6px 8px' }}>
                          <div style={{ fontSize: 10, color: '#A9BDD1', textTransform: 'uppercase' }}>Bagged</div>
                          <div style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF' }}>{ser.baggedSurvivors.toLocaleString()}</div>
                        </div>
                      </div>
                      {isOpen && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          {ser.flights.map((fl) => (
                            <SatinButton
                              key={fl.id}
                              size="sm"
                              onClick={() => router.push(`/commander/td/${fl.id}`)}
                            >
                              {flight(fl) || fl.name} ({fl.total_entries ?? fl.current_entries ?? 0})
                            </SatinButton>
                          ))}
                        </div>
                      )}
                      {ser.day2Target?.id && (
                        <SatinButton
                          variant="primary"
                          size="sm"
                          onClick={() => router.push(`/commander/td/${ser.day2Target.id}/tables?merge=1`)}
                        >
                          Jump To Day 2 / Flight Merge <ArrowRight size={14} />
                        </SatinButton>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {!loadError && lists.in_progress?.length > 0 && (
          <div
            data-testid="live-tournament-quick-launch"
            className="mb-3 rounded-xl border border-[#1054AE]/50 bg-[#0A1829] p-3 flex flex-wrap items-center justify-between gap-3"
          >
            <div className="min-w-0">
              <div className="text-xs font-bold uppercase tracking-wider text-[#BDD0E2]">Live Clock Running Now</div>
              <div className="text-sm font-extrabold text-[#F2F7FF] truncate">{lists.in_progress[0].name}</div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <SatinButton
                variant="primary"
                size="sm"
                onClick={() => router.push(`/commander/td/${lists.in_progress[0].id}`)}
                className="min-h-[44px] px-3.5 text-xs font-bold"
              >
                Live TD Console
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => router.push(`/commander/tournaments/${lists.in_progress[0].id}/clock-display`)}
                className="min-h-[44px] px-3.5 text-xs font-bold"
              >
                Wall Clock TV
              </SatinButton>
            </div>
          </div>
        )}

        <div className={styles.metrics}>
          {METRICS.map(([key, label, hint]) => (
            <CommanderMetricCard as="button" type="button" key={key} className={styles.metric}
              value={loadError ? '?' : lists[key].length} label={<><b>{label}</b><small>{hint}</small></>}
              aria-pressed={view === key} onClick={() => choose(key)} />
          ))}
        </div>

        <div className={styles.categories} role="group" aria-label="Tournament Groups">
          {CATEGORIES.map(([key, label, hint, art]) => (
            <SatinButton className={styles.category} key={key} pressed={view === key} onClick={() => choose(key)}>
              <img src={scene(art)} alt="" draggable={false} />
              <b>{label}</b><strong>{loadError ? '?' : lists[key].length}</strong><small>{hint}</small>
            </SatinButton>
          ))}
        </div>

        <div className={styles.find}>
          <div className={styles.search}>
            <Search size={20} aria-hidden="true" />
            <input data-bare-input="" type="search" value={searchQuery} placeholder="Search Tournaments"
              aria-label="Search Tournaments By Name, Flight Or Format"
              onChange={e => { setSearchQuery(e.target.value); setPage(1); setSelectedId(null); }} />
          </div>
          <SatinButton aria-expanded={filtersOpen} pressed={filtersOpen || activeFilters > 0} onClick={() => setFiltersOpen(!filtersOpen)}>
            <SlidersHorizontal size={17} /> Filters{activeFilters > 0 && ' (' + activeFilters + ')'}
          </SatinButton>
        </div>
        {filtersOpen && (
          <div className={styles.filters}>
            <select aria-label="Tournament Group" value={view} onChange={e => choose(e.target.value)}>
              {Object.entries(VIEWS).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
            </select>
            <select aria-label="Tournament Format" value={formatFilter} onChange={e => { setFormatFilter(e.target.value); setPage(1); setSelectedId(null); }}>
              {FORMAT_FILTERS.map(({ value, label }) => <option value={value} key={value}>{label}</option>)}
            </select>
            <TestDataFilter value={testData} onChange={value => { setTestData(value); setPage(1); setSelectedId(null); }} />
            <SatinButton onClick={reset}>Reset</SatinButton>
          </div>
        )}

        <div className={styles.section}>
          <div>
            <h2>{VIEWS[view]}</h2>
            {view === 'today' && <span>{formatDate(now, venueTz)}</span>}
          </div>
          <label className={styles.zone}>
            <select aria-label="Display Time Zone" value={localTime ? 'local' : 'venue'} onChange={e => setLocalTime(e.target.value === 'local')}>
              <option value="venue">Venue Time ({zoneLabel(venueTz || 'UTC')})</option>
              <option value="local">Local Time ({zoneLabel(Intl.DateTimeFormat().resolvedOptions().timeZone)})</option>
            </select>
            <ChevronDown size={17} aria-hidden="true" />
          </label>
        </div>
        {!loadError && (selected ? (
          <div className={styles.split}>
            <div className={styles.left}>
              <div className={styles.schedule}>
                <div className={styles.columns}><span>Start</span><span>Tournament</span><span>Prize Pool</span></div>
                {paginated.map(t => {
                  const finishBadge = toolSwitches.isOn('finish_eta') ? projectedFinishLabel(t, now, zone) : null;
                  return (
                    <SatinButton key={t.id} data-tournament-card="" className={styles.row}
                      pressed={selected.id === t.id} aria-haspopup={compact ? 'dialog' : undefined}
                      onClick={() => { setSelectedId(t.id); setFilter(view); setDetailsOpen(compact); }}>
                      <time title={tournamentStartLabel(t.scheduled_start, venueTz)} dateTime={t.scheduled_start || undefined}>
                        {dateOf(t) && <small>{dateOf(t)}</small>}{timeOf(t)}
                      </time>
                      <span className={styles.event}>
                        <b>{t.name}{flight(t) && ' · ' + flight(t)}</b>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span>{STATUS[t.status] || t.status}</span>
                          {finishBadge && (
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                fontSize: 11,
                                fontWeight: 700,
                                color: '#F2F7FF',
                                background: '#1054AE',
                                borderRadius: 999,
                                padding: '2px 8px',
                              }}
                            >
                              <Clock size={11} /> {finishBadge}
                            </span>
                          )}
                        </span>
                      </span>
                      <strong>{poolText(t)}</strong>
                    </SatinButton>
                  );
                })}
              </div>
              <Pagination className="mt-4" currentPage={currentPage} totalPages={totalPages}
                onPageChange={n => { setPage(n); setSelectedId(null); setDetailsOpen(false); }} />
            </div>
            {compact ? (
              <SatinDialog id="tournament-manager-details" open={detailsOpen && selectedId === selected.id} label="Tournament Details"
                sheetClassName={styles.sheet} onDismiss={() => setDetailsOpen(false)}>
                {details}
              </SatinDialog>
            ) : <aside className={styles.inspector} aria-label="Tournament Details">{details}</aside>}
          </div>
        ) : (
          <div className={styles.empty}>
            <h2>{searchQuery.trim() || activeFilters ? 'No Matching Tournaments'
              : view === 'current_future' ? 'No Active Or Upcoming Tournaments' : 'No Events In This Group'}</h2>
            {(searchQuery.trim() || activeFilters > 0) && <SatinButton onClick={reset}>Clear Filters</SatinButton>}
            {view === 'current_future' && lists.completed.length > 0 && <SatinButton onClick={() => choose('completed')}>View Completed</SatinButton>}
            <SatinButton variant="primary" onClick={() => setShowCreate(true)}><Plus size={16} /> Create Tournament</SatinButton>
          </div>
        ))}
      </main>

      <InlineStyle css={`
        @keyframes spin  { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        @keyframes pulse { 0%,100% { opacity:1; } 50% { opacity:0.45; } }
      `} />

      {readinessEvent && String(readinessEvent.venue_id) === String(venueId) && (
        <TournamentReadiness event={readinessEvent} onClose={() => setReadinessId(null)} />
      )}
      {editSchedule && String(editSchedule.venue_id) === String(venueId) && (
        <TournamentScheduleDialog event={editSchedule} zone={venueTz} onClose={() => setEditSchedule(null)}
          onDone={count => { setEditSchedule(null); fetchTournaments(true); broadcastChange('tournaments'); setToast({ type: 'success', text: `Updated ${count} Event(s).` }); }} />
      )}
      {showCreateModal && (
        <CreateTournamentModal
          isOpen={showCreateModal}
          onClose={() => setShowCreate(false)}
          onSubmit={(created, meta) => {
            if (meta?.tableWarning) {
              setToast({ type: 'error', text: meta.tableWarning });
              fetchTournaments(true);
              return;
            }
            if (created?.id) {
              router.push(`/commander/td/${created.id}`);
              return;
            }
            fetchTournaments(true);
          }}
          venueId={venueId}
        />
      )}

      {copyDayOpen && (
        <CopyDayModal
          today={businessToday}
          onClose={() => setCopyDayOpen(false)}
          onDone={(text) => {
            setCopyDayOpen(false);
            setToast({ type: 'success', text });
            broadcastChange('tournaments');
            fetchTournaments(true);
          }}
        />
      )}

      {multiFlightOpen && (
        <MultiFlightSeriesModal
          open={multiFlightOpen}
          onClose={() => setMultiFlightOpen(false)}
          venueId={venueId}
          onCreated={() => {
            fetchTournaments(true);
            broadcastChange('tournaments');
            setToast({ type: 'success', text: 'Multi-Flight Series Created.' });
          }}
        />
      )}

      {/* ── Clone Tournament Modal ── */}
      {cloneModal && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 50, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
          onClick={() => !cloning && setCloneModal(null)}
        >
          <div style={{ ...S.panel, width: '100%', maxWidth: 420, padding: 20 }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{ width: 36, height: 36, borderRadius: 10, background: 'rgba(16, 84, 174,0.12)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <Copy size={17} style={{ color: '#F2F7FF' }} />
                </div>
                <h2 style={{ fontSize: 16, fontWeight: 800, color: '#F2F7FF', margin: 0 }}>Clone Tournament</h2>
              </div>
              <SatinButton variant="secondary"
                onClick={() => !cloning && setCloneModal(null)}
                aria-label="Close Clone Modal"
                className="w-11 h-11 min-h-0 sm:w-[34px] sm:h-[34px] flex-shrink-0"
              >
                <X size={16} style={{ color: '#BDD0E2' }} />
              </SatinButton>
            </div>
            <p style={{ fontSize: 12, color: '#9FB3C8', margin: '0 0 16px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              Copies The Full Setup Of {cloneModal.name || 'This Tournament'}
            </p>

            <label htmlFor="manager-clone-start" style={{ ...S.label, display: 'block', marginBottom: 6 }}>New Start Date And Time ({venueTz})</label>
            <input
              id="manager-clone-start"
              type="datetime-local"
              value={cloneStart}
              onChange={e => setCloneStart(e.target.value)}
              style={{ ...S.input, marginBottom: 14, colorScheme: 'dark' }}
            />

            <label style={{ ...S.label, display: 'block', marginBottom: 6 }}>Name (Optional)</label>
            <input
              type="text"
              value={cloneName}
              onChange={e => setCloneName(e.target.value)}
              placeholder={cloneModal.name || 'Same As Original'}
              style={{ ...S.input, marginBottom: 14 }}
            />

            {cloneModal.is_multi_day && (
              <>
                <label style={{ ...S.label, display: 'block', marginBottom: 6 }}>Flight Label (Optional)</label>
                <input
                  type="text"
                  aria-label="Flight Label For The Copy"
                  value={cloneFlight}
                  onChange={e => setCloneFlight(e.target.value)}
                  placeholder={cloneModal.flight_label || 'Day 1B'}
                  style={{ ...S.input, marginBottom: 14 }}
                />
              </>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 18 }}>
              <div>
                <label style={{ ...S.label, display: 'block', marginBottom: 6 }}>Occurrences</label>
                <select
                  value={cloneCount}
                  onChange={e => setCloneCount(Number(e.target.value) || 1)}
                  style={S.input}
                >
                  {Array.from({ length: 12 }, (_, i) => i + 1).map(c => (
                    <option key={c} value={c}>{c === 1 ? '1 Event' : `${c} Events`}</option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ ...S.label, display: 'block', marginBottom: 6 }}>Cadence</label>
                <select
                  value={cloneInterval}
                  onChange={e => setCloneInterval(Number(e.target.value) || 7)}
                  disabled={cloneCount <= 1}
                  style={{ ...S.input, opacity: cloneCount <= 1 ? 0.5 : 1 }}
                >
                  {RECURRENCE_INTERVALS.map(r => (
                    <option key={r.value} value={r.value}>{r.label}</option>
                  ))}
                </select>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 10 }}>
              <SatinButton variant="secondary" onClick={() => setCloneModal(null)} disabled={cloning}
                style={{ flex: 1, padding: '12px 0', color: '#F2F7FF', fontSize: 14, fontWeight: 700 }}>
                Cancel
              </SatinButton>
              <SatinButton variant="primary" onClick={submitClone} disabled={cloning || !cloneStart}
                style={{ flex: 1, padding: '12px 0', color: '#fff', fontSize: 14, fontWeight: 700, opacity: cloning || !cloneStart ? 0.6 : 1, gap: 6 }}>
                {cloning ? <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} /> : <Copy size={15} />}
                {cloning ? 'Cloning...' : cloneCount > 1 ? `Create ${cloneCount} Events` : 'Clone'}
              </SatinButton>
            </div>
          </div>
        </div>
      )}

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', top: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#1054AE' : '#DC2626',
          color: '#fff', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'center', gap: 8,
          maxWidth: 360,
        }}>
          <span>{toast.text}</span>
          <button
            onClick={() => setToast(null)}
            aria-label="Dismiss Notification"
            style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8 }}
          >
            ×
          </button>
        </div>
      )}
    </CommanderLayout>
  );
}
