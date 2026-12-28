/**
 * Membership Plans - /commander/membership-plans
 *
 * Full Table Captain 1:1+ Membership Plan management:
 * - Standard Billing Periods And Custom Access Plans
 * - Separate Earned Rewards Rules
 * - Live active subscriber counts per tier
 * - Inline full plan editor (name, description, decimal pricing, perks, discounts, color swatch, active toggle)
 * - Add Custom Plan modal with #SMARTERDESIGN SdSwatchPicker
 * - Manager/owner-gated writes with clean error surfacing and LoadError recovery
 * NO EMOJIS (per /no-emoji-commander)
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useFormExitGuard, useFormViewport } from '@smarter-poker/commander-shared/hooks/useFormExitGuard';
import { useRouter } from 'next/router';
import {
  Loader2, Check, Plus, Edit2, Users, Sparkles, X,
  Power, ShieldCheck, Percent, Ticket, RefreshCw, QrCode, Copy, Download, Printer,
} from 'lucide-react';
import QRCode from 'qrcode';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import SEOHead from '../../src/components/seo/SEOHead';
import { getStaffSession, getStaffData } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinDialog } from '../../src/components/commander/shared/Satin';
import SdSwatchPicker from '../../src/components/commander/shared/SdSwatchPicker';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import { apiData, apiError, apiFailed, asArray, asObject, readJson } from '../../src/lib/commander/apiShape';
import { STANDARD_MEMBERSHIP_PERIODS, isEarnedRewardPlan } from '../../src/lib/commander/venueRewards';
import { normalizeSdColor } from '../../src/lib/commander/sdPalette';

const VenueRewardRules = dynamic(
  () => import('../../src/components/commander/members/VenueRewards').then((m) => m.VenueRewardRules),
  { ssr: false }
);

const LoyaltyRulesEditor = dynamic(
  () => import('../../src/components/commander/members/LoyaltyRulesEditor'),
  { ssr: false }
);
const FloorHostSettings = dynamic(
  () => import('../../src/components/commander/members/FloorHostSettings'),
  { ssr: false },
);
const MemberMessagesSettings = dynamic(
  () => import('../../src/components/commander/members/MemberMessagesSettings'),
  { ssr: false }
);
const MembershipLifecycleAdmin = dynamic(
  () => import('../../src/components/commander/members/MembershipLifecycleAdmin'),
  { ssr: false }
);
const GiftPassesPanel = dynamic(
  () => import('../../src/components/commander/members/GiftPassesPanel'),
  { ssr: false }
);

const DEFAULT_TIER_ORDER = STANDARD_MEMBERSHIP_PERIODS;
const ACCESS_LABELS = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' };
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
    color: '#F2F7FF',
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

function buildSelfRenewalQrCells(payload) {
  const text = String(payload || '/commander/kiosk?mode=renew');
  const { modules } = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const size = modules.size;
  const cells = [];
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules.data[r * size + c]) cells.push({ r, c });
    }
  }
  return { size, cells };
}

function escapePrintText(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function printRenewalCounterTent({ venueName, planName, fullUrl, qrMatrix }) {
  if (typeof document === 'undefined' || !qrMatrix) return;
  const rects = qrMatrix.cells
    .map((cell) => `<rect x="${cell.c}" y="${cell.r}" width="1" height="1" fill="#000000" />`)
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="-2 -2 ${qrMatrix.size + 4} ${qrMatrix.size + 4}" shape-rendering="crispEdges"><rect x="-2" y="-2" width="${qrMatrix.size + 4}" height="${qrMatrix.size + 4}" fill="#ffffff" />${rects}</svg>`;
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>Self-Renewal Counter Tent</title>
<style>
  @page { size: letter portrait; margin: 16mm; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, sans-serif; color: #000; background: #fff; margin: 0; }
  .tent { max-width: 440px; margin: 24px auto; border: 3px solid #000; padding: 28px; text-align: center; }
  .venue { font-size: 13px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.14em; margin: 0 0 6px; }
  h1 { font-size: 26px; font-weight: 900; margin: 0 0 8px; }
  .plan { font-size: 16px; font-weight: 700; margin: 0 0 18px; }
  .qr { display: inline-block; padding: 12px; border: 2px solid #000; margin-bottom: 16px; }
  .note { font-size: 13px; margin: 0 0 8px; }
  .url { font-size: 11px; font-family: monospace; word-break: break-all; margin: 0; }
</style></head><body>
<div class="tent">
  <p class="venue">${escapePrintText(venueName || 'Club Commander Poker Room')}</p>
  <h1>Scan To Renew Membership</h1>
  <p class="plan">${escapePrintText(planName || 'Club Membership Self-Renewal')}</p>
  <div class="qr">${svg}</div>
  <p class="note">Point Your Phone Camera At This Code To Renew Your Membership Or Confirm Auto-Renew.</p>
  <p class="url">${escapePrintText(fullUrl)}</p>
</div>
</body></html>`;
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);
  const doc = iframe.contentWindow?.document;
  if (!doc) {
    document.body.removeChild(iframe);
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
  };
  setTimeout(() => {
    try {
      iframe.contentWindow?.addEventListener?.('afterprint', cleanup, { once: true });
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } catch {
      cleanup();
    } finally {
      setTimeout(cleanup, 60000);
    }
  }, 150);
}

function downloadRenewalQrPng({ qrMatrix, filename, title }) {
  if (typeof document === 'undefined' || !qrMatrix) return;
  const scale = 12;
  const quiet = 3;
  const total = (qrMatrix.size + quiet * 2) * scale;
  const headerH = title ? 48 : 16;
  const canvas = document.createElement('canvas');
  canvas.width = total;
  canvas.height = total + headerH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (title) {
    ctx.fillStyle = '#040D18';
    ctx.font = 'bold 18px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(String(title).slice(0, 38), canvas.width / 2, 30);
  }
  ctx.fillStyle = '#040D18';
  for (const cell of qrMatrix.cells) {
    ctx.fillRect((cell.c + quiet) * scale, headerH + (cell.r + quiet) * scale, scale, scale);
  }
  const link = document.createElement('a');
  link.download = filename;
  link.href = canvas.toDataURL('image/png');
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export default function MembershipPlansPage() {
  useEffect(() => { busEmit.sessionStart('commander-membership-plans'); }, []);
  const router = useRouter();
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [plans, setPlans] = useState([]);
  const [paidMembershipsEnabled, setPaidMembershipsEnabled] = useState(true);
  const [publishMembershipPlans, setPublishMembershipPlans] = useState(false);
  const [updatingVenuePref, setUpdatingVenuePref] = useState(false);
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
  const [autoRenewConfigs, setAutoRenewConfigs] = useState({});
  const [autoRenewSummary, setAutoRenewSummary] = useState({ total_plans: 0, enabled_plans: 0, active_members: 0, covered_members: 0 });
  const [selfRenewalPortalPath, setSelfRenewalPortalPath] = useState('');
  const [togglingAutoRenewId, setTogglingAutoRenewId] = useState(null);
  const [showAutoRenewModal, setShowAutoRenewModal] = useState(false);
  const [qrPlanId, setQrPlanId] = useState('');
  const [qrGraceDays, setQrGraceDays] = useState('7');
  const [qrReminderDays, setQrReminderDays] = useState('5');
  const [copiedPortal, setCopiedPortal] = useState(false);
  const [rewardsActive, setRewardsActive] = useState(false);
  const copyTimerRef = useRef(null);

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  const initialEdit = useRef(null);
  const initialRevision = useRef(null);
  const requestId = useRef(null);
  const createSortOrder = useRef(0);
  const formSaving = useRef(false);
  const dirtyEdit = editingId != null && JSON.stringify(editForm) !== JSON.stringify(initialEdit.current);
  const dirtyCreate = showCreateModal && JSON.stringify(createForm) !== JSON.stringify(emptyCreateForm());
  const canLeave = useFormExitGuard(dirtyEdit || dirtyCreate, creating || !!savingId);
  const overlay = useFormViewport(showCreateModal);

  function dismissCreate() {
    if (!formSaving.current && canLeave()) setShowCreateModal(false);
  }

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
      if (sd.venue_name) setVenueName(sd.venue_name);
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
      const payloadData = apiData(data);
      const list = asArray(payloadData.plans);
      setPlans(sortPlans(list.filter((plan) => !isEarnedRewardPlan(plan))));
      if (typeof payloadData.paid_memberships_enabled === 'boolean') {
        setPaidMembershipsEnabled(payloadData.paid_memberships_enabled);
      }
      if (typeof payloadData.publish_membership_plans === 'boolean') {
        setPublishMembershipPlans(payloadData.publish_membership_plans);
      }

      // Load auto-renew enrollment configs & self-renewal portal metadata (non-blocking)
      try {
        const arRes = await commanderFetch(
          `/api/commander/memberships/auto-renew?venue_id=${venueId}`,
          fetchOpts
        );
        const arJson = await readJson(arRes);
        if (!apiFailed(arRes, arJson)) {
          const arData = apiData(arJson);
          setAutoRenewConfigs(asObject(arData.configs));
          setAutoRenewSummary(asObject(arData.summary));
          if (typeof arData.self_renewal_portal_path === 'string') {
            setSelfRenewalPortalPath(arData.self_renewal_portal_path);
          }
        }
      } catch {
        // Auto-renew panel remains available with defaults
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setLoadError('Could Not Load Membership Plans');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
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
    if (formSaving.current || !canLeave()) return;
    initialRevision.current = plan.updated_at;
    const interval = detectPlanInterval(plan);
    const price = getPlanPrice(plan);
    setEditingId(plan.id);
    setActionError(null);
    initialEdit.current = {
      name: plan.name || '',
      description: plan.description || '',
      interval,
      price: price != null ? String(Number(price)) : '',
      color: normalizeSdColor(plan.color, '#1054AE'),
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
      price_change_policy: plan.price_change_policy || 'apply_at_next_renewal',
    };
    setEditForm(initialEdit.current);
  };

  const closeEditor = () => {
    setEditingId(null);
    setEditForm(null);
    setActionError(null);
  };

  const validatePlanForm = (form) => {
    if (!form.name || !form.name.trim()) return 'Plan Name Is Required';
    if (isEarnedRewardPlan({ name: form.name })) {
      return 'Standard, Gold, Platinum, And VIP Are Earned Rewards Tiers, Not Paid Plans. Choose A Paid Access Plan Name.';
    }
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
      color: normalizeSdColor(form.color, '#1054AE'),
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
      ...(form.price_change_policy ? { price_change_policy: form.price_change_policy } : {}),
      ...(form.is_active !== undefined ? { is_active: Boolean(form.is_active) } : {}),
    };
  };

  const savePlan = async (plan) => {
    if (!editForm || savingId || formSaving.current) return;
    const validationErr = validatePlanForm(editForm);
    if (validationErr) {
      setActionError(validationErr);
      return;
    }

    formSaving.current = true;
    setSavingId(plan.id);
    setActionError(null);
    try {
      const res = await commanderFetch(`/api/commander/membership-plans?venue_id=${venueId}&id=${plan.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...buildPlanPayload(editForm), expected_updated_at: initialRevision.current }),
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
      formSaving.current = false;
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
        `${plan.name || ACCESS_LABELS[plan.tier] || 'Custom Access'} Currently Has ${plan.active_member_count} Active Members. Deactivate This Plan For New Sign-Ups?`,
        doToggle,
        { confirmLabel: 'Deactivate Plan', variant: 'warning' }
      );
    } else {
      doToggle();
    }
  };

  const handleCreatePlan = async (e) => {
    e.preventDefault();
    if (creating || formSaving.current) return;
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

    formSaving.current = true;
    setCreating(true);
    setActionError(null);
    try {
      requestId.current ??= window.crypto.randomUUID();
      const payload = {
        ...buildPlanPayload(createForm),
        tier: tierSlug,
        sort_order: createSortOrder.current,
      };
      const res = await commanderFetch(`/api/commander/membership-plans?venue_id=${venueId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestId.current },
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
      formSaving.current = false;
      setCreating(false);
    }
  };

  const openAutoRenewModal = (plan = null) => {
    const targetPlan = plan || plans[0] || null;
    const pid = targetPlan?.id != null ? String(targetPlan.id) : '';
    const existing = pid ? asObject(autoRenewConfigs[pid]) : {};
    setQrPlanId(pid);
    setQrGraceDays(String(existing.grace_period_days ?? 7));
    setQrReminderDays(String(existing.reminder_days_before ?? 5));
    setCopiedPortal(false);
    setActionError(null);
    setShowAutoRenewModal(true);
  };

  const handleSaveAutoRenew = async (plan, nextEnabled, overrides = {}) => {
    if (!plan || !venueId || togglingAutoRenewId) return;
    const pid = String(plan.id);
    const existing = asObject(autoRenewConfigs[pid]);
    const graceDays = overrides.grace_period_days !== undefined
      ? parseInt(overrides.grace_period_days, 10)
      : (existing.grace_period_days ?? 7);
    const reminderDays = overrides.reminder_days_before !== undefined
      ? parseInt(overrides.reminder_days_before, 10)
      : (existing.reminder_days_before ?? 5);

    if (Number.isNaN(graceDays) || graceDays < 0 || graceDays > 60) {
      setActionError('Grace Period Days Must Be Between 0 And 60');
      return;
    }
    if (Number.isNaN(reminderDays) || reminderDays < 0 || reminderDays > 30) {
      setActionError('Reminder Days Before Must Be Between 0 And 30');
      return;
    }

    setTogglingAutoRenewId(pid);
    setActionError(null);
    try {
      const res = await commanderFetch('/api/commander/memberships/auto-renew', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          plan_id: plan.id,
          auto_renew_enabled: Boolean(nextEnabled),
          grace_period_days: graceDays,
          reminder_days_before: reminderDays,
          billing_cycle: detectPlanInterval(plan),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setActionError(extractErrText(json, `Failed To Update Auto-Renew (${res.status})`));
        return;
      }
      const savedCfg = asObject(apiData(json).config);
      setAutoRenewConfigs((prev) => {
        const nextConfigs = {
          ...prev,
          [pid]: { ...asObject(prev[pid]), ...savedCfg },
        };
        const enabledPlans = plans.filter((p) => nextConfigs[String(p.id)]?.auto_renew_enabled);
        setAutoRenewSummary((prevSum) => ({
          ...prevSum,
          total_plans: plans.length,
          enabled_plans: enabledPlans.length,
          active_members: plans.reduce((sum, p) => sum + Number(p.active_member_count || 0), 0),
          covered_members: enabledPlans.reduce((sum, p) => sum + Number(p.active_member_count || 0), 0),
        }));
        return nextConfigs;
      });
      setSuccess(nextEnabled ? 'Auto-Renew Enabled For Plan' : 'Auto-Renew Disabled For Plan');
      broadcastChange('settings');
    } catch {
      setActionError('Network Error. Please Try Again.');
    } finally {
      setTogglingAutoRenewId(null);
    }
  };

  const handleCopyRenewalLink = (path) => {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const fullUrl = `${origin}${path}`;
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      setActionError('Clipboard Access Is Unavailable In This Browser');
      return;
    }
    navigator.clipboard.writeText(fullUrl)
      .then(() => {
        setCopiedPortal(true);
        setSuccess('Self-Renewal Portal Link Copied');
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => setCopiedPortal(false), 2500);
      })
      .catch(() => {
        setActionError('Could Not Copy Self-Renewal Link');
      });
  };

  const handleToggleVenueSetting = async (key, nextValue, okMessage) => {
    if (!venueId || updatingVenuePref) return;
    setUpdatingVenuePref(true);
    setActionError(null);
    try {
      const res = await commanderFetch('/api/commander/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [key]: Boolean(nextValue) }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setActionError(extractErrText(json, 'Could Not Update Venue Setting'));
        return;
      }
      if (key === 'paid_memberships_enabled') setPaidMembershipsEnabled(Boolean(nextValue));
      if (key === 'publish_membership_plans') setPublishMembershipPlans(Boolean(nextValue));
      setSuccess(okMessage);
      await fetchPlans();
      broadcastChange('settings');
    } catch {
      setActionError('Network Error. Please Try Again.');
    } finally {
      setUpdatingVenuePref(false);
    }
  };

  const activePlansCount = plans.filter((p) => p.is_active !== false).length;
  const totalActiveSubscribers = plans.reduce((sum, p) => sum + Number(p.active_member_count || 0), 0);
  const autoRenewEnabledCount = Object.values(autoRenewConfigs).filter((c) => c?.auto_renew_enabled).length;
  const selectedQrPlan = plans.find((p) => String(p.id) === String(qrPlanId)) || plans[0] || null;
  const selectedQrCfg = selectedQrPlan ? asObject(autoRenewConfigs[String(selectedQrPlan.id)]) : {};
  const activeRenewalPath = selectedQrCfg.self_renewal_path
    || (selectedQrPlan && venueId
      ? `/commander/kiosk?venue=${encodeURIComponent(String(venueId))}&mode=renew&plan=${encodeURIComponent(String(selectedQrPlan.id))}`
      : selfRenewalPortalPath || `/commander/kiosk?venue=${encodeURIComponent(String(venueId || ''))}&mode=renew`);
  const activeRenewalFullUrl = typeof window !== 'undefined'
    ? `${window.location.origin}${activeRenewalPath}`
    : `https://commander.smarter.poker${activeRenewalPath}`;
  const qrMatrix = useMemo(
    () => buildSelfRenewalQrCells(activeRenewalFullUrl),
    [activeRenewalFullUrl]
  );

  return (
    <CommanderLayout title="Membership Plans" backHref="/commander/dashboard">
      <SEOHead
        title="Commander - Membership Plans"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />

      <PageBar
        title="Membership Plans"
        summary={rewardsActive
          ? 'Manage Daily, Weekly, Monthly, And Yearly Access, Custom Plans, And Earned Rewards.'
          : 'Manage Daily, Weekly, Monthly, And Yearly Access And Custom Plans.'}
        status={`${activePlansCount} Active Plans · ${totalActiveSubscribers} Active Subscribers · ${autoRenewEnabledCount} Auto-Renew`}
        className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        innerClassName="max-w-4xl mx-auto"
      >
        <div className="flex flex-wrap items-center gap-2">
          {venueId && (
            <SatinButton variant="secondary"
              type="button"
              onClick={async () => {
                try {
                  const { buildLobbyRewardsQrPosterHtml, printHtml } = await import('../../src/lib/commander/receiptTemplates');
                  const html = buildLobbyRewardsQrPosterHtml({
                    venueName: venueName || 'Poker Club',
                    programName: 'Earned Venue Rewards',
                    rewardsUrl: `https://commander.smarter.poker/commander/rewards/${venueId}`,
                  });
                  printHtml(html);
                } catch { /* non-fatal */ }
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 hover:bg-[#1E3A5F] border border-[#445E77] text-[#F2F7FF] rounded-lg text-sm font-semibold transition-colors"
            >
              <Printer className="w-4 h-4" /> Print Lobby QR Sign
            </SatinButton>
          )}
          <SatinButton variant="secondary"
            type="button"
            onClick={() => openAutoRenewModal(plans[0] || null)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 hover:bg-[#1E3A5F] border border-[#445E77] text-[#F2F7FF] rounded-lg text-sm font-semibold transition-colors"
          >
            <QrCode className="w-4 h-4" /> Auto-Renew & Self-Renewal QR
          </SatinButton>
          <SatinButton variant="primary"
            type="button"
            onClick={() => {
              if (formSaving.current || !canLeave()) return;
              closeEditor();
              requestId.current = null;
              createSortOrder.current = plans.length + 1;
              setCreateForm(emptyCreateForm());
              setShowCreateModal(true);
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 hover:bg-[#1054AE] text-white rounded-lg text-sm font-semibold transition-colors"
          >
            <Plus className="w-4 h-4" /> Add Custom Plan
          </SatinButton>
        </div>
      </PageBar>

      <div className="mp-page">
        {venueId && (
          <VenueRewardRules
            key={venueId}
            venueId={venueId}
            venueName={venueName}
            hideUntilConfigured
            onStatusChange={setRewardsActive}
          />
        )}
        {venueId && !loading && !loadError && paidMembershipsEnabled && (
          <div className="mb-4">
            <MembershipLifecycleAdmin
              venueId={venueId}
              plans={plans}
              canManage={['owner', 'manager', 'admin'].includes(String(getStaffData()?.role || '').toLowerCase())}
            />
            <div className="mt-4">
              <LoyaltyRulesEditor
                venueId={venueId}
                canManage={['owner', 'manager', 'admin'].includes(String(getStaffData()?.role || '').toLowerCase())}
              />
            </div>
            <div className="mt-4">
              <FloorHostSettings venueId={venueId} />
            </div>
            <div className="mt-4">
              <GiftPassesPanel venueId={venueId} plans={plans} />
            </div>
          </div>
        )}
        {venueId && !loading && !loadError && ['owner', 'manager', 'admin'].includes(String(getStaffData()?.role || '').toLowerCase()) && (
          <div className="mb-4">
            <MemberMessagesSettings venueId={venueId} />
          </div>
        )}
        {!loading && !loadError && paidMembershipsEnabled && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#35506B] bg-[#071420] px-4 py-2.5 text-xs">
            <label className="inline-flex items-center gap-2 text-[#F2F7FF] cursor-pointer">
              <input
                type="checkbox"
                disabled={updatingVenuePref}
                checked={publishMembershipPlans}
                onChange={(e) => handleToggleVenueSetting(
                  'publish_membership_plans',
                  e.target.checked,
                  e.target.checked ? 'Membership Plans Published On Public Venue Page' : 'Membership Plans Hidden From Public Venue Page'
                )}
              />
              <span>Publish Active Membership Plans On Public Venue Page &amp; Poker Near Me</span>
            </label>
            <span className="text-[#9FB3C8]">
              {publishMembershipPlans ? 'Public Listing Active' : 'Private To Room Staff'}
            </span>
          </div>
        )}
        {!loading && !loadError && !paidMembershipsEnabled && plans.length > 0 && (
          <div
            role="status"
            data-testid="paid-memberships-disabled-banner"
            className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#445E77] bg-[#071420] px-4 py-3 text-xs"
          >
            <div>
              <p className="text-sm font-bold text-white">Paid Memberships Are Turned Off For This Room</p>
              <p className="text-[#BDD0E2]">
                Existing Plan Records Are Preserved Below, But Paid Access Sales And Public Plan Listings Are Paused.
              </p>
            </div>
            <SatinButton
              type="button"
              variant="primary"
              size="sm"
              disabled={updatingVenuePref}
              onClick={() => handleToggleVenueSetting('paid_memberships_enabled', true, 'Paid Membership Plans Enabled')}
            >
              Enable Paid Membership Plans
            </SatinButton>
          </div>
        )}
        {success && <div className="mp-toast ok" role="status">{success}</div>}
        {actionError && !editingId && !showCreateModal && !showAutoRenewModal && (
          <div className="mp-toast err" role="alert">{actionError}</div>
        )}

        {loading ? (
          <div className="mp-loading">
            <Loader2 size={32} className="animate-spin" aria-label="Loading Plans" />
          </div>
        ) : loadError ? (
          <LoadError message={loadError} onRetry={() => fetchPlans()} />
        ) : !paidMembershipsEnabled && plans.length === 0 ? (
          <section className="sd-panel mp-plans p-6 text-center space-y-3" aria-label="Membership Plans">
            <p className="text-base font-bold text-white">Paid Memberships Are Turned Off For This Room</p>
            <p className="text-sm text-[#BDD0E2]">
              Home Games And Charity Rooms Can Run Free Access Or Turn On Paid Membership Plans Anytime.
            </p>
            <SatinButton
              type="button"
              variant="primary"
              disabled={updatingVenuePref}
              onClick={() => handleToggleVenueSetting('paid_memberships_enabled', true, 'Paid Membership Plans Enabled')}
            >
              Enable Paid Membership Plans
            </SatinButton>
          </section>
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
              const accent = normalizeSdColor(plan.color, '#1054AE');
              const isInactive = plan.is_active === false;
              const subCount = Number(plan.active_member_count || 0);
              const arCfg = asObject(autoRenewConfigs[String(plan.id)]);
              const autoRenewOn = Boolean(arCfg.auto_renew_enabled);
              const graceDaysDisplay = arCfg.grace_period_days ?? 7;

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
                          {ACCESS_LABELS[plan.tier] || 'Custom Access'}
                        </span>
                        {isInactive && <span className="mp-plan__state">Inactive</span>}
                      </div>
                      {plan.description && <p className="mp-plan__desc">{plan.description}</p>}
                      <div className="mp-plan__meta">
                        <span className="mp-plan__subs">
                          <Users size={13} aria-hidden="true" /> {subCount} Active {subCount === 1 ? 'Subscriber' : 'Subscribers'}
                        </span>
                        {autoRenewOn && (
                          <span className="mp-plan__autorenew">
                            <RefreshCw size={11} aria-hidden="true" /> Auto-Renew Active · {graceDaysDisplay}-Day Grace
                          </span>
                        )}
                        {plan.price_change_policy === 'grandfather_existing' && (
                          <span className="mp-plan__perk">
                            <ShieldCheck size={11} aria-hidden="true" /> Existing Members Grandfathered
                          </span>
                        )}
                        {perkBadges.map((b) => (
                          <span key={b} className="mp-plan__perk">
                            <Sparkles size={11} aria-hidden="true" /> {b}
                          </span>
                        ))}
                      </div>
                      {Array.isArray(plan.price_history) && plan.price_history.length > 0 && (
                        <details className="mt-2 text-xs text-[#9FB3C8]">
                          <summary className="cursor-pointer font-semibold text-[#BDD0E2] hover:text-white">
                            Price History ({plan.price_history.length} {plan.price_history.length === 1 ? 'Change' : 'Changes'})
                          </summary>
                          <ul className="mt-1.5 space-y-1 pl-3 border-l border-[#35506B]">
                            {plan.price_history.slice(0, 5).map((entry, idx) => (
                              <li key={`${plan.id}-ph-${idx}`} className="flex flex-wrap gap-x-2">
                                <span className="font-semibold text-[#F2F7FF]">
                                  {entry.previous_price != null ? formatPriceDisplay(entry.previous_price) : 'Unset'} → {entry.new_price != null ? formatPriceDisplay(entry.new_price) : 'Unset'}
                                </span>
                                <span>
                                  ({entry.policy === 'grandfather_existing' ? 'Grandfathered Existing' : 'Apply At Next Renewal'})
                                </span>
                                {entry.changed_by && <span>· {entry.changed_by}</span>}
                                {entry.changed_at && (
                                  <span>· {new Date(entry.changed_at).toLocaleDateString()}</span>
                                )}
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </div>

                    {!editing && (
                      <div className="mp-plan__right">
                        <p className="mp-plan__price">
                          {price == null ? 'Not Set' : <>{formatPriceDisplay(price)}<span> {INTERVAL_LABELS[interval]}</span></>}
                        </p>
                        <div className="mp-plan__actions">
                          <button
                            type="button"
                            className="sd-button inline-flex items-center gap-1.5"
                            disabled={togglingAutoRenewId === String(plan.id)}
                            onClick={() => handleSaveAutoRenew(plan, !autoRenewOn)}
                            aria-label={`Toggle Auto-Renew For ${plan.name || plan.tier}`}
                          >
                            {togglingAutoRenewId === String(plan.id)
                              ? <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                              : <RefreshCw size={14} aria-hidden="true" />}
                            {autoRenewOn ? 'Auto-Renew On' : 'Auto-Renew Off'}
                          </button>
                          <button
                            type="button"
                            className="sd-button inline-flex items-center gap-1.5"
                            onClick={() => openAutoRenewModal(plan)}
                            aria-label={`Open Self-Renewal QR For ${plan.name || plan.tier}`}
                          >
                            <QrCode size={14} aria-hidden="true" /> Renewal QR
                          </button>
                          <button
                            type="button"
                            className="sd-button inline-flex items-center gap-1.5"
                            onClick={() => startEdit(plan)}
                            aria-label={`Edit ${plan.name || plan.tier} Plan`}
                          >
                            <Edit2 size={14} aria-hidden="true" /> Edit Plan
                          </button>
                          <button
                            type="button"
                            className="sd-button inline-flex items-center gap-1.5"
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
                    <fieldset className="mp-editor" disabled={savingId === plan.id}>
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
                            step="0.01"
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
                        <label className="mp-field">
                          <span>Price Change Policy{subCount > 0 ? ` (${subCount} Active)` : ''}</span>
                          <select
                            value={editForm.price_change_policy || 'apply_at_next_renewal'}
                            onChange={(e) => setEditForm((f) => ({ ...f, price_change_policy: e.target.value }))}
                          >
                            <option value="apply_at_next_renewal">Apply At Next Renewal</option>
                            <option value="grandfather_existing">Grandfather Existing Subscribers</option>
                          </select>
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
                        <button type="button" className="sd-button" disabled={!!savingId} onClick={() => { if (canLeave()) closeEditor(); }}>Cancel</button>
                        <button
                          type="button"
                          className="sd-button sd-primary"
                          disabled={savingId === plan.id}
                          onClick={() => savePlan(plan)}
                        >
                          {savingId === plan.id
                            ? <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                            : <Check size={14} aria-hidden="true" />} {savingId === plan.id ? 'Saving…' : 'Save Plan'}
                        </button>
                      </div>
                    </fieldset>
                  )}
                </article>
              );
            })}
          </section>
        )}
      </div>

      {/* Add Custom Plan Modal */}
      {showCreateModal && (
        <SatinDialog
          id="membership-create-plan"
          open
          scrimRef={overlay}
          onDismiss={dismissCreate}
          disableEscape={creating}
          labelledBy="membership-create-plan-title"
          sheetClassName="w-full max-w-lg max-h-full overflow-y-auto p-0"
        >
          <div className="sticky top-0 bg-[#0A1829] border-b border-[#445E77] px-5 py-4 flex items-center justify-between z-10">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-[#F2F7FF]" />
              <h3 id="membership-create-plan-title" className="text-base font-bold text-[#F2F7FF]">Add Custom Membership Plan</h3>
            </div>
            <SatinButton
              variant="ghost"
              size="sm"
              disabled={creating}
              onClick={dismissCreate}
              className="min-h-[44px] sm:min-h-[36px] min-w-[36px] p-1.5"
              aria-label="Close Custom Plan Modal"
            >
              <X className="w-5 h-5" />
            </SatinButton>
          </div>

          <form onSubmit={handleCreatePlan} className="p-5">
            <fieldset disabled={creating} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="mp-field">
                  <span>Tier Key (Weekend, Founders)</span>
                  <input
                    type="text"
                    required
                    placeholder="Weekend Pass"
                    value={createForm.tier}
                    onChange={(e) => setCreateForm((f) => ({ ...f, tier: e.target.value }))}
                  />
                </label>
                <label className="mp-field">
                  <span>Plan Name</span>
                  <input
                    type="text"
                    required
                    placeholder="Founders Club Access"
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
                    step="0.01"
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

              <div className="sticky bottom-0 flex justify-end gap-2 bg-[#0A1829] py-2">
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={creating}
                  onClick={dismissCreate}
                >
                  Cancel
                </SatinButton>
                <SatinButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={creating}
                >
                  {creating ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} {creating ? 'Saving…' : 'Create Plan'}
                </SatinButton>
              </div>
            </fieldset>
          </form>
        </SatinDialog>
      )}

      {/* Auto-Renew & Self-Renewal QR Modal */}
      {showAutoRenewModal && (
        <SatinDialog
          id="membership-auto-renew"
          open
          onDismiss={() => { if (!togglingAutoRenewId) setShowAutoRenewModal(false); }}
          disableEscape={Boolean(togglingAutoRenewId)}
          labelledBy="membership-auto-renew-title"
          sheetClassName="w-full max-w-lg max-h-[90vh] overflow-y-auto p-0"
        >
          <div className="sticky top-0 bg-[#0A1829] border-b border-[#445E77] px-5 py-4 flex items-center justify-between z-10">
            <div className="flex items-center gap-2">
              <QrCode className="w-5 h-5 text-[#F2F7FF]" />
              <h3 id="membership-auto-renew-title" className="text-base font-bold text-[#F2F7FF]">Auto-Renew & Self-Renewal QR</h3>
            </div>
            <SatinButton
              variant="ghost"
              size="sm"
              disabled={Boolean(togglingAutoRenewId)}
              onClick={() => setShowAutoRenewModal(false)}
              className="min-h-[44px] sm:min-h-[36px] min-w-[36px] p-1.5"
              aria-label="Close Auto-Renew Modal"
            >
              <X className="w-5 h-5" />
            </SatinButton>
          </div>

          <div className="p-5 space-y-4">
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="p-2.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F]">
                <div className="text-lg font-bold text-[#F2F7FF]">{autoRenewEnabledCount}</div>
                <div className="text-xs text-[#9FB3C8]">Auto-Renew Plans</div>
              </div>
              <div className="p-2.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F]">
                <div className="text-lg font-bold text-[#F2F7FF]">{Number(autoRenewSummary.covered_members || 0)}</div>
                <div className="text-xs text-[#9FB3C8]">Covered Members</div>
              </div>
              <div className="p-2.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F]">
                <div className="text-lg font-bold text-[#F2F7FF]">{Number(autoRenewSummary.active_members || totalActiveSubscribers)}</div>
                <div className="text-xs text-[#9FB3C8]">Active Members</div>
              </div>
            </div>

            {plans.length > 0 && (
              <label className="mp-field">
                <span>Select Membership Plan</span>
                <select
                  value={selectedQrPlan?.id || ''}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setQrPlanId(nextId);
                    const nextCfg = asObject(autoRenewConfigs[String(nextId)]);
                    setQrGraceDays(String(nextCfg.grace_period_days ?? 7));
                    setQrReminderDays(String(nextCfg.reminder_days_before ?? 5));
                  }}
                >
                  {plans.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name || p.tier} ({INTERVAL_LABELS[detectPlanInterval(p)]})
                    </option>
                  ))}
                </select>
              </label>
            )}

            {selectedQrPlan && (
              <div className="grid grid-cols-2 gap-3">
                <label className="mp-field">
                  <span>Grace Period (Days)</span>
                  <input
                    type="number"
                    min="0"
                    max="60"
                    step="1"
                    value={qrGraceDays}
                    onChange={(e) => setQrGraceDays(e.target.value)}
                  />
                </label>
                <label className="mp-field">
                  <span>Reminder Notice (Days Before)</span>
                  <input
                    type="number"
                    min="0"
                    max="30"
                    step="1"
                    value={qrReminderDays}
                    onChange={(e) => setQrReminderDays(e.target.value)}
                  />
                </label>
              </div>
            )}

            {/* First-Party Self-Renewal QR Card */}
            <div className="p-4 rounded-xl bg-[#0D192E] border border-[#445E77] flex flex-col sm:flex-row items-center gap-4">
              <div className="p-2.5 bg-white rounded-xl shrink-0">
                <svg
                  width="132"
                  height="132"
                  viewBox={`-2 -2 ${qrMatrix.size + 4} ${qrMatrix.size + 4}`}
                  shapeRendering="crispEdges"
                  role="img"
                  aria-label="Member Self-Renewal QR Code"
                >
                  <rect x="-2" y="-2" width={qrMatrix.size + 4} height={qrMatrix.size + 4} fill="#FFFFFF" />
                  {qrMatrix.cells.map((cell) => (
                    <rect
                      key={`${cell.r}-${cell.c}`}
                      x={cell.c}
                      y={cell.r}
                      width="1"
                      height="1"
                      fill="#0A1829"
                    />
                  ))}
                </svg>
              </div>
              <div className="flex-1 min-w-0 space-y-2 text-center sm:text-left">
                <p className="text-sm font-bold text-[#F2F7FF]">
                  Member Self-Renewal Kiosk QR
                </p>
                <p className="text-xs text-[#A9BDD1]">
                  Players Scan This Code At Front Desk Or Kiosk To Renew Membership And Confirm Auto-Renew Enrollment.
                </p>
                <code className="block text-xs text-[#F2F7FF] bg-[#0A1829] border border-[#1E3A5F] rounded-lg px-2.5 py-1.5 break-all">
                  {activeRenewalPath}
                </code>
                <div className="flex flex-wrap justify-center sm:justify-start gap-2">
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => handleCopyRenewalLink(activeRenewalPath)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold"
                  >
                    {copiedPortal ? <Check className="w-3.5 h-3.5 text-[#F2F7FF]" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedPortal ? 'Portal Link Copied' : 'Copy Self-Renewal Link'}
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => downloadRenewalQrPng({
                      qrMatrix,
                      filename: `self-renewal-${selectedQrPlan?.tier || 'plan'}.png`,
                      title: `${selectedQrPlan?.name || 'Membership'} Self-Renewal`,
                    })}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold"
                  >
                    <Download className="w-3.5 h-3.5" /> Download QR PNG
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => printRenewalCounterTent({
                      venueName,
                      planName: selectedQrPlan?.name || 'Membership Self-Renewal',
                      fullUrl: activeRenewalFullUrl,
                      qrMatrix,
                    })}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold"
                  >
                    <Printer className="w-3.5 h-3.5" /> Print Counter Tent
                  </SatinButton>
                </div>
              </div>
            </div>

            {actionError && <p className="mp-plan__error" role="alert">{actionError}</p>}

            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-[#1E3A5F]">
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={Boolean(togglingAutoRenewId)}
                onClick={() => setShowAutoRenewModal(false)}
              >
                Close
              </SatinButton>
              {selectedQrPlan && (
                <>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    disabled={togglingAutoRenewId === String(selectedQrPlan.id)}
                    onClick={() => handleSaveAutoRenew(selectedQrPlan, false, {
                      grace_period_days: qrGraceDays,
                      reminder_days_before: qrReminderDays,
                    })}
                  >
                    Disable Auto-Renew
                  </SatinButton>
                  <SatinButton
                    variant="primary"
                    size="sm"
                    disabled={togglingAutoRenewId === String(selectedQrPlan.id)}
                    onClick={() => handleSaveAutoRenew(selectedQrPlan, true, {
                      grace_period_days: qrGraceDays,
                      reminder_days_before: qrReminderDays,
                    })}
                  >
                    {togglingAutoRenewId === String(selectedQrPlan.id)
                      ? <Loader2 size={14} className="animate-spin" />
                      : <RefreshCw size={14} />}
                    Save & Enable Auto-Renew
                  </SatinButton>
                </>
              )}
            </div>
          </div>
        </SatinDialog>
      )}

      <ConfirmDialog />

      <InlineStyle css={`
        .mp-page { max-width: 920px; margin: 0 auto; padding: 12px clamp(8px, 2vw, 24px) 16px; }
        .mp-loading { display: flex; justify-content: center; padding: 80px 0; color: var(--sd-text, #F2F7FF); }
        .mp-plans { display: grid; gap: 0; }
        .mp-plan { padding: 16px 8px; border-bottom: 1px solid var(--sd-border, #1d3550); }
        .mp-plan:last-of-type { border-bottom: 0; }
        .mp-plan--inactive { opacity: 0.72; }
        .mp-plan__top { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 16px; }
        .mp-plan__copy { flex: 1 1 280px; min-width: 0; }
        .mp-plan__title-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
        .mp-plan__dot { width: 10px; height: 10px; border-radius: 50%; flex-shrink: 0; }
        .mp-plan__name { margin: 0; color: var(--sd-text, #F2F7FF); font: 700 clamp(1.15rem, 2.6vw, 1.45rem)/1.15 var(--sd-type); }
        .mp-plan__tier-tag { font-size: .7rem; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; padding: 2px 8px; border: 1px solid var(--sd-line, #445E77); border-radius: 999px; color: var(--sd-silver, #BDD0E2); }
        .mp-plan__state { padding: 2px 8px; border-radius: 999px; background: rgba(239, 68, 68, 0.16); color: var(--sd-danger-ink, #F87171); font-size: .72rem; font-weight: 700; }
        .mp-plan__desc { margin: 6px 0 0; color: var(--sd-silver, #BDD0E2); font-size: .86rem; }
        .mp-plan__meta { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
        .mp-plan__subs { display: inline-flex; align-items: center; gap: 5px; padding: 3px 9px; border-radius: 999px; background: var(--sd-surface-elevated, #132A42); color: var(--sd-text, #F2F7FF); font-size: .75rem; font-weight: 700; }
        .mp-plan__autorenew { display: inline-flex; align-items: center; gap: 4px; padding: 3px 9px; border-radius: 999px; background: rgba(16, 84, 174, 0.14); border: 1px solid rgba(16, 84, 174, 0.35); color: var(--sd-text, #F2F7FF); font-size: .72rem; font-weight: 700; }
        .mp-plan__perk { display: inline-flex; align-items: center; gap: 4px; padding: 3px 9px; border-radius: 999px; background: rgba(16, 84, 174, 0.12); border: 1px solid rgba(16, 84, 174, 0.28); color: var(--sd-text, #D3E7FA); font-size: .72rem; font-weight: 600; }
        .mp-plan__right { display: flex; flex-direction: column; align-items: flex-end; gap: 8px; }
        .mp-plan__price { margin: 0; color: var(--sd-text, #F2F7FF); font: 700 clamp(1.25rem, 3vw, 1.65rem)/1 var(--sd-type); font-variant-numeric: tabular-nums; }
        .mp-plan__price span { color: var(--sd-silver, #BDD0E2); font-size: .58em; font-weight: 600; }
        .mp-plan__actions { display: flex; flex-wrap: wrap; gap: 8px; }
        .mp-editor { margin-top: 14px; padding: 16px; border-radius: 12px; background: var(--sd-surface, #071420); border: 1px solid var(--sd-border, #445E77); display: grid; gap: 14px; }
        .mp-editor__grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; }
        .mp-field { display: flex; flex-direction: column; gap: 5px; }
        .mp-field > span { font-size: .75rem; font-weight: 600; color: var(--sd-silver, #BDD0E2); }
        .mp-field input, .mp-field select { width: 100%; min-height: 40px; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--sd-line, #445E77); background: var(--sd-field-bg, #0A1829); color: var(--sd-text, #F2F7FF); font-size: .9rem; }
        .mp-checks { display: flex; flex-wrap: wrap; gap: 12px 18px; }
        .mp-check { display: inline-flex; align-items: center; gap: 7px; font-size: .84rem; color: var(--sd-text, #F2F7FF); cursor: pointer; }
        .mp-color-row { display: flex; flex-direction: column; gap: 6px; }
        .mp-color-row__label { font-size: .75rem; font-weight: 600; color: var(--sd-silver, #BDD0E2); }
        .mp-editor__footer { display: flex; justify-content: flex-end; gap: 8px; }
        .mp-plan__error { margin: 0; color: var(--sd-danger-ink, #F87171); font-size: .82rem; font-weight: 600; }
        .mp-empty { margin: 0; padding: 28px 8px; color: var(--sd-silver, #BDD0E2); text-align: center; }
        .mp-toast { position: fixed; top: 84px; left: 50%; transform: translateX(-50%); z-index: 60; padding: 10px 18px; border-radius: 10px; font-weight: 700; color: #fff; box-shadow: 0 8px 24px rgba(0,0,0,0.45); }
        .mp-toast.ok { background: #22558D; }
        .mp-toast.err { background: #991B1B; }
      `} />
    </CommanderLayout>
  );
}
