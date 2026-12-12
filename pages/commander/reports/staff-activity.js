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
import { useState, useEffect, useCallback, useMemo } from 'react';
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
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import AuditLogViewer from '../../../src/components/commander/admin/AuditLogViewer';
import PageBar from '../../../src/components/commander/shared/PageBar';
import LoadError from '../../../src/components/commander/shared/LoadError';
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffData } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../src/lib/commander/apiShape';
import { addDaysToKey, isDateKey } from '../../../src/lib/commander/businessDate';
import { useBusinessToday } from '../../../src/hooks/useVenueTimeZone';
import { downloadCsv, openPrintReport } from '../../../src/lib/commander/reportExport';
import { legibleText } from '../../../src/lib/commander/sdBlue';

const TYPE_COLORS = {
  floor_call: '#2D53D3',
  dispute: '#EF4444',
  incident: '#EF4444',
  maintenance: '#BDD0E2',
  general: '#2D53D3',
};

function extractTableFromIncident(item) {
  if (item?.table_number) return String(item.table_number);
  const m = String(item?.description || '').match(/\[Table\s+([^\]]+)\]/i);
  return m ? m[1].trim() : '';
}

function fmtDateTime(ts) {
  if (!ts) return '--';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '--';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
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
  A: { bg: 'rgba(45, 83, 211, 0.16)', border: 'rgba(45, 83, 211, 0.45)', color: '#F2F7FF', label: 'Grade A' },
  B: { bg: 'rgba(45, 83, 211, 0.16)', border: 'rgba(45, 83, 211, 0.45)', color: '#F2F7FF', label: 'Grade B' },
  C: { bg: 'rgba(45, 83, 211, 0.16)', border: 'rgba(45, 83, 211, 0.45)', color: '#F2F7FF', label: 'Grade C' },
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

  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [staffChecked, setStaffChecked] = useState(false);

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
    if (!venueId || !isDateKey(shiftStart) || !isDateKey(shiftEnd)) return;
    if (shiftStart > shiftEnd) {
      setShiftData(null);
      setShiftError('Start Date Must Be On Or Before End Date');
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
          fmtDateTime(a.created_at),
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
          fmtDateTime(l.created_at),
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
              fmtDateTime(l.created_at),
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
            fmtDateTime(a.created_at),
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
      <SEOHead
        title="Commander - Staff Activity"
        description="Club Commander Staff Operations, Venue Audit Trail, And Shift Accountability."
        noindex={true}
      />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <div className="bg-[#0A1829] border-b border-[#445E77]">
          <PageBar
            title="Staff Operations"
            summary="Review Floor Incidents, Search The Venue-Scoped Staff Audit Trail With Real Actor Names, And Track Staff Hours, Cashier Transactions, Voids, And Resolved Incidents."
            className="px-4 py-1.5"
          >
            <div className="flex items-center gap-2 ml-auto">
              {/* The Floor Shift Report tab carries its own CSV and Print. */}
              {activeTab !== 'floor' && (<>
              <button
                type="button"
                onClick={handleExportCsv}
                className="min-h-[40px] px-3 py-2 rounded-lg bg-[#132A42] border border-[#5A7590] text-xs font-semibold text-white hover:bg-[#1B3753] flex items-center gap-1.5"
              >
                <Download className="w-4 h-4 text-[#F2F7FF]" /> CSV
              </button>
              <button
                type="button"
                onClick={handlePrint}
                className="min-h-[40px] px-3 py-2 rounded-lg bg-[#0C55C0] text-white text-xs font-semibold hover:bg-[#0A4AA8] flex items-center gap-1.5"
              >
                <Printer className="w-4 h-4" /> Print
              </button>
              </>)}
              <button
                type="button"
                onClick={handleRefreshActive}
                className="w-10 h-10 rounded-lg bg-[#132A42] border border-[#5A7590] flex items-center justify-center hover:bg-[#1B3753]"
                aria-label="Refresh Staff Activity"
              >
                <RefreshCw className="w-4 h-4 text-[#BDD0E2]" />
              </button>
            </div>
          </PageBar>

          <div className="flex px-4 gap-4 overflow-x-auto">
            <button
              type="button"
              onClick={() => setActiveTab('incidents')}
              className={`flex items-center gap-2 py-3 text-sm font-medium border-b-2 whitespace-nowrap transition-colors ${
                activeTab === 'incidents' ? 'border-[#2D53D3] text-[#F2F7FF]' : 'border-transparent text-[#BDD0E2] hover:text-white'
              }`}
            >
              <Activity size={16} /> Incidents & Floor Calls
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('audit')}
              className={`flex items-center gap-2 py-3 text-sm font-medium border-b-2 whitespace-nowrap transition-colors ${
                activeTab === 'audit' ? 'border-[#2D53D3] text-[#F2F7FF]' : 'border-transparent text-[#BDD0E2] hover:text-white'
              }`}
            >
              <Shield size={16} /> Audit Trail
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('shifts')}
              className={`flex items-center gap-2 py-3 text-sm font-medium border-b-2 whitespace-nowrap transition-colors ${
                activeTab === 'shifts' ? 'border-[#2D53D3] text-[#F2F7FF]' : 'border-transparent text-[#BDD0E2] hover:text-white'
              }`}
            >
              <Clock size={16} /> Staff Shifts & Cashier Activity
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('floor')}
              className={`flex items-center gap-2 py-3 text-sm font-medium border-b-2 whitespace-nowrap transition-colors ${
                activeTab === 'floor' ? 'border-[#2D53D3] text-[#F2F7FF]' : 'border-transparent text-[#BDD0E2] hover:text-white'
              }`}
            >
              <ClipboardList size={16} /> Floor Shift Report
            </button>
          </div>
        </div>

        <div className="p-4">
          {activeTab === 'floor' && venueId && (
            <FloorShiftReport venueId={venueId} venueName={venueName} refreshKey={floorRefresh} />
          )}
          {activeTab === 'incidents' && (
            <div className="space-y-3">
              {/* Filter Bar */}
              <div className="flex flex-wrap items-center gap-2 justify-between">
                <div className="flex gap-1.5">
                  {['all', 'open', 'resolved'].map((st) => (
                    <button
                      type="button"
                      key={st}
                      onClick={() => setIncidentStatusFilter(st)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold capitalize ${
                        incidentStatusFilter === st ? 'bg-[#0C55C0] text-white' : 'bg-[#132A42] text-[#BDD0E2]'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
                <div className="relative">
                  <Search className="w-4 h-4 text-[#BDD0E2] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    value={incidentSearch}
                    onChange={(e) => setIncidentSearch(e.target.value)}
                    placeholder="Search Incidents..."
                    aria-label="Search Incidents"
                    className="pl-9 pr-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white placeholder-[#93A9C0] w-52"
                  />
                </div>
              </div>

              {incidentsLoading ? (
                <div className="py-12 text-center"><Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin mx-auto" /></div>
              ) : incidentsError ? (
                <LoadError message={incidentsError} onRetry={() => fetchIncidents()} />
              ) : filteredIncidents.length === 0 ? (
                <div className="text-center py-16 bg-[#0A1829] rounded-xl border border-[#445E77]">
                  <Activity className="w-10 h-10 text-[#7F97B0] mx-auto mb-3" />
                  <p className="text-[#BDD0E2] font-medium">No Activity Logged Yet</p>
                  <p className="text-xs text-[#93A9C0] mt-1">Floor Calls, Incidents, And Actions Will Appear Here</p>
                </div>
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
                            <span className="text-xs text-[#93A9C0]">{fmtDateTime(a.created_at)}</span>
                          </div>
                          <p className="text-sm text-[#F2F7FF]">{a.description}</p>
                        </div>
                        <span className={`text-xs px-2.5 py-1 rounded-full capitalize shrink-0 ${
                          a.incident_status === 'open'
                            ? 'bg-[#2D53D3]/20 text-[#F2F7FF]'
                            : a.incident_status === 'resolved'
                              ? 'bg-[#2D53D3]/20 text-[#F2F7FF]'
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
                    <CommanderMetricCard
                      className="p-3.5 text-xl"
                      label="Staff Roster"
                      value={asNumber(shiftTotals.staff_count)}
                    />
                    <CommanderMetricCard
                      className="p-3.5 text-xl"
                      label="Hours Clocked"
                      value={<>{asNumber(shiftTotals.total_hours)}h</>}
                    />
                    <CommanderMetricCard
                      className="p-3.5 text-xl"
                      label="Cashier Txns"
                      value={asNumber(shiftTotals.total_transactions)}
                    />
                    <CommanderMetricCard
                      className="p-3.5 text-xl"
                      label="Volume Processed"
                      value={fmtMoney(shiftTotals.total_volume)}
                      color="#F2F7FF"
                    />
                    <CommanderMetricCard
                      className="p-3.5 text-xl"
                      label="Voids Processed"
                      value={asNumber(shiftTotals.total_voids)}
                      color="#EF4444"
                    />
                  </div>

                  <div className="bg-[#0A1829] border border-[#445E77] rounded-xl overflow-hidden">
                    <div className="overflow-x-auto">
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
                  <button
                    key={opt.days}
                    type="button"
                    onClick={() => setSlaWindowDays(opt.days)}
                    className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold border transition-colors ${
                      slaWindowDays === opt.days
                        ? 'bg-[#2D53D3] border-[#2D53D3] text-white'
                        : 'bg-[#132240] border-[#445E77] text-[#A9BDD1] hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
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
                    <CommanderMetricCard
                      className="p-3.5 text-xl"
                      label="Avg Response Time"
                      value={fmtSlaDuration(slaSummary?.avg_floor_call_sla_sec)}
                      color="#F2F7FF"
                      labelFirst
                    />
                    <CommanderMetricCard
                      className="p-3.5 text-xl"
                      label="Venue SLA Grade"
                      value={venueSlaGrade.label}
                      color={legibleText(venueSlaGrade.color)}
                      labelFirst
                    />
                    <CommanderMetricCard
                      className="p-3.5 text-xl"
                      label="Total Downs Dealt"
                      value={asNumber(slaSummary?.total_downs_dealt, 0)}
                      color="#F2F7FF"
                      labelFirst
                    />
                    <CommanderMetricCard
                      className="p-3.5 text-xl"
                      label="Avg Cage Accuracy"
                      value={fmtPct(slaSummary?.avg_cage_accuracy_pct)}
                      color="#F2F7FF"
                      labelFirst
                    />
                  </div>

                  <div className="bg-[#0D192E] border border-[#1E3A5F] rounded-xl overflow-hidden">
                    <div className="overflow-x-auto">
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
                            const accColor = !hasAcc ? '#9FB3C8' : acc >= 98 ? '#2D53D3' : acc >= 90 ? '#2D53D3' : '#EF4444';
                            return (
                              <tr key={row.staff_id} className="hover:bg-[#132240]/60">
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
                                      color: legibleText(gradeMeta.color),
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
                                <td className="p-3 text-right font-semibold" style={{ color: legibleText(accColor) }}>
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
        </div>
      </div>
    </CommanderLayout>
  );
}
