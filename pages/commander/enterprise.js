/**
 * Multi-Club Enterprise HQ Roll-Up Console (Phase 2 — Item #1)
 * /commander/enterprise
 *
 * Chain-wide live KPIs, ledger invariant status, per-property cards with inline
 * operational drill-down, 1-tap active venue switch, and formula-safe CSV export.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/router';
import {
  Building2,
  Layers,
  Users,
  Clock,
  Trophy,
  DollarSign,
  ShieldCheck,
  AlertTriangle,
  RefreshCw,
  Download,
  ArrowRightLeft,
  ChevronDown,
  ChevronUp,
  Search,
  Loader2,
} from 'lucide-react';
import SEOHead from '../../src/components/seo/SEOHead';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace from '../../src/components/commander/shared/CobaltWorkspace';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinPanel, SatinButton, SatinChip } from '../../src/components/commander/shared/Satin';
import { busEmit } from '../../src/engine/EventBus';
import { getToken, getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { formatDateKey } from '../../src/lib/commander/businessDate';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../src/lib/commander/apiShape';
import { escapeCsvCell, downloadCsv } from '../../src/lib/commander/reportExport';
import { mintStaffSession, currentAccessToken } from '../../src/lib/commander/staffSession';

function fmtUsd(val) {
  const n = asNumber(val, 0);
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function EnterpriseHqPage() {
  useEffect(() => { busEmit.sessionStart('commander-enterprise-hq'); }, []);
  const router = useRouter();

  const [rollup, setRollup] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState('all'); // all | active | alerts
  const [expandedVenueId, setExpandedVenueId] = useState(null);
  const [switchingVenueId, setSwitchingVenueId] = useState(null);
  const [actionError, setActionError] = useState('');

  const fetchRollup = useCallback(async ({ signal, silent = false } = {}) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    setActionError('');
    try {
      if (!getToken() && !getStaffSession()) {
        router.replace('/commander/login');
        return;
      }
      const res = await commanderFetch('/api/commander/enterprise/rollup', signal ? { signal } : {});
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setRollup(null);
        setLoadError(apiError(res, json, 'Enterprise Chain Roll-Up'));
        return;
      }
      setRollup(asObject(apiData(json)));
      setLoadError('');
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) return;
      setRollup(null);
      setLoadError('Could Not Load Enterprise HQ Roll-Up');
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [router]);

  useEffect(() => {
    const ctrl = new AbortController();
    fetchRollup({ signal: ctrl.signal });
    return () => ctrl.abort();
  }, [fetchRollup]);

  const totals = useMemo(() => asObject(rollup?.totals), [rollup]);
  const properties = useMemo(() => asArray(rollup?.properties), [rollup]);

  const netCageCashFlow = useMemo(() => {
    const buyIns = asNumber(totals.buy_ins_today_usd, 0);
    const fees = asNumber(totals.fee_revenue_today_usd, 0);
    const cashOuts = asNumber(totals.cash_outs_today_usd, 0);
    return Math.round(((buyIns + fees - cashOuts) + Number.EPSILON) * 100) / 100;
  }, [totals]);

  const unhealthyLedgers = asNumber(totals.unhealthy_ledgers, 0);

  const filteredProperties = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return properties.filter((p) => {
      if (filterMode === 'active' && asNumber(p.running_tables, 0) === 0 && asNumber(p.active_tournaments, 0) === 0) {
        return false;
      }
      if (filterMode === 'alerts' && p.ledger_healthy !== false) {
        return false;
      }
      if (!q) return true;
      const hay = `${p.venue_name || ''} ${p.city || ''} ${p.state || ''} ${p.venue_id || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [properties, searchQuery, filterMode]);

  const handleExportCsv = () => {
    if (filteredProperties.length === 0) return;
    const headers = [
      'Venue ID',
      'Venue Name',
      'City',
      'State',
      'Business Date',
      'Open Cash Tables',
      'Active Seated Players',
      'Waitlist Queue',
      'Running Tournaments',
      'Active Members',
      'Buy-Ins Today ($)',
      'Cash-Outs Today ($)',
      'Fee Revenue Today ($)',
      'Net Cage Cash Flow ($)',
      'Ledger Invariant Status',
    ];
    const rows = filteredProperties.map((p) => {
      const propNet = asNumber(p.buy_ins_today_usd, 0) + asNumber(p.fee_revenue_today_usd, 0) - asNumber(p.cash_outs_today_usd, 0);
      return [
        escapeCsvCell(p.venue_id),
        escapeCsvCell(p.venue_name),
        escapeCsvCell(p.city || ''),
        escapeCsvCell(p.state || ''),
        escapeCsvCell(p.business_date || ''),
        escapeCsvCell(asNumber(p.running_tables, 0)),
        escapeCsvCell(asNumber(p.seated_players, 0)),
        escapeCsvCell(asNumber(p.waitlist_waiting, 0)),
        escapeCsvCell(asNumber(p.active_tournaments, 0)),
        escapeCsvCell(asNumber(p.active_members, 0)),
        escapeCsvCell(asNumber(p.buy_ins_today_usd, 0).toFixed(2)),
        escapeCsvCell(asNumber(p.cash_outs_today_usd, 0).toFixed(2)),
        escapeCsvCell(asNumber(p.fee_revenue_today_usd, 0).toFixed(2)),
        escapeCsvCell(propNet.toFixed(2)),
        escapeCsvCell(p.ledger_healthy === false ? 'Alert' : 'Healthy'),
      ];
    });
    const csvBody = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    downloadCsv({
      filename: `commander-enterprise-rollup-${formatDateKey(new Date())}.csv`,
      csv: csvBody,
    });
  };

  const handleSwitchProperty = async (prop) => {
    if (!prop?.venue_id || switchingVenueId) return;
    setSwitchingVenueId(prop.venue_id);
    setActionError('');
    try {
      const token = await currentAccessToken();
      const result = await mintStaffSession(token, { preferredVenueId: prop.venue_id });
      if (result?.ok) {
        router.push('/commander/dashboard');
      } else {
        setActionError(result?.error || 'Could Not Switch Active Venue');
      }
    } catch {
      setActionError('Could Not Switch Active Venue');
    } finally {
      setSwitchingVenueId(null);
    }
  };

  return (
    <CommanderLayout title="Enterprise HQ | Commander" backHref="/commander/reports">
      <CobaltWorkspace section="reports">
        <SEOHead
          title="Commander - Enterprise HQ"
          description="Multi-Club Chain And Enterprise HQ Roll-Up Console."
          noindex={true}
        />
        <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
          <PageBar
            title="Multi-Club Enterprise HQ"
            summary="Chain-Wide Live Floor Occupancy, Waitlist Demand, Tournament Traffic, Net Cage Cash Flow, And Penny-Exact Ledger Invariant Verification."
            status={`${asNumber(totals.property_count, properties.length)} Venues`}
            className="bg-[#0D192E] border-b border-[#1E3A5F] px-4 py-2"
          >
            <div className="flex flex-wrap items-center gap-2 ml-auto">
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => router.push('/commander/reports/loss-prevention')}
                className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
              >
                <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" />
                Loss Prevention Radar
              </SatinButton>
              <SatinButton
                variant="primary"
                size="sm"
                onClick={handleExportCsv}
                disabled={filteredProperties.length === 0 || loading}
                className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
              >
                <Download className="w-4 h-4" />
                Export Chain CSV
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => fetchRollup({ silent: true })}
                disabled={loading || refreshing}
                aria-label="Refresh Enterprise Roll-Up"
                className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
              >
                <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${(loading || refreshing) ? 'animate-spin' : ''}`} />
              </SatinButton>
            </div>
          </PageBar>

          <div className="max-w-7xl mx-auto px-4 py-5 space-y-5">
            {actionError && (
              <SatinPanel depth="inset" className="p-3.5 border border-[#EF4444] flex items-center justify-between gap-3">
                <span className="text-sm text-[#F2F7FF] flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-[#EF4444]" />
                  {actionError}
                </span>
                <SatinButton variant="ghost" size="sm" onClick={() => setActionError('')} className="px-2.5 py-1 text-xs">
                  Dismiss
                </SatinButton>
              </SatinPanel>
            )}

            {loading ? (
              <SatinPanel depth="raised" className="py-16 flex items-center justify-center gap-2">
                <Loader2 className="w-6 h-6 animate-spin text-[#F2F7FF]" />
                <span className="text-sm text-[#BDD0E2]">Loading Chain-Wide Operational Roll-Up...</span>
              </SatinPanel>
            ) : loadError ? (
              <LoadError message={loadError} onRetry={() => fetchRollup()} />
            ) : (
              <>
                {/* 7 Chain-Wide KPI Cards */}
                <section aria-label="Chain-Wide KPIs" className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-3">
                  <EnterpriseKpiCard
                    label="Total Venues"
                    value={asNumber(totals.property_count, properties.length).toLocaleString('en-US')}
                    sub={`${asNumber(totals.active_members, 0).toLocaleString('en-US')} Active Members`}
                    icon={Building2}
                  />
                  <EnterpriseKpiCard
                    label="Open Cash Tables"
                    value={asNumber(totals.running_tables, 0).toLocaleString('en-US')}
                    sub="Live Cash Games"
                    icon={Layers}
                  />
                  <EnterpriseKpiCard
                    label="Active Seated Players"
                    value={asNumber(totals.seated_players, 0).toLocaleString('en-US')}
                    sub="Across All Floors"
                    icon={Users}
                  />
                  <EnterpriseKpiCard
                    label="Waitlist Queue"
                    value={asNumber(totals.waitlist_waiting, 0).toLocaleString('en-US')}
                    sub="Waiting Or Called"
                    icon={Clock}
                  />
                  <EnterpriseKpiCard
                    label="Running Tournaments"
                    value={asNumber(totals.active_tournaments, 0).toLocaleString('en-US')}
                    sub="Live & Registration"
                    icon={Trophy}
                  />
                  <EnterpriseKpiCard
                    label="Net Cage Cash Flow"
                    value={fmtUsd(netCageCashFlow)}
                    sub={`In ${fmtUsd(totals.buy_ins_today_usd)} · Fees ${fmtUsd(totals.fee_revenue_today_usd)}`}
                    icon={DollarSign}
                  />
                  <EnterpriseKpiCard
                    label="Ledger Invariant Status"
                    value={unhealthyLedgers === 0 ? 'Healthy' : `${unhealthyLedgers} Alert${unhealthyLedgers === 1 ? '' : 's'}`}
                    sub={unhealthyLedgers === 0 ? 'All Venues Balanced' : 'Inspect Flagged Venue'}
                    icon={unhealthyLedgers === 0 ? ShieldCheck : AlertTriangle}
                    alert={unhealthyLedgers > 0}
                  />
                </section>

                {/* Filter & Search Controls */}
                <SatinPanel depth="raised" className="p-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="relative flex-1 min-w-[220px]">
                    <Search className="w-4 h-4 text-[#BDD0E2] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search Venue Name, City, State, Or ID..."
                      aria-label="Search Properties"
                      className="w-full pl-9 pr-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-sm text-[#F2F7FF] placeholder-[#BDD0E2]/60 focus:outline-none focus:border-[#0C55C0]"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <SatinChip
                      selected={filterMode === 'all'}
                      onClick={() => setFilterMode('all')}
                      className="min-h-[44px] px-3.5 text-xs font-semibold"
                    >
                      All Venues ({properties.length})
                    </SatinChip>
                    <SatinChip
                      selected={filterMode === 'active'}
                      onClick={() => setFilterMode('active')}
                      className="min-h-[44px] px-3.5 text-xs font-semibold"
                    >
                      Live Action Only
                    </SatinChip>
                    <SatinChip
                      selected={filterMode === 'alerts'}
                      tone={unhealthyLedgers > 0 ? 'danger' : 'default'}
                      onClick={() => setFilterMode('alerts')}
                      className="min-h-[44px] px-3.5 text-xs font-semibold"
                    >
                      Ledger Alerts ({unhealthyLedgers})
                    </SatinChip>
                  </div>
                </SatinPanel>

                {/* Per-Property Cards With Drill-Down */}
                {filteredProperties.length === 0 ? (
                  <SatinPanel depth="inset" className="p-10 text-center space-y-2">
                    <Building2 className="w-10 h-10 text-[#BDD0E2] mx-auto" />
                    <p className="text-sm font-semibold text-[#F2F7FF]">No Matching Venues Found</p>
                    <p className="text-xs text-[#BDD0E2]">Adjust Your Search Or Filter Selection Above.</p>
                  </SatinPanel>
                ) : (
                  <section aria-label="Property Breakdown" className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {filteredProperties.map((prop) => {
                      const isExpanded = String(expandedVenueId) === String(prop.venue_id);
                      const propNet =
                        asNumber(prop.buy_ins_today_usd, 0)
                        + asNumber(prop.fee_revenue_today_usd, 0)
                        - asNumber(prop.cash_outs_today_usd, 0);
                      const ledgerOk = prop.ledger_healthy !== false;

                      return (
                        <SatinPanel
                          key={prop.venue_id}
                          depth="raised"
                          data-testid={`enterprise-property-card-${prop.venue_id}`}
                          className="p-4 space-y-3"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <h2 className="text-base font-bold text-[#F2F7FF]">{prop.venue_name}</h2>
                              <p className="text-xs text-[#BDD0E2]">
                                {[prop.city, prop.state].filter(Boolean).join(', ') || `Venue #${prop.venue_id}`}
                                {prop.business_date ? ` · Business Day ${prop.business_date}` : ''}
                              </p>
                            </div>
                            <span
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold border ${
                                ledgerOk
                                  ? 'bg-[#102238] border-[#0C55C0] text-[#F2F7FF]'
                                  : 'bg-[#0D192E] border-[#EF4444] text-[#EF4444]'
                              }`}
                            >
                              {ledgerOk ? <ShieldCheck className="w-3.5 h-3.5" /> : <AlertTriangle className="w-3.5 h-3.5" />}
                              {ledgerOk ? 'Ledger Healthy' : 'Ledger Alert'}
                            </span>
                          </div>

                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                            <div className="p-2.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F]">
                              <div className="text-lg font-bold text-[#F2F7FF]">{asNumber(prop.running_tables, 0)}</div>
                              <div className="text-[11px] text-[#BDD0E2]">Open Tables</div>
                            </div>
                            <div className="p-2.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F]">
                              <div className="text-lg font-bold text-[#F2F7FF]">{asNumber(prop.seated_players, 0)}</div>
                              <div className="text-[11px] text-[#BDD0E2]">Seated Players</div>
                            </div>
                            <div className="p-2.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F]">
                              <div className="text-lg font-bold text-[#F2F7FF]">{asNumber(prop.waitlist_waiting, 0)}</div>
                              <div className="text-[11px] text-[#BDD0E2]">Waitlist</div>
                            </div>
                            <div className="p-2.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F]">
                              <div className="text-lg font-bold text-[#F2F7FF]">{fmtUsd(propNet)}</div>
                              <div className="text-[11px] text-[#BDD0E2]">Net Cage Flow</div>
                            </div>
                          </div>

                          {isExpanded && (
                            <SatinPanel depth="inset" className="p-3.5 space-y-2 text-xs">
                              <div className="flex justify-between py-1 border-b border-[#1E3A5F]">
                                <span className="text-[#BDD0E2]">Running Tournaments</span>
                                <strong className="text-[#F2F7FF]">{asNumber(prop.active_tournaments, 0)}</strong>
                              </div>
                              <div className="flex justify-between py-1 border-b border-[#1E3A5F]">
                                <span className="text-[#BDD0E2]">Active Club Members</span>
                                <strong className="text-[#F2F7FF]">{asNumber(prop.active_members, 0).toLocaleString('en-US')}</strong>
                              </div>
                              <div className="flex justify-between py-1 border-b border-[#1E3A5F]">
                                <span className="text-[#BDD0E2]">Cage Buy-Ins Today</span>
                                <strong className="text-[#F2F7FF]">{fmtUsd(prop.buy_ins_today_usd)}</strong>
                              </div>
                              <div className="flex justify-between py-1 border-b border-[#1E3A5F]">
                                <span className="text-[#BDD0E2]">Cage Cash-Outs &amp; Payouts Today</span>
                                <strong className="text-[#F2F7FF]">{fmtUsd(prop.cash_outs_today_usd)}</strong>
                              </div>
                              <div className="flex justify-between py-1 border-b border-[#1E3A5F]">
                                <span className="text-[#BDD0E2]">Time &amp; Membership Fee Revenue</span>
                                <strong className="text-[#F2F7FF]">{fmtUsd(prop.fee_revenue_today_usd)}</strong>
                              </div>
                              <div className="flex justify-between py-1">
                                <span className="text-[#BDD0E2]">Venue Timezone</span>
                                <strong className="text-[#F2F7FF] font-mono">{prop.timezone || 'America/Chicago'}</strong>
                              </div>
                            </SatinPanel>
                          )}

                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            <SatinButton
                              variant="secondary"
                              size="sm"
                              onClick={() => setExpandedVenueId(isExpanded ? null : prop.venue_id)}
                              className="flex-1 min-h-[44px] px-3 text-xs font-semibold flex items-center justify-center gap-1.5"
                            >
                              {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                              {isExpanded ? 'Hide Property Drill-Down' : 'Inspect Property Drill-Down'}
                            </SatinButton>
                            <SatinButton
                              variant="primary"
                              size="sm"
                              disabled={Boolean(switchingVenueId)}
                              onClick={() => handleSwitchProperty(prop)}
                              className="flex-1 min-h-[44px] px-3 text-xs font-semibold flex items-center justify-center gap-1.5"
                            >
                              <ArrowRightLeft className="w-4 h-4" />
                              {switchingVenueId === prop.venue_id ? 'Switching...' : 'Open Property Console'}
                            </SatinButton>
                          </div>
                        </SatinPanel>
                      );
                    })}
                  </section>
                )}
              </>
            )}
          </div>
        </main>
      </CobaltWorkspace>
    </CommanderLayout>
  );
}

function EnterpriseKpiCard({ label, value, sub, icon: Icon, alert = false }) {
  return (
    <SatinPanel depth="raised" className="p-3.5 space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-[#BDD0E2]">{label}</span>
        <Icon className={`w-4 h-4 ${alert ? 'text-[#EF4444]' : 'text-[#0C55C0]'}`} />
      </div>
      <div className={`text-xl font-extrabold ${alert ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>{value}</div>
      {sub && <p className="text-[11px] text-[#BDD0E2] truncate">{sub}</p>}
    </SatinPanel>
  );
}
