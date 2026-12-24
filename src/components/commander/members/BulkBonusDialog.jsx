/**
 * Grant Bonus Points to the filtered member list (2026-12-14, Phase 4).
 * Manager only (the API refuses everyone else). One request key per opening,
 * so a retry after a dropped answer never pays twice.
 */
import { useState } from 'react';
import { Award, Loader2, X } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, readJson } from '../../../lib/commander/apiShape';
import { BULK_BONUS_MAX_MEMBERS, BULK_BONUS_MAX_POINTS } from '../../../lib/commander/earnedTierTools';

function newKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (
    Number(c) ^ (Math.floor(Math.random() * 16) >> (Number(c) / 4))
  ).toString(16));
}

export default function BulkBonusDialog({ venueId, memberCount, collectMemberIds, filters, onClose, onGranted }) {
  const [points, setPoints] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [operationId] = useState(newKey);
  const tooMany = memberCount > BULK_BONUS_MAX_MEMBERS;

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const pts = Number(points);
    if (!Number.isInteger(pts) || pts < 1 || pts > BULK_BONUS_MAX_POINTS) {
      setError('Enter Whole Points From 1 To 100,000');
      return;
    }
    if (!reason.trim()) {
      setError('Enter A Reason');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const ids = await collectMemberIds();
      if (ids.length === 0) throw new Error('No Members Match These Filters');
      if (ids.length > BULK_BONUS_MAX_MEMBERS) throw new Error(`Narrow The Filters To ${BULK_BONUS_MAX_MEMBERS} Members Or Fewer`);
      const res = await commanderFetch('/api/commander/memberships/member-tiers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'bulk_bonus', venue_id: venueId, member_ids: ids, points: pts,
          reason: reason.trim(), operation_id: operationId, filters,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) throw new Error(apiError(json, 'Bonus Points Unconfirmed. Retry To Finish Safely.'));
      onGranted(apiData(json) || {});
    } catch (err) {
      setError(err.message || 'Bonus Points Unconfirmed. Retry To Finish Safely.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <SatinDialog id="members-bulk-bonus" open onDismiss={busy ? undefined : onClose} labelledBy="members-bulk-bonus-title" sheetClassName="w-full max-w-md">
      <form onSubmit={submit} className="space-y-3" data-testid="members-bulk-bonus">
        <div className="flex items-center justify-between gap-2">
          <h2 id="members-bulk-bonus-title" className="inline-flex items-center gap-2 text-base font-bold text-[#F2F7FF]">
            <Award className="h-4 w-4" aria-hidden="true" /> Grant Bonus Points
          </h2>
          <SatinButton variant="ghost" size="lg" disabled={busy} onClick={onClose} aria-label="Close Grant Bonus Points" className="min-w-[44px] p-2">
            <X className="h-5 w-5" aria-hidden="true" />
          </SatinButton>
        </div>
        <p className="text-sm font-semibold text-[#F2F7FF]">
          {memberCount.toLocaleString()} Filtered {memberCount === 1 ? 'Member' : 'Members'}
        </p>
        {tooMany && (
          <p role="alert" className="text-xs font-semibold text-[#FCA5A5]">
            Narrow The Filters To {BULK_BONUS_MAX_MEMBERS} Members Or Fewer
          </p>
        )}
        <label className="block space-y-1 text-xs font-semibold text-[#BDD0E2]">
          <span>Points Per Member</span>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={BULK_BONUS_MAX_POINTS}
            step={1}
            value={points}
            onChange={(e) => setPoints(e.target.value)}
            className="min-h-[44px] w-full rounded-lg border border-[#445E77] bg-[#0A1829] px-3 text-sm text-[#F2F7FF]"
            data-testid="members-bulk-bonus-points"
          />
        </label>
        <label className="block space-y-1 text-xs font-semibold text-[#BDD0E2]">
          <span>Reason</span>
          <input
            type="text"
            maxLength={240}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="min-h-[44px] w-full rounded-lg border border-[#445E77] bg-[#0A1829] px-3 text-sm text-[#F2F7FF]"
            data-testid="members-bulk-bonus-reason"
          />
        </label>
        {error && <p role="alert" className="text-xs font-semibold text-[#FCA5A5]">{error}</p>}
        <div className="flex justify-end gap-2">
          <SatinButton variant="ghost" size="lg" disabled={busy} onClick={onClose}>Cancel</SatinButton>
          <SatinButton type="submit" variant="primary" size="lg" disabled={busy || tooMany || memberCount === 0} className="gap-1.5">
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            Grant To {Math.min(memberCount, BULK_BONUS_MAX_MEMBERS).toLocaleString()}
          </SatinButton>
        </div>
      </form>
    </SatinDialog>
  );
}
