/**
 * Multi-Property Enterprise Group Command Center Panel
 * Lazy-loaded #SMARTERDESIGN executive panel for /commander/admin.
 *
 * Displays rolled-up multi-venue KPIs, busiest property spotlight,
 * per-property comparison table with live operational alert badges,
 * 1-click quick-switch property action, and CSV snapshot export.
 */
import CommanderMetricCard from '../shared/CommanderMetricCard';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Building2,
  Users,
  Clock,
  Trophy,
  DollarSign,
  RefreshCw,
  Download,
  ArrowRightLeft,
  AlertTriangle,
  CheckCircle2,
  Search,
  Layers,
  Loader2,
  Award,
  Monitor,
} from 'lucide-react';
import { commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, asObject } from '../../../lib/commander/apiShape';
import { escapeCsvCell } from '../../../lib/commander/reportExport';

function formatCurrency(value) {
  const num = Number(value || 0);
  if (!Number.isFinite(num)) return '$0';
  return `$${Math.round(num).toLocaleString('en-US')}`;
}

export default function EnterpriseGroupDashboardPanel({
  onSwitchVenue,
  onViewDetails,
  switchingVenue = false,
}) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [groupData, setGroupData] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [sortBy, setSortBy] = useState('seated_players');

  const loadGroupMetrics = useCallback(async (signal) => {
    setLoading(true);
    setError('');
    try {
      const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
      const json = await commanderFetchJSON('/api/commander/admin/group-dashboard', fetchOpts);
      if (!json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Failed To Load Enterprise Group Metrics');
        setError(msg);
        return;
      }
      setGroupData(asObject(apiData(json)));
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setError(err?.message || 'Failed To Load Enterprise Group Metrics');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadGroupMetrics(controller.signal);
    return () => controller.abort();
  }, [loadGroupMetrics]);

  const properties = useMemo(() => asArray(groupData?.properties), [groupData]);
  const totals = useMemo(() => asObject(groupData?.totals || groupData), [groupData]);
  const busiest = totals.busiest_property || null;

  const filteredProperties = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = properties.filter((prop) => {
      if (statusFilter !== 'all' && prop.status !== statusFilter) return false;
      if (!q) return true;
      const haystack = `${prop.venue_name || ''} ${prop.city || ''} ${prop.state || ''}`.toLowerCase();
      return haystack.includes(q);
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'venue_name') {
        return String(a.venue_name || '').localeCompare(String(b.venue_name || ''));
      }
      return (Number(b[sortBy]) || 0) - (Number(a[sortBy]) || 0);
    });
  }, [properties, searchQuery, statusFilter, sortBy]);

  const handleExportCsv = () => {
    const headers = [
      'Venue ID',
      'Property Name',
      'City',
      'State',
      'Status',
      'Active Tables',
      'Seated Players',
      'Waitlist Count',
      'Active Tournaments',
      'TVs Online',
      'Total TVs',
      'Daily Drop',
      'Live Alerts',
    ];
    const lines = [headers.join(',')];
    for (const prop of filteredProperties) {
      const alertsText = asArray(prop.alerts).map((a) => a.label).join('; ');
      lines.push([
        escapeCsvCell(prop.venue_id),
        escapeCsvCell(prop.venue_name),
        escapeCsvCell(prop.city),
        escapeCsvCell(prop.state),
        escapeCsvCell(prop.status === 'online' ? 'Online' : 'Quiet'),
        escapeCsvCell(prop.active_tables ?? 0),
        escapeCsvCell(prop.seated_players ?? 0),
        escapeCsvCell(prop.waitlist_count ?? 0),
        escapeCsvCell(prop.active_tournaments ?? 0),
        escapeCsvCell(prop.online_tvs ?? 0),
        escapeCsvCell(prop.total_tvs ?? 0),
        escapeCsvCell(prop.daily_drop ?? 0),
        escapeCsvCell(alertsText || 'None'),
      ].join(','));
    }

    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'enterprise-group-snapshot.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore cleanup failure
      }
    }, 1000);
  };

  return (
    <section
      aria-label="Enterprise Group Command Center"
      className="space-y-5"
    >
      {/* Header Bar */}
      <div className="rounded-xl bg-[#0A1829] border border-[#445E77] p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#132A42] border border-[#445E77] flex items-center justify-center">
            <Layers className="w-5 h-5 text-[#F2F7FF]" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-[#F2F7FF]">Enterprise Group Command Center</h2>
            <p className="text-xs text-[#BDD0E2]">
              Multi-Property Floor Roll-Up, Live Waitlist Pressure, And Daily Cage Drop
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => loadGroupMetrics()}
            disabled={loading}
            className="px-3.5 py-2 rounded-lg bg-[#132A42] hover:bg-[#0D192E] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Snapshot
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredProperties.length === 0}
            className="px-3.5 py-2 rounded-lg bg-[#0C55C0] hover:bg-[#1054AE] text-[#FFFFFF] text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            Export Group CSV
          </button>
        </div>
      </div>

      {/* Error Banner */}
      {error && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-[#2A0A0A] border border-[#DC2626]/50 text-[#FCA5A5] text-sm flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#FCA5A5] shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => loadGroupMetrics()}
            className="px-3 py-1 rounded-lg bg-[#132A42] text-xs font-semibold text-[#F2F7FF] hover:bg-[#0D192E]"
          >
            Retry
          </button>
        </div>
      )}

      {/* Rolled-Up KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-3">
        <KpiCard
          label="Total Properties"
          value={Number(totals.total_properties || 0).toLocaleString('en-US')}
          icon={Building2}
          accent="#1054AE"
        />
        <KpiCard
          label="Active Tables"
          value={Number(totals.total_active_tables || 0).toLocaleString('en-US')}
          icon={Layers}
          accent="#1054AE"
        />
        <KpiCard
          label="Seated Players"
          value={Number(totals.total_seated_players || 0).toLocaleString('en-US')}
          icon={Users}
          accent="#1054AE"
        />
        <KpiCard
          label="Live Waitlist"
          value={Number(totals.total_waitlist || 0).toLocaleString('en-US')}
          icon={Clock}
          accent="#1054AE"
        />
        <KpiCard
          label="Active Tournaments"
          value={Number(totals.total_active_tournaments || 0).toLocaleString('en-US')}
          icon={Trophy}
          accent="#1054AE"
        />
        <KpiCard
          label="TV Fleet Online"
          value={`${Number(totals.total_online_tvs || 0).toLocaleString('en-US')}/${Number(totals.total_tvs || 0).toLocaleString('en-US')}`}
          icon={Monitor}
          accent="#1054AE"
        />
        <KpiCard
          label="Daily Drop"
          value={formatCurrency(totals.total_daily_drop)}
          icon={DollarSign}
          accent="#1054AE"
        />
      </div>

      {/* Busiest Property Spotlight */}
      {busiest && (
        <div className="rounded-xl bg-[#0D192E] border border-[#1054AE]/50 p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-[#07377E] border border-[#1054AE]/40 flex items-center justify-center">
              <Award className="w-5 h-5 text-[#F2F7FF]" />
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-[#F2F7FF]">
                Busiest Property
              </p>
              <p className="text-base font-bold text-[#F2F7FF]">
                {busiest.venue_name}
                {busiest.city || busiest.state
                  ? ` (${[busiest.city, busiest.state].filter(Boolean).join(', ')})`
                  : ''}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs text-[#BDD0E2]">
            <span>
              <strong className="text-[#F2F7FF]">{busiest.active_tables}</strong> Tables
            </span>
            <span>
              <strong className="text-[#F2F7FF]">{busiest.seated_players}</strong> Seated
            </span>
            <span>
              <strong className="text-[#F2F7FF]">{busiest.waitlist_count}</strong> Waitlist
            </span>
            <span>
              <strong className="text-[#F2F7FF]">{formatCurrency(busiest.daily_drop)}</strong> Drop
            </span>
            {typeof onSwitchVenue === 'function' && (
              <button
                type="button"
                disabled={switchingVenue}
                onClick={() => onSwitchVenue({ id: busiest.venue_id, name: busiest.venue_name })}
                className="px-3 py-1.5 rounded-lg bg-[#0C55C0] hover:bg-[#1054AE] text-[#FFFFFF] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
              >
                <ArrowRightLeft className="w-3.5 h-3.5" />
                Switch To Property
              </button>
            )}
          </div>
        </div>
      )}

      {/* Filters & Controls */}
      <div className="rounded-xl bg-[#0A1829] border border-[#445E77] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-[#7F97B0] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Property Name, City, Or State"
              aria-label="Search Properties"
              className="w-full pl-9 pr-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#7F97B0] focus:outline-none focus:border-[#1054AE]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {[
              { id: 'all', label: 'All Properties' },
              { id: 'online', label: 'Online Only' },
              { id: 'quiet', label: 'Quiet Only' },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setStatusFilter(opt.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                  statusFilter === opt.id
                    ? 'bg-[#0C55C0] border-[#1054AE] text-[#FFFFFF]'
                    : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2] hover:text-[#F2F7FF]'
                }`}
              >
                {opt.label}
              </button>
            ))}

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              aria-label="Sort Properties By"
              className="px-3 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] focus:outline-none focus:border-[#1054AE]"
            >
              <option value="seated_players">Sort By Seated Players</option>
              <option value="daily_drop">Sort By Daily Drop</option>
              <option value="active_tables">Sort By Active Tables</option>
              <option value="waitlist_count">Sort By Waitlist</option>
              <option value="online_tvs">Sort By TVs Online</option>
              <option value="venue_name">Sort By Property Name</option>
            </select>
          </div>
        </div>

        {/* Property Comparison Table */}
        {loading && !groupData ? (
          <div className="py-12 flex items-center justify-center gap-2 text-sm text-[#BDD0E2]">
            <Loader2 className="w-5 h-5 text-[#F2F7FF] animate-spin" />
            <span>Loading Multi-Property Snapshot...</span>
          </div>
        ) : filteredProperties.length === 0 ? (
          <div className="py-10 text-center text-sm text-[#BDD0E2]">
            <Building2 className="w-10 h-10 mx-auto mb-2 text-[#7F97B0]" />
            <p>No Matching Authorized Properties Found</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#445E77] text-xs font-semibold uppercase tracking-wider text-[#BDD0E2]">
                  <th className="py-2.5 px-3">Property</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3 text-right">Tables</th>
                  <th className="py-2.5 px-3 text-right">Seated</th>
                  <th className="py-2.5 px-3 text-right">Waitlist</th>
                  <th className="py-2.5 px-3 text-right">Tournaments</th>
                  <th className="py-2.5 px-3 text-right">TV Fleet</th>
                  <th className="py-2.5 px-3 text-right">Daily Drop</th>
                  <th className="py-2.5 px-3">Live Alerts</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#132A42] text-sm">
                {filteredProperties.map((prop) => {
                  const isBusiest = busiest && String(busiest.venue_id) === String(prop.venue_id);
                  const alerts = asArray(prop.alerts);
                  return (
                    <tr
                      key={prop.venue_id}
                      className="hover:bg-[#0D192E] transition-colors"
                    >
                      <td className="py-3 px-3">
                        <div className="font-semibold text-[#F2F7FF] flex items-center gap-2">
                          <span>{prop.venue_name}</span>
                          {isBusiest && (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#07377E] border border-[#1054AE]/40 text-[#F2F7FF]">
                              Peak Traffic
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-[#7F97B0]">
                          {[prop.city, prop.state].filter(Boolean).join(', ') || `Venue #${prop.venue_id}`}
                        </p>
                      </td>
                      <td className="py-3 px-3">
                        {prop.status === 'online' ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-[#0C55C0]/15 border border-[#1054AE]/40 text-[#F2F7FF]">
                            <CheckCircle2 className="w-3 h-3" />
                            Online
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-[#132A42] border border-[#445E77] text-[#BDD0E2]">
                            Quiet
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right font-semibold text-[#F2F7FF]">
                        {prop.active_tables}
                      </td>
                      <td className="py-3 px-3 text-right font-semibold text-[#F2F7FF]">
                        {prop.seated_players}
                      </td>
                      <td className="py-3 px-3 text-right font-semibold text-[#F2F7FF]">
                        {prop.waitlist_count}
                      </td>
                      <td className="py-3 px-3 text-right font-semibold text-[#F2F7FF]">
                        {prop.active_tournaments}
                      </td>
                      <td className="py-3 px-3 text-right font-semibold text-[#F2F7FF]">
                        {Number(prop.total_tvs || 0) > 0 ? (
                          <span className={Number(prop.online_tvs || 0) < Number(prop.total_tvs || 0) ? 'text-[#FCA5A5]' : 'text-[#F2F7FF]'}>
                            {prop.online_tvs || 0}/{prop.total_tvs || 0}
                            {Number(prop.degraded_tvs || 0) > 0 ? ` (${prop.degraded_tvs} Deg)` : ''}
                          </span>
                        ) : (
                          <span className="text-[#7F97B0]">0</span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right font-bold text-[#F2F7FF]">
                        {formatCurrency(prop.daily_drop)}
                      </td>
                      <td className="py-3 px-3">
                        {alerts.length === 0 ? (
                          <span className="text-xs text-[#7F97B0]">Normal</span>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {alerts.map((al) => (
                              <span
                                key={al.code}
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                                  al.code === 'tv_offline'
                                    ? 'bg-[#2A0A0A] border-[#DC2626]/60 text-[#FCA5A5]'
                                    : (al.code === 'high_waitlist' || al.code === 'open_table_recommended' || al.code === 'tv_degraded')
                                      ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                                      : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'
                                }`}
                              >
                                <AlertTriangle className="w-3 h-3" />
                                {al.label}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {typeof onViewDetails === 'function' && (
                            <button
                              type="button"
                              onClick={() => onViewDetails(prop)}
                              className="px-2.5 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#0D192E] border border-[#445E77] text-xs font-semibold text-[#BDD0E2] hover:text-[#F2F7FF]"
                            >
                              Details
                            </button>
                          )}
                          {typeof onSwitchVenue === 'function' && (
                            <button
                              type="button"
                              disabled={switchingVenue}
                              onClick={() => onSwitchVenue({ id: prop.venue_id, name: prop.venue_name })}
                              className="px-2.5 py-1.5 rounded-lg bg-[#0C55C0] hover:bg-[#1054AE] text-xs font-semibold text-[#FFFFFF] flex items-center gap-1 disabled:opacity-50"
                            >
                              <ArrowRightLeft className="w-3 h-3" />
                              Switch
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

function KpiCard({ label, value, icon: Icon, accent }) {
  return (
    <CommanderMetricCard
      label={label} value={value} labelFirst
      className="p-3.5 text-xl"
      header={<Icon className="w-4 h-4 mx-auto mb-1" style={{ color: accent }} />}
    />
  );
}
