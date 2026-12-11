/**
 * Staff Promotions Management Page
 * /commander/promotions
 * Create & manage venue promotions, Progressive Bad Beat Jackpot (BBJ),
 * interactive Awards approval/payout workflow, High Hands, Promo Codes & Analytics.
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import { supabase } from '../../src/lib/supabase';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Gift, Plus, DollarSign, Edit, Trash2, ToggleLeft, ToggleRight, Trophy, Zap,
  Target, Loader2, X, Check, Award, CheckCircle, User, BarChart3, CheckSquare,
  Square, GripVertical, Tv, Search, ArrowUp, ArrowDown, Download, Flame,
  Ban, ShieldCheck, AlertTriangle, Shuffle
} from 'lucide-react';
import PromotionCard from '../../src/components/commander/promotions/PromotionCard';
import HighHandDisplay from '../../src/components/commander/promotions/HighHandDisplay';
import DrawingPanel from '../../src/components/commander/promotions/DrawingPanel';
import { readDisplayHighHand } from '../../src/lib/commander/displayHighHand';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession, getToken } from '../../src/lib/commander/clientAuth';
import { commanderFetch, commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import PageHelp from '../../src/components/commander/shared/PageHelp';
import { businessDateKey } from '../../src/lib/commander/businessDate';
import { useBusinessDate } from '../../src/hooks/useVenueTimeZone';
import { apiData, asArray, readJson } from '../../src/lib/commander/apiShape';
import { downloadCsv } from '../../src/lib/commander/reportExport';
import { jackpotPayoutPlan } from '../../src/lib/commander/jackpotPayout';
import { canDo, reasonFor } from '../../src/lib/commander/promotionRoles';

const PromotionEditorModal = dynamic(
  () => import('../../src/components/commander/promotions/PromotionEditorModal'),
  { ssr: false }
);
// Promotions Now, the Ledger tab and Promotion Results (2026-12-11, lane 3).
const PromotionsNowPanel = dynamic(
  () => import('../../src/components/commander/promotions/PromotionsNowPanel'),
  { ssr: false }
);
const PromotionsLedgerTab = dynamic(
  () => import('../../src/components/commander/promotions/PromotionsLedgerTab'),
  { ssr: false }
);
const PromotionResultsPanel = dynamic(
  () => import('../../src/components/commander/promotions/PromotionResultsPanel'),
  { ssr: false }
);
const RoomEconomicsWinBackPanel = dynamic(
  () => import('../../src/components/commander/analytics/RoomEconomicsWinBackPanel'),
  { ssr: false }
);

const HAND_RANKS = [
  { value: 10, label: 'Royal Flush' },
  { value: 9, label: 'Straight Flush' },
  { value: 8, label: 'Four Of A Kind' },
  { value: 7, label: 'Full House' },
  { value: 6, label: 'Flush' },
  { value: 5, label: 'Straight' },
  { value: 4, label: 'Three Of A Kind' },
  { value: 3, label: 'Two Pair' },
  { value: 2, label: 'One Pair' },
  { value: 1, label: 'High Card' },
];

const TYPE_FILTER_OPTIONS = [
  { value: 'all', label: 'All Types' },
  { value: 'high_hand', label: 'High Hand' },
  { value: 'bad_beat', label: 'Bad Beat' },
  { value: 'splash_pot', label: 'Splash Pot' },
  { value: 'happy_hour', label: 'Happy Hour' },
  { value: 'tournament_bonus', label: 'Tournament Bonus' },
  { value: 'drawing', label: 'Drawing' },
  { value: 'loyalty', label: 'Loyalty' },
];

/**
 * PR-P0-4: Single source of truth for whether a promotion is active,
 * honoring `status` first and falling back to `is_active` only when status is unset.
 */
export function isPromoActive(promo) {
  if (!promo) return false;
  if (promo.status !== undefined && promo.status !== null && promo.status !== '') {
    return promo.status === 'active';
  }
  return Boolean(promo.is_active);
}

/**
 * PR-P0-5: Format stored hand_rank (numeric string "8", number 8, or exact
 * 7-digit evaluator score like 7141300) into its display rank label.
 */
export function formatHandRankLabel(rank) {
  if (rank === null || rank === undefined || rank === '') return 'Unknown';
  const num = Number(rank);
  if (Number.isFinite(num) && num > 0) {
    const cat = num > 10 ? Math.floor(num / 1000000) : num;
    const found = HAND_RANKS.find(r => r.value === cat);
    if (found) return found.label;
  }
  const text = String(rank).trim();
  const byName = HAND_RANKS.find(r => r.label.toLowerCase() === text.toLowerCase());
  return byName ? byName.label : (text || 'Unknown');
}

function extractError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error;
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message;
  if (typeof json.message === 'string' && json.message.trim()) return json.message;
  return fallback;
}

