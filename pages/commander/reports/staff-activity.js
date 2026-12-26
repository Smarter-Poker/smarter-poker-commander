/**
 * Staff Activity & Audit Trail
 * /commander/reports/staff-activity
 * 3-Tab Accountability Center:
 *  1. Incidents & Floor Calls (status filter, search, date+time, extracted Table badge)
 *  2. Venue Audit Trail via /api/commander/reports/audit-logs (outside Admin PIN middleware!)
 *     with real staff names, working category/search/date filters, and Load More pagination
 *  3. Staff Shifts & Cashier Activity (hours clocked, transactions/volume/voids, incidents resolved)
 *  4. Floor Shift Report (2026-12-11): floor call claim times, dealer pushes on
 *     time vs late, must-move fill times and occupancy by hour for a business
 *     day or shift. Opened directly with ?tab=floor (Reports hub card).
 */
import CommanderMetricCard from '../../../src/components/commander/shared/CommanderMetricCard';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../../src/components/seo/SEOHead';
import {
  Activity, Loader2, Shield, RefreshCw, Download, Printer,
  Search, Clock, Award, ClipboardList
} from 'lucide-react';

const FloorShiftReport = dynamic(
  () => import('../../../src/components/commander/reports/FloorShiftReport'),
  { ssr: false }
);
const AuditLogViewer = dynamic(
  () => import('../../../src/components/commander/admin/AuditLogViewer'),
  { ssr: false }
);
const KpiDrillDownDialog = dynamic(
  () => import('../../../src/components/commander/reports/KpiDrillDownDialog'),
  { ssr: false }
);
const ComplianceScanAuditFleetPanel = dynamic(
  () => import('../../../src/components/commander/settings/ComplianceScanAuditFleetPanel'),
  { ssr: false }
);
const SignedScanReconciliationPanel = dynamic(
  () => import('../../../src/components/commander/reports/SignedScanReconciliationPanel'),
  { ssr: false }
);
import {
  HARDWARE_SCAN_EVENT,
  isMemberCardScan,
  isStaffBadgeScan,
} from '../../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../../src/lib/commander/scanFeedback';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace, { CobaltSection } from '../../../src/components/commander/shared/CobaltWorkspace';
import PageBar from '../../../src/components/commander/shared/PageBar';
import LoadError from '../../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip } from '../../../src/components/commander/shared/Satin';
import ReportEmptyState from '../../../src/components/commander/reports/ReportEmptyState';
import ReportFreshnessBar from '../../../src/components/commander/reports/ReportFreshnessBar';
import ReportPresetsBar from '../../../src/components/commander/reports/ReportPresetsBar';
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffData } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../src/lib/commander/apiShape';
import { addDaysToKey, isDateKey } from '../../../src/lib/commander/businessDate';
import useVenueTimeZone, { useBusinessToday } from '../../../src/hooks/useVenueTimeZone';
import { downloadCsv, openPrintReport } from '../../../src/lib/commander/reportExport';

const TYPE_COLORS = {
  floor_call: '#1054AE',
  dispute: '#EF4444',
  incident: '#EF4444',
  maintenance: '#BDD0E2',
  general: '#1054AE',
};

function extractTableFromIncident(item) {
  if (item?.table_number) return String(item.table_number);
  const m = String(item?.description || '').match(/\[Table\s+([^\]]+)\]/i);
  return m ? m[1].trim() : '';
}

function fmtDateTime(ts, timeZone) {
  if (!ts) return '--';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '--';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(timeZone ? { timeZone } : {}),
  });
}

