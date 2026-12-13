/**
 * High Hands Tracker
 * /commander/high-hands
 * Live interval countdown clock, rollover engine, visual 52-card picker with
 * automatic poker hand evaluator, verification, payout logging & history.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/router';
import dynamic from 'next/dynamic';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Plus, Trophy, CheckCircle2, Loader2, RefreshCw, Trash2, Star, X, Crown,
  Clock, DollarSign, Tv, Download, Search, Calendar, AlertTriangle, RotateCcw,
  Spade, Heart, Diamond, Club, ShieldCheck, Vault, ChevronDown, ChevronUp, Ban,
  Camera, Printer
} from 'lucide-react';
import { readDisplayHighHand } from '../../src/lib/commander/displayHighHand';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffData, getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch, commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip } from '../../src/components/commander/shared/Satin';
import { businessDateKey } from '../../src/lib/commander/businessDate';
import { computeIntervalCountdown } from '../../src/lib/commander/highHandCountdown';
import { useBusinessDate } from '../../src/hooks/useVenueTimeZone';
import { minimumReportingAmount } from '../../src/lib/commander/w2gRules';
import useClientNow from '../../src/hooks/useClientNow';
import { apiData, asArray, readJson, apiFailed, apiError } from '../../src/lib/commander/apiShape';
import { HARDWARE_SCAN_EVENT, isMemberCardScan } from '../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../src/lib/commander/scanFeedback';
import { canDo, reasonFor } from '../../src/lib/commander/promotionRoles';
import {
  extractDualCustodyThreshold,
  isDualCustodyRequired,
  makeIdempotencyKey,
  printPromoPayoutSlip,
} from '../../src/lib/commander/promoPayoutSlip';
import VisualFiveCardPicker, {
  evaluateFiveCardHandDetails,
} from '../../src/components/commander/promotions/VisualFiveCardPicker';

const JackpotPoolLedgerPanel = dynamic(
  () => import('../../src/components/commander/promotions/JackpotPoolLedgerPanel'),
  { ssr: false }
);
const PromoDualCustodyModal = dynamic(
  () => import('../../src/components/commander/promotions/PromoDualCustodyModal'),
  { ssr: false }
);
const FeltPhotoLightboxModal = dynamic(
  () => import('../../src/components/commander/promotions/FeltPhotoLightboxModal'),
  { ssr: false }
);
const FeltPhotoPickerField = dynamic(
  () => import('../../src/components/commander/promotions/FeltPhotoPickerField'),
  { ssr: false }
);

const HAND_RANKS = [
  'Royal Flush', 'Straight Flush', 'Four of a Kind', 'Full House',
  'Flush', 'Straight', 'Three of a Kind', 'Two Pair', 'One Pair'
];

const RANK_SCORES = {
  'Royal Flush': 10, 'Straight Flush': 9, 'Four of a Kind': 8, 'Four Of A Kind': 8,
  'Full House': 7, 'Flush': 6, 'Straight': 5,
  'Three of a Kind': 4, 'Three Of A Kind': 4, 'Two Pair': 3, 'One Pair': 2, 'High Card': 1
};

function toDbHandRank(rankName) {
  if (rankName === 'Four Of A Kind') return 'Four of a Kind';
  if (rankName === 'Three Of A Kind') return 'Three of a Kind';
  return rankName || '';
}

function displayHandRank(rankName) {
  if (rankName === 'Four of a Kind') return 'Four Of A Kind';
  if (rankName === 'Three of a Kind') return 'Three Of A Kind';
  return rankName || '';
}

const CARD_RANKS = [
  { code: 'A', val: 14, name: 'Ace', plural: 'Aces' },
  { code: 'K', val: 13, name: 'King', plural: 'Kings' },
  { code: 'Q', val: 12, name: 'Queen', plural: 'Queens' },
  { code: 'J', val: 11, name: 'Jack', plural: 'Jacks' },
  { code: 'T', val: 10, name: 'Ten', plural: 'Tens' },
  { code: '9', val: 9, name: 'Nine', plural: 'Nines' },
  { code: '8', val: 8, name: 'Eight', plural: 'Eights' },
  { code: '7', val: 7, name: 'Seven', plural: 'Sevens' },
  { code: '6', val: 6, name: 'Six', plural: 'Sixes' },
  { code: '5', val: 5, name: 'Five', plural: 'Fives' },
  { code: '4', val: 4, name: 'Four', plural: 'Fours' },
  { code: '3', val: 3, name: 'Three', plural: 'Threes' },
  { code: '2', val: 2, name: 'Two', plural: 'Twos' },
];

const CARD_SUITS = [
  { code: 's', label: 'Spades', Icon: Spade },
  { code: 'h', label: 'Hearts', Icon: Heart },
  { code: 'd', label: 'Diamonds', Icon: Diamond },
  { code: 'c', label: 'Clubs', Icon: Club },
];

const VAL_TO_PLURAL = Object.fromEntries(CARD_RANKS.map(r => [r.val, r.plural]));
const VAL_TO_NAME = Object.fromEntries(CARD_RANKS.map(r => [r.val, r.name]));
const CODE_TO_VAL = Object.fromEntries(CARD_RANKS.map(r => [r.code, r.val]));

function extractError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error;
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message;
  if (typeof json.message === 'string' && json.message.trim()) return json.message;
  return fallback;
}

function parseCard(code) {
  if (!code || typeof code !== 'string') return null;
  const trimmed = code.trim();
  if (trimmed.length < 2) return null;
  const suit = trimmed.slice(-1).toLowerCase();
  const rankStr = trimmed.slice(0, -1).toUpperCase().replace('10', 'T');
  const val = CODE_TO_VAL[rankStr];
  if (!val || !['s', 'h', 'd', 'c'].includes(suit)) return null;
  return { code: `${rankStr}${suit}`, rank: rankStr, val, suit };
}

function evaluateFiveCards(cards) {
  const vals = cards.map(c => c.val).sort((a, b) => b - a);
  const suits = cards.map(c => c.suit);
  const isFlush = suits.every(s => s === suits[0]);

  const counts = {};
  vals.forEach(v => { counts[v] = (counts[v] || 0) + 1; });
  const groups = Object.entries(counts)
    .map(([v, cnt]) => ({ val: Number(v), cnt }))
    .sort((a, b) => (b.cnt - a.cnt) || (b.val - a.val));

  const uniqueVals = [...new Set(vals)].sort((a, b) => b - a);
  let straightHigh = 0;
  if (uniqueVals.length === 5) {
    if (uniqueVals[0] - uniqueVals[4] === 4) {
      straightHigh = uniqueVals[0];
    } else if (uniqueVals[0] === 14 && uniqueVals[1] === 5 && uniqueVals[4] === 2) {
      straightHigh = 5;
    }
  }
  const isStraight = straightHigh > 0;

  let category = 1;
  let tiebreakers = vals;
  let rankName = 'High Card';
  let detail = `${VAL_TO_NAME[vals[0]]} High`;

  if (isFlush && isStraight && straightHigh === 14) {
    category = 10;
    tiebreakers = [14];
    rankName = 'Royal Flush';
    detail = 'Royal Flush';
  } else if (isFlush && isStraight) {
    category = 9;
    tiebreakers = [straightHigh];
    rankName = 'Straight Flush';
    detail = `Straight Flush, ${VAL_TO_NAME[straightHigh]} High`;
  } else if (groups[0].cnt === 4) {
    category = 8;
    tiebreakers = [groups[0].val, groups[1].val];
    rankName = 'Four of a Kind';
    detail = `Quad ${VAL_TO_PLURAL[groups[0].val]}, ${VAL_TO_NAME[groups[1].val]} Kicker`;
  } else if (groups[0].cnt === 3 && groups[1].cnt === 2) {
    category = 7;
    tiebreakers = [groups[0].val, groups[1].val];
    rankName = 'Full House';
    detail = `${VAL_TO_PLURAL[groups[0].val]} Full Of ${VAL_TO_PLURAL[groups[1].val]}`;
  } else if (isFlush) {
    category = 6;
    tiebreakers = vals;
    rankName = 'Flush';
    detail = `${VAL_TO_NAME[vals[0]]}-High Flush`;
  } else if (isStraight) {
    category = 5;
    tiebreakers = [straightHigh];
    rankName = 'Straight';
    detail = `${VAL_TO_NAME[straightHigh]}-High Straight`;
  } else if (groups[0].cnt === 3) {
    category = 4;
    tiebreakers = [groups[0].val, groups[1].val, groups[2].val];
    rankName = 'Three of a Kind';
    detail = `Trip ${VAL_TO_PLURAL[groups[0].val]}`;
  } else if (groups[0].cnt === 2 && groups[1].cnt === 2) {
    category = 3;
    tiebreakers = [groups[0].val, groups[1].val, groups[2].val];
    rankName = 'Two Pair';
    detail = `${VAL_TO_PLURAL[groups[0].val]} And ${VAL_TO_PLURAL[groups[1].val]}`;
  } else if (groups[0].cnt === 2) {
    category = 2;
    tiebreakers = [groups[0].val, groups[1].val, groups[2].val, groups[3].val];
    rankName = 'One Pair';
    detail = `Pair Of ${VAL_TO_PLURAL[groups[0].val]}`;
  }

  // Exact 7-digit comparable score: category * 1_000_000 + base-15 tiebreakers
  // Guarantees exact within-category comparison (e.g. Aces Full of Kings > Tens Full of Twos).
  let tie = 0;
  for (let i = 0; i < 5; i++) {
    tie = tie * 15 + (tiebreakers[i] || 0);
  }
  const exactScore = category * 1000000 + tie;

  return {
    categoryScore: category,
    exactScore,
    rankName,
    description: detail,
    bestFive: cards.map(c => c.code),
  };
}

function getCombinations(arr, k) {
  const result = [];
  function backtrack(start, combo) {
    if (combo.length === k) {
      result.push([...combo]);
      return;
    }
    for (let i = start; i < arr.length; i++) {
      combo.push(arr[i]);
      backtrack(i + 1, combo);
      combo.pop();
    }
  }
  backtrack(0, []);
  return result;
}

/**
 * Pure-JS 5-card / 7-card poker hand evaluator.
 * Supports Hold'em standard "both hole cards play" rule when 2 hole + >=3 board
 * cards are provided, or evaluates any 5+ combined cards otherwise.
 */
