/**
 * Club Commander Free Rolls Management
 * /commander/freerolls
 *
 * Dedicated Free Rolls command center (separated from /commander/leagues per
 * owner direction 2026-12-13). Includes:
 *  - 5 Fully Editable 1-Click Freeroll Templates (1-Click Launch or Customize)
 *  - All 8 Qualification Methods (Cash Hours, Points System & Leaderboard,
 *    Hybrid Hours+Points, High-Hand/Splash, VIP Tier, New Player Welcome,
 *    Custom Rules, Open Entry)
 *  - Full Points System Designer, Tiered/Progressive Starting Stacks & Bonuses,
 *    Payout Presets & Dollar Preview, Blind Structure, Late Reg / Alternates /
 *    No-Show Policies, Live Club Data Sync, 1-Click Tournament Launch, Roster
 *    Check-In & CSV Export.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Plus, Users, Calendar, DollarSign, Loader2, ChevronDown, ChevronUp,
  Gift, Target, UserPlus, Trash2, RefreshCw, Edit2, Download, Search, X,
  Zap, Sliders, Copy, Play, Layers, Shield, Sparkles, WifiOff,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import FreerollRoster from '../../src/components/commander/FreerollRoster';
import { qualificationReason, rosterStatus, playerStackSummary } from '../../src/lib/commander/freerollRoster';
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
import { SatinButton } from '../../src/components/commander/shared/Satin';
import { HARDWARE_SCAN_EVENT, isMemberCardScan } from '../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../src/lib/commander/scanFeedback';
import {
  saveOfflineFreerollRoster,
  loadOfflineFreerollRoster,
} from '../../src/lib/commander/freerollOfflineCache';
import {
  FREEROLL_TEMPLATES,
  FREEROLL_QUALIFICATION_TYPES,
  FREEROLL_STATUSES,
  FUNDING_SOURCES,
  NO_SHOW_POLICIES,
  POINTS_FORMULAS,
  buildDefaultFreerollSettings,
  buildFreerollDraftFromTemplate,
  computePayoutBreakdown,
  normalizeFreerollSettings,
} from '../../src/lib/commander/freerollTemplates';

const FreerollEditorModal = dynamic(
  () => import('../../src/components/commander/FreerollEditorModal'),
  { ssr: false }
);

const FreerollOpsPanel = dynamic(
  () => import('../../src/components/commander/FreerollOpsPanel'),
  { ssr: false }
);

const FreerollPodiumScanner = dynamic(
  () => import('../../src/components/commander/FreerollPodiumScanner'),
  { ssr: false }
);

const StaffPinModal = dynamic(
  () => import('../../src/components/commander/shared/StaffPinModal'),
  { ssr: false }
);

const MANAGER_PIN_ROLES = ['owner', 'manager', 'admin', 'gm'];

const STATUS_COLORS = {
  active: { bg: 'bg-[#1054AE]/15', text: 'text-[#F2F7FF]' },
  completed: { bg: 'bg-[#9FB3C8]/10', text: 'text-[#9FB3C8]' },
  upcoming: { bg: 'bg-[#0C55C0]/15', text: 'text-[#F2F7FF]' },
  qualifying: { bg: 'bg-[#2D53D3]/20', text: 'text-[#F2F7FF]' },
  closed: { bg: 'bg-[#EF4444]/15', text: 'text-[#EF4444]' },
  running: { bg: 'bg-[#2D53D3]/30', text: 'text-[#FFFFFF]' },
  cancelled: { bg: 'bg-[#9FB3C8]/10', text: 'text-[#9FB3C8]' },
};

const FREEROLL_STEPS = [
  {
    title: '5 One-Click Templates',
    body: 'Launch A Ready-To-Run Cash Hours, Points Leaderboard, Quarterly Mega, New Player, Or High-Hand Freeroll In One Click, Or Tap Customize To Edit Every Setting.',
    target: '[data-tour="fr-templates"]',
  },
  {
    title: 'Quick Filters & Stats',
    body: 'Tap Active, Qualified, Upcoming, Or Guaranteed Pool To Filter Your Freerolls Immediately.',
    target: '[data-tour="fr-stats"]',
  },
  {
    title: 'Full Rules & Live Sync',
    body: 'Expand Any Freeroll To Edit Rules, Sync Club Hours/Points, Check In Qualifiers, Export CSV, Or Launch Directly Into Tournament Manager.',
    target: '[data-tour="fr-create"]',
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
    hour: 'numeric',
    minute: '2-digit',
    ...(venueTz ? { timeZone: venueTz } : {}),
  });
}

function toVenueLocalInput(iso, venueTz) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: venueTz || undefined,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(d);
    const get = (t) => parts.find((p) => p.type === t)?.value || '00';
    return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
  } catch {
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
}

function createBlankForm() {
  return {
    template_id: null,
    name: '',
    description: '',
    qualification_type: 'cash_hours',
    qualification_threshold: '20',
    qualification_period: 'weekly',
    qualification_game_types: ['nlhe'],
    qualification_min_stakes: '',
    qualification_rules_text: '',
    qualification_start: '',
    qualification_end: '',
    scheduled_date: '',
    prize_pool: '',
    prize_description: '',
    max_qualifiers: '',
    is_public: false,
    status: 'qualifying',
    settings: buildDefaultFreerollSettings(),
  };
}

function qualLabel(type) {
  return FREEROLL_QUALIFICATION_TYPES.find((t) => t.value === type)?.label || 'Cash Game Hours';
}

export default function FreerollsManagement() {
  const { requestConfirm, ConfirmDialog } = useConfirmAction();
  const venueTz = useVenueTimeZone();
  const router = useRouter();

  useEffect(() => {
    busEmit.sessionStart('commander-freerolls');
  }, []);

  const [staff, setStaff] = useState(null);
  const [toast, setToast] = useState(null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  const showToast = useCallback((type, msg) => {
    setToast({ type, msg });
  }, []);

  const [freerolls, setFreerolls] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [featureDisabled, setFeatureDisabled] = useState(false);

  const [showTemplates, setShowTemplates] = useState(true);
  const [launchingTemplateId, setLaunchingTemplateId] = useState(null);
  const [venueTemplates, setVenueTemplates] = useState([]);
  const [deletingTemplateId, setDeletingTemplateId] = useState(null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingFreerollId, setEditingFreerollId] = useState(null);
  const [form, setForm] = useState(createBlankForm);
  const [submitting, setSubmitting] = useState(false);
  const submitRef = useRef(false);

  const [expandedId, setExpandedId] = useState(null);
  const deepLinkAppliedRef = useRef(null);
  const [qualifications, setQualifications] = useState({});

  // Direct Member QR Scan on Freerolls -> Instant Qualification Check & 1-Scan Check-In
  useEffect(() => {
    const vid = staff?.venue_id || null;
    if (!vid) return undefined;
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
          body: JSON.stringify({ qr_code: code, venue_id: vid, record_visit: false }),
        });
        const json = await readJson(res);
        const member = apiData(json).member;
        if (!res.ok || !json?.success || !member?.id) {
          playScanTone('error');
          showToast('error', extractError(json, 'Member Card Not Recognized'));
          return;
        }
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Player';
        const targetFr = freerolls.find((f) => f.id === expandedId)
          || freerolls.find((f) => ['active', 'qualifying', 'upcoming', 'running'].includes(String(f.status || '').toLowerCase()))
          || freerolls[0];
        if (!targetFr?.id) {
          playScanTone('alert');
          showToast('error', 'No Active Freeroll Found To Check In Player');
          return;
        }
        setExpandedId(targetFr.id);
        let qualRows = Array.isArray(qualifications[targetFr.id]) ? qualifications[targetFr.id] : [];
        if (qualRows.length === 0) {
          const qRes = await commanderFetch(`/api/commander/freerolls/${encodeURIComponent(targetFr.id)}/qualifications`);
          const qJson = await readJson(qRes);
          if (qRes.ok && qJson?.success) {
            qualRows = Array.isArray(apiData(qJson).qualifications)
              ? apiData(qJson).qualifications
              : Array.isArray(qJson?.data)
                ? qJson.data
                : [];
          }
        }
        const normName = fullName.toLowerCase();
        const targetIds = new Set([member.id, member.user_id].filter(Boolean).map(String));
        const matchedQual = qualRows.find((q) => (
          (q?.player_id && targetIds.has(String(q.player_id)))
          || (q?.member_id && targetIds.has(String(q.member_id)))
          || (normName && String(q?.player_name || '').trim().toLowerCase() === normName)
        ));
        if (!matchedQual?.id) {
          playScanTone('alert');
          showToast('error', `${fullName} Is Not On The Roster For ${targetFr.name}`);
          return;
        }
        const checkRes = await commanderFetch(`/api/commander/freerolls/${encodeURIComponent(targetFr.id)}/qualifications`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'kiosk_check_in',
            qualification_id: matchedQual.id,
          }),
        });
        const checkJson = await readJson(checkRes);
        if (!checkRes.ok || !checkJson?.success) {
          playScanTone('error');
          showToast('error', extractError(checkJson, `${fullName} Could Not Be Checked Into ${targetFr.name}`));
          return;
        }
        playScanTone('success');
        recordScanTelemetry({
          venueId: vid,
          eventType: 'freeroll_qr_checkin',
          message: `Freeroll QR Check-In: ${fullName} -> ${targetFr.name}`,
          memberId: member.id,
        });
        broadcastChange('freeroll-attendance');
        showToast('success', `Checked In ${fullName} For ${targetFr.name}`);
        fetchQualifications(targetFr.id, true);
      } catch {
        playScanTone('error');
        showToast('error', 'Network Error Checking In Freeroll Qualifier');
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [staff?.venue_id, freerolls, expandedId, qualifications, showToast]);
  const [qualsLoadingId, setQualsLoadingId] = useState(null);
  const [rosterErrors, setRosterErrors] = useState({});
  const [offlineCacheBanner, setOfflineCacheBanner] = useState({});
  const rosterRequests = useRef({});
  const freerollsRef = useRef([]);
  freerollsRef.current = freerolls;

  const [pinModalFreerollId, setPinModalFreerollId] = useState(null);

  const [showAddPlayer, setShowAddPlayer] = useState(null);
  const [addPlayerForm, setAddPlayerForm] = useState({
    player_id: null,
    player_name: '',
    hours_logged: '',
    points_earned: '',
    custom_value: '',
    bonus_chips: '',
    override_reason: '',
    is_alternate: false,
    manually_added: true,
  });
  const [memberResults, setMemberResults] = useState([]);
  const [memberSearching, setMemberSearching] = useState(false);
  const addPlayerRef = useRef(false);
  const removePlayerRef = useRef(false);

  const [syncingId, setSyncingId] = useState(null);
  const [launchingTournamentId, setLaunchingTournamentId] = useState(null);
  const [statusBusyId, setStatusBusyId] = useState(null);

  const [statFilter, setStatFilter] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');

  /* ── Auth ── */
  useEffect(() => {
    const stored = getStaffSession();
    if (!stored) {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
      return;
    }
    try {
      const s = JSON.parse(stored);
      if (!s.venue_id) {
        router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
        return;
      }
      setStaff(s);
    } catch {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
  }, [router]);

  /* ── Fetch Freerolls ── */
  const fetchFreerolls = useCallback(async (signal = undefined, { silent = false } = {}) => {
    if (!silent) setLoading(true);
    try {
      const res = await commanderFetch('/api/commander/freerolls?limit=100', signal ? { signal } : {});
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setLoadError(extractError(json, 'Could Not Load Freerolls'));
        return;
      }
      setLoadError(null);
      setFeatureDisabled(Boolean(json?.feature_disabled));
      setFreerolls(asArray(apiData(json).freerolls));
    } catch (err) {
      if (err?.name === 'AbortError') return;
      console.warn(err);
      setLoadError('Could Not Load Freerolls');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  /* ── Fetch Saved Club Presets & Venue Templates ── */
  const fetchVenueTemplates = useCallback(async (signal = undefined) => {
    try {
      const opts = signal ? { signal } : {};
      let res = await commanderFetch('/api/commander/freerolls/club-templates', opts).catch(() => null);
      if (signal?.aborted) return;
      if (!res || res.status === 404) {
        res = await commanderFetch('/api/commander/freerolls/templates', opts);
      }
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (!apiFailed(res, json)) {
        const d = apiData(json);
        const list =
          asArray(d.club_templates).length > 0
            ? asArray(d.club_templates)
            : asArray(d.templates).length > 0
              ? asArray(d.templates)
              : asArray(d.presets).length > 0
                ? asArray(d.presets)
                : asArray(json?.data);
        setVenueTemplates(list);
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setVenueTemplates([]);
      }
    }
  }, []);

  useEffect(() => {
    if (!staff) return;
    const c = new AbortController();
    fetchFreerolls(c.signal);
    fetchVenueTemplates(c.signal);
    return () => c.abort();
  }, [staff, fetchFreerolls, fetchVenueTemplates]);

  /* ── Fetch Qualifications for a Freeroll ── */
  const fetchQualifications = useCallback(async (freerollId, background = false) => {
    const request = Symbol();
    rosterRequests.current[freerollId] = request;
    if (!background) setQualsLoadingId(freerollId);
    setRosterErrors((prev) => ({ ...prev, [freerollId]: null }));
    try {
      const res = await commanderFetch(`/api/commander/freerolls/${freerollId}/qualifications`);
      const json = await readJson(res);
      if (rosterRequests.current[freerollId] !== request) return;
      if (!apiFailed(res, json)) {
        const rows = asArray(apiData(json).qualifications);
        setQualifications((prev) => ({ ...prev, [freerollId]: rows }));
        setOfflineCacheBanner((prev) => ({ ...prev, [freerollId]: null }));
        const targetFr = freerollsRef.current.find((f) => f.id === freerollId) || { id: freerollId };
        saveOfflineFreerollRoster(freerollId, targetFr, rows);
      } else {
        setRosterErrors((prev) => ({ ...prev, [freerollId]: extractError(json, 'Could Not Load Qualifications') }));
      }
    } catch (err) {
      if (rosterRequests.current[freerollId] !== request) return;
      console.warn(err);
      const cached = loadOfflineFreerollRoster(freerollId);
      if (cached && Array.isArray(cached.rows)) {
        setQualifications((prev) => ({ ...prev, [freerollId]: cached.rows }));
        setOfflineCacheBanner((prev) => ({
          ...prev,
          [freerollId]: { savedAt: cached.savedAt, count: cached.rows.length },
        }));
        setRosterErrors((prev) => ({ ...prev, [freerollId]: null }));
      } else {
        setRosterErrors((prev) => ({ ...prev, [freerollId]: 'Could Not Load Qualifications' }));
      }
    } finally {
      if (rosterRequests.current[freerollId] === request) {
        setQualsLoadingId((cur) => (cur === freerollId ? null : cur));
      }
    }
  }, []);

  useCommanderSync(
    staff?.venue_id || '',
    (entity) => {
      if (entity !== 'freeroll-attendance') {
        fetchFreerolls();
      }
      if (expandedId) fetchQualifications(expandedId, true);
    },
    { entities: ['tournaments', 'settings', 'freeroll-attendance'] }
  );

  /* ── Deep Link ?freeroll_id= Auto-Expand (Cmd+K / Direct URL) ── */
  useEffect(() => {
    if (!router.isReady) return;
    const rawId = router.query.freeroll_id;
    const targetId = Array.isArray(rawId) ? rawId[0] : rawId;
    if (!targetId || deepLinkAppliedRef.current === String(targetId)) return;
    const match = freerolls.find((f) => String(f.id) === String(targetId));
    if (!match?.id) return;
    deepLinkAppliedRef.current = String(match.id);
    setExpandedId(match.id);
    fetchQualifications(match.id);
  }, [router.isReady, router.query.freeroll_id, freerolls, fetchQualifications]);

  /* ── Direct Member QR Scan on Freerolls -> Resolve Qualification & PATCH Check-In ── */
  useEffect(() => {
    const vid = staff?.venue_id || null;
    if (!vid) return undefined;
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
          body: JSON.stringify({ qr_code: code, venue_id: vid, record_visit: false }),
        });
        const json = await readJson(res);
        const member = apiData(json).member;
        if (!res.ok || !json?.success || !member?.id) {
          playScanTone('error');
          showToast('error', extractError(json, 'Member Card Not Recognized'));
          return;
        }
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Player';
        const targetFr = freerolls.find((f) => f.id === expandedId)
          || freerolls.find((f) => ['active', 'qualifying', 'upcoming', 'running'].includes(String(f.status || '').toLowerCase()))
          || freerolls[0];
        if (!targetFr?.id) {
          playScanTone('alert');
          showToast('error', 'No Active Freeroll Found To Check In Player');
          return;
        }
        setExpandedId(targetFr.id);

        let roster = Array.isArray(qualifications[targetFr.id]) ? qualifications[targetFr.id] : null;
        if (!roster) {
          const qualsRes = await commanderFetch(
            `/api/commander/freerolls/${encodeURIComponent(targetFr.id)}/qualifications`
          );
          const qualsJson = await readJson(qualsRes);
          if (!apiFailed(qualsRes, qualsJson)) {
            roster = asArray(apiData(qualsJson).qualifications);
            setQualifications((prev) => ({ ...prev, [targetFr.id]: roster }));
          } else {
            roster = [];
          }
        }
        const memberUserId = member.user_id != null ? String(member.user_id) : null;
        const memberId = member.id != null ? String(member.id) : null;
        const matchedQual = roster.find((q) => {
          const pid = q?.player_id != null ? String(q.player_id) : null;
          return Boolean(pid && ((memberUserId && pid === memberUserId) || (memberId && pid === memberId)));
        });
        if (!matchedQual?.id) {
          playScanTone('error');
          showToast('error', `${fullName} Is Not On The Roster For ${targetFr.name}`);
          return;
        }

        const checkRes = await commanderFetch(
          `/api/commander/freerolls/${encodeURIComponent(targetFr.id)}/qualifications`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'kiosk_check_in',
              qualification_id: matchedQual.id,
            }),
          }
        );
        const checkJson = await readJson(checkRes);
        if (!checkRes.ok || !checkJson?.success) {
          playScanTone('error');
          showToast('error', extractError(checkJson, `${fullName} Could Not Be Checked Into ${targetFr.name}`));
          return;
        }
        playScanTone('success');
        recordScanTelemetry({
          venueId: vid,
          eventType: 'freeroll_qr_checkin',
          message: `Freeroll QR Check-In: ${fullName} -> ${targetFr.name}`,
          memberId: member.id,
        });
        broadcastChange('freerolls');
        showToast('success', `Checked In ${fullName} For ${targetFr.name}`);
        fetchQualifications(targetFr.id, true);
      } catch {
        playScanTone('error');
        showToast('error', 'Network Error Checking In Freeroll Qualifier');
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [staff?.venue_id, freerolls, expandedId, qualifications, showToast, fetchQualifications]);

  /* ── Member Autocomplete for Add Player ── */
  useEffect(() => {
    if (!showAddPlayer) {
      setMemberResults([]);
      return;
    }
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
          `/api/commander/members/search?q=${encodeURIComponent(q)}&limit=8`,
          { signal: controller.signal }
        );
        const json = await readJson(res);
        if (!controller.signal.aborted && !apiFailed(res, json)) {
          const d = apiData(json);
          const list = asArray(d.members).length > 0 ? asArray(d.members) : Array.isArray(json?.data) ? json.data : [];
          setMemberResults(list);
        }
      } catch (err) {
        if (err?.name !== 'AbortError') console.warn(err);
      } finally {
        if (!controller.signal.aborted) setMemberSearching(false);
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [showAddPlayer, addPlayerForm.player_name, addPlayerForm.player_id]);

  /* ── 1-Click Template Launch ── */
  const handleOneClickLaunchTemplate = async (templateId) => {
    if (launchingTemplateId || submitRef.current) return;
    if (featureDisabled) {
      showToast('info', 'Freerolls Are Not Enabled For This Venue.');
      return;
    }
    const draft = buildFreerollDraftFromTemplate(templateId, new Date());
    if (!draft) return;

    const scheduledDate = draft.scheduled_date ? parseVenueLocalStart(draft.scheduled_date, venueTz) : null;
    setLaunchingTemplateId(templateId);
    submitRef.current = true;
    try {
      const res = await commanderFetch('/api/commander/freerolls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: draft.name,
          description: draft.description,
          template_id: draft.template_id,
          qualification_type: draft.qualification_type,
          qualification_threshold: draft.qualification_threshold ? parseFloat(draft.qualification_threshold) : 0,
          qualification_period: draft.qualification_period,
          qualification_game_types: draft.qualification_game_types,
          qualification_min_stakes: draft.qualification_min_stakes || null,
          qualification_rules_text: draft.qualification_rules_text || null,
          scheduled_date: scheduledDate?.toISOString() ?? null,
          prize_pool: draft.prize_pool ? parseFloat(draft.prize_pool) : 0,
          prize_description: draft.prize_description || null,
          max_qualifiers: draft.max_qualifiers ? parseInt(draft.max_qualifiers, 10) : null,
          is_public: Boolean(draft.is_public),
          status: draft.status || 'qualifying',
          settings: draft.settings,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        showToast('error', extractError(json, 'Failed To Launch Template'));
        return;
      }
      const created = apiData(json).freeroll;
      showToast('success', `${draft.name} Launched. Ready To Edit Or Sync Qualifiers!`);
      await fetchFreerolls();
      if (created?.id) {
        setExpandedId(created.id);
        fetchQualifications(created.id);
      }
      broadcastChange('settings');
      busEmit.celebration('confetti');
    } catch {
      showToast('error', 'Network Error');
    } finally {
      submitRef.current = false;
      setLaunchingTemplateId(null);
    }
  };

  /* ── Customize Template Before Saving ── */
  const handleCustomizeTemplate = (templateId) => {
    const draft = buildFreerollDraftFromTemplate(templateId, new Date());
    if (!draft) return;
    setEditingFreerollId(null);
    setForm({ ...draft, is_public: Boolean(draft.is_public) });
    setEditorOpen(true);
  };

  /* ── Saved Club Presets / Venue Custom Templates: Launch, Customize, Save, Delete ── */
  const buildDraftFromVenueTemplate = (tpl) => {
    const d =
      tpl?.defaults && typeof tpl.defaults === 'object'
        ? tpl.defaults
        : tpl?.config && typeof tpl.config === 'object'
          ? tpl.config
          : {};
    const mergedSettings = d.settings || tpl?.settings || {};
    return {
      template_id: tpl.id || null,
      name: d.name || tpl.name || tpl.template_name || '',
      description: d.description || tpl.description || tpl.tagline || '',
      qualification_type: d.qualification_type || tpl.qualification_type || 'cash_hours',
      qualification_threshold:
        d.qualification_threshold !== undefined && d.qualification_threshold !== null
          ? String(d.qualification_threshold)
          : tpl.qualification_threshold !== undefined && tpl.qualification_threshold !== null
            ? String(tpl.qualification_threshold)
            : '20',
      qualification_period: d.qualification_period || tpl.qualification_period || 'weekly',
      qualification_game_types:
        Array.isArray(d.qualification_game_types) && d.qualification_game_types.length
          ? d.qualification_game_types
          : Array.isArray(tpl?.qualification_game_types) && tpl.qualification_game_types.length
            ? tpl.qualification_game_types
            : ['nlhe'],
      qualification_min_stakes: d.qualification_min_stakes || tpl?.qualification_min_stakes || '',
      qualification_rules_text: d.qualification_rules_text || tpl?.qualification_rules_text || '',
      qualification_start: '',
      qualification_end: '',
      scheduled_date: '',
      prize_pool:
        d.prize_pool !== undefined && d.prize_pool !== null
          ? String(d.prize_pool)
          : tpl.prize_pool !== undefined && tpl.prize_pool !== null
            ? String(tpl.prize_pool)
            : '',
      prize_description: d.prize_description || tpl?.prize_description || '',
      max_qualifiers:
        d.max_qualifiers ? String(d.max_qualifiers) : tpl.max_qualifiers ? String(tpl.max_qualifiers) : '',
      is_public: Boolean(d.is_public ?? tpl?.is_public),
      status: 'qualifying',
      settings: normalizeFreerollSettings({ ...mergedSettings, linked_tournament_id: null }),
    };
  };

  const handleOneClickLaunchVenueTemplate = async (tpl) => {
    if (launchingTemplateId || submitRef.current) return;
    if (featureDisabled) {
      showToast('info', 'Freerolls Are Not Enabled For This Venue.');
      return;
    }
    const draft = buildDraftFromVenueTemplate(tpl);
    setLaunchingTemplateId(`venue:${tpl.id}`);
    submitRef.current = true;
    try {
      const res = await commanderFetch('/api/commander/freerolls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: draft.name,
          description: draft.description || null,
          template_id: draft.template_id,
          qualification_type: draft.qualification_type,
          qualification_threshold: draft.qualification_threshold ? parseFloat(draft.qualification_threshold) : 0,
          qualification_period: draft.qualification_period,
          qualification_game_types: draft.qualification_game_types,
          qualification_min_stakes: draft.qualification_min_stakes || null,
          qualification_rules_text: draft.qualification_rules_text || null,
          scheduled_date: null,
          prize_pool: draft.prize_pool ? parseFloat(draft.prize_pool) : 0,
          prize_description: draft.prize_description || null,
          max_qualifiers: draft.max_qualifiers ? parseInt(draft.max_qualifiers, 10) : null,
          is_public: Boolean(draft.is_public),
          status: 'qualifying',
          settings: draft.settings,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        showToast('error', extractError(json, 'Failed To Launch Venue Template'));
        return;
      }
      const created = apiData(json).freeroll;
      showToast('success', `${draft.name} Launched From Venue Template!`);
      await fetchFreerolls();
      if (created?.id) {
        setExpandedId(created.id);
        fetchQualifications(created.id);
      }
      broadcastChange('settings');
      busEmit.celebration('confetti');
    } catch {
      showToast('error', 'Network Error');
    } finally {
      submitRef.current = false;
      setLaunchingTemplateId(null);
    }
  };

  const handleCustomizeVenueTemplate = (tpl) => {
    setEditingFreerollId(null);
    setForm(buildDraftFromVenueTemplate(tpl));
    setEditorOpen(true);
  };

  const handleSaveVenueTemplate = async (fr) => {
    try {
      const presetName = (fr.name || '').trim() || 'Custom Club Preset';
      const cleanSettings = normalizeFreerollSettings({ ...(fr.settings || {}), linked_tournament_id: null });
      const defaultsPayload = {
        name: presetName,
        description: fr.description || '',
        qualification_type: fr.qualification_type || 'cash_hours',
        qualification_threshold: Number(fr.qualification_threshold) || 0,
        qualification_period: fr.qualification_period || 'weekly',
        qualification_game_types: Array.isArray(fr.qualification_game_types) ? fr.qualification_game_types : ['nlhe'],
        qualification_min_stakes: fr.qualification_min_stakes || '',
        qualification_rules_text: fr.qualification_rules_text || '',
        prize_pool: Number(fr.prize_pool) || 0,
        prize_description: fr.prize_description || '',
        max_qualifiers: fr.max_qualifiers ? parseInt(fr.max_qualifiers, 10) : null,
        is_public: Boolean(fr.is_public),
        status: 'qualifying',
        settings: cleanSettings,
      };
      const payload = {
        name: presetName,
        template_name: presetName,
        badge: qualLabel(fr.qualification_type).toUpperCase(),
        tagline: fr.description || `Custom Club Preset (${qualLabel(fr.qualification_type)})`,
        description: fr.description || '',
        qualification_type: fr.qualification_type || 'cash_hours',
        qualification_period: fr.qualification_period || 'weekly',
        qualification_threshold: Number(fr.qualification_threshold) || 0,
        prize_pool: Number(fr.prize_pool) || 0,
        max_qualifiers: fr.max_qualifiers ? parseInt(fr.max_qualifiers, 10) : null,
        settings: cleanSettings,
        config: defaultsPayload,
        defaults: defaultsPayload,
      };
      let res = await commanderFetch('/api/commander/freerolls/club-templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res?.status === 404) {
        res = await commanderFetch('/api/commander/freerolls/templates', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      }
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        showToast('error', extractError(json, 'Failed To Save Club Preset'));
        return false;
      }
      showToast('success', `Saved "${presetName}" As Club Preset`);
      await fetchVenueTemplates();
      return true;
    } catch {
      showToast('error', 'Network Error');
      return false;
    }
  };

  const handleDeleteVenueTemplate = (tpl) => {
    const presetLabel = tpl.name || tpl.template_name || 'Club Preset';
    requestConfirm(
      `Delete Saved Club Preset "${presetLabel}"? Existing Freerolls Created From It Will Not Be Affected.`,
      async () => {
        if (deletingTemplateId) return;
        setDeletingTemplateId(tpl.id);
        try {
          let res = await commanderFetch(
            `/api/commander/freerolls/club-templates?id=${encodeURIComponent(tpl.id)}`,
            {
              method: 'DELETE',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: tpl.id }),
            }
          );
          if (res?.status === 404) {
            res = await commanderFetch(`/api/commander/freerolls/templates?id=${encodeURIComponent(tpl.id)}`, {
              method: 'DELETE',
            });
          }
          const json = await readJson(res);
          if (apiFailed(res, json)) {
            showToast('error', extractError(json, 'Failed To Delete Club Preset'));
            return;
          }
          showToast('success', 'Club Preset Deleted');
          await fetchVenueTemplates();
        } catch {
          showToast('error', 'Network Error');
        } finally {
          setDeletingTemplateId(null);
        }
      },
      { confirmLabel: 'Delete Preset', variant: 'danger' }
    );
  };

  /* ── Open Create Blank / Open Edit Existing / Duplicate ── */
  const openCreateBlank = () => {
    setEditingFreerollId(null);
    setForm(createBlankForm());
    setEditorOpen(true);
  };

  const openEditFreeroll = (fr) => {
    setEditingFreerollId(fr.id);
    setForm({
      template_id: fr.template_id || null,
      name: fr.name || '',
      description: fr.description || '',
      qualification_type: fr.qualification_type || 'cash_hours',
      qualification_threshold: fr.qualification_threshold !== undefined && fr.qualification_threshold !== null ? String(fr.qualification_threshold) : '',
      qualification_period: fr.qualification_period || 'weekly',
      qualification_game_types: Array.isArray(fr.qualification_game_types) && fr.qualification_game_types.length ? fr.qualification_game_types : ['nlhe'],
      qualification_min_stakes: fr.qualification_min_stakes || '',
      qualification_rules_text: fr.qualification_rules_text || '',
      qualification_start: toVenueLocalInput(fr.qualification_start, venueTz),
      qualification_end: toVenueLocalInput(fr.qualification_end, venueTz),
      scheduled_date: toVenueLocalInput(fr.scheduled_date, venueTz),
      prize_pool: fr.prize_pool !== undefined && fr.prize_pool !== null ? String(fr.prize_pool) : '',
      prize_description: fr.prize_description || '',
      max_qualifiers: fr.max_qualifiers ? String(fr.max_qualifiers) : '',
      is_public: Boolean(fr.is_public),
      status: fr.status || 'upcoming',
      settings: normalizeFreerollSettings(fr.settings),
    });
    setEditorOpen(true);
  };

  const handleDuplicateFreeroll = (fr) => {
    setEditingFreerollId(null);
    setForm({
      template_id: fr.template_id || null,
      name: `${fr.name} (Copy)`,
      description: fr.description || '',
      qualification_type: fr.qualification_type || 'cash_hours',
      qualification_threshold: fr.qualification_threshold !== undefined && fr.qualification_threshold !== null ? String(fr.qualification_threshold) : '',
      qualification_period: fr.qualification_period || 'weekly',
      qualification_game_types: Array.isArray(fr.qualification_game_types) && fr.qualification_game_types.length ? fr.qualification_game_types : ['nlhe'],
      qualification_min_stakes: fr.qualification_min_stakes || '',
      qualification_rules_text: fr.qualification_rules_text || '',
      qualification_start: '',
      qualification_end: '',
      scheduled_date: '',
      prize_pool: fr.prize_pool !== undefined && fr.prize_pool !== null ? String(fr.prize_pool) : '',
      prize_description: fr.prize_description || '',
      max_qualifiers: fr.max_qualifiers ? String(fr.max_qualifiers) : '',
      is_public: Boolean(fr.is_public),
      status: 'upcoming',
      settings: normalizeFreerollSettings({ ...(fr.settings || {}), linked_tournament_id: null }),
    });
    setEditorOpen(true);
  };

  /* ── Save Create or Edit ── */
  const handleSaveEditor = async () => {
    if (submitting || submitRef.current) return;
    if (featureDisabled) {
      showToast('info', 'Freerolls Are Not Enabled For This Venue.');
      return;
    }
    if (!form.name.trim()) {
      showToast('error', 'Freeroll Name Required');
      return;
    }

    const scheduledDate = form.scheduled_date ? parseVenueLocalStart(form.scheduled_date, venueTz) : null;
    if (form.scheduled_date && !scheduledDate) {
      showToast('error', 'Enter A Valid Event Date And Time At The Venue.');
      return;
    }
    const qualStart = form.qualification_start ? parseVenueLocalStart(form.qualification_start, venueTz) : null;
    const qualEnd = form.qualification_end ? parseVenueLocalStart(form.qualification_end, venueTz) : null;

    submitRef.current = true;
    setSubmitting(true);
    try {
      const isEdit = Boolean(editingFreerollId);
      const url = isEdit ? `/api/commander/freerolls/${editingFreerollId}` : '/api/commander/freerolls';
      const body = {
        name: form.name.trim(),
        description: form.description.trim() || null,
        template_id: form.template_id || null,
        qualification_type: form.qualification_type,
        qualification_threshold: form.qualification_threshold ? parseFloat(form.qualification_threshold) : 0,
        qualification_period: form.qualification_period,
        qualification_game_types: form.qualification_game_types || ['nlhe'],
        qualification_min_stakes: form.qualification_min_stakes || null,
        qualification_rules_text: form.qualification_rules_text || null,
        qualification_start: qualStart?.toISOString() ?? null,
        qualification_end: qualEnd?.toISOString() ?? null,
        scheduled_date: scheduledDate?.toISOString() ?? null,
        prize_pool: form.prize_pool ? parseFloat(form.prize_pool) : 0,
        prize_description: form.prize_description || null,
        max_qualifiers: form.max_qualifiers ? parseInt(form.max_qualifiers, 10) : null,
        is_public: Boolean(form.is_public),
        status: form.status || 'upcoming',
        settings: normalizeFreerollSettings(form.settings),
      };

      const res = await commanderFetch(url, {
        method: isEdit ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        showToast('error', extractError(json, isEdit ? 'Failed To Update Freeroll' : 'Failed To Create Freeroll'));
        return;
      }

      showToast('success', isEdit ? 'Free Roll Updated' : 'Free Roll Created');
      setEditorOpen(false);
      setEditingFreerollId(null);
      setForm(createBlankForm());
      fetchFreerolls();
      broadcastChange('settings');
      if (!isEdit) busEmit.celebration('confetti');
    } catch {
      showToast('error', 'Network Error');
    } finally {
      submitRef.current = false;
      setSubmitting(false);
    }
  };

  /* ── Quick Status Change ── */
  const handleStatusChange = async (fr, nextStatus) => {
    if (statusBusyId) return;
    setStatusBusyId(fr.id);
    try {
      const res = await commanderFetch(`/api/commander/freerolls/${fr.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        showToast('error', extractError(json, 'Failed To Update Status'));
        return;
      }
      showToast('success', `Status Updated To ${nextStatus.toUpperCase()}`);
      fetchFreerolls();
      broadcastChange('settings');
    } catch {
      showToast('error', 'Network Error');
    } finally {
      setStatusBusyId(null);
    }
  };

  /* ── Delete Freeroll ── */
  const handleDeleteFreeroll = (fr) => {
    requestConfirm(
      `Delete "${fr.name}" And Its Tracked Qualification Roster? This Cannot Be Undone.`,
      async () => {
        try {
          const res = await commanderFetch(`/api/commander/freerolls/${fr.id}`, { method: 'DELETE' });
          const json = await readJson(res);
          if (apiFailed(res, json)) {
            showToast('error', extractError(json, 'Failed To Delete Free Roll'));
            return;
          }
          showToast('success', 'Free Roll Deleted');
          if (expandedId === fr.id) setExpandedId(null);
          fetchFreerolls();
          broadcastChange('settings');
        } catch {
          showToast('error', 'Network Error');
        }
      },
      { confirmLabel: 'Delete Free Roll', variant: 'danger' }
    );
  };

  /* ── Sync Club Data ── */
  const handleSyncClubData = async (freerollId) => {
    if (syncingId) return;
    setSyncingId(freerollId);
    try {
      const res = await commanderFetch(`/api/commander/freerolls/${freerollId}/sync`, { method: 'POST' });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        showToast('error', extractError(json, 'Could Not Sync Club Qualifiers'));
        return;
      }
      const d = apiData(json);
      showToast(
        'success',
        `Synced ${d.synced_count || 0} Players (${d.qualified_count || 0} Qualified, ${d.alternate_count || 0} Alternates)`
      );
      try {
        if (typeof BroadcastChannel !== 'undefined') {
          const bc = new BroadcastChannel('commander_sync');
          bc.postMessage({ type: 'freeroll_updated', freeroll_id: freerollId, ts: Date.now() });
          bc.close();
        }
      } catch {
        // Ignore BroadcastChannel errors
      }
      broadcastChange('freeroll-attendance');
      await fetchQualifications(freerollId, true);
      fetchFreerolls();
    } catch {
      showToast('error', 'Network Error');
    } finally {
      setSyncingId(null);
    }
  };

  /* ── 1-Click Launch Into Live Tournament Manager ── */
  const handleLaunchTournament = async (fr) => {
    const linked = fr.settings?.linked_tournament_id;
    if (linked) {
      router.push(`/commander/td/${linked}`).catch(() => {});
      return;
    }
    if (launchingTournamentId) return;
    setLaunchingTournamentId(fr.id);
    try {
      const res = await commanderFetch(`/api/commander/freerolls/${fr.id}/launch-tournament`, { method: 'POST' });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        showToast('error', extractError(json, 'Failed To Launch Tournament'));
        return;
      }
      showToast('success', 'Linked $0 Freeroll Tournament Created In Tournament Manager!');
      fetchFreerolls();
      broadcastChange('tournaments');
    } catch {
      showToast('error', 'Network Error');
    } finally {
      setLaunchingTournamentId(null);
    }
  };

  /* ── Expand Card ── */
  const handleExpand = (id) => {
    if (expandedId === id) {
      setExpandedId(null);
    } else {
      setExpandedId(id);
      fetchQualifications(id);
    }
  };

  /* ── Add Player Qualification ── */
  const executeAddPlayer = async (freerollId, pinOverride = {}) => {
    if (addPlayerRef.current) return;
    if (!addPlayerForm.player_name.trim()) {
      showToast('error', 'Player Name Required');
      return;
    }
    addPlayerRef.current = true;
    try {
      const body = {
        player_id: addPlayerForm.player_id || null,
        player_name: addPlayerForm.player_name.trim(),
        hours_logged: addPlayerForm.hours_logged ? parseFloat(addPlayerForm.hours_logged) : 0,
        points_earned: addPlayerForm.points_earned ? parseInt(addPlayerForm.points_earned, 10) : 0,
        custom_value: addPlayerForm.custom_value || null,
        bonus_chips: addPlayerForm.bonus_chips ? parseInt(addPlayerForm.bonus_chips, 10) : undefined,
        override_reason: addPlayerForm.override_reason.trim() || null,
        is_alternate: Boolean(addPlayerForm.is_alternate),
        manually_added: addPlayerForm.manually_added,
        is_qualified: addPlayerForm.manually_added ? true : undefined,
        ...(pinOverride.manager_pin ? { manager_pin: pinOverride.manager_pin } : {}),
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
      showToast('success', 'Player Added To Free Roll Roster');
      setShowAddPlayer(null);
      setAddPlayerForm({
        player_id: null,
        player_name: '',
        hours_logged: '',
        points_earned: '',
        custom_value: '',
        bonus_chips: '',
        override_reason: '',
        is_alternate: false,
        manually_added: true,
      });
      fetchQualifications(freerollId, true);
      fetchFreerolls();
    } catch {
      showToast('error', 'Network Error');
    } finally {
      addPlayerRef.current = false;
    }
  };

  const handleAddPlayer = async (freerollId) => {
    if (addPlayerRef.current) return;
    if (!addPlayerForm.player_name.trim()) {
      showToast('error', 'Player Name Required');
      return;
    }
    const targetFr = freerolls.find((f) => f.id === freerollId);
    const frSettings = normalizeFreerollSettings(targetFr?.settings);
    if (frSettings.security_controls?.require_manager_pin_for_overrides) {
      setPinModalFreerollId(freerollId);
      return;
    }
    await executeAddPlayer(freerollId);
  };

  /* ── Remove Player Qualification ── */
  const handleRemovePlayer = (freerollId, row) => {
    requestConfirm(
      `Remove ${row.player_name || 'this player'} From The Freeroll Roster?`,
      async () => {
        if (removePlayerRef.current) return;
        removePlayerRef.current = true;
        try {
          const queryParam = row.id
            ? `qualification_id=${encodeURIComponent(row.id)}`
            : `player_id=${encodeURIComponent(row.player_id)}`;
          const res = await commanderFetch(`/api/commander/freerolls/${freerollId}/qualifications?${queryParam}`, {
            method: 'DELETE',
          });
          const json = await readJson(res);
          if (apiFailed(res, json)) {
            showToast('error', extractError(json, 'Failed To Remove Player'));
            return;
          }
          showToast('success', 'Player Removed');
          fetchQualifications(freerollId, true);
          fetchFreerolls();
        } catch {
          showToast('error', 'Network Error');
        } finally {
          removePlayerRef.current = false;
        }
      },
      { confirmLabel: 'Remove', variant: 'danger' }
    );
  };

  /* ── Export CSV ── */
  const exportRosterCsv = async (fr, rows) => {
    if (!rows || rows.length === 0) {
      showToast('info', 'No Qualifiers To Export Yet.');
      return;
    }
    await triggerCsvDownload(
      `${String(fr.name || 'freeroll').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-roster.csv`,
      [
        'Rank',
        'Player Name',
        'Linked Account',
        'Tier',
        'Hours Logged',
        'Points Earned',
        'Starting Chips',
        'Bonus Chips',
        'Total Stack',
        'Status',
        'Qualification Reason',
        'Manual Override',
      ],
      rows.map((q) => {
        const stack = playerStackSummary(fr, q);
        return [
          q.seat_priority ?? '',
          q.player_name || 'Player',
          q.player_id ? 'Yes' : 'Walk-In',
          stack.tierLabel,
          q.hours_logged ?? 0,
          q.points_earned ?? 0,
          stack.startingChips,
          stack.bonusChips,
          stack.totalChips,
          rosterStatus(q),
          qualificationReason(fr, q),
          q.manually_added ? 'Yes' : 'No',
        ];
      })
    );
    showToast('success', 'Free Roll Roster CSV Exported');
  };

  if (!staff) {
    return (
      <CommanderLayout title="Free Rolls | Commander" backHref="/commander/dashboard?card=tournaments">
        <SEOHead title="Commander - Free Rolls" description="Club Commander Free Rolls Management." noindex={true} />
        <div className="cmd-page flex items-center justify-center">
          <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
        </div>
      </CommanderLayout>
    );
  }

  const activeCount = freerolls.filter((f) => ['qualifying', 'running'].includes(f.status)).length;
  const totalQualified = freerolls.reduce((sum, f) => sum + (f.qualified_count || 0), 0);
  const upcomingCount = freerolls.filter((f) => f.status === 'upcoming').length;
  const totalGtd = freerolls
    .filter((f) => !['cancelled'].includes(f.status))
    .reduce((sum, f) => sum + (Number(f.prize_pool) || 0), 0);

  const filteredFreerolls = freerolls.filter((f) => {
    if (statFilter === 'active' && !['qualifying', 'running'].includes(f.status)) return false;
    if (statFilter === 'qualified' && !(f.qualified_count > 0)) return false;
    if (statFilter === 'upcoming' && f.status !== 'upcoming') return false;
    if (searchTerm.trim()) {
      const q = searchTerm.trim().toLowerCase();
      const hay = `${f.name || ''} ${f.description || ''} ${qualLabel(f.qualification_type)}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  return (
    <CommanderLayout title="Free Rolls | Commander" backHref="/commander/dashboard?card=tournaments">
      <SEOHead title="Commander - Free Rolls" description="Club Commander Free Rolls Management." noindex={true} />
      <div className="cmd-page overflow-x-hidden">
        <div className="max-w-4xl mx-auto px-4 py-5 space-y-5">
          <PageBar
            title="Free Rolls"
            summary="Launch 1-Click Freeroll Templates, Configure Cash-Hours Or Points Systems, Tiered Stacks, Payouts, And Check-In Rosters."
            steps={FREEROLL_STEPS}
          />

          {/* Toast */}
          {toast && (
            <div
              role="status"
              className={`p-3 rounded-lg text-sm font-medium flex items-center justify-between gap-2 ${
                toast.type === 'error'
                  ? 'bg-[#EF4444]/10 border border-[#EF4444]/30 text-[#EF4444]'
                  : 'bg-[#1054AE]/15 border border-[#1054AE]/40 text-[#F2F7FF]'
              }`}
            >
              <span>{toast.msg}</span>
              <button type="button" onClick={() => setToast(null)} aria-label="Dismiss Notification" className="opacity-70 hover:opacity-100">
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {featureDisabled && (
            <div className="p-4 rounded-xl bg-[#1054AE]/10 border border-[#1054AE]/30 text-sm text-[#F2F7FF]">
              Freeroll Tracking Is Not Provisioned For This Venue Yet. Contact Support To Enable Freeroll Qualification Tables.
            </div>
          )}

          {/* 4-Stat Quick Filter Bar */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3" data-tour="fr-stats">
            <SatinButton
              variant={statFilter === 'active' ? 'primary' : 'secondary'}
              onClick={() => setStatFilter(statFilter === 'active' ? null : 'active')}
              className={`cmd-panel p-3 text-center transition-all cursor-pointer ${statFilter === 'active' ? 'ring-2 ring-[#2D53D3]' : ''}`}
            >
              <Gift className="w-4 h-4 text-[#F2F7FF] mx-auto mb-1" />
              <p className="text-xl font-bold text-white">{activeCount}</p>
              <p className="text-[11px] text-[#9FB3C8] font-semibold uppercase">Active</p>
            </SatinButton>
            <SatinButton
              variant={statFilter === 'qualified' ? 'primary' : 'secondary'}
              onClick={() => setStatFilter(statFilter === 'qualified' ? null : 'qualified')}
              className={`cmd-panel p-3 text-center transition-all cursor-pointer ${statFilter === 'qualified' ? 'ring-2 ring-[#2D53D3]' : ''}`}
            >
              <Users className="w-4 h-4 text-[#F2F7FF] mx-auto mb-1" />
              <p className="text-xl font-bold text-white">{totalQualified}</p>
              <p className="text-[11px] text-[#9FB3C8] font-semibold uppercase">Qualified</p>
            </SatinButton>
            <SatinButton
              variant={statFilter === 'upcoming' ? 'primary' : 'secondary'}
              onClick={() => setStatFilter(statFilter === 'upcoming' ? null : 'upcoming')}
              className={`cmd-panel p-3 text-center transition-all cursor-pointer ${statFilter === 'upcoming' ? 'ring-2 ring-[#2D53D3]' : ''}`}
            >
              <Calendar className="w-4 h-4 text-[#F2F7FF] mx-auto mb-1" />
              <p className="text-xl font-bold text-white">{upcomingCount}</p>
              <p className="text-[11px] text-[#9FB3C8] font-semibold uppercase">Upcoming</p>
            </SatinButton>
            <div className="cmd-panel p-3 text-center">
              <DollarSign className="w-4 h-4 text-[#F2F7FF] mx-auto mb-1" />
              <p className="text-xl font-bold text-white">${totalGtd.toLocaleString()}</p>
              <p className="text-[11px] text-[#9FB3C8] font-semibold uppercase">Total GTD</p>
            </div>
          </div>

          {/* 5 ONE-CLICK EDITABLE FREEROLL TEMPLATES */}
          <section className="cmd-panel p-4 space-y-3" data-tour="fr-templates" aria-label="One-Click Free Roll Templates">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Sparkles className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                <div className="min-w-0">
                  <h2 className="text-sm font-bold text-white">5 One-Click Free Roll Templates</h2>
                  <p className="text-xs text-[#9FB3C8]">
                    Industry-Standard Poker Room Setups. Launch Immediately In 1 Click Or Customize Every Rule, Points Formula &amp; Stack Tier.
                  </p>
                </div>
              </div>
              <SatinButton
                variant="secondary"
                onClick={() => setShowTemplates((v) => !v)}
                className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 flex-shrink-0"
              >
                {showTemplates ? 'Hide' : 'Show'}
                {showTemplates ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </SatinButton>
            </div>

            {showTemplates && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {FREEROLL_TEMPLATES.map((tpl) => {
                    const d = tpl.defaults;
                    const s = d.settings;
                    const isBusy = launchingTemplateId === tpl.id;
                    return (
                      <div
                        key={tpl.id}
                        className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] p-3.5 flex flex-col justify-between gap-3"
                      >
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-[#2D53D3]/25 text-[#F2F7FF] border border-[#2D53D3]/50">
                              {tpl.badge}
                            </span>
                            <span className="text-xs font-bold text-white">${Number(d.prize_pool).toLocaleString()} GTD</span>
                          </div>
                          <h3 className="text-sm font-bold text-white leading-snug">{tpl.name}</h3>
                          <p className="text-xs text-[#A9BDD1] leading-relaxed">{tpl.tagline}</p>
                          <div className="flex flex-wrap gap-1.5 pt-1 text-[11px] text-[#9FB3C8]">
                            <span className="px-1.5 py-0.5 rounded bg-[#0D192E] border border-[#1E3A5F]">
                              {s.stack_config.mode === 'tiered'
                                ? `${s.stack_config.tiers.length} Stack Tiers`
                                : s.stack_config.mode === 'per_unit'
                                  ? `${(s.stack_config.base_chips / 1000).toFixed(0)}K + Bonus`
                                  : `${(s.stack_config.base_chips / 1000).toFixed(0)}K Flat`}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-[#0D192E] border border-[#1E3A5F]">
                              {s.tournament_config.blind_level_minutes}m BBA
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-[#0D192E] border border-[#1E3A5F] capitalize">
                              {d.qualification_period}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 pt-1 border-t border-[#1E3A5F]/60">
                          <SatinButton
                            variant="primary"
                            disabled={Boolean(launchingTemplateId) || featureDisabled}
                            onClick={() => handleOneClickLaunchTemplate(tpl.id)}
                            className="flex-1 py-1.5 px-2.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1"
                          >
                            {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
                            {isBusy ? 'Launching...' : '1-Click Launch'}
                          </SatinButton>
                          <SatinButton
                            variant="secondary"
                            disabled={Boolean(launchingTemplateId)}
                            onClick={() => handleCustomizeTemplate(tpl.id)}
                            className="py-1.5 px-2.5 rounded-lg text-xs font-semibold flex items-center gap-1"
                          >
                            <Sliders className="w-3.5 h-3.5" /> Customize
                          </SatinButton>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {venueTemplates.length > 0 && (
                  <div className="pt-3 border-t border-[#1E3A5F] space-y-2.5" data-testid="venue-templates-section">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-[#A9BDD1]">
                        Saved Club Presets ({venueTemplates.length})
                      </h3>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                      {venueTemplates.map((tpl) => {
                        const d =
                          tpl.defaults && typeof tpl.defaults === 'object'
                            ? tpl.defaults
                            : tpl.config && typeof tpl.config === 'object'
                              ? tpl.config
                              : {};
                        const s = normalizeFreerollSettings(d.settings || tpl.settings);
                        const prizePool = Number(d.prize_pool ?? tpl.prize_pool) || 0;
                        const presetTitle = tpl.name || tpl.template_name || 'Saved Club Preset';
                        const isBusy = launchingTemplateId === `venue:${tpl.id}`;
                        const isDeleting = deletingTemplateId === tpl.id;
                        return (
                          <div
                            key={tpl.id || presetTitle}
                            data-testid={`club-preset-card-${tpl.id || presetTitle}`}
                            className="rounded-xl bg-[#0D192E] border border-[#1054AE]/50 p-3.5 flex flex-col justify-between gap-3"
                          >
                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-[#1054AE]/25 text-[#F2F7FF] border border-[#1054AE]/50">
                                  {tpl.badge || 'CLUB PRESET'}
                                </span>
                                <span className="text-xs font-bold text-white">
                                  ${prizePool.toLocaleString()} GTD
                                </span>
                              </div>
                              <h4 className="text-sm font-bold text-white leading-snug">{presetTitle}</h4>
                              {(tpl.tagline || tpl.description) && (
                                <p className="text-xs text-[#A9BDD1] leading-relaxed line-clamp-2">
                                  {tpl.tagline || tpl.description}
                                </p>
                              )}
                              <div className="flex flex-wrap gap-1.5 pt-1 text-[11px] text-[#9FB3C8]">
                                <span className="px-1.5 py-0.5 rounded bg-[#0D192E] border border-[#1E3A5F]">
                                  {s.stack_config.mode === 'tiered'
                                    ? `${(s.stack_config.tiers || []).length} Stack Tiers`
                                    : `${Math.round((Number(s.stack_config.base_chips) || 15000) / 1000)}K Base`}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-[#0D192E] border border-[#1E3A5F]">
                                  {s.tournament_config.blind_level_minutes}m Blinds
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-[#0D192E] border border-[#1E3A5F] capitalize">
                                  {tpl.qualification_period || d.qualification_period || 'weekly'}
                                </span>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 pt-1 border-t border-[#1E3A5F]/60">
                              <SatinButton
                                variant="primary"
                                size="sm"
                                disabled={Boolean(launchingTemplateId) || featureDisabled}
                                onClick={() => handleOneClickLaunchVenueTemplate(tpl)}
                                className="flex-1 py-1.5 px-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1"
                              >
                                {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
                                {isBusy ? 'Launching...' : '1-Click Launch'}
                              </SatinButton>
                              <SatinButton
                                variant="secondary"
                                size="sm"
                                disabled={Boolean(launchingTemplateId)}
                                onClick={() => handleCustomizeVenueTemplate(tpl)}
                                className="py-1.5 px-2 rounded-lg text-xs font-semibold flex items-center gap-1"
                              >
                                <Sliders className="w-3.5 h-3.5" /> Customize
                              </SatinButton>
                              <SatinButton
                                variant="danger"
                                size="sm"
                                disabled={isDeleting}
                                onClick={() => handleDeleteVenueTemplate(tpl)}
                                aria-label={`Delete Template ${tpl.name}`}
                                className="p-1.5 rounded-lg text-xs font-semibold"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </SatinButton>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Search & New Free Roll Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 text-[#8FA6BE] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                aria-label="Search Free Rolls"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search Free Rolls By Name Or Qualification Type..."
                className="w-full pl-9 pr-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE] focus:border-[#2D53D3] focus:outline-none"
              />
            </div>
            {statFilter && (
              <SatinButton
                variant="secondary"
                onClick={() => setStatFilter(null)}
                className="px-3 py-2 rounded-lg text-xs font-semibold"
              >
                Clear Filter ({statFilter})
              </SatinButton>
            )}
            <SatinButton
              variant="primary"
              data-tour="fr-create"
              onClick={() => (editorOpen && !editingFreerollId ? setEditorOpen(false) : openCreateBlank())}
              className="flex items-center gap-2 px-4 py-2 font-semibold text-sm rounded-lg"
            >
              <Plus className="w-4 h-4" /> New Free Roll
            </SatinButton>
          </div>

          {/* Full 7-Section Freeroll Editor Modal / Drawer */}
          {editorOpen && (
            <FreerollEditorModal
              mode={editingFreerollId ? 'edit' : 'create'}
              editingId={editingFreerollId}
              referenceFreerollId={editingFreerollId || freerolls[0]?.id || null}
              form={form}
              setForm={setForm}
              venueTz={venueTz}
              submitting={submitting}
              onSave={handleSaveEditor}
              onSaveClubPreset={handleSaveVenueTemplate}
              clubPresets={venueTemplates}
              onApplyClubPreset={(tpl) => setForm(buildDraftFromVenueTemplate(tpl))}
              onClose={() => {
                setEditorOpen(false);
                setEditingFreerollId(null);
              }}
            />
          )}

          {/* Error & Loading States */}
          {loadError && <LoadError message={loadError} onRetry={() => fetchFreerolls()} />}

          {loading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="w-6 h-6 animate-spin text-[#F2F7FF]" />
            </div>
          ) : !loadError && filteredFreerolls.length === 0 ? (
            <div className="cmd-panel p-8 text-center space-y-2">
              <Gift className="w-10 h-10 text-[#8FA6BE] mx-auto" />
              <p className="text-sm text-[#9FB3C8]">
                {freerolls.length === 0
                  ? 'No Free Rolls Configured Yet. Launch Any Of The 5 Templates Above In One Click Or Tap "New Free Roll".'
                  : 'No Free Rolls Match Your Current Filter.'}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredFreerolls.map((fr) => {
                const isExpanded = expandedId === fr.id;
                const sc = STATUS_COLORS[fr.status] || STATUS_COLORS.upcoming;
                const settings = normalizeFreerollSettings(fr.settings);
                const frQuals = qualifications[fr.id] || [];
                const payoutRows = computePayoutBreakdown(Number(fr.prize_pool) || 0, settings.payout_config);
                const fundingLabel =
                  FUNDING_SOURCES.find((f) => f.value === settings.funding_source)?.label || 'Promo Fund';
                const noShowLabel =
                  NO_SHOW_POLICIES.find((n) => n.value === settings.registration_rules.no_show_policy)?.label ||
                  'Forfeit At Start';
                const pointsFormulaLabel =
                  POINTS_FORMULAS.find((p) => p.value === settings.points_config.formula)?.label || 'Points System';

                return (
                  <div key={fr.id} className="cmd-panel overflow-hidden">
                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      onClick={() => handleExpand(fr.id)}
                      className="w-full p-4 flex items-center gap-3 text-left hover:bg-[#132240] transition-colors"
                    >
                      <div className="w-10 h-10 rounded-xl bg-[#0C55C0]/15 flex items-center justify-center flex-shrink-0">
                        <img
                          alt=""
                          src={`${process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || ''}/images/commander/poker-tools/leagues-tab-freerolls.webp`}
                          width="36"
                          height="36"
                          className="rounded-lg"
                        />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-semibold text-white truncate">{fr.name}</p>
                          {settings.linked_tournament_id ? (
                            <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-[#2D53D3]/25 text-[#F2F7FF] border border-[#2D53D3]/50">
                              Tournament Linked
                            </span>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 mt-1 text-xs text-[#9FB3C8]">
                          <span className="flex items-center gap-1">
                            <Target className="w-3 h-3" /> {qualLabel(fr.qualification_type)}
                            {Number(fr.qualification_threshold) > 0 && fr.qualification_type !== 'open'
                              ? ` (${fr.qualification_threshold}${fr.qualification_type === 'cash_hours' ? ' hrs' : fr.qualification_type === 'tournament_points' ? ' pts' : ''})`
                              : ''}
                          </span>
                          <span className="flex items-center gap-1">
                            <Users className="w-3 h-3" /> {fr.qualified_count || 0} Qualified
                            {fr.checked_in_count > 0 ? ` · ${fr.checked_in_count} Checked In` : ''}
                          </span>
                          {Number(fr.prize_pool) > 0 && (
                            <span className="flex items-center gap-1 text-[#F2F7FF] font-semibold">
                              <DollarSign className="w-3 h-3" /> ${Number(fr.prize_pool).toLocaleString()}
                            </span>
                          )}
                          {fr.scheduled_date && (
                            <span className="flex items-center gap-1">
                              <Calendar className="w-3 h-3" /> {formatFreerollDate(fr.scheduled_date, venueTz)}
                            </span>
                          )}
                        </div>
                      </div>
                      <span className={`px-2 py-0.5 rounded text-xs font-semibold uppercase flex-shrink-0 ${sc.bg} ${sc.text}`}>
                        {fr.status}
                      </span>
                      {isExpanded ? (
                        <ChevronUp className="w-4 h-4 text-[#9FB3C8] flex-shrink-0" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-[#9FB3C8] flex-shrink-0" />
                      )}
                    </button>

                    {isExpanded && (
                      <div className="px-4 pb-4 pt-3 border-t border-[#1E3A5F] space-y-4">
                        {fr.description && <p className="text-sm text-[#A9BDD1] leading-relaxed">{fr.description}</p>}

                        {/* Structured Rule Cards */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          <div className="bg-[#0D192E] rounded-lg p-2.5 border border-[#1E3A5F]/60">
                            <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Starting Stack</p>
                            <p className="text-xs font-bold text-white mt-0.5">
                              {Number(settings.stack_config.base_chips).toLocaleString()} ({settings.stack_config.mode})
                            </p>
                            {settings.bonus_chips.early_bird_enabled && (
                              <p className="text-[11px] text-[#A9BDD1]">
                                +{Number(settings.bonus_chips.early_bird_chips).toLocaleString()} Early Bird
                              </p>
                            )}
                          </div>
                          <div className="bg-[#0D192E] rounded-lg p-2.5 border border-[#1E3A5F]/60">
                            <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Structure</p>
                            <p className="text-xs font-bold text-white mt-0.5 uppercase">
                              {settings.tournament_config.game_variant} · {settings.tournament_config.blind_level_minutes}m
                              {settings.tournament_config.big_blind_ante ? ' BBA' : ''}
                            </p>
                            <p className="text-[11px] text-[#A9BDD1] capitalize">
                              {settings.tournament_config.format}
                              {settings.tournament_config.bounty_amount > 0 ? ` · $${settings.tournament_config.bounty_amount} KO` : ''}
                            </p>
                          </div>
                          <div className="bg-[#0D192E] rounded-lg p-2.5 border border-[#1E3A5F]/60">
                            <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Funding & Prizes</p>
                            <p className="text-xs font-bold text-white mt-0.5">{fundingLabel}</p>
                            <p className="text-[11px] text-[#A9BDD1]">
                              {fr.max_qualifiers ? `Cap: ${fr.max_qualifiers} Seats` : 'Unlimited Seats'}
                            </p>
                          </div>
                          <div className="bg-[#0D192E] rounded-lg p-2.5 border border-[#1E3A5F]/60">
                            <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Late Reg & Alternates</p>
                            <p className="text-xs font-bold text-white mt-0.5">
                              {settings.registration_rules.late_reg_allowed
                                ? `Late Reg Thru Lvl ${settings.registration_rules.late_reg_levels}`
                                : 'No Late Registration'}
                            </p>
                            <p className="text-[11px] text-[#A9BDD1] truncate" title={noShowLabel}>
                              {settings.registration_rules.alternates_allowed
                                ? `Alts Thru Lvl ${settings.registration_rules.alternate_cutoff_level}`
                                : 'No Alternates'}
                            </p>
                          </div>
                        </div>

                        {/* Points System Summary when active */}
                        {['tournament_points', 'hybrid'].includes(fr.qualification_type) && (
                          <div className="p-3 rounded-lg bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#A9BDD1] space-y-1">
                            <p className="font-bold text-white flex items-center gap-1.5">
                              <Layers className="w-3.5 h-3.5" /> Points Engine: {pointsFormulaLabel}
                            </p>
                            <p>
                              Attendance +{settings.points_config.attendance_points} · On-Time +{settings.points_config.on_time_bonus_points} ·
                              FT +{settings.points_config.final_table_bonus_points} · KO +{settings.points_config.knockout_points} ·
                              Cash {settings.points_config.points_per_cash_hour} Pts/Hr
                              {settings.top_n_cutoff > 0 ? ` · Top ${settings.top_n_cutoff} Cutoff` : ''}
                            </p>
                          </div>
                        )}

                        {/* Official Rules Box */}
                        {fr.qualification_rules_text && (
                          <div className="p-3 rounded-lg bg-[#0D192E] border border-[#1E3A5F]/70 text-xs text-[#BDD0E2] leading-relaxed">
                            <span className="font-bold text-white flex items-center gap-1 mb-1">
                              <Shield className="w-3.5 h-3.5" /> Official Qualification & House Rules
                            </span>
                            {fr.qualification_rules_text}
                          </div>
                        )}

                        {/* Payout Table Preview */}
                        {payoutRows.length > 0 && Number(fr.prize_pool) > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[11px] font-bold uppercase text-[#9FB3C8] mr-1">Payouts:</span>
                            {payoutRows.slice(0, 9).map((p) => (
                              <span
                                key={p.place}
                                className="text-[11px] px-2 py-0.5 rounded bg-[#0D192E] border border-[#1E3A5F] text-[#F2F7FF]"
                              >
                                #{p.place}: ${p.amount.toLocaleString()}
                              </span>
                            ))}
                          </div>
                        )}

                        {/* Event-Day Operations, Readiness & ROI Command Panel */}
                        <FreerollOpsPanel
                          freeroll={fr}
                          rows={frQuals}
                          venueName={staff?.venue_name || 'Poker Room'}
                          onRefresh={async () => {
                            await fetchQualifications(fr.id, true);
                            await fetchFreerolls(undefined, { silent: true });
                          }}
                          onToast={showToast}
                          onOpenTv={(event) =>
                            window.open(
                              `/commander/displays/freerolls?freeroll_id=${encodeURIComponent(event.id)}`,
                              '_blank',
                              'noopener,noreferrer'
                            )
                          }
                          onSaveVenueTemplate={handleSaveVenueTemplate}
                          onRequestConfirm={requestConfirm}
                        />

                        {/* Action Bar */}
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#1E3A5F]">
                          <div className="flex flex-wrap items-center gap-2">
                            <SatinButton
                              variant="secondary"
                              onClick={() => openEditFreeroll(fr)}
                              className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                            >
                              <Edit2 className="w-3.5 h-3.5" /> Edit Rules
                            </SatinButton>
                            <SatinButton
                              variant="secondary"
                              disabled={syncingId === fr.id}
                              onClick={() => handleSyncClubData(fr.id)}
                              className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                            >
                              <RefreshCw className={`w-3.5 h-3.5 ${syncingId === fr.id ? 'animate-spin' : ''}`} />
                              {syncingId === fr.id ? 'Syncing...' : 'Sync Club Data'}
                            </SatinButton>
                            <SatinButton
                              variant="primary"
                              disabled={launchingTournamentId === fr.id}
                              onClick={() => handleLaunchTournament(fr)}
                              className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                            >
                              <Play className="w-3.5 h-3.5" />
                              {settings.linked_tournament_id
                                ? 'Open Tournament'
                                : launchingTournamentId === fr.id
                                  ? 'Launching...'
                                  : 'Launch Tournament'}
                            </SatinButton>
                            <SatinButton
                              variant="secondary"
                              onClick={() => handleDuplicateFreeroll(fr)}
                              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1"
                            >
                              <Copy className="w-3.5 h-3.5" /> Duplicate
                            </SatinButton>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <select
                              aria-label={`Change Status For ${fr.name}`}
                              disabled={statusBusyId === fr.id}
                              value={fr.status || 'upcoming'}
                              onChange={(e) => handleStatusChange(fr, e.target.value)}
                              className="px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-white"
                            >
                              {FREEROLL_STATUSES.map((st) => (
                                <option key={st.value} value={st.value}>
                                  {st.label}
                                </option>
                              ))}
                            </select>
                            <SatinButton
                              variant="secondary"
                              onClick={() => exportRosterCsv(fr, frQuals)}
                              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1"
                            >
                              <Download className="w-3.5 h-3.5" /> Export CSV
                            </SatinButton>
                            <button
                              type="button"
                              onClick={() => handleDeleteFreeroll(fr)}
                              aria-label={`Delete ${fr.name}`}
                              className="p-1.5 rounded-lg text-[#9FB3C8] hover:text-[#EF4444] hover:bg-[#EF4444]/10 border border-[#1E3A5F]"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {/* Podium Express Check-In & Hardware Card Wedge Scanner */}
                        <FreerollPodiumScanner
                          freeroll={fr}
                          rows={frQuals}
                          venueName={staff?.venue_name || 'Poker Room'}
                          onRefresh={async (id) => {
                            await fetchQualifications(id || fr.id, true);
                            await fetchFreerolls(undefined, { silent: true });
                          }}
                          onToast={showToast}
                        />

                        {/* Roster Section Header & Add Player */}
                        <div className="space-y-3 pt-1">
                          {offlineCacheBanner[fr.id] && (
                            <div
                              role="status"
                              data-testid="offline-roster-banner"
                              className="p-3 rounded-xl bg-[#132240] border border-[#1054AE]/60 flex flex-wrap items-center justify-between gap-2 text-xs text-[#F2F7FF]"
                            >
                              <div className="flex items-center gap-2">
                                <WifiOff className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                                <span>
                                  <strong>Offline Roster Cache Active</strong> - Showing {offlineCacheBanner[fr.id].count} Cached Players Saved Locally ({formatFreerollDate(offlineCacheBanner[fr.id].savedAt, venueTz)}).
                                </span>
                              </div>
                              <SatinButton
                                variant="secondary"
                                size="sm"
                                onClick={() => fetchQualifications(fr.id)}
                                className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
                              >
                                <RefreshCw className="w-3 h-3" /> Retry Live Sync
                              </SatinButton>
                            </div>
                          )}

                          <div className="flex items-center justify-between gap-2">
                            <p className="text-xs font-bold uppercase tracking-wider text-[#9FB3C8]">
                              Qualification & Check-In Roster ({frQuals.length})
                            </p>
                            <SatinButton
                              variant="secondary"
                              onClick={() => setShowAddPlayer(showAddPlayer === fr.id ? null : fr.id)}
                              className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                            >
                              <UserPlus className="w-3.5 h-3.5" /> Add Player
                            </SatinButton>
                          </div>

                          {showAddPlayer === fr.id && (
                            <div className="p-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5">
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <div className="relative">
                                  <input
                                    value={addPlayerForm.player_name}
                                    onChange={(e) =>
                                      setAddPlayerForm({ ...addPlayerForm, player_name: e.target.value, player_id: null })
                                    }
                                    placeholder="Search Member Or Type Player Name *"
                                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE]"
                                  />
                                  {memberSearching && (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#9FB3C8] absolute right-2.5 top-2.5" />
                                  )}
                                  {memberResults.length > 0 && (
                                    <div className="absolute z-20 left-0 right-0 mt-1 bg-[#0D192E] border border-[#1E3A5F] rounded-lg shadow-xl max-h-44 overflow-y-auto">
                                      {memberResults.map((m) => {
                                        const label = [m.first_name, m.last_name].filter(Boolean).join(' ') || m.email || 'Member';
                                        return (
                                          <button
                                            key={m.id}
                                            type="button"
                                            onClick={() => {
                                              setAddPlayerForm({
                                                ...addPlayerForm,
                                                player_id: m.user_id || null,
                                                player_name: label,
                                              });
                                              setMemberResults([]);
                                            }}
                                            className="w-full px-3 py-2 text-left text-xs text-white hover:bg-[#132240] flex items-center justify-between"
                                          >
                                            <span>{label}</span>
                                            <span className="text-[#9FB3C8]">{m.membership_tier || 'Member'}</span>
                                          </button>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>

                                <div className="grid grid-cols-2 gap-2">
                                  <input
                                    type="number"
                                    step="0.5"
                                    min="0"
                                    value={addPlayerForm.hours_logged}
                                    onChange={(e) => setAddPlayerForm({ ...addPlayerForm, hours_logged: e.target.value })}
                                    placeholder="Cash Hours"
                                    className="px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE]"
                                  />
                                  <input
                                    type="number"
                                    min="0"
                                    value={addPlayerForm.points_earned}
                                    onChange={(e) => setAddPlayerForm({ ...addPlayerForm, points_earned: e.target.value })}
                                    placeholder={fr.qualification_type === 'high_hand' ? 'Qualifying Hits' : 'Points Earned'}
                                    className="px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE]"
                                  />
                                </div>
                              </div>

                              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                <input
                                  value={addPlayerForm.custom_value}
                                  onChange={(e) => setAddPlayerForm({ ...addPlayerForm, custom_value: e.target.value })}
                                  placeholder="Custom Note / VIP Tier / High Hand"
                                  className="px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE]"
                                />
                                <input
                                  type="number"
                                  step="500"
                                  min="0"
                                  value={addPlayerForm.bonus_chips}
                                  onChange={(e) => setAddPlayerForm({ ...addPlayerForm, bonus_chips: e.target.value })}
                                  placeholder="Bonus Chips (Optional)"
                                  className="px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE]"
                                />
                                <input
                                  value={addPlayerForm.override_reason}
                                  onChange={(e) => setAddPlayerForm({ ...addPlayerForm, override_reason: e.target.value })}
                                  placeholder="Override Reason (Optional)"
                                  className="px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE]"
                                />
                              </div>

                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-4">
                                  <label className="flex items-center gap-2 text-xs text-[#A9BDD1] cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={addPlayerForm.manually_added}
                                      onChange={(e) => setAddPlayerForm({ ...addPlayerForm, manually_added: e.target.checked })}
                                    />
                                    Auto-Qualify (Staff Approval)
                                  </label>
                                  <label className="flex items-center gap-2 text-xs text-[#A9BDD1] cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={addPlayerForm.is_alternate}
                                      onChange={(e) => setAddPlayerForm({ ...addPlayerForm, is_alternate: e.target.checked })}
                                    />
                                    Seat As Alternate
                                  </label>
                                </div>
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setShowAddPlayer(null)}
                                    className="px-3 py-1.5 text-xs text-[#9FB3C8] border border-[#445E77] rounded-lg hover:bg-[#132240]"
                                  >
                                    Cancel
                                  </button>
                                  <SatinButton
                                    variant="primary"
                                    onClick={() => handleAddPlayer(fr.id)}
                                    className="px-4 py-1.5 text-xs font-semibold rounded-lg"
                                  >
                                    Add Player
                                  </SatinButton>
                                </div>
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
                            <FreerollRoster
                              key={fr.id}
                              event={fr}
                              rows={frQuals}
                              venueName={staff?.venue_name || 'Poker Room'}
                              onRefresh={(id) => fetchQualifications(id, true)}
                              onRemove={handleRemovePlayer}
                              onToast={showToast}
                            />
                          ) : (
                            <div className="p-4 text-center text-[#9FB3C8] text-sm bg-[#0D192E] rounded-lg">
                              No Players Tracked Yet. Click &ldquo;Sync Club Data&rdquo; To Import Qualifiers Or &ldquo;Add Player&rdquo; Manually.
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <StaffPinModal
        open={Boolean(pinModalFreerollId)}
        onClose={() => setPinModalFreerollId(null)}
        venueId={staff?.venue_id}
        title="Verify Manager PIN"
        subtitle="Manager Override Required To Add Freeroll Qualifier"
        purpose="override"
        requiredRoles={MANAGER_PIN_ROLES}
        roleErrorMessage="Manager PIN Required For Manual Freeroll Overrides"
        cachePin={false}
        onVerified={async (verifiedStaff, verifiedPin) => {
          const targetId = pinModalFreerollId;
          setPinModalFreerollId(null);
          if (targetId) {
            await executeAddPlayer(targetId, { manager_pin: verifiedPin || undefined });
          }
        }}
      />

      <ConfirmDialog />
    </CommanderLayout>
  );
}
