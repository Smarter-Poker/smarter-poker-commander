/**
 * Leagues & Free Rolls Management
 * /commander/leagues
 * Staff page for managing inter-club leagues, seasons, standings,
 * AND freeroll events with member autocomplete, edit/close controls, and CSV export.
 */
import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Trophy, Plus, Users, Calendar, DollarSign, Loader2, ChevronDown, ChevronUp,
  Gift, Target, UserPlus, Trash2, Check, RefreshCw, Edit2, Download, Search, X
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import PageBar from '../../src/components/commander/shared/PageBar';
import { formatDateKey, isDateKey } from '../../src/lib/commander/businessDate';
import useVenueTimeZone from '../../src/hooks/useVenueTimeZone';
import { downloadCsv } from '../../src/lib/commander/reportExport';
import { apiData, asArray, apiFailed, readJson } from '../../src/lib/commander/apiShape';

const STATUS_COLORS = {
  active: { bg: 'bg-[#31A24C]/10', text: 'text-[#31A24C]' },
  completed: { bg: 'bg-[#9FB3C8]/10', text: 'text-[#9FB3C8]' },
  upcoming: { bg: 'bg-[#0C55C0]/10', text: 'text-[#86DAFF]' },
  qualifying: { bg: 'bg-[#0C55C0]/10', text: 'text-[#86DAFF]' },
  closed: { bg: 'bg-[#EF4444]/10', text: 'text-[#EF4444]' },
  running: { bg: 'bg-[#31A24C]/10', text: 'text-[#31A24C]' },
  cancelled: { bg: 'bg-[#9FB3C8]/10', text: 'text-[#9FB3C8]' }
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

const LEAGUE_STEPS = [
  {
    title: 'Leagues Or Free Rolls',
    body: 'Switch Between Season Leagues And Freeroll Events With Their Qualification Rules.',
    target: '[data-tour="lg-tabs"]',
  },
  {
    title: 'Create One',
    body: 'Start A New League Or Free Roll. Free Rolls Qualify Players By Cash Game Hours Or Custom Rules.',
    target: '[data-tour="lg-create"]',
  },
  {
    title: 'Quick Filters',
    body: 'On The Free Rolls Tab, Tap Active, Qualified Or Upcoming To Filter The List. Tap Again To Clear.',
    target: '[data-tour="lg-stats"]',
  },
  {
    title: 'Standings And Qualifiers',
    body: 'Tap Any League Or Free Roll To Expand It, Edit Details, Search Linked Members, Or Export CSV.',
  },
];

function extractError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  return fallback;
}

function triggerCsvDownload(filename, headers, rows) {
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
    ...(venueTz ? { timeZone: venueTz } : {})
  });
}

