/**
 * Commander Tournament Management Page
 * List, create, launch from venue templates, clone recurring schedules, and manage tournaments
 * SmarterPoker Dark theme • Club Commander standard
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../../src/components/seo/SEOHead';
import {
  Plus, Trophy, Clock, Users, DollarSign, Calendar, Play, ChevronRight,
  Filter, Loader2, RefreshCw, Sliders, Copy, X, Search, Bookmark, Layers, Sparkles
} from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import CreateTournamentModal from '../../../src/components/commander/modals/CreateTournamentModal';
import Pagination from '../../../src/components/commander/shared/Pagination';
import LoadError from '../../../src/components/commander/shared/LoadError';
import { useCommanderSync, broadcastChange } from '../../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffSession } from '../../../src/lib/commander/clientAuth';
import TestDataFilter from '../../../src/components/commander/shared/TestDataFilter';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import PageHelp from '../../../src/components/commander/shared/PageHelp';
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import { apiData, asArray, apiFailed, readJson } from '../../../src/lib/commander/apiShape';
import { businessDateKey, toDateTimeLocalValue } from '../../../src/lib/commander/businessDate';
import { useBusinessDate } from '../../../src/hooks/useVenueTimeZone';
import dynamic from 'next/dynamic';
import { isTournamentDirector } from '../../../src/lib/commander/tournamentRoles';
import { tournamentStartLabel } from '../../../src/lib/commander/tournamentSchedule';
const TournamentScheduleDialog = dynamic(() => import('../../../src/components/commander/tournaments/TournamentScheduleDialog'), { ssr: false });

// 2026-12-07 QA sweep: only a bounty or PKO event carves a bounty out of the
// buy-in (bountyPortionPerEntry in payout.js). A rebuy event launched with a
// "$25 Bounty" showed it on its card but never collected or paid it.
export function isBountyFormat(type) {
  const t = String(type || '').toLowerCase();
  return t === 'bounty' || t === 'pko';
}

const UnfinishedEventsBanner = dynamic(() => import('../../../src/components/commander/tournaments/UnfinishedEventsBanner'), { ssr: false });
const CopyDayModal = dynamic(() => import('../../../src/components/commander/tournaments/CopyDayModal'), { ssr: false });

/* ─── Status Config ─────────────────────────────────────────── */
const STATUS_CONFIG = {
  scheduled: { color: '#BDD0E2', bg: 'rgba(159,179,200,0.14)', label: 'Scheduled' },
  registration: { color: '#1981EC', bg: 'rgba(25, 129, 236,0.12)', label: 'Registration' },
  registering: { color: '#1981EC', bg: 'rgba(25, 129, 236,0.12)', label: 'Registration' },
  running: { color: '#31A24C', bg: 'rgba(49,162,76,0.12)', label: 'Running' },
  paused: { color: '#22D3EE', bg: 'rgba(34, 211, 238,0.12)', label: 'Paused' },
  break: { color: '#22D3EE', bg: 'rgba(34, 211, 238,0.12)', label: 'On Break' },
  hand_for_hand: { color: '#EF4444', bg: 'rgba(239,68,68,0.14)', label: 'Hand-For-Hand' },
  final_table: { color: '#1981EC', bg: 'rgba(25, 129, 236,0.12)', label: 'Final Table' },
  completed: { color: '#BDD0E2', bg: 'rgba(159,179,200,0.10)', label: 'Completed' },
  cancelled: { color: '#EF4444', bg: 'rgba(239,68,68,0.10)', label: 'Cancelled' }
};

const ACTIVE_STATUSES = ['running', 'paused', 'break', 'hand_for_hand', 'final_table'];
const UPCOMING_STATUSES = ['scheduled', 'registration', 'registering'];
const COMPLETED_STATUSES = ['completed', 'cancelled'];

const FILTER_OPTIONS = [
  { value: 'current_future', label: 'Current & Future' },
  { value: 'all', label: 'All' },
  { value: 'upcoming', label: 'Upcoming' },
  { value: 'active', label: 'Active' },
  { value: 'completed', label: 'Completed' },
  { value: 'cancelled', label: 'Cancelled' },
];

const FORMAT_FILTERS = [
  { value: 'all', label: 'All Formats' },
  { value: 'freezeout', label: 'Freezeout' },
  { value: 'rebuy', label: 'Rebuy' },
  { value: 'bounty', label: 'Bounty' },
  { value: 'pko', label: 'PKO' },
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

function formatDate(dateStr, timeZone) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return '';
  const opts = { weekday: 'short', month: 'short', day: 'numeric' };
  if (timeZone) opts.timeZone = timeZone;
  return d.toLocaleDateString('en-US', opts);
}

