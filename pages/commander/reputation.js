/**
 * Player Reputation
 * /commander/reputation
 * A room's own record of how its members behave: four 1-5 ratings per review,
 * logged by a manager against a member picked from the roster.
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/router';
import CommanderMetricCard from '../../src/components/commander/shared/CommanderMetricCard';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Star, Loader2, ChevronDown, ChevronUp, Plus, X, Send, Search, RefreshCw, CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace, { CobaltSection } from '../../src/components/commander/shared/CobaltWorkspace';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip, SatinDialog } from '../../src/components/commander/shared/Satin';
import { busEmit } from '../../src/engine/EventBus';
import { broadcastChange, useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import { getStaffData, getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import useDebounce from '../../src/hooks/useDebounce';
import {
  apiData, asArray, asNumber, apiFailed, apiError, readJson
} from '../../src/lib/commander/apiShape';
import { HARDWARE_SCAN_EVENT, isMemberCardScan } from '../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../src/lib/commander/scanFeedback';
import styles from '../../styles/ReputationPage.module.css';

export const RATING_FIELDS = [
  { key: 'reliability', label: 'Reliability', desc: 'Shows Up, Stays Committed' },
  { key: 'sportsmanship', label: 'Sportsmanship', desc: 'Handles Wins And Losses Well' },
  { key: 'etiquette', label: 'Etiquette', desc: 'Follows Rules, Tips Dealers' },
  { key: 'communication', label: 'Communication', desc: 'Clear And Responsive' },
];

export const CONTEXT_OPTIONS = [
  { value: 'cash_game', label: 'Cash Game' },
  { value: 'tournament', label: 'Tournament' },
  { value: 'home_game', label: 'Home Game' },
  { value: 'general', label: 'General' },
];
const CONTEXT_LABELS = Object.fromEntries(CONTEXT_OPTIONS.map((c) => [c.value, c.label]));

const REVIEWER_LABELS = { staff: 'Staff', manager: 'Manager', dealer: 'Dealer', player: 'Player' };
const COMMENT_LIMIT = 1000;
const HISTORY_PREVIEW = 3;

// A new review starts unrated: a prefilled 4 in every category was being
// saved as an opinion nobody had given.
export const EMPTY_FORM = Object.freeze({
  reliability: 0, sportsmanship: 0, etiquette: 0, communication: 0, comment: '', context: 'cash_game',
});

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
  if (n >= 4) return '#1054AE';
  if (n >= 3) return '#1054AE';
  if (n >= 2) return '#F87171';
  return '#EF4444';
}

function memberDisplayName(m) {
  if (!m) return 'Club Member';
  return m.name || m.player_name || `${m.first_name || ''} ${m.last_name || ''}`.trim() || 'Club Member';
}

/**
 * The member search also answers with floor staff and waitlist walk-ins for
 * the cashier and seating screens. A review needs a roster member, so only
 * rows that are a commander_members record can be picked.
 */
export function reviewableMembers(rows) {
  return asArray(rows).filter((m) => {
    if (!m || !m.id) return false;
    if (m._from_waitlist || String(m.id).startsWith('wl-')) return false;
    if (m._is_staff && String(m.id) === String(m._staff_id)) return false;
    return true;
  });
}

/** The body the API accepts: unrated categories are omitted, never sent as 0. */
export function buildReviewPayload(member, venueId, form) {
  const body = { member_id: member.id, player_id: member.id, venue_id: venueId, context: form.context };
  for (const { key } of RATING_FIELDS) {
    const n = Number(form[key]);
    if (Number.isInteger(n) && n >= 1 && n <= 5) body[key] = n;
  }
  const comment = String(form.comment || '').trim();
  if (comment) body.comment = comment.slice(0, COMMENT_LIMIT);
  return body;
}

export function ratedCount(form) {
  return RATING_FIELDS.filter(({ key }) => Number(form[key]) >= 1).length;
}

