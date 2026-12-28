/**
 * Player Waitlist Status & Self-Service Mobile Companion
 * /commander/waitlist/status/[id]
 *
 * What players see on their phone after joining the waitlist.
 * Shows:
 * - Their position in line (scoped by both game_type and normalized stakes)
 * - Estimated wait time & formatted stakes + game type
 * - Live "Called To Seat" countdown with vibration & optional browser notification alert
 * - One-time arrival extension and countdown to the persisted deadline
 * - "Pass / Stay On List", "I'm Here · Check In", and confirmed "Leave Waitlist" actions
 * - "My Live Stack & Seat" companion status card
 * - Collapsible "Digital Membership Pass" with scannable code & tier pill (zero sensitive PII)
 *
 * No login required - URL serves as status link. Never uses staff commanderFetch!
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import dynamic from 'next/dynamic';
import { getMemberCardQrPayload } from '../../../../src/lib/commander/memberCardQr';
import { getToken } from '../../../../src/lib/commander/clientAuth';
import { apiData, readJson } from '../../../../src/lib/commander/apiShape';
import { deadlineElapsed } from '../../../../src/lib/commander/waitlistDeadline';
import useClientNow from '../../../../src/hooks/useClientNow';
import { SatinButton } from '../../../../src/components/commander/shared/Satin';

// Keep non-critical widgets and multi-language dictionaries off the mobile first load.
const WaitlistQr = dynamic(() => import('../../../../src/components/commander/displays/WaitlistQr'), { ssr: false });
const ActiveFreerollTicker = dynamic(
  () => import('../../../../src/components/commander/freerolls/ActiveFreerollTicker'),
  { ssr: false }
);

const SUPPORTED_LANGS = ['en', 'es', 'zh', 'vi', 'ko'];
const LANG_LABELS = { en: 'EN', es: 'ES', zh: '\u4E2D\u6587', vi: 'VI', ko: '\uD55C\uAD6D\uC5B4' };
const LANG_STORAGE_KEY = 'commander_ui_lang';
const EN_TEXT_OVERRIDES = { imHereCheckIn: "I'm Here \u00B7 Check In" };

function readStoredLang() {
  if (typeof window === 'undefined') return 'en';
  try {
    const stored = window.localStorage.getItem(LANG_STORAGE_KEY);
    if (stored && SUPPORTED_LANGS.includes(stored)) return stored;
  } catch { /* ignore storage restrictions */ }
  return 'en';
}

function writeStoredLang(nextLang) {
  const safe = SUPPORTED_LANGS.includes(nextLang) ? nextLang : 'en';
  if (typeof window !== 'undefined') {
    try { window.localStorage.setItem(LANG_STORAGE_KEY, safe); } catch { /* ignore */ }
  }
  return safe;
}

function readPlayerToken() {
  if (typeof window === 'undefined') return '';
  try {
    const unified = window.localStorage.getItem('smarter-poker-auth');
    if (unified) {
      try {
        const p = JSON.parse(unified);
        if (typeof p?.access_token === 'string' && p.access_token.trim()) return p.access_token.trim();
      } catch { /* ignore malformed entry */ }
    }
    const keys = Object.keys(window.localStorage || {});
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (!k.startsWith('sb-') || !k.endsWith('-auth-token')) continue;
      const raw = window.localStorage.getItem(k);
      if (!raw) continue;
      try {
        const p = JSON.parse(raw);
        if (typeof p?.access_token === 'string' && p.access_token.trim()) return p.access_token.trim();
      } catch { /* ignore malformed entry */ }
    }
    const legacy = window.localStorage.getItem('commander_token');
    if (typeof legacy === 'string' && legacy.trim()) return legacy.trim();
  } catch { /* ignore storage restrictions */ }
  return '';
}

function SvgIcon({ className, children, ...rest }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  );
}

