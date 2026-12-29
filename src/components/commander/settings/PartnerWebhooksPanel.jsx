/**
 * Outbound Partner Webhooks Management Console (Phase 6 - P6-08)
 *
 * Allows Owners and Managers to register HTTPS-only partner webhooks,
 * toggle active subscriptions, copy one-time signing secrets, replay
 * dead-letter deliveries, and remove endpoints.
 */
import React, { useState, useEffect, useCallback } from 'react';
import { Webhook, Plus, Trash2, RefreshCw, Copy, CheckCircle2, AlertTriangle, Loader2 } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData } from '../../../lib/commander/apiShape';
import { SatinButton } from '../shared/Satin';

const WEBHOOK_EVENT_OPTIONS = [
  'waitlist.joined',
  'waitlist.called',
  'waitlist.seated',
  'jackpot.verified',
  'day.closed',
  'member.enrolled',
  'member.checked_in',
  'tournament.started',
  'tournament.completed',
  'table.opened',
  'table.broken',
];

export default function PartnerWebhooksPanel({ venueId, disabled = false }) {
  const [webhooks, setWebhooks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [replayingId, setReplayingId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [selectedEvents, setSelectedEvents] = useState(['waitlist.called', 'jackpot.verified', 'day.closed', 'member.enrolled']);
  const [revealedSecret, setRevealedSecret] = useState('');
  const [copiedSecret, setCopiedSecret] = useState(false);

  const loadWebhooks = useCallback(async () => {
    if (!venueId) return;
    setLoading(true);
    setError('');
    try {
      const res = await commanderFetch(`/api/commander/admin/webhooks?venue_id=${encodeURIComponent(venueId)}`);
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setError(json?.error?.message || 'Unable To Load Partner Webhooks');
        return;
      }
      const payload = apiData(json);
      setWebhooks(Array.isArray(payload.webhooks) ? payload.webhooks : []);
    } catch {
      setError('Network Error Loading Partner Webhooks');
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    loadWebhooks();
  }, [loadWebhooks]);

  const toggleEventSelection = (evt) => {
    setSelectedEvents((prev) => (prev.includes(evt) ? prev.filter((item) => item !== evt) : [...prev, evt]));
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    if (disabled || saving || !venueId) return;
    setSaving(true);
    setError('');
    setNotice('');
    setRevealedSecret('');
    try {
      const res = await commanderFetch('/api/commander/admin/webhooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          name: newName.trim() || 'Partner Webhook',
          endpoint_url: newUrl.trim(),
          subscribed_events: selectedEvents,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setError(json?.error?.message || 'Unable To Create Partner Webhook');
        return;
      }
      setNewName('');
      setNewUrl('');
      const created = apiData(json);
      if (created.signing_secret) {
        setRevealedSecret(created.signing_secret);
      }
      setNotice('Partner Webhook Created. Copy The Signing Secret Now.');
      await loadWebhooks();
    } catch {
      setError('Network Error Creating Partner Webhook');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (hook) => {
    if (disabled || !venueId) return;
    setError('');
    setNotice('');
    try {
      const res = await commanderFetch('/api/commander/admin/webhooks', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          id: hook.id,
          is_active: !hook.is_active,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setError(json?.error?.message || 'Unable To Update Webhook Status');
        return;
      }
      setNotice(`Webhook ${hook.is_active ? 'Paused' : 'Activated'}`);
      await loadWebhooks();
    } catch {
      setError('Network Error Updating Webhook');
    }
  };

  const handleReplay = async (hook) => {
    if (disabled || !venueId || replayingId) return;
    setReplayingId(hook.id);
    setError('');
    setNotice('');
    try {
      const res = await commanderFetch(`/api/commander/admin/webhooks/${encodeURIComponent(hook.id)}/replay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setError(json?.error?.message || 'Unable To Replay Dead-Letter Deliveries');
        return;
      }
      const count = Number(json?.data?.replayed_count || 0);
      setNotice(count > 0 ? `Re-Queued ${count} Dead-Letter Deliveries` : 'No Dead-Letter Deliveries Pending Replay');
      await loadWebhooks();
    } catch {
      setError('Network Error Replaying Webhook Deliveries');
    } finally {
      setReplayingId('');
    }
  };

  const handleDelete = async (hook) => {
    if (disabled || !venueId) return;
    setError('');
    setNotice('');
    try {
      const res = await commanderFetch(`/api/commander/admin/webhooks?venue_id=${encodeURIComponent(venueId)}&id=${encodeURIComponent(hook.id)}`, {
        method: 'DELETE',
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setError(json?.error?.message || 'Unable To Delete Partner Webhook');
        return;
      }
      setNotice('Partner Webhook Deleted');
      await loadWebhooks();
    } catch {
      setError('Network Error Deleting Webhook');
    }
  };

  const handleCopySecret = async () => {
    if (!revealedSecret || typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(revealedSecret);
      setCopiedSecret(true);
      setTimeout(() => setCopiedSecret(false), 2500);
    } catch {
      /* ignore clipboard error */
    }
  };

  return (
    <section
      id="partner-webhooks"
      data-testid="partner-webhooks-panel"
      className="rounded-xl bg-[#0A1829] border border-[#445E77] overflow-hidden"
    >
      <div className="px-4 py-3 border-b border-[#445E77] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Webhook className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
          <div>
            <h3 className="text-sm font-bold text-[#F2F7FF]">Outbound Partner Webhooks</h3>
            <p className="text-xs text-[#BDD0E2]">
              Signed HTTPS Event Delivery For Waitlist, Jackpots, Close Day, And Member Enrollment
            </p>
          </div>
        </div>
        <SatinButton
          variant="secondary"
          type="button"
          onClick={loadWebhooks}
          disabled={loading}
          className="px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </SatinButton>
      </div>

      <div className="p-4 space-y-4">
        {error && (
          <div role="alert" className="p-3 rounded-lg bg-[#132A42] border border-[#EF4444] text-xs font-semibold text-[#FCA5A5] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-[#FCA5A5]" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <div role="status" className="p-3 rounded-lg bg-[#132A42] border border-[#1054AE] text-xs font-semibold text-[#F2F7FF] flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-[#F2F7FF]" aria-hidden="true" />
            <span>{notice}</span>
          </div>
        )}
        {revealedSecret && (
          <div className="p-3 rounded-lg bg-[#040D18] border border-[#1054AE] space-y-2">
            <p className="text-xs font-bold text-[#F2F7FF]">One-Time HMAC Signing Secret (Shown Once Only):</p>
            <div className="flex items-center gap-2">
              <code className="flex-1 px-2.5 py-1.5 rounded bg-[#132A42] text-xs font-mono text-[#F2F7FF] break-all">
                {revealedSecret}
              </code>
              <SatinButton
                variant="secondary"
                type="button"
                onClick={handleCopySecret}
                className="px-3 py-1.5 text-xs font-semibold flex items-center gap-1"
              >
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                {copiedSecret ? 'Copied' : 'Copy'}
              </SatinButton>
            </div>
          </div>
        )}

        <form onSubmit={handleCreate} className="rounded-lg bg-[#040D18] border border-[#1B3753] p-3.5 space-y-3">
          <p className="text-xs font-bold uppercase tracking-wider text-[#BDD0E2]">Register Partner Endpoint</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="webhook-name-input" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                Endpoint Name
              </label>
              <input
                id="webhook-name-input"
                aria-label="Endpoint Name"
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Accounting ERP Or Partner CRM"
                disabled={disabled || saving}
                className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="webhook-url-input" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                HTTPS Endpoint URL
              </label>
              <input
                id="webhook-url-input"
                aria-label="HTTPS Endpoint URL"
                type="url"
                required
                value={newUrl}
                onChange={(e) => setNewUrl(e.target.value)}
                placeholder="https://partner.example.com/webhooks/commander"
                disabled={disabled || saving}
                className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <p className="text-xs font-semibold text-[#BDD0E2] mb-1.5">Subscribed Events</p>
            <div className="flex flex-wrap gap-1.5">
              {WEBHOOK_EVENT_OPTIONS.map((evt) => {
                const active = selectedEvents.includes(evt);
                return (
                  <button
                    key={evt}
                    type="button"
                    disabled={disabled || saving}
                    onClick={() => toggleEventSelection(evt)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors ${
                      active
                        ? 'bg-[#1054AE] border-[#1054AE] text-[#F2F7FF]'
                        : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'
                    }`}
                  >
                    {evt}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex justify-end">
            <SatinButton
              variant="primary"
              type="submit"
              disabled={disabled || saving || !newUrl.trim()}
              className="px-4 py-2 text-xs font-bold flex items-center gap-1.5"
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Plus className="w-3.5 h-3.5" aria-hidden="true" />}
              Add Partner Webhook
            </SatinButton>
          </div>
        </form>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-6 text-xs text-[#BDD0E2]">
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            <span>Loading Webhooks...</span>
          </div>
        ) : webhooks.length === 0 ? (
          <p className="text-xs text-[#9FB3C8] text-center py-4">
            No Outbound Partner Webhooks Configured Yet.
          </p>
        ) : (
          <div className="space-y-2.5">
            {webhooks.map((hook) => (
              <div
                key={hook.id}
                className="rounded-lg bg-[#040D18] border border-[#445E77]/70 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-bold text-[#F2F7FF]">{hook.name || 'Partner Webhook'}</span>
                    <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border ${
                      hook.is_active
                        ? 'bg-[#132A42] border-[#1054AE] text-[#F2F7FF]'
                        : 'bg-[#132A42] border-[#5A7590] text-[#9FB3C8]'
                    }`}>
                      {hook.is_active ? 'Active' : 'Paused'}
                    </span>
                    {Number(hook.consecutive_failures || 0) > 0 && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#132A42] border border-[#EF4444] text-[#FCA5A5]">
                        {hook.consecutive_failures} Failures
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] font-mono text-[#BDD0E2] truncate">{hook.endpoint_url}</p>
                  <p className="text-[11px] text-[#9FB3C8]">
                    Events: {(Array.isArray(hook.subscribed_events) ? hook.subscribed_events : []).join(', ') || 'All'}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                  <SatinButton
                    variant="secondary"
                    type="button"
                    disabled={disabled}
                    onClick={() => handleToggleActive(hook)}
                    className="px-2.5 py-1.5 text-xs font-semibold"
                  >
                    {hook.is_active ? 'Pause' : 'Enable'}
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    type="button"
                    disabled={disabled || replayingId === hook.id}
                    onClick={() => handleReplay(hook)}
                    className="px-2.5 py-1.5 text-xs font-semibold flex items-center gap-1"
                  >
                    <RefreshCw className={`w-3 h-3 ${replayingId === hook.id ? 'animate-spin' : ''}`} aria-hidden="true" />
                    Replay Dead-Letters
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    type="button"
                    disabled={disabled}
                    onClick={() => handleDelete(hook)}
                    aria-label={`Delete ${hook.name || 'Webhook'}`}
                    className="px-2.5 py-1.5 text-xs font-semibold text-[#FCA5A5] border border-[#EF4444]/60 flex items-center gap-1"
                  >
                    <Trash2 className="w-3 h-3" aria-hidden="true" />
                    Delete
                  </SatinButton>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
