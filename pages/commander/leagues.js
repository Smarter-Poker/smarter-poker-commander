/**
 * Poker Leagues Management
 * /commander/leagues
 * Dedicated staff page for managing poker leagues, one-click editable league
 * templates, point formulas, season rules, championship finals, and standings.
 * Note: /commander/leagues?tab=freerolls continues to serve the dedicated
 * Free Rolls view linked from the Dashboard's separate Free Rolls launcher,
 * without showing any Free Rolls tab or controls on the Leagues page.
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Trophy, Plus, Users, Calendar, DollarSign, Loader2, ChevronDown, ChevronUp,
  Gift, Target, UserPlus, Check, RefreshCw, Edit2, Download, Search, X,
  Copy, Award, Shield, Layers,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import FreerollRoster from '../../src/components/commander/FreerollRoster';
import { qualificationReason, rosterStatus } from '../../src/lib/commander/freerollRoster';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import PageBar from '../../src/components/commander/shared/PageBar';
import { formatDateKey, isDateKey } from '../../src/lib/commander/businessDate';
import useVenueTimeZone from '../../src/hooks/useVenueTimeZone';
import { parseVenueLocalStart } from '../../src/lib/commander/tournamentSchedule';
import { apiData, asArray, apiFailed, readJson } from '../../src/lib/commander/apiShape';
import { SatinButton, SatinChip } from '../../src/components/commander/shared/Satin';
import LeagueTemplatesSection from '../../src/components/commander/leagues/LeagueTemplatesSection';
import LeagueBuilderForm from '../../src/components/commander/leagues/LeagueBuilderForm';
import {
  buildLeagueTemplates,
  parseLeagueConfig,
  getScoringLabel,
  buildLeagueRulesSummary,
  formatIsoDate,
  addDaysIso,
  FUNDING_SOURCES,
  TIEBREAKER_OPTIONS,
  QUALIFY_MODES,
  CADENCE_OPTIONS,
} from '../../src/lib/commander/leagueConfig';

const STATUS_COLORS = {
  active: { bg: 'bg-[#1054AE]/15', text: 'text-[#F2F7FF]' },
  completed: { bg: 'bg-[#9FB3C8]/10', text: 'text-[#9FB3C8]' },
  upcoming: { bg: 'bg-[#0C55C0]/15', text: 'text-[#F2F7FF]' },
  qualifying: { bg: 'bg-[#0C55C0]/15', text: 'text-[#F2F7FF]' },
  closed: { bg: 'bg-[#EF4444]/10', text: 'text-[#EF4444]' },
  running: { bg: 'bg-[#1054AE]/15', text: 'text-[#F2F7FF]' },
  cancelled: { bg: 'bg-[#9FB3C8]/10', text: 'text-[#9FB3C8]' },
};

const QUAL_TYPES = [
  { value: 'cash_hours', label: 'Cash Game Hours' },
  { value: 'custom', label: 'Custom Rules' },
  { value: 'open', label: 'Open (No Qualification)' },
];

const QUAL_PERIODS = [
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'season', label: 'Season' },
  { value: 'custom', label: 'Custom' },
];

const LEAGUE_TOUR_STEPS = [
  {
    title: 'One-Click Templates',
    body: 'Launch A Proven Card Room, Bar/Pub, Or Knockout Bounty League In One Click, Or Customize Every Setting First.',
    target: '[data-tour="lg-templates"]',
  },
  {
    title: 'Custom League Builder',
    body: 'Configure Point Formulas, Placement Tables, Drop-Lowest Weeks, Tiebreakers, Payouts, And Championship Finals.',
    target: '[data-tour="lg-create"]',
  },
  {
    title: 'Live Standings & Sync',
    body: 'Every Finished Room Tournament In Your Season Scores Automatically. Expand Any League To Edit, Recalculate, Or Export CSV.',
  },
];

const FREEROLL_TOUR_STEPS = [
  {
    title: 'Create A Free Roll',
    body: 'Set Up A Free Roll With Cash Game Hour Thresholds Or Custom Qualification Rules.',
    target: '[data-tour="lg-create"]',
  },
  {
    title: 'Quick Filters',
    body: 'Tap Active, Qualified, Or Upcoming To Filter Your Free Rolls. Tap Again To Clear.',
    target: '[data-tour="lg-stats"]',
  },
  {
    title: 'Manage Qualifiers',
    body: 'Expand Any Free Roll To Search Linked Members, Track Attendance, Or Export CSV.',
  },
];

function extractError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  return fallback;
}

async function triggerCsvDownload(filename, headers, rows) {
  const { downloadCsv } = await import('../../src/lib/commander/reportExport');
  downloadCsv({ filename, headers, rows });
}

function formatFreerollDate(raw, venueTz) {
  if (!raw) return 'TBD';
  const str = String(raw);
  if (str.length <= 10 && isDateKey(str)) {
    return formatDateKey(str, { month: 'short', day: 'numeric' });
  }
  const d = new Date(str);
  if (Number.isNaN(d.getTime())) return 'TBD';
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(venueTz ? { timeZone: venueTz } : {}),
  });
}

function createBlankLeagueForm() {
  const today = new Date();
  return {
    name: '',
    season: '',
    description: '',
    season_start: formatIsoDate(today),
    season_end: addDaysIso(today, 90),
    prize_pool: '',
    status: 'active',
    config: parseLeagueConfig({
      version: 2,
      formula_type: 'placement_table',
      mode: 'points',
      participation: 10,
      championship_enabled: true,
    }),
  };
}

export default function LeaguesManagementPage() {
  const { requestConfirm, ConfirmDialog } = useConfirmAction();
  const venueTz = useVenueTimeZone();

  useEffect(() => { busEmit.sessionStart('commander-leagues'); }, []);
  const router = useRouter();
  const [staff, setStaff] = useState(null);
  const isFreerollsRoute = router.query.tab === 'freerolls';
  const [toast, setToast] = useState(null);

  // Single authoritative toast timer
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const showToast = useCallback((type, msg) => {
    setToast({ type, msg });
  }, []);

  /* ── Leagues state ── */
  const templates = useMemo(() => buildLeagueTemplates(new Date()), []);
  const [leagues, setLeagues] = useState([]);
  const [leaguesLoading, setLeaguesLoading] = useState(true);
  const [leaguesError, setLeaguesError] = useState(null);
  const [leagueStatusFilter, setLeagueStatusFilter] = useState('all');
  const [showTemplates, setShowTemplates] = useState(true);
  const [launchingTemplateId, setLaunchingTemplateId] = useState(null);
  const [showCreateLeague, setShowCreateLeague] = useState(false);
  const [editingLeagueId, setEditingLeagueId] = useState(null);
  const [activeTemplateBadge, setActiveTemplateBadge] = useState(null);
  const [leagueExpandedId, setLeagueExpandedId] = useState(null);
  const [standings, setStandings] = useState({});
  const [standingsSummary, setStandingsSummary] = useState({});
  const [standingsLoadingId, setStandingsLoadingId] = useState(null);
  const [standingsError, setStandingsError] = useState(null);
  const [recalculatingId, setRecalculatingId] = useState(null);
  const standingsRequest = useRef(null);
  const [leagueSubmitting, setLeagueSubmitting] = useState(false);
  const leagueSubmitRef = useRef(false);
  const templateLaunchRef = useRef(false);
  const closeLeagueRef = useRef(false);
  const freerollSubmitRef = useRef(false);
  const addPlayerRef = useRef(false);
  const syncFreerollRef = useRef(null);
  const removePlayerRef = useRef(false);
  const [leagueForm, setLeagueForm] = useState(() => createBlankLeagueForm());

  /* ── Freerolls state (only active when routed via /commander/leagues?tab=freerolls) ── */
  const [freerolls, setFreerolls] = useState([]);
  const [freerollsLoading, setFreerollsLoading] = useState(true);
  const [freerollsError, setFreerollsError] = useState(null);
  const [freerollsDisabled, setFreerollsDisabled] = useState(false);
  const [showCreateFreeroll, setShowCreateFreeroll] = useState(false);
  const [freerollExpandedId, setFreerollExpandedId] = useState(null);
  const [rosterErrors, setRosterErrors] = useState({});
  const rosterRequests = useRef({});
  const [qualifications, setQualifications] = useState({});
  const [qualsLoadingId, setQualsLoadingId] = useState(null);
  const [freerollSubmitting, setFreerollSubmitting] = useState(false);
  const [showAddPlayer, setShowAddPlayer] = useState(null);
  const [addPlayerForm, setAddPlayerForm] = useState({
    player_id: null, player_name: '', hours_logged: '', custom_value: '', manually_added: true,
  });
  const [memberResults, setMemberResults] = useState([]);
  const [memberSearching, setMemberSearching] = useState(false);
  const [syncingFreeroll, setSyncingFreeroll] = useState(null);
  const [freerollFilter, setFreerollFilter] = useState(null);
  const [freerollForm, setFreerollForm] = useState({
    name: '', description: '', qualification_type: 'cash_hours',
    qualification_threshold: '', qualification_period: 'weekly',
    qualification_min_stakes: '', qualification_rules_text: '',
    scheduled_date: '', prize_pool: '', prize_description: '', max_qualifiers: '',
  });

  /* ── Auth ── */
  useEffect(() => {
    const stored = getStaffSession();
    if (!stored) { router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e)); return; }
    try {
      const s = JSON.parse(stored);
      if (!s.venue_id) { router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e)); return; }
      setStaff(s);
    } catch {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
  }, [router]);

  /* ── Fetch leagues ── */
  const fetchLeagues = useCallback(async (signal = undefined) => {
    setLeaguesLoading(true);
    try {
      const res = await commanderFetch('/api/commander/leagues?limit=100', signal ? { signal } : {});
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setLeaguesError(extractError(json, 'Could Not Load Leagues'));
        return;
      }
      setLeaguesError(null);
      setLeagues(asArray(apiData(json).leagues));
    } catch (err) {
      if (err?.name === 'AbortError') return;
      console.warn(err);
      setLeaguesError('Could Not Load Leagues');
    } finally {
      if (!signal?.aborted) setLeaguesLoading(false);
    }
  }, []);

  /* ── Fetch freerolls (only for ?tab=freerolls) ── */
  const fetchFreerolls = useCallback(async (signal = undefined) => {
    setFreerollsLoading(true);
    try {
      const res = await commanderFetch('/api/commander/freerolls?limit=100', signal ? { signal } : {});
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setFreerollsError(extractError(json, 'Could Not Load Freerolls'));
        return;
      }
      setFreerollsError(null);
      setFreerollsDisabled(Boolean(json?.feature_disabled));
      setFreerolls(asArray(apiData(json).freerolls));
    } catch (err) {
      if (err?.name === 'AbortError') return;
      console.warn(err);
      setFreerollsError('Could Not Load Freerolls');
    } finally {
      if (!signal?.aborted) setFreerollsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!staff) return;
    const c = new AbortController();
    if (isFreerollsRoute) fetchFreerolls(c.signal);
    else fetchLeagues(c.signal);
    return () => c.abort();
  }, [staff, isFreerollsRoute, fetchLeagues, fetchFreerolls]);

  /* ── Member autocomplete for Add Freeroll Qualifier ── */
  useEffect(() => {
    if (!showAddPlayer || !isFreerollsRoute) { setMemberResults([]); return; }
    const q = addPlayerForm.player_name.trim();
    if (q.length < 2 || addPlayerForm.player_id) {
      setMemberResults([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setMemberSearching(true);
      try {
        const res = await commanderFetch(
          `/api/commander/members/search?q=${encodeURIComponent(q)}&limit=6`,
          { signal: controller.signal }
        );
        const json = await readJson(res);
        if (!apiFailed(res, json)) {
          const d = apiData(json);
          const list = asArray(d.members).length > 0
            ? asArray(d.members)
            : (Array.isArray(json?.data) ? json.data : []);
          setMemberResults(list);
        }
      } catch (err) {
        if (err?.name !== 'AbortError') console.warn(err);
      } finally {
        setMemberSearching(false);
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [showAddPlayer, isFreerollsRoute, addPlayerForm.player_name, addPlayerForm.player_id]);

  /* ── League standings ── */
  const fetchStandings = useCallback(async (leagueId, { recalculate = false } = {}) => {
    standingsRequest.current?.abort();
    const controller = new AbortController();
    standingsRequest.current = controller;
    const isCurrent = () => standingsRequest.current === controller && !controller.signal.aborted;
    if (recalculate) setRecalculatingId(leagueId);
    else setStandingsLoadingId(leagueId);
    setStandingsError(null);
    try {
      const qs = recalculate ? '?recalculate=1' : '';
      const res = await commanderFetch(`/api/commander/leagues/${leagueId}/standings${qs}`, { signal: controller.signal });
      const json = await readJson(res);
      if (!isCurrent()) return;
      if (apiFailed(res, json)) {
        setStandingsError({ leagueId, message: extractError(json, 'Could Not Load Standings') });
      } else {
        const data = apiData(json);
        setStandings(prev => ({ ...prev, [leagueId]: asArray(data.standings) }));
        if (data.summary) {
          setStandingsSummary(prev => ({ ...prev, [leagueId]: data.summary }));
        }
        if (recalculate) showToast('success', 'Standings Recalculated From Finished Tournaments');
      }
    } catch (err) {
      if (!isCurrent() || err?.name === 'AbortError') return;
      console.warn(err);
      setStandingsError({ leagueId, message: 'Could Not Load Standings' });
    } finally {
      if (isCurrent()) {
        setStandingsLoadingId(null);
        setRecalculatingId(null);
      }
    }
  }, [showToast]);

  useEffect(() => {
    if (isFreerollsRoute || !leagueExpandedId) return;
    fetchStandings(leagueExpandedId);
    return () => standingsRequest.current?.abort();
  }, [isFreerollsRoute, leagueExpandedId, fetchStandings]);

  const handleLeagueExpand = (id) => {
    setLeagueExpandedId(current => current === id ? null : id);
  };

  /* ── One-Click Template Setup ── */
  const handleOneClickTemplateLaunch = async (tpl) => {
    if (templateLaunchRef.current || launchingTemplateId) return;
    templateLaunchRef.current = true;
    setLaunchingTemplateId(tpl.template_id);
    try {
      const body = {
        name: tpl.name,
        season: tpl.season || null,
        description: tpl.description || null,
        scoring_system: tpl.config,
        season_start: tpl.season_start || null,
        season_end: tpl.season_end || null,
        prize_pool: tpl.prize_pool != null ? Number(tpl.prize_pool) : null,
        status: 'active',
        venues: [staff.venue_id],
      };
      const res = await commanderFetch('/api/commander/leagues', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        showToast('error', extractError(json, 'Failed To Launch Template League'));
        return;
      }
      const created = apiData(json).league;
      showToast('success', `"${tpl.name}" Launched And Active - Fully Editable Anytime`);
      await fetchLeagues();
      if (created?.id) setLeagueExpandedId(created.id);
      broadcastChange('settings');
      busEmit.celebration('confetti');
    } catch {
      showToast('error', 'Network Error');
    } finally {
      templateLaunchRef.current = false;
      setLaunchingTemplateId(null);
    }
  };

  /* ── Open Builder from Template, Scratch, Edit, or Clone ── */
  const openCreateLeagueForm = () => {
    setEditingLeagueId(null);
    setActiveTemplateBadge(null);
    setLeagueForm(createBlankLeagueForm());
    setShowCreateLeague(true);
  };

  const openCustomizeTemplateForm = (tpl) => {
    setEditingLeagueId(null);
    setActiveTemplateBadge(tpl.badge);
    setLeagueForm({
      name: tpl.name,
      season: tpl.season || '',
      description: tpl.description || '',
      season_start: tpl.season_start || '',
      season_end: tpl.season_end || '',
      prize_pool: tpl.prize_pool != null ? String(tpl.prize_pool) : '',
      status: 'active',
      config: parseLeagueConfig(tpl.config),
    });
    setShowCreateLeague(true);
  };

  const openEditLeagueForm = (league) => {
    setEditingLeagueId(league.id);
    setActiveTemplateBadge(null);
    setLeagueForm({
      name: league.name || '',
      season: league.season || '',
      description: league.description || '',
      season_start: String(league.season_start || '').slice(0, 10),
      season_end: String(league.season_end || '').slice(0, 10),
      prize_pool: league.prize_pool != null ? String(league.prize_pool) : '',
      status: league.status || 'active',
      config: parseLeagueConfig(league.scoring_system),
    });
    setShowCreateLeague(true);
  };

  const openDuplicateLeagueForm = (league) => {
    const today = new Date();
    setEditingLeagueId(null);
    setActiveTemplateBadge('Cloned Season');
    setLeagueForm({
      name: `${league.name} (Next Season)`,
      season: '',
      description: league.description || '',
      season_start: formatIsoDate(today),
      season_end: addDaysIso(today, 90),
      prize_pool: league.prize_pool != null ? String(league.prize_pool) : '',
      status: 'active',
      config: parseLeagueConfig(league.scoring_system),
    });
    setShowCreateLeague(true);
  };

  const handleSaveLeague = async () => {
    if (leagueSubmitting || leagueSubmitRef.current) return;
    if (!leagueForm.name.trim()) { showToast('error', 'League Name Required'); return; }
    if (leagueForm.season_start && leagueForm.season_end && new Date(leagueForm.season_end) < new Date(leagueForm.season_start)) {
      showToast('error', 'Season End Must Not Be Before Season Start');
      return;
    }
    leagueSubmitRef.current = true;
    setLeagueSubmitting(true);
    try {
      const isEdit = Boolean(editingLeagueId);
      const { is_legacy: _l, legacy_mode: _m, ...cleanConfig } = leagueForm.config || {};
      const body = {
        name: leagueForm.name.trim(),
        season: leagueForm.season?.trim() || null,
        description: leagueForm.description.trim() || null,
        scoring_system: cleanConfig,
        season_start: leagueForm.season_start || null,
        season_end: leagueForm.season_end || null,
        prize_pool: leagueForm.prize_pool !== '' ? parseFloat(leagueForm.prize_pool) : null,
        status: leagueForm.status || 'active',
        ...(isEdit ? {} : { venues: [staff.venue_id] }),
      };
      const url = isEdit ? `/api/commander/leagues/${editingLeagueId}` : '/api/commander/leagues';
      const res = await commanderFetch(url, {
        method: isEdit ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        showToast('error', extractError(json, isEdit ? 'Failed To Update League' : 'Failed To Create League'));
        return;
      }
      const saved = apiData(json).league;
      showToast('success', isEdit ? 'League Updated And Standings Synced' : 'League Created');
      setShowCreateLeague(false);
      setEditingLeagueId(null);
      setActiveTemplateBadge(null);
      setLeagueForm(createBlankLeagueForm());
      await fetchLeagues();
      if (saved?.id) {
        setLeagueExpandedId(saved.id);
        fetchStandings(saved.id);
      }
      broadcastChange('settings');
      if (!isEdit) busEmit.celebration('confetti');
    } catch {
      showToast('error', 'Network Error');
    } finally {
      leagueSubmitRef.current = false;
      setLeagueSubmitting(false);
    }
  };

  const handleCloseLeague = (league) => {
    if (closeLeagueRef.current) return;
    requestConfirm(
      `Mark "${league.name}" As Completed? Standings Will Remain Viewable.`,
      async () => {
        if (closeLeagueRef.current) return;
        closeLeagueRef.current = true;
        try {
          const res = await commanderFetch(`/api/commander/leagues/${league.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'completed' }),
          });
          const json = await readJson(res);
          if (apiFailed(res, json)) {
            showToast('error', extractError(json, 'Failed To Close League'));
            return;
          }
          showToast('success', `"${league.name}" Marked Completed`);
          fetchLeagues();
          broadcastChange('settings');
        } catch {
          showToast('error', 'Network Error');
        } finally {
          closeLeagueRef.current = false;
        }
      },
      { confirmLabel: 'Complete League', variant: 'warning' }
    );
  };

  const handleCopyRules = async (league) => {
    try {
      const text = buildLeagueRulesSummary(league);
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        showToast('success', 'League Rules Copied To Clipboard');
      } else {
        showToast('info', 'Clipboard Unavailable On This Device');
      }
    } catch {
      showToast('error', 'Could Not Copy Rules');
    }
  };

  /* ── Freeroll qualifications (for ?tab=freerolls route) ── */
  const fetchQualifications = async (freerollId, background = false) => {
    const request = Symbol();
    rosterRequests.current[freerollId] = request;
    if (!background) setQualsLoadingId(freerollId);
    setRosterErrors(prev => ({ ...prev, [freerollId]: null }));
    try {
      const res = await commanderFetch(`/api/commander/freerolls/${freerollId}/qualifications`);
      const json = await readJson(res);
      if (rosterRequests.current[freerollId] !== request) return;
      if (!apiFailed(res, json)) {
        setQualifications(prev => ({ ...prev, [freerollId]: asArray(apiData(json).qualifications) }));
      } else {
        setRosterErrors(prev => ({ ...prev, [freerollId]: extractError(json, 'Could Not Load Qualifications') }));
      }
    } catch (err) {
      if (rosterRequests.current[freerollId] !== request) return;
      console.warn(err);
      setRosterErrors(prev => ({ ...prev, [freerollId]: 'Could Not Load Qualifications' }));
    } finally {
      if (rosterRequests.current[freerollId] === request) setQualsLoadingId(current => current === freerollId ? null : current);
    }
  };

  useCommanderSync(staff?.venue_id || '', entity => {
    if (isFreerollsRoute) {
      if (entity !== 'freeroll-attendance') fetchFreerolls();
      if (freerollExpandedId) fetchQualifications(freerollExpandedId, true);
    } else if (entity !== 'freeroll-attendance') {
      fetchLeagues();
      if (leagueExpandedId) fetchStandings(leagueExpandedId);
    }
  }, { entities: ['tournaments', 'settings', 'freeroll-attendance'] });

  const handleFreerollExpand = (id) => {
    if (freerollExpandedId === id) {
      setFreerollExpandedId(null);
    } else {
      setFreerollExpandedId(id);
      fetchQualifications(id);
    }
  };

  const handleCreateFreeroll = async () => {
    if (freerollSubmitting || freerollSubmitRef.current) return;
    if (freerollsDisabled) { showToast('info', 'Freerolls Are Not Enabled For This Venue.'); return; }
    if (!freerollForm.name.trim()) { showToast('error', 'Freeroll Name Required'); return; }
    const scheduledDate = freerollForm.scheduled_date ? parseVenueLocalStart(freerollForm.scheduled_date, venueTz) : null;
    if (freerollForm.scheduled_date && !scheduledDate) {
      showToast('error', 'Enter A Valid Event Date And Time At The Venue.');
      return;
    }
    freerollSubmitRef.current = true;
    setFreerollSubmitting(true);
    try {
      const body = {
        name: freerollForm.name.trim(),
        description: freerollForm.description.trim() || null,
        qualification_type: freerollForm.qualification_type,
        qualification_threshold: freerollForm.qualification_threshold ? parseFloat(freerollForm.qualification_threshold) : 0,
        qualification_period: freerollForm.qualification_period,
        qualification_min_stakes: freerollForm.qualification_min_stakes || null,
        qualification_rules_text: freerollForm.qualification_rules_text || null,
        scheduled_date: scheduledDate?.toISOString() ?? null,
        prize_pool: freerollForm.prize_pool ? parseFloat(freerollForm.prize_pool) : 0,
        prize_description: freerollForm.prize_description || null,
        max_qualifiers: freerollForm.max_qualifiers ? parseInt(freerollForm.max_qualifiers, 10) : null,
        status: 'upcoming',
      };
      const res = await commanderFetch('/api/commander/freerolls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        showToast('error', extractError(json, 'Failed To Create Freeroll'));
        return;
      }
      showToast('success', 'Freeroll Created');
      setShowCreateFreeroll(false);
      setFreerollForm({
        name: '', description: '', qualification_type: 'cash_hours',
        qualification_threshold: '', qualification_period: 'weekly',
        qualification_min_stakes: '', qualification_rules_text: '',
        scheduled_date: '', prize_pool: '', prize_description: '', max_qualifiers: '',
      });
      fetchFreerolls();
      broadcastChange('settings');
      busEmit.celebration('confetti');
    } catch {
      showToast('error', 'Network Error');
    } finally {
      freerollSubmitRef.current = false;
      setFreerollSubmitting(false);
    }
  };

  const handleAddPlayer = async (freerollId) => {
    if (addPlayerRef.current) return;
    if (!addPlayerForm.player_name.trim()) { showToast('error', 'Player Name Required'); return; }
    addPlayerRef.current = true;
    try {
      const body = {
        ...(addPlayerForm.player_id ? { player_id: addPlayerForm.player_id } : {}),
        player_name: addPlayerForm.player_name.trim(),
        hours_logged: addPlayerForm.hours_logged ? parseFloat(addPlayerForm.hours_logged) : 0,
        custom_value: addPlayerForm.custom_value || null,
        manually_added: true,
        is_qualified: addPlayerForm.manually_added,
      };
      const res = await commanderFetch(`/api/commander/freerolls/${freerollId}/qualifications`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        showToast('error', extractError(json, 'Failed To Add Player'));
        return;
      }
      showToast('success', 'Player Added');
      setShowAddPlayer(null);
      setAddPlayerForm({ player_id: null, player_name: '', hours_logged: '', custom_value: '', manually_added: true });
      setMemberResults([]);
      fetchQualifications(freerollId);
      broadcastChange('settings');
    } catch {
      showToast('error', 'Network Error');
    } finally {
      addPlayerRef.current = false;
    }
  };

  const handleSyncQualifications = async (freerollId) => {
    if (syncingFreeroll || syncFreerollRef.current) return;
    syncFreerollRef.current = freerollId;
    setSyncingFreeroll(freerollId);
    try {
      await fetchQualifications(freerollId);
      broadcastChange('settings');
    } catch {
      showToast('error', 'Network Error During Refresh');
    } finally {
      syncFreerollRef.current = null;
      setSyncingFreeroll(null);
    }
  };

  const handleRemovePlayer = (freerollId, q) => {
    if (removePlayerRef.current) return;
    const queryParam = q.player_id
      ? `player_id=${encodeURIComponent(q.player_id)}`
      : (q.id ? `qualification_id=${encodeURIComponent(q.id)}` : '');
    if (!queryParam) return;
    requestConfirm(
      `Remove ${q.player_name || 'This Player'} From Qualifications?`,
      async () => {
        if (removePlayerRef.current) return;
        removePlayerRef.current = true;
        try {
          const res = await commanderFetch(`/api/commander/freerolls/${freerollId}/qualifications?${queryParam}`, {
            method: 'DELETE',
          });
          const json = await readJson(res);
          if (apiFailed(res, json)) {
            showToast('error', extractError(json, 'Failed To Remove Player'));
            return;
          }
          showToast('success', `${q.player_name || 'Player'} Removed`);
          fetchQualifications(freerollId);
          broadcastChange('settings');
        } catch {
          showToast('error', 'Network Error');
        } finally {
          removePlayerRef.current = false;
        }
      },
      { confirmLabel: 'Remove', variant: 'danger' }
    );
  };

  /* ── CSV Exports ── */
  const exportLeagueStandingsCsv = async (league, rows) => {
    if (!rows || rows.length === 0) {
      showToast('info', 'No Standings To Export Yet.');
      return;
    }
    const cfg = parseLeagueConfig(league.scoring_system);
    const headers = cfg.championship_enabled
      ? ['Rank', 'Player Name', 'Points', 'Events Played', 'Cashes', 'Wins', 'Qualified', 'Championship Stack', 'Earnings']
      : ['Rank', 'Player Name', 'Points', 'Events Played', 'Cashes', 'Wins', 'Earnings'];
    await triggerCsvDownload(
      `${String(league.name || 'league').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-standings.csv`,
      headers,
      rows.map((s, idx) => (
        cfg.championship_enabled
          ? [
            s.rank ?? idx + 1,
            s.player_name || s.display_name || 'Player',
            s.points ?? s.total_points ?? 0,
            s.events_played ?? 0,
            s.cashes ?? 0,
            s.wins ?? 0,
            s.qualified ? 'Yes' : 'No',
            s.championship_chips ?? 0,
            s.earnings ?? 0,
          ]
          : [
            s.rank ?? idx + 1,
            s.player_name || s.display_name || 'Player',
            s.points ?? s.total_points ?? 0,
            s.events_played ?? 0,
            s.cashes ?? 0,
            s.wins ?? 0,
            s.earnings ?? 0,
          ]
      ))
    );
    showToast('success', 'League Standings CSV Exported');
  };

  const exportFreerollQualifiersCsv = async (fr, rows) => {
    if (!rows || rows.length === 0) {
      showToast('info', 'No Qualifiers To Export Yet.');
      return;
    }
    await triggerCsvDownload(
      `${String(fr.name || 'freeroll').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-qualifiers.csv`,
      ['Player Name', 'Linked Account', 'Hours Logged', 'Custom Value', 'Status', 'Qualification Reason', 'Manual Override'],
      rows.map(q => [
        q.player_name || 'Player',
        q.player_id ? 'Yes' : 'Walk-In',
        q.hours_logged ?? 0,
        q.custom_value || '',
        rosterStatus(q),
        qualificationReason(fr, q),
        q.manually_added ? 'Yes' : 'No',
      ])
    );
    showToast('success', 'Freeroll Qualifiers CSV Exported');
  };

  /* ── Filtered Leagues & KPI Summary ── */
  const filteredLeagues = useMemo(() => {
    if (leagueStatusFilter === 'all') return leagues;
    return leagues.filter(l => String(l.status || '').toLowerCase() === leagueStatusFilter);
  }, [leagues, leagueStatusFilter]);

  const leagueKpis = useMemo(() => ({
    active: leagues.filter(l => l.status === 'active').length,
    players: leagues.reduce((sum, l) => sum + (Number(l.player_count) || 0), 0),
    prizePool: leagues.reduce((sum, l) => sum + (Number(l.prize_pool) || 0), 0),
  }), [leagues]);

  if (!staff) {
    return (
      <CommanderLayout title={isFreerollsRoute ? 'Free Rolls | Commander' : 'Leagues | Commander'} backHref="/commander/dashboard?card=tournaments">
        <SEOHead
          title={isFreerollsRoute ? 'Commander - Free Rolls' : 'Commander - Poker Leagues'}
          description="Club Commander Poker Room Management Tool."
          noindex={true}
        />
        <div className="cmd-page flex items-center justify-center">
          <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
        </div>
      </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title={isFreerollsRoute ? 'Free Rolls | Commander' : 'Leagues | Commander'} backHref="/commander/dashboard?card=tournaments">
      <SEOHead
        title={isFreerollsRoute ? 'Commander - Free Rolls' : 'Commander - Poker Leagues'}
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <div className="cmd-page">
        <div className="max-w-4xl mx-auto px-4 py-6 space-y-5">

          <PageBar
            title={isFreerollsRoute ? 'Free Rolls' : 'Leagues'}
            summary={isFreerollsRoute
              ? 'Manage Freeroll Events, Cash-Hour Thresholds, And Qualified Player Rosters.'
              : 'Run Season-Long Poker Leagues, Point Formulas, Drop-Week Rules, And Championship Finals.'}
            steps={isFreerollsRoute ? FREEROLL_TOUR_STEPS : LEAGUE_TOUR_STEPS}
          />

          {/* Toast */}
          {toast && (
            <div className={`p-3 rounded-lg text-sm font-medium flex items-center justify-between gap-2 ${toast.type === 'success'
              ? 'bg-[#1054AE]/15 border border-[#1054AE]/40 text-[#F2F7FF]'
              : toast.type === 'info'
                ? 'bg-[#1054AE]/10 border border-[#1054AE]/30 text-[#F2F7FF]'
                : 'bg-[#EF4444]/10 border border-[#EF4444]/30 text-[#EF4444]'
              }`}>
              <span>{toast.msg}</span>
              <button onClick={() => setToast(null)} aria-label="Dismiss Notification" className="opacity-70 hover:opacity-100">
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* ═══════════════════════════════════════════════════════ */}
          {/* POKER LEAGUES VIEW (/commander/leagues)                 */}
          {/* ═══════════════════════════════════════════════════════ */}
          {!isFreerollsRoute && (
            <>
              {/* KPI Summary Strip */}
              <div className="grid grid-cols-3 gap-3">
                <div className="cmd-panel p-3 text-center">
                  <Trophy className="w-4 h-4 text-[#F2F7FF] mx-auto mb-1" />
                  <p className="text-xl sm:text-2xl font-bold text-white">{leagueKpis.active}</p>
                  <p className="text-[11px] text-[#9FB3C8] font-semibold uppercase">Active Leagues</p>
                </div>
                <div className="cmd-panel p-3 text-center">
                  <Users className="w-4 h-4 text-[#F2F7FF] mx-auto mb-1" />
                  <p className="text-xl sm:text-2xl font-bold text-white">{leagueKpis.players.toLocaleString()}</p>
                  <p className="text-[11px] text-[#9FB3C8] font-semibold uppercase">Tracked Players</p>
                </div>
                <div className="cmd-panel p-3 text-center">
                  <DollarSign className="w-4 h-4 text-[#F2F7FF] mx-auto mb-1" />
                  <p className="text-xl sm:text-2xl font-bold text-white">${leagueKpis.prizePool.toLocaleString()}</p>
                  <p className="text-[11px] text-[#9FB3C8] font-semibold uppercase">Season Pools</p>
                </div>
              </div>

              {/* Action Bar: Templates Toggle + Filter + New Custom League */}
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 flex-wrap">
                  {[
                    { id: 'all', label: `All (${leagues.length})` },
                    { id: 'active', label: `Active (${leagueKpis.active})` },
                    { id: 'upcoming', label: 'Upcoming' },
                    { id: 'completed', label: 'Completed' },
                  ].map(f => (
                    <SatinChip
                      key={f.id}
                      active={leagueStatusFilter === f.id}
                      onClick={() => setLeagueStatusFilter(f.id)}
                      className="px-3 py-1.5 rounded-lg text-xs font-semibold"
                    >
                      {f.label}
                    </SatinChip>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <SatinButton
                    variant="secondary"
                    onClick={() => setShowTemplates(v => !v)}
                    className="px-3 py-2 rounded-lg text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5"
                  >
                    <Layers className="w-3.5 h-3.5" />
                    {showTemplates ? 'Hide Templates' : 'Show Templates (3)'}
                  </SatinButton>
                  <SatinButton
                    variant="primary"
                    onClick={() => (showCreateLeague ? (setShowCreateLeague(false), setEditingLeagueId(null)) : openCreateLeagueForm())}
                    data-tour="lg-create"
                    className="flex items-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-semibold text-white rounded-lg"
                  >
                    <Plus className="w-4 h-4" />
                    {showCreateLeague ? 'Close Builder' : 'New Custom League'}
                  </SatinButton>
                </div>
              </div>

              {/* 3 One-Click Editable Template Leagues */}
              {showTemplates && (
                <LeagueTemplatesSection
                  templates={templates}
                  launchingId={launchingTemplateId}
                  onOneClickLaunch={handleOneClickTemplateLaunch}
                  onCustomize={openCustomizeTemplateForm}
                />
              )}

              {/* Full League Builder / Editor */}
              {showCreateLeague && (
                <LeagueBuilderForm
                  form={leagueForm}
                  setForm={setLeagueForm}
                  isEdit={Boolean(editingLeagueId)}
                  templateBadge={activeTemplateBadge}
                  submitting={leagueSubmitting}
                  onSave={handleSaveLeague}
                  onCancel={() => {
                    setShowCreateLeague(false);
                    setEditingLeagueId(null);
                    setActiveTemplateBadge(null);
                  }}
                />
              )}

              {leaguesError && <LoadError message={leaguesError} onRetry={() => fetchLeagues()} />}

              {/* Leagues List */}
              {leaguesLoading ? (
                <div className="flex items-center justify-center py-12">
                  <Loader2 className="w-6 h-6 animate-spin text-[#F2F7FF]" />
                </div>
              ) : !leaguesError && filteredLeagues.length === 0 ? (
                <div className="cmd-panel p-8 text-center">
                  <Trophy className="w-12 h-12 text-[#8FA6BE] mx-auto mb-3" />
                  <p className="text-[#9FB3C8] mb-2">
                    {leagueStatusFilter === 'all'
                      ? 'No Poker Leagues Created Yet. Launch One Of The 3 Templates Above In One Click Or Build A Custom League.'
                      : `No ${leagueStatusFilter} Leagues Found.`}
                  </p>
                  {leagueStatusFilter !== 'all' && (
                    <button onClick={() => setLeagueStatusFilter('all')} className="text-xs text-[#F2F7FF] hover:underline">
                      Show All Leagues
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredLeagues.map(league => {
                    const isExpanded = leagueExpandedId === league.id;
                    const sc = STATUS_COLORS[league.status] || STATUS_COLORS.upcoming;
                    const leagueStandings = standings[league.id] || [];
                    const summary = standingsSummary[league.id] || null;
                    const cfg = parseLeagueConfig(league.scoring_system);
                    const scoringLabel = getScoringLabel(league.scoring_system);
                    const cadenceLabel = CADENCE_OPTIONS.find(c => c.value === cfg.cadence)?.label || 'Weekly';
                    const fundingLabel = FUNDING_SOURCES.find(f => f.value === cfg.funding_source)?.label || 'Season Pool';
                    const qualifyLabel = QUALIFY_MODES.find(q => q.value === cfg.championship_qualify_mode)?.label || 'Top Qualifiers';
                    const eventsScored = summary?.total_events ?? league.events_count ?? 0;

                    return (
                      <div key={league.id} className="cmd-panel overflow-hidden">
                        <button
                          aria-expanded={isExpanded}
                          onClick={() => handleLeagueExpand(league.id)}
                          className="w-full p-4 flex items-center gap-3 text-left hover:bg-[#132240] transition-colors"
                        >
                          <div className="w-10 h-10 rounded-xl bg-[#0C55C0]/10 flex items-center justify-center flex-shrink-0">
                            <img alt="" src={`${process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || ''}/images/smarterdesign/headers/series-seal.webp`} width="40" height="40" className="rounded-full" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <p className="font-semibold text-white truncate">{league.name}</p>
                              {league.season && (
                                <span className="px-2 py-0.5 rounded text-[10px] font-semibold uppercase bg-[#0D192E] border border-[#1E3A5F] text-[#BDD0E2]">
                                  {league.season}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-3 mt-1 text-xs text-[#9FB3C8] flex-wrap">
                              <span className="flex items-center gap-1"><Users className="w-3 h-3" /> {league.player_count || 0} Players</span>
                              <span className="flex items-center gap-1"><Calendar className="w-3 h-3" /> {eventsScored} Events</span>
                              <span>{scoringLabel}</span>
                              {Number(league.prize_pool) > 0 && (
                                <span className="flex items-center gap-0.5 text-[#F2F7FF] font-semibold">
                                  <DollarSign className="w-3 h-3" />{Number(league.prize_pool).toLocaleString()}
                                </span>
                              )}
                            </div>
                          </div>
                          <span className={`px-2 py-0.5 rounded text-xs font-medium uppercase ${sc.bg} ${sc.text}`}>{league.status}</span>
                          {isExpanded ? <ChevronUp className="w-4 h-4 text-[#9FB3C8]" /> : <ChevronDown className="w-4 h-4 text-[#9FB3C8]" />}
                        </button>

                        {isExpanded && (
                          <div className="px-4 pb-4 border-t border-[#1E3A5F] space-y-3">
                            {league.description && (
                              <p className="text-sm text-[#A9BDD1] mt-3 leading-relaxed">{league.description}</p>
                            )}

                            {/* 4-Card Rules Summary Strip */}
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3">
                              <div className="bg-[#0D192E] rounded-lg p-3 text-center border border-[#1E3A5F]/60">
                                <p className="text-[11px] text-[#9FB3C8] font-semibold uppercase">Scoring</p>
                                <p className="text-xs sm:text-sm font-bold text-white mt-0.5">{scoringLabel}</p>
                                <p className="text-[11px] text-[#8FA6BE] mt-0.5">
                                  +{cfg.participation} Show-Up{cfg.per_knockout > 0 ? ` · +${cfg.per_knockout}/KO` : ''}
                                </p>
                              </div>
                              <div className="bg-[#0D192E] rounded-lg p-3 text-center border border-[#1E3A5F]/60">
                                <p className="text-[11px] text-[#9FB3C8] font-semibold uppercase">Season Window</p>
                                <p className="text-xs sm:text-sm font-bold text-white mt-0.5">
                                  {league.season_start ? formatDateKey(league.season_start, { month: 'short', day: 'numeric' }) : 'TBD'}
                                  {' - '}
                                  {league.season_end ? formatDateKey(league.season_end, { month: 'short', day: 'numeric' }) : 'TBD'}
                                </p>
                                <p className="text-[11px] text-[#8FA6BE] mt-0.5">{cadenceLabel} · {cfg.game_variant}</p>
                              </div>
                              <div className="bg-[#0D192E] rounded-lg p-3 text-center border border-[#1E3A5F]/60">
                                <p className="text-[11px] text-[#9FB3C8] font-semibold uppercase">Season Rules</p>
                                <p className="text-xs sm:text-sm font-bold text-white mt-0.5">
                                  {cfg.best_n_events > 0
                                    ? `Best ${cfg.best_n_events} Events`
                                    : cfg.drop_lowest_n > 0
                                      ? `Drop ${cfg.drop_lowest_n} Lowest`
                                      : 'All Events Count'}
                                </p>
                                <p className="text-[11px] text-[#8FA6BE] mt-0.5">
                                  {cfg.min_events_to_qualify > 0 ? `Min ${cfg.min_events_to_qualify} Events To Qualify` : 'No Min Attendance'}
                                </p>
                              </div>
                              <div className="bg-[#0D192E] rounded-lg p-3 text-center border border-[#1E3A5F]/60">
                                <p className="text-[11px] text-[#9FB3C8] font-semibold uppercase">Championship</p>
                                <p className="text-xs sm:text-sm font-bold text-white mt-0.5 truncate">
                                  {cfg.championship_enabled ? cfg.championship_name : 'Leaderboard Only'}
                                </p>
                                <p className="text-[11px] text-[#8FA6BE] mt-0.5">
                                  {cfg.championship_enabled
                                    ? (cfg.championship_stack_mode === 'equal_stacks'
                                      ? `${cfg.championship_base_stack.toLocaleString()} Equal`
                                      : `${cfg.championship_chips_per_point} Chips/Pt`)
                                    : fundingLabel.split(' ')[0]}
                                </p>
                              </div>
                            </div>

                            {/* Compact Bonuses, Payouts & Tiebreaker Detail Strip */}
                            <div className="p-3 rounded-lg bg-[#0A1628] border border-[#1E3A5F] text-xs text-[#A9BDD1] space-y-1.5">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-semibold text-[#F2F7FF] flex items-center gap-1">
                                  <Shield className="w-3.5 h-3.5" /> Modifiers:
                                </span>
                                <span>{cfg.participation} Attendance</span>
                                {cfg.final_table_bonus > 0 && <span>· +{cfg.final_table_bonus} Final Table</span>}
                                {cfg.itm_bonus > 0 && <span>· +{cfg.itm_bonus} ITM Cash</span>}
                                {cfg.per_knockout > 0 && <span>· +{cfg.per_knockout} Per KO</span>}
                                {cfg.early_bird_bonus > 0 && <span>· +{cfg.early_bird_bonus} Early Bird</span>}
                                {cfg.buyin_multiplier && <span>· Buy-In Weighted</span>}
                              </div>
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-semibold text-[#F2F7FF]">Tiebreakers:</span>
                                <span>
                                  {cfg.tiebreakers.map(t => TIEBREAKER_OPTIONS.find(o => o.value === t)?.label || t).join(' > ')}
                                </span>
                              </div>
                              {cfg.championship_enabled && (
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-semibold text-[#F2F7FF] flex items-center gap-1">
                                    <Award className="w-3.5 h-3.5" /> Qualification:
                                  </span>
                                  <span>
                                    {qualifyLabel}
                                    {cfg.championship_qualify_mode === 'top_pct'
                                      ? ` (${cfg.championship_qualify_pct}%)`
                                      : cfg.championship_qualify_mode === 'min_points'
                                        ? ` (${cfg.championship_min_points}+ Pts)`
                                        : ` (Top ${cfg.championship_qualify_count})`}
                                  </span>
                                </div>
                              )}
                              {Array.isArray(cfg.payout_structure) && cfg.payout_structure.length > 0 && (
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-semibold text-[#F2F7FF]">Payouts ({fundingLabel}):</span>
                                  <span>
                                    {cfg.payout_structure.slice(0, 6).map(p => (
                                      `#${p.place} ${p.pct}%${Number(league.prize_pool) > 0 ? ` ($${Math.round(Number(league.prize_pool) * p.pct / 100).toLocaleString()})` : ''}`
                                    )).join(' · ')}
                                  </span>
                                </div>
                              )}
                            </div>

                            {/* Operator Action Bar */}
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <div className="flex items-center gap-2 flex-wrap">
                                <SatinButton
                                  variant="primary"
                                  onClick={() => openEditLeagueForm(league)}
                                  className="px-3 py-1.5 rounded-lg text-white text-xs font-semibold flex items-center gap-1.5"
                                >
                                  <Edit2 className="w-3.5 h-3.5" /> Edit League
                                </SatinButton>
                                <SatinButton
                                  variant="secondary"
                                  onClick={() => fetchStandings(league.id, { recalculate: true })}
                                  disabled={recalculatingId === league.id || standingsLoadingId === league.id}
                                  className="px-3 py-1.5 rounded-lg hover:bg-[#1B3753] text-[#F2F7FF] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                                >
                                  <RefreshCw className={`w-3.5 h-3.5 ${recalculatingId === league.id ? 'animate-spin' : ''}`} />
                                  {recalculatingId === league.id ? 'Recalculating...' : 'Recalculate'}
                                </SatinButton>
                                <SatinButton
                                  variant="secondary"
                                  onClick={() => openDuplicateLeagueForm(league)}
                                  className="px-3 py-1.5 rounded-lg hover:bg-[#1B3753] text-[#BDD0E2] text-xs font-semibold flex items-center gap-1.5"
                                >
                                  <Copy className="w-3.5 h-3.5" /> Next Season
                                </SatinButton>
                                <SatinButton
                                  variant="secondary"
                                  onClick={() => handleCopyRules(league)}
                                  className="px-3 py-1.5 rounded-lg hover:bg-[#1B3753] text-[#BDD0E2] text-xs font-semibold"
                                >
                                  Copy Rules
                                </SatinButton>
                                {league.status === 'active' && (
                                  <SatinButton
                                    variant="secondary"
                                    onClick={() => handleCloseLeague(league)}
                                    className="px-3 py-1.5 rounded-lg hover:bg-[#1B3753] text-[#BDD0E2] text-xs font-semibold"
                                  >
                                    Complete Season
                                  </SatinButton>
                                )}
                              </div>
                              <SatinButton
                                variant="secondary"
                                onClick={() => exportLeagueStandingsCsv(league, leagueStandings)}
                                disabled={standingsLoadingId === league.id || standingsError?.leagueId === league.id}
                                className="px-3 py-1.5 rounded-lg hover:bg-[#1B3753] text-[#F2F7FF] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                              >
                                <Download className="w-3.5 h-3.5" /> Export CSV
                              </SatinButton>
                            </div>

                            {/* Standings Table */}
                            {standingsLoadingId === league.id ? (
                              <div className="p-6 flex items-center justify-center bg-[#0D192E] rounded-lg">
                                <Loader2 className="w-5 h-5 animate-spin text-[#F2F7FF]" />
                              </div>
                            ) : standingsError?.leagueId === league.id ? (
                              <LoadError message={standingsError.message} onRetry={() => fetchStandings(league.id)} />
                            ) : leagueStandings.length > 0 ? (
                              <div>
                                <div className="flex items-center justify-between mb-2">
                                  <p className="text-xs text-[#9FB3C8] font-semibold uppercase tracking-wider">
                                    Standings ({leagueStandings.length} Players)
                                  </p>
                                  {cfg.championship_enabled && summary && (
                                    <span className="text-xs text-[#F2F7FF] font-semibold">
                                      {summary.qualified_count || 0} Qualified For {cfg.championship_name}
                                    </span>
                                  )}
                                </div>
                                <div className="space-y-1.5">
                                  {leagueStandings.slice(0, 50).map((s, i) => (
                                    <div
                                      key={s.player_key || s.player_id || i}
                                      className={`flex items-center gap-3 px-3 py-2 rounded-lg text-sm flex-wrap sm:flex-nowrap ${i < 3 ? 'bg-[#0C55C0]/15 border border-[#1054AE]/30' : 'bg-[#0D192E]'}`}
                                    >
                                      <span className={`font-bold text-base min-w-[24px] ${i < 3 ? 'text-[#F2F7FF]' : 'text-[#9FB3C8]'}`}>
                                        {s.rank ?? i + 1}
                                      </span>
                                      <div className="flex-1 min-w-[140px]">
                                        <div className="flex items-center gap-2 flex-wrap">
                                          <span className="font-medium text-white">{s.player_name || s.display_name || 'Player'}</span>
                                          {cfg.championship_enabled && s.qualified && (
                                            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase bg-[#1054AE]/25 border border-[#1054AE]/50 text-[#F2F7FF]">
                                              Qualified
                                            </span>
                                          )}
                                        </div>
                                        <div className="flex items-center gap-2 text-[11px] text-[#9FB3C8]">
                                          <span>{Number(s.events_played || 0)} Event{Number(s.events_played || 0) === 1 ? '' : 's'}</span>
                                          {Number(s.wins || 0) > 0 && <span>· {s.wins} Win{Number(s.wins) === 1 ? '' : 's'}</span>}
                                          {Number(s.cashes || 0) > 0 && <span>· {s.cashes} ITM</span>}
                                          {Number(s.earnings || 0) > 0 && <span>· ${Number(s.earnings).toLocaleString()}</span>}
                                        </div>
                                      </div>
                                      {cfg.championship_enabled && s.championship_chips != null && (
                                        <span className="text-xs text-[#BDD0E2] font-medium whitespace-nowrap">
                                          {Number(s.championship_chips).toLocaleString()} Chips
                                        </span>
                                      )}
                                      <span className="font-bold text-[#F2F7FF] whitespace-nowrap">
                                        {s.points || s.total_points || 0} Pts
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            ) : (
                              <div className="p-4 text-center text-[#9FB3C8] text-sm bg-[#0D192E] rounded-lg">
                                No Standings Yet. Every Finished Tournament In This Season Scores Automatically Here.
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {/* ═══════════════════════════════════════════════════════ */}
          {/* DEDICATED FREE ROLLS VIEW (?tab=freerolls ONLY)         */}
          {/* ═══════════════════════════════════════════════════════ */}
          {isFreerollsRoute && (
            <>
              {freerollsDisabled && (
                <div className="p-4 rounded-xl bg-[#1054AE]/10 border border-[#1054AE]/30 text-sm text-[#F2F7FF]">
                  Freeroll Tracking Is Not Provisioned For This Venue Yet. Contact Support To Enable Freeroll Qualification Tables.
                </div>
              )}

              <div className="grid grid-cols-3 gap-3" data-tour="lg-stats">
                <SatinButton variant={freerollFilter === 'active' ? 'primary' : 'secondary'}
                  onClick={() => setFreerollFilter(freerollFilter === 'active' ? null : 'active')}
                  className={`cmd-panel p-3 text-center transition-all cursor-pointer hover:bg-[#132240] ${freerollFilter === 'active' ? 'ring-2 ring-[#1054AE]' : ''}`}
                >
                  <Gift className="w-5 h-5 text-[#F2F7FF] mx-auto mb-1" />
                  <p className="text-2xl font-bold text-white">{freerolls.filter(f => ['qualifying', 'running'].includes(f.status)).length}</p>
                  <p className="text-xs text-[#9FB3C8] font-semibold uppercase">Active</p>
                </SatinButton>
                <SatinButton variant={freerollFilter === 'qualified' ? 'primary' : 'secondary'}
                  onClick={() => setFreerollFilter(freerollFilter === 'qualified' ? null : 'qualified')}
                  className={`cmd-panel p-3 text-center transition-all cursor-pointer hover:bg-[#132240] ${freerollFilter === 'qualified' ? 'ring-2 ring-[#1054AE]' : ''}`}
                >
                  <Users className="w-5 h-5 text-[#F2F7FF] mx-auto mb-1" />
                  <p className="text-2xl font-bold text-white">{freerolls.reduce((s, f) => s + (f.qualified_count || 0), 0)}</p>
                  <p className="text-xs text-[#9FB3C8] font-semibold uppercase">Qualified</p>
                </SatinButton>
                <SatinButton variant={freerollFilter === 'upcoming' ? 'primary' : 'secondary'}
                  onClick={() => setFreerollFilter(freerollFilter === 'upcoming' ? null : 'upcoming')}
                  className={`cmd-panel p-3 text-center transition-all cursor-pointer hover:bg-[#132240] ${freerollFilter === 'upcoming' ? 'ring-2 ring-[#1054AE]' : ''}`}
                >
                  <Calendar className="w-5 h-5 text-[#F2F7FF] mx-auto mb-1" />
                  <p className="text-2xl font-bold text-white">{freerolls.filter(f => f.status === 'upcoming').length}</p>
                  <p className="text-xs text-[#9FB3C8] font-semibold uppercase">Upcoming</p>
                </SatinButton>
              </div>

              {freerollFilter && (
                <div className="flex items-center justify-between px-3 py-2 bg-[#0D192E] rounded-lg border border-[#1E3A5F]">
                  <span className="text-xs text-[#A9BDD1]">Showing: <strong className="text-white capitalize">{freerollFilter}</strong> Freerolls</span>
                  <button onClick={() => setFreerollFilter(null)} className="text-xs text-[#9FB3C8] hover:text-white">Clear</button>
                </div>
              )}

              <div className="flex justify-end">
                <SatinButton variant="primary"
                  onClick={() => setShowCreateFreeroll(!showCreateFreeroll)}
                  disabled={freerollsDisabled}
                  data-tour="lg-create"
                  className="flex items-center gap-2 px-4 py-2 text-white font-semibold rounded-lg hover:bg-[#1565D0] transition-colors disabled:opacity-40"
                >
                  <Plus className="w-4 h-4" /> New Free Roll
                </SatinButton>
              </div>

              {showCreateFreeroll && !freerollsDisabled && (
                <div className="cmd-panel p-4 border-[#1054AE]/30 space-y-3">
                  <h2 className="font-semibold text-white">Create New Free Roll</h2>
                  <input
                    value={freerollForm.name}
                    onChange={e => setFreerollForm({ ...freerollForm, name: e.target.value })}
                    placeholder="Free Roll Name *"
                    className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1054AE] focus:outline-none"
                  />
                  <textarea
                    value={freerollForm.description}
                    onChange={e => setFreerollForm({ ...freerollForm, description: e.target.value })}
                    placeholder="Description (Optional)"
                    rows={2}
                    className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1054AE] focus:outline-none resize-vertical font-[inherit]"
                  />

                  <div className="p-3 bg-[#0D192E] rounded-lg border border-[#1E3A5F] space-y-3">
                    <p className="text-xs text-[#F2F7FF] font-semibold uppercase tracking-wider">Qualification Rules</p>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-xs text-[#9FB3C8] font-semibold block mb-1">Qualification Type</label>
                        <select
                          value={freerollForm.qualification_type}
                          onChange={e => setFreerollForm({ ...freerollForm, qualification_type: e.target.value })}
                          className="w-full px-3 py-2.5 bg-[#0A1628] border border-[#1E3A5F] rounded-lg text-white focus:border-[#1054AE] focus:outline-none"
                        >
                          {QUAL_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="text-xs text-[#9FB3C8] font-semibold block mb-1">Period</label>
                        <select
                          value={freerollForm.qualification_period}
                          onChange={e => setFreerollForm({ ...freerollForm, qualification_period: e.target.value })}
                          className="w-full px-3 py-2.5 bg-[#0A1628] border border-[#1E3A5F] rounded-lg text-white focus:border-[#1054AE] focus:outline-none"
                        >
                          {QUAL_PERIODS.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
                        </select>
                      </div>
                    </div>

                    {freerollForm.qualification_type !== 'open' && (
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="text-xs text-[#9FB3C8] font-semibold block mb-1">
                            {freerollForm.qualification_type === 'cash_hours' ? 'Hours Required' : 'Threshold'}
                          </label>
                          <input
                            type="number"
                            value={freerollForm.qualification_threshold}
                            onChange={e => setFreerollForm({ ...freerollForm, qualification_threshold: e.target.value })}
                            placeholder={freerollForm.qualification_type === 'cash_hours' ? '20' : '100'}
                            className="w-full px-3 py-2.5 bg-[#0A1628] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1054AE] focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="text-xs text-[#9FB3C8] font-semibold block mb-1">Min Stakes</label>
                          <input
                            value={freerollForm.qualification_min_stakes}
                            onChange={e => setFreerollForm({ ...freerollForm, qualification_min_stakes: e.target.value })}
                            placeholder="1/3"
                            className="w-full px-3 py-2.5 bg-[#0A1628] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1054AE] focus:outline-none"
                          />
                        </div>
                      </div>
                    )}

                    {freerollForm.qualification_type === 'custom' && (
                      <textarea
                        value={freerollForm.qualification_rules_text}
                        onChange={e => setFreerollForm({ ...freerollForm, qualification_rules_text: e.target.value })}
                        placeholder="Describe Custom Qualification Rules..."
                        rows={2}
                        className="w-full px-3 py-2.5 bg-[#0A1628] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1054AE] focus:outline-none resize-vertical font-[inherit]"
                      />
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="freeroll-event-date" className="text-xs text-[#9FB3C8] font-semibold block mb-1">Event Date ({venueTz})</label>
                      <input
                        id="freeroll-event-date"
                        type="datetime-local"
                        value={freerollForm.scheduled_date}
                        onChange={e => setFreerollForm({ ...freerollForm, scheduled_date: e.target.value })}
                        className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white focus:border-[#1054AE] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="text-xs text-[#9FB3C8] font-semibold block mb-1">Prize Pool $</label>
                      <input
                        type="number"
                        value={freerollForm.prize_pool}
                        onChange={e => setFreerollForm({ ...freerollForm, prize_pool: e.target.value })}
                        placeholder="500"
                        className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1054AE] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <input
                      value={freerollForm.prize_description}
                      onChange={e => setFreerollForm({ ...freerollForm, prize_description: e.target.value })}
                      placeholder="Prize Description (Optional)"
                      className="px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1054AE] focus:outline-none"
                    />
                    <input
                      type="number"
                      value={freerollForm.max_qualifiers}
                      onChange={e => setFreerollForm({ ...freerollForm, max_qualifiers: e.target.value })}
                      placeholder="Max Qualifiers"
                      className="px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1054AE] focus:outline-none"
                    />
                  </div>

                  <div className="flex gap-3 pt-1">
                    <button
                      onClick={() => setShowCreateFreeroll(false)}
                      className="flex-1 py-2.5 border border-[#445E77] rounded-lg text-[#A9BDD1] font-medium hover:bg-[#132240] transition-colors"
                    >
                      Cancel
                    </button>
                    <SatinButton variant="primary"
                      onClick={handleCreateFreeroll}
                      disabled={freerollSubmitting}
                      className="flex-[2] py-2.5 text-white rounded-lg font-semibold flex items-center justify-center gap-2 disabled:opacity-50 hover:bg-[#1565D0] transition-colors"
                    >
                      {freerollSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Create Free Roll
                    </SatinButton>
                  </div>
                </div>
              )}

              {freerollsError && <LoadError message={freerollsError} onRetry={() => fetchFreerolls()} />}

              {freerollsLoading ? (
                <div className="flex items-center justify-center py-12">
                  <Loader2 className="w-6 h-6 animate-spin text-[#F2F7FF]" />
                </div>
              ) : !freerollsError && freerolls.length === 0 ? (
                <div className="cmd-panel p-8 text-center">
                  <Gift className="w-12 h-12 text-[#8FA6BE] mx-auto mb-3" />
                  <p className="text-[#9FB3C8] mb-2">No Freerolls Created Yet.</p>
                  <p className="text-xs text-[#8FA6BE]">Create A Freeroll To Start Tracking Player Qualification By Cash Game Hours Or Custom Rules.</p>
                </div>
              ) : (() => {
                const filteredFreerolls = freerollFilter === 'active'
                  ? freerolls.filter(f => ['qualifying', 'running'].includes(f.status))
                  : freerollFilter === 'upcoming'
                    ? freerolls.filter(f => f.status === 'upcoming')
                    : freerollFilter === 'qualified'
                      ? freerolls.filter(f => (f.qualified_count || 0) > 0)
                      : freerolls;

                return filteredFreerolls.length === 0 ? (
                  <div className="cmd-panel p-8 text-center">
                    <Gift className="w-12 h-12 text-[#8FA6BE] mx-auto mb-3" />
                    <p className="text-[#9FB3C8] mb-2">No Matching Freerolls Found.</p>
                    <button onClick={() => setFreerollFilter(null)} className="text-xs text-[#F2F7FF] hover:underline">Show All</button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredFreerolls.map(fr => {
                      const isExpanded = freerollExpandedId === fr.id;
                      const sc = STATUS_COLORS[fr.status] || STATUS_COLORS.upcoming;
                      const frQuals = qualifications[fr.id] || [];
                      const qualificationRetired = fr.qualification_type === 'tournament_points';
                      const qualLabel = QUAL_TYPES.find(t => t.value === fr.qualification_type)?.label || 'Archived Qualification';

                      return (
                        <div key={fr.id} className="cmd-panel overflow-hidden">
                          <button
                            aria-expanded={isExpanded}
                            onClick={() => handleFreerollExpand(fr.id)}
                            className="w-full p-4 flex items-center gap-3 text-left hover:bg-[#132240] transition-colors"
                          >
                            <div className="w-10 h-10 rounded-xl bg-[#0C55C0]/10 flex items-center justify-center flex-shrink-0">
                              <img alt="" src={`${process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || ''}/images/smarterdesign/headers/poker_mtt-seal.webp`} width="40" height="40" className="rounded-full" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="font-semibold text-white truncate">{fr.name}</p>
                              <div className="flex items-center gap-3 mt-0.5 text-xs text-[#9FB3C8] flex-wrap">
                                <span className="flex items-center gap-1"><Target className="w-3 h-3" /> {qualLabel}</span>
                                <span className="flex items-center gap-1"><Users className="w-3 h-3" /> {fr.qualified_count || 0} Qualified</span>
                                {fr.prize_pool > 0 && <span className="flex items-center gap-1"><DollarSign className="w-3 h-3" /> ${fr.prize_pool}</span>}
                              </div>
                            </div>
                            <span className={`px-2 py-0.5 rounded text-xs font-medium uppercase ${sc.bg} ${sc.text}`}>{fr.status}</span>
                            {isExpanded ? <ChevronUp className="w-4 h-4 text-[#9FB3C8]" /> : <ChevronDown className="w-4 h-4 text-[#9FB3C8]" />}
                          </button>

                          {isExpanded && (
                            <div className="px-4 pb-4 border-t border-[#1E3A5F]">
                              {fr.description && (
                                <p className="text-sm text-[#A9BDD1] mt-3 leading-relaxed">{fr.description}</p>
                              )}

                              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3">
                                <div className="bg-[#0D192E] rounded-lg p-3 text-center">
                                  <p className="text-xs text-[#9FB3C8] font-semibold uppercase">Type</p>
                                  <p className="text-xs font-bold text-[#F2F7FF]">{qualLabel}</p>
                                </div>
                                <div className="bg-[#0D192E] rounded-lg p-3 text-center">
                                  <p className="text-xs text-[#9FB3C8] font-semibold uppercase">Threshold</p>
                                  <p className="text-sm font-bold text-white">
                                    {qualificationRetired ? 'Retired' : fr.qualification_type === 'open' ? 'Open'
                                      : fr.qualification_type === 'cash_hours' ? `${fr.qualification_threshold || 0}h`
                                        : fr.qualification_threshold || 'Custom'}
                                  </p>
                                </div>
                                <div className="bg-[#0D192E] rounded-lg p-3 text-center">
                                  <p className="text-xs text-[#9FB3C8] font-semibold uppercase">Period</p>
                                  <p className="text-sm font-bold text-white capitalize">{fr.qualification_period || 'N/A'}</p>
                                </div>
                                <div className="bg-[#0D192E] rounded-lg p-3 text-center">
                                  <p className="text-xs text-[#9FB3C8] font-semibold uppercase">Date</p>
                                  <p className="text-sm font-bold text-white">
                                    {formatFreerollDate(fr.scheduled_date, venueTz)}
                                  </p>
                                </div>
                              </div>

                              {fr.qualification_rules_text && (
                                <div className="mt-2 p-2 bg-[#0D192E]/50 rounded-lg text-xs text-[#A9BDD1] italic">
                                  {fr.qualification_rules_text}
                                </div>
                              )}

                              {qualificationRetired && <p className="mt-3 text-sm text-[#A9BDD1]">This Qualification Method Is Retired. Historical Records Remain Available.</p>}

                              <div className="mt-4">
                                <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
                                  <p className="text-xs text-[#9FB3C8] font-semibold uppercase tracking-wider">
                                    Player Qualifications ({frQuals.length})
                                  </p>
                                  <div className="flex items-center gap-2 flex-wrap">
                                    {fr.qualification_type === 'cash_hours' && (
                                      <SatinButton variant="primary"
                                        onClick={() => handleSyncQualifications(fr.id)}
                                        disabled={syncingFreeroll === fr.id}
                                        className="flex items-center gap-1 px-3 py-1.5 text-[#F2F7FF] text-xs font-semibold rounded-lg hover:bg-[#0C55C0]/20 transition-colors disabled:opacity-50"
                                      >
                                        <RefreshCw className={`w-3.5 h-3.5 ${syncingFreeroll === fr.id ? 'animate-spin' : ''}`} />
                                        {syncingFreeroll === fr.id ? 'Refreshing...' : 'Refresh Qualifications'}
                                      </SatinButton>
                                    )}
                                    <SatinButton variant="secondary"
                                      onClick={() => exportFreerollQualifiersCsv(fr, frQuals)}
                                      className="flex items-center gap-1 px-3 py-1.5 text-[#BDD0E2] text-xs font-semibold rounded-lg hover:bg-[#1B3753]"
                                    >
                                      <Download className="w-3.5 h-3.5" /> CSV
                                    </SatinButton>
                                    <SatinButton variant="primary"
                                      disabled={qualificationRetired}
                                      onClick={() => {
                                        setShowAddPlayer(showAddPlayer === fr.id ? null : fr.id);
                                        setAddPlayerForm({ player_id: null, player_name: '', hours_logged: '', custom_value: '', manually_added: true });
                                        setMemberResults([]);
                                      }}
                                      className="flex items-center gap-1 px-3 py-1.5 text-[#F2F7FF] text-xs font-semibold rounded-lg hover:bg-[#0C55C0]/20 transition-colors disabled:opacity-40"
                                    >
                                      <UserPlus className="w-3.5 h-3.5" /> Add Player
                                    </SatinButton>
                                  </div>
                                </div>

                                {showAddPlayer === fr.id && (
                                  <div className="mb-3 p-3 bg-[#0A1628] rounded-lg border border-[#1054AE]/25 space-y-2">
                                    <div className="relative">
                                      <Search className="w-4 h-4 text-[#8FA6BE] absolute left-3 top-2.5" />
                                      <input
                                        value={addPlayerForm.player_name}
                                        onChange={e => setAddPlayerForm({ ...addPlayerForm, player_name: e.target.value, player_id: null })}
                                        placeholder="Search Club Member Or Enter Walk-In Name *"
                                        className="w-full pl-9 pr-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE] focus:border-[#1054AE] focus:outline-none"
                                      />
                                      {addPlayerForm.player_id && (
                                        <span className="absolute right-2 top-2 px-2 py-0.5 rounded bg-[#1054AE]/20 text-[#F2F7FF] text-xs font-semibold">
                                          Linked Member
                                        </span>
                                      )}
                                    </div>

                                    {memberSearching && (
                                      <p className="text-xs text-[#9FB3C8]">Searching Members...</p>
                                    )}
                                    {memberResults.length > 0 && !addPlayerForm.player_id && (
                                      <div className="bg-[#0D192E] border border-[#2A4560] rounded-lg divide-y divide-[#1E3A5F] max-h-40 overflow-y-auto">
                                        {memberResults.map(m => {
                                          const mName = [m.first_name, m.last_name].filter(Boolean).join(' ') || m.display_name || m.name || 'Member';
                                          return (
                                            <button
                                              key={m.id || m.user_id}
                                              type="button"
                                              onClick={() => {
                                                setAddPlayerForm(prev => ({ ...prev, player_id: m.user_id ?? null, player_name: mName }));
                                                setMemberResults([]);
                                              }}
                                              className="w-full px-3 py-2 text-left hover:bg-[#132A42] flex items-center justify-between text-xs"
                                            >
                                              <span className="text-white font-medium">{mName}</span>
                                              <span className="text-[#F2F7FF]">{m.member_number ? `#${m.member_number}` : 'Select'}</span>
                                            </button>
                                          );
                                        })}
                                      </div>
                                    )}

                                    <div className="grid grid-cols-2 gap-2">
                                      {(fr.qualification_type === 'cash_hours' || fr.qualification_type === 'custom') && (
                                        <input
                                          type="number"
                                          step="0.5"
                                          value={addPlayerForm.hours_logged}
                                          onChange={e => setAddPlayerForm({ ...addPlayerForm, hours_logged: e.target.value })}
                                          placeholder="Hours Logged"
                                          className="px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE] focus:border-[#1054AE] focus:outline-none"
                                        />
                                      )}
                                    </div>
                                    {fr.qualification_type === 'custom' && (
                                      <input
                                        value={addPlayerForm.custom_value}
                                        onChange={e => setAddPlayerForm({ ...addPlayerForm, custom_value: e.target.value })}
                                        placeholder="Custom Qualification Value"
                                        className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE] focus:border-[#1054AE] focus:outline-none"
                                      />
                                    )}
                                    <div className="flex items-center gap-2">
                                      <label className="flex items-center gap-2 text-xs text-[#A9BDD1] cursor-pointer">
                                        <input
                                          type="checkbox"
                                          checked={addPlayerForm.manually_added}
                                          onChange={e => setAddPlayerForm({ ...addPlayerForm, manually_added: e.target.checked })}
                                          className="w-4 h-4 rounded border-[#1E3A5F] bg-[#0D192E] text-[#F2F7FF] focus:ring-[#1054AE]"
                                        />
                                        Auto-Qualify (Skip Threshold)
                                      </label>
                                    </div>
                                    <div className="flex gap-2">
                                      <button
                                        onClick={() => setShowAddPlayer(null)}
                                        className="px-3 py-1.5 text-xs text-[#9FB3C8] border border-[#445E77] rounded-lg hover:bg-[#132240]"
                                      >
                                        Cancel
                                      </button>
                                      <SatinButton variant="primary"
                                        onClick={() => handleAddPlayer(fr.id)}
                                        className="px-4 py-1.5 text-xs text-white font-semibold rounded-lg hover:bg-[#1565D0]"
                                      >
                                        Add
                                      </SatinButton>
                                    </div>
                                  </div>
                                )}

                                {qualsLoadingId === fr.id ? (
                                  <div className="p-6 flex items-center justify-center bg-[#0D192E] rounded-lg">
                                    <Loader2 className="w-5 h-5 animate-spin text-[#F2F7FF]" />
                                  </div>
                                ) : rosterErrors[fr.id] ? (
                                  <LoadError message={rosterErrors[fr.id]} onRetry={() => fetchQualifications(fr.id)} />
                                ) : frQuals.length > 0 ? (
                                  <FreerollRoster key={fr.id} event={fr} rows={frQuals}
                                    onRefresh={id => fetchQualifications(id, true)} onRemove={handleRemovePlayer} />
                                ) : (
                                  <div className="p-4 text-center text-[#9FB3C8] text-sm bg-[#0D192E] rounded-lg">
                                    {fr.qualification_type === 'cash_hours'
                                      ? 'No Players Tracked Yet. Add A Player To Record Qualifying Hours.'
                                      : 'No Players Tracked Yet, Use "Add Player" To Start Tracking Qualification'}
                                  </div>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </>
          )}
        </div>
      </div>

      <ConfirmDialog />
    </CommanderLayout>
  );
}
