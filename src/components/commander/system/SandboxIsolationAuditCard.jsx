/**
 * On-Demand Sandbox Isolation Audit Diagnostic Card (P9-09)
 *
 * Mounted lazily inside SystemInfoDetails.jsx via next/dynamic({ ssr: false }).
 * Queries GET /api/commander/floor/sandbox-status and displays whether the venue
 * is an isolated production room vs a flagged sandbox room, entity sandbox flags,
 * and ledger/live floor counts returned by `commander_floor_sandbox_audit`.
 */
import { useState, useEffect, useCallback } from 'react';
import { ShieldCheck, AlertTriangle, RefreshCw, Loader2 } from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';

const ENTITY_FLAG_FIELDS = [
  { key: 'tables_total', label: 'Tables Total' },
  { key: 'tables_not_sandbox', label: 'Tables Not Flagged Sandbox' },
  { key: 'dealers_total', label: 'Dealers Total' },
  { key: 'dealers_not_sandbox', label: 'Dealers Not Flagged Sandbox' },
  { key: 'members_total', label: 'Member Cards Total' },
  { key: 'members_not_sandbox', label: 'Members Not Tagged Sandbox' },
  { key: 'members_with_balance', label: 'Members Holding Time Or Comps' },
];

const LEDGER_COUNT_FIELDS = [
  { key: 'cash_transactions', label: 'Cash & Chip Transactions' },
  { key: 'comp_transactions', label: 'Comp Transactions' },
  { key: 'time_purchases', label: 'Time Purchases' },
  { key: 'card_time_receipts', label: 'Card Time Receipts' },
  { key: 'jackpot_ledger', label: 'Jackpot Ledger Rows' },
  { key: 'tournaments', label: 'Tournaments' },
  { key: 'timed_sessions', label: 'Timed Table Sessions' },
  { key: 'seats_with_buyin', label: 'Seats With Buy-In' },
];

const LIVE_FLOOR_FIELDS = [
  { key: 'open_games', label: 'Open Games' },
  { key: 'active_waitlist', label: 'Active Waitlist' },
  { key: 'occupied_table_seats', label: 'Occupied Table Seats' },
  { key: 'open_floor_calls', label: 'Open Floor Calls' },
];

function formatAuditCount(val) {
  const n = Number(val);
  return Number.isInteger(n) && n >= 0 ? n.toLocaleString() : 'N/A';
}

