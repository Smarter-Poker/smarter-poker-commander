/**
 * Member Profile: membership hold (vacation freeze) and guest passes
 * (2026-12-14). Reads and writes /api/commander/memberships/lifecycle.
 */
import { useCallback, useEffect, useState } from 'react';
import { PauseCircle, PlayCircle, Ticket } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson, extractErrorMessage } from '../../../lib/commander/apiShape';

const HOLD_CHOICES = [7, 14, 21, 30];

function newOperationId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) =>
    (Number(c) ^ (Math.floor(Math.random() * 16) >> (Number(c) / 4))).toString(16));
}

function fmtDate(iso) {
  const t = Date.parse(iso || '');
  return Number.isFinite(t) ? new Date(t).toLocaleDateString() : '';
}

export default function MembershipLifecyclePanel({ venueId, memberId, canManage = false, onChanged }) {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [holdDays, setHoldDays] = useState(14);
  const [holdReason, setHoldReason] = useState('');
  const [guestName, setGuestName] = useState('');
  const [pendingOps, setPendingOps] = useState({});

  const load = useCallback(async () => {
    if (!venueId || !memberId) return;
    try {
      const res = await commanderFetch(`/api/commander/memberships/lifecycle?venue_id=${encodeURIComponent(venueId)}&member_id=${encodeURIComponent(memberId)}`, {});
      const json = await readJson(res);
      if (!res.ok) throw new Error(extractErrorMessage(json, 'Membership Details Unavailable'));
      setInfo(apiData(json));
      setError('');
    } catch (e) {
      setError(e.message || 'Membership Details Unavailable');
    }
  }, [venueId, memberId]);

  useEffect(() => { load(); }, [load]);

  const post = async (body, opKey) => {
    setBusy(true);
    setError('');
    // A retry after an unknown outcome reuses the same operation id.
    const operation_id = opKey ? (pendingOps[opKey] || newOperationId()) : undefined;
    if (opKey) setPendingOps((p) => ({ ...p, [opKey]: operation_id }));
    try {
      const res = await commanderFetch('/api/commander/memberships/lifecycle', {
        method: 'POST',
        body: JSON.stringify({ venue_id: venueId, member_id: memberId, ...body, ...(operation_id ? { operation_id } : {}) }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        if (res.status === 409 && opKey) setPendingOps((p) => ({ ...p, [opKey]: undefined }));
        throw new Error(extractErrorMessage(json, 'Not Saved'));
      }
      if (opKey) setPendingOps((p) => ({ ...p, [opKey]: undefined }));
      await load();
      if (typeof onChanged === 'function') onChanged();
      return true;
    } catch (e) {
      setError(e.message || 'Not Saved');
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!info && !error) return null;
  const hold = info?.hold || null;
  const gp = info?.guest_passes || { allowance: 0, used: 0, remaining: 0, uses: [] };
  const state = info?.state?.state || 'none';
  const holdLeft = Math.max(0, 90 - Number(info?.hold_days_used_this_year || 0));

  return (
    <SatinPanel data-testid="membership-lifecycle-panel" className="p-4 space-y-4">
      {state === 'grace' && (
        <p data-testid="membership-grace-badge" className="text-sm font-bold text-[#F2F7FF]">
          Grace Period Until {new Date(info.state.grace_ends_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
        </p>
      )}

      <section aria-labelledby="membership-hold-title" className="space-y-2">
        <h3 id="membership-hold-title" className="flex items-center gap-2 text-sm font-bold text-[#F2F7FF]">
          <PauseCircle className="w-4 h-4" aria-hidden="true" /> Membership Hold
        </h3>
        {hold ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span data-testid="membership-hold-status" className="text-sm text-[#BDD0E2]">
              On Hold Until {fmtDate(hold.ends_at)}{hold.reason ? ` · ${hold.reason}` : ''}
            </span>
            {canManage && (
              <SatinButton variant="primary" size="sm" disabled={busy} onClick={() => post({ action: 'hold_end' })}>
                <PlayCircle className="w-4 h-4" aria-hidden="true" /> End Hold Now
              </SatinButton>
            )}
          </div>
        ) : state === 'active' && canManage ? (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-2" role="group" aria-label="Hold Length">
              {HOLD_CHOICES.filter((d) => d <= holdLeft).map((d) => (
                <SatinChip key={d} selected={holdDays === d} onClick={() => setHoldDays(d)}>{d} Days</SatinChip>
              ))}
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={holdReason}
                onChange={(e) => setHoldReason(e.target.value.slice(0, 200))}
                placeholder="Reason (Optional)"
                aria-label="Hold Reason"
                className="min-w-0 flex-1 min-h-[44px] rounded-lg px-3 text-sm text-[#F2F7FF] placeholder:text-[#5D7690]"
              />
              <SatinButton
                variant="primary"
                disabled={busy || holdLeft < 1 || holdDays > holdLeft}
                onClick={async () => { if (await post({ action: 'hold_start', days: holdDays, reason: holdReason }, 'hold')) setHoldReason(''); }}
              >
                Hold {holdDays} Days
              </SatinButton>
            </div>
            <p className="text-xs text-[#BDD0E2]">{holdLeft} Of 90 Hold Days Left This Year</p>
          </div>
        ) : (
          <p className="text-xs text-[#BDD0E2]">{state === 'active' ? 'Manager Required' : 'Needs An Active Membership'}</p>
        )}
      </section>

      {gp.allowance > 0 && (
        <section aria-labelledby="guest-pass-title" className="space-y-2">
          <h3 id="guest-pass-title" className="flex items-center gap-2 text-sm font-bold text-[#F2F7FF]">
            <Ticket className="w-4 h-4" aria-hidden="true" /> Guest Passes
            <span data-testid="guest-pass-remaining" className="ml-auto text-sm font-black text-[#F2F7FF]">{gp.remaining} Of {gp.allowance} Left</span>
          </h3>
          {state === 'active' && gp.remaining > 0 && (
            <div className="flex gap-2">
              <input
                type="text"
                value={guestName}
                onChange={(e) => setGuestName(e.target.value.slice(0, 80))}
                placeholder="Guest Name"
                aria-label="Guest Name"
                className="min-w-0 flex-1 min-h-[44px] rounded-lg px-3 text-sm text-[#F2F7FF] placeholder:text-[#5D7690]"
              />
              <SatinButton
                variant="primary"
                disabled={busy || !guestName.trim()}
                onClick={async () => { if (await post({ action: 'guest_pass', guest_name: guestName }, 'guest')) setGuestName(''); }}
              >
                Use Guest Pass
              </SatinButton>
            </div>
          )}
          {gp.uses.length > 0 && (
            <ul className="space-y-1">
              {gp.uses.map((u) => (
                <li key={u.id} className="flex justify-between text-xs text-[#BDD0E2]">
                  <span>{u.guest_name}</span>
                  <span>{fmtDate(u.used_at)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {error && <p role="alert" className="text-xs font-semibold text-[#EF4444]">{error}</p>}
    </SatinPanel>
  );
}
