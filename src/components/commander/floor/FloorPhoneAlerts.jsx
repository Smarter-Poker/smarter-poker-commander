/**
 * Floor Calls header controls for urgent call phone alerts (2026-12-11).
 *
 *  - Get Phone Alerts: registers this phone (the existing service worker and
 *    NEXT_PUBLIC_VAPID_PUBLIC_KEY, through webPushClient) as this staff
 *    member's floor alerts device.
 *  - Room Phone Alerts On / Off (managers and owners): the room switch.
 *  - While this screen is open it asks the server to check its room the
 *    moment one of the room's urgent calls reaches 1 or 3 minutes unclaimed,
 *    so an alert does not wait for the dispatcher's next run. The server
 *    decides and never sends a stage twice; this only says "check now".
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { BellRing, BellOff, Loader2 } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData } from '../../../lib/commander/apiShape';
import { subscribeToCommanderPush, isWebPushSupported, isCommanderServiceWorkerHost } from '../../../lib/commander/webPushClient';
import { nextStage } from '../../../lib/commander/floorCallAlertTiming';

const MANAGER_ROLES = ['owner', 'manager', 'admin'];
const SWEEP_URL = '/api/commander/internal/floor-call-alerts';
const SETTING_URL = '/api/commander/floor-call-alerts';
const DUE_SLACK_MS = 1500;

const pill = (active) => ({
  height: 44, padding: '0 12px', borderRadius: 10,
  background: active ? 'rgba(90,169,255,0.14)' : '#132240',
  color: active ? '#86DAFF' : '#BDD0E2',
  border: `1px solid ${active ? 'rgba(90,169,255,0.5)' : '#445E77'}`,
  fontSize: 13, fontWeight: 700, cursor: 'pointer',
  display: 'flex', alignItems: 'center', gap: 6,
});

function storageKey(venueId, staff) {
  return `cc_floor_phone_alerts_${venueId}_${staff?.id || staff?.user_id || 'staff'}`;
}

export default function FloorPhoneAlerts({ venueId, staff, calls, onNotice }) {
  const [phone, setPhone] = useState('off');
  const [roomOn, setRoomOn] = useState(true);
  const [savingRoom, setSavingRoom] = useState(false);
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
        const res = await commanderFetch(SETTING_URL, { signal: ctrl.signal });
        const json = await res.json().catch(() => ({}));
        if (res.ok && json?.success) setRoomOn(apiData(json).enabled !== false);
      } catch (e) {
        if (e?.name !== 'AbortError') console.warn('[floor-phone-alerts] setting:', e?.message || e);
      }
    })();
    return () => ctrl.abort();
  }, [venueId]);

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

  return (
    <>
      {phone !== 'unavailable' && (
        <button
          type="button"
          onClick={getPhoneAlerts}
          disabled={phone === 'working'}
          style={pill(phone === 'on')}
          title="Get A Phone Alert When An Urgent Call Goes Unclaimed"
        >
          {phone === 'working' ? <Loader2 size={16} style={{ animation: 'spin 1s linear infinite' }} /> : <BellRing size={16} />}
          {phone === 'on' ? 'Phone Alerts On' : 'Get Phone Alerts'}
        </button>
      )}
      {isManager && (
        <button
          type="button"
          onClick={toggleRoom}
          disabled={savingRoom}
          style={pill(roomOn)}
          aria-pressed={roomOn}
          title="Urgent Call Phone Alerts For The Whole Room"
        >
          {roomOn ? <BellRing size={16} /> : <BellOff size={16} />}
          {roomOn ? 'Room Phone Alerts On' : 'Room Phone Alerts Off'}
        </button>
      )}
    </>
  );
}
