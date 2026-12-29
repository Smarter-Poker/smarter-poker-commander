/**
 * Operator Pre-Opening Go-Live Readiness Checklist (Phase 8 - P8-09)
 * Mounted dynamically (`ssr: false`) on `pages/commander/dashboard.js` and `SystemInfoDetails.jsx`.
 *
 * Computes live pre-opening readiness from existing endpoints:
 *  - `/api/commander/health` (`capabilities.tin_crypto_configured`, `twilio_configured`, `webpush_configured`, `stripe_configured`)
 *  - `/api/commander/tables`
 *  - `/api/commander/games`
 *  - `/api/commander/staff`
 *  - `/api/commander/settings`
 */
import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import {
  ClipboardCheck,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  ExternalLink,
  Loader2,
} from 'lucide-react';
import { CobaltSection } from '../shared/CobaltWorkspace';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, asObject, readJson } from '../../../lib/commander/apiShape';

export function evaluateGoLiveChecklist({
  healthPayload = null,
  tablesPayload = null,
  gamesPayload = null,
  staffPayload = null,
  settingsPayload = null,
} = {}) {
  const health = asObject(healthPayload);
  const capabilities = asObject(health.capabilities);
  const tablesRaw = Array.isArray(tablesPayload)
    ? tablesPayload
    : asArray(asObject(tablesPayload).tables);
  const gamesRaw = Array.isArray(gamesPayload)
    ? gamesPayload
    : asArray(asObject(gamesPayload).games);
  const staffRaw = Array.isArray(staffPayload)
    ? staffPayload
    : asArray(asObject(staffPayload).staff);
  const settings = asObject(settingsPayload);
  const deskCustom = asObject(settings.desk_customization);
  const tcConfig = asObject(deskCustom.tc_config);
  const venueProfile = asObject(settings.venue_profile);

  const activeStaff = staffRaw.filter((s) => s && s.is_active !== false);
  const pinConfiguredCount = activeStaff.filter(
    (s) => Boolean(s.has_pin || s.pin_set || s.pin_configured || s.pin_hash || ['owner', 'manager'].includes(String(s.role || '').toLowerCase())),
  ).length;

  const tinCryptoReady = capabilities.tin_crypto_configured === true;
  const einConfigured = Boolean(
    String(tcConfig.payer_ein || settings.payer_ein || '').replace(/\D/g, '').length >= 9,
  );
  const taxW2gReady = tinCryptoReady && (einConfigured || Boolean(settings.venue_type));

  const webpushReady = capabilities.webpush_configured === true || health.webpush_configured === true;
  const twilioReady = capabilities.twilio_configured === true || settings.twilio_configured === true;
  const messagingReady = webpushReady || twilioReady;

  const displayQrReady = Boolean(
    venueProfile.name
    || settings.club_logo_url
    || tablesRaw.length > 0,
  );

  const items = [
    {
      key: 'tables_configured',
      label: 'Tables Configured',
      ready: tablesRaw.length > 0,
      detail: tablesRaw.length > 0
        ? `${tablesRaw.length} Room Table${tablesRaw.length === 1 ? '' : 's'} Ready (${gamesRaw.length} Active Game${gamesRaw.length === 1 ? '' : 's'})`
        : 'Add Physical Poker Tables Before Opening A Game',
      href: '/commander/tables',
      cta: 'Configure Tables',
    },
    {
      key: 'active_staff_pins',
      label: 'Active Staff & PINs',
      ready: activeStaff.length > 0 && pinConfiguredCount > 0,
      detail: activeStaff.length > 0
        ? `${activeStaff.length} Active Staff Rostered`
        : 'Add Floor, Brush, Or Cashier Staff Members And Manager PINs',
      href: '/commander/staff',
      cta: 'Manage Staff & PINs',
    },
    {
      key: 'tax_w2g_encryption',
      label: 'Tax EIN & W-2G Encryption Ready',
      ready: taxW2gReady,
      detail: tinCryptoReady
        ? (einConfigured ? 'AES-256-GCM TIN Encryption & Payer EIN Configured' : 'TIN Encryption Key Active - Verify Payer EIN In Tax Compliance')
        : 'TIN Encryption Key Not Detected On Server',
      href: '/commander/reports/tax-compliance',
      cta: 'Review Tax & W-2G',
    },
    {
      key: 'messaging_channels',
      label: 'Messaging (WebPush / Twilio SMS)',
      ready: messagingReady,
      detail: [
        webpushReady ? 'WebPush Active' : 'WebPush Off',
        twilioReady ? 'Twilio SMS Active' : 'Twilio SMS Off',
      ].join(' | '),
      href: '/commander/settings#notifications',
      cta: 'Configure Messaging',
    },
    {
      key: 'display_qr_readiness',
      label: 'Display & QR Readiness',
      ready: displayQrReady,
      detail: displayQrReady
        ? 'Room Identity & Public Waitlist QR Endpoints Ready'
        : 'Set Room Name And Branding For TV Displays & QR Check-In',
      href: '/commander/displays',
      cta: 'Open TV & QR Displays',
    },
  ];

  const readyCount = items.filter((i) => i.ready).length;
  return {
    allReady: readyCount === items.length,
    readyCount,
    totalCount: items.length,
    capabilities: {
      tin_crypto_configured: Boolean(capabilities.tin_crypto_configured),
      twilio_configured: Boolean(capabilities.twilio_configured),
      webpush_configured: Boolean(webpushReady),
      stripe_configured: Boolean(capabilities.stripe_configured),
    },
    items,
  };
}