/** Venue summary from the per-player scores the API returned. */
export function summarize(scores) {
  const list = asArray(scores);
  const totalPlayers = list.length;
  const totalReviews = list.reduce((sum, s) => sum + asNumber(s.venue_review_count ?? s.total_reviews, 0), 0);
  const scored = list.filter((s) => asNumber(s.overall_score, 0) > 0);
  const avgScore = scored.length > 0
    ? Math.round((scored.reduce((sum, s) => sum + asNumber(s.overall_score, 0), 0) / scored.length) * 100) / 100
    : 0;
  const highRated = scored.filter((s) => asNumber(s.overall_score, 0) >= 4).length;
  return { totalPlayers, totalReviews, avgScore, highRated, hasScore: scored.length > 0 };
}

function StarRating({ label, desc, value, onChange, disabled }) {
  const refs = useRef([]);
  const current = Number(value) || 0;
  const move = (next) => {
    onChange(next);
    const target = refs.current[Math.max(next, 1) - 1];
    if (target) target.focus();
  };
  const onKeyDown = (e) => {
    let next = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = Math.min(5, current + 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = Math.max(1, current - 1);
    else if (e.key === 'Home') next = 1;
    else if (e.key === 'End') next = 5;
    else if (/^[1-5]$/.test(e.key)) next = Number(e.key);
    else if (e.key === 'Backspace' || e.key === 'Delete' || e.key === '0') next = 0;
    if (next === null) return;
    e.preventDefault();
    move(next);
  };
  return (
    <div className={styles.ratingRow}>
      <div className="min-w-0 flex-1">
        <p className={styles.ratingName}>{label}</p>
        <p className={styles.ratingHint}>{current ? `${current} Of 5` : desc}</p>
      </div>
      <div className={styles.starGroup} role="radiogroup" aria-label={label} onKeyDown={onKeyDown}>
        {[1, 2, 3, 4, 5].map((n) => {
          const lit = n <= current;
          return (
            <SatinButton
              key={n}
              ref={(el) => { refs.current[n - 1] = el; }}
              variant="ghost"
              size="sm"
              role="radio"
              aria-checked={n === current}
              aria-label={`${label} ${n} Of 5`}
              tabIndex={n === (current || 1) ? 0 : -1}
              disabled={disabled}
              onClick={() => onChange(n === current ? 0 : n)}
              className={styles.starButton}
            >
              <Star className="w-7 h-7" fill={lit ? '#1054AE' : '#0B1C2E'} color={lit ? '#F2F7FF' : '#4A6785'} strokeWidth={1.5} aria-hidden="true" />
            </SatinButton>
          );
        })}
      </div>
    </div>
  );
}

function StaticStars({ score }) {
  const rounded = Math.round(score);
  return (
    <span className={styles.stars} role="img" aria-label={`${score.toFixed(1)} Out Of 5`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star key={n} className="w-4 h-4" fill={n <= rounded ? '#1054AE' : 'none'} color={n <= rounded ? '#1054AE' : '#4A6785'} aria-hidden="true" />
      ))}
    </span>
  );
}

