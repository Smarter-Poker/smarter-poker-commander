import CobaltWorkspace, { CobaltMetrics, CobaltSection } from '../../src/components/commander/shared/CobaltWorkspace';
/**
 * Staff Schedule - Weekly Shift Planner
 * /commander/schedule
 * Wave 5A: Removed all mock/demo fallbacks, added auth guard + real LoadError,
 * Edit Shift modal (PATCH) + confirmed Delete, split shifts, Copy Previous Week,
 * Daily Role Coverage Gap footer + overlap detection, Broadcast contact readiness,
 * CSV export, and @media print wall schedule.
 * NO EMOJIS - Lucide icons only. #SMARTERDESIGN compliant.
 */
import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Users,
  Plus,
  X,
  Clock,
  Send,
  ChevronLeft,
  ChevronRight,
  Loader2,
  RefreshCw,
  MessageSquare,
  Mail,
  AlertCircle,
  CheckCircle2,
  Copy,
  Download,
  Printer,
  Search,
  SlidersHorizontal,
  Trash2,
  Edit2,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import { SatinButton, SatinChip, SatinDialog } from '../../src/components/commander/shared/Satin';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { titleCase } from '../../src/lib/commander/formatters';
import {
  addDaysToKey,
  browserTimeZone,
  businessDateKey,
  formatDateKey,
  startOfWeekKey,
} from '../../src/lib/commander/businessDate';
import { useBusinessToday } from '../../src/hooks/useVenueTimeZone';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../src/lib/commander/apiShape';
import { escapeCsvCell } from '../../src/lib/commander/reportExport';

// ═══════════════════════════════════════════════════════════════
// HELPERS
// ═══════════════════════════════════════════════════════════════

function getWeekStart(todayKey) {
  return startOfWeekKey(todayKey, 0);
}

function todayKeyOr(todayKey) {
  return todayKey || businessDateKey(new Date(), browserTimeZone());
}

function getWeekDays(weekStart, todayKey) {
  if (!weekStart) return [];
  const days = [];
  for (let i = 0; i < 7; i++) {
    const key = addDaysToKey(weekStart, i);
    days.push({
      date: key,
      label: formatDateKey(key, { weekday: 'short' }),
      dayNum: Number(key.slice(8, 10)),
      month: formatDateKey(key, { month: 'short' }),
      isToday: key === todayKey,
    });
  }
  return days;
}

function formatTime12(timeStr) {
  if (!timeStr) return '';
  const [h, m] = timeStr.split(':').map(Number);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return `${h12}:${String(m).padStart(2, '0')}${ampm}`;
}

function shiftHours(start, end) {
  if (!start || !end) return 0;
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  let mins = (eh * 60 + em) - (sh * 60 + sm);
  if (mins <= 0) mins += 24 * 60;
  return Math.round((mins / 60) * 10) / 10;
}

function toMinutesRange(startTime, endTime) {
  const [sh, sm] = String(startTime || '00:00').split(':').map(Number);
  const [eh, em] = String(endTime || '00:00').split(':').map(Number);
  const start = sh * 60 + sm;
  let end = eh * 60 + em;
  if (end <= start) end += 24 * 60;
  return [start, end];
}

export function shiftsOverlapClient(aStart, aEnd, bStart, bEnd) {
  const [s1, e1] = toMinutesRange(aStart, aEnd);
  const [s2, e2] = toMinutesRange(bStart, bEnd);
  return s1 < e2 && s2 < e1;
}

function extractError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  return fallback;
}

const ROLE_LABELS = {
  owner: 'Owner',
  manager: 'Manager',
  dualrate: 'Dual Rate',
  floor: 'Floor',
  cashier: 'Cashier',
  brush: 'Brush',
  dealer: 'Dealer',
  security: 'Security',
  staff: 'Staff',
};

function formatRoleLabel(role) {
  if (!role) return 'Staff';
  const lower = String(role).toLowerCase();
  return ROLE_LABELS[lower] || titleCase(lower);
}

const ROLE_FILTERS = [
  { value: 'all', label: 'All Staff', color: '#F2F7FF' },
  { value: 'dealer', label: 'Dealers', color: '#9FB3C8' },
  { value: 'floor', label: 'Floor', color: '#F2F7FF' },
  { value: 'cashier', label: 'Cashiers', color: '#F2F7FF' },
  { value: 'security', label: 'Security', color: '#EF4444' },
  { value: 'manager', label: 'Managers', color: '#F2F7FF' },
  { value: 'brush', label: 'Brush', color: '#F2F7FF' },
  { value: 'owner', label: 'Owner', color: '#F2F7FF' },
  { value: 'dualrate', label: 'Dual Rate', color: '#F2F7FF' },
];

const ROLE_COLORS = {
  owner: '#1054AE',
  manager: '#1054AE',
  floor: '#1054AE',
  cashier: '#1054AE',
  brush: '#1054AE',
  dealer: '#9FB3C8',
  security: '#EF4444',
  dualrate: '#1054AE',
  staff: '#9FB3C8',
};

const DEFAULT_COVERAGE_TARGETS = {
  dealer: 2,
  floor: 1,
  cashier: 1,
  security: 0,
};

// ═══════════════════════════════════════════════════════════════
// MAIN COMPONENT
// ═══════════════════════════════════════════════════════════════

