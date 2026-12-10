/**
 * Player Waitlist Status & Self-Service Mobile Companion
 * /commander/waitlist/status/[id]
 *
 * What players see on their phone after joining the waitlist.
 * Shows:
 * - Their position in line (scoped by both game_type and normalized stakes)
 * - Estimated wait time & formatted stakes + game type
 * - Live "Called To Seat" countdown with vibration & optional browser notification alert
 * - 1-Tap "On My Way (10 Min Hold)" with live 10:00 arrival hold countdown timer
 * - "Pass / Stay On List", "I'm Here · Check In", and confirmed "Leave Waitlist" actions
 * - "My Live Stack & Seat" companion status card
 * - Collapsible "Digital Membership Pass" with scannable code & tier pill (zero sensitive PII)
 *
 * No login required - URL serves as status link. Never uses staff commanderFetch!
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../../../src/components/seo/SEOHead';
import { supabase } from '../../../../src/lib/supabase';
import {
  Clock, CheckCircle2, AlertTriangle, Loader2, Bell, XCircle, RefreshCw,
  LogOut, UserCheck, Navigation, SkipForward, Layers, QrCode, ChevronDown,
  ChevronUp, ShieldCheck, Coins,
} from 'lucide-react';
import { getToken } from '../../../../src/lib/commander/clientAuth';
import { apiData } from '../../../../src/lib/commander/apiShape';
import { getCommanderLang, setCommanderLang, SUPPORTED_LANGS, LANG_LABELS, t } from '../../../../src/lib/commander/i18n';
import { subscribeToCommanderPush } from '../../../../src/lib/commander/webPushClient';

const HOLD_DURATION_SEC = 15 * 60;

function formatGameHeader(gameType, stakes) {
  const g = String(gameType || 'Cash Game').toUpperCase();
  const rawStakes = String(stakes || '').trim();
  const formattedStakes = rawStakes && !rawStakes.includes('$') && rawStakes.includes('/')
    ? rawStakes.split('/').map(p => `$${p.trim()}`).join('/')
    : rawStakes;
  return formattedStakes ? `${formattedStakes} ${g}` : g;
}

function formatCallCountdown(seconds) {
  if (seconds === null || seconds === undefined) return '--:--';
  if (seconds <= 0) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function extractErr(json, fallback) {
  const e = json?.error;
  if (!e) return json?.message || fallback;
  if (typeof e === 'string') return e;
  return e.message || fallback;
}

function formatTierLabel(tier) {
  const raw = String(tier || '').trim().toLowerCase();
  if (raw === 'vip') return 'VIP Member';
  if (raw === 'yearly' || raw === 'annual') return 'Annual Member';
  if (raw === 'monthly') return 'Monthly Member';
  if (raw === 'daily' || raw === 'day') return 'Day Pass Member';
  if (raw === 'founder' || raw === 'founding') return 'Founding Member';
  return 'Club Member';
}

function buildPassCode(entry, fallbackId) {
  const explicit = entry?.member_number || entry?.check_in_code || '';
  if (typeof explicit === 'string' && explicit.trim()) {
    return explicit.trim().toUpperCase();
  }
  const clean = String(entry?.id || fallbackId || 'PASS0000')
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, 8)
    .toUpperCase();
  return `CMD-${clean || 'PASS0000'}`;
}

function buildBarcodeSegments(code) {
  const safe = String(code || 'CMD-PASS');
  const bars = [];
  let x = 8;
  for (let i = 0; i < safe.length; i++) {
    const charCode = safe.charCodeAt(i);
    const w1 = (charCode % 3) + 2;
    const g1 = ((charCode >> 2) % 2) + 2;
    const w2 = ((charCode >> 3) % 2) + 1;
    const g2 = 2;
    bars.push({ x, w: w1 });
    x += w1 + g1;
    bars.push({ x, w: w2 });
    x += w2 + g2;
  }
  return { bars, width: Math.max(160, x + 8) };
}

function resolveLiveStack(entry) {
  const candidates = [
    entry?.current_stack,
    entry?.chip_stack,
    entry?.tournament_stack,
    entry?.stack_size,
    entry?.buyin_amount,
  ];
  for (const val of candidates) {
    const n = Number(val);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

export default function WaitlistStatus() {
  const router = useRouter();
  const { id } = router.query;
  // Capability from the holder's own link; required by the self-service actions.
  const selfKey = typeof router.query.k === 'string' ? router.query.k : '';
  const [entry, setEntry] = useState(null);
  const [position, setPosition] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [actionBusy, setActionBusy] = useState('');
  const [notice, setNotice] = useState(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [callRemainingSec, setCallRemainingSec] = useState(null);
  const [holdExpiresAtMs, setHoldExpiresAtMs] = useState(null);
  const [holdRemainingSec, setHoldRemainingSec] = useState(null);
  const [passRequested, setPassRequested] = useState(false);
  const [passOpen, setPassOpen] = useState(false);
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const [reliability, setReliability] = useState(null);
  const [extendedOnce, setExtendedOnce] = useState(false);
  const [lang, setLang] = useState('en');
  const prevStatusRef = useRef(null);

  useEffect(() => {
    setLang(getCommanderLang());
  }, []);

  // Hydrate active 10-minute arrival hold countdown from sessionStorage
  useEffect(() => {
    if (!router.isReady || !id || typeof window === 'undefined') return;
    try {
      const saved = window.sessionStorage.getItem(`commander_waitlist_hold_${id}`);
      if (!saved) return;
      const parsed = Number(saved);
      if (Number.isFinite(parsed) && parsed > Date.now()) {
        setHoldExpiresAtMs(parsed);
      } else {
        window.sessionStorage.removeItem(`commander_waitlist_hold_${id}`);
      }
    } catch {
      // ignore storage errors in restricted environments
    }
  }, [router.isReady, id, selfKey]);

  // Live 10:00 arrival hold countdown timer
  useEffect(() => {
    if (!holdExpiresAtMs) {
      setHoldRemainingSec(null);
      return;
    }
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((holdExpiresAtMs - Date.now()) / 1000));
      setHoldRemainingSec(remaining);
      if (remaining <= 0) {
        setHoldExpiresAtMs(null);
        try {
          if (typeof window !== 'undefined' && id) {
            window.sessionStorage.removeItem(`commander_waitlist_hold_${id}`);
          }
        } catch {
          // ignore storage errors
        }
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [holdExpiresAtMs, id]);

  const handleLangChange = (nextLang) => {
    setLang(setCommanderLang(nextLang));
  };

  const fetchStatus = useCallback(async (signal) => {
    if (!router.isReady || !id) return;
    try {
      // Public player page: use plain fetch with optional player Bearer token (never commanderFetch)
      const headers = {};
      const token = getToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      // The link's own key: the route sends the full name only to its holder.
      if (selfKey) headers['x-waitlist-key'] = selfKey;
      const fetchOpts = { headers };
      if (signal && typeof signal === 'object' && 'aborted' in signal) {
        fetchOpts.signal = signal;
      }

      const res = await fetch(`/api/commander/waitlist/${id}`, fetchOpts);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setError(extractErr(json, 'Entry Not Found'));
        setLoading(false);
        return;
      }
      const nextEntry = apiData(json);
      setEntry(nextEntry);
      setError(null);
      setPosition(typeof json.queue_position === 'number' ? json.queue_position : null);

      // Alert player when transitioning from waiting -> called
      if (prevStatusRef.current === 'waiting' && nextEntry.status === 'called') {
        try {
          if (typeof navigator !== 'undefined' && navigator.vibrate) {
            navigator.vibrate([200, 100, 200, 100, 300]);
          }
        } catch { /* vibration unsupported */ }
        try {
          if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
            new Notification('Your Seat Is Ready!', {
              body: `Please Report To The Front Desk For ${formatGameHeader(nextEntry.game_type, nextEntry.stakes)}.`
            });
          }
        } catch { /* notification unsupported */ }
      }
      prevStatusRef.current = nextEntry.status || null;
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setError('Failed To Load Status');
      }
    } finally {
      setLoading(false);
    }
  }, [router.isReady, id, selfKey]);

  useEffect(() => {
    if (!router.isReady || !id) return;
    const ctrl = new AbortController();
    fetchStatus(ctrl.signal);
    const poll = setInterval(() => fetchStatus(ctrl.signal), 15000);
    return () => {
      ctrl.abort();
      clearInterval(poll);
    };
  }, [router.isReady, id, fetchStatus]);

  // Check existing Notification permission on client mount
  useEffect(() => {
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      setAlertsEnabled(true);
    }
  }, []);

  // Live countdown while called to seat
  useEffect(() => {
    if (entry?.status !== 'called') {
      setCallRemainingSec(null);
      return;
    }
    const timeoutMin = Number(entry?.call_timeout) || 10;
    const calledAtMs = entry?.last_called_at ? new Date(entry.last_called_at).getTime() : Date.now();
    const updateRemaining = () => {
      const elapsedSec = Math.max(0, Math.floor((Date.now() - calledAtMs) / 1000));
      setCallRemainingSec(Math.max(0, timeoutMin * 60 - elapsedSec));
    };
    updateRemaining();
    const timer = setInterval(updateRemaining, 1000);
    return () => clearInterval(timer);
  }, [entry?.status, entry?.last_called_at, entry?.call_timeout]);

  // Supabase Realtime - instant updates when waitlist entry changes (guarded for null supabase)
  const channelRef = useRef(null);
  const reconnectsRef = useRef(0);
  useEffect(() => {
    if (!supabase || !router.isReady || !id) return;
    const MAX_RECONNECT = 3;
    let reconnectTimer = null;

    function connectChannel() {
      if (channelRef.current) {
        try { supabase.removeChannel(channelRef.current); } catch { /* ignore */ }
        channelRef.current = null;
      }
      const channel = supabase
        .channel(`waitlist-status-${id}-${Date.now()}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'commander_waitlist', filter: `id=eq.${id}` }, () => fetchStatus())
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            reconnectsRef.current = 0;
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            console.warn(`[WaitlistStatus] Realtime channel error: ${status}`);
            if (reconnectsRef.current < MAX_RECONNECT) {
              reconnectsRef.current++;
              reconnectTimer = setTimeout(connectChannel, 3000 * reconnectsRef.current);
            }
          }
        });
      channelRef.current = channel;
    }

    connectChannel();
    return () => {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (channelRef.current) {
        try { supabase.removeChannel(channelRef.current); } catch { /* ignore */ }
        channelRef.current = null;
      }
    };
  }, [router.isReady, id, fetchStatus]);

  const handleEnableAlerts = async () => {
    const result = await subscribeToCommanderPush({
      venueId: entry?.venue_id,
      scope: 'waitlist',
      waitlistEntryId: id,
    });
    if (result.ok) {
      setAlertsEnabled(true);
      setNotice({
        type: 'success',
        text: result.mode === 'web_push'
          ? 'Lock-Screen Push Seat Alerts Enabled!'
          : 'Seat-Ready Browser Alerts Enabled!',
      });
    } else {
      setNotice({ type: 'info', text: result.error || 'Unable To Enable Alerts On This Device.' });
    }
  };

  const handleOnMyWay = async () => {
    if (!entry?.venue_id || !id) return;
    setActionBusy('on_my_way');
    setNotice(null);

    try {
      const headers = { 'Content-Type': 'application/json' };
      const token = getToken();
      if (token) headers.Authorization = `Bearer ${token}`;

      const res = await fetch('/api/commander/waitlist/checkin', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          venue_id: entry.venue_id,
          waitlist_id: id,
          action: 'extend',
          k: selfKey,
        }),
      });
      const json = await res.json().catch(() => ({}));
      const resultData = apiData(json);
      if (resultData?.reliability) setReliability(resultData.reliability);
      if (res.status === 409) {
        setExtendedOnce(true);
        setNotice({
          type: 'info',
          text: extractErr(json, 'Arrival Extension Already Used Once For This Entry.'),
        });
        return;
      }
      if (res.ok && json?.success) {
        // Also record legacy self-action arrival hold marker (non-blocking)
        fetch(`/api/commander/waitlist/${id}/self-action`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            venue_id: entry.venue_id,
            action: 'on_my_way',
            k: selfKey,
          }),
        }).catch(() => {});
        setExtendedOnce(true);
        const serverExpiryMs = resultData?.hold_expires_at ? Date.parse(resultData.hold_expires_at) : Number.NaN;
        const expiresAt = Number.isFinite(serverExpiryMs) && serverExpiryMs > Date.now()
          ? serverExpiryMs
          : Date.now() + HOLD_DURATION_SEC * 1000;
        setHoldExpiresAtMs(expiresAt);
        try {
          if (typeof window !== 'undefined') {
            window.sessionStorage.setItem(`commander_waitlist_hold_${id}`, String(expiresAt));
          }
        } catch {
          // ignore storage errors
        }
        setNotice({
          type: 'success',
          text: 'On My Way (+15m) Confirmed! 15-Minute Arrival Hold Is Active With The Front Desk.',
        });
        await fetchStatus();
        return;
      }
      setNotice({
        type: 'error',
        text: extractErr(json, 'Could Not Confirm Arrival Hold. Please Notify The Front Desk.'),
      });
    } catch {
      setNotice({
        type: 'error',
        text: 'Connection Error. Could Not Confirm Arrival Hold. Please Try Again.',
      });
    } finally {
      setActionBusy('');
    }
  };

  const handlePassStayOnList = async () => {
    if (!entry?.venue_id || !id) return;
    setActionBusy('pass');
    setNotice(null);
    try {
      const headers = { 'Content-Type': 'application/json' };
      const token = getToken();
      if (token) headers.Authorization = `Bearer ${token}`;

      const res = await fetch(`/api/commander/waitlist/${id}/self-action`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          venue_id: entry.venue_id,
          action: 'pass',
          k: selfKey,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.success) {
        setPassRequested(true);
        setNotice({
          type: 'success',
          text: 'Seat Passed - You Remain Active On The Waitlist For The Next Opening.',
        });
        await fetchStatus();
        return;
      }
      setNotice({
        type: 'error',
        text: extractErr(json, 'Could Not Record Pass Request. Please Notify The Front Desk.'),
      });
    } catch {
      setNotice({ type: 'error', text: 'Connection Error. Please Try Again.' });
    } finally {
      setActionBusy('');
    }
  };

  const handleImHere = async () => {
    if (!entry?.venue_id) return;
    setActionBusy('arrive');
    setNotice(null);
    try {
      const headers = { 'Content-Type': 'application/json' };
      const token = getToken();
      if (token) headers.Authorization = `Bearer ${token}`;

      let coords = null;
      if (typeof navigator !== 'undefined' && navigator.geolocation?.getCurrentPosition) {
        coords = await new Promise((resolve) => {
          navigator.geolocation.getCurrentPosition(
            (pos) => resolve({ latitude: pos.coords.latitude, longitude: pos.coords.longitude }),
            () => resolve(null),
            { enableHighAccuracy: true, timeout: 6000, maximumAge: 30000 }
          );
        });
      }

      const payload = {
        venue_id: entry.venue_id,
        waitlist_id: entry.id,
        action: 'checkin',
        k: selfKey,
        ...(coords || { qr_token: `SMARTER-CHECKIN-${entry.venue_id}` }),
      };

      const res = await fetch('/api/commander/waitlist/checkin', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      const resultData = apiData(json);
      if (resultData?.reliability) setReliability(resultData.reliability);
      if (!res.ok || !json.success) {
        setNotice({ type: 'error', text: extractErr(json, 'Could Not Check In') });
        return;
      }
      if (token) {
        fetch('/api/commander/waitlist/arrive', {
          method: 'POST',
          headers,
          body: JSON.stringify({ venue_id: entry.venue_id, waitlist_id: entry.id }),
        }).catch(() => {});
      }
      setNotice({
        type: 'success',
        text: resultData?.method === 'gps'
          ? 'GPS Check-In Verified! The Floor Knows You Have Arrived.'
          : 'Checked In! The Floor Knows You Have Arrived.',
      });
      await fetchStatus();
    } catch {
      setNotice({ type: 'error', text: 'Connection Error. Please Try Again.' });
    } finally {
      setActionBusy('');
    }
  };

  const handleLeaveWaitlist = async () => {
    if (!id) return;
    setActionBusy('leave');
    setNotice(null);
    try {
      const headers = { 'Content-Type': 'application/json' };
      const token = getToken();
      if (token) headers.Authorization = `Bearer ${token}`;

      const res = await fetch(`/api/commander/waitlist/${id}`, {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ self_leave: true, k: selfKey })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setNotice({ type: 'error', text: extractErr(json, 'Please Ask The Front Desk To Remove You.') });
        setConfirmLeave(false);
        return;
      }
      setConfirmLeave(false);
      setEntry(prev => prev ? { ...prev, status: 'removed' } : prev);
      setNotice({ type: 'success', text: 'You Have Been Removed From The Waitlist.' });
    } catch {
      setNotice({ type: 'error', text: 'Connection Error. Please Try Again.' });
    } finally {
      setActionBusy('');
    }
  };

  if (loading) return (
    <div className="min-h-screen bg-[#040D18] flex items-center justify-center">
      <Loader2 className="w-8 h-8 text-[#86DAFF] animate-spin" />
    </div>
  );

  if (error) return (
    <div className="min-h-screen bg-[#040D18] flex items-center justify-center p-6">
      <div className="text-center max-w-sm">
        <XCircle className="w-16 h-16 text-red-400 mx-auto mb-4" />
        <h2 className="text-xl font-bold text-white mb-2">{error}</h2>
        <p className="text-sm text-[#BDD0E2]">This Link May Have Expired Or Been Removed.</p>
        <button
          type="button"
          onClick={() => { setLoading(true); setError(null); fetchStatus(); }}
          className="mt-5 px-6 py-3 rounded-xl bg-[#0C55C0] text-white text-sm font-semibold active:bg-[#07377E] inline-flex items-center gap-2"
        >
          <RefreshCw className="w-4 h-4" /> Try Again
        </button>
      </div>
    </div>
  );

  const status = entry?.status;
  const isCalled = status === 'called';
  const isSeated = status === 'seated';
  const isWaiting = status === 'waiting';
  const isPassed = status === 'passed' || status === 'removed' || status === 'expired' || status === 'cancelled' || status === 'no_show';
  const callTimeoutMin = Number(entry?.call_timeout) || 10;
  const estWait = typeof entry?.estimated_wait_minutes === 'number' && entry.estimated_wait_minutes > 0
    ? entry.estimated_wait_minutes
    : (position ? position * 15 : null);
  const gameHeader = formatGameHeader(entry?.game_type, entry?.stakes);
  const liveStack = resolveLiveStack(entry);
  const isTournamentSeat = Boolean(entry?.tournament_id || entry?.tournament_name);
  const passCode = buildPassCode(entry, id);
  const tierLabel = formatTierLabel(entry?.membership_tier);
  const barcode = buildBarcodeSegments(passCode);
  const hasActiveHold = holdRemainingSec !== null && holdRemainingSec > 0;

  return (
    <>
      <SEOHead
        title={`Waitlist Status - ${gameHeader} | Club Commander`}
        description="Live Poker Room Waitlist Position And Seat-Ready Alerts."
        noindex={true}
      />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-['Inter'] flex flex-col items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-5">

          {/* Header EN / ES / ZH / VI Language Toggle */}
          <div className="flex justify-end">
            <div
              role="group"
              aria-label="Language Selector"
              className="inline-flex items-center rounded-xl bg-[#0A1829] border border-[#445E77] p-0.5"
            >
              {SUPPORTED_LANGS.map(c => (
                <button
                  key={c}
                  type="button"
                  onClick={() => handleLangChange(c)}
                  aria-pressed={lang === c}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold ${
                    lang === c
                      ? 'bg-[#0C55C0] text-white border border-[#86DAFF]'
                      : 'text-[#7F97B0] border border-transparent'
                  }`}
                >
                  {LANG_LABELS[c] || c.toUpperCase()}
                </button>
              ))}
            </div>
          </div>

          {/* Player Name & Game + Stakes */}
          <div className="text-center">
            <h1 className="text-2xl font-bold text-white">
              {entry?.player_name || entry?.name || 'Player'}
            </h1>
            <p className="text-base font-semibold text-[#86DAFF] mt-1">{gameHeader}</p>
            <div className="flex flex-wrap items-center justify-center gap-2 mt-2">
              {entry?.checked_in_at && (isWaiting || isCalled) && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#31A24C]/15 border border-[#31A24C]/40 text-xs font-semibold text-[#31A24C]">
                  <CheckCircle2 className="w-3.5 h-3.5" /> {t(lang, 'checkedInAtRoom', 'Checked In At Room')}
                </span>
              )}
              {hasActiveHold && (isWaiting || isCalled) && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#22D3EE]/15 border border-[#22D3EE]/40 text-xs font-semibold text-[#22D3EE]">
                  <Navigation className="w-3.5 h-3.5" /> Arrival Hold: {formatCallCountdown(holdRemainingSec)}
                </span>
              )}
              {reliability && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#86DAFF]">
                  <ShieldCheck className="w-3.5 h-3.5" /> {reliability.label} ({reliability.show_rate_pct}%)
                </span>
              )}
            </div>
          </div>

          {notice && (
            <div className={`rounded-xl p-3.5 text-sm font-medium text-center border ${
              notice.type === 'success'
                ? 'bg-[#31A24C]/15 border-[#31A24C]/40 text-[#31A24C]'
                : notice.type === 'error'
                  ? 'bg-[#2A0A0A] border-red-500/40 text-red-400'
                  : 'bg-[#22D3EE]/15 border-[#22D3EE]/40 text-[#22D3EE]'
            }`}>
              {notice.text}
            </div>
          )}

          {/* CALLED - Urgent Notification With Live Countdown */}
          {isCalled && (
            <div className="bg-[#31A24C] rounded-2xl p-6 text-center shadow-lg">
              <Bell className="w-12 h-12 text-white mx-auto mb-3 animate-bounce" />
              <h2 className="text-2xl font-bold text-white mb-2">{t(lang, 'seatReady', 'Your Seat Is Ready!')}</h2>
              <p className="text-white/90 text-sm">{t(lang, 'reportToFrontDesk', 'Please Report To The Front Desk Immediately')}</p>
              <div className="mt-4 py-3 px-4 rounded-xl bg-black/25 inline-block">
                <p className="text-xs text-white/80 uppercase tracking-wider">{t(lang, 'timeToRespond', 'Time To Respond')}</p>
                <p className="text-4xl font-mono font-bold text-white tabular-nums mt-0.5">
                  {callRemainingSec !== null ? formatCallCountdown(callRemainingSec) : `${callTimeoutMin}:00`}
                </p>
              </div>
              <p className="text-white/75 text-xs mt-3">
                {callTimeoutMin}-{t(lang, 'holdWindow', 'Minute Hold Window')}
              </p>
            </div>
          )}

          {/* SEATED - Done */}
          {isSeated && (
            <div className="bg-[#0C55C0]/10 border-2 border-[#1981EC]/40 rounded-2xl p-6 text-center">
              <CheckCircle2 className="w-12 h-12 text-[#86DAFF] mx-auto mb-3" />
              <h2 className="text-2xl font-bold text-white">{t(lang, 'seatedTitle', 'Seated')}</h2>
              <p className="text-[#BDD0E2] mt-1">{t(lang, 'enjoyYourGame', 'You Have Been Seated. Enjoy Your Game!')}</p>
              {entry?.table_number && (
                <p className="text-lg font-bold text-[#86DAFF] mt-3">
                  Table {entry.table_number}{entry?.seat_number ? ` · Seat ${entry.seat_number}` : ''}
                </p>
              )}
            </div>
          )}

          {/* WAITING - Show Position */}
          {isWaiting && (
            <>
              <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-8 text-center">
                <p className="text-sm text-[#BDD0E2] mb-2">{t(lang, 'yourPosition', 'Your Position')}</p>
                <p className="text-7xl font-bold text-[#86DAFF] tabular-nums">{position || '-'}</p>
                <p className="text-sm text-[#BDD0E2] mt-2">
                  {position === 1
                    ? t(lang, 'youAreNext', 'You Are Next!')
                    : position
                      ? `${position - 1} ${t(lang, 'aheadOfYou', 'Ahead Of You')}`
                      : t(lang, 'calculating', 'Calculating...')}
                </p>
              </div>

              {estWait && (
                <div className="bg-[#22D3EE]/10 border border-[#22D3EE]/30 rounded-xl p-4 flex items-center gap-3">
                  <Clock className="w-6 h-6 text-[#22D3EE] flex-shrink-0" />
                  <div>
                    <p className="text-base font-semibold text-white">~{estWait} Min · {t(lang, 'estimatedWait', 'Estimated Wait')}</p>
                    <p className="text-xs text-[#BDD0E2]">{t(lang, 'weWillNotifyYou', 'We Will Notify You When Called')}</p>
                    {entry?.hold_expires_at && !entry?.checked_in_at && (
                      <p className="text-xs font-semibold text-[#22D3EE] mt-1">
                        Check In By {new Date(entry.hold_expires_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} To Keep Your Place
                      </p>
                    )}
                  </div>
                </div>
              )}

              <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 flex items-center justify-between">
                <div>
                  <p className="text-xs font-semibold text-white">{t(lang, 'liveUpdatesActive', 'Live Updates Active')}</p>
                  <p className="text-xs text-[#BDD0E2] mt-0.5">{t(lang, 'positionUpdatesInstantly', 'Position Updates Instantly')}</p>
                </div>
                {!alertsEnabled && (
                  <button
                    type="button"
                    onClick={handleEnableAlerts}
                    className="px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#86DAFF] active:bg-[#07377E] flex items-center gap-1.5"
                  >
                    <Bell className="w-3.5 h-3.5" /> {t(lang, 'alertMe', 'Alert Me')}
                  </button>
                )}
              </div>
            </>
          )}

          {/* Active 10:00 Arrival Hold Countdown Banner */}
          {hasActiveHold && (isWaiting || isCalled) && (
            <div className="bg-[#0D192E] border border-[#22D3EE]/50 rounded-2xl p-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-[#22D3EE]/15 border border-[#22D3EE]/40 flex items-center justify-center shrink-0">
                  <Navigation className="w-5 h-5 text-[#22D3EE]" />
                </div>
                <div>
                  <p className="text-sm font-bold text-white">On My Way Hold Active</p>
                  <p className="text-xs text-[#BDD0E2]">15-Minute Arrival Hold Window</p>
                </div>
              </div>
              <div className="text-right">
                <p className="text-2xl font-mono font-bold text-[#22D3EE] tabular-nums">
                  {formatCallCountdown(holdRemainingSec)}
                </p>
                <p className="text-xs text-[#7F97B0]">Remaining</p>
              </div>
            </div>
          )}

          {/* Self-Service Player Companion Actions (While Waiting Or Called) */}
          {(isWaiting || isCalled) && (
            <div className="space-y-2.5">
              {/* 1-Tap On My Way (10 Min Hold) & Pass / Stay On List */}
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={handleOnMyWay}
                  disabled={actionBusy !== '' || extendedOnce}
                  className={`py-3 px-3 rounded-xl text-xs font-bold flex flex-col items-center justify-center gap-1.5 border transition-colors disabled:opacity-50 ${
                    hasActiveHold
                      ? 'bg-[#22D3EE]/15 border-[#22D3EE] text-[#22D3EE]'
                      : 'bg-[#1981EC] hover:bg-[#0C55C0] border-[#86DAFF]/40 text-white'
                  }`}
                >
                  {actionBusy === 'on_my_way' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Navigation className="w-4 h-4" />
                  )}
                  <span>{hasActiveHold ? `Hold Active (${formatCallCountdown(holdRemainingSec)})` : 'On My Way (+15m)'}</span>
                </button>

                <button
                  type="button"
                  onClick={handlePassStayOnList}
                  disabled={actionBusy !== ''}
                  className={`py-3 px-3 rounded-xl text-xs font-bold flex flex-col items-center justify-center gap-1.5 border transition-colors disabled:opacity-50 ${
                    passRequested
                      ? 'bg-[#132A42] border-[#86DAFF] text-[#86DAFF]'
                      : 'bg-[#0A1829] hover:bg-[#132A42] border-[#445E77] text-[#F2F7FF]'
                  }`}
                >
                  {actionBusy === 'pass' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <SkipForward className="w-4 h-4 text-[#86DAFF]" />
                  )}
                  <span>{passRequested ? 'Pass Noted · On List' : 'Pass / Stay On List'}</span>
                </button>
              </div>

              {!entry?.checked_in_at && (
                <button
                  type="button"
                  onClick={handleImHere}
                  disabled={actionBusy !== ''}
                  className="w-full py-3.5 rounded-xl bg-[#0C55C0] text-white text-base font-semibold active:bg-[#07377E] disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {actionBusy === 'arrive' ? <Loader2 className="w-5 h-5 animate-spin" /> : <UserCheck className="w-5 h-5" />}
                  {t(lang, 'imHereCheckIn', "I'm Here - Check In")}
                </button>
              )}

              {!confirmLeave ? (
                <button
                  type="button"
                  onClick={() => setConfirmLeave(true)}
                  disabled={actionBusy !== ''}
                  className="w-full py-3 rounded-xl bg-[#0A1829] border border-red-500/40 text-red-400 text-sm font-semibold active:bg-[#2A0A0A] disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  <LogOut className="w-4 h-4" /> {t(lang, 'leaveWaitlist', 'Leave Waitlist')}
                </button>
              ) : (
                <div className="bg-[#0A1829] border border-red-500/50 rounded-xl p-4 space-y-3">
                  <p className="text-sm text-white font-semibold text-center">Remove Yourself From {gameHeader}?</p>
                  <div className="flex gap-2.5">
                    <button
                      type="button"
                      onClick={() => setConfirmLeave(false)}
                      className="flex-1 py-2.5 rounded-lg bg-[#132A42] text-[#F2F7FF] text-sm font-semibold active:bg-[#07377E]"
                    >
                      {t(lang, 'keepMySpot', 'Keep My Spot')}
                    </button>
                    <button
                      type="button"
                      onClick={handleLeaveWaitlist}
                      disabled={actionBusy === 'leave'}
                      className="flex-1 py-2.5 rounded-lg bg-[#2A0A0A] border border-red-500/60 text-red-400 text-sm font-semibold active:bg-red-950 disabled:opacity-50 flex items-center justify-center gap-1.5"
                    >
                      {actionBusy === 'leave' ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                      {t(lang, 'confirmLeave', 'Confirm Leave')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* My Live Stack & Seat Companion Card */}
          <section className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4 text-[#86DAFF]" />
                <h2 className="text-sm font-bold text-white">My Live Stack &amp; Seat</h2>
              </div>
              <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold border ${
                isSeated
                  ? 'bg-[#31A24C]/15 border-[#31A24C]/40 text-[#31A24C]'
                  : isCalled
                    ? 'bg-[#22D3EE]/15 border-[#22D3EE]/40 text-[#22D3EE]'
                    : 'bg-[#132A42] border-[#445E77] text-[#86DAFF]'
              }`}>
                {isSeated ? 'Seated Live' : isCalled ? 'Seat Ready' : isWaiting ? 'In Queue' : 'Inactive'}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="rounded-xl bg-[#040D18] border border-[#132A42] p-3">
                <p className="text-xs text-[#7F97B0]">Assigned Table &amp; Seat</p>
                <p className="text-sm font-bold text-white mt-0.5">
                  {entry?.table_number
                    ? `Table ${entry.table_number}${entry?.seat_number ? ` · Seat ${entry.seat_number}` : ''}`
                    : isSeated
                      ? 'Assigned At Desk'
                      : 'Pending Assignment'}
                </p>
              </div>
              <div className="rounded-xl bg-[#040D18] border border-[#132A42] p-3">
                <p className="text-xs text-[#7F97B0]">
                  {isTournamentSeat ? 'Tournament Stack' : 'Current Stack'}
                </p>
                <p className="text-sm font-bold text-[#86DAFF] mt-0.5 flex items-center gap-1">
                  <Coins className="w-3.5 h-3.5 text-[#22D3EE] shrink-0" />
                  <span>
                    {liveStack !== null
                      ? isTournamentSeat
                        ? `${liveStack.toLocaleString()} Chips`
                        : `$${liveStack.toLocaleString()}`
                      : isSeated
                        ? 'Tracked At Table'
                        : 'Awaiting Buy-In'}
                  </span>
                </p>
              </div>
            </div>

            <div className="rounded-xl bg-[#040D18] border border-[#132A42] px-3 py-2 flex items-center justify-between text-xs">
              <span className="text-[#7F97B0]">
                {isTournamentSeat ? 'Tournament Event' : 'Game & Stakes'}
              </span>
              <span className="font-semibold text-[#F2F7FF]">
                {entry?.tournament_name || gameHeader}
              </span>
            </div>
          </section>

          {/* Digital Membership Pass (Collapsible, Zero Sensitive PII) */}
          <section className="bg-[#0A1829] border border-[#445E77] rounded-2xl overflow-hidden">
            <button
              type="button"
              onClick={() => setPassOpen((prev) => !prev)}
              aria-expanded={passOpen}
              className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-[#0D192E] transition-colors"
            >
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-lg bg-[#0C55C0]/20 border border-[#38BDF8]/30 flex items-center justify-center shrink-0">
                  <QrCode className="w-4 h-4 text-[#86DAFF]" />
                </div>
                <div>
                  <p className="text-sm font-bold text-white">Digital Membership Pass</p>
                  <p className="text-xs text-[#BDD0E2]">Scannable Desk &amp; Kiosk Code</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-0.5 rounded-full bg-[#132A42] border border-[#3A8FC0]/50 text-xs font-semibold text-[#86DAFF]">
                  {tierLabel}
                </span>
                {passOpen ? (
                  <ChevronUp className="w-4 h-4 text-[#BDD0E2]" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-[#BDD0E2]" />
                )}
              </div>
            </button>

            {passOpen && (
              <div className="px-4 pb-4 pt-2 border-t border-[#445E77]/60 space-y-3">
                <div className="rounded-xl bg-[#F2F7FF] p-3 flex flex-col items-center justify-center">
                  <svg
                    role="img"
                    aria-label={`Scannable Member Code ${passCode}`}
                    viewBox={`0 0 ${barcode.width} 44`}
                    className="w-full max-w-[240px] h-12"
                  >
                    {barcode.bars.map((bar, idx) => (
                      <rect
                        key={`${bar.x}-${idx}`}
                        x={bar.x}
                        y="2"
                        width={bar.w}
                        height="40"
                        fill="#040D18"
                      />
                    ))}
                  </svg>
                  <p className="font-mono text-sm font-bold tracking-widest text-[#040D18] mt-1.5">
                    {passCode}
                  </p>
                </div>

                <div className="flex items-center justify-between text-xs px-1">
                  <span className="text-[#BDD0E2] flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-[#31A24C]" />
                    {entry?.player_name || 'Guest Player'}
                  </span>
                  <span className="text-[#86DAFF] font-semibold">{tierLabel}</span>
                </div>
                <p className="text-center text-xs text-[#7F97B0]">
                  Show This Pass Code At The Front Desk Or Check-In Kiosk.
                </p>
              </div>
            )}
          </section>

          {/* PASSED / REMOVED */}
          {isPassed && (
            <div className="bg-[#2A0A0A] border border-red-500/40 rounded-2xl p-6 text-center">
              <AlertTriangle className="w-12 h-12 text-red-400 mx-auto mb-3" />
              <h2 className="text-xl font-bold text-white">
                {entry?.hold_expired || (status === 'passed' && /\[Arrival Hold Expired\]/.test(String(entry?.notes || '')))
                  ? 'Arrival Hold Expired'
                  : status === 'passed'
                  ? t(lang, 'seatPassed', 'Seat Passed')
                  : status === 'expired'
                    ? t(lang, 'entryExpired', 'Entry Expired')
                    : t(lang, 'removed', 'Removed')}
              </h2>
              <p className="text-[#BDD0E2] mt-2 text-sm">
                {entry?.hold_expired || (status === 'passed' && /\[Arrival Hold Expired\]/.test(String(entry?.notes || '')))
                  ? 'You Did Not Check In Before Your Hold Ended. Visit The Desk To Rejoin.'
                  : status === 'passed'
                  ? 'Your Seat Was Passed. Visit The Desk To Rejoin.'
                  : 'Your Waitlist Entry Is No Longer Active.'}
              </p>
            </div>
          )}

          {/* Join Time */}
          {entry?.created_at && (
            <p className="text-center text-xs text-[#BDD0E2]">
              Joined At {new Date(entry.created_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
            </p>
          )}

          <div className="text-center">
            <p className="text-white/20 text-xs tracking-wider">Powered By Smarter.Poker</p>
          </div>
        </div>
      </div>
    </>
  );
}
