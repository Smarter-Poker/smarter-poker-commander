/**
 * Shift Handoff Create Mode: Live Room Preview + Incoming Floor Form.
 * Uses SatinPanel, SatinButton, SatinInput, SatinSelect, SatinTextarea.
 */
import {
  AlertTriangle,
  Bell,
  Clock,
  Copy,
  Gift,
  LayoutGrid,
  ListChecks,
  Loader2,
  MessageSquare,
  Pause,
  Send,
  Star,
  Tv,
  Users,
} from 'lucide-react';
import { asArray, asNumber } from '../../../lib/commander/apiShape';
import { SatinButton, SatinPanel } from '../shared/Satin';
import LostAnswerNotice from '../shared/LostAnswer';
import { SatinInput, SatinSelect, SatinTextarea } from '../shared/SatinForms';
import { describePausedTournamentStatus } from './shiftHandoffUtils';

export function ShiftHandoffLiveRoomPreview({
  livePreview,
  copyIssuesLabel = 'Copy Open Issues Into Form',
  onCopyLiveIssues,
  onOpenTournaments,
}) {
  if (!livePreview) return null;

  const hasOpenItems =
    asArray(livePreview.open_incidents).length > 0 ||
    asArray(livePreview.pending_floor_calls).length > 0 ||
    Number(livePreview.tv_fleet?.offline) > 0 ||
    Number(livePreview.tv_fleet?.degraded) > 0 ||
    asArray(livePreview.paused_tournaments).length > 0;

  return (
    <SatinPanel depth="raised" className="rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
          Live Snapshot Preview (Attached Automatically)
        </span>
        {hasOpenItems && (
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={onCopyLiveIssues}
            className="px-2.5 py-1 text-xs font-semibold text-[#F2F7FF] flex items-center gap-1"
          >
            <Copy size={12} /> {copyIssuesLabel}
          </SatinButton>
        )}
      </div>

      <div className="grid grid-cols-4 gap-2">
        {[
          { label: 'Tables', val: livePreview.tables_count ?? 0, icon: LayoutGrid, color: '#F2F7FF' },
          { label: 'Players', val: livePreview.total_players ?? 0, icon: Users, color: '#F2F7FF' },
          { label: 'Waiting', val: livePreview.waitlist_count ?? 0, icon: Clock, color: '#F2F7FF' },
          { label: 'Incidents', val: livePreview.incidents_count ?? 0, icon: AlertTriangle, color: '#EF4444' },
        ].map((s) => (
          <SatinPanel key={s.label} depth="inset" className="text-center py-2 px-1 rounded-lg">
            <s.icon size={14} color={s.color} style={{ margin: '0 auto 2px' }} />
            <div className="text-white text-lg font-extrabold">{s.val}</div>
            <div className="text-[#9FB3C8] text-xs">{s.label}</div>
          </SatinPanel>
        ))}
      </div>

      {asArray(livePreview.active_promotions).length > 0 && (
        <div className="flex items-center gap-2 flex-wrap text-xs text-[#F2F7FF]">
          <Gift size={13} />
          <span className="font-semibold">Active Promos:</span>
          <span className="text-[#BDD0E2]">
            {asArray(livePreview.active_promotions).map((p) => p.name).join(', ')}
          </span>
        </div>
      )}

      {asArray(livePreview.pending_floor_calls).length > 0 && (
        <div className="flex items-center gap-2 flex-wrap text-xs text-[#F2F7FF]">
          <Bell size={13} />
          <span className="font-semibold">Pending Floor Calls:</span>
          <span className="text-[#BDD0E2]">
            {asArray(livePreview.pending_floor_calls).map((fc) => `T${fc.table_number || '?'} (${fc.reason})`).join(', ')}
          </span>
        </div>
      )}

      {livePreview.tv_fleet && Number(livePreview.tv_fleet.total) > 0 && (
        <div
          data-testid="shift-handoff-tv-fleet-live"
          className={`flex items-center justify-between gap-2 flex-wrap px-3 py-2 rounded-lg border text-xs ${
            Number(livePreview.tv_fleet.offline) > 0 || Number(livePreview.tv_fleet.hdmi_off) > 0
              ? 'bg-[#EF4444]/10 border-[#EF4444]/40 text-[#F2F7FF]'
              : 'bg-[#040D18] border-[#2A4560] text-[#BDD0E2]'
          }`}
        >
          <div className="flex items-center gap-2 flex-wrap">
            <Tv size={13} className="text-[#F2F7FF]" />
            <span className="font-bold text-[#F2F7FF]">TV Fleet Health:</span>
            <span>
              {livePreview.tv_fleet.online}/{livePreview.tv_fleet.total} Online
              {Number(livePreview.tv_fleet.offline) > 0 ? ` · ${livePreview.tv_fleet.offline} Offline` : ''}
              {Number(livePreview.tv_fleet.degraded) > 0 ? ` · ${livePreview.tv_fleet.degraded} Degraded` : ''}
              {Number(livePreview.tv_fleet.hdmi_off) > 0 ? ` · ${livePreview.tv_fleet.hdmi_off} HDMI Off` : ''}
            </span>
          </div>
          <a href="/commander/displays" className="min-h-[44px] inline-flex items-center underline text-[#F2F7FF] font-semibold">
            Manage TVs
          </a>
        </div>
      )}

      {asArray(livePreview.paused_tournaments).length > 0 && (
        <SatinPanel
          as="section"
          depth="row"
          data-testid="shift-handoff-paused-tournaments-live"
          className="p-3 rounded-lg space-y-2"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
              <Pause size={13} className="text-[#F2F7FF]" />
              <span>Paused Tournaments ({asArray(livePreview.paused_tournaments).length})</span>
            </div>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={onOpenTournaments}
              className="px-2.5 py-1 text-xs font-semibold"
            >
              Open Tournaments
            </SatinButton>
          </div>
          <div className="space-y-1.5">
            {asArray(livePreview.paused_tournaments).map((pt) => (
              <div
                key={pt.id || pt.name}
                className="flex items-center justify-between gap-2 flex-wrap px-2.5 py-2 rounded bg-[#040D18] border border-[#2A4560] text-xs"
              >
                <div className="min-w-0">
                  <div className="font-bold text-white truncate">{pt.name || 'Tournament'}</div>
                  <div className="text-[#BDD0E2]">
                    {describePausedTournamentStatus(pt)} · {pt.pause_reason || 'No Reason Recorded'}
                  </div>
                </div>
                <span
                  className={`px-2 py-0.5 rounded font-bold ${
                    asNumber(pt.paused_minutes, 0) >= 45
                      ? 'bg-[#EF4444]/15 text-[#FCA5A5] border border-[#EF4444]/40'
                      : 'bg-[#132A42] text-[#F2F7FF] border border-[#445E77]'
                  }`}
                >
                  {asNumber(pt.paused_minutes, 0)}m
                </span>
              </div>
            ))}
          </div>
        </SatinPanel>
      )}
    </SatinPanel>
  );
}

