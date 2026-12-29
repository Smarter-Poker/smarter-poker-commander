/**
 * Outbound Partner Webhooks Management & Dead-Letter Replay Panel (Phase 8 - P8-06)
 * Mounted dynamically (`ssr: false`) on `pages/commander/settings.js` and `SystemInfoDetails.jsx`.
 *
 * Wires GET, POST, PATCH, and DELETE on `/api/commander/admin/webhooks` plus
 * 1-tap dead-letter delivery replay via `POST /api/commander/admin/webhooks/[id]/replay`.
 */
import { useState, useEffect, useCallback } from 'react';
import {
  Webhook,
  Plus,
  RefreshCw,
  Trash2,
  RotateCcw,
  Copy,
  Check,
  AlertTriangle,
  CheckCircle2,
  Loader2,
} from 'lucide-react';
import { CobaltSection } from '../shared/CobaltWorkspace';
import { SatinPanel, SatinButton, SatinChip } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';

// Browser-safe event list matching SUPPORTED_WEBHOOK_EVENTS without importing server crypto modules.
export const WEBHOOK_EVENT_CHOICES = Object.freeze([
  'waitlist.joined',
  'waitlist.seated',
  'tournament.started',
  'tournament.completed',
  'table.opened',
  'table.broken',
  'member.enrolled',
  'member.checked_in',
]);

function fmtTimestamp(raw) {
  if (!raw) return 'Never';
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? 'Unavailable' : d.toLocaleString('en-US');
}

