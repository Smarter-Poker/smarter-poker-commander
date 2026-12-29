/**
 * TabletFloorToolsBar
 *
 * Compact TableCaptain-grade floor power bar mounted inside `/commander/tablet/[tableNumber]`:
 *  - Live Low-Time & Away-Lock Escalation Strip (15m amber, 5m red, EXPIRED, 45m/60m away)
 *  - One-Tap "+1 Hr / +2 Hr Top-Up" directly from alert pills
 *  - One-Tap "Seat Change Button" & "Table Change" quick modal wired to `/api/commander/dealer/seat-change`
 *  - Hardware-agnostic USB-HID / Bluetooth RFID, NFC & Barcode Card Wedge Scanner indicator
 */
import { useState, useMemo, useEffect } from 'react';
import { AlertTriangle, ArrowLeftRight, Clock, CreditCard, PlusCircle, CheckCircle2 } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getStaffSession } from '../../../lib/commander/clientAuth';
import { deviceCredentialFetch, getDeviceCredential } from '../../../lib/commander/deviceCredentialClient';
import { apiError } from '../../../lib/commander/apiShape';
import { summarizeTableTimeAlerts } from '../../../lib/commander/timeAlertEngine';
import { useCardWedgeScanner } from '../../../lib/commander/useCardWedgeScanner';
import { SatinDialog } from '../shared/Satin';