const Clock = (p) => <SvgIcon {...p}><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></SvgIcon>;
const CheckCircle2 = (p) => <SvgIcon {...p}><circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" /></SvgIcon>;
const AlertTriangle = (p) => <SvgIcon {...p}><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4" /><path d="M12 17h.01" /></SvgIcon>;
const Loader2 = (p) => <SvgIcon {...p}><path d="M21 12a9 9 0 1 1-6.219-8.56" /></SvgIcon>;
const Bell = (p) => <SvgIcon {...p}><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></SvgIcon>;
const XCircle = (p) => <SvgIcon {...p}><circle cx="12" cy="12" r="10" /><path d="m15 9-6 6" /><path d="m9 9 6 6" /></SvgIcon>;
const RefreshCw = (p) => <SvgIcon {...p}><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" /><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" /><path d="M8 16H3v5" /></SvgIcon>;
const LogOut = (p) => <SvgIcon {...p}><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><polyline points="16 17 21 12 16 7" /><line x1="21" x2="9" y1="12" y2="12" /></SvgIcon>;
const UserCheck = (p) => <SvgIcon {...p}><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><polyline points="16 11 18 13 22 9" /></SvgIcon>;
const Navigation = (p) => <SvgIcon {...p}><polygon points="3 11 22 2 13 21 11 13 3 11" /></SvgIcon>;
const SkipForward = (p) => <SvgIcon {...p}><polygon points="5 4 15 12 5 20 5 4" /><line x1="19" x2="19" y1="5" y2="19" /></SvgIcon>;
const Layers = (p) => <SvgIcon {...p}><path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z" /><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65" /><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65" /></SvgIcon>;
const QrCode = (p) => <SvgIcon {...p}><rect width="5" height="5" x="3" y="3" rx="1" /><rect width="5" height="5" x="16" y="3" rx="1" /><rect width="5" height="5" x="3" y="16" rx="1" /><path d="M21 16h-3a2 2 0 0 0-2 2v3" /><path d="M21 21v.01" /><path d="M12 7v3a2 2 0 0 1-2 2H7" /><path d="M3 12h.01" /><path d="M12 3h.01" /><path d="M12 16v.01" /><path d="M16 12h1" /><path d="M21 12v.01" /><path d="M12 21v-1" /></SvgIcon>;
const ChevronDown = (p) => <SvgIcon {...p}><path d="m6 9 6 6 6-6" /></SvgIcon>;
const ChevronUp = (p) => <SvgIcon {...p}><path d="m18 15-6-6-6 6" /></SvgIcon>;
const ShieldCheck = (p) => <SvgIcon {...p}><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" /><path d="m9 12 2 2 4-4" /></SvgIcon>;
const Coins = (p) => <SvgIcon {...p}><circle cx="8" cy="8" r="6" /><path d="M18.09 10.37A6 6 0 1 1 10.34 18" /><path d="M7 6h1v4" /><path d="m16.71 13.88.7.71-2.82 2.82" /></SvgIcon>;
const Sparkles = (p) => <SvgIcon {...p}><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" /></SvgIcon>;
const ChevronRight = (p) => <SvgIcon {...p}><path d="m9 18 6-6-6-6" /></SvgIcon>;

// The room's own name for the game when the server sent one (the desk's rule); the code and stakes otherwise.
function formatGameHeader(gameType, stakes, gameTitle) {
  if (String(gameTitle || '').trim()) return String(gameTitle).trim();
  const g = String(gameType || 'Cash Game').toUpperCase();
  const rawStakes = String(stakes || '').trim();
  const formattedStakes = rawStakes && !rawStakes.includes('$') && rawStakes.includes('/')
    ? rawStakes.split('/').map(p => `$${p.trim()}`).join('/')
    : rawStakes;
  return formattedStakes ? `${formattedStakes} ${g}` : g;
}

