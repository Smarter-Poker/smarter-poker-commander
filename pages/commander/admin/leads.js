/**
 * Admin Lead Management Page
 * /commander/admin/leads
 *
 * Wave 5E fixes & upgrades:
 *  - Wrapped in CommanderLayout (keeping PageHelp + sr-only h1 for pageHelp.law.test.js)
 *  - Preserves global unfiltered KPI & tab counts across status filter clicks
 *  - All 10 statuses selectable in Lead Detail Modal without truncation
 *  - Editable Notes textarea + Save button wired to PATCH /api/commander/admin/leads
 *  - Proper await + rollback on failed status updates + live stats recompute
 *  - Safe rendering for landing-page leads lacking venue_name/contact_name/city/phone
 *  - Explicit Tailwind classes (no dynamic `${color}/20`), WCAG text-white active pill
 *  - Source badge, CSV Export, Convert To Pilot, Lock Admin, and useCommanderSync
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import SEOHead from '../../../src/components/seo/SEOHead';
import { useRouter } from 'next/router';
import useDebounce from '../../../src/hooks/useDebounce';
import {
  Phone, Mail, MapPin, Search, ChevronDown, XCircle, Building2,
  MoreVertical, Download, Save, Loader2, Lock, Rocket,
} from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import CommanderMetricCard from '../../../src/components/commander/shared/CommanderMetricCard';
import LoadError from '../../../src/components/commander/shared/LoadError';
import { getToken, getStaffSession } from '../../../src/lib/commander/clientAuth';
import { busEmit } from '../../../src/engine/EventBus';
import { broadcastChange, useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import { commanderFetch, commanderFetchJSON } from '../../../src/lib/commander/commanderFetch';
import PageHelp from '../../../src/components/commander/shared/PageHelp';
import { apiData, isPlainObject } from '../../../src/lib/commander/apiShape';
import { legibleText } from '../../../src/lib/commander/sdBlue';

const STATUS_CONFIG = {
  new: { label: 'New', dot: 'bg-[#2D53D3]', badge: 'bg-[#2D53D3]/20 text-[#F2F7FF] border-[#2D53D3]/40', textColor: 'text-[#F2F7FF]' },
  contacted: { label: 'Contacted', dot: 'bg-[#2D53D3]', badge: 'bg-[#2D53D3]/20 text-[#F2F7FF] border-[#2D53D3]/40', textColor: 'text-[#F2F7FF]' },
  demo_scheduled: { label: 'Demo Scheduled', dot: 'bg-[#2D53D3]', badge: 'bg-[#2D53D3]/20 text-[#F2F7FF] border-[#2D53D3]/40', textColor: 'text-[#F2F7FF]' },
  demo_completed: { label: 'Demo Completed', dot: 'bg-[#2D53D3]', badge: 'bg-[#2D53D3]/20 text-[#F2F7FF] border-[#2D53D3]/40', textColor: 'text-[#F2F7FF]' },
  negotiating: { label: 'Negotiating', dot: 'bg-[#2D53D3]', badge: 'bg-[#2D53D3]/20 text-[#F2F7FF] border-[#2D53D3]/40', textColor: 'text-[#F2F7FF]' },
  signed: { label: 'Signed', dot: 'bg-[#2D53D3]', badge: 'bg-[#2D53D3]/20 text-[#F2F7FF] border-[#2D53D3]/40', textColor: 'text-[#F2F7FF]' },
  setup: { label: 'In Setup', dot: 'bg-[#2D53D3]', badge: 'bg-[#2D53D3]/20 text-[#F2F7FF] border-[#2D53D3]/40', textColor: 'text-[#F2F7FF]' },
  live: { label: 'Live', dot: 'bg-[#2D53D3]', badge: 'bg-[#2D53D3]/20 text-[#F2F7FF] border-[#2D53D3]/40', textColor: 'text-[#F2F7FF]' },
  declined: { label: 'Declined', dot: 'bg-red-500', badge: 'bg-red-500/20 text-red-300 border-red-500/40', textColor: 'text-red-400' },
  lost: { label: 'Lost', dot: 'bg-slate-500', badge: 'bg-slate-500/20 text-slate-300 border-slate-500/40', textColor: 'text-slate-400' },
};

function csvCell(val) {
  const s = String(val ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function safeDate(raw, withTime = false) {
  if (!raw) return '-';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '-';
  return withTime ? d.toLocaleString('en-US') : d.toLocaleDateString('en-US');
}

export default function LeadManagementPage() {
  useEffect(() => { busEmit.sessionStart('commander-admin-leads'); }, []);
  const router = useRouter();

  const [leads, setLeads] = useState([]);
  const [stats, setStats] = useState(null);
  const [partial, setPartial] = useState(false);
  const readVersion = useRef(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionMessage, setActionMessage] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedLead, setSelectedLead] = useState(null);
  const [notesDraft, setNotesDraft] = useState('');
  const [savingNotes, setSavingNotes] = useState(false);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [showStatusMenu, setShowStatusMenu] = useState(null);
  const menuRef = useRef(null);
  const [venueId, setVenueId] = useState(null);

  const debouncedSearchTerm = useDebounce(searchTerm, 300);

  useEffect(() => {
    const token = getToken();
    const stored = getStaffSession();
    if (!token && !stored) {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
      return;
    }
    try {
      const s = JSON.parse(stored || '{}');
      if (s.venue_id) setVenueId(s.venue_id);
    } catch { /* ignore */ }
  }, [router]);

  // Dismiss status dropdown on Escape or outside click
  useEffect(() => {
    if (!showStatusMenu) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setShowStatusMenu(null); };
    const onClick = () => setShowStatusMenu(null);
    const menu = menuRef.current;
    if (!menu) return undefined;
    if (menu.showPopover && !menu.matches(':popover-open')) menu.showPopover();
    function placeMenu() {
      const anchor = showStatusMenu.anchor.getBoundingClientRect();
      const top = Math.max(8, Math.min(window.innerHeight - 8, anchor.top));
      const bottom = Math.max(8, Math.min(window.innerHeight - 8, anchor.bottom));
      const below = window.innerHeight - bottom;
      const above = top;
      const opensAbove = above > below && below < menu.scrollHeight + 12;
      menu.style.setProperty('--lead-left', Math.max(8, Math.min(anchor.left, window.innerWidth - 200)) + 'px');
      menu.style.setProperty('--lead-top', opensAbove ? 'auto' : bottom + 4 + 'px');
      menu.style.setProperty('--lead-bottom', opensAbove ? window.innerHeight - top + 4 + 'px' : 'auto');
      menu.style.setProperty('--lead-height', Math.max(48, (opensAbove ? above : below) - 12) + 'px');
    }
    placeMenu();
    const onScroll = (event) => {
      if (!menu.contains(event.target)) placeMenu();
    };
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', placeMenu);
    window.addEventListener('keydown', onKey);
    window.addEventListener('click', onClick);
    return () => {
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', placeMenu);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('click', onClick);
    };
  }, [showStatusMenu]);

  useEffect(() => {
    setNotesDraft(selectedLead?.notes || '');
  }, [selectedLead]);

  const fetchLeads = useCallback(async ({ signal } = {}) => {
    const version = ++readVersion.current;
    setStats(null);
    setPartial(false);
    setLoading(true);
    setError('');
    try {
      const data = await commanderFetchJSON(
        `/api/commander/admin/leads?status=${encodeURIComponent(statusFilter)}`,
        signal ? { signal } : {}
      );
      if (signal?.aborted || version !== readVersion.current) return;
      const d = apiData(data);
      if (data?.success && Array.isArray(d.leads)) {
        setLeads(d.leads);
        setPartial(Boolean(d.partial));
        setStats(isPlainObject(d.stats) ? d.stats : null);
      } else {
        const msg = typeof data?.error === 'string'
          ? data.error
          : (data?.error?.message || 'Failed To Load Leads');
        setError(msg);
      }
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted || version !== readVersion.current) return;
      setError(err?.message || 'Failed To Load Leads');
    } finally {
      if (!signal?.aborted && version === readVersion.current) setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    const controller = new AbortController();
    fetchLeads({ signal: controller.signal });
    return () => controller.abort();
  }, [fetchLeads]);

  useCommanderSync(venueId, () => fetchLeads(), { entities: ['leads'] });

  async function updateLeadStatus(leadId, newStatus) {
    const targetLead = (leads || []).find((l) => l.id === leadId) || (selectedLead?.id === leadId ? selectedLead : null);
    if (!targetLead) return false;
    const prevStatus = targetLead.status || 'new';
    if (prevStatus === newStatus) {
      setShowStatusMenu(null);
      return true;
    }

    setUpdatingStatus(true);
    setError('');
    try {
      const res = await commanderFetch('/api/commander/admin/leads', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: leadId, status: newStatus, source: targetLead.source }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        const msg = typeof data?.error === 'string'
          ? data.error
          : (data?.error?.message || 'Failed To Update Lead Status');
        setError(msg);
        return false;
      }

      setLeads((prev) =>
        prev.map((lead) => (lead.id === leadId ? { ...lead, status: newStatus } : lead))
      );
      setStats((prev) => prev === null ? null : ({
        ...prev,
        [prevStatus]: Math.max(0, (prev[prevStatus] || 0) - 1),
        [newStatus]: (prev[newStatus] || 0) + 1,
      }));
      setSelectedLead((prev) => (prev && prev.id === leadId ? { ...prev, status: newStatus } : prev));
      setShowStatusMenu(null);
      broadcastChange('leads');
      setActionMessage(`Status Updated To ${STATUS_CONFIG[newStatus]?.label || newStatus}`);
      setTimeout(() => setActionMessage(''), 3000);
      return true;
    } catch {
      setError('Failed To Update Lead Status. Please Try Again.');
      return false;
    } finally {
      setUpdatingStatus(false);
    }
  }

  async function handleSaveNotes() {
    if (!selectedLead) return;
    setSavingNotes(true);
    setError('');
    try {
      const res = await commanderFetch('/api/commander/admin/leads', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: selectedLead.id,
          notes: notesDraft,
          source: selectedLead.source,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        setError(typeof data?.error === 'string' ? data.error : 'Failed To Save Notes');
        return;
      }
      setLeads((prev) =>
        prev.map((l) => (l.id === selectedLead.id ? { ...l, notes: notesDraft } : l))
      );
      setSelectedLead((prev) => (prev ? { ...prev, notes: notesDraft } : null));
      broadcastChange('leads');
      setActionMessage('Lead Notes Saved');
      setTimeout(() => setActionMessage(''), 3000);
    } catch {
      setError('Failed To Save Notes');
    } finally {
      setSavingNotes(false);
    }
  }

  function handleExportCsv() {
    const headers = ['Venue', 'Contact', 'Email', 'Phone', 'City', 'State', 'Tables', 'Status', 'Source', 'Created', 'Notes'];
    const lines = [headers.join(',')];
    for (const lead of filteredLeads) {
      lines.push([
        csvCell(lead.venue_name || 'Landing Page Lead'),
        csvCell(lead.contact_name || ''),
        csvCell(lead.email || ''),
        csvCell(lead.phone || ''),
        csvCell(lead.city || ''),
        csvCell(lead.state || ''),
        csvCell(lead.table_count || ''),
        csvCell(lead.status || 'new'),
        csvCell(lead.source || 'onboarding'),
        csvCell(lead.created_at || ''),
        csvCell(lead.notes || ''),
      ].join(','));
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `commander-leads-${statusFilter}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  async function handleLockAdmin() {
    try {
      await fetch('/api/commander/admin/pin-logout', { method: 'POST', credentials: 'include' });
    } catch { /* ignore */ }
    router.replace('/commander/dashboard');
  }

  const safeLeads = Array.isArray(leads) ? leads : [];
  const filteredLeads = debouncedSearchTerm
    ? safeLeads.filter((lead) => {
        const q = debouncedSearchTerm.toLowerCase();
        return (
          (lead.venue_name || '').toLowerCase().includes(q) ||
          (lead.contact_name || '').toLowerCase().includes(q) ||
          (lead.email || '').toLowerCase().includes(q) ||
          (lead.city || '').toLowerCase().includes(q)
        );
      })
    : safeLeads;

  const totalLeads = Object.values(stats || {}).reduce((a, b) => a + (Number(b) || 0), 0);
  const conversionRate =
    totalLeads > 0
      ? (((stats.signed || 0) + (stats.setup || 0) + (stats.live || 0)) / totalLeads) * 100
      : 0;

  const unknownMetric = loading ? 'Loading…' : 'Unavailable';
  const leadMetrics = [
    ['Total Leads', totalLeads, '#F2F7FF'],
    ['New', stats?.new || 0, '#2D53D3'],
    ['Demos Scheduled', stats?.demo_scheduled || 0, '#2D53D3'],
    ['Signed', stats?.signed || 0, '#2D53D3'],
    ['Live', stats?.live || 0, '#2D53D3'],
    ['Conversion', `${conversionRate.toFixed(1)}%`, '#2D53D3'],
  ];

  return (
    <CommanderLayout title="Lead Management" backHref="/commander/admin">
      <SEOHead
        title="Commander - Leads"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />

      <div className="cmd-page min-h-screen font-sans">
        <h1 className="sr-only">Lead Management</h1>

        {/* Controls Bar */}
        <div className="max-w-7xl mx-auto px-4 pt-5 pb-2 flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#BDD0E2]" />
            <input
              type="text"
              placeholder="Search Leads..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="cmd-input w-full pl-10 h-10 text-sm"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 max-w-full">
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={loading || partial || Boolean(error) || filteredLeads.length === 0}
              className="px-3 py-2 rounded-lg bg-[#132A42] hover:bg-[#1B3753] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5 disabled:opacity-40"
            >
              <Download className="w-4 h-4" />
              Export CSV
            </button>
            <button
              type="button"
              onClick={handleLockAdmin}
              className="px-3 py-2 rounded-lg bg-[#EF4444]/15 hover:bg-[#EF4444]/25 border border-[#EF4444]/40 text-xs font-semibold text-[#FCA5A5] flex items-center gap-1.5"
            >
              <Lock className="w-3.5 h-3.5" />
              Lock Admin
            </button>
            <PageHelp
              title="Lead Management"
              summary="Sales Leads From Demo Requests. The Totals Show Leads By Stage, From New Through Demos Scheduled To Signed. Search By Name, Club Or Email, And Tap A Lead To Update Its Status And Notes."
            />
          </div>
        </div>

        <div className="max-w-7xl mx-auto px-4 py-4">
          {actionMessage && (
            <div className="mb-4 p-3 rounded-lg bg-[#2D53D3]/15 border border-[#2D53D3]/30 text-[#F2F7FF] text-sm font-medium">
              {actionMessage}
            </div>
          )}

          {/* Global Unfiltered Stats Overview */}
          <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-4 mb-6">
            {leadMetrics.map(([label, value, color]) => (
              <CommanderMetricCard key={label} label={label} value={stats ? value : unknownMetric}
                color={legibleText(color)} className="p-4 text-2xl" />
            ))}
          </div>

          {partial && (
            <p role="status" className="mb-4 text-[#BDD0E2]">
              Only Some Lead Sources Loaded. Global Totals Are Unavailable.{' '}
              <button type="button" className="underline" onClick={() => fetchLeads()}>Retry</button>
            </p>
          )}

          {/* Filter Tabs (WCAG contrast fixed: text-white on active cobalt pill) */}
          <div className="flex gap-2 overflow-x-auto pb-4 mb-4">
            <button
              type="button"
              onClick={() => setStatusFilter('all')}
              className={`px-4 py-2 rounded-lg whitespace-nowrap text-sm font-medium transition-colors ${
                statusFilter === 'all'
                  ? 'bg-[#0C55C0] text-white'
                  : 'bg-[#132A42] text-[#BDD0E2] hover:text-white'
              }`}
            >
              All{stats && ` (${totalLeads})`}
            </button>
            {Object.entries(STATUS_CONFIG).map(([key, config]) => (
              <button
                type="button"
                key={key}
                onClick={() => setStatusFilter(key)}
                className={`px-4 py-2 rounded-lg whitespace-nowrap text-sm font-medium transition-colors flex items-center gap-2 ${
                  statusFilter === key
                    ? 'bg-[#0C55C0] text-white'
                    : 'bg-[#132A42] text-[#BDD0E2] hover:text-white'
                }`}
              >
                <span className={`w-2 h-2 rounded-full ${config.dot}`} />
                {config.label}{stats && ` (${stats[key] || 0})`}
              </button>
            ))}
          </div>

          {/* Leads Table */}
          <div className="cmd-panel overflow-visible">
            {loading ? (
              <div className="p-8 text-center text-[#BDD0E2]">Loading Leads...</div>
            ) : error ? (
              <div className="p-4">
                <LoadError message={error} onRetry={() => fetchLeads()} />
              </div>
            ) : filteredLeads.length === 0 ? (
              <div className="p-8 text-center text-[#BDD0E2]">
                {searchTerm ? `No Leads Matching "${searchTerm}"` : partial ? 'No Leads In The Available Sources' : 'No Leads Found'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead className="bg-[#132A42] border-b border-[#445E77]">
                    <tr>
                      <th className="text-left px-4 py-3 text-sm font-medium text-[#BDD0E2]">Venue</th>
                      <th className="text-left px-4 py-3 text-sm font-medium text-[#BDD0E2]">Contact</th>
                      <th className="text-left px-4 py-3 text-sm font-medium text-[#BDD0E2]">Location</th>
                      <th className="text-left px-4 py-3 text-sm font-medium text-[#BDD0E2]">Tables</th>
                      <th className="text-left px-4 py-3 text-sm font-medium text-[#BDD0E2]">Status</th>
                      <th className="text-left px-4 py-3 text-sm font-medium text-[#BDD0E2]">Created</th>
                      <th className="text-right px-4 py-3 text-sm font-medium text-[#BDD0E2]">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#445E77]">
                    {filteredLeads.map((lead) => {
                      const statusConfig = STATUS_CONFIG[lead.status] || STATUS_CONFIG.new;
                      const displayTitle = lead.venue_name || lead.email || 'Landing Page Lead';
                      const menuOpen = Boolean(showStatusMenu && showStatusMenu.id === lead.id && showStatusMenu.source === lead.source);
                      const locationStr = [lead.city, lead.state].filter(Boolean).join(', ');
                      const sourceBadge = lead.source === 'landing' ? 'Landing Page' : 'Onboarding';

                      return (
                        <tr
                          key={`${lead.source || 'onboarding'}-${lead.id}`}
                          className="hover:bg-[#132A42]/50 transition-colors cursor-pointer"
                          onClick={() => setSelectedLead(lead)}
                        >
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-3">
                              <div className="w-10 h-10 bg-[#132A42] border border-[#445E77] rounded-lg flex items-center justify-center shrink-0">
                                <Building2 className="w-5 h-5 text-[#F2F7FF]" />
                              </div>
                              <div>
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-medium text-white">{displayTitle}</span>
                                  <span className="px-2 py-0.5 rounded text-xs bg-[#0C55C0]/20 text-[#F2F7FF]">
                                    {sourceBadge}
                                  </span>
                                </div>
                                <div className="text-xs text-[#9FB3C8]">
                                  {lead.current_system || 'No Current System Listed'}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <div className="text-white text-sm">{lead.contact_name || '-'}</div>
                            <div className="text-xs text-[#BDD0E2]">{lead.email || '-'}</div>
                          </td>
                          <td className="px-4 py-3">
                            {locationStr ? (
                              <div className="flex items-center gap-1 text-sm text-[#A9BDD1]">
                                <MapPin className="w-4 h-4 shrink-0" />
                                {locationStr}
                              </div>
                            ) : (
                              <span className="text-xs text-[#9FB3C8]">-</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-sm text-[#A9BDD1]">{lead.table_count || '-'}</td>
                          <td className="px-4 py-3">
                            <div className="relative" onClick={(e) => e.stopPropagation()}>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (menuOpen) { setShowStatusMenu(null); return; }
                                  setShowStatusMenu({ id: lead.id, source: lead.source, anchor: e.currentTarget });
                                }}
                                aria-expanded={menuOpen}
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-xs font-medium ${statusConfig.badge}`}
                              >
                                <span className={`w-2 h-2 rounded-full ${statusConfig.dot}`} />
                                {statusConfig.label}
                                <ChevronDown className="w-3 h-3" />
                              </button>
                              {menuOpen && (
                                <div
                                  popover="manual" ref={menuRef}
                                  role="group" aria-label="Lead Status Choices"
                                  className="cmd-panel cmd-lead-status-choices text-white"
                                >
                                  {Object.entries(STATUS_CONFIG).map(([key, config]) => (
                                    <button
                                      type="button"
                                      key={key}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        updateLeadStatus(lead.id, key);
                                      }}
                                      className={`w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-[#132A42] ${
                                        lead.status === key ? 'bg-[#132A42]' : ''
                                      }`}
                                    >
                                      <span className={`w-2 h-2 rounded-full ${config.dot}`} />
                                      <span className={config.textColor}>{config.label}</span>
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-[#BDD0E2] text-sm">{safeDate(lead.created_at)}</td>
                          <td className="px-4 py-3 text-right">
                            <button
                              type="button"
                              aria-label="Open Lead Details"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedLead(lead);
                              }}
                              className="text-[#BDD0E2] hover:text-white p-1"
                            >
                              <MoreVertical className="w-5 h-5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Lead Detail Modal */}
        {selectedLead && (
          <div
            className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4"
            onClick={() => setSelectedLead(null)}
          >
            <div
              className="cmd-panel w-full max-w-lg max-h-[90vh] overflow-y-auto"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="p-6">
                <div className="flex items-start justify-between mb-6">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-xl font-bold text-white">
                        {selectedLead.venue_name || selectedLead.email || 'Landing Page Lead'}
                      </h2>
                      <span className="px-2 py-0.5 rounded text-xs bg-[#0C55C0]/20 text-[#F2F7FF]">
                        {selectedLead.source === 'landing' ? 'Landing Page' : 'Onboarding'}
                      </span>
                    </div>
                    {(selectedLead.city || selectedLead.state) && (
                      <p className="text-[#BDD0E2] text-sm mt-1">
                        {[selectedLead.city, selectedLead.state].filter(Boolean).join(', ')}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    aria-label="Close Lead Details"
                    onClick={() => setSelectedLead(null)}
                    className="text-[#BDD0E2] hover:text-white"
                  >
                    <XCircle className="w-6 h-6" />
                  </button>
                </div>

                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <div className="text-xs text-[#BDD0E2] mb-1">Contact</div>
                      <div className="text-white text-sm">{selectedLead.contact_name || 'Not Provided'}</div>
                    </div>
                    <div>
                      <div className="text-xs text-[#BDD0E2] mb-1">Tables</div>
                      <div className="text-white text-sm">{selectedLead.table_count || 'Not Specified'}</div>
                    </div>
                  </div>

                  {selectedLead.email && (
                    <div>
                      <div className="text-xs text-[#BDD0E2] mb-1">Email</div>
                      <a
                        href={`mailto:${selectedLead.email}`}
                        className="text-[#F2F7FF] hover:underline flex items-center gap-2 text-sm"
                      >
                        <Mail className="w-4 h-4" />
                        {selectedLead.email}
                      </a>
                    </div>
                  )}

                  {selectedLead.phone && (
                    <div>
                      <div className="text-xs text-[#BDD0E2] mb-1">Phone</div>
                      <a
                        href={`tel:${selectedLead.phone}`}
                        className="text-[#F2F7FF] hover:underline flex items-center gap-2 text-sm"
                      >
                        <Phone className="w-4 h-4" />
                        {selectedLead.phone}
                      </a>
                    </div>
                  )}

                  {selectedLead.current_system && (
                    <div>
                      <div className="text-xs text-[#BDD0E2] mb-1">Current System</div>
                      <div className="text-white text-sm">{selectedLead.current_system}</div>
                    </div>
                  )}

                  <div>
                    <div className="text-xs text-[#BDD0E2] mb-1">Created</div>
                    <div className="text-white text-sm">{safeDate(selectedLead.created_at, true)}</div>
                  </div>

                  {/* Editable Notes (P0 #5) */}
                  <div className="border-t border-[#445E77] pt-4">
                    <label htmlFor="lead-notes-input" className="block text-xs text-[#BDD0E2] mb-1.5">
                      Lead Notes
                    </label>
                    <textarea
                      id="lead-notes-input"
                      rows={3}
                      value={notesDraft}
                      onChange={(e) => setNotesDraft(e.target.value)}
                      placeholder="Add Call Notes, Demo Follow-Up, Or Pricing Details..."
                      className="cmd-input w-full text-sm mb-2"
                    />
                    <button
                      type="button"
                      onClick={handleSaveNotes}
                      disabled={savingNotes}
                      className="px-4 py-2 rounded-lg bg-[#0C55C0] hover:bg-[#0A4AA8] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                    >
                      {savingNotes ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                      Save Notes
                    </button>
                  </div>

                  {/* All 10 Status Buttons */}
                  <div className="border-t border-[#445E77] pt-4">
                    <div className="text-xs text-[#BDD0E2] mb-2">Update Status (All 10 Stages)</div>
                    <div className="grid grid-cols-2 gap-2">
                      {Object.entries(STATUS_CONFIG).map(([key, config]) => (
                        <button
                          type="button"
                          key={key}
                          disabled={updatingStatus}
                          onClick={() => updateLeadStatus(selectedLead.id, key)}
                          className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-sm transition-colors disabled:opacity-50 ${
                            selectedLead.status === key
                              ? config.badge
                              : 'border-[#445E77] text-[#A9BDD1] hover:text-white hover:border-[#2D53D3]'
                          }`}
                        >
                          <span className={`w-2 h-2 rounded-full ${config.dot}`} />
                          <span>{config.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-3 mt-6 pt-4 border-t border-[#445E77]">
                  <button
                    type="button"
                    onClick={() => setSelectedLead(null)}
                    className="flex-1 cmd-btn"
                  >
                    Close
                  </button>
                  {['signed', 'setup'].includes(selectedLead.status) && (
                    <button
                      type="button"
                      onClick={() => router.push('/commander/admin/pilots')}
                      className="flex-1 px-4 py-2 rounded-lg bg-[#0C55C0] hover:bg-[#0C55C0] text-white text-sm font-semibold flex items-center justify-center gap-1.5"
                    >
                      <Rocket className="w-4 h-4" />
                      Convert To Pilot
                    </button>
                  )}
                  {selectedLead.email && (
                    <a
                      href={`mailto:${selectedLead.email}?subject=${encodeURIComponent(
                        `Club Commander Demo - ${selectedLead.venue_name || 'Your Poker Room'}`
                      )}`}
                      className="flex-1 cmd-btn cmd-btn-primary flex items-center justify-center gap-2"
                    >
                      <Mail className="w-4 h-4" />
                      Send Email
                    </a>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </CommanderLayout>
  );
}
