/**
 * Floor Calls header controls for urgent call phone alerts (2026-12-11) +
 * Wave 2 per-staff Quiet Hours / Mute This Venue and SMS Fallback status.
 *
 *  - Get Phone Alerts: registers this phone (the existing service worker and
 *    NEXT_PUBLIC_VAPID_PUBLIC_KEY, through webPushClient) as this staff
 *    member's floor alerts device.
 *  - Room Phone Alerts On / Off (managers and owners): the room switch.
 *  - Quiet Hours / Mute This Venue: per-staff schedule + venue mute saved via
 *    PUT /api/commander/settings (`my_quiet_hours`), plus live Venue SMS
 *    Fallback status badge.
 *  - While this screen is open it asks the server to check its room the
 *    moment one of the room's urgent calls reaches 1 or 3 minutes unclaimed,
 *    so an alert does not wait for the dispatcher's next run. The server
 *    decides and never sends a stage twice; this only says "check now".
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { BellRing, BellOff, Loader2, Moon, MessageSquare, Check } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData } from '../../../lib/commander/apiShape';
import { subscribeToCommanderPush, isWebPushSupported, isCommanderServiceWorkerHost } from '../../../lib/commander/webPushClient';
import { nextStage } from '../../../lib/commander/floorCallAlertTiming';
import { SatinButton, SatinPanel } from '../shared/Satin';

const MANAGER_ROLES = ['owner', 'manager', 'admin'];
const SWEEP_URL = '/api/commander/internal/floor-call-alerts';
const SETTING_URL = '/api/commander/floor-call-alerts';
const VENUE_SETTINGS_URL = '/api/commander/settings';
const DUE_SLACK_MS = 1500;

const DEFAULT_QUIET_HOURS = {
  enabled: false,
  start: '22:00',
  end: '08:00',
  muted_venue: false,
};

function storageKey(venueId, staff) {
  return `cc_floor_phone_alerts_${venueId}_${staff?.id || staff?.user_id || 'staff'}`;
}

export default function FloorPhoneAlerts({ venueId, staff, calls, onNotice }) {
  const [phone, setPhone] = useState('off');
  const [roomOn, setRoomOn] = useState(true);
  const [savingRoom, setSavingRoom] = useState(false);
  const [smsFallbackActive, setSmsFallbackActive] = useState(false);
  const [quietOpen, setQuietOpen] = useState(false);
  const [quietRule, setQuietRule] = useState(DEFAULT_QUIET_HOURS);
  const [savingQuiet, setSavingQuiet] = useState(false);
  const isManager = MANAGER_ROLES.includes(staff?.role);
  const triedRef = useRef(new Set());
  const dueTimerRef = useRef(null);
  const serverTimerRef = useRef(null);

  useEffect(() => {
    if (!venueId) return;
    if (!(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || '').trim()) { setPhone('unavailable'); return; }
    if (!isCommanderServiceWorkerHost()) { setPhone('wrong-host'); return; }
    if (!isWebPushSupported()) { setPhone('install-needed'); return; }
    try {
      if (window.localStorage.getItem(storageKey(venueId, staff)) === '1' && Notification.permission === 'granted') setPhone('on');
      else setPhone('off');
    } catch {
      setPhone('off');
    }
  }, [venueId, staff]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    (async () => {
      try {
        const [switchRes, settingsRes] = await Promise.allSettled([
          commanderFetch(SETTING_URL, { signal: ctrl.signal }),
          commanderFetch(VENUE_SETTINGS_URL, { signal: ctrl.signal }),
        ]);
        if (switchRes.status === 'fulfilled' && switchRes.value) {
          const json = await switchRes.value.json().catch(() => ({}));
          if (switchRes.value.ok && json?.success) setRoomOn(apiData(json).enabled !== false);
        }
        if (settingsRes.status === 'fulfilled' && settingsRes.value) {
          const sJson = await settingsRes.value.json().catch(() => ({}));
          if (settingsRes.value.ok && sJson?.success) {
            const d = apiData(sJson);
            setSmsFallbackActive(d.urgent_call_sms_fallback === true);
            const myId = String(staff?.id || staff?.user_id || staff?.linked_user_id || '');
            const existing = d.my_quiet_hours || (myId && d.staff_quiet_hours?.[myId]) || null;
            if (existing && typeof existing === 'object') {
              setQuietRule({
                enabled: existing.enabled === true,
                start: typeof existing.start === 'string' && existing.start ? existing.start : '22:00',
                end: typeof existing.end === 'string' && existing.end ? existing.end : '08:00',
                muted_venue: existing.muted_venue === true,
              });
            }
          }
        }
      } catch (e) {
        if (e?.name !== 'AbortError') console.warn('[floor-phone-alerts] setting:', e?.message || e);
      }
    })();
    return () => ctrl.abort();
  }, [venueId, staff]);

  const getPhoneAlerts = useCallback(async () => {
    if (phone === 'wrong-host') {
      onNotice?.({ type: 'error', text: 'Open Commander Directly At Commander.Smarter.Poker To Turn On Phone Alerts.' });
      return;
    }
    if (phone === 'install-needed') {
      onNotice?.({ type: 'error', text: 'Phone Alerts Need Commander Added To Your Home Screen And Opened From There.' });
      return;
    }
    setPhone('working');
    const result = await subscribeToCommanderPush({ venueId, scope: 'floor_staff', fetchImpl: commanderFetch });
    if (result.mode === 'web_push') {
      try { window.localStorage.setItem(storageKey(venueId, staff), '1'); } catch { /* not kept: the button shows again */ }
      setPhone('on');
      onNotice?.({ type: 'success', text: 'Phone Alerts On. Urgent Calls Unclaimed For 1 Minute Will Alert This Phone While You Are Clocked In.' });
      return;
    }
    setPhone('off');
    onNotice?.({
      type: 'error',
      text: result.mode === 'denied'
        ? 'Notifications Are Blocked. Allow Notifications For This Site, Then Try Again.'
        : 'Phone Alerts Need Commander Added To Your Home Screen And Opened From There.',
    });
  }, [phone, venueId, staff, onNotice]);

  const toggleRoom = useCallback(async () => {
    setSavingRoom(true);
    try {
      const res = await commanderFetch(SETTING_URL, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !roomOn }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.success) throw new Error(json?.error || 'Could Not Save Phone Alert Setting');
      const enabled = apiData(json).enabled !== false;
      setRoomOn(enabled);
      onNotice?.({ type: 'success', text: enabled ? 'Room Phone Alerts On' : 'Room Phone Alerts Off' });
    } catch (e) {
      onNotice?.({ type: 'error', text: e?.message || 'Could Not Save Phone Alert Setting' });
    } finally {
      setSavingRoom(false);
    }
  }, [roomOn, onNotice]);

  const saveQuietHours = useCallback(async () => {
    setSavingQuiet(true);
    try {
      const res = await commanderFetch(VENUE_SETTINGS_URL, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ my_quiet_hours: quietRule }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Could Not Save Quiet Hours');
        throw new Error(msg);
      }
      setQuietOpen(false);
      onNotice?.({
        type: 'success',
        text: quietRule.muted_venue
          ? 'Venue Alerts Muted For Your Account'
          : quietRule.enabled
            ? `Quiet Hours Saved (${quietRule.start} To ${quietRule.end})`
            : 'Quiet Hours Turned Off',
      });
    } catch (e) {
      onNotice?.({ type: 'error', text: e?.message || 'Could Not Save Quiet Hours' });
    } finally {
      setSavingQuiet(false);
    }
  }, [quietRule, onNotice]);

  const sweep = useCallback(async () => {
    try {
      const res = await commanderFetch(SWEEP_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const json = await res.json().catch(() => ({}));
      clearTimeout(serverTimerRef.current);
      const next = Number(json?.next_due_ms);
      if (res.ok && Number.isFinite(next) && next > 0) {
        serverTimerRef.current = setTimeout(sweep, next + DUE_SLACK_MS);
      }
    } catch (e) {
      console.warn('[floor-phone-alerts] check:', e?.message || e);
    }
  }, []);

  useEffect(() => () => clearTimeout(serverTimerRef.current), []);

  useEffect(() => {
    if (!venueId || !roomOn) return undefined;
    const now = Date.now();
    let wait = null;
    const pending = [];
    for (const call of calls || []) {
      const next = nextStage(call, now);
      if (!next) continue;
      const key = `${call.id}:${next.stage}`;
      if (triedRef.current.has(key)) continue;
      pending.push({ key, at: next.at });
      const ms = Math.max(0, next.at - now) + DUE_SLACK_MS;
      if (wait === null || ms < wait) wait = ms;
    }
    if (wait === null) return undefined;
    dueTimerRef.current = setTimeout(() => {
      const t = Date.now();
      for (const p of pending) if (p.at <= t) triedRef.current.add(p.key);
      sweep();
    }, wait);
    return () => clearTimeout(dueTimerRef.current);
  }, [calls, venueId, roomOn, sweep]);

  const quietActive = quietRule.muted_venue || quietRule.enabled;

  return (
    <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      {phone !== 'unavailable' && (
        <SatinButton
          variant="secondary"
          pressed={phone === 'on'}
          onClick={getPhoneAlerts}
          disabled={phone === 'working'}
          style={{ minHeight: 44, padding: '0 12px', fontSize: 13, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 6 }}
          title="Get A Phone Alert When An Urgent Call Goes Unclaimed"
        >
          {phone === 'working' ? <Loader2 size={16} style={{ animation: 'spin 1s linear infinite' }} /> : <BellRing size={16} />}
          {phone === 'on' ? 'Phone Alerts On' : 'Get Phone Alerts'}
        </SatinButton>
      )}
      {isManager && (
        <SatinButton
          variant="secondary"
          pressed={roomOn}
          onClick={toggleRoom}
          disabled={savingRoom}
          style={{ minHeight: 44, padding: '0 12px', fontSize: 13, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 6 }}
          title="Urgent Call Phone Alerts For The Whole Room"
        >
          {roomOn ? <BellRing size={16} /> : <BellOff size={16} />}
          {roomOn ? 'Room Phone Alerts On' : 'Room Phone Alerts Off'}
        </SatinButton>
      )}
      <SatinButton
        variant="secondary"
        pressed={quietActive || quietOpen}
        onClick={() => setQuietOpen((prev) => !prev)}
        style={{ minHeight: 44, padding: '0 12px', fontSize: 13, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 6 }}
        title="Configure Your Quiet Hours Or Mute Alerts For This Venue"
      >
        <Moon size={16} />
        {quietRule.muted_venue ? 'Venue Muted' : quietRule.enabled ? 'Quiet Hours On' : 'Quiet Hours'}
      </SatinButton>
      {smsFallbackActive && (
        <span
          style={{
            minHeight: 32,
            padding: '4px 10px',
            borderRadius: 999,
            fontSize: 12,
            fontWeight: 700,
            background: 'rgba(16, 84, 174,0.14)',
            color: '#F2F7FF',
            border: '1px solid rgba(16, 84, 174,0.45)',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            whiteSpace: 'nowrap',
          }}
        >
          <MessageSquare size={13} color="#F2F7FF" aria-hidden="true" />
          SMS Fallback Active
        </span>
      )}

      {quietOpen && (
        <SatinPanel
          depth="raised"
          role="region"
          aria-label="Quiet Hours And Venue Mute"
          style={{
            position: 'absolute',
            top: 'calc(100% + 8px)',
            right: 0,
            zIndex: 45,
            width: 300,
            maxWidth: '90vw',
            padding: 14,
            borderRadius: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
            <span style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF' }}>Quiet Hours &amp; Venue Mute</span>
            <span style={{ fontSize: 12, fontWeight: 700, color: smsFallbackActive ? '#F2F7FF' : '#9FB3C8' }}>
              {smsFallbackActive ? 'SMS Fallback Active' : 'SMS Fallback Off'}
            </span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <SatinButton
              variant={quietRule.muted_venue ? 'danger' : 'secondary'}
              pressed={quietRule.muted_venue}
              onClick={() => setQuietRule((prev) => ({ ...prev, muted_venue: !prev.muted_venue }))}
              style={{ width: '100%', minHeight: 44, justifyContent: 'space-between', padding: '0 12px', fontSize: 13, fontWeight: 700, display: 'flex', alignItems: 'center' }}
            >
              <span>Mute This Venue</span>
              <span>{quietRule.muted_venue ? 'On' : 'Off'}</span>
            </SatinButton>

            <SatinButton
              variant="secondary"
              pressed={quietRule.enabled}
              disabled={quietRule.muted_venue}
              onClick={() => setQuietRule((prev) => ({ ...prev, enabled: !prev.enabled }))}
              style={{ width: '100%', minHeight: 44, justifyContent: 'space-between', padding: '0 12px', fontSize: 13, fontWeight: 700, display: 'flex', alignItems: 'center' }}
            >
              <span>Quiet Hours Schedule</span>
              <span>{quietRule.enabled ? 'On' : 'Off'}</span>
            </SatinButton>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <div>
                <label htmlFor="quiet-hours-start" style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2', marginBottom: 4 }}>
                  Quiet Start
                </label>
                <input
                  id="quiet-hours-start"
                  type="time"
                  value={quietRule.start}
                  disabled={!quietRule.enabled || quietRule.muted_venue}
                  onChange={(e) => setQuietRule((prev) => ({ ...prev, start: e.target.value }))}
                  style={{
                    width: '100%', minHeight: 44, padding: '6px 8px', borderRadius: 8,
                    background: '#040D18', color: '#F2F7FF', border: '1px solid #445E77', fontSize: 13,
                  }}
                />
              </div>
              <div>
                <label htmlFor="quiet-hours-end" style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2', marginBottom: 4 }}>
                  Quiet End
                </label>
                <input
                  id="quiet-hours-end"
                  type="time"
                  value={quietRule.end}
                  disabled={!quietRule.enabled || quietRule.muted_venue}
                  onChange={(e) => setQuietRule((prev) => ({ ...prev, end: e.target.value }))}
                  style={{
                    width: '100%', minHeight: 44, padding: '6px 8px', borderRadius: 8,
                    background: '#040D18', color: '#F2F7FF', border: '1px solid #445E77', fontSize: 13,
                  }}
                />
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
              <SatinButton
                variant="ghost"
                onClick={() => setQuietOpen(false)}
                style={{ flex: 1, minHeight: 44, fontSize: 13, fontWeight: 600 }}
              >
                Close
              </SatinButton>
              <SatinButton
                variant="primary"
                disabled={savingQuiet}
                onClick={saveQuietHours}
                style={{ flex: 1, minHeight: 44, fontSize: 13, fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
              >
                {savingQuiet ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Check size={14} />}
                Save
              </SatinButton>
            </div>
          </div>
        </SatinPanel>
      )}
    </div>
  );
}