export default function ShiftHandoffCreateSection({
  staffRoster,
  selectedIncomingId,
  setSelectedIncomingId,
  customIncomingName,
  setCustomIncomingName,
  notes,
  setNotes,
  issues,
  setIssues,
  vipAlerts,
  setVipAlerts,
  pendingActions,
  setPendingActions,
  lostFiling,
  submitting,
  onSubmit,
}) {
  return (
    <div className="flex flex-col gap-3">
      <SatinPanel depth="raised" className="rounded-xl p-4 space-y-2">
        <label htmlFor="handoff-incoming-select" className="text-[#BDD0E2] font-semibold text-xs flex items-center gap-1.5">
          <Users size={14} /> Incoming Manager / Floor (Optional)
        </label>
        {staffRoster.length > 0 ? (
          <>
            <SatinSelect
              id="handoff-incoming-select"
              value={selectedIncomingId}
              onChange={(e) => setSelectedIncomingId(e.target.value)}
              className="w-full px-3 py-2.5 text-sm"
            >
              <option value="">Any Incoming Manager / Floor...</option>
              {staffRoster.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.display_name} ({String(s.role || 'floor').toUpperCase()})
                </option>
              ))}
              <option value="__custom__">Other (Enter Name Manually)...</option>
            </SatinSelect>
            {selectedIncomingId === '__custom__' && (
              <SatinInput
                value={customIncomingName}
                onChange={(e) => setCustomIncomingName(e.target.value)}
                placeholder="Enter Incoming Manager Name..."
                aria-label="Enter Incoming Manager Name"
                className="w-full px-3 py-2.5 text-sm"
              />
            )}
          </>
        ) : (
          <SatinInput
            id="handoff-incoming-select"
            value={customIncomingName}
            onChange={(e) => setCustomIncomingName(e.target.value)}
            placeholder="Who Is Taking Over?"
            className="w-full px-3 py-2.5 text-sm"
          />
        )}
      </SatinPanel>

      <SatinPanel depth="raised" className="rounded-xl p-4">
        <label htmlFor="handoff-floor-notes" className="text-[#BDD0E2] font-semibold text-xs flex items-center gap-1.5 mb-2">
          <MessageSquare size={14} /> Floor Notes *
        </label>
        <SatinTextarea
          id="handoff-floor-notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={4}
          placeholder="General Floor State - How The Room Is Running, Player Mood, Game Quality, Upcoming Events..."
          className="w-full px-3 py-2.5 text-sm resize-y"
        />
      </SatinPanel>

      <SatinPanel depth="raised" className="rounded-xl p-4">
        <label htmlFor="handoff-active-issues" className="text-[#EF4444] font-semibold text-xs flex items-center gap-1.5 mb-2">
          <AlertTriangle size={14} /> Active Issues
        </label>
        <SatinTextarea
          id="handoff-active-issues"
          value={issues}
          onChange={(e) => setIssues(e.target.value)}
          rows={3}
          placeholder="Player Disputes, Equipment Problems, Short-Staffed, Anything Needing Attention..."
          className="w-full px-3 py-2.5 text-sm resize-y"
        />
      </SatinPanel>

      <SatinPanel depth="raised" className="rounded-xl p-4">
        <label htmlFor="handoff-vip-alerts" className="text-[#F2F7FF] font-semibold text-xs flex items-center gap-1.5 mb-2">
          <Star size={14} /> VIP / Player Alerts
        </label>
        <SatinTextarea
          id="handoff-vip-alerts"
          value={vipAlerts}
          onChange={(e) => setVipAlerts(e.target.value)}
          rows={2}
          placeholder="VIPs In The Room, Player To Watch, High Rollers Expected..."
          className="w-full px-3 py-2.5 text-sm resize-y"
        />
      </SatinPanel>

      <SatinPanel depth="raised" className="rounded-xl p-4">
        <label htmlFor="handoff-pending-actions" className="text-[#F2F7FF] font-semibold text-xs flex items-center gap-1.5 mb-2">
          <ListChecks size={14} /> Pending Actions
        </label>
        <SatinTextarea
          id="handoff-pending-actions"
          value={pendingActions}
          onChange={(e) => setPendingActions(e.target.value)}
          rows={2}
          placeholder="Table Changes Planned, Games To Open/Close, Promotions To Run..."
          className="w-full px-3 py-2.5 text-sm resize-y"
        />
      </SatinPanel>

      {lostFiling && <LostAnswerNotice lost={lostFiling} />}
      <SatinButton
        variant="primary"
        size="lg"
        onClick={onSubmit}
        disabled={submitting}
        className="w-full py-3.5 text-base font-bold flex items-center justify-center gap-2"
      >
        {submitting ? <Loader2 size={18} className="animate-spin" /> : <Send size={18} />}
        Submit Handoff
      </SatinButton>

      <div className="text-[#9FB3C8] text-xs text-center">
        Floor, Cage, Active Promotions, And Open Incidents Snapshots Are Captured Automatically
      </div>
    </div>
  );
}
