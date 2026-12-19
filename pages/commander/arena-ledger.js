/**
 * Arena Ledger
 * /commander/arena-ledger
 * Authenticated venue financial & table audit ledger with KPI summary,
 * date-range filtering, transaction-type filtering, live auto-sync, and CSV export.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Shield, Search, RefreshCw, Download, Loader2, X,
  DollarSign, ArrowDownCircle, ArrowUpCircle, Clock, Gift,
  FileText, AlertTriangle, Calendar
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip } from '../../src/components/commander/shared/Satin';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffData, getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import {
  apiData, asArray, asNumber, asObject, apiFailed, apiError, readJson
} from '../../src/lib/commander/apiShape';
import { escapeCsvCell } from '../../src/lib/commander/reportExport';
import { businessDateKey, addDaysToKey } from '../../src/lib/commander/businessDate';
import { displayTxNotes } from '../../src/components/commander/cashier/cashierUtils';
import { HARDWARE_SCAN_EVENT, isMemberCardScan } from '../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../src/lib/commander/scanFeedback';

const LEDGER_TITLE = 'Arena Ledger';
const LEDGER_SUMMARY =
  'The Authenticated Live Record Of Every Venue Financial And Table Operation: Cage Buy-Ins, Cash-Outs, Time Billing Sessions, Comps, And Staff Audit Logs.';
const LEDGER_STEPS = [
  {
    title: 'Search And Filter',
    body: 'Filter By Date Range, Category, Or Transaction Type, Or Search By Player, Table, Or Record ID.',
    target: '[data-ledger-controls]'
  },
  {
    title: 'The Ledger Stream',
    body: 'Newest Events Arrive At The Top With Time, Table, Actor, Event, Amount, And Exportable CSV Records.',
    target: '.thin-scrollbar'
  }
];

const CATEGORY_TABS = [
  { id: 'all', label: 'All Events' },
  { id: 'cashier', label: 'Cashier' },
  { id: 'time_billing', label: 'Time Billing' },
  { id: 'comps', label: 'Comps' },
  { id: 'audit', label: 'Audit Logs' }
];

const TYPE_OPTIONS = [
  { value: '', label: 'All Transaction Types' },
  { value: 'buy_in', label: 'Buy-In' },
  { value: 'cash_out', label: 'Cash-Out' },
  { value: 'add_on', label: 'Add-On' },
  { value: 'chip_fill', label: 'Chip Fill' },
  { value: 'table_credit', label: 'Table Credit' },
  { value: 'time_purchase', label: 'Time Purchase' },
  { value: 'membership', label: 'Membership' },
  { value: 'void', label: 'Void' },
  { value: 'session_started', label: 'Session Started' },
  { value: 'session_completed', label: 'Session Completed' },
  { value: 'comp_award', label: 'Comp Award' },
  { value: 'comp_redeem', label: 'Comp Redeem' },
  { value: 'comp_void', label: 'Comp Void' }
];

const DATE_PRESETS = [
  { id: 'today', label: 'Today', days: 0 },
  { id: '7d', label: '7 Days', days: 7 },
  { id: '30d', label: '30 Days', days: 30 },
  { id: 'all', label: 'All Time', days: null }
];

function formatMoney(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return '$0.00';
  return `${num < 0 ? '-$' : '$'}${Math.abs(num).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatTimestamp(iso) {
  if (!iso) return 'Unknown Time';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Unknown Time';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
}

function categoryStyle(category, actionType, voided) {
  if (voided || actionType === 'void' || actionType === 'comp_void') {
    return { badge: 'bg-[#EF4444]/15 text-[#EF4444] border-[#EF4444]/40', icon: AlertTriangle };
  }
  if (category === 'cashier') {
    if (actionType === 'cash_out' || actionType === 'chip_fill') {
      return { badge: 'bg-[#1054AE]/15 text-[#F2F7FF] border-[#1054AE]/40', icon: ArrowUpCircle };
    }
    if (actionType === 'table_credit') {
      return { badge: 'bg-[#1054AE]/15 text-[#F2F7FF] border-[#1054AE]/40', icon: ArrowDownCircle };
    }
    return { badge: 'bg-[#1054AE]/15 text-[#F2F7FF] border-[#1054AE]/40', icon: ArrowDownCircle };
  }
  if (category === 'time_billing') {
    return { badge: 'bg-[#1054AE]/15 text-[#F2F7FF] border-[#1054AE]/40', icon: Clock };
  }
  if (category === 'comps') {
    return { badge: 'bg-[#0C55C0]/20 text-[#F2F7FF] border-[#1054AE]/40', icon: Gift };
  }
  return { badge: 'bg-[#132A42] text-[#BDD0E2] border-[#445E77]', icon: Shield };
}

function buildDetailPills(entry) {
  const d = asObject(entry?.details);
  const pills = [];
  if (entry?.payment_method) pills.push(entry.payment_method);
  if (d.status) pills.push(d.status);
  if (d.duration_minutes != null && Number(d.duration_minutes) > 0) {
    pills.push(`${d.duration_minutes} Min`);
  }
  if (d.chip_count != null && Number(d.chip_count) > 0) {
    pills.push(`${Number(d.chip_count).toLocaleString()} Chips`);
  }
  if (d.comp_category) pills.push(d.comp_category);
  if (d.action_category) pills.push(d.action_category);
  if (d.void_reason) pills.push(`Void: ${d.void_reason}`);
  if (displayTxNotes(d.notes)) pills.push(displayTxNotes(d.notes).slice(0, 60));
  return pills;
}

export default function ArenaLedgerPage() {
  useEffect(() => { busEmit.sessionStart?.('commander-arena-ledger'); }, []);
  const router = useRouter();

  const [venueId, setVenueId] = useState(null);
  const [entries, setEntries] = useState([]);
  const [summary, setSummary] = useState({
    total_entries: 0,
    total_buy_ins: 0,
    total_cash_outs: 0,
    net_drop: 0,
    time_billing_collected: 0,
    comps_issued: 0,
    audit_events_count: 0,
    category_counts: { all: 0, cashier: 0, time_billing: 0, comps: 0, audit: 0 }
  });
  const [warnings, setWarnings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(null);

  // Filters
  const [category, setCategory] = useState('all');
  const [typeFilter, setTypeFilter] = useState('');
  const [datePreset, setDatePreset] = useState('7d');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [searchTerm, setSearchTerm] = useState('');

  // Scan Member Card QR -> Instant In-Place Arena Ledger Filter
  useEffect(() => {
    const vid = getStaffData()?.venue_id || null;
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
          return;
        }
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim();
        if (fullName) {
          playScanTone('success');
          setSearchTerm(fullName);
          recordScanTelemetry({
            venueId: vid,
            eventType: 'report_qr_filter',
            message: `Arena Ledger QR Filter: ${fullName}`,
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

  // Initialize default 7-day range on client mount only (hydration-safe)
  useEffect(() => {
    const todayKey = businessDateKey();
    setDateFrom(addDaysToKey(todayKey, -7));
    setDateTo(todayKey);
  }, []);

  // Auth guard & venue resolution (AL-P0-3)
  useEffect(() => {
    const rawSession = getStaffSession();
    const staffData = getStaffData();
    if (!rawSession || !staffData?.venue_id) {
      router.push('/commander/login').catch((e) => console.warn('[Ledger] Redirect warning:', e?.message || e));
      return;
    }
    setVenueId(staffData.venue_id);
  }, [router]);

  const applyDatePreset = (preset) => {
    setDatePreset(preset.id);
    if (preset.days === null) {
      setDateFrom('');
      setDateTo('');
      return;
    }
    const todayKey = businessDateKey();
    setDateFrom(addDaysToKey(todayKey, -preset.days));
    setDateTo(todayKey);
  };

  const fetchLedger = useCallback(async ({ silent = false, signal } = {}) => {
    if (!venueId) return;
    if (silent) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setLoadError(null);

    try {
      const params = new URLSearchParams();
      params.set('venue_id', String(venueId));
      params.set('category', category);
      if (typeFilter) params.set('type', typeFilter);
      if (dateFrom) params.set('from', dateFrom);
      if (dateTo) params.set('to', dateTo);
      params.set('limit', '300');

      const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch(`/api/commander/arena-ledger?${params.toString()}`, fetchOpts);
      const json = await readJson(res);
      if (fetchOpts.signal?.aborted) return;

      if (apiFailed(res, json)) {
        if (!silent) setLoadError(apiError(res, json, 'Arena Ledger'));
        return;
      }

      const data = apiData(json);
      const list = asArray(data.entries);
      const sum = asObject(data.summary);
      const counts = asObject(sum.category_counts);

      setEntries(list);
      setWarnings(asArray(data.warnings));
      setSummary({
        total_entries: asNumber(sum.total_entries, list.length),
        total_buy_ins: asNumber(sum.total_buy_ins, 0),
        total_cash_outs: asNumber(sum.total_cash_outs, 0),
        net_drop: asNumber(sum.net_drop, 0),
        time_billing_collected: asNumber(sum.time_billing_collected, 0),
        comps_issued: asNumber(sum.comps_issued, 0),
        audit_events_count: asNumber(sum.audit_events_count, 0),
        category_counts: {
          all: asNumber(counts.all, list.length),
          cashier: asNumber(counts.cashier, 0),
          time_billing: asNumber(counts.time_billing, 0),
          comps: asNumber(counts.comps, 0),
          audit: asNumber(counts.audit, 0)
        }
      });
    } catch (err) {
      if (err?.name === 'AbortError') return;
      if (!silent) setLoadError('Could Not Load Arena Ledger');
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [venueId, category, typeFilter, dateFrom, dateTo]);

  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    fetchLedger({ silent: false, signal: controller.signal });
    return () => controller.abort();
  }, [venueId, fetchLedger]);

  // Background poll every 30s without loading flicker (AL-P0-4)
  useEffect(() => {
    if (!venueId) return;
    const timer = setInterval(() => {
      fetchLedger({ silent: true });
    }, 30000);
    return () => clearInterval(timer);
  }, [venueId, fetchLedger]);

  useCommanderSync(venueId || '', () => fetchLedger({ silent: true }), { entities: ['members', 'tables'] });

  const visibleEntries = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((entry) => {
      const details = asObject(entry?.details);
      const hay = [
        entry?.actor_name,
        entry?.staff_name,
        entry?.table_label,
        entry?.action_label,
        entry?.action_type,
        entry?.payment_method,
        entry?.source_id,
        details.notes,
        details.comp_category,
        details.action_category
      ].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(q);
    });
  }, [entries, searchTerm]);

  const handleExportCsv = () => {
    if (visibleEntries.length === 0) return;
    const headers = [
      'Timestamp',
      'Category',
      'Event Type',
      'Table Or Area',
      'Actor',
      'Amount',
      'Payment Method',
      'Status',
      'Details',
      'Record ID'
    ];
    const rows = visibleEntries.map((entry) => {
      const pills = buildDetailPills(entry).join(' | ');
      return [
        entry.created_at || '',
        entry.category || '',
        entry.action_label || entry.action_type || '',
        entry.table_label || 'Venue',
        entry.actor_name || 'System',
        entry.amount !== null && entry.amount !== undefined ? Number(entry.amount).toFixed(2) : '',
        entry.payment_method || '',
        entry.voided ? 'Voided' : 'Recorded',
        pills,
        entry.source_id || entry.id || ''
      ].map(escapeCsvCell).join(',');
    });
    const csvContent = [headers.map(escapeCsvCell).join(','), ...rows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `arena-ledger-${dateTo || 'export'}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <CommanderLayout title="Arena Ledger" backHref="/commander/dashboard">
      <SEOHead
        title="Commander - Arena Ledger"
        description="Authenticated Venue Financial And Table Audit Ledger"
        noindex={true}
      />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title={LEDGER_TITLE}
          summary={LEDGER_SUMMARY}
          steps={LEDGER_STEPS}
          status={loading ? 'Loading Ledger...' : `${visibleEntries.length} Records`}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <SatinButton
            variant="primary"
            size="md"
            onClick={handleExportCsv}
            disabled={visibleEntries.length === 0}
            className="min-h-[44px] px-3.5 text-sm font-semibold inline-flex items-center gap-1.5"
          >
            <Download className="w-4 h-4" />
            Export CSV
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => fetchLedger({ silent: false })}
            className="w-11 h-11 min-w-[44px] min-h-[44px] p-0 flex items-center justify-center"
            aria-label="Refresh Ledger"
          >
            <RefreshCw className={`w-5 h-5 text-[#BDD0E2] ${(loading || refreshing) ? 'animate-spin' : ''}`} />
          </SatinButton>
        </PageBar>

        <div className="max-w-7xl mx-auto px-4 py-4 space-y-4">
          {loadError ? (
            <LoadError message={loadError} onRetry={() => fetchLedger({ silent: false })} />
          ) : (
            <>
              {/* KPI Summary Cards */}
              <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
                <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4">
                  <div className="flex items-center justify-between text-xs text-[#BDD0E2] mb-1">
                    <span>Net Drop</span>
                    <DollarSign className="w-4 h-4 text-[#F2F7FF]" />
                  </div>
                  <p className={`text-xl font-bold ${summary.net_drop >= 0 ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}>
                    {loading ? '...' : formatMoney(summary.net_drop)}
                  </p>
                </div>
                <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4">
                  <div className="flex items-center justify-between text-xs text-[#BDD0E2] mb-1">
                    <span>Total Buy-Ins</span>
                    <ArrowDownCircle className="w-4 h-4 text-[#F2F7FF]" />
                  </div>
                  <p className="text-xl font-bold text-white">
                    {loading ? '...' : formatMoney(summary.total_buy_ins)}
                  </p>
                </div>
                <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4">
                  <div className="flex items-center justify-between text-xs text-[#BDD0E2] mb-1">
                    <span>Total Cash-Outs</span>
                    <ArrowUpCircle className="w-4 h-4 text-[#F2F7FF]" />
                  </div>
                  <p className="text-xl font-bold text-[#F2F7FF]">
                    {loading ? '...' : formatMoney(summary.total_cash_outs)}
                  </p>
                </div>
                <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4">
                  <div className="flex items-center justify-between text-xs text-[#BDD0E2] mb-1">
                    <span>Time Collected</span>
                    <Clock className="w-4 h-4 text-[#F2F7FF]" />
                  </div>
                  <p className="text-xl font-bold text-[#F2F7FF]">
                    {loading ? '...' : formatMoney(summary.time_billing_collected)}
                  </p>
                </div>
                <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 col-span-2 lg:col-span-1">
                  <div className="flex items-center justify-between text-xs text-[#BDD0E2] mb-1">
                    <span>Comps Issued</span>
                    <Gift className="w-4 h-4 text-[#F2F7FF]" />
                  </div>
                  <p className="text-xl font-bold text-white">
                    {loading ? '...' : formatMoney(summary.comps_issued)}
                  </p>
                </div>
              </div>

              {warnings.length > 0 && (
                <div className="bg-[#0A1829] border border-[#1054AE]/40 rounded-xl px-4 py-2.5 flex items-center gap-2 text-xs text-[#F2F7FF]">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-[#F2F7FF]" />
                  <span>Partial Stream Notice: {warnings.join(' • ')}</span>
                </div>
              )}

              {/* Controls Bar */}
              <div
                data-ledger-controls=""
                className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 space-y-3"
              >
                {/* Category Tabs + Date Presets */}
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div className="flex flex-wrap gap-2">
                    {CATEGORY_TABS.map((tab) => {
                      const active = category === tab.id;
                      const count = summary.category_counts[tab.id] ?? 0;
                      return (
                        <SatinChip
                          key={tab.id}
                          selected={active}
                          onClick={() => setCategory(tab.id)}
                          className="min-h-[44px] sm:min-h-[40px] px-3.5 text-xs font-semibold"
                        >
                          {tab.label} ({count})
                        </SatinChip>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {DATE_PRESETS.map((preset) => (
                      <SatinChip
                        key={preset.id}
                        selected={datePreset === preset.id}
                        onClick={() => applyDatePreset(preset)}
                        className="min-h-[44px] sm:min-h-[38px] px-3 text-xs font-semibold"
                      >
                        {preset.label}
                      </SatinChip>
                    ))}
                  </div>
                </div>

                {/* Search + Type Filter + Date Range Pickers */}
                <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
                  <div className="relative md:col-span-4">
                    <Search className="w-4 h-4 text-[#9FB3C8] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      placeholder="Search Player, Table, Notes, Or ID..."
                      aria-label="Search Ledger Entries"
                      className="w-full pl-9 pr-8 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
                    />
                    {searchTerm && (
                      <button
                        type="button"
                        onClick={() => setSearchTerm('')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#BDD0E2]"
                        aria-label="Clear Ledger Search"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  <div className="md:col-span-3">
                    <select
                      value={typeFilter}
                      onChange={(e) => setTypeFilter(e.target.value)}
                      aria-label="Filter By Transaction Type"
                      className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:border-[#1054AE] focus:outline-none"
                    >
                      {TYPE_OPTIONS.map((opt) => (
                        <option key={opt.value || 'all'} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </div>

                  <div className="md:col-span-5 grid grid-cols-2 gap-2">
                    <div className="relative">
                      <Calendar className="w-4 h-4 text-[#9FB3C8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="date"
                        value={dateFrom}
                        onChange={(e) => { setDatePreset('custom'); setDateFrom(e.target.value); }}
                        aria-label="Start Date"
                        className="w-full pl-9 pr-2 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-xs text-white focus:border-[#1054AE] focus:outline-none"
                      />
                    </div>
                    <div className="relative">
                      <Calendar className="w-4 h-4 text-[#9FB3C8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="date"
                        value={dateTo}
                        onChange={(e) => { setDatePreset('custom'); setDateTo(e.target.value); }}
                        aria-label="End Date"
                        className="w-full pl-9 pr-2 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-xs text-white focus:border-[#1054AE] focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Ledger Stream */}
              <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl overflow-hidden thin-scrollbar">
                {loading ? (
                  <div className="py-16 flex flex-col items-center justify-center gap-3 text-[#9FB3C8]">
                    <Loader2 className="w-7 h-7 animate-spin text-[#F2F7FF]" />
                    <p className="text-sm font-medium">Loading Venue Ledger...</p>
                  </div>
                ) : visibleEntries.length === 0 ? (
                  <div className="py-16 text-center space-y-2 px-4">
                    <FileText className="w-10 h-10 text-[#445E77] mx-auto" />
                    <p className="text-sm font-semibold text-[#F2F7FF]">No Matching Ledger Records Found</p>
                    <p className="text-xs text-[#9FB3C8]">
                      Adjust The Date Range, Category, Or Search Terms To Inspect Earlier Activity.
                    </p>
                  </div>
                ) : (
                  <>
                    {/* Desktop Table View */}
                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="bg-[#0F2236] border-b border-[#445E77] text-xs uppercase tracking-wider text-[#9FB3C8]">
                            <th className="py-3 px-4 font-semibold">Timestamp</th>
                            <th className="py-3 px-4 font-semibold">Event</th>
                            <th className="py-3 px-4 font-semibold">Table Or Area</th>
                            <th className="py-3 px-4 font-semibold">Player Or Actor</th>
                            <th className="py-3 px-4 font-semibold text-right">Amount</th>
                            <th className="py-3 px-4 font-semibold">Details</th>
                            <th className="py-3 px-4 font-semibold text-right">Record ID</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#445E77]/40 text-sm">
                          {visibleEntries.map((entry) => {
                            const style = categoryStyle(entry.category, entry.action_type, entry.voided);
                            const Icon = style.icon;
                            const pills = buildDetailPills(entry);
                            const shortId = String(entry.source_id || entry.id || '').slice(0, 8);

                            return (
                              <tr key={entry.id} className="hover:bg-[#132A42]/50 transition-colors">
                                <td className="py-3 px-4 text-xs text-[#BDD0E2] whitespace-nowrap font-mono">
                                  {formatTimestamp(entry.created_at)}
                                </td>
                                <td className="py-3 px-4 whitespace-nowrap">
                                  <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border ${style.badge}`}>
                                    <Icon className="w-3.5 h-3.5" />
                                    {entry.action_label || 'Event'}
                                  </span>
                                </td>
                                <td className="py-3 px-4 text-xs text-[#F2F7FF] whitespace-nowrap">
                                  {entry.table_label || 'Venue'}
                                  {entry.seat_number != null ? ` • Seat ${entry.seat_number}` : ''}
                                </td>
                                <td className="py-3 px-4 font-medium text-white whitespace-nowrap">
                                  {entry.actor_name || 'System'}
                                </td>
                                <td className="py-3 px-4 text-right font-mono font-bold whitespace-nowrap">
                                  {entry.amount !== null && entry.amount !== undefined ? (
                                    <span className={
                                      entry.voided
                                        ? 'line-through text-[#9FB3C8]'
                                        : entry.direction === 'out'
                                          ? 'text-[#F2F7FF]'
                                          : 'text-[#F2F7FF]'
                                    }>
                                      {entry.direction === 'out' ? '-' : '+'}{formatMoney(entry.amount)}
                                    </span>
                                  ) : (
                                    <span className="text-[#9FB3C8]">--</span>
                                  )}
                                </td>
                                <td className="py-3 px-4">
                                  <div className="flex flex-wrap gap-1.5">
                                    {pills.length > 0 ? pills.map((pill, idx) => (
                                      <span
                                        key={idx}
                                        className="text-xs px-2 py-0.5 rounded bg-[#132A42] border border-[#445E77]/70 text-[#BDD0E2]"
                                      >
                                        {pill}
                                      </span>
                                    )) : (
                                      <span className="text-xs text-[#9FB3C8]">--</span>
                                    )}
                                  </div>
                                </td>
                                <td className="py-3 px-4 text-right text-xs font-mono text-[#9FB3C8] whitespace-nowrap">
                                  {shortId || '--'}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Mobile / Tablet Card View */}
                    <div className="md:hidden divide-y divide-[#445E77]/40">
                      {visibleEntries.map((entry) => {
                        const style = categoryStyle(entry.category, entry.action_type, entry.voided);
                        const Icon = style.icon;
                        const pills = buildDetailPills(entry);
                        const shortId = String(entry.source_id || entry.id || '').slice(0, 8);

                        return (
                          <div key={entry.id} className="p-4 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border ${style.badge}`}>
                                <Icon className="w-3.5 h-3.5" />
                                {entry.action_label || 'Event'}
                              </span>
                              {entry.amount !== null && entry.amount !== undefined && (
                                <span className={`font-mono text-sm font-bold ${
                                  entry.voided
                                    ? 'line-through text-[#9FB3C8]'
                                    : entry.direction === 'out'
                                      ? 'text-[#F2F7FF]'
                                      : 'text-[#F2F7FF]'
                                }`}>
                                  {entry.direction === 'out' ? '-' : '+'}{formatMoney(entry.amount)}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-semibold text-white">{entry.actor_name || 'System'}</span>
                              <span className="text-[#BDD0E2]">
                                {entry.table_label || 'Venue'}
                                {entry.seat_number != null ? ` • Seat ${entry.seat_number}` : ''}
                              </span>
                            </div>
                            {pills.length > 0 && (
                              <div className="flex flex-wrap gap-1.5">
                                {pills.map((pill, idx) => (
                                  <span
                                    key={idx}
                                    className="text-xs px-2 py-0.5 rounded bg-[#132A42] border border-[#445E77]/70 text-[#BDD0E2]"
                                  >
                                    {pill}
                                  </span>
                                ))}
                              </div>
                            )}
                            <div className="flex items-center justify-between text-xs text-[#9FB3C8] font-mono">
                              <span>{formatTimestamp(entry.created_at)}</span>
                              <span>ID {shortId || '--'}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </CommanderLayout>
  );
}
