/**
 * Membership Plans: Host Alerts tier (managers) and Sister Clubs (owners only),
 * Phase 4, 2026-12-14. Reads and writes /api/commander/memberships/floor-host.
 */
import { useCallback, useEffect, useState } from 'react';
import { Crown, Link2, Plus, X } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson, extractErrorMessage } from '../../../lib/commander/apiShape';

const FIELD = 'min-h-[44px] rounded-lg px-3 text-sm text-[#F2F7FF]';
const STATUS_LABELS = { linked: 'Linked', waiting: 'Waiting For Them', invited: 'Invites You' };

export default function FloorHostSettings({ venueId }) {
  const [state, setState] = useState(null);
  const [clubId, setClubId] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!venueId) return;
    try {
      const res = await commanderFetch(`/api/commander/memberships/floor-host?venue_id=${encodeURIComponent(venueId)}`, {});
      if (res.status === 403) { setState(null); return; }
      const json = await readJson(res);
      if (!res.ok) throw new Error(extractErrorMessage(json, 'Floor Host Settings Unavailable'));
      setState(apiData(json));
      setError('');
    } catch (e) {
      setError(e.message || 'Floor Host Settings Unavailable');
    }
  }, [venueId]);

  useEffect(() => { load(); }, [load]);

  const send = async (body, okText) => {
    setBusy(true); setError(''); setSaved('');
    try {
      const res = await commanderFetch('/api/commander/memberships/floor-host', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, ...body }),
      });
      const json = await readJson(res);
      if (!res.ok) throw new Error(extractErrorMessage(json, 'Not Saved'));
      await load();
      setSaved(okText);
      return true;
    } catch (e) {
      setError(e.message || 'Not Saved');
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!state) return error ? <p role="alert" className="text-xs text-[#EF4444]">{error}</p> : null;
  if (!state.rewards_enabled && !state.is_owner) return null;
  const current = state.host_alert_tier;
  const tiers = Array.isArray(state.tiers) ? state.tiers : [];
  const topTier = tiers[tiers.length - 1];
  const sisters = Array.isArray(state.sisters) ? state.sisters : [];

  return (
    <SatinPanel data-testid="floor-host-settings" className="p-4 space-y-5">
      {state.rewards_enabled && (
        <section className="space-y-2" aria-labelledby="host-alert-tier">
          <h2 id="host-alert-tier" className="flex items-center gap-2 text-base font-bold text-[#F2F7FF]">
            <Crown className="w-4 h-4" aria-hidden="true" /> Host Alerts
          </h2>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Alert Tier And Above">
            <SatinChip selected={current === null} disabled={busy} className="min-h-[44px] px-3"
              onClick={() => send({ action: 'host_alert_tier', tier: null }, 'Host Alerts Set To Top Tier')}>
              {`Top Tier${topTier ? ` (${topTier.label})` : ''}`}
            </SatinChip>
            {tiers.map((t) => (
              <SatinChip key={t.tier} selected={current === t.tier} disabled={busy} className="min-h-[44px] px-3"
                onClick={() => send({ action: 'host_alert_tier', tier: t.tier }, `Host Alerts From ${t.label}`)}>
                {`${t.label} And Up`}
              </SatinChip>
            ))}
            <SatinChip selected={current === 'off'} tone="danger" disabled={busy} className="min-h-[44px] px-3"
              onClick={() => send({ action: 'host_alert_tier', tier: 'off' }, 'Host Alerts Off')}>
              Off
            </SatinChip>
          </div>
        </section>
      )}

      {state.is_owner && (
        <section className="space-y-2" aria-labelledby="sister-clubs">
          <h2 id="sister-clubs" className="flex items-center gap-2 text-base font-bold text-[#F2F7FF]">
            <Link2 className="w-4 h-4" aria-hidden="true" /> Sister Clubs
          </h2>
          {sisters.map((s) => (
            <SatinPanel as="div" depth="row" key={s.venue_id} className="p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-bold text-[#F2F7FF]">{s.name}</p>
                <p className="text-xs text-[#BDD0E2]">{[`Club ${s.venue_id}`, s.place, STATUS_LABELS[s.status] || s.status].filter(Boolean).join(' · ')}</p>
              </div>
              {s.status === 'invited' ? (
                <SatinButton size="lg" variant="primary" disabled={busy}
                  onClick={() => send({ action: 'sister_add', sister_venue_id: s.venue_id }, `Linked With ${s.name}`)}>
                  <Plus className="w-4 h-4" aria-hidden="true" /> Accept
                </SatinButton>
              ) : (
                <SatinButton size="lg" variant="danger" disabled={busy} aria-label={`Remove ${s.name}`}
                  onClick={() => send({ action: 'sister_remove', sister_venue_id: s.venue_id }, `Removed ${s.name}`)}>
                  <X className="w-4 h-4" aria-hidden="true" /> Remove
                </SatinButton>
              )}
            </SatinPanel>
          ))}
          {sisters.filter((s) => s.status !== 'invited').length < (state.max_sister_clubs || 10) && (
            <form className="flex flex-wrap items-end gap-2" onSubmit={async (e) => {
              e.preventDefault();
              if (await send({ action: 'sister_add', sister_venue_id: clubId.trim() }, 'Sister Club Added')) setClubId('');
            }}>
              <label className="flex flex-col gap-1 text-xs text-[#BDD0E2]">
                Club ID
                <input inputMode="numeric" pattern="[0-9]*" value={clubId} onChange={(e) => setClubId(e.target.value.replace(/\D/g, '').slice(0, 16))}
                  className={`${FIELD} w-40`} aria-label="Sister Club ID" />
              </label>
              <SatinButton type="submit" size="lg" variant="secondary" disabled={busy || !clubId}>
                <Plus className="w-4 h-4" aria-hidden="true" /> Add Sister Club
              </SatinButton>
            </form>
          )}
        </section>
      )}

      {error && <p role="alert" className="text-xs text-[#EF4444]">{error}</p>}
      {saved && <p role="status" className="text-xs text-[#BDD0E2]">{saved}</p>}
    </SatinPanel>
  );
}
