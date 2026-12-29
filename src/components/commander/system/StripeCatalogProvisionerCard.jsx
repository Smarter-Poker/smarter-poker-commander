/**
 * Owner / Super-Admin Stripe Subscription Catalog Provisioner Card (P11-05)
 *
 * Mounted dynamically (`ssr: false`) inside `SystemInfoDetails.jsx` strictly
 * when the signed-in staff role is `'owner'` or `'admin'`.
 *
 * Security & Design Invariants:
 *  - Calls POST `/api/commander/setup-stripe-products` via `commanderFetch`.
 *  - Synchronous `submittingRef` double-tap latch before `await`.
 *  - Graceful HTTP 503 / unconfigured server guidance with zero raw secret exposure.
 *  - Strictly `#SMARTERDESIGN` Cobalt / Satin palette (`SatinPanel`, `SatinButton`,
 *    `minHeight: 44`), Title Case copy, zero em/en dashes.
 */
import { useRef, useState } from 'react';
import {
  CreditCard,
  ShieldCheck,
  Loader2,
  Copy,
  Check,
  AlertTriangle,
} from 'lucide-react';
import { CobaltSection } from '../shared/CobaltWorkspace';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { copyText } from '../../../lib/commander/copyText';

const ALLOWED_PROVISIONER_ROLES = new Set(['owner', 'admin']);

const TIER_LABELS = {
  home_game: 'Club Commander Home Game ($99 / Month)',
  charity: 'Club Commander Charity ($199 / Month)',
  club: 'Club Commander Club ($399 / Month)',
};