export default function TabletFloorToolsBar({
  venueId,
  tableNumber,
  maxSeats = 9,
  sessions = [],
  scannerEnabled = true,
  onCardScanned,
  onSessionUpdated,
}) {
  const seatCount = Math.max(2, Math.min(12, Number(maxSeats) || 9));
  const seatNumbers = useMemo(
    () => Array.from({ length: seatCount }, (_, i) => i + 1),
    [seatCount]
  );

  const resolveFetch = () => {
    const hasDeviceCred = Boolean(getDeviceCredential(venueId, tableNumber));
    if (hasDeviceCred) {
      return deviceCredentialFetch(venueId, tableNumber, getStaffSession() ? commanderFetch : undefined);
    }
    return commanderFetch;
  };
  const [nowMs, setNowMs] = useState(null);
  const [hasStaffSession, setHasStaffSession] = useState(false);
  const [busyKey, setBusyKey] = useState(null);
  const [feedback, setFeedback] = useState('');
  const [changeModalOpen, setChangeModalOpen] = useState(false);
  const [selectedSessionId, setSelectedSessionId] = useState('');
  const [requestKind, setRequestKind] = useState('seat_change');
  const [seatPref, setSeatPref] = useState('any');

  useEffect(() => {
    const syncClientState = () => {
      setNowMs(Date.now());
      setHasStaffSession(Boolean(getStaffSession()));
    };
    syncClientState();
    const id = setInterval(syncClientState, 15000);
    const onStorage = (ev) => {
      if (!ev || !ev.key || ev.key === 'commander_staff') {
        setHasStaffSession(Boolean(getStaffSession()));
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      clearInterval(id);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const { lastScan } = useCardWedgeScanner({
    enabled: Boolean(scannerEnabled) && !changeModalOpen,
    onScan: (scan) => {
      setFeedback(`Card Scanned (${scan.kind.toUpperCase()}): ${scan.value}`);
      if (typeof onCardScanned === 'function') {
        onCardScanned(scan);
      }
    },
  });

  const summary = useMemo(
    () => (nowMs === null ? { total_attention: 0, alerts: [] } : summarizeTableTimeAlerts(sessions, nowMs)),
    [sessions, nowMs]
  );

  const handleQuickTopUp = async (sessionId, minutes) => {
    if (!sessionId || !hasStaffSession || !getStaffSession()) return;
    setBusyKey(`${sessionId}:${minutes}`);
    setFeedback('');
    try {
      const res = await commanderFetch(`/api/commander/dealer/sessions/${encodeURIComponent(sessionId)}/add-time`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ minutes }),
      });
      if (res.ok) {
        setFeedback(`Added +${minutes}m To Seat`);
        if (typeof onSessionUpdated === 'function') onSessionUpdated();
      } else {
        const j = await res.json().catch(() => null);
        setFeedback(apiError(j, 'Top-Up Failed'));
      }
    } catch {
      setFeedback('Connection Error - Top-Up Failed');
    } finally {
      setBusyKey(null);
    }
  };

  const getSessionId = (s) => String(s?.session_id || s?.id || '');

  const handleSubmitSeatChange = async () => {
    const sess = sessions.find((s) => getSessionId(s) && getSessionId(s) === String(selectedSessionId)) || sessions[0];
    if (!sess) return;
    setBusyKey('seat-change');
    setFeedback('');
    try {
      const fetcher = resolveFetch();
      const res = await fetcher('/api/commander/dealer/seat-change', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId || undefined,
          from_table: Number(tableNumber),
          from_seat: sess.seat_number ?? null,
          player_name: sess.player_name || `Seat ${sess.seat_number}`,
          player_id: sess.member_id || null,
          request_kind: requestKind,
          seat_preference: seatPref,
        }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        setFeedback(
          json.duplicate
            ? `${sess.player_name} Already On ${requestKind === 'seat_change' ? 'Seat' : 'Table'} Change Board`
            : `Queued ${sess.player_name} For ${requestKind === 'seat_change' ? 'Seat Change' : 'Table Change'}`
        );
        setChangeModalOpen(false);
      } else {
        setFeedback(apiError(json, 'Request Failed'));
      }
    } catch {
      setFeedback('Connection Error - Request Failed');
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="px-3 py-2 bg-[#16181D] border-b border-[#2D313A] flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-[#1E293B] text-[#F2F7FF] border border-[#1054AE]/30"
          title="USB/Bluetooth RFID, NFC & Barcode Wedge Reader Active"
        >
          <CreditCard className="w-3.5 h-3.5" />
          RFID / Card Wedge Ready
          {lastScan ? ` (${lastScan.value.slice(-6)})` : ''}
        </span>

        {summary.total_attention > 0 ? (
          summary.alerts.slice(0, 3).map((alert) => {
            const isCritical = alert.tier === 'expired' || alert.tier === 'critical_5m' || alert.tier === 'away_expired_60m';
            return (
              <div
                key={`${alert.session_id || alert.seat_number}`}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold border ${
                  isCritical
                    ? 'bg-[#EF4444]/20 text-[#FCA5A5] border-[#EF4444]/60 animate-pulse'
                    : 'bg-[#1054AE]/20 text-[#F2F7FF] border-[#1054AE]/50'
                }`}
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>
                  S{alert.seat_number ?? '?'}: {alert.label}
                </span>
                {hasStaffSession && alert.session_id && (alert.tier === 'expired' || alert.tier === 'critical_5m' || alert.tier === 'warn_15m') && (
                  <button
                    type="button"
                    disabled={busyKey === `${alert.session_id}:60`}
                    onClick={() => handleQuickTopUp(alert.session_id, 60)}
                    style={{ minHeight: 44, minWidth: 44 }}
                    className="ml-1 px-2.5 py-1 rounded bg-[#0C55C0] hover:bg-[#285681] text-xs font-bold text-white inline-flex items-center justify-center gap-0.5"
                  >
                    <PlusCircle className="w-3 h-3" />
                    +1h
                  </button>
                )}
              </div>
            );
          })
        ) : (
          <span className="inline-flex items-center gap-1 text-xs text-[#9CA3AF]">
            <Clock className="w-3.5 h-3.5 text-[#F2F7FF]" />
            All Active Seat Clocks Healthy
          </span>
        )}
      </div>

      <div className="flex items-center gap-2">
        {feedback && (
          <span className="inline-flex items-center gap-1 text-xs text-[#F2F7FF]">
            <CheckCircle2 className="w-3.5 h-3.5" />
            {feedback}
          </span>
        )}
        <button
          type="button"
          disabled={!sessions || sessions.length === 0}
          onClick={() => {
            const firstId = getSessionId(sessions[0]);
            if (firstId) setSelectedSessionId(firstId);
            setChangeModalOpen(true);
          }}
          style={{ minHeight: 44 }}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#0C55C0] hover:bg-[#166FE5] text-xs font-bold text-white disabled:opacity-40"
        >
          <ArrowLeftRight className="w-3.5 h-3.5" />
          Seat / Table Change
        </button>
      </div>

      {changeModalOpen && (
        <SatinDialog
          id="tablet-floor-tools-change"
          open={changeModalOpen}
          onDismiss={() => setChangeModalOpen(false)}
          label="Submit Seat Or Table Change"
          className="!items-center !justify-center !p-4 !z-50"
          sheetClassName="!w-full !max-w-sm !rounded-xl !p-4 space-y-3"
        >
            <h3 className="text-sm font-bold text-[#F2F7FF]">
              Table {tableNumber} - Seat / Table Change
            </h3>

            <div>
              <label className="block text-xs text-[#BDD0E2] mb-1">Seated Player</label>
              <select
                value={selectedSessionId}
                onChange={(e) => setSelectedSessionId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-[#F2F7FF]"
              >
                {sessions.map((s) => {
                  const sid = getSessionId(s);
                  return (
                    <option key={sid || s.seat_number} value={sid}>
                      Seat {s.seat_number ?? '?'} - {s.player_name || 'Player'}
                    </option>
                  );
                })}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setRequestKind('seat_change')}
                style={{ minHeight: 44 }}
                className={`py-2 rounded-lg text-xs font-bold border ${
                  requestKind === 'seat_change'
                    ? 'bg-[#0C55C0] text-white border-[#1054AE]'
                    : 'bg-[#040D18] text-[#BDD0E2] border-[#445E77]'
                }`}
              >
                Seat Change Button
              </button>
              <button
                type="button"
                onClick={() => setRequestKind('table_change')}
                style={{ minHeight: 44 }}
                className={`py-2 rounded-lg text-xs font-bold border ${
                  requestKind === 'table_change'
                    ? 'bg-[#0C55C0] text-white border-[#1054AE]'
                    : 'bg-[#040D18] text-[#BDD0E2] border-[#445E77]'
                }`}
              >
                Table Change List
              </button>
            </div>

            <div>
              <label className="block text-xs text-[#BDD0E2] mb-1">Seat Preference</label>
              <select
                value={seatPref}
                onChange={(e) => setSeatPref(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-[#F2F7FF]"
              >
                <option value="any">Any Open Seat</option>
                <option value="end_seats">End Seats (1 / {seatCount})</option>
                <option value="middle">Middle Seats</option>
                {seatNumbers.map((n) => (
                  <option key={n} value={String(n)}>Seat {n}</option>
                ))}
              </select>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setChangeModalOpen(false)}
                style={{ minHeight: 44, minWidth: 44 }}
                className="px-3 py-2 rounded-lg bg-[#132A42] text-xs font-semibold text-[#F2F7FF]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyKey === 'seat-change'}
                onClick={handleSubmitSeatChange}
                style={{ minHeight: 44 }}
                className="px-4 py-2 rounded-lg bg-[#0C55C0] hover:bg-[#285681] text-xs font-bold text-white disabled:opacity-50"
              >
                Send To Podium
              </button>
            </div>
        </SatinDialog>
      )}
    </div>
  );
}
