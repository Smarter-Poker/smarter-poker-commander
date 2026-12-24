/**
 * Player Mobile Self-Serve Membership Renewal & Prorated Upgrade Checkout Card
 * Loaded dynamically on /commander/rewards/[venueId] and /commander/pass/[token].
 * Talks exclusively to POST /api/commander/memberships/mobile-checkout.
 */
import { useEffect, useState } from 'react';
import { CreditCard, CheckCircle2, Loader2 } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { apiData, apiError } from '../../../lib/commander/apiShape';
import { getToken } from '../../../lib/commander/clientAuth';

export default function MobileSelfRenewCard({ venueId, cardCode = '', passToken = '', checkoutSessionId = '' }) {
  const [plans, setPlans] = useState([]);
  const [selectedPlanId, setSelectedPlanId] = useState('');
  const [promoCode, setPromoCode] = useState('');
  const [quote, setQuote] = useState(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirmed, setConfirmed] = useState(null);
  const [error, setError] = useState('');

  const authHeaders = () => {
    const h = { 'Content-Type': 'application/json' };
    const t = getToken();
    if (t) h.Authorization = `Bearer ${t}`;
    return h;
  };

  const authPayload = () => ({
    ...(passToken ? { pass_token: passToken } : { venue_id: Number(venueId), ...(cardCode ? { code: cardCode } : {}) }),
  });

  useEffect(() => {
    let active = true;
    async function load() {
      if (!venueId && !passToken) return;
      setLoading(true);
      setError('');
      try {
        if (checkoutSessionId) {
          const cRes = await fetch('/api/commander/memberships/mobile-checkout', {
            method: 'POST',
            credentials: 'same-origin',
            headers: authHeaders(),
            body: JSON.stringify({ ...authPayload(), action: 'confirm', session_id: checkoutSessionId }),
          });
          const cJson = await cRes.json().catch(() => ({}));
          if (active && cRes.ok && cJson.success && apiData(cJson)?.paid) {
            setConfirmed(apiData(cJson).fulfilled || { paid: true });
          }
        }
        const res = await fetch('/api/commander/memberships/mobile-checkout', {
          method: 'POST',
          credentials: 'same-origin',
          headers: authHeaders(),
          body: JSON.stringify({ ...authPayload(), action: 'quote' }),
        });
        const json = await res.json().catch(() => ({}));
        if (!active) return;
        if (!res.ok || !json.success) return;
        const data = apiData(json);
        const list = Array.isArray(data?.plans) ? data.plans : [];
        setPlans(list);
        if (list[0]?.id) setSelectedPlanId(list[0].id);
      } catch { /* non-fatal */ } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => { active = false; };
  }, [venueId, cardCode, passToken, checkoutSessionId]);

  const handleQuote = async (planId, promo = promoCode) => {
    if (!planId) return;
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/commander/memberships/mobile-checkout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: authHeaders(),
        body: JSON.stringify({
          ...authPayload(),
          action: 'quote',
          plan_id: planId,
          promo_code: promo.trim() || undefined,
          apply_credit: true,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setError(apiError(json, 'Could Not Calculate Renewal Price'));
        setQuote(null);
      } else {
        setQuote(apiData(json)?.quote || null);
      }
    } catch {
      setError('Network Error Calculating Renewal Price');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (selectedPlanId) handleQuote(selectedPlanId);
  }, [selectedPlanId]);

  const handleCheckout = async () => {
    if (!selectedPlanId || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await fetch('/api/commander/memberships/mobile-checkout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: authHeaders(),
        body: JSON.stringify({
          ...authPayload(),
          action: 'create_checkout',
          plan_id: selectedPlanId,
          promo_code: promoCode.trim() || undefined,
          apply_credit: true,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setError(apiError(json, 'Unable To Start Online Checkout'));
        return;
      }
      const url = apiData(json)?.url;
      if (url && typeof window !== 'undefined') window.location.assign(url);
    } catch {
      setError('Network Error Starting Checkout');
    } finally {
      setSubmitting(false);
    }
  };

  if (!plans.length && !confirmed) return null;

  return (
    <SatinPanel className="p-4 space-y-3" data-testid="mobile-self-renew-card">
      <div className="flex items-center gap-2">
        <CreditCard className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
        <h2 className="text-base font-bold text-[#F2F7FF]">Renew Or Upgrade Membership Online</h2>
      </div>
      {confirmed && (
        <div className="flex items-center gap-2 rounded-lg border border-[#445E77] bg-[#0A1829] px-3 py-2 text-xs text-[#F2F7FF]">
          <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>Membership Activated. Your Updated Expiration Date Is Live.</span>
        </div>
      )}
      {plans.length > 0 && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {plans.map((p) => {
              const active = p.id === selectedPlanId;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelectedPlanId(p.id)}
                  className={`min-h-[44px] rounded-lg border px-3 py-2 text-left text-sm transition ${
                    active ? 'border-[#1054AE] bg-[#132A42] text-white' : 'border-[#334A61] bg-[#0A1829] text-[#BDD0E2]'
                  }`}
                >
                  <div className="font-bold">{p.name}</div>
                  {p.description && <div className="text-xs text-[#9FB3C8] truncate">{p.description}</div>}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              placeholder="Promo Code (Optional)"
              aria-label="Promo Code"
              value={promoCode}
              onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
              className="min-h-[44px] flex-1 min-w-[160px] rounded-lg border border-[#334A61] bg-[#0A1829] px-3 text-sm text-[#F2F7FF]"
            />
            <SatinButton size="sm" variant="secondary" disabled={loading || !selectedPlanId} onClick={() => handleQuote(selectedPlanId, promoCode)}>
              Apply Code
            </SatinButton>
          </div>
          {quote && (
            <div className="rounded-lg border border-[#334A61] bg-[#0A1829] p-3 text-xs space-y-1 text-[#BDD0E2]">
              <div className="flex justify-between">
                <span>List Price</span>
                <span className="font-semibold text-[#F2F7FF]">${Number(quote.list_price || 0).toFixed(2)}</span>
              </div>
              {Number(quote.upgrade_credit || 0) > 0 && (
                <div className="flex justify-between">
                  <span>Prorated Upgrade Credit</span>
                  <span className="font-semibold text-[#F2F7FF]">-${Number(quote.upgrade_credit).toFixed(2)}</span>
                </div>
              )}
              {Number(quote.promo_discount || 0) > 0 && (
                <div className="flex justify-between">
                  <span>{Number(quote.duo_discount || 0) > 0 ? 'Household Duo Discount' : 'Promo Discount'}</span>
                  <span className="font-semibold text-[#F2F7FF]">-${Number(quote.promo_discount).toFixed(2)}</span>
                </div>
              )}
              <div className="flex justify-between border-t border-[#243B53] pt-1.5 text-sm font-bold text-white">
                <span>Total Due Today</span>
                <span>${Number(quote.final_price || 0).toFixed(2)}</span>
              </div>
            </div>
          )}
          {error && <p role="alert" className="text-xs text-[#EF4444]">{error}</p>}
          <SatinButton
            className="w-full"
            disabled={submitting || loading || !quote || Number(quote.final_price || 0) < 0.5}
            onClick={handleCheckout}
          >
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <CreditCard className="w-4 h-4" aria-hidden="true" />}
            {submitting ? 'Opening Secure Checkout...' : 'Pay And Renew Now'}
          </SatinButton>
        </>
      )}
    </SatinPanel>
  );
}
