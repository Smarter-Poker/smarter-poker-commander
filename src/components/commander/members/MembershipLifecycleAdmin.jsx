/**
 * Membership Plans page: promo codes, grace period and the expiring list
 * (2026-12-14). Reads /api/commander/memberships/promo-codes and
 * /api/commander/memberships/lifecycle?view=expiring.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Tag, Clock, Phone } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson, extractErrorMessage } from '../../../lib/commander/apiShape';
import { GRACE_HOUR_CHOICES } from '../../../lib/commander/membershipLifecycle';

const KIND_LABELS = { percent: '% Off', amount: '$ Off', price: 'Fixed Price' };

function promoValueLabel(c) {
  const v = Number(c.value);
  if (c.kind === 'percent') return `${v}% Off`;
  if (c.kind === 'amount') return `$${v} Off`;
  return `$${v} Price`;
}

function promoStatus(c, nowMs = Date.now()) {
  if (!c.is_active) return 'Off';
  if (c.ends_at && Date.parse(c.ends_at) <= nowMs) return 'Ended';
  if (c.starts_at && Date.parse(c.starts_at) > nowMs) return 'Scheduled';
  if (c.max_redemptions && c.redemptions >= c.max_redemptions) return 'Used Up';
  return 'Live';
}

const EMPTY = {
  code: '', label: '', kind: 'percent', value: '', plan_id: '', first_purchase_only: false,
  max_redemptions: '', per_member_limit: '1', starts_at: '', ends_at: '',
};

export default function MembershipLifecycleAdmin({ venueId, plans = [], canManage = false }) {
  const [codes, setCodes] = useState([]);
  const [expiring, setExpiring] = useState({ soon: [], grace: [], grace_hours: 0 });
  const [form, setForm] = useState(EMPTY);
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!venueId) return;
    try {
      const [cRes, eRes] = await Promise.all([
        commanderFetch(`/api/commander/memberships/promo-codes?venue_id=${encodeURIComponent(venueId)}`, {}),
        commanderFetch(`/api/commander/memberships/lifecycle?venue_id=${encodeURIComponent(venueId)}&view=expiring`, {}),
      ]);
      const [cJson, eJson] = await Promise.all([readJson(cRes), readJson(eRes)]);
      if (cRes.ok) setCodes(Array.isArray(apiData(cJson)) ? apiData(cJson) : []);
      if (eRes.ok) {
        const raw = apiData(eJson);
        setExpiring({
          soon: Array.isArray(raw?.soon) ? raw.soon : [],
          grace: Array.isArray(raw?.grace) ? raw.grace : [],
          grace_hours: Number.isFinite(Number(raw?.grace_hours)) ? Number(raw.grace_hours) : 0,
        });
      }
      if (!cRes.ok || !eRes.ok) setError(extractErrorMessage(cRes.ok ? eJson : cJson, 'Some Membership Details Are Unavailable'));
      else setError('');
    } catch {
      setError('Some Membership Details Are Unavailable');
    }
  }, [venueId]);

  useEffect(() => { load(); }, [load]);

  const send = async (url, body) => {
    setBusy(true);
    setError('');
    try {
      const res = await commanderFetch(url, { method: 'POST', body: JSON.stringify({ venue_id: venueId, ...body }) });
      const json = await readJson(res);
      if (!res.ok) throw new Error(extractErrorMessage(json, 'Not Saved'));
      await load();
      return true;
    } catch (e) {
      setError(e.message || 'Not Saved');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const paidPlans = useMemo(() => plans.filter((p) => p && p.id && p.is_active !== false), [plans]);
  const planName = (id) => paidPlans.find((p) => p.id === id)?.name || 'Any Plan';

  return (
    <div className="space-y-4" data-testid="membership-lifecycle-admin">
      <SatinPanel className="p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="flex items-center gap-2 text-base font-bold text-[#F2F7FF]">
            <Clock className="w-4 h-4" aria-hidden="true" /> Expiring Soon
          </h2>
          <span className="text-xs text-[#BDD0E2]">Next 7 Days</span>
          <div className="ml-auto flex flex-wrap items-center gap-1.5" role="group" aria-label="Grace Period">
            <span className="text-xs font-semibold text-[#BDD0E2]">Grace Period</span>
            {GRACE_HOUR_CHOICES.map((h) => (
              <SatinChip
                key={h}
                className="px-2 text-xs"
                selected={expiring.grace_hours === h}
                disabled={!canManage || busy}
                onClick={() => send('/api/commander/memberships/lifecycle', { action: 'grace_hours', hours: h })}
              >
                {h === 0 ? 'None' : `${h} Hrs`}
              </SatinChip>
            ))}
          </div>
        </div>
        {expiring.grace.length === 0 && expiring.soon.length === 0 ? (
          <p className="text-sm text-[#BDD0E2]">No Memberships Expire In The Next 7 Days</p>
        ) : (
          <ul className="space-y-1.5" data-testid="membership-expiring-list">
            {[...expiring.grace.map((m) => ({ ...m, _grace: true })), ...expiring.soon].map((m) => (
              <SatinPanel as="li" depth="row" key={m.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <Link href={`/commander/members/${m.id}`} className="font-semibold text-sm text-[#F2F7FF] underline-offset-2 hover:underline">
                  {m.name}
                </Link>
                <span className="text-xs text-[#BDD0E2] capitalize">{m.tier}</span>
                <span className={`ml-auto text-xs font-bold ${m._grace ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`}>
                  {m._grace
                    ? `Grace Until ${new Date(m.grace_ends_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric' })}`
                    : m.days_left === 0 ? 'Expires Today' : `${m.days_left} Day${m.days_left === 1 ? '' : 's'} Left`}
                </span>
                {m.phone && (
                  <a href={`tel:${m.phone}`} aria-label={`Call ${m.name}`} className="text-[#BDD0E2] min-w-[44px] min-h-[44px] inline-flex items-center justify-center">
                    <Phone className="w-4 h-4" aria-hidden="true" />
                  </a>
                )}
              </SatinPanel>
            ))}
          </ul>
        )}
      </SatinPanel>

      <SatinPanel className="p-4 space-y-3">
        <div className="flex items-center gap-2">
          <h2 className="flex items-center gap-2 text-base font-bold text-[#F2F7FF]">
            <Tag className="w-4 h-4" aria-hidden="true" /> Promo Codes
          </h2>
          {canManage && !showForm && (
            <SatinButton variant="primary" size="sm" className="ml-auto" onClick={() => setShowForm(true)}>New Code</SatinButton>
          )}
        </div>

        {showForm && (
          <form
            className="grid gap-2 sm:grid-cols-2"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await send('/api/commander/memberships/promo-codes', {
                ...form,
                plan_id: form.plan_id || null,
                starts_at: form.starts_at ? new Date(form.starts_at).toISOString() : null,
                ends_at: form.ends_at ? new Date(form.ends_at).toISOString() : null,
              })) { setForm(EMPTY); setShowForm(false); }
            }}
          >
            <label className="text-xs font-semibold text-[#BDD0E2]">Code
              <input required value={form.code} aria-label="Code"
                onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24) })}
                className="mt-1 w-full min-h-[44px] rounded-lg px-3 text-sm font-bold tracking-wider text-[#F2F7FF]" />
            </label>
            <label className="text-xs font-semibold text-[#BDD0E2]">Name On Receipt
              <input value={form.label} maxLength={80} onChange={(e) => setForm({ ...form, label: e.target.value })}
                className="mt-1 w-full min-h-[44px] rounded-lg px-3 text-sm text-[#F2F7FF]" />
            </label>
            <div className="text-xs font-semibold text-[#BDD0E2]">Discount
              <div className="mt-1 flex flex-wrap gap-1.5" role="group" aria-label="Discount Type">
                {Object.entries(KIND_LABELS).map(([k, label]) => (
                  <SatinChip key={k} selected={form.kind === k} onClick={() => setForm({ ...form, kind: k })}>{label}</SatinChip>
                ))}
              </div>
            </div>
            <label className="text-xs font-semibold text-[#BDD0E2]">{form.kind === 'percent' ? 'Percent' : 'Dollars'}
              <input required type="number" min="0" step="0.01" inputMode="decimal" value={form.value}
                onChange={(e) => setForm({ ...form, value: e.target.value })}
                className="mt-1 w-full min-h-[44px] rounded-lg px-3 text-sm text-[#F2F7FF]" />
            </label>
            <label className="text-xs font-semibold text-[#BDD0E2]">Plan
              <select value={form.plan_id} onChange={(e) => setForm({ ...form, plan_id: e.target.value })}
                className="mt-1 w-full min-h-[44px] rounded-lg px-3 text-sm text-[#F2F7FF]">
                <option value="">Any Plan</option>
                {paidPlans.map((p) => <option key={p.id} value={p.id}>{p.name || p.tier}</option>)}
              </select>
            </label>
            <label className="text-xs font-semibold text-[#BDD0E2]">Total Uses (Blank = No Limit)
              <input type="number" min="1" step="1" value={form.max_redemptions}
                onChange={(e) => setForm({ ...form, max_redemptions: e.target.value })}
                className="mt-1 w-full min-h-[44px] rounded-lg px-3 text-sm text-[#F2F7FF]" />
            </label>
            <label className="text-xs font-semibold text-[#BDD0E2]">Starts
              <input type="datetime-local" value={form.starts_at} onChange={(e) => setForm({ ...form, starts_at: e.target.value })}
                className="mt-1 w-full min-h-[44px] rounded-lg px-3 text-sm text-[#F2F7FF]" />
            </label>
            <label className="text-xs font-semibold text-[#BDD0E2]">Ends
              <input type="datetime-local" value={form.ends_at} onChange={(e) => setForm({ ...form, ends_at: e.target.value })}
                className="mt-1 w-full min-h-[44px] rounded-lg px-3 text-sm text-[#F2F7FF]" />
            </label>
            <div className="sm:col-span-2 flex flex-wrap items-center gap-2">
              <SatinChip selected={form.first_purchase_only} onClick={() => setForm({ ...form, first_purchase_only: !form.first_purchase_only })}>
                First Membership Only
              </SatinChip>
              <SatinButton variant="secondary" className="ml-auto" onClick={() => { setShowForm(false); setForm(EMPTY); }}>Cancel</SatinButton>
              <SatinButton variant="primary" type="submit" disabled={busy}>Save Code</SatinButton>
            </div>
          </form>
        )}

        {codes.length === 0 ? (
          !showForm && <p className="text-sm text-[#BDD0E2]">No Promo Codes Yet</p>
        ) : (
          <ul className="space-y-1.5" data-testid="membership-promo-list">
            {codes.map((c) => {
              const status = promoStatus(c);
              return (
                <SatinPanel as="li" depth="row" key={c.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <span className="font-black tracking-wider text-sm text-[#F2F7FF]">{c.code}</span>
                  <span className="text-xs text-[#F2F7FF] font-bold">{promoValueLabel(c)}</span>
                  <span className="text-xs text-[#BDD0E2]">{planName(c.plan_id)}{c.first_purchase_only ? ' · First Only' : ''}</span>
                  <span className="ml-auto text-xs text-[#BDD0E2]">
                    {c.redemptions}{c.max_redemptions ? ` / ${c.max_redemptions}` : ''} Used · ${Number(c.discount_total || 0).toFixed(2)} Off
                  </span>
                  <span className={`text-xs font-bold ${status === 'Live' ? 'text-[#F2F7FF]' : 'text-[#BDD0E2]'}`}>{status}</span>
                  {canManage && (
                    <SatinButton size="sm" variant={c.is_active ? 'secondary' : 'primary'} disabled={busy}
                      onClick={() => send('/api/commander/memberships/promo-codes', { id: c.id, is_active: !c.is_active })}>
                      {c.is_active ? 'Turn Off' : 'Turn On'}
                    </SatinButton>
                  )}
                </SatinPanel>
              );
            })}
          </ul>
        )}
      </SatinPanel>

      {error && <p role="alert" className="text-xs font-semibold text-[#EF4444]">{error}</p>}
    </div>
  );
}