function formatBuyinSummary(t) {
  const buyin = Number(t?.buyin_amount);
  const fee = Number(t?.buyin_fee) || 0;
  if (!Number.isFinite(buyin)) return '';
  if (buyin === 0 && fee === 0) return 'Freeroll';
  if (buyin === 0 && fee > 0) return `Freeroll +$${fee}`;
  return fee > 0 ? `$${buyin}+$${fee}` : `$${buyin}`;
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

/* ─── Inline styles ─────────────────────────────────────────── */
const S = {
  page: { minHeight: '100vh', background: '#040D18', color: '#F2F7FF', fontFamily: 'var(--font-inter), sans-serif' },
  panel: {
    background: '#0A1829', border: '1px solid #2A4560', borderRadius: 14,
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
  useEffect(() => { busEmit.sessionStart('commander-tournaments-index'); }, []);
  const router = useRouter();
  const { timeZone: venueTz, today: businessToday } = useBusinessDate();

  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [venue, setVenue] = useState(null);
  const [tournaments, setTournaments] = useState([]);
  // Set after mount so the server and first client render agree.
  const [bannerNow, setBannerNow] = useState(0);
  useEffect(() => { setBannerNow(Date.now()); }, [tournaments]);
  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState('current_future');
  const [testData, setTestData] = useState('all');
  const tournamentRequest = useRef(0);
  const [formatFilter, setFormatFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showCreateModal, setShowCreate] = useState(false);
  const [page, setPage] = useState(1);

  // Clone modal state
  const [editSchedule, setEditSchedule] = useState(null);
  const [cloneModal, setCloneModal] = useState(null);
  const [copyDayOpen, setCopyDayOpen] = useState(false);
  const [cloneStart, setCloneStart] = useState('');
  const [cloneName, setCloneName] = useState('');
  const [cloneFlight, setCloneFlight] = useState('');
  const [cloneCount, setCloneCount] = useState(1);
  const [cloneInterval, setCloneInterval] = useState(7);
  const [cloning, setCloning] = useState(false);

  // Quick-Launch From Venue Template modal state (P1-01)
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [selectedTplId, setSelectedTplId] = useState('');
  const [tplLaunchForm, setTplLaunchForm] = useState({
    name: '',
    scheduled_start: '',
    buyin_amount: '0',
    buyin_fee: '0',
    bounty_amount: '',
    is_multi_day: false,
    total_days: '2',
    day_number: '1',
    flight_label: '',
    parent_tournament_id: '',
    bag_and_tag_level: '',
  });
  const [launchingTpl, setLaunchingTpl] = useState(false);
  const [savingTplId, setSavingTplId] = useState(null);

  // Toast state + auto-dismiss
  const [toast, setToast] = useState(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => { setPage(1); }, [filter, formatFilter, searchQuery]);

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
      const params = new URLSearchParams({ venue_id: String(venueId), limit: '250', sort: 'desc' });
      if (testData !== 'all') params.set('test_data', testData);
      const res = await commanderFetch(`/api/commander/tournaments?${params}`, signal ? { signal } : {});
      const json = await readJson(res);
      if (signal?.aborted || request !== tournamentRequest.current) return;
      if (apiFailed(res, json)) {
        setLoadError(extractError(json, 'Could Not Load Tournaments'));
        return;
      }
      setLoadError(null);
      setTournaments(asArray(apiData(json).tournaments));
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
  }, [venueId, testData]);

  /* ─── Fetch saved venue templates ─── */
  const fetchTemplates = useCallback(async (signal = undefined) => {
    if (!venueId) return;
    try {
      const res = await commanderFetch(`/api/commander/tournaments/templates?venue_id=${encodeURIComponent(venueId)}`, signal ? { signal } : {});
      const json = await readJson(res);
      if (!apiFailed(res, json)) {
        setTemplates(asArray(apiData(json).templates));
      }
    } catch (err) {
      if (err?.name !== 'AbortError') console.warn('Fetch templates:', err);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return;
    const c = new AbortController();
    fetchTournaments(false, c.signal);
    fetchTemplates(c.signal);
    return () => c.abort();
  }, [venueId, fetchTournaments, fetchTemplates]);

  /* ─── Real-time sync (never pass entity string as signal/boolean!) ─── */
  useCommanderSync(venueId, () => { fetchTournaments(false); }, { entities: ['tournaments'] });

  /* ─── Computed groups ─── */
  const activeTournaments = useMemo(
    () => tournaments.filter(t => ACTIVE_STATUSES.includes(t.status)),
    [tournaments]
  );
  const upcomingTournaments = useMemo(
    () => tournaments
      .filter(t => UPCOMING_STATUSES.includes(t.status))
      .sort((a, b) => new Date(a.scheduled_start || 0) - new Date(b.scheduled_start || 0)),
    [tournaments]
  );
  const completedTournaments = useMemo(
    () => tournaments.filter(t => COMPLETED_STATUSES.includes(t.status)),
    [tournaments]
  );
  const cancelledTournaments = useMemo(
    () => tournaments.filter(t => t.status === 'cancelled'),
    [tournaments]
  );

  const multiDayParentCandidates = useMemo(
    () => tournaments.filter(t => !COMPLETED_STATUSES.includes(t.status)),
    [tournaments]
  );

  const ITEMS_PER_PAGE = 25;
  const filteredTournaments = useMemo(() => {
    let list;
    switch (filter) {
      case 'active': list = activeTournaments; break;
      case 'upcoming': list = upcomingTournaments; break;
      case 'completed': list = tournaments.filter(t => t.status === 'completed'); break;
      case 'cancelled': list = cancelledTournaments; break;
      case 'current_future': list = [...activeTournaments, ...upcomingTournaments]; break;
      case 'all':
      default: list = tournaments; break;
    }
    if (formatFilter !== 'all') {
      list = list.filter(t => String(t.tournament_type || '').toLowerCase() === formatFilter);
    }
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter(t =>
        String(t.name || '').toLowerCase().includes(q)
        || String(t.flight_label || '').toLowerCase().includes(q)
        || String(t.tournament_type || '').toLowerCase().includes(q)
      );
    }
    return list;
  }, [tournaments, activeTournaments, upcomingTournaments, cancelledTournaments, filter, formatFilter, searchQuery]);

  const totalPages = Math.ceil(filteredTournaments.length / ITEMS_PER_PAGE);
  const paginated = useMemo(
    () => filteredTournaments.slice((page - 1) * ITEMS_PER_PAGE, page * ITEMS_PER_PAGE),
    [filteredTournaments, page]
  );

  useEffect(() => {
    if (page > totalPages && totalPages > 0) setPage(totalPages);
  }, [totalPages, page]);

  /* ─── Clone handlers ─── */
  const openCloneModal = (t) => {
    const base = t?.scheduled_start ? new Date(t.scheduled_start) : new Date();
    const next = new Date((Number.isNaN(base.getTime()) ? new Date() : base).getTime() + 7 * 24 * 60 * 60 * 1000);
    setCloneStart(toDateTimeLocalValue(next));
    setCloneName('');
    setCloneFlight('');
    setCloneCount(1);
    setCloneInterval(7);
    setCloneModal(t);
  };

  const submitClone = async () => {
    if (!cloneModal || !cloneStart || cloning) return;
    const start = new Date(cloneStart);
    if (Number.isNaN(start.getTime())) {
      setToast({ type: 'error', text: 'Enter A Valid Start Date And Time.' });
      return;
    }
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
      setCloning(false);
    }
  };

  /* ─── Save existing tournament as reusable venue template ─── */
  const saveAsTemplate = async (t) => {
    if (!t?.id || savingTplId) return;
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
        fetchTemplates();
      }
    } catch (err) {
      console.warn('Save template error:', err);
      setToast({ type: 'error', text: 'Failed To Save Template.' });
    } finally {
      setSavingTplId(null);
    }
  };

  /* ─── Launch from saved venue template modal ─── */
  const hydrateLaunchFromTemplate = (tpl) => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(19, 0, 0, 0);
    setSelectedTplId(tpl?.id || '');
    setTplLaunchForm({
      name: tpl?.name?.replace(/\s+Template$/i, '') || '',
      scheduled_start: toDateTimeLocalValue(tomorrow),
      buyin_amount: String(tpl?.buyin_amount ?? 0),
      buyin_fee: String(tpl?.buyin_fee ?? 0),
      bounty_amount: tpl?.bounty_amount != null ? String(tpl.bounty_amount) : '',
      is_multi_day: false,
      total_days: '2',
      day_number: '1',
      flight_label: '',
      parent_tournament_id: '',
      bag_and_tag_level: '',
    });
  };

  const openTemplateLauncher = () => {
    if (templates.length > 0) {
      hydrateLaunchFromTemplate(templates[0]);
    } else {
      hydrateLaunchFromTemplate(null);
    }
    setTemplateModalOpen(true);
  };

  const submitTemplateLaunch = async () => {
    const tpl = templates.find(x => x.id === selectedTplId);
    if (!tpl) {
      setToast({ type: 'error', text: 'Select A Venue Template First.' });
      return;
    }
    if (!tplLaunchForm.name.trim() || !tplLaunchForm.scheduled_start) {
      setToast({ type: 'error', text: 'Event Name And Start Date/Time Are Required.' });
      return;
    }
    const startDate = new Date(tplLaunchForm.scheduled_start);
    if (Number.isNaN(startDate.getTime())) {
      setToast({ type: 'error', text: 'Enter A Valid Start Date And Time.' });
      return;
    }
    const buyinNum = Number(tplLaunchForm.buyin_amount);
    const feeNum = Number(tplLaunchForm.buyin_fee);
    if (!Number.isFinite(buyinNum) || buyinNum < 0 || !Number.isFinite(feeNum) || feeNum < 0) {
      setToast({ type: 'error', text: 'Buy-In And Fee Must Be Zero Or Greater.' });
      return;
    }

    setLaunchingTpl(true);
    try {
      const payload = {
        venue_id: venueId,
        name: tplLaunchForm.name.trim(),
        tournament_type: tpl.tournament_type || 'freezeout',
        buyin_amount: buyinNum,
        buyin_fee: feeNum,
        starting_chips: tpl.starting_chips || 15000,
        scheduled_start: startDate.toISOString(),
        blind_structure: tpl.blind_structure,
        break_schedule: tpl.break_schedule || [],
        payout_structure: tpl.payout_structure || [],
        late_registration_levels: tpl.late_registration_levels ?? 6,
        allows_rebuys: Boolean(tpl.allows_rebuys),
        rebuy_amount: tpl.rebuy_amount ?? null,
        rebuy_chips: tpl.rebuy_chips ?? null,
        max_rebuys: tpl.max_rebuys ?? null,
        rebuy_end_level: tpl.rebuy_end_level ?? null,
        allows_addon: Boolean(tpl.allows_addon),
        addon_amount: tpl.addon_amount ?? null,
        addon_chips: tpl.addon_chips ?? null,
        max_entries: tpl.max_entries ?? null,
        bounty_amount: !isBountyFormat(tpl.tournament_type) ? null : (tplLaunchForm.bounty_amount !== '' ? Number(tplLaunchForm.bounty_amount) : (tpl.bounty_amount ?? null)),
        leaderboard_id: tpl.leaderboard_id ?? null,
        is_multi_day: tplLaunchForm.is_multi_day,
        total_days: tplLaunchForm.is_multi_day ? Math.max(2, Number(tplLaunchForm.total_days) || 2) : 1,
        day_number: tplLaunchForm.is_multi_day ? Math.max(1, Number(tplLaunchForm.day_number) || 1) : 1,
        flight_label: tplLaunchForm.is_multi_day && tplLaunchForm.flight_label.trim() ? tplLaunchForm.flight_label.trim() : null,
        parent_tournament_id: tplLaunchForm.is_multi_day && tplLaunchForm.parent_tournament_id ? tplLaunchForm.parent_tournament_id : null,
        bag_and_tag_level: tplLaunchForm.is_multi_day && tplLaunchForm.bag_and_tag_level ? Number(tplLaunchForm.bag_and_tag_level) : null,
        settings: tpl.settings || {},
        broadcast_to_smarter: true,
      };
      const res = await commanderFetch('/api/commander/tournaments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', text: extractError(json, 'Failed To Launch Tournament.') });
        return;
      }
      const created = apiData(json).tournament;
      broadcastChange('tournaments');
      setTemplateModalOpen(false);
      setToast({ type: 'success', text: `"${tplLaunchForm.name.trim()}" Created.` });
      if (created?.id) {
        router.push(`/commander/td/${created.id}`);
      } else {
        fetchTournaments(true);
      }
    } catch (err) {
      console.warn('Launch from template error:', err);
      setToast({ type: 'error', text: 'Failed To Launch Tournament.' });
    } finally {
      setLaunchingTpl(false);
    }
  };

  /* ─── Loading state (always wrapped in CommanderLayout!) ─── */
  if (!staff || loading) {
    return (
      <CommanderLayout title={`Tournaments | ${venue?.name || 'Commander'}`} backHref="/commander/dashboard?card=tournaments">
        <SEOHead title="Commander - Tournaments" description="Club Commander Tournament Management" noindex={true} />
        <div style={{ ...S.page, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Loader2 size={36} style={{ color: '#1981EC', animation: 'spin 1s linear infinite' }} />
        </div>
        <InlineStyle css={`@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`} />
      </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title={`Tournaments | ${venue?.name || 'Commander'}`} backHref="/commander/dashboard?card=tournaments">
      <SEOHead title="Commander - Tournaments" description="Club Commander Tournament Management" noindex={true} />
      <div style={S.page}>

        {/* ── Top Action Bar ── */}
        <div data-page-bar="" style={{ background: '#0A1829', borderBottom: '1px solid #2A4560', padding: '6px 16px', gap: 10, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <h1 className="sr-only">Tournaments</h1>
          <p role="status" style={{ fontSize: 13, fontWeight: 600, color: '#BDD0E2', margin: 0, minWidth: 0 }}>{venue?.name || 'Club Commander'}</p>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              onClick={() => fetchTournaments(true)}
              disabled={refreshing}
              style={{ width: 38, height: 38, borderRadius: 10, background: '#2A4560', border: 'none', color: '#BDD0E2', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              title="Refresh"
              aria-label="Refresh Tournaments"
            >
              <RefreshCw size={16} style={{ animation: refreshing ? 'spin 1s linear infinite' : 'none' }} />
            </button>
            <button
              onClick={openTemplateLauncher}
              style={{ padding: '8px 14px', borderRadius: 10, background: '#132A42', border: '1px solid #2A4560', color: '#86DAFF', fontSize: 13, fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
            >
              <Sparkles size={15} /> From Template
            </button>
            <button
              onClick={() => setCopyDayOpen(true)}
              style={{ padding: '8px 14px', borderRadius: 10, background: '#132A42', border: '1px solid #2A4560', color: '#86DAFF', fontSize: 13, fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
            >
              <Calendar size={15} /> Copy A Day
            </button>
            <button
              onClick={() => setShowCreate(true)}
              style={{ padding: '8px 18px', borderRadius: 10, background: '#1981EC', border: 'none', color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
            >
              <Plus size={15} /> Create
            </button>
            <PageHelp
              title="Tournaments"
              summary="Every Tournament At Your Venue: Live, Upcoming And Finished. Create Builds A New One, From Template Launches Saved Venue Structures With Multi-Flight Linking, And Tapping A Tournament Opens Its Director Console."
            />
          </div>
        </div>

        <div style={{ maxWidth: 860, margin: '0 auto', padding: '20px 16px', display: 'flex', flexDirection: 'column', gap: 16 }}>

          {loadError && (
            <LoadError message={loadError} onRetry={() => fetchTournaments(true)} />
          )}

          {/* ── Tournament Director Shortcut ── */}
          <button
            onClick={() => router.push('/commander/tournament-controls')}
            style={{
              ...S.panel,
              width: '100%', padding: '14px 18px', cursor: 'pointer', textAlign: 'left',
              display: 'flex', alignItems: 'center', gap: 14,
              borderColor: 'rgba(34, 211, 238,0.3)',
              background: 'linear-gradient(135deg, rgba(34, 211, 238,0.07) 0%, #0A1829 60%)'
            }}
            onMouseEnter={e => { e.currentTarget.style.borderColor = 'rgba(34, 211, 238,0.55)'; }}
            onMouseLeave={e => { e.currentTarget.style.borderColor = 'rgba(34, 211, 238,0.3)'; }}
          >
            <div style={{
              width: 52, height: 52, borderRadius: 14, flexShrink: 0,
              background: 'rgba(34, 211, 238,0.12)', border: '1.5px solid rgba(34, 211, 238,0.35)',
              display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden'
            }}>
              <img
                src={`${process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || ''}/images/smarterdesign/headers/commander-td-control-seal.webp`}
                alt=""
                style={{ width: 34, height: 34, objectFit: 'contain' }}
                onError={e => { e.target.style.display = 'none'; e.target.nextSibling.style.display = 'flex'; }}
              />
              <div style={{ display: 'none', alignItems: 'center', justifyContent: 'center', width: '100%', height: '100%' }}>
                <Sliders size={24} style={{ color: '#22D3EE' }} />
              </div>
            </div>

            <div style={{ flex: 1, minWidth: 0 }}>
              <p style={{ fontSize: 15, fontWeight: 800, color: '#F2F7FF', margin: '0 0 2px', textTransform: 'uppercase', letterSpacing: 0.5 }}>Tournament Director</p>
              <p style={{ fontSize: 12, color: '#9FB3C8', margin: 0 }}>Clock · Structure · Payouts · Players · Tables</p>
            </div>

            <div style={{
              padding: '7px 14px', borderRadius: 10, background: '#22D3EE',
              color: '#040D18', fontSize: 12, fontWeight: 800, flexShrink: 0,
              display: 'flex', alignItems: 'center', gap: 5, letterSpacing: 0.3
            }}>
              <Sliders size={13} /> Open Director
            </div>
          </button>

          <UnfinishedEventsBanner tournaments={tournaments} nowMs={bannerNow} onOpen={(id) => router.push(`/commander/td/${id}`)} />

          {/* ── Stats Row (Always reflects full venue counts) ── */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 10 }}>
            {[
              { label: 'Active', count: activeTournaments.length, color: '#31A24C', tint: 'rgba(49,162,76,0.10)', icon: Play, filterKey: 'active' },
              { label: 'Upcoming', count: upcomingTournaments.length, color: '#1981EC', tint: 'rgba(25,129,236,0.10)', icon: Calendar, filterKey: 'upcoming' },
              { label: 'Completed', count: completedTournaments.length, color: '#22D3EE', tint: 'rgba(34,211,238,0.10)', icon: Trophy, filterKey: 'completed' },
            ].map(({ label, count, color, tint, icon: Icon, filterKey }) => (
              <button
                key={filterKey}
                onClick={() => { setFilter(filter === filterKey ? 'current_future' : filterKey); setPage(1); }}
                style={{
                  ...S.panel,
                  padding: '14px 10px', textAlign: 'center', cursor: 'pointer',
                  borderLeft: filter === filterKey ? `3px solid ${color}` : '1px solid #2A4560',
                  background: filter === filterKey ? tint : '#0A1829'
                }}
              >
                <Icon size={20} style={{ color, display: 'block', margin: '0 auto 6px' }} />
                <p style={{ fontSize: 24, fontWeight: 800, color: '#F2F7FF', margin: '0 0 2px' }}>{count}</p>
                <p style={{ fontSize: 12, color: '#9FB3C8', margin: 0 }}>{label}</p>
              </button>
            ))}
          </div>

          {/* ── Search & Filter Controls ── */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ position: 'relative' }}>
              <Search size={16} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: '#93A9C0' }} />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Search Tournaments By Name, Flight, Or Format..."
                style={{ ...S.input, paddingLeft: 38, paddingRight: searchQuery ? 36 : 14 }}
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear Search"
                  style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: '#93A9C0', cursor: 'pointer', padding: 4 }}
                >
                  <X size={15} />
                </button>
              )}
            </div>

            <TestDataFilter value={testData} onChange={value => { setLoading(true); setTournaments([]); setTestData(value); setPage(1); }} />
            {/* Status Filter Pills */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, overflowX: 'auto', paddingBottom: 2 }}>
              <Filter size={14} style={{ color: '#93A9C0', flexShrink: 0 }} />
              {FILTER_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  onClick={() => { setFilter(opt.value); setPage(1); }}
                  style={{
                    padding: '6px 14px', borderRadius: 20, border: 'none', cursor: 'pointer',
                    fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap', flexShrink: 0,
                    background: filter === opt.value ? '#1981EC' : '#2A4560',
                    color: filter === opt.value ? '#fff' : '#BDD0E2',
                    transition: 'background 0.15s'
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* Format Filter Chips */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, overflowX: 'auto', paddingBottom: 2 }}>
              {FORMAT_FILTERS.map(opt => (
                <button
                  key={opt.value}
                  onClick={() => { setFormatFilter(opt.value); setPage(1); }}
                  style={{
                    padding: '5px 12px', borderRadius: 8,
                    border: `1px solid ${formatFilter === opt.value ? '#22D3EE' : '#2A4560'}`,
                    cursor: 'pointer', fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap', flexShrink: 0,
                    background: formatFilter === opt.value ? 'rgba(34,211,238,0.14)' : '#0A1829',
                    color: formatFilter === opt.value ? '#22D3EE' : '#9FB3C8',
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* ── Tournament List ── */}
          {!loadError && filteredTournaments.length === 0 ? (
            <div style={{ ...S.panel, padding: '48px 24px', textAlign: 'center' }}>
              <Trophy size={48} style={{ color: '#2A4560', margin: '0 auto 16px', display: 'block' }} />
              <h2 style={{ fontSize: 17, fontWeight: 700, color: '#F2F7FF', margin: '0 0 8px' }}>
                {searchQuery.trim() || formatFilter !== 'all'
                  ? 'No Matching Tournaments'
                  : tournaments.length === 0
                    ? 'No Tournaments Yet'
                    : filter === 'current_future' ? 'No Active Or Upcoming Tournaments'
                    : `No ${filter.charAt(0).toUpperCase() + filter.slice(1)} Tournaments`}
              </h2>
              <p style={{ fontSize: 13, color: '#9FB3C8', margin: '0 0 20px' }}>
                {searchQuery.trim() || formatFilter !== 'all'
                  ? 'Try Clearing Your Search Or Format Filter'
                  : tournaments.length === 0
                    ? 'Create Your First Tournament To Get Started'
                    : 'Try A Different Filter Or Create A New Tournament'}
              </p>
              <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
                {(searchQuery.trim() || formatFilter !== 'all') && (
                  <button
                    onClick={() => { setSearchQuery(''); setFormatFilter('all'); }}
                    style={{ padding: '10px 20px', borderRadius: 10, background: '#2A4560', border: 'none', color: '#F2F7FF', fontSize: 14, fontWeight: 700, cursor: 'pointer' }}
                  >
                    Clear Filters
                  </button>
                )}
                <button
                  onClick={() => setShowCreate(true)}
                  style={{ padding: '10px 24px', borderRadius: 10, background: '#1981EC', border: 'none', color: '#fff', fontSize: 14, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                >
                  <Plus size={15} /> Create Tournament
                </button>
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {paginated.map(t => {
                const st = STATUS_CONFIG[t.status] || STATUS_CONFIG.scheduled;
                const isActive = ACTIVE_STATUSES.includes(t.status);
                const prize = t.prize_pool != null ? Number(t.prize_pool) : (t.actual_prizepool || (t.current_entries || 0) * (Number(t.buyin_amount) || 0));
                const tDateKey = t.scheduled_start && venueTz ? businessDateKey(t.scheduled_start, venueTz) : null;
                const isTodayEvt = Boolean(tDateKey && businessToday && tDateKey === businessToday);
                const remainingCount = t.players_remaining ?? t.current_entries ?? 0;
                const { isBba, startingBB } = getStructureBadges(t);

                return (
                  <button
                    key={t.id}
                    onClick={() => router.push(`/commander/td/${t.id}`)}
                    style={{
                      ...S.panel,
                      width: '100%', padding: '16px 18px', textAlign: 'left', cursor: 'pointer',
                      borderLeft: isActive ? '3px solid #31A24C' : '1px solid #2A4560'
                    }}
                    onMouseEnter={e => { e.currentTarget.style.borderColor = '#1981EC'; }}
                    onMouseLeave={e => { e.currentTarget.style.borderColor = isActive ? '#31A24C' : '#2A4560'; }}
                  >
                    {/* Header row */}
                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 12, gap: 8 }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4, flexWrap: 'wrap' }}>
                          <span style={{ fontSize: 15, fontWeight: 700, color: '#F2F7FF', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {t.name || 'Tournament'}
                          </span>
                          <span style={{ flexShrink: 0, padding: '2px 8px', borderRadius: 6, fontSize: 12, fontWeight: 700, letterSpacing: 0.4, background: st.bg, color: st.color }}>
                            {st.label}
                          </span>
                          {isBba && (
                            <span style={{ flexShrink: 0, padding: '2px 7px', borderRadius: 6, fontSize: 11, fontWeight: 800, letterSpacing: 0.4, background: 'rgba(16,185,129,0.14)', border: '1px solid rgba(16,185,129,0.35)', color: '#10B981' }}>
                              BBA
                            </span>
                          )}
                          {startingBB > 0 && (
                            <span style={{ flexShrink: 0, padding: '2px 7px', borderRadius: 6, fontSize: 11, fontWeight: 700, background: 'rgba(34,211,238,0.12)', border: '1px solid rgba(34,211,238,0.3)', color: '#22D3EE' }}>
                              {startingBB} BB
                            </span>
                          )}
                          {(t.is_multi_day || t.flight_label) && (
                            <span style={{ flexShrink: 0, padding: '2px 8px', borderRadius: 6, fontSize: 12, fontWeight: 700, background: 'rgba(34,211,238,0.12)', color: '#86DAFF', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              <Layers size={12} /> {t.flight_label || `Day ${t.current_day || 1}/${t.total_days || 2}`}
                            </span>
                          )}
                        </div>
                        <p style={{ fontSize: 12, color: '#9FB3C8', margin: 0 }}>
                          {t.tournament_type ? t.tournament_type.charAt(0).toUpperCase() + t.tournament_type.slice(1) : 'NLH'}
                          {formatBuyinSummary(t) ? ` · ${formatBuyinSummary(t)}` : ''}
                          {t.bounty_amount > 0 && isBountyFormat(t.tournament_type) ? ` · $${t.bounty_amount} Bounty` : ''}
                        </p>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        <span
                          role="button"
                          tabIndex={0}
                          title="Save As Venue Template"
                          aria-label="Save As Venue Template"
                          onClick={e => { e.stopPropagation(); saveAsTemplate(t); }}
                          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); saveAsTemplate(t); } }}
                          style={{
                            width: 34, height: 34, borderRadius: 9, background: '#132A42',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            cursor: 'pointer', flexShrink: 0
                          }}
                        >
                          {savingTplId === t.id
                            ? <Loader2 size={14} style={{ color: '#86DAFF', animation: 'spin 1s linear infinite' }} />
                            : <Bookmark size={14} style={{ color: '#86DAFF' }} />}
                        </span>
                        <span
                          role="button"
                          tabIndex={0}
                          title="Tournament Director"
                          aria-label="Open Tournament Director"
                          onClick={e => { e.stopPropagation(); router.push(`/commander/td/${t.id}`); }}
                          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); router.push(`/commander/td/${t.id}`); } }}
                          style={{
                            width: 34, height: 34, borderRadius: 9, background: 'rgba(34, 211, 238,0.14)',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            cursor: 'pointer', flexShrink: 0
                          }}
                        >
                          <Sliders size={15} style={{ color: '#22D3EE' }} />
                        </span>
                        <span
                          role="button"
                          tabIndex={0}
                          title="Clone Tournament"
                          aria-label="Clone Tournament"
                          onClick={e => { e.stopPropagation(); openCloneModal(t); }}
                          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); openCloneModal(t); } }}
                          style={{
                            width: 34, height: 34, borderRadius: 9, background: '#2A4560',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            cursor: 'pointer', flexShrink: 0
                          }}
                        >
                          <Copy size={15} style={{ color: '#BDD0E2' }} />
                        </span>
                        <ChevronRight size={18} style={{ color: '#7F97B0', flexShrink: 0 }} />
                      </div>
                    </div>

                    {/* Stats grid */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 8 }}>
                      {[
                        { icon: Calendar, label: isTodayEvt ? 'Today' : formatDate(t.scheduled_start, venueTz), sub: tournamentStartLabel(t.scheduled_start, venueTz), color: '#BDD0E2' },
                        { icon: Users, label: `${t.current_entries || 0}${t.max_entries ? `/${t.max_entries}` : ''}`, sub: 'Entries', color: '#1981EC' },
                        { icon: DollarSign, label: `$${(prize || 0).toLocaleString()}`, sub: 'Prize Pool', color: '#31A24C' },
                        { icon: Clock, label: t.starting_chips ? `${(t.starting_chips / 1000).toFixed(0)}K` : '--', sub: startingBB > 0 ? `${startingBB} BB Start` : 'Chips', color: '#BDD0E2' },
                      ].map(({ icon: Icon, label, sub, color }, idx) => (
                        <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <Icon size={14} style={{ color: '#93A9C0', flexShrink: 0 }} />
                          <div>
                            <p style={{ fontSize: 12, fontWeight: 700, color, margin: 0 }}>{label}</p>
                            <p style={{ fontSize: 12, color: '#93A9C0', margin: 0 }}>{sub}</p>
                          </div>
                        </div>
                      ))}
                    </div>

                    {isTournamentDirector(staff) && UPCOMING_STATUSES.includes(t.status) && Date.parse(t.scheduled_start) > Date.now() && (
                      <span role="button" tabIndex={0} className="mt-3 inline-block rounded border border-slate-600 px-3 py-1 text-sm"
                        onClick={e => { e.stopPropagation(); setEditSchedule(t); }}
                        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); setEditSchedule(t); } }}>
                        Edit schedule
                      </span>
                    )}
                    {/* Active live bar */}
                    {isActive && (
                      <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid #2A4560', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                          <span style={{ fontSize: 12, color: '#9FB3C8' }}>{levelLabel(t)}</span>
                          <span style={{ fontSize: 12, color: '#9FB3C8' }}>{remainingCount} Remaining</span>
                        </div>
                        <span style={{ fontSize: 12, fontWeight: 700, color: '#31A24C', display: 'flex', alignItems: 'center', gap: 5 }}>
                          <span style={{ width: 7, height: 7, borderRadius: '50%', background: '#31A24C', display: 'inline-block', boxShadow: '0 0 6px #31A24C', animation: 'pulse 1.5s infinite' }} />
                          LIVE
                        </span>
                      </div>
                    )}

                    {/* Guaranteed overlay */}
                    {(t.guaranteed_pool > 0 && prize < t.guaranteed_pool) && (
                      <div style={{ marginTop: 8, padding: '4px 10px', background: 'rgba(34, 211, 238,0.1)', borderRadius: 6, display: 'inline-block' }}>
                        <span style={{ fontSize: 12, color: '#22D3EE', fontWeight: 700 }}>${t.guaranteed_pool.toLocaleString()} GTD</span>
                      </div>
                    )}
                  </button>
                );
              })}

              <Pagination
                className="mt-4"
                currentPage={page}
                totalPages={totalPages}
                onPageChange={setPage}
              />
            </div>
          )}
        </div>
      </div>

      <InlineStyle css={`
        @keyframes spin  { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        @keyframes pulse { 0%,100% { opacity:1; } 50% { opacity:0.45; } }
      `} />

      {editSchedule && String(editSchedule.venue_id) === String(venueId) && (
        <TournamentScheduleDialog event={editSchedule} zone={venueTz} onClose={() => setEditSchedule(null)}
          onDone={count => { setEditSchedule(null); fetchTournaments(true); broadcastChange('tournaments'); setToast({ type: 'success', text: `Updated ${count} event(s).` }); }} />
      )}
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

      {/* ── Launch From Venue Template Modal (P1-01) ── */}
      {templateModalOpen && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 50, background: 'rgba(0,0,0,0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
          onClick={() => !launchingTpl && setTemplateModalOpen(false)}
        >
          <div style={{ ...S.panel, width: '100%', maxWidth: 480, maxHeight: '90vh', overflowY: 'auto', padding: 20 }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{ width: 36, height: 36, borderRadius: 10, background: 'rgba(34,211,238,0.14)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <Sparkles size={17} style={{ color: '#22D3EE' }} />
                </div>
                <h2 style={{ fontSize: 16, fontWeight: 800, color: '#F2F7FF', margin: 0 }}>Launch From Venue Template</h2>
              </div>
              <button
                onClick={() => !launchingTpl && setTemplateModalOpen(false)}
                aria-label="Close Template Launcher"
                style={{ width: 34, height: 34, borderRadius: 9, background: '#2A4560', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              >
                <X size={16} style={{ color: '#BDD0E2' }} />
              </button>
            </div>

            {templates.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '24px 12px' }}>
                <p style={{ fontSize: 14, color: '#BDD0E2', marginBottom: 12 }}>No Saved Venue Templates Yet.</p>
                <p style={{ fontSize: 12, color: '#9FB3C8', marginBottom: 16 }}>
                  Save Any Tournament With The Bookmark Button Or Create Templates In Tournament Settings.
                </p>
                <button
                  onClick={() => { setTemplateModalOpen(false); router.push('/commander/tournament-settings'); }}
                  style={{ padding: '10px 18px', borderRadius: 10, background: '#1981EC', border: 'none', color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}
                >
                  Open Template Manager
                </button>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div>
                  <label style={{ ...S.label, display: 'block', marginBottom: 6 }}>Saved Venue Template</label>
                  <select
                    value={selectedTplId}
                    onChange={e => {
                      const next = templates.find(x => x.id === e.target.value);
                      hydrateLaunchFromTemplate(next);
                    }}
                    style={S.input}
                  >
                    {templates.map(tpl => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.name} ({Number(tpl.buyin_amount) === 0 ? 'Freeroll' : `$${tpl.buyin_amount}+$${tpl.buyin_fee || 0}`})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label style={{ ...S.label, display: 'block', marginBottom: 6 }}>Tournament Name</label>
                  <input
                    type="text"
                    value={tplLaunchForm.name}
                    onChange={e => setTplLaunchForm(f => ({ ...f, name: e.target.value }))}
                    placeholder="Friday Night Freezeout"
                    style={S.input}
                  />
                </div>

                <div>
                  <label style={{ ...S.label, display: 'block', marginBottom: 6 }}>Start Date And Time ({Intl.DateTimeFormat().resolvedOptions().timeZone})</label>
                  <input
                    type="datetime-local"
                    value={tplLaunchForm.scheduled_start}
                    onChange={e => setTplLaunchForm(f => ({ ...f, scheduled_start: e.target.value }))}
                    style={{ ...S.input, colorScheme: 'dark' }}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                  <div>
                    <label style={{ ...S.label, display: 'block', marginBottom: 6 }}>Buy-In ($)</label>
                    <input
                      type="number"
                      min="0"
                      value={tplLaunchForm.buyin_amount}
                      onChange={e => setTplLaunchForm(f => ({ ...f, buyin_amount: e.target.value }))}
                      style={S.input}
                    />
                  </div>
                  <div>
                    <label style={{ ...S.label, display: 'block', marginBottom: 6 }}>House Fee ($)</label>
                    <input
                      type="number"
                      min="0"
                      value={tplLaunchForm.buyin_fee}
                      onChange={e => setTplLaunchForm(f => ({ ...f, buyin_fee: e.target.value }))}
                      style={S.input}
                    />
                  </div>
                  {isBountyFormat(templates.find(x => x.id === selectedTplId)?.tournament_type) && <div>
                    <label style={{ ...S.label, display: 'block', marginBottom: 6 }}>Bounty ($)</label>
                    <input
                      type="number"
                      min="0"
                      value={tplLaunchForm.bounty_amount}
                      onChange={e => setTplLaunchForm(f => ({ ...f, bounty_amount: e.target.value }))}
                      placeholder="0"
                      style={S.input}
                    />
                  </div>}
                </div>

                {/* Multi-Flight / Multi-Day Series Linking */}
                <div style={{ padding: 12, borderRadius: 10, background: '#0D192E', border: '1px solid #2A4560' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13, fontWeight: 600, color: '#F2F7FF' }}>
                    <input
                      type="checkbox"
                      checked={tplLaunchForm.is_multi_day}
                      onChange={e => setTplLaunchForm(f => ({ ...f, is_multi_day: e.target.checked }))}
                      style={{ accentColor: '#1981EC' }}
                    />
                    Multi-Day / Multi-Flight Series Event
                  </label>
                  {tplLaunchForm.is_multi_day && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 12 }}>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                        <div>
                          <label style={{ ...S.label, display: 'block', marginBottom: 4 }}>Flight Label</label>
                          <input
                            type="text"
                            value={tplLaunchForm.flight_label}
                            onChange={e => setTplLaunchForm(f => ({ ...f, flight_label: e.target.value }))}
                            placeholder="Day 1A"
                            style={S.input}
                          />
                        </div>
                        <div>
                          <label style={{ ...S.label, display: 'block', marginBottom: 4 }}>Day Number</label>
                          <input
                            type="number"
                            min="1"
                            value={tplLaunchForm.day_number}
                            onChange={e => setTplLaunchForm(f => ({ ...f, day_number: e.target.value }))}
                            style={S.input}
                          />
                        </div>
                        <div>
                          <label style={{ ...S.label, display: 'block', marginBottom: 4 }}>Bag Level</label>
                          <input
                            type="number"
                            min="1"
                            value={tplLaunchForm.bag_and_tag_level}
                            onChange={e => setTplLaunchForm(f => ({ ...f, bag_and_tag_level: e.target.value }))}
                            placeholder="14"
                            style={S.input}
                          />
                        </div>
                      </div>
                      <div>
                        <label style={{ ...S.label, display: 'block', marginBottom: 4 }}>Link Flight To Day 2 Parent Event</label>
                        <select
                          value={tplLaunchForm.parent_tournament_id}
                          onChange={e => setTplLaunchForm(f => ({ ...f, parent_tournament_id: e.target.value }))}
                          style={S.input}
                        >
                          <option value="">Standalone Multi-Day Event</option>
                          {multiDayParentCandidates.map(cand => (
                            <option key={cand.id} value={cand.id}>{cand.name}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
                  <button
                    onClick={() => setTemplateModalOpen(false)}
                    disabled={launchingTpl}
                    style={{ flex: 1, padding: '12px 0', borderRadius: 10, background: '#2A4560', border: 'none', color: '#F2F7FF', fontSize: 14, fontWeight: 700, cursor: 'pointer' }}
                  >
                    Cancel
                  </button>
                  <button
                    onClick={submitTemplateLaunch}
                    disabled={launchingTpl}
                    style={{ flex: 1, padding: '12px 0', borderRadius: 10, background: '#1981EC', border: 'none', color: '#fff', fontSize: 14, fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, opacity: launchingTpl ? 0.6 : 1 }}
                  >
                    {launchingTpl ? <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} /> : <Play size={15} />}
                    {launchingTpl ? 'Launching...' : 'Launch Tournament'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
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

      {/* ── Clone Tournament Modal ── */}
      {cloneModal && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 50, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
          onClick={() => !cloning && setCloneModal(null)}
        >
          <div style={{ ...S.panel, width: '100%', maxWidth: 420, padding: 20 }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{ width: 36, height: 36, borderRadius: 10, background: 'rgba(25, 129, 236,0.12)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <Copy size={17} style={{ color: '#1981EC' }} />
                </div>
                <h2 style={{ fontSize: 16, fontWeight: 800, color: '#F2F7FF', margin: 0 }}>Clone Tournament</h2>
              </div>
              <button
                onClick={() => !cloning && setCloneModal(null)}
                aria-label="Close Clone Modal"
                style={{ width: 34, height: 34, borderRadius: 9, background: '#2A4560', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              >
                <X size={16} style={{ color: '#BDD0E2' }} />
              </button>
            </div>
            <p style={{ fontSize: 12, color: '#9FB3C8', margin: '0 0 16px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              Copies The Full Setup Of {cloneModal.name || 'This Tournament'}
            </p>

            <label style={{ ...S.label, display: 'block', marginBottom: 6 }}>New Start Date And Time ({Intl.DateTimeFormat().resolvedOptions().timeZone})</label>
            <input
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
              <button onClick={() => setCloneModal(null)} disabled={cloning}
                style={{ flex: 1, padding: '12px 0', borderRadius: 10, background: '#2A4560', border: 'none', color: '#F2F7FF', fontSize: 14, fontWeight: 700, cursor: 'pointer' }}>
                Cancel
              </button>
              <button onClick={submitClone} disabled={cloning || !cloneStart}
                style={{ flex: 1, padding: '12px 0', borderRadius: 10, background: '#1981EC', border: 'none', color: '#fff', fontSize: 14, fontWeight: 700, cursor: 'pointer', opacity: cloning || !cloneStart ? 0.6 : 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                {cloning ? <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} /> : <Copy size={15} />}
                {cloning ? 'Cloning...' : cloneCount > 1 ? `Create ${cloneCount} Events` : 'Clone'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#31A24C' : '#EF4444',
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
