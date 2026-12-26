/**
 * Shift Handoff History List & Expandable Snapshot Cards.
 * Uses SatinPanel, SatinButton, SatinChip, and SatinInput with zero raw <button> elements.
 */
import Link from 'next/link';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FileText,
  LayoutGrid,
  Loader2,
  Lock,
  Pause,
  Printer,
  Search,
  Tv,
  Users,
} from 'lucide-react';
import { asArray, asNumber, asObject } from '../../../lib/commander/apiShape';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import { ShiftHandoffCustodyMetadata } from '../security/ShiftHandoffSeparationBadges';
import {
  describePausedTournamentStatus,
  drawerLine,
  formatHandoffTime,
  formatMoney,
  formatSignedMinutes,
  formatSignedMoney,
  savedItems,
} from './shiftHandoffUtils';

export default function ShiftHandoffHistoryList({
  loading,
  loadError,
  filteredHandoffs,
  historySearch,
  setHistorySearch,
  historyFilter,
  setHistoryFilter,
  expandedId,
  setExpandedId,
  acknowledgingId,
  printHandoffLabel = 'Print Handoff',
  onPrintThermalZTape,
  onPrintHandoff,
  onOpenAckModal,
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2 items-center">
        <div className="relative flex-1 min-w-[180px]">
          <Search size={15} className="text-[#9FB3C8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <SatinInput
            value={historySearch}
            onChange={(e) => setHistorySearch(e.target.value)}
            placeholder="Search Handoffs By Staff Or Notes..."
            aria-label="Search Handoffs By Staff Or Notes"
            className="w-full pl-9 pr-3 py-2 text-sm"
          />
        </div>
        <div className="flex gap-1">
          {[
            { value: 'all', label: 'All' },
            { value: 'pending', label: 'Pending' },
            { value: 'acknowledged', label: 'Acknowledged' },
          ].map((tab) => (
            <SatinChip
              key={tab.value}
              selected={historyFilter === tab.value}
              onClick={() => setHistoryFilter(tab.value)}
              className="px-3 py-2 text-xs font-semibold"
            >
              {tab.label}
            </SatinChip>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="text-center py-12">
          <Loader2 size={28} className="text-[#F2F7FF] animate-spin mx-auto" />
        </div>
      ) : loadError ? null : filteredHandoffs.length === 0 ? (
        <SatinPanel depth="raised" className="text-center py-12 rounded-xl">
          <FileText size={32} className="text-[#7F97B0] mx-auto mb-2" />
          <p className="text-[#9FB3C8] text-sm">
            {historySearch || historyFilter !== 'all' ? 'No Handoffs Match Your Filter' : 'No Handoffs Recorded Yet'}
          </p>
        </SatinPanel>
      ) : (
        filteredHandoffs.map((h) => {
          const isExpanded = expandedId === h.id;
          const outstanding = isExpanded ? savedItems(h) : [];
          const tables = asArray(h.table_snapshot);
          const cage = h.cage_snapshot ? asObject(h.cage_snapshot) : null;
          const promos = asArray(h.active_promotions);

          return (
            <SatinPanel key={h.id} depth="raised" className="rounded-xl overflow-hidden p-1.5">
              <SatinButton
                variant="ghost"
                aria-expanded={isExpanded}
                onClick={() => setExpandedId(isExpanded ? null : h.id)}
                className="w-full px-3.5 py-2.5 flex items-center gap-3 text-left justify-between rounded-lg"
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <div className="w-9 h-9 rounded-lg bg-[#1054AE]/15 flex items-center justify-center flex-shrink-0">
                    {h.status === 'acknowledged' ? (
                      <CheckCircle2 size={18} className="text-[#F2F7FF]" />
                    ) : (
                      <Clock size={18} className="text-[#F2F7FF]" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-white font-bold text-sm truncate">
                      {h.outgoing_staff_name} {h.incoming_staff_name ? ` -> ${h.incoming_staff_name}` : ''}
                    </div>
                    <div className="text-[#BDD0E2] text-xs">{formatHandoffTime(h.handoff_time || h.created_at)}</div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-xs font-bold px-2 py-0.5 rounded bg-[#1054AE]/15 text-[#F2F7FF]">
                    {h.status === 'acknowledged' ? 'ACK' : 'PENDING'}
                  </span>
                  {isExpanded ? <ChevronUp size={16} className="text-[#9FB3C8]" /> : <ChevronDown size={16} className="text-[#9FB3C8]" />}
                </div>
              </SatinButton>

              {isExpanded && (
                <div className="px-3.5 pb-3.5 mt-1.5 border-t border-[#445E77] space-y-3">
                  <div className="flex flex-wrap justify-end gap-2 pt-3">
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      onClick={() => onPrintThermalZTape(h)}
                      className="px-3 py-1.5 text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5"
                    >
                      <Printer size={13} /> Print Cage Z-Tape
                    </SatinButton>
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      onClick={() => onPrintHandoff(h)}
                      className="px-3 py-1.5 text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5"
                    >
                      <Printer size={13} /> {printHandoffLabel}
                    </SatinButton>
                  </div>

                  <ShiftHandoffCustodyMetadata handoff={h} />

                  <div className="grid grid-cols-4 gap-2">
                    {[
                      { label: 'Tables', val: h.open_tables_count, icon: LayoutGrid, color: '#F2F7FF' },
                      { label: 'Players', val: h.active_players_count, icon: Users, color: '#F2F7FF' },
                      { label: 'Waiting', val: h.waitlist_count, icon: Clock, color: '#F2F7FF' },
                      { label: 'Incidents', val: h.open_incidents_count, icon: AlertTriangle, color: '#EF4444' },
                    ].map((s) => (
                      <SatinPanel key={s.label} depth="inset" className="text-center py-2 px-1 rounded-lg">
                        <s.icon size={14} color={s.color} style={{ margin: '0 auto 2px' }} />
                        <div className="text-white text-lg font-extrabold">{s.val}</div>
                        <div className="text-[#9FB3C8] text-xs">{s.label}</div>
                      </SatinPanel>
                    ))}
                  </div>

                  {cage && (
                    <SatinPanel depth="inset" className="rounded-lg p-3 space-y-1.5">
                      <div className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">Cage Snapshot</div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                        <div className="text-[#BDD0E2]">Net Drop: <strong className="text-[#F2F7FF]">{formatMoney(cage.net_drop)}</strong></div>
                        <div className="text-[#BDD0E2]">Opening Bank: {cage.opening_bank_recorded ? formatMoney(cage.opening_bank) : 'Unrecorded'}</div>
                        <div className="text-[#BDD0E2]">Outstanding Card Minutes: {cage.outstanding_card_minutes ?? 'Unknown'} · Reported Device Queue: {cage.device_pending_count ?? 'Unknown'}</div>
                        <div className="text-[#BDD0E2]">Expected Cash: <strong className="text-white">{formatMoney(cage.expected_cash_drawer)}</strong></div>
                        {cage.cash_drawer_count != null && (
                          <div className="text-[#BDD0E2]">Cash Count: <strong className="text-white">{formatMoney(cage.cash_drawer_count)}</strong></div>
                        )}
                        {cage.chip_rack_count != null && (
                          <div className="text-[#BDD0E2]">Chip Rack: <strong className="text-white">{formatMoney(cage.chip_rack_count)}</strong></div>
                        )}
                        {asArray(cage.drawers).map((d, i) => (
                          <div key={`${d.staff_name}-${i}`} data-testid="saved-handoff-drawer" className="text-[#BDD0E2] col-span-full">{d.staff_name}: {drawerLine(d)}</div>
                        ))}
                        {cage.cash_variance != null && (
                          <div className={Number(cage.cash_variance) < 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}>
                            Variance: <strong>{Number(cage.cash_variance) > 0 ? '+' : ''}{formatMoney(cage.cash_variance)}</strong>
                          </div>
                        )}
                      </div>
                    </SatinPanel>
                  )}

                  {h.card_time_adjustments_snapshot && (
                    <SatinPanel
                      depth="inset"
                      data-testid="shift-handoff-card-time-saved"
                      className="rounded-lg p-3 space-y-1 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-[#F2F7FF]">
                          <Clock size={13} /> Manual Card Time Snapshot
                        </div>
                        <Link
                          href="/commander/reports/daily-summary?section=card-time"
                          className="min-h-[44px] inline-flex items-center underline text-[#F2F7FF] font-semibold"
                        >
                          Inspect Full Report
                        </Link>
                      </div>
                      <div className="text-[#BDD0E2]">
                        {asNumber(h.card_time_adjustments_snapshot.count, 0)} Entries · Added +{asNumber(h.card_time_adjustments_snapshot.added_minutes, 0)}m · Deducted -{asNumber(h.card_time_adjustments_snapshot.deducted_minutes, 0)}m · Reversed {asNumber(h.card_time_adjustments_snapshot.reversed_minutes, 0)}m ({asNumber(h.card_time_adjustments_snapshot.reversal_count, 0)}) · Net {formatSignedMinutes(h.card_time_adjustments_snapshot.net_minutes)}
                        {Number(h.card_time_adjustments_snapshot.hourly_rate) > 0 && h.card_time_adjustments_snapshot.estimated_value_net !== null && h.card_time_adjustments_snapshot.estimated_value_net !== undefined
                          ? ` (${formatSignedMoney(h.card_time_adjustments_snapshot.estimated_value_net)})`
                          : ''}
                        {asNumber(h.card_time_adjustments_snapshot.high_value_count, 0) > 0
                          ? ` · ${asNumber(h.card_time_adjustments_snapshot.high_value_count, 0)} High Value`
                          : ''}
                      </div>
                    </SatinPanel>
                  )}

                  {h.tv_fleet_snapshot && Number(h.tv_fleet_snapshot.total) > 0 && (
                    <SatinPanel
                      depth="inset"
                      data-testid="shift-handoff-tv-fleet-saved"
                      className="rounded-lg p-3 space-y-1 text-xs"
                    >
                      <div className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-[#F2F7FF]">
                        <Tv size={13} /> TV Fleet Snapshot
                      </div>
                      <div className="text-[#BDD0E2]">
                        {h.tv_fleet_snapshot.online}/{h.tv_fleet_snapshot.total} Online
                        {Number(h.tv_fleet_snapshot.offline) > 0 ? ` · ${h.tv_fleet_snapshot.offline} Offline` : ''}
                        {Number(h.tv_fleet_snapshot.degraded) > 0 ? ` · ${h.tv_fleet_snapshot.degraded} Degraded` : ''}
                        {Number(h.tv_fleet_snapshot.hdmi_off) > 0 ? ` · ${h.tv_fleet_snapshot.hdmi_off} HDMI Off` : ''}
                      </div>
                      {asArray(h.tv_fleet_snapshot.offline_names).length > 0 && (
                        <div className="text-[#EF4444]">
                          Offline TVs: {asArray(h.tv_fleet_snapshot.offline_names).join(', ')}
                        </div>
                      )}
                    </SatinPanel>
                  )}

                  {asArray(h.paused_tournaments_snapshot).length > 0 && (
                    <SatinPanel
                      as="section"
                      depth="row"
                      data-testid="shift-handoff-paused-tournaments-saved"
                      className="p-3 rounded-lg space-y-1.5 text-xs"
                    >
                      <div className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-[#F2F7FF]">
                        <Pause size={13} /> Paused Tournaments Snapshot ({asArray(h.paused_tournaments_snapshot).length})
                      </div>
                      <div className="space-y-1">
                        {asArray(h.paused_tournaments_snapshot).map((pt, idx) => (
                          <div
                            key={pt.id || idx}
                            className="flex items-center justify-between gap-2 flex-wrap px-2.5 py-1.5 rounded bg-[#040D18] border border-[#2A4560]"
                          >
                            <div className="text-[#F2F7FF]">
                              <strong>{pt.name || 'Tournament'}</strong> · {describePausedTournamentStatus(pt)} · <span className="text-[#BDD0E2]">{pt.pause_reason || 'No Reason Recorded'}</span>
                            </div>
                            <span className="font-bold text-[#F2F7FF]">{asNumber(pt.paused_minutes, 0)}m</span>
                          </div>
                        ))}
                      </div>
                    </SatinPanel>
                  )}

                  {promos.length > 0 && (
                    <div>
                      <div className="text-[#F2F7FF] text-xs font-bold mb-1 tracking-wider uppercase">Active Promotions</div>
                      <div className="flex flex-wrap gap-1.5">
                        {promos.map((p, i) => (
                          <span key={p.id || i} className="text-xs px-2 py-0.5 rounded bg-[#1054AE]/15 text-[#F2F7FF] font-medium">
                            {p.name}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {tables.length > 0 && (
                    <div>
                      <div className="text-[#9FB3C8] text-xs font-bold mb-2 tracking-wider uppercase">Table Snapshot</div>
                      <div className="flex flex-col gap-1">
                        {tables.map((t, i) => (
                          <div key={i} className="flex items-center gap-2 px-3 py-2 bg-[#040D18] rounded-lg text-xs">
                            <span className="text-[#F2F7FF] font-bold min-w-[28px]">T{t.table_number}</span>
                            <span className="flex-1 text-[#BDD0E2]">{t.game}</span>
                            <span className={`font-bold ${t.players >= t.max_seats ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                              {t.players}/{t.max_seats}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {outstanding.length > 0 && (
                    <section>
                      <h3 className="text-sm font-bold text-white">Open Items At Handoff</h3>
                      <ul className="text-sm text-[#BDD0E2] list-disc pl-5 break-words">
                        {outstanding.map((line, index) => (
                          <li key={index}>{line}</li>
                        ))}
                      </ul>
                    </section>
                  )}

                  {h.notes && (
                    <div>
                      <div className="text-[#9FB3C8] text-xs font-bold mb-1 tracking-wider uppercase">Floor Notes</div>
                      <div className="text-[#F2F7FF] text-sm whitespace-pre-wrap leading-relaxed">{h.notes}</div>
                    </div>
                  )}
                  {h.issues && (
                    <div>
                      <div className="text-[#EF4444] text-xs font-bold mb-1 tracking-wider uppercase">Active Issues</div>
                      <div className="text-[#F2F7FF] text-sm whitespace-pre-wrap leading-relaxed bg-[#EF4444]/10 p-3 rounded-lg border border-[#EF4444]/25">{h.issues}</div>
                    </div>
                  )}
                  {h.vip_alerts && (
                    <div>
                      <div className="text-[#F2F7FF] text-xs font-bold mb-1 tracking-wider uppercase">VIP / Player Alerts</div>
                      <div className="text-[#F2F7FF] text-sm whitespace-pre-wrap leading-relaxed">{h.vip_alerts}</div>
                    </div>
                  )}
                  {h.pending_actions && (
                    <div>
                      <div className="text-[#F2F7FF] text-xs font-bold mb-1 tracking-wider uppercase">Pending Actions</div>
                      <div className="text-[#F2F7FF] text-sm whitespace-pre-wrap leading-relaxed">{h.pending_actions}</div>
                    </div>
                  )}

                  {h.status === 'pending' && (
                    <SatinButton
                      variant="primary"
                      disabled={acknowledgingId === h.id}
                      onClick={() => onOpenAckModal(h)}
                      className="w-full py-3 text-sm font-bold flex items-center justify-center gap-2"
                    >
                      {acknowledgingId === h.id ? <Loader2 size={18} className="animate-spin" /> : <Lock size={16} />}
                      Acknowledge Handoff (PIN Sign-Off)
                    </SatinButton>
                  )}

                  {h.acknowledged_at && (
                    <div className="text-xs text-[#F2F7FF] font-semibold text-center pt-1">
                      Acknowledged By {h.incoming_staff_name} At {formatHandoffTime(h.acknowledged_at)}
                    </div>
                  )}
                </div>
              )}
            </SatinPanel>
          );
        })
      )}
    </div>
  );
}
