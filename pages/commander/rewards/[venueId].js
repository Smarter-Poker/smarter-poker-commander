/**
 * Public Self-Service "Check My Rewards" Page
 * /commander/rewards/[venueId]
 *
 * Players scan a lobby poster or TV display QR to view the room's active Earned
 * Venue Rewards ladder and look up their own live tier and points using either
 * their Club Member Card QR code or their signed-in Smarter.Poker session.
 * Never exposes member PII or accepts phone/member-number enumeration.
 */
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import { Award, Calendar, ExternalLink, Loader2, QrCode, Search, Sparkles, Trophy } from 'lucide-react';
import SEOHead from '../../../src/components/seo/SEOHead';
import { SatinButton, SatinPanel } from '../../../src/components/commander/shared/Satin';
import { getToken } from '../../../src/lib/commander/clientAuth';
import { apiData, apiError, asArray } from '../../../src/lib/commander/apiShape';
import { describeWindow } from '../../../src/lib/commander/loyaltyRules';
import { rt, readPlayerRewardsLang, savePlayerRewardsLang } from '../../../src/lib/commander/playerRewardsI18n';
import dynamic from 'next/dynamic';
import RewardActivityList from '../../../src/components/commander/player/RewardActivityList';
import PlayerLangToggle from '../../../src/components/commander/player/PlayerLangToggle';
import { FREEROLL_QUALIFICATION_TYPES } from '../../../src/lib/commander/freerollTemplates';
import { formatClientDateTime } from '../../../src/hooks/useClientNow';

