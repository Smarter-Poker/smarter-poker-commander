/**
 * Player "My Promos, Tickets & Comps" View
 * /commander/my-promos
 *
 * Authenticated player companion page displaying:
 * - Club membership summary & live comp balance across linked rooms
 * - Active promotions & current High Hands at their rooms
 * - Live leaderboard rank & points
 * - Recent promotion payouts & drawing wins
 * - Recent in-app notifications
 *
 * Built strictly with #SmarterDesign Satin primitives. Zero raw flat buttons,
 * zero emojis, zero em-dashes, Title Case UI labels, 44x44px touch targets.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Trophy, DollarSign, Gift, Bell, Sparkles, Clock, RefreshCw,
  LogIn, Link2, Award, MapPin, Loader2, AlertCircle, ShieldCheck,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../../src/components/commander/shared/Satin';
import { getToken } from '../../src/lib/commander/clientAuth';
import { supabase } from '../../src/lib/supabase';
import { apiData, asArray, asNumber, readJson } from '../../src/lib/commander/apiShape';
import { formatClientDateTime } from '../../src/hooks/useClientNow';

function formatMoney(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '$0.00';
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatMinutes(mins) {
  const total = Math.max(0, Math.round(Number(mins) || 0));
  if (total === 0) return '0h';
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h > 0 ? `${h}h${m > 0 ? ` ${m}m` : ''}` : `${m}m`;
}

function formatTier(tier) {
  const key = String(tier || 'standard').toLowerCase();
  const map = {
    standard: 'Club Member',
    daily: 'Daily Pass',
    weekly: 'Weekly Member',
    monthly: 'Monthly Member',
    yearly: 'Yearly Member',
    vip: 'VIP Member',
  };
  return map[key] || key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatStatus(status) {
  const key = String(status || 'active').toLowerCase();
  return key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export default function MyPromosPage() {
  const router = useRouter();
  const [authState, setAuthState] = useState('checking'); // checking | logged_out | ready
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [payload, setPayload] = useState(null);
  const [selectedVenueId, setSelectedVenueId] = useState('all');
  const [signInEmail, setSignInEmail] = useState('');
  const [signInPassword, setSignInPassword] = useState('');
  const [signingIn, setSigningIn] = useState(false);
  const [signInError, setSignInError] = useState('');

  const resolvePlayerToken = useCallback(async () => {
    try {
      const { data } = await supabase.auth.getSession();
      if (data?.session?.access_token) return data.session.access_token;
    } catch { /* fall back to stored token */ }
    return getToken() || null;
  }, []);

  const loadData = useCallback(async (signal, isRefresh = false, overrideToken = null) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError('');

    try {
      const token = overrideToken || (await resolvePlayerToken());
      if (signal?.aborted) return;

      const headers = {};
      if (token) headers.Authorization = `Bearer ${token}`;

      const res = await fetch('/api/commander/player/my-promos-comps', {
        headers,
        ...(signal ? { signal } : {}),
      });
      if (signal?.aborted) return;

      if (res.status === 401) {
        setAuthState('logged_out');
        setPayload(null);
        return;
      }

      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setAuthState('ready');
        setError(json?.error?.message || json?.error || 'Could Not Load Your Promos And Comps');
        return;
      }

      setAuthState('ready');
      setPayload(apiData(json));
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setAuthState('ready');
      setError('Connection Issue. Please Try Again.');
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [resolvePlayerToken]);

  const handleInlineSignIn = async (e) => {
    e.preventDefault();
    const trimmedEmail = signInEmail.trim();
    if (!trimmedEmail || !signInPassword) {
      setSignInError('Email And Password Are Required');
      return;
    }
    setSigningIn(true);
    setSignInError('');
    try {
      const { data, error: authErr } = await supabase.auth.signInWithPassword({
        email: trimmedEmail,
        password: signInPassword,
      });
      if (authErr || !data?.session?.access_token) {
        setSignInError(authErr?.message || 'Invalid Email Or Password');
        return;
      }
      setSignInPassword('');
      await loadData(null, false, data.session.access_token);
    } catch (err) {
      setSignInError(err?.message || 'Sign-In Failed. Please Try Again.');
    } finally {
      setSigningIn(false);
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    loadData(controller.signal, false);
    return () => controller.abort();
  }, [loadData]);

  const venues = useMemo(() => asArray(payload?.venues), [payload]);
  const visibleVenues = useMemo(() => {
    if (selectedVenueId === 'all') return venues;
    return venues.filter((v) => String(v.venue?.id) === String(selectedVenueId));
  }, [venues, selectedVenueId]);

  const stats = useMemo(() => {
    const totalComps = asNumber(payload?.total_comp_balance, 0);
    let promoCount = 0;
    let lbCount = 0;
    let awardCount = 0;
    for (const v of venues) {
      promoCount += asArray(v.active_promotions).length;
      lbCount += asArray(v.leaderboards).length;
      awardCount += asArray(v.recent_awards).length;
    }
    return { totalComps, promoCount, lbCount, awardCount };
  }, [payload, venues]);

  return (
    <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] overflow-x-hidden">
      <SEOHead
        title="My Promos & Comps | Club Commander"
        description="View Your Club Memberships, Live Comp Balances, Active Promotions, High Hands, And Leaderboard Standings."
        noindex={true}
      />

      {/* Top Player Bar */}
      <header className="bg-[#0A1829] border-b border-[#445E77] sticky z-30" style={{ top: 'var(--app-header-height, 0px)' }}>
        <div className="max-w-5xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-bold text-[#F2F7FF] flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" aria-hidden="true" />
              <span className="truncate">My Promos &amp; Comps</span>
            </h1>
            <p className="text-xs text-[#BDD0E2]">
              Live Comp Balances, Room Promotions, High Hands, And Leaderboard Standings
            </p>
          </div>
          <div className="flex items-center gap-2">
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => loadData(null, true)}
              disabled={refreshing || loading}
              className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            >
              <RefreshCw className={`w-4 h-4 text-[#F2F7FF] ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Refresh</span>
            </SatinButton>
            <SatinButton
              variant="ghost"
              size="sm"
              onClick={() => router.push('/commander/lobby')}
              className="min-h-[44px] px-3 py-2 text-xs font-semibold"
            >
              Live Lobby
            </SatinButton>
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 py-5 space-y-5">
        {loading && authState === 'checking' ? (
          <div className="py-20 flex flex-col items-center justify-center gap-3">
            <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
            <p className="text-sm text-[#BDD0E2]">Loading Your Rewards...</p>
          </div>
        ) : authState === 'logged_out' ? (
          <SatinPanel depth="raised" className="rounded-2xl p-6 sm:p-8 space-y-5 max-w-md mx-auto" data-testid="my-promos-signin-gate">
            <div className="text-center space-y-2">
              <div className="w-12 h-12 rounded-full bg-[#0C55C0]/20 border border-[#1054AE]/40 flex items-center justify-center mx-auto">
                <LogIn className="w-6 h-6 text-[#F2F7FF]" aria-hidden="true" />
              </div>
              <h2 className="text-lg font-bold text-[#F2F7FF]">Sign In To View Your Rewards</h2>
              <p className="text-sm text-[#BDD0E2]">
                Sign In With Your Smarter.Poker Account To See Your Live Comp Balance, Active Room Promotions, Leaderboard Rank, And Drawing Wins.
              </p>
            </div>

            <form onSubmit={handleInlineSignIn} className="space-y-3.5" data-testid="my-promos-signin-form">
              <div className="space-y-1.5 text-left">
                <label htmlFor="my-promos-email" className="block text-xs font-semibold text-[#BDD0E2]">
                  Email Address
                </label>
                <input
                  id="my-promos-email"
                  name="email"
                  type="email"
                  inputMode="email"
                  autoComplete="username"
                  required
                  disabled={signingIn}
                  value={signInEmail}
                  onChange={(e) => {
                    setSignInEmail(e.target.value);
                    if (signInError) setSignInError('');
                  }}
                  placeholder="Your Email Address"
                  className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[#132A42] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
                />
              </div>

              <div className="space-y-1.5 text-left">
                <label htmlFor="my-promos-password" className="block text-xs font-semibold text-[#BDD0E2]">
                  Password
                </label>
                <input
                  id="my-promos-password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  disabled={signingIn}
                  value={signInPassword}
                  onChange={(e) => {
                    setSignInPassword(e.target.value);
                    if (signInError) setSignInError('');
                  }}
                  placeholder="Your Password"
                  className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[#132A42] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
                />
              </div>

              {signInError && (
                <div role="alert" className="rounded-xl px-3 py-2.5 bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#FCA5A5] flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-[#EF4444] flex-shrink-0" aria-hidden="true" />
                  <span>{signInError}</span>
                </div>
              )}

              <SatinButton
                type="submit"
                variant="primary"
                disabled={signingIn}
                className="w-full min-h-[44px] px-5 py-2.5 text-sm font-semibold flex items-center justify-center gap-2"
              >
                {signingIn ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <LogIn className="w-4 h-4" aria-hidden="true" />
                )}
                <span>{signingIn ? 'Signing In...' : 'Sign In'}</span>
              </SatinButton>
            </form>

            <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 pt-1 border-t border-[#445E77]/60">
              <Link
                href="/commander/login?mode=player&redirect=/commander/my-promos"
                className="min-h-[44px] px-2 inline-flex items-center text-xs font-semibold text-[#F2F7FF] hover:underline"
              >
                Use SSO Or Google Sign-In
              </Link>
              <Link
                href="/commander/lobby"
                className="min-h-[44px] px-2 inline-flex items-center text-xs font-semibold text-[#BDD0E2] hover:text-[#F2F7FF] hover:underline"
              >
                Return To Live Lobby
              </Link>
            </div>
          </SatinPanel>
        ) : error ? (
          <SatinPanel depth="raised" className="rounded-2xl p-6 text-center space-y-3" role="alert">
            <AlertCircle className="w-8 h-8 text-[#EF4444] mx-auto" aria-hidden="true" />
            <h2 className="text-base font-bold text-[#F2F7FF]">Could Not Load Your Rewards</h2>
            <p className="text-sm text-[#BDD0E2]">{error}</p>
            <SatinButton
              variant="primary"
              size="sm"
              onClick={() => loadData(null, false)}
              className="min-h-[44px] px-4 py-2 text-xs font-semibold"
            >
              Try Again
            </SatinButton>
          </SatinPanel>
        ) : venues.length === 0 ? (
          <SatinPanel depth="raised" className="rounded-2xl p-6 sm:p-8 text-center space-y-4 max-w-lg mx-auto" data-testid="my-promos-empty-state">
            <div className="w-12 h-12 rounded-full bg-[#132A42] border border-[#445E77] flex items-center justify-center mx-auto">
              <Link2 className="w-6 h-6 text-[#F2F7FF]" aria-hidden="true" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-lg font-bold text-[#F2F7FF]">No Club Membership Linked Yet</h2>
              <p className="text-sm text-[#BDD0E2]">
                Ask The Front Desk At Your Poker Room To Link Your Club Membership To Your Smarter.Poker Player Account. Once Linked, Your Comps, Promos, And Leaderboard Standings Will Appear Here Automatically.
              </p>
            </div>
            <div className="pt-1">
              <SatinButton
                variant="secondary"
                onClick={() => loadData(null, true)}
                className="min-h-[44px] px-5 py-2.5 text-sm font-semibold"
              >
                Check Again
              </SatinButton>
            </div>
          </SatinPanel>
        ) : (
          <>
            {/* Top Summary Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3" data-testid="my-promos-summary">
              <SatinPanel depth="raised" className="rounded-xl p-3.5 min-w-0">
                <p className="text-xs text-[#9FB3C8] font-medium">Total Live Comps</p>
                <p className="text-xl font-bold text-[#F2F7FF] mt-1 truncate">{formatMoney(stats.totalComps)}</p>
              </SatinPanel>
              <SatinPanel depth="raised" className="rounded-xl p-3.5 min-w-0">
                <p className="text-xs text-[#9FB3C8] font-medium">Active Promos</p>
                <p className="text-xl font-bold text-[#F2F7FF] mt-1">{stats.promoCount}</p>
              </SatinPanel>
              <SatinPanel depth="raised" className="rounded-xl p-3.5 min-w-0">
                <p className="text-xs text-[#9FB3C8] font-medium">Leaderboards</p>
                <p className="text-xl font-bold text-[#F2F7FF] mt-1">{stats.lbCount}</p>
              </SatinPanel>
              <SatinPanel depth="raised" className="rounded-xl p-3.5 min-w-0">
                <p className="text-xs text-[#9FB3C8] font-medium">Recent Wins</p>
                <p className="text-xl font-bold text-[#F2F7FF] mt-1">{stats.awardCount}</p>
              </SatinPanel>
            </div>

            {/* Room Filter Chips (when linked to 2+ rooms) */}
            {venues.length > 1 && (
              <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter By Poker Room">
                <SatinChip
                  selected={selectedVenueId === 'all'}
                  onClick={() => setSelectedVenueId('all')}
                  className="min-h-[44px] px-3.5 py-2 text-xs font-semibold rounded-full"
                >
                  All Rooms ({venues.length})
                </SatinChip>
                {venues.map((v) => (
                  <SatinChip
                    key={v.venue.id}
                    selected={String(selectedVenueId) === String(v.venue.id)}
                    onClick={() => setSelectedVenueId(String(v.venue.id))}
                    className="min-h-[44px] px-3.5 py-2 text-xs font-semibold rounded-full"
                  >
                    {v.venue.name}
                  </SatinChip>
                ))}
              </div>
            )}

            {/* Per-Venue Cards */}
            <div className="space-y-5">
              {visibleVenues.map((room) => {
                const venue = room.venue;
                const membership = room.membership;
                const comps = room.comps || {};
                const promos = asArray(room.active_promotions);
                const highHands = asArray(room.current_high_hands);
                const leaderboards = asArray(room.leaderboards);
                const awards = asArray(room.recent_awards);
                const notifications = asArray(room.recent_notifications);

                return (
                  <SatinPanel
                    key={venue.id}
                    depth="raised"
                    className="rounded-2xl p-4 sm:p-5 space-y-5 min-w-0"
                    data-testid={`venue-rewards-card-${venue.id}`}
                  >
                    {/* Venue & Membership Header */}
                    <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-[#445E77]/60">
                      <div className="min-w-0 flex-1">
                        <h2 className="text-lg font-bold text-[#F2F7FF] [overflow-wrap:anywhere]">{venue.name}</h2>
                        {(venue.city || venue.state) && (
                          <p className="text-xs text-[#9FB3C8] flex items-center gap-1 mt-0.5">
                            <MapPin className="w-3.5 h-3.5 flex-shrink-0" aria-hidden="true" />
                            <span>{[venue.city, venue.state].filter(Boolean).join(', ')}</span>
                          </p>
                        )}
                        {membership && (
                          <div className="flex flex-wrap items-center gap-2 mt-2">
                            <span className="text-xs px-2.5 py-0.5 rounded-full bg-[#0C55C0]/20 border border-[#1054AE]/40 text-[#F2F7FF] font-semibold">
                              {formatTier(membership.membership_tier)}
                            </span>
                            <span className="text-xs px-2.5 py-0.5 rounded-full bg-[#132A42] border border-[#445E77] text-[#BDD0E2] font-medium">
                              {formatStatus(membership.membership_status)}
                            </span>
                            {membership.member_number && (
                              <span className="text-xs font-mono text-[#9FB3C8]">
                                #{membership.member_number}
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      <SatinPanel depth="inset" className="rounded-xl px-4 py-3 text-left sm:text-right min-w-[140px]">
                        <p className="text-[11px] uppercase tracking-wide text-[#9FB3C8] font-semibold flex items-center sm:justify-end gap-1">
                          <DollarSign className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                          <span>Live Comp Balance</span>
                        </p>
                        <p className="text-2xl font-extrabold text-[#F2F7FF] mt-0.5">
                          {formatMoney(comps.live_balance)}
                        </p>
                        <p className="text-[11px] text-[#9FB3C8] mt-0.5">
                          Lifetime Earned: {formatMoney(comps.lifetime_earned)}
                        </p>
                      </SatinPanel>
                    </div>

                    {/* Membership Quick Stats */}
                    {membership && (
                      <div className="grid grid-cols-3 gap-2.5">
                        <SatinPanel depth="inset" className="rounded-xl p-3 text-center min-w-0">
                          <p className="text-[11px] text-[#9FB3C8]">Prepaid Time</p>
                          <p className="text-sm font-bold text-[#F2F7FF] mt-0.5 flex items-center justify-center gap-1">
                            <Clock className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                            <span>{formatMinutes(membership.time_balance_minutes)}</span>
                          </p>
                        </SatinPanel>
                        <SatinPanel depth="inset" className="rounded-xl p-3 text-center min-w-0">
                          <p className="text-[11px] text-[#9FB3C8]">Total Visits</p>
                          <p className="text-sm font-bold text-[#F2F7FF] mt-0.5">{membership.total_visits}</p>
                        </SatinPanel>
                        <SatinPanel depth="inset" className="rounded-xl p-3 text-center min-w-0">
                          <p className="text-[11px] text-[#9FB3C8]">Hours Played</p>
                          <p className="text-sm font-bold text-[#F2F7FF] mt-0.5">{Number(membership.total_hours_played || 0).toFixed(1)}h</p>
                        </SatinPanel>
                      </div>
                    )}

                    {/* Current High Hands & Active Promotions */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-2.5 min-w-0">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                          <Trophy className="w-4 h-4" aria-hidden="true" />
                          <span>Current High Hands</span>
                        </h3>
                        {highHands.length === 0 ? (
                          <SatinPanel depth="inset" className="rounded-xl p-3.5 text-xs text-[#9FB3C8]">
                            No Active High Hands Posted Right Now.
                          </SatinPanel>
                        ) : (
                          <div className="space-y-2">
                            {highHands.map((hh) => (
                              <SatinPanel key={hh.id} depth="row" className="rounded-xl p-3 flex items-center justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                  <p className="text-sm font-semibold text-[#F2F7FF] [overflow-wrap:anywhere]">
                                    {hh.hand_rank || hh.cards || hh.notes || 'Qualifying High Hand'}
                                  </p>
                                  <p className="text-xs text-[#BDD0E2] truncate">
                                    {hh.player_name || 'Player'}{hh.table_number ? ` · Table ${hh.table_number}` : ''}
                                  </p>
                                </div>
                                {hh.prize_amount != null && (
                                  <span className="text-sm font-bold text-[#F2F7FF] flex-shrink-0">
                                    {formatMoney(hh.prize_amount)}
                                  </span>
                                )}
                              </SatinPanel>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="space-y-2.5 min-w-0">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                          <Gift className="w-4 h-4" aria-hidden="true" />
                          <span>Active Promotions</span>
                        </h3>
                        {promos.length === 0 ? (
                          <SatinPanel depth="inset" className="rounded-xl p-3.5 text-xs text-[#9FB3C8]">
                            No Active Promotions Running At This Room.
                          </SatinPanel>
                        ) : (
                          <div className="space-y-2">
                            {promos.map((p) => (
                              <SatinPanel key={p.id} depth="row" className="rounded-xl p-3 space-y-1">
                                <div className="flex items-start justify-between gap-2">
                                  <p className="text-sm font-semibold text-[#F2F7FF] [overflow-wrap:anywhere]">{p.name}</p>
                                  {p.prize_value != null && Number(p.prize_value) > 0 && (
                                    <span className="text-xs font-bold text-[#F2F7FF] flex-shrink-0">
                                      {formatMoney(p.prize_value)}
                                    </span>
                                  )}
                                </div>
                                {(p.prize_description || p.description) && (
                                  <p className="text-xs text-[#BDD0E2] [overflow-wrap:anywhere]">
                                    {p.prize_description || p.description}
                                  </p>
                                )}
                              </SatinPanel>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Live Leaderboard Standings */}
                    <div className="space-y-2.5 min-w-0">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                        <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                        <span>My Leaderboard Standings</span>
                      </h3>
                      {leaderboards.length === 0 ? (
                        <SatinPanel depth="inset" className="rounded-xl p-3.5 text-xs text-[#9FB3C8]">
                          No Active Leaderboard Entries Recorded Yet For This Room.
                        </SatinPanel>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          {leaderboards.map((lb) => (
                            <SatinPanel key={lb.entry_id || lb.leaderboard_id} depth="row" className="rounded-xl p-3 flex items-center justify-between gap-3">
                              <div className="min-w-0 flex-1">
                                <p className="text-sm font-semibold text-[#F2F7FF] [overflow-wrap:anywhere]">{lb.leaderboard_name}</p>
                                <p className="text-xs text-[#BDD0E2]">
                                  {lb.points_earned.toLocaleString()} Pts · {lb.hours_played.toFixed(1)}h · {lb.sessions_count} Sessions
                                </p>
                              </div>
                              <div className="text-right flex-shrink-0">
                                <span className="inline-block px-2.5 py-1 rounded-lg bg-[#0C55C0]/25 border border-[#1054AE]/40 text-xs font-extrabold text-[#F2F7FF]">
                                  {lb.rank != null ? `Rank #${lb.rank}` : 'Ranked'}
                                </span>
                              </div>
                            </SatinPanel>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Recent Promotion Payouts & Drawing Wins */}
                    <div className="space-y-2.5 min-w-0">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
                        <Award className="w-4 h-4" aria-hidden="true" />
                        <span>Recent Promotion Payouts &amp; Drawing Wins</span>
                      </h3>
                      {awards.length === 0 ? (
                        <SatinPanel depth="inset" className="rounded-xl p-3.5 text-xs text-[#9FB3C8]">
                          No Promotion Payouts Or Drawing Wins Recorded Yet.
                        </SatinPanel>
                      ) : (
                        <div className="space-y-2">
                          {awards.map((a) => (
                            <SatinPanel key={a.id} depth="row" className="rounded-xl p-3 flex flex-wrap items-center justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <p className="text-sm font-semibold text-[#F2F7FF] [overflow-wrap:anywhere]">
                                  {a.prize_description || formatStatus(a.award_type || 'Promotion Award')}
                                </p>
                                <p className="text-xs text-[#9FB3C8]">
                                  {formatStatus(a.status || 'awarded')}
                                  {a.created_at ? ` · ${formatClientDateTime(a.created_at, { month: 'short', day: 'numeric' })}` : ''}
                                </p>
                              </div>
                              {a.prize_value != null && (
                                <span className="text-sm font-bold text-[#F2F7FF] flex-shrink-0">
                                  {formatMoney(a.prize_value)}
                                </span>
                              )}
                            </SatinPanel>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Recent Room Notifications */}
                    {notifications.length > 0 && (
                      <div className="space-y-2.5 min-w-0">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-[#BDD0E2] flex items-center gap-1.5">
                          <Bell className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                          <span>Recent Room Alerts</span>
                        </h3>
                        <div className="space-y-2">
                          {notifications.slice(0, 5).map((n) => (
                            <SatinPanel key={n.id} depth="inset" className="rounded-xl p-3 space-y-0.5">
                              <div className="flex items-center justify-between gap-2">
                                <p className="text-xs font-bold text-[#F2F7FF] truncate">{n.title || 'Room Alert'}</p>
                                <span className="text-[11px] text-[#9FB3C8] flex-shrink-0">
                                  {n.created_at ? formatClientDateTime(n.created_at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''}
                                </span>
                              </div>
                              <p className="text-xs text-[#BDD0E2] [overflow-wrap:anywhere]">{n.message}</p>
                            </SatinPanel>
                          ))}
                        </div>
                      </div>
                    )}
                  </SatinPanel>
                );
              })}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