export function evaluatePokerHand(holeCardCodes = [], boardCardCodes = [], requireBothHoleCards = true) {
  const hole = (holeCardCodes || []).map(parseCard).filter(Boolean);
  const board = (boardCardCodes || []).map(parseCard).filter(Boolean);
  const all = [...hole, ...board];
  if (all.length < 5) return null;

  let candidates = [];
  if (requireBothHoleCards && hole.length >= 2 && board.length >= 3) {
    const holePairs = getCombinations(hole, 2);
    const boardTriples = getCombinations(board, 3);
    for (const hp of holePairs) {
      for (const bt of boardTriples) {
        candidates.push([...hp, ...bt]);
      }
    }
  } else {
    candidates = getCombinations(all, 5);
  }

  let best = null;
  for (const combo of candidates) {
    const evaluated = evaluateFiveCards(combo);
    if (!best || evaluated.exactScore > best.exactScore) {
      best = evaluated;
    }
  }
  return best;
}

function getSuitColor(suit, fourColor) {
  if (suit === 'h') return '#EF4444';
  if (suit === 'd') return fourColor ? '#1054AE' : '#EF4444';
  if (suit === 'c') return fourColor ? '#1054AE' : '#F2F7FF';
  return '#F2F7FF';
}

function CardPill({ code, fourColor = true, onRemove }) {
  const parsed = parseCard(code);
  if (!parsed) return null;
  const suitMeta = CARD_SUITS.find(s => s.code === parsed.suit);
  const SuitIcon = suitMeta?.Icon || Spade;
  const color = getSuitColor(parsed.suit, fourColor);
  const displayRank = parsed.rank === 'T' ? '10' : parsed.rank;

  return (
    <span
      className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md bg-[#040D18] border border-[#445E77] text-xs font-bold font-mono"
      style={{ color }}
    >
      <span>{displayRank}</span>
      <SuitIcon className="w-3 h-3" style={{ color }} />
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="ml-0.5 text-[#9FB3C8] hover:text-white"
          aria-label={`Remove ${displayRank} ${suitMeta?.label || ''}`}
        >
          <X className="w-3 h-3" />
        </button>
      )}
    </span>
  );
}

function normalizeCardsList(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter(Boolean).map(String);
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        return Array.isArray(parsed) ? parsed.filter(Boolean).map(String) : [];
      } catch { /* fall through */ }
    }
    return trimmed.split(/[\s,]+/).filter(Boolean);
  }
  return [];
}

function formatRankBadge(handRank) {
  const n = Number(handRank);
  if (!Number.isFinite(n) || n <= 0) return '';
  const cat = n > 10 ? Math.floor(n / 1000000) : n;
  const entry = Object.entries(RANK_SCORES).find(([, score]) => score === cat);
  return entry ? displayHandRank(entry[0]) : '';
}

// The general W-2G minimum for the year the prize is paid: $600 through 2025,
// $2,000 for 2026 (src/lib/commander/w2gRules.js). Was a fixed $600.
function w2gThresholdFor(when) {
  return minimumReportingAmount(when || new Date()).amount;
}

// The same roles the API routes answer (pages/api/high-hands, promotions/[id]):
// recording a verified hand or a prize, and verifying, is the floor's call;
// paying, deleting, closing a period and rolling the prize over is an owner's
// or manager's.
// The role rules live in src/lib/commander/promotionRoles.js.
const PAYOUT_ROLE_REASON = reasonFor('highhand.pay');