function formatFreerollMoney(val) {
  const n = Math.max(0, Number(val) || 0);
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

function summarizeFreerollRule(fr) {
  if (typeof fr?.qualification_rules_text === 'string' && fr.qualification_rules_text.trim()) {
    return fr.qualification_rules_text.trim();
  }
  const qType = fr?.qualification_type || 'cash_hours';
  const threshold = Number(fr?.qualification_threshold) || 0;
  const meta = FREEROLL_QUALIFICATION_TYPES.find((t) => t.value === qType);
  if (qType === 'open') return 'Open Entry For All Active Club Members';
  if (qType === 'cash_hours' && threshold > 0) return `Log ${threshold}+ Live Cash Game Hours`;
  if (qType === 'tournament_points' && threshold > 0) return `Earn ${threshold}+ Leaderboard Points`;
  if (qType === 'high_hand' && threshold > 0) return `${threshold}+ Qualifying High Hand Hits`;
  return meta?.label || 'Check Live Standings For Qualification Rules';
}

const MobileSelfRenewCard = dynamic(() => import('../../../src/components/commander/player/MobileSelfRenewCard'), { ssr: false });

const CADENCES = new Set(['lifetime', 'annual', 'quarterly', 'monthly']);

export default function PublicVenueRewardsPage() {
  const router = useRouter();
  const { venueId } = router.query;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [venue, setVenue] = useState(null);
  const [ladder, setLadder] = useState(null);
  const [enabled, setEnabled] = useState(false);
  const [publicFreerolls, setPublicFreerolls] = useState([]);

  const [cardCode, setCardCode] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [lookupError, setLookupError] = useState('');
  const [memberResult, setMemberResult] = useState(null);
  // Player language (EN/ES) remembered on this device; never the staff setting.
  const [lang, setLang] = useState('en');
  useEffect(() => { setLang(readPlayerRewardsLang()); }, []);
  const changeLang = (next) => setLang(savePlayerRewardsLang(next));

  const loadVenueRewards = useCallback(async (signal) => {
    if (!venueId) return;
    setLoading(true);
    setError('');
    setVenue(null);
    setLadder(null);
    setEnabled(false);
    setPublicFreerolls([]);
    setMemberResult(null);
    setLookupError('');
    try {
      const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
      const encodedVenue = encodeURIComponent(String(venueId));
      const [res, offeringsRes] = await Promise.all([
        fetch(`/api/commander/memberships/public-rewards?venue_id=${encodedVenue}`, fetchOpts),
        fetch(`/api/commander/public/venue-offerings?venue_id=${encodedVenue}`, fetchOpts).catch(() => null),
      ]);
      const json = await res.json().catch(() => ({}));
      const offeringsJson = offeringsRes?.ok ? await offeringsRes.json().catch(() => null) : null;
      if (signal?.aborted) return;
      if (!res.ok || !json.success) {
        setError(apiError(json, 'Could Not Load Venue Rewards'));
        return;
      }
      const d = apiData(json);
      const od = offeringsJson && offeringsJson.success !== false ? apiData(offeringsJson) : {};
      const freerollRows =
        asArray(od.public_freerolls).length > 0
          ? asArray(od.public_freerolls)
          : asArray(d.public_freerolls);
      setVenue(d.venue || null);
      setEnabled(Boolean(d.enabled && d.ladder));
      setLadder(d.ladder || null);
      setPublicFreerolls(freerollRows.filter((fr) => fr && fr.id));
    } catch (err) {
      if (err?.name !== 'AbortError' && !signal?.aborted) {
        setError('Network Error Loading Venue Rewards');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!router.isReady || !venueId) return;
    setCardCode('');
    const controller = new AbortController();
    loadVenueRewards(controller.signal);
    return () => controller.abort();
  }, [router.isReady, venueId, loadVenueRewards]);

  const handleLookup = async (e, useSessionOnly = false) => {
    if (e) e.preventDefault();
    if (!venueId || lookingUp) return;
    setLookingUp(true);
    setLookupError('');
    try {
      const headers = { 'Content-Type': 'application/json' };
      let token = getToken();
      if (!token && useSessionOnly) {
        try {
          const { supabase } = await import('../../../src/lib/supabase');
          const { data: sessionData } = await supabase.auth.getSession();
          token = sessionData?.session?.access_token || null;
        } catch { /* rely on same-origin session cookies if present */ }
      }
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch('/api/commander/memberships/public-rewards', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify({
          venue_id: venueId,
          ...(useSessionOnly ? {} : { code: cardCode.trim() }),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setLookupError(apiError(json, 'Could Not Look Up Member Rewards'));
        setMemberResult(null);
        return;
      }
      setMemberResult(apiData(json));
    } catch {
      setLookupError(rt(lang, 'networkError'));
    } finally {
      setLookingUp(false);
    }
  };

  const rewards = memberResult?.rewards || null;
  // A member the Responsible Gaming guard suppresses gets the ladder without
  // promo, bonus windows or bonus prompts (stripped by the API).
  const view = memberResult?.encouragement_suppressed && memberResult?.ladder ? memberResult.ladder : ladder;
  const progressGoal = rewards ? Number(rewards.points || 0) + Number(rewards.points_to_next || 0) : 0;
  const progressPct = rewards?.next_tier && progressGoal > 0
    ? Math.max(0, Math.min(100, Math.round((Number(rewards.points || 0) / progressGoal) * 100)))
    : 100;

  return (
    <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans px-4 py-8" lang={lang}>
      <SEOHead
        title={venue?.name ? `${venue.name} Rewards | Club Commander` : 'Check My Rewards | Club Commander'}
        description="Check Your Earned Poker Room Rewards Tier And Progress."
        noindex={true}
      />

      <main className="max-w-2xl mx-auto space-y-5">
        <div className="text-center space-y-2">
          <div className="flex justify-end">
            <PlayerLangToggle lang={lang} onChange={changeLang} />
          </div>
          <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-[#132A42] border border-[#445E77]">
            <Award className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
              {rt(lang, 'earnedRewards')}
            </span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold text-white">
            {venue?.name || 'Poker Room Rewards'}
          </h1>
          {venue?.city && venue?.state && (
            <p className="text-xs text-[#9FB3C8]">{venue.city}, {venue.state}</p>
          )}
        </div>

        {loading ? (
          <SatinPanel className="p-8 text-center">
            <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF] mx-auto mb-3" />
            <p className="text-sm text-[#BDD0E2]">{rt(lang, 'loading')}</p>
          </SatinPanel>
        ) : error ? (
          <SatinPanel className="p-6 text-center space-y-3">
            <p role="alert" className="text-sm font-semibold text-[#FCA5A5]">{error}</p>
            <div className="flex items-center justify-center gap-3">
              <SatinButton type="button" variant="primary" size="sm" onClick={() => loadVenueRewards()}>
                {rt(lang, 'retry')}
              </SatinButton>
              <Link href="/commander/my-promos" className="text-xs text-[#F2F7FF] underline">
                Open My Promos &amp; Comps
              </Link>
            </div>
          </SatinPanel>
        ) : !enabled || !ladder ? (
          <SatinPanel className="p-6 text-center space-y-2">
            <h2 className="text-base font-bold text-white">{rt(lang, 'notActiveTitle')}</h2>
            <p className="text-sm text-[#BDD0E2]">{rt(lang, 'notActiveBody')}</p>
          </SatinPanel>
        ) : (
          <>
            {/* Program Overview & Tier Ladder */}
            <SatinPanel className="p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-lg font-bold text-white">{view.program_name}</h2>
                  <p className="text-xs text-[#BDD0E2]">
                    {rt(lang, 'pointsPerHour', { n: view.points_per_hour })}
                    {Number(view.points_per_tournament || 0) > 0
                      ? ` · ${rt(lang, 'perTournament', { n: view.points_per_tournament })}`
                      : ''}
                    {` · ${rt(lang, `cadence_${CADENCES.has(view.reset_cadence) ? view.reset_cadence : 'lifetime'}`)}`}
                  </p>
                  {view.season_reset && (
                    <p data-testid="season-countdown" className="mt-1 text-sm font-bold text-[#F2F7FF]">
                      {view.season_reset.days_left <= 1 ? rt(lang, 'seasonTomorrow') : rt(lang, 'seasonDays', { n: view.season_reset.days_left })}
                    </p>
                  )}
                  {(view.bonus_windows || []).length > 0 && (
                    <ul data-testid="bonus-windows" className="mt-1 space-y-0.5">
                      {view.bonus_windows.map((w, i) => (
                        <li key={i} className="text-xs font-semibold text-[#F2F7FF]">{describeWindow(w)}</li>
                      ))}
                    </ul>
                  )}
                  {(view.streak_bonus > 0 || view.referral_bonus > 0 || view.birthday_bonus > 0) && (
                    <p className="mt-1 text-xs text-[#BDD0E2]">
                      {[view.streak_bonus > 0 && view.streak_days > 0 ? `+${view.streak_bonus} For Playing ${view.streak_days} Days A Week` : '',
                        view.referral_bonus > 0 ? `+${view.referral_bonus} Per Friend Who Joins` : '',
                        view.birthday_bonus > 0 ? `+${view.birthday_bonus} Birthday Bonus` : ''].filter(Boolean).join(' · ')}
                    </p>
                  )}
                </div>
                {Number(view.promo_multiplier || 1) > 1 && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#1054AE]/25 border border-[#1054AE] text-xs font-bold text-[#F2F7FF]">
                    <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                    {view.promo_multiplier}x {view.promo_multiplier_label || 'Bonus Active'}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {(view.tiers || []).map((t, idx) => (
                  <div
                    key={t.tier || idx}
                    className="rounded-xl bg-[#071420] border border-[#35506B] p-3.5 space-y-1.5"
                    style={{ borderLeftWidth: 4, borderLeftColor: t.color || '#1054AE' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-white uppercase tracking-wide">{t.label}</span>
                      <span className="text-xs font-semibold text-[#BDD0E2]">
                        {idx === 0 ? rt(lang, 'startingTier') : rt(lang, 'tierPoints', { n: Number(t.points || 0).toLocaleString() })}
                      </span>
                    </div>
                    {t.perk && <p className="text-xs text-[#BDD0E2]">{t.perk}</p>}
                  </div>
                ))}
              </div>
            </SatinPanel>

            {/* Member Lookup Form */}
            <SatinPanel className="p-5 space-y-4">
              <div className="flex items-center gap-2">
                <QrCode className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
                <h2 className="text-base font-bold text-white">{rt(lang, 'checkTitle')}</h2>
              </div>
              <p className="text-xs text-[#BDD0E2]">{rt(lang, 'checkHint')}</p>

              <form onSubmit={(e) => handleLookup(e, false)} className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={cardCode}
                  onChange={(e) => setCardCode(e.target.value)}
                  placeholder={rt(lang, 'codePlaceholder')}
                  aria-label={rt(lang, 'codePlaceholder')}
                  className="flex-1 rounded-lg border border-[#445E77] bg-[#0A1829] px-3 py-2.5 text-sm text-white"
                />
                <SatinButton
                  type="submit"
                  variant="primary"
                  disabled={lookingUp || !cardCode.trim()}
                  className="px-4 py-2.5 text-sm font-semibold inline-flex items-center justify-center gap-1.5"
                >
                  {lookingUp ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                  {rt(lang, 'checkButton')}
                </SatinButton>
              </form>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <SatinButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={lookingUp}
                  onClick={() => handleLookup(null, true)}
                >
                  {rt(lang, 'checkSignedIn')}
                </SatinButton>
                <Link href="/commander/my-promos" className="text-xs text-[#BDD0E2] hover:text-white underline">
                  {rt(lang, 'portal')}
                </Link>
              </div>

              {lookupError && (
                <p role="alert" className="text-xs font-semibold text-[#FCA5A5]">{lookupError}</p>
              )}

              {rewards && (
                <div
                  data-testid="public-rewards-member-result"
                  className="rounded-xl bg-[#071420] border border-[#1054AE] p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs text-[#9FB3C8]">{rt(lang, 'welcomeBack', { name: memberResult.member_first_name })}</p>
                      <p className="text-xl font-bold text-white">
                        {rt(lang, 'pointsLine', { tier: rewards.tier_label || rewards.tier, n: Number(rewards.points || 0).toLocaleString() })}
                      </p>
                    </div>
                    <span
                      className="text-xs font-bold px-3 py-1 rounded-full bg-[#132A42] border border-[#445E77] text-[#F2F7FF]"
                    >
                      {rt(lang, 'hoursTracked', { n: Number(rewards.hours || 0).toLocaleString() })}
                    </span>
                  </div>

                  {rewards.encouragement_suppressed ? null : rewards.next_tier_label ? (
                    <div className="space-y-1.5">
                      <div className="flex justify-between text-xs text-[#BDD0E2]">
                        <span>{rt(lang, 'progressTo', { tier: rewards.next_tier_label })}</span>
                        <span>
                          {rt(lang, 'ptsLeft', { n: Number(rewards.points_to_next || 0).toLocaleString() })}
                          {Number(rewards.hours_to_next || 0) > 0 ? rt(lang, 'hrsLeft', { n: Number(rewards.hours_to_next) }) : ''}
                        </span>
                      </div>
                      <div className="h-2.5 rounded-full bg-[#040D18] overflow-hidden border border-[#2A4560]">
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${progressPct}%`, backgroundColor: rewards.tier_color || '#1054AE' }}
                        />
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs font-semibold text-[#F2F7FF]">{rt(lang, 'topTier')}</p>
                  )}

                  {rewards.tier_perk && (
                    <p className="text-xs text-[#DCE8F5]">{rt(lang, 'currentPerk', { perk: rewards.tier_perk })}</p>
                  )}
                </div>
              )}

              {rewards && Array.isArray(memberResult?.activity) && (
                <RewardActivityList
                  items={memberResult.activity}
                  unavailable={memberResult.activity_unavailable || []}
                  lang={lang}
                />
              )}

              {(memberResult || router.query?.checkout_session_id) && (
                <MobileSelfRenewCard
                  venueId={venueId}
                  cardCode={cardCode.trim()}
                  checkoutSessionId={typeof router.query?.checkout_session_id === 'string' ? router.query.checkout_session_id : ''}
                />
              )}
            </SatinPanel>
          </>
        )}

        {/* Upcoming Club Free Rolls (shown only when venue has public freerolls) */}
        {!loading && !error && publicFreerolls.length > 0 && (
          <SatinPanel className="p-5 space-y-4" data-testid="venue-rewards-public-freerolls">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Trophy className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
                <h2 className="text-base font-bold text-white">Upcoming Club Free Rolls</h2>
              </div>
              <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-[#132A42] border border-[#445E77] text-[#F2F7FF]">
                {publicFreerolls.length} {publicFreerolls.length === 1 ? 'Event' : 'Events'}
              </span>
            </div>

            <div className="space-y-3">
              {publicFreerolls.map((fr) => {
                const basePool = Math.max(0, Number(fr.prize_pool) || 0);
                const progressiveAccrued = Math.max(0, Number(fr.progressive_pool_accrued) || 0);
                const effectivePool = Math.max(
                  0,
                  Number(fr.effective_prize_pool) || basePool + progressiveAccrued
                );
                const scheduleText = fr.scheduled_date
                  ? formatClientDateTime(fr.scheduled_date, {
                      weekday: 'short',
                      month: 'short',
                      day: 'numeric',
                      hour: 'numeric',
                      minute: '2-digit',
                    })
                  : 'Schedule TBA';

                return (
                  <div
                    key={fr.id}
                    className="rounded-xl bg-[#071420] border border-[#35506B] p-3.5 space-y-2"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <h3 className="text-sm font-bold text-white [overflow-wrap:anywhere]">
                          {fr.name || 'Club Free Roll'}
                        </h3>
                        <p className="text-xs text-[#9FB3C8] inline-flex items-center gap-1 mt-0.5">
                          <Calendar className="w-3.5 h-3.5 flex-shrink-0" aria-hidden="true" />
                          <span>{scheduleText}</span>
                        </p>
                      </div>
                      {effectivePool > 0 && (
                        <div className="text-left sm:text-right flex-shrink-0">
                          <p className="text-sm font-extrabold text-[#F2F7FF]">
                            {formatFreerollMoney(effectivePool)} GTD
                          </p>
                          {progressiveAccrued > 0 && (
                            <p className="text-[11px] font-semibold text-[#BDD0E2]">
                              +{formatFreerollMoney(progressiveAccrued)} Progressive
                            </p>
                          )}
                        </div>
                      )}
                    </div>

                    <p className="text-xs text-[#BDD0E2] [overflow-wrap:anywhere]">
                      {summarizeFreerollRule(fr)}
                    </p>

                    <div className="pt-0.5">
                      <Link
                        href={`/commander/freerolls/public/${encodeURIComponent(String(fr.id))}`}
                        className="inline-flex items-center gap-1.5 text-xs font-bold text-[#F2F7FF] underline hover:text-white"
                      >
                        <span>View Live Standings</span>
                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                      </Link>
                    </div>
                  </div>
                );
              })}
            </div>
          </SatinPanel>
        )}
      </main>
    </div>
  );
}
