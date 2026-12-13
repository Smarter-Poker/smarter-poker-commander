/**
 * TestPushPanel
 * Live Web Push diagnostics & self-test bar for /commander/notifications.
 * Built strictly with #SmarterDesign Satin primitives (SatinPanel, SatinButton).
 * Zero raw flat buttons, zero emojis, zero em-dashes, Title Case labels.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { Bell, CheckCircle2, AlertTriangle, Loader2, Smartphone } from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import { isWebPushSupported, urlBase64ToUint8Array } from '../../../lib/commander/webPushClient';

function extractErr(json, fallback) {
  if (typeof json?.error === 'string' && json.error.trim()) return json.error.trim();
  if (typeof json?.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  if (typeof json?.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

export default function TestPushPanel({ venueId }) {
  const [statusLoading, setStatusLoading] = useState(true);
  const [webPushConfigured, setWebPushConfigured] = useState(null);
  const [serverVapidPublicKey, setServerVapidPublicKey] = useState('');
  const [activeSubscriptions, setActiveSubscriptions] = useState(0);
  const [staffLinked, setStaffLinked] = useState(false);
  const [subscribing, setSubscribing] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [result, setResult] = useState(null);
  const busyRef = useRef(false);

  const loadDiagnostics = useCallback(async (signal) => {
    if (!venueId) return;
    setStatusLoading(true);
    try {
      const res = await commanderFetch(
        `/api/commander/notifications/test-push?venue_id=${encodeURIComponent(venueId)}`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (res.ok && json?.success) {
        const d = apiData(json);
        setWebPushConfigured(Boolean(d.webpush_configured ?? json.webpush_configured));
        setActiveSubscriptions(Number(d.active_subscriptions ?? json.active_subscriptions) || 0);
        setStaffLinked(Boolean(d.staff_user_id_linked ?? json.staff_user_id_linked));
        const keyFromServer = String(d.vapid_public_key ?? json.vapid_public_key ?? '').trim();
        if (keyFromServer) setServerVapidPublicKey(keyFromServer);
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('[TestPushPanel] diagnostics load failed:', err?.message || err);
      }
    } finally {
      if (!signal?.aborted) setStatusLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    loadDiagnostics(ctrl.signal);
    return () => ctrl.abort();
  }, [venueId, loadDiagnostics]);

  const handleEnableBrowserPush = async () => {
    if (!venueId || busyRef.current) return;
    if (!isWebPushSupported()) {
      setResult({ ok: false, text: 'Web Push Is Not Supported In This Browser.' });
      return;
    }
    const vapidKey = (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || serverVapidPublicKey || '').trim();
    if (!vapidKey) {
      setResult({ ok: false, text: 'VAPID Public Key Is Not Configured.' });
      return;
    }
    busyRef.current = true;
    setSubscribing(true);
    setResult(null);
    try {
      let permission = Notification.permission;
      if (permission === 'default') permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setResult({ ok: false, text: 'Browser Notification Permission Was Declined.' });
        return;
      }
      const reg = await navigator.serviceWorker.getRegistration();
      if (!reg?.pushManager) {
        setResult({ ok: false, text: 'Push Service Worker Is Not Active On This Origin.' });
        return;
      }
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidKey),
        });
      }
      const res = await commanderFetch('/api/commander/notifications/test-push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'subscribe',
          venue_id: venueId,
          subscription: typeof sub.toJSON === 'function' ? sub.toJSON() : sub,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setResult({ ok: false, text: extractErr(json, 'Could Not Save Browser Push Subscription') });
        return;
      }
      const d = apiData(json);
      setActiveSubscriptions(Number(d.active_subscriptions ?? json.active_subscriptions) || 0);
      setResult({ ok: true, text: 'This Browser Is Subscribed For Web Push Self-Test.' });
    } catch {
      setResult({ ok: false, text: 'Could Not Enable Browser Push Subscription.' });
    } finally {
      busyRef.current = false;
      setSubscribing(false);
    }
  };

  const handleSendTestPush = async () => {
    if (!venueId || busyRef.current) return;
    busyRef.current = true;
    setSendingTest(true);
    setResult(null);
    try {
      const res = await commanderFetch('/api/commander/notifications/test-push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send_test',
          venue_id: venueId,
        }),
      });
      const json = await readJson(res);
      const d = apiData(json);
      if (typeof (d.webpush_configured ?? json?.webpush_configured) === 'boolean') {
        setWebPushConfigured(Boolean(d.webpush_configured ?? json.webpush_configured));
      }
      if (Number.isFinite(Number(d.active_subscriptions ?? json?.active_subscriptions))) {
        setActiveSubscriptions(Number(d.active_subscriptions ?? json.active_subscriptions));
      }
      if (!res.ok || json?.success === false) {
        setResult({ ok: false, text: extractErr(json, 'Test Push Request Failed') });
        return;
      }
      const delivered = Boolean(d.ok ?? json.ok) && Number(d.sent ?? json.sent) > 0;
      const sentCount = Number(d.sent ?? json.sent) || 0;
      setResult({
        ok: delivered,
        text: delivered
          ? `Test Push Delivered To ${sentCount} Active Subscription${sentCount === 1 ? '' : 's'}.`
          : extractErr(d, extractErr(json, 'Test Push Did Not Deliver To Any Subscription.')),
      });
    } catch {
      setResult({ ok: false, text: 'Network Error Running Web Push Self-Test.' });
    } finally {
      busyRef.current = false;
      setSendingTest(false);
    }
  };

  return (
    <SatinPanel
      depth="raised"
      className="rounded-xl p-4 space-y-3"
      data-testid="test-push-delivery-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-[#0C55C0]/20 border border-[#1054AE]/40 flex items-center justify-center flex-shrink-0">
            <Smartphone className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold text-[#F2F7FF]">Test Push Delivery</h2>
              <span
                data-testid="webpush-config-badge"
                className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full ${
                  webPushConfigured === true
                    ? 'bg-[#0C55C0]/20 text-[#F2F7FF] border border-[#1054AE]/40'
                    : webPushConfigured === false
                      ? 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40'
                      : 'bg-[#132A42] text-[#9FB3C8] border border-[#445E77]'
                }`}
              >
                {statusLoading
                  ? 'Checking Web Push...'
                  : webPushConfigured === true
                    ? 'Web Push Configured'
                    : webPushConfigured === false
                      ? 'Web Push Not Configured'
                      : 'Web Push Status Unavailable'}
              </span>
              <span
                data-testid="webpush-active-subs"
                className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-[#132A42] text-[#BDD0E2] border border-[#445E77]"
              >
                {activeSubscriptions} Active {activeSubscriptions === 1 ? 'Subscription' : 'Subscriptions'}
              </span>
            </div>
            <p className="text-xs text-[#9FB3C8] mt-0.5">
              Verify Live VAPID Browser Push Delivery For Your Room Before Sending Player Alerts.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {staffLinked && (
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={subscribing || sendingTest}
              onClick={handleEnableBrowserPush}
              className="min-h-[44px] px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5"
            >
              {subscribing ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Bell className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />}
              <span>Enable Browser Push</span>
            </SatinButton>
          )}
          <SatinButton
            variant="primary"
            size="sm"
            disabled={sendingTest || subscribing}
            onClick={handleSendTestPush}
            className="min-h-[44px] px-4 py-2 text-xs font-semibold flex items-center gap-1.5"
          >
            {sendingTest ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Bell className="w-3.5 h-3.5" aria-hidden="true" />}
            <span>Send Test Push</span>
          </SatinButton>
        </div>
      </div>

      {result && (
        <div
          role="status"
          data-testid="test-push-feedback"
          className={`rounded-lg px-3 py-2 text-xs font-medium flex items-center gap-2 border ${
            result.ok
              ? 'bg-[#0C55C0]/15 border-[#1054AE]/40 text-[#F2F7FF]'
              : 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#FCA5A5]'
          }`}
        >
          {result.ok ? (
            <CheckCircle2 className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-[#EF4444] flex-shrink-0" aria-hidden="true" />
          )}
          <span>{result.text}</span>
        </div>
      )}
    </SatinPanel>
  );
}
