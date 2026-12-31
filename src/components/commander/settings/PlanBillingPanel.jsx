/**
 * Plan & Billing - a room's Club Commander plan, shown on the Settings page
 * (owners only; Settings carries the role gate and PIN lock). Stripe Checkout
 * and Stripe's billing page return to /commander/settings?billing=...
 * Payment is taken by Stripe; this panel never sees a card.
 * Prices come from tierConfig: Home Game free; Charity $199 and Club $299 a
 * month, first month $1.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import { CreditCard, Check, Loader2, ExternalLink, AlertTriangle } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { SUBSCRIPTION_UPDATED_EVENT } from '../../../lib/commander/routeGate';

function syncLocalSubscriptionTier(data) {
  if (!data || typeof data.tier !== 'string' || !data.tier) return;
  if (!data.has_paid_plan && data.status !== 'active' && data.status !== 'trialing') return;
  try {
    const prev = JSON.parse(localStorage.getItem('commander_subscription') || '{}') || {};
    if (prev.tier === data.tier && prev.status === data.status) return;
    localStorage.setItem(
      'commander_subscription',
      JSON.stringify({ ...prev, tier: data.tier, status: data.status })
    );
    window.dispatchEvent(new Event(SUBSCRIPTION_UPDATED_EVENT));
  } catch { /* storage unavailable */ }
}

const STATUS_TEXT = {
  active: 'Active',
  trialing: 'Active',
  past_due: 'Payment Needed',
  canceled: 'Canceled',
  paused: 'Paused',
  no_plan: 'No Plan Yet',
};

