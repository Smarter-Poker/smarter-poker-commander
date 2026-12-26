/**
 * Player AI Insights Card
 * Lazy-loaded #SMARTERDESIGN card for Member Profile (/commander/members/[id]).
 *
 * Fetches /api/commander/ai/recommendations/[playerId]?venue_id=[venueId] via
 * commanderFetchJSON + apiData + asArray, derives Preferred Visit Window and
 * Engagement / Churn Risk badge, and provides a 1-tap "Send Come-Back Offer"
 * drawer that awards a comp via POST /api/commander/comps/transactions and
 * optionally sends an SMS invitation via POST /api/commander/notifications/send.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Sparkles, Clock, Gamepad2, Gift, Send, CheckCircle2,
  Loader2, AlertTriangle, ChevronDown, ChevronUp, RefreshCw,
} from 'lucide-react';
import { commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, asObject } from '../../../lib/commander/apiShape';

const OFFER_AMOUNTS = [10, 25, 50];

const RISK_BADGE_MAP = {
  low: {
    label: 'Low Risk',
    color: '#F2F7FF',
    bgClass: 'bg-[#0C55C0]/15 border-[#1054AE]/40 text-[#F2F7FF]',
  },
  watch: {
    label: 'Watch',
    color: '#F2F7FF',
    bgClass: 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]',
  },
  at_risk: {
    label: 'At Risk',
    color: '#EF4444',
    bgClass: 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]',
  },
};

function formatGameLabel(gameType, stakes) {
  const gt = gameType ? String(gameType).trim().toUpperCase() : '';
  const st = stakes ? String(stakes).trim() : '';
  if (gt && st) return `${gt} ${st}`;
  if (gt) return gt;
  if (st) return st;
  return 'Not Enough Play Data';
}

function inferVisitWindow(profile, sessions) {
  if (profile?.preferred_visit_window) {
    return String(profile.preferred_visit_window);
  }
  const list = asArray(sessions);
  if (list.length === 0) return 'Flexible Schedule';
  const buckets = {
    morning: 0,
    afternoon: 0,
    evening: 0,
    late_night: 0,
  };
  for (const s of list) {
    const raw = s?.started_at || s?.check_in_at;
    if (!raw) continue;
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) continue;
    const hr = d.getHours();
    if (hr >= 6 && hr < 12) buckets.morning += 1;
    else if (hr >= 12 && hr < 18) buckets.afternoon += 1;
    else if (hr >= 18 && hr < 23) buckets.evening += 1;
    else buckets.late_night += 1;
  }
  const top = Object.entries(buckets).sort((a, b) => b[1] - a[1])[0];
  if (!top || top[1] === 0) return 'Flexible Schedule';
  const labels = {
    morning: 'Mornings (6 AM - 12 PM)',
    afternoon: 'Afternoons (12 PM - 6 PM)',
    evening: 'Evenings (6 PM - 11 PM)',
    late_night: 'Late Night (11 PM - 6 AM)',
  };
  return labels[top[0]] || 'Flexible Schedule';
}

function inferRiskKey(profile, lastVisit, totalVisits, sessions) {
  const apiRisk = String(profile?.churn_risk || '').toLowerCase();
  if (apiRisk === 'high' || apiRisk === 'at_risk') return 'at_risk';
  if (apiRisk === 'medium' || apiRisk === 'watch') return 'watch';
  if (apiRisk === 'low') return 'low';

  let latestMs = null;
  if (lastVisit) {
    const t = new Date(lastVisit).getTime();
    if (Number.isFinite(t)) latestMs = t;
  }
  const list = asArray(sessions);
  for (const s of list) {
    const raw = s?.started_at || s?.check_in_at;
    if (!raw) continue;
    const t = new Date(raw).getTime();
    if (Number.isFinite(t) && (latestMs === null || t > latestMs)) {
      latestMs = t;
    }
  }

  const visits = Number(totalVisits || profile?.total_sessions || list.length || 0);
  if (latestMs !== null) {
    const daysSince = Math.max(0, Math.floor((Date.now() - latestMs) / 86400000));
    if (daysSince >= 28) return 'at_risk';
    if (daysSince >= 14) return 'watch';
    return 'low';
  }
  return visits <= 1 ? 'watch' : 'low';
}

function formatRecommendationBadge(type) {
  const key = String(type || 'game').toLowerCase();
  if (key === 'stakes') return 'Stakes';
  if (key === 'venue') return 'Venue';
  if (key === 'promo' || key === 'promotion') return 'Promo';
  if (key === 'training') return 'Coaching';
  return 'Game';
}

export default function PlayerAiInsightsCard({
  playerId,
  memberId,
  venueId,
  memberName = 'Player',
  memberPhone = '',
  lastVisit = null,
  totalVisits = 0,
  sessions = [],
  onOfferSent,
}) {
  const [loading, setLoading] = useState(false);
  const [profile, setProfile] = useState(null);
  const [recommendations, setRecommendations] = useState([]);
  const [unavailableReason, setUnavailableReason] = useState('');

  // Come-Back Offer inline drawer state
  const [offerOpen, setOfferOpen] = useState(false);
  const [selectedAmount, setSelectedAmount] = useState(25);
  const [smsNote, setSmsNote] = useState('');
  const [sendSms, setSendSms] = useState(Boolean(memberPhone));
  const [sendingOffer, setSendingOffer] = useState(false);
  const [offerSentAmount, setOfferSentAmount] = useState(null);
  const [offerFeedback, setOfferFeedback] = useState(null);

  useEffect(() => {
    setSendSms(Boolean(memberPhone));
  }, [memberPhone]);

  const validPlayerUuid = useMemo(() => {
    if (typeof playerId !== 'string') return null;
    const trimmed = playerId.trim();
    if (!trimmed || trimmed.startsWith('member:')) return null;
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)
      ? trimmed
      : null;
  }, [playerId]);

  const loadInsights = useCallback(async (signal) => {
    if (!validPlayerUuid || !venueId) return;
    setLoading(true);
    setUnavailableReason('');
    try {
      const validSignal = signal && typeof signal === 'object' && 'aborted' in signal ? signal : undefined;
      const json = await commanderFetchJSON(
        `/api/commander/ai/recommendations/${encodeURIComponent(validPlayerUuid)}?venue_id=${encodeURIComponent(venueId)}`,
        validSignal ? { signal: validSignal } : {}
      );
      const payload = apiData(json);
      const parsedProfile = asObject(payload.player_profile);
      const parsedRecs = asArray(payload.recommendations);
      setProfile(Object.keys(parsedProfile).length > 0 ? parsedProfile : null);
      setRecommendations(parsedRecs);
      if (payload.no_activity) setUnavailableReason('No AI Play History Recorded Yet At This Venue');
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setProfile(null);
      setRecommendations([]);
      setUnavailableReason('No AI Play History Recorded Yet At This Venue');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [validPlayerUuid, venueId]);

  useEffect(() => {
    if (!validPlayerUuid || !venueId) return;
    const controller = new AbortController();
    loadInsights(controller.signal);
    return () => controller.abort();
  }, [validPlayerUuid, venueId, loadInsights]);

  const riskKey = useMemo(
    () => inferRiskKey(profile, lastVisit, totalVisits, sessions),
    [profile, lastVisit, totalVisits, sessions]
  );
  const riskMeta = RISK_BADGE_MAP[riskKey] || RISK_BADGE_MAP.low;

  const favoriteGameLabel = useMemo(
    () => formatGameLabel(profile?.preferred_game_type, profile?.preferred_stakes),
    [profile]
  );

  const preferredWindow = useMemo(
    () => inferVisitWindow(profile, sessions),
    [profile, sessions]
  );

  const handleSendComeBackOffer = async () => {
    if (!venueId || (!validPlayerUuid && !memberId) || sendingOffer) return;
    const amount = Number(selectedAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setOfferFeedback({ type: 'error', text: 'Select A Valid Come-Back Offer Amount' });
      return;
    }

    setSendingOffer(true);
    setOfferFeedback(null);

    try {
      const description = smsNote.trim()
        ? `Come-Back Offer ($${amount} Free Time / Comps) - ${smsNote.trim()}`
        : `Come-Back Offer ($${amount} Free Time / Comps)`;

      await commanderFetchJSON('/api/commander/comps/transactions', {
        method: 'POST',
        body: JSON.stringify({
          venue_id: venueId,
          player_id: validPlayerUuid || memberId,
          member_id: memberId || undefined,
          amount,
          description,
        }),
      });

      let smsDelivered = false;
      const trimmedPhone = String(memberPhone || '').trim();
      if (sendSms && (trimmedPhone || validPlayerUuid)) {
        const defaultSms = `Hi ${memberName}, We Added $${amount} In Free Time & Comps To Your Account. Come Back To The Tables Soon!`;
        const messageBody = smsNote.trim()
          ? `${smsNote.trim()} ($${amount} Come-Back Comp Added To Your Account)`
          : defaultSms;
        try {
          await commanderFetchJSON('/api/commander/notifications/send', {
            method: 'POST',
            body: JSON.stringify({
              venue_id: venueId,
              ...(validPlayerUuid ? { player_id: validPlayerUuid } : {}),
              ...(trimmedPhone ? { phone: trimmedPhone } : {}),
              type: 'promotion',
              channels: trimmedPhone
                ? (validPlayerUuid ? ['sms', 'in_app'] : ['sms'])
                : ['in_app'],
              title: 'Special Come-Back Offer',
              message: messageBody,
              metadata: { source: 'member_ai_come_back_offer', comp_amount: amount },
            }),
          });
          smsDelivered = true;
        } catch (smsErr) {
          console.warn('[PlayerAiInsightsCard] SMS dispatch skipped:', smsErr?.message || smsErr);
        }
      }

      setOfferSentAmount(amount);
      setOfferOpen(false);
      setSmsNote('');
      const successMsg = smsDelivered
        ? `Sent $${amount} Come-Back Comp And SMS To ${memberName}`
        : `Issued $${amount} Come-Back Comp To ${memberName}`;
      setOfferFeedback({ type: 'success', text: successMsg });
      if (typeof onOfferSent === 'function') {
        onOfferSent({ amount, smsDelivered, message: successMsg });
      }
    } catch (err) {
      setOfferFeedback({
        type: 'error',
        text: err?.message || 'Failed To Issue Come-Back Offer',
      });
    } finally {
      setSendingOffer(false);
    }
  };

  return (
    <section
      aria-label="AI Player Insights"
      className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 space-y-4"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-[#132A42] border border-[#2A4560] flex items-center justify-center">
            <Sparkles className="w-4 h-4 text-[#F2F7FF]" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-[#F2F7FF]">AI Player Insights</h3>
            <p className="text-xs text-[#9FB3C8]">Play Preferences, Retention Risk & Quick Offers</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className={`inline-flex items-center gap-1.5 text-xs font-bold px-2.5 py-1 rounded-full border ${riskMeta.bgClass}`}>
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: riskMeta.color }} />
            {riskMeta.label}
          </span>
          {offerSentAmount !== null && (
            <span className="inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1 rounded-full bg-[#0C55C0]/15 border border-[#1054AE]/40 text-[#F2F7FF]">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Offer Sent
            </span>
          )}
          <button
            type="button"
            onClick={() => loadInsights()}
            disabled={loading}
            aria-label="Refresh AI Insights"
            className="p-2 rounded-lg bg-[#132A42] border border-[#2A4560] text-[#BDD0E2] hover:text-[#F2F7FF] disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Key Metrics */}
      {loading ? (
        <div className="py-6 flex items-center justify-center gap-2 text-xs text-[#BDD0E2]">
          <Loader2 className="w-4 h-4 text-[#F2F7FF] animate-spin" />
          <span>Analyzing Player Activity...</span>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="bg-[#040D18] border border-[#2A4560] rounded-xl p-3 flex items-start gap-2.5">
              <Gamepad2 className="w-4 h-4 text-[#F2F7FF] shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-xs text-[#9FB3C8]">Favorite Game & Stakes</p>
                <p className="text-sm font-bold text-[#F2F7FF] truncate mt-0.5">{favoriteGameLabel}</p>
              </div>
            </div>
            <div className="bg-[#040D18] border border-[#2A4560] rounded-xl p-3 flex items-start gap-2.5">
              <Clock className="w-4 h-4 text-[#F2F7FF] shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-xs text-[#9FB3C8]">Preferred Visit Window</p>
                <p className="text-sm font-bold text-[#F2F7FF] truncate mt-0.5">{preferredWindow}</p>
              </div>
            </div>
          </div>

          {/* Recommendations List */}
          <div className="space-y-2">
            <p className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">
              Recommended Games & Promos
            </p>
            {recommendations.length > 0 ? (
              <div className="space-y-2">
                {recommendations.slice(0, 4).map((rec, idx) => {
                  const recData = asObject(rec?.data);
                  const headline = recData.game_type
                    ? formatGameLabel(recData.game_type, recData.suggested_stakes || recData.stakes)
                    : (recData.topic || recData.table_vibe || 'Tailored Room Offer');
                  const matchPct = Number.isFinite(Number(rec?.score))
                    ? `${Math.round(Number(rec.score) * 100)}% Match`
                    : null;
                  return (
                    <div
                      key={`${rec?.type || 'rec'}-${idx}`}
                      className="bg-[#040D18] border border-[#2A4560] rounded-xl px-3.5 py-2.5 flex items-start justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-semibold px-2 py-0.5 rounded bg-[#132A42] text-[#F2F7FF]">
                            {formatRecommendationBadge(rec?.type)}
                          </span>
                          <span className="text-sm font-semibold text-[#F2F7FF] truncate">
                            {headline}
                          </span>
                        </div>
                        {rec?.reason && (
                          <p className="text-xs text-[#BDD0E2] mt-1">{rec.reason}</p>
                        )}
                      </div>
                      {matchPct && (
                        <span className="text-xs font-bold text-[#F2F7FF] whitespace-nowrap shrink-0">
                          {matchPct}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="bg-[#040D18] border border-[#2A4560] rounded-xl px-3.5 py-3 text-xs text-[#9FB3C8]">
                {unavailableReason || 'No Personalized Recommendations Available Yet'}
              </div>
            )}
          </div>
        </>
      )}

      {/* Feedback Banner */}
      {offerFeedback && (
        <div
          role="status"
          className={`rounded-xl px-3.5 py-2.5 text-xs font-semibold flex items-center gap-2 border ${
            offerFeedback.type === 'success'
              ? 'bg-[#0C55C0]/15 border-[#1054AE]/40 text-[#F2F7FF]'
              : 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
          }`}
        >
          {offerFeedback.type === 'success'
            ? <CheckCircle2 className="w-4 h-4 shrink-0" />
            : <AlertTriangle className="w-4 h-4 shrink-0" />}
          <span>{offerFeedback.text}</span>
        </div>
      )}

      {/* 1-Tap Send Come-Back Offer Control */}
      <div className="pt-2 border-t border-[#2A4560]">
        <button
          type="button"
          onClick={() => {
            setOfferOpen((prev) => !prev);
            setOfferFeedback(null);
          }}
          className="w-full py-2.5 px-4 rounded-xl bg-[#0C55C0] hover:bg-[#1054AE] text-[#F2F7FF] text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
        >
          <Gift className="w-4 h-4" />
          <span>Send Come-Back Offer</span>
          {offerOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </button>

        {offerOpen && (
          <div className="mt-3 bg-[#040D18] border border-[#445E77] rounded-xl p-3.5 space-y-3">
            <div>
              <p className="text-xs font-semibold text-[#BDD0E2] mb-2">
                Select Free Time / Comp Credit
              </p>
              <div className="grid grid-cols-3 gap-2">
                {OFFER_AMOUNTS.map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => setSelectedAmount(amt)}
                    className={`py-2.5 rounded-lg text-sm font-bold border transition-colors ${
                      selectedAmount === amt
                        ? 'bg-[#1054AE] border-[#1054AE] text-[#F2F7FF]'
                        : 'bg-[#132A42] border-[#2A4560] text-[#BDD0E2] hover:text-[#F2F7FF]'
                    }`}
                  >
                    ${amt}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label htmlFor="ai-come-back-note" className="block text-xs text-[#BDD0E2] mb-1">
                Optional SMS Note
              </label>
              <input
                id="ai-come-back-note"
                type="text"
                value={smsNote}
                onChange={(e) => setSmsNote(e.target.value)}
                placeholder="Optional Personal Note For Player..."
                className="w-full px-3 py-2 bg-[#0A1829] border border-[#445E77] rounded-lg text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:outline-none focus:border-[#1054AE]"
              />
            </div>

            <label className="flex items-center gap-2 text-xs text-[#BDD0E2] cursor-pointer">
              <input
                type="checkbox"
                checked={sendSms}
                onChange={(e) => setSendSms(e.target.checked)}
              />
              <span>
                {memberPhone
                  ? `Also Send SMS Notification (${memberPhone})`
                  : 'Also Send In-App Notification'}
              </span>
            </label>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setOfferOpen(false)}
                disabled={sendingOffer}
                className="px-4 py-2.5 rounded-lg bg-[#132A42] text-[#BDD0E2] text-sm font-semibold disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSendComeBackOffer}
                disabled={sendingOffer}
                className="flex-1 py-2.5 px-4 rounded-lg bg-[#0C55C0] hover:bg-[#0C55C0] text-[#F2F7FF] text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {sendingOffer ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                <span>Issue ${selectedAmount} Offer</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
