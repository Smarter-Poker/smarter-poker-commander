/**
 * Emergency Kill-Switch Panel (Phase 6 - P6-17)
 *
 * Owner / Manager security console to immediately revoke a staff member's
 * active sessions or lock all paired floor tablets across the venue.
 */
import React, { useState, useEffect, useCallback } from 'react';
import { ShieldOff, Lock, UserX, AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { SatinButton } from '../shared/Satin';

export default function EmergencyKillSwitchPanel({ venueId, disabled = false }) {
  const [staffList, setStaffList] = useState([]);
  const [selectedStaffId, setSelectedStaffId] = useState('');
  const [reason, setReason] = useState('');
  const [busyMode, setBusyMode] = useState('');
  const [confirmLockAll, setConfirmLockAll] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadStaff = useCallback(async () => {
    if (!venueId) return;
    try {
      const res = await commanderFetch(`/api/commander/staff?venue_id=${encodeURIComponent(venueId)}`);
      const json = await res.json().catch(() => null);
      const payload = apiData(json);
      const rows = Array.isArray(payload.staff)
        ? payload.staff
        : asArray(json?.data);
      setStaffList(rows);
    } catch {
      /* ignore non-fatal staff dropdown load error */
    }
  }, [venueId]);

  useEffect(() => {
    loadStaff();
  }, [loadStaff]);

  const executeKillSwitch = async (mode) => {
    if (disabled || busyMode || !venueId) return;
    if (mode === 'revoke_staff_sessions' && !selectedStaffId) {
      setError('Select A Staff Member First');
      return;
    }

    setBusyMode(mode);
    setError('');
    setNotice('');
    try {
      const res = await commanderFetch('/api/commander/admin/emergency-revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          mode,
          ...(mode === 'revoke_staff_sessions' ? { staff_id: selectedStaffId } : {}),
          reason: reason.trim() || 'Emergency Security Kill-Switch',
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setError(json?.error?.message || 'Emergency Revocation Failed');
        return;
      }
      const payload = apiData(json);
      if (mode === 'revoke_staff_sessions') {
        const who = payload.staff_name || selectedStaffId;
        setNotice(`Revoked All Active Sessions For ${who}`);
      } else {
        const ver = payload.device_credential_version;
        setNotice(`All Floor Tablets Locked (Credential Version ${ver || 'Rotated'}). Re-Pairing Required.`);
        setConfirmLockAll(false);
      }
    } catch {
      setError('Network Error Executing Emergency Kill-Switch');
    } finally {
      setBusyMode('');
    }
  };

  return (
    <section
      id="emergency-kill-switch"
      data-testid="emergency-kill-switch-panel"
      className="rounded-xl bg-[#0A1829] border border-[#EF4444]/70 overflow-hidden"
    >
      <div className="px-4 py-3 border-b border-[#EF4444]/50 bg-[#132A42] flex items-center gap-2">
        <ShieldOff className="w-4 h-4 text-[#FCA5A5]" aria-hidden="true" />
        <div>
          <h3 className="text-sm font-bold text-[#F2F7FF]">Emergency Security Kill-Switch</h3>
          <p className="text-xs text-[#BDD0E2]">
            Immediately Revoke A Staff Session Or Lock Every Paired Floor Tablet In This Room
          </p>
        </div>
      </div>

      <div className="p-4 space-y-4">
        {error && (
          <div role="alert" className="p-3 rounded-lg bg-[#132A42] border border-[#EF4444] text-xs font-semibold text-[#FCA5A5] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-[#FCA5A5]" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <div role="status" className="p-3 rounded-lg bg-[#132A42] border border-[#1054AE] text-xs font-semibold text-[#F2F7FF] flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-[#F2F7FF]" aria-hidden="true" />
            <span>{notice}</span>
          </div>
        )}

        <div>
          <label htmlFor="kill-switch-reason" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
            Audit Reason
          </label>
          <input
            id="kill-switch-reason"
            aria-label="Audit Reason"
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Lost Tablet, Terminated Staff, Or Incident Containment"
            disabled={disabled || busyMode !== ''}
            className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-xs text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {/* Revoke Staff Sessions */}
          <div className="rounded-lg bg-[#040D18] border border-[#445E77] p-3.5 space-y-3">
            <div className="flex items-center gap-2">
              <UserX className="w-4 h-4 text-[#FCA5A5]" aria-hidden="true" />
              <h4 className="text-xs font-bold text-[#F2F7FF]">Revoke Staff Sessions</h4>
            </div>
            <p className="text-[11px] text-[#BDD0E2]">
              Invalidates All Active PIN Tokens And WebAuthn Keys For One Staff Member Immediately.
            </p>
            <select
              aria-label="Select Staff Member To Revoke"
              value={selectedStaffId}
              onChange={(e) => setSelectedStaffId(e.target.value)}
              disabled={disabled || busyMode !== ''}
              className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none"
            >
              <option value="">Select Staff Member...</option>
              {staffList.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.display_name || member.name || member.email || member.id} ({String(member.role || 'Staff').toUpperCase()})
                </option>
              ))}
            </select>
            <SatinButton
              variant="secondary"
              type="button"
              disabled={disabled || busyMode !== '' || !selectedStaffId}
              onClick={() => executeKillSwitch('revoke_staff_sessions')}
              className="w-full py-2 text-xs font-bold border border-[#EF4444]/70 text-[#FCA5A5] flex items-center justify-center gap-1.5"
            >
              {busyMode === 'revoke_staff_sessions' ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <UserX className="w-3.5 h-3.5" aria-hidden="true" />}
              Revoke Staff Sessions
            </SatinButton>
          </div>

          {/* Lock All Floor Tablets */}
          <div className="rounded-lg bg-[#040D18] border border-[#EF4444]/60 p-3.5 space-y-3">
            <div className="flex items-center gap-2">
              <Lock className="w-4 h-4 text-[#FCA5A5]" aria-hidden="true" />
              <h4 className="text-xs font-bold text-[#F2F7FF]">Lock All Floor Tablets</h4>
            </div>
            <p className="text-[11px] text-[#BDD0E2]">
              Rotates Venue Device Credential Version, Locks All Paired Displays, And Forces Floor Re-Pairing.
            </p>
            {!confirmLockAll ? (
              <SatinButton
                variant="secondary"
                type="button"
                disabled={disabled || busyMode !== ''}
                onClick={() => setConfirmLockAll(true)}
                className="w-full py-2 text-xs font-bold border border-[#EF4444] text-[#FCA5A5] flex items-center justify-center gap-1.5"
              >
                <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                Lock All Floor Tablets
              </SatinButton>
            ) : (
              <div className="flex gap-2">
                <SatinButton
                  variant="secondary"
                  type="button"
                  disabled={busyMode !== ''}
                  onClick={() => setConfirmLockAll(false)}
                  className="flex-1 py-2 text-xs font-semibold"
                >
                  Cancel
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  type="button"
                  disabled={disabled || busyMode !== ''}
                  onClick={() => executeKillSwitch('lock_all_tablets')}
                  className="flex-1 py-2 text-xs font-bold border border-[#EF4444] text-[#FCA5A5] flex items-center justify-center gap-1.5"
                >
                  {busyMode === 'lock_all_tablets' ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <ShieldOff className="w-3.5 h-3.5" aria-hidden="true" />}
                  Confirm Lock All
                </SatinButton>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
