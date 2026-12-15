/**
 * Pre-Shift Floor Readiness Diagnostic Modal (Wave 2, 2026-12-12)
 *
 * Triggered by the "Test Floor Readiness" SatinButton on /commander/table-tablets.
 * Runs a 10-second hardware & connectivity pre-shift verification across:
 *   1. Live API round-trip latency + server Supabase DB latency (GET /api/commander/floor/readiness-check)
 *   2. Supabase Realtime WebSocket subscribe probe (4s timeout vs fallback polling)
 *   3. Browser Web Push permission + Service Worker registration + iOS standalone PWA detection
 *   4. Paired Table Tablets heartbeat + unplugged low-battery (< 15%) health list
 */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Activity,
  AlertTriangle,
  Battery,
  BatteryCharging,
  BatteryLow,
  Bell,
  BellOff,
  CheckCircle2,
  Loader2,
  Radio,
  RefreshCw,
  Server,
  Smartphone,
  Tablet,
  Wifi,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, asObject } from '../../../lib/commander/apiShape';
import { formatLastSeen } from '../../../lib/commander/floorAttention';
import { isWebPushSupported, isCommanderServiceWorkerHost } from '../../../lib/commander/webPushClient';
import { supabase } from '../../../lib/supabase';

const REALTIME_TIMEOUT_MS = 4000;

const TONE_STYLE = {
  ready: {
    bg: 'rgba(16, 84, 174, 0.14)',
    border: 'rgba(16, 84, 174, 0.5)',
    color: '#F2F7FF',
    label: 'Ready',
  },
  warn: {
    bg: 'rgba(16, 84, 174, 0.14)',
    border: 'rgba(16, 84, 174, 0.55)',
    color: '#F2F7FF',
    label: 'Attention Needed',
  },
  error: {
    bg: 'rgba(239, 68, 68, 0.16)',
    border: 'rgba(248, 113, 113, 0.55)',
    color: '#FCA5A5',
    label: 'Action Required',
  },
  running: {
    bg: 'rgba(16, 84, 174, 0.14)',
    border: 'rgba(16, 84, 174, 0.45)',
    color: '#F2F7FF',
    label: 'Checking',
  },
};

function StatusChip({ tone, label }) {
  const cfg = TONE_STYLE[tone] || TONE_STYLE.running;
  const Icon = tone === 'ready'
    ? CheckCircle2
    : tone === 'warn'
      ? AlertTriangle
      : tone === 'error'
        ? XCircle
        : Loader2;
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '4px 10px',
        borderRadius: 999,
        fontSize: 12,
        fontWeight: 700,
        background: cfg.bg,
        border: `1px solid ${cfg.border}`,
        color: cfg.color,
        whiteSpace: 'nowrap',
      }}
    >
      <Icon
        size={14}
        aria-hidden="true"
        style={tone === 'running' ? { animation: 'spin 1s linear infinite' } : undefined}
      />
      {label || cfg.label}
    </span>
  );
}

export function detectIosStandalonePwa() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return { isIos: false, isStandalone: false };
  }
  const ua = String(navigator.userAgent || '');
  const platform = String(navigator.platform || '');
  const maxTouch = Number(navigator.maxTouchPoints || 0);
  const isIos = /iPad|iPhone|iPod/i.test(ua) || (platform === 'MacIntel' && maxTouch > 1);
  const isStandalone = Boolean(
    window.navigator?.standalone === true
    || (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches)
  );
  return { isIos, isStandalone };
}

export async function probeBrowserPushAndPwa() {
  const { isIos, isStandalone } = detectIosStandalonePwa();
  if (typeof window === 'undefined') {
    return {
      supported: false,
      permission: 'unsupported',
      swRegistered: false,
      swActive: false,
      hasLocalSub: false,
      swHostAllowed: false,
      isIos,
      isStandalone,
    };
  }
  const supported = isWebPushSupported();
  const permission = 'Notification' in window ? String(window.Notification.permission || 'default') : 'unsupported';
  const swHostAllowed = isCommanderServiceWorkerHost(window.location?.hostname || '');
  let swRegistered = false;
  let swActive = false;
  let hasLocalSub = false;

  if ('serviceWorker' in navigator && typeof navigator.serviceWorker.getRegistration === 'function') {
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) {
        swRegistered = true;
        swActive = Boolean(reg.active);
        if (reg.pushManager && typeof reg.pushManager.getSubscription === 'function') {
          const sub = await reg.pushManager.getSubscription().catch(() => null);
          hasLocalSub = Boolean(sub?.endpoint);
        }
      }
    } catch {
      /* Service worker unavailable */
    }
  }
  return {
    supported,
    permission,
    swRegistered,
    swActive,
    hasLocalSub,
    swHostAllowed,
    isIos,
    isStandalone,
  };
}

