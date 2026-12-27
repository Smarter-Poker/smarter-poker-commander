/**
 * Multi-Property Corporate Command Wallboard (P3-25)
 * /commander/corporate-wallboard
 *
 * Strictly multi-tenant Regional Director / Multi-Property Owner Command Wallboard:
 *   - Displays only properties where the authenticated staff user holds active
 *     owner / manager / admin authority.
 *   - Aggregates active tables, seated players, waiting list demand, trailing 24-hour
 *     cash & time-drop velocity, cage variance alerts, active duress & structuring
 *     alerts, and cross-venue self-exclusion hits.
 *   - Subscribes to live realtime table/waitlist/cashier/duress changes via
 *     `useCommanderSync`.
 *
 * Rule 0: Zero em-dashes, zero en-dashes, zero emojis, zero yellow/baby-blue.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/router';
import {
  Building2,
  Layers,
  Users,
  Clock,
  DollarSign,
  AlertTriangle,
  ShieldAlert,
  ShieldCheck,
  RefreshCw,
  Loader2,
} from 'lucide-react';
import SEOHead from '../../src/components/seo/SEOHead';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace from '../../src/components/commander/shared/CobaltWorkspace';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinPanel, SatinButton, SatinChip } from '../../src/components/commander/shared/Satin';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffData, getStaffSession, getToken } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import {
  apiData,
  apiError,
  apiFailed,
  asArray,
  asNumber,
  asObject,
  readJson,
} from '../../src/lib/commander/apiShape';

function formatUsd(val) {
  const n = asNumber(val, 0);
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export default function CorporateCommandWallboardPage() {
  useEffect(() => {
    busEmit.sessionStart('commander-corporate-wallboard');
  }, []);

  const router = useRouter();
  const [primaryVenueId, setPrimaryVenueId] = useState('');
  const [payload, setPayload] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [viewFilter, setViewFilter] = useState('all');

  useEffect(() => {
    try {
      const s = getStaffData();
      if (s?.venue_id) {
        setPrimaryVenueId(String(s.venue_id));
      }
    } catch {
      // Handled by fetch auth check
    }
  }, []);

  const fetchWallboard = useCallback(
    async ({ signal, silent = false } = {}) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      try {
        if (!getToken() && !getStaffSession()) {
          router.replace('/commander/login');
          return;
        }
        const res = await commanderFetch(
          '/api/commander/reports/corporate-wallboard',
          signal ? { signal } : {},
        );
        const json = await readJson(res);
        if (signal?.aborted) return;
        if (apiFailed(res, json)) {
          setPayload(null);
          setLoadError(apiError(res, json, 'Corporate Command Wallboard'));
          return;
        }
        const data = asObject(apiData(json));
        setPayload(data);
        setLoadError('');
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) return;
        setPayload(null);
        setLoadError('Could Not Load Corporate Command Wallboard');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [router],
  );

  useEffect(() => {
    const ctrl = new AbortController();
    fetchWallboard({ signal: ctrl.signal });
    return () => ctrl.abort();
  }, [fetchWallboard]);

  useCommanderSync(
    primaryVenueId,
    () => {
      fetchWallboard({ silent: true });
    },
    {
      tables: [
        'commander_tables',
        'commander_waitlist',
        'commander_cash_transactions',
        'commander_duress_alerts',
      ],
    },
  );

  const totals = useMemo(() => asObject(payload?.group_totals), [payload]);
  const properties = useMemo(() => asArray(payload?.properties), [payload]);

  const filteredProperties = useMemo(() => {
    if (viewFilter === 'live') {
      return properties.filter((p) => asNumber(p.active_tables, 0) > 0 || asNumber(p.waiting_list_count, 0) > 0);
    }
    if (viewFilter === 'alerts') {
      return properties.filter(
        (p) =>
          asNumber(p.cage_variance_alerts, 0) > 0
          || asNumber(p.duress_and_structuring_alerts, 0) > 0
          || asNumber(p.cross_venue_self_exclusion_hits, 0) > 0,
      );
    }
    return properties;
  }, [properties, viewFilter]);

  const totalSecurityAndVarianceAlerts =
    asNumber(totals.cage_variance_alerts, 0)
    + asNumber(totals.duress_and_structuring_alerts, 0)
    + asNumber(totals.cross_venue_self_exclusion_hits, 0);

  return (
    <CommanderLayout title="Corporate Wallboard | Commander" backHref="/commander/reports">
      <CobaltWorkspace section="reports">
        <SEOHead
          title="Commander - Corporate Command Wallboard"
          description="Multi-Property Corporate Command Wallboard."
          noindex={true}
        />
        <main className="min-h-screen bg-[#0B1120] text-[#F2F7FF] font-sans">
          <PageBar
            title="Corporate Command Wallboard"
            summary="Live Multi-Property Tables, Seated Occupancy, Waitlist Queue, 24-Hour Drop Velocity, Cage Variance, Duress & Structuring Alerts, And Cross-Venue Self-Exclusion Hits."
            status={`${asNumber(totals.property_count, properties.length)} Authorized Properties`}
            className="bg-[#111827] border-b border-[#1E293B] px-4 py-2"
          >
            <div className="flex flex-wrap items-center gap-2 ml-auto">
              <SatinButton
                variant="primary"
                size="sm"
                onClick={() => fetchWallboard({ silent: true })}
                disabled={loading || refreshing}
                aria-label="Refresh Corporate Wallboard"
                className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
              >
                <RefreshCw
                  className={`w-4 h-4 text-[#F2F7FF] ${loading || refreshing ? 'animate-spin' : ''}`}
                />
                Live Refresh
              </SatinButton>
            </div>
          </PageBar>

          <div className="max-w-7xl mx-auto px-4 py-5 space-y-5">
            {loading ? (
              <SatinPanel depth="raised" className="py-16 flex items-center justify-center gap-2 bg-[#111827] border border-[#1E293B]">
                <Loader2 className="w-6 h-6 animate-spin text-[#F2F7FF]" />
                <span className="text-sm text-[#BDD0E2]">Loading Multi-Property Telemetry...</span>
              </SatinPanel>
            ) : loadError ? (
              <LoadError message={loadError} onRetry={() => fetchWallboard()} />
            ) : (
              <>
                <section
                  aria-label="Corporate Group Totals"
                  className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3"
                >
                  <WallboardKpiCard
                    label="Authorized Properties"
                    value={asNumber(totals.property_count, properties.length).toLocaleString('en-US')}
                    sub={`${asNumber(totals.total_tables, 0).toLocaleString('en-US')} Configured Tables`}
                    icon={Building2}
                  />
                  <WallboardKpiCard
                    label="Active Tables"
                    value={asNumber(totals.active_tables, 0).toLocaleString('en-US')}
                    sub="Live Cash & Event Tables"
                    icon={Layers}
                  />
                  <WallboardKpiCard
                    label="Seated Players"
                    value={asNumber(totals.seated_players, 0).toLocaleString('en-US')}
                    sub="Active Floor Sessions"
                    icon={Users}
                  />
                  <WallboardKpiCard
                    label="Waiting List"
                    value={asNumber(totals.waiting_list_count, 0).toLocaleString('en-US')}
                    sub="Waiting Or Called"
                    icon={Clock}
                  />
                  <WallboardKpiCard
                    label="24h Cash & Time Drop"
                    value={formatUsd(totals.total_drop_24h_usd)}
                    sub={`${formatUsd(totals.drop_velocity_per_hour_usd)} / Hr Velocity`}
                    icon={DollarSign}
                  />
                  <WallboardKpiCard
                    label="Cage Variance Alerts"
                    value={asNumber(totals.cage_variance_alerts, 0).toLocaleString('en-US')}
                    sub="Trailing 7-Day Closes"
                    icon={asNumber(totals.cage_variance_alerts, 0) > 0 ? AlertTriangle : ShieldCheck}
                    alert={asNumber(totals.cage_variance_alerts, 0) > 0}
                  />
                  <WallboardKpiCard
                    label="Duress & Exclusion Hits"
                    value={(
                      asNumber(totals.duress_and_structuring_alerts, 0)
                      + asNumber(totals.cross_venue_self_exclusion_hits, 0)
                    ).toLocaleString('en-US')}
                    sub={`${asNumber(totals.active_duress_alerts, 0)} Duress · ${asNumber(totals.cross_venue_self_exclusion_hits, 0)} Exclusion`}
                    icon={totalSecurityAndVarianceAlerts > 0 ? ShieldAlert : ShieldCheck}
                    alert={
                      asNumber(totals.duress_and_structuring_alerts, 0) > 0
                      || asNumber(totals.cross_venue_self_exclusion_hits, 0) > 0
                    }
                  />
                </section>

                <div className="rounded-2xl bg-[#111827] border border-[#1E293B] p-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-[#F2F7FF]">Property Comparison Matrix</h2>
                    <p className="text-xs text-[#BDD0E2]">
                      Scoped Strictly To Properties Under Your Active Management Authority
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <SatinChip
                      selected={viewFilter === 'all'}
                      onClick={() => setViewFilter('all')}
                      className="min-h-[44px] px-3.5 text-xs font-semibold"
                    >
                      All Properties ({properties.length})
                    </SatinChip>
                    <SatinChip
                      selected={viewFilter === 'live'}
                      onClick={() => setViewFilter('live')}
                      className="min-h-[44px] px-3.5 text-xs font-semibold"
                    >
                      Active Floor Action
                    </SatinChip>
                    <SatinChip
                      selected={viewFilter === 'alerts'}
                      tone={totalSecurityAndVarianceAlerts > 0 ? 'danger' : 'default'}
                      onClick={() => setViewFilter('alerts')}
                      className="min-h-[44px] px-3.5 text-xs font-semibold"
                    >
                      Compliance &amp; Variance Alerts ({totalSecurityAndVarianceAlerts})
                    </SatinChip>
                  </div>
                </div>

                {filteredProperties.length === 0 ? (
                  <div className="rounded-2xl bg-[#111827] border border-[#1E293B] p-10 text-center space-y-2">
                    <Building2 className="w-10 h-10 text-[#BDD0E2] mx-auto" />
                    <p className="text-sm font-semibold text-[#F2F7FF]">No Matching Properties</p>
                    <p className="text-xs text-[#BDD0E2]">Select Another Filter View Above.</p>
                  </div>
                ) : (
                  <div className="rounded-2xl bg-[#111827] border border-[#1E293B] overflow-hidden">
                    <div className="overflow-x-auto">
                      <table
                        className="w-full text-left border-collapse"
                        data-testid="corporate-wallboard-comparison-table"
                      >
                        <thead>
                          <tr className="bg-[#0B1120] border-b border-[#1E293B] text-xs font-semibold text-[#BDD0E2]">
                            <th className="py-3 px-4">Property</th>
                            <th className="py-3 px-3 text-right">Active Tables</th>
                            <th className="py-3 px-3 text-right">Seated Players</th>
                            <th className="py-3 px-3 text-right">Waitlist</th>
                            <th className="py-3 px-3 text-right">24h Cash &amp; Time Drop</th>
                            <th className="py-3 px-3 text-right">Velocity / Hr</th>
                            <th className="py-3 px-3 text-right">Cage Variance</th>
                            <th className="py-3 px-3 text-right">Duress / Structuring</th>
                            <th className="py-3 px-4 text-right">Exclusion Hits</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#1E293B] text-sm">
                          {filteredProperties.map((prop) => {
                            const hasVariance = asNumber(prop.cage_variance_alerts, 0) > 0;
                            const hasDuress = asNumber(prop.duress_and_structuring_alerts, 0) > 0;
                            const hasExclusions = asNumber(prop.cross_venue_self_exclusion_hits, 0) > 0;

                            return (
                              <tr
                                key={prop.venue_id}
                                data-testid={`wallboard-property-row-${prop.venue_id}`}
                                className="hover:bg-[#1E293B]/40 transition-colors"
                              >
                                <td className="py-3.5 px-4">
                                  <div className="font-bold text-[#F2F7FF]">{prop.venue_name}</div>
                                  <div className="text-xs text-[#BDD0E2]">
                                    {[prop.city, prop.state].filter(Boolean).join(', ') || `Property #${prop.venue_id}`}
                                  </div>
                                </td>
                                <td className="py-3.5 px-3 text-right font-mono tabular-nums text-[#F2F7FF]">
                                  {asNumber(prop.active_tables, 0)} / {asNumber(prop.total_tables, 0)}
                                </td>
                                <td className="py-3.5 px-3 text-right font-mono tabular-nums text-[#F2F7FF]">
                                  {asNumber(prop.seated_players, 0)}
                                </td>
                                <td className="py-3.5 px-3 text-right font-mono tabular-nums text-[#F2F7FF]">
                                  {asNumber(prop.waiting_list_count, 0)}
                                </td>
                                <td className="py-3.5 px-3 text-right font-mono tabular-nums text-[#F2F7FF]">
                                  {formatUsd(prop.total_drop_24h_usd)}
                                </td>
                                <td className="py-3.5 px-3 text-right font-mono tabular-nums text-[#BDD0E2]">
                                  {formatUsd(prop.drop_velocity_per_hour_usd)}
                                </td>
                                <td
                                  className={`py-3.5 px-3 text-right font-mono tabular-nums font-semibold ${
                                    hasVariance ? 'text-[#FCA5A5]' : 'text-[#BDD0E2]'
                                  }`}
                                >
                                  {asNumber(prop.cage_variance_alerts, 0)} ({formatUsd(prop.latest_cage_variance_usd)})
                                </td>
                                <td
                                  className={`py-3.5 px-3 text-right font-mono tabular-nums font-semibold ${
                                    hasDuress ? 'text-[#FCA5A5]' : 'text-[#BDD0E2]'
                                  }`}
                                >
                                  {asNumber(prop.active_duress_alerts, 0)} Duress / {asNumber(prop.active_structuring_alerts, 0)} Structuring
                                </td>
                                <td
                                  className={`py-3.5 px-4 text-right font-mono tabular-nums font-semibold ${
                                    hasExclusions ? 'text-[#FCA5A5]' : 'text-[#BDD0E2]'
                                  }`}
                                >
                                  {asNumber(prop.cross_venue_self_exclusion_hits, 0)}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </main>
      </CobaltWorkspace>
    </CommanderLayout>
  );
}

function WallboardKpiCard({ label, value, sub, icon: Icon, alert = false }) {
  return (
    <div className="rounded-2xl bg-[#111827] border border-[#1E293B] p-3.5 space-y-1 shadow-[0_8px_20px_rgba(0,0,0,0.45)]">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-[#BDD0E2]">{label}</span>
        <Icon className={`w-4 h-4 ${alert ? 'text-[#EF4444]' : 'text-[#0C55C0]'}`} />
      </div>
      <div className={`text-xl font-extrabold font-mono tabular-nums ${alert ? 'text-[#FCA5A5]' : 'text-[#F2F7FF]'}`}>
        {value}
      </div>
      {sub && <p className="text-[11px] text-[#BDD0E2] truncate">{sub}</p>}
    </div>
  );
}