export default function SandboxIsolationAuditCard({ venueId } = {}) {
  const [audit, setAudit] = useState(null);
  const [loading, setLoading] = useState(true);
  const [unavailableMsg, setUnavailableMsg] = useState('');

  const loadAudit = useCallback(async (signal) => {
    setLoading(true);
    setUnavailableMsg('');
    try {
      const qs = venueId ? `?venue_id=${encodeURIComponent(String(venueId))}` : '';
      const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch(`/api/commander/floor/sandbox-status${qs}`, fetchOpts);
      const json = await res.json().catch(() => null);
      if (signal?.aborted) return;
      if (res.status === 503) {
        setAudit(null);
        setUnavailableMsg(
          typeof json?.error === 'string' && json.error.trim()
            ? `${json.error}: Sandbox Isolation Audit RPC Is Currently Unreachable For This Venue.`
            : 'Sandbox Status Unavailable: Sandbox Isolation Audit RPC Is Currently Unreachable For This Venue.',
        );
        return;
      }
      if (!res.ok || !json?.success || !json?.data || typeof json.data !== 'object') {
        setAudit(null);
        setUnavailableMsg(
          typeof json?.error === 'string' && json.error.trim()
            ? json.error
            : 'Could Not Load Sandbox Isolation Audit Status.',
        );
        return;
      }
      setAudit(json.data);
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setAudit(null);
        setUnavailableMsg('Sandbox Status Unavailable: Network Error Reading Sandbox Audit.');
      }
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, [venueId]);

  useEffect(() => {
    const controller = new AbortController();
    loadAudit(controller.signal);
    return () => controller.abort();
  }, [loadAudit]);

  const isFlaggedSandbox = audit?.venue_is_sandbox === true;
  const nonSandboxEntitiesCount =
    (Number(audit?.tables_not_sandbox) || 0)
    + (Number(audit?.dealers_not_sandbox) || 0)
    + (Number(audit?.members_not_sandbox) || 0)
    + (Number(audit?.members_with_balance) || 0);
  const ledgerActivityTotal = LEDGER_COUNT_FIELDS.reduce(
    (sum, item) => sum + (Number(audit?.[item.key]) || 0),
    0,
  );
  const sandboxContaminated = isFlaggedSandbox && (nonSandboxEntitiesCount > 0 || ledgerActivityTotal > 0);

  return (
    <SatinPanel
      as="section"
      depth="raised"
      data-testid="sandbox-isolation-audit-card"
      aria-label="Sandbox Isolation Audit"
      className="p-4 rounded-xl space-y-3 mb-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[#1054AE]/20 border border-[#2A4560] flex items-center justify-center shrink-0">
            {sandboxContaminated ? (
              <AlertTriangle className="w-4 h-4 text-[#EF4444]" aria-hidden="true" />
            ) : (
              <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            )}
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-[#F2F7FF]">Sandbox Isolation Audit</h3>
              {audit && (
                <span
                  data-testid="sandbox-isolation-mode-badge"
                  className={`px-2.5 py-0.5 rounded-full text-xs font-bold border ${
                    sandboxContaminated
                      ? 'bg-[#EF4444]/15 border-[#EF4444] text-[#EF4444]'
                      : 'bg-[#1054AE] border-[#2A4560] text-[#F2F7FF]'
                  }`}
                >
                  {isFlaggedSandbox
                    ? (sandboxContaminated ? 'Sandbox Flagged With Mixed Entities' : 'Flagged Sandbox Venue')
                    : 'Isolated Production Venue'}
                </span>
              )}
            </div>
            <p className="text-xs text-[#9FB3C8]">
              Read-Only Database Proof From Floor Sandbox Guard (Zero Patron PII)
            </p>
          </div>
        </div>
        <SatinButton
          type="button"
          variant="secondary"
          size="sm"
          data-testid="sandbox-isolation-audit-refresh"
          disabled={loading}
          onClick={() => loadAudit()}
          className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
        >
          {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          Refresh
        </SatinButton>
      </div>

      {unavailableMsg && (
        <div
          role="status"
          data-testid="sandbox-audit-unavailable"
          className="px-3 py-2.5 rounded-lg bg-[#040D18] border border-[#2A4560] text-xs font-semibold text-[#BDD0E2]"
        >
          {unavailableMsg}
        </div>
      )}

      {loading && !audit && !unavailableMsg && (
        <div role="status" className="text-xs text-[#9FB3C8] py-2">
          Reading Venue Sandbox Isolation Audit...
        </div>
      )}

      {audit && (
        <div className="space-y-3">
          <div className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#2A4560] flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-[#BDD0E2]">
              Venue #{audit.venue_id ?? venueId ?? '--'} · Commander Enabled: <strong className="text-[#F2F7FF]">{audit.commander_enabled ? 'Yes' : 'No'}</strong> · Venue Sandbox Flag: <strong className="text-[#F2F7FF]">{isFlaggedSandbox ? 'True' : 'False'}</strong>
            </span>
            <span className={sandboxContaminated ? 'font-bold text-[#EF4444]' : 'font-semibold text-[#F2F7FF]'}>
              {isFlaggedSandbox
                ? (sandboxContaminated
                  ? 'Scheduled Probe Blocked: Non-Sandbox Entities Or Money Rows Detected'
                  : 'Pure Sandbox Verified: Zero Money Rows & Zero Non-Sandbox Entities')
                : 'Production Protected: Scheduled Floor Probes Refused By Guard'}
            </span>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-bold text-[#F2F7FF]">Entity Sandbox Flags</div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {ENTITY_FLAG_FIELDS.map((field) => (
                <div key={field.key} className="p-2 rounded-lg bg-[#040D18] border border-[#2A4560]">
                  <div className="text-[11px] text-[#9FB3C8]">{field.label}</div>
                  <div className="text-sm font-bold text-[#F2F7FF] font-mono mt-0.5">
                    {formatAuditCount(audit[field.key])}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-bold text-[#F2F7FF]">Money, Chip, Time &amp; Billing Counts</div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {LEDGER_COUNT_FIELDS.map((field) => (
                <div key={field.key} className="p-2 rounded-lg bg-[#040D18] border border-[#2A4560]">
                  <div className="text-[11px] text-[#9FB3C8]">{field.label}</div>
                  <div className="text-sm font-bold text-[#F2F7FF] font-mono mt-0.5">
                    {formatAuditCount(audit[field.key])}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-bold text-[#F2F7FF]">Live Floor Counts</div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {LIVE_FLOOR_FIELDS.map((field) => (
                <div key={field.key} className="p-2 rounded-lg bg-[#040D18] border border-[#2A4560]">
                  <div className="text-[11px] text-[#9FB3C8]">{field.label}</div>
                  <div className="text-sm font-bold text-[#F2F7FF] font-mono mt-0.5">
                    {formatAuditCount(audit[field.key])}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </SatinPanel>
  );
}