export function probeRealtimeWebSocket({ venueId, client = supabase, timeoutMs = REALTIME_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    if (!client || typeof client.channel !== 'function') {
      resolve({
        status: 'warn',
        connected: false,
        latencyMs: null,
        detail: 'Realtime Client Unavailable - Fallback Polling Active',
      });
      return;
    }

    const startedAt = Date.now();
    const channelName = `floor-readiness-probe-${venueId || 'room'}-${startedAt}-${Math.random().toString(36).slice(2, 7)}`;
    let settled = false;
    let channel = null;
    let timer = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (channel && typeof client.removeChannel === 'function') {
        try {
          client.removeChannel(channel);
        } catch {
          /* Ignore cleanup error */
        }
      }
      resolve(result);
    };

    timer = setTimeout(() => {
      finish({
        status: 'warn',
        connected: false,
        latencyMs: Date.now() - startedAt,
        detail: 'WebSocket Timed Out After 4s - Fallback Polling Active',
      });
    }, timeoutMs);

    try {
      channel = client.channel(channelName);
      channel.subscribe((state) => {
        const elapsed = Math.max(0, Date.now() - startedAt);
        if (state === 'SUBSCRIBED') {
          finish({
            status: 'ready',
            connected: true,
            latencyMs: elapsed,
            detail: `Realtime Connected In ${elapsed}ms`,
          });
        } else if (state === 'CHANNEL_ERROR' || state === 'TIMED_OUT') {
          finish({
            status: 'warn',
            connected: false,
            latencyMs: elapsed,
            detail: 'WebSocket Interrupted - Fallback Polling Active',
          });
        }
      });
    } catch {
      finish({
        status: 'warn',
        connected: false,
        latencyMs: Date.now() - startedAt,
        detail: 'Realtime Probe Failed - Fallback Polling Active',
      });
    }
  });
}

