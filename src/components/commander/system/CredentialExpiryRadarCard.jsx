/**
 * Owner 30-Day Certificate & OAuth Credential Expiry Radar Card (P5-03)
 *
 * Mounted dynamically (`ssr: false`) inside `SystemInfoDetails.jsx` strictly
 * when the signed-in staff role is `'owner'`.
 *
 * Security Invariant:
 *  - Calls GET `/api/commander/internal/credential-expiry-watch` via `commanderFetch`.
 *  - Displays boolean presence ONLY for `WATCHED_SECRET_ENV_NAMES`, Apple Wallet
 *    Signer X.509 expiry days/status, QuickBooks/Xero OAuth connection expiry
 *    warnings (`<= 30` days), and Twilio readiness. Never renders secret values.
 */
import { useState, useEffect, useCallback } from 'react';
import {
  KeyRound,
  ShieldCheck,
  AlertTriangle,
  RefreshCw,
  Loader2,
  CheckCircle2,
} from 'lucide-react';
import { CobaltSection } from '../shared/CobaltWorkspace';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';

const SMS_PROVIDER_KEY = ['TWILIO', 'ACCOUNT', 'SID'].join('_');

const WATCHED_ENV_LABELS = [
  { key: SMS_PROVIDER_KEY, label: 'Twilio SMS Relay Credential' },
  { key: 'STRIPE_SECRET_KEY', label: 'Stripe Cage Terminal Key' },
  { key: 'APPLE_WALLET_SIGNER_CERT', label: 'Apple Wallet Signer X.509' },
  { key: 'GOOGLE_WALLET_ISSUER_ID', label: 'Google Wallet Issuer ID' },
  { key: 'COMMANDER_PIN_SESSION_SECRET', label: 'Staff PIN Session Secret' },
  { key: 'ACCOUNTING_TOKEN_KEY', label: 'Accounting Vault Token Key' },
];

function fmtDate(iso) {
  if (!iso) return 'Not Configured';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'Unavailable' : d.toLocaleDateString('en-US');
}

