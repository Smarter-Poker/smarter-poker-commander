import CobaltWorkspace, { CobaltMetrics, CobaltSection } from '../../src/components/commander/shared/CobaltWorkspace';
/**
 * Commander - Staff Time Clock
 * Badge Scan Then 4-Digit PIN To Clock In, PIN Or Badge To Clock Out, Break Tracking,
 * Manager Timecard Corrections & Force Clock-Out, Pay-Period Overtime & CSV Export.
 * NO EMOJIS - Lucide icons only. #SMARTERDESIGN compliant.
 */
import { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/router';
import dynamic from 'next/dynamic';
import SEOHead from '../../src/components/seo/SEOHead';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import {
  Clock,
  ScanLine,
  UserCheck,
  LogIn,
  LogOut,
  Camera,
  X,
  AlertCircle,
  CheckCircle,
  Timer,
  Users,
  Coffee,
  Delete,
  Download,
  DollarSign,
  Edit2,
  KeyRound,
  Moon,
  RefreshCw,
} from 'lucide-react';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { JAQK_SAMPLE_STAFF_BADGE, isClubJaqkDemoBrowserSession } from '../../src/lib/commander/clubJaqkDemoSession';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip, SatinDialog } from '../../src/components/commander/shared/Satin';
import { apiData, apiError, apiFailed, asArray, asObject, readJson } from '../../src/lib/commander/apiShape';
import { addDaysToKey, browserTimeZone, businessDateKey, zonedParts } from '../../src/lib/commander/businessDate';
import useClientNow from '../../src/hooks/useClientNow';
import useVisibilityPolling from '../../src/hooks/useVisibilityPolling';
import useEscapeToClose from '../../src/hooks/useEscapeToClose';
import { useBusinessDate } from '../../src/hooks/useVenueTimeZone';
import {
  HARDWARE_SCAN_EVENT,
  isMemberCardScan,
  isStaffBadgeScan,
} from '../../src/lib/commander/hardwareWedge';
import { PIN_PAD_KEYS, usePinPadKeys } from '../../src/lib/commander/usePinPadKeys';
import { playScanTone, recordScanTelemetry } from '../../src/lib/commander/scanFeedback';

const TokePoolModal = dynamic(
  () => import('../../src/components/commander/dealers/TokePoolModal'),
  { ssr: false }
);

const ROLE_LABELS = {
  owner: 'Owner',
  manager: 'Manager',
  dualrate: 'Dual Rate',
  floor: 'Floor',
  brush: 'Brush',
  cashier: 'Cashier',
  dealer: 'Dealer',
  security: 'Security',
};

function formatRole(role) {
  if (!role) return 'Staff';
  const lower = String(role).toLowerCase();
  if (ROLE_LABELS[lower]) return ROLE_LABELS[lower];
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function extractError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  return fallback;
}