export default function FloorReadinessDiagnosticModal({
  open,
  onClose,
  venueId,
  onPingTable = null,
}) {
  const [running, setRunning] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(null);
  const [apiProbe, setApiProbe] = useState({ status: 'running', detail: 'Testing API And Database Latency...' });
  const [realtimeProbe, setRealtimeProbe] = useState({ status: 'running', detail: 'Probing Realtime WebSocket...' });
  const [pushProbe, setPushProbe] = useState({ status: 'running', detail: 'Checking Push Permission And Service Worker...' });
  const [tabletsProbe, setTabletsProbe] = useState({ status: 'running', detail: 'Inspecting Paired Table Tablets...', tablets: null });
  const [serverSummary, setServerSummary] = useState(null);
  const abortRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const runDiagnostics = useCallback(async () => {
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;

    const totalStart = Date.now();
    setRunning(true);
    setElapsedMs(null);
    setApiProbe({ status: 'running', detail: 'Measuring API And Database Latency...' });
    setRealtimeProbe({ status: 'running', detail: 'Connecting Realtime WebSocket (4s Max)...' });
    setPushProbe({ status: 'running', detail: 'Checking Push Permission And Service Worker...' });
    setTabletsProbe({ status: 'running', detail: 'Inspecting Paired Table Tablets...', tablets: null });

    // 1. Live API round-trip + DB latency + server readiness data
    const apiPromise = (async () => {
      const started = Date.now();
      try {
        const res = await commanderFetch('/api/commander/floor/readiness-check', {
          signal: controller.signal,
        });
        const clientRttMs = Math.max(0, Date.now() - started);
        const json = await res.json().catch(() => null);
        if (!res.ok || !json || json.success === false || json.ok === false) {
          const errMsg = (json?.error && typeof json.error === 'object' ? json.error.message : json?.error)
            || `Readiness API Failed (${res.status})`;
          return { ok: false, clientRttMs, error: errMsg, payload: null };
        }
        const payload = asObject(apiData(json));
        return { ok: true, clientRttMs, payload };
      } catch (err) {
        if (err?.name === 'AbortError') return { aborted: true };
        return {
          ok: false,
          clientRttMs: Math.max(0, Date.now() - started),
          error: 'Network Error Reaching Floor Readiness API',
          payload: null,
        };
      }
    })();

    // 2. Realtime WebSocket probe (4s cap)
    const realtimePromise = probeRealtimeWebSocket({ venueId });

    // 3. Browser Web Push + SW + iOS PWA check
    const browserPushPromise = probeBrowserPushAndPwa();

    const [apiResult, rtResult, browserPush] = await Promise.all([
      apiPromise,
      realtimePromise,
      browserPushPromise,
    ]);

    if (controller.signal.aborted || apiResult?.aborted) return;

    // Evaluate Probe 1: API & DB RTT
    if (!apiResult.ok || !apiResult.payload) {
      setServerSummary(null);
      setApiProbe({
        status: 'error',
        clientRttMs: apiResult.clientRttMs,
        dbLatencyMs: null,
        detail: apiResult.error || 'Could Not Reach Floor Readiness API',
      });
    } else {
      const p = apiResult.payload;
      setServerSummary(p);
      const dbMs = Number(p.db_latency_ms ?? 0);
      const rttMs = apiResult.clientRttMs;
      const apiTone = dbMs > 2000 || rttMs > 3000
        ? 'error'
        : (dbMs > 500 || rttMs > 800 ? 'warn' : 'ready');
      setApiProbe({
        status: apiTone,
        clientRttMs: rttMs,
        dbLatencyMs: dbMs,
        roomOpen: p.room_open,
        detail: `API ${rttMs}ms · Database ${dbMs}ms${p.room_open === false ? ' · Room Marked Closed' : ' · Room Open'}`,
      });
    }

    // Evaluate Probe 2: Realtime WebSocket
    setRealtimeProbe({
      status: rtResult.status,
      connected: rtResult.connected,
      latencyMs: rtResult.latencyMs,
      detail: rtResult.detail,
    });

    // Evaluate Probe 3: Push & PWA
    const webpushConfigured = Boolean(apiResult?.payload?.webpush_configured);
    const staffHasPush = Boolean(apiResult?.payload?.staff_has_push);
    const iosNeedsInstall = browserPush.isIos && !browserPush.isStandalone;
    let pushStatus = 'ready';
    const pushNotes = [];

    if (!apiResult.ok) {
      pushStatus = 'warn';
      pushNotes.push('Server Push Configuration Unknown');
    } else if (!webpushConfigured) {
      pushStatus = 'warn';
      pushNotes.push('Server VAPID Keys Not Configured');
    } else {
      pushNotes.push('Server Push Ready');
    }

    if (browserPush.permission === 'denied') {
      pushStatus = 'error';
      pushNotes.push('Browser Notifications Blocked');
    } else if (browserPush.permission === 'granted') {
      pushNotes.push('Browser Permission Granted');
    } else if (browserPush.permission === 'default') {
      if (pushStatus === 'ready') pushStatus = 'warn';
      pushNotes.push('Notification Permission Not Enabled Yet');
    } else {
      if (pushStatus === 'ready') pushStatus = 'warn';
      pushNotes.push('Browser Notifications Unsupported');
    }

    if (iosNeedsInstall) {
      if (pushStatus === 'ready') pushStatus = 'warn';
      pushNotes.push('Install To Home Screen For iOS Push Alerts');
    } else if (browserPush.swActive) {
      pushNotes.push('Service Worker Active');
    } else if (browserPush.swRegistered) {
      if (pushStatus === 'ready') pushStatus = 'warn';
      pushNotes.push('Service Worker Installing');
    } else if (!browserPush.swHostAllowed) {
      pushNotes.push('Hosted On Main Domain (Open commander.smarter.poker For Push)');
    } else {
      if (pushStatus === 'ready') pushStatus = 'warn';
      pushNotes.push('Service Worker Not Registered');
    }

    if (apiResult.ok && !staffHasPush) {
      if (pushStatus === 'ready') pushStatus = 'warn';
      pushNotes.push('No Staff Push Subscription Saved');
    } else if (apiResult.ok && staffHasPush) {
      pushNotes.push('Staff Push Subscribed');
    }

    setPushProbe({
      status: pushStatus,
      detail: pushNotes.join(' · '),
      browserPush,
      webpushConfigured,
      staffHasPush,
    });

    // Evaluate Probe 4: Paired Table Tablets
    if (!apiResult.ok || !apiResult.payload) {
      setTabletsProbe({
        status: 'error',
        detail: 'Could Not Load Paired Tablet Fleet Health',
        tablets: null,
      });
    } else {
      const tablets = asObject(apiResult.payload.tablets);
      const total = Number(tablets.total_paired || 0);
      const online = Number(tablets.online || 0);
      const offline = Number(tablets.offline || 0);
      const lowBat = Number(tablets.low_battery || 0);
      const cameraDenied = Number(tablets.camera_denied || 0);
      const details = asArray(tablets.details);

      let tStatus = 'ready';
      let tDetail = `${online} Of ${total} Paired Tablets Online`;
      if (total === 0) {
        tStatus = 'warn';
        tDetail = 'No Paired Table Tablets Registered Yet';
      } else if (online === 0) {
        tStatus = 'error';
        tDetail = `All ${total} Paired Tablets Are Offline (> 5 Min)`;
      } else if (offline > 0 || lowBat > 0 || cameraDenied > 0) {
        tStatus = 'warn';
        const parts = [`${online}/${total} Online`];
        if (offline > 0) parts.push(`${offline} Offline (> 5 Min)`);
        if (lowBat > 0) parts.push(`${lowBat} Low Battery (< 15%)`);
        if (cameraDenied > 0) parts.push(`${cameraDenied} Camera Blocked`);
        tDetail = parts.join(' · ');
      }
      setTabletsProbe({
        status: tStatus,
        detail: tDetail,
        tablets: { total_paired: total, online, offline, low_battery: lowBat, camera_denied: cameraDenied, details },
      });
    }

    setElapsedMs(Math.max(1, Date.now() - totalStart));
    setRunning(false);
  }, [venueId]);

  useEffect(() => {
    if (!open) return undefined;
    runDiagnostics();
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onCloseRef.current?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (abortRef.current) abortRef.current.abort();
    };
  }, [open, runDiagnostics]);

  if (!open) return null;

  const statuses = [apiProbe.status, realtimeProbe.status, pushProbe.status, tabletsProbe.status];
  const overallTone = running
    ? 'running'
    : statuses.includes('error')
      ? 'error'
      : statuses.includes('warn')
        ? 'warn'
        : 'ready';
  const overallHeadline = overallTone === 'running'
    ? 'Running Pre-Shift Floor Diagnostics...'
    : overallTone === 'ready'
      ? 'Floor Hardware And Connectivity Ready'
      : overallTone === 'warn'
        ? 'Floor Ready With Attention Items'
        : 'Action Required Before Shift Start';

  const tabletList = asArray(tabletsProbe.tablets?.details);

  return (
    <div
      className="cmd-satin-scrim"
      onClick={onClose}
      data-testid="floor-readiness-modal"
      style={{ fontFamily: 'var(--sd-type, system-ui, -apple-system, sans-serif)' }}
    >
      <SatinPanel
        depth="raised"
        className="cmd-satin-sheet"
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: 680, width: '100%', padding: 20 }}
      >
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, marginBottom: 16 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Activity size={20} color="#1054AE" aria-hidden="true" />
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: '#F2F7FF' }}>
                Pre-Shift Floor Readiness Diagnostic
              </h2>
              <StatusChip tone={overallTone} />
            </div>
            <div style={{ marginTop: 6, fontSize: 13, color: '#BDD0E2' }}>
              {overallHeadline}
              {elapsedMs !== null ? ` · Completed In ${(elapsedMs / 1000).toFixed(1)}s` : ''}
            </div>
          </div>
          <SatinButton
            variant="ghost"
            size="md"
            onClick={onClose}
            aria-label="Close Readiness Diagnostic"
            style={{ minHeight: 44, minWidth: 44, padding: '8px 10px' }}
          >
            <X size={18} aria-hidden="true" />
          </SatinButton>
        </div>

        {/* Checklist */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {/* 1. API & Database Latency */}
          <SatinPanel depth="row" style={{ padding: '12px 14px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
                <Server size={18} color="#1054AE" aria-hidden="true" />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF' }}>API & Database Round-Trip</div>
                  <div style={{ fontSize: 12, color: '#BDD0E2', marginTop: 2 }}>{apiProbe.detail}</div>
                </div>
              </div>
              <StatusChip tone={apiProbe.status} />
            </div>
          </SatinPanel>

          {/* 2. Realtime WebSocket */}
          <SatinPanel depth="row" style={{ padding: '12px 14px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
                <Radio size={18} color="#1054AE" aria-hidden="true" />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF' }}>Realtime WebSocket Sync</div>
                  <div style={{ fontSize: 12, color: '#BDD0E2', marginTop: 2 }}>{realtimeProbe.detail}</div>
                </div>
              </div>
              <StatusChip
                tone={realtimeProbe.status}
                label={realtimeProbe.status === 'ready' ? 'Live Socket' : realtimeProbe.status === 'warn' ? 'Fallback Polling' : undefined}
              />
            </div>
          </SatinPanel>

          {/* 3. Browser Push & PWA */}
          <SatinPanel depth="row" style={{ padding: '12px 14px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
                {pushProbe.status === 'error'
                  ? <BellOff size={18} color="#FCA5A5" aria-hidden="true" />
                  : <Bell size={18} color="#1054AE" aria-hidden="true" />}
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF' }}>Web Push Alerts & PWA Status</div>
                  <div style={{ fontSize: 12, color: '#BDD0E2', marginTop: 2 }}>{pushProbe.detail}</div>
                  {pushProbe.browserPush?.isIos && (
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginTop: 4, fontSize: 11, color: '#F2F7FF' }}>
                      <Smartphone size={12} aria-hidden="true" />
                      {pushProbe.browserPush.isStandalone ? 'iOS Standalone Home Screen App' : 'iOS Safari Browser Tab'}
                    </div>
                  )}
                </div>
              </div>
              <StatusChip tone={pushProbe.status} />
            </div>
          </SatinPanel>

          {/* 4. Paired Table Tablets Heartbeat & Battery */}
          <SatinPanel depth="row" style={{ padding: '12px 14px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
                <Tablet size={18} color="#1054AE" aria-hidden="true" />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF' }}>Paired Table Tablets & Battery Health</div>
                  <div style={{ fontSize: 12, color: '#BDD0E2', marginTop: 2 }}>{tabletsProbe.detail}</div>
                </div>
              </div>
              <StatusChip tone={tabletsProbe.status} />
            </div>

            {tabletList.length > 0 && (
              <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
                {tabletList.map((t) => (
                  <div
                    key={t.device_id || t.pairing_id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      flexWrap: 'wrap',
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: '1px solid #2A4560',
                      background: 'rgba(6, 19, 33, 0.72)',
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 13, fontWeight: 700, color: '#F2F7FF', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span>Table {t.table_number}</span>
                        {t.pairing_label && (
                          <span style={{ fontSize: 11, fontWeight: 600, color: '#9FB3C8' }}>
                            Tablet {t.pairing_label}
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: 11, color: '#BDD0E2', marginTop: 2 }}>
                        {formatLastSeen(t.last_heartbeat)}
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      {/* Online / Offline Badge (Icon + Text) */}
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          padding: '3px 8px',
                          borderRadius: 999,
                          fontSize: 11,
                          fontWeight: 700,
                          background: t.is_online ? 'rgba(16, 84, 174, 0.16)' : 'rgba(239, 68, 68, 0.16)',
                          border: `1px solid ${t.is_online ? 'rgba(16, 84, 174, 0.5)' : 'rgba(248, 113, 113, 0.5)'}`,
                          color: t.is_online ? '#F2F7FF' : '#FCA5A5',
                        }}
                      >
                        {t.is_online ? <Wifi size={12} aria-hidden="true" /> : <WifiOff size={12} aria-hidden="true" />}
                        {t.is_online ? 'Online' : 'Offline'}
                      </span>

                      {/* Camera Permission Blocked Badge */}
                      {t.camera_denied && (
                        <span
                          title="Allow Camera Access In Browser Settings On This Tablet"
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '3px 8px',
                            borderRadius: 999,
                            fontSize: 11,
                            fontWeight: 700,
                            background: 'rgba(239, 68, 68, 0.2)',
                            border: '1px solid rgba(248, 113, 113, 0.65)',
                            color: '#FCA5A5',
                          }}
                        >
                          Camera Blocked
                        </span>
                      )}

                      {/* Slow / Failing Camera Telemetry Badge */}
                      {!t.camera_denied && t.slow_camera && (
                        <span
                          title={`Avg Decode ${t.camera_metrics?.avg_decode_ms ?? '?'}ms · Errors ${t.camera_metrics?.error_count ?? 0}`}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '3px 8px',
                            borderRadius: 999,
                            fontSize: 11,
                            fontWeight: 700,
                            background: 'rgba(16, 84, 174, 0.2)',
                            border: '1px solid rgba(16, 84, 174, 0.65)',
                            color: '#F2F7FF',
                          }}
                        >
                          {t.camera_metrics?.avg_decode_ms ? `Slow Camera · ${t.camera_metrics.avg_decode_ms}ms` : 'Slow Camera'}
                        </span>
                      )}

                      {/* Battery Badge (Icon + Text, Never Color-Only) */}
                      {t.low_battery ? (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '3px 8px',
                            borderRadius: 999,
                            fontSize: 11,
                            fontWeight: 700,
                            background: 'rgba(239, 68, 68, 0.2)',
                            border: '1px solid rgba(248, 113, 113, 0.65)',
                            color: '#FCA5A5',
                          }}
                        >
                          <BatteryLow size={13} aria-hidden="true" />
                          Low Battery ({t.battery_pct}%)
                        </span>
                      ) : t.battery_pct !== null && t.battery_pct !== undefined ? (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '3px 8px',
                            borderRadius: 999,
                            fontSize: 11,
                            fontWeight: 600,
                            background: 'rgba(16, 84, 174, 0.12)',
                            border: '1px solid rgba(16, 84, 174, 0.35)',
                            color: '#BDD0E2',
                          }}
                        >
                          {t.battery_charging
                            ? <BatteryCharging size={13} aria-hidden="true" />
                            : <Battery size={13} aria-hidden="true" />}
                          {t.battery_charging ? `Charging (${t.battery_pct}%)` : `Battery ${t.battery_pct}%`}
                        </span>
                      ) : null}

                      {typeof onPingTable === 'function' && (
                        <SatinButton
                          variant="ghost"
                          size="sm"
                          onClick={() => onPingTable(t.table_number, t.pairing_id)}
                          style={{ minHeight: 44, padding: '6px 10px' }}
                        >
                          <Radio size={13} aria-hidden="true" /> Ping
                        </SatinButton>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </SatinPanel>
        </div>

        {/* Footer Actions */}
        <div style={{ marginTop: 18, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ fontSize: 12, color: '#9FB3C8' }}>
            {serverSummary?.checked_at ? 'Live Venue Telemetry Verified' : 'Pre-Shift Hardware Check'}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <SatinButton
              variant="secondary"
              size="md"
              onClick={runDiagnostics}
              disabled={running}
              style={{ minHeight: 44 }}
            >
              <RefreshCw size={15} aria-hidden="true" style={running ? { animation: 'spin 1s linear infinite' } : undefined} />
              {running ? 'Running Test...' : 'Re-Run Test'}
            </SatinButton>
            <SatinButton
              variant="primary"
              size="md"
              onClick={onClose}
              style={{ minHeight: 44 }}
            >
              Done
            </SatinButton>
          </div>
        </div>
      </SatinPanel>
    </div>
  );
}
