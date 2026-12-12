/**
 * GroupComparisonPanel
 *
 * Reusable Multi-Venue / Group Consolidated Reporting mode toggle + side-by-side
 * venue comparison table + Consolidated Group Accounting Journal CSV download.
 *
 * Shows the "This Venue / All My Venues (Group)" toggle when the authenticated
 * manager/owner has >1 authorized venue (and gracefully indicates Single-Venue View
 * when only 1 venue is authorized).
 */
import { Building2, Download, Loader2 } from 'lucide-react';
import { SatinButton, SatinChip } from '../shared/Satin';
import { asArray, asNumber, asObject } from '../../../lib/commander/apiShape';

function fmtMoney(v) {
  const n = asNumber(v, 0);
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function GroupScopeToggle({
  scope = 'venue',
  onChangeScope,
  authorizedVenueCount = 1,
  className = '',
}) {
  const hasGroup = asNumber(authorizedVenueCount, 1) > 1;
  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`} data-group-scope-toggle="">
      <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#BDD0E2]">
        <Building2 className="w-4 h-4 text-[#86DAFF]" aria-hidden="true" />
        <span>Scope</span>
      </div>
      <SatinChip
        selected={scope === 'venue'}
        onClick={() => onChangeScope && onChangeScope('venue')}
        className="min-h-[44px] px-3.5 py-2 text-xs font-semibold"
      >
        This Venue
      </SatinChip>
      {hasGroup ? (
        <SatinChip
          selected={scope === 'group'}
          onClick={() => onChangeScope && onChangeScope('group')}
          className="min-h-[44px] px-3.5 py-2 text-xs font-semibold"
        >
          All My Venues (Group · {authorizedVenueCount})
        </SatinChip>
      ) : (
        <span className="text-xs text-[#93A9C0]">
          Single-Venue View (Link Additional Venues For Group Consolidation)
        </span>
      )}
    </div>
  );
}

export default function GroupComparisonPanel({
  groupData = null,
  loading = false,
  error = '',
  focus = 'summary', // 'summary' | 'revenue' | 'utilization'
  onDownloadJournalCsv,
  downloadingCsv = false,
  onInspectVenue,
}) {
  if (loading) {
    return (
      <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl py-12 flex items-center justify-center">
        <Loader2 className="w-6 h-6 text-[#86DAFF] animate-spin" aria-hidden="true" />
      </div>
    );
  }

  if (error) {
    return (
      <div role="alert" className="bg-[#0A1829] border border-[#EF4444]/50 rounded-2xl p-4 text-xs font-semibold text-[#FCA5A5]">
        {error}
      </div>
    );
  }

  if (!groupData) return null;

  const consolidated = asObject(groupData.consolidated);
  const cRev = asObject(consolidated.revenue);
  const cDaily = asObject(consolidated.daily_summary);
  const cUtil = asObject(consolidated.table_utilization);
  const cWl = asObject(consolidated.waitlist);
  const cTax = asObject(consolidated.tax);
  const venues = asArray(groupData.venues);

  return (
    <div className="space-y-4" data-group-comparison-panel="">
      {/* Consolidated Group Totals Banner */}
      <div className="bg-[#0A1829] border border-[#1981EC]/50 rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[#F2F7FF]">
              Consolidated Group Summary ({venues.length} {venues.length === 1 ? 'Venue' : 'Venues'})
            </h2>
            <p className="text-xs text-[#BDD0E2]">
              Per-Venue Business-Day Windows Rolled Up Across Your Authorized Locations
            </p>
          </div>
          {typeof onDownloadJournalCsv === 'function' && (
            <SatinButton
              variant="primary"
              size="sm"
              onClick={onDownloadJournalCsv}
              disabled={downloadingCsv || venues.length === 0}
              className="min-h-[44px] px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5"
            >
              {downloadingCsv
                ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                : <Download className="w-3.5 h-3.5" aria-hidden="true" />}
              <span>Consolidated Journal CSV</span>
            </SatinButton>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          <div className="bg-[#132A42]/60 border border-[#445E77]/70 rounded-xl p-3">
            <p className="text-xs text-[#BDD0E2]">House Revenue</p>
            <p className="text-lg font-bold text-[#F2F7FF] mt-0.5">{fmtMoney(cRev.total_revenue)}</p>
            <p className="text-xs text-[#93A9C0]">Net {fmtMoney(cRev.net_after_comps)}</p>
          </div>
          <div className="bg-[#132A42]/60 border border-[#445E77]/70 rounded-xl p-3">
            <p className="text-xs text-[#BDD0E2]">Total Players</p>
            <p className="text-lg font-bold text-[#F2F7FF] mt-0.5">{asNumber(cDaily.total_players).toLocaleString()}</p>
            <p className="text-xs text-[#93A9C0]">{asNumber(cDaily.tournaments_run)} Tournaments</p>
          </div>
          <div className="bg-[#132A42]/60 border border-[#445E77]/70 rounded-xl p-3">
            <p className="text-xs text-[#BDD0E2]">Table-Open Hours</p>
            <p className="text-lg font-bold text-[#86DAFF] mt-0.5">{asNumber(cUtil.table_hours).toLocaleString()}h</p>
            <p className="text-xs text-[#93A9C0]">{asNumber(cUtil.avg_seat_occupancy_percent)}% Occupancy</p>
          </div>
          <div className="bg-[#132A42]/60 border border-[#445E77]/70 rounded-xl p-3">
            <p className="text-xs text-[#BDD0E2]">Rev / Table-Hr</p>
            <p className="text-lg font-bold text-[#5AA9FF] mt-0.5">{fmtMoney(cUtil.revenue_per_table_hour)}</p>
            <p className="text-xs text-[#93A9C0]">{asNumber(cUtil.active_tables)}/{asNumber(cUtil.total_tables)} Active</p>
          </div>
          <div className="bg-[#132A42]/60 border border-[#445E77]/70 rounded-xl p-3">
            <p className="text-xs text-[#BDD0E2]">Waitlist Conv</p>
            <p className="text-lg font-bold text-[#22D3EE] mt-0.5">{asNumber(cWl.conversion_rate)}%</p>
            <p className="text-xs text-[#93A9C0]">{asNumber(cWl.total_entries)} Joins · {asNumber(cWl.avg_wait_minutes)}m Avg</p>
          </div>
          <div className="bg-[#132A42]/60 border border-[#445E77]/70 rounded-xl p-3">
            <p className="text-xs text-[#BDD0E2]">Tax / CTR Pending</p>
            <p className="text-lg font-bold text-[#F2F7FF] mt-0.5">
              {asNumber(cTax.w2g_pending)} W-2G / {asNumber(cTax.ctr_open_count)} CTR
            </p>
            <p className="text-xs text-[#93A9C0]">{asNumber(cTax.w2g_events)} Total W-2G</p>
          </div>
        </div>
      </div>

      {/* Side-by-Side Per-Venue Comparison Table */}
      <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-[#445E77]">
          <h3 className="text-sm font-bold text-[#F2F7FF]">Side-By-Side Venue Comparison</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#132A42]/70 border-b border-[#445E77] text-xs uppercase text-[#86DAFF]">
                <th className="px-3 py-2.5 font-semibold">Venue</th>
                {focus === 'revenue' ? (
                  <>
                    <th className="px-3 py-2.5 font-semibold text-right">Time Sales</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Memberships</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Tourney Fees</th>
                    <th className="px-3 py-2.5 font-semibold text-right">House Revenue</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Net Comps</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Net Revenue</th>
                  </>
                ) : focus === 'utilization' ? (
                  <>
                    <th className="px-3 py-2.5 font-semibold text-right">Tables</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Table Hours</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Seat Hours</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Occupancy</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Rev / Table-Hr</th>
                    <th className="px-3 py-2.5 font-semibold text-right">House Revenue</th>
                  </>
                ) : (
                  <>
                    <th className="px-3 py-2.5 font-semibold text-right">House Revenue</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Net After Comps</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Players</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Table Hours</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Waitlist Conv</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Tax Pending</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#445E77]/60 text-xs">
              {venues.map((v) => {
                const vr = asObject(v.revenue);
                const vd = asObject(v.daily_summary);
                const vu = asObject(v.table_utilization);
                const vw = asObject(v.waitlist);
                const vt = asObject(v.tax);
                return (
                  <tr
                    key={v.venue_id}
                    className={`hover:bg-[#132A42]/50 ${typeof onInspectVenue === 'function' ? 'cursor-pointer' : ''}`}
                    onClick={() => typeof onInspectVenue === 'function' && onInspectVenue(v)}
                  >
                    <td className="px-3 py-2.5">
                      <p className="font-semibold text-[#F2F7FF]">{v.venue_name}</p>
                      <p className="text-[#93A9C0]">
                        {[v.city, v.state].filter(Boolean).join(', ') || v.timezone}
                      </p>
                    </td>
                    {focus === 'revenue' ? (
                      <>
                        <td className="px-3 py-2.5 text-right font-mono text-[#BDD0E2]">{fmtMoney(vr.time_revenue)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-[#BDD0E2]">{fmtMoney(vr.membership_revenue)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-[#BDD0E2]">{fmtMoney(vr.tournament_fees)}</td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold text-[#F2F7FF]">{fmtMoney(vr.total_revenue)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-[#EF4444]">{fmtMoney(vr.comps_net)}</td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold text-[#86DAFF]">{fmtMoney(vr.net_after_comps)}</td>
                      </>
                    ) : focus === 'utilization' ? (
                      <>
                        <td className="px-3 py-2.5 text-right font-mono text-[#BDD0E2]">{asNumber(vu.active_tables)}/{asNumber(vu.total_tables)}</td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold text-[#F2F7FF]">{asNumber(vu.table_hours)}h</td>
                        <td className="px-3 py-2.5 text-right font-mono text-[#86DAFF]">{asNumber(vu.seat_hours)}h</td>
                        <td className="px-3 py-2.5 text-right font-mono text-[#5AA9FF]">{asNumber(vu.avg_seat_occupancy_percent)}%</td>
                        <td className="px-3 py-2.5 text-right font-mono text-[#22D3EE]">{fmtMoney(vu.revenue_per_table_hour)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-[#F2F7FF]">{fmtMoney(vr.total_revenue)}</td>
                      </>
                    ) : (
                      <>
                        <td className="px-3 py-2.5 text-right font-mono font-bold text-[#F2F7FF]">{fmtMoney(vr.total_revenue)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-[#86DAFF]">{fmtMoney(vr.net_after_comps)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-[#BDD0E2]">{asNumber(vd.total_players).toLocaleString()}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-[#BDD0E2]">{asNumber(vu.table_hours)}h</td>
                        <td className="px-3 py-2.5 text-right font-mono text-[#22D3EE]">{asNumber(vw.conversion_rate)}%</td>
                        <td className="px-3 py-2.5 text-right font-mono text-[#BDD0E2]">{asNumber(vt.w2g_pending)} W-2G · {asNumber(vt.ctr_open_count)} CTR</td>
                      </>
                    )}
                  </tr>
                );
              })}
              {venues.length > 0 && (
                <tr className="bg-[#132A42]/80 font-bold text-[#F2F7FF] border-t-2 border-[#5A7590]">
                  <td className="px-3 py-2.5">Consolidated Total</td>
                  {focus === 'revenue' ? (
                    <>
                      <td className="px-3 py-2.5 text-right font-mono">{fmtMoney(cRev.time_revenue)}</td>
                      <td className="px-3 py-2.5 text-right font-mono">{fmtMoney(cRev.membership_revenue)}</td>
                      <td className="px-3 py-2.5 text-right font-mono">{fmtMoney(cRev.tournament_fees)}</td>
                      <td className="px-3 py-2.5 text-right font-mono">{fmtMoney(cRev.total_revenue)}</td>
                      <td className="px-3 py-2.5 text-right font-mono text-[#EF4444]">{fmtMoney(cRev.comps_net)}</td>
                      <td className="px-3 py-2.5 text-right font-mono text-[#86DAFF]">{fmtMoney(cRev.net_after_comps)}</td>
                    </>
                  ) : focus === 'utilization' ? (
                    <>
                      <td className="px-3 py-2.5 text-right font-mono">{asNumber(cUtil.active_tables)}/{asNumber(cUtil.total_tables)}</td>
                      <td className="px-3 py-2.5 text-right font-mono">{asNumber(cUtil.table_hours)}h</td>
                      <td className="px-3 py-2.5 text-right font-mono text-[#86DAFF]">{asNumber(cUtil.seat_hours)}h</td>
                      <td className="px-3 py-2.5 text-right font-mono text-[#5AA9FF]">{asNumber(cUtil.avg_seat_occupancy_percent)}%</td>
                      <td className="px-3 py-2.5 text-right font-mono text-[#22D3EE]">{fmtMoney(cUtil.revenue_per_table_hour)}</td>
                      <td className="px-3 py-2.5 text-right font-mono">{fmtMoney(cRev.total_revenue)}</td>
                    </>
                  ) : (
                    <>
                      <td className="px-3 py-2.5 text-right font-mono">{fmtMoney(cRev.total_revenue)}</td>
                      <td className="px-3 py-2.5 text-right font-mono text-[#86DAFF]">{fmtMoney(cRev.net_after_comps)}</td>
                      <td className="px-3 py-2.5 text-right font-mono">{asNumber(cDaily.total_players).toLocaleString()}</td>
                      <td className="px-3 py-2.5 text-right font-mono">{asNumber(cUtil.table_hours)}h</td>
                      <td className="px-3 py-2.5 text-right font-mono text-[#22D3EE]">{asNumber(cWl.conversion_rate)}%</td>
                      <td className="px-3 py-2.5 text-right font-mono">{asNumber(cTax.w2g_pending)} W-2G · {asNumber(cTax.ctr_open_count)} CTR</td>
                    </>
                  )}
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
