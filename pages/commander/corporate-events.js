/**
 * Turnkey Corporate & 501(c)(3) Charity Poker Night Console + Sponsor TV Takeover (Phase 3 - Item #18)
 * /commander/corporate-events
 *
 * Manages flat-fee B2B private corporate poker nights, 501(c)(3) charity tournaments,
 * HTTPS-verified sponsor TV wallboard takeovers, and IRS Pub. 1771 quid-pro-quo
 * split donation receipts.
 *
 * Built exclusively with CommanderLayout, CobaltWorkspace, PageBar, SatinPanel,
 * SatinButton, and SatinChip (zero raw <button>, min-h-[44px] touch targets, zero em-dashes).
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/router';
import {
  Building2,
  HeartHandshake,
  Tv,
  Receipt,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Download,
  Save,
  ShieldCheck,
  Loader2,
} from 'lucide-react';
import SEOHead from '../../src/components/seo/SEOHead';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace from '../../src/components/commander/shared/CobaltWorkspace';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinPanel, SatinButton, SatinChip } from '../../src/components/commander/shared/Satin';
import { busEmit } from '../../src/engine/EventBus';
import { getToken, getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { formatDateKey } from '../../src/lib/commander/businessDate';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../src/lib/commander/apiShape';
import { escapeCsvCell, downloadCsv } from '../../src/lib/commander/reportExport';
import { validateSponsorLogoHttpsUrl } from '../../src/lib/commander/corporateCharityMode';

function fmtUsdFromCents(cents) {
  const n = Math.round(asNumber(cents, 0)) / 100;
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const DEFAULT_FORM = {
  enabled: false,
  mode: 'corporate_b2b',
  event_name: 'Private Corporate Poker Night',
  organization_name: '',
  charity_ein: '',
  sponsor_name: '',
  sponsor_logo_url: '',
  tv_takeover_enabled: false,
  tv_banner_headline: '',
  table_count: 4,
  hours_booked: 4,
  flat_table_hour_rate_usd: '150.00',
  flat_package_fee_usd: '0.00',
  dealer_staffing_fee_usd: '600.00',
  av_sponsor_takeover_fee_usd: '250.00',
  catering_hospitality_usd: '0.00',
};

export default function CorporateEventsPage() {
  useEffect(() => { busEmit.sessionStart('commander-corporate-events'); }, []);
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [statusNotice, setStatusNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [form, setForm] = useState(DEFAULT_FORM);
  const [invoiceSummary, setInvoiceSummary] = useState(null);

  // 501(c)(3) Split Receipt Generator fields
  const [donorName, setDonorName] = useState('');
  const [donorEmail, setDonorEmail] = useState('');
  const [grossDonationUsd, setGrossDonationUsd] = useState('250.00');
  const [prizePoolAllocationUsd, setPrizePoolAllocationUsd] = useState('50.00');
  const [hospitalityFmvUsd, setHospitalityFmvUsd] = useState('35.00');
  const [generatingReceipt, setGeneratingReceipt] = useState(false);
  const [generatedReceipt, setGeneratedReceipt] = useState(null);

  const loadConfig = useCallback(async ({ signal } = {}) => {
    setLoading(true);
    setActionError('');
    try {
      if (!getToken() && !getStaffSession()) {
        router.replace('/commander/login');
        return;
      }
      const res = await commanderFetch('/api/commander/venues/corporate-events', signal ? { signal } : {});
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setLoadError(apiError(res, json, 'Corporate & Charity Event Mode'));
        return;
      }
      const payload = asObject(apiData(json));
      const cfg = asObject(payload.config);
      setForm({
        enabled: Boolean(cfg.enabled),
        mode: cfg.mode === 'charity_501c3' ? 'charity_501c3' : 'corporate_b2b',
        event_name: cfg.event_name || 'Private Corporate Poker Night',
        organization_name: cfg.organization_name || '',
        charity_ein: cfg.charity_ein || '',
        sponsor_name: cfg.sponsor_name || '',
        sponsor_logo_url: cfg.sponsor_logo_url || '',
        tv_takeover_enabled: Boolean(cfg.tv_takeover_enabled),
        tv_banner_headline: cfg.tv_banner_headline || '',
        table_count: asNumber(cfg.table_count, 4),
        hours_booked: asNumber(cfg.hours_booked, 4),
        flat_table_hour_rate_usd: (asNumber(cfg.flat_table_hour_rate_cents, 15000) / 100).toFixed(2),
        flat_package_fee_usd: (asNumber(cfg.flat_package_fee_cents, 0) / 100).toFixed(2),
        dealer_staffing_fee_usd: (asNumber(cfg.dealer_staffing_fee_cents, 0) / 100).toFixed(2),
        av_sponsor_takeover_fee_usd: (asNumber(cfg.av_sponsor_takeover_fee_cents, 0) / 100).toFixed(2),
        catering_hospitality_usd: (asNumber(cfg.catering_hospitality_cents, 0) / 100).toFixed(2),
      });
      setInvoiceSummary(asObject(payload.invoice_summary));
      setLoadError('');
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) return;
      setLoadError('Could Not Load Corporate & Charity Event Configuration');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    const ctrl = new AbortController();
    loadConfig({ signal: ctrl.signal });
    return () => ctrl.abort();
  }, [loadConfig]);

  const logoValidation = useMemo(
    () => validateSponsorLogoHttpsUrl(form.sponsor_logo_url),
    [form.sponsor_logo_url],
  );

  const handleSaveConfig = async (e) => {
    if (e) e.preventDefault();
    if (saving) return;
    if (!logoValidation.ok) {
      setActionError(logoValidation.error);
      return;
    }
    setSaving(true);
    setActionError('');
    setStatusNotice('');
    try {
      const payload = {
        action: 'save_config',
        config: {
          enabled: form.enabled,
          mode: form.mode,
          event_name: form.event_name,
          organization_name: form.organization_name,
          charity_ein: form.charity_ein,
          sponsor_name: form.sponsor_name,
          sponsor_logo_url: form.sponsor_logo_url,
          tv_takeover_enabled: form.tv_takeover_enabled,
          tv_banner_headline: form.tv_banner_headline,
          table_count: Number(form.table_count) || 4,
          hours_booked: Number(form.hours_booked) || 4,
          flat_table_hour_rate_cents: Math.round((Number(form.flat_table_hour_rate_usd) || 0) * 100),
          flat_package_fee_cents: Math.round((Number(form.flat_package_fee_usd) || 0) * 100),
          dealer_staffing_fee_cents: Math.round((Number(form.dealer_staffing_fee_usd) || 0) * 100),
          av_sponsor_takeover_fee_cents: Math.round((Number(form.av_sponsor_takeover_fee_usd) || 0) * 100),
          catering_hospitality_cents: Math.round((Number(form.catering_hospitality_usd) || 0) * 100),
        },
      };

      const res = await commanderFetch('/api/commander/venues/corporate-events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setActionError(apiError(res, json, 'Save Corporate Event Mode'));
        return;
      }
      const data = asObject(apiData(json));
      setInvoiceSummary(asObject(data.invoice_summary));
      setStatusNotice('Corporate & Charity Event Mode Configuration Saved.');
    } catch {
      setActionError('Network Error While Saving Corporate & Charity Event Configuration.');
    } finally {
      setSaving(false);
    }
  };

  const handleGenerateReceipt = async (e) => {
    if (e) e.preventDefault();
    if (generatingReceipt) return;
    setGeneratingReceipt(true);
    setActionError('');
    try {
      const res = await commanderFetch('/api/commander/venues/corporate-events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'generate_receipt',
          donor_name: donorName,
          donor_email: donorEmail || null,
          charity_name: form.organization_name || 'Registered 501(c)(3) Charity',
          charity_ein: form.charity_ein,
          event_name: form.event_name,
          event_date: formatDateKey(new Date()),
          gross_payment_cents: Math.round((Number(grossDonationUsd) || 0) * 100),
          prize_pool_allocation_cents: Math.round((Number(prizePoolAllocationUsd) || 0) * 100),
          hospitality_fmv_cents: Math.round((Number(hospitalityFmvUsd) || 0) * 100),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setActionError(apiError(res, json, 'Generate 501(c)(3) Split Receipt'));
        return;
      }
      setGeneratedReceipt(asObject(apiData(json)?.receipt));
    } catch {
      setActionError('Network Error Generating 501(c)(3) Quid-Pro-Quo Receipt.');
    } finally {
      setGeneratingReceipt(false);
    }
  };

  const handleExportReceiptCsv = () => {
    if (!generatedReceipt) return;
    const headers = [
      'Receipt Number',
      'Event Date',
      'Donor Name',
      'Charity Name',
      'Charity EIN',
      'Gross Contribution ($)',
      'Goods & Prize-Pool FMV ($)',
      'Tax-Deductible Charitable Contribution ($)',
      'IRS Pub. 1771 Disclosure',
    ];
    const row = [
      escapeCsvCell(generatedReceipt.receipt_number),
      escapeCsvCell(generatedReceipt.event_date),
      escapeCsvCell(generatedReceipt.donor_name),
      escapeCsvCell(generatedReceipt.charity_name),
      escapeCsvCell(generatedReceipt.charity_ein || ''),
      escapeCsvCell((asNumber(generatedReceipt.gross_payment_cents, 0) / 100).toFixed(2)),
      escapeCsvCell((asNumber(generatedReceipt.goods_and_services_value_cents, 0) / 100).toFixed(2)),
      escapeCsvCell((asNumber(generatedReceipt.tax_deductible_contribution_cents, 0) / 100).toFixed(2)),
      escapeCsvCell(generatedReceipt.irs_pub_1771_disclosure || ''),
    ];
    downloadCsv({
      filename: `501c3-receipt-${generatedReceipt.receipt_number || formatDateKey(new Date())}.csv`,
      csv: `${headers.join(',')}\n${row.join(',')}\n`,
    });
  };

  return (
    <CommanderLayout title="Corporate & Charity Events | Commander" backHref="/commander/dashboard">
      <CobaltWorkspace section="reports">
        <SEOHead
          title="Commander - Corporate & 501(c)(3) Charity Events"
          description="Turnkey Corporate B2B & 501(c)(3) Charity Poker Night Mode With Sponsor TV Takeover."
          noindex={true}
        />
        <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
          <PageBar
            title="Corporate & 501(c)(3) Charity Poker Nights"
            summary="Turnkey Flat-Fee Corporate B2B Bookings, Sponsor TV Wallboard Takeovers, And IRS Pub. 1771 Quid-Pro-Quo 501(c)(3) Split Donation Receipts."
            status={form.enabled ? 'Event Mode Active' : 'Standby'}
            className="bg-[#0D192E] border-b border-[#1E3A5F] px-4 py-2"
          >
            <div className="flex flex-wrap items-center gap-2 ml-auto">
              <SatinButton
                variant="primary"
                size="sm"
                disabled={saving || loading}
                onClick={handleSaveConfig}
                data-testid="save-corporate-event-btn"
                className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                {saving ? 'Saving...' : 'Save Event Configuration'}
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => loadConfig()}
                disabled={loading}
                aria-label="Reload Event Configuration"
                className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
              >
                <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} />
              </SatinButton>
            </div>
          </PageBar>

          <div className="max-w-7xl mx-auto px-4 py-5 space-y-5">
            {actionError && (
              <SatinPanel depth="inset" className="p-3.5 border border-[#EF4444] flex items-center justify-between gap-3">
                <span role="alert" className="text-sm text-[#F2F7FF] flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-[#EF4444]" />
                  {actionError}
                </span>
                <SatinButton
                  variant="ghost"
                  size="sm"
                  onClick={() => setActionError('')}
                  className="min-h-[44px] px-3 text-xs"
                >
                  Dismiss
                </SatinButton>
              </SatinPanel>
            )}

            {statusNotice && (
              <SatinPanel depth="inset" className="p-3.5 border border-[#0C55C0] flex items-center justify-between gap-3">
                <span role="status" className="text-sm text-[#F2F7FF] flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-[#F2F7FF]" />
                  {statusNotice}
                </span>
                <SatinButton
                  variant="ghost"
                  size="sm"
                  onClick={() => setStatusNotice('')}
                  className="min-h-[44px] px-3 text-xs"
                >
                  Close
                </SatinButton>
              </SatinPanel>
            )}

            {loading ? (
              <SatinPanel depth="raised" className="py-16 flex items-center justify-center gap-2">
                <Loader2 className="w-6 h-6 animate-spin text-[#F2F7FF]" />
                <span className="text-sm text-[#BDD0E2]">Loading Corporate &amp; Charity Event Console...</span>
              </SatinPanel>
            ) : loadError ? (
              <LoadError message={loadError} onRetry={() => loadConfig()} />
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                {/* Left Column: Event Mode, Sponsor TV Takeover & Flat-Fee B2B Package */}
                <SatinPanel depth="raised" className="p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-base font-extrabold text-[#F2F7FF] flex items-center gap-2">
                      <Building2 className="w-5 h-5 text-[#0C55C0]" />
                      Event Mode &amp; Sponsor TV Takeover
                    </h2>
                    <SatinChip
                      selected={form.enabled}
                      onClick={() => setForm((f) => ({ ...f, enabled: !f.enabled }))}
                      className="min-h-[44px] px-3.5 text-xs font-bold"
                    >
                      {form.enabled ? 'Private Event Mode: ON' : 'Private Event Mode: OFF'}
                    </SatinChip>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <SatinChip
                      selected={form.mode === 'corporate_b2b'}
                      onClick={() => setForm((f) => ({ ...f, mode: 'corporate_b2b' }))}
                      className="min-h-[44px] px-3.5 text-xs font-semibold"
                    >
                      Corporate B2B Flat-Fee Event
                    </SatinChip>
                    <SatinChip
                      selected={form.mode === 'charity_501c3'}
                      onClick={() => setForm((f) => ({ ...f, mode: 'charity_501c3' }))}
                      className="min-h-[44px] px-3.5 text-xs font-semibold"
                    >
                      501(c)(3) Charity Fundraiser
                    </SatinChip>
                  </div>

                  <form onSubmit={handleSaveConfig} className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="block text-xs font-semibold text-[#BDD0E2]">
                        Event Title
                        <input
                          type="text"
                          value={form.event_name}
                          onChange={(e) => setForm((f) => ({ ...f, event_name: e.target.value }))}
                          className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-sm text-[#F2F7FF]"
                        />
                      </label>
                      <label className="block text-xs font-semibold text-[#BDD0E2]">
                        {form.mode === 'charity_501c3' ? '501(c)(3) Charity Name' : 'Corporate Client Company'}
                        <input
                          type="text"
                          value={form.organization_name}
                          onChange={(e) => setForm((f) => ({ ...f, organization_name: e.target.value }))}
                          placeholder={form.mode === 'charity_501c3' ? 'Austin Youth Foundation' : 'Acme Capital Partners'}
                          className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-sm text-[#F2F7FF]"
                        />
                      </label>
                    </div>

                    {form.mode === 'charity_501c3' && (
                      <label className="block text-xs font-semibold text-[#BDD0E2]">
                        501(c)(3) Federal EIN (XX-XXXXXXX)
                        <input
                          type="text"
                          value={form.charity_ein}
                          onChange={(e) => setForm((f) => ({ ...f, charity_ein: e.target.value }))}
                          placeholder="74-1234567"
                          className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-sm font-mono text-[#F2F7FF]"
                        />
                      </label>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="block text-xs font-semibold text-[#BDD0E2]">
                        Presenting Sponsor Name
                        <input
                          type="text"
                          value={form.sponsor_name}
                          onChange={(e) => setForm((f) => ({ ...f, sponsor_name: e.target.value }))}
                          placeholder="Title Sponsor"
                          className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-sm text-[#F2F7FF]"
                        />
                      </label>
                      <label className="block text-xs font-semibold text-[#BDD0E2]">
                        Sponsor Logo HTTPS URL
                        <input
                          type="url"
                          value={form.sponsor_logo_url}
                          onChange={(e) => setForm((f) => ({ ...f, sponsor_logo_url: e.target.value }))}
                          placeholder="https://cdn.sponsor.com/logo.png"
                          className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-sm text-[#F2F7FF]"
                        />
                      </label>
                    </div>

                    {!logoValidation.ok && (
                      <p role="alert" className="text-xs font-semibold text-[#EF4444]">
                        {logoValidation.error}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <span className="text-xs font-semibold text-[#BDD0E2] flex items-center gap-1.5">
                        <Tv className="w-4 h-4 text-[#0C55C0]" />
                        Room TV Wallboard &amp; Clock Sponsor Takeover
                      </span>
                      <SatinChip
                        selected={form.tv_takeover_enabled}
                        onClick={() => setForm((f) => ({ ...f, tv_takeover_enabled: !f.tv_takeover_enabled }))}
                        className="min-h-[44px] px-3 text-xs font-semibold"
                      >
                        {form.tv_takeover_enabled ? 'TV Takeover Enabled' : 'TV Takeover Off'}
                      </SatinChip>
                    </div>

                    <label className="block text-xs font-semibold text-[#BDD0E2]">
                      TV Wallboard Banner Headline
                      <input
                        type="text"
                        value={form.tv_banner_headline}
                        onChange={(e) => setForm((f) => ({ ...f, tv_banner_headline: e.target.value }))}
                        placeholder="Welcome Charity Poker Classic Guests"
                        className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-sm text-[#F2F7FF]"
                      />
                    </label>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      <label className="block text-xs font-semibold text-[#BDD0E2]">
                        Tables
                        <input
                          type="number"
                          min="1"
                          max="100"
                          value={form.table_count}
                          onChange={(e) => setForm((f) => ({ ...f, table_count: Number(e.target.value) || 1 }))}
                          className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-sm text-[#F2F7FF]"
                        />
                      </label>
                      <label className="block text-xs font-semibold text-[#BDD0E2]">
                        Hours
                        <input
                          type="number"
                          min="1"
                          max="24"
                          value={form.hours_booked}
                          onChange={(e) => setForm((f) => ({ ...f, hours_booked: Number(e.target.value) || 1 }))}
                          className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-sm text-[#F2F7FF]"
                        />
                      </label>
                      <label className="block text-xs font-semibold text-[#BDD0E2]">
                        Table/Hr ($)
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={form.flat_table_hour_rate_usd}
                          onChange={(e) => setForm((f) => ({ ...f, flat_table_hour_rate_usd: e.target.value }))}
                          className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-sm text-[#F2F7FF]"
                        />
                      </label>
                      <label className="block text-xs font-semibold text-[#BDD0E2]">
                        Dealers ($)
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={form.dealer_staffing_fee_usd}
                          onChange={(e) => setForm((f) => ({ ...f, dealer_staffing_fee_usd: e.target.value }))}
                          className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-sm text-[#F2F7FF]"
                        />
                      </label>
                    </div>
                  </form>

                  {/* Flat-Fee B2B Invoice Summary */}
                  {invoiceSummary && (
                    <SatinPanel depth="inset" className="p-4 space-y-2 text-xs">
                      <div className="flex items-center justify-between border-b border-[#1E3A5F] pb-2">
                        <span className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
                          <ShieldCheck className="w-4 h-4 text-[#0C55C0]" />
                          Flat-Fee B2B Invoice Summary (0% Pot Rake)
                        </span>
                        <strong className="text-sm text-[#F2F7FF]">
                          {fmtUsdFromCents(invoiceSummary.total_cents)}
                        </strong>
                      </div>
                      {asArray(invoiceSummary.line_items).map((item) => (
                        <div key={item.code} className="flex justify-between py-0.5">
                          <span className="text-[#BDD0E2]">{item.description}</span>
                          <span className="font-mono text-[#F2F7FF]">{fmtUsdFromCents(item.amount_cents)}</span>
                        </div>
                      ))}
                    </SatinPanel>
                  )}
                </SatinPanel>

                {/* Right Column: IRS Pub. 1771 501(c)(3) Quid-Pro-Quo Split Receipt Generator */}
                <SatinPanel depth="raised" className="p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-base font-extrabold text-[#F2F7FF] flex items-center gap-2">
                      <HeartHandshake className="w-5 h-5 text-[#0C55C0]" />
                      501(c)(3) Quid-Pro-Quo Donation Split Receipt
                    </h2>
                    <span className="px-2.5 py-1 rounded-full bg-[#0D192E] border border-[#0C55C0] text-xs font-bold text-[#F2F7FF]">
                      IRS Pub. 1771
                    </span>
                  </div>
                  <p className="text-xs text-[#BDD0E2]">
                    Separates Gross Patron Charity Buy-In Into Non-Deductible Prize-Pool &amp; Hospitality Fair Market Value Versus Tax-Deductible Charitable Contribution.
                  </p>

                  <form onSubmit={handleGenerateReceipt} className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="block text-xs font-semibold text-[#BDD0E2]">
                        Donor Full Name *
                        <input
                          type="text"
                          required
                          value={donorName}
                          onChange={(e) => setDonorName(e.target.value)}
                          placeholder="Jordan Patron"
                          className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-sm text-[#F2F7FF]"
                        />
                      </label>
                      <label className="block text-xs font-semibold text-[#BDD0E2]">
                        Donor Email (Optional)
                        <input
                          type="email"
                          value={donorEmail}
                          onChange={(e) => setDonorEmail(e.target.value)}
                          placeholder="donor@example.com"
                          className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-sm text-[#F2F7FF]"
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <label className="block text-xs font-semibold text-[#BDD0E2]">
                        Gross Payment ($)
                        <input
                          type="number"
                          step="0.01"
                          min="1"
                          value={grossDonationUsd}
                          onChange={(e) => setGrossDonationUsd(e.target.value)}
                          className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-sm text-[#F2F7FF]"
                        />
                      </label>
                      <label className="block text-xs font-semibold text-[#BDD0E2]">
                        Prize-Pool Value ($)
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={prizePoolAllocationUsd}
                          onChange={(e) => setPrizePoolAllocationUsd(e.target.value)}
                          className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-sm text-[#F2F7FF]"
                        />
                      </label>
                      <label className="block text-xs font-semibold text-[#BDD0E2]">
                        Dinner / F&amp;B FMV ($)
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={hospitalityFmvUsd}
                          onChange={(e) => setHospitalityFmvUsd(e.target.value)}
                          className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-sm text-[#F2F7FF]"
                        />
                      </label>
                    </div>

                    <SatinButton
                      type="submit"
                      variant="primary"
                      size="md"
                      disabled={generatingReceipt || !donorName.trim()}
                      data-testid="generate-501c3-receipt-btn"
                      className="w-full min-h-[44px] text-xs font-bold flex items-center justify-center gap-2"
                    >
                      {generatingReceipt ? <Loader2 className="w-4 h-4 animate-spin" /> : <Receipt className="w-4 h-4" />}
                      {generatingReceipt ? 'Calculating Split Receipt...' : 'Generate 501(c)(3) Split Donation Receipt'}
                    </SatinButton>
                  </form>

                  {generatedReceipt && (
                    <SatinPanel
                      depth="inset"
                      data-testid="charity-split-receipt-card"
                      className="p-4 space-y-3 text-xs"
                    >
                      <div className="flex items-center justify-between border-b border-[#1E3A5F] pb-2">
                        <div>
                          <div className="font-bold text-[#F2F7FF]">{generatedReceipt.charity_name}</div>
                          <div className="text-[#BDD0E2] font-mono">
                            {generatedReceipt.receipt_number}
                            {generatedReceipt.charity_ein ? ` · EIN ${generatedReceipt.charity_ein}` : ''}
                          </div>
                        </div>
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          onClick={handleExportReceiptCsv}
                          className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Export Receipt CSV
                        </SatinButton>
                      </div>

                      <div className="grid grid-cols-3 gap-2 text-center">
                        <div className="p-2.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F]">
                          <div className="text-sm font-extrabold text-[#F2F7FF]">
                            {fmtUsdFromCents(generatedReceipt.gross_payment_cents)}
                          </div>
                          <div className="text-[11px] text-[#BDD0E2]">Gross Paid</div>
                        </div>
                        <div className="p-2.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F]">
                          <div className="text-sm font-extrabold text-[#BDD0E2]">
                            {fmtUsdFromCents(generatedReceipt.goods_and_services_value_cents)}
                          </div>
                          <div className="text-[11px] text-[#BDD0E2]">Goods &amp; Prize FMV</div>
                        </div>
                        <div className="p-2.5 rounded-lg bg-[#0D192E] border border-[#0C55C0]">
                          <div className="text-sm font-extrabold text-[#F2F7FF]">
                            {fmtUsdFromCents(generatedReceipt.tax_deductible_contribution_cents)}
                          </div>
                          <div className="text-[11px] text-[#F2F7FF]">Tax-Deductible</div>
                        </div>
                      </div>

                      <p className="text-[11px] leading-relaxed text-[#BDD0E2]">
                        {generatedReceipt.irs_pub_1771_disclosure}
                      </p>
                    </SatinPanel>
                  )}
                </SatinPanel>
              </div>
            )}
          </div>
        </main>
      </CobaltWorkspace>
    </CommanderLayout>
  );
}
