/**
 * Secondary Floor Calls Panels (Lazy-Loaded via next/dynamic ssr: false)
 *
 * Splits heavy non-initial UI out of pages/commander/floor-calls.js to keep
 * First Load JS lean:
 *  - mode="runner": Runner Dispatch Queue with live 4-step Chip Fill Handoff stepper
 *  - mode="history": Resolved Call History + SLA Analytics metrics + CSV Export
 *  - mode="new_call": New Floor Call modal body (Active Table Grid, Categories, Priority, Notes)
 *
 * Uses Satin primitives (SatinButton, SatinChip, SatinPanel) — zero raw flat buttons.
 */
import CommanderMetricCard from '../shared/CommanderMetricCard';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import {
  Bell, CheckCircle2, Clock, ArrowRight, X, Loader2, Download, Timer, BookOpen, Coins, UserCheck, AlertTriangle,
} from 'lucide-react';
import { floorCallCodeForLabel } from '../../../lib/commander/floorCallCategories';
import { downloadCsv } from '../../../lib/commander/reportExport';

const SLA_WARN_SEC = 180;
const SLA_CRIT_SEC = 300;

const FILL_STEPS = [
  { key: 'requested', label: 'Requested', nextStage: 'cage_counting', nextAction: 'Start Cage Count' },
  { key: 'cage_counting', label: 'Cage Counting', nextStage: 'runner_en_route', nextAction: 'Runner En Route' },
  { key: 'runner_en_route', label: 'Runner En Route', nextStage: 'delivered', nextAction: 'Confirm Delivered' },
  { key: 'delivered', label: 'Delivered', nextStage: null, nextAction: null },
];

function formatMoney(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) return '';
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
}

