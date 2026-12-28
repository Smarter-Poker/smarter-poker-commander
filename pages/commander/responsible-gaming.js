/**
 * Responsible Gaming Manager
 * /commander/responsible-gaming
 * Staff view: fail-closed exclusion & spending limit checks, active venue registry,
 * manager lift/extend controls, and staff-assisted exclusion & limit enrollment.
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import CommanderMetricCard from '../../src/components/commander/shared/CommanderMetricCard';
import { useRouter } from 'next/router';
import Link from 'next/link';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Shield, Search, Loader2, RefreshCw, AlertTriangle, CheckCircle2, Clock, Ban, UserX, X, Plus,
  CalendarClock, Sliders, ExternalLink, RotateCcw, ShieldAlert, Radio, Send,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace, { CobaltSection } from '../../src/components/commander/shared/CobaltWorkspace';
import { useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import useDebounce from '../../src/hooks/useDebounce';
import { getStaffData, getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip, SatinDialog } from '../../src/components/commander/shared/Satin';
import ReportEmptyState from '../../src/components/commander/reports/ReportEmptyState';
import {
  apiData, asArray, asNumber, asObject, apiFailed, apiError, readJson
} from '../../src/lib/commander/apiShape';
import {
  HARDWARE_SCAN_EVENT,
  isDriverLicenseScan,
  isMemberCardScan,
} from '../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../src/lib/commander/scanFeedback';
import { isSarAuthorizedStaff } from '../../src/lib/commander/fincenSarAndOfac';

const LawfulErasureModal = dynamic(
  () => import('../../src/components/commander/modals/LawfulErasureModal'),
  { ssr: false }
);

const DURATION_PRESETS = [
  { label: '24 Hours', days: 1 },
  { label: '7 Days', days: 7 },
  { label: '30 Days', days: 30 },
  { label: '90 Days', days: 90 },
  { label: '1 Year', days: 365 },
  { label: 'Permanent', days: 0 }
];

const EXTEND_PRESETS = [
  { label: '+7 Days', days: 7 },
  { label: '+30 Days', days: 30 },
  { label: '+90 Days', days: 90 },
  { label: '+1 Year', days: 365 },
  { label: 'Make Permanent', days: 0 }
];

const EXCLUSION_TYPE_LABELS = {
  self: 'Self-Exclusion',
  cooling_off: 'Cooling-Off',
  venue_ban: 'Venue Ban'
};

const LIMIT_TYPE_LABELS = {
  daily: 'Daily Buy-In Limit',
  weekly: 'Weekly Buy-In Limit',
  monthly: 'Monthly Buy-In Limit',
  session: 'Session Buy-In Limit',
  loss: 'Daily Loss Limit',
  time: 'Daily Time Limit'
};

const COALITION_CATEGORY_OPTIONS = [
  { value: 'trespass', label: 'Trespass' },
  { value: 'angle_shooting', label: 'Angle Shooting' },
  { value: 'counterfeit_chips', label: 'Counterfeit Chips' },
  { value: 'collusion', label: 'Collusion Warning' },
  { value: 'other', label: 'Other Security Alert' }
];

const COALITION_CATEGORY_LABELS = {
  trespass: 'Trespass',
  angle_shooting: 'Angle Shooting',
  counterfeit_chips: 'Counterfeit Chips',
  collusion: 'Collusion Warning',
  other: 'Other Security Alert'
};

const COALITION_SEVERITY_OPTIONS = [
  { value: 'low', label: 'Low', color: '#F2F7FF', bg: 'rgba(16, 84, 174, 0.14)', border: 'rgba(16, 84, 174, 0.4)' },
  { value: 'medium', label: 'Medium', color: '#F2F7FF', bg: 'rgba(16, 84, 174, 0.14)', border: 'rgba(16, 84, 174, 0.4)' },
  { value: 'high', label: 'High', color: '#F2F7FF', bg: 'rgba(16, 84, 174, 0.16)', border: 'rgba(16, 84, 174, 0.45)' },
  { value: 'critical', label: 'Critical', color: '#EF4444', bg: 'rgba(239, 68, 68, 0.16)', border: 'rgba(239, 68, 68, 0.45)' }
];

function extractErrorText(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

function formatDateLabel(iso) {
  if (!iso) return 'Permanent';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Unknown Date';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatCountdown(iso, status) {
  if (status === 'lifted') return 'Lifted';
  if (status === 'expired') return 'Expired';
  if (!iso) return 'Permanent';
  const diffMs = new Date(iso).getTime() - Date.now();
  if (!Number.isFinite(diffMs) || diffMs <= 0) return 'Expired';
  const totalHours = Math.ceil(diffMs / (1000 * 60 * 60));
  if (totalHours < 24) return `${totalHours}h Remaining`;
  const days = Math.ceil(totalHours / 24);
  return `${days}d Remaining`;
}

export default function ResponsibleGaming() {
  useEffect(() => { busEmit.sessionStart('commander-responsible-gaming'); }, []);
  const router = useRouter();

  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [activeTab, setActiveTab] = useState('check');

  // Registry + KPIs
  const [exclusions, setExclusions] = useState([]);
  const [noteTaggedExcludedMembers, setNoteTaggedExcludedMembers] = useState([]);
  const [summary, setSummary] = useState({
    total_members: 0,
    active_exclusions: 0,
    active_self_exclusions: 0,
    active_venue_bans: 0,
    expired_count: 0,
    lifted_count: 0
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [registryFilter, setRegistryFilter] = useState('active');
  const [registrySearch, setRegistrySearch] = useState('');

  // Status Check Search
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearchQuery = useDebounce(searchQuery, 300);
  const [searchResult, setSearchResult] = useState(null);
  const [searching, setSearching] = useState(false);

  // Enroll & Limits Member Picker
  const [enrollQuery, setEnrollQuery] = useState('');
  const debouncedEnrollQuery = useDebounce(enrollQuery, 250);
  const [enrollMatches, setEnrollMatches] = useState([]);
  const [enrollSearching, setEnrollSearching] = useState(false);
  const [selectedMember, setSelectedMember] = useState(null);

  // Exclusion Enrollment Form
  const [exclusionForm, setExclusionForm] = useState({
    exclusion_type: 'self',
    scope: 'venue',
    duration_days: 30,
    reason: ''
  });
  const [submittingExclusion, setSubmittingExclusion] = useState(false);

  // Limits Form
  const [limitsLoading, setLimitsLoading] = useState(false);
  const [limitsLoadError, setLimitsLoadError] = useState('');
  const limitsRequest = useRef(0);
  const [savingLimits, setSavingLimits] = useState(false);
  const [limitsForm, setLimitsForm] = useState({
    daily_limit: '',
    weekly_limit: '',
    monthly_limit: '',
    session_limit: '',
    loss_limit: '',
    time_limit_hours: '',
    enabled: true
  });

  // Manager Action Modals (Extend / Lift)
  const [extendTarget, setExtendTarget] = useState(null);
  const [extendDays, setExtendDays] = useState(30);
  const [liftTarget, setLiftTarget] = useState(null);
  const [erasureTarget, setErasureTarget] = useState(null);
  const [mutatingId, setMutatingId] = useState(null);
  const enrollingRef = useRef(false);
  const savingLimitsRef = useRef(false);
  const mutatingRef = useRef(false);
  const coalitionTogglingRef = useRef(false);
  const coalitionBroadcastingRef = useRef(false);

  // Toast
  const [toast, setToast] = useState(null);

  // Sister-Venue Coalition Alerts state
  const [coalitionOptedIn, setCoalitionOptedIn] = useState(false);
  const [coalitionGroupLabel, setCoalitionGroupLabel] = useState('');
  const [coalitionSisterCount, setCoalitionSisterCount] = useState(0);
  const [coalitionAlerts, setCoalitionAlerts] = useState([]);
  const [coalitionLoading, setCoalitionLoading] = useState(false);
  const [coalitionError, setCoalitionError] = useState('');
  const [coalitionToggling, setCoalitionToggling] = useState(false);
  const [coalitionBroadcasting, setCoalitionBroadcasting] = useState(false);
  const [coalitionForm, setCoalitionForm] = useState({
    category: 'trespass',
    severity: 'high',
    summary: ''
  });

  const isSuperAdmin = Boolean(staff && ['super_admin', 'platform_admin'].includes(String(staff.role || '').toLowerCase()));
  const isManager = Boolean(staff && ['owner', 'manager', 'admin', 'super_admin', 'platform_admin'].includes(String(staff.role || '').toLowerCase()));
  const isOwner = Boolean(staff && String(staff.role || '').trim().toLowerCase() === 'owner');
  const canOpenSarVault = Boolean(staff && (['owner', 'manager'].includes(String(staff.role || '').trim().toLowerCase()) || isSuperAdmin));

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  // Auth guard & venue resolution
  useEffect(() => {
    const rawSession = getStaffSession();
    const staffData = getStaffData();
    if (!rawSession || !staffData?.venue_id) {
      router.push('/commander/login').catch((e) => console.warn('[RG] Redirect warning:', e?.message || e));
      return;
    }
    setStaff(staffData);
    setVenueId(staffData.venue_id);
  }, [router]);

  // Load venue exclusions registry + real KPIs
  const fetchRegistry = useCallback(async (signal) => {
    if (!venueId) return;
    setLoading(true);
    setLoadError(null);
    try {
      const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
      const managerCanReadSelfExclusion = Boolean(
        staff && ['owner', 'manager', 'admin', 'super_admin', 'platform_admin'].includes(String(staff.role || '').toLowerCase())
      );
      const [res, selfExclRes] = await Promise.all([
        commanderFetch(
          `/api/commander/responsible-gaming/exclusion?venue_id=${encodeURIComponent(venueId)}&status=all`,
          fetchOpts
        ),
        managerCanReadSelfExclusion
          ? commanderFetch(
              `/api/commander/compliance/self-exclusion?venue_id=${encodeURIComponent(venueId)}`,
              fetchOpts
            ).catch(() => null)
          : Promise.resolve(null),
      ]);
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setLoadError(apiError(res, json, 'Responsible Gaming Registry'));
        return;
      }
      if (selfExclRes && selfExclRes.ok) {
        const selfExclJson = await readJson(selfExclRes);
        if (!apiFailed(selfExclRes, selfExclJson)) {
          setNoteTaggedExcludedMembers(asArray(apiData(selfExclJson).excluded_members));
        }
      } else if (!managerCanReadSelfExclusion) {
        setNoteTaggedExcludedMembers([]);
      }
      const data = apiData(json);
      setExclusions(asArray(data.exclusions));
      const sum = asObject(data.summary);
      setSummary({
        total_members: asNumber(sum.total_members, 0),
        active_exclusions: asNumber(sum.active_exclusions, 0),
        active_self_exclusions: asNumber(sum.active_self_exclusions, 0),
        active_venue_bans: asNumber(sum.active_venue_bans, 0),
        expired_count: asNumber(sum.expired_count, 0),
        lifted_count: asNumber(sum.lifted_count, 0)
      });
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setLoadError('Could Not Load Responsible Gaming Registry');
    } finally {
      if (!(signal instanceof AbortSignal && signal.aborted)) setLoading(false);
    }
  }, [venueId, staff]);

  const fetchCoalitionAlerts = useCallback(async (signal) => {
    if (!venueId) return;
    setCoalitionLoading(true);
    try {
      const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch(
        `/api/commander/responsible-gaming/coalition-alerts?venue_id=${encodeURIComponent(venueId)}`,
        fetchOpts
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setCoalitionError(apiError(res, json, 'Sister-Venue Coalition Alerts'));
        return;
      }
      const data = apiData(json);
      setCoalitionOptedIn(Boolean(data.opted_in));
      setCoalitionGroupLabel(String(data.operator_group_label || 'Operator Coalition Group'));
      setCoalitionSisterCount(asNumber(data.sister_venue_count, 0));
      setCoalitionAlerts(asArray(data.alerts));
      setCoalitionError('');
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setCoalitionError('Could Not Load Sister-Venue Coalition Alerts');
    } finally {
      if (!signal?.aborted) setCoalitionLoading(false);
    }
  }, [venueId, staff]);

  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    fetchRegistry(controller.signal);
    fetchCoalitionAlerts(controller.signal);
    return () => controller.abort();
  }, [venueId, fetchRegistry, fetchCoalitionAlerts]);

  useCommanderSync(venueId || '', () => {
    fetchRegistry();
    fetchCoalitionAlerts();
  }, { entities: ['members', 'settings'] });

  const handleToggleCoalitionOptIn = async () => {
    if (!venueId || coalitionToggling || coalitionTogglingRef.current) return;
    coalitionTogglingRef.current = true;
    setCoalitionToggling(true);
    try {
      const nextOptedIn = !coalitionOptedIn;
      const res = await commanderFetch('/api/commander/responsible-gaming/coalition-alerts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'toggle_opt_in',
          opted_in: nextOptedIn
        })
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', text: extractErrorText(json, 'Could Not Update Coalition Opt-In') });
        return;
      }
      const data = apiData(json);
      setCoalitionOptedIn(Boolean(data.opted_in));
      setCoalitionGroupLabel(String(data.operator_group_label || coalitionGroupLabel));
      setCoalitionSisterCount(asNumber(data.sister_venue_count, 0));
      setCoalitionAlerts(asArray(data.alerts));
      setToast({
        type: 'success',
        text: data.opted_in ? 'Sister-Venue Coalition Alerts Enabled' : 'Sister-Venue Coalition Alerts Disabled'
      });
    } catch {
      setToast({ type: 'error', text: 'Network Error Updating Coalition Opt-In' });
    } finally {
      coalitionTogglingRef.current = false;
      setCoalitionToggling(false);
    }
  };

  const handleBroadcastCoalitionAlert = async (e) => {
    e.preventDefault();
    if (!venueId || coalitionBroadcasting || coalitionBroadcastingRef.current) return;
    const trimmedSummary = String(coalitionForm.summary || '').trim();
    if (trimmedSummary.length < 5) {
      setToast({ type: 'error', text: 'Enter A Non-Empty Alert Summary Before Broadcasting' });
      return;
    }
    coalitionBroadcastingRef.current = true;
    setCoalitionBroadcasting(true);
    try {
      const res = await commanderFetch('/api/commander/responsible-gaming/coalition-alerts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'broadcast_alert',
          category: coalitionForm.category,
          severity: coalitionForm.severity,
          summary: trimmedSummary
        })
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', text: extractErrorText(json, 'Failed To Broadcast Coalition Alert') });
        return;
      }
      const data = apiData(json);
      setCoalitionAlerts(asArray(data.alerts));
      setCoalitionSisterCount(asNumber(data.sister_venue_count, coalitionSisterCount));
      setCoalitionForm((prev) => ({ ...prev, summary: '' }));
      setToast({ type: 'success', text: 'Coalition Security Alert Broadcasted' });
    } catch {
      setToast({ type: 'error', text: 'Network Error Broadcasting Coalition Alert' });
    } finally {
      coalitionBroadcastingRef.current = false;
      setCoalitionBroadcasting(false);
    }
  };

  // Fail-closed player status check
  const checkSinglePlayer = useCallback(async (player) => {
    const lookupId = player.user_id || player.id;
    try {
      const checkRes = await commanderFetch(
        `/api/commander/responsible-gaming/check/${encodeURIComponent(lookupId)}?venue_id=${encodeURIComponent(venueId)}`
      );
      const checkJson = await readJson(checkRes);
      if (apiFailed(checkRes, checkJson)) {
        return {
          ...player,
          check_failed: true,
          check_error: extractErrorText(checkJson, 'Verification Service Unavailable'),
          is_excluded: false,
          limit_reached: false,
          can_play: false,
          checkData: null
        };
      }
      const data = apiData(checkJson);
      const isExcluded = Boolean(data.is_excluded || data.is_venue_banned);
      const limitReached = Boolean(data.limit_reached);
      const canPlay = data.can_play === true && !isExcluded && !limitReached;
      return {
        ...player,
        check_failed: false,
        check_error: null,
        is_excluded: isExcluded,
        is_venue_banned: Boolean(data.is_venue_banned),
        limit_reached: limitReached,
        limit_type: data.limit_type || null,
        can_play: canPlay,
        exclusion: asObject(data.exclusion),
        has_exclusion_record: Boolean(data.exclusion),
        spending: asObject(data.spending),
        limits: data.limits ? asObject(data.limits) : null,
        checkData: data
      };
    } catch {
      // RG-P0-2: NEVER fail open on network/API errors!
      return {
        ...player,
        check_failed: true,
        check_error: 'Network Error During Compliance Verification',
        is_excluded: false,
        limit_reached: false,
        can_play: false,
        checkData: null
      };
    }
  }, [venueId, staff]);

  const executeSearch = useCallback(async (query) => {
    const trimmed = String(query || '').trim();
    if (!trimmed || !venueId) return;
    setSearching(true);
    setSearchResult(null);
    try {
      const res = await commanderFetch(
        `/api/commander/members/search?q=${encodeURIComponent(trimmed)}&venue_id=${encodeURIComponent(venueId)}`
      );
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setSearchResult({
          found: false,
          error: true,
          errorMessage: extractErrorText(json, 'Member Search Failed'),
          query: trimmed
        });
        return;
      }

      const dataObj = apiData(json);
      const rawPlayers = Array.isArray(json?.data)
        ? json.data
        : asArray(dataObj.members).length > 0
          ? asArray(dataObj.members)
          : asArray(json?.members);
      const players = rawPlayers.filter((m) => m && !String(m.id || '').startsWith('wl-'));

      if (players.length === 0) {
        setSearchResult({ found: false, error: false, query: trimmed });
        return;
      }

      const checkedPlayers = await Promise.all(
        players.slice(0, 6).map((player) => checkSinglePlayer(player))
      );
      setSearchResult({ found: true, error: false, query: trimmed, players: checkedPlayers });
    } catch {
      setSearchResult({
        found: false,
        error: true,
        errorMessage: 'Unable To Reach Compliance Verification Server',
        query: trimmed
      });
    } finally {
      setSearching(false);
    }
  }, [venueId, checkSinglePlayer]);

  const skipNextDebounceRef = useRef(false);
  const checkSinglePlayerRef = useRef(checkSinglePlayer);
  checkSinglePlayerRef.current = checkSinglePlayer;

  useEffect(() => {
    if (skipNextDebounceRef.current) {
      skipNextDebounceRef.current = false;
      return;
    }
    if (debouncedSearchQuery && debouncedSearchQuery.trim()) {
      executeSearch(debouncedSearchQuery);
    } else {
      setSearchResult(null);
    }
  }, [debouncedSearchQuery, executeSearch]);

  const retrySingleCheck = async (index) => {
    if (!searchResult?.players?.[index]) return;
    const target = searchResult.players[index];
    const updated = await checkSinglePlayer(target);
    setSearchResult((prev) => {
      if (!prev || !Array.isArray(prev.players)) return prev;
      const next = [...prev.players];
      next[index] = updated;
      return { ...prev, players: next };
    });
  };

  // Member search for Enroll & Limits tab
  useEffect(() => {
    if (!venueId || activeTab !== 'enroll') return;
    let active = true;
    const run = async () => {
      setEnrollSearching(true);
      try {
        const q = debouncedEnrollQuery.trim();
        const url = `/api/commander/members/search?q=${encodeURIComponent(q)}&venue_id=${encodeURIComponent(venueId)}&limit=10`;
        const res = await commanderFetch(url);
        const json = await readJson(res);
        if (!active || apiFailed(res, json)) return;
        const dataObj = apiData(json);
        const rawList = Array.isArray(json?.data)
          ? json.data
          : asArray(dataObj.members).length > 0
            ? asArray(dataObj.members)
            : asArray(json?.members);
        setEnrollMatches(rawList.filter((m) => m && !String(m.id || '').startsWith('wl-')));
      } catch {
        if (active) setEnrollMatches([]);
      } finally {
        if (active) setEnrollSearching(false);
      }
    };
    run();
    return () => { active = false; };
  }, [venueId, activeTab, debouncedEnrollQuery]);

  // Load spending limits when a member is selected for Enroll & Limits
  const loadMemberLimits = useCallback(async (member) => {
    if (!member || !venueId) return;
    // Only the latest selection may fill the form: a slow answer for the
    // previous member used to land in the next member's limits.
    const request = ++limitsRequest.current;
    setLimitsLoading(true);
    setLimitsLoadError('');
    try {
      const targetId = member.user_id || member.id;
      const res = await commanderFetch(
        `/api/commander/responsible-gaming/limits?player_id=${encodeURIComponent(targetId)}&venue_id=${encodeURIComponent(venueId)}`
      );
      const json = await readJson(res);
      if (request !== limitsRequest.current) return;
      if (!apiFailed(res, json)) {
        const lim = asObject(apiData(json).limits);
        setLimitsForm({
          daily_limit: lim.daily_limit ?? '',
          weekly_limit: lim.weekly_limit ?? '',
          monthly_limit: lim.monthly_limit ?? '',
          session_limit: lim.session_limit ?? '',
          loss_limit: lim.loss_limit ?? '',
          time_limit_hours: lim.time_limit_hours ?? '',
          enabled: lim.enabled !== false
        });
      } else {
        // Saving a blank form over limits that could not be read would erase them.
        setLimitsLoadError(apiError(res, json, 'Current Limits'));
      }
    } catch {
      if (request === limitsRequest.current) setLimitsLoadError('Could Not Load Current Limits');
    } finally {
      if (request === limitsRequest.current) setLimitsLoading(false);
    }
  }, [venueId, staff]);

  const selectMemberForEnrollment = (member) => {
    setSelectedMember(member);
    setLimitsForm({
      daily_limit: '',
      weekly_limit: '',
      monthly_limit: '',
      session_limit: '',
      loss_limit: '',
      time_limit_hours: '',
      enabled: true
    });
    loadMemberLimits(member);
  };

  const openEnrollForPlayer = (player) => {
    selectMemberForEnrollment(player);
    setActiveTab('enroll');
  };

  // Support deep-link ?player_id= from Incidents RG escalation button
  const deepLinkDoneRef = useRef('');
  useEffect(() => {
    if (!router.isReady || !venueId) return;
    const rawPid = Array.isArray(router.query.player_id) ? router.query.player_id[0] : router.query.player_id;
    const pid = String(rawPid || '').trim();
    if (!pid || deepLinkDoneRef.current === pid) return;
    deepLinkDoneRef.current = pid;
    commanderFetch(`/api/commander/members/${encodeURIComponent(pid)}`)
      .then((r) => readJson(r).then((j) => ({ ok: r.ok, j })))
      .then(({ ok, j }) => {
        const m = apiData(j).member;
        if (ok && m?.id) {
          selectMemberForEnrollment(m);
          setActiveTab('enroll');
        }
      })
      .catch(() => {});
  }, [router.isReady, router.query.player_id, venueId]);

  // Hardware QR & Driver License PDF417 scan -> instant Status Check OR Enrollment selection
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const selectMemberForEnrollmentRef = useRef(selectMemberForEnrollment);
  selectMemberForEnrollmentRef.current = selectMemberForEnrollment;
  const executeSearchRef = useRef(executeSearch);
  executeSearchRef.current = executeSearch;

  useEffect(() => {
    if (!venueId) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isMemberCardScan(parsed) && !isDriverLicenseScan(parsed)) return;
      event.preventDefault();
      try {
        let member = null;
        let scanStatus = 200;
        let scanErrMsg = '';
        let scanCode = '';
        if (isDriverLicenseScan(parsed)) {
          const { parseAamva } = await import('../../vendor/commander-shared/src/lib/idscan/aamva.mjs');
          const rec = parseAamva(parsed.raw);
          const idNum = String(rec?.fields?.id_number || '').trim().toLowerCase();
          const first = String(rec?.fields?.first_name || '').trim().toLowerCase();
          const last = String(rec?.fields?.last_name || '').trim().toLowerCase();
          const term = String(rec?.fields?.id_number || `${rec?.fields?.first_name || ''} ${rec?.fields?.last_name || ''}`).trim();
          if (term) {
            const res = await commanderFetch(`/api/commander/members?venue_id=${encodeURIComponent(venueId)}&search=${encodeURIComponent(term)}&limit=10`);
            const json = await readJson(res);
            const rows = asArray(apiData(json).members);
            // Match strictly by id_number or exact first + last name (never blind rows[0])
            member = rows.find((m) =>
              (idNum && m.id_number && String(m.id_number).trim().toLowerCase() === idNum) ||
              (first && last &&
                String(m.first_name || '').trim().toLowerCase() === first &&
                String(m.last_name || '').trim().toLowerCase() === last)
            ) || null;
          }
        } else {
          const code = parsed.code || parsed.raw;
          const res = await commanderFetch('/api/commander/members/scan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ qr_code: code, venue_id: venueId, record_visit: false }),
          });
          scanStatus = res.status;
          const json = await readJson(res);
          scanCode = String(json?.code || '').toUpperCase();
          scanErrMsg =
            (typeof json?.error === 'string' && json.error.trim()) ||
            (json?.error && typeof json.error.message === 'string' && json.error.message.trim()) ||
            '';
          member = apiData(json).member || null;
        }
        if (!member?.id) {
          playScanTone('error');
          setToast({ type: 'error', text: scanErrMsg || 'Member Not Found For Responsible Gaming Check' });
          return;
        }
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member';
        const isScanRestricted = scanStatus === 403 || ['SELF_EXCLUDED', 'MEMBER_BANNED', 'MEMBER_SUSPENDED'].includes(scanCode);
        recordScanTelemetry({
          venueId,
          eventType: 'rg_qr_scan',
          message: `Responsible Gaming QR Scan: ${fullName}`,
          memberId: member.id,
        });
        if (activeTabRef.current === 'enroll') {
          playScanTone(isScanRestricted ? 'error' : 'success');
          selectMemberForEnrollmentRef.current?.(member);
          setToast({
            type: isScanRestricted ? 'error' : 'success',
            text: isScanRestricted
              ? (scanErrMsg || `ALERT: ${fullName} Is Restricted / Excluded`)
              : `Loaded ${fullName} For Exclusion Or Spending Limits`,
          });
        } else {
          setActiveTab('check');
          skipNextDebounceRef.current = true;
          setSearchQuery(fullName);
          const checked = await checkSinglePlayerRef.current?.(member);
          const isAlert = isScanRestricted || Boolean(checked?.is_excluded || checked?.is_venue_banned || checked?.can_play === false);
          playScanTone(isAlert ? 'error' : 'success');
          if (checked) {
            setSearchResult({ found: true, players: [checked], query: fullName });
          }
          setToast({
            type: isAlert ? 'error' : 'success',
            text: isAlert
              ? (scanErrMsg || `ALERT: ${fullName} Is Excluded Or Banned - Do Not Seat`)
              : `Clear: ${fullName} Passed Responsible Gaming Check`,
          });
        }
      } catch {
        playScanTone('error');
        setToast({ type: 'error', text: 'Could Not Verify Member For Responsible Gaming' });
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [venueId, staff]);

  // Submit Staff-Assisted Exclusion
  const handleEnrollExclusion = async (e) => {
    e.preventDefault();
    if (!selectedMember || !venueId || submittingExclusion || enrollingRef.current) return;
    enrollingRef.current = true;
    setSubmittingExclusion(true);
    try {
      const res = await commanderFetch('/api/commander/responsible-gaming/exclusion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          staff_assisted: true,
          venue_id: venueId,
          member_id: selectedMember.id,
          player_id: selectedMember.user_id || selectedMember.id,
          exclusion_type: exclusionForm.exclusion_type,
          scope: exclusionForm.scope,
          duration_days: exclusionForm.duration_days,
          reason: exclusionForm.reason
        })
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', text: extractErrorText(json, 'Failed To Enroll Exclusion') });
        return;
      }
      setToast({ type: 'success', text: 'Exclusion Recorded Successfully' });
      setExclusionForm({ exclusion_type: 'self', scope: 'venue', duration_days: 30, reason: '' });
      fetchRegistry();
      if (searchQuery.trim()) executeSearch(searchQuery);
      setActiveTab('registry');
    } catch {
      setToast({ type: 'error', text: 'Network Error While Recording Exclusion' });
    } finally {
      enrollingRef.current = false;
      setSubmittingExclusion(false);
    }
  };

  // Submit Staff-Assisted Spending Limits
  const handleSaveLimits = async (e) => {
    e.preventDefault();
    if (!selectedMember || !venueId || limitsLoading || limitsLoadError) return;
    if (savingLimits || savingLimitsRef.current) return;
    savingLimitsRef.current = true;
    setSavingLimits(true);
    try {
      const res = await commanderFetch('/api/commander/responsible-gaming/limits', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          member_id: selectedMember.id,
          player_id: selectedMember.user_id || selectedMember.id,
          daily_limit: limitsForm.daily_limit === '' ? null : Number(limitsForm.daily_limit),
          weekly_limit: limitsForm.weekly_limit === '' ? null : Number(limitsForm.weekly_limit),
          monthly_limit: limitsForm.monthly_limit === '' ? null : Number(limitsForm.monthly_limit),
          session_limit: limitsForm.session_limit === '' ? null : Number(limitsForm.session_limit),
          loss_limit: limitsForm.loss_limit === '' ? null : Number(limitsForm.loss_limit),
          time_limit_hours: limitsForm.time_limit_hours === '' ? null : Number(limitsForm.time_limit_hours),
          enabled: limitsForm.enabled
        })
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', text: extractErrorText(json, 'Failed To Save Spending Limits') });
        return;
      }
      setToast({ type: 'success', text: 'Spending Limits Updated Successfully' });
      if (searchQuery.trim()) executeSearch(searchQuery);
    } catch {
      setToast({ type: 'error', text: 'Network Error While Saving Limits' });
    } finally {
      savingLimitsRef.current = false;
      setSavingLimits(false);
    }
  };

  // Manager Lift Exclusion
  const handleConfirmLift = async () => {
    if (!liftTarget || mutatingRef.current) return;
    mutatingRef.current = true;
    setMutatingId(liftTarget.id);
    try {
      const res = await commanderFetch('/api/commander/responsible-gaming/exclusion', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          exclusion_id: liftTarget.id,
          member_id: liftTarget.member_id || null,
          action: 'lift'
        })
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', text: extractErrorText(json, 'Could Not Lift Exclusion') });
        return;
      }
      setToast({ type: 'success', text: 'Exclusion Lifted Successfully' });
      setLiftTarget(null);
      fetchRegistry();
      if (searchQuery.trim()) executeSearch(searchQuery);
    } catch {
      setToast({ type: 'error', text: 'Network Error While Lifting Exclusion' });
    } finally {
      mutatingRef.current = false;
      setMutatingId(null);
    }
  };

  // Manager Extend Exclusion
  const handleConfirmExtend = async () => {
    if (!extendTarget || mutatingRef.current) return;
    mutatingRef.current = true;
    setMutatingId(extendTarget.id);
    try {
      const res = await commanderFetch('/api/commander/responsible-gaming/exclusion', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          exclusion_id: extendTarget.id,
          action: 'extend',
          extend_days: extendDays
        })
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', text: extractErrorText(json, 'Could Not Extend Exclusion') });
        return;
      }
      setToast({ type: 'success', text: 'Exclusion Extended Successfully' });
      setExtendTarget(null);
      fetchRegistry();
      if (searchQuery.trim()) executeSearch(searchQuery);
    } catch {
      setToast({ type: 'error', text: 'Network Error While Extending Exclusion' });
    } finally {
      mutatingRef.current = false;
      setMutatingId(null);
    }
  };

  const filteredRegistry = useMemo(() => {
    const q = registrySearch.trim().toLowerCase();
    return exclusions.filter((item) => {
      if (registryFilter !== 'all' && item.computed_status !== registryFilter) return false;
      if (!q) return true;
      const hay = [
        item.player_name,
        item.member_number,
        item.exclusion_type,
        item.reason,
        item.scope
      ].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(q);
    });
  }, [exclusions, registryFilter, registrySearch]);

  const memberDisplayName = (m) => {
    if (!m) return 'Unknown Player';
    return m.name || `${m.first_name || ''} ${m.last_name || ''}`.trim() || 'Unknown Player';
  };

  return (
    <CommanderLayout title="Responsible Gaming" backHref="/commander/dashboard?card=reports">
      <CobaltWorkspace section="reports">
      <SEOHead
        title="Commander - Responsible Gaming"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title="Responsible Gaming"
          summary="Player Protection And Compliance. Verify Exclusion And Spending Limit Status Before Seating; Self-Excluded Players Must Not Be Allowed To Play."
          status={loading ? 'Syncing Registry...' : `${summary.active_exclusions} Active ${Number(summary.active_exclusions) === 1 ? 'Exclusion' : 'Exclusions'}`}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          {canOpenSarVault && (
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => router.push('/commander/sar-vault')}
              data-testid="rg-confidential-sar-vault-link"
              className="min-h-[44px] px-3.5 text-sm font-semibold inline-flex items-center gap-1.5"
            >
              <ShieldAlert className="w-4 h-4" aria-hidden="true" />
              Confidential SAR Vault
            </SatinButton>
          )}
          <SatinButton
            variant="primary"
            size="sm"
            onClick={() => setActiveTab('enroll')}
            className="min-h-[44px] px-3.5 text-sm font-semibold inline-flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            Enroll Exclusion Or Limit
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => { fetchRegistry(); fetchCoalitionAlerts(); }}
            className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
            aria-label="Refresh Registry"
          >
            <RefreshCw className={`w-5 h-5 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </SatinButton>
        </PageBar>

        <div className="max-w-5xl mx-auto px-4 py-4 space-y-4">
          {loadError ? (
            <LoadError message={loadError} onRetry={() => fetchRegistry()} />
          ) : (
            <>
              {/* Compliance Banner */}
              <div className="bg-[#0C55C0]/10 border border-[#1054AE]/30 rounded-2xl p-4 flex items-start gap-3">
                <Shield className="w-5 h-5 text-[#F2F7FF] mt-0.5 shrink-0" />
                <div>
                  <p className="text-sm text-white font-semibold">Fail-Closed Player Safety Enforcement</p>
                  <p className="text-xs text-[#BDD0E2] mt-1">
                    Always Verify Player Exclusion And Spending Limits Before Seating. If Verification Fails, Never Seat Until Management Manually Confirms Clearance.
                  </p>
                </div>
              </div>

              {/* KPI Summary Strip */}
              <section aria-label="Registry Summary" className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {[
                  { label: 'Total Members', value: summary.total_members },
                  { label: 'Active Exclusions', value: summary.active_exclusions, color: summary.active_exclusions > 0 ? '#EF4444' : undefined },
                  { label: 'Venue Bans', value: summary.active_venue_bans, color: summary.active_venue_bans > 0 ? '#F2F7FF' : undefined },
                  { label: 'Expired Or Lifted', value: summary.expired_count + summary.lifted_count },
                ].map((kpi) => (
                  <CommanderMetricCard
                    key={kpi.label}
                    className="p-4 text-2xl"
                    label={kpi.label}
                    color={kpi.color}
                    value={loading ? <Loader2 className="w-5 h-5 animate-spin mx-auto text-[#F2F7FF]" /> : kpi.value}
                  />
                ))}
              </section>

              {/* Navigation Tabs */}
              <div className="flex flex-wrap gap-2 border-b border-[#445E77]/60 pb-2" role="tablist" aria-label="Responsible Gaming Sections">
                {[
                  { id: 'check', label: 'Status Check', icon: Search },
                  { id: 'registry', label: `Active Registry (${summary.active_exclusions})`, icon: Ban },
                  { id: 'enroll', label: 'Enroll & Limits', icon: Sliders }
                ].map((tab) => {
                  const Icon = tab.icon;
                  const active = activeTab === tab.id;
                  return (
                    <SatinButton
                      key={tab.id}
                      variant={active ? 'primary' : 'secondary'}
                      role="tab"
                      aria-selected={active}
                      onClick={() => setActiveTab(tab.id)}
                      className="min-h-[44px] px-4 text-sm font-semibold inline-flex items-center gap-2"
                    >
                      <Icon className="w-4 h-4" aria-hidden="true" />
                      {tab.label}
                    </SatinButton>
                  );
                })}
              </div>

              {/* TAB 1: PLAYER STATUS CHECK */}
              {activeTab === 'check' && (
                <div className="space-y-4">
                  <CobaltSection title="Check Player Status" icon={Shield}>
                    <div className="flex gap-2">
                      <div className="relative flex-1">
                        <input
                          type="text"
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          onKeyDown={(e) => e.key === 'Enter' && executeSearch(searchQuery)}
                          className="w-full px-4 py-3 pr-10 bg-[#132A42] border border-[#5A7590] rounded-xl text-white placeholder-[#9FB3C8] text-sm focus:border-[#1054AE] focus:outline-none"
                          placeholder="Search By Name, Phone, Or Member #"
                          aria-label="Search Player For Exclusion Check"
                        />
                        {searchQuery && (
                          <SatinButton
                            variant="ghost"
                            size="sm"
                            onClick={() => { setSearchQuery(''); setSearchResult(null); }}
                            className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[44px] sm:min-h-[36px] min-w-[36px] p-1 flex items-center justify-center"
                            aria-label="Clear Search"
                          >
                            <X className="w-4 h-4" aria-hidden="true" />
                          </SatinButton>
                        )}
                      </div>
                      <SatinButton
                        variant="primary"
                        onClick={() => executeSearch(searchQuery)}
                        disabled={searching || !searchQuery.trim()}
                        className="min-h-[44px] px-4 py-3 font-semibold flex items-center gap-1.5"
                        aria-label="Run Compliance Check"
                      >
                        {searching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" aria-hidden="true" />}
                        <span>Check</span>
                      </SatinButton>
                    </div>

                    {/* Search Results */}
                    {searchResult && (
                      <div className="mt-4 space-y-2.5">
                        {searchResult.error ? (
                          <div
                            role="alert"
                            className="rounded-xl p-4 bg-[#EF4444]/15 border border-[#EF4444]/50 flex items-center justify-between gap-3"
                          >
                            <div className="flex items-start gap-3">
                              <ShieldAlert className="w-6 h-6 text-[#EF4444] shrink-0 mt-0.5" aria-hidden="true" />
                              <div>
                                <p className="text-sm font-bold text-[#EF4444]">
                                  Check Failed - Verify Manually Before Seating
                                </p>
                                <p className="text-xs text-[#F2F7FF] mt-0.5">
                                  {searchResult.errorMessage || 'Compliance Lookup Failed'}
                                </p>
                              </div>
                            </div>
                            <SatinButton
                              variant="danger"
                              size="sm"
                              onClick={() => executeSearch(searchResult.query)}
                              className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
                            >
                              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                              Retry
                            </SatinButton>
                          </div>
                        ) : !searchResult.found ? (
                          <div className="py-5 text-center text-[#9FB3C8] text-sm">
                            No Players Found For &quot;{searchResult.query}&quot;
                          </div>
                        ) : (
                          searchResult.players.map((p, i) => {
                            const isFailed = Boolean(p.check_failed);
                            const isExcluded = Boolean(p.is_excluded);
                            const isLimited = !isFailed && !isExcluded && Boolean(p.limit_reached);
                            const isClear = !isFailed && !isExcluded && !isLimited && Boolean(p.can_play);

                            const cardTone = isFailed || isExcluded
                              ? 'bg-[#EF4444]/12 border-[#EF4444]/50'
                              : isLimited
                                ? 'bg-[#1054AE]/12 border-[#1054AE]/50'
                                : 'bg-[#1054AE]/12 border-[#1054AE]/40';

                            const iconBg = isFailed || isExcluded
                              ? 'bg-[#EF4444]/20'
                              : isLimited
                                ? 'bg-[#1054AE]/20'
                                : 'bg-[#1054AE]/20';

                            const expiryIso = p.has_exclusion_record ? p.exclusion?.expires_at : null;
                            const exTypeLabel = EXCLUSION_TYPE_LABELS[p.exclusion?.exclusion_type] || 'Self-Exclusion';
                            const limitLabel = LIMIT_TYPE_LABELS[p.limit_type] || 'Spending Limit';

                            return (
                              <div
                                key={p.id || i}
                                className={`rounded-xl p-3.5 border flex flex-col sm:flex-row sm:items-center gap-3 ${cardTone}`}
                              >
                                <div className="flex items-start sm:items-center gap-3 flex-1 min-w-0">
                                  <div className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${iconBg}`}>
                                    {isFailed ? (
                                      <ShieldAlert className="w-5 h-5 text-[#EF4444]" />
                                    ) : isExcluded ? (
                                      <UserX className="w-5 h-5 text-[#EF4444]" />
                                    ) : isLimited ? (
                                      <AlertTriangle className="w-5 h-5 text-[#F2F7FF]" />
                                    ) : (
                                      <CheckCircle2 className="w-5 h-5 text-[#F2F7FF]" />
                                    )}
                                  </div>
                                  <div className="flex-1 min-w-0">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <p className="text-sm font-bold text-white truncate">
                                        {memberDisplayName(p)}
                                      </p>
                                      {p.member_number && (
                                        <span className="text-xs px-2 py-0.5 rounded bg-[#132A42] border border-[#445E77] text-[#BDD0E2] font-mono">
                                          #{p.member_number}
                                        </span>
                                      )}
                                    </div>

                                    {isFailed ? (
                                      <p className="text-xs text-[#EF4444] font-semibold mt-0.5">
                                        Check Failed - Verify Manually Before Seating ({p.check_error || 'Unknown Error'})
                                      </p>
                                    ) : isExcluded ? (
                                      <div className="mt-0.5 space-y-0.5">
                                        <p className="text-xs text-[#EF4444] font-semibold">
                                          Excluded - Do Not Seat This Player ({exTypeLabel})
                                        </p>
                                        <p className="text-xs text-[#F2F7FF]">
                                          {expiryIso
                                            ? `Active Until ${formatDateLabel(expiryIso)} (${formatCountdown(expiryIso, 'active')})`
                                            : 'Permanent Exclusion'}
                                          {p.exclusion?.scope === 'network' ? ' • Network-Wide' : ' • Venue Scope'}
                                        </p>
                                        {p.exclusion?.reason && (
                                          <p className="text-xs text-[#BDD0E2]">Reason: {p.exclusion.reason}</p>
                                        )}
                                      </div>
                                    ) : isLimited ? (
                                      <div className="mt-0.5 space-y-0.5">
                                        <p className="text-xs text-[#F2F7FF] font-semibold">
                                          {limitLabel} Reached - Do Not Seat
                                        </p>
                                        <p className="text-xs text-[#BDD0E2]">
                                          24h Buy-Ins: ${asNumber(p.spending?.daily_total, 0).toLocaleString()}
                                          {p.limits?.daily_limit ? ` / $${asNumber(p.limits.daily_limit, 0).toLocaleString()} Daily Cap` : ''}
                                        </p>
                                      </div>
                                    ) : isClear ? (
                                      <p className="text-xs text-[#F2F7FF] font-medium mt-0.5">
                                        Clear, OK To Seat
                                      </p>
                                    ) : (
                                      <p className="text-xs text-[#EF4444] font-semibold mt-0.5">
                                        Status Unverified - Verify Manually Before Seating
                                      </p>
                                    )}
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center gap-2 shrink-0">
                                  {isFailed && (
                                    <SatinButton
                                      variant="danger"
                                      size="sm"
                                      onClick={() => retrySingleCheck(i)}
                                      className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1"
                                    >
                                      <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                                      Retry
                                    </SatinButton>
                                  )}
                                  <SatinButton
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => openEnrollForPlayer(p)}
                                    className="min-h-[44px] px-3 text-xs font-semibold"
                                  >
                                    Manage RG
                                  </SatinButton>
                                  {isOwner && p.id && (
                                    <SatinButton
                                      variant="danger"
                                      size="sm"
                                      onClick={() => setErasureTarget(p)}
                                      data-testid="rg-open-lawful-erasure-btn"
                                      className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1"
                                    >
                                      <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                                      Lawful Data Erasure
                                    </SatinButton>
                                  )}
                                  {p.id && (
                                    <Link
                                      href={`/commander/members/${p.id}`}
                                      className="min-h-[44px] px-3 rounded-lg bg-[#132A42] border border-[#445E77] text-[#BDD0E2] text-xs font-semibold inline-flex items-center gap-1 hover:bg-[#1B3753]"
                                    >
                                      Profile
                                      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                                    </Link>
                                  )}
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </CobaltSection>

                  {!loading && summary.total_members === 0 && exclusions.length === 0 && !searchResult && (
                    <ReportEmptyState
                      id="responsible-gaming-empty"
                      icon={Shield}
                      headingAs="h3"
                      compact
                      title="Compliance Registry Ready"
                      description="No Exclusions Or Members Are On File Yet. Verify Any Player Before Seating Or Enroll Self-Exclusions And Spending Limits Anytime."
                      steps={[
                        'Register Players In The Member Directory To Enable Instant Exclusion Lookups.',
                        'Use Status Check Above Before Seating Walk-In Or Returning Players.',
                        'Enroll Self-Exclusions, Venue Bans, Or Spending Caps Under Enroll & Limits.',
                      ]}
                      actionLabel="Enroll Exclusion Or Limit"
                      onAction={() => setActiveTab('enroll')}
                      secondaryActionLabel="Open Member Directory"
                      secondaryActionHref="/commander/members"
                    />
                  )}

                  {/* Staff Guidelines & Resources */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4">
                      <h3 className="text-sm font-bold text-white mb-3">Staff Guidelines</h3>
                      <div className="space-y-3">
                        {[
                          { icon: Search, text: 'Always Check New Players Before Seating', color: '#F2F7FF' },
                          { icon: Ban, text: 'Self-Excluded Players Must Be Denied Entry To Gaming Areas', color: '#EF4444' },
                          { icon: Clock, text: 'Monitor For Signs Of Problem Gambling (Chasing Losses, Extended Sessions)', color: '#F2F7FF' },
                          { icon: Shield, text: 'Offer Responsible Gaming Resources When Asked', color: '#F2F7FF' }
                        ].map((g, i) => (
                          <div key={i} className="flex items-start gap-3">
                            <g.icon className="w-4 h-4 mt-0.5 shrink-0" style={{ color: g.color }} />
                            <p className="text-sm text-[#BDD0E2]">{g.text}</p>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4">
                      <h3 className="text-sm font-bold text-white mb-2">Support Resources</h3>
                      <p className="text-sm text-[#BDD0E2]">
                        National Problem Gambling Helpline:{' '}
                        <span className="text-[#F2F7FF] font-mono font-bold">1-800-522-4700</span>
                      </p>
                      <p className="text-xs text-[#9FB3C8] mt-1">Available 24/7 • Free &amp; Confidential</p>
                      <p className="text-xs text-[#BDD0E2] mt-3">
                        Self-Exclusions Enforce A Mandatory 7-Day Cooling-Off Period Before Any Manager Review Or Reinstatement Request.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 2: ACTIVE VENUE EXCLUSIONS REGISTRY */}
              {activeTab === 'registry' && (
                <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex flex-wrap gap-2">
                      {[
                        { id: 'active', label: `Active (${summary.active_exclusions})` },
                        { id: 'expired', label: `Expired (${summary.expired_count})` },
                        { id: 'lifted', label: `Lifted (${summary.lifted_count})` },
                        { id: 'all', label: `All (${exclusions.length})` }
                      ].map((f) => (
                        <SatinChip
                          key={f.id}
                          selected={registryFilter === f.id}
                          onClick={() => setRegistryFilter(f.id)}
                          className="min-h-[44px] px-3.5 text-xs font-semibold"
                        >
                          {f.label}
                        </SatinChip>
                      ))}
                    </div>

                    <div className="relative sm:w-64">
                      <Search className="w-4 h-4 text-[#9FB3C8] absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                      <input
                        type="text"
                        value={registrySearch}
                        onChange={(e) => setRegistrySearch(e.target.value)}
                        placeholder="Filter Registry..."
                        aria-label="Filter Exclusions Registry"
                        className="w-full pl-9 pr-10 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
                      />
                      {registrySearch && (
                        <SatinButton
                          variant="ghost"
                          size="sm"
                          onClick={() => setRegistrySearch('')}
                          className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[44px] sm:min-h-[36px] min-w-[36px] p-1 flex items-center justify-center"
                          aria-label="Clear Registry Filter"
                        >
                          <X className="w-4 h-4" aria-hidden="true" />
                        </SatinButton>
                      )}
                    </div>
                  </div>

                  {loading ? (
                    <div className="py-12 flex items-center justify-center gap-2 text-[#9FB3C8]">
                      <Loader2 className="w-5 h-5 animate-spin text-[#F2F7FF]" />
                      <span className="text-sm">Loading Exclusions Registry...</span>
                    </div>
                  ) : filteredRegistry.length === 0 ? (
                    <ReportEmptyState
                      id="responsible-gaming-registry-empty"
                      icon={Shield}
                      headingAs="h3"
                      compact
                      title="No Matching Exclusion Records Found"
                      description="Use Enroll & Limits To Record A Self-Exclusion, Cooling-Off Period, Or Venue Ban."
                      actionLabel="Enroll Exclusion Or Limit"
                      onAction={() => setActiveTab('enroll')}
                    />
                  ) : (
                    <div className="space-y-2.5">
                      {filteredRegistry.map((item) => {
                        const status = item.computed_status || 'active';
                        const statusBadge = status === 'active'
                          ? 'bg-[#EF4444]/20 text-[#EF4444] border-[#EF4444]/40'
                          : status === 'expired'
                            ? 'bg-[#132A42] text-[#9FB3C8] border-[#445E77]'
                            : 'bg-[#1054AE]/20 text-[#F2F7FF] border-[#1054AE]/40';
                        const typeLabel = EXCLUSION_TYPE_LABELS[item.exclusion_type] || 'Self-Exclusion';

                        return (
                          <div
                            key={item.id}
                            className="bg-[#0F2236] border border-[#445E77] rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-3"
                          >
                            <div className="space-y-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-bold text-white">{item.player_name}</span>
                                {item.member_number && (
                                  <span className="text-xs font-mono px-2 py-0.5 rounded bg-[#132A42] text-[#BDD0E2]">
                                    #{item.member_number}
                                  </span>
                                )}
                                <span className={`text-xs font-semibold px-2 py-0.5 rounded-full border ${statusBadge}`}>
                                  {status === 'active' ? 'Active' : status === 'expired' ? 'Expired' : 'Lifted'}
                                </span>
                                <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-[#0C55C0]/20 text-[#F2F7FF] border border-[#1054AE]/40">
                                  {typeLabel}
                                </span>
                                <span className="text-xs px-2 py-0.5 rounded-full bg-[#132A42] text-[#BDD0E2] border border-[#445E77]">
                                  {item.scope === 'network' ? 'Network-Wide' : 'Venue Only'}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#BDD0E2]">
                                <span>Started: {formatDateLabel(item.created_at)}</span>
                                <span>Expires: {formatDateLabel(item.expires_at)}</span>
                                <span className="text-[#F2F7FF] font-semibold">
                                  {formatCountdown(item.expires_at, status)}
                                </span>
                              </div>
                              {item.reason && (
                                <p className="text-xs text-[#9FB3C8]">Reason: {item.reason}</p>
                              )}
                            </div>

                            {status === 'active' && (
                              <div className="flex flex-wrap items-center gap-2 shrink-0">
                                {(item.scope === 'network' || item.venue_id === null || item.venue_id === undefined) && !isSuperAdmin ? (
                                  <span className="text-xs text-[#9FB3C8] italic">Platform Admin Required</span>
                                ) : isManager ? (
                                  <>
                                    {item.source !== 'member_ban' && (
                                      <SatinButton
                                        variant="secondary"
                                        size="sm"
                                        disabled={mutatingId === item.id}
                                        onClick={() => { setExtendTarget(item); setExtendDays(30); }}
                                        className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                                      >
                                        <CalendarClock className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                                        Extend
                                      </SatinButton>
                                    )}
                                    <SatinButton
                                      variant="danger"
                                      size="sm"
                                      disabled={mutatingId === item.id}
                                      onClick={() => setLiftTarget(item)}
                                      className="min-h-[44px] px-3 text-xs font-semibold"
                                    >
                                      Lift Exclusion
                                    </SatinButton>
                                  </>
                                ) : (
                                  <span className="text-xs text-[#9FB3C8] italic">Manager Required To Modify</span>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {isManager && noteTaggedExcludedMembers.length > 0 && (
                    <div
                      data-testid="rg-note-tagged-excluded-members"
                      className="pt-3 border-t border-[#445E77] space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                          Member-Record &amp; Note-Tagged Exclusions ({noteTaggedExcludedMembers.length})
                        </h3>
                        <span className="text-xs text-[#BDD0E2]">
                          Synced From Member Status &amp; Self-Exclusion Note Tags
                        </span>
                      </div>
                      <div className="space-y-2">
                        {noteTaggedExcludedMembers.map((mem) => {
                          const fullName = `${mem.first_name || ''} ${mem.last_name || ''}`.trim() || 'Club Member';
                          const evalInfo = asObject(mem.evaluation);
                          return (
                            <div
                              key={mem.id}
                              className="bg-[#0F2236] border border-[#445E77] rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3"
                            >
                              <div className="space-y-0.5 min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-sm font-bold text-white">{fullName}</span>
                                  <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-[#EF4444]/20 text-[#EF4444] border border-[#EF4444]/40">
                                    {String(mem.membership_status || evalInfo.exclusion_type || 'self_excluded').replace(/_/g, ' ')}
                                  </span>
                                </div>
                                <p className="text-xs text-[#BDD0E2]">
                                  {evalInfo.expires_at
                                    ? `Expires: ${formatDateLabel(evalInfo.expires_at)}`
                                    : 'Active Member-Record Restriction'}
                                </p>
                              </div>
                              {mem.id && (
                                <Link
                                  href={`/commander/members/${mem.id}`}
                                  className="min-h-[44px] px-3 rounded-lg bg-[#132A42] border border-[#445E77] text-[#F2F7FF] text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-[#1B3753]"
                                >
                                  Member Profile
                                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                                </Link>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* TAB 3: STAFF-ASSISTED EXCLUSION & SPENDING LIMIT ENROLLMENT */}
              {activeTab === 'enroll' && (
                <div className="space-y-4">
                  {/* Step 1: Member Picker */}
                  <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 space-y-3">
                    <h2 className="text-sm font-bold text-white">1. Select Club Member</h2>
                    <div className="relative">
                      <Search className="w-4 h-4 text-[#9FB3C8] absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={enrollQuery}
                        onChange={(e) => setEnrollQuery(e.target.value)}
                        placeholder="Search Member By Name, Phone, Or Member #..."
                        aria-label="Search Member To Enroll"
                        className="w-full pl-10 pr-10 py-3 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
                      />
                      {enrollQuery && (
                        <SatinButton
                          variant="ghost"
                          size="sm"
                          onClick={() => setEnrollQuery('')}
                          className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[44px] sm:min-h-[36px] min-w-[36px] p-1 flex items-center justify-center"
                          aria-label="Clear Member Search"
                        >
                          <X className="w-4 h-4" aria-hidden="true" />
                        </SatinButton>
                      )}
                    </div>

                    {selectedMember ? (
                      <div className="p-3 rounded-xl bg-[#0C55C0]/15 border border-[#1054AE]/50 flex items-center justify-between gap-3">
                        <div>
                          <p className="text-sm font-bold text-white">{memberDisplayName(selectedMember)}</p>
                          <p className="text-xs text-[#BDD0E2]">
                            {selectedMember.member_number ? `Member #${selectedMember.member_number}` : 'Club Member'}
                            {selectedMember.phone ? ` • ${selectedMember.phone}` : ''}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {isOwner && selectedMember?.id && (
                            <SatinButton
                              variant="danger"
                              size="sm"
                              onClick={() => setErasureTarget(selectedMember)}
                              data-testid="rg-enroll-open-lawful-erasure-btn"
                              className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1"
                            >
                              <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                              Lawful Data Erasure
                            </SatinButton>
                          )}
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            onClick={() => setSelectedMember(null)}
                            className="min-h-[44px] px-3 text-xs font-semibold"
                          >
                            Change Member
                          </SatinButton>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-1.5 max-h-56 overflow-y-auto">
                        {enrollSearching ? (
                          <div className="py-4 flex items-center justify-center gap-2 text-xs text-[#9FB3C8]">
                            <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" />
                            Searching Members...
                          </div>
                        ) : enrollMatches.length === 0 ? (
                          <p className="py-3 text-center text-xs text-[#9FB3C8]">
                            No Members Found. Try Searching By Name Or Member Number.
                          </p>
                        ) : (
                          enrollMatches.map((m) => (
                            <SatinButton
                              key={m.id}
                              variant="card"
                              onClick={() => selectMemberForEnrollment(m)}
                              className="w-full text-left p-3 flex items-center justify-between gap-2"
                            >
                              <div>
                                <p className="text-sm font-semibold text-white">{memberDisplayName(m)}</p>
                                <p className="text-xs text-[#9FB3C8]">
                                  {m.member_number ? `#${m.member_number}` : 'No Member #'}
                                  {m.phone ? ` • ${m.phone}` : ''}
                                </p>
                              </div>
                              <span className="text-xs font-semibold text-[#F2F7FF]">Select</span>
                            </SatinButton>
                          ))
                        )}
                      </div>
                    )}
                  </div>

                  {selectedMember && (
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      {/* Exclusion Enrollment Form */}
                      <form
                        onSubmit={handleEnrollExclusion}
                        className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 space-y-4"
                      >
                        <div className="flex items-center gap-2">
                          <Ban className="w-5 h-5 text-[#EF4444]" />
                          <h3 className="text-sm font-bold text-white">2A. Record Self-Exclusion Or Venue Ban</h3>
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Exclusion Type</label>
                            <select
                              value={exclusionForm.exclusion_type}
                              onChange={(e) => setExclusionForm((f) => ({ ...f, exclusion_type: e.target.value }))}
                              className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:border-[#1054AE] focus:outline-none"
                            >
                              <option value="self">Self-Exclusion</option>
                              <option value="cooling_off">Cooling-Off Period</option>
                              <option value="venue_ban">Venue Ban</option>
                            </select>
                          </div>

                          <div>
                            <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Enforcement Scope</label>
                            <select
                              value={isSuperAdmin ? exclusionForm.scope : 'venue'}
                              onChange={(e) => setExclusionForm((f) => ({ ...f, scope: isSuperAdmin ? e.target.value : 'venue' }))}
                              disabled={!isSuperAdmin}
                              className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:border-[#1054AE] focus:outline-none disabled:opacity-75"
                            >
                              <option value="venue">This Venue Only</option>
                              {isSuperAdmin && <option value="network">All Network Venues</option>}
                            </select>
                          </div>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-[#BDD0E2] mb-1.5">Duration</label>
                          <div className="grid grid-cols-3 gap-2">
                            {DURATION_PRESETS.map((preset) => (
                              <SatinButton
                                key={preset.label}
                                variant={exclusionForm.duration_days === preset.days ? 'danger' : 'secondary'}
                                size="sm"
                                pressed={exclusionForm.duration_days === preset.days}
                                onClick={() => setExclusionForm((f) => ({ ...f, duration_days: preset.days }))}
                                className="min-h-[44px] px-2.5 text-xs font-semibold"
                              >
                                {preset.label}
                              </SatinButton>
                            ))}
                          </div>
                        </div>

                        <div>
                          <label htmlFor="rg-exclusion-reason" className="block text-xs font-semibold text-[#BDD0E2] mb-1">Reason Or Compliance Notes</label>
                          <textarea
                            id="rg-exclusion-reason"
                            rows={2}
                            value={exclusionForm.reason}
                            onChange={(e) => setExclusionForm((f) => ({ ...f, reason: e.target.value }))}
                            placeholder="Optional Notes (e.g. Player-Requested Self-Exclusion Form Signed)"
                            className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
                          />
                        </div>

                        <SatinButton
                          variant="danger"
                          type="submit"
                          disabled={submittingExclusion}
                          className="w-full min-h-[44px] text-sm font-bold flex items-center justify-center gap-2"
                        >
                          {submittingExclusion ? <Loader2 className="w-4 h-4 animate-spin" /> : <Ban className="w-4 h-4" aria-hidden="true" />}
                          Confirm Exclusion Enrollment
                        </SatinButton>
                      </form>

                      {/* Spending & Time Limits Form */}
                      <form
                        onSubmit={handleSaveLimits}
                        className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 space-y-4"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Sliders className="w-5 h-5 text-[#F2F7FF]" />
                            <h3 className="text-sm font-bold text-white">2B. Spending &amp; Time Limits</h3>
                          </div>
                          {limitsLoading && <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" />}
                        </div>
                        {limitsLoadError && (
                          <LoadError message={`${limitsLoadError}. Limits Cannot Be Saved Until They Load.`} onRetry={() => loadMemberLimits(selectedMember)} />
                        )}

                        <div className="grid grid-cols-2 gap-3">
                          {[
                            { key: 'daily_limit', label: 'Daily Buy-In Cap ($)' },
                            { key: 'weekly_limit', label: 'Weekly Buy-In Cap ($)' },
                            { key: 'monthly_limit', label: 'Monthly Buy-In Cap ($)' },
                            { key: 'session_limit', label: 'Per-Session Cap ($)' },
                            { key: 'loss_limit', label: 'Daily Loss Cap ($)' },
                            { key: 'time_limit_hours', label: 'Daily Time Cap (Hours)' }
                          ].map((field) => (
                            <div key={field.key}>
                              <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">{field.label}</label>
                              <input
                                type="number"
                                min="0"
                                step="any"
                                value={limitsForm[field.key]}
                                onChange={(e) => setLimitsForm((f) => ({ ...f, [field.key]: e.target.value }))}
                                placeholder="No Limit"
                                className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
                              />
                            </div>
                          ))}
                        </div>

                        <label className="flex items-center gap-2.5 text-sm text-[#F2F7FF] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={limitsForm.enabled}
                            onChange={(e) => setLimitsForm((f) => ({ ...f, enabled: e.target.checked }))}
                            className="w-4 h-4 accent-[#1054AE]"
                          />
                          Enforce Active Spending &amp; Time Limits For This Player
                        </label>

                        <SatinButton
                          variant="primary"
                          type="submit"
                          disabled={savingLimits || limitsLoading || Boolean(limitsLoadError)}
                          className="w-full min-h-[44px] text-sm font-bold flex items-center justify-center gap-2"
                        >
                          {savingLimits ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" aria-hidden="true" />}
                          Save Player Limits
                        </SatinButton>
                      </form>
                    </div>
                  )}
                </div>
              )}

              {/* SISTER-VENUE COALITION ALERTS PANEL */}
              <section
                aria-label="Sister-Venue Coalition Alerts"
                className="bg-[#0A1829] border border-[#445E77] rounded-2xl overflow-hidden"
              >
                <div className="px-4 py-3.5 bg-[#0D192E] border-b border-[#445E77] flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-[#132240] border border-[#1E3A5F] flex items-center justify-center shrink-0">
                      <Radio className={`w-5 h-5 ${coalitionOptedIn ? 'text-[#F2F7FF]' : 'text-[#9FB3C8]'}`} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-sm font-bold text-white">Sister-Venue Coalition Alerts</h2>
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-xs font-semibold border ${
                            coalitionOptedIn
                              ? 'bg-[#1054AE]/15 text-[#F2F7FF] border-[#1054AE]/40'
                              : 'bg-[#132240] text-[#9FB3C8] border-[#445E77]'
                          }`}
                        >
                          {coalitionOptedIn ? 'Opted In' : 'Opted Out'}
                        </span>
                      </div>
                      <p className="text-xs text-[#9FB3C8] mt-0.5 truncate">
                        {coalitionGroupLabel || 'Operator Coalition Group'}
                        {coalitionOptedIn && coalitionSisterCount > 0 ? ` • ${coalitionSisterCount} Active Venues` : ' • Shared Only Within Same Operator Group With Zero Raw PII'}
                      </p>
                    </div>
                  </div>

                  <SatinButton
                    variant={coalitionOptedIn ? 'secondary' : 'primary'}
                    size="sm"
                    role="switch"
                    aria-checked={coalitionOptedIn}
                    disabled={coalitionToggling}
                    onClick={handleToggleCoalitionOptIn}
                    className="min-h-[44px] px-4 text-xs font-bold inline-flex items-center gap-2"
                  >
                    {coalitionToggling && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {coalitionOptedIn ? 'Disable Coalition Opt-In' : 'Enable Coalition Opt-In'}
                  </SatinButton>
                </div>

                <div className="p-4 space-y-4">
                  {coalitionLoading ? (
                    <div className="py-8 flex items-center justify-center gap-2 text-xs text-[#9FB3C8]">
                      <Loader2 className="w-5 h-5 animate-spin text-[#F2F7FF]" />
                      <span>Loading Coalition Alerts...</span>
                    </div>
                  ) : coalitionError ? (
                    <LoadError message={coalitionError} onRetry={() => fetchCoalitionAlerts()} />
                  ) : !coalitionOptedIn ? (
                    <div className="bg-[#0D192E] border border-[#1E3A5F] rounded-xl p-5 text-center space-y-2">
                      <ShieldAlert className="w-8 h-8 text-[#F2F7FF] mx-auto" />
                      <p className="text-sm font-semibold text-white">Coalition Sharing Is Currently Disabled</p>
                      <p className="text-xs text-[#A9BDD1] max-w-xl mx-auto">
                        Enable Opt-In To Share Non-PII Trespass, Angle Shooting, Counterfeit Chips, And Collusion Warnings Exclusively Across Sister Venues In Your Operator Group.
                      </p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      {/* 1-Tap Broadcast Alert Form */}
                      <form
                        onSubmit={handleBroadcastCoalitionAlert}
                        className="bg-[#0D192E] border border-[#1E3A5F] rounded-xl p-4 space-y-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-xs font-bold text-[#F2F7FF]">Broadcast Security Alert</h3>
                          <span className="text-xs text-[#9FB3C8]">Zero Raw PII Stored</span>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-[#A9BDD1] mb-1.5">Alert Category</label>
                          <div className="flex flex-wrap gap-1.5">
                            {COALITION_CATEGORY_OPTIONS.map((cat) => (
                              <SatinChip
                                key={cat.value}
                                selected={coalitionForm.category === cat.value}
                                onClick={() => setCoalitionForm((f) => ({ ...f, category: cat.value }))}
                                className="min-h-[44px] px-3 text-xs font-semibold"
                              >
                                {cat.label}
                              </SatinChip>
                            ))}
                          </div>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-[#A9BDD1] mb-1.5">Severity Level</label>
                          <div className="grid grid-cols-4 gap-1.5">
                            {COALITION_SEVERITY_OPTIONS.map((sev) => (
                              <SatinChip
                                key={sev.value}
                                selected={coalitionForm.severity === sev.value}
                                tone={sev.value === 'critical' ? 'danger' : 'default'}
                                onClick={() => setCoalitionForm((f) => ({ ...f, severity: sev.value }))}
                                className="min-h-[44px] justify-center px-2 text-xs font-bold"
                              >
                                {sev.label}
                              </SatinChip>
                            ))}
                          </div>
                        </div>

                        <div>
                          <label htmlFor="rg-coalition-summary" className="block text-xs font-semibold text-[#A9BDD1] mb-1">
                            Incident Summary (Non-PII Descriptor)
                          </label>
                          <textarea
                            id="rg-coalition-summary"
                            rows={2}
                            value={coalitionForm.summary}
                            onChange={(e) => setCoalitionForm((f) => ({ ...f, summary: e.target.value }))}
                            placeholder="Describe Incident Behavior Without Emails Or Phone Numbers..."
                            className="w-full px-3 py-2 bg-[#132240] border border-[#445E77] rounded-xl text-xs text-white placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
                          />
                        </div>

                        <SatinButton
                          variant="primary"
                          type="submit"
                          disabled={coalitionBroadcasting || coalitionForm.summary.trim().length < 5}
                          className="w-full min-h-[44px] text-xs font-bold inline-flex items-center justify-center gap-2"
                        >
                          {coalitionBroadcasting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" aria-hidden="true" />}
                          Broadcast Coalition Alert
                        </SatinButton>
                      </form>

                      {/* Live Coalition Alert List */}
                      <div className="bg-[#0D192E] border border-[#1E3A5F] rounded-xl p-4 flex flex-col">
                        <div className="flex items-center justify-between gap-2 mb-3">
                          <h3 className="text-xs font-bold text-white">Active Coalition Alerts ({coalitionAlerts.length})</h3>
                          <span className="text-xs text-[#F2F7FF] font-semibold">Live Group Feed</span>
                        </div>

                        {coalitionAlerts.length === 0 ? (
                          <div className="flex-1 flex flex-col items-center justify-center py-6 text-center">
                            <CheckCircle2 className="w-7 h-7 text-[#F2F7FF] mb-2" />
                            <p className="text-xs font-semibold text-[#A9BDD1]">No Active Coalition Alerts</p>
                            <p className="text-xs text-[#9FB3C8] mt-0.5">
                              Security Advisories From Opted-In Sister Venues Appear Here Instantly.
                            </p>
                          </div>
                        ) : (
                          <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1" tabIndex={0} role="group" aria-label="Alerts">
                            {coalitionAlerts.map((alert) => {
                              const sevMeta = COALITION_SEVERITY_OPTIONS.find((s) => s.value === alert.severity)
                                || COALITION_SEVERITY_OPTIONS[1];
                              const catLabel = COALITION_CATEGORY_LABELS[alert.category] || 'Security Alert';
                              return (
                                <div
                                  key={alert.id}
                                  className="bg-[#132240] border border-[#1E3A5F] rounded-xl p-3 space-y-1.5"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="text-xs font-bold text-[#F2F7FF]">{catLabel}</span>
                                      <span
                                        className="px-2 py-0.5 rounded-full text-xs font-bold"
                                        style={{
                                          background: sevMeta.bg,
                                          border: `1px solid ${sevMeta.border}`,
                                          color: sevMeta.color,
                                        }}
                                      >
                                        {sevMeta.label}
                                      </span>
                                    </div>
                                    <span className="text-xs text-[#9FB3C8]">
                                      {formatDateLabel(alert.created_at)}
                                    </span>
                                  </div>
                                  <p className="text-xs text-[#F2F7FF] leading-relaxed">{alert.summary}</p>
                                  <p className="text-xs text-[#9FB3C8]">
                                    Origin: {alert.origin_venue_name || 'Sister Venue'}
                                  </p>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </section>
            </>
          )}
        </div>

        {/* Manager Extend Modal */}
        {extendTarget && (
          <SatinDialog
            id="rg-extend-exclusion"
            open
            onDismiss={() => { if (!mutatingId) setExtendTarget(null); }}
            disableEscape={Boolean(mutatingId)}
            labelledBy="rg-extend-exclusion-title"
            sheetClassName="w-full max-w-md p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 id="rg-extend-exclusion-title" className="text-base font-bold text-white">Extend Exclusion</h3>
              <SatinButton
                variant="ghost"
                size="sm"
                disabled={Boolean(mutatingId)}
                onClick={() => setExtendTarget(null)}
                className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
                aria-label="Close Extend Dialog"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </SatinButton>
            </div>
            <p className="text-sm text-[#BDD0E2]">
              Select Additional Exclusion Duration For <span className="text-white font-semibold">{extendTarget.player_name}</span>.
            </p>
            <div className="grid grid-cols-2 gap-2">
              {EXTEND_PRESETS.map((p) => (
                <SatinButton
                  key={p.label}
                  variant={extendDays === p.days ? 'primary' : 'secondary'}
                  size="sm"
                  pressed={extendDays === p.days}
                  onClick={() => setExtendDays(p.days)}
                  className="min-h-[44px] px-3 text-xs font-semibold"
                >
                  {p.label}
                </SatinButton>
              ))}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <SatinButton
                variant="secondary"
                disabled={Boolean(mutatingId)}
                onClick={() => setExtendTarget(null)}
                className="min-h-[44px] px-4 text-sm font-semibold"
              >
                Cancel
              </SatinButton>
              <SatinButton
                variant="primary"
                disabled={mutatingId === extendTarget.id}
                onClick={handleConfirmExtend}
                className="min-h-[44px] px-4 text-sm font-bold inline-flex items-center gap-1.5"
              >
                {mutatingId === extendTarget.id && <Loader2 className="w-4 h-4 animate-spin" />}
                Apply Extension
              </SatinButton>
            </div>
          </SatinDialog>
        )}

        {/* Manager Lift Confirmation Modal */}
        {liftTarget && (
          <SatinDialog
            id="rg-lift-exclusion"
            open
            tone="danger"
            onDismiss={() => { if (!mutatingId) setLiftTarget(null); }}
            disableEscape={Boolean(mutatingId)}
            labelledBy="rg-lift-exclusion-title"
            sheetClassName="w-full max-w-md p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 id="rg-lift-exclusion-title" className="text-base font-bold text-white">Confirm Lift Exclusion</h3>
              <SatinButton
                variant="ghost"
                size="sm"
                disabled={Boolean(mutatingId)}
                onClick={() => setLiftTarget(null)}
                className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
                aria-label="Close Lift Dialog"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </SatinButton>
            </div>
            <p className="text-sm text-[#BDD0E2]">
              Lift The Active Exclusion For <span className="text-white font-semibold">{liftTarget.player_name}</span>? Self-Exclusions Within The 7-Day Cooling-Off Period Cannot Be Lifted Early.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <SatinButton
                variant="secondary"
                disabled={Boolean(mutatingId)}
                onClick={() => setLiftTarget(null)}
                className="min-h-[44px] px-4 text-sm font-semibold"
              >
                Cancel
              </SatinButton>
              <SatinButton
                variant="danger"
                disabled={mutatingId === liftTarget.id}
                onClick={handleConfirmLift}
                className="min-h-[44px] px-4 text-sm font-bold inline-flex items-center gap-1.5"
              >
                {mutatingId === liftTarget.id && <Loader2 className="w-4 h-4 animate-spin" />}
                Confirm Lift
              </SatinButton>
            </div>
          </SatinDialog>
        )}

        {erasureTarget && (
          <LawfulErasureModal
            open={Boolean(erasureTarget)}
            onClose={() => setErasureTarget(null)}
            venueId={venueId}
            member={erasureTarget}
            staffRole={staff?.role}
            onErased={() => {
              setToast({ type: 'success', text: 'Member PII Lawfully Redacted & Audit Tombstone Signed' });
              fetchRegistry();
            }}
          />
        )}

        {/* Toast */}
        {toast && (
          <div
            role="status"
            className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl shadow-2xl border text-sm font-semibold flex items-center gap-2 max-w-sm ${
              toast.type === 'success'
                ? 'bg-[#0A1829] border-[#1054AE] text-[#F2F7FF]'
                : 'bg-[#0A1829] border-[#EF4444] text-[#F2F7FF]'
            }`}
          >
            {toast.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
            )}
            <span className="flex-1">{toast.text}</span>
            <SatinButton
              variant="ghost"
              size="sm"
              onClick={() => setToast(null)}
              className="min-h-[44px] sm:min-h-[36px] min-w-[36px] p-1 flex items-center justify-center"
              aria-label="Dismiss Notification"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </SatinButton>
          </div>
        )}
      </main>
    </CobaltWorkspace>
    </CommanderLayout>
  );
}
