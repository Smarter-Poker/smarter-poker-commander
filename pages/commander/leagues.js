/**
 * Leagues Management
 * /commander/leagues
 * Staff page for managing inter-club leagues, seasons, standings,
 * edit/close controls, and CSV export.
 *
 * Free Rolls now live on their own dedicated page (/commander/freerolls);
 * legacy /commander/leagues?tab=freerolls links redirect transparently.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Trophy, Plus, Users, DollarSign, Loader2, ChevronDown, ChevronUp,
  Check, Edit2, Download, X,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import PageBar from '../../src/components/commander/shared/PageBar';
import { formatDateKey } from '../../src/lib/commander/businessDate';
import { apiData, asArray, apiFailed, readJson } from '../../src/lib/commander/apiShape';
import { SatinButton } from '../../src/components/commander/shared/Satin';

const STATUS_COLORS = {
  active: { bg: 'bg-[#1054AE]/10', text: 'text-[#F2F7FF]' },
  completed: { bg: 'bg-[#9FB3C8]/10', text: 'text-[#9FB3C8]' },
  upcoming: { bg: 'bg-[#0C55C0]/10', text: 'text-[#F2F7FF]' },
  closed: { bg: 'bg-[#EF4444]/10', text: 'text-[#EF4444]' },
  running: { bg: 'bg-[#1054AE]/10', text: 'text-[#F2F7FF]' },
  cancelled: { bg: 'bg-[#9FB3C8]/10', text: 'text-[#9FB3C8]' },
};

const LEAGUE_STEPS = [
  {
    title: 'Create A League',
    body: 'Start A New Season League With Scoring System, Season Dates, And Prize Pool.',
    target: '[data-tour="lg-create"]',
  },
  {
    title: 'Standings & Controls',
    body: 'Tap Any League To Expand Standings, Edit Details, Complete The Season, Or Export CSV.',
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

export default function LeaguesManagement() {
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => { busEmit.sessionStart('commander-leagues'); }, []);
  const router = useRouter();
  const [staff, setStaff] = useState(null);
  const [toast, setToast] = useState(null);

  // Redirect legacy /commander/leagues?tab=freerolls directly to the dedicated Free Rolls page
  useEffect(() => {
    if (router.isReady && router.query.tab === 'freerolls') {
      router.replace('/commander/freerolls').catch(() => {});
    }
  }, [router]);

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
  const [standingsError, setStandingsError] = useState(null);
  const standingsRequest = useRef(null);
  const [leagueSubmitting, setLeagueSubmitting] = useState(false);
  const leagueSubmitRef = useRef(false);
  const closeLeagueRef = useRef(false);
  const [leagueForm, setLeagueForm] = useState({
    name: '', description: '', scoring_system: 'points',
    season_start: '', season_end: '', prize_pool: '', status: 'active',
  });

  /* ── Auth ── */
  useEffect(() => {
    const stored = getStaffSession();
    if (!stored) { router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e)); return; }
    try {
      const s = JSON.parse(stored);
      if (!s.venue_id) { router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e)); return; }
      setStaff(s);
    } catch {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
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

  useEffect(() => {
    if (!staff) return;
    const c = new AbortController();
    fetchLeagues(c.signal);
    return () => c.abort();
  }, [staff, fetchLeagues]);

  /* ── League standings ── */
  const fetchStandings = useCallback(async (leagueId) => {
    standingsRequest.current?.abort();
    const controller = new AbortController();
    standingsRequest.current = controller;
    const isCurrent = () => standingsRequest.current === controller && !controller.signal.aborted;
    setStandingsLoadingId(leagueId);
    setStandingsError(null);
    try {
      const res = await commanderFetch(`/api/commander/leagues/${leagueId}/standings`, { signal: controller.signal });
      const json = await readJson(res);
      if (!isCurrent()) return;
      if (apiFailed(res, json)) {
        setStandingsError({ leagueId, message: extractError(json, 'Could Not Load Standings') });
      } else {
        setStandings((prev) => ({ ...prev, [leagueId]: asArray(apiData(json).standings) }));
      }
    } catch (err) {
      if (!isCurrent() || err?.name === 'AbortError') return;
      console.warn(err);
      setStandingsError({ leagueId, message: 'Could Not Load Standings' });
    } finally {
      if (isCurrent()) setStandingsLoadingId(null);
    }
  }, []);

  useEffect(() => {
    if (!leagueExpandedId) return;
    fetchStandings(leagueExpandedId);
    return () => standingsRequest.current?.abort();
  }, [leagueExpandedId, fetchStandings]);

  useCommanderSync(staff?.venue_id || '', () => {
    fetchLeagues();
    if (leagueExpandedId) fetchStandings(leagueExpandedId);
  }, { entities: ['tournaments', 'settings'] });

  const handleLeagueExpand = (id) => {
    setLeagueExpandedId((current) => (current === id ? null : id));
  };

  /* ── Create or Update league ── */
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
        body: JSON.stringify(body),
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

  const exportLeagueStandingsCsv = async (league, rows) => {
    if (!rows || rows.length === 0) {
      showToast('info', 'No Standings To Export Yet.');
      return;
    }
    await triggerCsvDownload(
      `${String(league.name || 'league').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-standings.csv`,
      ['Rank', 'Player Name', 'Points', 'Events Played', 'Cashes', 'Wins', 'Earnings'],
      rows.map((s, idx) => [
        s.rank ?? idx + 1,
        s.player_name || s.display_name || 'Player',
        s.points ?? s.total_points ?? 0,
        s.events_played ?? 0,
        s.cashes ?? 0,
        s.wins ?? 0,
        s.earnings ?? 0,
      ])
    );
    showToast('success', 'League Standings CSV Exported');
  };

  if (!staff || router.query.tab === 'freerolls') {
    return (
      <CommanderLayout title="Leagues | Commander" backHref="/commander/dashboard?card=tournaments">
        <SEOHead title="Commander - Leagues" description="Club Commander Poker Room League Management." noindex={true} />
        <div className="cmd-page flex items-center justify-center">
          <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
        </div>
      </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title="Leagues | Commander" backHref="/commander/dashboard?card=tournaments">
      <SEOHead title="Commander - Leagues" description="Club Commander Poker Room League Management." noindex={true} />
      <div className="cmd-page">
        <div className="max-w-3xl mx-auto px-4 py-6 space-y-4">
          <PageBar
            title="Leagues"
            summary="Manage Inter-Club Seasons, Scoring Systems, And Standings."
            steps={LEAGUE_STEPS}
          />

          {toast && (
            <div className={`p-3 rounded-lg text-sm font-medium flex items-center justify-between gap-2 ${
              toast.type === 'success'
                ? 'bg-[#1054AE]/10 border border-[#1054AE]/30 text-[#F2F7FF]'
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
            <div className="cmd-panel p-4 border-[#1054AE]/30 space-y-3">
              <h2 className="font-semibold text-white">{editingLeagueId ? 'Edit League' : 'Create New League'}</h2>
              <input
                value={leagueForm.name}
                onChange={(e) => setLeagueForm({ ...leagueForm, name: e.target.value })}
                placeholder="League Name *"
                className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1054AE] focus:outline-none"
              />
              <textarea
                value={leagueForm.description}
                onChange={(e) => setLeagueForm({ ...leagueForm, description: e.target.value })}
                placeholder="Description (Optional)"
                rows={2}
                className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1054AE] focus:outline-none resize-vertical font-[inherit]"
              />
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <select
                  value={leagueForm.scoring_system}
                  onChange={(e) => setLeagueForm({ ...leagueForm, scoring_system: e.target.value })}
                  className="px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white focus:border-[#1054AE] focus:outline-none"
                >
                  <option value="points">Points System</option>
                  <option value="bounty">Bounty System</option>
                  <option value="chips">Chip Count</option>
                  <option value="custom">Custom</option>
                </select>
                <input
                  value={leagueForm.prize_pool}
                  onChange={(e) => setLeagueForm({ ...leagueForm, prize_pool: e.target.value })}
                  placeholder="Prize Pool $"
                  type="number"
                  min="0"
                  className="px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white placeholder-[#8FA6BE] focus:border-[#1054AE] focus:outline-none"
                />
                {editingLeagueId && (
                  <select
                    value={leagueForm.status}
                    onChange={(e) => setLeagueForm({ ...leagueForm, status: e.target.value })}
                    className="px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white focus:border-[#1054AE] focus:outline-none"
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
                    onChange={(e) => setLeagueForm({ ...leagueForm, season_start: e.target.value })}
                    className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white focus:border-[#1054AE] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="text-xs text-[#9FB3C8] font-semibold block mb-1">Season End</label>
                  <input
                    type="date"
                    value={leagueForm.season_end}
                    onChange={(e) => setLeagueForm({ ...leagueForm, season_end: e.target.value })}
                    className="w-full px-3 py-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white focus:border-[#1054AE] focus:outline-none"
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
              <Loader2 className="w-6 h-6 animate-spin text-[#F2F7FF]" />
            </div>
          ) : !leaguesError && leagues.length === 0 ? (
            <div className="cmd-panel p-8 text-center">
              <Trophy className="w-12 h-12 text-[#8FA6BE] mx-auto mb-3" />
              <p className="text-[#9FB3C8] mb-4">No Leagues Created Yet. Tap &ldquo;New League&rdquo; To Get Started.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {leagues.map((league) => {
                const isExpanded = leagueExpandedId === league.id;
                const sc = STATUS_COLORS[league.status] || STATUS_COLORS.upcoming;
                const leagueStandings = standings[league.id] || [];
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
                            <SatinButton variant="secondary"
                              onClick={() => openEditLeagueForm(league)}
                              className="px-3 py-1.5 rounded-lg hover:bg-[#1B3753] text-[#F2F7FF] text-xs font-semibold flex items-center gap-1.5"
                            >
                              <Edit2 className="w-3.5 h-3.5" /> Edit League
                            </SatinButton>
                            {league.status === 'active' && (
                              <SatinButton variant="secondary"
                                onClick={() => handleCloseLeague(league)}
                                className="px-3 py-1.5 rounded-lg hover:bg-[#1B3753] text-[#BDD0E2] text-xs font-semibold"
                              >
                                Complete Season
                              </SatinButton>
                            )}
                          </div>
                          <SatinButton variant="secondary"
                            onClick={() => exportLeagueStandingsCsv(league, leagueStandings)}
                            disabled={standingsLoadingId === league.id || standingsError?.leagueId === league.id}
                            className="px-3 py-1.5 rounded-lg hover:bg-[#1B3753] text-[#F2F7FF] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                          >
                            <Download className="w-3.5 h-3.5" /> Export CSV
                          </SatinButton>
                        </div>

                        {standingsLoadingId === league.id ? (
                          <div className="mt-3 p-6 flex items-center justify-center bg-[#0D192E] rounded-lg">
                            <Loader2 className="w-5 h-5 animate-spin text-[#F2F7FF]" />
                          </div>
                        ) : standingsError?.leagueId === league.id ? (
                          <LoadError message={standingsError.message} onRetry={() => fetchStandings(league.id)} />
                        ) : leagueStandings.length > 0 ? (
                          <div className="mt-3">
                            <p className="text-xs text-[#9FB3C8] font-semibold uppercase tracking-wider mb-2">Standings</p>
                            <div className="space-y-1">
                              {leagueStandings.slice(0, 25).map((s, i) => (
                                <div key={s.player_key || s.player_id || i} className={`flex items-center gap-3 px-3 py-2 rounded-lg text-sm ${i < 3 ? 'bg-[#0C55C0]/10 border border-[#1054AE]/25' : 'bg-[#0D192E]'}`}>
                                  <span className={`font-bold text-base min-w-[24px] ${i < 3 ? 'text-[#F2F7FF]' : 'text-[#9FB3C8]'}`}>
                                    {s.rank ?? i + 1}
                                  </span>
                                  <span className="flex-1 font-medium text-white">{s.player_name || s.display_name || 'Player'}</span>
                                  <span className="text-xs text-[#9FB3C8]">{Number(s.events_played || 0)} Event{Number(s.events_played || 0) === 1 ? '' : 's'}</span>
                                  <span className="font-bold text-[#F2F7FF]">{s.points || s.total_points || 0} Pts</span>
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
        </div>
      </div>

      <ConfirmDialog />
    </CommanderLayout>
  );
}