function fmtMoney(v) {
  return '$' + asNumber(v, 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtSlaDuration(sec) {
  if (sec === null || sec === undefined) return 'No Calls';
  const n = Number(sec);
  if (!Number.isFinite(n) || n < 0) return 'No Calls';
  const rounded = Math.round(n);
  if (rounded < 60) return `${rounded} Sec`;
  const mins = Math.floor(rounded / 60);
  const rem = rounded % 60;
  return rem > 0 ? `${mins} Min ${rem} Sec` : `${mins} Min`;
}

/** A percentage only when the API measured one; null means nothing to measure. */
function fmtPct(value) {
  if (value === null || value === undefined || value === '') return 'No Data';
  const n = Number(value);
  return Number.isFinite(n) ? `${n}%` : 'No Data';
}

const SLA_GRADE_STYLES = {
  A: { bg: 'rgba(16, 84, 174, 0.16)', border: 'rgba(16, 84, 174, 0.45)', color: '#F2F7FF', label: 'Grade A' },
  B: { bg: 'rgba(16, 84, 174, 0.16)', border: 'rgba(16, 84, 174, 0.45)', color: '#F2F7FF', label: 'Grade B' },
  C: { bg: 'rgba(16, 84, 174, 0.16)', border: 'rgba(16, 84, 174, 0.45)', color: '#F2F7FF', label: 'Grade C' },
  D: { bg: 'rgba(239, 68, 68, 0.16)', border: 'rgba(239, 68, 68, 0.45)', color: '#EF4444', label: 'Grade D' },
  'N/A': { bg: 'rgba(68, 94, 119, 0.25)', border: 'rgba(68, 94, 119, 0.55)', color: '#9FB3C8', label: 'No Grade' },
};

const SLA_WINDOW_OPTIONS = [
  { days: 7, label: '7 Days' },
  { days: 30, label: '30 Days' },
  { days: 90, label: '90 Days' },
];

export default function StaffActivity() {
  useEffect(() => { busEmit.sessionStart('commander-reports-staff-activity'); }, []);
  const today = useBusinessToday();
  const venueTimeZone = useVenueTimeZone();

  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [staffChecked, setStaffChecked] = useState(false);
  const [dataAsOf, setDataAsOf] = useState(null);
  const [drillDown, setDrillDown] = useState(null);

  const [activeTab, setActiveTab] = useState('incidents');
  const [floorRefresh, setFloorRefresh] = useState(0);
  const router = useRouter();
  useEffect(() => {
    if (router.isReady && router.query.tab === 'floor') setActiveTab('floor');
  }, [router.isReady, router.query.tab]);

  // Incidents state
  const [activities, setActivities] = useState([]);
  const [incidentsLoading, setIncidentsLoading] = useState(true);
  const [incidentsError, setIncidentsError] = useState('');
  const [incidentStatusFilter, setIncidentStatusFilter] = useState('all');
  const [incidentSearch, setIncidentSearch] = useState('');

  // Audit logs state
  const [auditLogs, setAuditLogs] = useState([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditPage, setAuditPage] = useState(1);
  const [auditHasMore, setAuditHasMore] = useState(false);
  const [auditFilters, setAuditFilters] = useState({ category: '', search: '', dateFrom: '', dateTo: '' });
  const auditFiltersRef = useRef(auditFilters);
  auditFiltersRef.current = auditFilters;
  const fetchAuditLogsRef = useRef(null);

  // Scan Member QR or STAFF- Badge -> Instant In-Place Staff Activity / Audit Filter
  useEffect(() => {
    const vid = getStaffData()?.venue_id || null;
    if (!vid) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!parsed) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;
      if (isStaffBadgeScan(parsed)) {
        event.preventDefault();
        let searchTerm = code;
        try {
          const vRes = await commanderFetch('/api/commander/staff/verify-pin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ venue_id: vid, qr_code: code, purpose: 'override' }),
          });
          const vJson = await readJson(vRes);
          const resolvedName = apiData(vJson)?.staff?.display_name || apiData(vJson)?.staff?.name;
          if (vRes.ok && vJson?.success && resolvedName) searchTerm = resolvedName;
        } catch { /* fallback to badge code */ }
        playScanTone('success');
        const nextFilters = { ...auditFiltersRef.current, search: searchTerm };
        setActiveTab('audit');
        setAuditFilters(nextFilters);
        fetchAuditLogsRef.current?.(nextFilters, 1, false);
        recordScanTelemetry({
          venueId: vid,
          eventType: 'report_qr_filter',
          message: `Staff Activity Badge Filter: ${searchTerm}`,
        });
        return;
      }
      if (!isMemberCardScan(parsed)) return;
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
          return;
        }
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim();
        if (fullName) {
          playScanTone('success');
          const nextFilters = { ...auditFiltersRef.current, search: fullName };
          setActiveTab('audit');
          setAuditFilters(nextFilters);
          fetchAuditLogsRef.current?.(nextFilters, 1, false);
          recordScanTelemetry({
            venueId: vid,
            eventType: 'report_qr_filter',
            message: `Staff Activity QR Filter: ${fullName}`,
            memberId: member.id,
          });
        }
      } catch {
        playScanTone('error');
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, []);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState('');
  const [auditLoaded, setAuditLoaded] = useState(false);

  // Shifts & Cashier Accountability state
  const [shiftData, setShiftData] = useState(null);
  const [shiftStart, setShiftStart] = useState('');
  const [shiftEnd, setShiftEnd] = useState('');
  const [shiftLoading, setShiftLoading] = useState(false);
  const [shiftError, setShiftError] = useState('');

  // Staff And Floor SLA Scorecards state
  const [slaScorecards, setSlaScorecards] = useState([]);
  const [slaSummary, setSlaSummary] = useState(null);
  const venueSlaGrade = SLA_GRADE_STYLES[slaSummary?.venue_sla_grade] || SLA_GRADE_STYLES['N/A'];
  const [slaWindowDays, setSlaWindowDays] = useState(30);
  const [slaLoading, setSlaLoading] = useState(false);
  const [slaError, setSlaError] = useState('');
  const [slaUnavailable, setSlaUnavailable] = useState([]);

  useEffect(() => {
    try {
      const s = getStaffData();
      if (s?.venue_id) setVenueId(s.venue_id);
      if (s?.venue_name) setVenueName(s.venue_name);
    } catch { /* ignore */ }
    setStaffChecked(true);
  }, []);

  useEffect(() => {
    if (today) {
      setShiftEnd((prev) => prev || today);
      setShiftStart((prev) => prev || addDaysToKey(today, -6));
    }
  }, [today]);

  const fetchIncidents = useCallback(async (signal) => {
    if (!staffChecked) return;
    if (!venueId) {
      setIncidentsLoading(false);
      setIncidentsError('Missing Venue Context. Please Sign In Again.');
      return;
    }
    setIncidentsLoading(true);
    try {
      const res = await commanderFetch(`/api/commander/incidents?venue_id=${venueId}&status=${incidentStatusFilter}&limit=100`, { signal });
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setActivities([]);
        setIncidentsError(apiError(res, json, 'Staff Incidents'));
        return;
      }
      const list = asArray(apiData(json).incidents);
      setActivities(list.length > 0 ? list : asArray(json?.data));
      setIncidentsError('');
      setDataAsOf(new Date().toISOString());
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setIncidentsError('Could Not Load Staff Incidents');
    } finally {
      if (!signal?.aborted) setIncidentsLoading(false);
    }
  }, [staffChecked, venueId, incidentStatusFilter]);

  useEffect(() => {
    const controller = new AbortController();
    fetchIncidents(controller.signal);
    return () => controller.abort();
  }, [fetchIncidents]);

  const fetchAuditLogs = useCallback(async (filters = auditFilters, pageNum = 1, append = false) => {
    if (!venueId) {
      setAuditError('Missing Venue Context. Please Sign In Again.');
      return;
    }
    setAuditLoading(true);
    try {
      const params = new URLSearchParams({
        venue_id: String(venueId),
        view: 'audit',
        page: String(pageNum),
        limit: '50',
      });
      if (filters.category) params.set('category', filters.category);
      if (filters.search) params.set('search', filters.search);
      if (filters.dateFrom) params.set('date_from', filters.dateFrom);
      if (filters.dateTo) params.set('date_to', filters.dateTo);

      // Uses venue-scoped /api/commander/reports/audit-logs (outside Admin PIN middleware!)
      const res = await commanderFetch(`/api/commander/reports/audit-logs?${params.toString()}`, {});
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        if (!append) setAuditLogs([]);
        setAuditError(apiError(res, json, 'Audit Logs'));
        return;
      }
      const payload = apiData(json);
      const nextLogs = asArray(payload.logs);
      setAuditLogs((prev) => (append ? [...prev, ...nextLogs] : nextLogs));
      setAuditTotal(asNumber(payload.total, nextLogs.length));
      setAuditPage(pageNum);
      setAuditHasMore(Boolean(payload.hasMore));
      setAuditError('');
      setAuditLoaded(true);
    } catch {
      setAuditError('Could Not Load Audit Logs');
    } finally {
      setAuditLoading(false);
    }
  }, [venueId, auditFilters]);

  const fetchShiftSummary = useCallback(async (signal) => {
    if (!venueId || !isDateKey(shiftStart) || !isDateKey(shiftEnd)) {
      setShiftLoading(false);
      return;
    }
    if (shiftStart > shiftEnd) {
      setShiftData(null);
      setShiftError('Start Date Must Be On Or Before End Date');
      setShiftLoading(false);
      return;
    }
    setShiftLoading(true);
    try {
      const params = new URLSearchParams({
        venue_id: String(venueId),
        view: 'shifts',
        date_from: shiftStart,
        date_to: shiftEnd,
      });
      const res = await commanderFetch(`/api/commander/reports/audit-logs?${params.toString()}`, { signal });
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setShiftData(null);
        setShiftError(apiError(res, json, 'Staff Shift Summary'));
        return;
      }
      setShiftData(apiData(json));
      setShiftError('');
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setShiftError('Could Not Load Staff Shift Summary');
    } finally {
      if (!signal?.aborted) setShiftLoading(false);
    }
  }, [venueId, shiftStart, shiftEnd]);

  const fetchSlaScorecards = useCallback(async (signal) => {
    if (!venueId) return;
    setSlaLoading(true);
    try {
      const params = new URLSearchParams({
        venue_id: String(venueId),
        days: String(slaWindowDays),
      });
      const res = await commanderFetch(`/api/commander/reports/staff-sla?${params.toString()}`, signal ? { signal } : {});
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setSlaScorecards([]);
        setSlaSummary(null);
        setSlaUnavailable([]);
        setSlaError(apiError(res, json, 'Staff SLA Scorecards'));
        return;
      }
      const payload = apiData(json);
      setSlaScorecards(asArray(payload.scorecards));
      setSlaSummary(asObject(payload.summary));
      setSlaUnavailable(asArray(payload.unavailable_sources).map(String));
      setSlaError('');
      setDataAsOf(new Date().toISOString());
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setSlaError('Could Not Load Staff SLA Scorecards');
    } finally {
      if (!signal?.aborted) setSlaLoading(false);
    }
  }, [venueId, slaWindowDays]);

  useEffect(() => {
    if (!venueId) return undefined;
    const controller = new AbortController();
    fetchSlaScorecards(controller.signal);
    return () => controller.abort();
  }, [venueId, fetchSlaScorecards]);

  useEffect(() => {
    if (activeTab === 'audit' && venueId && !auditLoaded) {
      fetchAuditLogs(auditFilters, 1, false);
    }
  }, [activeTab, venueId, auditLoaded, auditFilters, fetchAuditLogs]);
  fetchAuditLogsRef.current = fetchAuditLogs;

  useEffect(() => {
    if (activeTab !== 'shifts' || !venueId) return;
    const controller = new AbortController();
    fetchShiftSummary(controller.signal);
    return () => controller.abort();
  }, [activeTab, venueId, fetchShiftSummary]);

  useCommanderSync(
    venueId || '',
    () => {
      if (activeTab === 'audit') fetchAuditLogs(auditFilters, 1, false);
      else if (activeTab === 'shifts') fetchShiftSummary();
      else if (activeTab === 'floor') setFloorRefresh((n) => n + 1);
      else fetchIncidents();
      fetchSlaScorecards();
    },
    { entities: ['tables', 'waitlist', 'cashier', 'tournaments', 'floor_calls', 'dealers', 'staff'] }
  );

  const handleAuditFilterChange = (nextFilters) => {
    setAuditFilters(nextFilters);
    fetchAuditLogs(nextFilters, 1, false);
  };

  const handleLoadMoreAudit = () => {
    fetchAuditLogs(auditFilters, auditPage + 1, true);
  };

  const filteredIncidents = useMemo(() => {
    const q = incidentSearch.trim().toLowerCase();
    if (!q) return activities;
    return activities.filter((a) =>
      String(a.description || '').toLowerCase().includes(q)
      || String(a.incident_type || '').toLowerCase().includes(q)
      || String(a.severity || '').toLowerCase().includes(q)
    );
  }, [activities, incidentSearch]);

  const shiftStaff = asArray(shiftData?.staff);
  const shiftTotals = asObject(shiftData?.totals);

  const handleRefreshActive = () => {
    if (activeTab === 'floor') setFloorRefresh((v) => v + 1);
    else if (activeTab === 'incidents') fetchIncidents();
    else if (activeTab === 'audit') fetchAuditLogs(auditFilters, 1, false);
    else fetchShiftSummary();
    fetchSlaScorecards();
  };

  const handleApplyPreset = (filters) => {
    const f = asObject(filters);
    if (['incidents', 'audit', 'shifts', 'floor'].includes(f.activeTab)) setActiveTab(f.activeTab);
    if (['all', 'open', 'resolved'].includes(f.incidentStatusFilter)) setIncidentStatusFilter(f.incidentStatusFilter);
    if ([7, 30, 90].includes(Number(f.slaWindowDays))) setSlaWindowDays(Number(f.slaWindowDays));
  };

  const openShiftDrillDown = (label, val) => {
    setDrillDown({
      title: `${label} By Staff Member`,
      subtitle: `${shiftStart || '--'} To ${shiftEnd || '--'} (${shiftStaff.length} Staff)`,
      value: String(val),
      columns: ['Staff Member', 'Role', 'Hours', 'Txns', 'Volume', 'Voids'],
      rows: shiftStaff.slice(0, 40).map((s) => [
        s.display_name || 'Staff',
        s.role || '--',
        `${asNumber(s.hours_clocked, 0)}h`,
        String(asNumber(s.transactions_processed, 0)),
        fmtMoney(s.volume_processed),
        String(asNumber(s.voids_processed, 0)),
      ]),
    });
  };

  const openSlaDrillDown = (label, val) => {
    setDrillDown({
      title: `${label} Breakdown`,
      subtitle: `Last ${slaWindowDays} Days (${slaScorecards.length} Staff Members)`,
      value: String(val),
      columns: ['Staff Member', 'Role', 'Avg Response', 'Grade', 'Downs', 'Cage Accuracy'],
      rows: slaScorecards.slice(0, 40).map((row) => [
        row.display_name || 'Staff',
        row.role || '--',
        fmtSlaDuration(row.avg_floor_call_sla_sec),
        (SLA_GRADE_STYLES[row.sla_grade] || SLA_GRADE_STYLES['N/A']).label,
        String(asNumber(row.downs_dealt, 0)),
        fmtPct(row.cage_accuracy_pct),
      ]),
    });
  };

  const slaCsvSection = () => ({
    title: `Staff And Floor SLA Scorecards (${slaWindowDays} Days)`,
    headers: ['Staff Member', 'Role', 'Avg Response Time', 'SLA Grade', 'Downs Dealt', 'Shifts Worked', 'Punctuality', 'Cage Accuracy'],
    rows: slaScorecards.map((row) => [
      row.display_name,
      row.role,
      fmtSlaDuration(row.avg_floor_call_sla_sec),
      (SLA_GRADE_STYLES[row.sla_grade] || SLA_GRADE_STYLES['N/A']).label,
      asNumber(row.downs_dealt, 0),
      asNumber(row.shifts_worked, 0),
      fmtPct(row.punctuality_pct),
      fmtPct(row.cage_accuracy_pct),
    ]),
  });

  const handleExportCsv = () => {
    if (activeTab === 'incidents') {
      downloadCsv({
        filename: `staff-incidents-${today || 'export'}.csv`,
        headers: ['Timestamp', 'Type', 'Table', 'Severity', 'Status', 'Description'],
        rows: filteredIncidents.map((a) => [
          fmtDateTime(a.created_at, venueTimeZone),
          a.incident_type || 'general',
          extractTableFromIncident(a),
          a.severity || 'normal',
          a.incident_status || '',
          a.description || '',
        ]),
      });
    } else if (activeTab === 'audit') {
      downloadCsv({
        filename: `venue-audit-logs-${today || 'export'}.csv`,
        headers: ['Timestamp', 'Category', 'Action', 'Staff Member', 'Target', 'Status'],
        rows: auditLogs.map((l) => [
          fmtDateTime(l.created_at, venueTimeZone),
          l.action_category || '',
          l.action || '',
          l.staff_name || l.actor_name || 'System',
          l.target_name || l.target_id || '',
          l.status || 'success',
        ]),
      });
    } else {
      downloadCsv({
        filename: `staff-shifts-${shiftStart}-to-${shiftEnd}.csv`,
        sections: [
          {
            title: `Staff Shifts And Cashier Activity (${shiftStart} To ${shiftEnd})`,
            headers: ['Staff Member', 'Role', 'Shifts', 'Hours Clocked', 'Cashier Txns', 'Volume Processed', 'Voids Processed', 'Incidents Resolved'],
            rows: shiftStaff.map((s) => [
              s.display_name,
              s.role,
              s.shifts_count,
              s.hours_clocked,
              s.transactions_processed,
              fmtMoney(s.volume_processed),
              s.voids_processed,
              s.incidents_resolved,
            ]),
          },
          slaCsvSection(),
        ],
      });
    }
  };

  const handlePrint = () => {
    if (activeTab === 'shifts') {
      openPrintReport({
        title: 'Staff Shifts & Cashier Accountability',
        subtitle: `Period: ${shiftStart} To ${shiftEnd}`,
        venueName,
        summaryPairs: [
          { label: 'Total Hours Clocked', value: `${asNumber(shiftTotals.total_hours)}h` },
          { label: 'Cashier Transactions', value: String(asNumber(shiftTotals.total_transactions)) },
          { label: 'Volume Processed', value: fmtMoney(shiftTotals.total_volume) },
          { label: 'Voids Processed', value: String(asNumber(shiftTotals.total_voids)) },
        ],
        sections: [
          {
            title: 'Per-Staff Breakdown',
            headers: ['Staff', 'Role', 'Shifts', 'Hours', 'Txns', 'Volume', 'Voids', 'Resolved'],
            rows: shiftStaff.map((s) => [
              s.display_name,
              s.role,
              String(s.shifts_count),
              `${s.hours_clocked}h`,
              String(s.transactions_processed),
              fmtMoney(s.volume_processed),
              String(s.voids_processed),
              String(s.incidents_resolved),
            ]),
          },
        ],
      });
      return;
    }

    if (activeTab === 'audit') {
      openPrintReport({
        title: 'Venue Staff Audit Trail',
        subtitle: `${auditLogs.length} Loaded Of ${auditTotal} Total Entries`,
        venueName,
        sections: [
          {
            title: 'Audit Entries',
            headers: ['Timestamp', 'Staff', 'Category', 'Action', 'Target'],
            rows: auditLogs.map((l) => [
              fmtDateTime(l.created_at, venueTimeZone),
              l.staff_name || l.actor_name || 'System',
              l.action_category || '',
              String(l.action || '').replace(/_/g, ' '),
              l.target_name || l.target_id || '',
            ]),
          },
        ],
      });
      return;
    }

    openPrintReport({
      title: 'Staff Incidents & Floor Calls',
      subtitle: `Filter: ${incidentStatusFilter}`,
      venueName,
      sections: [
        {
          title: `Incidents (${filteredIncidents.length})`,
          headers: ['Timestamp', 'Type', 'Table', 'Status', 'Description'],
          rows: filteredIncidents.map((a) => [
            fmtDateTime(a.created_at, venueTimeZone),
            String(a.incident_type || 'general').replace(/_/g, ' '),
            extractTableFromIncident(a) || '--',
            a.incident_status || '--',
            a.description || '',
          ]),
        },
      ],
    });
  };

  return (
    <CommanderLayout title="Staff Activity" backHref="/commander/reports">
      <CobaltWorkspace section="reports">
      <SEOHead
        title="Commander - Staff Activity"
        description="Club Commander Staff Operations, Venue Audit Trail, And Shift Accountability."
        noindex={true}
      />
      <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <div className="bg-[#0A1829] border-b border-[#445E77]">
          <PageBar
            title="Staff Operations"
            summary="Review Floor Incidents, Search The Venue-Scoped Staff Audit Trail With Real Actor Names, And Track Staff Hours, Cashier Transactions, Voids, And Resolved Incidents."
            className="px-4 py-1.5"
          >
            <div className="flex items-center gap-2 ml-auto">
              {/* The Floor Shift Report tab carries its own CSV and Print. */}
              {activeTab !== 'floor' && (<>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={handleExportCsv}
                className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
              >
                <Download className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" /> CSV
              </SatinButton>
              <SatinButton
                variant="primary"
                size="sm"
                onClick={handlePrint}
                className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
              >
                <Printer className="w-4 h-4" aria-hidden="true" /> Print
              </SatinButton>
              </>)}
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={handleRefreshActive}
                className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
                aria-label="Refresh Staff Activity"
              >
                <RefreshCw className="w-4 h-4 text-[#BDD0E2]" aria-hidden="true" />
              </SatinButton>
            </div>
          </PageBar>

          <div className="flex px-4 py-2 gap-2 overflow-x-auto">
            <SatinChip
              selected={activeTab === 'incidents'}
              onClick={() => setActiveTab('incidents')}
              className="min-h-[44px] px-3.5 py-2 text-sm font-medium whitespace-nowrap"
            >
              <Activity size={16} aria-hidden="true" /> Incidents & Floor Calls
            </SatinChip>
            <SatinChip
              selected={activeTab === 'audit'}
              onClick={() => setActiveTab('audit')}
              className="min-h-[44px] px-3.5 py-2 text-sm font-medium whitespace-nowrap"
            >
              <Shield size={16} aria-hidden="true" /> Audit Trail
            </SatinChip>
            <SatinChip
              selected={activeTab === 'shifts'}
              onClick={() => setActiveTab('shifts')}
              className="min-h-[44px] px-3.5 py-2 text-sm font-medium whitespace-nowrap"
            >
              <Clock size={16} aria-hidden="true" /> Staff Shifts & Cashier Activity
            </SatinChip>
            <SatinChip
              selected={activeTab === 'floor'}
              onClick={() => setActiveTab('floor')}
              className="min-h-[44px] px-3.5 py-2 text-sm font-medium whitespace-nowrap"
            >
              <ClipboardList size={16} aria-hidden="true" /> Floor Shift Report
            </SatinChip>
          </div>
        </div>

        <div className="p-4 space-y-4">
          <ReportFreshnessBar
            asOf={dataAsOf}
            timeZone={venueTimeZone || ''}
            onRefresh={handleRefreshActive}
            refreshing={incidentsLoading || auditLoading || shiftLoading || slaLoading}
          />
          <ReportPresetsBar
            venueId={venueId}
            reportKey="staff_activity"
            currentFilters={{ activeTab, incidentStatusFilter, slaWindowDays }}
            onApplyPreset={handleApplyPreset}
            boardPacketParams={{ range: 'week' }}
          />
          {activeTab === 'floor' && venueId && (
            <FloorShiftReport venueId={venueId} venueName={venueName} refreshKey={floorRefresh} />
          )}
          {activeTab === 'incidents' && (
            <div className="space-y-3">
              {/* Filter Bar */}
              <CobaltSection title="Incident Filters" data-report-filters="">
          <div className="flex flex-wrap items-center gap-3">
                <div className="flex gap-1.5">
                  {['all', 'open', 'resolved'].map((st) => (
                    <SatinChip
                      key={st}
                      selected={incidentStatusFilter === st}
                      onClick={() => setIncidentStatusFilter(st)}
                      className="min-h-[44px] px-3.5 py-1.5 text-xs font-semibold capitalize"
                    >
                      {st}
                    </SatinChip>
                  ))}
                </div>
                <div className="relative">
                  <Search className="w-4 h-4 text-[#BDD0E2] absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                  <input
                    value={incidentSearch}
                    onChange={(e) => setIncidentSearch(e.target.value)}
                    placeholder="Search Incidents..."
                    aria-label="Search Incidents"
                    className="pl-9 pr-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white placeholder-[#93A9C0] w-52"
                  />
                </div>
              </div>
        </CobaltSection>

              {incidentsLoading ? (
                <div className="py-12 text-center"><Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin mx-auto" /></div>
              ) : incidentsError ? (
                <LoadError message={incidentsError} onRetry={() => fetchIncidents()} />
              ) : filteredIncidents.length === 0 ? (
                <ReportEmptyState
                  id="staff-activity-incidents-empty"
                  icon={Activity}
                  title="No Activity Logged Yet"
                  description="Floor Calls, Incidents, And Actions Will Appear Here Once Staff Begins Logging Floor Events And Shift Activity."
                  steps={[
                    'Add Your Staff Roster And Assign Roles In Staff Management.',
                    'Log Floor Calls Or Room Incidents From The Floor Desk Or Table Tablets.',
                    'Clock In Staff On Time Clock To Track Shift Hours And Cashier Volume.',
                  ]}
                  actionLabel="Open Floor Calls"
                  actionHref="/commander/floor-calls"
                  secondaryActionLabel="Manage Staff"
                  secondaryActionHref="/commander/staff"
                />
              ) : (
                <div className="space-y-2">
                  {filteredIncidents.map((a) => {
                    const tableNum = extractTableFromIncident(a);
                    return (
                      <div key={a.id} className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4 flex items-start gap-3">
                        <div
                          className="w-3 h-3 rounded-full mt-1.5 shrink-0"
                          style={{ backgroundColor: TYPE_COLORS[a.incident_type] || '#BDD0E2' }}
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap mb-1">
                            <span className="text-xs font-semibold text-[#F2F7FF] uppercase">
                              {String(a.incident_type || 'general').replace(/_/g, ' ')}
                            </span>
                            {tableNum && (
                              <span className="text-xs px-2 py-0.5 rounded bg-[#132A42] text-white">
                                Table {tableNum}
                              </span>
                            )}
                            {a.severity && (
                              <span className={`text-xs px-2 py-0.5 rounded capitalize ${
                                a.severity === 'high' || a.severity === 'critical'
                                  ? 'bg-[#EF4444]/20 text-[#EF4444]'
                                  : 'bg-[#132A42] text-[#BDD0E2]'
                              }`}>
                                {a.severity}
                              </span>
                            )}
                            <span className="text-xs text-[#93A9C0]">{fmtDateTime(a.created_at, venueTimeZone)}</span>
                          </div>
                          <p className="text-sm text-[#F2F7FF]">{a.description}</p>
                        </div>
                        <span className={`text-xs px-2.5 py-1 rounded-full capitalize shrink-0 ${
                          a.incident_status === 'open'
                            ? 'bg-[#1054AE]/20 text-[#F2F7FF]'
                            : a.incident_status === 'resolved'
                              ? 'bg-[#1054AE]/20 text-[#F2F7FF]'
                              : 'bg-[#132A42] text-[#BDD0E2]'
                        }`}>
                          {a.incident_status || 'logged'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {activeTab === 'audit' && (
            <div className="space-y-3">
              {auditError ? (
                <LoadError message={auditError} onRetry={() => fetchAuditLogs(auditFilters, 1, false)} />
              ) : (
                <div className="bg-[#0A1829] rounded-xl border border-[#445E77] overflow-hidden">
                  <AuditLogViewer
                    logs={auditLogs}
                    total={auditTotal}
                    isLoading={auditLoading}
                    onFilterChange={handleAuditFilterChange}
                    onLoadMore={handleLoadMoreAudit}
                    hasMore={auditHasMore}
                  />
                </div>
              )}
            </div>
          )}

          {activeTab === 'shifts' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-3 bg-[#0A1829] border border-[#445E77] rounded-xl p-3">
                <label className="text-xs text-[#BDD0E2] flex items-center gap-2">
                  <span>From</span>
                  <input
                    type="date"
                    value={shiftStart}
                    onChange={(e) => setShiftStart(e.target.value)}
                    className="bg-[#132A42] border border-[#5A7590] rounded-lg px-2.5 py-1.5 text-xs text-white"
                  />
                </label>
                <label className="text-xs text-[#BDD0E2] flex items-center gap-2">
                  <span>To</span>
                  <input
                    type="date"
                    value={shiftEnd}
                    onChange={(e) => setShiftEnd(e.target.value)}
                    className="bg-[#132A42] border border-[#5A7590] rounded-lg px-2.5 py-1.5 text-xs text-white"
                  />
                </label>
              </div>

              {shiftLoading ? (
                <div className="py-16 text-center"><Loader2 className="w-7 h-7 text-[#F2F7FF] animate-spin mx-auto" /></div>
              ) : shiftError ? (
                <LoadError message={shiftError} onRetry={() => fetchShiftSummary()} />
              ) : (
                <>
                  <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                    {[
                      { label: 'Staff Roster', value: asNumber(shiftTotals.staff_count), displayVal: String(asNumber(shiftTotals.staff_count)) },
                      { label: 'Hours Clocked', value: <>{asNumber(shiftTotals.total_hours)}h</>, displayVal: `${asNumber(shiftTotals.total_hours)}h` },
                      { label: 'Cashier Txns', value: asNumber(shiftTotals.total_transactions), displayVal: String(asNumber(shiftTotals.total_transactions)) },
                      { label: 'Volume Processed', value: fmtMoney(shiftTotals.total_volume), displayVal: fmtMoney(shiftTotals.total_volume), color: '#F2F7FF' },
                      { label: 'Voids Processed', value: asNumber(shiftTotals.total_voids), displayVal: String(asNumber(shiftTotals.total_voids)), color: '#EF4444' },
                    ].map((card) => (
                      <CommanderMetricCard
                        key={card.label}
                        className="p-3.5 text-xl cursor-pointer hover:border-[#1054AE] transition-colors"
                        label={card.label}
                        value={card.value}
                        color={card.color}
                        role="button"
                        tabIndex={0}
                        aria-label={`Inspect ${card.label} Breakdown`}
                        onClick={() => openShiftDrillDown(card.label, card.displayVal)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            openShiftDrillDown(card.label, card.displayVal);
                          }
                        }}
                      />
                    ))}
                  </div>

                  <div className="bg-[#0A1829] border border-[#445E77] rounded-xl overflow-hidden">
                    <div
                      className="overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1054AE]"
                      tabIndex={0}
                      role="region"
                      aria-label="Staff Shift Summary"
                    >
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-[#132A42] text-[#BDD0E2] uppercase">
                            <th className="p-3">Staff Member</th>
                            <th className="p-3">Role</th>
                            <th className="p-3 text-right">Shifts</th>
                            <th className="p-3 text-right">Hours</th>
                            <th className="p-3 text-right">Cashier Txns</th>
                            <th className="p-3 text-right">Volume</th>
                            <th className="p-3 text-right">Voids</th>
                            <th className="p-3 text-right">Incidents Resolved</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#445E77]/60">
                          {shiftStaff.map((s) => (
                            <tr key={s.staff_id} className="hover:bg-[#132A42]/30">
                              <td className="p-3 font-semibold text-white">{s.display_name}</td>
                              <td className="p-3 text-[#F2F7FF] capitalize">{s.role}</td>
                              <td className="p-3 text-right text-[#F2F7FF]">{s.shifts_count}</td>
                              <td className="p-3 text-right text-white font-semibold">{s.hours_clocked}h</td>
                              <td className="p-3 text-right text-[#F2F7FF]">{s.transactions_processed}</td>
                              <td className="p-3 text-right text-[#F2F7FF] font-semibold">{fmtMoney(s.volume_processed)}</td>
                              <td className="p-3 text-right text-[#EF4444] font-semibold">{s.voids_processed}</td>
                              <td className="p-3 text-right text-[#F2F7FF]">{s.incidents_resolved}</td>
                            </tr>
                          ))}
                          {shiftStaff.length === 0 && (
                            <tr>
                              <td colSpan={8} className="p-8 text-center text-[#BDD0E2]">No Staff Shift Records For This Period</td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Staff And Floor SLA Scorecards Section */}
          <section
            aria-label="Staff And Floor SLA Scorecards"
            className="mt-6 bg-[#0A1829] border border-[#445E77] rounded-2xl overflow-hidden"
          >
            <div className="px-4 py-3.5 bg-[#0D192E] border-b border-[#445E77] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#132240] border border-[#1E3A5F] flex items-center justify-center shrink-0">
                  <Award className="w-5 h-5 text-[#F2F7FF]" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-white">Staff And Floor SLA Scorecards</h2>
                  <p className="text-xs text-[#9FB3C8]">
                    Floor Call Response Speed, Dealer Downs Dealt, Punctuality Against The Posted Schedule, And Cage Accuracy
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                {SLA_WINDOW_OPTIONS.map((opt) => (
                  <SatinChip
                    key={opt.days}
                    selected={slaWindowDays === opt.days}
                    onClick={() => setSlaWindowDays(opt.days)}
                    className="min-h-[44px] px-3 text-xs font-semibold"
                  >
                    {opt.label}
                  </SatinChip>
                ))}
              </div>
            </div>

            <div className="p-4 space-y-4">
              {slaLoading ? (
                <div className="py-10 text-center">
                  <Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin mx-auto" />
                </div>
              ) : slaError ? (
                <LoadError message={slaError} onRetry={() => fetchSlaScorecards()} />
              ) : (
                <>
                  {slaUnavailable.length > 0 && (
                    <p role="alert" className="rounded-xl border border-[#EF4444]/50 bg-[#EF4444]/10 px-3.5 py-2.5 text-xs font-semibold text-[#FCA5A5]">
                      Some Figures Are Missing. Could Not Read: {slaUnavailable.join(', ')}.
                    </p>
                  )}
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    {[
                      { label: 'Avg Response Time', value: fmtSlaDuration(slaSummary?.avg_floor_call_sla_sec), color: '#F2F7FF' },
                      { label: 'Venue SLA Grade', value: venueSlaGrade.label, color: venueSlaGrade.color },
                      { label: 'Total Downs Dealt', value: String(asNumber(slaSummary?.total_downs_dealt, 0)), color: '#F2F7FF' },
                      { label: 'Avg Cage Accuracy', value: fmtPct(slaSummary?.avg_cage_accuracy_pct), color: '#F2F7FF' },
                    ].map((card) => (
                      <CommanderMetricCard
                        key={card.label}
                        className="p-3.5 text-xl cursor-pointer hover:border-[#1054AE] transition-colors"
                        label={card.label}
                        value={card.value}
                        color={card.color}
                        labelFirst
                        role="button"
                        tabIndex={0}
                        aria-label={`Inspect ${card.label} Breakdown`}
                        onClick={() => openSlaDrillDown(card.label, card.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            openSlaDrillDown(card.label, card.value);
                          }
                        }}
                      />
                    ))}
                  </div>

                  <div className="bg-[#0D192E] border border-[#1E3A5F] rounded-xl overflow-hidden">
                    <div
                      className="overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1054AE]"
                      tabIndex={0}
                      role="region"
                      aria-label="Staff SLA Scorecards"
                    >
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-[#132240] text-[#A9BDD1]">
                            <th className="p-3 font-semibold">Staff Member</th>
                            <th className="p-3 font-semibold">Role</th>
                            <th className="p-3 font-semibold text-right">Avg Response Time</th>
                            <th className="p-3 font-semibold text-center">SLA Grade</th>
                            <th className="p-3 font-semibold text-right">Downs Dealt</th>
                            <th className="p-3 font-semibold text-right">Shifts Worked</th>
                            <th className="p-3 font-semibold text-right">Punctuality</th>
                            <th className="p-3 font-semibold text-right">Cage Accuracy</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#1E3A5F]">
                          {slaScorecards.map((row) => {
                            const gradeMeta = SLA_GRADE_STYLES[row.sla_grade] || SLA_GRADE_STYLES['N/A'];
                            const hasAcc = row.cage_accuracy_pct !== null && row.cage_accuracy_pct !== undefined;
                            const acc = asNumber(row.cage_accuracy_pct, 0);
                            const accColor = !hasAcc ? '#9FB3C8' : acc >= 98 ? '#1054AE' : acc >= 90 ? '#1054AE' : '#EF4444';
                            return (
                              <tr key={row.staff_id} className="hover:bg-[#132A42]/60">
                                <td className="p-3 font-semibold text-white">{row.display_name}</td>
                                <td className="p-3 text-[#F2F7FF] capitalize">{row.role}</td>
                                <td className="p-3 text-right font-mono text-[#F2F7FF]">
                                  {fmtSlaDuration(row.avg_floor_call_sla_sec)}
                                </td>
                                <td className="p-3 text-center">
                                  <span
                                    className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold"
                                    style={{
                                      background: gradeMeta.bg,
                                      border: `1px solid ${gradeMeta.border}`,
                                      color: gradeMeta.color,
                                    }}
                                  >
                                    {gradeMeta.label}
                                  </span>
                                </td>
                                <td className="p-3 text-right font-semibold text-[#F2F7FF]">
                                  {asNumber(row.downs_dealt, 0)}
                                </td>
                                <td className="p-3 text-right text-[#A9BDD1]">
                                  {asNumber(row.shifts_worked, 0)}
                                </td>
                                <td className="p-3 text-right text-[#A9BDD1]">
                                  {fmtPct(row.punctuality_pct)}
                                </td>
                                <td className="p-3 text-right font-semibold" style={{ color: accColor }}>
                                  {fmtPct(row.cage_accuracy_pct)}
                                </td>
                              </tr>
                            );
                          })}
                          {slaScorecards.length === 0 && (
                            <tr>
                              <td colSpan={8} className="p-8 text-center text-[#9FB3C8]">
                                No Staff SLA Scorecards Recorded Yet
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </div>
          </section>
          <SignedScanReconciliationPanel venueId={getStaffData()?.venue_id || null} />
          <ComplianceScanAuditFleetPanel venueId={getStaffData()?.venue_id || null} />
        </div>
        {drillDown && (
          <KpiDrillDownDialog
            open={Boolean(drillDown)}
            onClose={() => setDrillDown(null)}
            title={drillDown?.title}
            subtitle={drillDown?.subtitle}
            value={drillDown?.value}
            columns={drillDown?.columns}
            rows={drillDown?.rows}
          />
        )}
      </main>
    </CobaltWorkspace>
    </CommanderLayout>
  );
}