export default function OutboundWebhooksPanel({ venueId }) {
  const [webhooks, setWebhooks] = useState([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busyHookId, setBusyHookId] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [createdSecret, setCreatedSecret] = useState('');
  const [copiedSecret, setCopiedSecret] = useState(false);

  const [name, setName] = useState('');
  const [endpointUrl, setEndpointUrl] = useState('');
  const [selectedEvents, setSelectedEvents] = useState(() => [...WEBHOOK_EVENT_CHOICES]);

  const loadWebhooks = useCallback(async (signal = undefined) => {
    if (!venueId) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch(
        `/api/commander/admin/webhooks?venue_id=${encodeURIComponent(String(venueId))}`,
        signal ? { signal } : {},
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Partner Webhooks'));
        return;
      }
      setWebhooks(asArray(apiData(json).webhooks));
    } catch {
      if (!signal?.aborted) {
        setErrorMsg('Network Error Loading Partner Webhooks');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    const ctrl = new AbortController();
    loadWebhooks(ctrl.signal);
    return () => ctrl.abort();
  }, [loadWebhooks]);

  function toggleEventChoice(ev) {
    setSelectedEvents((prev) => {
      if (prev.includes(ev)) {
        const next = prev.filter((item) => item !== ev);
        return next.length > 0 ? next : prev;
      }
      return [...prev, ev];
    });
  }

  async function handleCreateWebhook(e) {
    e.preventDefault();
    if (!venueId || creating || !endpointUrl.trim()) return;
    setCreating(true);
    setErrorMsg('');
    setStatusMsg('');
    setCreatedSecret('');
    try {
      const res = await commanderFetch('/api/commander/admin/webhooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: Number(venueId),
          name: name.trim() || 'Partner Webhook',
          endpoint_url: endpointUrl.trim(),
          subscribed_events: selectedEvents,
          is_active: true,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Create Partner Webhook'));
        return;
      }
      const data = asObject(apiData(json));
      if (typeof data.signing_secret === 'string' && data.signing_secret) {
        setCreatedSecret(data.signing_secret);
      }
      setName('');
      setEndpointUrl('');
      setStatusMsg('Outbound HTTPS Partner Webhook Registered.');
      await loadWebhooks();
    } catch {
      setErrorMsg('Network Error Creating Partner Webhook');
    } finally {
      setCreating(false);
    }
  }

  async function handleToggleActive(hook) {
    if (!hook?.id || busyHookId) return;
    setBusyHookId(hook.id);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await commanderFetch('/api/commander/admin/webhooks', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: Number(venueId),
          id: hook.id,
          is_active: !hook.is_active,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Update Partner Webhook'));
        return;
      }
      setStatusMsg(`Webhook "${hook.name || 'Partner Webhook'}" ${hook.is_active ? 'Paused' : 'Activated'}.`);
      await loadWebhooks();
    } catch {
      setErrorMsg('Network Error Updating Partner Webhook');
    } finally {
      setBusyHookId('');
    }
  }

  async function handleDeleteWebhook(hook) {
    if (!hook?.id || busyHookId) return;
    setBusyHookId(hook.id);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await commanderFetch(
        `/api/commander/admin/webhooks?venue_id=${encodeURIComponent(String(venueId))}&id=${encodeURIComponent(String(hook.id))}`,
        { method: 'DELETE' },
      );
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Delete Partner Webhook'));
        return;
      }
      setStatusMsg(`Deleted Webhook "${hook.name || hook.id}".`);
      await loadWebhooks();
    } catch {
      setErrorMsg('Network Error Deleting Partner Webhook');
    } finally {
      setBusyHookId('');
    }
  }

  async function handleReplayDeadLetters(hook) {
    if (!hook?.id || busyHookId) return;
    setBusyHookId(hook.id);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await commanderFetch(
        `/api/commander/admin/webhooks/${encodeURIComponent(String(hook.id))}/replay`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ venue_id: Number(venueId) }),
        },
      );
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Replay Failed Deliveries'));
        return;
      }
      const data = asObject(apiData(json));
      const count = asNumber(data.replayed_count, 0);
      setStatusMsg(
        count > 0
          ? `Re-Queued ${count} Dead-Letter Delivery Item(s) For "${hook.name || 'Partner Webhook'}".`
          : `No Dead-Letter Deliveries Waiting For "${hook.name || 'Partner Webhook'}".`,
      );
      await loadWebhooks();
    } catch {
      setErrorMsg('Network Error Replaying Dead-Letter Webhook Deliveries');
    } finally {
      setBusyHookId('');
    }
  }

  async function handleCopySecret() {
    if (!createdSecret) return;
    try {
      await navigator.clipboard.writeText(createdSecret);
      setCopiedSecret(true);
      setTimeout(() => setCopiedSecret(false), 2500);
    } catch {
      // Clipboard blocked in non-HTTPS test context
    }
  }

  return (
    <CobaltSection title="Outbound Partner Webhooks &amp; Dead-Letter Replay" icon={Webhook}>
      <div data-testid="outbound-webhooks-panel" className="space-y-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[#BDD0E2]">
            Register SSRF-Guarded HTTPS Partner Webhooks Signed With HMAC-SHA256 And Replay Dead-Letter Deliveries In One Tap.
          </p>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => loadWebhooks()}
            disabled={loading}
            aria-label="Refresh Partner Webhooks"
            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
          >
            <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </SatinButton>
        </div>

        <form onSubmit={handleCreateWebhook} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Webhook Label (E.g. Casino CRM Sync)"
              aria-label="Webhook Label"
              maxLength={100}
              className="min-h-[44px] px-3 rounded-xl bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF] placeholder-[#BDD0E2]"
            />
            <input
              type="url"
              value={endpointUrl}
              onChange={(e) => setEndpointUrl(e.target.value)}
              placeholder="https://hooks.partner.example.com/commander"
              aria-label="HTTPS Webhook Endpoint URL"
              required
              className="sm:col-span-2 min-h-[44px] px-3 rounded-xl bg-[#040D18] border border-[#1E3A5F] font-mono text-[#F2F7FF] placeholder-[#BDD0E2]"
            />
          </div>

          <div className="space-y-1.5">
            <span className="font-semibold text-[#BDD0E2]">Subscribed Event Filters</span>
            <div className="flex flex-wrap gap-1.5">
              {WEBHOOK_EVENT_CHOICES.map((ev) => (
                <SatinChip
                  key={ev}
                  selected={selectedEvents.includes(ev)}
                  onClick={() => toggleEventChoice(ev)}
                  className="min-h-[36px] px-2.5 text-[11px] font-mono"
                >
                  {ev}
                </SatinChip>
              ))}
            </div>
          </div>

          <div className="flex justify-end">
            <SatinButton
              type="submit"
              variant="primary"
              size="sm"
              disabled={creating || !endpointUrl.trim()}
              data-testid="create-partner-webhook-btn"
              className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
            >
              {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
              {creating ? 'Registering Webhook...' : 'Register HTTPS Webhook'}
            </SatinButton>
          </div>
        </form>

        {createdSecret && (
          <SatinPanel depth="inset" data-testid="webhook-created-secret-banner" className="p-3 border border-[#0C55C0] space-y-2">
            <div className="font-bold text-[#F2F7FF]">
              One-Time Signing Secret (Save Now - Encrypted At Rest And Never Shown Again):
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <code className="font-mono text-[#F2F7FF] break-all">{createdSecret}</code>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={handleCopySecret}
                className="min-h-[40px] px-3 text-xs font-semibold flex items-center gap-1.5"
              >
                {copiedSecret ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedSecret ? 'Copied' : 'Copy Secret'}
              </SatinButton>
            </div>
          </SatinPanel>
        )}

        {errorMsg && (
          <SatinPanel depth="inset" role="alert" className="p-3 border border-[#EF4444] text-[#F2F7FF] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" />
            <span>{errorMsg}</span>
          </SatinPanel>
        )}

        {statusMsg && (
          <SatinPanel depth="inset" role="status" className="p-3 border border-[#0C55C0] text-[#F2F7FF] flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#0C55C0] shrink-0" />
            <span>{statusMsg}</span>
          </SatinPanel>
        )}

        <div className="space-y-2">
          <div className="font-bold text-[#F2F7FF]">Active &amp; Configured Subscriptions ({webhooks.length})</div>
          {webhooks.length === 0 ? (
            <SatinPanel depth="inset" className="p-3 text-[#BDD0E2]">
              No Outbound Partner Webhooks Configured For This Venue Yet.
            </SatinPanel>
          ) : (
            <div className="space-y-2">
              {webhooks.map((hook) => {
                const failures = asNumber(hook.consecutive_failures, 0);
                const busy = busyHookId === hook.id;
                return (
                  <SatinPanel
                    key={hook.id}
                    depth="row"
                    data-testid={`partner-webhook-row-${hook.id}`}
                    className="p-3 space-y-2"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-[#F2F7FF] text-sm">{hook.name || 'Partner Webhook'}</span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                              hook.is_active
                                ? 'bg-[#0D192E] border-[#0C55C0] text-[#F2F7FF]'
                                : 'bg-[#040D18] border-[#1E3A5F] text-[#BDD0E2]'
                            }`}
                          >
                            {hook.is_active ? 'Active' : 'Paused'}
                          </span>
                          {failures > 0 && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-[#0D192E] border border-[#EF4444] text-[#EF4444]">
                              {failures} Consecutive Failure{failures === 1 ? '' : 's'}
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[#BDD0E2] break-all">{hook.endpoint_url}</div>
                        <div className="text-[#BDD0E2]">
                          Events: {asArray(hook.subscribed_events).join(', ') || 'All Supported Events'}
                        </div>
                        <div className="text-[#BDD0E2]">
                          Last Success: {fmtTimestamp(hook.last_success_at)} | Last Failure: {fmtTimestamp(hook.last_failure_at)}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          data-testid={`replay-webhook-btn-${hook.id}`}
                          onClick={() => handleReplayDeadLetters(hook)}
                          className="min-h-[40px] px-3 text-xs font-semibold flex items-center gap-1.5"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Replay Failed
                        </SatinButton>
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          data-testid={`toggle-webhook-btn-${hook.id}`}
                          onClick={() => handleToggleActive(hook)}
                          className="min-h-[40px] px-3 text-xs font-semibold"
                        >
                          {hook.is_active ? 'Pause' : 'Enable'}
                        </SatinButton>
                        <SatinButton
                          variant="danger"
                          size="sm"
                          disabled={busy}
                          data-testid={`delete-webhook-btn-${hook.id}`}
                          onClick={() => handleDeleteWebhook(hook)}
                          aria-label={`Delete ${hook.name || 'Webhook'}`}
                          className="min-h-[40px] px-2.5 text-xs font-semibold flex items-center gap-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Delete
                        </SatinButton>
                      </div>
                    </div>
                  </SatinPanel>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </CobaltSection>
  );
}