function money(n) {
  if (n == null || Number.isNaN(Number(n))) return '';
  const v = Number(n);
  return `$${Number.isInteger(v) ? v : v.toFixed(2)}`;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function day(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  if (!m) return '';
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
}

export default function PlanBillingPanel() {
  const router = useRouter();
  const [state, setState] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState('');
  const [choice, setChoice] = useState('');
  const loadSeqRef = useRef(0);
  const busyRef = useRef(false);

  const load = useCallback(async (signal = undefined) => {
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    const seq = ++loadSeqRef.current;
    const isCurrent = () => !validSignal?.aborted && seq === loadSeqRef.current;
    try {
      const res = await commanderFetch('/api/commander/billing', validSignal ? { signal: validSignal } : {});
      const body = (await readJson(res)) || {};
      if (!isCurrent()) return;
      if (!res.ok || !body.success) throw new Error(body?.error?.message || 'Billing Could Not Be Loaded');
      const data = apiData(body);
      if (typeof data.status !== 'string') throw new Error('Billing Could Not Be Loaded');
      setState(data);
      setChoice((c) => c || (data.is_free ? '' : data.tier));
      syncLocalSubscriptionTier(data);
    } catch (err) {
      if (err?.name === 'AbortError' || !isCurrent()) return;
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    if (!router.isReady) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    let scrollTimer = null;
    const sessionId = typeof router.query.session_id === 'string' ? router.query.session_id : '';
    if (router.query.billing) {
      scrollTimer = setTimeout(() => { try { document.getElementById('plan-billing')?.scrollIntoView({ block: 'start' }); } catch { /* no element */ } }, 300);
    }
    if (router.query.billing === 'canceled') setNotice({ ok: false, text: 'Payment Was Not Completed. Your Plan Has Not Started.' });
    if (!sessionId) {
      load(signal);
      return () => {
        if (scrollTimer) clearTimeout(scrollTimer);
        controller.abort();
      };
    }
    (async () => {
      setBusy('confirm');
      try {
        const res = await commanderFetch('/api/commander/billing', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'confirm', session_id: sessionId }),
          signal,
        });
        const body = (await readJson(res)) || {};
        if (signal.aborted) return;
        if (!res.ok || !body.success) throw new Error(body?.error?.message || 'Payment Could Not Be Confirmed');
        const data = apiData(body);
        if (typeof data.status !== 'string') throw new Error('Payment Could Not Be Confirmed');
        setState(data);
        setChoice(data.tier);
        syncLocalSubscriptionTier(data);
        setNotice(data.has_paid_plan
          ? { ok: true, text: 'Thank You. Your Plan Is Active.' }
          : { ok: false, text: 'Payment Is Still Processing. This Page Will Update Once Stripe Confirms It.' });
        router.replace('/commander/settings?billing=1', undefined, { shallow: true });
      } catch (err) {
        if (err?.name === 'AbortError' || signal.aborted) return;
        setError(err.message);
        load(signal);
      } finally {
        if (!signal.aborted) setBusy('');
      }
    })();
    return () => {
      if (scrollTimer) clearTimeout(scrollTimer);
      controller.abort();
    };
  }, [router.isReady]); // eslint-disable-line react-hooks/exhaustive-deps

  async function go(action, extra = {}) {
    if (busy || busyRef.current) return;
    busyRef.current = true;
    setBusy(action);
    setError(null);
    try {
      const res = await commanderFetch('/api/commander/billing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      });
      const body = (await readJson(res)) || {};
      const url = apiData(body).url;
      if (!res.ok || !body.success || !url) throw new Error(body?.error?.message || 'Billing Is Not Available Right Now');
      window.location.href = url;
    } catch (err) {
      setError(err.message);
      busyRef.current = false;
      setBusy('');
    }
  }

  const paid = state?.has_paid_plan && state.status !== 'canceled';

  return (
    <section id="plan-billing" className="cmd-panel p-4 space-y-4" aria-labelledby="plan-billing-title">
        <div className="flex items-center gap-3">
          <CreditCard className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
          <h2 id="plan-billing-title" className="text-lg font-bold text-[#F2F7FF]">Plan &amp; Billing</h2>
        </div>

        {notice && (
          <div role="status" className={`rounded-xl p-4 text-sm border ${notice.ok ? 'bg-[#0C55C0]/10 border-[#1054AE]/40 text-[#F2F7FF]' : 'bg-[#1054AE]/10 border-[#1054AE]/40 text-[#BDD0E2]'}`}>{notice.text}</div>
        )}
        {error && (
          <div role="alert" className="rounded-xl p-4 text-sm border bg-[#EF4444]/10 border-[#EF4444]/40 text-[#FCA5A5] flex gap-2">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />{error}
          </div>
        )}

        {!state && !error && (
          <div className="flex justify-center py-8"><Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" /></div>
        )}

        {state && (
          <>
            <div className="bg-[#132A42] border border-[#445E77] rounded-xl p-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-xs text-[#9FB3C8]">Current Plan</p>
                  {state.status === 'no_plan' ? (
                    <>
                      {/* No plan has started: say so once, and name the plan the room would start (QA 2026-12-07). */}
                      <p className="text-lg font-semibold text-[#F2F7FF]">No Plan Yet</p>
                      {state.plan_name && (
                        <p className="text-sm text-[#BDD0E2] mt-1">{`Suggested Plan For This Room: ${state.plan_name}`}</p>
                      )}
                    </>
                  ) : (
                    <>
                      <p className="text-lg font-semibold text-[#F2F7FF]">{state.plan_name}</p>
                      <p className="text-sm text-[#BDD0E2] mt-1">{STATUS_TEXT[state.status] || state.status}</p>
                    </>
                  )}
                </div>
                {state.is_free && <p className="text-2xl font-bold text-[#F2F7FF]">Free</p>}
                {paid && (
                  <div className="text-right">
                    <p className="text-2xl font-bold text-[#F2F7FF]">{money(state.monthly_price)}<span className="text-sm text-[#9FB3C8]">/Month</span></p>
                    {state.next_billing_date && (
                      <p className="text-xs text-[#9FB3C8] mt-1">
                        {state.ends_at_period_end ? 'Ends On' : 'Next Charge'} {day(state.next_billing_date)}
                      </p>
                    )}
                  </div>
                )}
              </div>
              {state.last_payment_date && (
                <p className="text-xs text-[#9FB3C8] mt-3">Last Payment {money(state.last_payment_amount)} On {day(state.last_payment_date)}</p>
              )}
              {state.status === 'past_due' && (
                <p className="text-sm text-[#FCA5A5] mt-3">The Last Charge Did Not Go Through. Update Your Card With Manage Billing.</p>
              )}
              {state.can_manage && (
                <button type="button" onClick={() => go('portal')} disabled={!!busy}
                  className="cmd-btn cmd-btn-secondary mt-4 px-4 py-2 text-sm inline-flex items-center gap-2 disabled:opacity-50">
                  {busy === 'portal' ? <Loader2 className="w-4 h-4 animate-spin" /> : <ExternalLink className="w-4 h-4" aria-hidden="true" />}
                  Manage Billing, Card And Invoices
                </button>
              )}
            </div>

            {!paid && (
              <div className="bg-[#132A42] border border-[#445E77] rounded-xl p-4 space-y-4">
                <div>
                  <h3 className="text-base font-semibold text-[#F2F7FF]">{state.is_free ? 'Upgrade Your Plan' : 'Start Your Plan'}</h3>
                  <p className="text-sm text-[#BDD0E2] mt-1">
                    {state.first_month_available
                      ? `Start For ${money(state.first_month_price)}. After The First Month, The Monthly Price Below. Cancel Anytime.`
                      : 'Choose A Plan. Billed Monthly. Cancel Anytime.'}
                  </p>
                </div>
                <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Plans">
                  {asArray(state.plans).map((p) => (
                    <button key={p.tier} type="button" role="radio" aria-checked={choice === p.tier} onClick={() => setChoice(p.tier)}
                      className={`text-left rounded-xl p-4 border transition-colors ${choice === p.tier ? 'border-[#1054AE] bg-[#0C55C0]/20' : 'border-[#445E77] bg-[#040D18]'}`}>
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-[#F2F7FF]">{p.name}</span>
                        {choice === p.tier && <Check className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />}
                      </div>
                      <div className="mt-2 text-xl font-bold text-[#F2F7FF]">{money(p.price)}<span className="text-xs text-[#9FB3C8]">/Month</span></div>
                      {state.first_month_available && <div className="text-xs text-[#F2F7FF] mt-1">{`First Month ${money(state.first_month_price)}`}</div>}
                    </button>
                  ))}
                </div>
                <button type="button" onClick={() => go('checkout', { tier: choice })} disabled={!choice || !!busy}
                  className="w-full sm:w-auto px-6 py-3 bg-[#0C55C0] hover:bg-[#0A4AA8] text-white rounded-lg font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50">
                  {busy === 'checkout' && <Loader2 className="w-4 h-4 animate-spin" />}
                  {state.first_month_available ? `Pay ${money(state.first_month_price)} And Start` : 'Continue To Payment'}
                </button>
                <p className="text-xs text-[#9FB3C8]">Payment Is Taken Securely By Stripe. Club Commander Never Sees Your Card.</p>
              </div>
            )}
          </>
        )}
        {busy === 'confirm' && <p className="text-sm text-[#BDD0E2]">Confirming Your Payment...</p>}
    </section>
  );
}
