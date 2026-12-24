/**
 * Member Profile: spendable points, rewards store redemption, referrer and the
 * automatic bonus history (2026-12-14). Reads /api/commander/memberships/loyalty.
 */
import { useCallback, useEffect, useState } from 'react';
import { Store, UserPlus, Sparkles } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson, extractErrorMessage } from '../../../lib/commander/apiShape';

function newOperationId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) =>
    (Number(c) ^ (Math.floor(Math.random() * 16) >> (Number(c) / 4))).toString(16));
}

export default function MemberLoyaltyPanel({ venueId, memberId, canDesk = false }) {
  const [member, setMember] = useState(null);
  const [venue, setVenue] = useState(null);
  const [referrerNumber, setReferrerNumber] = useState('');
  const [pendingOps, setPendingOps] = useState({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!venueId || !memberId) return;
    try {
      const [mRes, vRes] = await Promise.all([
        commanderFetch(`/api/commander/memberships/loyalty?venue_id=${encodeURIComponent(venueId)}&member_id=${encodeURIComponent(memberId)}`, {}),
        commanderFetch(`/api/commander/memberships/loyalty?venue_id=${encodeURIComponent(venueId)}`, {}),
      ]);
      const [mJson, vJson] = await Promise.all([readJson(mRes), readJson(vRes)]);
      if (mRes.ok) setMember(apiData(mJson));
      if (vRes.ok) setVenue(apiData(vJson));
    } catch { /* panel stays hidden */ }
  }, [venueId, memberId]);

  useEffect(() => { load(); }, [load]);

  const post = async (body, opKey) => {
    setBusy(true); setError('');
    const operation_id = opKey ? (pendingOps[opKey] || newOperationId()) : undefined;
    if (opKey) setPendingOps((p) => ({ ...p, [opKey]: operation_id }));
    try {
      const res = await commanderFetch('/api/commander/memberships/loyalty', {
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
      return true;
    } catch (e) {
      setError(e.message || 'Not Saved');
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!member || !venue?.configured || !member.balance?.enabled) return null;
  const store = venue.settings?.store_enabled ? (venue.store_items || []).filter((i) => i.is_active) : [];
  const spendable = Number(member.balance.spendable || 0);

  return (
    <SatinPanel data-testid="member-loyalty-panel" className="p-4 space-y-4">
      <div className="flex flex-wrap items-baseline gap-3">
        <span className="text-sm font-bold text-[#F2F7FF]">Spendable Points</span>
        <span data-testid="member-spendable-points" className="text-2xl font-black text-[#F2F7FF]">{spendable.toLocaleString()}</span>
        <span className="text-xs text-[#BDD0E2]">{Number(member.balance.season_points || 0).toLocaleString()} Earned This Season</span>
      </div>

      {store.length > 0 && (
        <section className="space-y-1.5" aria-label="Rewards Store">
          <h3 className="flex items-center gap-2 text-sm font-bold text-[#F2F7FF]"><Store className="w-4 h-4" aria-hidden="true" /> Rewards Store</h3>
          {store.map((it) => (
            <SatinPanel as="div" depth="row" key={it.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className="text-sm text-[#F2F7FF]">{it.name}</span>
              <span className="text-xs text-[#BDD0E2]">{it.cost_points.toLocaleString()} Pts</span>
              {canDesk && (
                <SatinButton size="sm" variant="primary" className="ml-auto"
                  disabled={busy || spendable < it.cost_points || it.stock === 0}
                  onClick={() => post({ action: 'redeem', item_id: it.id }, `redeem:${it.id}`)}>
                  {it.stock === 0 ? 'Out Of Stock' : 'Redeem'}
                </SatinButton>
              )}
            </SatinPanel>
          ))}
        </section>
      )}

      <section className="space-y-1.5" aria-label="Referral">
        <h3 className="flex items-center gap-2 text-sm font-bold text-[#F2F7FF]"><UserPlus className="w-4 h-4" aria-hidden="true" /> Referred By</h3>
        {member.referrer ? (
          <p className="text-sm text-[#BDD0E2]">{member.referrer.name}{member.referrer.member_number ? ` · #${member.referrer.member_number}` : ''}</p>
        ) : canDesk ? (
          <div className="flex gap-2">
            <input type="text" placeholder="Member Number" aria-label="Referring Member Number" value={referrerNumber} maxLength={40}
              onChange={(e) => setReferrerNumber(e.target.value)} className="min-w-0 flex-1 min-h-[44px] rounded-lg px-3 text-sm text-[#F2F7FF]" />
            <SatinButton disabled={busy || !referrerNumber.trim()}
              onClick={async () => { if (await post({ action: 'set_referrer', referrer_member_number: referrerNumber })) setReferrerNumber(''); }}>
              Save
            </SatinButton>
          </div>
        ) : <p className="text-sm text-[#BDD0E2]">None</p>}
      </section>

      {(member.awards.length > 0 || member.redemptions.length > 0) && (
        <section className="space-y-1" aria-label="Points History">
          <h3 className="flex items-center gap-2 text-sm font-bold text-[#F2F7FF]"><Sparkles className="w-4 h-4" aria-hidden="true" /> Recent Bonuses And Rewards</h3>
          <ul className="space-y-1">
            {[...member.awards.map((a) => ({ id: a.id, at: a.created_at, text: a.reason || 'Bonus', pts: a.points_delta })),
              ...member.redemptions.filter((r) => !r.voided_at).map((r) => ({ id: r.id, at: r.created_at, text: r.item_name, pts: -r.cost_points }))]
              .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 12)
              .map((row) => (
                <li key={row.id} className="flex justify-between text-xs text-[#BDD0E2]">
                  <span>{new Date(row.at).toLocaleDateString()} · {row.text}</span>
                  <span className={row.pts > 0 ? 'text-[#F2F7FF] font-bold' : ''}>{row.pts > 0 ? '+' : ''}{row.pts.toLocaleString()}</span>
                </li>
              ))}
          </ul>
        </section>
      )}
      {error && <p role="alert" className="text-xs font-semibold text-[#EF4444]">{error}</p>}
    </SatinPanel>
  );
}
