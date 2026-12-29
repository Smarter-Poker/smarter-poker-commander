/**
 * Tournament Director Wave 2 Operations Drawer
 * Lazy-loaded via next/dynamic({ ssr: false }) from pages/commander/td/[tournamentId]/clock.js.
 *
 * Tabs:
 *  - Readiness: Pre-event room readiness checks (PA TVs, tablets, blind structure, payouts)
 *  - TV Audio: Primary/failover PA health, autoplay lock alerts, clock drift, per-TV volume/mute/test chime
 *  - Room Controls: Two-step confirmed Pause All, Resume All, and Sync Break Across Room
 *  - Audit Log: Timestamped clock mutation log with CSV export and printable sheet
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Download,
  Loader2,
  Pause,
  Play,
  Printer,
  Radio,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Volume2,
  VolumeX,
  X,
  XCircle,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, asObject } from '../../../lib/commander/apiShape';
import { csvSafeCell } from '../../../lib/commander/csvSafe';

const TABS = [
  { id: 'readiness', label: 'Readiness', icon: ShieldCheck },
  { id: 'tv_audio', label: 'TV Audio', icon: Volume2 },
  { id: 'room_controls', label: 'Room Controls', icon: Sliders },
  { id: 'audit_log', label: 'Audit Log', icon: ClipboardList },
];

const DEFAULT_CHECK_META = [
  { key: 'primary_pa_tv', label: 'Primary PA TV' },
  { key: 'failover_pa_tv', label: 'Failover PA TV' },
  { key: 'table_tablets', label: 'Table Tablets' },
  { key: 'blind_structure', label: 'Blind Structure' },
  { key: 'payout_template', label: 'Payout Template' },
];

function normalizeCheckStatus(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (['ok', 'pass', 'passed', 'ready', 'green', 'healthy'].includes(s)) return 'pass';
  if (['warn', 'warning', 'amber', 'degraded', 'partial'].includes(s)) return 'warn';
  return 'fail';
}

function statusBadgeStyle(status) {
  if (status === 'pass') {
    return {
      bg: 'rgba(16, 84, 174, 0.16)',
      border: 'rgba(16, 84, 174, 0.55)',
      color: '#1054AE',
      label: 'Ready',
      Icon: CheckCircle2,
    };
  }
  if (status === 'warn') {
    return {
      bg: 'rgba(16, 84, 174, 0.16)',
      border: 'rgba(16, 84, 174, 0.55)',
      color: '#1054AE',
      label: 'Warning',
      Icon: AlertTriangle,
    };
  }
  return {
    bg: 'rgba(239, 68, 68, 0.16)',
    border: 'rgba(239, 68, 68, 0.55)',
    color: '#FCA5A5',
    label: 'Attention',
    Icon: XCircle,
  };
}

export function escapeCsvCell(val) {
  return csvSafeCell(val);
}

export function buildTdClockAuditCsv(entries = []) {
  const headers = ['Timestamp', 'Action', 'Actor', 'Level', 'Reason', 'Skew Ms'];
  const list = Array.isArray(entries) ? entries : [];
  const rows = list.map((entry) => [
    entry?.at || '',
    entry?.action || '',
    entry?.actor_name || '',
    entry?.level ?? '',
    entry?.reason || '',
    entry?.skew_ms ?? '',
  ]);
  return [headers, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\n');
}

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatAuditTimestamp(raw) {
  if (!raw) return '-';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return String(raw);
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
}

export default function TdWave2OperationsDrawer({
  open,
  onClose,
  tournamentId,
  tournamentName = 'Tournament',
  clockAuditLog = [],
  onRefreshClock,
}) {
  const [activeTab, setActiveTab] = useState('readiness');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [readinessData, setReadinessData] = useState(null);
  const [tvDrafts, setTvDrafts] = useState({});
  const [tvBusyId, setTvBusyId] = useState('');
  const [pendingRoomAction, setPendingRoomAction] = useState('');
  const [roomActionBusy, setRoomActionBusy] = useState('');

  const fetchReadiness = useCallback(async () => {
    if (!tournamentId) return;
    setLoading(true);
    setError('');
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/readiness`);
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Unable To Load Room Readiness.');
        setError(msg);
        return;
      }
      const d = apiData(json);
      setReadinessData(d);
      const paHealth = asObject(d.paHealth || d.pa_health);
      const list = asArray(paHealth.tvList || paHealth.tv_list || d.tvList);
      const nextDrafts = {};
      for (const tv of list) {
        const id = tv?.device_id || tv?.id;
        if (!id) continue;
        const volRaw = tv.pa_volume ?? tv.volume ?? tv.config?.pa_volume ?? 100;
        const numVol = Number(volRaw);
        const pct = Number.isFinite(numVol)
          ? (numVol > 0 && numVol <= 1 ? Math.round(numVol * 100) : Math.max(0, Math.min(100, Math.round(numVol))))
          : 100;
        nextDrafts[id] = {
          pa_volume: pct,
          pa_muted: Boolean(tv.pa_muted ?? tv.muted ?? tv.config?.pa_muted),
        };
      }
      setTvDrafts(nextDrafts);
    } catch {
      setError('Network Error Loading Room Readiness.');
    } finally {
      setLoading(false);
    }
  }, [tournamentId]);

  useEffect(() => {
    if (!open) {
      setPendingRoomAction('');
      setNotice('');
      return;
    }
    fetchReadiness();
  }, [open, fetchReadiness]);

  const normalizedChecks = useMemo(() => {
    const rawChecks = readinessData?.checks;
    if (Array.isArray(rawChecks) && rawChecks.length > 0) {
      return rawChecks.map((item) => {
        const key = String(item?.key || item?.id || '').trim();
        const fallback = DEFAULT_CHECK_META.find((m) => m.key === key);
        return {
          key: key || String(item?.label || 'check'),
          label: item?.label || fallback?.label || key,
          status: normalizeCheckStatus(item?.status ?? (item?.ok ? 'pass' : 'fail')),
          detail: item?.detail || item?.message || '',
        };
      });
    }
    const objChecks = asObject(rawChecks);
    return DEFAULT_CHECK_META.map((meta) => {
      const entry = objChecks[meta.key];
      if (!entry) {
        return {
          key: meta.key,
          label: meta.label,
          status: readinessData ? 'warn' : 'warn',
          detail: readinessData ? 'Not Reported' : 'Pending Check',
        };
      }
      return {
        key: meta.key,
        label: entry.label || meta.label,
        status: normalizeCheckStatus(entry.status ?? (entry.ok ? 'pass' : 'fail')),
        detail: entry.detail || entry.message || '',
      };
    });
  }, [readinessData]);

  const paHealth = useMemo(() => {
    const src = asObject(readinessData?.paHealth || readinessData?.pa_health);
    const tvList = asArray(src.tvList || src.tv_list || readinessData?.tvList);
    const audioBlockedCount = tvList.filter((tv) => Boolean(tv?.audio_blocked)).length;
    const maxDriftMs = tvList.reduce((max, tv) => {
      const val = Math.abs(Number(tv?.drift_ms ?? 0));
      return Number.isFinite(val) ? Math.max(max, val) : max;
    }, Number.isFinite(Number(src.max_drift_ms ?? src.maxDriftMs)) ? Math.abs(Number(src.max_drift_ms ?? src.maxDriftMs)) : 0);
    return {
      primaryTvName: src.primaryDeviceName || src.primary_pa_tv_name || src.primaryTvName || src.primary_pa_tv || null,
      failoverActive: Boolean(src.failoverActive ?? src.failover_active),
      audioBlockedAny: Boolean(src.audioBlocked ?? src.audio_blocked) || audioBlockedCount > 0,
      audioBlockedCount,
      maxDriftMs: Math.round(maxDriftMs),
      tvList,
    };
  }, [readinessData]);

  const auditEntries = useMemo(() => {
    const fromProp = asArray(clockAuditLog);
    const fromReadiness = asArray(readinessData?.clockAuditLog || readinessData?.audit_log);
    const list = fromProp.length > 0 ? fromProp : fromReadiness;
    return list.slice(0, 100);
  }, [clockAuditLog, readinessData]);

  const handleUpdateTvAudio = async (tv, patch) => {
    const deviceId = tv?.device_id || tv?.id;
    if (!deviceId || tvBusyId) return;
    const current = tvDrafts[deviceId] || { pa_volume: 100, pa_muted: false };
    const nextState = {
      pa_volume: patch.pa_volume !== undefined ? patch.pa_volume : current.pa_volume,
      pa_muted: patch.pa_muted !== undefined ? patch.pa_muted : current.pa_muted,
    };
    setTvDrafts((prev) => ({ ...prev, [deviceId]: nextState }));
    setTvBusyId(deviceId);
    setError('');
    setNotice('');
    try {
      const payload = {
        pa_volume: nextState.pa_volume,
        pa_muted: nextState.pa_muted,
        ...(patch.trigger_test_chime ? { trigger_test_chime: true } : {}),
      };
      const res = await commanderFetch(`/api/commander/displays/${encodeURIComponent(deviceId)}/config`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Failed To Update TV Audio Settings.');
        setError(msg);
        return;
      }
      apiData(json);
      setNotice(
        patch.trigger_test_chime
          ? `Test Chime Triggered On ${tv.device_name || deviceId}.`
          : `Updated Audio For ${tv.device_name || deviceId}.`
      );
    } catch {
      setError('Network Error Updating TV Audio Settings.');
    } finally {
      setTvBusyId('');
    }
  };

  const handleRoomControlClick = async (actionKey, payload, successLabel) => {
    if (roomActionBusy) return;
    if (pendingRoomAction !== actionKey) {
      setPendingRoomAction(actionKey);
      setNotice('');
      setError('');
      return;
    }
    setRoomActionBusy(actionKey);
    setError('');
    setNotice('');
    try {
      const res = await commanderFetch('/api/commander/tournaments/pause-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Room-Wide Clock Action Failed.');
        setError(msg);
        return;
      }
      const d = apiData(json);
      const affected = Number(d?.updatedCount) || 0;
      setNotice(
        affected > 0
          ? `${successLabel} (${affected} Tournament${affected === 1 ? '' : 's'} Updated).`
          : 'No Tournament Needed This Change.'
      );
      setPendingRoomAction('');
      onRefreshClock?.();
    } catch {
      setError('Network Error Executing Room-Wide Clock Action.');
    } finally {
      setRoomActionBusy('');
    }
  };

  const handleExportAuditCsv = () => {
    if (typeof window === 'undefined' || auditEntries.length === 0) return;
    const csv = buildTdClockAuditCsv(auditEntries);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `clock-audit-${tournamentId || 'tournament'}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setNotice('Audit Log CSV Downloaded.');
  };

  const handlePrintAuditLog = () => {
    if (typeof window === 'undefined') return;
    const win = window.open('', '_blank', 'width=820,height=640');
    if (!win) {
      window.print?.();
      return;
    }
    const rowsHtml = auditEntries.map((entry) => `
      <tr>
        <td>${escapeHtml(formatAuditTimestamp(entry?.at))}</td>
        <td>${escapeHtml(entry?.action || '-')}</td>
        <td>${escapeHtml(entry?.actor_name || '-')}</td>
        <td>${escapeHtml(entry?.level ?? '-')}</td>
        <td>${escapeHtml(entry?.reason || '-')}</td>
        <td>${escapeHtml(entry?.skew_ms != null ? `${entry.skew_ms} ms` : '-')}</td>
      </tr>
    `).join('');
    win.document.write(`
      <!doctype html>
      <html>
        <head>
          <title>Clock Audit Log - ${escapeHtml(tournamentName)}</title>
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 24px; color: #111; }
            h1 { font-size: 18px; margin: 0 0 12px; }
            table { width: 100%; border-collapse: collapse; font-size: 12px; }
            th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; }
            th { background: #f1f5f9; }
          </style>
        </head>
        <body>
          <h1>Clock Audit Log: ${escapeHtml(tournamentName)}</h1>
          <table>
            <thead>
              <tr><th>Time</th><th>Action</th><th>Actor</th><th>Level</th><th>Reason</th><th>Skew</th></tr>
            </thead>
            <tbody>${rowsHtml || '<tr><td colspan="6">No Audit Entries Recorded.</td></tr>'}</tbody>
          </table>
        </body>
      </html>
    `);
    win.document.close();
    win.focus();
    win.print();
  };

  return (
    <SatinDialog
      id="td-wave2-operations-drawer"
      open={Boolean(open)}
      onDismiss={onClose}
      labelledBy="td-wave2-ops-title"
      className="items-end sm:items-center"
      sheetClassName="w-full max-w-2xl max-h-[88vh] flex flex-col overflow-hidden"
    >
      {/* Header */}
      <div className="px-5 py-4 border-b border-[#2A4560] flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 id="td-wave2-ops-title" className="text-base font-bold text-[#F2F7FF] truncate">
            Room Operations &amp; Readiness
          </h2>
          <p className="text-xs text-[#9FB3C8] truncate">{tournamentName}</p>
        </div>
        <SatinButton
          variant="ghost"
          size="sm"
          aria-label="Close Room Operations Drawer"
          onClick={onClose}
          className="min-h-[44px] sm:min-h-[38px] min-w-[38px] p-1.5"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </SatinButton>
      </div>

      {/* Tabs */}
      <div className="px-5 py-2.5 border-b border-[#2A4560] flex flex-wrap gap-2" role="tablist" aria-label="Room Operations Tabs">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const selected = activeTab === tab.id;
          return (
            <SatinChip
              key={tab.id}
              selected={selected}
              role="tab"
              aria-selected={selected}
              data-testid={`td-ops-tab-${tab.id}`}
              onClick={() => {
                setActiveTab(tab.id);
                setPendingRoomAction('');
              }}
              className="px-3 py-1.5 text-xs font-bold inline-flex items-center gap-1.5"
            >
              <Icon className="w-3.5 h-3.5" aria-hidden="true" />
              {tab.label}
            </SatinChip>
          );
        })}
      </div>

      {/* Feedback Banner */}
      {(error || notice) && (
        <div className="px-5 pt-3">
          <div
            role={error ? 'alert' : 'status'}
            className="px-3 py-2 rounded-lg text-xs font-semibold border"
            style={error
              ? { background: 'rgba(239, 68, 68, 0.14)', borderColor: 'rgba(239, 68, 68, 0.5)', color: '#FCA5A5' }
              : { background: 'rgba(16, 84, 174, 0.2)', borderColor: 'rgba(16, 84, 174, 0.6)', color: '#F2F7FF' }}
          >
            {error || notice}
          </div>
        </div>
      )}

      {/* Body */}
      <div className="p-5 overflow-y-auto flex-1 space-y-4">
        {activeTab === 'readiness' && (
          <div className="space-y-3" data-testid="td-ops-panel-readiness">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <p className="text-xs text-[#BDD0E2]">
                Verify Room PA TVs, Table Tablets, Blind Structure, And Payout Template Before Starting Play.
              </p>
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={loading}
                data-testid="td-run-readiness-btn"
                onClick={fetchReadiness}
                className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-bold inline-flex items-center gap-1.5"
              >
                {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                Run Readiness Check
              </SatinButton>
            </div>
            <div className="space-y-2">
              {normalizedChecks.map((check) => {
                const badge = statusBadgeStyle(check.status);
                const BadgeIcon = badge.Icon;
                return (
                  <div
                    key={check.key}
                    data-testid={`td-readiness-check-${check.key}`}
                    className="p-3 rounded-xl bg-[#040D18] border border-[#2A4560] flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-[#F2F7FF]">{check.label}</div>
                      {check.detail && (
                        <div className="text-xs text-[#9FB3C8] mt-0.5">{check.detail}</div>
                      )}
                    </div>
                    <span
                      className="px-2.5 py-1 rounded-full text-xs font-bold inline-flex items-center gap-1 shrink-0 border"
                      style={{ background: badge.bg, borderColor: badge.border, color: badge.color }}
                    >
                      <BadgeIcon className="w-3.5 h-3.5" aria-hidden="true" />
                      {badge.label}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {activeTab === 'tv_audio' && (
          <div className="space-y-3" data-testid="td-ops-panel-tv-audio">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-[#1054AE]/20 border border-[#1054AE]/60 text-[#F2F7FF] inline-flex items-center gap-1.5">
                <Radio className="w-3.5 h-3.5" aria-hidden="true" />
                Primary PA TV: {paHealth.primaryTvName || 'Not Assigned'}
              </span>
              {paHealth.failoverActive && (
                <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-[#1054AE]/20 border border-[#1054AE]/60 text-[#F2F7FF] inline-flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                  Failover Active
                </span>
              )}
              <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-[#040D18] border border-[#445E77] text-[#BDD0E2]">
                Max Clock Drift: {paHealth.maxDriftMs} ms
              </span>
            </div>

            {paHealth.audioBlockedAny && (
              <div
                role="alert"
                className="p-3 rounded-xl bg-[#DC2626]/15 border border-[#EF4444]/60 flex items-center gap-2.5 text-xs font-bold text-[#FCA5A5]"
              >
                <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>
                  Audio Blocked On {paHealth.audioBlockedCount || 1} Room TV{paHealth.audioBlockedCount === 1 ? '' : 's'}. Tap The TV Unlock Banner To Arm Speakers.
                </span>
              </div>
            )}

            {paHealth.tvList.length === 0 ? (
              <div className="p-4 rounded-xl bg-[#040D18] border border-[#2A4560] text-xs text-[#9FB3C8] text-center">
                No Paired Room TVs Reported Yet. Run Readiness Check To Refresh.
              </div>
            ) : (
              <div className="space-y-2.5">
                {paHealth.tvList.map((tv) => {
                  const id = tv?.device_id || tv?.id;
                  const draft = tvDrafts[id] || { pa_volume: 100, pa_muted: false };
                  const busy = tvBusyId === id;
                  return (
                    <div
                      key={id}
                      data-testid={`td-tv-audio-row-${id}`}
                      className="p-3 rounded-xl bg-[#040D18] border border-[#2A4560] space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-bold text-[#F2F7FF]">
                            {tv.device_name || tv.name || id}
                          </span>
                          {(tv.primary_audio || tv.is_primary_pa) && (
                            <span className="px-2 py-0.5 rounded bg-[#1054AE]/25 border border-[#1054AE]/60 text-[10px] font-bold text-[#F2F7FF] uppercase">
                              Primary PA
                            </span>
                          )}
                          {tv.audio_blocked && (
                            <span className="px-2 py-0.5 rounded bg-[#DC2626]/20 border border-[#EF4444]/60 text-[10px] font-bold text-[#FCA5A5] uppercase">
                              Audio Blocked
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] font-mono text-[#9FB3C8]">
                          Drift: {Math.round(Number(tv.drift_ms || 0))} ms
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5">
                        <label className="flex-1 min-w-[160px] flex items-center gap-2 text-xs text-[#BDD0E2]">
                          <span className="w-16 shrink-0 font-semibold">Vol {draft.pa_volume}%</span>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={draft.pa_volume}
                            disabled={busy}
                            aria-label={`Volume For ${tv.device_name || id}`}
                            onChange={(e) => {
                              const nextVol = Number(e.target.value);
                              setTvDrafts((prev) => ({
                                ...prev,
                                [id]: { ...draft, pa_volume: nextVol },
                              }));
                            }}
                            onMouseUp={(e) => handleUpdateTvAudio(tv, { pa_volume: Number(e.currentTarget.value) })}
                            onTouchEnd={(e) => handleUpdateTvAudio(tv, { pa_volume: Number(e.currentTarget.value) })}
                            onKeyUp={(e) => handleUpdateTvAudio(tv, { pa_volume: Number(e.currentTarget.value) })}
                            className="flex-1 accent-[#1054AE]"
                          />
                        </label>
                        <SatinButton
                          variant={draft.pa_muted ? 'danger' : 'secondary'}
                          size="sm"
                          disabled={busy}
                          onClick={() => handleUpdateTvAudio(tv, { pa_muted: !draft.pa_muted })}
                          className="min-h-[44px] sm:min-h-[34px] px-2.5 text-xs font-bold inline-flex items-center gap-1"
                        >
                          {draft.pa_muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                          {draft.pa_muted ? 'Unmute' : 'Mute'}
                        </SatinButton>
                        <SatinButton
                          variant="primary"
                          size="sm"
                          disabled={busy}
                          onClick={() => handleUpdateTvAudio(tv, { trigger_test_chime: true })}
                          className="min-h-[44px] sm:min-h-[34px] px-2.5 text-xs font-bold"
                        >
                          {busy ? 'Sending...' : 'Test Chime'}
                        </SatinButton>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {activeTab === 'room_controls' && (
          <div className="space-y-3" data-testid="td-ops-panel-room-controls">
            <p className="text-xs text-[#BDD0E2]">
              Room-Wide Controls Affect Every Active Tournament Clock In The Venue. Click Twice To Confirm Any Action.
            </p>
            <div className="grid grid-cols-1 gap-2.5">
              {[
                {
                  key: 'pause_all',
                  label: 'Pause All Running Clocks',
                  confirmLabel: 'Confirm Pause All Running Clocks',
                  variant: 'danger',
                  Icon: Pause,
                  payload: { action: 'pause_all', reason: 'Room-Wide TD Pause' },
                  successLabel: 'All Running Clocks Paused',
                },
                {
                  key: 'resume_all',
                  label: 'Resume All Paused Clocks',
                  confirmLabel: 'Confirm Resume All Paused Clocks',
                  variant: 'primary',
                  Icon: Play,
                  payload: { action: 'resume_all' },
                  successLabel: 'All Paused Clocks Resumed',
                },
                {
                  key: 'sync_break',
                  label: 'Sync Break Across Room',
                  confirmLabel: 'Confirm Sync Break Across Room',
                  variant: 'secondary',
                  Icon: RefreshCw,
                  payload: { action: 'sync_break', tournament_id: tournamentId },
                  successLabel: 'Room Break Synchronized',
                },
              ].map((ctrl) => {
                const Icon = ctrl.Icon;
                const armed = pendingRoomAction === ctrl.key;
                const busy = roomActionBusy === ctrl.key;
                return (
                  <div
                    key={ctrl.key}
                    className="p-3 rounded-xl bg-[#040D18] border border-[#2A4560] flex items-center justify-between gap-3 flex-wrap"
                  >
                    <SatinButton
                      variant={armed ? 'danger' : ctrl.variant}
                      size="md"
                      disabled={Boolean(roomActionBusy)}
                      data-testid={`td-room-ctrl-${ctrl.key}`}
                      onClick={() => handleRoomControlClick(ctrl.key, ctrl.payload, ctrl.successLabel)}
                      className="flex-1 min-h-[44px] sm:min-h-[42px] text-xs font-bold inline-flex items-center justify-center gap-2"
                    >
                      {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Icon className="w-4 h-4" />}
                      {busy ? 'Executing...' : (armed ? ctrl.confirmLabel : ctrl.label)}
                    </SatinButton>
                    {armed && !busy && (
                      <SatinButton
                        variant="ghost"
                        size="sm"
                        onClick={() => setPendingRoomAction('')}
                        className="min-h-[44px] sm:min-h-[38px] px-3 text-xs font-semibold"
                      >
                        Cancel
                      </SatinButton>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {activeTab === 'audit_log' && (
          <div className="space-y-3" data-testid="td-ops-panel-audit-log">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs font-semibold text-[#BDD0E2]">
                {auditEntries.length} Clock Event{auditEntries.length === 1 ? '' : 's'} Recorded
              </span>
              <div className="flex items-center gap-2">
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={auditEntries.length === 0}
                  data-testid="td-audit-export-csv-btn"
                  onClick={handleExportAuditCsv}
                  className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-bold inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  Export Audit CSV
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  data-testid="td-audit-print-btn"
                  onClick={handlePrintAuditLog}
                  className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-bold inline-flex items-center gap-1.5"
                >
                  <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                  Print Audit Log
                </SatinButton>
              </div>
            </div>

            {auditEntries.length === 0 ? (
              <div className="p-4 rounded-xl bg-[#040D18] border border-[#2A4560] text-xs text-[#9FB3C8] text-center">
                No Clock Audit Entries Recorded Yet.
              </div>
            ) : (
              <div className="space-y-1.5 max-h-[46vh] overflow-y-auto pr-1">
                {auditEntries.map((entry, idx) => (
                  <div
                    key={`${entry?.at || 'row'}-${entry?.action || idx}-${idx}`}
                    className="p-2.5 rounded-lg bg-[#040D18] border border-[#2A4560] flex items-start justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-[#F2F7FF]">
                        {entry?.action || 'Clock Update'}
                        {entry?.level != null ? ` · Level ${entry.level}` : ''}
                      </div>
                      <div className="text-[#9FB3C8] mt-0.5">
                        {entry?.actor_name || 'Tournament Director'}
                        {entry?.reason ? ` · ${entry.reason}` : ''}
                        {entry?.skew_ms != null ? ` · Skew ${entry.skew_ms} ms` : ''}
                      </div>
                    </div>
                    <span className="font-mono text-[11px] text-[#BDD0E2] shrink-0">
                      {formatAuditTimestamp(entry?.at)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </SatinDialog>
  );
}
