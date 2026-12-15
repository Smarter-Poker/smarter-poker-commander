/**
 * Rewards Economics & Membership section of the Reports Hub (2026-12-14,
 * Phase 5), with the Rewards Anomalies card. Data:
 * GET /api/commander/reports/memberships-rewards (manager only); the
 * liability CSV is the same route with format=csv.
 */
import { useCallback, useEffect, useState } from 'react';
import { Award, AlertTriangle, Download, Loader2, RefreshCw, ShieldAlert } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';
import { downloadCsv } from '../../../lib/commander/reportExport';
import { ANOMALY_LABELS } from '../../../lib/commander/rewardsEconomics';

const money = (v) => `$${asNumber(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const count = (v) => asNumber(v).toLocaleString('en-US');
const shortId = (id) => String(id || '').slice(0, 8).toUpperCase();

function Tile({ label, value, sub }) {
  return (
    <SatinPanel depth="inset" className="rounded-lg px-3 py-2.5 min-w-0">
      <div className="text-xs font-semibold text-[#BDD0E2] truncate">{label}</div>
      <div className="text-lg font-bold text-[#F2F7FF] mt-0.5">{value}</div>
      {sub ? <div className="text-xs text-[#BDD0E2] mt-0.5 truncate">{sub}</div> : null}
    </SatinPanel>
  );
}

function anomalyDetail(a) {
  if (a.kind === 'large_manual_grant') {
    return `${count(a.points)} Points${a.median ? `, Median ${count(a.median)}` : ''}${a.by ? `, By ${a.by}` : ''}`;
  }
  if (a.kind === 'repeated_status_match') return `${count(a.count)} Status Matches: ${asArray(a.tiers).join(', ')}`;
  if (a.kind === 'overlapping_sessions') {
    return `${count(a.overlap_minutes)} Minutes Overlap, Tables ${asArray(a.tables).map((t) => (t == null ? '-' : t)).join(' And ')}`;
  }
  return '';
}

export function RewardsAnomaliesCard({ anomalies }) {
  const list = asArray(anomalies);
  return (
    <SatinPanel className="rounded-xl p-3" data-testid="rewards-anomalies-card">
      <div className="flex items-center gap-2 mb-2">
        <ShieldAlert className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
        <h3 className="text-sm font-bold text-[#FFFFFF]">Rewards Anomalies ({list.length})</h3>
      </div>
      {list.length === 0 ? (
        <p className="text-xs text-[#BDD0E2]">No Anomalies In This Period</p>
      ) : (
        <ul className="space-y-1.5">
          {list.slice(0, 50).map((a, i) => (
            <SatinPanel as="li" depth="row" key={`${a.kind}-${a.member_id}-${a.at}-${i}`} className="rounded-lg px-3 py-2 flex items-start gap-2">
              <AlertTriangle className={`w-4 h-4 shrink-0 mt-0.5 ${a.severity === 'high' ? 'text-[#FCA5A5]' : 'text-[#F2F7FF]'}`} aria-hidden="true" />
              <div className="min-w-0">
                <div className="text-xs font-bold text-[#F2F7FF]">
                  {ANOMALY_LABELS[a.kind] || 'Anomaly'} · Member {shortId(a.member_id)}
                </div>
                <div className="text-xs text-[#BDD0E2]">{anomalyDetail(a)}</div>
              </div>
            </SatinPanel>
          ))}
        </ul>
      )}
    </SatinPanel>
  );
}

export default function MembershipRewardsPanel({ venueId, range = 'month', customStart = '', customEnd = '', rangeError = '' }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [hidden, setHidden] = useState(false);
  const [exporting, setExporting] = useState(false);

  const query = useCallback(() => {
    const params = new URLSearchParams({ range });
    if (range === 'custom') { params.set('start', customStart); params.set('end', customEnd); }
    if (venueId) params.set('venue_id', String(venueId));
    return params;
  }, [range, customStart, customEnd, venueId]);

  const load = useCallback(async (signal) => {
    if (rangeError) { setLoading(false); return; }
    setLoading(true);
    try {
      const res = await commanderFetch(`/api/commander/reports/memberships-rewards?${query().toString()}`, { signal });
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (res.status === 403) { setHidden(true); return; }
      if (apiFailed(res, json)) { setData(null); setError(apiError(res, json, 'Memberships And Rewards')); return; }
      setData(apiData(json));
      setError('');
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setData(null);
      setError('Could Not Load Memberships And Rewards');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [query, rangeError]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const exportCsv = async () => {
    setExporting(true);
    try {
      const params = query();
      params.set('format', 'csv');
      const res = await commanderFetch(`/api/commander/reports/memberships-rewards?${params.toString()}`);
      if (!res.ok) { setError('Liability Export Failed'); return; }
      const csv = (await res.text()).replace(/^﻿/, '');
      const p = asObject(data?.period);
      downloadCsv({ filename: `points-comp-liability-${p.start_key || 'period'}-to-${p.end_key || 'now'}.csv`, csv });
    } catch {
      setError('Liability Export Failed');
    } finally {
      setExporting(false);
    }
  };

  if (hidden) return null;
  const s = asObject(data?.summary);
  const points = asObject(data?.points);
  const tierUps = asObject(data?.tier_ups);
  const plans = asArray(data?.economics?.plans);
  const perk = asObject(data?.perk_costs);

  return (
    <section aria-labelledby="membership-rewards-title" className="space-y-3" data-testid="membership-rewards-panel">
      <SatinPanel className="rounded-xl p-3 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Award className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
          <h2 id="membership-rewards-title" className="text-sm font-bold text-[#FFFFFF] flex-1 min-w-[10rem]">Memberships And Rewards</h2>
          <SatinButton size="lg" onClick={() => load()} disabled={loading} className="px-3 text-xs font-semibold inline-flex items-center gap-1.5" aria-label="Refresh Memberships And Rewards">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" /> Refresh
          </SatinButton>
          <SatinButton size="lg" onClick={exportCsv} disabled={exporting || !data} className="px-3 text-xs font-semibold inline-flex items-center gap-1.5">
            <Download className="w-3.5 h-3.5" aria-hidden="true" /> Liability CSV
          </SatinButton>
        </div>

        {loading && !data ? (
          <div className="py-6 flex items-center justify-center gap-2 text-[#BDD0E2]">
            <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
            <span className="text-xs font-semibold">Loading Memberships And Rewards</span>
          </div>
        ) : null}
        {error ? <p role="alert" className="text-xs font-semibold text-[#FCA5A5]">{error}</p> : null}
        {rangeError ? <p className="text-xs font-semibold text-[#FCA5A5]">{rangeError}</p> : null}

        {data ? (
          <>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
              <Tile label="Active Members" value={count(s.active_members)} sub={`${count(s.unrecorded_members)} Without A Recorded Sale`} />
              <Tile label="Monthly Recurring" value={money(s.monthly_recurring)} sub="Monthly Equivalent" />
              <Tile label="Grandfathered" value={count(s.grandfathered_members)} sub={`${money(s.grandfathered_monthly_recurring)} / Mo, ${money(s.grandfathered_monthly_gap)} Below Current`} />
              <Tile label="Current Price" value={count(s.current_price_members)} />
              <Tile label="New Signups" value={count(s.new_sales)} sub={`${money(s.sales_paid)} Paid`} />
              <Tile label="Renewals" value={count(s.renewals)} sub={`${count(s.upgrades)} Upgrades`} />
              <Tile label="Lapses" value={count(s.lapses)} sub={`${count(data.expiring_this_week)} Expiring In 7 Days`} />
              <Tile label="Tier-Ups" value={count(tierUps.total)} sub={`${count(tierUps.earned)} Earned, ${count(tierUps.plan_upgrades)} Plan`} />
              <Tile label="Promo Discounts" value={money(s.promo_discount)} />
              <Tile label="Upgrade Credits" value={money(s.upgrade_credit)} />
              <Tile
                label="Points Outstanding"
                value={points.enabled === false ? 'Off' : count(points.outstanding)}
                sub={`${count(data.points_redeemed_in_period)} Redeemed In Period`}
              />
              <Tile label="Comp Balance Owed" value={money(s.comp_balance_outstanding)} />
            </div>

            {plans.length ? (
              <div className="overflow-x-auto">
                <table className="cmd-satin-table w-full text-xs text-[#F2F7FF]">
                  <thead>
                    <tr className="text-left text-[#BDD0E2]">
                      <th scope="col" className="px-2 py-1.5">Plan</th>
                      <th scope="col" className="px-2 py-1.5 text-right">Active</th>
                      <th scope="col" className="px-2 py-1.5 text-right">Monthly Recurring</th>
                      <th scope="col" className="px-2 py-1.5 text-right">Grandfathered</th>
                      <th scope="col" className="px-2 py-1.5 text-right">Price Now</th>
                      <th scope="col" className="px-2 py-1.5 text-right">Sales</th>
                      <th scope="col" className="px-2 py-1.5 text-right">Renewals</th>
                      <th scope="col" className="px-2 py-1.5 text-right">Promo</th>
                      <th scope="col" className="px-2 py-1.5 text-right">Credit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plans.map((p) => (
                      <tr key={p.plan_id}>
                        <td className="px-2 py-1.5 font-semibold">{p.name}{p.is_active ? '' : ' (Retired)'}</td>
                        <td className="px-2 py-1.5 text-right">{count(p.active_members)}</td>
                        <td className="px-2 py-1.5 text-right">{money(p.monthly_recurring)}</td>
                        <td className="px-2 py-1.5 text-right">{count(p.grandfathered_members)}</td>
                        <td className="px-2 py-1.5 text-right">{p.current_price == null ? '-' : money(p.current_price)}</td>
                        <td className="px-2 py-1.5 text-right">{count(p.sales)}</td>
                        <td className="px-2 py-1.5 text-right">{count(p.renewals)}</td>
                        <td className="px-2 py-1.5 text-right">{money(p.promo_discount)}</td>
                        <td className="px-2 py-1.5 text-right">{money(p.upgrade_credit)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              <SatinPanel depth="inset" className="rounded-lg p-2.5">
                <h3 className="text-xs font-bold text-[#F2F7FF] mb-1.5">Points By Earned Tier</h3>
                {asArray(points.by_tier).length === 0 ? <p className="text-xs text-[#BDD0E2]">No Reward Activity</p> : (
                  <ul className="space-y-1 text-xs text-[#BDD0E2]">
                    {asArray(points.by_tier).map((t) => (
                      <li key={t.tier} className="flex justify-between gap-2">
                        <span className="text-[#F2F7FF] font-semibold">{t.tier_label || t.tier} ({count(t.members)})</span>
                        <span>{count(t.outstanding)} Pts · {asNumber(t.comp_multiplier, 1)}x · {count(t.seat_fee_discount_pct)}% Off</span>
                      </li>
                    ))}
                  </ul>
                )}
              </SatinPanel>
              <SatinPanel depth="inset" className="rounded-lg p-2.5">
                <h3 className="text-xs font-bold text-[#F2F7FF] mb-1.5">Seat-Fee Discount Cost (Estimated)</h3>
                {asArray(perk.seat_fee_discount).length === 0 ? <p className="text-xs text-[#BDD0E2]">None Recorded</p> : (
                  <ul className="space-y-1 text-xs text-[#BDD0E2]">
                    {asArray(perk.seat_fee_discount).map((t) => (
                      <li key={t.tier} className="flex justify-between gap-2">
                        <span className="text-[#F2F7FF] font-semibold capitalize">{t.tier} ({count(t.seat_fee_discount_pct)}%)</span>
                        <span>{money(t.estimated_discount)} · {count(t.sessions)} Sessions</span>
                      </li>
                    ))}
                  </ul>
                )}
              </SatinPanel>
              <SatinPanel depth="inset" className="rounded-lg p-2.5">
                <h3 className="text-xs font-bold text-[#F2F7FF] mb-1.5">Comp Multiplier Cost (Estimated)</h3>
                {asArray(perk.comp_multiplier).length === 0 ? <p className="text-xs text-[#BDD0E2]">None Recorded</p> : (
                  <ul className="space-y-1 text-xs text-[#BDD0E2]">
                    {asArray(perk.comp_multiplier).map((t) => (
                      <li key={t.tier} className="flex justify-between gap-2">
                        <span className="text-[#F2F7FF] font-semibold capitalize">{t.tier} ({asNumber(t.comp_multiplier, 1)}x)</span>
                        <span>{money(t.estimated_extra)} Of {money(t.awarded)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </SatinPanel>
            </div>
            {asArray(data.truncated).length ? (
              <p className="text-xs font-semibold text-[#FCA5A5]">Partial: {asArray(data.truncated).join(', ')}</p>
            ) : null}
          </>
        ) : null}
      </SatinPanel>
      {data ? <RewardsAnomaliesCard anomalies={data.anomalies} /> : null}
    </section>
  );
}