function formatDateTimeInputValue(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = zonedParts(d, browserTimeZone());
  if (!p) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

export function formatShiftDuration(hours, isClosed = true) {
  if (hours === null || hours === undefined || Number.isNaN(Number(hours))) {
    return isClosed ? '--' : '0m';
  }
  const num = Math.max(0, Number(hours));
  const totalMinutes = Math.round(num * 60);
  if (totalMinutes < 1) return '<1m';
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

// How long a scanned badge waits for its PIN before the clock forgets it.
const BADGE_HOLD_MS = 45 * 1000;

export default function TimeClock() {
  const router = useRouter();
  useEffect(() => { busEmit.sessionStart('commander-time-clock'); }, []);

  const [nowMs, setNowMs] = useClientNow({ asNumber: true });
  const { today, timeZone } = useBusinessDate();

  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const venueIdRef = useRef(null);

  const [entries, setEntries] = useState([]);
  const [byStaff, setByStaff] = useState([]);
  const [summary, setSummary] = useState({
    total_entries: 0,
    on_shift: 0,
    on_break: 0,
    total_hours: 0,
    regular_hours: 0,
    overtime_hours: 0,
  });

  // Punch mode & UI state
  const [punchMode, setPunchMode] = useState('pin'); // 'pin' | 'qr'
  const [punchAction, setPunchAction] = useState('auto'); // 'auto' | 'break_start' | 'break_end'
  const [pinDigits, setPinDigits] = useState('');
  const [manualQR, setManualQR] = useState('');
  // Clock-in is badge first, then that person's PIN. The scanned badge waits
  // here for its PIN; it is dropped after BADGE_HOLD_MS so the next person at
  // the clock never types a PIN against someone else's badge.
  const [pendingBadge, setPendingBadge] = useState(null); // { code, staffName }
  const pendingBadgeRef = useRef(null);
  const pendingBadgeTimerRef = useRef(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const forceClockOutRef = useRef(false);
  const saveTimecardRef = useRef(false);

  // Camera QR state
  const [scanning, setScanning] = useState(false);
  const [barcodeUnsupported, setBarcodeUnsupported] = useState(false);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const scanIntervalRef = useRef(null);

  // Date range / pay-period filter
  const [rangeMode, setRangeMode] = useState('today'); // 'today' | 'week' | 'pay_period' | 'custom'
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');

  // Manager edit / force clock-out state
  const [editingEntry, setEditingEntry] = useState(null);
  const [confirmForceOutId, setConfirmForceOutId] = useState(null);
  const [showTokePoolModal, setShowTokePoolModal] = useState(false);
  const [payrollFormat, setPayrollFormat] = useState('gusto');
  const [exportingServerPayroll, setExportingServerPayroll] = useState(false);

  // Feedback state
  const [scanResult, setScanResult] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const resultTimerRef = useRef(null);

  useEffect(() => {
    venueIdRef.current = venueId;
  }, [venueId]);

  // Populate custom date defaults once business date is known (hydration-safe)
  useEffect(() => {
    if (today) {
      setCustomStart((prev) => prev || today);
      setCustomEnd((prev) => prev || today);
    }
  }, [today]);

  // Auth guard
  useEffect(() => {
    const stored = getStaffSession();
    if (!stored) {
      router.push('/commander/login').catch(() => {});
      return;
    }
    try {
      const data = JSON.parse(stored);
      if (!data.venue_id) {
        router.push('/commander/login').catch(() => {});
        return;
      }
      setStaff(data);
      setVenueId(data.venue_id);
      venueIdRef.current = data.venue_id;
    } catch {
      router.push('/commander/login').catch(() => {});
    }
  }, [router]);

  // Align with backend MANAGER_ROLES (owner, manager, admin)
  const isManager = Boolean(
    staff && ['owner', 'manager', 'admin'].includes(String(staff.role || '').trim().toLowerCase())
  );

  // Fetch time clock entries
  const fetchEntries = useCallback(async (signal) => {
    const vid = venueIdRef.current || venueId;
    if (!vid) return;
    try {
      const params = new URLSearchParams({ venue_id: String(vid) });
      if (rangeMode === 'custom' && customStart && customEnd) {
        params.set('start_date', customStart);
        params.set('end_date', customEnd);
      } else if (rangeMode !== 'custom') {
        params.set('range', rangeMode);
      }

      const res = await commanderFetch(`/api/commander/time-clock?${params.toString()}`, {
        ...(signal ? { signal } : {}),
      });
      const data = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, data)) {
        setLoadError(apiError(res, data, 'Time Clock Entries'));
        return;
      }
      setLoadError('');
      const payload = apiData(data);
      setEntries(asArray(payload.entries));
      setByStaff(asArray(payload.by_staff));
      setSummary({
        total_entries: 0,
        on_shift: 0,
        on_break: 0,
        total_hours: 0,
        regular_hours: 0,
        overtime_hours: 0,
        ...asObject(payload.summary),
      });
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setLoadError('Could Not Load Time Clock Entries');
      console.warn('Fetch entries error:', err);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId, rangeMode, customStart, customEnd]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    fetchEntries(ctrl.signal);
    return () => ctrl.abort();
  }, [venueId, fetchEntries]);

  useCommanderSync(venueId, () => fetchEntries(), { entities: ['staff'] });
  useVisibilityPolling(() => { fetchEntries(); }, 30000, { enabled: Boolean(venueId) });
  useVisibilityPolling(() => setNowMs(Date.now()), 30000, { enabled: Boolean(venueId) });

  // Stop camera & clear interval
  const stopCamera = useCallback(() => {
    if (scanIntervalRef.current) {
      clearInterval(scanIntervalRef.current);
      scanIntervalRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setScanning(false);
    setBarcodeUnsupported(false);
  }, []);

  // Unmount cleanup for camera tracks, scan interval, and result timer (TC-P0-3)
  useEffect(() => {
    return () => {
      stopCamera();
      if (resultTimerRef.current) clearTimeout(resultTimerRef.current);
    };
  }, [stopCamera]);

  const clearPendingBadge = useCallback(() => {
    if (pendingBadgeTimerRef.current) {
      clearTimeout(pendingBadgeTimerRef.current);
      pendingBadgeTimerRef.current = null;
    }
    pendingBadgeRef.current = null;
    setPendingBadge(null);
  }, []);

  const holdBadgeForPin = useCallback((code, staffName) => {
    if (pendingBadgeTimerRef.current) clearTimeout(pendingBadgeTimerRef.current);
    const held = { code, staffName: staffName || 'Staff' };
    pendingBadgeRef.current = held;
    setPendingBadge(held);
    pendingBadgeTimerRef.current = setTimeout(() => {
      pendingBadgeTimerRef.current = null;
      pendingBadgeRef.current = null;
      setPendingBadge(null);
      setPinDigits('');
    }, BADGE_HOLD_MS);
  }, []);

  useEffect(() => () => {
    if (pendingBadgeTimerRef.current) clearTimeout(pendingBadgeTimerRef.current);
  }, []);

  // Unified punch handler (PIN or QR) with double-submit lock & real error surfacing
  const handlePunch = useCallback(async ({ qr_code: scannedCode, pin_code, actionOverride }) => {
    // A new badge scan replaces a waiting one; a PIN is sent with the badge it follows.
    if (scannedCode) clearPendingBadge();
    const heldBadge = !scannedCode && pin_code ? pendingBadgeRef.current : null;
    const qr_code = scannedCode || heldBadge?.code || null;
    const vid = venueIdRef.current;
    if (!vid) {
      setError('Venue Session Not Ready. Please Refresh.');
      return;
    }
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError('');
    setScanResult(null);

    try {
      const body = {
        venue_id: vid,
        action: actionOverride || punchAction || 'auto',
      };
      if (pin_code) body.pin_code = pin_code;
      if (qr_code) body.qr_code = qr_code;

      const res = await commanderFetch('/api/commander/time-clock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await readJson(res);
      if (res.ok && data?.success) {
        const resultData = apiData(data);
        setScanResult(resultData);
        setPinDigits('');
        setManualQR('');
        clearPendingBadge();
        playScanTone('success');
        if (qr_code) {
          recordScanTelemetry({
            venueId: vid,
            eventType: 'time_clock_qr_punch',
            message: `Staff Badge QR Punch (${resultData.action || 'auto'}): ${resultData.staff_name || 'Staff'}`,
          });
        }
        broadcastChange('staff');
        if (resultData.action === 'clock_in') {
          busEmit.celebration('confetti');
        }
        fetchEntries();
        if (resultTimerRef.current) clearTimeout(resultTimerRef.current);
        resultTimerRef.current = setTimeout(() => setScanResult(null), 5000);
      } else if (data?.code === 'PIN_REQUIRED' && scannedCode) {
        // Step one of a clock-in: the badge is good, now it needs its PIN.
        playScanTone('success');
        stopCamera();
        setManualQR('');
        setPinDigits('');
        holdBadgeForPin(scannedCode, asObject(data?.data).staff_name);
        setPunchMode('pin');
      } else {
        playScanTone('error');
        setError(extractError(data, `Failed To Process Punch (${res.status})`));
        if (pin_code) setPinDigits('');
        // A PIN alone cannot clock in: take them to the badge step.
        if (data?.code === 'BADGE_REQUIRED') setPunchMode('qr');
      }
    } catch {
      setError('Network Error. Please Try Again.');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [punchAction, fetchEntries, clearPendingBadge, holdBadgeForPin, stopCamera]);

  const handlePunchRef = useRef(handlePunch);
  useEffect(() => {
    handlePunchRef.current = handlePunch;
  }, [handlePunch]);

  // Socket Mobile S740 / USB Wedge Staff Badge QR -> instant Clock-In / Clock-Out / Break
  // Ignored while manager Timecard Edit or Toke Pool modal is open.
  useEffect(() => {
    if (editingEntry || showTokePoolModal) return undefined;
    const onHardwareScan = (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isStaffBadgeScan(parsed) && !isMemberCardScan(parsed)) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;
      event.preventDefault();
      setPinDigits('');
      setPunchMode('qr');
      handlePunchRef.current?.({ qr_code: code });
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [editingEntry, showTokePoolModal]);

  // Start camera: request MediaStream first, then setScanning(true) so <video> mounts
  const startCamera = useCallback(async () => {
    setError('');
    setScanResult(null);
    setBarcodeUnsupported(false);
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('Camera Is Not Available In This Browser. Use PIN Keypad Or Manual QR Entry.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 640 }, height: { ideal: 480 } },
      });
      streamRef.current = stream;
      setScanning(true);
    } catch {
      setError('Camera Access Denied. Use PIN Keypad Or Manual QR Entry Below.');
    }
  }, []);

  // Attach MediaStream AFTER <video ref={videoRef}> is mounted (TC-P0-1 & TC-P0-2)
  useEffect(() => {
    if (!scanning) return undefined;
    const videoEl = videoRef.current;
    const stream = streamRef.current;
    if (!videoEl || !stream) return undefined;

    videoEl.srcObject = stream;
    videoEl.play().catch(() => {});

    if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
      let detector = null;
      try {
        detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      } catch {
        setBarcodeUnsupported(true);
        return undefined;
      }

      scanIntervalRef.current = setInterval(async () => {
        if (!videoRef.current || videoRef.current.readyState < 2 || submittingRef.current) return;
        try {
          const barcodes = await detector.detect(videoRef.current);
          if (barcodes.length > 0 && barcodes[0].rawValue) {
            const code = barcodes[0].rawValue;
            stopCamera();
            handlePunchRef.current({ qr_code: code });
          }
        } catch (e) {
          console.warn('[TimeClock] Barcode detect error:', e?.message || e);
        }
      }, 300);
    } else {
      setBarcodeUnsupported(true);
    }

    return () => {
      if (scanIntervalRef.current) {
        clearInterval(scanIntervalRef.current);
        scanIntervalRef.current = null;
      }
    };
  }, [scanning, stopCamera]);

  // PIN keypad digit entry
  const appendPinDigit = useCallback((digit) => {
    if (submittingRef.current) return;
    setError('');
    setPinDigits((prev) => {
      if (prev.length >= 4) return prev;
      const next = prev + digit;
      if (next.length === 4) {
        setTimeout(() => {
          handlePunchRef.current({ pin_code: next });
        }, 80);
      }
      return next;
    });
  }, []);

  // Keyboard support for the PIN keypad when the PIN tab is active and no modal is open.
  // A badge or card scan never leaves digits here and never punches the clock (usePinPadKeys).
  const pinPadActive = punchMode === 'pin' && !editingEntry && !showTokePoolModal;
  usePinPadKeys({
    active: pinPadActive,
    busy: submitting,
    digits: pinDigits,
    onDigits: (next) => { setError(''); setPinDigits(next); },
    onSubmit: (pin) => handlePunchRef.current({ pin_code: pin }),
    autoSubmit: true,
    restart: Boolean(error),
  });
  useEscapeToClose([
    [pinPadActive && pinDigits.length > 0, () => setPinDigits('')],
    [pinPadActive && Boolean(pendingBadge), () => clearPendingBadge()],
  ]);

  const handleManualSubmit = (e) => {
    e.preventDefault();
    if (manualQR.trim() && !submitting) {
      handlePunch({ qr_code: manualQR.trim() });
    }
  };

  // Manager Force Clock-Out
  const handleForceClockOut = async (entry) => {
    if (confirmForceOutId !== entry.id) {
      setConfirmForceOutId(entry.id);
      setTimeout(() => setConfirmForceOutId((prev) => (prev === entry.id ? null : prev)), 4000);
      return;
    }
    if (forceClockOutRef.current) return;
    forceClockOutRef.current = true;
    setConfirmForceOutId(null);
    setError('');
    try {
      const res = await commanderFetch('/api/commander/time-clock', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: entry.id,
          venue_id: venueId,
          action: 'force_clock_out',
        }),
      });
      const data = await readJson(res);
      if (res.ok && data?.success) {
        broadcastChange('staff');
        fetchEntries();
      } else {
        setError(extractError(data, 'Failed To Force Clock-Out'));
      }
    } catch {
      setError('Network Error. Please Try Again.');
    } finally {
      forceClockOutRef.current = false;
    }
  };

  // Manager Save Edited Timecard
  const handleSaveTimecard = async (entryId, updates) => {
    if (saveTimecardRef.current) return { success: false, error: 'Save Already In Progress' };
    saveTimecardRef.current = true;
    try {
      const res = await commanderFetch('/api/commander/time-clock', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: entryId,
          venue_id: venueId,
          ...updates,
        }),
      });
      const data = await readJson(res);
      if (res.ok && data?.success) {
        setEditingEntry(null);
        broadcastChange('staff');
        fetchEntries();
        return { success: true };
      }
      return { success: false, error: extractError(data, 'Failed To Update Timecard') };
    } catch {
      return { success: false, error: 'Network Error. Please Try Again.' };
    } finally {
      saveTimecardRef.current = false;
    }
  };

  // Zero-dependency Payroll CSV Export (dynamically imports reportExport on click)
  const handleExportPayrollCsv = async () => {
    if (entries.length === 0) return;
    const { escapeCsvCell } = await import('../../src/lib/commander/reportExport');
    const headers = [
      'Employee',
      'Role',
      'Clock-In',
      'Clock-Out',
      'Break Minutes',
      'Hours Worked',
      'Status',
      'Notes',
    ];
    const rows = entries.map((entry) => [
      entry.staff_name || 'Unknown',
      formatRole(entry.staff_role),
      entry.clock_in ? new Date(entry.clock_in).toLocaleString() : '',
      entry.clock_out ? new Date(entry.clock_out).toLocaleString() : entry.is_forgotten ? 'Never Clocked Out' : 'On Shift',
      String(entry.break_minutes || 0),
      entry.hours_worked !== null && entry.hours_worked !== undefined ? String(entry.hours_worked) : '',
      entry.clock_out ? 'Completed' : entry.is_forgotten ? 'Never Clocked Out' : entry.on_break ? 'On Break' : 'On Shift',
      entry.clean_notes || '',
    ]);

    if (byStaff.length > 0) {
      rows.push([]);
      rows.push(['PAYROLL SUMMARY', 'Role', 'Shifts', 'Break Minutes', 'Regular Hours', 'Overtime Hours', 'Total Hours', '']);
      for (const emp of byStaff) {
        rows.push([
          emp.staff_name,
          formatRole(emp.staff_role),
          String(emp.shifts),
          String(emp.break_minutes || 0),
          String(emp.regular_hours),
          String(emp.overtime_hours),
          String(emp.total_hours),
          emp.overtime_hours > 0 ? 'Overtime Flagged' : '',
        ]);
      }
    }

    const csv = [headers, ...rows].map((r) => r.map(escapeCsvCell).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dateTag = today || businessDateKey(new Date(), timeZone || browserTimeZone()) || 'export';
    a.href = url;
    a.download = `payroll-timeclock-${rangeMode}-${dateTag}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const resolveServerPayrollRange = () => {
    const fallbackToday = today || businessDateKey(new Date(), timeZone || browserTimeZone()) || '2026-12-28';
    if (rangeMode === 'custom' && customStart && customEnd) {
      return {
        startDate: customStart <= customEnd ? customStart : customEnd,
        endDate: customStart <= customEnd ? customEnd : customStart,
      };
    }
    if (rangeMode === 'today') {
      return { startDate: fallbackToday, endDate: fallbackToday };
    }
    if (rangeMode === 'week') {
      return { startDate: addDaysToKey(fallbackToday, -6) || fallbackToday, endDate: fallbackToday };
    }
    return { startDate: addDaysToKey(fallbackToday, -13) || fallbackToday, endDate: fallbackToday };
  };

  const handleExportServerPayroll = async () => {
    if (!venueId || !isManager || exportingServerPayroll) return;
    setExportingServerPayroll(true);
    setError('');
    try {
      const { startDate, endDate } = resolveServerPayrollRange();
      const isStaffSignOffSummary = payrollFormat === 'staff_summary';
      const targetFormat = isStaffSignOffSummary ? 'json' : payrollFormat;
      const endpoint = isStaffSignOffSummary
        ? '/api/commander/staff/payroll'
        : '/api/commander/exports/payroll';
      const qs = new URLSearchParams({
        venue_id: String(venueId),
        start_date: startDate,
        end_date: endDate,
        format: targetFormat,
      });
      const res = await commanderFetch(`${endpoint}?${qs.toString()}`);
      if (!res.ok) {
        const errJson = await readJson(res);
        setError(apiError(errJson, 'Could Not Export Server Payroll'));
        return;
      }
      if (targetFormat === 'json') {
        const json = await readJson(res);
        if (apiFailed(res, json)) {
          setError(apiError(json, 'Could Not Export Server Payroll'));
          return;
        }
        const blob = new Blob([JSON.stringify(apiData(json), null, 2)], {
          type: 'application/json;charset=utf-8;',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = isStaffSignOffSummary
          ? `commander-staff-payroll-toke-summary-${venueId}-${startDate}-to-${endDate}.json`
          : `commander-payroll-${venueId}-${startDate}-to-${endDate}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        return;
      }

      const csvText = await res.text();
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `commander-payroll-${targetFormat}-${venueId}-${startDate}-to-${endDate}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch {
      setError('Network Error Exporting Payroll And Toke Settlements');
    } finally {
      setExportingServerPayroll(false);
    }
  };

  const formatTime = (iso) => {
    if (!iso) return '--';
    return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  };

  const formatDayAndTime = (iso) => new Date(iso).toLocaleString([], {
    weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });

  const getLiveElapsedLabel = (entry) => {
    if (!nowMs || !entry.clock_in) return 'On Shift';
    const startMs = new Date(entry.clock_in).getTime();
    if (!Number.isFinite(startMs)) return 'On Shift';
    let breakMins = entry.break_minutes || 0;
    if (entry.on_break && entry.break_start) {
      const bStart = new Date(entry.break_start).getTime();
      if (Number.isFinite(bStart)) {
        breakMins += Math.max(0, Math.round((nowMs - bStart) / 60000));
      }
    }
    const netHours = Math.max(0, (nowMs - startMs) / 3600000 - breakMins / 60);
    return formatShiftDuration(netHours, false);
  };

  if (!staff) {
    return (
      <CommanderLayout title="Time Clock | Club Commander" backHref="/commander/dashboard?card=staff">
      <CobaltWorkspace section="staff">
        <div className="cmd-page flex items-center justify-center min-h-[60vh]">
          <div className="animate-pulse text-[#BDD0E2] text-sm">Loading Time Clock...</div>
        </div>

      </CobaltWorkspace>
    </CommanderLayout>
    );
  }

  const resultLabel = scanResult
    ? scanResult.action === 'clock_in'
      ? 'Clocked In'
      : scanResult.action === 'clock_out'
        ? 'Clocked Out'
        : scanResult.action === 'break_start'
          ? 'Break Started'
          : 'Break Ended'
    : '';

  // Only a manager can enter the time, so only a manager gets the list.
  const forgottenShifts = isManager ? entries.filter((entry) => entry.is_forgotten) : [];

  const isPositiveResult = scanResult && (scanResult.action === 'clock_in' || scanResult.action === 'break_end');

  return (
    <CommanderLayout title="Time Clock | Club Commander" backHref="/commander/dashboard?card=staff">
      <CobaltWorkspace section="staff">
      <SEOHead title="Commander - Time Clock" description="Staff Clock-In And Clock-Out" noindex={true} />

      <div className="cmd-page">
        <PageBar
          title="Time Clock"
          summary="Staff Clock In By Scanning Their Badge And Then Entering Their 4-Digit PIN. Clocking Out And Meal Breaks Take A PIN Or A Badge. Managers Can Force Clock-Out Open Shifts, Edit Timecards, Review Overtime, And Export Payroll CSV."
          status={staff.venue_name || 'Venue'}
          className="cmd-header-bar px-4 py-1.5"
          innerClassName="max-w-6xl mx-auto"
        >
          <div className="flex items-center gap-2 ml-auto flex-wrap">
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => setShowTokePoolModal(true)}
              className="min-h-[44px] px-3 py-1.5 text-[#F2F7FF] text-xs font-semibold flex items-center gap-1.5"
            >
              <DollarSign className="w-3.5 h-3.5" />
              Toke Pool
            </SatinButton>
            {isManager && (
              <div className="flex items-center gap-1.5 flex-wrap" data-testid="server-payroll-export-controls">
                <select
                  value={payrollFormat}
                  onChange={(e) => setPayrollFormat(e.target.value)}
                  aria-label="Payroll Export Format"
                  data-testid="server-payroll-format-select"
                  className="min-h-[44px] px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#445E77] text-[#F2F7FF] text-xs font-semibold focus:border-[#1054AE] focus:outline-none"
                >
                  <option value="gusto">Gusto CSV (Wages &amp; Tokes)</option>
                  <option value="adp">ADP CSV (Wages &amp; Tokes)</option>
                  <option value="paychex">Paychex CSV (Wages &amp; Tokes)</option>
                  <option value="json">Payroll &amp; Tokes JSON</option>
                  <option value="staff_summary">Staff Toke Sign-Off JSON</option>
                </select>
                <SatinButton
                  variant="primary"
                  size="sm"
                  onClick={handleExportServerPayroll}
                  disabled={exportingServerPayroll}
                  data-testid="server-payroll-export-btn"
                  className="min-h-[44px] px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  {exportingServerPayroll ? 'Exporting Payroll...' : 'Export Payroll & Tokes'}
                </SatinButton>
              </div>
            )}
            <button
              type="button"
              onClick={handleExportPayrollCsv}
              disabled={entries.length === 0}
              className="cmd-btn cmd-btn-secondary min-h-[44px] px-3 py-1.5 text-xs flex items-center gap-1.5 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              Export Timecard CSV
            </button>
          </div>
        </PageBar>

        <main className="max-w-6xl mx-auto px-4 py-6 space-y-6">
          {/* Summary Cards */}
          <CobaltMetrics items={[
            { label: 'On Shift', value: loading && entries.length === 0 ? '--' : summary.on_shift, icon: Users },
            { label: 'On Break', value: loading && entries.length === 0 ? '--' : (summary.on_break || 0), icon: Coffee },
            { label: 'Total Hours', value: loading && entries.length === 0 ? '--' : `${summary.total_hours}h`, icon: Timer },
            { label: summary.overtime_hours > 0 ? 'Overtime Hours' : 'Shift Entries', value: loading && entries.length === 0 ? '--' : summary.overtime_hours > 0 ? `${summary.overtime_hours}h` : summary.total_entries, icon: UserCheck, tone: summary.overtime_hours > 0 ? 'danger' : undefined },
          ]} />

          {/* Scan / Punch Result Banner */}
          {scanResult && (
            <div
              role="status"
              className={`p-4 rounded-xl border-2 flex items-center gap-3 ${
                isPositiveResult
                  ? 'bg-[#1054AE]/10 border-[#1054AE]/50'
                  : scanResult.action === 'break_start'
                    ? 'bg-[#1054AE]/10 border-[#1054AE]/50'
                    : 'bg-[#EF4444]/10 border-[#EF4444]/50'
              }`}
            >
              <CheckCircle
                className={`w-8 h-8 flex-shrink-0 ${
                  isPositiveResult
                    ? 'text-[#F2F7FF]'
                    : scanResult.action === 'break_start'
                      ? 'text-[#F2F7FF]'
                      : 'text-[#EF4444]'
                }`}
              />
              <div>
                <div className="font-bold text-white text-lg">{scanResult.staff_name}</div>
                <div
                  className={`text-sm font-semibold ${
                    isPositiveResult
                      ? 'text-[#F2F7FF]'
                      : scanResult.action === 'break_start'
                        ? 'text-[#F2F7FF]'
                        : 'text-[#FCA5A5]'
                  }`}
                >
                  {resultLabel}
                  {scanResult.action === 'clock_out' && scanResult.hours_worked !== undefined
                    ? ` - ${formatShiftDuration(scanResult.hours_worked, true)}`
                    : ''}
                  {scanResult.break_minutes > 0 ? ` (${scanResult.break_minutes}m Break)` : ''}
                  {' At '}
                  {formatTime(
                    scanResult.clock_out || scanResult.break_ended_at || scanResult.break_start || scanResult.clock_in
                  )}
                </div>
                {scanResult.forgotten_shift && (
                  <div className="text-xs text-[#BDD0E2] mt-0.5">Your Last Shift Was Never Clocked Out. A Manager Will Enter The Time.</div>
                )}
              </div>
            </div>
          )}

          {/* Error Banner */}
          {error && (
            <div
              role="alert"
              className="p-3 bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-lg flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 text-[#EF4444] flex-shrink-0" />
              <p className="text-sm text-[#FCA5A5] flex-1">{error}</p>
              <button
                type="button"
                onClick={() => setError('')}
                aria-label="Dismiss Error"
                className="p-1 text-[#FCA5A5] hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {forgottenShifts.length > 0 && (
            <CobaltSection title={`Forgotten Shifts (${forgottenShifts.length})`} icon={AlertCircle} data-testid="forgotten-shifts">
              <p className="text-xs text-[#BDD0E2] mb-3">
                These Were Never Clocked Out And Are Not Paid Yet. Enter The Time Each Person Left. They Can Still Clock In Today.
              </p>
              <ul className="divide-y divide-[#2A4560]">
                {forgottenShifts.map((entry) => (
                  <li key={entry.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-[#F2F7FF] truncate">{entry.staff_name}</div>
                      <div className="text-xs text-[#BDD0E2]">Clocked In {formatDayAndTime(entry.clock_in)}</div>
                    </div>
                    <SatinButton
                      variant="primary"
                      size="sm"
                      onClick={() => setEditingEntry(entry)}
                      aria-label={`Enter Clock-Out Time For ${entry.staff_name}`}
                      className="px-3 text-xs font-semibold flex-shrink-0"
                    >
                      Enter Time
                    </SatinButton>
                  </li>
                ))}
              </ul>
            </CobaltSection>
          )}

          {/* Punch Terminal Panel (PIN Keypad + Camera/Manual QR) */}
          <CobaltSection title="Staff Clock" icon={Clock} data-cobalt-punch-terminal="">
            {/* Mode Switcher Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#445E77] pb-4">
              <div className="inline-flex rounded-xl bg-[#040D18] border border-[#445E77] p-1 gap-1" role="tablist" aria-label="Punch Method">
                <SatinButton
                  variant={punchMode === 'pin' ? 'primary' : 'ghost'}
                  size="sm"
                  role="tab"
                  aria-selected={punchMode === 'pin'}
                  onClick={() => { stopCamera(); setPunchMode('pin'); setError(''); }}
                  data-testid="time-clock-pin-tab"
                  className="px-4 py-2 text-sm font-semibold flex items-center gap-2"
                >
                  <KeyRound className="w-4 h-4" />
                  PIN Keypad
                </SatinButton>
                <SatinButton
                  variant={punchMode === 'qr' ? 'primary' : 'ghost'}
                  size="sm"
                  role="tab"
                  aria-selected={punchMode === 'qr'}
                  onClick={() => { setPunchMode('qr'); setError(''); }}
                  data-testid="time-clock-badge-tab"
                  className="px-4 py-2 text-sm font-semibold flex items-center gap-2"
                >
                  <ScanLine className="w-4 h-4" />
                  QR Badge
                </SatinButton>
              </div>

              {/* Action Mode Selector (Clock-In/Out vs Break Start/End) */}
              <div className="inline-flex rounded-xl bg-[#040D18] border border-[#445E77] p-1 gap-1" role="group" aria-label="Punch Action">
                {[
                  { id: 'auto', label: 'Clock-In / Out' },
                  { id: 'break_start', label: 'Start Break' },
                  { id: 'break_end', label: 'End Break' },
                ].map((act) => (
                  <SatinChip
                    key={act.id}
                    selected={punchAction === act.id}
                    onClick={() => setPunchAction(act.id)}
                    className="px-3 py-1.5 text-xs font-semibold"
                  >
                    {act.label}
                  </SatinChip>
                ))}
              </div>
            </div>

            {punchMode === 'pin' ? (
              <div className="max-w-xs mx-auto text-center space-y-4">
                {pendingBadge ? (
                  <div data-testid="time-clock-badge-held" role="status" aria-live="polite">
                    <p className="text-xs font-semibold text-[#9FB3C8]">Badge Scanned</p>
                    <h2 className="text-lg font-bold text-white">{pendingBadge.staffName}</h2>
                    <p className="text-xs text-[#BDD0E2] mt-0.5">Enter Your 4-Digit PIN To Clock In</p>
                    <SatinButton
                      variant="ghost"
                      size="sm"
                      onClick={() => { clearPendingBadge(); setPinDigits(''); setError(''); }}
                      className="min-h-11 mt-1 px-3 text-xs font-semibold"
                    >
                      Not You? Start Over
                    </SatinButton>
                  </div>
                ) : (
                  <div>
                    <h2 className="text-base font-bold text-white">Enter Your 4-Digit Staff PIN</h2>
                    <p className="text-xs text-[#BDD0E2] mt-0.5">
                      {punchAction === 'break_start'
                        ? 'Starts An Unpaid Meal Or Rest Break'
                        : punchAction === 'break_end'
                          ? 'Ends Your Active Break And Resumes Shift'
                          : 'Clocks You Out'}
                    </p>
                    {punchAction === 'auto' && (
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        onClick={() => { setPunchMode('qr'); setError(''); }}
                        data-testid="time-clock-scan-first"
                        className="min-h-11 mt-2 px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        <ScanLine className="w-3.5 h-3.5" />
                        Clocking In? Scan Your Badge First
                      </SatinButton>
                    )}
                  </div>
                )}

                {typeof window !== 'undefined' && isClubJaqkDemoBrowserSession() && (
                  <div data-testid="jaqk-sample-badge-picker-pin" className="rounded-xl border border-[#1054AE]/40 bg-[#0A1829] p-2.5 flex flex-wrap items-center justify-center gap-2">
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      disabled={submitting}
                      onClick={() => {
                        setError('');
                        handlePunch({ qr_code: JAQK_SAMPLE_STAFF_BADGE.code });
                      }}
                      className="min-h-[44px] px-3 text-xs font-semibold"
                    >
                      <ScanLine className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                      1-Tap Sample Badge ({JAQK_SAMPLE_STAFF_BADGE.label})
                    </SatinButton>
                    <SatinButton
                      variant="primary"
                      size="sm"
                      disabled={submitting}
                      onClick={() => {
                        setError('');
                        setPinDigits(JAQK_SAMPLE_STAFF_BADGE.pin);
                        handlePunch({ pin_code: JAQK_SAMPLE_STAFF_BADGE.pin });
                      }}
                      className="min-h-[44px] px-3 text-xs font-semibold"
                    >
                      <KeyRound className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                      1-Tap Sample PIN ({JAQK_SAMPLE_STAFF_BADGE.pin})
                    </SatinButton>
                  </div>
                )}

                {/* 4 PIN Indicator Dots */}
                <div className="flex items-center justify-center gap-4 py-2" role="group" aria-label="PIN Entry Progress">
                  {[0, 1, 2, 3].map((idx) => (
                    <div
                      key={idx}
                      className={`w-4 h-4 rounded-full border-2 transition-all ${
                        pinDigits.length > idx
                          ? 'bg-[#1054AE] border-[#1054AE] scale-110'
                          : 'bg-[#040D18] border-[#5A7590]'
                      }`}
                    />
                  ))}
                </div>

                {/* Tablet 3x4 Touch Keypad */}
                <div className="grid grid-cols-3 gap-2.5" {...PIN_PAD_KEYS}>
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                    <SatinButton
                      key={digit}
                      variant="secondary"
                      disabled={submitting}
                      onClick={() => appendPinDigit(digit)}
                      className="h-14 text-xl font-bold justify-center"
                    >
                      {digit}
                    </SatinButton>
                  ))}
                  <SatinButton
                    variant="ghost"
                    disabled={submitting || pinDigits.length === 0}
                    onClick={() => setPinDigits('')}
                    className="h-14 text-sm font-semibold justify-center"
                  >
                    Clear
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    disabled={submitting}
                    onClick={() => appendPinDigit('0')}
                    className="h-14 text-xl font-bold justify-center"
                  >
                    0
                  </SatinButton>
                  <SatinButton
                    variant="ghost"
                    disabled={submitting || pinDigits.length === 0}
                    onClick={() => setPinDigits((prev) => prev.slice(0, -1))}
                    aria-label="Backspace"
                    className="h-14 flex items-center justify-center"
                  >
                    <Delete className="w-5 h-5" />
                  </SatinButton>
                </div>

                {submitting && (
                  <p className="text-xs text-[#F2F7FF] font-semibold animate-pulse">Verifying PIN...</p>
                )}
              </div>
            ) : (
              <div className="text-center space-y-4">
                {scanning ? (
                  <div className="space-y-4">
                    <div className="relative inline-block">
                      <video
                        ref={videoRef}
                        autoPlay
                        playsInline
                        muted
                        className="w-full max-w-sm rounded-xl bg-black mx-auto"
                      />
                      <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                        <div className="w-48 h-48 border-2 border-[#1054AE] rounded-xl" />
                      </div>
                    </div>
                    {barcodeUnsupported ? (
                      <p className="text-xs text-[#F2F7FF] max-w-sm mx-auto">
                        Auto QR Detection Is Not Supported In This Browser. Use The PIN Keypad Or Enter The QR Code Below.
                      </p>
                    ) : (
                      <p className="text-sm text-[#BDD0E2]">Position Staff QR Badge Within The Frame</p>
                    )}
                    <button
                      type="button"
                      onClick={stopCamera}
                      className="cmd-btn cmd-btn-secondary px-6 py-2"
                    >
                      Stop Camera
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="w-14 h-14 bg-[#1054AE]/10 rounded-full flex items-center justify-center mx-auto border border-[#1054AE]/30">
                      <ScanLine className="w-7 h-7 text-[#F2F7FF]" />
                    </div>
                    <div>
                      <h2 className="text-base font-bold text-white">Scan Staff QR Badge</h2>
                      <p className="text-xs text-[#BDD0E2]">
                        {punchAction === 'auto'
                          ? 'To Clock In, Scan Your Badge And Then Enter Your PIN'
                          : 'Hold Your Printed Badge Up To The Camera'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={startCamera}
                      className="cmd-btn cmd-btn-primary px-6 py-2.5 inline-flex items-center gap-2"
                    >
                      <Camera className="w-4 h-4" />
                      Open Camera Scanner
                    </button>
                  </div>
                )}

                {/* Manual QR Entry */}
                <div className="pt-4 border-t border-[#445E77]">
                  <p className="text-xs text-[#9FB3C8] mb-2">Or Enter Staff QR Code Manually</p>
                  <form onSubmit={handleManualSubmit} className="flex gap-2 max-w-sm mx-auto">
                    <input
                      type="text"
                      value={manualQR}
                      onChange={(e) => setManualQR(e.target.value)}
                      placeholder="STAFF-1996-abc123"
                      aria-label="Manual Staff QR Code"
                      className="flex-1 px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={!manualQR.trim() || submitting}
                      aria-label="Submit Manual QR Code"
                      className="cmd-btn cmd-btn-primary px-4 py-2.5 disabled:opacity-50"
                    >
                      <LogIn className="w-4 h-4" />
                    </button>
                  </form>
                  {typeof window !== 'undefined' && isClubJaqkDemoBrowserSession() && (
                    <div data-testid="jaqk-sample-badge-picker-qr" className="mt-3 flex justify-center">
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        disabled={submitting}
                        onClick={() => {
                          setError('');
                          setManualQR(JAQK_SAMPLE_STAFF_BADGE.code);
                          handlePunch({ qr_code: JAQK_SAMPLE_STAFF_BADGE.code });
                        }}
                        className="min-h-[44px] px-3.5 text-xs font-semibold"
                      >
                        <ScanLine className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                        Use Sample Staff Badge ({JAQK_SAMPLE_STAFF_BADGE.code})
                      </SatinButton>
                    </div>
                  )}
                </div>
              </div>
            )}
          </CobaltSection>

          {/* Pay-Period / Date Range Bar */}
          <div className="cmd-panel p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex flex-wrap gap-1.5" role="group" aria-label="Time Log Range">
                {[
                  { id: 'today', label: 'Today' },
                  { id: 'week', label: 'This Week' },
                  { id: 'pay_period', label: 'Pay Period (14d)' },
                  { id: 'custom', label: 'Custom Range' },
                ].map((opt) => (
                  <SatinChip
                    key={opt.id}
                    selected={rangeMode === opt.id}
                    onClick={() => setRangeMode(opt.id)}
                    className="px-3 py-1.5 text-xs font-semibold"
                  >
                    {opt.label}
                  </SatinChip>
                ))}
              </div>
              <SatinButton size="sm"
                type="button"
                onClick={() => fetchEntries()}
                className="min-h-11 text-xs"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Refresh
              </SatinButton>
            </div>

            {rangeMode === 'custom' && (
              <div className="grid grid-cols-2 gap-3 pt-2 border-t border-[#2A4560]">
                <div>
                  <label className="block text-xs text-[#BDD0E2] mb-1">Start Date</label>
                  <input
                    type="date"
                    value={customStart}
                    onChange={(e) => setCustomStart(e.target.value)}
                    className="cmd-input w-full h-10 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#BDD0E2] mb-1">End Date</label>
                  <input
                    type="date"
                    value={customEnd}
                    onChange={(e) => setCustomEnd(e.target.value)}
                    className="cmd-input w-full h-10 px-3 text-sm"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Per-Employee Payroll & Overtime Summary (shown when multi-day or >0 staff) */}
          {byStaff.length > 0 && rangeMode !== 'today' && (
            <div className="cmd-panel overflow-hidden">
              <div className="p-4 border-b border-[#445E77] flex items-center justify-between">
                <h3 className="font-bold text-white text-sm flex items-center gap-2">
                  <Timer className="w-4 h-4 text-[#F2F7FF]" />
                  Payroll &amp; Overtime Summary (&gt;40h/Wk)
                </h3>
                <span className="text-xs text-[#BDD0E2]">
                  Regular: {summary.regular_hours}h | OT: {summary.overtime_hours}h
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#445E77] bg-[#0A1829] text-xs text-[#BDD0E2]">
                      <th className="py-2.5 px-4 font-semibold">Employee</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Shifts</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Breaks</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Regular</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Overtime</th>
                      <th className="py-2.5 px-4 font-semibold text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#2A4560] text-sm">
                    {byStaff.map((emp) => (
                      <tr key={emp.staff_id} className="hover:bg-[#0A1829]/60">
                        <td className="py-2.5 px-4">
                          <div className="font-medium text-white">{emp.staff_name}</div>
                          <div className="text-xs text-[#9FB3C8]">{formatRole(emp.staff_role)}</div>
                        </td>
                        <td className="py-2.5 px-3 text-right text-[#BDD0E2]">{emp.shifts}</td>
                        <td className="py-2.5 px-3 text-right text-[#BDD0E2]">{emp.break_minutes || 0}m</td>
                        <td className="py-2.5 px-3 text-right text-[#F2F7FF]">{emp.regular_hours}h</td>
                        <td className="py-2.5 px-3 text-right font-semibold">
                          {emp.overtime_hours > 0 ? (
                            <span className="px-2 py-0.5 rounded-full bg-[#EF4444]/15 text-[#FCA5A5] text-xs">
                              +{emp.overtime_hours}h OT
                            </span>
                          ) : (
                            <span className="text-[#9FB3C8]">0h</span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-right font-bold text-[#F2F7FF]">{emp.total_hours}h</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Time Log Entries */}
          <div className="cmd-panel">
            <div className="p-4 border-b border-[#445E77] flex items-center justify-between">
              <h3 className="font-bold text-white text-sm flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#F2F7FF]" />
                {rangeMode === 'today' ? "Today's Time Log" : 'Time Log Entries'}
              </h3>
              <span className="text-xs text-[#9FB3C8]">{entries.length} Entries</span>
            </div>

            {loading ? (
              <div className="p-8 text-center text-[#BDD0E2] text-sm animate-pulse">Loading...</div>
            ) : loadError ? (
              <LoadError message={loadError} onRetry={() => fetchEntries()} />
            ) : entries.length === 0 ? (
              <div className="p-8 text-center">
                <Clock className="w-10 h-10 text-[#7F97B0] mx-auto mb-2" />
                <p className="text-[#BDD0E2] text-sm">No Clock Entries For Selected Period</p>
              </div>
            ) : (
              <div className="divide-y divide-[#445E77]">
                {entries.map((entry) => (
                  <div key={entry.id} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-3">
                    <div className="flex items-center gap-3 flex-1 min-w-0">
                      <div
                        className={`w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 ${
                          entry.clock_out
                            ? 'bg-[#132A42]'
                            : entry.on_break
                              ? 'bg-[#1054AE]/15'
                              : 'bg-[#1054AE]/15'
                        }`}
                      >
                        {entry.clock_out ? (
                          <LogOut className="w-4 h-4 text-[#BDD0E2]" />
                        ) : entry.on_break ? (
                          <Coffee className="w-4 h-4 text-[#F2F7FF]" />
                        ) : (
                          <LogIn className="w-4 h-4 text-[#F2F7FF]" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-[#F2F7FF] text-sm truncate">
                            {entry.staff_name}
                          </span>
                          {entry.is_overnight && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-semibold rounded-full bg-[#0C55C0]/25 text-[#F2F7FF] border border-[#1054AE]/30">
                              <Moon className="w-3 h-3" /> Overnight
                            </span>
                          )}
                          {entry.on_break && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-semibold rounded-full bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40">
                              <Coffee className="w-3 h-3" /> On Break
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-[#BDD0E2] mt-0.5">
                          <span>{formatRole(entry.staff_role)}</span>
                          {entry.break_minutes > 0 && (
                            <span className="text-[#F2F7FF]">Break: {entry.break_minutes}m</span>
                          )}
                          {entry.clean_notes && (
                            <span className="text-[#9FB3C8] truncate max-w-[200px]">{entry.clean_notes}</span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-3">
                      <div className="text-left sm:text-right">
                        <div className="text-sm text-[#F2F7FF]">
                          {formatTime(entry.clock_in)}
                          {entry.clock_out ? ` - ${formatTime(entry.clock_out)}` : ''}
                        </div>
                        <div
                          className={`text-xs font-semibold ${
                            entry.clock_out
                              ? 'text-[#BDD0E2]'
                              : entry.on_break
                                ? 'text-[#F2F7FF]'
                                : 'text-[#F2F7FF]'
                          }`}
                        >
                          {entry.clock_out
                            ? formatShiftDuration(entry.hours_worked, true)
                            : entry.is_forgotten
                            ? 'Never Clocked Out'
                            : entry.on_break
                              ? `On Break (${getLiveElapsedLabel(entry)})`
                              : `On Shift (${getLiveElapsedLabel(entry)})`}
                        </div>
                      </div>

                      {isManager && (
                        <div className="flex items-center gap-1.5">
                          {!entry.clock_out && !entry.is_forgotten && (
                            <SatinButton
                              variant="danger"
                              size="sm"
                              onClick={() => handleForceClockOut(entry)}
                              className="px-2.5 py-1.5 text-xs font-semibold"
                            >
                              {confirmForceOutId === entry.id ? 'Confirm Out?' : 'Force Out'}
                            </SatinButton>
                          )}
                          <button
                            type="button"
                            onClick={() => setEditingEntry(entry)}
                            aria-label={`Edit Timecard For ${entry.staff_name}`}
                            title="Edit Timecard"
                            className="p-2 rounded-lg text-[#BDD0E2] hover:text-white hover:bg-[#132A42] transition-colors"
                          >
                            <Edit2 className="w-4 h-4" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </main>
      </div>

      {/* Manager Edit Timecard Modal */}
      {editingEntry && (
        <EditTimecardModal
          entry={editingEntry}
          onClose={() => setEditingEntry(null)}
          onSave={(updates) => handleSaveTimecard(editingEntry.id, updates)}
        />
      )}

      {/* Dealer Toke Pool & Payroll Export Modal */}
      {showTokePoolModal && (
        <TokePoolModal
          venueId={venueId}
          initialStartDate={rangeMode === 'custom' ? customStart : today}
          initialEndDate={rangeMode === 'custom' ? customEnd : today}
          onClose={() => setShowTokePoolModal(false)}
        />
      )}

      </CobaltWorkspace>
    </CommanderLayout>
  );
}

function EditTimecardModal({ entry, onClose, onSave }) {
  const [clockInLocal, setClockInLocal] = useState(() => formatDateTimeInputValue(entry.clock_in));
  const [clockOutLocal, setClockOutLocal] = useState(() => formatDateTimeInputValue(entry.clock_out));
  const [breakMinutes, setBreakMinutes] = useState(String(entry.break_minutes || 0));
  const [notes, setNotes] = useState(entry.clean_notes || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!clockInLocal) {
      setError('Clock-In Time Is Required');
      return;
    }
    const inDate = new Date(clockInLocal);
    const outDate = clockOutLocal ? new Date(clockOutLocal) : null;
    if (Number.isNaN(inDate.getTime())) {
      setError('Invalid Clock-In Time');
      return;
    }
    if (outDate && Number.isNaN(outDate.getTime())) {
      setError('Invalid Clock-Out Time');
      return;
    }
    if (!outDate && entry.is_forgotten) {
      setError('Enter The Time They Left');
      return;
    }
    if (outDate && outDate.getTime() < inDate.getTime()) {
      setError('Clock-Out Time Cannot Be Earlier Than Clock-In Time');
      return;
    }

    setSaving(true);
    const result = await onSave({
      clock_in: inDate.toISOString(),
      clock_out: outDate ? outDate.toISOString() : null,
      break_minutes: Math.max(0, parseInt(breakMinutes, 10) || 0),
      notes: notes.trim(),
    });
    if (result && !result.success) {
      setError(result.error || 'Failed To Update Timecard');
    }
    setSaving(false);
  };

  return (
    <SatinDialog
      id="time-clock-edit-timecard"
      onDismiss={onClose}
      labelledBy="edit-timecard-title"
      className="bg-black/70 z-50"
      sheetClassName="cmd-panel cmd-corner-lights w-full max-w-md p-0"
    >
        <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
          <h2 id="edit-timecard-title" className="text-lg font-semibold text-white">
            Edit Timecard - {entry.staff_name}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Edit Timecard Dialog"
            className="p-2 hover:bg-[#132A42] rounded-lg"
          >
            <X className="w-5 h-5 text-[#BDD0E2]" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-4">
          {error && (
            <div role="alert" className="p-3 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg text-sm text-[#FCA5A5]">
              {error}
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-white mb-1">Clock-In Time</label>
            <input
              type="datetime-local"
              value={clockInLocal}
              onChange={(e) => setClockInLocal(e.target.value)}
              required
              className="cmd-input w-full h-11 px-3 text-sm"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-white mb-1">{entry.is_forgotten ? 'Time They Left' : 'Clock-Out Time (Leave Blank If On Shift)'}</label>
            <input
              type="datetime-local"
              value={clockOutLocal}
              onChange={(e) => setClockOutLocal(e.target.value)}
              className="cmd-input w-full h-11 px-3 text-sm"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-white mb-1">Unpaid Break Minutes</label>
            <input
              type="number"
              min="0"
              max="480"
              value={breakMinutes}
              onChange={(e) => setBreakMinutes(e.target.value)}
              className="cmd-input w-full h-11 px-3 text-sm"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-white mb-1">Manager Correction Note</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g., Forgot To Clock Out After Closing"
              className="cmd-input w-full h-11 px-3 text-sm"
            />
          </div>

          <div className="flex gap-3 pt-2">
            <button type="button" onClick={onClose} className="flex-1 h-11 cmd-btn cmd-btn-secondary">
              Cancel
            </button>
            <button type="submit" disabled={saving} className="flex-1 h-11 cmd-btn cmd-btn-primary disabled:opacity-50">
              {saving ? 'Saving...' : 'Save Timecard'}
            </button>
          </div>
        </form>
    </SatinDialog>
  );
}