function ReviewDialog({ venueId, lockedPlayer, onClose, onSaved }) {
  const [member, setMember] = useState(lockedPlayer || null);
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebounce(query, 250);
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const rated = ratedCount(form);

  useEffect(() => {
    if (member || !venueId) return undefined;
    let active = true;
    (async () => {
      setSearching(true);
      setSearchError('');
      try {
        const res = await commanderFetch(
          `/api/commander/members/search?q=${encodeURIComponent(debouncedQuery.trim())}&venue_id=${encodeURIComponent(venueId)}&limit=12`
        );
        const json = await readJson(res);
        if (!active) return;
        if (apiFailed(res, json)) {
          setResults([]);
          setSearchError(apiError(res, json, 'Members'));
          return;
        }
        const dataObj = apiData(json);
        const list = Array.isArray(json?.data)
          ? json.data
          : asArray(dataObj.members).length > 0 ? asArray(dataObj.members) : asArray(json?.members);
        setResults(reviewableMembers(list));
      } catch {
        if (active) { setResults([]); setSearchError('Could Not Search Members. Check Your Connection.'); }
      } finally {
        if (active) setSearching(false);
      }
    })();
    return () => { active = false; };
  }, [member, venueId, debouncedQuery]);

  const submit = async (e) => {
    e.preventDefault();
    if (!member || rated === 0 || inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError('');
    try {
      const res = await commanderFetch('/api/commander/reputation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildReviewPayload(member, venueId, form)),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setError(extractErrorText(json, 'Could Not Save Review'));
        return;
      }
      onSaved(member);
    } catch {
      setError('Network Error. The Review Was Not Saved.');
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  const name = memberDisplayName(member);
  return (
    <SatinDialog
      id="reputation-review"
      open
      onDismiss={() => { if (!inFlight.current) onClose(); }}
      disableEscape={submitting}
      labelledBy="reputation-dialog-title"
      sheetClassName="w-full max-w-[34rem] p-0"
    >
      <form
        onSubmit={submit}
        className={styles.dialog}
      >
        <div className="flex items-center justify-between gap-3">
          <h2 id="reputation-dialog-title" className={styles.dialogTitle}>
            {lockedPlayer ? `Add Review For ${name}` : 'New Player Review'}
          </h2>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={onClose}
            disabled={submitting}
            className="w-11 h-11 min-w-[44px] min-h-[44px] p-0 shrink-0 flex items-center justify-center text-[#BDD0E2]"
            aria-label="Close Review"
          >
            <X className="w-5 h-5" />
          </SatinButton>
        </div>

        {!lockedPlayer && (
          <div>
            <span className={styles.fieldLabel} id="reputation-step-member">1. Choose A Member</span>
            {member ? (
              <div className={styles.picked}>
                <div className="min-w-0">
                  <p className="text-base font-bold text-white truncate">{name}</p>
                  <p className="text-xs text-[#BDD0E2]">
                    {member.member_number ? `Member #${member.member_number}` : 'Club Member'}
                  </p>
                </div>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => setMember(null)}
                  className="min-h-[44px] px-3.5 text-sm font-semibold"
                >
                  Change
                </SatinButton>
              </div>
            ) : (
              <>
                <div className="relative">
                  <Search className="w-4 h-4 text-[#9FB3C8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                  <input
                    type="text"
                    autoFocus
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search By Name, Phone, Or Member Number"
                    aria-labelledby="reputation-step-member"
                    autoComplete="off"
                    className="w-full min-h-[44px] pl-9 pr-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-base text-white placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
                  />
                </div>
                <div className={styles.results} aria-live="polite">
                  {searching ? (
                    <p className="py-3 flex items-center justify-center gap-2 text-sm text-[#9FB3C8]">
                      <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" /> Searching Members...
                    </p>
                  ) : searchError ? (
                    <p className={`py-3 text-center ${styles.alert}`} role="alert">{searchError}</p>
                  ) : results.length === 0 ? (
                    <p className="py-3 text-center text-sm text-[#9FB3C8]">
                      {query.trim()
                        ? 'No Members Match. Add The Player On The Members Page First.'
                        : 'No Members On The Roster Yet. Add Players On The Members Page First.'}
                    </p>
                  ) : (
                    results.map((m) => (
                      <SatinButton
                        key={m.id}
                        variant="card"
                        onClick={() => setMember(m)}
                        className={styles.result}
                      >
                        <span className="min-w-0">
                          <span className="block text-sm font-semibold text-white truncate">{memberDisplayName(m)}</span>
                          <span className="block text-xs text-[#9FB3C8]">
                            {m.member_number ? `Member #${m.member_number}` : 'Club Member'}
                            {m.phone ? ` · ${m.phone}` : ''}
                          </span>
                        </span>
                        <span className="text-xs font-bold text-[#F2F7FF] shrink-0">Select</span>
                      </SatinButton>
                    ))
                  )}
                </div>
              </>
            )}
          </div>
        )}

        <div>
          <span className={styles.fieldLabel}>{lockedPlayer ? 'Rate This Player' : '2. Rate This Player'}</span>
          <div className={styles.ratings}>
            {RATING_FIELDS.map((f) => (
              <StarRating
                key={f.key}
                label={f.label}
                desc={f.desc}
                value={form[f.key]}
                disabled={submitting}
                onChange={(v) => setForm((prev) => ({ ...prev, [f.key]: v }))}
              />
            ))}
          </div>
          <p className={`${styles.note} mt-1.5`}>Rate At Least One Category. Tap A Star Again To Clear It.</p>
        </div>

        <div>
          <span className={styles.fieldLabel} id="reputation-step-context">{lockedPlayer ? 'Where It Happened' : '3. Where It Happened'}</span>
          <div className={styles.contexts} role="group" aria-labelledby="reputation-step-context">
            {CONTEXT_OPTIONS.map((c) => (
              <SatinChip
                key={c.value}
                selected={form.context === c.value}
                disabled={submitting}
                onClick={() => setForm((prev) => ({ ...prev, context: c.value }))}
                className={`rounded-lg ${styles.context}`}
              >
                {c.label}
              </SatinChip>
            ))}
          </div>
        </div>

        <div>
          <label className={styles.fieldLabel} htmlFor="reputation-notes">Notes (Optional)</label>
          <textarea
            id="reputation-notes"
            value={form.comment}
            onChange={(e) => setForm((prev) => ({ ...prev, comment: e.target.value.slice(0, COMMENT_LIMIT) }))}
            rows={3}
            maxLength={COMMENT_LIMIT}
            placeholder="What Happened, In A Sentence Or Two"
            className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-base text-white placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
          />
          <p className={styles.counter}>{form.comment.length} / {COMMENT_LIMIT}</p>
        </div>

        {error && <p className={styles.alert} role="alert">{error}</p>}

        <div className={styles.actions}>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={onClose}
            disabled={submitting}
            className="min-h-[44px] px-4 text-sm font-semibold"
          >
            Cancel
          </SatinButton>
          <SatinButton
            type="submit"
            variant="primary"
            size="sm"
            disabled={!member || rated === 0 || submitting}
            className="min-h-[44px] px-5 text-sm font-bold inline-flex items-center gap-2"
          >
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            Save Review
          </SatinButton>
        </div>
      </form>
    </SatinDialog>
  );
}

export default function PlayerReputation() {
  useEffect(() => { busEmit.sessionStart('commander-reputation'); }, []);
  const router = useRouter();

  const [venueId, setVenueId] = useState(null);
  const [scores, setScores] = useState([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);

  const [searchQuery, setSearchQuery] = useState('');

  // Scan Member Card QR -> Instant In-Place Reputation Filter
  useEffect(() => {
    const vid = getStaffData()?.venue_id || null;
    if (!vid) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isMemberCardScan(parsed)) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;
      event.preventDefault();
      try {
        const res = await commanderFetch('/api/commander/members/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ qr_code: code, venue_id: vid, record_visit: false }),
        });
        const json = await readJson(res);
        const member = apiData(json).member;
        if (!res.ok || !json?.success || !member?.id) {
          playScanTone('error');
          return;
        }
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim();
        if (fullName) {
          playScanTone('success');
          setSearchQuery(fullName);
          recordScanTelemetry({
            venueId: vid,
            eventType: 'report_qr_filter',
            message: `Reputation QR Filter: ${fullName}`,
            memberId: member.id,
          });
        }
      } catch {
        playScanTone('error');
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, []);
  const [sortBy, setSortBy] = useState('highest');
  const [contextFilter, setContextFilter] = useState('all');

  const [expandedId, setExpandedId] = useState(null);
  const [expandedReviews, setExpandedReviews] = useState({});
  const [reviewLoadErrors, setReviewLoadErrors] = useState({});
  const [loadingReviewsId, setLoadingReviewsId] = useState(null);
  const [showAllFor, setShowAllFor] = useState(null);

  // null = closed, { lockedPlayer: null } = pick a member, { lockedPlayer } = repeat review
  const [dialog, setDialog] = useState(null);
  const [toast, setToast] = useState(null);

  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    const stored = getStaffSession();
    const staffData = getStaffData();
    if (!stored || !staffData?.venue_id) {
      router.push('/commander/login').catch((e) => console.warn('[Reputation] Redirect warning:', e?.message || e));
      return;
    }
    setVenueId(staffData.venue_id);
  }, [router]);

  const fetchScores = useCallback(async (signal, { quiet = false } = {}) => {
    if (!venueId) return;
    if (!quiet) setLoading(true);
    try {
      const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch(
        `/api/commander/reputation?venue_id=${encodeURIComponent(venueId)}`,
        fetchOpts
      );
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        // A background refresh that fails keeps the list already on screen.
        if (!quiet) setLoadError(apiError(res, json, 'Player Reputation'));
        return;
      }
      const data = apiData(json);
      setScores(asArray(data.scores));
      setTruncated(Boolean(data.truncated));
      setLoadError(null);
    } catch (err) {
      if (err?.name === 'AbortError') return;
      if (!quiet) setLoadError('Could Not Load Player Reputation');
    } finally {
      if (!(signal instanceof AbortSignal && signal.aborted)) setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    const controller = new AbortController();
    fetchScores(controller.signal);
    return () => controller.abort();
  }, [venueId, fetchScores]);

  useCommanderSync(venueId || '', () => fetchScores(null, { quiet: true }), { entities: ['members'] });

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
        setReviewLoadErrors((prev) => ({ ...prev, [playerId]: extractErrorText(json, 'Could Not Load Reviews') }));
        return;
      }
      setExpandedReviews((prev) => ({ ...prev, [playerId]: asArray(apiData(json).recent_reviews) }));
    } catch {
      setReviewLoadErrors((prev) => ({ ...prev, [playerId]: 'Network Error Loading Reviews' }));
    } finally {
      setLoadingReviewsId((cur) => (cur === playerId ? null : cur));
    }
  }, [venueId]);

  const toggleExpand = (playerId) => {
    if (expandedId === playerId) {
      setExpandedId(null);
      return;
    }
    setExpandedId(playerId);
    setShowAllFor(null);
    if (!expandedReviews[playerId]) fetchReviews(playerId);
  };

  const closeDialog = useCallback(() => setDialog(null), []);
  const handleSaved = useCallback((member) => {
    const key = String(member.id);
    setDialog(null);
    setToast({ type: 'success', text: `Review Saved For ${memberDisplayName(member)}` });
    fetchScores(null, { quiet: true });
    setExpandedReviews((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    if (expandedId === key) fetchReviews(key);
    broadcastChange('members');
  }, [fetchScores, fetchReviews, expandedId]);

  const contextsInUse = useMemo(() => {
    const seen = new Set();
    for (const s of scores) for (const c of asArray(s.contexts)) seen.add(c);
    return CONTEXT_OPTIONS.filter((c) => seen.has(c.value));
  }, [scores]);

  // A filter left on a context that no longer has reviews would hide everything.
  useEffect(() => {
    if (contextFilter !== 'all' && !contextsInUse.some((c) => c.value === contextFilter)) setContextFilter('all');
  }, [contextFilter, contextsInUse]);

  const filteredScores = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = scores.filter((s) => {
      if (contextFilter !== 'all' && !asArray(s.contexts).includes(contextFilter)) return false;
      if (!q) return true;
      return [s.player_name, s.member_number].filter(Boolean).join(' ').toLowerCase().includes(q);
    });
    const sorted = [...list];
    const reviewsOf = (s) => asNumber(s.venue_review_count ?? s.total_reviews, 0);
    if (sortBy === 'lowest') sorted.sort((a, b) => asNumber(a.overall_score, 0) - asNumber(b.overall_score, 0));
    else if (sortBy === 'most_reviews') sorted.sort((a, b) => reviewsOf(b) - reviewsOf(a));
    else if (sortBy === 'recent') sorted.sort((a, b) => String(b.latest_review_at || '').localeCompare(String(a.latest_review_at || '')));
    else if (sortBy === 'name') sorted.sort((a, b) => String(a.player_name || '').localeCompare(String(b.player_name || '')));
    else sorted.sort((a, b) => asNumber(b.overall_score, 0) - asNumber(a.overall_score, 0));
    return sorted;
  }, [scores, searchQuery, sortBy, contextFilter]);

  const kpis = useMemo(() => summarize(scores), [scores]);
  const firstUse = !loading && scores.length === 0;
  const showFilters = scores.length > 1;
  const pending = loading && scores.length === 0;

  return (
    <CommanderLayout title="Player Reputation" backHref="/commander/dashboard?card=reports">
      <CobaltWorkspace section="reports">
      <SEOHead
        title="Commander - Player Reputation"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title="Player Reputation"
          summary="Rate Members On Reliability, Sportsmanship, Etiquette, And Communication. Reviews Stay Inside Your Room And Can Only Be Logged By A Manager Or Owner."
          status={loadError ? 'Reputation Unavailable' : pending ? 'Loading Reputation...' : `${kpis.totalPlayers} Reviewed ${kpis.totalPlayers === 1 ? 'Player' : 'Players'}`}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <SatinButton
            variant="primary"
            size="sm"
            onClick={() => setDialog({ lockedPlayer: null })}
            disabled={Boolean(loadError)}
            className="min-h-[44px] px-4 text-sm font-semibold inline-flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            New Review
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => fetchScores()}
            className="w-11 h-11 min-w-[44px] min-h-[44px] p-0 flex items-center justify-center"
            aria-label="Refresh Reputation"
          >
            <RefreshCw className={`w-5 h-5 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} />
          </SatinButton>
        </PageBar>

        <div className={styles.wrap}>
          {loadError ? (
            <LoadError message={loadError} onRetry={() => fetchScores()} />
          ) : firstUse ? (
            <section className={`cmd-panel ${styles.welcome}`} aria-labelledby="reputation-welcome">
              <h2 id="reputation-welcome" className={styles.welcomeTitle}>No Player Reviews Yet</h2>
              <p className={styles.welcomeLead}>
                Keep A Private Record Of How Each Member Behaves In Your Room. Three Steps, Under A Minute.
              </p>
              <ol className={styles.steps}>
                {[
                  ['Choose A Member', 'Search Your Roster By Name, Phone, Or Member Number.'],
                  ['Tap The Stars', 'Rate Reliability, Sportsmanship, Etiquette, And Communication.'],
                  ['Save', 'The Score Appears Here And Updates With Every Review.'],
                ].map(([title, body], i) => (
                  <li key={title} className={styles.step}>
                    <span className={styles.stepNumber} aria-hidden="true">{i + 1}</span>
                    <span>
                      <span className={`block ${styles.stepTitle}`}>{title}</span>
                      <span className={`block ${styles.stepBody}`}>{body}</span>
                    </span>
                  </li>
                ))}
              </ol>
              <SatinButton
                variant="primary"
                size="lg"
                onClick={() => setDialog({ lockedPlayer: null })}
                className="min-h-[48px] px-6 text-base font-bold inline-flex items-center gap-2"
              >
                <Plus className="w-5 h-5" />
                Log First Player Review
              </SatinButton>
            </section>
          ) : (
            <>
              <section aria-label="Reputation Summary" className={styles.summary}>
                <CommanderMetricCard label="Reviewed Players" value={pending ? '…' : kpis.totalPlayers} />
                <CommanderMetricCard label="Average Score" value={pending ? '…' : kpis.hasScore ? kpis.avgScore.toFixed(2) : 'N/A'} />
                <CommanderMetricCard label="Reviews Logged" value={pending ? '…' : kpis.totalReviews} />
                <CommanderMetricCard label="Top-Rated (4.0+)" value={pending ? '…' : kpis.highRated} />
              </section>

              {truncated && (
                <p className={`cmd-panel px-4 py-3 ${styles.note}`} role="note">
                  Showing Scores From Your Most Recent Reviews. Older Reviews Are Kept But Not Counted Here.
                </p>
              )}

              {showFilters && (
                <CobaltSection title="Find Reviewed Players">
                  <div className="flex flex-wrap gap-2.5">
                    <div className="relative flex-1 min-w-[14rem]">
                      <Search className="w-4 h-4 text-[#9FB3C8] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search Reviewed Players"
                        aria-label="Search Reviewed Players"
                        className="w-full min-h-[44px] pl-10 pr-11 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-base text-white placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
                      />
                      {searchQuery && (
                        <SatinButton
                          variant="ghost"
                          size="sm"
                          onClick={() => setSearchQuery('')}
                          className="absolute right-0 top-0 w-11 h-11 min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-[#BDD0E2]"
                          aria-label="Clear Search"
                        >
                          <X className="w-4 h-4" />
                        </SatinButton>
                      )}
                    </div>
                    <select
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value)}
                      aria-label="Sort Players"
                      className="min-h-[44px] px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-base text-white focus:border-[#1054AE] focus:outline-none"
                    >
                      <option value="highest">Highest Rated</option>
                      <option value="lowest">Lowest Rated</option>
                      <option value="most_reviews">Most Reviews</option>
                      <option value="recent">Recently Reviewed</option>
                      <option value="name">Name (A To Z)</option>
                    </select>
                    {contextsInUse.length > 1 && (
                      <select
                        value={contextFilter}
                        onChange={(e) => setContextFilter(e.target.value)}
                        aria-label="Filter By Game Context"
                        className="min-h-[44px] px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-base text-white focus:border-[#1054AE] focus:outline-none"
                      >
                        <option value="all">All Contexts</option>
                        {contextsInUse.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                      </select>
                    )}
                  </div>
                </CobaltSection>
              )}

              {pending ? (
                <div className="py-16 flex flex-col items-center justify-center gap-3 text-[#9FB3C8]">
                  <Loader2 className="w-7 h-7 animate-spin text-[#F2F7FF]" />
                  <p className="text-sm font-medium">Loading Reputation Scores...</p>
                </div>
              ) : filteredScores.length === 0 ? (
                <div className="cmd-panel p-8 text-center space-y-3">
                  <p className="text-lg font-bold text-white">No Matching Players</p>
                  <p className="text-sm text-[#BDD0E2]">No Reviewed Player Matches This Search Or Filter.</p>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => { setSearchQuery(''); setContextFilter('all'); }}
                    className="min-h-[44px] px-5 text-sm font-semibold"
                  >
                    Clear Search And Filters
                  </SatinButton>
                </div>
              ) : (
                <ul className="space-y-3" aria-label="Reviewed Players">
                  {filteredScores.map((s) => {
                    const pid = String(s.player_id);
                    const isExpanded = expandedId === pid;
                    const reviews = asArray(expandedReviews[pid]);
                    const revErr = reviewLoadErrors[pid];
                    const overall = asNumber(s.overall_score, 0);
                    const reviewCount = asNumber(s.venue_review_count ?? s.total_reviews, 0);
                    const visible = showAllFor === pid ? reviews : reviews.slice(0, HISTORY_PREVIEW);
                    // A row is only reviewable again when it is tied to a roster member.
                    const rosterId = s.member_id || null;
                    return (
                      <li key={pid} className={`cmd-panel ${styles.row}`} data-reputation-row="">
                        <SatinButton
                          variant="ghost"
                          onClick={() => toggleExpand(pid)}
                          className={`rounded-full ${styles.rowHead}`}
                          style={{ borderRadius: 0 }}
                          aria-expanded={isExpanded}
                          aria-controls={`reputation-detail-${pid}`}
                        >
                          <span
                            className={styles.medal}
                            style={{ '--fill': `${Math.max(0, Math.min(100, (overall / 5) * 100))}%`, '--tone': scoreColor(overall) }}
                            aria-hidden="true"
                          >
                            <span className={styles.medalValue}>{overall.toFixed(1)}</span>
                          </span>
                          <span className="flex-1 min-w-0">
                            <span className="flex flex-wrap items-center gap-2">
                              <span className={`truncate ${styles.rowName}`}>{s.player_name || 'Club Member'}</span>
                              {s.member_number && <span className={styles.memberTag}>#{s.member_number}</span>}
                            </span>
                            <span className={`block ${styles.rowMeta}`}>
                              {reviewCount} {reviewCount === 1 ? 'Review' : 'Reviews'}
                              {s.latest_review_at ? ` · Last Reviewed ${formatDate(s.latest_review_at)}` : ''}
                            </span>
                          </span>
                          <span className="hidden sm:inline-flex"><StaticStars score={overall} /></span>
                          {isExpanded
                            ? <ChevronUp className="w-5 h-5 text-[#BDD0E2] shrink-0" aria-hidden="true" />
                            : <ChevronDown className="w-5 h-5 text-[#BDD0E2] shrink-0" aria-hidden="true" />}
                        </SatinButton>

                        {isExpanded && (
                          <div id={`reputation-detail-${pid}`} className={styles.detail}>
                            <div className={styles.bars}>
                              {RATING_FIELDS.map((f) => {
                                const val = asNumber(s[`${f.key}_avg`], 0);
                                return (
                                  <div key={f.key}>
                                    <div className={styles.barTop}>
                                      <span>{f.label}</span>
                                      <strong>{val > 0 ? val.toFixed(1) : 'Not Rated'}</strong>
                                    </div>
                                    <div className={styles.barTrack} aria-hidden="true">
                                      <div className={styles.barFill} style={{ width: `${Math.max(0, Math.min(100, (val / 5) * 100))}%` }} />
                                    </div>
                                  </div>
                                );
                              })}
                            </div>

                            <div className="space-y-2">
                              <p className={styles.sectionLabel}>Review History</p>
                              {loadingReviewsId === pid ? (
                                <p className="py-2 flex items-center gap-2 text-sm text-[#9FB3C8]">
                                  <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" /> Loading Reviews...
                                </p>
                              ) : revErr ? (
                                <div className="flex flex-wrap items-center gap-3" role="alert">
                                  <span className={styles.alert}>{revErr}</span>
                                  <SatinButton
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => fetchReviews(pid)}
                                    className="min-h-[44px] px-3.5 text-sm font-semibold"
                                  >
                                    Try Again
                                  </SatinButton>
                                </div>
                              ) : reviews.length === 0 ? (
                                <p className="text-sm text-[#9FB3C8]">No Reviews To Show.</p>
                              ) : (
                                <>
                                  {visible.map((r, idx) => (
                                    <div key={r.id || idx} className={styles.review}>
                                      <div className={styles.reviewTop}>
                                        <strong>{REVIEWER_LABELS[r.reviewer_type] || 'Staff'} · {CONTEXT_LABELS[r.context] || 'General'}</strong>
                                        <span>{formatDate(r.created_at)}</span>
                                      </div>
                                      <div className={styles.reviewMarks}>
                                        {RATING_FIELDS.filter((f) => Number(r[f.key]) >= 1).map((f) => (
                                          <span key={f.key}>{f.label} <b>{Number(r[f.key])}</b></span>
                                        ))}
                                      </div>
                                      {r.comment && <p className={styles.reviewNote}>{r.comment}</p>}
                                    </div>
                                  ))}
                                  {reviews.length > HISTORY_PREVIEW && (
                                    <SatinButton
                                      variant="secondary"
                                      size="sm"
                                      onClick={() => setShowAllFor(showAllFor === pid ? null : pid)}
                                      className="min-h-[44px] px-3.5 text-sm font-semibold"
                                    >
                                      {showAllFor === pid ? 'Show Fewer' : `Show All ${reviews.length} Reviews`}
                                    </SatinButton>
                                  )}
                                  {reviewCount > reviews.length && showAllFor === pid && (
                                    <p className={styles.note}>Showing The {reviews.length} Most Recent Of {reviewCount} Reviews.</p>
                                  )}
                                </>
                              )}
                            </div>

                            {rosterId ? (
                              <SatinButton
                                variant="primary"
                                onClick={() => setDialog({ lockedPlayer: { id: rosterId, name: s.player_name, member_number: s.member_number } })}
                                className="w-full min-h-[46px] text-sm font-bold inline-flex items-center justify-center gap-2"
                              >
                                <Plus className="w-4 h-4" />
                                Add Review
                              </SatinButton>
                            ) : (
                              <p className={styles.note}>This Player Is No Longer On Your Member Roster, So New Reviews Cannot Be Added.</p>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </div>

        {dialog && (
          <ReviewDialog
            venueId={venueId}
            lockedPlayer={dialog.lockedPlayer}
            onClose={closeDialog}
            onSaved={handleSaved}
          />
        )}

        {toast && (
          <div role="status" className={`cmd-panel ${styles.toast}`}>
            {toast.type === 'success'
              ? <CheckCircle2 className="w-5 h-5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
              : <AlertTriangle className="w-5 h-5 text-[#EF4444] shrink-0" aria-hidden="true" />}
            <span className="flex-1">{toast.text}</span>
          </div>
        )}
      </main>
    </CobaltWorkspace>
    </CommanderLayout>
  );
}