export default function HighHands() {
  const router = useRouter();
  const { timeZone: venueTimeZone, today } = useBusinessDate();
  const [now] = useClientNow({ intervalMs: 1000 });
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => { busEmit.sessionStart('commander-high-hands'); }, []);

  const [highHands, setHighHands] = useState([]);
  const [currentHigh, setCurrentHigh] = useState(null);
  const [periodWinner, setPeriodWinner] = useState(null);
  // Period end evaluated by the list route (highHandPeriod.js, 2026-12-11).
  const [periodState, setPeriodState] = useState(null);
  const [activePromo, setActivePromo] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [periodBusy, setPeriodBusy] = useState(false);
  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('Poker Room');
  const [staffRole, setStaffRole] = useState('');
  const [message, setMessage] = useState(null);
  const [showLedger, setShowLedger] = useState(false);
  const [lightboxPhoto, setLightboxPhoto] = useState(null);
  const [dualCustodyChallenge, setDualCustodyChallenge] = useState(null);
  const [dualCustodyError, setDualCustodyError] = useState('');
  const [dualCustodyBusy, setDualCustodyBusy] = useState(false);
  const canSupervise = canDo(staffRole, 'highhand.prize');
  const canPayOut = canDo(staffRole, 'highhand.pay');
  const canPublishTv = canDo(staffRole, 'highhand.tv_publish');

  // Filters & reconciliation
  const [selectedDate, setSelectedDate] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // Visual 52-Card Picker + Form state
  const [fourColorDeck, setFourColorDeck] = useState(true);
  const [requireBothHole, setRequireBothHole] = useState(true);
  const [pickerMode, setPickerMode] = useState('five_card'); // 'five_card' | 'holdem_7'
  const [fiveCards, setFiveCards] = useState([]);
  const [publishingTv, setPublishingTv] = useState(false);
  const [pickTarget, setPickTarget] = useState('hole');
  const [holeCards, setHoleCards] = useState([]);
  const [boardCards, setBoardCards] = useState([]);
  const [form, setForm] = useState({
    player_name: '',
    hand_description: '',
    hand_rank: '',
    table_number: '',
    prize_amount: '',
    auto_verify: false,
    photo_data_url: '',
  });

  // Auth guard: redirect if no staff session or venue_id
  useEffect(() => {
    const rawSession = getStaffSession();
    if (!rawSession) {
      setLoading(false);
      router.push('/commander/login').catch(e => console.warn('[HighHands] Redirect failed:', e?.message || e));
      return;
    }
    try {
      const s = getStaffData();
      if (!s || !s.venue_id) {
        setLoading(false);
        router.push('/commander/login').catch(e => console.warn('[HighHands] Redirect failed:', e?.message || e));
        return;
      }
      setVenueId(s.venue_id);
      if (s.venue_name) setVenueName(s.venue_name);
      const role = String(s.role || '').toLowerCase();
      setStaffRole(role);
      setForm(prev => ({ ...prev, auto_verify: canDo(role, 'highhand.auto_verify') }));
    } catch (e) {
      console.warn('[HighHands] Session read failed:', e?.message || e);
      setLoading(false);
      router.push('/commander/login').catch(() => {});
    }
  }, [router]);

  const fetchData = useCallback(async (signal) => {
    if (!venueId) return;
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    const opts = validSignal ? { signal: validSignal } : {};
    try {
      const dateParam = selectedDate ? `&date=${encodeURIComponent(selectedDate)}` : '';
      const [hhJson, promoJson] = await Promise.all([
        commanderFetchJSON(`/api/commander/high-hands?venue_id=${encodeURIComponent(venueId)}&limit=100${dateParam}`, opts),
        commanderFetchJSON(`/api/commander/promotions?venue_id=${encodeURIComponent(venueId)}&promotion_type=high_hand&status=active`, opts)
          .catch((err) => { if (err?.name === 'AbortError') throw err; return null; }),
      ]);
      if (validSignal?.aborted) return;

      if (apiFailed(null, hhJson)) {
        setLoadError(apiError(null, hhJson, 'High Hands'));
      } else {
        setLoadError(null);
        const hhData = apiData(hhJson);
        const list = asArray(hhJson.high_hands).length > 0 ? asArray(hhJson.high_hands) : asArray(hhData.high_hands);
        const cur = readDisplayHighHand(hhJson)?.current ?? null;
        setHighHands(list);
        setCurrentHigh(cur);
        const awarded = Boolean(hhJson.period_awarded ?? hhData.period_awarded);
        setPeriodWinner(awarded ? (hhJson.period_winner || hhData.period_winner || {}) : null);
        setPeriodState(hhJson.period || hhData.period || null);
      }

      if (promoJson) {
        const pData = apiData(promoJson);
        const promos = asArray(pData.promotions).length > 0 ? asArray(pData.promotions) : asArray(promoJson.promotions);
        const active = promos.find(p => p.status === 'active' || p.is_active) || promos[0] || null;
        setActivePromo(active);
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('[HighHands] Fetch error:', err?.message || err);
        setLoadError('Could Not Load High Hands');
      }
    } finally {
      if (!validSignal?.aborted) setLoading(false);
    }
  }, [venueId, selectedDate]);

  useEffect(() => {
    if (!venueId) return undefined;
    const c = new AbortController();
    fetchData(c.signal);
    return () => c.abort();
  }, [venueId, fetchData]);

  // Cross-device realtime sync + 15s fallback poll
  useCommanderSync(venueId, () => fetchData(), {
    tables: ['commander_high_hands', 'commander_promotions'],
    poll: { fastMs: 15000 },
  });

  // Hardware QR scan pre-fills the High Hand winner form cleanly
  useEffect(() => {
    if (!venueId) return undefined;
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
          body: JSON.stringify({ qr_code: code, venue_id: venueId, record_visit: false }),
        });
        const json = await readJson(res);
        const member = apiData(json).member;
        if (res.ok && json?.success && member?.id) {
          const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member';
          setForm((prev) => ({
            ...prev,
            player_name: fullName,
            member_id: member.id,
            player_id: member.user_id || prev.player_id || null,
          }));
          setShowForm(true);
          playScanTone('success');
          recordScanTelemetry({
            venueId,
            eventType: 'high_hand_qr_scan',
            message: `High Hand Winner QR Pre-Fill: ${fullName}`,
            memberId: member.id,
          });
          setMessage({ type: 'success', text: `Loaded ${fullName} For High Hand Entry` });
        } else {
          playScanTone('error');
          setMessage({ type: 'error', text: 'Member Card Not Found' });
        }
      } catch {
        playScanTone('error');
        setMessage({ type: 'error', text: 'Could Not Verify Member Card' });
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [venueId]);

  // Escape key closes modal
  useEffect(() => {
    if (!showForm) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') closeForm();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showForm]);

  useEffect(() => {
    if (!message) return undefined;
    const t = setTimeout(() => setMessage(null), 4000);
    return () => clearTimeout(t);
  }, [message]);

  // Evaluated hand from selected cards (either 5-Card Visual Picker or Hold'em 7-Card Picker)
  const fiveCardEvaluation = useMemo(
    () => evaluateFiveCardHandDetails(fiveCards),
    [fiveCards]
  );
  const holdemEvaluatedHand = useMemo(
    () => evaluatePokerHand(holeCards, boardCards, requireBothHole),
    [holeCards, boardCards, requireBothHole]
  );
  const evaluatedHand = pickerMode === 'five_card' ? fiveCardEvaluation : holdemEvaluatedHand;

  // Sync evaluated hand into form fields automatically when cards produce a valid 5-card hand
  useEffect(() => {
    if (!evaluatedHand) return;
    setForm(prev => ({
      ...prev,
      hand_rank: toDbHandRank(evaluatedHand.rankName),
      hand_description: evaluatedHand.description,
    }));
  }, [evaluatedHand]);

  // Active High Hand promotion prize pool (base + accumulated rollover)
  const promoSettings = useMemo(
    () => (activePromo?.settings && typeof activePromo.settings === 'object' ? activePromo.settings : {}),
    [activePromo]
  );
  const basePrize = Number(activePromo?.prize_value || 0);
  const currentRollover = Number(promoSettings.current_rollover || 0);
  const activePrizePool = basePrize + currentRollover;
  const rolloverStep = Number(promoSettings.rollover_amount || basePrize || 100);

  const countdown = useMemo(
    () => (activePromo && now ? computeIntervalCountdown(activePromo, now, venueTimeZone) : null),
    [activePromo, now, venueTimeZone]
  );

  const openForm = () => {
    setPickerMode('five_card');
    setFiveCards([]);
    setHoleCards([]);
    setBoardCards([]);
    setPickTarget('hole');
    setForm({
      player_name: '',
      hand_description: '',
      hand_rank: '',
      table_number: '',
      // A prize or a verified hand from a role that may not set one is refused
      // by the server, so the form does not start with one filled in. Every
      // role the layout lets onto this page today is a supervisor; this keeps
      // the form honest if that list ever widens.
      prize_amount: canSupervise && activePrizePool > 0 ? String(activePrizePool) : '',
      auto_verify: canDo(staffRole, 'highhand.auto_verify'),
      photo_data_url: '',
    });
    setShowForm(true);
  };

  const closeForm = () => {
    setShowForm(false);
    setFiveCards([]);
    setHoleCards([]);
    setBoardCards([]);
    setForm({
      player_name: '',
      member_id: null,
      player_id: null,
      hand_description: '',
      hand_rank: '',
      table_number: '',
      prize_amount: '',
      auto_verify: canDo(staffRole, 'highhand.auto_verify'),
      photo_data_url: '',
    });
  };

  const handlePickCard = (cardCode) => {
    if (holeCards.includes(cardCode) || boardCards.includes(cardCode)) return;
    if (pickTarget === 'hole') {
      if (holeCards.length >= 2) return;
      const next = [...holeCards, cardCode];
      setHoleCards(next);
      if (next.length >= 2) setPickTarget('board');
    } else {
      if (boardCards.length >= 5) return;
      setBoardCards([...boardCards, cardCode]);
    }
  };

  const triggerHighHandTvTakeover = async ({ headline, subtext, amount }) => {
    const tvRes = await commanderFetch('/api/commander/displays/takeover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venue_id: venueId,
        action: 'trigger',
        kind: 'high_hand',
        headline: String(headline || 'New High Hand Leader').slice(0, 120),
        subtext: String(subtext || '').slice(0, 240),
        amount: amount || '',
        duration_seconds: 20,
      }),
    });
    const tvJson = await readJson(tvRes);
    if (!tvRes.ok || !tvJson?.success) {
      return { ok: false, error: extractError(tvJson, `TV Takeover Failed (${tvRes.status})`) };
    }
    broadcastChange('displays');
    return { ok: true };
  };

  const submitHighHandEntry = async ({ publishToAllTvs = false } = {}) => {
    if (!form.player_name.trim() || (!form.hand_rank && !evaluatedHand)) return;
    setSubmitting(true);
    if (publishToAllTvs) setPublishingTv(true);
    try {
      const rankScore = evaluatedHand
        ? evaluatedHand.exactScore
        : (RANK_SCORES[form.hand_rank] || 0);
      // The description box is filled from the cards and can be edited; what
      // is typed there is what gets saved.
      const descriptionText = evaluatedHand
        ? `${evaluatedHand.rankName} - ${form.hand_description.trim() || evaluatedHand.description}`
        : `${form.hand_rank}${form.hand_description.trim() ? `, ${form.hand_description.trim()}` : ''}`;

      const resolvedHandCards = pickerMode === 'five_card'
        ? (fiveCards.length > 0 ? fiveCards.slice(0, 2) : null)
        : (holeCards.length > 0 ? holeCards : null);
      const resolvedBoardCards = pickerMode === 'five_card'
        ? (fiveCards.length > 2 ? fiveCards.slice(2, 5) : null)
        : (boardCards.length > 0 ? boardCards : null);

      const parsedPrize = form.prize_amount !== '' ? parseFloat(form.prize_amount) : null;
      const res = await commanderFetch('/api/commander/high-hands', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': makeIdempotencyKey(),
        },
        body: JSON.stringify({
          venue_id: venueId,
          promotion_id: activePromo?.id || null,
          player_name: form.player_name.trim(),
          ...(form.member_id ? { member_id: form.member_id } : {}),
          ...(form.player_id ? { player_id: form.player_id } : {}),
          hand_description: descriptionText,
          hand_rank: rankScore,
          hand_cards: resolvedHandCards,
          board_cards: resolvedBoardCards,
          table_number: form.table_number ? parseInt(form.table_number, 10) : null,
          prize_amount: canSupervise && Number.isFinite(parsedPrize) ? parsedPrize : null,
          auto_verify: canSupervise && (publishToAllTvs ? true : Boolean(form.auto_verify)),
          photo_data_url: form.photo_data_url?.trim() || undefined,
        }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        setMessage({ type: 'error', text: extractError(json, `Request Failed (${res.status})`) });
        return;
      }
      const created = json?.high_hand || apiData(json).high_hand;
      if (!created) {
        setMessage({ type: 'error', text: extractError(json, 'Failed To Record High Hand') });
        return;
      }

      if (publishToAllTvs) {
        const tablePart = form.table_number ? ` · Table ${form.table_number}` : '';
        const cardsList = pickerMode === 'five_card' ? fiveCards : [...holeCards, ...boardCards];
        const cardsPart = cardsList.length > 0 ? ` · ${cardsList.join(' ')}` : '';
        const prizeFormatted = Number.isFinite(parsedPrize) && parsedPrize > 0
          ? `$${parsedPrize.toLocaleString('en-US')}`
          : (activePrizePool > 0 ? `$${activePrizePool.toLocaleString('en-US')}` : '');

        const tvResult = await triggerHighHandTvTakeover({
          headline: `New High Hand: ${descriptionText}`,
          subtext: `${form.player_name.trim()}${tablePart}${cardsPart}`,
          amount: prizeFormatted,
        });

        if (tvResult.ok) {
          setMessage({ type: 'success', text: 'High Hand Verified And Published To All TVs!' });
        } else {
          setMessage({
            type: 'error',
            text: `High Hand Saved, But TV Takeover Failed: ${tvResult.error}`,
          });
        }
      } else {
        setMessage({ type: 'success', text: 'High Hand Recorded!' });
      }

      busEmit.celebration('confetti');
      closeForm();
      broadcastChange('settings');
      fetchData();
    } catch (err) {
      setMessage({ type: 'error', text: err?.message || 'Network Error' });
    } finally {
      setSubmitting(false);
      setPublishingTv(false);
    }
  };

  const handleSubmit = () => submitHighHandEntry({ publishToAllTvs: false });
  const handlePublishToAllTvs = () => submitHighHandEntry({ publishToAllTvs: true });

  const handleBlastCurrentHighToTvs = async () => {
    if (!canPublishTv || !currentHigh || !venueId || publishingTv) return;
    setPublishingTv(true);
    try {
      const handLabel = currentHigh.hand_description || currentHigh.notes || formatRankBadge(currentHigh.hand_rank) || 'High Hand Leader';
      const playerLabel = currentHigh.player_name || currentHigh.profiles?.display_name || 'Current Leader';
      const tablePart = currentHigh.table_number ? ` · Table ${currentHigh.table_number}` : '';
      const allCards = [...normalizeCardsList(currentHigh.hand_cards || currentHigh.cards), ...normalizeCardsList(currentHigh.board_cards)];
      const cardsPart = allCards.length > 0 ? ` · ${allCards.join(' ')}` : '';
      const prizeVal = Number(currentHigh.prize_amount || activePrizePool || 0);
      const tvResult = await triggerHighHandTvTakeover({
        headline: `High Hand Leader: ${handLabel}`,
        subtext: `${playerLabel}${tablePart}${cardsPart}`,
        amount: prizeVal > 0 ? `$${prizeVal.toLocaleString('en-US')}` : '',
      });
      if (tvResult.ok) {
        setMessage({ type: 'success', text: 'Current High Hand Published To All Room TVs!' });
      } else {
        setMessage({ type: 'error', text: tvResult.error });
      }
    } catch (err) {
      setMessage({ type: 'error', text: err?.message || 'Failed To Publish To Room TVs' });
    } finally {
      setPublishingTv(false);
    }
  };

  const handleVerify = async (id) => {
    setBusyId(id);
    try {
      const res = await commanderFetch(`/api/commander/high-hands/${id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': makeIdempotencyKey(),
        },
        body: JSON.stringify({ action: 'verify' }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        setMessage({ type: 'error', text: extractError(json, `Verify Failed (${res.status})`) });
        return;
      }
      setMessage({ type: 'success', text: 'High Hand Verified!' });
      broadcastChange('settings');
      fetchData();
    } catch (err) {
      setMessage({ type: 'error', text: err?.message || 'Action Failed. Please Check Your Connection And Try Again.' });
    } finally {
      setBusyId(null);
    }
  };

  const executePayHand = async (hand, payoutAmt, { idempotencyKey, approverPin } = {}) => {
    const key = idempotencyKey || makeIdempotencyKey();
    setBusyId(hand.id);
    if (approverPin) setDualCustodyBusy(true);
    setDualCustodyError('');
    try {
      const payload = {
        action: 'pay',
        prize_amount: payoutAmt > 0 ? payoutAmt : undefined,
        promotion_id: hand.promotion_id || activePromo?.id || null,
      };
      if (approverPin) payload.approver_pin = approverPin;
      const res = await commanderFetch(`/api/commander/high-hands/${hand.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': key,
        },
        body: JSON.stringify(payload),
      });
      const json = await readJson(res);
      if (isDualCustodyRequired(res, json)) {
        setDualCustodyChallenge({
          title: 'Approve High Hand Payout',
          detail: `Pay ${hand.player_name || 'Winner'} ($${payoutAmt.toLocaleString()})`,
          amount: payoutAmt,
          threshold: extractDualCustodyThreshold(json),
          onApprove: (pin) => executePayHand(hand, payoutAmt, { idempotencyKey: key, approverPin: pin }),
        });
        return;
      }
      if (!res.ok) {
        const errMsg = extractError(json, `Payout Failed (${res.status})`);
        if (approverPin) {
          setDualCustodyError(errMsg);
          return;
        }
        setMessage({ type: 'error', text: errMsg });
        return;
      }
      setDualCustodyChallenge(null);
      setDualCustodyError('');
      setMessage({ type: 'success', text: 'Payout Logged Successfully!' });
      broadcastChange('settings');
      fetchData();
    } catch (err) {
      setMessage({ type: 'error', text: err?.message || 'Payout Failed. Please Try Again.' });
    } finally {
      setBusyId(null);
      setDualCustodyBusy(false);
    }
  };

  const handlePay = async (hand) => {
    const payoutAmt = Number(hand.prize_amount || activePrizePool || 0);
    const ok = await requestConfirm({
      title: 'Mark High Hand Paid',
      message: `Mark ${hand.player_name || 'Winner'} As Paid${payoutAmt > 0 ? ` ($${payoutAmt.toLocaleString()})` : ''}?${payoutAmt >= w2gThresholdFor() ? ` W-2G Tax Form Required ($${w2gThresholdFor().toLocaleString()}+).` : ''}`,
      confirmLabel: 'Mark Paid',
    });
    if (!ok) return;
    await executePayHand(hand, payoutAmt, { idempotencyKey: makeIdempotencyKey() });
  };

  // Void Hand: a verified hand that was verified by mistake and is not paid
  // leaves the board and the TVs. Owner or manager; the row is kept.
  const handleVoid = async (hand) => {
    const ok = await requestConfirm({
      title: 'Void High Hand',
      message: `Void The Verified Hand For ${hand.player_name || 'This Player'}? It Comes Off The Board And Every TV. A Voided Hand Cannot Be Paid Or Verified Again.`,
      confirmLabel: 'Void Hand',
      destructive: true,
    });
    if (!ok) return;

    setBusyId(hand.id);
    try {
      const res = await commanderFetch(`/api/commander/high-hands/${hand.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': makeIdempotencyKey(),
        },
        body: JSON.stringify({ action: 'void' }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        setMessage({ type: 'error', text: extractError(json, `Void Failed (${res.status})`) });
        return;
      }
      setMessage({ type: 'success', text: 'High Hand Voided' });
      broadcastChange('settings');
      fetchData();
    } catch (err) {
      setMessage({ type: 'error', text: err?.message || 'Action Failed. Please Check Your Connection And Try Again.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id) => {
    const ok = await requestConfirm({
      title: 'Delete High Hand',
      message: 'Delete This Unverified High Hand Entry?',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;

    setBusyId(id);
    try {
      const res = await commanderFetch(`/api/commander/high-hands/${id}`, { method: 'DELETE' });
      const json = await readJson(res);
      if (!res.ok) {
        setMessage({ type: 'error', text: extractError(json, `Delete Failed (${res.status})`) });
        return;
      }
      setMessage({ type: 'success', text: 'High Hand Deleted' });
      broadcastChange('settings');
      fetchData();
    } catch (err) {
      setMessage({ type: 'error', text: err?.message || 'Action Failed. Please Check Your Connection And Try Again.' });
    } finally {
      setBusyId(null);
    }
  };

  const executeClosePeriodAward = async (awardAmount, { idempotencyKey, approverPin } = {}) => {
    if (!activePromo || !currentHigh) return;
    const key = idempotencyKey || makeIdempotencyKey();
    setPeriodBusy(true);
    if (approverPin) setDualCustodyBusy(true);
    setDualCustodyError('');
    try {
      const payload = {
        action: 'pay',
        prize_amount: awardAmount > 0 ? awardAmount : undefined,
        promotion_id: activePromo.id,
        close_period: true,
      };
      if (approverPin) payload.approver_pin = approverPin;
      const payRes = await commanderFetch(`/api/commander/high-hands/${currentHigh.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': key,
        },
        body: JSON.stringify(payload),
      });
      const payJson = await readJson(payRes);
      if (isDualCustodyRequired(payRes, payJson)) {
        setDualCustodyChallenge({
          title: 'Approve Period High Hand Payout',
          detail: `Award $${awardAmount.toLocaleString()} To ${currentHigh.player_name || 'Current Leader'}`,
          amount: awardAmount,
          threshold: extractDualCustodyThreshold(payJson),
          onApprove: (pin) => executeClosePeriodAward(awardAmount, { idempotencyKey: key, approverPin: pin }),
        });
        return;
      }
      if (!payRes.ok) {
        const errMsg = extractError(payJson, `Award Failed (${payRes.status})`);
        if (approverPin) {
          setDualCustodyError(errMsg);
          return;
        }
        setMessage({ type: 'error', text: errMsg });
        return;
      }

      setDualCustodyChallenge(null);
      setDualCustodyError('');

      // Unconditionally stamp last_period_closed_at + reset rollover to 0 so Interval N+1 starts clean
      const closedAt = new Date().toISOString();
      const promoRes = await commanderFetch(`/api/commander/promotions/${activePromo.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          settings: {
            ...promoSettings,
            current_rollover: 0,
            last_period_closed_at: closedAt,
            period_started_at: closedAt,
          },
        }),
      });
      if (!promoRes.ok) {
        const pJson = await readJson(promoRes);
        setMessage({ type: 'error', text: extractError(pJson, 'Winner Paid, But Failed To Reset Period Cutoff') });
        broadcastChange('settings');
        fetchData();
        return;
      }

      setMessage({ type: 'success', text: `Period Closed! Awarded $${awardAmount.toLocaleString()} To ${currentHigh.player_name || 'Winner'}.` });
      busEmit.celebration('confetti');
      broadcastChange('settings');
      fetchData();
    } catch (err) {
      setMessage({ type: 'error', text: err?.message || 'Failed To Close Period' });
    } finally {
      setPeriodBusy(false);
      setDualCustodyBusy(false);
    }
  };

  // P1 Rollover Engine: Close Period & Award Winner OR Rollover Prize
  const handleClosePeriodAward = async () => {
    if (!activePromo) return;
    // The interval's winner was already paid from its row: close the period
    // and start the next one without paying a second hand (O-9).
    if (periodWinner) {
      const ok = await requestConfirm({
        title: 'Close Period',
        message: `${periodWinner.player_name || 'The Winner'} Was Already Paid For This Period. Close It And Start The Next Interval?`,
        confirmLabel: 'Close Period',
      });
      if (!ok) return;
      setPeriodBusy(true);
      try {
        const closedAt = new Date().toISOString();
        const promoRes = await commanderFetch(`/api/commander/promotions/${activePromo.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            settings: { ...promoSettings, current_rollover: 0, last_period_closed_at: closedAt, period_started_at: closedAt },
          }),
        });
        if (!promoRes.ok) {
          const pJson = await readJson(promoRes);
          setMessage({ type: 'error', text: extractError(pJson, 'Failed To Close Period') });
          return;
        }
        setMessage({ type: 'success', text: 'Period Closed. No Second Payout Was Made.' });
        broadcastChange('settings');
        fetchData();
      } catch (err) {
        setMessage({ type: 'error', text: err?.message || 'Failed To Close Period' });
      } finally {
        setPeriodBusy(false);
      }
      return;
    }
    if (!currentHigh) return;
    const awardAmount = activePrizePool > 0 ? activePrizePool : Number(currentHigh.prize_amount || 0);
    const ok = await requestConfirm({
      title: 'Close Period And Award Winner',
      message: `Award $${awardAmount.toLocaleString()} To ${currentHigh.player_name || 'Current Leader'} And Reset Interval?`,
      confirmLabel: 'Award Winner',
    });
    if (!ok) return;
    await executeClosePeriodAward(awardAmount, { idempotencyKey: makeIdempotencyKey() });
  };

  const handleRolloverPeriod = async () => {
    if (!activePromo) return;
    const nextRollover = currentRollover + rolloverStep;
    const ok = await requestConfirm({
      title: 'Rollover High Hand Prize',
      message: `No Qualifying Hand This Interval? Add $${rolloverStep.toLocaleString()} To Next Period (New Pool: $${(basePrize + nextRollover).toLocaleString()}).`,
      confirmLabel: 'Rollover Prize',
    });
    if (!ok) return;

    setPeriodBusy(true);
    try {
      const res = await commanderFetch(`/api/commander/promotions/${activePromo.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          settings: {
            ...promoSettings,
            current_rollover: nextRollover,
            last_rollover_at: new Date().toISOString(),
          },
        }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        setMessage({ type: 'error', text: extractError(json, `Rollover Failed (${res.status})`) });
        return;
      }
      setMessage({ type: 'success', text: `Prize Rolled Over! New Pool: $${(basePrize + nextRollover).toLocaleString()}` });
      broadcastChange('settings');
      fetchData();
    } catch (err) {
      setMessage({ type: 'error', text: err?.message || 'Failed To Rollover Prize' });
    } finally {
      setPeriodBusy(false);
    }
  };

  // Search filtering
  const filteredHands = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return highHands;
    return highHands.filter(h => {
      const player = String(h.player_name || h.profiles?.display_name || '').toLowerCase();
      const desc = String(h.hand_description || h.notes || '').toLowerCase();
      const table = h.table_number ? `t${h.table_number} table ${h.table_number}` : '';
      return player.includes(q) || desc.includes(q) || table.includes(q);
    });
  }, [highHands, searchQuery]);

  // HH-P0-1: Consistent venue-timezone businessDateKey partitioning (zero duplication!)
  const activeDateKey = selectedDate || today;
  const todayHands = useMemo(() => {
    if (!activeDateKey) return [];
    return filteredHands.filter(
      h => h.created_at && businessDateKey(new Date(h.created_at), venueTimeZone) === activeDateKey
    );
  }, [filteredHands, activeDateKey, venueTimeZone]);

  const previousHands = useMemo(() => {
    if (!activeDateKey || selectedDate) return [];
    return filteredHands.filter(
      h => h.created_at && businessDateKey(new Date(h.created_at), venueTimeZone) !== activeDateKey
    );
  }, [filteredHands, activeDateKey, selectedDate, venueTimeZone]);

  // CSV Export for payout reconciliation (formula-injection safe via reportExport.downloadCsv)
  const exportCsv = async () => {
    const { downloadCsv } = await import('../../src/lib/commander/reportExport');
    downloadCsv({
      filename: `high-hands-${activeDateKey || 'all'}.csv`,
      headers: ['Date', 'Player', 'Hand', 'Rank', 'Hole Cards', 'Board Cards', 'Table', 'Prize', 'Verified', 'Paid', 'W-2G'],
      rows: filteredHands.map(h => [
        h.created_at ? businessDateKey(new Date(h.created_at), venueTimeZone) : '',
        h.player_name || h.profiles?.display_name || 'Unknown',
        h.hand_description || h.notes || '',
        formatRankBadge(h.hand_rank) || String(h.hand_rank || ''),
        normalizeCardsList(h.hand_cards || h.cards).join(' '),
        normalizeCardsList(h.board_cards).join(' '),
        h.table_number || '',
        h.prize_amount || 0,
        h.verified_at ? 'Yes' : 'No',
        h.is_paid ? 'Yes' : 'No',
        Number(h.prize_amount || 0) >= w2gThresholdFor(h.paid_at || h.created_at) ? 'Required' : 'No',
      ]),
    });
  };

  const renderHandRow = (h, showDate = false) => {
    const hole = normalizeCardsList(h.hand_cards || h.cards);
    const board = normalizeCardsList(h.board_cards);
    const prize = Number(h.prize_amount || 0);
    const needsW2G = prize >= w2gThresholdFor(h.paid_at || h.created_at);
    const isBusy = busyId === h.id;
    const isVoided = String(h.status || '') === 'rejected';

    return (
      <div key={h.id} className="px-4 py-3 flex flex-wrap sm:flex-nowrap items-center gap-3">
        <div className="w-10 h-10 rounded-full bg-[#1054AE]/15 flex items-center justify-center shrink-0">
          <Star className="w-5 h-5 text-[#F2F7FF]" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <p className="text-sm font-semibold text-white truncate">
              {h.hand_description || h.notes || formatRankBadge(h.hand_rank) || 'High Hand'}
            </p>
            {needsW2G && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EF4444]/15 border border-[#EF4444]/40 text-[#EF4444] text-xs font-bold">
                <AlertTriangle className="w-3 h-3" />
                W-2G
              </span>
            )}
            {h.is_paid && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-bold">
                Paid
              </span>
            )}
            {isVoided && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#132A42] border border-[#445E77] text-[#9FB3C8] text-xs font-bold">
                Voided
              </span>
            )}
          </div>
          <p className="text-xs text-[#BDD0E2] mt-0.5">
            {h.player_name || h.profiles?.display_name || 'Unknown'}
            {h.table_number ? ` · Table ${h.table_number}` : ''}
            {prize > 0 ? ` · $${prize.toLocaleString()}` : ''}
            {showDate && h.created_at ? ` · ${businessDateKey(new Date(h.created_at), venueTimeZone)}` : ''}
          </p>
          {(hole.length > 0 || board.length > 0) && (
            <div className="flex items-center gap-1.5 flex-wrap mt-1.5">
              {hole.map(c => <CardPill key={`h-${c}`} code={c} fourColor={fourColorDeck} />)}
              {hole.length > 0 && board.length > 0 && (
                <span className="text-xs text-[#93A9C0] mx-0.5">|</span>
              )}
              {board.map(c => <CardPill key={`b-${c}`} code={c} fourColor={fourColorDeck} />)}
            </div>
          )}
          {h.proof_photo_url && (
            <div className="mt-1.5">
              <SatinButton
                variant="ghost"
                size="sm"
                data-testid="hh-row-photo-thumb"
                onClick={() => setLightboxPhoto({
                  url: h.proof_photo_url,
                  title: `Felt Photo Proof - ${h.player_name || 'Player'}`,
                  subtitle: h.hand_description || h.notes || formatRankBadge(h.hand_rank) || 'High Hand',
                })}
                className="min-h-[36px] px-2 text-xs inline-flex items-center gap-1.5"
              >
                <img src={h.proof_photo_url} alt="Felt Proof" className="w-7 h-5 object-cover rounded" />
                <Camera className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                View Felt Photo
              </SatinButton>
            </div>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {!h.verified_at && !isVoided && canSupervise && (
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => handleVerify(h.id)}
              disabled={isBusy}
              className="min-w-[44px] min-h-[44px] px-3 text-[#F2F7FF] text-xs font-semibold flex items-center justify-center gap-1"
              aria-label="Verify High Hand"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span className="hidden sm:inline">Verify</span>
            </SatinButton>
          )}
          {h.verified_at && !h.is_paid && (
            <SatinButton
              variant="primary"
              size="sm"
              onClick={() => handlePay(h)}
              disabled={isBusy || !canPayOut}
              title={canPayOut ? undefined : PAYOUT_ROLE_REASON}
              className="min-w-[44px] min-h-[44px] px-3 text-xs font-semibold flex items-center justify-center gap-1"
              aria-label="Mark Paid"
            >
              <DollarSign className="w-4 h-4" />
              <span>{canPayOut ? 'Mark Paid' : 'Awaiting Payout'}</span>
            </SatinButton>
          )}
          {h.verified_at && h.is_paid && (
            <>
              <span className="inline-flex items-center gap-1 text-xs text-[#F2F7FF] font-semibold px-2.5 py-1 bg-[#1054AE]/10 rounded-full">
                <ShieldCheck className="w-3.5 h-3.5" />
                Verified
              </span>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => printPromoPayoutSlip({
                  title: 'High Hand Payout Slip',
                  playerName: h.player_name || h.profiles?.display_name || 'Player',
                  amount: prize,
                  tableNumber: h.table_number,
                  prizeDescription: h.hand_description || h.notes || formatRankBadge(h.hand_rank) || 'High Hand',
                  venueName,
                })}
                className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1"
              >
                <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                Print Slip
              </SatinButton>
            </>
          )}
          {h.verified_at && !h.is_paid && (
            <SatinButton
              variant="danger"
              size="sm"
              onClick={() => handleVoid(h)}
              disabled={isBusy || !canPayOut}
              title={canPayOut ? undefined : PAYOUT_ROLE_REASON}
              className="min-w-[44px] min-h-[44px] px-3 text-xs font-semibold flex items-center justify-center gap-1"
              aria-label="Void Hand"
            >
              <Ban className="w-4 h-4" />
              <span className="hidden sm:inline">Void Hand</span>
            </SatinButton>
          )}
          {!h.verified_at && !isVoided && !canSupervise && (
            <span className="text-xs text-[#BDD0E2] font-semibold px-2.5 py-1 bg-[#132A42] rounded-full">
              Awaiting Floor Verification
            </span>
          )}
          {!h.verified_at && canPayOut && (
            <SatinButton
              variant="danger"
              size="sm"
              onClick={() => handleDelete(h.id)}
              disabled={isBusy}
              className="min-w-[44px] min-h-[44px] flex items-center justify-center"
              aria-label="Delete High Hand"
            >
              <Trash2 className="w-4 h-4" />
            </SatinButton>
          )}
        </div>
      </div>
    );
  };

  const pickedSet = useMemo(() => new Set([...holeCards, ...boardCards]), [holeCards, boardCards]);
  const currentHole = normalizeCardsList(currentHigh?.hand_cards || currentHigh?.cards);
  const currentBoard = normalizeCardsList(currentHigh?.board_cards);

  return (
    <CommanderLayout title="High Hands" backHref="/commander/dashboard?card=displays">
      <SEOHead
        title="Commander - High Hands"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title="High Hands"
          summary="Record A Hand, Verify It, And Review The Current Period Before Paying A Winner."
          status={`${todayHands.length} Today`}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <a
            href="/commander/displays/promotions?preview=1&screen=high_hand"
            aria-label="Preview High Hand Display"
            target="_blank"
            rel="noopener noreferrer"
            className="px-3 min-h-[44px] rounded-lg bg-[#132A42] border border-[#445E77] text-[#BDD0E2] text-sm font-medium flex items-center gap-1.5 hover:text-white ml-auto"
          >
            <Tv className="w-4 h-4 text-[#F2F7FF]" />
            <span className="hidden sm:inline">TV Display</span>
          </a>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={exportCsv}
            disabled={filteredHands.length === 0}
            title={filteredHands.length === 0 ? 'No Hands To Export' : undefined}
            className="px-3 min-h-[44px] text-sm font-medium flex items-center gap-1.5"
            aria-label="Export CSV"
          >
            <Download className="w-4 h-4 text-[#F2F7FF]" />
            <span className="hidden sm:inline">Export CSV</span>
          </SatinButton>
          <button
            type="button"
            onClick={() => fetchData()}
            className="min-w-[44px] min-h-[44px] rounded-lg flex items-center justify-center active:bg-[#132A42]"
            aria-label="Refresh High Hands"
          >
            <RefreshCw className="w-5 h-5 text-[#BDD0E2]" />
          </button>
          <SatinButton
            variant="primary"
            size="sm"
            onClick={openForm}
            className="px-3.5 min-h-[44px] text-sm font-semibold flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            Record Hand
          </SatinButton>
        </PageBar>

        {message && (
          <div className={`mx-4 mt-3 px-4 py-2.5 rounded-xl text-sm font-medium border ${
            message.type === 'success'
              ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
              : 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
          }`}>
            {message.text}
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
          </div>
        ) : (
          <div className="px-4 py-4 space-y-4 max-w-5xl mx-auto">
            {loadError && (
              <LoadError message={loadError} onRetry={() => fetchData()} />
            )}
            {/* P1-1: Live High-Hand Interval Countdown Clock & Rollover Engine */}
            {activePromo && (
              <div className="bg-[#0A1829] border border-[#2A4560] rounded-2xl p-4">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className={`w-12 h-12 rounded-xl flex items-center justify-center border ${
                      countdown?.urgent
                        ? 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
                        : 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                    }`}>
                      <Clock className="w-6 h-6" />
                    </div>
                    <div>
                      <p className="text-xs text-[#9FB3C8] uppercase tracking-wider font-semibold">
                        {activePromo.name || 'Active High-Hand Interval'}
                      </p>
                      <div className="flex items-center gap-3 flex-wrap mt-0.5">
                        <span className={`text-2xl font-extrabold font-mono ${
                          countdown?.urgent ? 'text-[#EF4444]' : 'text-[#F2F7FF]'
                        }`}>
                          {countdown ? countdown.display : '--:--'}
                        </span>
                        <span className="text-xs px-2.5 py-1 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/30 text-[#F2F7FF] font-bold">
                          Pool: ${activePrizePool.toLocaleString()}
                          {currentRollover > 0 ? ` (+$${currentRollover.toLocaleString()} Rollover)` : ''}
                        </span>
                        {activePromo.qualifying_hands && (
                          <span className="text-xs px-2.5 py-1 rounded-full bg-[#132A42] border border-[#445E77] text-[#BDD0E2] font-semibold">
                            Min: {Array.isArray(activePromo.qualifying_hands) ? activePromo.qualifying_hands.join(', ') : activePromo.qualifying_hands}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    {(currentHigh || periodWinner) && (
                      <SatinButton
                        variant="primary"
                        size="sm"
                        onClick={handleClosePeriodAward}
                        disabled={periodBusy || !canPayOut}
                        title={canPayOut ? undefined : PAYOUT_ROLE_REASON}
                        className="min-h-[44px] px-3.5 text-xs font-bold flex items-center gap-1.5"
                      >
                        <Trophy className="w-4 h-4" />
                        {periodWinner ? 'Close Period (Winner Already Paid)' : 'Close Period And Award Winner'}
                      </SatinButton>
                    )}
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      onClick={handleRolloverPeriod}
                      disabled={periodBusy || !canPayOut}
                      title={canPayOut ? undefined : PAYOUT_ROLE_REASON}
                      className="min-h-[44px] px-3.5 text-[#F2F7FF] text-xs font-bold flex items-center gap-1.5"
                    >
                      <RotateCcw className="w-4 h-4" />
                      No Qualifier - Rollover Prize
                    </SatinButton>
                  </div>
                </div>
                {!canPayOut && (
                  <p className="mt-3 text-xs text-[#BDD0E2]">
                    Paying A Winner, Closing The Period And Rolling The Prize Over Need An Owner Or Manager.
                  </p>
                )}
                {periodState && periodState.state !== 'running' && (
                  <p role="status" data-testid="hh-period-ended" className="mt-3 text-sm font-semibold text-[#FCA5A5]">
                    {periodState.state === 'ready_to_award'
                      ? `Period Ended: Ready To Award. ${periodState.winner?.player_name || 'The Leader'} Leads. Nothing Is Paid Until Someone Awards The Winner.`
                      : periodState.state === 'ready_to_close'
                        ? 'Period Ended. The Winner Was Already Paid; Close The Period To Start The Next One.'
                        : 'Period Ended With No Verified Hand. Roll The Prize Over Or Verify A Hand.'}
                  </p>
                )}
              </div>
            )}

            {/* Current Leader Hero Card */}
            <div className="bg-gradient-to-br from-[#1054AE]/20 to-[#0C55C0]/10 border border-[#1054AE]/40 rounded-2xl p-5 text-center">
              <Crown className="w-8 h-8 text-[#F2F7FF] mx-auto mb-2" />
              <p className="text-xs text-[#BDD0E2] uppercase tracking-wider font-semibold mb-1">
                Current High Hand
              </p>
              {currentHigh ? (
                <>
                  <p className="text-2xl font-bold text-white">
                    {currentHigh.hand_description || currentHigh.notes || formatRankBadge(currentHigh.hand_rank)}
                  </p>
                  <p className="text-sm text-[#F2F7FF] font-semibold mt-1">
                    {currentHigh.player_name || currentHigh.profiles?.display_name || 'Unknown'}
                    {currentHigh.table_number ? ` · Table ${currentHigh.table_number}` : ''}
                    {Number(currentHigh.prize_amount || 0) > 0 ? ` · $${Number(currentHigh.prize_amount).toLocaleString()}` : ''}
                  </p>
                  {(currentHole.length > 0 || currentBoard.length > 0) && (
                    <div className="flex items-center justify-center gap-1.5 flex-wrap mt-3">
                      {currentHole.map(c => <CardPill key={`ch-${c}`} code={c} fourColor={fourColorDeck} />)}
                      {currentHole.length > 0 && currentBoard.length > 0 && (
                        <span className="text-xs text-[#9FB3C8] mx-1">|</span>
                      )}
                      {currentBoard.map(c => <CardPill key={`cb-${c}`} code={c} fourColor={fourColorDeck} />)}
                    </div>
                  )}
                  {Number(currentHigh.prize_amount || 0) >= w2gThresholdFor() && (
                    <div className="mt-2 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#EF4444]/15 border border-[#EF4444]/40 text-[#EF4444] text-xs font-bold">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      W-2G Tax Reporting Required (${w2gThresholdFor().toLocaleString()}+)
                    </div>
                  )}
                  <div className="mt-3 flex justify-center">
                    <SatinButton
                      variant="primary"
                      size="sm"
                      onClick={handleBlastCurrentHighToTvs}
                      disabled={publishingTv || !canPublishTv}
                      title={canPublishTv ? undefined : reasonFor('highhand.tv_publish')}
                      className="min-h-[40px] px-4 py-2 text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      {publishingTv ? <Loader2 className="w-4 h-4 animate-spin" /> : <Tv className="w-4 h-4 text-[#F2F7FF]" />}
                      1-Tap Publish To All TVs
                    </SatinButton>
                  </div>
                </>
              ) : (
                <p className="text-lg text-[#93A9C0]">No Qualifying Hands Today</p>
              )}
            </div>

            {/* Search & Date Filter Bar */}
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-[#9FB3C8] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="Search Player, Hand, Or Table..."
                  className="w-full min-h-[44px] pl-9 pr-3 rounded-xl bg-[#0A1829] border border-[#445E77] text-sm text-white placeholder-[#93A9C0] focus:border-[#1054AE] focus:outline-none"
                />
              </div>
              <div className="flex items-center gap-2">
                <Calendar className="w-4 h-4 text-[#9FB3C8]" />
                <input
                  type="date"
                  value={selectedDate}
                  onChange={e => setSelectedDate(e.target.value)}
                  aria-label="Filter By Date"
                  className="min-h-[44px] px-3 rounded-xl bg-[#0A1829] border border-[#445E77] text-sm text-white focus:border-[#1054AE] focus:outline-none"
                />
                {selectedDate && (
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => setSelectedDate('')}
                    className="min-h-[44px] px-3 text-xs font-semibold"
                  >
                    Today
                  </SatinButton>
                )}
              </div>
            </div>

            {/* Today's / Selected Date Hands */}
            <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl overflow-hidden">
              <div className="px-4 py-3 border-b border-[#445E77] flex items-center justify-between">
                <h3 className="text-sm font-bold text-white">
                  {selectedDate ? `Hands On ${selectedDate}` : "Today's Hands"}
                </h3>
                <span className="text-xs text-[#BDD0E2]">{todayHands.length} Recorded</span>
              </div>
              {todayHands.length > 0 ? (
                <div className="divide-y divide-[#445E77]">
                  {todayHands.map(h => renderHandRow(h, false))}
                </div>
              ) : (
                <div className="py-8 text-center text-[#93A9C0] text-sm">
                  {selectedDate ? 'No Hands Recorded On Selected Date' : 'No Hands Recorded Today'}
                </div>
              )}
            </div>

            {/* Previous Hands (strictly disjoint venue business day filter) */}
            {previousHands.length > 0 && (
              <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl overflow-hidden">
                <div className="px-4 py-3 border-b border-[#445E77] flex items-center justify-between">
                  <h3 className="text-sm font-bold text-white">Previous Hands</h3>
                  <span className="text-xs text-[#BDD0E2]">{previousHands.length} Total</span>
                </div>
                <div className="divide-y divide-[#445E77]">
                  {previousHands.slice(0, 30).map(h => renderHandRow(h, true))}
                </div>
              </div>
            )}

            {/* Toggleable Promo & BBJ Pool Ledger */}
            <div className="bg-[#0A1829] border border-[#2A4560] rounded-2xl overflow-hidden">
              <button
                type="button"
                onClick={() => setShowLedger(prev => !prev)}
                aria-expanded={showLedger}
                className="w-full min-h-[52px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[#132A42]/60 transition-colors"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-[#1054AE]/15 border border-[#1054AE]/40 flex items-center justify-center shrink-0">
                    <Vault className="w-5 h-5 text-[#F2F7FF]" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-[#F2F7FF]">Promo & BBJ Pool Ledger</h3>
                    <p className="text-xs text-[#9FB3C8]">
                      Track Bad Beat, Backup Seed, High Hand, And Splash Pot Reserves
                    </p>
                  </div>
                </div>
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] shrink-0">
                  {showLedger ? 'Hide Ledger' : 'Open Ledger'}
                  {showLedger ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                </span>
              </button>
              {showLedger && venueId && (
                <div className="border-t border-[#2A4560] p-4">
                  <JackpotPoolLedgerPanel venueId={venueId} staffRole={staffRole} />
                </div>
              )}
            </div>
          </div>
        )}

        {/* Record High Hand Modal with Visual 52-Card Picker & Evaluator */}
        {showForm && (
          <div
            className="fixed inset-0 bg-black/75 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
            onClick={(e) => { if (e.target === e.currentTarget) closeForm(); }}
          >
            <div className="bg-[#0A1829] border border-[#445E77] w-full sm:max-w-2xl rounded-t-3xl sm:rounded-2xl max-h-[92vh] overflow-y-auto">
              <div className="px-5 py-4 border-b border-[#445E77] flex items-center justify-between sticky top-0 bg-[#0A1829] z-10">
                <h2 className="text-lg font-bold text-white">Record High Hand</h2>
                <button
                  type="button"
                  onClick={closeForm}
                  className="min-w-[44px] min-h-[44px] rounded-lg flex items-center justify-center active:bg-[#132A42]"
                  aria-label="Close Modal"
                >
                  <X className="w-5 h-5 text-[#BDD0E2]" />
                </button>
              </div>

              <div className="p-5 space-y-4">
                {/* Player & Table/Prize */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-1">
                    <label className="text-xs font-semibold text-[#BDD0E2] mb-1.5 block">Player Name *</label>
                    <input
                      type="text"
                      value={form.player_name}
                      onChange={e => setForm({ ...form, player_name: e.target.value })}
                      className="w-full min-h-[44px] px-3.5 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:border-[#1054AE] focus:outline-none"
                      placeholder="Player Name"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-[#BDD0E2] mb-1.5 block">Table #</label>
                    <input
                      type="number"
                      value={form.table_number}
                      onChange={e => setForm({ ...form, table_number: e.target.value })}
                      className="w-full min-h-[44px] px-3.5 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:border-[#1054AE] focus:outline-none"
                      placeholder="Table"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-[#BDD0E2] mb-1.5 block">Prize $</label>
                    <input
                      type="number"
                      step="0.01"
                      value={form.prize_amount}
                      onChange={e => setForm({ ...form, prize_amount: e.target.value })}
                      disabled={!canSupervise}
                      title={canSupervise ? undefined : 'The Floor Sets The Prize'}
                      className="w-full min-h-[44px] px-3.5 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:border-[#1054AE] focus:outline-none disabled:opacity-50"
                      placeholder="0.00"
                    />
                  </div>
                </div>

                {/* Picker Mode Switcher: 5-Card Visual Verify vs Hold'em 7-Card */}
                <div className="flex items-center gap-2">
                  <SatinChip
                    selected={pickerMode === 'five_card'}
                    onClick={() => setPickerMode('five_card')}
                    className="flex-1 min-h-[40px] px-3 py-2 text-xs font-bold justify-center"
                  >
                    5-Card Quick Verification
                  </SatinChip>
                  <SatinChip
                    selected={pickerMode === 'holdem_7'}
                    onClick={() => setPickerMode('holdem_7')}
                    className="flex-1 min-h-[40px] px-3 py-2 text-xs font-bold justify-center"
                  >
                    Hold&apos;em Hole + Board (7 Cards)
                  </SatinChip>
                </div>

                {pickerMode === 'five_card' ? (
                  <VisualFiveCardPicker
                    value={fiveCards}
                    onChange={(nextCards) => setFiveCards(nextCards)}
                    fourColor={fourColorDeck}
                    onToggleFourColor={setFourColorDeck}
                    disabled={submitting}
                  />
                ) : (
                <div className="bg-[#040D18] border border-[#2A4560] rounded-xl p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <SatinChip
                        selected={pickTarget === 'hole'}
                        onClick={() => setPickTarget('hole')}
                        className="min-h-[38px] px-3 text-xs font-bold"
                      >
                        Hole Cards ({holeCards.length}/2)
                      </SatinChip>
                      <SatinChip
                        selected={pickTarget === 'board'}
                        onClick={() => setPickTarget('board')}
                        className="min-h-[38px] px-3 text-xs font-bold"
                      >
                        Board Cards ({boardCards.length}/5)
                      </SatinChip>
                    </div>
                    <div className="flex items-center gap-3 text-xs text-[#BDD0E2]">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={requireBothHole}
                          onChange={e => setRequireBothHole(e.target.checked)}
                          className="w-4 h-4 rounded"
                        />
                        Both Hole Play
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={fourColorDeck}
                          onChange={e => setFourColorDeck(e.target.checked)}
                          className="w-4 h-4 rounded"
                        />
                        4-Color
                      </label>
                      {(holeCards.length > 0 || boardCards.length > 0) && (
                        <button
                          type="button"
                          onClick={() => { setHoleCards([]); setBoardCards([]); setPickTarget('hole'); }}
                          className="text-xs text-[#EF4444] font-semibold"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Selected Cards Preview */}
                  <div className="flex flex-wrap items-center gap-2 min-h-[32px] p-2 rounded-lg bg-[#0A1829] border border-[#2A4560]">
                    <span className="text-xs text-[#9FB3C8] font-semibold">Hole:</span>
                    {holeCards.length > 0 ? holeCards.map(c => (
                      <CardPill
                        key={c}
                        code={c}
                        fourColor={fourColorDeck}
                        onRemove={() => setHoleCards(prev => prev.filter(x => x !== c))}
                      />
                    )) : <span className="text-xs text-[#93A9C0]">Pick 2</span>}
                    <span className="text-xs text-[#445E77] mx-1">|</span>
                    <span className="text-xs text-[#9FB3C8] font-semibold">Board:</span>
                    {boardCards.length > 0 ? boardCards.map(c => (
                      <CardPill
                        key={c}
                        code={c}
                        fourColor={fourColorDeck}
                        onRemove={() => setBoardCards(prev => prev.filter(x => x !== c))}
                      />
                    )) : <span className="text-xs text-[#93A9C0]">Pick 3-5</span>}
                  </div>

                  {/* Auto-Evaluated Result Banner */}
                  {evaluatedHand && (
                    <div className="px-3 py-2 rounded-lg bg-[#1054AE]/15 border border-[#1054AE]/40 flex items-center justify-between gap-2">
                      <div>
                        <p className="text-xs text-[#F2F7FF] font-bold uppercase tracking-wider">
                          Auto-Evaluated Hand
                        </p>
                        <p className="text-sm font-bold text-white">
                          {displayHandRank(evaluatedHand.rankName)} - {evaluatedHand.description}
                        </p>
                      </div>
                      <span className="text-xs font-mono text-[#F2F7FF] font-bold">
                        Score {evaluatedHand.exactScore}
                      </span>
                    </div>
                  )}

                  {/* Compact 4x13 Deck Matrix */}
                  <div className="space-y-1.5 overflow-x-auto">
                    {CARD_SUITS.map(({ code: suitCode, label: suitLabel, Icon: SuitIcon }) => {
                      const suitColor = getSuitColor(suitCode, fourColorDeck);
                      return (
                        <div key={suitCode} className="min-w-[460px]" style={{ display: 'grid', gridTemplateColumns: 'repeat(13, minmax(0, 1fr))', gap: 4 }}>
                          {CARD_RANKS.map(rankObj => {
                            const cardCode = `${rankObj.code}${suitCode}`;
                            const isPicked = pickedSet.has(cardCode);
                            const displayRank = rankObj.code === 'T' ? '10' : rankObj.code;
                            return (
                              <SatinButton
                                key={cardCode}
                                variant={isPicked ? 'ghost' : 'secondary'}
                                size="sm"
                                disabled={isPicked}
                                onClick={() => handlePickCard(cardCode)}
                                aria-label={`${rankObj.name} Of ${suitLabel}`}
                                className={`h-9 px-0 py-0 text-xs font-bold font-mono flex flex-col items-center justify-center leading-none ${
                                  isPicked ? 'opacity-25 cursor-not-allowed' : ''
                                }`}
                                style={{ color: suitColor }}
                              >
                                <span>{displayRank}</span>
                                <SuitIcon className="w-2.5 h-2.5 mt-0.5" style={{ color: suitColor }} />
                              </SatinButton>
                            );
                          })}
                        </div>
                      );
                    })}
                  </div>
                </div>
                )}

                {/* Manual Hand Rank Selector (Preserves DB Allowlist Strings) */}
                <div>
                  <label className="text-xs font-semibold text-[#BDD0E2] mb-1.5 block">
                    Hand Rank *{evaluatedHand ? ' (Set From The Cards Picked)' : ''}
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {HAND_RANKS.map(rank => (
                      <SatinChip
                        key={rank}
                        selected={form.hand_rank === rank}
                        onClick={() => setForm({ ...form, hand_rank: rank })}
                        disabled={Boolean(evaluatedHand)}
                        className="min-h-[44px] py-2 text-xs font-semibold justify-center disabled:cursor-not-allowed"
                      >
                        {displayHandRank(rank)}
                      </SatinChip>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="text-xs font-semibold text-[#BDD0E2] mb-1.5 block">Description (Cards)</label>
                  <input
                    type="text"
                    value={form.hand_description}
                    onChange={e => setForm({ ...form, hand_description: e.target.value })}
                    className="w-full min-h-[44px] px-4 py-3 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:border-[#1054AE] focus:outline-none"
                    placeholder="E.g., Aces Full Of Kings, Quad Jacks"
                  />
                </div>

                <FeltPhotoPickerField
                  value={form.photo_data_url}
                  onChange={(url) => setForm((prev) => ({ ...prev, photo_data_url: url }))}
                  disabled={submitting}
                />

                {/* P1-3: Verification Toggle */}
                {!canSupervise && (
                  <p className="text-xs text-[#BDD0E2] p-3 rounded-xl bg-[#132A42] border border-[#445E77]">
                    This Hand Is Sent To The Floor To Verify And Set The Prize.
                  </p>
                )}
                <label className={`flex items-center gap-3 p-3 rounded-xl bg-[#132A42] border border-[#445E77] cursor-pointer ${canSupervise ? '' : 'hidden'}`}>
                  <input
                    type="checkbox"
                    checked={form.auto_verify}
                    onChange={e => setForm({ ...form, auto_verify: e.target.checked })}
                    className="w-5 h-5 rounded"
                  />
                  <div>
                    <p className="text-sm font-semibold text-white">Auto-Verify This Hand</p>
                    <p className="text-xs text-[#BDD0E2]">
                      Immediately Qualify For Current Leader Board And TV Display
                    </p>
                  </div>
                </label>

                {/* The page banner sits behind this modal: a failed save says so here. */}
                {message?.type === 'error' && (
                  <p role="alert" className="px-4 py-2.5 rounded-xl text-sm font-medium border bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]">
                    {message.text}
                  </p>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <SatinButton
                    variant="secondary"
                    size="lg"
                    onClick={handleSubmit}
                    disabled={submitting || !form.player_name.trim() || (!form.hand_rank && !evaluatedHand)}
                    className="w-full min-h-[48px] py-3.5 px-4 font-bold text-sm flex items-center justify-center gap-2"
                  >
                    {submitting && !publishingTv ? <Loader2 className="w-5 h-5 animate-spin" /> : <Trophy className="w-5 h-5 text-[#F2F7FF]" />}
                    Record High Hand
                  </SatinButton>
                  <SatinButton
                    variant="primary"
                    size="lg"
                    onClick={handlePublishToAllTvs}
                    disabled={!canPublishTv || submitting || !form.player_name.trim() || (!form.hand_rank && !evaluatedHand)}
                    title={canPublishTv ? undefined : reasonFor('highhand.tv_publish')}
                    className="w-full min-h-[48px] py-3.5 px-4 font-bold text-sm flex items-center justify-center gap-2"
                  >
                    {publishingTv ? <Loader2 className="w-5 h-5 animate-spin" /> : <Tv className="w-5 h-5" />}
                    1-Tap Publish To All TVs
                  </SatinButton>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
      {dualCustodyChallenge && (
        <PromoDualCustodyModal
          open={Boolean(dualCustodyChallenge)}
          title={dualCustodyChallenge.title}
          detail={dualCustodyChallenge.detail}
          amount={dualCustodyChallenge.amount}
          threshold={dualCustodyChallenge.threshold}
          busy={dualCustodyBusy}
          error={dualCustodyError}
          onSubmitPin={(pin) => dualCustodyChallenge.onApprove?.(pin)}
          onCancel={() => { setDualCustodyChallenge(null); setDualCustodyError(''); }}
        />
      )}
      {lightboxPhoto && (
        <FeltPhotoLightboxModal
          open={Boolean(lightboxPhoto)}
          photoUrl={lightboxPhoto.url}
          title={lightboxPhoto.title}
          subtitle={lightboxPhoto.subtitle}
          onClose={() => setLightboxPhoto(null)}
        />
      )}
      <ConfirmDialog />
    </CommanderLayout>
  );
}
