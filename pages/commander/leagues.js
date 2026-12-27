/**
 * Poker Leagues Management
 * /commander/leagues
 * Dedicated staff page for managing poker leagues, 3 one-click editable
 * league templates, point formulas, drop-week season rules, championship
 * finals, standings recalculation, and CSV export.
 *
 * Free Rolls live on their own dedicated page (/commander/freerolls);
 * legacy /commander/leagues?tab=freerolls links redirect transparently.
 */
import { Fragment, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Trophy, Plus, Users, Calendar, DollarSign, Loader2, ChevronDown, ChevronUp,
  RefreshCw, Edit2, Download, X, Copy, Award, Shield, Layers, Settings2, ArrowUp, ArrowDown, Globe,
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
import { SatinButton, SatinChip } from '../../src/components/commander/shared/Satin';
import LeagueTemplatesSection from '../../src/components/commander/leagues/LeagueTemplatesSection';
const LeagueBuilderForm = dynamic(
  () => import('../../src/components/commander/leagues/LeagueBuilderForm'),
  { ssr: false }
);
const LeagueSeasonConsole = dynamic(
  () => import('../../src/components/commander/leagues/LeagueSeasonConsole'),
  { ssr: false }
);
const CrossRoomRegionalRankingsPanel = dynamic(
  () => import('../../src/components/commander/leagues/CrossRoomRegionalRankingsPanel'),
  { ssr: false }
);
import useVenueTimeZone from '../../src/hooks/useVenueTimeZone';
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
import { payoutLadderError, rulesEditPayload, noLeaguesFoundText } from '../../src/lib/commander/seasonUi';
import { HARDWARE_SCAN_EVENT, isMemberCardScan } from '../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../src/lib/commander/scanFeedback';

const STATUS_COLORS = {
  active: { bg: 'bg-[#1054AE]/15', text: 'text-[#F2F7FF]' },
  completed: { bg: 'bg-[#9FB3C8]/10', text: 'text-[#9FB3C8]' },
  upcoming: { bg: 'bg-[#0C55C0]/15', text: 'text-[#F2F7FF]' },
  closed: { bg: 'bg-[#EF4444]/10', text: 'text-[#EF4444]' },
  running: { bg: 'bg-[#1054AE]/15', text: 'text-[#F2F7FF]' },
  cancelled: { bg: 'bg-[#9FB3C8]/10', text: 'text-[#9FB3C8]' },
};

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
  const [consoleLeagueId, setConsoleLeagueId] = useState(null);
  const timeZone = useVenueTimeZone();
  const leagueSubmitRef = useRef(false);
  const templateLaunchRef = useRef(false);
  const closeLeagueRef = useRef(false);
  const [leagueForm, setLeagueForm] = useState(() => createBlankLeagueForm());
  const [activeLeagueViewTab, setActiveLeagueViewTab] = useState('room');

  // Direct Member QR Scan on Leagues -> Instant Season Standings Spotlight
  useEffect(() => {
    if (!staff?.venue_id) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isMemberCardScan(parsed)) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;
      event.preventDefault();
      try {
        const res = await commanderFetch('/api/commander/members/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ qr_code: code, venue_id: staff.venue_id, record_visit: false }),
        });
        const json = await readJson(res);
        const member = apiData(json).member;
        if (!res.ok || !json?.success || !member?.id) {
          playScanTone('error');
          showToast('error', extractError(json, 'Member Card Not Recognized'));
          return;
        }
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Player';
        const normName = fullName.toLowerCase();
        const targetIds = new Set([member.id, member.user_id].filter(Boolean).map(String));
        const activeLeague = leagues.find((l) => String(l.status || '').toLowerCase() === 'active') || leagues[0];
        if (!activeLeague?.id) {
          playScanTone('alert');
          showToast('error', 'No Active Poker League Found');
          return;
        }
        let rows = asArray(standings[activeLeague.id]);
        if (rows.length === 0) {
          try {
            const sRes = await commanderFetch(`/api/commander/leagues/${encodeURIComponent(activeLeague.id)}/standings`);
            const sJson = await readJson(sRes);
            if (!apiFailed(sRes, sJson)) {
              rows = asArray(apiData(sJson).standings);
              setStandings((prev) => ({ ...prev, [activeLeague.id]: rows }));
            }
          } catch { /* fallback */ }
        }
        const matched = rows.find((r) => (
          (r.player_id && targetIds.has(String(r.player_id))) ||
          (r.member_id && targetIds.has(String(r.member_id))) ||
          (normName && String(r.player_name || '').trim().toLowerCase() === normName)
        ));
        playScanTone('success');
        recordScanTelemetry({
          venueId: staff.venue_id,
          eventType: 'league_qr_scan',
          message: `League QR Lookup: ${fullName} (${activeLeague.name})`,
          memberId: member.id,
        });
        if (matched) {
          showToast(
            'success',
            `${fullName}: Rank #${matched.rank || '-'} · ${Number(matched.total_points || matched.points || 0).toLocaleString()} Pts In ${activeLeague.name}`
          );
        } else {
          showToast('success', `${fullName} Verified - Not Yet Ranked In ${activeLeague.name}`);
        }
      } catch {
        playScanTone('error');
        showToast('error', 'Could Not Look Up League Standings');
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [staff?.venue_id, leagues, standings, showToast]);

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

  useEffect(() => {
    if (!staff) return;
    const c = new AbortController();
    fetchLeagues(c.signal);
    return () => c.abort();
  }, [staff, fetchLeagues]);

  /* ── This room's saved league templates (Season Console "Save As Template") ── */
  const [savedTemplates, setSavedTemplates] = useState([]);
  const [savedTemplatesError, setSavedTemplatesError] = useState(null);
  const fetchSavedTemplates = useCallback(async () => {
    try {
      const res = await commanderFetch('/api/commander/leagues/templates');
      const json = await readJson(res);
      if (apiFailed(res, json)) { setSavedTemplatesError(extractError(json, 'Could Not Load Saved Templates')); return; }
      setSavedTemplatesError(null);
      setSavedTemplates(asArray(apiData(json).templates));
    } catch {
      setSavedTemplatesError('Could Not Load Saved Templates');
    }
  }, []);
  useEffect(() => { if (staff) fetchSavedTemplates(); }, [staff, fetchSavedTemplates]);

  const applySavedTemplate = (tpl) => {
    const today = new Date();
    setEditingLeagueId(null);
    setActiveTemplateBadge(tpl.name || 'Saved Template');
    setLeagueForm({
      name: tpl.name || '',
      season: '',
      description: tpl.description || '',
      season_start: formatIsoDate(today),
      season_end: addDaysIso(today, 90),
      prize_pool: tpl.prize_pool != null ? String(tpl.prize_pool) : '',
      status: 'active',
      config: parseLeagueConfig(tpl.scoring_system),
    });
    setShowCreateLeague(true);
  };

  const deleteSavedTemplate = (tpl) => {
    requestConfirm(
      `Delete The Saved Template "${tpl.name || 'Template'}"? Leagues Already Created From It Are Not Changed.`,
      async () => {
        try {
          const res = await commanderFetch(`/api/commander/leagues/templates?id=${encodeURIComponent(tpl.id)}`, { method: 'DELETE' });
          const json = await readJson(res);
          if (apiFailed(res, json)) { showToast('error', extractError(json, 'Could Not Delete The Template')); return; }
          showToast('success', 'Saved Template Deleted');
          fetchSavedTemplates();
        } catch {
          showToast('error', 'Network Error');
        }
      },
      { confirmLabel: 'Delete Template', variant: 'danger' }
    );
  };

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
    if (!leagueExpandedId) return;
    fetchStandings(leagueExpandedId);
    return () => standingsRequest.current?.abort();
  }, [leagueExpandedId, fetchStandings]);

  // A link that names a league (?league_id=<id>, e.g. the cashier's League
  // Escrow panel) opens that league: the status filter is cleared so the row
  // is listed, the row is expanded through the same state a click sets, and
  // it is scrolled into view. Applied once per linked id, after the list has
  // loaded, so later clicks are never overridden.
  const linkedLeagueId = router.isReady
    ? String((Array.isArray(router.query.league_id) ? router.query.league_id[0] : router.query.league_id) || '').trim()
    : '';
  const appliedLeagueLink = useRef(null);
  useEffect(() => {
    if (!linkedLeagueId || leaguesLoading || leaguesError) return;
    if (appliedLeagueLink.current === linkedLeagueId) return;
    appliedLeagueLink.current = linkedLeagueId;
    const linked = leagues.find((l) => String(l.id) === linkedLeagueId);
    if (!linked) {
      showToast('error', 'The Linked League Was Not Found In This Room');
      return;
    }
    setLeagueStatusFilter('all');
    setLeagueExpandedId(linked.id);
  }, [linkedLeagueId, leagues, leaguesLoading, leaguesError, showToast]);
  useEffect(() => {
    if (!linkedLeagueId || String(leagueExpandedId || '') !== linkedLeagueId) return;
    if (typeof document === 'undefined') return;
    document.getElementById(`league-row-${linkedLeagueId}`)?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }, [linkedLeagueId, leagueExpandedId]);

  useCommanderSync(staff?.venue_id || '', () => {
    fetchLeagues();
    if (leagueExpandedId) fetchStandings(leagueExpandedId);
  }, { entities: ['tournaments', 'settings'] });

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
    const ladderError = payoutLadderError(leagueForm.config?.payout_structure);
    if (ladderError) { showToast('error', ladderError); return; }
    leagueSubmitRef.current = true;
    setLeagueSubmitting(true);
    try {
      const isEdit = Boolean(editingLeagueId);
      const { is_legacy: _l, legacy_mode: _m, ...formConfig } = leagueForm.config || {};
      // Edit: season-owned keys come from the stored league and an unchanged
      // formula is not sent, using the server's own comparison (seasonUi.rulesEditPayload).
      const existingLeague = isEdit ? leagues.find(l => l.id === editingLeagueId) : null;
      const rulesEdit = existingLeague ? rulesEditPayload(existingLeague.scoring_system, formConfig) : { changed: true, scoring_system: formConfig };
      const cleanConfig = rulesEdit.scoring_system;
      const body = {
        name: leagueForm.name.trim(),
        season: leagueForm.season?.trim() || null,
        description: leagueForm.description.trim() || null,
        ...(rulesEdit.changed ? { scoring_system: cleanConfig } : {}),
        season_start: leagueForm.season_start || null,
        season_end: leagueForm.season_end || null,
        prize_pool: leagueForm.prize_pool !== '' ? parseFloat(leagueForm.prize_pool) : null,
        status: leagueForm.status || 'active',
        ...(isEdit ? {} : { venues: [staff.venue_id] }),
      };
      const url = isEdit ? `/api/commander/leagues/${editingLeagueId}` : '/api/commander/leagues';
      // Mid-season rule change: show what a recalculation would do before saving.
      if (existingLeague && rulesEdit.changed) {
        const pre = await commanderFetch(`/api/commander/leagues/${editingLeagueId}/season`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'preview_rules', scoring_system: cleanConfig }),
        });
        const preJson = await readJson(pre);
        if (!apiFailed(pre, preJson)) {
          const impact = apiData(preJson);
          if (impact.events_rescored > 0) {
            const leaderLine = impact.leader_before !== impact.leader_after ? ` The Leader Changes From ${impact.leader_before || 'Nobody'} To ${impact.leader_after || 'Nobody'}.` : '';
            const ok = await requestConfirm(`${impact.events_rescored} Scored Event${impact.events_rescored === 1 ? '' : 's'} Will Be Recalculated And ${impact.players_changed} Player${impact.players_changed === 1 ? '' : 's'} Change Points Or Rank.${leaderLine} Save These Rules?`);
            if (!ok) return;
          }
          if (impact.rules_locked) {
            const role = String(staff?.role || '').toLowerCase();
            if (!['owner', 'manager', 'admin'].includes(role)) {
              if (!leagueForm.manager_pin) {
                showToast('error', 'Scoring Rules Are Locked. Enter A Manager PIN Under Season Operations To Save');
                return;
              }
              body.manager_pin = leagueForm.manager_pin;
            }
          }
        }
      }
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

  /* ── CSV Export ── */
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
      <CommanderLayout title="Leagues | Commander" backHref="/commander/dashboard?card=tournaments">
        <SEOHead
          title="Commander - Poker Leagues"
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
    <CommanderLayout title="Leagues | Commander" backHref="/commander/dashboard?card=tournaments">
      <SEOHead
        title="Commander - Poker Leagues"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <div className="cmd-page">
        <div className="max-w-4xl mx-auto px-4 py-6 space-y-5">

          <PageBar
            title="Leagues"
            summary="Run Season-Long Poker Leagues, Point Formulas, Drop-Week Rules, And Championship Finals."
            steps={LEAGUE_TOUR_STEPS}
          />

          {/* Cross-Room Regional Rankings Tab & Leaderboard Panel */}
          <CrossRoomRegionalRankingsPanel
            route="/api/commander/public/league-rankings"
            activeTab={activeLeagueViewTab}
            onTabChange={setActiveLeagueViewTab}
          />

          {/* Toast: a fixed layer above the Satin dialog scrim (z-index 99999), so
              Season Console feedback is visible while the console is open. */}
          {toast && (
            <div role={toast.type === 'error' ? 'alert' : 'status'} className={`fixed top-[calc(var(--app-header-height,0px)+12px)] left-4 right-4 sm:left-auto sm:right-4 sm:w-[420px] z-[100000] shadow-lg p-3 rounded-lg text-sm font-medium flex items-center justify-between gap-2 ${toast.type === 'success'
              ? 'bg-[#0D192E] border border-[#1054AE] text-[#F2F7FF]'
              : toast.type === 'info'
                ? 'bg-[#0D192E] border border-[#1054AE]/60 text-[#F2F7FF]'
                : 'bg-[#0D192E] border border-[#EF4444]/60 text-[#EF4444]'
              }`}>
              <span>{toast.msg}</span>
              <button onClick={() => setToast(null)} aria-label="Dismiss Notification" className="opacity-70 hover:opacity-100">
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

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
                {showTemplates ? 'Hide Templates' : `Show Templates (${3 + savedTemplates.length})`}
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
              savedTemplates={savedTemplates}
              savedTemplatesError={savedTemplatesError}
              onUseSaved={applySavedTemplate}
              onDeleteSaved={deleteSavedTemplate}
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
                  : noLeaguesFoundText(leagueStatusFilter)}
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
                  <div key={league.id} id={`league-row-${league.id}`} className="cmd-panel overflow-hidden">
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
                              variant="primary"
                              onClick={() => setConsoleLeagueId(league.id)}
                              className="px-3 py-1.5 rounded-lg text-white text-xs font-semibold flex items-center gap-1.5"
                            >
                              <Settings2 className="w-3.5 h-3.5" /> Season Console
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
                                <Fragment key={s.player_key || s.player_id || i}>
                                <div
                                  className={`flex items-center gap-3 px-3 py-2 rounded-lg text-sm flex-wrap sm:flex-nowrap ${i < 3 ? 'bg-[#0C55C0]/15 border border-[#1054AE]/30' : 'bg-[#0D192E]'}`}
                                >
                                  <span className={`font-bold text-base min-w-[24px] ${i < 3 ? 'text-[#F2F7FF]' : 'text-[#9FB3C8]'}`}>
                                    {s.rank ?? i + 1}
                                  </span>
                                  <div className="flex-1 min-w-[140px]">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <span className="font-medium text-white">{s.player_name || s.display_name || 'Player'}</span>
                                      {cfg.championship_enabled && s.clinched && (
                                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase bg-[#285681]/40 border border-[#1054AE]/50 text-[#F2F7FF]">
                                          Clinched
                                        </span>
                                      )}
                                      {cfg.championship_enabled && s.qualified && !s.clinched && (
                                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase bg-[#1054AE]/25 border border-[#1054AE]/50 text-[#F2F7FF]">
                                          Qualified
                                        </span>
                                      )}
                                      {Number(s.rank_delta) > 0 && (
                                        <span className="text-[11px] font-bold text-[#F2F7FF] inline-flex items-center"><ArrowUp className="w-3 h-3" aria-hidden="true" />{s.rank_delta}</span>
                                      )}
                                      {Number(s.rank_delta) < 0 && (
                                        <span className="text-[11px] font-bold text-[#F87171] inline-flex items-center"><ArrowDown className="w-3 h-3" aria-hidden="true" />{Math.abs(s.rank_delta)}</span>
                                      )}
                                    </div>
                                    <div className="flex items-center gap-2 text-[11px] text-[#9FB3C8]">
                                      <span>{Number(s.events_played || 0)} Event{Number(s.events_played || 0) === 1 ? '' : 's'}</span>
                                      {Number(s.wins || 0) > 0 && <span>· {s.wins} Win{Number(s.wins) === 1 ? '' : 's'}</span>}
                                      {Number(s.cashes || 0) > 0 && <span>· {s.cashes} ITM</span>}
                                      {Number(s.earnings || 0) > 0 && <span>· ${Number(s.earnings).toLocaleString()}</span>}
                                      {s.points_from_cut ? <span>· {s.points_from_cut} Pts From Cut Line</span> : null}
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
                                {cfg.championship_enabled && summary?.cut_line_rank && Number(s.rank) === Number(summary.cut_line_rank) && i < leagueStandings.length - 1 && (
                                  <div className="flex items-center gap-2 py-0.5" role="separator" aria-label="Championship Cut Line">
                                    <div className="h-px flex-1 bg-[#1054AE]" />
                                    <span className="text-[10px] font-bold uppercase text-[#F2F7FF]">Championship Cut Line</span>
                                    <div className="h-px flex-1 bg-[#1054AE]" />
                                  </div>
                                )}
                                </Fragment>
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
        </div>
      </div>

      {consoleLeagueId && leagues.find(l => l.id === consoleLeagueId) && (
        <LeagueSeasonConsole
          league={leagues.find(l => l.id === consoleLeagueId)}
          leagues={leagues}
          staff={staff}
          timeZone={timeZone}
          onClose={() => setConsoleLeagueId(null)}
          onChanged={() => { fetchLeagues(); if (leagueExpandedId) fetchStandings(leagueExpandedId); broadcastChange('settings'); }}
          onTemplateSaved={() => { fetchSavedTemplates(); setShowTemplates(true); }}
          showToast={showToast}
          confirm={(message) => requestConfirm(message)}
        />
      )}

      <ConfirmDialog />
    </CommanderLayout>
  );
}