export default function LeaguesAndFreerollsManagement() {
  const { requestConfirm, ConfirmDialog } = useConfirmAction();
  const venueTz = useVenueTimeZone();

  useEffect(() => { busEmit.sessionStart('commander-leagues'); }, []);
  const router = useRouter();
  const [staff, setStaff] = useState(null);
  const activeTab = router.query.tab === 'freerolls' ? 'freerolls' : 'leagues';
  const setActiveTab = (tab) => {
    if (tab === activeTab) return;
    const query = { ...router.query };
    if (tab === 'freerolls') query.tab = tab;
    else delete query.tab;
    router.push({ pathname: router.pathname, query }, undefined, { shallow: true, scroll: false });
  };
  const [toast, setToast] = useState(null);

  // Single authoritative toast timer (P0-12: removed duplicate setTimeout race)
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const showToast = useCallback((type, msg) => {
    setToast({ type, msg });
  }, []);

  /* ── Leagues state ── */
  const [leagues, setLeagues] = useState([]);
  const [leaguesLoading, setLeaguesLoading] = useState(true);
  const [leaguesError, setLeaguesError] = useState(null);
  const [showCreateLeague, setShowCreateLeague] = useState(false);
  const [editingLeagueId, setEditingLeagueId] = useState(null);
  const [leagueExpandedId, setLeagueExpandedId] = useState(null);
  const [standings, setStandings] = useState({});
  const [standingsLoadingId, setStandingsLoadingId] = useState(null);
  const [leagueSubmitting, setLeagueSubmitting] = useState(false);
  const [leagueForm, setLeagueForm] = useState({
    name: '', description: '', scoring_system: 'points',
    season_start: '', season_end: '', prize_pool: '', status: 'active'
  });

  /* ── Freerolls state ── */
  const [freerolls, setFreerolls] = useState([]);
  const [freerollsLoading, setFreerollsLoading] = useState(true);
  const [freerollsError, setFreerollsError] = useState(null);
  const [freerollsDisabled, setFreerollsDisabled] = useState(false);
  const [showCreateFreeroll, setShowCreateFreeroll] = useState(false);
  const [freerollExpandedId, setFreerollExpandedId] = useState(null);
  const [qualifications, setQualifications] = useState({});
  const [qualsLoadingId, setQualsLoadingId] = useState(null);
  const [freerollSubmitting, setFreerollSubmitting] = useState(false);
  const [showAddPlayer, setShowAddPlayer] = useState(null);
  const [addPlayerForm, setAddPlayerForm] = useState({
    player_id: null, player_name: '', hours_logged: '', custom_value: '', manually_added: true
  });
  const [memberResults, setMemberResults] = useState([]);
  const [memberSearching, setMemberSearching] = useState(false);
  const [syncingFreeroll, setSyncingFreeroll] = useState(null);
  const [freerollFilter, setFreerollFilter] = useState(null);
  const [freerollForm, setFreerollForm] = useState({
    name: '', description: '', qualification_type: 'cash_hours',
    qualification_threshold: '', qualification_period: 'weekly',
    qualification_min_stakes: '', qualification_rules_text: '',
    scheduled_date: '', prize_pool: '', prize_description: '', max_qualifiers: ''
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
      setLeaguesLoading(false);
    }
  }, []);

  /* ── Fetch freerolls ── */
  const fetchFreerolls = useCallback(async (signal = undefined) => {
    setFreerollsLoading(true);
    try {
      const res = await commanderFetch('/api/commander/freerolls?limit=100', signal ? { signal } : {});
      const json = await readJson(res);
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
      setFreerollsLoading(false);
    }
  }, []);

  const fetchAll = useCallback(() => {
    fetchLeagues();
    fetchFreerolls();
  }, [fetchLeagues, fetchFreerolls]);

  useEffect(() => {
    if (!staff) return;
    const c = new AbortController();
    fetchLeagues(c.signal);
    fetchFreerolls(c.signal);
    return () => c.abort();
  }, [staff, fetchLeagues, fetchFreerolls]);

  useCommanderSync(staff?.venue_id || '', () => { fetchAll(); }, { entities: ['tournaments', 'settings'] });

  /* ── Member autocomplete for Add Freeroll Qualifier (P1-08) ── */
  useEffect(() => {
    if (!showAddPlayer) { setMemberResults([]); return; }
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
  }, [showAddPlayer, addPlayerForm.player_name, addPlayerForm.player_id]);

  /* ── League standings (P0-12: removed stray setFreerollsLoading(false)) ── */
  const fetchStandings = async (leagueId) => {
    setStandingsLoadingId(leagueId);
    try {
      const res = await commanderFetch(`/api/commander/leagues/${leagueId}/standings`);
      const json = await readJson(res);
      if (!apiFailed(res, json)) {
        setStandings(prev => ({ ...prev, [leagueId]: asArray(apiData(json).standings) }));
      } else {
        showToast('error', extractError(json, 'Could Not Load Standings'));
      }
    } catch (err) {
      console.warn(err);
      showToast('error', 'Could Not Load Standings');
    } finally {
      setStandingsLoadingId(null);
    }
  };

  const handleLeagueExpand = (id) => {
    if (leagueExpandedId === id) {
      setLeagueExpandedId(null);
    } else {
      setLeagueExpandedId(id);
      if (!standings[id]) fetchStandings(id);
    }
  };

  /* ── Create or Update league (P0-12 & P1-08) ── */
  const openCreateLeagueForm = () => {
    setEditingLeagueId(null);
    setLeagueForm({ name: '', description: '', scoring_system: 'points', season_start: '', season_end: '', prize_pool: '', status: 'active' });
    setShowCreateLeague(true);
  };

  const openEditLeagueForm = (league) => {
    setEditingLeagueId(league.id);
    setLeagueForm({
      name: league.name || '',
      description: league.description || '',
      scoring_system: league.scoring_system || 'points',
      season_start: String(league.season_start || '').slice(0, 10),
      season_end: String(league.season_end || '').slice(0, 10),
      prize_pool: league.prize_pool != null ? String(league.prize_pool) : '',
      status: league.status || 'active',
    });
    setShowCreateLeague(true);
  };

  const handleSaveLeague = async () => {
    if (!leagueForm.name.trim()) { showToast('error', 'League Name Required'); return; }
    if (leagueForm.season_start && leagueForm.season_end && new Date(leagueForm.season_end) < new Date(leagueForm.season_start)) {
      showToast('error', 'Season End Must Not Be Before Season Start');
      return;
    }
    setLeagueSubmitting(true);
    try {
      const isEdit = Boolean(editingLeagueId);
      const body = {
        name: leagueForm.name.trim(),
        description: leagueForm.description.trim() || null,
        scoring_system: leagueForm.scoring_system,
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
        body: JSON.stringify(body)
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        showToast('error', extractError(json, isEdit ? 'Failed To Update League' : 'Failed To Create League'));
        return;
      }
      showToast('success', isEdit ? 'League Updated' : 'League Created');
      setShowCreateLeague(false);
      setEditingLeagueId(null);
      setLeagueForm({ name: '', description: '', scoring_system: 'points', season_start: '', season_end: '', prize_pool: '', status: 'active' });
      fetchLeagues();
      broadcastChange('settings');
      if (!isEdit) busEmit.celebration('confetti');
    } catch {
      showToast('error', 'Network Error');
    } finally {
      setLeagueSubmitting(false);
    }
  };

  const handleCloseLeague = (league) => {
    requestConfirm(
      `Mark "${league.name}" As Completed? Standings Will Remain Viewable.`,
      async () => {
        try {
          const res = await commanderFetch(`/api/commander/leagues/${league.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'completed' })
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
        }
      },
      { confirmLabel: 'Complete League', variant: 'warning' }
    );
  };

  /* ── Freeroll qualifications ── */
  const fetchQualifications = async (freerollId) => {
    setQualsLoadingId(freerollId);
    try {
      const res = await commanderFetch(`/api/commander/freerolls/${freerollId}/qualifications`);
      const json = await readJson(res);
      if (!apiFailed(res, json)) {
        setQualifications(prev => ({ ...prev, [freerollId]: asArray(apiData(json).qualifications) }));
      } else {
        showToast('error', extractError(json, 'Could Not Load Qualifications'));
      }
    } catch (err) {
      console.warn(err);
      showToast('error', 'Could Not Load Qualifications');
    } finally {
      setQualsLoadingId(null);
    }
  };

  const handleFreerollExpand = (id) => {
    if (freerollExpandedId === id) {
      setFreerollExpandedId(null);
    } else {
      setFreerollExpandedId(id);
      if (!qualifications[id]) fetchQualifications(id);
    }
  };

  /* ── Create freeroll (P0-12: parse JSON before status check) ── */
  const handleCreateFreeroll = async () => {
    if (freerollsDisabled) { showToast('info', 'Freerolls Are Not Enabled For This Venue.'); return; }
    if (!freerollForm.name.trim()) { showToast('error', 'Freeroll Name Required'); return; }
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
        scheduled_date: freerollForm.scheduled_date ? new Date(freerollForm.scheduled_date).toISOString() : null,
        prize_pool: freerollForm.prize_pool ? parseFloat(freerollForm.prize_pool) : 0,
        prize_description: freerollForm.prize_description || null,
        max_qualifiers: freerollForm.max_qualifiers ? parseInt(freerollForm.max_qualifiers, 10) : null,
        status: 'upcoming'
      };
      const res = await commanderFetch('/api/commander/freerolls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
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
        scheduled_date: '', prize_pool: '', prize_description: '', max_qualifiers: ''
      });
      fetchFreerolls();
      broadcastChange('settings');
      busEmit.celebration('confetti');
    } catch {
      showToast('error', 'Network Error');
    } finally {
      setFreerollSubmitting(false);
    }
  };

  /* ── Add player qualification (with optional linked player_id from autocomplete) ── */
  const handleAddPlayer = async (freerollId) => {
    if (!addPlayerForm.player_name.trim()) { showToast('error', 'Player Name Required'); return; }
    try {
      const body = {
        ...(addPlayerForm.player_id ? { player_id: addPlayerForm.player_id } : {}),
        player_name: addPlayerForm.player_name.trim(),
        hours_logged: addPlayerForm.hours_logged ? parseFloat(addPlayerForm.hours_logged) : 0,
        custom_value: addPlayerForm.custom_value || null,
        manually_added: true,
        is_qualified: addPlayerForm.manually_added
      };
      const res = await commanderFetch(`/api/commander/freerolls/${freerollId}/qualifications`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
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
    }
  };

  /* ── Sync qualifications snapshot ── */
  const handleSyncQualifications = async (freerollId) => {
    setSyncingFreeroll(freerollId);
    try {
      showToast('info', 'Qualification Sync Runs Automatically Every 6 Hours. Re-Fetching Latest Snapshot.');
      await fetchQualifications(freerollId);
      broadcastChange('settings');
    } catch {
      showToast('error', 'Network Error During Refresh');
    } finally {
      setSyncingFreeroll(null);
    }
  };

  /* ── Remove player qualification (uses ConfirmDialog instead of native confirm) ── */
  const handleRemovePlayer = (freerollId, q) => {
    const queryParam = q.player_id
      ? `player_id=${encodeURIComponent(q.player_id)}`
      : (q.id ? `qualification_id=${encodeURIComponent(q.id)}` : '');
    if (!queryParam) return;
    requestConfirm(
      `Remove ${q.player_name || 'This Player'} From Qualifications?`,
      async () => {
        try {
          const res = await commanderFetch(`/api/commander/freerolls/${freerollId}/qualifications?${queryParam}`, {
            method: 'DELETE'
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
        }
      },
      { confirmLabel: 'Remove', variant: 'danger' }
    );
  };

  /* ── CSV Exports (P1-08) ── */
  const exportLeagueStandingsCsv = (league, rows) => {
    if (!rows || rows.length === 0) {
      showToast('info', 'No Standings To Export Yet.');
      return;
    }
    triggerCsvDownload(
      `${String(league.name || 'league').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-standings.csv`,
      ['Rank', 'Player Name', 'Points', 'Events Played', 'Cashes', 'Wins', 'Earnings'],
      rows.map((s, idx) => [
        s.rank ?? idx + 1,
        s.player_name || s.display_name || 'Player',
        s.points ?? s.total_points ?? 0,
        s.events_played ?? 0,
        s.cashes ?? 0,
        s.wins ?? 0,
        s.earnings ?? 0
      ])
    );
    showToast('success', 'League Standings CSV Exported');
  };

  const exportFreerollQualifiersCsv = (fr, rows) => {
    if (!rows || rows.length === 0) {
      showToast('info', 'No Qualifiers To Export Yet.');
      return;
    }
    triggerCsvDownload(
      `${String(fr.name || 'freeroll').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-qualifiers.csv`,
      ['Player Name', 'Linked Account', 'Hours Logged', 'Custom Value', 'Status', 'Manual Override'],
      rows.map(q => [
        q.player_name || 'Player',
        q.player_id ? 'Yes' : 'Walk-In',
        q.hours_logged ?? 0,
        q.custom_value || '',
        q.is_qualified ? 'Qualified' : 'In Progress',
        q.manually_added ? 'Yes' : 'No'
      ])
    );
    showToast('success', 'Freeroll Qualifiers CSV Exported');
  };

  if (!staff) {
    return (
      <CommanderLayout title={activeTab === 'freerolls' ? 'Free Rolls | Commander' : 'Leagues | Commander'} backHref="/commander/dashboard?card=tournaments">
        <SEOHead title="Commander - Leagues & Free Rolls" description="Club Commander Poker Room Management Tool." noindex={true} />
        <div className="cmd-page flex items-center justify-center">
          <Loader2 className="w-8 h-8 animate-spin text-[#86DAFF]" />
        </div>
      </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title={activeTab === 'freerolls' ? 'Free Rolls | Commander' : 'Leagues | Commander'} backHref="/commander/dashboard?card=tournaments">
      <SEOHead title="Commander - Leagues & Free Rolls" description="Club Commander Poker Room Management Tool." noindex={true} />
      <div className="cmd-page">
        <div className="max-w-3xl mx-auto px-4 py-6 space-y-4">

          <PageBar
            title={activeTab === 'freerolls' ? 'Free Rolls' : 'Leagues'}
            summary="Manage Leagues, Seasons, And Freeroll Qualification."
            steps={LEAGUE_STEPS}
          >
            <div className="flex flex-1 gap-1 p-1 bg-[#0D192E] rounded-xl" data-tour="lg-tabs">
              <button
                onClick={() => setActiveTab('leagues')}
                className={`flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold transition-all ${activeTab === 'leagues'
                  ? 'bg-[#0C55C0] text-white shadow-lg shadow-[#1981EC]/20'
                  : 'text-[#9FB3C8] hover:text-white hover:bg-[#132240]'
                  }`}
              >
                <Trophy className="w-4 h-4" /> Leagues
              </button>
              <button
                onClick={() => setActiveTab('freerolls')}
                className={`flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold transition-all ${activeTab === 'freerolls'
                  ? 'bg-[#0C55C0] text-white shadow-lg shadow-[#1981EC]/20'
                  : 'text-[#9FB3C8] hover:text-white hover:bg-[#132240]'
                  }`}
              >
                <Gift className="w-4 h-4" /> Free Rolls
              </button>
            </div>
          </PageBar>

          {/* Toast (P0-12: proper info cyan styling vs success green vs error red) */}
          {toast && (
            <div className={`p-3 rounded-lg text-sm font-medium flex items-center justify-between gap-2 ${toast.type === 'success'
              ? 'bg-[#10B981]/10 border border-[#10B981]/30 text-[#10B981]'
              : toast.type === 'info'
                ? 'bg-[#22D3EE]/10 border border-[#22D3EE]/30 text-[#86DAFF]'
                : 'bg-[#EF4444]/10 border border-[#EF4444]/30 text-[#EF4444]'
              }`}>
              <span>{toast.msg}</span>
              <button onClick={() => setToast(null)} aria-label="Dismiss Notification" className="opacity-70 hover:opacity-100">
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* LEAGUES TAB */}
          {activeTab === 'leagues' && (
            <>
              <div className="flex justify-end">
                <button
                  onClick={() => (showCreateLeague ? (setShowCreateLeague(false), setEditingLeagueId(null)) : openCreateLeagueForm())}
                  data-tour="lg-create"
                  className="flex items-center gap-2 px-4 py-2 cmd-btn cmd-btn-primary font-medium rounded-lg"
                >
                  <Plus className="w-4 h-4" /> {showCreateLeague ? 'Close Form' : 'New League'}
                </button>
              </div>

              {showCreateLeague && (
                <div className="cmd-panel p-4 border-[#1981EC]/30 space-y-3">
                  <h2 className="font-semibold text-white">{editingLeagueId ? 'Edit League' : 'Create New League'}</h2>
                  <input
                    value={leagueForm.name}
                    onChange={e => setLeagueForm({ ...leagueForm, name: e.target.value })}
                    placeholder="League Name *"
                    className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1981EC] focus:outline-none"
                  />
                  <textarea
                    value={leagueForm.description}
                    onChange={e => setLeagueForm({ ...leagueForm, description: e.target.value })}
                    placeholder="Description (Optional)"
                    rows={2}
                    className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1981EC] focus:outline-none resize-vertical font-[inherit]"
                  />
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    <select
                      value={leagueForm.scoring_system}
                      onChange={e => setLeagueForm({ ...leagueForm, scoring_system: e.target.value })}
                      className="px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white focus:border-[#1981EC] focus:outline-none"
                    >
                      <option value="points">Points System</option>
                      <option value="bounty">Bounty System</option>
                      <option value="chips">Chip Count</option>
                      <option value="custom">Custom</option>
                    </select>
                    <input
                      value={leagueForm.prize_pool}
                      onChange={e => setLeagueForm({ ...leagueForm, prize_pool: e.target.value })}
                      placeholder="Prize Pool $"
                      type="number"
                      min="0"
                      className="px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1981EC] focus:outline-none"
                    />
                    {editingLeagueId && (
                      <select
                        value={leagueForm.status}
                        onChange={e => setLeagueForm({ ...leagueForm, status: e.target.value })}
                        className="px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white focus:border-[#1981EC] focus:outline-none"
                      >
                        <option value="upcoming">Upcoming</option>
                        <option value="active">Active</option>
                        <option value="completed">Completed</option>
                        <option value="closed">Closed</option>
                      </select>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs text-[#9FB3C8] font-semibold block mb-1">Season Start</label>
                      <input
                        type="date"
                        value={leagueForm.season_start}
                        onChange={e => setLeagueForm({ ...leagueForm, season_start: e.target.value })}
                        className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white focus:border-[#1981EC] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="text-xs text-[#9FB3C8] font-semibold block mb-1">Season End</label>
                      <input
                        type="date"
                        value={leagueForm.season_end}
                        onChange={e => setLeagueForm({ ...leagueForm, season_end: e.target.value })}
                        className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white focus:border-[#1981EC] focus:outline-none"
                      />
                    </div>
                  </div>
                  <div className="flex gap-3 pt-1">
                    <button
                      onClick={() => { setShowCreateLeague(false); setEditingLeagueId(null); }}
                      className="flex-1 py-2.5 border border-[#445E77] rounded-lg text-[#A9BDD1] font-medium hover:bg-[#132240] transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={handleSaveLeague}
                      disabled={leagueSubmitting}
                      className="flex-[2] py-2.5 cmd-btn cmd-btn-primary rounded-lg font-semibold flex items-center justify-center gap-2 disabled:opacity-50"
                    >
                      {leagueSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : editingLeagueId ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                      {editingLeagueId ? 'Save Changes' : 'Create League'}
                    </button>
                  </div>
                </div>
              )}

              {leaguesError && <LoadError message={leaguesError} onRetry={() => fetchLeagues()} />}

              {leaguesLoading ? (
                <div className="flex items-center justify-center py-12">
                  <Loader2 className="w-6 h-6 animate-spin text-[#86DAFF]" />
                </div>
              ) : !leaguesError && leagues.length === 0 ? (
                <div className="cmd-panel p-8 text-center">
                  <Trophy className="w-12 h-12 text-[#8FA6BE] mx-auto mb-3" />
                  <p className="text-[#9FB3C8] mb-4">No Leagues Created Yet. Tap &ldquo;New League&rdquo; To Get Started.</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {leagues.map(league => {
                    const isExpanded = leagueExpandedId === league.id;
                    const sc = STATUS_COLORS[league.status] || STATUS_COLORS.upcoming;
                    const leagueStandings = standings[league.id] || [];
                    return (
                      <div key={league.id} className="overflow-hidden rounded-xl border border-[#37536C] bg-gradient-to-br from-[#162D43] to-[#081522]">
                        <button
                          aria-expanded={isExpanded}
                          onClick={() => handleLeagueExpand(league.id)}
                          className="w-full p-4 flex items-center gap-3 text-left hover:bg-[#132240] transition-colors"
                        >
                          <div className="w-10 h-10 rounded-xl bg-[#0C55C0]/10 flex items-center justify-center flex-shrink-0">
                            <img alt="" src={`${process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || ''}/images/smarterdesign/headers/series-seal.webp`} width="40" height="40" className="rounded-full" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="font-semibold text-white truncate">{league.name}</p>
                            <div className="flex items-center gap-3 mt-0.5 text-xs text-[#9FB3C8]">
                              <span className="flex items-center gap-1"><Users className="w-3 h-3" /> {league.player_count || 0} Players</span>
                              {league.prize_pool > 0 && <span className="flex items-center gap-1"><DollarSign className="w-3 h-3" /> ${league.prize_pool}</span>}
                            </div>
                          </div>
                          <span className={`px-2 py-0.5 rounded text-xs font-medium uppercase ${sc.bg} ${sc.text}`}>{league.status}</span>
                          {isExpanded ? <ChevronUp className="w-4 h-4 text-[#9FB3C8]" /> : <ChevronDown className="w-4 h-4 text-[#9FB3C8]" />}
                        </button>

                        {isExpanded && (
                          <div className="px-4 pb-4 border-t border-[#1E3A5F]">
                            {league.description && (
                              <p className="text-sm text-[#A9BDD1] mt-3 leading-relaxed">{league.description}</p>
                            )}
                            <div className="grid grid-cols-3 gap-2 mt-3">
                              <div className="bg-[#0D192E] rounded-lg p-3 text-center">
                                <p className="text-xs text-[#9FB3C8] font-semibold uppercase">Scoring</p>
                                <p className="text-sm font-bold text-white capitalize">{league.scoring_system || 'Points'}</p>
                              </div>
                              <div className="bg-[#0D192E] rounded-lg p-3 text-center">
                                <p className="text-xs text-[#9FB3C8] font-semibold uppercase">Start</p>
                                <p className="text-sm font-bold text-white">
                                  {league.season_start ? formatDateKey(league.season_start, { month: 'short', day: 'numeric' }) : 'TBD'}
                                </p>
                              </div>
                              <div className="bg-[#0D192E] rounded-lg p-3 text-center">
                                <p className="text-xs text-[#9FB3C8] font-semibold uppercase">End</p>
                                <p className="text-sm font-bold text-white">
                                  {league.season_end ? formatDateKey(league.season_end, { month: 'short', day: 'numeric' }) : 'TBD'}
                                </p>
                              </div>
                            </div>

                            <div className="flex items-center justify-between gap-2 mt-3 flex-wrap">
                              <div className="flex items-center gap-2">
                                <button
                                  onClick={() => openEditLeagueForm(league)}
                                  className="px-3 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#1B3753] text-[#86DAFF] text-xs font-semibold flex items-center gap-1.5"
                                >
                                  <Edit2 className="w-3.5 h-3.5" /> Edit League
                                </button>
                                {league.status === 'active' && (
                                  <button
                                    onClick={() => handleCloseLeague(league)}
                                    className="px-3 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#1B3753] text-[#BDD0E2] text-xs font-semibold"
                                  >
                                    Complete Season
                                  </button>
                                )}
                              </div>
                              <button
                                onClick={() => exportLeagueStandingsCsv(league, leagueStandings)}
                                className="px-3 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#1B3753] text-[#86DAFF] text-xs font-semibold flex items-center gap-1.5"
                              >
                                <Download className="w-3.5 h-3.5" /> Export CSV
                              </button>
                            </div>

                            {standingsLoadingId === league.id ? (
                              <div className="mt-3 p-6 flex items-center justify-center bg-[#0D192E] rounded-lg">
                                <Loader2 className="w-5 h-5 animate-spin text-[#86DAFF]" />
                              </div>
                            ) : leagueStandings.length > 0 ? (
                              <div className="mt-3">
                                <p className="text-xs text-[#9FB3C8] font-semibold uppercase tracking-wider mb-2">Standings</p>
                                <div className="space-y-1">
                                  {leagueStandings.slice(0, 25).map((s, i) => (
                                    <div key={s.player_key || s.player_id || i} className={`flex items-center gap-3 px-3 py-2 rounded-lg text-sm ${i < 3 ? 'bg-[#0C55C0]/10 border border-[#1981EC]/25' : 'bg-[#0D192E]'}`}>
                                      <span className={`font-bold text-base min-w-[24px] ${i === 0 ? 'text-[#22D3EE]' : i === 1 ? 'text-[#86DAFF]' : i === 2 ? 'text-[#38BDF8]' : 'text-[#9FB3C8]'}`}>
                                        {s.rank ?? i + 1}
                                      </span>
                                      <span className="flex-1 font-medium text-white">{s.player_name || s.display_name || 'Player'}</span>
                                      <span className="text-xs text-[#9FB3C8]">{Number(s.events_played || 0)} Event{Number(s.events_played || 0) === 1 ? '' : 's'}</span>
                                      <span className="font-bold text-[#86DAFF]">{s.points || s.total_points || 0} Pts</span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            ) : (
                              <div className="mt-3 p-4 text-center text-[#9FB3C8] text-sm bg-[#0D192E] rounded-lg">
                                No Standings Yet. Every Finished Event In This Season Adds Points Here.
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

          {/* FREE ROLLS TAB */}
          {activeTab === 'freerolls' && (
            <>
              {freerollsDisabled && (
                <div className="p-4 rounded-xl bg-[#22D3EE]/10 border border-[#22D3EE]/30 text-sm text-[#86DAFF]">
                  Freeroll Tracking Is Not Provisioned For This Venue Yet. Contact Support To Enable Freeroll Qualification Tables.
                </div>
              )}

              <div className="grid grid-cols-3 gap-3" data-tour="lg-stats">
                <button
                  onClick={() => setFreerollFilter(freerollFilter === 'active' ? null : 'active')}
                  className={`cmd-panel p-3 text-center transition-all cursor-pointer hover:bg-[#132240] ${freerollFilter === 'active' ? 'ring-2 ring-[#1981EC] bg-[#0C55C0]/10' : ''}`}
                >
                  <Gift className="w-5 h-5 text-[#86DAFF] mx-auto mb-1" />
                  <p className="text-2xl font-bold text-white">{freerolls.filter(f => ['qualifying', 'running'].includes(f.status)).length}</p>
                  <p className="text-xs text-[#9FB3C8] font-semibold uppercase">Active</p>
                </button>
                <button
                  onClick={() => setFreerollFilter(freerollFilter === 'qualified' ? null : 'qualified')}
                  className={`cmd-panel p-3 text-center transition-all cursor-pointer hover:bg-[#132240] ${freerollFilter === 'qualified' ? 'ring-2 ring-[#31A24C] bg-[#31A24C]/10' : ''}`}
                >
                  <Users className="w-5 h-5 text-[#31A24C] mx-auto mb-1" />
                  <p className="text-2xl font-bold text-white">{freerolls.reduce((s, f) => s + (f.qualified_count || 0), 0)}</p>
                  <p className="text-xs text-[#9FB3C8] font-semibold uppercase">Qualified</p>
                </button>
                <button
                  onClick={() => setFreerollFilter(freerollFilter === 'upcoming' ? null : 'upcoming')}
                  className={`cmd-panel p-3 text-center transition-all cursor-pointer hover:bg-[#132240] ${freerollFilter === 'upcoming' ? 'ring-2 ring-[#1981EC] bg-[#0C55C0]/10' : ''}`}
                >
                  <Calendar className="w-5 h-5 text-[#86DAFF] mx-auto mb-1" />
                  <p className="text-2xl font-bold text-white">{freerolls.filter(f => f.status === 'upcoming').length}</p>
                  <p className="text-xs text-[#9FB3C8] font-semibold uppercase">Upcoming</p>
                </button>
              </div>

              {freerollFilter && (
                <div className="flex items-center justify-between px-3 py-2 bg-[#0D192E] rounded-lg border border-[#1E3A5F]">
                  <span className="text-xs text-[#A9BDD1]">Showing: <strong className="text-white capitalize">{freerollFilter}</strong> Freerolls</span>
                  <button onClick={() => setFreerollFilter(null)} className="text-xs text-[#9FB3C8] hover:text-white">Clear</button>
                </div>
              )}

              <div className="flex justify-end">
                <button
                  onClick={() => setShowCreateFreeroll(!showCreateFreeroll)}
                  disabled={freerollsDisabled}
                  data-tour="lg-create"
                  className="flex items-center gap-2 px-4 py-2 bg-[#0C55C0] text-white font-semibold rounded-lg hover:bg-[#1565D0] transition-colors disabled:opacity-40"
                >
                  <Plus className="w-4 h-4" /> New Free Roll
                </button>
              </div>

              {showCreateFreeroll && !freerollsDisabled && (
                <div className="cmd-panel p-4 border-[#1981EC]/30 space-y-3">
                  <h2 className="font-semibold text-white">Create New Free Roll</h2>
                  <input
                    value={freerollForm.name}
                    onChange={e => setFreerollForm({ ...freerollForm, name: e.target.value })}
                    placeholder="Free Roll Name *"
                    className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1981EC] focus:outline-none"
                  />
                  <textarea
                    value={freerollForm.description}
                    onChange={e => setFreerollForm({ ...freerollForm, description: e.target.value })}
                    placeholder="Description (Optional)"
                    rows={2}
                    className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1981EC] focus:outline-none resize-vertical font-[inherit]"
                  />

                  <div className="p-3 bg-[#0D192E] rounded-lg border border-[#1E3A5F] space-y-3">
                    <p className="text-xs text-[#86DAFF] font-semibold uppercase tracking-wider">Qualification Rules</p>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-xs text-[#9FB3C8] font-semibold block mb-1">Qualification Type</label>
                        <select
                          value={freerollForm.qualification_type}
                          onChange={e => setFreerollForm({ ...freerollForm, qualification_type: e.target.value })}
                          className="w-full px-3 py-2.5 bg-[#0A1628] border border-[#1E3A5F] rounded-lg text-white focus:border-[#1981EC] focus:outline-none"
                        >
                          {QUAL_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="text-xs text-[#9FB3C8] font-semibold block mb-1">Period</label>
                        <select
                          value={freerollForm.qualification_period}
                          onChange={e => setFreerollForm({ ...freerollForm, qualification_period: e.target.value })}
                          className="w-full px-3 py-2.5 bg-[#0A1628] border border-[#1E3A5F] rounded-lg text-white focus:border-[#1981EC] focus:outline-none"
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
                            className="w-full px-3 py-2.5 bg-[#0A1628] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1981EC] focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="text-xs text-[#9FB3C8] font-semibold block mb-1">Min Stakes</label>
                          <input
                            value={freerollForm.qualification_min_stakes}
                            onChange={e => setFreerollForm({ ...freerollForm, qualification_min_stakes: e.target.value })}
                            placeholder="1/3"
                            className="w-full px-3 py-2.5 bg-[#0A1628] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1981EC] focus:outline-none"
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
                        className="w-full px-3 py-2.5 bg-[#0A1628] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1981EC] focus:outline-none resize-vertical font-[inherit]"
                      />
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs text-[#9FB3C8] font-semibold block mb-1">Event Date</label>
                      <input
                        type="datetime-local"
                        value={freerollForm.scheduled_date}
                        onChange={e => setFreerollForm({ ...freerollForm, scheduled_date: e.target.value })}
                        className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white focus:border-[#1981EC] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="text-xs text-[#9FB3C8] font-semibold block mb-1">Prize Pool $</label>
                      <input
                        type="number"
                        value={freerollForm.prize_pool}
                        onChange={e => setFreerollForm({ ...freerollForm, prize_pool: e.target.value })}
                        placeholder="500"
                        className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1981EC] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <input
                      value={freerollForm.prize_description}
                      onChange={e => setFreerollForm({ ...freerollForm, prize_description: e.target.value })}
                      placeholder="Prize Description (Optional)"
                      className="px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1981EC] focus:outline-none"
                    />
                    <input
                      type="number"
                      value={freerollForm.max_qualifiers}
                      onChange={e => setFreerollForm({ ...freerollForm, max_qualifiers: e.target.value })}
                      placeholder="Max Qualifiers"
                      className="px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1981EC] focus:outline-none"
                    />
                  </div>

                  <div className="flex gap-3 pt-1">
                    <button
                      onClick={() => setShowCreateFreeroll(false)}
                      className="flex-1 py-2.5 border border-[#445E77] rounded-lg text-[#A9BDD1] font-medium hover:bg-[#132240] transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={handleCreateFreeroll}
                      disabled={freerollSubmitting}
                      className="flex-[2] py-2.5 bg-[#0C55C0] text-white rounded-lg font-semibold flex items-center justify-center gap-2 disabled:opacity-50 hover:bg-[#1565D0] transition-colors"
                    >
                      {freerollSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Create Free Roll
                    </button>
                  </div>
                </div>
              )}

              {freerollsError && <LoadError message={freerollsError} onRetry={() => fetchFreerolls()} />}

              {freerollsLoading ? (
                <div className="flex items-center justify-center py-12">
                  <Loader2 className="w-6 h-6 animate-spin text-[#86DAFF]" />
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
                    <button onClick={() => setFreerollFilter(null)} className="text-xs text-[#86DAFF] hover:underline">Show All</button>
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
                        <div key={fr.id} className="overflow-hidden rounded-xl border border-[#37536C] bg-gradient-to-br from-[#162D43] to-[#081522]">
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
                                  <p className="text-xs font-bold text-[#86DAFF]">{qualLabel}</p>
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
                                      <button
                                        onClick={() => handleSyncQualifications(fr.id)}
                                        disabled={syncingFreeroll === fr.id}
                                        className="flex items-center gap-1 px-3 py-1.5 bg-[#0C55C0]/10 text-[#86DAFF] text-xs font-semibold rounded-lg hover:bg-[#0C55C0]/20 transition-colors disabled:opacity-50"
                                      >
                                        <RefreshCw className={`w-3.5 h-3.5 ${syncingFreeroll === fr.id ? 'animate-spin' : ''}`} />
                                        {syncingFreeroll === fr.id ? 'Syncing...' : 'Sync Qualifications'}
                                      </button>
                                    )}
                                    <button
                                      onClick={() => exportFreerollQualifiersCsv(fr, frQuals)}
                                      className="flex items-center gap-1 px-3 py-1.5 bg-[#132A42] text-[#BDD0E2] text-xs font-semibold rounded-lg hover:bg-[#1B3753]"
                                    >
                                      <Download className="w-3.5 h-3.5" /> CSV
                                    </button>
                                    <button
                                      disabled={qualificationRetired}
                                      onClick={() => {
                                        setShowAddPlayer(showAddPlayer === fr.id ? null : fr.id);
                                        setAddPlayerForm({ player_id: null, player_name: '', hours_logged: '', custom_value: '', manually_added: true });
                                        setMemberResults([]);
                                      }}
                                      className="flex items-center gap-1 px-3 py-1.5 bg-[#0C55C0]/10 text-[#86DAFF] text-xs font-semibold rounded-lg hover:bg-[#0C55C0]/20 transition-colors disabled:opacity-40"
                                    >
                                      <UserPlus className="w-3.5 h-3.5" /> Add Player
                                    </button>
                                  </div>
                                </div>

                                {/* Add Player Form with Member Autocomplete (P1-08) */}
                                {showAddPlayer === fr.id && (
                                  <div className="mb-3 p-3 bg-[#0A1628] rounded-lg border border-[#1981EC]/25 space-y-2">
                                    <div className="relative">
                                      <Search className="w-4 h-4 text-[#8FA6BE] absolute left-3 top-2.5" />
                                      <input
                                        value={addPlayerForm.player_name}
                                        onChange={e => setAddPlayerForm({ ...addPlayerForm, player_name: e.target.value, player_id: null })}
                                        placeholder="Search Club Member Or Enter Walk-In Name *"
                                        className="w-full pl-9 pr-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE] focus:border-[#1981EC] focus:outline-none"
                                      />
                                      {addPlayerForm.player_id && (
                                        <span className="absolute right-2 top-2 px-2 py-0.5 rounded bg-[#31A24C]/20 text-[#31A24C] text-xs font-semibold">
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
                                              <span className="text-[#86DAFF]">{m.member_number ? `#${m.member_number}` : 'Select'}</span>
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
                                          className="px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE] focus:border-[#1981EC] focus:outline-none"
                                        />
                                      )}
                                    </div>
                                    {fr.qualification_type === 'custom' && (
                                      <input
                                        value={addPlayerForm.custom_value}
                                        onChange={e => setAddPlayerForm({ ...addPlayerForm, custom_value: e.target.value })}
                                        placeholder="Custom Qualification Value"
                                        className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE] focus:border-[#1981EC] focus:outline-none"
                                      />
                                    )}
                                    <div className="flex items-center gap-2">
                                      <label className="flex items-center gap-2 text-xs text-[#A9BDD1] cursor-pointer">
                                        <input
                                          type="checkbox"
                                          checked={addPlayerForm.manually_added}
                                          onChange={e => setAddPlayerForm({ ...addPlayerForm, manually_added: e.target.checked })}
                                          className="w-4 h-4 rounded border-[#1E3A5F] bg-[#0D192E] text-[#86DAFF] focus:ring-[#1981EC]"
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
                                      <button
                                        onClick={() => handleAddPlayer(fr.id)}
                                        className="px-4 py-1.5 text-xs bg-[#0C55C0] text-white font-semibold rounded-lg hover:bg-[#1565D0]"
                                      >
                                        Add
                                      </button>
                                    </div>
                                  </div>
                                )}

                                {qualsLoadingId === fr.id ? (
                                  <div className="p-6 flex items-center justify-center bg-[#0D192E] rounded-lg">
                                    <Loader2 className="w-5 h-5 animate-spin text-[#86DAFF]" />
                                  </div>
                                ) : frQuals.length > 0 ? (
                                  <div className="space-y-1">
                                    {frQuals.map((q, i) => {
                                      const progressValue = q.hours_logged || 0;
                                      const progress = fr.qualification_threshold > 0
                                        ? Math.min(100, (progressValue / fr.qualification_threshold) * 100)
                                        : (q.is_qualified ? 100 : 0);

                                      return (
                                        <div key={q.id || i} className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm ${q.is_qualified ? 'bg-[#31A24C]/5 border border-[#31A24C]/20' : 'bg-[#0D192E]'}`}>
                                          <span className={`w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0 ${q.is_qualified ? 'bg-[#31A24C]/20' : 'bg-[#1E3A5F]'}`}>
                                            {q.is_qualified
                                              ? <Check className="w-3.5 h-3.5 text-[#31A24C]" />
                                              : <span className="text-xs font-bold text-[#9FB3C8]">{i + 1}</span>
                                            }
                                          </span>

                                          <div className="flex-1 min-w-0">
                                            <p className="font-medium text-white text-sm truncate">
                                              {q.player_name || 'Unknown Player'}
                                              {q.manually_added && <span className="ml-1 text-xs text-[#86DAFF]">(Manual)</span>}
                                            </p>
                                            {!qualificationRetired && fr.qualification_threshold > 0 && (
                                              <div className="mt-1 flex items-center gap-2">
                                                <div className="flex-1 h-1.5 bg-[#1E3A5F] rounded-full overflow-hidden">
                                                  <div
                                                    className="h-full rounded-full transition-all duration-500"
                                                    style={{
                                                      width: `${progress}%`,
                                                      background: progress >= 100 ? '#31A24C' : '#1981EC'
                                                    }}
                                                  />
                                                </div>
                                                <span className="text-xs text-[#9FB3C8] font-mono whitespace-nowrap">
                                                  {fr.qualification_type === 'cash_hours'
                                                    ? `${q.hours_logged || 0}/${fr.qualification_threshold}h`
                                                    : fr.qualification_type === 'custom'
                                                      ? (q.custom_value || `${q.hours_logged || 0}/${fr.qualification_threshold}`)
                                                      : `${q.hours_logged || 0}/${fr.qualification_threshold}`
                                                  }
                                                </span>
                                              </div>
                                            )}
                                          </div>

                                          <span className={`px-2 py-0.5 rounded text-xs font-semibold uppercase ${q.is_qualified
                                            ? 'bg-[#31A24C]/10 text-[#31A24C]'
                                            : 'bg-[#0C55C0]/10 text-[#86DAFF]'
                                            }`}>
                                            {q.is_qualified ? 'Qualified' : 'In Progress'}
                                          </span>

                                          {(q.player_id || q.id) && (
                                            <button
                                              onClick={() => handleRemovePlayer(fr.id, q)}
                                              className="p-1.5 rounded hover:bg-[#EF4444]/10 text-[#9FB3C8] hover:text-[#EF4444] transition-colors ml-1"
                                              title="Remove Player"
                                              aria-label="Remove Player"
                                            >
                                              <Trash2 className="w-3.5 h-3.5" />
                                            </button>
                                          )}
                                        </div>
                                      );
                                    })}
                                  </div>
                                ) : (
                                  <div className="p-4 text-center text-[#9FB3C8] text-sm bg-[#0D192E] rounded-lg">
                                    {fr.qualification_type === 'cash_hours'
                                      ? 'No Players Tracked Yet, Tap "Sync Qualifications" To Auto-Pull From Player Sessions'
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
