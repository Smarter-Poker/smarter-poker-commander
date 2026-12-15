/**
 * Membership Plans: Phase 3 loyalty settings (2026-12-14) - bonus windows,
 * game multipliers, streak / referral / birthday bonuses and the rewards store.
 * Reads and writes /api/commander/memberships/loyalty.
 */
import { useCallback, useEffect, useState } from 'react';
import { Zap, Gift, Store, Plus, X } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson, extractErrorMessage } from '../../../lib/commander/apiShape';
import { DAY_LABELS, describeWindow } from '../../../lib/commander/loyaltyRules';

const FIELD = 'min-h-[44px] rounded-lg px-3 text-sm text-[#F2F7FF]';
const NEW_WINDOW = { days: [1, 2, 3, 4], start: '10:00', end: '14:00', multiplier: 2, label: '' };
const NEW_GAME = { game_type: '', stakes: '', multiplier: 1.25 };

export default function LoyaltyRulesEditor({ venueId, canManage = false }) {
  const [state, setState] = useState(null);
  const [draft, setDraft] = useState(null);
  const [item, setItem] = useState({ name: '', cost_points: '', stock: '', fair_market_value_usd: '' });
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!venueId) return;
    try {
      const res = await commanderFetch(`/api/commander/memberships/loyalty?venue_id=${encodeURIComponent(venueId)}`, {});
      const json = await readJson(res);
      if (!res.ok) throw new Error(extractErrorMessage(json, 'Loyalty Settings Unavailable'));
      const data = apiData(json);
      setState(data);
      const s = data?.settings || {};
      setDraft({
        promo_schedule: Array.isArray(s.promo_schedule) ? s.promo_schedule : [],
        game_multipliers: Array.isArray(s.game_multipliers) ? s.game_multipliers : [],
        streak_days: s.streak_days ?? 0, streak_bonus: s.streak_bonus ?? 0,
        referral_bonus: s.referral_bonus ?? 0, birthday_bonus: s.birthday_bonus ?? 0,
        anniversary_bonus: s.anniversary_bonus ?? 0,
        soft_landing_mode: s.soft_landing_mode || 'none',
        carryover_pct: s.carryover_pct ?? 0,
        points_inactivity_expiry_months: s.points_inactivity_expiry_months ?? 0,
        store_enabled: Boolean(s.store_enabled),
      });
      setError('');
    } catch (e) {
      setError(e.message || 'Loyalty Settings Unavailable');
    }
  }, [venueId]);

  useEffect(() => { load(); }, [load]);

  const send = async (body, okText) => {
    setBusy(true); setError(''); setSaved('');
    try {
      const res = await commanderFetch('/api/commander/memberships/loyalty', { method: 'POST', body: JSON.stringify({ venue_id: venueId, ...body }) });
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

  if (!state || !draft) return error ? <p role="alert" className="text-xs text-[#EF4444]">{error}</p> : null;
  if (!state.configured) return null;
  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));
  const editWindow = (i, patch) => set({ promo_schedule: draft.promo_schedule.map((w, j) => (j === i ? { ...w, ...patch } : w)) });
  const editGame = (i, patch) => set({ game_multipliers: draft.game_multipliers.map((g, j) => (j === i ? { ...g, ...patch } : g)) });
  const num = (v) => (v === '' ? '' : Number(v));

  return (
    <SatinPanel data-testid="loyalty-rules-editor" className="p-4 space-y-5">
      <section className="space-y-2" aria-labelledby="loyalty-windows">
        <h2 id="loyalty-windows" className="flex items-center gap-2 text-base font-bold text-[#F2F7FF]"><Zap className="w-4 h-4" aria-hidden="true" /> Bonus Point Windows</h2>
        {draft.promo_schedule.map((w, i) => (
          <SatinPanel as="div" depth="row" key={i} className="p-3 space-y-2">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Days">
              {Object.entries(DAY_LABELS).map(([d, label]) => {
                const on = w.days.includes(Number(d));
                return (
                  <SatinChip key={d} selected={on} disabled={!canManage}
                    onClick={() => editWindow(i, { days: on ? w.days.filter((x) => x !== Number(d)) : [...w.days, Number(d)].sort() })}>
                    {label}
                  </SatinChip>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input type="time" aria-label="Start" value={w.start} disabled={!canManage} onChange={(e) => editWindow(i, { start: e.target.value })} className={FIELD} />
              <span className="text-xs text-[#BDD0E2]">To</span>
              <input type="time" aria-label="End" value={w.end} disabled={!canManage} onChange={(e) => editWindow(i, { end: e.target.value })} className={FIELD} />
              <input type="number" aria-label="Multiplier" min="1.1" max="5" step="0.05" value={w.multiplier} disabled={!canManage}
                onChange={(e) => editWindow(i, { multiplier: num(e.target.value) })} className={`${FIELD} w-24`} />
              <input type="text" aria-label="Name" placeholder="Name" maxLength={40} value={w.label || ''} disabled={!canManage}
                onChange={(e) => editWindow(i, { label: e.target.value })} className={`${FIELD} flex-1 min-w-[140px]`} />
              {canManage && (
                <SatinButton variant="ghost" size="sm" aria-label="Remove Window"
                  onClick={() => set({ promo_schedule: draft.promo_schedule.filter((_, j) => j !== i) })}><X className="w-4 h-4" aria-hidden="true" /></SatinButton>
              )}
            </div>
            <p className="text-xs text-[#BDD0E2]">{describeWindow(w)}</p>
          </SatinPanel>
        ))}
        {canManage && (
          <SatinButton size="sm" onClick={() => set({ promo_schedule: [...draft.promo_schedule, { ...NEW_WINDOW }] })}>
            <Plus className="w-4 h-4" aria-hidden="true" /> Add Window
          </SatinButton>
        )}
      </section>

      <section className="space-y-2" aria-labelledby="loyalty-games">
        <h2 id="loyalty-games" className="text-base font-bold text-[#F2F7FF]">Game And Stakes Multipliers</h2>
        {draft.game_multipliers.map((g, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <input type="text" aria-label="Game" placeholder="Game (NLH, PLO)" maxLength={20} value={g.game_type || ''} disabled={!canManage}
              onChange={(e) => editGame(i, { game_type: e.target.value })} className={`${FIELD} w-36`} />
            <input type="text" aria-label="Stakes" placeholder="Stakes (5/10)" maxLength={20} value={g.stakes || ''} disabled={!canManage}
              onChange={(e) => editGame(i, { stakes: e.target.value })} className={`${FIELD} w-32`} />
            <input type="number" aria-label="Multiplier" min="1.05" max="5" step="0.05" value={g.multiplier} disabled={!canManage}
              onChange={(e) => editGame(i, { multiplier: num(e.target.value) })} className={`${FIELD} w-24`} />
            {canManage && (
              <SatinButton variant="ghost" size="sm" aria-label="Remove Multiplier"
                onClick={() => set({ game_multipliers: draft.game_multipliers.filter((_, j) => j !== i) })}><X className="w-4 h-4" aria-hidden="true" /></SatinButton>
            )}
          </div>
        ))}
        {canManage && (
          <SatinButton size="sm" onClick={() => set({ game_multipliers: [...draft.game_multipliers, { ...NEW_GAME }] })}>
            <Plus className="w-4 h-4" aria-hidden="true" /> Add Multiplier
          </SatinButton>
        )}
      </section>

      <section className="grid gap-3 sm:grid-cols-2" aria-labelledby="loyalty-bonuses">
        <h2 id="loyalty-bonuses" className="sm:col-span-2 flex items-center gap-2 text-base font-bold text-[#F2F7FF]"><Gift className="w-4 h-4" aria-hidden="true" /> Bonus Points</h2>
        {[
          ['streak_days', 'Streak: Days Played In A Week', 7],
          ['streak_bonus', 'Streak Bonus Points', 100000],
          ['referral_bonus', 'Referral Bonus Points', 100000],
          ['birthday_bonus', 'Birthday Bonus Points', 100000],
          ['anniversary_bonus', 'Club Anniversary Bonus Points', 100000],
          ['points_inactivity_expiry_months', 'Spendable Points Dormancy Expiry (Months, 0 = Off)', 36],
        ].map(([key, label, max]) => (
          <label key={key} className="text-xs font-semibold text-[#BDD0E2]">{label}
            <input type="number" min="0" max={max} step="1" value={draft[key]} disabled={!canManage}
              onChange={(e) => set({ [key]: num(e.target.value) })} className={`mt-1 w-full ${FIELD}`} />
          </label>
        ))}
        <label className="text-xs font-semibold text-[#BDD0E2]">Season Rollover Soft-Landing
          <select value={draft.soft_landing_mode || 'none'} disabled={!canManage}
            onChange={(e) => set({ soft_landing_mode: e.target.value })} className={`mt-1 w-full bg-[#0A1829] border border-[#334A61] ${FIELD}`}>
            <option value="none">None (Full Season Reset)</option>
            <option value="drop_one_tier">Drop At Most One Tier</option>
            <option value="carryover_pct">Carry Over Percentage Of Prior Points</option>
          </select>
        </label>
        {draft.soft_landing_mode === 'carryover_pct' && (
          <label className="text-xs font-semibold text-[#BDD0E2]">Points Carryover Percentage (0-50%)
            <input type="number" min="0" max="50" step="1" value={draft.carryover_pct ?? 0} disabled={!canManage}
              onChange={(e) => set({ carryover_pct: num(e.target.value) })} className={`mt-1 w-full ${FIELD}`} />
          </label>
        )}
      </section>

      <section className="space-y-2" aria-labelledby="loyalty-store">
        <div className="flex items-center gap-2">
          <h2 id="loyalty-store" className="flex items-center gap-2 text-base font-bold text-[#F2F7FF]"><Store className="w-4 h-4" aria-hidden="true" /> Rewards Store</h2>
          <SatinChip className="ml-auto" selected={draft.store_enabled} disabled={!canManage} onClick={() => set({ store_enabled: !draft.store_enabled })}>
            {draft.store_enabled ? 'Store On' : 'Store Off'}
          </SatinChip>
        </div>
        <ul className="space-y-1.5">
          {state.store_items.map((it) => (
            <SatinPanel as="li" depth="row" key={it.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className="text-sm font-semibold text-[#F2F7FF]">{it.name}</span>
              <span className="text-xs text-[#BDD0E2]">{it.cost_points.toLocaleString()} Pts{it.stock !== null ? ` · ${it.stock} Left` : ''}</span>
              {canManage && (
                <SatinButton size="sm" className="ml-auto" disabled={busy} variant={it.is_active ? 'secondary' : 'primary'}
                  onClick={() => send({ action: 'store_item_toggle', id: it.id, is_active: !it.is_active }, 'Reward Updated')}>
                  {it.is_active ? 'Turn Off' : 'Turn On'}
                </SatinButton>
              )}
            </SatinPanel>
          ))}
        </ul>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <input type="text" placeholder="Reward (Free Hour, Freeroll Seat)" aria-label="Reward Name" maxLength={80} value={item.name}
              onChange={(e) => setItem({ ...item, name: e.target.value })} className={`${FIELD} flex-1 min-w-[180px]`} />
            <input type="number" placeholder="Points" aria-label="Cost In Points" min="1" step="1" value={item.cost_points}
              onChange={(e) => setItem({ ...item, cost_points: e.target.value })} className={`${FIELD} w-28`} />
            <input type="number" placeholder="Stock" aria-label="Stock (Blank For Unlimited)" min="0" step="1" value={item.stock}
              onChange={(e) => setItem({ ...item, stock: e.target.value })} className={`${FIELD} w-24`} />
            <input type="number" placeholder="FMV $" aria-label="Fair Market Value USD (For 1099-MISC)" min="0" step="0.01" value={item.fair_market_value_usd}
              onChange={(e) => setItem({ ...item, fair_market_value_usd: e.target.value })} className={`${FIELD} w-24`} />
            <SatinButton disabled={busy || !item.name || !item.cost_points}
              onClick={async () => {
                if (await send({
                  action: 'store_item',
                  item: {
                    name: item.name,
                    cost_points: Number(item.cost_points),
                    stock: item.stock === '' ? null : Number(item.stock),
                    fair_market_value_usd: item.fair_market_value_usd === '' ? null : Number(item.fair_market_value_usd),
                  },
                }, 'Reward Added')) {
                  setItem({ name: '', cost_points: '', stock: '', fair_market_value_usd: '' });
                }
              }}>
              Add Reward
            </SatinButton>
          </div>
        )}
      </section>

      {canManage && (
        <div className="flex items-center gap-3">
          <SatinButton variant="primary" disabled={busy}
            onClick={() => send({ action: 'settings', expected_revision: state.settings?.revision, ...draft }, 'Loyalty Settings Saved')}>
            Save Loyalty Settings
          </SatinButton>
          {saved && <span className="text-xs font-semibold text-[#BDD0E2]">{saved}</span>}
        </div>
      )}
      {error && <p role="alert" className="text-xs font-semibold text-[#EF4444]">{error}</p>}
    </SatinPanel>
  );
}