function formatCompactDuration(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(Number(seconds))) return '';
  const total = Math.max(0, Math.round(Number(seconds)));
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}m ${s < 10 ? '0' : ''}${s}s`;
}

function SecondaryFillStepper({
  call,
  busy,
  assignBusy = false,
  availableRunners = [],
  onAdvance,
  onAssignRunner,
}) {
  const fillStatus = call?.fill_status || { stage: 'requested' };
  const activeIdx = Math.max(0, FILL_STEPS.findIndex((s) => s.key === fillStatus.stage));
  const currentStep = FILL_STEPS[activeIdx] || FILL_STEPS[0];
  const isDelivered = fillStatus.stage === 'delivered';
  const currentRunnerId = fillStatus.runner_id || '';

  return (
    <SatinPanel depth="inset" style={{ marginTop: 10, padding: '10px 12px', borderRadius: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: '#F2F7FF', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Coins size={14} color="#F2F7FF" aria-hidden="true" />
          Chip Fill Handoff
          {fillStatus.amount ? ` · ${formatMoney(fillStatus.amount)}` : ''}
          {fillStatus.ticket_number ? ` · ${fillStatus.ticket_number}` : ''}
        </span>
        {fillStatus.runner_name && (
          <span style={{ fontSize: 12, color: '#BDD0E2', fontWeight: 600 }}>
            Runner: {fillStatus.runner_name}
          </span>
        )}
      </div>

      {!isDelivered && onAssignRunner && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
          <label
            htmlFor={`assign-runner-${call.id}`}
            style={{ fontSize: 12, fontWeight: 700, color: '#9FB3C8', display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap' }}
          >
            <UserCheck size={13} color="#F2F7FF" aria-hidden="true" />
            Assign Runner
          </label>
          <select
            id={`assign-runner-${call.id}`}
            aria-label={`Assign Runner For Table ${call.table_number}`}
            value={currentRunnerId}
            disabled={assignBusy || busy}
            onChange={(e) => {
              const selectedId = e.target.value;
              if (!selectedId) return;
              const match = availableRunners.find((r) => String(r.id) === String(selectedId));
              onAssignRunner(call, selectedId, match?.display_name || '');
            }}
            style={{
              flex: 1,
              minWidth: 170,
              minHeight: 44,
              padding: '8px 12px',
              borderRadius: 10,
              fontSize: 13,
              fontWeight: 600,
              background: '#040D18',
              color: '#F2F7FF',
              border: '1px solid #2A4560',
              outline: 'none',
            }}
          >
            <option value="">
              {fillStatus.runner_name ? `Current: ${fillStatus.runner_name}` : 'Select Runner...'}
            </option>
            {availableRunners.map((runner) => (
              <option key={runner.id} value={runner.id}>
                {runner.display_name}{runner.clocked_in ? ' (On Shift)' : ''}
              </option>
            ))}
          </select>
          {assignBusy && (
            <Loader2 size={16} color="#F2F7FF" style={{ animation: 'spin 1s linear infinite', flexShrink: 0 }} aria-hidden="true" />
          )}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6, marginBottom: currentStep.nextStage ? 8 : 0 }}>
        {FILL_STEPS.map((step, idx) => {
          const reached = idx <= activeIdx;
          const isCurrent = idx === activeIdx;
          return (
            <div
              key={step.key}
              style={{
                padding: '6px 6px',
                borderRadius: 8,
                textAlign: 'center',
                fontSize: 12,
                fontWeight: isCurrent ? 800 : 600,
                background: isCurrent ? 'rgba(16, 84, 174,0.22)' : reached ? 'rgba(16, 84, 174,0.10)' : '#040D18',
                color: isCurrent ? '#F2F7FF' : reached ? '#F2F7FF' : '#9FB3C8',
                border: `1px solid ${isCurrent ? '#1054AE' : reached ? '#1054AE' : '#2A4560'}`,
              }}
            >
              {step.label}
            </div>
          );
        })}
      </div>

      {currentStep.nextStage && onAdvance && (
        <SatinButton
          variant="primary"
          size="sm"
          disabled={busy || assignBusy}
          onClick={() => onAdvance(call, currentStep.nextStage)}
          style={{ width: '100%', minHeight: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontSize: 13, fontWeight: 700 }}
        >
          {busy ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <ArrowRight size={14} />}
          {currentStep.nextAction}
        </SatinButton>
      )}
    </SatinPanel>
  );
}

export default function FloorCallsSecondaryPanels(props) {
  const { mode } = props;

  if (mode === 'runner') {
    const {
      runnerCalls = [],
      runnerWorkload = [],
      availableRunners = [],
      runnerSlaMinutes = 5,
      staff,
      now,
      actionLoadingId,
      fillLoadingId,
      assignLoadingId,
      priorityConfig,
      statusConfig,
      reasonCfg,
      elapsedSeconds,
      formatElapsed,
      getResponderDisplay,
      onUpdateCall,
      onMarkDelivered,
      onCancelCall,
      onAdvanceFill,
      onAssignRunner,
    } = props;

    const slaMinutes = Number.isInteger(Number(runnerSlaMinutes)) && Number(runnerSlaMinutes) >= 1
      ? Number(runnerSlaMinutes)
      : 5;
    const slaCritSec = slaMinutes * 60;
    const slaWarnSec = Math.max(60, Math.min(SLA_WARN_SEC, Math.floor(slaCritSec * 0.6)));

    const workloadStrip = Array.isArray(runnerWorkload) && runnerWorkload.length > 0 ? (
      <SatinPanel
        depth="inset"
        aria-label="Runner Workload Summary"
        style={{
          borderRadius: 12,
          padding: '10px 12px',
          marginBottom: 10,
          border: '1px solid #2A4560',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12, fontWeight: 800, color: '#F2F7FF', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
            Runner Workload Today
          </span>
          <span style={{ fontSize: 12, fontWeight: 600, color: '#9FB3C8' }}>
            SLA Target: {slaMinutes} Min
          </span>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {runnerWorkload.map((entry) => {
            const hasOverdue = Number(entry.overdue_count) > 0;
            const avgText = entry.avg_delivery_seconds != null ? formatCompactDuration(entry.avg_delivery_seconds) : '';
            return (
              <div
                key={entry.runner_id || entry.runner_name}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 10px',
                  borderRadius: 999,
                  fontSize: 12,
                  fontWeight: 700,
                  background: hasOverdue ? 'rgba(239,68,68,0.16)' : '#0A1829',
                  color: hasOverdue ? '#FCA5A5' : '#F2F7FF',
                  border: `1px solid ${hasOverdue ? 'rgba(239,68,68,0.55)' : entry.active_fills > 0 ? 'rgba(16,84,174,0.5)' : '#2A4560'}`,
                }}
              >
                {hasOverdue && <AlertTriangle size={13} color="#EF4444" aria-hidden="true" />}
                <span>
                  {entry.runner_name}: {entry.active_fills} Active
                  {avgText ? ` · Avg ${avgText}` : ''}
                  {entry.completed_today > 0 ? ` · ${entry.completed_today} Done` : ''}
                  {hasOverdue ? ` · ${entry.overdue_count} Overdue` : ''}
                </span>
              </div>
            );
          })}
        </div>
      </SatinPanel>
    ) : null;

    if (runnerCalls.length === 0) {
      return (
        <div>
          {workloadStrip}
          <div style={{ padding: '60px 0', textAlign: 'center' }}>
            <div style={{ width: 64, height: 64, borderRadius: 32, background: 'rgba(16,84,174,0.12)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px' }}>
              <CheckCircle2 size={28} color="#F2F7FF" />
            </div>
            <p style={{ fontSize: 18, fontWeight: 700, color: '#fff', margin: '0 0 4px' }}>Runner Queue Clear</p>
            <p style={{ fontSize: 13, color: '#9FB3C8', margin: 0 }}>No Pending Food, Chip Fill, Or Buy-In Orders</p>
          </div>
        </div>
      );
    }

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {workloadStrip}
        {runnerCalls.map((call) => {
          const pCfg = priorityConfig[call.priority] || priorityConfig.normal;
          const sCfg = statusConfig[call.status] || statusConfig.pending;
          const rCfg = reasonCfg(call.reason);
          const StatusIcon = sCfg.icon;
          const ReasonIcon = rCfg.icon;
          const waitSec = elapsedSeconds(call.fill_status?.created_at || call.created_at, now);
          const isSlaCrit = waitSec >= slaCritSec;
          const isSlaWarn = !isSlaCrit && waitSec >= slaWarnSec;
          const claimedByOther = call.responded_by && !(call.claimed_by_me ?? String(call.responded_by) === String(staff?.id || staff?.user_id || staff?.linked_user_id));
          const isBusy = actionLoadingId === call.id || Boolean(claimedByOther);
          const responderName = getResponderDisplay(call);

          return (
            <SatinPanel
              key={call.id}
              id={`floor-call-${call.id}`}
              tabIndex={-1}
              depth="raised"
              style={{
                borderRadius: 14,
                overflow: 'hidden',
                border: `1px solid ${isSlaCrit ? 'rgba(239,68,68,0.65)' : 'rgba(16, 84, 174,0.45)'}`,
              }}
            >
              <div style={{ padding: '14px 16px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 18, fontWeight: 800, color: '#fff' }}>Table {call.table_number}</span>
                    <span style={{
                      fontSize: 12, fontWeight: 700, padding: '3px 8px', borderRadius: 6,
                      background: pCfg.bg, color: pCfg.color, border: `1px solid ${pCfg.border}`,
                    }}>
                      {pCfg.label}
                    </span>
                    {isSlaCrit && (
                      <span style={{
                        fontSize: 12, fontWeight: 700, padding: '3px 8px', borderRadius: 6,
                        background: 'rgba(239,68,68,0.2)', color: '#EF4444', border: '1px solid rgba(239,68,68,0.5)',
                      }}>
                        SLA Over {slaMinutes}m
                      </span>
                    )}
                    {isSlaWarn && (
                      <span style={{
                        fontSize: 12, fontWeight: 700, padding: '3px 8px', borderRadius: 6,
                        background: 'rgba(16, 84, 174,0.16)', color: '#F2F7FF', border: '1px solid rgba(16, 84, 174,0.45)',
                      }}>
                        SLA Approaching
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Clock size={13} color={isSlaCrit ? '#EF4444' : isSlaWarn ? '#1054AE' : '#9FB3C8'} />
                    <span style={{ fontSize: 13, color: isSlaCrit ? '#EF4444' : isSlaWarn ? '#F2F7FF' : '#BDD0E2', fontWeight: 700 }}>
                      {formatElapsed(call.created_at, now)}
                    </span>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                  <div style={{
                    width: 28, height: 28, borderRadius: 8,
                    background: `${rCfg.color}18`, display: 'flex', alignItems: 'center', justifyContent: 'center',
                  }}>
                    <ReasonIcon size={14} color={rCfg.color} />
                  </div>
                  <span style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF' }}>
                    {rCfg.label}
                  </span>
                </div>
                {call.description && (
                  <p style={{ fontSize: 13, color: '#9FB3C8', margin: '0 0 6px', lineHeight: 1.4 }}>{call.description}</p>
                )}

                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 8, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <StatusIcon size={13} color={sCfg.color} />
                    <span style={{ fontSize: 12, color: sCfg.color, fontWeight: 700 }}>{sCfg.label}</span>
                  </div>
                  {call.called_by && (
                    <span style={{ fontSize: 12, color: '#9FB3C8' }}>By {call.called_by}</span>
                  )}
                  {responderName && (
                    <span style={{ fontSize: 12, color: '#F2F7FF', fontWeight: 600 }}>
                      Claimed By {responderName}{call.responded_at ? ` (${formatElapsed(call.responded_at, now)})` : ''}
                    </span>
                  )}
                </div>

                {(call.reason === 'chip_fill' || call.reason === 'buyin' || call.fill_status) && (
                  <SecondaryFillStepper
                    call={call}
                    busy={fillLoadingId === call.id}
                    assignBusy={assignLoadingId === call.id}
                    availableRunners={availableRunners}
                    onAdvance={onAdvanceFill}
                    onAssignRunner={onAssignRunner}
                  />
                )}
              </div>

              {/* Runner 1-Tap Action Row */}
              <div style={{ display: 'flex', gap: 8, padding: '10px 12px', borderTop: '1px solid #2A4560', flexWrap: 'wrap' }}>
                {call.status === 'pending' && (
                  <SatinButton
                    variant="secondary"
                    disabled={isBusy}
                    onClick={() => onUpdateCall(call.id, 'en_route')}
                    style={{ flex: 1, minHeight: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontSize: 13, fontWeight: 700 }}
                  >
                    <ArrowRight size={14} /> On My Way
                  </SatinButton>
                )}
                <SatinButton
                  variant="primary"
                  disabled={isBusy}
                  onClick={() => onMarkDelivered(call)}
                  style={{ flex: 2, minHeight: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontSize: 13, fontWeight: 700 }}
                >
                  {isBusy ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <CheckCircle2 size={15} />}
                  Mark Delivered
                </SatinButton>
                <SatinButton
                  variant="ghost"
                  disabled={isBusy}
                  onClick={() => onCancelCall(call)}
                  aria-label="Cancel Call"
                  style={{ minHeight: 44, padding: '0 14px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontSize: 13, fontWeight: 600 }}
                >
                  <X size={14} /> Cancel
                </SatinButton>
              </div>
            </SatinPanel>
          );
        })}
      </div>
    );
  }

  if (mode === 'history') {
    const {
      resolved = [],
      avgResponse = 0,
      now,
      reasonCfg,
      responseSeconds,
      formatDuration,
      formatElapsed,
      getResponderDisplay,
      onExportCsv,
    } = props;

    const resolvedOnly = resolved.filter((c) => c && c.status !== 'cancelled');
    const underThreeMin = resolvedOnly.filter((c) => responseSeconds(c) <= SLA_WARN_SEC).length;
    const breachedFiveMin = resolvedOnly.filter((c) => responseSeconds(c) >= SLA_CRIT_SEC).length;
    const slaPct = resolvedOnly.length > 0 ? Math.round((underThreeMin / resolvedOnly.length) * 100) : 100;

    const handleExportCsv = () => {
      if (typeof onExportCsv === 'function') {
        onExportCsv();
        return;
      }
      if (resolved.length === 0) return;
      downloadCsv({
        filename: 'floor-calls-history.csv',
        headers: ['Table', 'Reason', 'Priority', 'Status', 'Responder', 'Response Seconds', 'Resolution', 'Created At'],
        rows: resolved.map((c) => [
          c.table_number ?? '',
          reasonCfg(c.reason).label,
          c.priority || 'normal',
          c.status || 'resolved',
          getResponderDisplay(c) || 'Unassigned',
          responseSeconds(c),
          c.resolution || '',
          c.created_at || '',
        ]),
      });
    };

    return (
      <>
        {resolved.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginBottom: 12, alignItems: 'center' }}>
            <CommanderMetricCard label="Total Closed" value={resolved.length} color="#F2F7FF" className="basis-32 grow p-3 text-xl" />
            <CommanderMetricCard label="Avg Response" value={formatDuration(avgResponse)} color="#F2F7FF" className="basis-32 grow p-3 text-xl" />
            <CommanderMetricCard label="Under 3m SLA" value={`${slaPct}%`} color="#F2F7FF" className="basis-32 grow p-3 text-xl" />
            <CommanderMetricCard label="Over 5m SLA" value={breachedFiveMin} color={breachedFiveMin > 0 ? '#EF4444' : '#9FB3C8'} className="basis-32 grow p-3 text-xl" />
            <SatinButton
              variant="secondary"
              onClick={handleExportCsv}
              style={{
                marginLeft: 'auto', minHeight: 44, padding: '0 14px', borderRadius: 10,
                fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0,
              }}
            >
              <Download size={15} /> Export CSV
            </SatinButton>
          </div>
        )}

        {resolved.length === 0 ? (
          <p style={{ padding: '40px 0', textAlign: 'center', color: '#9FB3C8', fontSize: 14 }}>No Resolved Calls Today</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {resolved.map((call) => {
              const rCfg = reasonCfg(call.reason);
              const ReasonIcon = rCfg.icon;
              const isCancelled = call.status === 'cancelled';
              const responderName = getResponderDisplay(call);
              return (
                <SatinPanel
                  key={call.id}
                  id={`floor-call-${call.id}`}
                  tabIndex={-1}
                  depth="row"
                  style={{
                    display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px',
                    borderRadius: 12, opacity: 0.92,
                  }}
                >
                  <div style={{
                    width: 34, height: 34, borderRadius: 8,
                    background: isCancelled ? 'rgba(159,179,200,0.12)' : 'rgba(16, 84, 174,0.12)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                  }}>
                    {isCancelled ? <X size={16} color="#9FB3C8" /> : <CheckCircle2 size={16} color="#F2F7FF" />}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF' }}>Table {call.table_number}</span>
                      <ReasonIcon size={13} color={rCfg.color} />
                      <span style={{ fontSize: 12, color: rCfg.color, fontWeight: 600 }}>{rCfg.label}</span>
                      {responderName && (
                        <span style={{ fontSize: 12, color: '#F2F7FF' }}>· {responderName}</span>
                      )}
                      {call.fill_status?.stage && (
                        <span style={{ fontSize: 12, color: '#F2F7FF', fontWeight: 600 }}>
                          · {FILL_STEPS.find((s) => s.key === call.fill_status.stage)?.label || 'Fill Linked'}
                        </span>
                      )}
                    </div>
                    {call.resolution && (
                      <p style={{ fontSize: 13, color: '#9FB3C8', margin: '2px 0 0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {call.resolution}
                      </p>
                    )}
                  </div>
                  <div style={{ textAlign: 'right', flexShrink: 0 }}>
                    {responseSeconds(call) > 0 && (
                      <span style={{ fontSize: 12, fontWeight: 700, color: '#F2F7FF', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 4 }}>
                        <Timer size={12} /> {formatDuration(responseSeconds(call))}
                      </span>
                    )}
                    <span style={{ fontSize: 12, color: '#9FB3C8' }}>
                      {formatElapsed(call.responded_at || call.created_at, now)}
                    </span>
                  </div>
                </SatinPanel>
              );
            })}
          </div>
        )}
      </>
    );
  }

  if (mode === 'new_call') {
    const {
      pickerTables = [],
      roomCategories = [],
      priorityConfig = {},
      reasonCfg,
      newTable,
      setNewTable,
      newReason,
      setNewReason,
      newPriority,
      setNewPriority,
      newDesc,
      setNewDesc,
      submitting,
      onClose,
      onCreateCall,
      onOpenRulebook,
    } = props;

    return (
      <>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <h3 style={{ fontSize: 18, fontWeight: 800, color: '#fff', margin: 0 }}>New Floor Call</h3>
          <SatinButton
            variant="ghost"
            onClick={onClose}
            aria-label="Close"
            style={{ width: 44, height: 44, padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          >
            <X size={18} color="#BDD0E2" />
          </SatinButton>
        </div>

        {pickerTables.length > 0 && (
          <div style={{ marginBottom: 12 }}>
            <label style={labelStyle}>Tap Active Table</label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6, maxHeight: 160, overflowY: 'auto' }}>
              {pickerTables.map((t) => {
                const selected = String(newTable) === String(t.table_number);
                return (
                  <SatinChip
                    key={t.id || t.table_number}
                    selected={selected}
                    onClick={() => setNewTable(String(t.table_number))}
                    style={{ minHeight: 44, fontSize: 13, fontWeight: 700, justifyContent: 'center' }}
                  >
                    T{t.table_number}
                  </SatinChip>
                );
              })}
            </div>
          </div>
        )}

        <label style={labelStyle}>Table Number</label>
        <input
          type="number"
          min="1"
          value={newTable}
          onChange={(e) => setNewTable(e.target.value)}
          placeholder="Enter Table Number"
          style={inputStyle}
        />

        <label style={{ ...labelStyle, marginTop: 14 }}>Reason</label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, marginBottom: 8 }}>
          {roomCategories.map((label) => [floorCallCodeForLabel(label), { ...reasonCfg(floorCallCodeForLabel(label)), label }]).map(([key, cfg]) => {
            const Icon = cfg.icon;
            return (
              <SatinButton
                key={key}
                variant={newReason === key ? 'primary' : 'secondary'}
                pressed={newReason === key}
                onClick={() => setNewReason(key)}
                style={{
                  minHeight: 54, padding: '8px 6px', borderRadius: 10, fontSize: 12, fontWeight: 600,
                  display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4,
                }}
              >
                <Icon size={16} />
                {cfg.label}
              </SatinButton>
            );
          })}
        </div>

        <label style={{ ...labelStyle, marginTop: 8 }}>Priority</label>
        <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
          {Object.entries(priorityConfig).map(([key, cfg]) => (
            <SatinChip
              key={key}
              selected={newPriority === key}
              tone={key === 'urgent' ? 'danger' : 'default'}
              onClick={() => setNewPriority(key)}
              style={{ flex: 1, minHeight: 44, justifyContent: 'center', fontSize: 12, fontWeight: 700 }}
            >
              {cfg.label}
            </SatinChip>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 8, marginBottom: 6 }}>
          <label style={{ ...labelStyle, marginBottom: 0 }}>Notes (Optional)</label>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={onOpenRulebook}
            style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}
          >
            <BookOpen size={13} /> Cite TDA Rule
          </SatinButton>
        </div>
        <textarea
          value={newDesc}
          onChange={(e) => setNewDesc(e.target.value)}
          placeholder="Additional Details..."
          rows={2}
          style={{ ...inputStyle, resize: 'none', fontFamily: 'Inter, system-ui, sans-serif' }}
        />

        <SatinButton
          variant="primary"
          size="lg"
          onClick={onCreateCall}
          disabled={!newTable || submitting}
          style={{
            width: '100%', minHeight: 48, borderRadius: 12, fontSize: 15, fontWeight: 700,
            marginTop: 14, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
          }}
        >
          {submitting ? <Loader2 size={18} style={{ animation: 'spin 1s linear infinite' }} /> : <Bell size={18} />}
          {submitting ? 'Creating...' : 'Create Floor Call'}
        </SatinButton>
      </>
    );
  }

  return null;
}

const labelStyle = {
  display: 'block', fontSize: 12, fontWeight: 700, color: '#9FB3C8',
  textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 6,
};

const inputStyle = {
  width: '100%', minHeight: 44, padding: '10px 14px', borderRadius: 10, fontSize: 14,
  background: '#040D18', color: '#F2F7FF', border: '1px solid #2A4560',
  outline: 'none', boxSizing: 'border-box',
};
