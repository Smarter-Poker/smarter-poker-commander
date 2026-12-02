/**
 * Membership Plans - /commander/membership-plans
 *
 * Full Table Captain 1:1+ Membership Plan management:
 * - Default tiers (Daily, Weekly, Monthly, Yearly) + Custom/VIP tiers
 * - Live active subscriber counts per tier
 * - Inline full plan editor (name, description, decimal pricing, perks, discounts, color swatch, active toggle)
 * - Add Custom Plan modal with #SMARTERDESIGN SdSwatchPicker
 * - Manager/owner-gated writes with clean error surfacing and LoadError recovery
 * NO EMOJIS (per /no-emoji-commander)
 */
import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import {
  Loader2, Check, Plus, Edit2, Users, Sparkles, X,
  Power, ShieldCheck, Percent, Ticket,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import SEOHead from '../../src/components/seo/SEOHead';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import SdSwatchPicker from '../../src/components/commander/shared/SdSwatchPicker';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../src/lib/commander/apiShape';
import { normalizeSdColor } from '../../src/lib/commander/sdPalette';

const DEFAULT_TIER_ORDER = ['daily', 'weekly', 'monthly', 'yearly'];
const INTERVAL_LABELS = {
  daily: 'Per Day',
  weekly: 'Per Week',
  monthly: 'Per Month',
  yearly: 'Per Year',
};

function detectPlanInterval(plan) {
  if (!plan) return 'monthly';
  if (plan.tier === 'daily' || plan.price_daily != null) return 'daily';
  if (plan.tier === 'weekly' || plan.price_weekly != null) return 'weekly';
  if (plan.tier === 'monthly' || plan.price_monthly != null) return 'monthly';
  if (plan.tier === 'yearly' || plan.price_yearly != null) return 'yearly';
  return 'monthly';
}

function getPriceField(interval) {
  if (interval === 'daily') return 'price_daily';
  if (interval === 'weekly') return 'price_weekly';
  if (interval === 'yearly') return 'price_yearly';
  return 'price_monthly';
}

function getPlanPrice(plan) {
  if (!plan) return null;
  const interval = detectPlanInterval(plan);
  return plan[getPriceField(interval)] ?? null;
}

function formatPriceDisplay(price) {
  if (price == null) return 'Not Set';
  const n = Number(price);
  if (!Number.isFinite(n)) return 'Not Set';
  return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`;
}

function extractErrText(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

function sortPlans(list) {
  return [...list].sort((a, b) => {
    const ai = DEFAULT_TIER_ORDER.indexOf(a.tier);
    const bi = DEFAULT_TIER_ORDER.indexOf(b.tier);
    if (ai !== -1 && bi !== -1) return ai - bi;
    if (ai !== -1) return -1;
    if (bi !== -1) return 1;
    const so = (a.sort_order ?? 99) - (b.sort_order ?? 99);
    if (so !== 0) return so;
    return String(a.name || a.tier || '').localeCompare(String(b.name || b.tier || ''));
  });
}

function emptyCreateForm() {
  return {
    tier: '',
    name: '',
    description: '',
    interval: 'monthly',
    price: '',
    color: '#1981EC',
    comp_multiplier: '1.5',
    seat_fee_discount_pct: '0',
    tournament_discount_pct: '0',
    guest_passes_per_month: '0',
    max_members: '',
    priority_waitlist: false,
    reserved_seating: false,
    free_food_drinks: false,
    free_parking: false,
  };
}

export default function MembershipPlansPage() {
  useEffect(() => { busEmit.sessionStart('commander-membership-plans'); }, []);
  const router = useRouter();
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  const [venueId, setVenueId] = useState(null);
  const [plans, setPlans] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [savingId, setSavingId] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [editForm, setEditForm] = useState(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createForm, setCreateForm] = useState(emptyCreateForm);
  const [creating, setCreating] = useState(false);
  const [success, setSuccess] = useState(null);
  const [actionError, setActionError] = useState(null);

  useEffect(() => {
    const toLogin = () => {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
    };
    const s = getStaffSession();
    if (!s) { toLogin(); return; }
    try {
      const sd = JSON.parse(s);
      if (!sd?.venue_id) { toLogin(); return; }
      setVenueId(sd.venue_id);
    } catch {
      toLogin();
    }
  }, [router]);

  useEffect(() => {
    if (!success) return;
    const t = setTimeout(() => setSuccess(null), 3500);
    return () => clearTimeout(t);
  }, [success]);

  const fetchPlans = useCallback(async (signal) => {
    if (!venueId) return;
    const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
    setLoading(true);
    setLoadError(null);
    setActionError(null);
    try {
      const res = await commanderFetch(
        `/api/commander/membership-plans?venue_id=${venueId}&include_inactive=true`,
        fetchOpts
      );
      const data = await readJson(res);
      if (apiFailed(res, data)) {
        setLoadError(apiError(res, data, 'Membership Plans'));
        return;
      }
      const list = asArray(apiData(data).plans);
      setPlans(sortPlans(list));
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setLoadError('Could Not Load Membership Plans');
      }
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return;
    const _c = new AbortController();
    fetchPlans(_c.signal);
    return () => _c.abort();
  }, [venueId, fetchPlans]);

  // Sync across tabs when plans or member subscriptions change
  useCommanderSync(venueId, () => fetchPlans(), { entities: ['settings', 'members'] });

  const startEdit = (plan) => {
    const interval = detectPlanInterval(plan);
    const price = getPlanPrice(plan);
    setEditingId(plan.id);
    setActionError(null);
    setEditForm({
      name: plan.name || '',
      description: plan.description || '',
      interval,
      price: price != null ? String(Number(price)) : '',
      color: normalizeSdColor(plan.color, '#1981EC'),
      comp_multiplier: String(plan.comp_multiplier ?? 1.0),
      seat_fee_discount_pct: String(plan.seat_fee_discount_pct ?? 0),
      tournament_discount_pct: String(plan.tournament_discount_pct ?? 0),
      guest_passes_per_month: String(plan.guest_passes_per_month ?? 0),
      max_members: plan.max_members != null ? String(plan.max_members) : '',
      priority_waitlist: Boolean(plan.priority_waitlist),
      reserved_seating: Boolean(plan.reserved_seating),
      free_food_drinks: Boolean(plan.free_food_drinks),
      free_parking: Boolean(plan.free_parking),
      is_active: plan.is_active !== false,
    });
  };

  const closeEditor = () => {
    setEditingId(null);
    setEditForm(null);
    setActionError(null);
  };

  const validatePlanForm = (form) => {
    if (!form.name || !form.name.trim()) return 'Plan Name Is Required';
    const price = parseFloat(form.price);
    if (Number.isNaN(price) || price < 0) return 'Enter A Valid Price (0 Or Higher)';
    const compMult = parseFloat(form.comp_multiplier);
    if (Number.isNaN(compMult) || compMult < 0) return 'Comp Multiplier Must Be 0 Or Higher';
    const seatDisc = parseFloat(form.seat_fee_discount_pct);
    if (Number.isNaN(seatDisc) || seatDisc < 0 || seatDisc > 100) return 'Seat Fee Discount Must Be Between 0 And 100';
    const tourneyDisc = parseFloat(form.tournament_discount_pct);
    if (Number.isNaN(tourneyDisc) || tourneyDisc < 0 || tourneyDisc > 100) return 'Tournament Discount Must Be Between 0 And 100';
    const guestPasses = parseInt(form.guest_passes_per_month || '0', 10);
    if (Number.isNaN(guestPasses) || guestPasses < 0) return 'Guest Passes Must Be 0 Or Higher';
    if (form.max_members !== '' && (Number.isNaN(parseInt(form.max_members, 10)) || parseInt(form.max_members, 10) < 1)) {
      return 'Max Members Must Be At Least 1 Or Blank';
    }
    return null;
  };

  const buildPlanPayload = (form) => {
    const field = getPriceField(form.interval);
    const parsedCompMult = parseFloat(form.comp_multiplier);
    const parsedSeatDisc = parseFloat(form.seat_fee_discount_pct);
    const parsedTourneyDisc = parseFloat(form.tournament_discount_pct);
    const parsedGuestPasses = parseInt(form.guest_passes_per_month || '0', 10);
    return {
      name: form.name.trim(),
      description: form.description.trim(),
      color: normalizeSdColor(form.color, '#1981EC'),
      price_daily: field === 'price_daily' ? parseFloat(form.price) : null,
      price_weekly: field === 'price_weekly' ? parseFloat(form.price) : null,
      price_monthly: field === 'price_monthly' ? parseFloat(form.price) : null,
      price_yearly: field === 'price_yearly' ? parseFloat(form.price) : null,
      comp_multiplier: Number.isFinite(parsedCompMult) ? parsedCompMult : 1.0,
      seat_fee_discount_pct: Number.isFinite(parsedSeatDisc) ? parsedSeatDisc : 0,
      tournament_discount_pct: Number.isFinite(parsedTourneyDisc) ? parsedTourneyDisc : 0,
      guest_passes_per_month: Number.isFinite(parsedGuestPasses) ? parsedGuestPasses : 0,
      max_members: form.max_members === '' ? null : parseInt(form.max_members, 10),
      priority_waitlist: Boolean(form.priority_waitlist),
      reserved_seating: Boolean(form.reserved_seating),
      free_food_drinks: Boolean(form.free_food_drinks),
      free_parking: Boolean(form.free_parking),
      ...(form.is_active !== undefined ? { is_active: Boolean(form.is_active) } : {}),
    };
  };

  const savePlan = async (plan) => {
    if (!editForm || savingId) return;
    const validationErr = validatePlanForm(editForm);
    if (validationErr) {
      setActionError(validationErr);
      return;
    }

    setSavingId(plan.id);
    setActionError(null);
    try {
      const res = await commanderFetch(`/api/commander/membership-plans?venue_id=${venueId}&id=${plan.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildPlanPayload(editForm)),
      });
      const data = await readJson(res);
      if (!res.ok || !data?.success) {
        setActionError(extractErrText(data, `Failed To Save Plan (${res.status})`));
        return;
      }
      setSuccess('Membership Plan Updated');
      closeEditor();
      await fetchPlans();
      broadcastChange('settings');
    } catch {
      setActionError('Network Error. Please Try Again.');
    } finally {
      setSavingId(null);
    }
  };

  const handleToggleActive = (plan) => {
    const nextActive = plan.is_active === false;
    const doToggle = async () => {
      setSavingId(plan.id);
      setActionError(null);
      try {
        const res = await commanderFetch(`/api/commander/membership-plans?venue_id=${venueId}&id=${plan.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ is_active: nextActive }),
        });
        const data = await readJson(res);
        if (!res.ok || !data?.success) {
          setActionError(extractErrText(data, `Failed To Update Plan (${res.status})`));
          return;
        }
        setSuccess(nextActive ? 'Plan Activated' : 'Plan Deactivated');
        await fetchPlans();
        broadcastChange('settings');
      } catch {
        setActionError('Network Error. Please Try Again.');
      } finally {
        setSavingId(null);
      }
    };

    if (!nextActive && (plan.active_member_count || 0) > 0) {
      requestConfirm(
        `${plan.name || plan.tier} Currently Has ${plan.active_member_count} Active Members. Deactivate This Plan For New Sign-Ups?`,
        doToggle,
        { confirmLabel: 'Deactivate Plan', variant: 'warning' }
      );
    } else {
      doToggle();
    }
  };

  const handleCreatePlan = async (e) => {
    e.preventDefault();
    if (creating) return;
    const tierSlug = createForm.tier.trim().toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_-]/g, '');
    if (!tierSlug) {
      setActionError('Tier Key Is Required (Letters And Numbers)');
      return;
    }
    const validationErr = validatePlanForm(createForm);
    if (validationErr) {
      setActionError(validationErr);
      return;
    }

    setCreating(true);
    setActionError(null);
    try {
      const payload = {
        ...buildPlanPayload(createForm),
        tier: tierSlug,
        sort_order: plans.length + 1,
      };
      const res = await commanderFetch(`/api/commander/membership-plans?venue_id=${venueId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await readJson(res);
      if (!res.ok || !data?.success) {
        setActionError(extractErrText(data, `Failed To Create Plan (${res.status})`));
        return;
      }
      setSuccess('Custom Membership Plan Created');
      setShowCreateModal(false);
      setCreateForm(emptyCreateForm());
      await fetchPlans();
      broadcastChange('settings');
    } catch {
      setActionError('Network Error. Please Try Again.');
    } finally {
      setCreating(false);
    }
  };

  const activePlansCount = plans.filter((p) => p.is_active !== false).length;
  const totalActiveSubscribers = plans.reduce((sum, p) => sum + Number(p.active_member_count || 0), 0);

  return (
    <CommanderLayout title="Membership Plans" backHref="/commander/dashboard">
      <SEOHead
        title="Commander - Membership Plans"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />

      <PageBar
        title="Membership Plans"
        summary="Configure Club Membership Tiers, Pricing, Comp Multipliers, Discounts, And VIP Perks. Create Custom Tiers, View Active Subscriber Counts, And Activate Or Deactivate Plans."
        status={`${activePlansCount} Active Plans · ${totalActiveSubscribers} Active Subscribers`}
        className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        innerClassName="max-w-4xl mx-auto"
      >
        <button
          type="button"
          onClick={() => { setActionError(null); setCreateForm(emptyCreateForm()); setShowCreateModal(true); }}
          className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#0C55C0] hover:bg-[#0A4AA8] text-white rounded-lg text-sm font-semibold transition-colors"
        >
          <Plus className="w-4 h-4" /> Add Custom Plan
        </button>
      </PageBar>

      <div className="mp-page">
        {success && <div className="mp-toast ok" role="status">{success}</div>}
        {actionError && !editingId && !showCreateModal && (
          <div className="mp-toast err" role="alert">{actionError}</div>
        )}

        {loading ? (
          <div className="mp-loading">
            <Loader2 size={32} className="animate-spin" aria-label="Loading Plans" />
          </div>
        ) : loadError ? (
          <LoadError message={loadError} onRetry={() => fetchPlans()} />
        ) : plans.length === 0 ? (
          <section className="sd-panel mp-plans" aria-label="Membership Plans">
            <p className="mp-empty">No Membership Plans Are Set Up For This Venue Yet.</p>
          </section>
        ) : (
          <section className="sd-panel mp-plans" aria-label="Membership Plans">
            {plans.map((plan) => {
              const interval = detectPlanInterval(plan);
              const price = getPlanPrice(plan);
              const editing = editingId === plan.id;
              const accent = normalizeSdColor(plan.color, '#1981EC');
              const isInactive = plan.is_active === false;
              const subCount = Number(plan.active_member_count || 0);

              const perkBadges = [];
              if (Number(plan.comp_multiplier || 1) > 1) perkBadges.push(`${Number(plan.comp_multiplier)}x Comps`);
              if (Number(plan.seat_fee_discount_pct || 0) > 0) perkBadges.push(`${Number(plan.seat_fee_discount_pct)}% Off Seat Fee`);
              if (Number(plan.tournament_discount_pct || 0) > 0) perkBadges.push(`${Number(plan.tournament_discount_pct)}% Off Tournaments`);
              if (plan.priority_waitlist) perkBadges.push('Priority Waitlist');
              if (plan.reserved_seating) perkBadges.push('Reserved Seating');
              if (plan.free_food_drinks) perkBadges.push('Free Food & Drinks');
              if (plan.free_parking) perkBadges.push('Free Parking');
              if (Number(plan.guest_passes_per_month || 0) > 0) perkBadges.push(`${plan.guest_passes_per_month} Guest Passes/Mo`);
              if (plan.max_members) perkBadges.push(`Cap: ${plan.max_members} Members`);

              return (
                <article
                  key={plan.id}
                  className={`mp-plan ${isInactive ? 'mp-plan--inactive' : ''}`}
                  data-tier={plan.tier}
                >
                  <div className="mp-plan__top">
                    <div className="mp-plan__copy">
                      <div className="mp-plan__title-row">
                        <span className="mp-plan__dot" style={{ background: accent }} aria-hidden="true" />
                        <h2 className="mp-plan__name">{plan.name || plan.tier}</h2>
                        <span className="mp-plan__tier-tag" style={{ borderColor: `${accent}66`, color: accent }}>
                          {plan.tier}
                        </span>
                        {isInactive && <span className="mp-plan__state">Inactive</span>}
                      </div>
                      {plan.description && <p className="mp-plan__desc">{plan.description}</p>}
                      <div className="mp-plan__meta">
                        <span className="mp-plan__subs">
                          <Users size={13} aria-hidden="true" /> {subCount} Active {subCount === 1 ? 'Subscriber' : 'Subscribers'}
                        </span>
                        {perkBadges.map((b) => (
                          <span key={b} className="mp-plan__perk">
                            <Sparkles size={11} aria-hidden="true" /> {b}
                          </span>
                        ))}
                      </div>
                    </div>

                    {!editing && (
                      <div className="mp-plan__right">
                        <p className="mp-plan__price">
                          {price == null ? 'Not Set' : <>{formatPriceDisplay(price)}<span> {INTERVAL_LABELS[interval]}</span></>}
                        </p>
                        <div className="mp-plan__actions">
                          <button
                            type="button"
                            className="sd-button"
                            onClick={() => startEdit(plan)}
                            aria-label={`Edit ${plan.name || plan.tier} Plan`}
                          >
                            <Edit2 size={14} aria-hidden="true" /> Edit Plan
                          </button>
                          <button
                            type="button"
                            className="sd-button"
                            disabled={savingId === plan.id}
                            onClick={() => handleToggleActive(plan)}
                            aria-label={isInactive ? `Activate ${plan.name || plan.tier}` : `Deactivate ${plan.name || plan.tier}`}
                          >
                            <Power size={14} aria-hidden="true" /> {isInactive ? 'Activate' : 'Deactivate'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Full Inline Plan Editor */}
                  {editing && editForm && (
                    <div className="mp-editor">
                      <div className="mp-editor__grid">
                        <label className="mp-field">
                          <span>Plan Name</span>
                          <input
                            type="text"
                            value={editForm.name}
                            onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))}
                          />
                        </label>
                        <label className="mp-field">
                          <span>Description</span>
                          <input
                            type="text"
                            value={editForm.description}
                            onChange={(e) => setEditForm((f) => ({ ...f, description: e.target.value }))}
                            placeholder="Short Plan Summary"
                          />
                        </label>
                        <label className="mp-field">
                          <span>Billing Interval</span>
                          <select
                            value={editForm.interval}
                            onChange={(e) => setEditForm((f) => ({ ...f, interval: e.target.value }))}
                          >
                            <option value="daily">Daily</option>
                            <option value="weekly">Weekly</option>
                            <option value="monthly">Monthly</option>
                            <option value="yearly">Yearly</option>
                          </select>
                        </label>
                        <label className="mp-field">
                          <span>Price ($)</span>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            inputMode="decimal"
                            value={editForm.price}
                            onChange={(e) => setEditForm((f) => ({ ...f, price: e.target.value }))}
                          />
                        </label>
                        <label className="mp-field">
                          <span>Comp Multiplier (X)</span>
                          <input
                            type="number"
                            step="0.1"
                            min="0"
                            max="100"
                            value={editForm.comp_multiplier}
                            onChange={(e) => setEditForm((f) => ({ ...f, comp_multiplier: e.target.value }))}
                          />
                        </label>
                        <label className="mp-field">
                          <span><Percent size={12} className="inline" /> Seat Fee Discount (%)</span>
                          <input
                            type="number"
                            step="1"
                            min="0"
                            max="100"
                            value={editForm.seat_fee_discount_pct}
                            onChange={(e) => setEditForm((f) => ({ ...f, seat_fee_discount_pct: e.target.value }))}
                          />
                        </label>
                        <label className="mp-field">
                          <span><Percent size={12} className="inline" /> Tournament Discount (%)</span>
                          <input
                            type="number"
                            step="1"
                            min="0"
                            max="100"
                            value={editForm.tournament_discount_pct}
                            onChange={(e) => setEditForm((f) => ({ ...f, tournament_discount_pct: e.target.value }))}
                          />
                        </label>
                        <label className="mp-field">
                          <span><Ticket size={12} className="inline" /> Guest Passes / Month</span>
                          <input
                            type="number"
                            step="1"
                            min="0"
                            value={editForm.guest_passes_per_month}
                            onChange={(e) => setEditForm((f) => ({ ...f, guest_passes_per_month: e.target.value }))}
                          />
                        </label>
                        <label className="mp-field">
                          <span>Max Members Cap (Optional)</span>
                          <input
                            type="number"
                            step="1"
                            min="1"
                            placeholder="Unlimited"
                            value={editForm.max_members}
                            onChange={(e) => setEditForm((f) => ({ ...f, max_members: e.target.value }))}
                          />
                        </label>
                      </div>

                      <div className="mp-checks">
                        {[
                          { key: 'priority_waitlist', label: 'Priority Waitlist' },
                          { key: 'reserved_seating', label: 'Reserved Seating' },
                          { key: 'free_food_drinks', label: 'Free Food & Drinks' },
                          { key: 'free_parking', label: 'Free Parking' },
                          { key: 'is_active', label: 'Active Plan' },
                        ].map((item) => (
                          <label key={item.key} className="mp-check">
                            <input
                              type="checkbox"
                              checked={Boolean(editForm[item.key])}
                              onChange={(e) => setEditForm((f) => ({ ...f, [item.key]: e.target.checked }))}
                            />
                            <span>{item.label}</span>
                          </label>
                        ))}
                      </div>

                      <div className="mp-color-row">
                        <span className="mp-color-row__label">Plan Accent Color</span>
                        <SdSwatchPicker
                          label={editForm.name || 'Plan'}
                          value={editForm.color}
                          onChange={(hex) => setEditForm((f) => ({ ...f, color: hex }))}
                        />
                      </div>

                      {actionError && <p className="mp-plan__error" role="alert">{actionError}</p>}

                      <div className="mp-editor__footer">
                        <button type="button" className="sd-button" onClick={closeEditor}>Cancel</button>
                        <button
                          type="button"
                          className="sd-button sd-primary"
                          disabled={savingId === plan.id}
                          onClick={() => savePlan(plan)}
                        >
                          {savingId === plan.id
                            ? <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                            : <Check size={14} aria-hidden="true" />} Save Plan
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </section>
        )}
      </div>

      {/* Add Custom Plan Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/70" onClick={() => !creating && setShowCreateModal(false)} />
          <div className="relative bg-[#0A1829] border border-[#445E77] rounded-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto shadow-2xl">
            <div className="sticky top-0 bg-[#0A1829] border-b border-[#445E77] px-5 py-4 flex items-center justify-between z-10">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-[#86DAFF]" />
                <h3 className="text-base font-bold text-[#F2F7FF]">Add Custom Membership Plan</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="p-1.5 hover:bg-[#132A42] rounded-lg text-[#BDD0E2]"
                aria-label="Close Custom Plan Modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreatePlan} className="p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="mp-field">
                  <span>Tier Key (VIP, Founders)</span>
                  <input
                    type="text"
                    required
                    placeholder="vip"
                    value={createForm.tier}
                    onChange={(e) => setCreateForm((f) => ({ ...f, tier: e.target.value }))}
                  />
                </label>
                <label className="mp-field">
                  <span>Plan Name</span>
                  <input
                    type="text"
                    required
                    placeholder="VIP Founders Club"
                    value={createForm.name}
                    onChange={(e) => setCreateForm((f) => ({ ...f, name: e.target.value }))}
                  />
                </label>
                <label className="mp-field sm:col-span-2">
                  <span>Description</span>
                  <input
                    type="text"
                    placeholder="Priority Waitlist, 2x Comps, And Free Parking"
                    value={createForm.description}
                    onChange={(e) => setCreateForm((f) => ({ ...f, description: e.target.value }))}
                  />
                </label>
                <label className="mp-field">
                  <span>Billing Interval</span>
                  <select
                    value={createForm.interval}
                    onChange={(e) => setCreateForm((f) => ({ ...f, interval: e.target.value }))}
                  >
                    <option value="daily">Daily</option>
                    <option value="weekly">Weekly</option>
                    <option value="monthly">Monthly</option>
                    <option value="yearly">Yearly</option>
                  </select>
                </label>
                <label className="mp-field">
                  <span>Price ($)</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    placeholder="99.00"
                    value={createForm.price}
                    onChange={(e) => setCreateForm((f) => ({ ...f, price: e.target.value }))}
                  />
                </label>
                <label className="mp-field">
                  <span>Comp Multiplier (X)</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    value={createForm.comp_multiplier}
                    onChange={(e) => setCreateForm((f) => ({ ...f, comp_multiplier: e.target.value }))}
                  />
                </label>
                <label className="mp-field">
                  <span>Seat Fee Discount (%)</span>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    max="100"
                    value={createForm.seat_fee_discount_pct}
                    onChange={(e) => setCreateForm((f) => ({ ...f, seat_fee_discount_pct: e.target.value }))}
                  />
                </label>
                <label className="mp-field">
                  <span>Tournament Discount (%)</span>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    max="100"
                    value={createForm.tournament_discount_pct}
                    onChange={(e) => setCreateForm((f) => ({ ...f, tournament_discount_pct: e.target.value }))}
                  />
                </label>
                <label className="mp-field">
                  <span>Guest Passes / Month</span>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    value={createForm.guest_passes_per_month}
                    onChange={(e) => setCreateForm((f) => ({ ...f, guest_passes_per_month: e.target.value }))}
                  />
                </label>
                <label className="mp-field sm:col-span-2">
                  <span>Max Members Cap (Optional)</span>
                  <input
                    type="number"
                    step="1"
                    min="1"
                    placeholder="Leave Blank For Unlimited"
                    value={createForm.max_members}
                    onChange={(e) => setCreateForm((f) => ({ ...f, max_members: e.target.value }))}
                  />
                </label>
              </div>

              <div className="mp-checks">
                {[
                  { key: 'priority_waitlist', label: 'Priority Waitlist' },
                  { key: 'reserved_seating', label: 'Reserved Seating' },
                  { key: 'free_food_drinks', label: 'Free Food & Drinks' },
                  { key: 'free_parking', label: 'Free Parking' },
                ].map((item) => (
                  <label key={item.key} className="mp-check">
                    <input
                      type="checkbox"
                      checked={Boolean(createForm[item.key])}
                      onChange={(e) => setCreateForm((f) => ({ ...f, [item.key]: e.target.checked }))}
                    />
                    <span>{item.label}</span>
                  </label>
                ))}
              </div>

              <div className="mp-color-row">
                <span className="mp-color-row__label">Plan Accent Color</span>
                <SdSwatchPicker
                  label="Custom Plan"
                  value={createForm.color}
                  onChange={(hex) => setCreateForm((f) => ({ ...f, color: hex }))}
                />
              </div>

              {actionError && <p className="mp-plan__error" role="alert">{actionError}</p>}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="sd-button"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="sd-button sd-primary"
                >
                  {creating ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} Create Plan
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog />

      <InlineStyle css={`
        .mp-page { max-width: 920px; margin: 0 auto; padding: 12px clamp(8px, 2vw, 24px) 96px; }
        .mp-loading { display: flex; justify-content: center; padding: 80px 0; color: #86DAFF; }
        .mp-plans { display: grid; gap: 0; }
        .mp-plan { padding: 16px 8px; border-bottom: 1px solid #1d3550; }
        .mp-plan:last-of-type { border-bottom: 0; }
        .mp-plan--inactive { opacity: 0.72; }
        .mp-plan__top { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 16px; }
        .mp-plan__copy { flex: 1 1 280px; min-width: 0; }
        .mp-plan__title-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
        .mp-plan__dot { width: 10px; height: 10px; border-radius: 50%; flex-shrink: 0; }
        .mp-plan__name { margin: 0; color: #F2F7FF; font: 700 clamp(1.15rem, 2.6vw, 1.45rem)/1.15 var(--sd-type); }
        .mp-plan__tier-tag { font-size: .7rem; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; padding: 2px 8px; border: 1px solid #445E77; border-radius: 999px; }
        .mp-plan__state { padding: 2px 8px; border-radius: 999px; background: rgba(239, 68, 68, 0.16); color: #F87171; font-size: .72rem; font-weight: 700; }
        .mp-plan__desc { margin: 6px 0 0; color: #BDD0E2; font-size: .86rem; }
        .mp-plan__meta { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
        .mp-plan__subs { display: inline-flex; align-items: center; gap: 5px; padding: 3px 9px; border-radius: 999px; background: #132A42; color: #86DAFF; font-size: .75rem; font-weight: 700; }
        .mp-plan__perk { display: inline-flex; align-items: center; gap: 4px; padding: 3px 9px; border-radius: 999px; background: rgba(16, 185, 129, 0.12); border: 1px solid rgba(16, 185, 129, 0.28); color: #A7F3D0; font-size: .72rem; font-weight: 600; }
        .mp-plan__right { display: flex; flex-direction: column; align-items: flex-end; gap: 8px; }
        .mp-plan__price { margin: 0; color: #F2F7FF; font: 700 clamp(1.25rem, 3vw, 1.65rem)/1 var(--sd-type); font-variant-numeric: tabular-nums; }
        .mp-plan__price span { color: #BDD0E2; font-size: .58em; font-weight: 600; }
        .mp-plan__actions { display: flex; flex-wrap: wrap; gap: 8px; }
        .mp-editor { margin-top: 14px; padding: 16px; border-radius: 12px; background: #071420; border: 1px solid #445E77; display: grid; gap: 14px; }
        .mp-editor__grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; }
        .mp-field { display: flex; flex-direction: column; gap: 5px; }
        .mp-field > span { font-size: .75rem; font-weight: 600; color: #BDD0E2; }
        .mp-field input, .mp-field select { width: 100%; min-height: 40px; padding: 8px 10px; border-radius: 8px; border: 1px solid #445E77; background: #0A1829; color: #F2F7FF; font-size: .9rem; }
        .mp-checks { display: flex; flex-wrap: wrap; gap: 12px 18px; }
        .mp-check { display: inline-flex; align-items: center; gap: 7px; font-size: .84rem; color: #F2F7FF; cursor: pointer; }
        .mp-color-row { display: flex; flex-direction: column; gap: 6px; }
        .mp-color-row__label { font-size: .75rem; font-weight: 600; color: #BDD0E2; }
        .mp-editor__footer { display: flex; justify-content: flex-end; gap: 8px; }
        .mp-plan__error { margin: 0; color: #F87171; font-size: .82rem; font-weight: 600; }
        .mp-empty { margin: 0; padding: 28px 8px; color: #BDD0E2; text-align: center; }
        .mp-toast { position: fixed; top: 84px; left: 50%; transform: translateX(-50%); z-index: 60; padding: 10px 18px; border-radius: 10px; font-weight: 700; color: #fff; box-shadow: 0 8px 24px rgba(0,0,0,0.45); }
        .mp-toast.ok { background: #166534; }
        .mp-toast.err { background: #991B1B; }
      `} />
    </CommanderLayout>
  );
}