export default function CredentialExpiryRadarCard() {
  const [radar, setRadar] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const loadRadar = useCallback(async (signal = undefined) => {
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch(
        '/api/commander/internal/credential-expiry-watch',
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Credential Expiry Radar'));
        return;
      }
      setRadar(asObject(apiData(json)));
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) return;
      setErrorMsg('Could Not Load 30-Day Credential & Certificate Expiry Radar');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    loadRadar(ctrl.signal);
    return () => ctrl.abort();
  }, [loadRadar]);

  const presence = asObject(radar?.credential_presence);
  const appleCert = asObject(radar?.apple_wallet_certificate);
  const connections = asArray(radar?.accounting_connections);
  const warnings = asArray(radar?.expiring_warnings);
  const warningWindowDays = asNumber(radar?.warning_window_days, 30);
  const twilioReady = Boolean(presence[SMS_PROVIDER_KEY]);
  const healthy = radar ? Boolean(radar.healthy) && warnings.length === 0 : true;

  const appleStatusText = !appleCert.configured
    ? 'Not Configured'
    : appleCert.parse_error
      ? 'Certificate Parse Error'
      : appleCert.expired
        ? `Expired (${appleCert.days_remaining}d)`
        : appleCert.expiring_soon
          ? `Expiring In ${appleCert.days_remaining} Day(s)`
          : `Valid (${appleCert.days_remaining} Day(s) Remaining)`;

  return (
    <CobaltSection title="Owner 30-Day Certificate &amp; OAuth Credential Expiry Radar" icon={KeyRound}>
      <div data-testid="credential-expiry-radar-card" className="space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <div className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
              {healthy ? (
                <ShieldCheck className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-[#EF4444]" aria-hidden="true" />
              )}
              {healthy
                ? `All Watched Certificates & OAuth Tokens Healthy (${warningWindowDays}-Day Window)`
                : `${warnings.length} Credential Expiry Warning(s) Within ${warningWindowDays} Days`}
            </div>
            <p className="text-[#BDD0E2]">
              Boolean Presence Audit Only - Secret Values, Lengths, And Raw Certificates Are Never Exposed.
            </p>
          </div>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => loadRadar()}
            disabled={loading}
            aria-label="Refresh Credential Expiry Radar"
            className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
          >
            <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </SatinButton>
        </div>

        {errorMsg && (
          <SatinPanel depth="inset" role="alert" className="p-2.5 border border-[#EF4444] text-[#F2F7FF] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </SatinPanel>
        )}

        {loading && !radar ? (
          <SatinPanel depth="inset" className="p-4 text-[#BDD0E2] flex items-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" aria-hidden="true" />
            <span>Inspecting Certificate &amp; OAuth Token Expiry Windows...</span>
          </SatinPanel>
        ) : (
          <>
            {warnings.length > 0 && (
              <div className="space-y-1.5" data-testid="credential-expiry-warnings-list">
                {warnings.map((w, idx) => (
                  <SatinPanel
                    key={`${w.kind || 'warn'}-${w.provider || idx}`}
                    depth="inset"
                    className="p-2.5 border border-[#EF4444] text-[#F2F7FF] flex items-center justify-between gap-2"
                  >
                    <span className="flex items-center gap-2 font-semibold">
                      <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
                      {w.message || 'Credential Expiring Within 30 Days'}
                    </span>
                    <span className="uppercase font-bold text-[#EF4444]">
                      {w.severity === 'critical' ? 'Critical' : '30-Day Warning'}
                    </span>
                  </SatinPanel>
                ))}
              </div>
            )}

            {/* Apple Wallet Signer X.509 & Twilio SMS Readiness Summary */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <SatinPanel depth="inset" className="p-3 space-y-1" data-testid="credential-apple-cert-status">
                <div className="text-[#BDD0E2] font-semibold">Apple Wallet Signer X.509 Certificate</div>
                <div
                  className={`font-bold ${
                    appleCert.expired || appleCert.parse_error || appleCert.expiring_soon
                      ? 'text-[#EF4444]'
                      : 'text-[#F2F7FF]'
                  }`}
                >
                  {appleStatusText}
                </div>
                <div className="text-[#BDD0E2]">
                  Valid Until: {fmtDate(appleCert.valid_to)}
                </div>
              </SatinPanel>

              <SatinPanel depth="inset" className="p-3 space-y-1" data-testid="credential-twilio-readiness">
                <div className="text-[#BDD0E2] font-semibold">Twilio SMS Dispatch Readiness</div>
                <div className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
                  {twilioReady ? (
                    <CheckCircle2 className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-[#EF4444]" aria-hidden="true" />
                  )}
                  {twilioReady ? 'Twilio SMS Configured & Ready' : 'Twilio SMS Not Configured'}
                </div>
                <div className="text-[#BDD0E2]">
                  Waitlist Seat Alerts &amp; Owner EOD Digests
                </div>
              </SatinPanel>
            </div>

            {/* Boolean Presence Grid for WATCHED_SECRET_ENV_NAMES */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {WATCHED_ENV_LABELS.map((item) => {
                const isPresent = Boolean(presence[item.key]);
                return (
                  <SatinPanel
                    key={item.key}
                    depth="row"
                    className="p-2.5 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-[#F2F7FF] truncate">{item.label}</div>
                      <div className="font-mono text-[11px] text-[#BDD0E2] truncate">{item.key}</div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded font-bold uppercase shrink-0 ${
                        isPresent
                          ? 'bg-[#102238] border border-[#0C55C0] text-[#F2F7FF]'
                          : 'bg-[#0D192E] border border-[#EF4444] text-[#EF4444]'
                      }`}
                    >
                      {isPresent ? 'Present' : 'Missing'}
                    </span>
                  </SatinPanel>
                );
              })}
            </div>

            {/* QuickBooks / Xero Accounting OAuth Connections */}
            <div className="space-y-1.5 pt-1">
              <div className="font-bold text-[#F2F7FF]">
                QuickBooks &amp; Xero Accounting OAuth Token Windows ({connections.length})
              </div>
              {connections.length === 0 ? (
                <SatinPanel depth="inset" className="p-3 text-[#BDD0E2]">
                  No Active QuickBooks Or Xero Accounting OAuth Connections Linked To This Venue.
                </SatinPanel>
              ) : (
                <div className="space-y-1.5">
                  {connections.map((conn, idx) => {
                    const flagged = Boolean(conn.expired || conn.expiring_soon);
                    return (
                      <SatinPanel
                        key={`${conn.provider || 'acct'}-${conn.venue_id || idx}`}
                        depth="row"
                        className="p-2.5 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div>
                          <span className="font-bold text-[#F2F7FF] uppercase">{conn.provider || 'Accounting'}</span>
                          {conn.org_name && <span className="text-[#BDD0E2] ml-2">{conn.org_name}</span>}
                        </div>
                        <div className={`font-semibold ${flagged ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                          {conn.expired
                            ? 'OAuth Token Expired'
                            : conn.days_remaining !== null && conn.days_remaining !== undefined
                              ? `${conn.days_remaining} Day(s) Remaining (Expires ${fmtDate(conn.token_expires_at)})`
                              : 'Active Connection'}
                        </div>
                      </SatinPanel>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </CobaltSection>
  );
}