function showVenueTime(timestamp, timeZone, lang) {
  if (!Number.isFinite(Date.parse(timestamp))) return '';
  return new Intl.DateTimeFormat(lang, { timeZone: timeZone || 'UTC', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(timestamp));
}

function callDestination(entry, lang, translateFn) {
  const tr = typeof translateFn === 'function'
    ? translateFn
    : (_l, _k, fb) => fb;
  if (!entry.called_table_number) return tr(lang, 'reportToFrontDesk', 'Please Report To The Front Desk Immediately');
  return tr(lang, 'reportToCalledTable', 'Go To Table {table}').replace('{table}', entry.called_table_number);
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

function resolveLiveStack(entry) {
  const candidates = [
    entry?.current_stack,
    entry?.chip_stack,
    entry?.tournament_stack,
    entry?.stack_size,
  ];
  for (const val of candidates) {
    if (val == null || val === '') continue;
    const n = Number(val);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return null;
}

export default function WaitlistStatus() {
  const router = useRouter();
  const { id, k } = router.query;
  return <PersonalStatus key={JSON.stringify([id, k])} router={router} id={id} />;
}

function PersonalStatus({ router, id }) {
  // Capability from the holder's own link; persisted in tab sessionStorage and scrubbed from URL bar (L-04).
  const queryKey = typeof router.query.k === 'string' ? router.query.k.trim() : '';
  const [storedKey, setStoredKey] = useState('');
  useEffect(() => {
    if (typeof window === 'undefined' || !id) return;
    const storageKey = `commander_waitlist_self_key:${id}`;
    if (queryKey) {
      setStoredKey(queryKey);
      try { window.sessionStorage.setItem(storageKey, queryKey); } catch { /* ignore */ }
      if (window.history?.replaceState) {
        try {
          const cleanUrl = new URL(window.location.href);
          if (cleanUrl.searchParams.has('k')) {
            cleanUrl.searchParams.delete('k');
            window.history.replaceState(window.history.state, '', `${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`);
          }
        } catch { /* ignore history API errors */ }
      }
      return;
    }
    try {
      const saved = window.sessionStorage.getItem(storageKey) || '';
      if (saved) setStoredKey(saved);
    } catch { /* ignore */ }
  }, [id, queryKey]);
  const selfKey = queryKey || storedKey;
  const [entry, setEntry] = useState(null);
  const [position, setPosition] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [actionBusy, setActionBusy] = useState('');
  const [notice, setNotice] = useState(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [nowMs] = useClientNow({ asNumber: true, intervalMs: 1000 });
  const pendingAction = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [passOpen, setPassOpen] = useState(false);
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const [reliability, setReliability] = useState(null);
  const [lang, setLang] = useState('en');
  const [i18nTranslate, setI18nTranslate] = useState(null);
  const i18nRef = useRef(null);
  const prevStatusRef = useRef(null);
  const statusRead = useRef(0);
  const ackSentForCallRef = useRef('');

  const t = useCallback((activeLang, key, fallback) => {
    if (activeLang && activeLang !== 'en' && typeof i18nTranslate === 'function') {
      return i18nTranslate(activeLang, key, fallback);
    }
    if (Object.prototype.hasOwnProperty.call(EN_TEXT_OVERRIDES, key)) {
      return EN_TEXT_OVERRIDES[key];
    }
    return fallback !== undefined ? fallback : key;
  }, [i18nTranslate]);

  const queryLang = typeof router.query?.lang === 'string' ? router.query.lang.trim().toLowerCase() : '';
  useEffect(() => {
    if (queryLang && SUPPORTED_LANGS.includes(queryLang)) {
      setLang(writeStoredLang(queryLang));
      return;
    }
    if (typeof window !== 'undefined') {
      try {
        const urlLang = new URLSearchParams(window.location.search).get('lang');
        if (urlLang && SUPPORTED_LANGS.includes(urlLang.trim().toLowerCase())) {
          setLang(writeStoredLang(urlLang.trim().toLowerCase()));
          return;
        }
      } catch { /* ignore */ }
    }
    setLang(readStoredLang());
  }, [queryLang]);

  useEffect(() => {
    if (lang === 'en' || i18nRef.current) return undefined;
    let alive = true;
    import('../../../../src/lib/commander/i18n')
      .then((mod) => {
        if (!alive || typeof mod?.t !== 'function') return;
        i18nRef.current = mod.t;
        setI18nTranslate(() => mod.t);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [lang]);

  const handleLangChange = (nextLang) => {
    setLang(writeStoredLang(nextLang));
  };

  const fetchStatus = useCallback(async (signal) => {
    if (!mounted.current || !router.isReady || !id) return;
    const request = ++statusRead.current;
    const isCurrent = () => mounted.current && request === statusRead.current && !signal?.aborted;
    try {
      // Public player page: use plain fetch with optional player Bearer token (never commanderFetch)
      const headers = {};
      const token = readPlayerToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      // The link's own key: the route sends the full name only to its holder.
      if (selfKey) headers['x-waitlist-key'] = selfKey;
      const fetchOpts = { headers };
      if (signal && typeof signal === 'object' && 'aborted' in signal) {
        fetchOpts.signal = signal;
      }

      const res = await fetch(`/api/commander/waitlist/${id}`, fetchOpts);
      const json = (await readJson(res)) || {};
      if (!isCurrent()) return;
      if (!res.ok || !json.success) {
        setError(extractErr(json, res.status === 404 ? 'Entry Not Found' : 'Failed To Load Status'));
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
              body: `${formatGameHeader(nextEntry.game_type, nextEntry.stakes, nextEntry.game_title)} · ${callDestination(nextEntry, readStoredLang(), i18nRef.current)}`
            });
          }
        } catch { /* notification unsupported */ }
      }
      prevStatusRef.current = nextEntry.status || null;
    } catch (err) {
      if (isCurrent() && err?.name !== 'AbortError') {
        setError('Failed To Load Status');
      }
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [router.isReady, id, selfKey]);

  useEffect(() => {
    if (!router.isReady || !id) return;
    const ctrl = new AbortController();
    setEntry(null);
    setPosition(null);
    setError(null);
    setLoading(true);
    prevStatusRef.current = null;
    fetchStatus(ctrl.signal);
    const poll = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      fetchStatus(ctrl.signal);
    }, 15000);
    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        fetchStatus(ctrl.signal);
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    return () => {
      statusRead.current++;
      ctrl.abort();
      clearInterval(poll);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [router.isReady, id, fetchStatus]);

  // Check existing Notification permission on client mount
  useEffect(() => {
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      setAlertsEnabled(true);
    }
  }, []);

  // Automatically post authenticated seat-call acknowledgment once per call cycle so Brush Desk lights up "Push Seen" and cancels 45s SMS failover
  useEffect(() => {
    const isCalledActive = entry?.status === 'called' && !(nowMs && deadlineElapsed(entry, nowMs));
    if (!isCalledActive || entry?.webpush_ack_at || !id || !entry?.venue_id) return undefined;
    const token = getToken() || readPlayerToken();
    if (!token) return undefined;
    const callCycleKey = `${id}:${entry.call_count || 1}:${entry.last_called_at || ''}`;
    if (ackSentForCallRef.current === callCycleKey) return undefined;
    ackSentForCallRef.current = callCycleKey;

    let cancelled = false;
    fetch('/api/commander/waitlist/ack-call', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        waitlist_id: id,
        venue_id: entry.venue_id,
      }),
    })
      .then((res) => (res.ok ? res.json().catch(() => null) : null))
      .then((json) => {
        if (cancelled || !mounted.current || !json?.success) return;
        const ackAt = apiData(json)?.webpush_ack_at || new Date().toISOString();
        setEntry((prev) => (prev ? { ...prev, webpush_ack_at: ackAt, sms_failover_due_at: null } : prev));
      })
      .catch(() => {
        if (!cancelled && ackSentForCallRef.current === callCycleKey) {
          ackSentForCallRef.current = '';
        }
      });

    return () => {
      cancelled = true;
    };
  }, [id, entry, nowMs]);


  // Supabase Realtime - instant updates when waitlist entry changes (dynamically loaded post-mount)
  const [supabase, setSupabase] = useState(null);
  const channelRef = useRef(null);
  const reconnectsRef = useRef(0);
  const alertsBusyRef = useRef(false);

  useEffect(() => {
    let alive = true;
    import('../../../../src/lib/supabase')
      .then((mod) => {
        if (alive && mod?.supabase) setSupabase(mod.supabase);
      })
      .catch(() => { /* realtime optional; 15s poll remains active */ });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!supabase || !router.isReady || !id) return;
    const MAX_RECONNECT = 3;
    let alive = true;
    let reconnectTimer = null;

    function connectChannel() {
      if (!alive) return;
      if (channelRef.current) {
        try { supabase.removeChannel(channelRef.current); } catch { /* ignore */ }
        channelRef.current = null;
      }
      const channel = supabase
        .channel(`waitlist-status-${id}-${Date.now()}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'commander_waitlist', filter: `id=eq.${id}` }, () => fetchStatus())
        .subscribe((status) => {
          if (!alive) return;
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
      alive = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (channelRef.current) {
        try { supabase.removeChannel(channelRef.current); } catch { /* ignore */ }
        channelRef.current = null;
      }
    };
  }, [supabase, router.isReady, id, fetchStatus]);

  const handleEnableAlerts = async () => {
    if (alertsBusyRef.current) return;
    alertsBusyRef.current = true;
    try {
      const { subscribeToCommanderPush } = await import('../../../../src/lib/commander/webPushClient');
      const result = await subscribeToCommanderPush({
        venueId: entry?.venue_id,
        scope: 'waitlist',
        waitlistEntryId: id,
        waitlistCapability: selfKey,
      });
      if (!mounted.current) return;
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
    } catch {
      if (mounted.current) {
        setNotice({ type: 'info', text: 'Unable To Enable Alerts On This Device.' });
      }
    } finally {
      alertsBusyRef.current = false;
    }
  };

  const runAction = async (name, perform) => {
    if (!entry?.venue_id || !id || pendingAction.current) return;
    pendingAction.current = true;
    setActionBusy(name);
    setNotice(null);
    try {
      await perform();
    } catch {
      if (mounted.current) setNotice({ type: 'error', text: 'Connection Error. Check Your Status Before Trying Again.' });
    } finally {
      pendingAction.current = false;
      if (mounted.current) setActionBusy('');
    }
  };

  const postAction = async (url, body, method = 'POST') => {
    const headers = { 'Content-Type': 'application/json' };
    const token = readPlayerToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(url, { method, headers, body: JSON.stringify({ ...body, k: selfKey }) });
    const json = await res.json().catch(() => ({}));
    if (!mounted.current) return null;
    if (!res.ok || json.success !== true) {
      setNotice({ type: 'error', text: extractErr(json, 'Could Not Confirm This Action. Please Check With The Desk.') });
      if (res.status === 409) await fetchStatus();
      return null;
    }
    return apiData(json);
  };

  const handleOnMyWay = () => runAction('on_my_way', async () => {
    const result = await postAction('/api/commander/waitlist/checkin', {
      venue_id: entry.venue_id, waitlist_id: id, action: 'extend',
    });
    if (!result) return;
    if (result.reliability) setReliability(result.reliability);
    if (result.arrival_extension_used === true || result.call_expires_at || result.hold_expires_at) {
      setNotice({ type: 'success', text: 'Arrival Extension Recorded By The Desk.' });
    } else {
      setNotice({ type: 'error', text: 'Extension Could Not Be Confirmed. Please Check With The Desk.' });
    }
    await fetchStatus();
  });

  const handlePassStayOnList = () => runAction('pass', async () => {
    const result = await postAction(`/api/commander/waitlist/${id}/self-action`, {
      venue_id: entry.venue_id, action: 'pass', last_called_at: entry.last_called_at || entry.last_called || null,
    });
    if (!result) return;
    if (result.status === 'waiting') {
      setNotice({ type: 'success', text: 'Seat Passed - You Remain Active On The Waitlist For The Next Opening.' });
    } else {
      setNotice({ type: 'error', text: 'Pass Could Not Be Confirmed. Please Check With The Desk.' });
    }
    await fetchStatus();
  });

  const handleImHere = () => runAction('arrive', async () => {
    const coords = navigator.geolocation ? await new Promise(resolve => {
      navigator.geolocation.getCurrentPosition(
        pos => resolve({ latitude: pos.coords.latitude, longitude: pos.coords.longitude }),
        () => resolve(null),
        { enableHighAccuracy: true, timeout: 6000, maximumAge: 30000 },
      );
    }) : null;
    if (!mounted.current) return;
    if (!coords) {
      setNotice({ type: 'error', text: 'Allow Location Access Or Check In With The Front Desk.' });
      return;
    }
    const result = await postAction('/api/commander/waitlist/checkin', {
      venue_id: entry.venue_id, waitlist_id: id, action: 'checkin', ...coords,
    });
    if (!result) return;
    if (result.reliability) setReliability(result.reliability);
    setNotice(result.checked_in === true
      ? { type: 'success', text: 'Checked In! The Floor Knows You Have Arrived.' }
      : { type: 'error', text: 'Check-In Could Not Be Confirmed. Please Check With The Desk.' });
    await fetchStatus();
  });

  const handleLeaveWaitlist = () => runAction('leave', async () => {
    const result = await postAction(`/api/commander/waitlist/${id}`, { self_leave: true }, 'DELETE');
    setConfirmLeave(false);
    if (!result) return;
    if (result.removed !== true) {
      setNotice({ type: 'error', text: 'Removal Could Not Be Confirmed. Please Check With The Desk.' });
      await fetchStatus();
      return;
    }
    statusRead.current++;
    setEntry(prev => prev ? { ...prev, status: 'removed' } : prev);
    setNotice({ type: 'success', text: 'You Have Been Removed From The Waitlist.' });
  });

  if (loading) return (
    <>
      <Head>
        <meta name="referrer" content="no-referrer" />
        <meta name="robots" content="noindex, nofollow" />
      </Head>
      <main className="min-h-screen bg-[#040D18] flex items-center justify-center">
        <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
      </main>
    </>
  );

  if (error) return (
    <>
      <Head>
        <meta name="referrer" content="no-referrer" />
        <meta name="robots" content="noindex, nofollow" />
      </Head>
      <main className="min-h-screen bg-[#040D18] flex items-center justify-center p-6">
        <div className="text-center max-w-sm">
          <XCircle className="w-16 h-16 text-red-400 mx-auto mb-4" />
          <h2 className="text-xl font-bold text-white mb-2">{error}</h2>
          <p className="text-sm text-[#BDD0E2]">This Link May Have Expired Or Been Removed.</p>
          <SatinButton variant="primary"
            type="button"
            onClick={() => { setLoading(true); setError(null); fetchStatus(); }}
            className="mt-5 px-6 py-3 rounded-xl text-white text-sm font-semibold active:bg-[#07377E] inline-flex items-center gap-2"
          >
            <RefreshCw className="w-4 h-4" /> Try Again
          </SatinButton>
        </div>
      </main>
    </>
  );

  const status = entry?.status;
  const elapsed = nowMs && deadlineElapsed(entry, nowMs);
  const isCalled = status === 'called' && !elapsed;
  const isSeated = status === 'seated';
  const isWaiting = status === 'waiting' && !elapsed;
  const isPassed = status === 'passed' || status === 'removed' || status === 'expired' || status === 'cancelled' || status === 'no_show';
  const callDeadline = Date.parse(entry?.call_expires_at);
  const holdDeadline = Date.parse(entry?.hold_expires_at);
  const remainingSeconds = deadline => nowMs && Number.isFinite(deadline)
    ? Math.max(0, Math.ceil((deadline - nowMs) / 1000)) : null;
  const callRemainingSec = remainingSeconds(callDeadline);
  const holdRemainingSec = remainingSeconds(holdDeadline);
  const canExtend = !entry?.checked_in_at && !entry?.arrival_extension_used && (isCalled ? callRemainingSec > 0 : holdRemainingSec > 0);
  const etaBandLabel = typeof entry?.eta_band?.label === 'string' && entry.eta_band.label.trim()
    ? entry.eta_band.label.trim()
    : null;
  const estWait = typeof entry?.estimated_wait_minutes === 'number' && entry.estimated_wait_minutes > 0
    ? entry.estimated_wait_minutes
    : null;
  const gameHeader = formatGameHeader(entry?.game_type, entry?.stakes, entry?.game_title);
  const liveStack = resolveLiveStack(entry);
  const isTournamentSeat = Boolean(entry?.tournament_id || entry?.tournament_name);
  const passCode = getMemberCardQrPayload(entry);
  const tierLabel = formatTierLabel(entry?.membership_tier);
  const hasActiveHold = isWaiting && !entry?.checked_in_at && holdRemainingSec !== null && holdRemainingSec > 0;

  return (
    <>
      <Head>
        <title>{`Waitlist Status - ${gameHeader} | Club Commander`}</title>
        <meta name="description" content="Live Poker Room Waitlist Position And Seat-Ready Alerts." />
        <meta name="referrer" content="no-referrer" />
        <meta name="robots" content="noindex, nofollow" />
      </Head>
      <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans flex flex-col items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-5">

          {/* Header EN / ES / ZH / VI Language Toggle */}
          <div className="flex justify-end">
            <div
              role="group"
              aria-label="Language Selector"
              className="inline-flex items-center rounded-xl bg-[#0A1829] border border-[#445E77] p-0.5"
            >
              {SUPPORTED_LANGS.map(c => (
                <SatinButton variant={lang === c ? 'primary' : 'secondary'}
                  key={c}
                  type="button"
                  onClick={() => handleLangChange(c)}
                  aria-pressed={lang === c}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold ${
                    lang === c
                      ? 'text-white border border-[#1054AE]'
                      : 'text-[#7F97B0] border border-transparent'
                  }`}
                >
                  {LANG_LABELS[c] || c.toUpperCase()}
                </SatinButton>
              ))}
            </div>
          </div>

          {/* Player Name & Game + Stakes */}
          <div className="text-center">
            <h1 className="text-2xl font-bold text-white">
              {entry?.player_name || entry?.name || 'Player'}
            </h1>
            <p className="text-base font-semibold text-[#F2F7FF] mt-1">{gameHeader}</p>
            <div className="flex flex-wrap items-center justify-center gap-2 mt-2">
              {entry?.checked_in_at && (isWaiting || isCalled) && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/40 text-xs font-semibold text-[#F2F7FF]">
                  <CheckCircle2 className="w-3.5 h-3.5" /> {t(lang, 'checkedInAtRoom', 'Checked In At Room')}
                </span>
              )}
              {hasActiveHold && (isWaiting || isCalled) && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/40 text-xs font-semibold text-[#F2F7FF]">
                  <Navigation className="w-3.5 h-3.5" /> Arrival Hold: {formatCallCountdown(holdRemainingSec)}
                </span>
              )}
              {reliability && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF]">
                  <ShieldCheck className="w-3.5 h-3.5" /> {reliability.label} ({reliability.show_rate_pct}%)
                </span>
              )}
            </div>
          </div>

          {notice && (
            <div role={notice.type === 'error' ? 'alert' : 'status'} className={`rounded-xl p-3.5 text-sm font-medium text-center border ${
              notice.type === 'success'
                ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                : notice.type === 'error'
                  ? 'bg-[#2A0A0A] border-red-500/40 text-red-400'
                  : 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
            }`}>
              {notice.text}
            </div>
          )}

          {Boolean(elapsed) && <p role="status" className="rounded-xl bg-[#0A1829] p-4 text-center">
            {t(lang, 'deadlineEnded', 'Your Deadline Has Passed. Check With The Desk.')}
          </p>}

          {/* CALLED - Urgent Notification With Live Countdown */}
          {isCalled && (
            <section aria-labelledby="seat-ready-title" className="cmd-panel p-6 text-center">
              <Bell className="w-12 h-12 text-[#F2F7FF] mx-auto mb-3 motion-safe:animate-bounce" />
              <h2 id="seat-ready-title" className="text-2xl font-bold text-white mb-2">{t(lang, 'seatReady', 'Your Seat Is Ready!')}</h2>
              <p className="text-white/90 text-sm">{callDestination(entry, lang, t)}</p>
              <div className="cmd-device-band mt-4 py-3 px-4 rounded-xl bg-[#040D18] inline-block">
                <p className="text-xs text-white/80 uppercase tracking-wider">{t(lang, 'timeToRespond', 'Time To Respond')}</p>
                <p className="text-4xl font-mono font-bold text-white tabular-nums mt-0.5">
                  {formatCallCountdown(callRemainingSec)}
                </p>
              </div>
              {Number.isFinite(callDeadline) && <p className="text-white/75 text-xs mt-3">
                {t(lang, 'respondBy', 'Respond By')} <time dateTime={entry.call_expires_at}>{showVenueTime(entry.call_expires_at, entry.venue_time_zone, lang)}</time>
              </p>}
            </section>
          )}

          {/* SEATED - Done */}
          {isSeated && (
            <div className="cmd-panel p-6 text-center">
              <CheckCircle2 className="w-12 h-12 text-[#F2F7FF] mx-auto mb-3" />
              <h2 className="text-2xl font-bold text-white">{t(lang, 'seatedTitle', 'Seated')}</h2>
              <p className="text-[#BDD0E2] mt-1">{t(lang, 'enjoyYourGame', 'You Have Been Seated. Enjoy Your Game!')}</p>
              {entry?.table_number && (
                <p className="text-lg font-bold text-[#F2F7FF] mt-3">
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
                <p className="text-7xl font-bold text-[#F2F7FF] tabular-nums">{position || '-'}</p>
                <p className="text-sm text-[#BDD0E2] mt-2">
                  {position === 1
                    ? t(lang, 'youAreNext', 'You Are Next!')
                    : position
                      ? `${position - 1} ${t(lang, 'aheadOfYou', 'Ahead Of You')}`
                      : t(lang, 'calculating', 'Calculating...')}
                </p>
                {!entry.checked_in_at && Number.isFinite(holdDeadline) ? (
                  <p className="mt-3 text-sm font-semibold text-[#F2F7FF]">
                    {t(lang, 'checkInAtDeskBy', 'Check In At The Desk By')} <time dateTime={entry.hold_expires_at}>{showVenueTime(entry.hold_expires_at, entry.venue_time_zone, lang)}</time>
                  </p>
                ) : (
                  <p className="mt-3 text-sm text-[#BDD0E2]">{t(lang, 'watchForSeatCall', 'Watch This Page For Your Seat Call')}</p>
                )}
              </div>

              {(etaBandLabel || estWait) && (
                <div className="cmd-panel p-4 flex items-center gap-3" data-testid="waitlist-status-eta-band">
                  <Clock className="w-6 h-6 text-[#F2F7FF] flex-shrink-0" />
                  <div>
                    <p className="text-base font-semibold text-white">
                      {etaBandLabel || `~${estWait} Min`} · {t(lang, 'estimatedWait', 'Estimated Wait')}
                    </p>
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
                  <SatinButton variant="primary"
                    type="button"
                    onClick={handleEnableAlerts}
                    className="px-3 py-2 rounded-lg border border-[#445E77] text-xs font-semibold text-[#F2F7FF] active:bg-[#07377E] flex items-center gap-1.5"
                  >
                    <Bell className="w-3.5 h-3.5" /> {t(lang, 'alertMe', 'Alert Me')}
                  </SatinButton>
                )}
              </div>
            </>
          )}

          {/* Self-Service Player Companion Actions (While Waiting Or Called) */}
          {(isWaiting || isCalled) && (
            <div className="space-y-2.5">
              {selfKey && <div className="grid grid-cols-2 gap-2.5">
                <SatinButton variant="primary"
                  type="button"
                  onClick={handleOnMyWay}
                  disabled={actionBusy !== '' || !canExtend}
                  className={`py-3 px-3 rounded-xl text-xs font-bold flex flex-col items-center justify-center gap-1.5 border transition-colors disabled:opacity-50 ${
                    hasActiveHold
                      ? 'border-[#1054AE] text-[#F2F7FF]'
                      : 'hover:bg-[#0C55C0] border-[#1054AE]/40 text-white'
                  }`}
                >
                  {actionBusy === 'on_my_way' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Navigation className="w-4 h-4" />
                  )}
                  <span>{entry.arrival_extension_used ? 'Extension Used' : 'On My Way (+15m)'}</span>
                </SatinButton>

                {isCalled && <SatinButton variant="secondary"
                  type="button"
                  onClick={handlePassStayOnList}
                  disabled={actionBusy !== ''}
                  className="py-3 px-3 rounded-xl text-xs font-bold flex flex-col items-center justify-center gap-1.5 border disabled:opacity-50 hover:bg-[#132A42] border-[#445E77] text-[#F2F7FF]"
                >
                  {actionBusy === 'pass' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <SkipForward className="w-4 h-4 text-[#F2F7FF]" />
                  )}
                  <span>Pass / Stay On List</span>
                </SatinButton>}
              </div>}

              {selfKey && !entry?.checked_in_at && entry?.gps_checkin_available === false && (
                <p className="text-sm font-semibold text-center text-[#F2F7FF]">{t(lang, 'checkInAtFrontDesk', 'Check In With The Front Desk When You Arrive')}</p>
              )}
              {selfKey && !entry?.checked_in_at && entry?.gps_checkin_available !== false && (
                <SatinButton variant="primary"
                  type="button"
                  onClick={handleImHere}
                  disabled={actionBusy !== ''}
                  className="w-full py-3.5 rounded-xl text-white text-base font-semibold active:bg-[#07377E] disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {actionBusy === 'arrive' ? <Loader2 className="w-5 h-5 animate-spin" /> : <UserCheck className="w-5 h-5" />}
                  {t(lang, 'imHereCheckIn', "I'm Here - Check In")}
                </SatinButton>
              )}

              {(entry?.player_id || (selfKey && entry?.can_self_leave !== false)) && (!confirmLeave ? (
                <SatinButton variant="secondary"
                  type="button"
                  onClick={() => setConfirmLeave(true)}
                  disabled={actionBusy !== ''}
                  className="w-full py-3 rounded-xl border border-red-500/40 text-red-400 text-sm font-semibold active:bg-[#2A0A0A] disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  <LogOut className="w-4 h-4" /> {t(lang, 'leaveWaitlist', 'Leave Waitlist')}
                </SatinButton>
              ) : (
                <div className="bg-[#0A1829] border border-red-500/50 rounded-xl p-4 space-y-3">
                  <p className="text-sm text-white font-semibold text-center">Remove Yourself From {gameHeader}?</p>
                  <div className="flex gap-2.5">
                    <SatinButton variant="primary"
                      type="button"
                      onClick={() => setConfirmLeave(false)}
                      disabled={actionBusy !== ''}
                      className="flex-1 py-2.5 rounded-lg text-[#F2F7FF] text-sm font-semibold active:bg-[#07377E]"
                    >
                      {t(lang, 'keepMySpot', 'Keep My Spot')}
                    </SatinButton>
                    <SatinButton variant="danger"
                      type="button"
                      onClick={handleLeaveWaitlist}
                      disabled={actionBusy === 'leave'}
                      className="flex-1 py-2.5 rounded-lg border border-red-500/60 text-red-400 text-sm font-semibold active:bg-red-950 disabled:opacity-50 flex items-center justify-center gap-1.5"
                    >
                      {actionBusy === 'leave' ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                      {t(lang, 'confirmLeave', 'Confirm Leave')}
                    </SatinButton>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* My Live Stack & Seat Companion Card */}
          <section className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4 text-[#F2F7FF]" />
                <h2 className="text-sm font-bold text-white">My Live Stack &amp; Seat</h2>
              </div>
              <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold border ${
                isSeated
                  ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                  : isCalled
                    ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                    : 'bg-[#132A42] border-[#445E77] text-[#F2F7FF]'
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
                <p className="text-sm font-bold text-[#F2F7FF] mt-0.5 flex items-center gap-1">
                  <Coins className="w-3.5 h-3.5 text-[#F2F7FF] shrink-0" />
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
          {passCode && <section className="bg-[#0A1829] border border-[#445E77] rounded-2xl overflow-hidden">
            <button
              type="button"
              onClick={() => setPassOpen((prev) => !prev)}
              aria-expanded={passOpen}
              className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-[#0D192E] transition-colors"
            >
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-lg bg-[#0C55C0]/20 border border-[#1054AE]/30 flex items-center justify-center shrink-0">
                  <QrCode className="w-4 h-4 text-[#F2F7FF]" />
                </div>
                <div>
                  <p className="text-sm font-bold text-white">Digital Membership Pass</p>
                  <p className="text-xs text-[#BDD0E2]">Scannable Desk &amp; Kiosk Code</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-0.5 rounded-full bg-[#132A42] border border-[#1054AE]/50 text-xs font-semibold text-[#F2F7FF]">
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
                  <WaitlistQr target={passCode} />
                  <p className="font-mono text-sm font-bold tracking-widest text-[#040D18] mt-1.5">
                    {passCode}
                  </p>
                </div>

                <div className="flex items-center justify-between text-xs px-1">
                  <span className="text-[#BDD0E2] flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-[#F2F7FF]" />
                    {entry?.player_name || 'Guest Player'}
                  </span>
                  <span className="text-[#F2F7FF] font-semibold">{tierLabel}</span>
                </div>
                <p className="text-center text-xs text-[#7F97B0]">
                  Show This Pass Code At The Front Desk Or Check-In Kiosk.
                </p>
              </div>
            )}
          </section>}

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

          {/* Active Room Free Roll Ticker */}
          {entry?.venue_id && <ActiveFreerollTicker venueId={entry.venue_id} variant="phone" />}

          {/* Player Promos & Comps Portal Link */}
          <Link
            href="/commander/my-promos"
            className="w-full min-h-[44px] px-4 py-3 rounded-2xl bg-[#0A1829] border border-[#445E77] hover:border-[#1054AE] flex items-center justify-between gap-3 transition-colors"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Sparkles className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" aria-hidden="true" />
              <span className="text-sm font-semibold text-[#F2F7FF] truncate">My Promos &amp; Comps</span>
            </div>
            <ChevronRight className="w-4 h-4 text-[#BDD0E2] flex-shrink-0" aria-hidden="true" />
          </Link>

          {/* Join Time */}
          {entry?.created_at && (
            <p className="text-center text-xs text-[#BDD0E2]">
              Joined At {showVenueTime(entry.created_at, entry.venue_time_zone, lang)}
            </p>
          )}

          <div className="text-center">
            <p className="text-[#A9BDD1] text-xs tracking-wider">Powered By Smarter.Poker</p>
          </div>
        </div>
      </main>
    </>
  );
}
