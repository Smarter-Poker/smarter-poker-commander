/**
 * Player Reputation
 * /commander/reputation
 * Staff view of venue-scoped player reputation scores + searchable member picker
 * to log first and repeat reviews in dark #SMARTERDESIGN theme.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Star, Loader2, ChevronDown, ChevronUp, Plus, X, Send,
  Search, RefreshCw, Users, Award, MessageSquare, CheckCircle2,
  Circle, AlertTriangle
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { busEmit } from '../../src/engine/EventBus';
import { broadcastChange, useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import { getStaffData, getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import useDebounce from '../../src/hooks/useDebounce';
import {
  apiData, asArray, asNumber, apiFailed, apiError, readJson
} from '../../src/lib/commander/apiShape';

const RATING_LABELS = {
  reliability: { label: 'Reliability', desc: 'Shows Up, Stays Committed' },
  sportsmanship: { label: 'Sportsmanship', desc: 'Handles Wins And Losses Well' },
  etiquette: { label: 'Etiquette', desc: 'Follows Rules, Tips Dealers' },
  communication: { label: 'Communication', desc: 'Clear And Responsive' }
};

const CONTEXT_LABELS = {
  cash_game: 'Cash Game',
  tournament: 'Tournament',
  home_game: 'Home Game',
  general: 'General'
};

const REVIEWER_LABELS = {
  staff: 'Staff',
  manager: 'Manager',
  dealer: 'Dealer',
  player: 'Player'
};

const EMPTY_FORM = {
  reliability: 4,
  sportsmanship: 4,
  etiquette: 4,
  communication: 4,
  comment: '',
  context: 'cash_game'
};

function extractErrorText(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

function formatDate(iso) {
  if (!iso) return 'Unknown Date';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Unknown Date';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function scoreColor(score) {
  const n = Number(score) || 0;
  if (n >= 4) return '#10B981';
  if (n >= 3) return '#00D4FF';
  if (n >= 2) return '#3B82F6';
  return '#EF4444';
}

function memberDisplayName(m) {
  if (!m) return 'Club Member';
  return m.name || `${m.first_name || ''} ${m.last_name || ''}`.trim() || 'Club Member';
}

function StarRow({ value, onChange, label, desc }) {
  return (
    <div className="flex items-center justify-between gap-2 py-1">
      <div className="min-w-0">
        <p className="text-xs font-semibold text-[#F2F7FF]">{label}</p>
        {desc && <p className="text-xs text-[#9FB3C8]">{desc}</p>}
      </div>
      <div className="flex items-center gap-0.5 shrink-0" role="radiogroup" aria-label={label}>
        {[1, 2, 3, 4, 5].map((n) => {
          const active = n <= value;
          return (
            <button
              key={n}
              type="button"
              onClick={() => onChange(n)}
              aria-label={`${label} ${n} Of 5`}
              aria-pressed={active}
              className="min-w-[44px] min-h-[44px] rounded-lg flex items-center justify-center hover:bg-[#132A42] active:bg-[#1B3753] transition-colors"
            >
              <Star
                className="w-5 h-5"
                fill={active ? '#00D4FF' : 'none'}
                color={active ? '#00D4FF' : '#445E77'}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function PlayerReputation() {
  useEffect(() => { busEmit.sessionStart('commander-reputation'); }, []);
  const router = useRouter();

  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [scores, setScores] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);

  // Filters & sorting
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState('highest');
  const [contextFilter, setContextFilter] = useState('all');

  // Expanded player reviews
  const [expandedId, setExpandedId] = useState(null);
  const [expandedReviews, setExpandedReviews] = useState({});
  const [reviewLoadErrors, setReviewLoadErrors] = useState({});
  const [loadingReviewsId, setLoadingReviewsId] = useState(null);

  // Inline review form for existing scored player
  const [showReviewForm, setShowReviewForm] = useState(null);
  const [reviewForm, setReviewForm] = useState(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);

  // New Review Modal (RP-P0-1: allows logging first review for ANY member)
  const [showNewModal, setShowNewModal] = useState(false);
  const [memberSearch, setMemberSearch] = useState('');
  const debouncedMemberSearch = useDebounce(memberSearch, 250);
  const [memberResults, setMemberResults] = useState([]);
  const [searchingMembers, setSearchingMembers] = useState(false);
  const [selectedMember, setSelectedMember] = useState(null);
  const [modalForm, setModalForm] = useState(EMPTY_FORM);
  const [modalSubmitting, setModalSubmitting] = useState(false);

  // Toast
  const [toast, setToast] = useState(null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  // Auth guard
  useEffect(() => {
    const stored = getStaffSession();
    const staffData = getStaffData();
    if (!stored || !staffData?.venue_id) {
      router.push('/commander/login').catch((e) => console.warn('[Reputation] Redirect warning:', e?.message || e));
      return;
    }
    setStaff(staffData);
    setVenueId(staffData.venue_id);
  }, [router]);

  const fetchScores = useCallback(async (signal) => {
    if (!venueId) return;
    setLoading(true);
    setLoadError(null);
    try {
      const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch(
        `/api/commander/reputation?venue_id=${encodeURIComponent(venueId)}`,
        fetchOpts
      );
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setLoadError(apiError(res, json, 'Player Reputation'));
        return;
      }
      setScores(asArray(apiData(json).scores));
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setLoadError('Could Not Load Player Reputation');
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    fetchScores(controller.signal);
    return () => controller.abort();
  }, [venueId, fetchScores]);

  // RP-P0-2: Live sync across tabs & devices
  useCommanderSync(venueId || '', () => fetchScores(), { entities: ['members'] });

  // Member search inside New Review modal
  useEffect(() => {
    if (!showNewModal || !venueId) return;
    let active = true;
    const runSearch = async () => {
      setSearchingMembers(true);
      try {
        const q = debouncedMemberSearch.trim();
        const res = await commanderFetch(
          `/api/commander/members/search?q=${encodeURIComponent(q)}&venue_id=${encodeURIComponent(venueId)}&limit=12`
        );
        const json = await readJson(res);
        if (!active || apiFailed(res, json)) return;
        const dataObj = apiData(json);
        const list = Array.isArray(json?.data)
          ? json.data
          : asArray(dataObj.members).length > 0
            ? asArray(dataObj.members)
            : asArray(json?.members);
        setMemberResults(list);
      } catch {
        if (active) setMemberResults([]);
      } finally {
        if (active) setSearchingMembers(false);
      }
    };
    runSearch();
    return () => { active = false; };
  }, [showNewModal, venueId, debouncedMemberSearch]);

  const fetchReviews = useCallback(async (playerId) => {
    if (!playerId || !venueId) return;
    setLoadingReviewsId(playerId);
    setReviewLoadErrors((prev) => ({ ...prev, [playerId]: null }));
    try {
      const res = await commanderFetch(
        `/api/commander/reputation?player_id=${encodeURIComponent(playerId)}&venue_id=${encodeURIComponent(venueId)}`
      );
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setReviewLoadErrors((prev) => ({
          ...prev,
          [playerId]: extractErrorText(json, 'Could Not Load Reviews')
        }));
        return;
      }
      setExpandedReviews((prev) => ({
        ...prev,
        [playerId]: asArray(apiData(json).recent_reviews)
      }));
    } catch {
      setReviewLoadErrors((prev) => ({
        ...prev,
        [playerId]: 'Network Error Loading Reviews'
      }));
    } finally {
      setLoadingReviewsId(null);
    }
  }, [venueId]);

  const toggleExpand = (playerId) => {
    if (expandedId === playerId) {
      setExpandedId(null);
    } else {
      setExpandedId(playerId);
      if (!expandedReviews[playerId]) fetchReviews(playerId);
    }
  };

  // Inline review submit (for already-scored player)
  const submitInlineReview = async () => {
    if (!showReviewForm || !venueId) return;
    setSubmitting(true);
    try {
      const res = await commanderFetch('/api/commander/reputation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          player_id: showReviewForm,
          venue_id: venueId,
          ...reviewForm
        })
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', text: extractErrorText(json, 'Failed To Submit Review') });
        return;
      }
      const targetId = showReviewForm;
      setShowReviewForm(null);
      setReviewForm(EMPTY_FORM);
      setToast({ type: 'success', text: 'Review Submitted Successfully' });
      fetchScores();
      fetchReviews(targetId);
      broadcastChange('members');
    } catch {
      setToast({ type: 'error', text: 'Network Error Submitting Review' });
    } finally {
      setSubmitting(false);
    }
  };

  // Modal review submit (first or repeat review for ANY club member)
  const submitModalReview = async (e) => {
    e.preventDefault();
    if (!selectedMember || !venueId) return;
    setModalSubmitting(true);
    try {
      const res = await commanderFetch('/api/commander/reputation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          member_id: selectedMember.id,
          player_id: selectedMember.user_id || selectedMember.id,
          venue_id: venueId,
          ...modalForm
        })
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', text: extractErrorText(json, 'Failed To Submit Review') });
        return;
      }
      setShowNewModal(false);
      setSelectedMember(null);
      setMemberSearch('');
      setModalForm(EMPTY_FORM);
      setToast({ type: 'success', text: 'Player Review Logged Successfully' });
      fetchScores();
      broadcastChange('members');
    } catch {
      setToast({ type: 'error', text: 'Network Error Submitting Review' });
    } finally {
      setModalSubmitting(false);
    }
  };

  const openNewReviewModal = () => {
    setSelectedMember(null);
    setMemberSearch('');
    setModalForm(EMPTY_FORM);
    setShowNewModal(true);
  };

  const filteredScores = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = scores.filter((s) => {
      if (contextFilter !== 'all') {
        const contexts = asArray(s.contexts);
        if (contexts.length > 0 && !contexts.includes(contextFilter)) return false;
      }
      if (!q) return true;
      const hay = [s.player_name, s.member_number].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(q);
    });

    const sorted = [...list];
    if (sortBy === 'lowest') {
      sorted.sort((a, b) => asNumber(a.overall_score, 0) - asNumber(b.overall_score, 0));
    } else if (sortBy === 'most_reviews') {
      sorted.sort((a, b) => asNumber(b.total_reviews, 0) - asNumber(a.total_reviews, 0));
    } else {
      sorted.sort((a, b) => asNumber(b.overall_score, 0) - asNumber(a.overall_score, 0));
    }
    return sorted;
  }, [scores, searchQuery, sortBy, contextFilter]);

  const kpis = useMemo(() => {
    const totalPlayers = scores.length;
    const totalReviews = scores.reduce((sum, s) => sum + asNumber(s.venue_review_count ?? s.total_reviews, 0), 0);
    const avgScore = totalPlayers > 0
      ? Math.round((scores.reduce((sum, s) => sum + asNumber(s.overall_score, 0), 0) / totalPlayers) * 100) / 100
      : 0;
    const highRated = scores.filter((s) => asNumber(s.overall_score, 0) >= 4).length;
    return { totalPlayers, totalReviews, avgScore, highRated };
  }, [scores]);

  return (
    <CommanderLayout title="Player Reputation" backHref="/commander/dashboard?card=reports">
      <SEOHead
        title="Commander - Player Reputation"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-['Inter']">
        <PageBar
          title="Player Reputation"
          summary="Track Player Sportsmanship, Reliability, Etiquette, And Communication. Log Reviews For Any Club Member At Your Venue."
          status={loading ? 'Loading Reputation...' : `${kpis.totalPlayers} Reviewed Players`}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <button
            type="button"
            onClick={openNewReviewModal}
            className="min-h-[44px] px-4 rounded-xl bg-[#0C55C0] hover:bg-[#0A4AA8] text-white text-sm font-semibold inline-flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            New Review
          </button>
          <button
            type="button"
            onClick={() => fetchScores()}
            className="w-11 h-11 rounded-xl bg-[#132A42] border border-[#445E77] flex items-center justify-center active:bg-[#1B3753]"
            aria-label="Refresh Reputation"
          >
            <RefreshCw className={`w-5 h-5 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} />
          </button>
        </PageBar>

        <div className="max-w-5xl mx-auto px-4 py-4 space-y-4">
          {loadError ? (
            <LoadError message={loadError} onRetry={() => fetchScores()} />
          ) : (
            <>
              {/* KPI Strip */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 text-center">
                  <Users className="w-5 h-5 text-[#86DAFF] mx-auto mb-1" />
                  <p className="text-2xl font-bold text-white">{loading ? '...' : kpis.totalPlayers}</p>
                  <p className="text-xs text-[#BDD0E2]">Reviewed Players</p>
                </div>
                <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 text-center">
                  <Star className="w-5 h-5 text-[#00D4FF] mx-auto mb-1" />
                  <p className="text-2xl font-bold text-[#00D4FF]">{loading ? '...' : kpis.avgScore.toFixed(2)}</p>
                  <p className="text-xs text-[#BDD0E2]">Average Score</p>
                </div>
                <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 text-center">
                  <MessageSquare className="w-5 h-5 text-[#3B82F6] mx-auto mb-1" />
                  <p className="text-2xl font-bold text-white">{loading ? '...' : kpis.totalReviews}</p>
                  <p className="text-xs text-[#BDD0E2]">Venue Reviews</p>
                </div>
                <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 text-center">
                  <Award className="w-5 h-5 text-[#10B981] mx-auto mb-1" />
                  <p className="text-2xl font-bold text-[#10B981]">{loading ? '...' : kpis.highRated}</p>
                  <p className="text-xs text-[#BDD0E2]">Top-Rated (4.0+)</p>
                </div>
              </div>

              {/* Search, Sort & Context Filter Controls */}
              <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
                  <div className="relative md:col-span-6">
                    <Search className="w-4 h-4 text-[#9FB3C8] absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search Reviewed Players..."
                      aria-label="Search Reviewed Players"
                      className="w-full pl-10 pr-9 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white placeholder-[#9FB3C8] focus:border-[#1981EC] focus:outline-none"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#BDD0E2]"
                        aria-label="Clear Search"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  <div className="md:col-span-3">
                    <select
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value)}
                      aria-label="Sort Players"
                      className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:border-[#1981EC] focus:outline-none"
                    >
                      <option value="highest">Highest Rated</option>
                      <option value="lowest">Lowest Rated</option>
                      <option value="most_reviews">Most Reviews</option>
                    </select>
                  </div>

                  <div className="md:col-span-3">
                    <select
                      value={contextFilter}
                      onChange={(e) => setContextFilter(e.target.value)}
                      aria-label="Filter By Game Context"
                      className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:border-[#1981EC] focus:outline-none"
                    >
                      <option value="all">All Contexts</option>
                      <option value="cash_game">Cash Game</option>
                      <option value="tournament">Tournament</option>
                      <option value="home_game">Home Game</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Player Score List */}
              {loading ? (
                <div className="py-16 flex flex-col items-center justify-center gap-3 text-[#9FB3C8]">
                  <Loader2 className="w-7 h-7 animate-spin text-[#00D4FF]" />
                  <p className="text-sm font-medium">Loading Reputation Scores...</p>
                </div>
              ) : filteredScores.length === 0 ? (
                <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-10 text-center space-y-3">
                  <Star className="w-10 h-10 text-[#00D4FF] mx-auto" />
                  <p className="text-base font-bold text-white">
                    {scores.length === 0 ? 'No Player Reviews Logged Yet' : 'No Matching Players Found'}
                  </p>
                  <p className="text-sm text-[#BDD0E2] max-w-md mx-auto">
                    {scores.length === 0
                      ? 'Start Building Your Venue Reputation Directory By Logging A Review For Any Club Member.'
                      : 'Adjust Your Search Or Context Filter, Or Log A New Review Below.'}
                  </p>
                  <button
                    type="button"
                    onClick={openNewReviewModal}
                    className="min-h-[44px] px-5 rounded-xl bg-[#0C55C0] hover:bg-[#0A4AA8] text-white text-sm font-semibold inline-flex items-center gap-2"
                  >
                    <Plus className="w-4 h-4" />
                    Log First Player Review
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredScores.map((s) => {
                    const isExpanded = expandedId === s.player_id;
                    const reviews = asArray(expandedReviews[s.player_id]);
                    const revErr = reviewLoadErrors[s.player_id];
                    const overallNum = asNumber(s.overall_score, 0);
                    const badgeTone = scoreColor(overallNum);

                    return (
                      <div
                        key={s.player_id}
                        className="bg-[#0A1829] border border-[#445E77] rounded-2xl overflow-hidden"
                      >
                        <button
                          type="button"
                          onClick={() => toggleExpand(s.player_id)}
                          className="w-full p-4 flex items-center gap-3.5 text-left hover:bg-[#0F2236] transition-colors"
                          aria-expanded={isExpanded}
                        >
                          <div
                            className="w-12 h-12 rounded-full flex items-center justify-center shrink-0 font-extrabold text-sm"
                            style={{
                              backgroundColor: `${badgeTone}20`,
                              border: `2px solid ${badgeTone}`,
                              color: badgeTone
                            }}
                          >
                            {overallNum.toFixed(1)}
                          </div>

                          <div className="flex-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-bold text-white truncate">
                                {s.player_name || 'Club Member'}
                              </span>
                              {s.member_number && (
                                <span className="text-xs font-mono px-2 py-0.5 rounded bg-[#132A42] border border-[#445E77] text-[#BDD0E2]">
                                  #{s.member_number}
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-[#9FB3C8] mt-0.5">
                              {asNumber(s.venue_review_count ?? s.total_reviews, 0)} Venue Reviews
                              {s.latest_review_at ? ` • Last Updated ${formatDate(s.latest_review_at)}` : ''}
                            </p>
                          </div>

                          <div className="hidden sm:flex items-center gap-0.5 shrink-0" aria-label={`Score ${overallNum.toFixed(1)} Out Of 5`}>
                            {[1, 2, 3, 4, 5].map((n) => (
                              <Star
                                key={n}
                                className="w-4 h-4"
                                fill={n <= Math.round(overallNum) ? '#00D4FF' : 'none'}
                                color={n <= Math.round(overallNum) ? '#00D4FF' : '#445E77'}
                              />
                            ))}
                          </div>

                          {isExpanded ? (
                            <ChevronUp className="w-5 h-5 text-[#BDD0E2] shrink-0" />
                          ) : (
                            <ChevronDown className="w-5 h-5 text-[#BDD0E2] shrink-0" />
                          )}
                        </button>

                        {isExpanded && (
                          <div className="px-4 pb-4 pt-3 border-t border-[#445E77]/60 space-y-4">
                            {/* Category Breakdown */}
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                              {Object.entries(RATING_LABELS).map(([key, cfg]) => {
                                const val = asNumber(s[`${key}_avg`], 0);
                                return (
                                  <div
                                    key={key}
                                    className="p-3 rounded-xl bg-[#0F2236] border border-[#445E77]/70 text-center"
                                  >
                                    <p className="text-lg font-extrabold" style={{ color: scoreColor(val) }}>
                                      {val.toFixed(1)}
                                    </p>
                                    <p className="text-xs text-[#BDD0E2]">{cfg.label}</p>
                                  </div>
                                );
                              })}
                            </div>

                            {/* Verification Badges */}
                            <div className="flex flex-wrap gap-2">
                              {[
                                { label: 'ID Verified', verified: Boolean(s.id_verified) },
                                { label: 'Phone Verified', verified: Boolean(s.phone_verified) },
                                { label: 'Payment Verified', verified: Boolean(s.payment_verified) }
                              ].map((v) => (
                                <span
                                  key={v.label}
                                  className={`inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-lg border ${
                                    v.verified
                                      ? 'bg-[#10B981]/15 text-[#34D399] border-[#10B981]/40'
                                      : 'bg-[#132A42] text-[#9FB3C8] border-[#445E77]'
                                  }`}
                                >
                                  {v.verified ? (
                                    <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981]" />
                                  ) : (
                                    <Circle className="w-3.5 h-3.5 text-[#5A7590]" />
                                  )}
                                  {v.label}
                                </span>
                              ))}
                            </div>

                            {/* Recent Venue Reviews */}
                            <div className="space-y-2">
                              <p className="text-xs font-bold uppercase tracking-wider text-[#9FB3C8]">
                                Recent Venue Reviews
                              </p>
                              {loadingReviewsId === s.player_id ? (
                                <div className="py-3 flex items-center gap-2 text-xs text-[#9FB3C8]">
                                  <Loader2 className="w-4 h-4 animate-spin text-[#00D4FF]" />
                                  Loading Reviews...
                                </div>
                              ) : revErr ? (
                                <p className="text-xs text-[#EF4444]">{revErr}</p>
                              ) : reviews.length === 0 ? (
                                <p className="text-xs text-[#9FB3C8]">No Detailed Comments Recorded Yet.</p>
                              ) : (
                                <div className="space-y-2">
                                  {reviews.slice(0, 5).map((r, idx) => (
                                    <div
                                      key={r.id || idx}
                                      className="p-3 rounded-xl bg-[#0F2236] border border-[#445E77]/60 space-y-1"
                                    >
                                      <div className="flex items-center justify-between text-xs text-[#9FB3C8]">
                                        <span className="font-semibold text-[#86DAFF]">
                                          {REVIEWER_LABELS[r.reviewer_type] || 'Staff'} • {CONTEXT_LABELS[r.context] || 'General'}
                                        </span>
                                        <span>{formatDate(r.created_at)}</span>
                                      </div>
                                      {r.comment && (
                                        <p className="text-sm text-[#F2F7FF]">&quot;{r.comment}&quot;</p>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>

                            {/* Inline Add Review Form */}
                            {showReviewForm === s.player_id ? (
                              <div className="bg-[#0F2236] border border-[#1981EC]/50 rounded-xl p-4 space-y-3">
                                <div className="flex items-center justify-between">
                                  <span className="text-sm font-bold text-white">Add Staff Review</span>
                                  <button
                                    type="button"
                                    onClick={() => setShowReviewForm(null)}
                                    className="w-9 h-9 rounded-lg flex items-center justify-center text-[#BDD0E2] hover:bg-[#132A42]"
                                    aria-label="Close Review Form"
                                  >
                                    <X className="w-4 h-4" />
                                  </button>
                                </div>

                                <div className="divide-y divide-[#445E77]/40">
                                  {Object.entries(RATING_LABELS).map(([key, cfg]) => (
                                    <StarRow
                                      key={key}
                                      label={cfg.label}
                                      desc={cfg.desc}
                                      value={reviewForm[key]}
                                      onChange={(v) => setReviewForm((f) => ({ ...f, [key]: v }))}
                                    />
                                  ))}
                                </div>

                                <select
                                  value={reviewForm.context}
                                  onChange={(e) => setReviewForm((f) => ({ ...f, context: e.target.value }))}
                                  aria-label="Review Game Context"
                                  className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:border-[#1981EC] focus:outline-none"
                                >
                                  <option value="cash_game">Cash Game</option>
                                  <option value="tournament">Tournament</option>
                                  <option value="home_game">Home Game</option>
                                </select>

                                <textarea
                                  value={reviewForm.comment}
                                  onChange={(e) => setReviewForm((f) => ({ ...f, comment: e.target.value }))}
                                  rows={2}
                                  placeholder="Comments (Optional)"
                                  aria-label="Review Comments"
                                  className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white placeholder-[#9FB3C8] focus:border-[#1981EC] focus:outline-none"
                                />

                                <button
                                  type="button"
                                  onClick={submitInlineReview}
                                  disabled={submitting}
                                  className="w-full min-h-[44px] rounded-xl bg-[#0C55C0] hover:bg-[#0A4AA8] text-white text-sm font-bold inline-flex items-center justify-center gap-2 disabled:opacity-50"
                                >
                                  {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                                  Submit Review
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => { setShowReviewForm(s.player_id); setReviewForm(EMPTY_FORM); }}
                                className="w-full min-h-[44px] rounded-xl bg-[#132A42] hover:bg-[#1B3753] border border-[#1981EC]/60 text-[#86DAFF] text-sm font-semibold inline-flex items-center justify-center gap-2"
                              >
                                <Plus className="w-4 h-4" />
                                Add Review
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>

        {/* New Review Modal With Searchable Member Picker (RP-P0-1) */}
        {showNewModal && (
          <div
            className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4 overflow-y-auto"
            role="dialog"
            aria-modal="true"
            aria-label="Log Player Review"
          >
            <form
              onSubmit={submitModalReview}
              className="w-full max-w-lg bg-[#0A1829] border border-[#445E77] rounded-2xl p-5 space-y-4 my-auto"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-white">Log Player Review</h2>
                <button
                  type="button"
                  onClick={() => setShowNewModal(false)}
                  className="w-10 h-10 rounded-lg flex items-center justify-center text-[#BDD0E2] hover:bg-[#132A42]"
                  aria-label="Close Log Review Modal"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Member Picker */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-[#BDD0E2]">Select Club Member</label>
                {selectedMember ? (
                  <div className="p-3 rounded-xl bg-[#0C55C0]/15 border border-[#1981EC]/60 flex items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-bold text-white">{memberDisplayName(selectedMember)}</p>
                      <p className="text-xs text-[#BDD0E2]">
                        {selectedMember.member_number ? `Member #${selectedMember.member_number}` : 'Club Member'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedMember(null)}
                      className="min-h-[38px] px-3 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#BDD0E2]"
                    >
                      Change
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="relative">
                      <Search className="w-4 h-4 text-[#9FB3C8] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={memberSearch}
                        onChange={(e) => setMemberSearch(e.target.value)}
                        placeholder="Search Member By Name, Phone, Or Member #..."
                        aria-label="Search Member To Review"
                        className="w-full pl-9 pr-8 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white placeholder-[#9FB3C8] focus:border-[#1981EC] focus:outline-none"
                      />
                      {memberSearch && (
                        <button
                          type="button"
                          onClick={() => setMemberSearch('')}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#BDD0E2]"
                          aria-label="Clear Member Search"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>

                    <div className="max-h-44 overflow-y-auto space-y-1.5 pr-1">
                      {searchingMembers ? (
                        <div className="py-4 flex items-center justify-center gap-2 text-xs text-[#9FB3C8]">
                          <Loader2 className="w-4 h-4 animate-spin text-[#00D4FF]" />
                          Searching Members...
                        </div>
                      ) : memberResults.length === 0 ? (
                        <p className="py-3 text-center text-xs text-[#9FB3C8]">
                          No Members Found. Try Typing A Member Name Or Number.
                        </p>
                      ) : (
                        memberResults.map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => setSelectedMember(m)}
                            className="w-full text-left p-2.5 rounded-xl bg-[#0F2236] hover:bg-[#132A42] border border-[#445E77]/70 flex items-center justify-between gap-2"
                          >
                            <div>
                              <p className="text-sm font-semibold text-white">{memberDisplayName(m)}</p>
                              <p className="text-xs text-[#9FB3C8]">
                                {m.member_number ? `#${m.member_number}` : 'Club Member'}
                                {m.phone ? ` • ${m.phone}` : ''}
                              </p>
                            </div>
                            <span className="text-xs font-semibold text-[#86DAFF]">Select</span>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Ratings */}
              <div className="bg-[#0F2236] border border-[#445E77]/70 rounded-xl px-3 py-2 divide-y divide-[#445E77]/40">
                {Object.entries(RATING_LABELS).map(([key, cfg]) => (
                  <StarRow
                    key={key}
                    label={cfg.label}
                    desc={cfg.desc}
                    value={modalForm[key]}
                    onChange={(v) => setModalForm((f) => ({ ...f, [key]: v }))}
                  />
                ))}
              </div>

              <div className="space-y-2.5">
                <select
                  value={modalForm.context}
                  onChange={(e) => setModalForm((f) => ({ ...f, context: e.target.value }))}
                  aria-label="New Review Context"
                  className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:border-[#1981EC] focus:outline-none"
                >
                  <option value="cash_game">Cash Game</option>
                  <option value="tournament">Tournament</option>
                  <option value="home_game">Home Game</option>
                </select>

                <textarea
                  value={modalForm.comment}
                  onChange={(e) => setModalForm((f) => ({ ...f, comment: e.target.value }))}
                  rows={2}
                  placeholder="Staff Notes Or Observations (Optional)"
                  aria-label="New Review Comments"
                  className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white placeholder-[#9FB3C8] focus:border-[#1981EC] focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowNewModal(false)}
                  className="min-h-[44px] px-4 rounded-xl bg-[#132A42] text-[#BDD0E2] text-sm font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!selectedMember || modalSubmitting}
                  className="min-h-[44px] px-5 rounded-xl bg-[#0C55C0] hover:bg-[#0A4AA8] text-white text-sm font-bold inline-flex items-center gap-2 disabled:opacity-40"
                >
                  {modalSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                  Submit Review
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Toast */}
        {toast && (
          <div
            role="status"
            className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl shadow-2xl border text-sm font-semibold flex items-center gap-2 max-w-sm ${
              toast.type === 'success'
                ? 'bg-[#0A1829] border-[#10B981] text-[#F2F7FF]'
                : 'bg-[#0A1829] border-[#EF4444] text-[#F2F7FF]'
            }`}
          >
            {toast.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-[#10B981] shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" />
            )}
            <span className="flex-1">{toast.text}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="text-[#BDD0E2] hover:text-white"
              aria-label="Dismiss Notification"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    </CommanderLayout>
  );
}