export default function StripeCatalogProvisionerCard({ staffRole = '' }) {
  const normalizedRole = String(staffRole || '').trim().toLowerCase();
  const [setupSecret, setSetupSecret] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [statusKind, setStatusKind] = useState('idle');
  const [statusMessage, setStatusMessage] = useState('');
  const [catalogResult, setCatalogResult] = useState(null);
  const [copiedEnv, setCopiedEnv] = useState(false);
  const submittingRef = useRef(false);

  if (!ALLOWED_PROVISIONER_ROLES.has(normalizedRole)) {
    return null;
  }

  async function handleProvisionCatalog(event) {
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    if (submittingRef.current) return;

    const trimmedSecret = String(setupSecret || '').trim();
    if (!trimmedSecret) {
      setStatusKind('error');
      setStatusMessage('Enter The Admin Setup Secret To Provision Stripe Subscription Tiers.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setStatusKind('idle');
    setStatusMessage('');

    try {
      const res = await commanderFetch('/api/commander/setup-stripe-products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret: trimmedSecret }),
      });
      const json = await res.json().catch(() => null);
      setSetupSecret('');

      if (res.status === 503) {
        setStatusKind('unconfigured');
        setStatusMessage(
          json?.code === 'ADMIN_SETUP_SECRET_UNCONFIGURED'
            ? 'Admin Setup Secret Is Not Configured On This Server. Set ADMIN_SETUP_SECRET In Server Environment Settings First.'
            : 'Stripe Billing Key Is Not Configured On This Server. Set STRIPE_SECRET_KEY In Server Environment Settings Before Provisioning.'
        );
        return;
      }

      if (res.status === 401 || res.status === 403) {
        setStatusKind('error');
        setStatusMessage('Admin Setup Secret Or Role Verification Did Not Match. Check Credentials And Try Again.');
        return;
      }

      if (!res.ok || !json?.success) {
        setStatusKind('error');
        setStatusMessage('Could Not Provision Stripe Subscription Catalog. Verify Server Configuration And Try Again.');
        return;
      }

      setCatalogResult({
        products: Array.isArray(json.products) ? json.products : [],
        envVars: Array.isArray(json.envVars) ? json.envVars : [],
      });
      setStatusKind('success');
      setStatusMessage('Stripe Subscription Products And Monthly Price IDs Verified And Provisioned.');
    } catch {
      setStatusKind('error');
      setStatusMessage('Network Error Contacting Stripe Catalog Provisioner.');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  async function handleCopyEnvVars() {
    const lines = Array.isArray(catalogResult?.envVars) ? catalogResult.envVars : [];
    if (lines.length === 0) return;
    const ok = await copyText(lines.join('\n'));
    if (ok) {
      setCopiedEnv(true);
      setTimeout(() => setCopiedEnv(false), 2500);
    }
  }

  return (
    <CobaltSection title="Owner &amp; Super-Admin Stripe Subscription Catalog Provisioner" icon={CreditCard}>
      <SatinPanel
        tone="primary"
        padding="p-4"
        data-testid="stripe-catalog-provisioner-card"
        className="space-y-3 text-xs"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <p className="font-semibold text-[#F2F7FF] flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" />
              Idempotent Stripe Tier &amp; Monthly Price Reconciler
            </p>
            <p className="text-[#BDD0E2]">
              Verifies Or Creates Home Game, Charity, And Club Monthly Products In Stripe Without Exposing Server Keys.
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-full bg-[#1054AE]/20 border border-[#1054AE]/40 text-[#F2F7FF] font-semibold">
            Owner / Super-Admin Only
          </span>
        </div>

        <form onSubmit={handleProvisionCatalog} className="flex flex-wrap items-end gap-2.5">
          <div className="flex-1 min-w-[220px]">
            <label
              htmlFor="stripe-admin-setup-secret-input"
              className="block text-[11px] font-semibold text-[#BDD0E2] mb-1"
            >
              One-Time Admin Setup Secret
            </label>
            <input
              id="stripe-admin-setup-secret-input"
              data-testid="stripe-admin-setup-secret-input"
              type="password"
              autoComplete="off"
              value={setupSecret}
              onChange={(e) => setSetupSecret(e.target.value)}
              placeholder="Enter Server Admin Setup Secret"
              style={{ minHeight: 44 }}
              className="cmd-input w-full min-h-[44px] px-3 text-xs text-[#F2F7FF] bg-[#040D18] border border-[#445E77] rounded-lg"
            />
          </div>
          <SatinButton
            type="submit"
            variant="primary"
            size="sm"
            disabled={submitting}
            data-testid="stripe-provision-catalog-btn"
            style={{ minHeight: 44 }}
            className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
          >
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <CreditCard className="w-4 h-4" />}
            {submitting ? 'Provisioning Catalog...' : 'Provision Stripe Catalog'}
          </SatinButton>
        </form>

        {statusKind === 'unconfigured' && statusMessage && (
          <div
            role="status"
            data-testid="stripe-provisioner-unconfigured"
            className="p-3 rounded-lg bg-[#0D192E] border border-[#445E77] text-[#F2F7FF] flex items-start gap-2"
          >
            <AlertTriangle className="w-4 h-4 text-[#BDD0E2] shrink-0 mt-0.5" />
            <span>{statusMessage}</span>
          </div>
        )}

        {statusKind === 'error' && statusMessage && (
          <p
            role="alert"
            data-testid="stripe-provisioner-error"
            className="font-semibold text-[#EF4444]"
          >
            {statusMessage}
          </p>
        )}

        {statusKind === 'success' && statusMessage && (
          <p
            role="status"
            data-testid="stripe-provisioner-success"
            className="font-semibold text-[#F2F7FF]"
          >
            {statusMessage}
          </p>
        )}

        {catalogResult && catalogResult.products.length > 0 && (
          <div
            data-testid="stripe-provisioner-results"
            className="p-3 rounded-xl bg-[#040D18] border border-[#1E3A5F] space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[#F2F7FF]">
                Provisioned Subscription Price Identifiers
              </span>
              {catalogResult.envVars.length > 0 && (
                <SatinButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={handleCopyEnvVars}
                  data-testid="stripe-copy-env-vars-btn"
                  style={{ minHeight: 44 }}
                  className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                >
                  {copiedEnv ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedEnv ? 'Copied Price IDs' : 'Copy Price ID Env Block'}
                </SatinButton>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              {catalogResult.products.map((prod) => (
                <div
                  key={prod.tier}
                  className="p-2.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F] space-y-1"
                >
                  <div className="font-semibold text-[#F2F7FF]">
                    {TIER_LABELS[prod.tier] || prod.tier}
                  </div>
                  <div className="font-mono text-[11px] text-[#BDD0E2] break-all">
                    Product: {prod.productId}
                  </div>
                  <div className="font-mono text-[11px] text-[#F2F7FF] break-all">
                    Price: {prod.priceId}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </SatinPanel>
    </CobaltSection>
  );
}