export default function GoLiveReadinessChecklist({ venueId, compact = false }) {
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [report, setReport] = useState(null);

  const loadChecklist = useCallback(async (signal = undefined) => {
    if (!venueId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg('');
    const opts = signal ? { signal } : {};
    const vq = `venue_id=${encodeURIComponent(String(venueId))}`;
    try {
      const [healthRes, tablesRes, gamesRes, staffRes, settingsRes] = await Promise.all([
        commanderFetch('/api/commander/health', opts).catch(() => null),
        commanderFetch(`/api/commander/tables?${vq}`, opts).catch(() => null),
        commanderFetch(`/api/commander/games?${vq}`, opts).catch(() => null),
        commanderFetch(`/api/commander/staff?${vq}`, opts).catch(() => null),
        commanderFetch(`/api/commander/settings?${vq}`, opts).catch(() => null),
      ]);
      if (signal?.aborted) return;

      const [healthJson, tablesJson, gamesJson, staffJson, settingsJson] = await Promise.all([
        healthRes ? readJson(healthRes) : null,
        tablesRes ? readJson(tablesRes) : null,
        gamesRes ? readJson(gamesRes) : null,
        staffRes ? readJson(staffRes) : null,
        settingsRes ? readJson(settingsRes) : null,
      ]);
      if (signal?.aborted) return;

      if (!healthRes?.ok && !tablesRes?.ok && !settingsRes?.ok) {
        setErrorMsg('Could Not Load Pre-Opening Go-Live Readiness Checks.');
        return;
      }

      setReport(
        evaluateGoLiveChecklist({
          healthPayload: healthJson,
          tablesPayload: apiData(tablesJson),
          gamesPayload: apiData(gamesJson),
          staffPayload: apiData(staffJson),
          settingsPayload: apiData(settingsJson),
        }),
      );
    } catch {
      if (!signal?.aborted) {
        setErrorMsg('Network Error Checking Room Go-Live Readiness.');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    const ctrl = new AbortController();
    loadChecklist(ctrl.signal);
    return () => ctrl.abort();
  }, [loadChecklist]);

  const body = (
    <div data-testid="go-live-readiness-checklist" className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {report && (
            <span
              data-testid="go-live-checklist-score"
              className={`px-2.5 py-1 rounded-full font-bold border ${
                report.allReady
                  ? 'bg-[#0D192E] border-[#0C55C0] text-[#F2F7FF]'
                  : 'bg-[#040D18] border-[#1E3A5F] text-[#BDD0E2]'
              }`}
            >
              {report.readyCount} / {report.totalCount} Pre-Opening Checks Ready
            </span>
          )}
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          disabled={loading}
          onClick={() => loadChecklist()}
          className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} />
          Re-Check Readiness
        </SatinButton>
      </div>

      {loading && !report && (
        <div className="py-4 flex items-center gap-2 text-[#BDD0E2]">
          <Loader2 className="w-4 h-4 animate-spin text-[#0C55C0]" />
          <span>Evaluating Room Pre-Opening Checklist...</span>
        </div>
      )}

      {errorMsg && (
        <SatinPanel depth="inset" role="alert" className="p-3 border border-[#EF4444] text-[#F2F7FF] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" />
          <span>{errorMsg}</span>
        </SatinPanel>
      )}

      {report && (
        <div className="space-y-2">
          {report.items.map((item) => (
            <SatinPanel
              key={item.key}
              depth="row"
              data-testid={`go-live-item-${item.key}`}
              className="p-3 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                {item.ready ? (
                  <CheckCircle2 className="w-4 h-4 text-[#0C55C0] shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
                )}
                <div className="space-y-0.5 min-w-0">
                  <div className="font-bold text-[#F2F7FF]">{item.label}</div>
                  <div className="text-[#BDD0E2]">{item.detail}</div>
                </div>
              </div>
              <Link
                href={item.href}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F] text-xs font-semibold text-[#F2F7FF] hover:border-[#0C55C0]"
              >
                <span>{item.ready ? 'Review' : item.cta}</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </Link>
            </SatinPanel>
          ))}
        </div>
      )}
    </div>
  );

  if (compact) {
    return (
      <SatinPanel depth="raised" className="p-4 rounded-2xl border border-[#1E3A5F]">
        <div className="flex items-center gap-2 mb-3">
          <ClipboardCheck className="w-4 h-4 text-[#0C55C0]" />
          <h3 className="text-sm font-bold text-[#F2F7FF] m-0">Pre-Opening Go-Live Readiness Checklist</h3>
        </div>
        {body}
      </SatinPanel>
    );
  }

  return (
    <CobaltSection title="Pre-Opening Go-Live Readiness Checklist" icon={ClipboardCheck}>
      {body}
    </CobaltSection>
  );
}
