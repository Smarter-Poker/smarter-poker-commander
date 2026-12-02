/**
 * Player Waitlist Status
 * /commander/waitlist/status/[id]
 *
 * What players see on their phone after joining the waitlist.
 * Shows:
 * - Their position in line (scoped by both game_type and normalized stakes)
 * - Estimated wait time
 * - Formatted stakes + game type they are waiting for
 * - Live "Called To Seat" countdown with vibration & optional browser notification alert
 * - Self-service "I'm Here / Check In" and confirmed "Leave Waitlist" actions
 *
 * No login required - URL serves as status link. Never uses staff commanderFetch!
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../../../src/components/seo/SEOHead';
import { supabase } from '../../../../src/lib/supabase';
import { Clock, CheckCircle2, AlertTriangle, Loader2, Bell, XCircle, RefreshCw, LogOut, UserCheck } from 'lucide-react';
import { getToken } from '../../../../src/lib/commander/clientAuth';
import { apiData } from '../../../../src/lib/commander/apiShape';
import { getCommanderLang, setCommanderLang, t } from '../../../../src/lib/commander/i18n';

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

export default function WaitlistStatus() {
  const router = useRouter();
  const { id } = router.query;
  const [entry, setEntry] = useState(null);
  const [position, setPosition] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [actionBusy, setActionBusy] = useState('');
  const [notice, setNotice] = useState(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [callRemainingSec, setCallRemainingSec] = useState(null);
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const [lang, setLang] = useState('en');
  const prevStatusRef = useRef(null);

  useEffect(() => {
    setLang(getCommanderLang());
  }, []);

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
  }, [router.isReady, id]);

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
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setNotice({ type: 'info', text: 'Browser Notifications Are Not Supported On This Device.' });
      return;
    }
    try {
      const perm = await Notification.requestPermission();
      if (perm === 'granted') {
        setAlertsEnabled(true);
        setNotice({ type: 'success', text: 'Seat-Ready Alerts Enabled!' });
      } else {
        setNotice({ type: 'info', text: 'Notifications Blocked In Browser Settings.' });
      }
    } catch {
      setNotice({ type: 'info', text: 'Unable To Enable Browser Alerts.' });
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

      const res = await fetch('/api/commander/waitlist/arrive', {
        method: 'POST',
        headers,
        body: JSON.stringify({ venue_id: entry.venue_id, waitlist_id: entry.id })
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 401) {
        setNotice({
          type: 'info',
          text: 'Please Confirm Arrival At The Front Desk Or Sign In To Smarter.Poker.'
        });
        return;
      }
      if (!res.ok || !json.success) {
        setNotice({ type: 'error', text: extractErr(json, 'Could Not Check In') });
        return;
      }
      setNotice({ type: 'success', text: 'Checked In! The Floor Knows You Have Arrived.' });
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
        body: JSON.stringify({ self_leave: true })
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
        <XCircle className="w-16 h-16 text-[#EF4444] mx-auto mb-4" />
        <h2 className="text-xl font-bold text-white mb-2">{error}</h2>
        <p className="text-sm text-[#BDD0E2]">This Link May Have Expired Or Been Removed.</p>
        <button
          type="button"
          onClick={() => { setLoading(true); setError(null); fetchStatus(); }}
          className="mt-5 px-6 py-3 rounded-xl bg-[#0C55C0] text-white text-sm font-semibold active:bg-[#0A4AA8] inline-flex items-center gap-2"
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

  return (
    <>
      <SEOHead
        title={`Waitlist Status — ${gameHeader} | Club Commander`}
        description="Live Poker Room Waitlist Position And Seat-Ready Alerts."
        noindex={true}
      />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-['Inter'] flex flex-col items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-5">

          {/* Header EN / ES Language Toggle */}
          <div className="flex justify-end">
            <div
              role="group"
              aria-label="Language Selector"
              className="inline-flex items-center rounded-xl bg-[#0A1829] border border-[#445E77] p-0.5"
            >
              {['en', 'es'].map(c => (
                <button
                  key={c}
                  type="button"
                  onClick={() => handleLangChange(c)}
                  aria-pressed={lang === c}
                  className={`px-3 py-1 rounded-lg text-xs font-bold ${
                    lang === c
                      ? 'bg-[#0C55C0] text-white border border-[#86DAFF]'
                      : 'text-[#9FB3C8] border border-transparent'
                  }`}
                >
                  {c.toUpperCase()}
                </button>
              ))}
            </div>
          </div>

          {/* Player name & Game + Stakes */}
          <div className="text-center">
            <h1 className="text-2xl font-bold text-white">
              {entry?.player_name || entry?.name || 'Player'}
            </h1>
            <p className="text-base font-semibold text-[#86DAFF] mt-1">{gameHeader}</p>
            {entry?.checked_in_at && (isWaiting || isCalled) && (
              <span className="inline-flex items-center gap-1.5 mt-2 px-3 py-1 rounded-full bg-[#31A24C]/15 border border-[#31A24C]/40 text-xs font-semibold text-[#31A24C]">
                <CheckCircle2 className="w-3.5 h-3.5" /> {t(lang, 'checkedInAtRoom', 'Checked In At Room')}
              </span>
            )}
          </div>

          {notice && (
            <div className={`rounded-xl p-3.5 text-sm font-medium text-center border ${
              notice.type === 'success'
                ? 'bg-[#31A24C]/15 border-[#31A24C]/40 text-[#31A24C]'
                : notice.type === 'error'
                  ? 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
                  : 'bg-[#22D3EE]/15 border-[#22D3EE]/40 text-[#22D3EE]'
            }`}>
              {notice.text}
            </div>
          )}

          {/* CALLED - urgent notification with live countdown */}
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

          {/* SEATED - done */}
          {isSeated && (
            <div className="bg-[#0C55C0]/10 border-2 border-[#1981EC]/40 rounded-2xl p-6 text-center">
              <CheckCircle2 className="w-12 h-12 text-[#86DAFF] mx-auto mb-3" />
              <h2 className="text-2xl font-bold text-white">{t(lang, 'seatedTitle', 'Seated')}</h2>
              <p className="text-[#BDD0E2] mt-1">{t(lang, 'enjoyYourGame', 'You Have Been Seated. Enjoy Your Game!')}</p>
              {entry?.table_number && (
                <p className="text-lg font-bold text-[#86DAFF] mt-3">Table {entry.table_number}</p>
              )}
            </div>
          )}

          {/* WAITING - show position */}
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
                    className="px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#86DAFF] active:bg-[#1B3753] flex items-center gap-1.5"
                  >
                    <Bell className="w-3.5 h-3.5" /> {t(lang, 'alertMe', 'Alert Me')}
                  </button>
                )}
              </div>
            </>
          )}

          {/* Self-Service Player Actions (while waiting or called) */}
          {(isWaiting || isCalled) && (
            <div className="space-y-2.5">
              {!entry?.checked_in_at && (
                <button
                  type="button"
                  onClick={handleImHere}
                  disabled={actionBusy !== ''}
                  className="w-full py-3.5 rounded-xl bg-[#0C55C0] text-white text-base font-semibold active:bg-[#0A4AA8] disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {actionBusy === 'arrive' ? <Loader2 className="w-5 h-5 animate-spin" /> : <UserCheck className="w-5 h-5" />}
                  {t(lang, 'imHereCheckIn', "I'm Here · Check In")}
                </button>
              )}

              {!confirmLeave ? (
                <button
                  type="button"
                  onClick={() => setConfirmLeave(true)}
                  disabled={actionBusy !== ''}
                  className="w-full py-3 rounded-xl bg-[#0A1829] border border-[#EF4444]/40 text-[#EF4444] text-sm font-semibold active:bg-[#EF4444]/10 disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  <LogOut className="w-4 h-4" /> {t(lang, 'leaveWaitlist', 'Leave Waitlist')}
                </button>
              ) : (
                <div className="bg-[#0A1829] border border-[#EF4444]/50 rounded-xl p-4 space-y-3">
                  <p className="text-sm text-white font-semibold text-center">Remove Yourself From {gameHeader}?</p>
                  <div className="flex gap-2.5">
                    <button
                      type="button"
                      onClick={() => setConfirmLeave(false)}
                      className="flex-1 py-2.5 rounded-lg bg-[#132A42] text-[#F2F7FF] text-sm font-semibold active:bg-[#1B3753]"
                    >
                      {t(lang, 'keepMySpot', 'Keep My Spot')}
                    </button>
                    <button
                      type="button"
                      onClick={handleLeaveWaitlist}
                      disabled={actionBusy === 'leave'}
                      className="flex-1 py-2.5 rounded-lg bg-[#EF4444] text-white text-sm font-semibold active:bg-[#DC2626] disabled:opacity-50 flex items-center justify-center gap-1.5"
                    >
                      {actionBusy === 'leave' ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                      {t(lang, 'confirmLeave', 'Confirm Leave')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* PASSED / REMOVED */}
          {isPassed && (
            <div className="bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-2xl p-6 text-center">
              <AlertTriangle className="w-12 h-12 text-[#EF4444] mx-auto mb-3" />
              <h2 className="text-xl font-bold text-white">
                {status === 'passed'
                  ? t(lang, 'seatPassed', 'Seat Passed')
                  : status === 'expired'
                    ? t(lang, 'entryExpired', 'Entry Expired')
                    : t(lang, 'removed', 'Removed')}
              </h2>
              <p className="text-[#BDD0E2] mt-2 text-sm">
                {status === 'passed'
                  ? 'Your Seat Was Passed. Visit The Desk To Rejoin.'
                  : 'Your Waitlist Entry Is No Longer Active.'}
              </p>
            </div>
          )}

          {/* Join time */}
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
