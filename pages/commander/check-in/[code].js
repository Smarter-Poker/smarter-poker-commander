/**
 * Player Mobile Check-In Page
 * /commander/check-in/[code]
 *
 * When a player scans their QR code (CMD-xxxx-xxxxxxxx), this page loads.
 * Shows them:
 * - Venue name & membership status
 * - Time balance & comp balance on their card
 * - Current table session (if seated, including paused/meal_break) with live drift-free countdown
 * - Active waitlist entries with links to live status
 * - Live running cash games with 1-tap mobile waitlist join
 *
 * No login required - QR code IS the authentication.
 * Mobile-optimized, auto-refreshes via Realtime + polling.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import CommanderMetricCard from '../../../src/components/commander/shared/CommanderMetricCard';
import SEOHead from '../../../src/components/seo/SEOHead';
import { Shield, Timer, Loader2, CheckCircle2, XCircle, RefreshCw, Users, DollarSign, Pause, UtensilsCrossed, Clock, ChevronRight, Sparkles, QrCode, Download } from 'lucide-react';
import { qrSymbol } from '../../../src/lib/commander/qrSymbol';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import { getToken, getVenueId } from '../../../src/lib/commander/clientAuth';
import { apiData, asArray } from '../../../src/lib/commander/apiShape';
import { getCommanderLang, setCommanderLang, t as translate } from '../../../src/lib/commander/i18n';
import { SatinButton } from '../../../src/components/commander/shared/Satin';
import { CHECKIN_PAGE_POLL_MS } from '../../../src/lib/requestPace/publicRoomBudget.mjs';

function formatCountdown(seconds) {
  if (seconds === null || seconds === undefined || seconds < 0) return '--:--';
  if (seconds <= 0) return '0:00';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function getTimeColor(seconds, status) {
  if (status === 'paused' || status === 'meal_break') return '#1054AE';
  if (seconds <= 0) return '#EF4444';
  if (seconds <= 300) return '#EF4444';
  if (seconds <= 900) return '#1054AE';
  return '#1054AE';
}

function formatGameLabel(gameType, stakes) {
  const g = String(gameType || 'NLH').toUpperCase();
  const s = String(stakes || '').trim();
  const formattedStakes = s && !s.includes('$') && s.includes('/')
    ? s.split('/').map(p => `$${p.trim()}`).join('/')
    : s;
  return formattedStakes ? `${formattedStakes} ${g}` : g;
}

function extractErrorMsg(json, fallback) {
  const e = json?.error;
  if (!e) return json?.message || fallback;
  if (typeof e === 'string') return e;
  return e.message || fallback;
}

const TIER_LABELS = {
  daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly',
  standard: 'Standard', gold: 'Gold', platinum: 'Platinum', vip: 'VIP',
};
const TIER_COLORS = {
  daily: '#1054AE', weekly: '#1054AE', monthly: '#1054AE', yearly: '#1054AE',
  standard: '#BDD0E2', gold: '#1054AE', platinum: '#A9BDD1', vip: '#1054AE',
};

export default function PlayerCheckIn() {
  const router = useRouter();
  const rawRouteCode = typeof router.query.code === 'string' ? router.query.code.trim() : '';
  const [storedCardCode, setStoredCardCode] = useState('');
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const storageKey = 'commander_checkin_card_code';
    if (rawRouteCode && rawRouteCode !== 'pass') {
      setStoredCardCode(rawRouteCode);
      try { window.sessionStorage.setItem(storageKey, rawRouteCode); } catch { /* ignore */ }
    } else {
      try {
        const saved = window.sessionStorage.getItem(storageKey) || '';
        if (saved) setStoredCardCode(saved);
      } catch { /* ignore */ }
    }
    // L-04: Token hygiene — scrub query capability tokens & sensitive card QR code from address bar
    if (window.history?.replaceState && (rawRouteCode || window.location.search)) {
      try {
        const cleanUrl = new URL(window.location.href);
        for (const sensitiveParam of ['k', 'token', 't', 'key', 'auth']) {
          cleanUrl.searchParams.delete(sensitiveParam);
        }
        const safePath = rawRouteCode && rawRouteCode !== 'pass'
          ? '/commander/check-in/pass'
          : cleanUrl.pathname;
        const nextHref = `${safePath}${cleanUrl.search}${cleanUrl.hash}`;
        if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== nextHref) {
          window.history.replaceState(window.history.state, '', nextHref);
        }
      } catch { /* ignore history API errors */ }
    }
  }, [rawRouteCode]);
  const code = (rawRouteCode && rawRouteCode !== 'pass' ? rawRouteCode : '') || storedCardCode;
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [member, setMember] = useState(null);
  const [membershipActive, setMembershipActive] = useState(false);
  const [timeBalance, setTimeBalance] = useState(0);
  const [compBalance, setCompBalance] = useState(0);
  const [playRewards, setPlayRewards] = useState(null);
  const [dismissedMilestoneId, setDismissedMilestoneId] = useState(null);
  const [mobilePassQr, setMobilePassQr] = useState(null);
  const [activeSession, setActiveSession] = useState(null);
  const [venue, setVenue] = useState(null);
  const [activeGames, setActiveGames] = useState([]);
  const [waitlistEntries, setWaitlistEntries] = useState([]);
  const [resolvedVenueId, setResolvedVenueId] = useState(() => getVenueId());
  const [joiningGameId, setJoiningGameId] = useState(null);
  const [joinNotice, setJoinNotice] = useState(null);
  const [lang, setLang] = useState('en');
  const [limitedView, setLimitedView] = useState(false);

  useEffect(() => {
    setLang(getCommanderLang());
  }, []);

  const handleLangChange = (nextLang) => {
    setLang(setCommanderLang(nextLang));
  };

  // Monotonic anchor for drift-free local countdown
  const sessionAnchorRef = useRef({ remaining: null, at: 0, status: 'active' });
  const [displaySeconds, setDisplaySeconds] = useState(null);

  const fetchMember = useCallback(async (signal, isManual = false) => {
    if (!router.isReady || !code) return;
    if (isManual) setRefreshing(true);
    try {
      // Public self-check-in endpoint with plain fetch (never commanderFetch on player pages)
      const fetchOpts = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code })
      };
      // A signed-in member proves the card is theirs, which unlocks balances
      // and waitlist links; the card alone shows status only.
      const sessionToken = getToken();
      if (sessionToken) fetchOpts.headers.Authorization = `Bearer ${sessionToken}`;
      if (signal && typeof signal === 'object' && 'aborted' in signal) {
        fetchOpts.signal = signal;
      }
      const res = await fetch('/api/commander/checkin/self', fetchOpts);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setError(extractErrorMsg(json, 'Member Not Found'));
        setLoading(false);
        setRefreshing(false);
        return;
      }

      const d = apiData(json);
      setError(null);
      setMember(d.member || null);
      setMembershipActive(!!d.membership_active);
      setLimitedView(!!d.limited);
      setTimeBalance(Number(d.time_balance_minutes) || 0);
      setCompBalance(Number(d.comp_balance) || 0);
      setPlayRewards(d.play_rewards && typeof d.play_rewards === 'object' ? d.play_rewards : null);
      setMobilePassQr(d.mobile_pass_qr && typeof d.mobile_pass_qr === 'object' ? d.mobile_pass_qr : null);
      const seated = d.already_seated || null;
      setActiveSession(seated);
      if (seated && typeof seated.time_remaining === 'number') {
        sessionAnchorRef.current = {
          remaining: seated.time_remaining,
          at: Date.now(),
          status: seated.status || 'active'
        };
        setDisplaySeconds(seated.time_remaining);
      } else {
        sessionAnchorRef.current = { remaining: null, at: 0, status: 'active' };
        setDisplaySeconds(null);
      }
      setVenue(d.venue || null);
      if (d.venue?.id) setResolvedVenueId(d.venue.id);
      setActiveGames(asArray(d.active_games));
      setWaitlistEntries(asArray(d.waitlist_entries));
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setError('Failed To Load Member Data');
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [router.isReady, code]);

  useEffect(() => {
    if (!router.isReady || !code) return;
    const ctrl = new AbortController();
    fetchMember(ctrl.signal);
    const poll = setInterval(() => fetchMember(ctrl.signal), CHECKIN_PAGE_POLL_MS);
    // Refresh immediately when player unlocks/wakes their phone so an expired CMDV2 pass
    // never stays on screen for up to 30 seconds after mobile Safari suspends timers.
    const onWake = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      fetchMember(ctrl.signal);
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onWake);
    if (typeof window !== 'undefined') window.addEventListener('focus', onWake);
    return () => {
      ctrl.abort();
      clearInterval(poll);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onWake);
      if (typeof window !== 'undefined') window.removeEventListener('focus', onWake);
    };
  }, [router.isReady, code, fetchMember]);

  // Schedule exact rotation right at the CMDV2 window rollover using server refresh_seconds
  useEffect(() => {
    const refreshSec = Number(mobilePassQr?.refresh_seconds);
    if (!router.isReady || !code || !Number.isFinite(refreshSec) || refreshSec <= 0) return undefined;
    const delayMs = Math.max(5000, Math.min(refreshSec * 1000 + 500, 65000));
    const t = setTimeout(() => { fetchMember(); }, delayMs);
    return () => clearTimeout(t);
  }, [router.isReady, code, mobilePassQr?.token, mobilePassQr?.refresh_seconds, fetchMember]);

  // Commander Data Bus - real-time sync using resolved venueId from API response
  useCommanderSync(resolvedVenueId, () => fetchMember(), { entities: ['members', 'tables', 'waitlist'] });

  // Drift-free local 1s countdown ticker (freezes cleanly when paused or on meal break)
  useEffect(() => {
    if (!activeSession?.session_id) return;
    const isPaused = activeSession.status === 'paused' || activeSession.status === 'meal_break';
    if (isPaused) {
      setDisplaySeconds(sessionAnchorRef.current.remaining);
      return;
    }
    const ticker = setInterval(() => {
      const anchor = sessionAnchorRef.current;
      if (anchor.remaining === null || anchor.remaining === undefined) return;
      const elapsed = Math.floor((Date.now() - anchor.at) / 1000);
      setDisplaySeconds(Math.max(0, anchor.remaining - elapsed));
    }, 1000);
    return () => clearInterval(ticker);
  }, [activeSession?.session_id, activeSession?.status]);

  const handleJoinGame = async (game) => {
    if (!resolvedVenueId || !game) return;
    setJoiningGameId(game.id || `${game.game_type}-${game.stakes}`);
    setJoinNotice(null);
    try {
      const token = getToken();
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;

      const res = await fetch('/api/commander/waitlist/public-join', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          venue_id: resolvedVenueId,
          game_type: game.game_type,
          stakes: game.stakes,
          player_name: member?.first_name || 'Player'
        })
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 401) {
        setJoinNotice({
          type: 'info',
          text: 'Sign In To Smarter.Poker Or Visit The Kiosk To Join This Waitlist.',
          signIn: true
        });
        return;
      }
      if (!res.ok || !json.success) {
        setJoinNotice({
          type: 'error',
          text: extractErrorMsg(json, 'Could Not Join Waitlist')
        });
        return;
      }
      const created = apiData(json);
      const entryId = created.entry?.id || created.id;
      if (entryId) {
        const statusToken = created.status_token || null;
        router.push(`/commander/waitlist/status/${entryId}${statusToken ? `?k=${statusToken}` : ''}`);
      } else {
        setJoinNotice({ type: 'success', text: `Joined ${formatGameLabel(game.game_type, game.stakes)} Waitlist!` });
        fetchMember();
      }
    } catch {
      setJoinNotice({ type: 'error', text: 'Connection Error. Please Try Again.' });
    } finally {
      setJoiningGameId(null);
    }
  };

  if (loading) return (
    <>
      <Head>
        <meta name="referrer" content="no-referrer" />
        <meta name="robots" content="noindex, nofollow" />
      </Head>
      <main className="min-h-screen bg-[#040D18] flex items-center justify-center">
        <div className="text-center">
          <Loader2 className="w-10 h-10 text-[#F2F7FF] animate-spin mx-auto mb-4" />
          <p className="text-[#BDD0E2] text-sm">Loading Your Account...</p>
        </div>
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
          <XCircle className="w-16 h-16 text-[#EF4444] mx-auto mb-4" />
          <h2 className="text-xl font-bold text-white mb-2">Check-In Unavailable</h2>
          <p className="text-[#BDD0E2]">{error}</p>
          <p className="text-sm text-[#BDD0E2] mt-4">Show This Screen To Staff For Help.</p>
          <SatinButton variant="primary"
            type="button"
            onClick={() => fetchMember(undefined, true)}
            className="mt-5 px-6 py-3 rounded-xl text-white text-sm font-semibold active:bg-[#0A4AA8] inline-flex items-center gap-2"
          >
            <RefreshCw className="w-4 h-4" /> Try Again
          </SatinButton>
        </div>
      </main>
    </>
  );

  const rawTierKey = String(member?.membership_tier || 'standard').toLowerCase();
  const tierColor = TIER_COLORS[rawTierKey] || '#BDD0E2';
  const tierLabel = TIER_LABELS[rawTierKey] || 'Standard';
  const t = displaySeconds !== null ? displaySeconds : activeSession?.time_remaining;
  const sessionStatus = activeSession?.status || 'active';
  const isPaused = sessionStatus === 'paused';
  const isMealBreak = sessionStatus === 'meal_break';
  const sessionColor = getTimeColor(t, sessionStatus);

  // Deduplicate active games by game_type + stakes for clean waitlist joining
  const uniqueGames = [];
  const seenGames = new Set();
  for (const g of activeGames) {
    const key = `${String(g.game_type || '').toLowerCase()}|${String(g.stakes || '').replace(/\$/g, '').replace(/\s+/g, '')}`;
    if (!seenGames.has(key)) {
      seenGames.add(key);
      uniqueGames.push(g);
    }
  }

  return (
    <>
      <Head>
        <meta name="referrer" content="no-referrer" />
      </Head>
      <SEOHead
        title={venue?.name ? `${venue.name} Check-In | Club Commander` : 'Player Check-In | Club Commander'}
        description="Club Commander Self-Service Player Check-In And Live Time Balance."
        noindex={true}
      />
      <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans p-4 pb-12 max-w-md mx-auto">

        {/* Top Venue & Refresh Bar */}
        <div className="flex items-center justify-between gap-2 mb-4 pt-1">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#F2F7FF] truncate">
              {venue?.name || 'Poker Room'}
            </p>
            <h1 className="text-2xl font-bold text-white truncate">
              {member?.first_name || 'Member'}
            </h1>
            <div className="flex items-center gap-2 mt-0.5 flex-wrap">
              <div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: tierColor }} />
              <span className="text-sm font-medium" style={{ color: tierColor }}>{tierLabel} Member</span>
              {playRewards?.configured !== false && playRewards?.enabled && (
                <span className="text-xs font-semibold text-[#F2F7FF]">
                  · {playRewards.tier_label || playRewards.tier} Rewards ({Math.floor(playRewards.points || 0).toLocaleString()} Pts)
                </span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            <div
              role="group"
              aria-label="Language Selector"
              className="inline-flex items-center rounded-xl bg-[#0A1829] border border-[#445E77] p-0.5"
            >
              {['en', 'es'].map(c => (
                <SatinButton variant={lang === c ? 'primary' : 'secondary'}
                  key={c}
                  type="button"
                  onClick={() => handleLangChange(c)}
                  aria-pressed={lang === c}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-bold ${
                    lang === c
                      ? 'text-white border border-[#1054AE]'
                      : 'text-[#9FB3C8] border border-transparent'
                  }`}
                >
                  {c.toUpperCase()}
                </SatinButton>
              ))}
            </div>
            <SatinButton variant="secondary"
              type="button"
              onClick={() => fetchMember(undefined, true)}
              disabled={refreshing}
              aria-label="Refresh Account"
              className="w-11 h-11 rounded-xl border border-[#445E77] flex items-center justify-center active:bg-[#132A42] flex-shrink-0"
            >
              <RefreshCw className={`w-5 h-5 text-[#F2F7FF] ${refreshing ? 'animate-spin' : ''}`} />
            </SatinButton>
          </div>
        </div>

        {/* Tier-Up Milestone Celebration Banner */}
        {playRewards?.configured && playRewards?.enabled && playRewards?.recent_tier_up && dismissedMilestoneId !== playRewards.recent_tier_up.id && (
          <div
            role="status"
            data-testid="checkin-tier-up-banner"
            className="rounded-2xl p-4 mb-3 border border-[#1054AE] bg-[#1054AE]/20"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <Sparkles className="w-6 h-6 text-[#F2F7FF] shrink-0 mt-0.5" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-xs font-bold uppercase tracking-wider text-[#BDD0E2]">
                    {playRewards.program_name || 'Earned Venue Rewards'} Milestone
                  </p>
                  <p className="text-base font-bold text-white mt-0.5">
                    Congratulations! You Reached {playRewards.recent_tier_up.new_tier_label || playRewards.tier_label}
                  </p>
                  {playRewards.tier_perk && (
                    <p className="text-xs text-[#DCE8F5] mt-1">
                      Unlocked Perk: {playRewards.tier_perk}
                    </p>
                  )}
                </div>
              </div>
              <SatinButton
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setDismissedMilestoneId(playRewards.recent_tier_up.id)}
                className="text-xs px-2.5 py-1 shrink-0"
              >
                Dismiss
              </SatinButton>
            </div>
          </div>
        )}

        {/* Membership Status */}
        <div className={`rounded-2xl p-4 mb-3 border ${membershipActive
          ? 'bg-[#1054AE]/10 border-[#1054AE]/30'
          : 'bg-[#EF4444]/10 border-[#EF4444]/30'
          }`}>
          <div className="flex items-center gap-3">
            <Shield className="w-6 h-6 flex-shrink-0" style={{ color: membershipActive ? '#F2F7FF' : '#EF4444' }} />
            <div>
              <p className="text-base font-semibold" style={{ color: membershipActive ? '#F2F7FF' : '#EF4444' }}>
                {membershipActive
                  ? translate(lang, 'membershipActive', 'Membership Active')
                  : translate(lang, 'membershipInactive', 'Membership Inactive')}
              </p>
              {!membershipActive && (
                <p className="text-xs text-[#EF4444]">{translate(lang, 'seeFrontDeskRenew', 'See Front Desk To Renew')}</p>
              )}
            </div>
          </div>
        </div>

        {/* Live Rotating Digital Member Pass QR (Anti-Screenshot Protected) */}
        {(() => {
          const qrPayload = mobilePassQr?.token || (typeof code === 'string' ? code : '');
          if (!qrPayload) return null;
          const sym = qrSymbol(qrPayload, { quietZone: 2 });
          const isRotating = Boolean(mobilePassQr?.token);
          const handleDownloadPassPng = () => {
            try {
              const canvas = document.createElement('canvas');
              canvas.width = 640;
              canvas.height = 400;
              const ctx = canvas.getContext('2d');
              if (!ctx) return;
              ctx.fillStyle = '#040D18';
              ctx.fillRect(0, 0, 640, 400);
              ctx.strokeStyle = '#1054AE';
              ctx.lineWidth = 4;
              ctx.strokeRect(12, 12, 616, 376);
              ctx.fillStyle = '#F2F7FF';
              ctx.font = 'bold 26px -apple-system, BlinkMacSystemFont, sans-serif';
              ctx.fillText(String(venue?.name || 'Club Commander').slice(0, 32), 36, 62);
              ctx.fillStyle = '#BDD0E2';
              ctx.font = '600 18px -apple-system, BlinkMacSystemFont, sans-serif';
              ctx.fillText(String(member?.first_name || 'Club Member').slice(0, 32), 36, 98);
              ctx.fillStyle = '#9FB3C8';
              ctx.font = '500 14px monospace';
              ctx.fillText(`Tier: ${String(member?.membership_tier || 'Standard').toUpperCase()}`, 36, 128);
              if (playRewards?.configured !== false && playRewards?.enabled && playRewards?.tier_label) {
                ctx.fillStyle = '#F2F7FF';
                ctx.fillText(
                  `Rewards: ${String(playRewards.tier_label).toUpperCase()} (${Math.floor(playRewards.points || 0).toLocaleString()} PTS)`.slice(0, 36),
                  36,
                  154
                );
                ctx.fillStyle = '#9FB3C8';
              }
              ctx.fillText('Show At Front Desk, Cage, Or Table Tablet', 36, 355);
              // Draw static card QR for saved offline photo pass so saved image remains usable
              const staticCode = typeof code === 'string' && code ? code : qrPayload;
              const staticSym = qrSymbol(staticCode, { quietZone: 2 });
              const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="220" viewBox="${-staticSym.quietZone} ${-staticSym.quietZone} ${staticSym.width} ${staticSym.width}" shape-rendering="crispEdges"><rect x="${-staticSym.quietZone}" y="${-staticSym.quietZone}" width="${staticSym.width}" height="${staticSym.width}" fill="#ffffff"/><path d="${staticSym.path}" fill="#000000"/></svg>`;
              const img = new Image();
              img.onload = () => {
                ctx.fillStyle = '#FFFFFF';
                ctx.fillRect(380, 72, 224, 224);
                ctx.drawImage(img, 382, 74, 220, 220);
                const link = document.createElement('a');
                link.download = `club-member-pass-${String(member?.first_name || 'member').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`;
                link.href = canvas.toDataURL('image/png');
                link.click();
              };
              img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
            } catch { /* ignore */ }
          };
          return (
            <div
              data-testid="mobile-pass-qr-card"
              className="rounded-2xl p-4 mb-3 bg-[#0A1829] border border-[#2A4560] text-center"
            >
              <div className="flex items-center justify-between gap-2 mb-3">
                <div className="flex items-center gap-1.5 text-left">
                  <QrCode className="w-4 h-4 text-[#F2F7FF]" />
                  <span className="text-xs font-bold text-[#F2F7FF]">
                    {isRotating ? 'Live Digital Member Pass' : 'Digital Member Pass'}
                  </span>
                </div>
                {isRotating && (
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#1054AE]/20 border border-[#1054AE]/40 text-[#F2F7FF]">
                    Auto-Rotates Every 60s
                  </span>
                )}
              </div>
              <div className="inline-block bg-white p-3 rounded-xl border-2 border-[#1054AE]/40">
                <svg
                  width="172"
                  height="172"
                  viewBox={`${-sym.quietZone} ${-sym.quietZone} ${sym.width} ${sym.width}`}
                  shapeRendering="crispEdges"
                  role="img"
                  aria-label="Live Club Member Pass QR Code"
                >
                  <rect x={-sym.quietZone} y={-sym.quietZone} width={sym.width} height={sym.width} fill="#FFFFFF" />
                  <path d={sym.path} fill="#000000" />
                </svg>
              </div>
              <p className="text-[11px] text-[#9FB3C8] mt-2">
                {isRotating
                  ? 'Scan At Front Desk, Cashier, Or Table Tablet. Dynamic Signature Blocks Screenshot Sharing.'
                  : 'Scan At Front Desk, Cashier, Or Table Tablet.'}
              </p>
              <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                <SatinButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => fetchMember(undefined, true)}
                  disabled={refreshing}
                  className="text-xs px-3 py-1.5 inline-flex items-center gap-1.5"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} /> Refresh QR
                </SatinButton>
                <SatinButton
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={handleDownloadPassPng}
                  className="text-xs px-3 py-1.5 inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" /> Save Pass Card
                </SatinButton>
                <SatinButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  data-testid="mobile-wallet-pass-btn"
                  onClick={() => {
                    try {
                      const walletBundle = {
                        formatVersion: 1,
                        walletCompatibility: ['Apple Wallet', 'Google Wallet'],
                        organizationName: venue?.name || 'Club Commander Poker Room',
                        memberName: [member?.first_name, member?.last_name].filter(Boolean).join(' ').trim() || 'Member',
                        memberNumber: member?.member_number || '',
                        membershipTier: member?.membership_tier || 'Standard',
                        barcode: { format: 'PKBarcodeFormatQR', message: qrPayload, messageEncoding: 'iso-8859-1' },
                        passUrl: typeof window !== 'undefined' ? window.location.href : '',
                        exportedAt: new Date().toISOString(),
                      };
                      const blob = new Blob([JSON.stringify(walletBundle, null, 2)], { type: 'application/json' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = `club-pass-${String(member?.member_number || 'member').replace(/[^A-Za-z0-9_-]/g, '')}.wallet.json`;
                      a.click();
                      setTimeout(() => URL.revokeObjectURL(url), 1500);
                    } catch { /* ignore */ }
                  }}
                  className="text-xs px-3 py-1.5 inline-flex items-center gap-1.5"
                >
                  Add To Wallet
                </SatinButton>
              </div>
            </div>
          );
        })()}

        {/* Time Balance & Comp Balance (only with a signed-in account or at the kiosk) */}
        {limitedView && (
          <div className="rounded-xl p-3 mb-3 bg-[#0A1829] border border-[#445E77] text-center">
            <p className="text-xs text-[#BDD0E2] font-medium">Sign In To Smarter.Poker Or Visit The Kiosk To See Your Balances</p>
          </div>
        )}
        {!limitedView && (
        <div className="grid grid-cols-2 gap-3 mb-3">
          <CommanderMetricCard
            className="text-2xl p-4"
            header={<Timer className="w-6 h-6 mx-auto mb-1.5" style={{ color: timeBalance > 0 ? '#F2F7FF' : '#F2F7FF' }} />}
            value={`${timeBalance} Min`}
            label={translate(lang, 'timeBalance', 'Time Balance')}
          />
          <CommanderMetricCard
            className="text-2xl p-4"
            header={<DollarSign className="w-6 h-6 mx-auto mb-1.5 text-[#F2F7FF]" />}
            value={`$${compBalance.toFixed(2)}`}
            label={translate(lang, 'compBalance', 'Comp Balance')}
          />
        </div>
        )}
        {!limitedView && timeBalance === 0 && !activeSession && (
          <div className="rounded-xl p-3 mb-3 bg-[#1054AE]/10 border border-[#1054AE]/30 text-center">
            <p className="text-xs text-[#F2F7FF] font-medium">{translate(lang, 'addTimeAtKiosk', 'Visit The Kiosk Or Front Desk To Add Time')}</p>
          </div>
        )}

        {/* Active Session / Live Countdown */}
        {activeSession && (
          <div className="cmd-device-sheet rounded-2xl p-5 mb-3 border text-center"
            style={{
              backgroundColor: `${sessionColor}10`,
              borderColor: `${sessionColor}40`
            }}>
            <div className="flex items-center justify-center gap-2 mb-1">
              <p className="text-sm text-[#BDD0E2]">{translate(lang, 'currentlySeated', 'Currently Seated')}</p>
              {isPaused && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#1054AE]/20 border border-[#1054AE]/40 text-xs font-bold text-[#F2F7FF]">
                  <Pause className="w-3 h-3" /> {translate(lang, 'paused', 'Paused')}
                </span>
              )}
              {isMealBreak && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#1054AE]/20 border border-[#1054AE]/40 text-xs font-bold text-[#F2F7FF]">
                  <UtensilsCrossed className="w-3 h-3" /> {translate(lang, 'mealBreak', 'Meal Break')}
                </span>
              )}
            </div>
            <p className="text-lg font-bold text-white mb-3">
              Table {activeSession.table_number}, Seat {activeSession.seat_number}
            </p>
            <p className="text-5xl font-mono font-bold mb-1 tabular-nums" style={{ color: sessionColor }}>
              {t !== null && t !== undefined ? formatCountdown(t) : '--:--'}
            </p>
            <p className="text-sm" style={{ color: sessionColor }}>
              {isMealBreak ? translate(lang, 'clockMealBreak', 'Clock Frozen For Meal Break') :
                isPaused ? translate(lang, 'clockPaused', 'Clock Paused') :
                  t <= 0 ? translate(lang, 'timeExpired', 'Time Expired, Add More Time') :
                    t <= 300 ? translate(lang, 'timeRunningOut', 'Time Is Running Out!') :
                      t <= 900 ? translate(lang, 'timeGettingLow', 'Time Is Getting Low') :
                        translate(lang, 'timeRemaining', 'Time Remaining')}
            </p>
            {!isPaused && !isMealBreak && t <= 900 && t > 0 && (
              <p className="text-xs text-[#F2F7FF] mt-3">
                {translate(lang, 'addTimeAtKiosk', 'Visit The Kiosk Or Front Desk To Add Time')}
              </p>
            )}
          </div>
        )}

        {/* Active Waitlist Entries */}
        {waitlistEntries.length > 0 && (
          <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 mb-3 space-y-2">
            <div className="flex items-center gap-2 mb-1">
              <Clock className="w-4 h-4 text-[#F2F7FF]" />
              <h2 className="text-sm font-bold text-white">{translate(lang, 'yourWaitlistEntries', 'Your Waitlist Entries')}</h2>
            </div>
            {waitlistEntries.map((wl, wlIndex) => (
              <SatinButton variant="secondary"
                key={wl.id || `wl-${wlIndex}`}
                type="button"
                disabled={!wl.id}
                onClick={() => { if (wl.id) router.push(`/commander/waitlist/status/${wl.id}${wl.status_token ? `?k=${wl.status_token}` : ''}`); }}
                className="w-full p-3 rounded-xl border border-[#445E77] flex items-center justify-between text-left active:bg-[#1B3753]"
              >
                <div>
                  <p className="text-sm font-bold text-white">{formatGameLabel(wl.game_type, wl.stakes)}</p>
                  <p className="text-xs text-[#BDD0E2]">
                    {wl.status === 'called'
                      ? translate(lang, 'seatReady', 'Your Seat Is Ready!')
                      : wl.checked_in_at
                        ? translate(lang, 'checkedInWaiting', 'Checked In · Waiting')
                        : translate(lang, 'waitingInQueue', 'Waiting In Queue')}
                  </p>
                </div>
                {wl.id && <ChevronRight className="w-5 h-5 text-[#F2F7FF]" />}
              </SatinButton>
            ))}
          </div>
        )}

        {/* Quick Stats */}
        {!limitedView && (
        <div className="grid grid-cols-2 gap-3 mb-3">
          <CommanderMetricCard
            className="text-lg p-3"
            value={member?.total_visits || 0}
            label={translate(lang, 'totalVisits', 'Total Visits')}
          />
          <CommanderMetricCard
            className="text-lg p-3"
            value={member?.last_visit ? new Date(member.last_visit).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '--'}
            label={translate(lang, 'lastVisit', 'Last Visit')}
          />
        </div>
        )}

        {/* Ready Banner */}
        {!activeSession && timeBalance > 0 && membershipActive && (
          <div className="bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl p-4 text-center mb-3">
            <CheckCircle2 className="w-6 h-6 text-[#F2F7FF] mx-auto mb-2" />
            <p className="text-sm text-[#F2F7FF] font-medium">
              {translate(lang, 'readyToPlay', 'Ready To Play! Show This Screen To A Dealer To Be Seated.')}
            </p>
          </div>
        )}

        {/* Live Games With 1-Tap Waitlist Join */}
        {uniqueGames.length > 0 && (
          <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 mb-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Users className="w-4 h-4 text-[#F2F7FF]" />
                <h2 className="text-sm font-bold text-white">{translate(lang, 'liveGamesNowPlaying', 'Live Games Now Playing')}</h2>
              </div>
              <span className="text-xs text-[#BDD0E2]">{uniqueGames.length} {translate(lang, 'running', 'Running')}</span>
            </div>

            {joinNotice && (
              <div className={`rounded-xl p-3 text-xs font-medium border ${
                joinNotice.type === 'success'
                  ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                  : joinNotice.type === 'error'
                    ? 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
                    : 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
              }`}>
                {joinNotice.text}
                {joinNotice.signIn && code && (
                  <a
                    href={`https://smarter.poker/auth/login?redirect=${encodeURIComponent(`/commander/check-in/${code}`)}`}
                    className="block mt-2 text-center py-2 rounded-lg bg-[#1054AE] text-white text-sm font-bold"
                  >
                    Sign In To Join
                  </a>
                )}
              </div>
            )}

            <div className="space-y-2">
              {uniqueGames.map(g => {
                const key = g.id || `${g.game_type}-${g.stakes}`;
                const isJoining = joiningGameId === key;
                return (
                  <div key={key} className="p-3 rounded-xl bg-[#040D18] border border-[#445E77] flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-white truncate">{formatGameLabel(g.game_type, g.stakes)}</p>
                      <p className="text-xs text-[#BDD0E2]">
                        {g.current_players || 0}/{g.max_players || 9} {translate(lang, 'seatedLabel', 'Seated')}
                      </p>
                    </div>
                    <SatinButton variant="primary"
                      type="button"
                      onClick={() => handleJoinGame(g)}
                      disabled={isJoining}
                      className="px-4 py-2 rounded-lg text-white text-xs font-semibold active:bg-[#0A4AA8] disabled:opacity-50 flex items-center gap-1.5 flex-shrink-0"
                    >
                      {isJoining ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                      {translate(lang, 'joinWaitlist', 'Join Waitlist')}
                    </SatinButton>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Player Promos & Comps Portal Link */}
        <div className="mb-3">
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
        </div>

        {/* Branding */}
        <div className="mt-8 text-center">
          <p className="text-[#A9BDD1] text-xs tracking-wider">Powered By Smarter.Poker</p>
        </div>
      </main>
    </>
  );
}
