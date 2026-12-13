/**
 * DeliverabilityHealthPanel
 * 7-day notification deliverability & player reach health strip for /commander/notifications.
 * Built strictly with #SmarterDesign Satin primitives (SatinPanel, SatinButton).
 * Zero raw flat buttons, zero emojis, zero em-dashes, Title Case UI labels.
 */
import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import {
  Activity,
  Users,
  Smartphone,
  MessageSquareOff,
  AlertTriangle,
  RefreshCw,
  Loader2,
} from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';

const CHANNEL_ROWS = [
  { key: 'sms', label: 'SMS' },
  { key: 'email', label: 'Email' },
  { key: 'push', label: 'Push' },
  { key: 'in_app', label: 'In-App' },
];

export default function DeliverabilityHealthPanel({ venueId }) {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [health, setHealth] = useState(null);

  const loadHealth = useCallback(async (signal = null, isRefresh = false) => {
    if (!venueId) {
      setLoading(false);
      return;
    }
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      const safeSignal = signal instanceof AbortSignal ? signal : undefined;
      const res = await commanderFetch(
        `/api/commander/notifications/deliverability?venue_id=${encodeURIComponent(venueId)}`,
        safeSignal ? { signal: safeSignal } : {}
      );
      const json = await readJson(res);
      if (safeSignal?.aborted) return;
      if (!res.ok || json?.success === false) {
        setError(json?.error?.message || json?.error || 'Could Not Load Deliverability Health');
        return;
      }
      setHealth(apiData(json));
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setError('Could Not Load Deliverability Health');
      }
    } finally {
      if (!(signal instanceof AbortSignal && signal.aborted)) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) {
      setLoading(false);
      return undefined;
    }
    const ctrl = new AbortController();
    loadHealth(ctrl.signal, false);
    return () => ctrl.abort();
  }, [venueId, loadHealth]);

  const rosterTotal = Number(health?.roster_total || 0);
  const linkedCount = Number(health?.linked_account_count || 0);
  const unlinkedCount = Number(health?.unlinked_member_count || 0);
  const linkedPct = rosterTotal > 0 ? Math.round((linkedCount / rosterTotal) * 100) : 0;
  const totalSent = Number(health?.total_sent || 0);
  const totalFailed = Number(health?.total_failed || 0);
  const deliveryRate = Number(health?.delivery_rate_pct || 0);
  const smsOptOuts = Number(health?.sms_opt_out_count || 0);
  const pushSubscribers = Number(health?.push_subscriber_count || 0);
  const hasAttempts = totalSent + totalFailed > 0;

  return (
    <SatinPanel
      depth="raised"
      className="rounded-xl p-4 space-y-3"
      data-testid="deliverability-health-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-[#0C55C0]/20 border border-[#1054AE]/40 flex items-center justify-center flex-shrink-0">
            <Activity className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-[#F2F7FF]">Deliverability &amp; Reach Health</h2>
            <p className="text-xs text-[#9FB3C8]">
              Last 7 Days Delivery Performance And Member Channel Reach
            </p>
          </div>
        </div>

        <SatinButton
          variant="secondary"
          size="sm"
          disabled={loading || refreshing}
          onClick={() => loadHealth(null, true)}
          aria-label="Refresh Deliverability Health"
          className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
        >
          {refreshing ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
          )}
          <span>Refresh Health</span>
        </SatinButton>
      </div>

      {error && (
        <div
          role="alert"
          data-testid="deliverability-error-banner"
          className="rounded-lg px-3 py-2 bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#FCA5A5] flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 text-[#EF4444] flex-shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {loading && !health ? (
        <div className="py-4 flex items-center justify-center gap-2 text-xs text-[#9FB3C8]">
          <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" aria-hidden="true" />
          <span>Loading Deliverability Health...</span>
        </div>
      ) : health ? (
        <>
          {/* KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <SatinPanel depth="inset" className="rounded-xl p-3 min-w-0">
              <p className="text-[11px] font-semibold text-[#9FB3C8]">7-Day Delivery Rate</p>
              <p className="text-lg font-extrabold text-[#F2F7FF] mt-0.5" data-testid="deliverability-rate-value">
                {hasAttempts ? `${deliveryRate.toFixed(1)}%` : 'No Sends'}
              </p>
              <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                {totalSent} Sent · {totalFailed} Failed
              </p>
            </SatinPanel>

            <SatinPanel depth="inset" className="rounded-xl p-3 min-w-0">
              <p className="text-[11px] font-semibold text-[#9FB3C8] flex items-center gap-1">
                <Users className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                <span>Linked Roster</span>
              </p>
              <p className="text-lg font-extrabold text-[#F2F7FF] mt-0.5" data-testid="deliverability-linked-value">
                {linkedCount} / {rosterTotal}
              </p>
              <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                {linkedPct}% Linked Accounts
              </p>
            </SatinPanel>

            <SatinPanel depth="inset" className="rounded-xl p-3 min-w-0">
              <p className="text-[11px] font-semibold text-[#9FB3C8] flex items-center gap-1">
                <Smartphone className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                <span>Push Subscribers</span>
              </p>
              <p className="text-lg font-extrabold text-[#F2F7FF] mt-0.5" data-testid="deliverability-push-value">
                {pushSubscribers}
              </p>
              <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                Active Room Devices
              </p>
            </SatinPanel>

            <SatinPanel depth="inset" className="rounded-xl p-3 min-w-0">
              <p className="text-[11px] font-semibold text-[#9FB3C8] flex items-center gap-1">
                <MessageSquareOff className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                <span>SMS Opt-Outs</span>
              </p>
              <p className="text-lg font-extrabold text-[#F2F7FF] mt-0.5" data-testid="deliverability-optout-value">
                {smsOptOuts}
              </p>
              <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                {Number(health.valid_phone_count || 0)} Valid Phones
              </p>
            </SatinPanel>
          </div>

          {/* Per-Channel Breakdown */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {CHANNEL_ROWS.map(({ key, label }) => {
              const ch = health.by_channel?.[key] || { sent: 0, failed: 0, pending: 0, delivery_rate_pct: 0 };
              const chAttempts = Number(ch.sent || 0) + Number(ch.failed || 0);
              return (
                <div
                  key={key}
                  data-testid={`deliverability-channel-${key}`}
                  className="rounded-lg bg-[#040D18] border border-[#2A4560] px-3 py-2 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-[#F2F7FF]">{label}</p>
                    <p className="text-[11px] text-[#9FB3C8]">
                      {ch.sent} Sent · {ch.failed} Failed
                    </p>
                  </div>
                  <span className={`text-xs font-bold flex-shrink-0 ${ch.failed > 0 ? 'text-[#FCA5A5]' : 'text-[#F2F7FF]'}`}>
                    {chAttempts > 0 ? `${Number(ch.delivery_rate_pct || 0).toFixed(0)}%` : 'Idle'}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Actionable Callouts */}
          {(unlinkedCount > 0 || smsOptOuts > 0 || health.truncated) && (
            <div
              data-testid="deliverability-action-callout"
              className="rounded-lg px-3.5 py-2.5 bg-[#132A42] border border-[#445E77] text-xs text-[#BDD0E2] flex flex-wrap items-center justify-between gap-2"
            >
              <div className="space-y-0.5 min-w-0 flex-1">
                {unlinkedCount > 0 && (
                  <p className="text-[#F2F7FF] font-medium">
                    {unlinkedCount} Unlinked Club {unlinkedCount === 1 ? 'Member' : 'Members'} Cannot Receive In-App Or Push Alerts Yet.
                  </p>
                )}
                {smsOptOuts > 0 && (
                  <p className="text-[#BDD0E2]">
                    {smsOptOuts} {smsOptOuts === 1 ? 'Player Has' : 'Players Have'} Opted Out Of SMS. Encourage Web Push Alerts On My Promos.
                  </p>
                )}
                {health.truncated && (
                  <p className="text-[#9FB3C8]">
                    Metrics Reached The Safe Scan Limit And Represent A Partial Window.
                  </p>
                )}
              </div>
              {unlinkedCount > 0 && (
                <Link
                  href="/commander/members"
                  className="min-h-[44px] px-3 inline-flex items-center rounded-lg border border-[#1054AE] bg-[#0C55C0]/20 text-xs font-semibold text-[#F2F7FF] hover:bg-[#0C55C0]/35 flex-shrink-0"
                >
                  Review Unlinked Members
                </Link>
              )}
            </div>
          )}
        </>
      ) : null}
    </SatinPanel>
  );
}