export default function StaffSchedule() {
  const router = useRouter();
  useEffect(() => { busEmit.sessionStart('commander-schedule'); }, []);

  const today = useBusinessToday();
  const [currentStaff, setCurrentStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [weekStart, setWeekStart] = useState(null);

  useEffect(() => {
    if (today) setWeekStart((prev) => prev || getWeekStart(today));
  }, [today]);

  // Auth guard on mount (SC-P0-2)
  useEffect(() => {
    const stored = getStaffSession();
    if (!stored) {
      router.push('/commander/login').catch(() => {});
      return;
    }
    try {
      const parsed = JSON.parse(stored);
      if (!parsed.venue_id) {
        router.push('/commander/login').catch(() => {});
        return;
      }
      setCurrentStaff(parsed);
      setVenueId(parsed.venue_id);
    } catch {
      router.push('/commander/login').catch(() => {});
    }
  }, [router]);

  const [shifts, setShifts] = useState([]);
  const [allStaff, setAllStaff] = useState([]);
  const [pendingDealerSwaps, setPendingDealerSwaps] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');
  const [searchTerm, setSearchTerm] = useState('');

  // Shift Add/Edit modal state
  const [shiftModalState, setShiftModalState] = useState(null); // { mode: 'add'|'edit', shift?, defaultDate?, defaultStaffId? }

  // Copy Previous Week modal state
  const [showCopyConfirm, setShowCopyConfirm] = useState(false);
  const [copyingWeek, setCopyingWeek] = useState(false);
  const copyingWeekRef = useRef(false);

  // Coverage targets state (persisted per venue in localStorage)
  const [coverageTargets, setCoverageTargets] = useState(DEFAULT_COVERAGE_TARGETS);
  const [showCoverageConfig, setShowCoverageConfig] = useState(false);

  // Broadcast modal state
  const [showBroadcastModal, setShowBroadcastModal] = useState(false);
  const [broadcasting, setBroadcasting] = useState(false);
  const broadcastingRef = useRef(false);
  const [broadcastResult, setBroadcastResult] = useState(null);

  // Single authoritative toast state & timer (SC-P0-7)
  const [toast, setToast] = useState(null);
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const showToast = useCallback((msg, type = 'success') => {
    setToast({ msg, type });
  }, []);

  // Load saved coverage targets per venue
  useEffect(() => {
    if (!venueId) return;
    try {
      const raw = localStorage.getItem(`commander_schedule_targets_${venueId}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          setCoverageTargets({ ...DEFAULT_COVERAGE_TARGETS, ...parsed });
        }
      }
    } catch { /* ignore */ }
  }, [venueId]);

  const updateCoverageTarget = (roleKey, val) => {
    const next = { ...coverageTargets, [roleKey]: Math.max(0, parseInt(val, 10) || 0) };
    setCoverageTargets(next);
    if (venueId) {
      try { localStorage.setItem(`commander_schedule_targets_${venueId}`, JSON.stringify(next)); } catch { /* ignore */ }
    }
  };

  // Align with backend verifyManagerSession (owner or manager role only)
  const isManager = Boolean(
    currentStaff && (
      currentStaff.role === 'owner' ||
      currentStaff.role === 'manager'
    )
  );

  // Post-write cooldown to suppress Realtime echo double-fetch
  const lastWriteRef = useRef(0);
  const WRITE_COOLDOWN_MS = 2000;

  // Fetch shifts + privacy-safe active staff roster from schedule/shifts (SC-P0-1 & SC-P0-2)
  const fetchData = useCallback(async (signal) => {
    if (!weekStart || !venueId) return;
    setLoading(true);
    try {
      const res = await commanderFetch(
        `/api/commander/schedule/shifts?venue_id=${venueId}&week_start=${weekStart}`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setLoadError(apiError(res, json, 'Staff Schedule'));
        return;
      }
      setLoadError('');
      const payload = apiData(json);
      const shiftRows = Array.isArray(json?.data)
        ? json.data
        : asArray(payload.shifts);
      const staffRows = asArray(payload.staff);

      setShifts(shiftRows);
      setAllStaff(staffRows.filter((s) => s.is_active !== false));
      commanderFetch(`/api/commander/dealers/my-portal?venue_id=${encodeURIComponent(venueId)}`, signal ? { signal } : {})
        .then((r) => readJson(r))
        .then((pJson) => {
          if (signal?.aborted || !pJson?.success) return;
          const swaps = asArray(apiData(pJson)?.shift_swaps);
          setPendingDealerSwaps(swaps.filter((sw) => sw?.status === 'claimed_pending_approval'));
        })
        .catch(() => {});
    } catch (err) {
      if (err?.name === 'AbortError') return;
      console.warn('[Schedule] fetch error:', err);
      setLoadError('Could Not Load Staff Schedule');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [weekStart, venueId]);

  useEffect(() => {
    if (!weekStart || !venueId) return undefined;
    const ctrl = new AbortController();
    fetchData(ctrl.signal);
    return () => ctrl.abort();
  }, [weekStart, venueId, fetchData]);

  const guardedFetch = useCallback(() => {
    const elapsed = Date.now() - lastWriteRef.current;
    if (elapsed < WRITE_COOLDOWN_MS) return;
    fetchData();
  }, [fetchData]);

  useCommanderSync(venueId, () => guardedFetch(), { entities: ['staff', 'settings'] });

  // Week navigation
  const changeWeek = (delta) => {
    if (!weekStart) return;
    setWeekStart(addDaysToKey(weekStart, delta * 7));
  };

  const goToday = () => {
    setWeekStart(getWeekStart(todayKeyOr(today)));
  };

  // Create shift (POST)
  const createShift = async (data) => {
    try {
      const res = await commanderFetch('/api/commander/schedule/shifts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, ...data }),
      });
      const result = await readJson(res);
      if (res.ok && result?.success) {
        lastWriteRef.current = Date.now();
        broadcastChange('staff');
        fetchData();
        setShiftModalState(null);
        showToast('Shift Added', 'success');
        return { success: true };
      }
      const msg = extractError(result, `Failed To Add Shift (${res.status})`);
      showToast(msg, 'error');
      return { success: false, error: msg };
    } catch {
      showToast('Network Error. Please Try Again.', 'error');
      return { success: false, error: 'Network Error. Please Try Again.' };
    }
  };

  // Update shift (PATCH - SC-P0-5)
  const updateShift = async (shiftId, data) => {
    try {
      const res = await commanderFetch('/api/commander/schedule/shifts', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: shiftId, venue_id: venueId, ...data }),
      });
      const result = await readJson(res);
      if (res.ok && result?.success) {
        lastWriteRef.current = Date.now();
        broadcastChange('staff');
        fetchData();
        setShiftModalState(null);
        showToast('Shift Updated', 'success');
        return { success: true };
      }
      const msg = extractError(result, `Failed To Update Shift (${res.status})`);
      showToast(msg, 'error');
      return { success: false, error: msg };
    } catch {
      showToast('Network Error. Please Try Again.', 'error');
      return { success: false, error: 'Network Error. Please Try Again.' };
    }
  };

  // Delete shift (DELETE - with failure branch SC-P0-7)
  const deleteShift = async (shiftId) => {
    try {
      const res = await commanderFetch(`/api/commander/schedule/shifts?id=${shiftId}&venue_id=${venueId}`, {
        method: 'DELETE',
      });
      const result = await readJson(res);
      if (res.ok && result?.success) {
        lastWriteRef.current = Date.now();
        broadcastChange('staff');
        fetchData();
        setShiftModalState(null);
        showToast('Shift Deleted', 'success');
        return { success: true };
      }
      const msg = extractError(result, `Failed To Delete Shift (${res.status})`);
      showToast(msg, 'error');
      return { success: false, error: msg };
    } catch {
      showToast('Failed To Delete Shift. Please Try Again.', 'error');
      return { success: false, error: 'Failed To Delete Shift' };
    }
  };

  // Copy Previous Week (SC-P1-1)
  const handleCopyPreviousWeek = async () => {
    if (!weekStart || !venueId || copyingWeekRef.current) return;
    const prevWeekStart = addDaysToKey(weekStart, -7);
    copyingWeekRef.current = true;
    setCopyingWeek(true);
    try {
      const res = await commanderFetch('/api/commander/schedule/shifts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'copy_week',
          venue_id: venueId,
          source_week_start: prevWeekStart,
          target_week_start: weekStart,
        }),
      });
      const result = await readJson(res);
      if (res.ok && result?.success) {
        const d = apiData(result);
        lastWriteRef.current = Date.now();
        broadcastChange('staff');
        fetchData();
        setShowCopyConfirm(false);
        showToast(
          `Copied ${d.copied || 0} Shifts${d.skipped ? ` (${d.skipped} Skipped)` : ''}`,
          'success'
        );
      } else {
        showToast(extractError(result, 'Failed To Copy Previous Week'), 'error');
      }
    } catch {
      showToast('Network Error. Please Try Again.', 'error');
    } finally {
      copyingWeekRef.current = false;
      setCopyingWeek(false);
    }
  };

  // Broadcast schedule
  const broadcastSchedule = async (channel) => {
    if (broadcastingRef.current) return;
    broadcastingRef.current = true;
    setBroadcasting(true);
    setBroadcastResult(null);
    try {
      const res = await commanderFetch('/api/commander/schedule/broadcast', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, week_start: weekStart, channel }),
      });
      const result = await readJson(res);
      if (res.ok && result?.success) {
        const d = apiData(result);
        setBroadcastResult(d);
        showToast(`Schedule Sent To ${d.notified_staff ?? d.sent ?? 0} Staff`, 'success');
      } else {
        showToast(extractError(result, `Broadcast Failed (${res.status})`), 'error');
      }
    } catch {
      showToast('Network Error. Please Try Again.', 'error');
    } finally {
      broadcastingRef.current = false;
      setBroadcasting(false);
    }
  };

  // Computed week data
  const weekDays = useMemo(() => getWeekDays(weekStart, today), [weekStart, today]);
  const weekLabel = weekDays.length
    ? `${weekDays[0].month} ${weekDays[0].dayNum} - ${weekDays[6].month} ${weekDays[6].dayNum}`
    : '';
  const prevWeekStart = weekStart ? addDaysToKey(weekStart, -7) : null;
  const prevWeekDays = useMemo(() => getWeekDays(prevWeekStart, today), [prevWeekStart, today]);
  const prevWeekLabel = prevWeekDays.length
    ? `${prevWeekDays[0].month} ${prevWeekDays[0].dayNum} - ${prevWeekDays[6].month} ${prevWeekDays[6].dayNum}`
    : '';

  const weekDates = useMemo(() => new Set(weekDays.map((d) => d.date)), [weekDays]);
  const weekShifts = useMemo(() => shifts.filter((s) => weekDates.has(s.shift_date)), [shifts, weekDates]);

  const filteredStaff = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return allStaff.filter((s) => {
      if (roleFilter !== 'all' && s.role !== roleFilter) return false;
      if (!q) return true;
      const name = (s.display_name || s.name || '').toLowerCase();
      return name.includes(q) || formatRoleLabel(s.role).toLowerCase().includes(q);
    });
  }, [allStaff, roleFilter, searchTerm]);

  const totalShifts = weekShifts.length;
  const totalHours = weekShifts.reduce((sum, s) => sum + shiftHours(s.start_time, s.end_time), 0);
  const scheduledStaffIds = useMemo(() => new Set(weekShifts.map((s) => String(s.staff_id))), [weekShifts]);
  const staffWithShifts = scheduledStaffIds.size;

  // Contact readiness for BroadcastModal (SC-P1-3)
  const contactReadiness = useMemo(() => {
    const scheduled = allStaff.filter((s) => scheduledStaffIds.has(String(s.id)));
    return {
      total: scheduled.length,
      withPhone: scheduled.filter((s) => s.has_phone).length,
      withEmail: scheduled.filter((s) => s.has_email).length,
    };
  }, [allStaff, scheduledStaffIds]);

  const getShiftsFor = (staffId, date) =>
    weekShifts.filter((s) => String(s.staff_id) === String(staffId) && s.shift_date === date);

  // Daily role coverage calculation (SC-P1-2)
  const dailyCoverage = useMemo(() => {
    const staffRoleById = Object.fromEntries(allStaff.map((s) => [String(s.id), s.role || 'staff']));
    return weekDays.map((day) => {
      const dayShifts = weekShifts.filter((s) => s.shift_date === day.date);
      const uniqueByRole = { dealer: new Set(), floor: new Set(), cashier: new Set(), security: new Set(), all: new Set() };
      for (const s of dayShifts) {
        const sid = String(s.staff_id);
        const role = staffRoleById[sid] || s.staff_role || 'staff';
        uniqueByRole.all.add(sid);
        if (uniqueByRole[role]) uniqueByRole[role].add(sid);
      }
      const counts = {
        dealer: uniqueByRole.dealer.size,
        floor: uniqueByRole.floor.size,
        cashier: uniqueByRole.cashier.size,
        security: uniqueByRole.security.size,
        total: uniqueByRole.all.size,
      };
      const gaps = [];
      for (const rk of ['dealer', 'floor', 'cashier', 'security']) {
        const target = coverageTargets[rk] || 0;
        if (target > 0 && counts[rk] < target) {
          gaps.push({ role: rk, label: formatRoleLabel(rk), have: counts[rk], need: target });
        }
      }
      return { date: day.date, counts, gaps };
    });
  }, [weekDays, weekShifts, allStaff, coverageTargets]);

  const totalGapCount = dailyCoverage.reduce((sum, d) => sum + d.gaps.length, 0);

  // Export CSV (SC-P1-3)
  const handleExportCsv = () => {
    if (weekShifts.length === 0) return;
    const headers = ['Date', 'Employee', 'Role', 'Start Time', 'End Time', 'Hours', 'Notes'];
    const rows = weekShifts.map((s) => [
      s.shift_date,
      s.staff_name || allStaff.find((st) => String(st.id) === String(s.staff_id))?.display_name || 'Staff',
      formatRoleLabel(s.staff_role),
      formatTime12(s.start_time),
      formatTime12(s.end_time),
      String(shiftHours(s.start_time, s.end_time)),
      s.notes || '',
    ]);
    const csv = [headers, ...rows].map((r) => r.map(escapeCsvCell).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `staff-schedule-${weekStart || 'week'}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  if (!currentStaff) {
    return (
      <CommanderLayout title="Staff Schedule" backHref="/commander/dashboard?card=staff">
      <CobaltWorkspace section="staff">
        <div className="cmd-page flex items-center justify-center min-h-[60vh]">
          <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
        </div>

      </CobaltWorkspace>
    </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title="Staff Schedule" backHref="/commander/dashboard?card=staff">
      <CobaltWorkspace section="staff">
      <SEOHead title="Commander - Staff Schedule" description="Weekly Staff Scheduling For Club Commander." noindex={true} />

      <div className="cmd-page schedule-print-root">
        {/* Shared PageBar (hidden on print) */}
        <div className="no-print">
          <PageBar
            title="Staff Schedule"
            summary="The Week's Shifts For Every Staff Member. Use The Arrows To Change Week, Today To Jump Back, Tap Any Day Or Shift Card To Add Or Edit A Shift, Copy Previous Week, Review Daily Coverage Gaps, Print Wall Schedules, Or Send Schedule Notifications."
            status={currentStaff.venue_name || 'Venue'}
            className="max-w-7xl mx-auto px-4 py-1.5"
          >
            <div className="flex flex-wrap items-center gap-2 ml-auto">
              <SatinButton
                variant="secondary"
                type="button"
                onClick={() => router.push('/commander/dealer-portal')}
                data-testid="schedule-open-dealer-portal-btn"
                className="min-h-[44px] px-3 rounded-lg border border-[#445E77] text-xs font-semibold text-[#F2F7FF] hover:border-[#1054AE] inline-flex items-center gap-1.5"
              >
                <Users className="w-4 h-4 text-[#F2F7FF]" />
                <span>Dealer Portal</span>
              </SatinButton>
              {pendingDealerSwaps.length > 0 && (
                <SatinButton
                  variant="primary"
                  type="button"
                  onClick={() => router.push('/commander/dealer-portal')}
                  data-testid="schedule-pending-shift-swaps-btn"
                  className="min-h-[44px] px-3 rounded-lg border border-[#1054AE] text-xs font-bold text-white inline-flex items-center gap-1.5"
                >
                  <AlertCircle className="w-4 h-4" />
                  <span>Pending Dealer Shift Swaps ({pendingDealerSwaps.length})</span>
                </SatinButton>
              )}
              <SatinButton variant="primary"
                type="button"
                onClick={() => fetchData()}
                aria-label="Refresh Schedule"
                title="Refresh Schedule"
                className="w-11 h-11 rounded-lg border border-[#445E77] flex items-center justify-center text-[#BDD0E2] hover:text-white hover:border-[#1054AE]"
              >
                <RefreshCw className="w-4 h-4" />
              </SatinButton>
              <SatinButton variant="primary"
                type="button"
                onClick={() => window.print()}
                className="h-11 px-3 rounded-lg border border-[#445E77] text-xs font-semibold text-[#F2F7FF] hover:border-[#1054AE] inline-flex items-center gap-1.5"
                title="Print Wall Schedule"
              >
                <Printer className="w-4 h-4 text-[#F2F7FF]" />
                <span>Print</span>
              </SatinButton>
              <SatinButton variant="primary"
                type="button"
                onClick={handleExportCsv}
                disabled={weekShifts.length === 0}
                className="h-11 px-3 rounded-lg border border-[#445E77] text-xs font-semibold text-[#F2F7FF] hover:border-[#1054AE] inline-flex items-center gap-1.5 disabled:opacity-50"
                title="Export CSV"
              >
                <Download className="w-4 h-4 text-[#F2F7FF]" />
                <span>CSV</span>
              </SatinButton>
              {isManager && (
                <>
                  <SatinButton variant="secondary"
                    type="button"
                    onClick={() => setShowCopyConfirm(true)}
                    disabled={!weekStart}
                    className="h-11 px-3 rounded-lg border border-[#5A7590] text-xs font-semibold text-[#F2F7FF] hover:bg-[#1B3753] inline-flex items-center gap-1.5"
                  >
                    <Copy className="w-4 h-4" />
                    <span>Copy Prev Week</span>
                  </SatinButton>
                  <SatinButton variant="primary"
                    type="button"
                    onClick={() => setShowBroadcastModal(true)}
                    className="h-11 px-3.5 rounded-lg border border-[#1054AE]/50 text-xs font-semibold text-white hover:bg-[#1054AE] inline-flex items-center gap-1.5"
                  >
                    <Send className="w-4 h-4" />
                    <span>Send Schedule</span>
                  </SatinButton>
                </>
              )}
            </div>
          </PageBar>
        </div>

        {/* Print-Only Header */}
        <div className="print-only-header">
          <h2>{currentStaff.venue_name || 'Club Commander'} - Weekly Staff Schedule</h2>
          <p>{weekLabel} ({totalShifts} Shifts, {totalHours.toFixed(1)} Hours)</p>
        </div>

        <main className="max-w-7xl mx-auto px-4 py-4 space-y-4">
          {!isManager && (
            <div className="no-print p-3 rounded-xl bg-[#1054AE]/10 border border-[#1054AE]/30 text-xs text-[#F2F7FF] flex items-center gap-2">
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              <span>Viewing Venue Schedule In Read-Only Mode. Managers And Owners Can Edit Shifts.</span>
            </div>
          )}

          {/* Week Navigator */}
          <div className="no-print cmd-panel px-4 py-3 flex items-center justify-between gap-3">
            <SatinButton variant="primary"
              type="button"
              onClick={() => changeWeek(-1)}
              aria-label="Previous Week"
              className="w-11 h-11 rounded-lg border border-[#445E77] flex items-center justify-center text-[#BDD0E2] hover:text-white hover:border-[#1054AE]"
            >
              <ChevronLeft className="w-5 h-5" />
            </SatinButton>
            <div className="text-center">
              <p className="text-base font-bold text-white">{weekLabel || 'Loading Week...'}</p>
              <button
                type="button"
                onClick={goToday}
                className="min-h-11 mt-1 px-3 py-1 text-xs font-semibold text-[#F2F7FF] border border-[#1054AE]/40 rounded-md hover:bg-[#0C55C0]/20"
              >
                Jump To Today
              </button>
            </div>
            <SatinButton variant="primary"
              type="button"
              onClick={() => changeWeek(1)}
              aria-label="Next Week"
              className="w-11 h-11 rounded-lg border border-[#445E77] flex items-center justify-center text-[#BDD0E2] hover:text-white hover:border-[#1054AE]"
            >
              <ChevronRight className="w-5 h-5" />
            </SatinButton>
          </div>

          {/* Stats Bar */}
          <CobaltMetrics className="no-print" items={[
            { value: totalShifts, label: 'Shifts', icon: Clock },
            { value: `${totalHours.toFixed(1)}h`, label: 'Scheduled Hours', icon: Clock },
            { value: staffWithShifts, label: 'Staff Scheduled', icon: Users },
            { value: totalGapCount > 0 ? `${totalGapCount} Gaps` : `${allStaff.length} Active`, label: totalGapCount > 0 ? 'Coverage Alerts' : 'Active Staff', icon: AlertCircle, tone: totalGapCount > 0 ? 'danger' : undefined },
          ]} />

          {/* Search + Role Filter Pills + Coverage Target Config */}
          <CobaltSection title="Find Staff & Coverage" icon={Search} className="no-print" data-cobalt-schedule-filters="">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-[#9FB3C8] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Filter Staff By Name Or Role..."
                  aria-label="Filter Staff"
                  className="cmd-input w-full h-10 pl-9 pr-3 text-sm"
                />
              </div>
              {isManager && (
                <SatinButton variant="secondary"
                  type="button"
                  onClick={() => setShowCoverageConfig((prev) => !prev)}
                  className="h-11 sm:h-10 px-3 rounded-lg border border-[#445E77] text-xs font-semibold text-[#BDD0E2] hover:text-white inline-flex items-center gap-1.5"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-[#F2F7FF]" />
                  <span>Coverage Targets</span>
                </SatinButton>
              )}
            </div>

            {showCoverageConfig && isManager && (
              <div className="cmd-panel p-3 grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[
                  { key: 'dealer', label: 'Min Dealers / Day' },
                  { key: 'floor', label: 'Min Floor / Day' },
                  { key: 'cashier', label: 'Min Cashiers / Day' },
                  { key: 'security', label: 'Min Security / Day' },
                ].map((item) => (
                  <div key={item.key}>
                    <label className="block text-xs text-[#BDD0E2] mb-1">{item.label}</label>
                    <input
                      type="number"
                      min="0"
                      max="50"
                      value={coverageTargets[item.key]}
                      onChange={(e) => updateCoverageTarget(item.key, e.target.value)}
                      className="cmd-input w-full h-9 px-2.5 text-sm"
                    />
                  </div>
                ))}
              </div>
            )}

            <div className="flex flex-wrap gap-1.5">
              {ROLE_FILTERS.map((f) => {
                const count = f.value === 'all' ? allStaff.length : allStaff.filter((s) => s.role === f.value).length;
                if (f.value !== 'all' && count === 0) return null;
                const active = roleFilter === f.value;
                return (
                  <SatinButton variant={active ? 'primary' : 'secondary'}
                    key={f.value}
                    type="button"
                    onClick={() => setRoleFilter(f.value)}
                    className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                      active
                        ? 'border-[#1054AE]/60 text-white'
                        : 'border-[#445E77] text-[#BDD0E2] hover:text-white'
                    }`}
                  >
                    {f.label} ({count})
                  </SatinButton>
                );
              })}
            </div>
          </CobaltSection>

          {/* Schedule Grid / LoadError / Empty State */}
          {loading ? (
            <div className="py-16 flex justify-center">
              <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
            </div>
          ) : loadError ? (
            <LoadError message={loadError} onRetry={() => fetchData()} />
          ) : allStaff.length === 0 ? (
            <div className="cmd-panel p-10 text-center space-y-3">
              <Users className="w-12 h-12 text-[#7F97B0] mx-auto" />
              <h2 className="text-lg font-bold text-white">No Active Staff Found</h2>
              <p className="text-sm text-[#BDD0E2]">
                Add Active Employees On The Staff Management Page To Build Your Weekly Schedule.
              </p>
              <button
                type="button"
                onClick={() => router.push('/commander/staff')}
                className="cmd-btn cmd-btn-primary px-5 py-2.5 text-sm"
              >
                Go To Staff Management
              </button>
            </div>
          ) : filteredStaff.length === 0 ? (
            <div className="cmd-panel p-8 text-center">
              <p className="text-sm text-[#BDD0E2]">No Staff Matched Your Filter Criteria.</p>
            </div>
          ) : (
            <div className="pb-20">
              <div className="overflow-x-auto cmd-panel">
                <table className="w-full border-collapse min-w-[760px] schedule-table">
                  <thead>
                    <tr className="border-b-2 border-[#445E77] bg-[#0A1829]">
                      <th className="sticky left-0 bg-[#0A1829] z-10 w-44 p-3 text-left text-xs font-bold text-[#BDD0E2] uppercase tracking-wider border-r border-[#445E77]">
                        Employee
                      </th>
                      {weekDays.map((day) => (
                        <th
                          key={day.date}
                          className={`p-2.5 text-center min-w-[108px] border-r border-[#445E77] ${
                            day.isToday ? 'bg-[#0C55C0]/20' : 'bg-[#0A1829]'
                          }`}
                        >
                          <p className="text-xs font-bold text-[#BDD0E2]">{titleCase(day.label)}</p>
                          <p className={`text-sm font-extrabold ${day.isToday ? 'text-[#F2F7FF]' : 'text-white'}`}>
                            {day.month} {day.dayNum}
                          </p>
                        </th>
                      ))}
                      <th className="p-2.5 text-center w-20 bg-[#0A1829] text-xs font-bold text-[#BDD0E2] uppercase">
                        Hours
                      </th>
                    </tr>
                  </thead>

                  <tbody>
                    {filteredStaff.map((person) => {
                      const personWeekShifts = weekShifts.filter((s) => String(s.staff_id) === String(person.id));
                      const personHours = personWeekShifts.reduce((sum, s) => sum + shiftHours(s.start_time, s.end_time), 0);
                      const roleColor = ROLE_COLORS[person.role] || '#9FB3C8';

                      return (
                        <tr key={person.id} className="border-t border-[#2A4560]">
                          {/* Employee Name */}
                          <td className="sticky left-0 bg-[#040D18] z-10 p-2.5 border-r border-[#445E77]">
                            <div className="flex items-center gap-2.5">
                              <div
                                className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-extrabold text-white flex-shrink-0 no-print"
                                style={{ background: `${roleColor}35`, border: `1px solid ${roleColor}66` }}
                              >
                                {(person.display_name || '?')[0]?.toUpperCase()}
                              </div>
                              <div className="min-w-0">
                                <p className="text-sm font-semibold text-white truncate max-w-[125px]">
                                  {titleCase(person.display_name || 'Staff')}
                                </p>
                                <p className="text-xs font-semibold text-[#BDD0E2]">
                                  {formatRoleLabel(person.role)}
                                </p>
                              </div>
                            </div>
                          </td>

                          {/* Day Cells */}
                          {weekDays.map((day) => {
                            const dayShifts = getShiftsFor(person.id, day.date);
                            return (
                              <td
                                key={day.date}
                                className={`p-1.5 align-top border-r border-[#2A4560]/60 ${
                                  day.isToday ? 'bg-[#0C55C0]/10' : ''
                                }`}
                              >
                                <div className="flex flex-col gap-1.5">
                                  {dayShifts.map((s) => (
                                    <SatinButton variant="secondary"
                                      key={s.id}
                                      type="button"
                                      disabled={!isManager}
                                      onClick={() => {
                                        if (isManager) {
                                          setShiftModalState({ mode: 'edit', shift: s });
                                        }
                                      }}
                                      className={`w-full text-left rounded-lg px-2 py-1.5 text-xs font-semibold transition-colors ${
                                        isManager ? 'cursor-pointer hover:brightness-125' : 'cursor-default'
                                      }`}
                                      style={{ border: `1px solid ${roleColor}55`, color: '#F2F7FF' }}
                                      title={isManager ? 'Tap To Edit Or Delete Shift' : undefined}
                                    >
                                      <div className="leading-snug">{formatTime12(s.start_time)}</div>
                                      <div className="leading-snug text-[#BDD0E2]">{formatTime12(s.end_time)}</div>
                                      {s.notes && (
                                        <div className="text-xs text-[#F2F7FF] truncate mt-0.5">{s.notes}</div>
                                      )}
                                    </SatinButton>
                                  ))}

                                  {isManager && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setShiftModalState({
                                          mode: 'add',
                                          defaultDate: day.date,
                                          defaultStaffId: person.id,
                                        })
                                      }
                                      aria-label={`Add Shift For ${person.display_name} On ${day.label} ${day.dayNum}`}
                                      title="Add Shift"
                                      className={`no-print w-full rounded-lg border border-dashed border-[#445E77]/70 hover:border-[#1054AE] hover:bg-[#0C55C0]/15 flex items-center justify-center text-[#7F97B0] hover:text-[#F2F7FF] transition-colors ${
                                        dayShifts.length > 0 ? 'h-7' : 'h-11'
                                      }`}
                                    >
                                      <Plus className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </div>
                              </td>
                            );
                          })}

                          {/* Weekly Hours */}
                          <td className="p-2.5 text-center">
                            <p
                              className={`text-sm font-extrabold ${
                                personHours > 40
                                  ? 'text-[#EF4444]'
                                  : personHours > 0
                                    ? 'text-white'
                                    : 'text-[#7F97B0]'
                              }`}
                            >
                              {personHours > 0 ? `${personHours}h` : '-'}
                            </p>
                            {personHours > 40 && (
                              <span className="text-xs text-[#FCA5A5] font-semibold">OT</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>

                  {/* Daily Role Coverage Gap Summary Footer Row (SC-P1-2) */}
                  <tfoot>
                    <tr className="border-t-2 border-[#445E77] bg-[#0A1829]">
                      <td className="sticky left-0 bg-[#0A1829] z-10 p-2.5 border-r border-[#445E77]">
                        <p className="text-xs font-bold text-[#F2F7FF] uppercase">Daily Coverage</p>
                        <p className="text-xs text-[#9FB3C8]">Staff &amp; Gap Check</p>
                      </td>
                      {dailyCoverage.map((col) => (
                        <td key={col.date} className="p-2 align-top border-r border-[#445E77]/60 text-center">
                          <div className="text-xs font-bold text-white mb-1">{col.counts.total} Total</div>
                          <div className="flex flex-wrap justify-center gap-1 text-xs">
                            <span className={col.counts.dealer < coverageTargets.dealer ? 'text-[#FCA5A5] font-bold' : 'text-[#BDD0E2]'}>
                              D:{col.counts.dealer}
                            </span>
                            <span className={col.counts.floor < coverageTargets.floor ? 'text-[#FCA5A5] font-bold' : 'text-[#F2F7FF]'}>
                              F:{col.counts.floor}
                            </span>
                            <span className={col.counts.cashier < coverageTargets.cashier ? 'text-[#FCA5A5] font-bold' : 'text-[#F2F7FF]'}>
                              C:{col.counts.cashier}
                            </span>
                            {coverageTargets.security > 0 || col.counts.security > 0 ? (
                              <span className={col.counts.security < coverageTargets.security ? 'text-[#FCA5A5] font-bold' : 'text-[#BDD0E2]'}>
                                S:{col.counts.security}
                              </span>
                            ) : null}
                          </div>
                          {col.gaps.length > 0 ? (
                            <div className="mt-1 px-1.5 py-0.5 rounded bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs font-semibold text-[#FCA5A5]">
                              {col.gaps.map((g) => `-${g.need - g.have} ${g.label}`).join(', ')}
                            </div>
                          ) : (
                            <div className="mt-1 text-xs text-[#F2F7FF] font-semibold">Covered</div>
                          )}
                        </td>
                      ))}
                      <td className="p-2 text-center">
                        <p className="text-xs font-bold text-[#F2F7FF]">{totalHours.toFixed(0)}h</p>
                        <p className="text-xs text-[#9FB3C8]">Week</p>
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              {/* Add Shift FAB (Managers only) */}
              {isManager && (
                <SatinButton variant="primary"
                  type="button"
                  onClick={() => setShiftModalState({ mode: 'add', defaultDate: null, defaultStaffId: null })}
                  aria-label="Add Shift"
                  title="Add Shift"
                  className="no-print fixed bottom-6 right-6 w-14 h-14 rounded-full border-2 border-[#1054AE]/60 text-white shadow-lg flex items-center justify-center hover:bg-[#1054AE] z-20"
                >
                  <Plus className="w-7 h-7" />
                </SatinButton>
              )}
            </div>
          )}
        </main>

        {/* Toast */}
        {toast && (
          <div
            role="status"
            className="no-print fixed top-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl text-sm font-semibold text-white shadow-xl"
            style={{ background: toast.type === 'success' ? '#1054AE' : '#DC2626' }}
          >
            {toast.msg}
          </div>
        )}

        {/* Add / Edit Shift Modal */}
        {shiftModalState && (
          <ShiftModal
            mode={shiftModalState.mode}
            shift={shiftModalState.shift || null}
            allStaff={allStaff}
            existingShifts={weekShifts}
            defaultDate={shiftModalState.defaultDate}
            defaultStaffId={shiftModalState.defaultStaffId}
            weekDays={weekDays}
            onClose={() => setShiftModalState(null)}
            onCreate={createShift}
            onUpdate={updateShift}
            onDelete={deleteShift}
          />
        )}

        {/* Copy Previous Week Confirm Modal */}
        <SatinDialog
          id="schedule-copy-week"
          open={showCopyConfirm}
          labelledBy="copy-week-title"
          sheetClassName="max-w-md p-5 space-y-4"
          onDismiss={() => { if (!copyingWeek) setShowCopyConfirm(false); }}
          disableEscape={copyingWeek}
        >
          <div className="flex items-center justify-between">
            <h2 id="copy-week-title" className="text-lg font-bold text-white flex items-center gap-2">
              <Copy className="w-5 h-5 text-[#F2F7FF]" />
              Copy Previous Week
            </h2>
            <SatinButton
              variant="ghost"
              onClick={() => setShowCopyConfirm(false)}
              disabled={copyingWeek}
              aria-label="Close Dialog"
              className="p-2 text-[#BDD0E2] hover:text-white"
            >
              <X className="w-5 h-5" />
            </SatinButton>
          </div>
          <p className="text-sm text-[#BDD0E2]">
            Copy All Scheduled Shifts From <strong className="text-white">{prevWeekLabel}</strong> Into <strong className="text-white">{weekLabel}</strong>? Duplicate Shifts Already On This Week Will Be Skipped Automatically.
          </p>
          <div className="flex gap-3">
            <SatinButton
              variant="secondary"
              onClick={() => setShowCopyConfirm(false)}
              disabled={copyingWeek}
              className="flex-1 h-11"
            >
              Cancel
            </SatinButton>
            <SatinButton
              variant="primary"
              disabled={copyingWeek}
              onClick={handleCopyPreviousWeek}
              className="flex-1 h-11 disabled:opacity-50"
            >
              {copyingWeek ? 'Copying...' : 'Copy Shifts'}
            </SatinButton>
          </div>
        </SatinDialog>

        {/* Broadcast Modal with Contact Readiness Preview */}
        {showBroadcastModal && (
          <BroadcastModal
            weekLabel={weekLabel}
            totalShifts={totalShifts}
            staffCount={staffWithShifts}
            contactReadiness={contactReadiness}
            broadcasting={broadcasting}
            result={broadcastResult}
            onSend={broadcastSchedule}
            onClose={() => { setShowBroadcastModal(false); setBroadcastResult(null); }}
          />
        )}
      </div>

      <InlineStyle css={`
        .print-only-header { display: none; }
        @media print {
          .no-print, header, nav, [data-page-image-header], [data-page-bar] { display: none !important; }
          .print-only-header { display: block !important; margin-bottom: 12px; color: #000 !important; }
          .print-only-header h2 { margin: 0; font-size: 18px; font-weight: 800; color: #000 !important; }
          .print-only-header p { margin: 2px 0 0; font-size: 12px; color: #333 !important; }
          .schedule-print-root, .schedule-print-root * {
            background: #FFFFFF !important;
            color: #111111 !important;
            border-color: #999999 !important;
            box-shadow: none !important;
          }
          .schedule-table { width: 100% !important; min-width: 0 !important; font-size: 11px !important; }
        }
      `} />

      </CobaltWorkspace>
    </CommanderLayout>
  );
}

// ═══════════════════════════════════════════════════════════════
// ADD / EDIT SHIFT MODAL (With Overlap Detection & Confirmed Delete)
// ═══════════════════════════════════════════════════════════════

function ShiftModal({
  mode,
  shift,
  allStaff,
  existingShifts,
  defaultDate,
  defaultStaffId,
  weekDays,
  onClose,
  onCreate,
  onUpdate,
  onDelete,
}) {
  const isEditing = mode === 'edit' && Boolean(shift);
  const [staffId, setStaffId] = useState(shift?.staff_id || defaultStaffId || '');
  const [date, setDate] = useState(shift?.shift_date || defaultDate || weekDays[0]?.date || '');
  const [startTime, setStartTime] = useState(shift?.start_time ? shift.start_time.slice(0, 5) : '14:00');
  const [endTime, setEndTime] = useState(shift?.end_time ? shift.end_time.slice(0, 5) : '22:00');
  const [notes, setNotes] = useState(shift?.notes || '');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [formError, setFormError] = useState('');

  const selectedStaff = allStaff.find((s) => String(s.id) === String(staffId));
  const hours = shiftHours(startTime, endTime);

  // Client-side overlap check against other shifts for same staff on same day
  const overlappingShift = useMemo(() => {
    if (!staffId || !date || !startTime || !endTime) return null;
    return existingShifts.find(
      (s) =>
        String(s.staff_id) === String(staffId) &&
        s.shift_date === date &&
        (!isEditing || String(s.id) !== String(shift.id)) &&
        shiftsOverlapClient(startTime, endTime, s.start_time, s.end_time)
    );
  }, [staffId, date, startTime, endTime, existingShifts, isEditing, shift]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (savingRef.current) return;
    setFormError('');
    if (!staffId || !date || !startTime || !endTime) return;
    if (overlappingShift) {
      setFormError(
        `Overlaps Existing Shift (${formatTime12(overlappingShift.start_time)} - ${formatTime12(overlappingShift.end_time)})`
      );
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const payload = {
        staff_id: staffId,
        staff_name: selectedStaff?.display_name || shift?.staff_name || '',
        staff_role: selectedStaff?.role || shift?.staff_role || 'staff',
        shift_date: date,
        start_time: startTime,
        end_time: endTime,
        notes: notes.trim() || null,
      };
      const res = isEditing ? await onUpdate(shift.id, payload) : await onCreate(payload);
      if (res && !res.success) {
        setFormError(res.error || 'Failed To Save Shift');
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (savingRef.current) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const res = await onDelete(shift.id);
      if (res && !res.success) {
        setFormError(res.error || 'Failed To Delete Shift');
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const presets = [
    { label: 'Morning', start: '08:00', end: '16:00' },
    { label: 'Day', start: '10:00', end: '18:00' },
    { label: 'Swing', start: '14:00', end: '22:00' },
    { label: 'Night', start: '18:00', end: '02:00' },
    { label: 'Graveyard', start: '22:00', end: '06:00' },
  ];

  return (
    <SatinDialog
      id="schedule-shift-form"
      open
      labelledBy="shift-modal-title"
      sheetClassName="max-w-md max-h-[90vh] overflow-y-auto"
      onDismiss={() => { if (!saving) onClose(); }}
      disableEscape={saving}
    >
      <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
        <h2 id="shift-modal-title" className="text-lg font-bold text-white flex items-center gap-2">
          {isEditing ? <Edit2 className="w-5 h-5 text-[#F2F7FF]" /> : <Plus className="w-5 h-5 text-[#F2F7FF]" />}
          {isEditing ? 'Edit Shift' : 'Add Shift'}
        </h2>
        <SatinButton
          variant="ghost"
          onClick={onClose}
          disabled={saving}
          aria-label="Close Shift Dialog"
          className="p-2 text-[#BDD0E2] hover:text-white"
        >
          <X className="w-5 h-5" />
        </SatinButton>
      </div>

      <form onSubmit={handleSubmit} className="p-4 space-y-4">
        {formError && (
          <div role="alert" className="p-3 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/40 text-xs text-[#FCA5A5]">
            {formError}
          </div>
        )}

        {overlappingShift && !formError && (
          <div role="alert" className="p-3 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/40 text-xs text-[#FCA5A5] flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-[#EF4444] flex-shrink-0" />
            <span>
              Conflicts With Existing Shift ({formatTime12(overlappingShift.start_time)} - {formatTime12(overlappingShift.end_time)})
            </span>
          </div>
        )}

        {/* Employee Picker */}
        <div>
          <label htmlFor="shift-employee-select" className="block text-sm font-semibold text-white mb-1">Employee</label>
          <select
            id="shift-employee-select"
            value={staffId}
            onChange={(e) => setStaffId(e.target.value)}
            className="cmd-input w-full h-11 px-3 text-sm"
            required
          >
            <option value="">Select Employee...</option>
            {allStaff.map((s) => (
              <option key={s.id} value={s.id}>
                {titleCase(s.display_name || 'Staff')} - {formatRoleLabel(s.role)}
              </option>
            ))}
          </select>
        </div>

        {/* Date Picker */}
        <div>
          <span className="block text-sm font-semibold text-white mb-1">Day</span>
          <div className="grid grid-cols-7 gap-1">
            {weekDays.map((day) => {
              const selected = date === day.date;
              return (
                <SatinButton
                  key={day.date}
                  variant={selected ? 'primary' : 'secondary'}
                  pressed={selected}
                  onClick={() => setDate(day.date)}
                  className={`py-2 px-1 rounded-lg text-xs font-semibold text-center flex-col gap-0 ${
                    selected
                      ? 'text-white'
                      : day.isToday
                        ? 'text-[#F2F7FF]'
                        : 'text-[#BDD0E2]'
                  }`}
                >
                  <div>{day.label}</div>
                  <div className="text-sm font-extrabold">{day.dayNum}</div>
                </SatinButton>
              );
            })}
          </div>
        </div>

        {/* Quick Presets */}
        <div>
          <span className="block text-sm font-semibold text-white mb-1">Quick Presets</span>
          <div className="flex flex-wrap gap-1.5">
            {presets.map((p) => {
              const active = startTime === p.start && endTime === p.end;
              return (
                <SatinChip
                  key={p.label}
                  selected={active}
                  onClick={() => { setStartTime(p.start); setEndTime(p.end); setFormError(''); }}
                  className="px-3 py-1.5 text-xs font-semibold"
                >
                  {p.label}
                </SatinChip>
              );
            })}
          </div>
        </div>

        {/* Time Pickers */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="shift-start-time" className="block text-xs font-semibold text-[#BDD0E2] mb-1">Start Time</label>
            <input
              id="shift-start-time"
              type="time"
              value={startTime}
              onChange={(e) => { setStartTime(e.target.value); setFormError(''); }}
              className="cmd-input w-full h-11 px-3 text-sm"
              required
            />
          </div>
          <div>
            <label htmlFor="shift-end-time" className="block text-xs font-semibold text-[#BDD0E2] mb-1">End Time</label>
            <input
              id="shift-end-time"
              type="time"
              value={endTime}
              onChange={(e) => { setEndTime(e.target.value); setFormError(''); }}
              className="cmd-input w-full h-11 px-3 text-sm"
              required
            />
          </div>
        </div>

        {hours > 0 && (
          <p className="text-xs text-[#F2F7FF] text-center flex items-center justify-center gap-1.5 font-semibold">
            <Clock className="w-3.5 h-3.5" />
            <span>{hours} Hours</span>
          </p>
        )}

        {/* Notes */}
        <div>
          <label htmlFor="shift-notes" className="block text-xs font-semibold text-[#BDD0E2] mb-1">Notes (Optional)</label>
          <input
            id="shift-notes"
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="e.g., Training Shift, Cover For Main Game..."
            className="cmd-input w-full h-10 px-3 text-sm"
          />
        </div>

        {/* Delete Shift (Edit mode only, with confirmation step) */}
        {isEditing && (
          <div className="pt-2 border-t border-[#445E77]">
            <SatinButton
              variant="danger"
              disabled={saving}
              onClick={handleConfirmDelete}
              className={`w-full h-11 sm:h-10 text-xs font-semibold flex items-center justify-center gap-1.5 ${
                confirmDelete ? 'ring-2 ring-[#EF4444]' : ''
              }`}
            >
              <Trash2 className="w-4 h-4" />
              <span>{confirmDelete ? 'Tap Again To Confirm Delete Shift' : 'Delete Shift'}</span>
            </SatinButton>
          </div>
        )}

        {/* Submit */}
        <div className="flex gap-3 pt-1">
          <SatinButton variant="secondary" onClick={onClose} disabled={saving} className="flex-1 h-11">
            Cancel
          </SatinButton>
          <SatinButton
            type="submit"
            variant="primary"
            disabled={saving || !staffId || !date || Boolean(overlappingShift)}
            className="flex-1 h-11 disabled:opacity-50"
          >
            {saving ? 'Saving...' : isEditing ? 'Save Shift' : 'Add Shift'}
          </SatinButton>
        </div>
      </form>
    </SatinDialog>
  );
}

// ═══════════════════════════════════════════════════════════════
// BROADCAST MODAL (With Staff Contact Readiness Indicator)
// ═══════════════════════════════════════════════════════════════

function BroadcastModal({
  weekLabel,
  totalShifts,
  staffCount,
  contactReadiness,
  broadcasting,
  result,
  onSend,
  onClose,
}) {
  const missingPhone = Math.max(0, (contactReadiness?.total || 0) - (contactReadiness?.withPhone || 0));
  const missingEmail = Math.max(0, (contactReadiness?.total || 0) - (contactReadiness?.withEmail || 0));

  return (
    <SatinDialog
      id="schedule-broadcast"
      open
      labelledBy="broadcast-modal-title"
      sheetClassName="max-w-sm"
      onDismiss={() => { if (!broadcasting) onClose(); }}
      disableEscape={broadcasting}
    >
      <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
        <h2 id="broadcast-modal-title" className="text-lg font-bold text-white flex items-center gap-2">
          <Send className="w-5 h-5 text-[#F2F7FF]" />
          Send Schedule
        </h2>
        <SatinButton
          variant="ghost"
          onClick={onClose}
          disabled={broadcasting}
          aria-label="Close Broadcast Dialog"
          className="p-2 text-[#BDD0E2] hover:text-white"
        >
          <X className="w-5 h-5" />
        </SatinButton>
      </div>

      <div className="p-4 space-y-4">
        <div className="bg-[#040D18] rounded-xl p-3 text-center border border-[#445E77]">
          <p className="text-xs text-[#BDD0E2]">{weekLabel}</p>
          <p className="text-2xl font-extrabold text-white mt-0.5">{totalShifts} Shifts</p>
          <p className="text-xs text-[#BDD0E2]">For {staffCount} Scheduled Staff</p>
        </div>

        {/* Contact Readiness Preview (SC-P1-3) */}
        <div className="bg-[#0A1829] rounded-xl p-3 border border-[#445E77] space-y-1.5 text-xs">
          <p className="font-bold text-[#F2F7FF] uppercase">Contact Readiness</p>
          <div className="flex items-center justify-between">
            <span className="text-[#BDD0E2]">SMS Phone On File:</span>
            <span className={missingPhone > 0 ? 'text-[#F2F7FF] font-semibold' : 'text-[#F2F7FF] font-semibold'}>
              {contactReadiness?.withPhone || 0} / {contactReadiness?.total || 0}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[#BDD0E2]">Email On File:</span>
            <span className={missingEmail > 0 ? 'text-[#F2F7FF] font-semibold' : 'text-[#F2F7FF] font-semibold'}>
              {contactReadiness?.withEmail || 0} / {contactReadiness?.total || 0}
            </span>
          </div>
        </div>

        {result ? (
          <div className="bg-[#1054AE]/15 border border-[#1054AE]/40 rounded-xl p-4 text-center space-y-1">
            <CheckCircle2 className="w-8 h-8 text-[#F2F7FF] mx-auto" />
            <p className="text-sm font-bold text-[#F2F7FF]">Schedule Sent</p>
            <p className="text-xs text-[#BDD0E2]">
              {result.notified_staff ?? result.sent ?? 0} Staff Notified | {result.skipped || 0} Skipped | {result.failed || 0} Failed
            </p>
            {(result.sent_sms > 0 || result.sent_email > 0) && (
              <p className="text-xs text-[#9FB3C8]">
                SMS: {result.sent_sms || 0} | Email: {result.sent_email || 0}
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <SatinButton
              variant="primary"
              onClick={() => onSend('sms')}
              disabled={broadcasting || totalShifts === 0}
              className="w-full h-11 text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {broadcasting ? <Loader2 className="w-4 h-4 animate-spin" /> : <MessageSquare className="w-4 h-4" />}
              <span>{broadcasting ? 'Sending...' : 'Send Via SMS'}</span>
            </SatinButton>
            <SatinButton
              variant="secondary"
              onClick={() => onSend('email')}
              disabled={broadcasting || totalShifts === 0}
              className="w-full h-11 text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <Mail className="w-4 h-4" />
              <span>Send Via Email</span>
            </SatinButton>
            <SatinButton
              variant="secondary"
              onClick={() => onSend('both')}
              disabled={broadcasting || totalShifts === 0}
              className="w-full h-11 sm:h-10 text-xs font-semibold flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <span>Send Both (SMS + Email)</span>
            </SatinButton>
          </div>
        )}
      </div>
    </SatinDialog>
  );
}