function RecordHighHandModal({ isOpen, onClose, onSubmit, onError, venueId, staff }) {
  const [formData, setFormData] = useState({
    player_name: '',
    hand_description: '',
    hand_rank: 8,
    table_number: '',
    prize_amount: 500,
    auto_verify: true,
  });
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState('');

  async function handleSubmit() {
    if (!formData.player_name.trim() || !formData.hand_description.trim()) return;
    setSubmitting(true);
    setErrorText('');
    try {
      const res = await commanderFetch('/api/commander/high-hands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          player_name: formData.player_name.trim(),
          hand_description: formData.hand_description.trim(),
          hand_rank: Number(formData.hand_rank) || 8,
          table_number: formData.table_number ? parseInt(formData.table_number, 10) : null,
          prize_amount: Number(formData.prize_amount) || 0,
          auto_verify: Boolean(formData.auto_verify),
        }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        const msg = extractError(json, `Request Failed (${res.status})`);
        setErrorText(msg);
        onError?.(msg);
        return;
      }
      const created = json?.high_hand || apiData(json).high_hand;
      if (created) {
        onSubmit?.(created);
        onClose();
        setFormData({
          player_name: '',
          hand_description: '',
          hand_rank: 8,
          table_number: '',
          prize_amount: 500,
          auto_verify: true,
        });
      } else {
        const msg = extractError(json, 'Failed To Record High Hand');
        setErrorText(msg);
        onError?.(msg);
      }
    } catch (error) {
      const msg = error?.message || 'Network Error';
      setErrorText(msg);
      onError?.(msg);
    } finally {
      setSubmitting(false);
    }
  }

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="cmd-panel cmd-corner-lights w-full max-w-lg max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
          <h3 className="text-lg font-semibold text-white">Record High Hand</h3>
          <button type="button" onClick={onClose} className="min-w-[44px] min-h-[44px] flex items-center justify-center hover:bg-[#132A42] rounded-lg" aria-label="Close Modal">
            <X className="w-5 h-5 text-[#BDD0E2]" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {errorText && (
            <div className="p-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-sm text-[#EF4444] font-medium">
              {errorText}
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-white mb-2">Player Name</label>
            <input
              type="text"
              value={formData.player_name}
              onChange={(e) => setFormData(prev => ({ ...prev, player_name: e.target.value }))}
              placeholder="E.g., John Smith"
              className="cmd-input w-full"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-white mb-2">Hand Type</label>
            <select
              value={formData.hand_rank}
              onChange={(e) => setFormData(prev => ({ ...prev, hand_rank: parseInt(e.target.value, 10) }))}
              className="cmd-input w-full"
            >
              {HAND_RANKS.map((rank) => (
                <option key={rank.value} value={rank.value}>{rank.label}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-white mb-2">Hand Description</label>
            <input
              type="text"
              value={formData.hand_description}
              onChange={(e) => setFormData(prev => ({ ...prev, hand_description: e.target.value }))}
              placeholder="E.g., Aces Full Of Kings, Quad Jacks"
              className="cmd-input w-full"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-white mb-2">Table Number</label>
              <input
                type="text"
                value={formData.table_number}
                onChange={(e) => setFormData(prev => ({ ...prev, table_number: e.target.value }))}
                placeholder="E.g., 5"
                className="cmd-input w-full"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-white mb-2">Prize Amount</label>
              <div className="relative">
                <DollarSign className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[#BDD0E2]" />
                <input
                  type="number"
                  value={formData.prize_amount}
                  onChange={(e) => setFormData(prev => ({ ...prev, prize_amount: parseInt(e.target.value, 10) || 0 }))}
                  className="cmd-input w-full pl-10"
                />
              </div>
            </div>
          </div>

          <label className="flex items-center gap-3 p-3 bg-[#132A42] rounded-lg cursor-pointer">
            <input
              type="checkbox"
              checked={formData.auto_verify}
              onChange={(e) => setFormData(prev => ({ ...prev, auto_verify: e.target.checked }))}
              className="w-5 h-5 text-[#86DAFF] border-[#445E77] rounded focus:ring-[#1981EC]"
            />
            <div>
              <p className="font-medium text-white">Auto-Verify This Hand</p>
              <p className="text-sm text-[#BDD0E2]">Mark As Verified By {staff?.display_name || 'You'}</p>
            </div>
          </label>
        </div>

        <div className="p-4 border-t border-[#445E77]">
          <button
            type="button"
            onClick={handleSubmit}
            disabled={!formData.player_name.trim() || !formData.hand_description.trim() || submitting}
            className="w-full h-12 bg-[#22D3EE] text-[#040D18] font-bold rounded-lg hover:bg-[#0EA5C6] transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {submitting ? <Loader2 className="w-5 h-5 animate-spin" /> : <Trophy className="w-5 h-5" />}
            Record High Hand
          </button>
        </div>
      </div>
    </div>
  );
}

// The role rules live in src/lib/commander/promotionRoles.js.
const PAYOUT_ROLE_REASON = reasonFor('award.pay');

function HighHandCard({ highHand, onVerify, onPay, busy = false, canPay = true }) {
  const rankLabel = formatHandRankLabel(highHand.hand_rank);
  const description = highHand.hand_description || highHand.notes || rankLabel;

  return (
    <div className="cmd-panel p-4">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-lg bg-[#22D3EE]/10 flex items-center justify-center shrink-0">
            <Trophy className="w-5 h-5 text-[#22D3EE]" />
          </div>
          <div className="min-w-0">
            <h3 className="font-semibold text-white truncate">
              {highHand.profiles?.display_name || highHand.player_name || 'Unknown Player'}
            </h3>
            <p className="text-sm text-[#BDD0E2] truncate">{description}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {highHand.is_paid && (
            <span className="flex items-center gap-1 px-2.5 py-1 bg-[#5AA9FF]/15 text-[#5AA9FF] text-xs font-semibold rounded-full">
              Paid
            </span>
          )}
          {highHand.verified_at ? (
            <>
              <span className="flex items-center gap-1 px-2.5 py-1 bg-[#5AA9FF]/10 text-[#5AA9FF] text-xs font-medium rounded-full">
                <CheckCircle className="w-3.5 h-3.5" />
                Verified
              </span>
              {!highHand.is_paid && onPay && (
                <button
                  type="button"
                  disabled={busy || !canPay}
                  title={canPay ? undefined : PAYOUT_ROLE_REASON}
                  onClick={() => onPay(highHand)}
                  className="px-3 min-h-[36px] rounded-full bg-[#0C55C0]/20 border border-[#38BDF8]/40 text-[#86DAFF] text-xs font-semibold disabled:opacity-50"
                >
                  Mark Paid
                </button>
              )}
            </>
          ) : String(highHand.status || '') === 'rejected' ? (
            // Voided from the High Hands page: off the board, not verifiable.
            <span className="px-2.5 py-1 bg-[#132A42] text-[#9FB3C8] text-xs font-semibold rounded-full">
              Voided
            </span>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => onVerify?.(highHand)}
              className="cmd-btn cmd-btn-primary px-3 min-h-[36px] text-xs font-semibold rounded-full disabled:opacity-50"
            >
              Verify
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-4 text-xs text-[#BDD0E2]">
        <span className="flex items-center gap-1">
          <Award className="w-4 h-4 text-[#22D3EE]" />
          {rankLabel}
        </span>
        {highHand.table_number && (
          <span>Table {highHand.table_number}</span>
        )}
        {Number(highHand.prize_amount || 0) > 0 && (
          <span className="flex items-center gap-1 text-[#5AA9FF] font-semibold">
            <DollarSign className="w-4 h-4" />
            ${Number(highHand.prize_amount).toLocaleString()}
          </span>
        )}
        {highHand.created_at && (
          <span>
            {new Date(highHand.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </span>
        )}
      </div>
    </div>
  );
}

const PROMO_STEPS = [
  {
    title: 'Promotions Now',
    body: 'The Panel At The Top Shows What Is Running Right Now (Promotions Inside Their Hours, The High Hand Leader And When Its Period Ends, Jackpot Amounts) And What Needs A Person: Hands To Verify, Hands And Awards To Pay, Awards To Approve, Drawings Due And A High Hand Period Ending Within 10 Minutes. One Tap Runs The Action; Money Actions Ask First. When Nothing Is Waiting It Says Nothing Needs Attention.',
  },
  {
    title: 'Hours Run Themselves',
    body: 'A Promotion With Hours Or Weekdays (Like A Happy Hour) Shows On The TVs Only While Its Hours Are Open, With Nobody Switching It On And Off. A High Hand Period That Has Ended Shows Ready To Award; Nothing Is Paid Until A Manager Taps Award Winner.',
  },
  {
    title: 'Big Wins On The TVs',
    body: 'A Bad Beat Jackpot Payout Or A High Hand Period Winner Takes Over The Room TVs For 20 Seconds. An Owner Or Manager Turns This On Or Off With Big Wins On TVs.',
  },
  {
    title: 'Six Tabs',
    body: 'Promotions, High Hands, Promo Codes, Drawings, Ledger And Analytics. The Button Beside The Count Changes With The Tab.',
    target: '[data-tour="promo-tabs"]',
  },
  {
    title: 'Ledger And Daily Report',
    body: 'The Ledger Tab Lists Every Award, Cage Payout, Void And Jackpot Pool Entry For The Business Days You Choose, With Who, When, Amount And Source, Totals And Export CSV. The Daily Report Shows Jackpot Money Held Against Paid Out, Jackpot Drops, High Hand Prizes Paid And Awards Paid And Voided. Every Drop, Payout, Amount Edit And Close On A Jackpot Card Is Listed With The Jackpot\'s Name; Drops Made Before These Rows Began Are Not Itemized, And The Report Says From Which Day.',
  },
  {
    title: 'Drawing Records And Results',
    body: 'Every Drawing Keeps Its Entrants, Ticket Counts, Method, Seed And Receipt; View Drawing Record Shows And Prints It. The Analytics Tab Compares Hours Played And The Waitlist During Each Timed Promotion With The Same Hours Without It.',
  },
  {
    title: 'Create A Promotion',
    body: 'Wizard Walks You Through A New Promo Step By Step. New Promo Opens The Full Form.',
  },
  {
    title: 'Progressive BBJ And Awards',
    body: 'Manage Your Bad Beat Jackpot Pool, Add Daily Drops, And Approve Or Pay Out Promotion Awards. Each Drop, Payout, Amount Edit And Close Writes One Ledger Row. A Drop Is Added Only Onto The Amount On Screen, So A Double Tap Adds It Once; If The Pool Changed, Nothing Is Added And The Card Refreshes. If The Money Saved But Its Ledger Row Did Not, The Page Says So In Red.',
  },
];

export default function PromotionsPage() {
  const router = useRouter();
  const { timeZone: venueTimeZone, today } = useBusinessDate();
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => { busEmit.sessionStart('commander-promotions'); }, []);

  const [staff, setStaff] = useState(null);
  // The award and high-hand payout routes accept owner and manager only.
  const canPayPromotions = canDo(staff, 'award.pay');
  const [venueId, setVenueId] = useState(null);
  const [promotions, setPromotions] = useState([]);
  const [highHands, setHighHands] = useState([]);
  const [currentHighHand, setCurrentHighHand] = useState(null);
  const [jackpots, setJackpots] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [editingPromo, setEditingPromo] = useState(null);
  const [showHighHandModal, setShowHighHandModal] = useState(false);
  const [filter, setFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTab, setActiveTab] = useState('promotions');

  // Awards Modal state (PR-P1-2)
  const [showAwardsModal, setShowAwardsModal] = useState(false);
  const [selectedPromoForAwards, setSelectedPromoForAwards] = useState(null);
  const [promoAwards, setPromoAwards] = useState([]);
  const [awardsLoading, setAwardsLoading] = useState(false);
  const [showNewAwardForm, setShowNewAwardForm] = useState(false);
  const [awardBusyId, setAwardBusyId] = useState(null);
  const [awardsError, setAwardsError] = useState(null);
  const [highHandsError, setHighHandsError] = useState(null);
  const [jackpotsError, setJackpotsError] = useState(null);
  const [highHandBusyId, setHighHandBusyId] = useState(null);
  const [newAwardForm, setNewAwardForm] = useState({
    player_name: '',
    prize_value: '',
    prize_description: '',
    notes: '',
    auto_approve: true,
  });

  // Progressive BBJ Manager state (PR-P1-1)
  const [showCreateJackpot, setShowCreateJackpot] = useState(false);
  const [newJackpotForm, setNewJackpotForm] = useState({ name: 'Bad Beat Jackpot', current_amount: '10000', seed_amount: '5000' });
  const [dropInputs, setDropInputs] = useState({});
  const [payoutJackpot, setPayoutJackpot] = useState(null);
  const [payoutForm, setPayoutForm] = useState({
    loser_name: '',
    winner_name: '',
    table_number: '',
    table_seats: '6',
    loser_pct: '50',
    winner_pct: '25',
    table_pct: '25',
  });
  const [jackpotBusy, setJackpotBusy] = useState(false);
  // A second tap before the busy state renders must not send a second drop.
  const dropInFlight = useRef(false);

  // Splash Pot Quick-Trigger Modal (PR-P1-3)
  const [splashPromo, setSplashPromo] = useState(null);
  const [splashForm, setSplashForm] = useState({ table_number: '', amount: '', player_name: 'Table Splash' });
  const [splashBusy, setSplashBusy] = useState(false);

  const [useWizard, setUseWizard] = useState(false);
  const [promoCodes, setPromoCodes] = useState([]);
  const [promoCodesLoading, setPromoCodesLoading] = useState(false);
  const [seedingPromos, setSeedingPromos] = useState(false);
  const [editingPromoCode, setEditingPromoCode] = useState(null);
  const [editCodeForm, setEditCodeForm] = useState({ code: '', description: '', max_uses: '' });

  const [draggedId, setDraggedId] = useState(null);
  const [dragOverId, setDragOverId] = useState(null);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [toast, setToast] = useState(null);
  const [showRoomEconomics, setShowRoomEconomics] = useState(false);

  useEffect(() => {
    const storedStaff = getStaffSession();
    if (!storedStaff) {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      return;
    }
    try {
      const staffData = JSON.parse(storedStaff);
      if (!staffData?.venue_id) {
        router.push('/commander/login').catch(() => {});
        return;
      }
      setStaff(staffData);
      setVenueId(staffData.venue_id);
    } catch (err) {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
  }, [router]);

  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  // Derived active high-hand promo (PR-P0-1: eliminates promotions dependency cycle!)
  const highHandPromo = useMemo(
    () => promotions.find(p => p.promotion_type === 'high_hand' && isPromoActive(p)) || null,
    [promotions]
  );

  const activeBadBeatPromo = useMemo(
    () => promotions.find(p => p.promotion_type === 'bad_beat' && isPromoActive(p)) || null,
    [promotions]
  );

  const fetchPromotions = useCallback(async (signal) => {
    if (!venueId) return;
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    try {
      const json = await commanderFetchJSON(
        `/api/commander/promotions?venue_id=${encodeURIComponent(venueId)}&limit=500`,
        validSignal ? { signal: validSignal } : {}
      );
      if (json && json.success === false) {
        setLoadError(extractError(json, 'Could Not Load Promotions'));
      } else if (json) {
        const d = apiData(json);
        const list = asArray(d.promotions).length > 0 ? asArray(d.promotions) : asArray(json.promotions);
        setPromotions(list);
        setLoadError(null);
      }
    } catch (error) {
      if (error?.name !== 'AbortError') {
        console.warn('Fetch promotions failed:', error);
        setLoadError(error?.message || 'Could Not Load Promotions');
      }
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  // PR-P0-1: fetchHighHands depends ONLY on [venueId] (NEVER promotions!)
  const fetchHighHands = useCallback(async (signal) => {
    if (!venueId) return;
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    try {
      const json = await commanderFetchJSON(
        `/api/commander/high-hands?venue_id=${encodeURIComponent(venueId)}&limit=30`,
        validSignal ? { signal: validSignal } : {}
      );
      if (json) {
        const d = apiData(json);
        const list = asArray(json.high_hands).length > 0 ? asArray(json.high_hands) : asArray(d.high_hands);
        setHighHands(list);
        setCurrentHighHand(readDisplayHighHand(json)?.current ?? null);
        setHighHandsError(null);
      }
    } catch (error) {
      if (error?.name !== 'AbortError') {
        console.warn('Fetch high hands failed:', error);
        setHighHandsError(error?.message || 'Could Not Load High Hands');
      }
    }
  }, [venueId]);

  const fetchJackpots = useCallback(async (signal) => {
    if (!venueId) return;
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    try {
      const json = await commanderFetchJSON(
        `/api/commander/promotions?venue_id=${encodeURIComponent(venueId)}&resource=jackpots`,
        validSignal ? { signal: validSignal } : {}
      );
      if (json) {
        const d = apiData(json);
        const list = asArray(d.jackpots).length > 0 ? asArray(d.jackpots) : asArray(json.jackpots);
        setJackpots(list);
        setJackpotsError(null);
      }
    } catch (error) {
      if (error?.name !== 'AbortError') {
        console.warn('Fetch jackpots failed:', error);
        setJackpotsError(error?.message || 'Could Not Load Jackpot Pools');
      }
    }
  }, [venueId]);

  // World Hub /api/promo/* requires a Bearer JWT rather than a PIN-only x-staff-session.
  // Calling commanderFetch directly would dispatch global `commander:unauthorized` on 401
  // and log out PIN terminals, so guard with getToken() and use scoped fetch().
  const promoApiFetch = useCallback(async (url, opts = {}) => {
    const token = getToken();
    if (!token) {
      return {
        ok: false,
        status: 401,
        pinTerminalBlocked: true,
        json: async () => ({ success: false, error: 'Owner Account Sign-In Required For Promo Codes' }),
      };
    }
    const headers = {
      Authorization: `Bearer ${token}`,
      ...(opts.headers || {}),
    };
    return fetch(url, { ...opts, headers });
  }, []);

  const fetchPromoCodes = useCallback(async (signal) => {
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    setPromoCodesLoading(true);
    try {
      const res = await promoApiFetch(
        '/api/promo/admin-promo-codes',
        validSignal ? { signal: validSignal } : {}
      );
      const json = await readJson(res);
      if (!res.ok) {
        if (!res.pinTerminalBlocked) {
          setToast({ type: 'error', text: extractError(json, `Failed To Load Promo Codes (${res.status})`) });
        }
        return;
      }
      const d = apiData(json);
      const list = asArray(json?.codes).length > 0 ? asArray(json?.codes) : asArray(d.codes);
      setPromoCodes(list);
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('Fetch promo codes error:', err);
      }
    } finally {
      setPromoCodesLoading(false);
    }
  }, [promoApiFetch]);

  const seedPremadePromos = async () => {
    setSeedingPromos(true);
    try {
      const res = await promoApiFetch('/api/promo/seed-premade', { method: 'POST' });
      const json = await readJson(res);
      if (!res.ok) {
        setToast({ type: 'error', text: extractError(json, `Failed To Seed Promos (${res.status})`) });
        return;
      }
      if (json?.success) {
        setToast({ type: 'success', text: json.message || 'Pre-Made Promo Codes Loaded' });
        fetchPromoCodes();
      } else {
        setToast({ type: 'error', text: extractError(json, 'Failed To Seed Promos') });
      }
    } catch (err) {
      setToast({ type: 'error', text: err?.message || 'Failed To Seed Promos' });
    } finally {
      setSeedingPromos(false);
    }
  };

  const togglePromoCode = async (code) => {
    try {
      const res = await promoApiFetch('/api/promo/admin-promo-codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: code.id, is_active: !code.is_active }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        setToast({ type: 'error', text: extractError(json, `Failed To Toggle Promo Code (${res.status})`) });
        return;
      }
      fetchPromoCodes();
    } catch (err) {
      setToast({ type: 'error', text: err?.message || 'Action Failed: Toggle Promo Code. Please Try Again.' });
    }
  };

  const deletePromoCode = async (code) => {
    const ok = await requestConfirm({
      title: 'Deactivate Promo Code',
      message: `Deactivate Promo Code "${code.code}"?`,
      confirmLabel: 'Deactivate',
      destructive: true,
    });
    if (!ok) return;
    try {
      const res = await promoApiFetch(`/api/promo/admin-promo-codes?id=${encodeURIComponent(code.id)}`, {
        method: 'DELETE',
      });
      const json = await readJson(res);
      if (!res.ok) {
        setToast({ type: 'error', text: extractError(json, `Failed To Remove Promo Code (${res.status})`) });
        return;
      }
      setToast({ type: 'success', text: `Promo Code "${code.code}" Removed` });
      fetchPromoCodes();
    } catch (err) {
      setToast({ type: 'error', text: err?.message || 'Action Failed: Delete Promo Code. Please Try Again.' });
    }
  };

  const openEditPromoCode = (code) => {
    setEditCodeForm({ code: code.code, description: code.description || '', max_uses: code.max_uses ?? '' });
    setEditingPromoCode(code);
  };

  const savePromoCode = async () => {
    if (!editingPromoCode) return;
    try {
      const res = await promoApiFetch('/api/promo/admin-promo-codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingPromoCode.id,
          code: editCodeForm.code,
          description: editCodeForm.description,
          max_uses: editCodeForm.max_uses === '' ? null : parseInt(editCodeForm.max_uses, 10),
        }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        setToast({ type: 'error', text: extractError(json, `Request Failed (${res.status})`) });
        return;
      }
      setEditingPromoCode(null);
      setToast({ type: 'success', text: 'Promo Code Updated' });
      fetchPromoCodes();
    } catch (err) {
      setToast({ type: 'error', text: err?.message || 'Failed To Save' });
    }
  };

  // Initial load with AbortController cleanup (zero infinite loop!)
  useEffect(() => {
    if (!venueId) return undefined;
    const c = new AbortController();
    fetchPromotions(c.signal);
    fetchHighHands(c.signal);
    fetchJackpots(c.signal);
    return () => c.abort();
  }, [venueId, fetchPromotions, fetchHighHands, fetchJackpots]);

  useCommanderSync(
    venueId,
    () => { fetchPromotions(); fetchHighHands(); fetchJackpots(); },
    { tables: ['commander_promotions', 'commander_high_hands'], poll: { fastMs: 20000 } }
  );

  useEffect(() => {
    if (!venueId) return undefined;
    let reconnects = 0;
    const MAX_RECONNECT = 3;
    let currentChannel = null;
    let reconnectTimer = null;

    function connectChannel() {
      if (currentChannel) {
        try { supabase.removeChannel(currentChannel); } catch { /* ignore */ }
      }
      const channel = supabase.channel(`promotions-realtime-${venueId}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'commander_promotions', filter: `venue_id=eq.${venueId}` },
          () => { fetchPromotions(); }
        )
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            reconnects = 0;
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            if (reconnects < MAX_RECONNECT) {
              reconnects++;
              reconnectTimer = setTimeout(connectChannel, 3000 * reconnects);
            }
          }
        });
      currentChannel = channel;
    }

    connectChannel();
    return () => {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (currentChannel) {
        try { supabase.removeChannel(currentChannel); } catch { /* ignore */ }
      }
    };
  }, [venueId, fetchPromotions]);

  // Filtered & sorted promotions (PR-P0-4: uses isPromoActive consistently!)
  const filteredPromos = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return promotions.filter(p => {
      const active = isPromoActive(p);
      if (filter === 'active' && !active) return false;
      if (filter === 'inactive' && active) return false;
      if (typeFilter !== 'all' && p.promotion_type !== typeFilter) return false;
      if (q) {
        const hay = `${p.name || ''} ${p.description || ''} ${p.promotion_type || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }).sort((a, b) => ((a.settings?.display_order ?? 999) - (b.settings?.display_order ?? 999)));
  }, [promotions, filter, typeFilter, searchQuery]);

  // Today's high hands count using venue business day (PR-P2-3)
  const todayHighHandsCount = useMemo(() => {
    if (!today) return highHands.length;
    return highHands.filter(h => h.created_at && businessDateKey(new Date(h.created_at), venueTimeZone) === today).length;
  }, [highHands, today, venueTimeZone]);

  // Bulk selection handlers
  const toggleSelect = (id) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  // Bulk actions reach only what is on screen: a promotion selected before
  // the search or a filter hid it used to be paused or deleted with the rest.
  const selectedVisibleIds = useMemo(
    () => filteredPromos.filter(p => selectedIds.has(p.id)).map(p => p.id),
    [filteredPromos, selectedIds]
  );
  const selectAll = () => {
    if (filteredPromos.length > 0 && selectedVisibleIds.length === filteredPromos.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredPromos.map(p => p.id)));
    }
  };
  const clearSelection = () => setSelectedIds(new Set());

  async function bulkToggle(activate) {
    const ids = selectedVisibleIds;
    if (ids.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      const results = await Promise.allSettled(ids.map(id =>
        commanderFetch(`/api/commander/promotions/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: activate ? 'active' : 'paused', is_active: activate }),
        }).then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r; })
      ));
      const failed = results.filter(r => r.status === 'rejected').length;
      if (failed > 0) {
        setToast({ type: 'error', text: `${failed} Of ${ids.length} Operations Failed` });
      } else {
        setToast({ type: 'success', text: `${ids.length} Promotions Updated` });
      }
      clearSelection();
      broadcastChange('settings');
      fetchPromotions();
    } catch (error) {
      setToast({ type: 'error', text: `Bulk Operation Failed: ${error?.message || 'Unknown Error'}` });
    } finally {
      setBulkBusy(false);
    }
  }

  async function bulkDelete() {
    const ids = selectedVisibleIds;
    if (ids.length === 0 || bulkBusy) return;
    const ok = await requestConfirm({
      title: 'Delete Promotions',
      message: `Delete ${ids.length} Selected Promotion${ids.length === 1 ? '' : 's'}? This Action Cannot Be Undone.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    setBulkBusy(true);
    try {
      const results = await Promise.allSettled(ids.map(id =>
        commanderFetch(`/api/commander/promotions/${id}`, { method: 'DELETE' })
          .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r; })
      ));
      const failed = results.filter(r => r.status === 'rejected').length;
      if (failed > 0) {
        setToast({ type: 'error', text: `${failed} Of ${ids.length} Deletions Failed` });
      } else {
        setToast({ type: 'success', text: `${ids.length} Promotions Deleted` });
      }
      clearSelection();
      broadcastChange('settings');
      fetchPromotions();
    } catch (error) {
      setToast({ type: 'error', text: `Bulk Delete Failed: ${error?.message || 'Unknown Error'}` });
    } finally {
      setBulkBusy(false);
    }
  }

  // Analytics computed data
  const analytics = useMemo(() => {
    if (!promotions.length) return null;
    const totalAwarded = promotions.reduce((s, p) => s + (Number(p.total_awarded) || 0), 0);
    const totalValue = promotions.reduce((s, p) => s + (Number(p.total_value_awarded) || 0), 0);
    const activeCount = promotions.filter(p => isPromoActive(p)).length;
    const byType = {};
    promotions.forEach(p => {
      const t = p.promotion_type || 'other';
      if (!byType[t]) byType[t] = { count: 0, awarded: 0, value: 0 };
      byType[t].count++;
      byType[t].awarded += Number(p.total_awarded) || 0;
      byType[t].value += Number(p.total_value_awarded) || 0;
    });
    const draftCount = promotions.filter(p => p.status === 'draft').length;
    const expiredCount = promotions.filter(p => p.status === 'completed' || p.status === 'expired').length;
    const pausedCount = promotions.filter(p => p.status === 'paused').length;
    const avgPerAward = totalAwarded > 0 ? Math.round(totalValue / totalAwarded) : 0;
    return { totalAwarded, totalValue, activeCount, draftCount, expiredCount, pausedCount, total: promotions.length, byType, avgPerAward };
  }, [promotions]);

  useEffect(() => {
    if (activeTab === 'promo-codes' && promoCodes.length === 0) {
      fetchPromoCodes();
    }
  }, [activeTab, promoCodes.length, fetchPromoCodes]);

  // ── Awards Workflow Handlers (PR-P1-2) ──
  const loadPromoAwards = useCallback(async (promoId) => {
    setAwardsLoading(true);
    try {
      const json = await commanderFetchJSON(`/api/commander/promotions/${promoId}/awards?limit=50`, {});
      const d = apiData(json);
      const list = asArray(json?.awards).length > 0 ? asArray(json?.awards) : asArray(d.awards);
      setPromoAwards(list);
      setAwardsError(null);
    } catch (error) {
      console.warn('Fetch awards failed:', error);
      // Never show "No Awards Recorded Yet" for a list that did not load:
      // staff would record (and pay) the same award a second time.
      setPromoAwards([]);
      setAwardsError(error?.message || 'Could Not Load Awards');
    } finally {
      setAwardsLoading(false);
    }
  }, []);

  async function handleViewAwards(promo) {
    setSelectedPromoForAwards(promo);
    setShowAwardsModal(true);
    setShowNewAwardForm(false);
    setPromoAwards([]);
    setAwardsError(null);
    setNewAwardForm({
      player_name: '',
      prize_value: promo.prize_value ? String(promo.prize_value) : '',
      prize_description: `${promo.name} Winner`,
      notes: '',
      auto_approve: true,
    });
    loadPromoAwards(promo.id);
  }

  async function handleCreateAward() {
    if (!selectedPromoForAwards || !newAwardForm.player_name.trim() || !newAwardForm.prize_value) return;
    setAwardBusyId('new');
    try {
      const res = await commanderFetch(`/api/commander/promotions/${selectedPromoForAwards.id}/awards`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          player_name: newAwardForm.player_name.trim(),
          prize_value: Number(newAwardForm.prize_value),
          prize_description: newAwardForm.prize_description.trim() || `${selectedPromoForAwards.name} Winner`,
          notes: newAwardForm.notes.trim() || null,
          auto_approve: Boolean(newAwardForm.auto_approve),
        }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        setToast({ type: 'error', text: extractError(json, `Failed To Record Award (${res.status})`) });
        return;
      }
      setToast({ type: 'success', text: 'Promotion Award Recorded!' });
      setShowNewAwardForm(false);
      setNewAwardForm({
        player_name: '',
        prize_value: selectedPromoForAwards.prize_value ? String(selectedPromoForAwards.prize_value) : '',
        prize_description: `${selectedPromoForAwards.name} Winner`,
        notes: '',
        auto_approve: true,
      });
      await loadPromoAwards(selectedPromoForAwards.id);
      fetchPromotions();
    } catch (err) {
      setToast({ type: 'error', text: err?.message || 'Failed To Record Award' });
    } finally {
      setAwardBusyId(null);
    }
  }

  async function handleAwardAction(award, action) {
    if (!selectedPromoForAwards) return;
    const awardWho = award.player_name || award.profiles?.display_name || 'Player';
    const awardAmount = `$${Number(award.prize_value || 0).toLocaleString()}`;
    if (action === 'void') {
      const ok = await requestConfirm({
        title: 'Void Promotion Award',
        message: award.status === 'paid'
          ? `Void The Paid ${awardAmount} Award For ${awardWho}? Its Cage Payout Is Voided Too, So The Drawer Expects The Money Back.`
          : `Void ${awardAmount} Award For ${awardWho}?`,
        confirmLabel: 'Void Award',
        destructive: true,
      });
      if (!ok) return;
    }
    if (action === 'pay') {
      const ok = await requestConfirm({
        title: 'Mark Award Paid',
        message: `Pay ${awardAmount} To ${awardWho}? This Records A Cage Payout.`,
        confirmLabel: 'Mark Paid',
      });
      if (!ok) return;
    }
    setAwardBusyId(award.id);
    try {
      const res = await commanderFetch(`/api/commander/promotions/${selectedPromoForAwards.id}/awards/${award.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        setToast({ type: 'error', text: extractError(json, `Award Update Failed (${res.status})`) });
        return;
      }
      setToast({ type: 'success', text: json?.message || 'Award Updated' });
      await loadPromoAwards(selectedPromoForAwards.id);
      fetchPromotions();
    } catch (err) {
      setToast({ type: 'error', text: err?.message || 'Award Update Failed' });
    } finally {
      setAwardBusyId(null);
    }
  }

  // ── Progressive Bad Beat Jackpot Handlers (PR-P1-1) ──
  // A jackpot money change that saved while its ledger row did not is said
  // out loud, never shown as a plain success (2026-12-11).
  function jackpotResultToast(json, successText) {
    if (json?.ledger_warning) {
      setToast({ type: 'error', text: json.ledger_warning });
    } else {
      setToast({ type: 'success', text: successText });
    }
  }

  function applyJackpotRow(row) {
    if (row && row.id) setJackpots((prev) => prev.map((j) => (j.id === row.id ? { ...j, ...row } : j)));
  }

  async function handleCreateJackpot() {
    if (!newJackpotForm.name.trim()) return;
    setJackpotBusy(true);
    try {
      const res = await commanderFetch('/api/commander/promotions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resource: 'jackpot',
          action: 'create_jackpot',
          venue_id: venueId,
          name: newJackpotForm.name.trim(),
          current_amount: Number(newJackpotForm.current_amount) || 0,
          seed_amount: Number(newJackpotForm.seed_amount) || 0,
        }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        setToast({ type: 'error', text: extractError(json, `Failed To Create Jackpot (${res.status})`) });
        return;
      }
      jackpotResultToast(json, 'Progressive Jackpot Created!');
      setShowCreateJackpot(false);
      setNewJackpotForm({ name: 'Bad Beat Jackpot', current_amount: '10000', seed_amount: '5000' });
      fetchJackpots();
    } catch (err) {
      setToast({ type: 'error', text: err?.message || 'Failed To Create Jackpot' });
    } finally {
      setJackpotBusy(false);
    }
  }

  async function handleAddJackpotDrop(jp, amountOverride) {
    const raw = amountOverride !== undefined ? amountOverride : dropInputs[jp.id];
    const dropAmount = Number(raw);
    if (!Number.isFinite(dropAmount) || dropAmount <= 0) {
      setToast({ type: 'error', text: 'Enter A Valid Drop Amount' });
      return;
    }
    if (dropInFlight.current) return;
    dropInFlight.current = true;
    setJackpotBusy(true);
    try {
      const res = await commanderFetch('/api/commander/promotions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resource: 'jackpot',
          action: 'add_drop',
          venue_id: venueId,
          jackpot_id: jp.id,
          drop_amount: dropAmount,
          // Added only onto the amount on screen, so a resent drop is refused.
          expected_amount: Number(jp.current_amount || 0),
        }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        setToast({ type: 'error', text: extractError(json, `Drop Failed (${res.status})`) });
        if (json?.code === 'JACKPOT_AMOUNT_CHANGED') {
          applyJackpotRow(json.jackpot);
          fetchJackpots();
        }
        return;
      }
      jackpotResultToast(json, json?.message || `Added $${dropAmount.toLocaleString()} Drop`);
      applyJackpotRow(json?.jackpot);
      setDropInputs(prev => ({ ...prev, [jp.id]: '' }));
      fetchJackpots();
    } catch (err) {
      setToast({ type: 'error', text: err?.message || 'Drop Failed' });
    } finally {
      dropInFlight.current = false;
      setJackpotBusy(false);
    }
  }

  async function handleCloseJackpot(jp) {
    const ok = await requestConfirm({
      title: 'Close Jackpot Pool',
      message: `Close "${jp.name}"? It Comes Off This Page And The Room TVs. Its Record Is Kept.`,
      confirmLabel: 'Close Pool',
      destructive: true,
    });
    if (!ok) return;
    setJackpotBusy(true);
    try {
      const res = await commanderFetch('/api/commander/promotions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resource: 'jackpot',
          action: 'update_jackpot',
          venue_id: venueId,
          jackpot_id: jp.id,
          status: 'closed',
        }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        setToast({ type: 'error', text: extractError(json, `Close Pool Failed (${res.status})`) });
        return;
      }
      jackpotResultToast(json, 'Jackpot Pool Closed');
      fetchJackpots();
      broadcastChange('settings');
    } catch (err) {
      setToast({ type: 'error', text: err?.message || 'Close Pool Failed' });
    } finally {
      setJackpotBusy(false);
    }
  }

  async function handleConfirmJackpotPayout() {
    if (!payoutJackpot || jackpotBusy) return;
    const plan = jackpotPayoutPlan(payoutForm, payoutJackpot.current_amount);
    if (plan.error) {
      setToast({ type: 'error', text: plan.error });
      return;
    }
    setJackpotBusy(true);
    try {
      const res = await commanderFetch('/api/commander/promotions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resource: 'jackpot',
          action: 'payout_jackpot',
          venue_id: venueId,
          jackpot_id: payoutJackpot.id,
          promotion_id: activeBadBeatPromo?.id || null,
          payout_amount: plan.total,
          loser_name: payoutForm.loser_name,
          winner_name: payoutForm.winner_name,
          table_number: payoutForm.table_number,
          table_seats: plan.seats,
          loser_pct: plan.loserPct,
          winner_pct: plan.winnerPct,
          table_pct: plan.tablePct,
        }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        setToast({ type: 'error', text: extractError(json, `Jackpot Payout Failed (${res.status})`) });
        return;
      }
      jackpotResultToast(json, json?.message || 'Jackpot Paid Out And Reset!');
      busEmit.celebration('confetti');
      setPayoutJackpot(null);
      fetchJackpots();
      fetchPromotions();
    } catch (err) {
      setToast({ type: 'error', text: err?.message || 'Jackpot Payout Failed' });
    } finally {
      setJackpotBusy(false);
    }
  }

  // ── Splash Pot Quick-Trigger (PR-P1-3) ──
  async function handleTriggerSplashPot() {
    if (!splashPromo) return;
    const amt = Number(splashForm.amount || splashPromo.prize_value || 0);
    if (!Number.isFinite(amt) || amt <= 0) {
      setToast({ type: 'error', text: 'Valid Splash Pot Amount Required' });
      return;
    }
    setSplashBusy(true);
    try {
      const res = await commanderFetch(`/api/commander/promotions/${splashPromo.id}/awards`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          player_name: splashForm.player_name.trim() || `Table ${splashForm.table_number || 'Floor'} Splash`,
          prize_value: amt,
          prize_description: `Splash Pot${splashForm.table_number ? ` - Table ${splashForm.table_number}` : ''}`,
          mark_paid: true,
        }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        setToast({ type: 'error', text: extractError(json, `Splash Pot Failed (${res.status})`) });
        return;
      }
      // Best-effort TV announcement flash
      try {
        await commanderFetch('/api/commander/announcements', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            venue_id: venueId,
            title: `Splash Pot: $${amt.toLocaleString()}`,
            message: `$${amt.toLocaleString()} Splash Pot${splashForm.table_number ? ` At Table ${splashForm.table_number}` : ' On The Floor'}!`,
            priority: 'urgent',
            expires_at: new Date(Date.now() + 2 * 60 * 1000).toISOString(),
          }),
        });
      } catch { /* non-fatal TV flash */ }

      setToast({ type: 'success', text: `$${amt.toLocaleString()} Splash Pot Logged!` });
      busEmit.celebration('confetti');
      setSplashPromo(null);
      fetchPromotions();
    } catch (err) {
      setToast({ type: 'error', text: err?.message || 'Splash Pot Failed' });
    } finally {
      setSplashBusy(false);
    }
  }

  // ── High Hand Actions ──
  async function handleVerifyHighHand(highHand) {
    if (highHandBusyId) return;
    setHighHandBusyId(highHand.id);
    try {
      const res = await commanderFetch(`/api/commander/high-hands/${highHand.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'verify' }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        setToast({ type: 'error', text: extractError(json, `Verify Failed (${res.status})`) });
        return;
      }
      setToast({ type: 'success', text: 'High Hand Verified!' });
      fetchHighHands();
      broadcastChange('settings');
    } catch (error) {
      setToast({ type: 'error', text: error?.message || 'Verify High Hand Failed. Please Try Again.' });
    } finally {
      setHighHandBusyId(null);
    }
  }

  async function handlePayHighHand(highHand) {
    const ok = await requestConfirm({
      title: 'Mark High Hand Paid',
      message: `Mark ${highHand.player_name || 'Player'} As Paid?`,
      confirmLabel: 'Mark Paid',
    });
    if (!ok || highHandBusyId) return;
    setHighHandBusyId(highHand.id);
    try {
      const res = await commanderFetch(`/api/commander/high-hands/${highHand.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pay', promotion_id: highHandPromo?.id || null }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        setToast({ type: 'error', text: extractError(json, `Payout Failed (${res.status})`) });
        return;
      }
      setToast({ type: 'success', text: 'High Hand Marked Paid!' });
      fetchHighHands();
      fetchPromotions();
    } catch (err) {
      setToast({ type: 'error', text: err?.message || 'Payout Failed' });
    } finally {
      setHighHandBusyId(null);
    }
  }

  // ── Promotion CRUD Handlers ──
  async function handleToggle(promo) {
    const nextActive = !isPromoActive(promo);
    try {
      const res = await commanderFetch(`/api/commander/promotions/${promo.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextActive ? 'active' : 'paused', is_active: nextActive }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        setToast({ type: 'error', text: extractError(json, `Failed To Toggle Promotion (${res.status})`) });
        return;
      }
      setToast({ type: 'success', text: nextActive ? 'Promotion Activated' : 'Promotion Paused' });
      broadcastChange('settings');
      fetchPromotions();
    } catch (error) {
      setToast({ type: 'error', text: error?.message || 'Failed To Toggle Promotion. Please Try Again.' });
    }
  }

  async function handleDelete(promo) {
    const ok = await requestConfirm({
      title: 'Delete Promotion',
      message: `Delete "${promo.name}"? This Action Cannot Be Undone.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    try {
      const res = await commanderFetch(`/api/commander/promotions/${promo.id}`, { method: 'DELETE' });
      const json = await readJson(res);
      if (!res.ok) {
        setToast({ type: 'error', text: extractError(json, `Failed To Delete Promotion (${res.status})`) });
        return;
      }
      setToast({ type: 'success', text: 'Promotion Deleted' });
      broadcastChange('settings');
      fetchPromotions();
    } catch (error) {
      setToast({ type: 'error', text: error?.message || 'Failed To Delete Promotion. Please Try Again.' });
    }
  }

  function handleEdit(promo) {
    setEditingPromo(promo);
    setShowEditModal(true);
  }

  async function handleDuplicate(promo) {
    try {
      const cloneData = {
        venue_id: venueId,
        name: `${promo.name} (Copy)`,
        description: promo.description,
        promotion_type: promo.promotion_type,
        prize_type: promo.prize_type,
        prize_value: promo.prize_value,
        prize_description: promo.prize_description,
        start_date: promo.start_date,
        end_date: promo.end_date,
        days_of_week: promo.days_of_week,
        start_time: promo.start_time,
        end_time: promo.end_time,
        is_recurring: promo.is_recurring,
        min_stakes: promo.min_stakes,
        min_hours_played: promo.min_hours_played,
        min_buyin: promo.min_buyin,
        game_types: promo.game_types,
        qualifying_hands: promo.qualifying_hands,
        is_featured: false,
        image_url: promo.image_url,
        terms_conditions: promo.terms_conditions,
        settings: promo.settings,
        status: 'draft',
        is_active: false,
      };
      const res = await commanderFetch('/api/commander/promotions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cloneData),
      });
      const result = await readJson(res);
      if (!res.ok) {
        setToast({ type: 'error', text: `Duplicate Failed: ${extractError(result, `HTTP ${res.status}`)}` });
        return;
      }
      setToast({ type: 'success', text: 'Promotion Duplicated As Draft' });
      broadcastChange('settings');
      fetchPromotions();
    } catch (error) {
      setToast({ type: 'error', text: `Duplicate Failed: ${error?.message || 'Unknown Error'}` });
    }
  }

  async function persistReorder(items) {
    const reorderedPromos = promotions.map(p => {
      const idx = items.findIndex(i => i.id === p.id);
      if (idx < 0) return p;
      return { ...p, settings: { ...(p.settings || {}), display_order: idx } };
    });
    setPromotions(reorderedPromos);
    // PR-P0-8: Inspect settled results instead of relying on catch (Promise.allSettled never rejects!)
    const results = await Promise.allSettled(items.map((p, idx) =>
      commanderFetch(`/api/commander/promotions/${p.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: { ...(p.settings || {}), display_order: idx } }),
      }).then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r; })
    ));
    if (results.some(r => r.status === 'rejected')) {
      setToast({ type: 'error', text: 'Failed To Save Reorder. Reverting...' });
      fetchPromotions();
      return;
    }
    broadcastChange('settings');
  }

  async function handleDragEnd() {
    if (!draggedId || !dragOverId || draggedId === dragOverId) {
      setDraggedId(null); setDragOverId(null); return;
    }
    const items = [...filteredPromos];
    const fromIdx = items.findIndex(p => p.id === draggedId);
    const toIdx = items.findIndex(p => p.id === dragOverId);
    if (fromIdx < 0 || toIdx < 0) { setDraggedId(null); setDragOverId(null); return; }
    const [moved] = items.splice(fromIdx, 1);
    items.splice(toIdx, 0, moved);
    setDraggedId(null); setDragOverId(null);
    await persistReorder(items);
  }

  async function handleMoveOrder(idx, delta) {
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= filteredPromos.length) return;
    const items = [...filteredPromos];
    const [moved] = items.splice(idx, 1);
    items.splice(targetIdx, 0, moved);
    await persistReorder(items);
  }

  function exportAnalyticsCsv() {
    downloadCsv({
      filename: `promotions-analytics-${today || 'export'}.csv`,
      headers: ['Promotion', 'Type', 'Status', 'Prize Value', 'Total Awarded', 'Total Value Awarded'],
      rows: promotions.map(p => [
        p.name || '',
        p.promotion_type || '',
        p.status || (p.is_active ? 'active' : 'inactive'),
        p.prize_value || 0,
        p.total_awarded || 0,
        p.total_value_awarded || 0,
      ]),
    });
  }

  // Live BBJ payout split preview
  const payoutPreview = useMemo(() => {
    if (!payoutJackpot) return null;
    return jackpotPayoutPlan(payoutForm, payoutJackpot.current_amount);
  }, [payoutJackpot, payoutForm]);

  if (!staff) {
    return (
      <CommanderLayout title="Promotions | Commander" backHref="/commander/dashboard?card=displays">
        <div className="cmd-page flex items-center justify-center">
          <Loader2 className="w-8 h-8 animate-spin text-[#86DAFF]" />
        </div>
      </CommanderLayout>
    );
  }

  const headerStatusText = activeTab === 'promotions'
    ? `${promotions.length} Promotion${promotions.length !== 1 ? 's' : ''}`
    : activeTab === 'high-hands'
      ? `${todayHighHandsCount} High Hand${todayHighHandsCount !== 1 ? 's' : ''} Today`
      : activeTab === 'promo-codes'
        ? `${promoCodes.length} Promo Code${promoCodes.length !== 1 ? 's' : ''}`
        : activeTab === 'drawings'
          ? `${promotions.filter((p) => p.promotion_type === 'drawing').length} Drawing${promotions.filter((p) => p.promotion_type === 'drawing').length !== 1 ? 's' : ''}`
        : activeTab === 'ledger'
          ? 'Promotions Ledger'
        : `${analytics?.total || 0} Promotion${(analytics?.total || 0) !== 1 ? 's' : ''} Tracked`;

  return (
    <CommanderLayout title="Promotions | Commander" backHref="/commander/dashboard?card=displays">
      <SEOHead
        title="Commander - Promotions"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <div style={{ minHeight: '100vh', background: '#040D18', fontFamily: 'Inter, sans-serif' }}>
        {/* Header */}
        <header style={{
          position: 'sticky', top: 0, zIndex: 40,
          background: '#0A1829', borderBottom: '1px solid #2A4560',
        }}>
          <div style={{
            maxWidth: 960, margin: '0 auto', padding: '6px 20px',
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap',
          }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, flex: 1, minWidth: 0, minHeight: 44 }}>
              <span role="status" style={{ fontSize: 13, color: '#9FB3C8', fontWeight: 600 }}>
                {headerStatusText}
              </span>
              <a
                href="/commander/displays/promotions?preview=1"
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 6,
                  padding: '8px 12px', borderRadius: 8, minHeight: 38,
                  background: '#132A42', color: '#BDD0E2',
                  border: '1px solid #2A4560', textDecoration: 'none',
                  fontSize: 13, fontWeight: 600,
                }}
              >
                <Tv size={14} color="#22D3EE" />
                Preview TV
              </a>

              <button
                type="button"
                onClick={() => setShowRoomEconomics((prev) => !prev)}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 6,
                  padding: '8px 12px', borderRadius: 8, minHeight: 38,
                  background: showRoomEconomics ? '#0C55C0' : '#132A42',
                  color: showRoomEconomics ? '#FFFFFF' : '#F2F7FF',
                  border: `1px solid ${showRoomEconomics ? '#1981EC' : '#445E77'}`,
                  fontSize: 13, fontWeight: 600, cursor: 'pointer',
                }}
              >
                <BarChart3 size={14} color="#86DAFF" />
                Room Economics &amp; VIP Win-Back
              </button>

              {activeTab === 'promotions' ? (
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => { setUseWizard(true); setShowCreateModal(true); }}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 6,
                      padding: '8px 14px', borderRadius: 8, minHeight: 38,
                      background: 'rgba(25, 129, 236,0.12)', color: '#86DAFF',
                      border: '1px solid rgba(56, 189, 248,0.35)',
                      fontSize: 13, fontWeight: 600, cursor: 'pointer',
                    }}
                  >
                    <Zap size={15} />
                    Wizard
                  </button>
                  <button
                    type="button"
                    onClick={() => { setUseWizard(false); setShowCreateModal(true); }}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 6,
                      padding: '8px 16px', borderRadius: 8, minHeight: 38,
                      background: '#1981EC', color: '#fff',
                      border: 'none', fontSize: 13, fontWeight: 600, cursor: 'pointer',
                    }}
                  >
                    <Plus size={15} />
                    New Promo
                  </button>
                </div>
              ) : activeTab === 'high-hands' ? (
                <button
                  type="button"
                  onClick={() => setShowHighHandModal(true)}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 6,
                    padding: '8px 16px', borderRadius: 8, minHeight: 38,
                    background: '#22D3EE', color: '#040D18',
                    border: 'none', fontSize: 13, fontWeight: 700, cursor: 'pointer',
                  }}
                >
                  <Trophy size={15} />
                  Record High Hand
                </button>
              ) : activeTab === 'promo-codes' ? (
                <button
                  type="button"
                  onClick={seedPremadePromos}
                  disabled={seedingPromos}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 6,
                    padding: '8px 16px', borderRadius: 8, minHeight: 38,
                    background: '#5AA9FF', color: '#fff',
                    border: 'none', fontSize: 13, fontWeight: 600, cursor: 'pointer',
                    opacity: seedingPromos ? 0.5 : 1,
                  }}
                >
                  {seedingPromos ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
                  Load 25 Pre-Made
                </button>
              ) : activeTab === 'drawings' ? (
                <button
                  type="button"
                  onClick={() => { setUseWizard(false); setShowCreateModal(true); }}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 6,
                    padding: '8px 16px', borderRadius: 8, minHeight: 38,
                    background: '#0C55C0', color: '#fff',
                    border: 'none', fontSize: 13, fontWeight: 600, cursor: 'pointer',
                  }}
                >
                  <Plus size={15} />
                  New Drawing
                </button>
              ) : activeTab === 'ledger' ? null : (
                <button
                  type="button"
                  onClick={exportAnalyticsCsv}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 6,
                    padding: '8px 16px', borderRadius: 8, minHeight: 38,
                    background: '#0C55C0', color: '#fff',
                    border: 'none', fontSize: 13, fontWeight: 600, cursor: 'pointer',
                  }}
                >
                  <Download size={15} />
                  Export CSV
                </button>
              )}
            </div>
            <PageHelp
              title="Promotions"
              summary="Run The Room's Promotions, Bad Beat Jackpots, High Hands, Promo Codes And Promo Analytics From One Place."
              steps={PROMO_STEPS}
            />
          </div>

          {/* Tab Bar */}
          <div data-tour="promo-tabs" style={{
            maxWidth: 960, margin: '0 auto', padding: '0 20px',
            display: 'flex', gap: 0, borderTop: '1px solid #2A4560', overflowX: 'auto',
          }}>
            {[
              { key: 'promotions', label: 'Promotions', icon: Gift, color: '#1981EC' },
              { key: 'high-hands', label: 'High Hands', icon: Trophy, color: '#22D3EE' },
              { key: 'promo-codes', label: 'Promo Codes', icon: Target, color: '#5AA9FF' },
              { key: 'drawings', label: 'Drawings', icon: Shuffle, color: '#5AA9FF' },
              { key: 'ledger', label: 'Ledger', icon: DollarSign, color: '#5AA9FF' },
              { key: 'analytics', label: 'Analytics', icon: BarChart3, color: '#5AA9FF' },
            ].map(tab => {
              const isActive = activeTab === tab.key;
              const TabIcon = tab.icon;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveTab(tab.key)}
                  style={{
                    padding: '12px 18px', border: 'none', cursor: 'pointer',
                    background: 'transparent', whiteSpace: 'nowrap',
                    display: 'flex', alignItems: 'center', gap: 6,
                    fontSize: 13, fontWeight: isActive ? 700 : 500,
                    color: isActive ? tab.color : '#9FB3C8',
                    borderBottom: `2px solid ${isActive ? tab.color : 'transparent'}`,
                  }}
                >
                  <TabIcon size={15} />
                  {tab.label}
                </button>
              );
            })}
          </div>
        </header>

        {/* Main Content */}
        <main style={{ maxWidth: 960, margin: '0 auto', padding: '20px 20px 40px' }}>
          {showRoomEconomics && venueId && (
            <div style={{ marginBottom: 20 }}>
              <RoomEconomicsWinBackPanel
                venueId={venueId}
                defaultTab="winback"
                compact
                onClose={() => setShowRoomEconomics(false)}
                onCampaignQueued={(campaign) => {
                  const count = Number(campaign?.total_targeted) || 0;
                  setToast({
                    type: 'success',
                    text: `Queued VIP Win-Back Campaign For ${count} Players`,
                  });
                }}
              />
            </div>
          )}
          {loadError && (
            <LoadError message={loadError} onRetry={() => fetchPromotions()} />
          )}
          {venueId && (
            <PromotionsNowPanel
              venueId={venueId}
              promotions={promotions}
              onOpenTab={setActiveTab}
              onChanged={() => { fetchPromotions(); fetchHighHands(); fetchJackpots(); }}
            />
          )}
          {activeTab === 'promotions' ? (
            <>
              {/* PR-P1-1: Progressive Bad Beat Jackpot (BBJ) Manager */}
              <section style={{
                background: '#0A1829', border: '1px solid #2A4560', borderRadius: 14,
                padding: 16, marginBottom: 20,
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: jackpots.length > 0 || showCreateJackpot ? 14 : 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <div style={{
                      width: 38, height: 38, borderRadius: 10,
                      background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                    }}>
                      <Flame size={20} color="#EF4444" />
                    </div>
                    <div>
                      <h2 style={{ fontSize: 15, fontWeight: 700, color: '#F2F7FF', margin: 0 }}>
                        Progressive Bad Beat Jackpot (BBJ)
                      </h2>
                      <p style={{ fontSize: 12, color: '#9FB3C8', margin: 0 }}>
                        Track Live Jackpot Pools, Log Daily Drops, And Calculate Table Splits
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowCreateJackpot(v => !v)}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 6,
                      padding: '8px 14px', borderRadius: 8, minHeight: 38,
                      background: '#132A42', color: '#86DAFF',
                      border: '1px solid #38BDF8', fontSize: 12, fontWeight: 700, cursor: 'pointer',
                    }}
                  >
                    <Plus size={14} />
                    New Jackpot Pool
                  </button>
                </div>

                {showCreateJackpot && (
                  <div style={{
                    background: '#040D18', border: '1px solid #2A4560', borderRadius: 10,
                    padding: 14, marginBottom: 14,
                    display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10, alignItems: 'end',
                  }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 12, color: '#BDD0E2', marginBottom: 4 }}>Jackpot Name</label>
                      <input
                        type="text"
                        value={newJackpotForm.name}
                        onChange={e => setNewJackpotForm(f => ({ ...f, name: e.target.value }))}
                        className="cmd-input w-full text-sm"
                        placeholder="Bad Beat Jackpot"
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 12, color: '#BDD0E2', marginBottom: 4 }}>Current Pool ($)</label>
                      <input
                        type="number"
                        value={newJackpotForm.current_amount}
                        onChange={e => setNewJackpotForm(f => ({ ...f, current_amount: e.target.value }))}
                        className="cmd-input w-full text-sm"
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 12, color: '#BDD0E2', marginBottom: 4 }}>Seed Reset ($)</label>
                      <input
                        type="number"
                        value={newJackpotForm.seed_amount}
                        onChange={e => setNewJackpotForm(f => ({ ...f, seed_amount: e.target.value }))}
                        className="cmd-input w-full text-sm"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={jackpotBusy}
                      onClick={handleCreateJackpot}
                      style={{
                        minHeight: 42, padding: '0 16px', borderRadius: 8,
                        background: '#5AA9FF', color: '#040D18', border: 'none',
                        fontSize: 13, fontWeight: 700, cursor: 'pointer',
                      }}
                    >
                      Save Pool
                    </button>
                  </div>
                )}

                {jackpotsError && (
                  <div style={{ marginTop: jackpots.length > 0 || showCreateJackpot ? 0 : 14, marginBottom: 14 }}>
                    <LoadError message={`Jackpot Pools Did Not Load: ${jackpotsError}`} onRetry={() => fetchJackpots()} />
                  </div>
                )}

                {jackpots.length > 0 && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 12 }}>
                    {jackpots.map(jp => (
                      <div key={jp.id} style={{
                        background: '#040D18', border: '1px solid #2A4560', borderRadius: 12, padding: 14,
                      }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                          <span style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF' }}>{jp.name}</span>
                          <span style={{ fontSize: 12, color: '#9FB3C8' }}>
                            Seed: ${Number(jp.seed_amount || 0).toLocaleString()}
                          </span>
                        </div>
                        <div style={{ fontSize: 26, fontWeight: 800, color: '#22D3EE', marginBottom: 10, fontFamily: 'monospace' }}>
                          ${Number(jp.current_amount || 0).toLocaleString()}
                        </div>
                        <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                          <input
                            type="number"
                            value={dropInputs[jp.id] || ''}
                            onChange={e => setDropInputs(prev => ({ ...prev, [jp.id]: e.target.value }))}
                            placeholder="Daily Drop $"
                            style={{
                              flex: 1, minHeight: 38, padding: '6px 10px', borderRadius: 8,
                              background: '#0A1829', border: '1px solid #2A4560', color: '#F2F7FF', fontSize: 13,
                            }}
                          />
                          <button
                            type="button"
                            disabled={jackpotBusy}
                            onClick={() => handleAddJackpotDrop(jp)}
                            style={{
                              minHeight: 38, padding: '0 12px', borderRadius: 8,
                              background: '#0C55C0', color: '#fff', border: 'none',
                              fontSize: 12, fontWeight: 700, cursor: 'pointer',
                            }}
                          >
                            + Drop
                          </button>
                        </div>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          {[100, 250, 500].map(preset => (
                            <button
                              key={preset}
                              type="button"
                              disabled={jackpotBusy}
                              onClick={() => handleAddJackpotDrop(jp, preset)}
                              style={{
                                padding: '5px 10px', borderRadius: 6,
                                background: '#132A42', color: '#86DAFF',
                                border: '1px solid #2A4560', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                              }}
                            >
                              +${preset}
                            </button>
                          ))}
                          <button
                            type="button"
                            onClick={() => setPayoutJackpot(jp)}
                            style={{
                              marginLeft: 'auto', padding: '5px 12px', borderRadius: 6,
                              background: 'rgba(239,68,68,0.15)', color: '#EF4444',
                              border: '1px solid rgba(239,68,68,0.4)', fontSize: 12, fontWeight: 700, cursor: 'pointer',
                            }}
                          >
                            Pay Out BBJ
                          </button>
                        </div>
                        <button
                          type="button"
                          disabled={jackpotBusy}
                          onClick={() => handleCloseJackpot(jp)}
                          style={{
                            marginTop: 10, padding: 0, background: 'none', border: 'none',
                            color: '#9FB3C8', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                            textDecoration: 'underline',
                          }}
                        >
                          Close This Pool
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Search, Status Filter Pills & Promotion Type Chips */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginBottom: 12 }}>
                <div style={{ position: 'relative', flex: '1 1 220px' }}>
                  <Search size={15} color="#9FB3C8" style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)' }} />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    placeholder="Search Promotions..."
                    style={{
                      width: '100%', minHeight: 40, padding: '8px 12px 8px 34px', borderRadius: 8,
                      background: '#0A1829', border: '1px solid #2A4560', color: '#F2F7FF', fontSize: 13,
                    }}
                  />
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {['All', 'Active', 'Inactive'].map((f) => {
                    const filterVal = f.toLowerCase();
                    const isActive = filter === filterVal;
                    return (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setFilter(filterVal)}
                        style={{
                          padding: '8px 16px', borderRadius: 8, minHeight: 40,
                          fontSize: 13, fontWeight: 600, cursor: 'pointer',
                          background: isActive ? '#1981EC' : '#132A42',
                          color: isActive ? '#fff' : '#BDD0E2',
                          border: isActive ? '1px solid #1981EC' : '1px solid #2A4560',
                        }}
                      >
                        {f}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 16 }}>
                {TYPE_FILTER_OPTIONS.map(opt => {
                  const selected = typeFilter === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setTypeFilter(opt.value)}
                      style={{
                        padding: '6px 12px', borderRadius: 20, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                        background: selected ? 'rgba(34,211,238,0.18)' : '#0A1829',
                        color: selected ? '#22D3EE' : '#9FB3C8',
                        border: `1px solid ${selected ? '#22D3EE' : '#2A4560'}`,
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              {/* Bulk Action Toolbar */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
                <button
                  type="button"
                  onClick={selectAll}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 6,
                    padding: '7px 12px', borderRadius: 8, minHeight: 36,
                    background: selectedVisibleIds.length > 0 ? 'rgba(25, 129, 236,0.15)' : '#132A42',
                    color: selectedVisibleIds.length > 0 ? '#86DAFF' : '#BDD0E2',
                    border: `1px solid ${selectedVisibleIds.length > 0 ? 'rgba(56, 189, 248,0.4)' : '#2A4560'}`,
                    fontSize: 12, fontWeight: 600, cursor: 'pointer',
                  }}
                >
                  {selectedVisibleIds.length > 0 ? <CheckSquare size={14} /> : <Square size={14} />}
                  {selectedVisibleIds.length > 0 ? `${selectedVisibleIds.length} Selected` : 'Select All'}
                </button>
                {selectedVisibleIds.length > 0 && (
                  <>
                    <button
                      type="button"
                      disabled={bulkBusy}
                      onClick={() => bulkToggle(true)}
                      style={{ padding: '7px 12px', borderRadius: 8, background: 'rgba(90, 169, 255,0.15)', color: '#5AA9FF', border: '1px solid rgba(90, 169, 255,0.35)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                    >
                      Activate Selected
                    </button>
                    <button
                      type="button"
                      disabled={bulkBusy}
                      onClick={() => bulkToggle(false)}
                      style={{ padding: '7px 12px', borderRadius: 8, background: 'rgba(34,211,238,0.15)', color: '#22D3EE', border: '1px solid rgba(34,211,238,0.35)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                    >
                      Pause Selected
                    </button>
                    <button
                      type="button"
                      disabled={bulkBusy}
                      onClick={bulkDelete}
                      style={{ padding: '7px 12px', borderRadius: 8, background: 'rgba(239,68,68,0.15)', color: '#EF4444', border: '1px solid rgba(239,68,68,0.35)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                    >
                      <Trash2 size={13} style={{ display: 'inline', verticalAlign: 'middle', marginRight: 4 }} />
                      Delete Selected
                    </button>
                    <button
                      type="button"
                      onClick={clearSelection}
                      style={{ padding: '7px 12px', borderRadius: 8, background: '#132A42', color: '#BDD0E2', border: '1px solid #2A4560', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                    >
                      Cancel
                    </button>
                  </>
                )}
              </div>

              {loading ? (
                <div style={{ display: 'flex', justifyContent: 'center', padding: '60px 0' }}>
                  <Loader2 size={32} color="#1981EC" className="animate-spin" />
                </div>
              ) : filteredPromos.length === 0 ? (
                <div style={{
                  background: '#0A1829', border: '1px solid #2A4560', borderRadius: 14,
                  padding: '48px 24px', textAlign: 'center',
                }}>
                  <Gift size={48} color="#2A4560" style={{ margin: '0 auto 12px' }} />
                  <p style={{ color: '#BDD0E2', fontSize: 15, fontWeight: 500, marginBottom: 12 }}>
                    {filter !== 'all' || typeFilter !== 'all' || searchQuery ? 'No Matching Promotions Found' : 'No Promotions Yet'}
                  </p>
                  {(filter !== 'all' || typeFilter !== 'all' || searchQuery) && (
                    <button
                      type="button"
                      onClick={() => { setFilter('all'); setTypeFilter('all'); setSearchQuery(''); }}
                      style={{
                        padding: '9px 20px', borderRadius: 8,
                        background: '#2A4560', color: '#F2F7FF',
                        border: 'none', fontSize: 13, fontWeight: 600, cursor: 'pointer', marginRight: 8,
                      }}
                    >
                      Clear Filters
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => { setUseWizard(false); setShowCreateModal(true); }}
                    style={{
                      padding: '9px 20px', borderRadius: 8,
                      background: '#1981EC', color: '#fff',
                      border: 'none', fontSize: 13, fontWeight: 600, cursor: 'pointer',
                    }}
                  >
                    Create Promotion
                  </button>
                </div>
              ) : (
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))',
                  gap: 16,
                }}>
                  {filteredPromos.map((promo, idx) => {
                    const active = isPromoActive(promo);
                    return (
                      <div
                        key={promo.id}
                        style={{
                          position: 'relative',
                          opacity: draggedId === promo.id ? 0.4 : 1,
                          border: dragOverId === promo.id ? '2px dashed #1981EC' : '1px solid #2A4560',
                          borderRadius: 14,
                          background: '#0A1829',
                          overflow: 'hidden',
                        }}
                        draggable
                        onDragStart={(e) => { setDraggedId(promo.id); e.dataTransfer.effectAllowed = 'move'; }}
                        onDragOver={(e) => { e.preventDefault(); setDragOverId(promo.id); }}
                        onDragLeave={() => setDragOverId(null)}
                        onDrop={(e) => { e.preventDefault(); handleDragEnd(); }}
                        onDragEnd={() => { setDraggedId(null); setDragOverId(null); }}
                      >
                        {/* Quick Control Strip (Selection, Reorder, Toggle, Splash Pot, Delete) */}
                        <div style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6,
                          padding: '6px 12px', background: '#040D18', borderBottom: '1px solid #2A4560',
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span style={{ cursor: 'grab', color: '#9FB3C8', display: 'inline-flex' }} title="Drag To Reorder">
                              <GripVertical size={16} />
                            </span>
                            <button
                              type="button"
                              onClick={() => toggleSelect(promo.id)}
                              aria-label="Select Promotion"
                              title="Select For Bulk Pause, Resume Or Delete"
                              style={{
                                background: selectedIds.has(promo.id) ? '#1981EC' : '#132A42',
                                border: '1px solid #3A5873', borderRadius: 6, width: 24, height: 24,
                                display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
                              }}
                            >
                              {selectedIds.has(promo.id) && <Check size={14} color="#fff" />}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMoveOrder(idx, -1)}
                              disabled={idx === 0}
                              aria-label="Move Promotion Up"
                              title="Show This Promotion Earlier On The TVs"
                              style={{
                                width: 28, height: 28, borderRadius: 6, background: '#132A42',
                                border: '1px solid #2A4560', color: '#BDD0E2', cursor: 'pointer',
                                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                                opacity: idx === 0 ? 0.35 : 1,
                              }}
                            >
                              <ArrowUp size={13} />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMoveOrder(idx, 1)}
                              disabled={idx === filteredPromos.length - 1}
                              aria-label="Move Promotion Down"
                              title="Show This Promotion Later On The TVs"
                              style={{
                                width: 28, height: 28, borderRadius: 6, background: '#132A42',
                                border: '1px solid #2A4560', color: '#BDD0E2', cursor: 'pointer',
                                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                                opacity: idx === filteredPromos.length - 1 ? 0.35 : 1,
                              }}
                            >
                              <ArrowDown size={13} />
                            </button>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            {promo.promotion_type === 'splash_pot' && active && (
                              <button
                                type="button"
                                onClick={() => {
                                  setSplashPromo(promo);
                                  setSplashForm({
                                    table_number: '',
                                    amount: promo.prize_value ? String(promo.prize_value) : '100',
                                    player_name: 'Table Splash',
                                  });
                                }}
                                style={{
                                  padding: '4px 10px', borderRadius: 6,
                                  background: 'rgba(90, 169, 255,0.18)', color: '#5AA9FF',
                                  border: '1px solid rgba(90, 169, 255,0.4)',
                                  fontSize: 12, fontWeight: 700, cursor: 'pointer',
                                }}
                              >
                                Splash Pot Now
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleToggle(promo)}
                              style={{
                                padding: '4px 10px', borderRadius: 6,
                                background: active ? 'rgba(34,211,238,0.12)' : 'rgba(90, 169, 255,0.12)',
                                color: active ? '#22D3EE' : '#5AA9FF',
                                border: `1px solid ${active ? 'rgba(34,211,238,0.35)' : 'rgba(90, 169, 255,0.35)'}`,
                                fontSize: 12, fontWeight: 600, cursor: 'pointer',
                              }}
                            >
                              {active ? 'Pause' : 'Activate'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDelete(promo)}
                              aria-label={`Delete ${promo.name}`}
                              style={{
                                width: 30, height: 30, borderRadius: 6,
                                background: 'rgba(239,68,68,0.12)', color: '#EF4444',
                                border: '1px solid rgba(239,68,68,0.35)', cursor: 'pointer',
                                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                              }}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </div>

                        <PromotionCard
                          promotion={promo}
                          onEdit={handleEdit}
                          onViewAwards={handleViewAwards}
                          onDuplicate={handleDuplicate}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : activeTab === 'high-hands' ? (
            /* Deduplicated High Hands Tab (PR-P1-4) */
            <>
              <HighHandDisplay
                promotion={highHandPromo}
                currentHighHand={currentHighHand}
                recentHighHands={highHands.slice(0, 5)}
                isStaff={true}
                onSubmitHand={async (handData) => {
                  try {
                    const res = await commanderFetch('/api/commander/high-hands', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        venue_id: venueId,
                        promotion_id: highHandPromo?.id || null,
                        ...handData,
                      }),
                    });
                    const json = await readJson(res);
                    if (!res.ok) {
                      setToast({ type: 'error', text: extractError(json, `Submit Failed (${res.status})`) });
                      return false;
                    }
                    setToast({ type: 'success', text: 'High Hand Recorded!' });
                    fetchHighHands();
                    broadcastChange('settings');
                    return true;
                  } catch (error) {
                    setToast({ type: 'error', text: error?.message || 'Failed To Submit High Hand. Please Try Again.' });
                    return false;
                  }
                }}
              />

              {highHandsError && (
                <div style={{ marginTop: 16 }}>
                  <LoadError message={`High Hands Did Not Load: ${highHandsError}`} onRetry={() => fetchHighHands()} />
                </div>
              )}

              {loading ? (
                <div style={{ display: 'flex', justifyContent: 'center', padding: '60px 0' }}>
                  <Loader2 size={32} color="#22D3EE" className="animate-spin" />
                </div>
              ) : highHands.length === 0 && highHandsError ? null : highHands.length === 0 ? (
                <div style={{
                  background: '#0A1829', border: '1px solid #2A4560', borderRadius: 14,
                  padding: '48px 24px', textAlign: 'center', marginTop: 16,
                }}>
                  <Trophy size={48} color="#2A4560" style={{ margin: '0 auto 12px' }} />
                  <p style={{ color: '#BDD0E2', fontSize: 15, fontWeight: 500, marginBottom: 16 }}>
                    No High Hands Recorded Yet
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowHighHandModal(true)}
                    style={{
                      padding: '10px 24px', borderRadius: 8,
                      background: '#22D3EE', color: '#040D18',
                      border: 'none', fontSize: 13, fontWeight: 700, cursor: 'pointer',
                    }}
                  >
                    Record High Hand
                  </button>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 16 }}>
                  <h3 style={{ fontSize: 15, fontWeight: 700, color: '#F2F7FF', margin: 0 }}>
                    Verify And Pay Recent High Hands
                  </h3>
                  {highHands.map((hh) => (
                    <HighHandCard
                      key={hh.id}
                      highHand={hh}
                      onVerify={handleVerifyHighHand}
                      onPay={handlePayHighHand}
                      canPay={canPayPromotions}
                      busy={highHandBusyId === hh.id}
                    />
                  ))}
                </div>
              )}
            </>
          ) : activeTab === 'drawings' ? (
            <DrawingPanel
              promotions={promotions}
              venueId={venueId}
              canDraw={canDo(staff, 'drawing.draw')}
              canPay={canDo(staff, 'drawing.pay')}
              onChanged={() => fetchPromotions()}
            />
          ) : activeTab === 'ledger' ? (
            <PromotionsLedgerTab venueId={venueId} today={today} />
          ) : activeTab === 'promo-codes' ? (
            /* Promo Codes Tab */
            <>
              {promoCodesLoading ? (
                <div style={{ display: 'flex', justifyContent: 'center', padding: '60px 0' }}>
                  <Loader2 size={32} color="#5AA9FF" className="animate-spin" />
                </div>
              ) : promoCodes.length === 0 ? (
                <div style={{
                  background: '#0A1829', border: '1px solid #2A4560', borderRadius: 14,
                  padding: '48px 24px', textAlign: 'center',
                }}>
                  <Target size={48} color="#2A4560" style={{ margin: '0 auto 12px' }} />
                  <p style={{ color: '#BDD0E2', fontSize: 15, fontWeight: 500, marginBottom: 6 }}>
                    No Promo Codes Yet
                  </p>
                  <p style={{ color: '#9FB3C8', fontSize: 13, marginBottom: 16 }}>
                    Click &quot;Load 25 Pre-Made&quot; Above To Add Ready-To-Use Promo Codes
                  </p>
                  <button
                    type="button"
                    onClick={seedPremadePromos}
                    disabled={seedingPromos}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 6,
                      padding: '10px 24px', borderRadius: 8,
                      background: '#5AA9FF', color: '#fff',
                      border: 'none', fontSize: 13, fontWeight: 600, cursor: 'pointer',
                      opacity: seedingPromos ? 0.5 : 1,
                    }}
                  >
                    {seedingPromos ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
                    Load 25 Pre-Made Promo Codes
                  </button>
                </div>
              ) : (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
                    <p style={{ fontSize: 13, color: '#9FB3C8', margin: 0 }}>
                      {promoCodes.length} Promo Codes · {promoCodes.filter(c => c.is_active).length} Active
                    </p>
                  </div>
                  <div style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))',
                    gap: 14,
                  }}>
                    {promoCodes.map(code => (
                      <div key={code.id} style={{
                        background: '#0A1829', border: '1px solid #2A4560', borderRadius: 12, padding: 16,
                      }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span style={{
                              background: 'rgba(90, 169, 255,0.15)', color: '#5AA9FF',
                              padding: '3px 10px', borderRadius: 6,
                              fontFamily: 'monospace', fontSize: 13, fontWeight: 700,
                              border: '1px solid rgba(90, 169, 255,0.3)',
                            }}>{code.code}</span>
                            <span style={{
                              fontSize: 12, fontWeight: 700, padding: '2px 8px', borderRadius: 20,
                              background: code.is_active ? 'rgba(90, 169, 255,0.15)' : '#2A4560',
                              color: code.is_active ? '#5AA9FF' : '#9FB3C8',
                              border: `1px solid ${code.is_active ? 'rgba(90, 169, 255,0.3)' : '#3A5873'}`,
                            }}>
                              {code.is_active ? 'Active' : 'Inactive'}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => togglePromoCode(code)}
                            aria-label={`Toggle ${code.code}`}
                            style={{
                              background: 'none', border: 'none', padding: 4, cursor: 'pointer',
                              color: code.is_active ? '#5AA9FF' : '#9FB3C8',
                            }}
                          >
                            {code.is_active ? <ToggleRight size={26} /> : <ToggleLeft size={26} />}
                          </button>
                        </div>
                        <p style={{ fontSize: 13, color: '#F2F7FF', marginBottom: 6, lineHeight: 1.4 }}>{code.description}</p>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 12, color: '#9FB3C8' }}>
                          <span>Type: {(code.reward_type || '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())}</span>
                          <span>Value: {code.reward_value}</span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 12, color: '#9FB3C8', marginTop: 4 }}>
                          <span>Uses: {code.promo_code_redemptions?.[0]?.count || code.times_used || 0}{code.max_uses ? ` / ${code.max_uses}` : ' / Unlimited'}</span>
                          {code.expires_at && <span>Exp: {new Date(code.expires_at).toLocaleDateString()}</span>}
                        </div>
                        <div style={{ display: 'flex', gap: 8, marginTop: 12, paddingTop: 10, borderTop: '1px solid #2A4560' }}>
                          <button
                            type="button"
                            onClick={() => openEditPromoCode(code)}
                            style={{
                              flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5,
                              padding: '9px 12px', borderRadius: 8,
                              background: 'transparent', color: '#86DAFF',
                              border: '1px solid #2A4560', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                            }}
                          >
                            <Edit size={13} />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => deletePromoCode(code)}
                            style={{
                              flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5,
                              padding: '9px 12px', borderRadius: 8,
                              background: 'transparent', color: '#EF4444',
                              border: '1px solid rgba(239,68,68,0.35)', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                            }}
                          >
                            <Trash2 size={13} />
                            Remove
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </>
          ) : (
            /* Analytics Tab */
            <div>
              <h2 style={{ fontSize: 18, fontWeight: 700, color: '#F2F7FF', marginBottom: 20 }}>Promotions Analytics</h2>
              <PromotionResultsPanel venueId={venueId} canRead={canDo(staff, 'promotions.results')} />
              {analytics ? (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 14, marginBottom: 16 }}>
                    {[
                      { label: 'Total Promotions', value: analytics.total, color: '#1981EC', icon: Gift },
                      { label: 'Active Now', value: analytics.activeCount, color: '#5AA9FF', icon: CheckCircle },
                      { label: 'Total Awarded', value: analytics.totalAwarded, color: '#22D3EE', icon: Award },
                      { label: 'Total Value', value: `$${analytics.totalValue.toLocaleString()}`, color: '#38BDF8', icon: DollarSign },
                      { label: 'Avg Per Award', value: analytics.avgPerAward > 0 ? `$${analytics.avgPerAward.toLocaleString()}` : '-', color: '#22D3EE', icon: BarChart3 },
                    ].map((card, i) => {
                      const CardIcon = card.icon;
                      return (
                        <div key={i} style={{
                          background: '#0A1829', border: '1px solid #2A4560', borderRadius: 12,
                          padding: 18, display: 'flex', flexDirection: 'column', gap: 8,
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <div style={{ width: 32, height: 32, borderRadius: 8, background: `${card.color}15`, border: `1px solid ${card.color}30`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              <CardIcon size={16} color={card.color} />
                            </div>
                            <span style={{ fontSize: 12, color: '#9FB3C8', fontWeight: 500 }}>{card.label}</span>
                          </div>
                          <span style={{ fontSize: 24, fontWeight: 800, color: '#F2F7FF' }}>{card.value}</span>
                        </div>
                      );
                    })}
                  </div>

                  <div style={{ display: 'flex', gap: 12, marginBottom: 24, flexWrap: 'wrap' }}>
                    {[
                      { label: 'Draft', value: analytics.draftCount, color: '#9FB3C8' },
                      { label: 'Active', value: analytics.activeCount, color: '#5AA9FF' },
                      { label: 'Expired', value: analytics.expiredCount, color: '#EF4444' },
                      { label: 'Paused', value: analytics.pausedCount, color: '#22D3EE' },
                    ].map((s, i) => (
                      <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 14px', borderRadius: 20, background: '#0A1829', border: '1px solid #2A4560' }}>
                        <div style={{ width: 8, height: 8, borderRadius: '50%', background: s.color }} />
                        <span style={{ fontSize: 12, color: '#BDD0E2', fontWeight: 500 }}>{s.label}: <strong style={{ color: '#F2F7FF' }}>{s.value}</strong></span>
                      </div>
                    ))}
                  </div>

                  <div style={{ background: '#0A1829', border: '1px solid #2A4560', borderRadius: 12, overflow: 'hidden' }}>
                    <div style={{ padding: '14px 18px', borderBottom: '1px solid #2A4560' }}>
                      <h3 style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF', margin: 0 }}>By Promotion Type</h3>
                    </div>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                      <thead>
                        <tr style={{ borderBottom: '1px solid #2A4560' }}>
                          <th style={{ textAlign: 'left', padding: '10px 18px', fontSize: 12, fontWeight: 600, color: '#9FB3C8' }}>Type</th>
                          <th style={{ textAlign: 'center', padding: '10px 18px', fontSize: 12, fontWeight: 600, color: '#9FB3C8' }}>Count</th>
                          <th style={{ textAlign: 'center', padding: '10px 18px', fontSize: 12, fontWeight: 600, color: '#9FB3C8' }}>Awarded</th>
                          <th style={{ textAlign: 'right', padding: '10px 18px', fontSize: 12, fontWeight: 600, color: '#9FB3C8' }}>Total Value</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(analytics.byType || {}).map(([type, data]) => (
                          <tr key={type} style={{ borderBottom: '1px solid #132A42' }}>
                            <td style={{ padding: '10px 18px', fontSize: 13, color: '#F2F7FF', fontWeight: 600 }}>
                              {type.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())}
                            </td>
                            <td style={{ padding: '10px 18px', fontSize: 13, color: '#BDD0E2', textAlign: 'center' }}>{data.count}</td>
                            <td style={{ padding: '10px 18px', fontSize: 13, color: '#BDD0E2', textAlign: 'center' }}>{data.awarded}</td>
                            <td style={{ padding: '10px 18px', fontSize: 13, color: '#5AA9FF', fontWeight: 600, textAlign: 'right' }}>${data.value.toLocaleString()}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <div style={{ textAlign: 'center', padding: '60px 0', color: '#9FB3C8' }}>
                  <BarChart3 size={48} style={{ margin: '0 auto 12px', opacity: 0.3 }} />
                  <p>No Promotion Data Available</p>
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {/* BBJ Payout Split Calculator Modal (PR-P1-1) */}
      {payoutJackpot && payoutPreview && (
        <div
          className="fixed inset-0 bg-black/75 flex items-center justify-center z-50 p-4"
          onClick={e => { if (e.target === e.currentTarget) setPayoutJackpot(null); }}
        >
          <div className="cmd-panel w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-[#2A4560] pb-3">
              <div>
                <h3 className="text-lg font-bold text-white">Pay Out Bad Beat Jackpot</h3>
                <p className="text-xs text-[#9FB3C8]">{payoutJackpot.name} · Pool: ${payoutPreview.total.toLocaleString()}</p>
              </div>
              <button type="button" onClick={() => setPayoutJackpot(null)} className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg hover:bg-[#132A42]">
                <X className="w-5 h-5 text-[#BDD0E2]" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Losing Hand Player</label>
                <input
                  type="text"
                  value={payoutForm.loser_name}
                  onChange={e => setPayoutForm(f => ({ ...f, loser_name: e.target.value }))}
                  placeholder="Player Name"
                  className="cmd-input w-full text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Winning Hand Player</label>
                <input
                  type="text"
                  value={payoutForm.winner_name}
                  onChange={e => setPayoutForm(f => ({ ...f, winner_name: e.target.value }))}
                  placeholder="Player Name"
                  className="cmd-input w-full text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Table Number</label>
                <input
                  type="text"
                  value={payoutForm.table_number}
                  onChange={e => setPayoutForm(f => ({ ...f, table_number: e.target.value }))}
                  placeholder="E.g., 4"
                  className="cmd-input w-full text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Table Share Seats</label>
                <input
                  type="number"
                  min="1"
                  max="10"
                  value={payoutForm.table_seats}
                  onChange={e => setPayoutForm(f => ({ ...f, table_seats: e.target.value }))}
                  className="cmd-input w-full text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Loser %</label>
                <input
                  type="number"
                  value={payoutForm.loser_pct}
                  onChange={e => setPayoutForm(f => ({ ...f, loser_pct: e.target.value }))}
                  className="cmd-input w-full text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Winner %</label>
                <input
                  type="number"
                  value={payoutForm.winner_pct}
                  onChange={e => setPayoutForm(f => ({ ...f, winner_pct: e.target.value }))}
                  className="cmd-input w-full text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Table %</label>
                <input
                  type="number"
                  value={payoutForm.table_pct}
                  onChange={e => setPayoutForm(f => ({ ...f, table_pct: e.target.value }))}
                  className="cmd-input w-full text-sm"
                />
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-[#040D18] border border-[#2A4560] space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-[#9FB3C8]">Loser Share ({payoutForm.loser_pct}%)</span>
                <span className="font-bold text-[#22D3EE]">${payoutPreview.loser.toLocaleString()}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#9FB3C8]">Winner Share ({payoutForm.winner_pct}%)</span>
                <span className="font-bold text-[#5AA9FF]">${payoutPreview.winner.toLocaleString()}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#9FB3C8]">Table Share ({payoutForm.table_pct}%, {payoutPreview.seats} Seats)</span>
                <span className="font-bold text-[#86DAFF]">
                  ${payoutPreview.tableTotal.toLocaleString()} (${payoutPreview.perSeat.toLocaleString()}/Seat)
                </span>
              </div>
              <div className="flex justify-between pt-2 border-t border-[#2A4560] text-xs text-[#BDD0E2]">
                <span>Pool Resets To Seed</span>
                <span className="font-bold">${Number(payoutJackpot.seed_amount || 0).toLocaleString()}</span>
              </div>
            </div>

            {payoutPreview.error && (
              <p role="alert" className="text-sm font-semibold text-[#EF4444]">{payoutPreview.error}</p>
            )}

            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setPayoutJackpot(null)}
                className="flex-1 min-h-[44px] rounded-lg bg-[#132A42] border border-[#2A4560] text-[#BDD0E2] font-semibold text-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={jackpotBusy || Boolean(payoutPreview.error)}
                onClick={handleConfirmJackpotPayout}
                className="flex-1 min-h-[44px] rounded-lg bg-[#EF4444] text-white font-bold text-sm disabled:opacity-50"
              >
                Confirm Payout And Reset
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Splash Pot Quick-Trigger Modal (PR-P1-3) */}
      {splashPromo && (
        <div
          className="fixed inset-0 bg-black/75 flex items-center justify-center z-50 p-4"
          onClick={e => { if (e.target === e.currentTarget) setSplashPromo(null); }}
        >
          <div className="cmd-panel w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-[#2A4560] pb-3">
              <h3 className="text-lg font-bold text-white">Trigger Splash Pot</h3>
              <button type="button" onClick={() => setSplashPromo(null)} className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg hover:bg-[#132A42]">
                <X className="w-5 h-5 text-[#BDD0E2]" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Amount ($)</label>
                <input
                  type="number"
                  value={splashForm.amount}
                  onChange={e => setSplashForm(f => ({ ...f, amount: e.target.value }))}
                  className="cmd-input w-full text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Table Number</label>
                <input
                  type="text"
                  value={splashForm.table_number}
                  onChange={e => setSplashForm(f => ({ ...f, table_number: e.target.value }))}
                  placeholder="E.g., 7"
                  className="cmd-input w-full text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Recipient / Note</label>
                <input
                  type="text"
                  value={splashForm.player_name}
                  onChange={e => setSplashForm(f => ({ ...f, player_name: e.target.value }))}
                  className="cmd-input w-full text-sm"
                />
              </div>
            </div>
            <div className="flex gap-3">
              <button type="button" onClick={() => setSplashPromo(null)} className="flex-1 min-h-[44px] rounded-lg bg-[#132A42] text-[#BDD0E2] font-semibold text-sm">
                Cancel
              </button>
              <button type="button" disabled={splashBusy} onClick={handleTriggerSplashPot} className="flex-1 min-h-[44px] rounded-lg bg-[#0C55C0] text-[#040D18] font-bold text-sm disabled:opacity-50">
                Splash Pot Now
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Promo Code Modal */}
      {editingPromoCode && (
        <div
          style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex',
            alignItems: 'center', justifyContent: 'center', zIndex: 50, padding: 16,
          }}
          onClick={e => { if (e.target === e.currentTarget) setEditingPromoCode(null); }}
        >
          <div style={{
            background: '#0A1829', border: '1px solid #2A4560', borderRadius: 14,
            width: '100%', maxWidth: 440, padding: 24,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
              <h3 style={{ fontSize: 17, fontWeight: 700, color: '#F2F7FF' }}>Edit Promo Code</h3>
              <button
                type="button"
                onClick={() => setEditingPromoCode(null)}
                style={{ background: 'none', border: 'none', color: '#9FB3C8', cursor: 'pointer', padding: 4 }}
              >
                <X size={20} />
              </button>
            </div>

            <div style={{ marginBottom: 16 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2', marginBottom: 6 }}>
                Code Name
              </label>
              <input
                value={editCodeForm.code}
                onChange={e => setEditCodeForm(f => ({ ...f, code: e.target.value.toUpperCase() }))}
                style={{
                  width: '100%', padding: '10px 14px', borderRadius: 8,
                  background: '#040D18', border: '1px solid #2A4560', color: '#F2F7FF',
                  fontSize: 15, fontFamily: 'monospace', fontWeight: 700, outline: 'none',
                }}
                placeholder="E.g. WELCOME50"
              />
            </div>

            <div style={{ marginBottom: 16 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2', marginBottom: 6 }}>
                Description
              </label>
              <input
                value={editCodeForm.description}
                onChange={e => setEditCodeForm(f => ({ ...f, description: e.target.value }))}
                style={{
                  width: '100%', padding: '10px 14px', borderRadius: 8,
                  background: '#040D18', border: '1px solid #2A4560', color: '#F2F7FF',
                  fontSize: 14, outline: 'none',
                }}
                placeholder="Promotion Description"
              />
            </div>

            <div style={{ marginBottom: 24 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2', marginBottom: 6 }}>
                Max Uses (Leave Blank For Unlimited)
              </label>
              <input
                type="number"
                value={editCodeForm.max_uses}
                onChange={e => setEditCodeForm(f => ({ ...f, max_uses: e.target.value }))}
                style={{
                  width: '100%', padding: '10px 14px', borderRadius: 8,
                  background: '#040D18', border: '1px solid #2A4560', color: '#F2F7FF',
                  fontSize: 15, outline: 'none',
                }}
                placeholder="Unlimited"
                min="0"
              />
            </div>

            <div style={{ display: 'flex', gap: 10 }}>
              <button
                type="button"
                onClick={() => setEditingPromoCode(null)}
                style={{
                  flex: 1, padding: '10px 16px', borderRadius: 8,
                  background: '#2A4560', color: '#F2F7FF', border: 'none',
                  fontSize: 14, fontWeight: 600, cursor: 'pointer',
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={savePromoCode}
                style={{
                  flex: 1, padding: '10px 16px', borderRadius: 8,
                  background: '#1981EC', color: '#fff', border: 'none',
                  fontSize: 14, fontWeight: 600, cursor: 'pointer',
                }}
              >
                <Check size={15} style={{ display: 'inline', marginRight: 6, verticalAlign: 'middle' }} />
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Promotion Modal (Lazy-Loaded) */}
      {(showCreateModal || (showEditModal && editingPromo)) && (
        <PromotionEditorModal
          venueId={venueId}
          showCreateModal={showCreateModal}
          setShowCreateModal={setShowCreateModal}
          useWizard={useWizard}
          setUseWizard={setUseWizard}
          showEditModal={showEditModal}
          setShowEditModal={setShowEditModal}
          editingPromo={editingPromo}
          setEditingPromo={setEditingPromo}
          setToast={setToast}
          fetchPromotions={fetchPromotions}
          requestConfirm={requestConfirm}
        />
      )}

      <RecordHighHandModal
        isOpen={showHighHandModal}
        onClose={() => setShowHighHandModal(false)}
        onSubmit={() => {
          setToast({ type: 'success', text: 'High Hand Recorded!' });
          fetchHighHands();
        }}
        onError={(msg) => setToast({ type: 'error', text: msg })}
        venueId={venueId}
        staff={staff}
      />

      {/* Interactive Awards Modal (PR-P1-2: Create, Approve, Mark Paid, Void) */}
      {showAwardsModal && selectedPromoForAwards && (
        <div
          className="fixed inset-0 bg-black/75 flex items-center justify-center z-50 p-4"
          onClick={e => { if (e.target === e.currentTarget) { setShowAwardsModal(false); setSelectedPromoForAwards(null); setPromoAwards([]); } }}
        >
          <div className="cmd-panel cmd-corner-lights w-full max-w-xl max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
              <div>
                <h3 className="text-lg font-semibold text-white">Promotion Awards</h3>
                <p className="text-sm text-[#BDD0E2]">{selectedPromoForAwards.name}</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowNewAwardForm(v => !v)}
                  disabled={!canPayPromotions}
                  title={canPayPromotions ? undefined : PAYOUT_ROLE_REASON}
                  className="min-h-[38px] px-3 rounded-lg bg-[#0C55C0] text-white text-xs font-bold flex items-center gap-1 disabled:opacity-50"
                >
                  <Plus className="w-4 h-4" />
                  Record Award
                </button>
                <button
                  type="button"
                  onClick={() => { setShowAwardsModal(false); setSelectedPromoForAwards(null); setPromoAwards([]); }}
                  className="min-w-[44px] min-h-[44px] flex items-center justify-center hover:bg-[#132A42] rounded-lg"
                >
                  <X className="w-5 h-5 text-[#BDD0E2]" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {!canPayPromotions && (
                <p role="note" className="text-xs text-[#BDD0E2] mb-3">
                  {PAYOUT_ROLE_REASON}. You Can Review Awards Here.
                </p>
              )}
              {showNewAwardForm && canPayPromotions && (
                <div className="p-4 rounded-xl bg-[#040D18] border border-[#2A4560] space-y-3">
                  <h4 className="text-sm font-bold text-white">New Award Entry</h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Player Name *</label>
                      <input
                        type="text"
                        value={newAwardForm.player_name}
                        onChange={e => setNewAwardForm(f => ({ ...f, player_name: e.target.value }))}
                        placeholder="Player Name"
                        className="cmd-input w-full text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Prize Value ($) *</label>
                      <input
                        type="number"
                        value={newAwardForm.prize_value}
                        onChange={e => setNewAwardForm(f => ({ ...f, prize_value: e.target.value }))}
                        placeholder="500"
                        className="cmd-input w-full text-sm"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Description / Table</label>
                    <input
                      type="text"
                      value={newAwardForm.prize_description}
                      onChange={e => setNewAwardForm(f => ({ ...f, prize_description: e.target.value }))}
                      placeholder="E.g., Table 3 Winner"
                      className="cmd-input w-full text-sm"
                    />
                  </div>
                  <label className="flex items-center gap-2 text-xs text-[#BDD0E2] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newAwardForm.auto_approve}
                      onChange={e => setNewAwardForm(f => ({ ...f, auto_approve: e.target.checked }))}
                      className="w-4 h-4 rounded"
                    />
                    Auto-Approve Immediately
                  </label>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowNewAwardForm(false)}
                      className="min-h-[38px] px-3 rounded-lg bg-[#132A42] text-[#BDD0E2] text-xs font-semibold"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={awardBusyId === 'new' || !newAwardForm.player_name.trim() || !newAwardForm.prize_value}
                      onClick={handleCreateAward}
                      className="min-h-[38px] px-4 rounded-lg bg-[#0C55C0] text-[#040D18] text-xs font-bold disabled:opacity-50"
                    >
                      Save Award
                    </button>
                  </div>
                </div>
              )}

              {awardsLoading ? (
                <div className="flex justify-center py-8">
                  <Loader2 className="w-6 h-6 animate-spin text-[#86DAFF]" />
                </div>
              ) : awardsError ? (
                <LoadError message={`Awards Did Not Load: ${awardsError}`} onRetry={() => loadPromoAwards(selectedPromoForAwards.id)} />
              ) : promoAwards.length === 0 ? (
                <div className="text-center py-8">
                  <Award className="w-12 h-12 text-[#7F97B0] mx-auto mb-3" />
                  <p className="text-[#BDD0E2]">No Awards Recorded Yet</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {promoAwards.map((award) => {
                    const isBusy = awardBusyId === award.id;
                    const needsW2G = Number(award.prize_value || 0) >= 600;
                    const statusLabel = award.status
                      ? award.status.charAt(0).toUpperCase() + award.status.slice(1)
                      : 'Pending';
                    return (
                      <div key={award.id} className="p-3.5 bg-[#132A42] border border-[#2A4560] rounded-xl space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <div className="w-8 h-8 rounded-full bg-[#0C55C0]/20 flex items-center justify-center shrink-0">
                              {award.profiles?.avatar_url ? (
                                <img src={award.profiles.avatar_url} alt="" className="w-8 h-8 rounded-full object-cover" />
                              ) : (
                                <User className="w-4 h-4 text-[#86DAFF]" />
                              )}
                            </div>
                            <span className="font-semibold text-white text-sm truncate">
                              {award.profiles?.display_name || award.player_name || 'Unknown'}
                            </span>
                            {needsW2G && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EF4444]/15 text-[#EF4444] text-xs font-bold">
                                <AlertTriangle className="w-3 h-3" />
                                W-2G
                              </span>
                            )}
                          </div>
                          <span className={`text-xs px-2.5 py-0.5 rounded-full font-semibold ${
                            award.status === 'paid'
                              ? 'bg-[#5AA9FF]/15 text-[#5AA9FF]'
                              : award.status === 'approved'
                                ? 'bg-[#38BDF8]/15 text-[#38BDF8]'
                                : award.status === 'void'
                                  ? 'bg-[#EF4444]/15 text-[#EF4444]'
                                  : 'bg-[#22D3EE]/15 text-[#22D3EE]'
                          }`}>
                            {statusLabel}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-3 text-xs text-[#BDD0E2]">
                          <span className="flex items-center gap-1 font-bold text-white">
                            <DollarSign className="w-3.5 h-3.5 text-[#5AA9FF]" />
                            ${Number(award.prize_value || 0).toLocaleString()}
                          </span>
                          {award.prize_description && <span>{award.prize_description}</span>}
                          <span className="ml-auto text-[#9FB3C8]">
                            {award.created_at ? new Date(award.created_at).toLocaleDateString() : ''}
                          </span>
                        </div>

                        {award.status === 'paid' && (
                          <div className="flex items-center justify-end pt-2 border-t border-[#2A4560]">
                            <button
                              type="button"
                              disabled={isBusy || !canPayPromotions}
                              title={canPayPromotions ? undefined : PAYOUT_ROLE_REASON}
                              onClick={() => handleAwardAction(award, 'void')}
                              className="min-h-[36px] px-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-[#EF4444] text-xs font-bold flex items-center gap-1 disabled:opacity-50"
                            >
                              <Ban className="w-3.5 h-3.5" />
                              Void Paid Award
                            </button>
                          </div>
                        )}

                        {award.status !== 'void' && award.status !== 'paid' && (
                          <div className="flex items-center gap-2 pt-2 border-t border-[#2A4560]">
                            {award.status === 'pending' && (
                              <button
                                type="button"
                                disabled={isBusy || !canPayPromotions}
                                title={canPayPromotions ? undefined : PAYOUT_ROLE_REASON}
                                onClick={() => handleAwardAction(award, 'approve')}
                                className="min-h-[36px] px-3 rounded-lg bg-[#0C55C0]/25 border border-[#38BDF8]/40 text-[#86DAFF] text-xs font-bold flex items-center gap-1 disabled:opacity-50"
                              >
                                <ShieldCheck className="w-3.5 h-3.5" />
                                Approve
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isBusy || !canPayPromotions}
                              title={canPayPromotions ? undefined : PAYOUT_ROLE_REASON}
                              onClick={() => handleAwardAction(award, 'pay')}
                              className="min-h-[36px] px-3 rounded-lg bg-[#5AA9FF]/20 border border-[#5AA9FF]/40 text-[#5AA9FF] text-xs font-bold flex items-center gap-1 disabled:opacity-50"
                            >
                              <DollarSign className="w-3.5 h-3.5" />
                              Mark Paid
                            </button>
                            <button
                              type="button"
                              disabled={isBusy || !canPayPromotions}
                              title={canPayPromotions ? undefined : PAYOUT_ROLE_REASON}
                              onClick={() => handleAwardAction(award, 'void')}
                              className="min-h-[36px] px-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-[#EF4444] text-xs font-bold flex items-center gap-1 ml-auto disabled:opacity-50"
                            >
                              <Ban className="w-3.5 h-3.5" />
                              Void
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#5AA9FF' : '#EF4444',
          color: toast.type === 'success' ? '#040D18' : '#fff',
          fontSize: 13, fontWeight: 700,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'center', gap: 8, maxWidth: 380,
        }}>
          <span>{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss Notification"
            style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8 }}
          >
            <X size={16} />
          </button>
        </div>
      )}

      <ConfirmDialog />
    </CommanderLayout>
  );
}
