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
  Gift, Plus, DollarSign, Trophy, Zap, Target, Loader2, X, BarChart3,
  Tv, Download, ShieldCheck, Shuffle, Calendar, Award, Video
} from 'lucide-react';
import { resolvePromoNvrBookmarkUrl } from '../../src/lib/commander/surveillanceBookmark';
import { readDisplayHighHand } from '../../src/lib/commander/displayHighHand';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton } from '../../src/components/commander/shared/Satin';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import useVisibilityPolling from '../../src/hooks/useVisibilityPolling';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession, getToken } from '../../src/lib/commander/clientAuth';
import { commanderFetch, commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import PageHelp from '../../src/components/commander/shared/PageHelp';
import CobaltWorkspace, { CobaltMetrics } from '../../src/components/commander/shared/CobaltWorkspace';
import DisplayWorkflowTabs from '../../src/components/commander/displays/DisplayWorkflowTabs';
import cobaltStyles from '../../src/components/commander/displays/CobaltDisplayControls.module.css';
import { businessDateKey } from '../../src/lib/commander/businessDate';
import { useBusinessDate } from '../../src/hooks/useVenueTimeZone';
import { apiData, asArray, readJson } from '../../src/lib/commander/apiShape';
import { jackpotPayoutPlan } from '../../src/lib/commander/jackpotPayout';
import { canDo, reasonFor } from '../../src/lib/commander/promotionRoles';
import {
  extractDualCustodyThreshold,
  isDualCustodyRequired,
  makeIdempotencyKey,
} from '../../src/lib/commander/promoPayoutSlip';
import {
  isConcurrentModificationResponse,
  concurrentModificationMessage,
} from '../../src/lib/commander/optimisticConcurrencyClient';

const PromotionEditorModal = dynamic(
  () => import('../../src/components/commander/promotions/PromotionEditorModal'),
  { ssr: false }
);
const RecordHighHandModal = dynamic(
  () => import('../../src/components/commander/promotions/RecordHighHandModal'),
  { ssr: false }
);
const JackpotPayoutModal = dynamic(
  () => import('../../src/components/commander/promotions/JackpotPayoutModal'),
  { ssr: false }
);
const PromotionAwardsModal = dynamic(
  () => import('../../src/components/commander/promotions/PromotionAwardsModal'),
  { ssr: false }
);
const PromoQuickModals = dynamic(
  () => import('../../src/components/commander/promotions/PromoQuickModals'),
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
const PromotionComplianceSettingsModal = dynamic(
  () => import('../../src/components/commander/promotions/PromotionComplianceSettingsModal'),
  { ssr: false }
);
// Promotions Now, the Ledger tab and Promotion Results (2026-12-11, lane 3).
const PromotionsNowPanel = dynamic(
  () => import('../../src/components/commander/promotions/PromotionsNowPanel'),
  { ssr: false }
);
const PromoEscrowLedgerPanel = dynamic(
  () => import('../../src/components/commander/promotions/PromoEscrowLedgerPanel'),
  { ssr: false }
);
const PromotionsLedgerTab = dynamic(
  () => import('../../src/components/commander/promotions/PromotionsLedgerTab'),
  { ssr: false }
);
// Each tab's content loads the first time the tab is opened (2026-12-11).
const PromotionsTab = dynamic(() => import('../../src/components/commander/promotions/tabs/PromotionsTab'), { ssr: false });
const HighHandsTab = dynamic(() => import('../../src/components/commander/promotions/tabs/HighHandsTab'), { ssr: false });
const PromoCodesTab = dynamic(() => import('../../src/components/commander/promotions/tabs/PromoCodesTab'), { ssr: false });
const AnalyticsTab = dynamic(() => import('../../src/components/commander/promotions/tabs/AnalyticsTab'), { ssr: false });
const DrawingPanel = dynamic(() => import('../../src/components/commander/promotions/DrawingPanel'), { ssr: false });
const RoomEconomicsWinBackPanel = dynamic(
  () => import('../../src/components/commander/analytics/RoomEconomicsWinBackPanel'),
  { ssr: false }
);
const PrintQueueAlertDrawer = dynamic(
  () => import('../../src/components/commander/shared/PrintQueueAlertDrawer'),
  { ssr: false }
);
const AutomationPauseBanner = dynamic(
  () => import('../../src/components/commander/shared/AutomationPauseBanner'),
  { ssr: false }
);
const PromoWeeklyCalendarPanel = dynamic(
  () => import('../../src/components/commander/promotions/PromoWeeklyCalendarPanel'),
  { ssr: false }
);
const PromoPhase4FinancePanel = dynamic(
  () => import('../../src/components/commander/promotions/PromoPhase4FinancePanel'),
  { ssr: false }
);
const MilestoneRewardsPanel = dynamic(
  () => import('../../src/components/commander/promotions/MilestoneRewardsPanel'),
  { ssr: false }
);

import {
  isPromoActive, formatHandRankLabel, extractError, sanitizeDuplicatedPromoSettings,
} from '../../src/components/commander/promotions/tabs/promotionsShared';
import usePromoIdExpiredStop, { idOverridePayload } from '../../src/components/commander/promotions/usePromoIdExpiredStop';
import usePromoW9TinGate, { w9GatePayload } from '../../src/lib/commander/usePromoW9TinGate';

export { isPromoActive, formatHandRankLabel, sanitizeDuplicatedPromoSettings, resolvePromoNvrBookmarkUrl };

export function PromoNvrCameraBookmarkLink({ nvrCameraMap, record, testId = 'promo-nvr-camera-link' }) {
  const clipUrl = resolvePromoNvrBookmarkUrl(nvrCameraMap, record);
  if (!clipUrl) return null;
  return (
    <a
      href={clipUrl}
      target="_blank"
      rel="noopener noreferrer"
      data-testid={testId}
      className="min-h-[44px] px-3 py-2 rounded-lg bg-[#102238] border border-[#0C55C0] hover:bg-[#1054AE]/25 text-xs font-bold text-[#F2F7FF] inline-flex items-center gap-1.5"
    >
      <Video className="w-3.5 h-3.5" aria-hidden="true" />
      Open Camera (T-30s)
    </a>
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
    title: 'Seven Tabs',
    body: 'Promotions, High Hands, Promo Codes, Drawings, Calendar, Ledger And Analytics. The Button Beside The Count Changes With The Tab.',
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
  const canRecordAward = canDo(staff, 'award.record');
  const canApproveAward = canDo(staff, 'award.approve');
  const canPayAward = canDo(staff, 'award.pay');
  const canVoidAward = canDo(staff, 'award.void');
  const canPayHighHand = canDo(staff, 'highhand.pay');
  const canVerifyHighHand = canDo(staff, 'highhand.verify');
  const canManagePromos = canDo(staff, 'promotion.create');
  const canEditPromos = canDo(staff, 'promotion.edit');
  const canDeletePromos = canDo(staff, 'promotion.delete');
  const canManageJackpots = canDo(staff, 'jackpot.manage');
  const canAddJackpotDrop = canDo(staff, 'jackpot.drop');
  const canPayoutJackpot = canDo(staff, 'jackpot.payout');
  const canCloseJackpot = canDo(staff, 'jackpot.close');
  const canPayPromotions = canPayAward;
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
    photo_data_url: '',
  });

  // Progressive BBJ Manager state (PR-P1-1)
  const [showCreateJackpot, setShowCreateJackpot] = useState(false);
  const [newJackpotForm, setNewJackpotForm] = useState({ name: 'Bad Beat Jackpot', current_amount: '10000', seed_amount: '5000' });
  const [dropInputs, setDropInputs] = useState({});
  const [payoutJackpot, setPayoutJackpot] = useState(null);
  const [payoutForm, setPayoutForm] = useState({
    loser_name: '',
    loser_member_id: '',
    winner_name: '',
    winner_member_id: '',
    table_number: '',
    table_seats: '6',
    loser_pct: '50',
    winner_pct: '25',
    table_pct: '25',
    photo_data_url: '',
  });
  const [jackpotBusy, setJackpotBusy] = useState(false);
  const [backupJackpotMap, setBackupJackpotMap] = useState({});
  const [nvrCameraMap, setNvrCameraMap] = useState(null);
  const [showComplianceSettings, setShowComplianceSettings] = useState(false);
  const [lightboxPhoto, setLightboxPhoto] = useState(null);
  const [dualCustodyChallenge, setDualCustodyChallenge] = useState(null);
  const [dualCustodyError, setDualCustodyError] = useState('');
  const [dualCustodyBusy, setDualCustodyBusy] = useState(false);
  const idStop = usePromoIdExpiredStop();
  const w9Gate = usePromoW9TinGate();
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
      if (validSignal?.aborted) return;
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
      if (!validSignal?.aborted) setLoading(false);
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
      if (validSignal?.aborted) return;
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
      if (!validSignal?.aborted) setPromoCodesLoading(false);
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

  const fetchComplianceSettings = useCallback(async (signal) => {
    if (!venueId) return;
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    try {
      const json = await commanderFetchJSON(
        `/api/commander/promotions?venue_id=${encodeURIComponent(venueId)}&resource=settings`,
        validSignal ? { signal: validSignal } : {}
      );
      if (json) {
        const d = apiData(json);
        if (d.backup_jackpot_map && typeof d.backup_jackpot_map === 'object') {
          setBackupJackpotMap(d.backup_jackpot_map);
        }
        if (d.nvr_camera_map && typeof d.nvr_camera_map === 'object') {
          setNvrCameraMap(d.nvr_camera_map);
        }
      }
    } catch {
      /* non-fatal settings prefetch */
    }
  }, [venueId]);

  // Initial load with AbortController cleanup (zero infinite loop!)
  useEffect(() => {
    if (!venueId) return undefined;
    const c = new AbortController();
    fetchPromotions(c.signal);
    fetchHighHands(c.signal);
    fetchJackpots(c.signal);
    fetchComplianceSettings(c.signal);
    return () => c.abort();
  }, [venueId, fetchPromotions, fetchHighHands, fetchJackpots, fetchComplianceSettings]);

  useCommanderSync(
    venueId,
    () => { fetchPromotions(); fetchHighHands(); fetchJackpots(); },
    { tables: ['commander_promotions', 'commander_high_hands'] }
  );
  useVisibilityPolling(
    () => { fetchPromotions(); fetchHighHands(); fetchJackpots(); },
    20000,
    { enabled: Boolean(venueId) }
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
      const promoById = new Map(promotions.map((p) => [p.id, p]));
      let conflictCount = 0;
      const results = await Promise.allSettled(ids.map(async (id) => {
        const promo = promoById.get(id);
        const r = await commanderFetch(`/api/commander/promotions/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status: activate ? 'active' : 'paused',
            is_active: activate,
            ...(promo?.updated_at ? { expected_updated_at: promo.updated_at } : {}),
          }),
        });
        const json = await readJson(r);
        if (isConcurrentModificationResponse(r, json)) {
          conflictCount += 1;
          throw new Error(concurrentModificationMessage('Promotion'));
        }
        if (!r.ok) throw new Error(extractError(json, `HTTP ${r.status}`));
        return r;
      }));
      const failed = results.filter(r => r.status === 'rejected').length;
      if (conflictCount > 0) {
        setToast({ type: 'error', text: concurrentModificationMessage('Promotion') });
      } else if (failed > 0) {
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
      member_id: null,
      player_name: '',
      prize_value: promo.prize_value ? String(promo.prize_value) : '',
      prize_description: `${promo.name} Winner`,
      notes: '',
      auto_approve: true,
      photo_data_url: '',
    });
    loadPromoAwards(promo.id);
  }

  async function handleCreateAward() {
    if (!selectedPromoForAwards || !newAwardForm.player_name.trim() || !newAwardForm.prize_value) return;
    setAwardBusyId('new');
    try {
      const res = await commanderFetch(`/api/commander/promotions/${selectedPromoForAwards.id}/awards`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': makeIdempotencyKey(),
        },
        body: JSON.stringify({
          ...(newAwardForm.member_id ? { member_id: newAwardForm.member_id } : {}),
          player_name: newAwardForm.player_name.trim(),
          prize_value: Number(newAwardForm.prize_value),
          prize_description: newAwardForm.prize_description.trim() || `${selectedPromoForAwards.name} Winner`,
          notes: newAwardForm.notes.trim() || null,
          auto_approve: Boolean(newAwardForm.auto_approve),
          photo_data_url: newAwardForm.photo_data_url?.trim() || undefined,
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
        member_id: null,
        player_name: '',
        prize_value: selectedPromoForAwards.prize_value ? String(selectedPromoForAwards.prize_value) : '',
        prize_description: `${selectedPromoForAwards.name} Winner`,
        notes: '',
        auto_approve: true,
        photo_data_url: '',
      });
      await loadPromoAwards(selectedPromoForAwards.id);
      fetchPromotions();
    } catch (err) {
      setToast({ type: 'error', text: err?.message || 'Failed To Record Award' });
    } finally {
      setAwardBusyId(null);
    }
  }

  async function executeAwardAction(award, action, { idempotencyKey, approverPin, idOverride, w9Resolution } = {}) {
    if (!selectedPromoForAwards) return;
    const key = idempotencyKey || makeIdempotencyKey();
    const awardWho = award.player_name || award.profiles?.display_name || 'Player';
    setAwardBusyId(award.id);
    if (approverPin) setDualCustodyBusy(true);
    setDualCustodyError('');
    try {
      const payload = { action };
      if (approverPin) payload.approver_pin = approverPin;
      Object.assign(payload, idOverridePayload(idOverride), w9GatePayload(w9Resolution));
      const res = await commanderFetch(`/api/commander/promotions/${selectedPromoForAwards.id}/awards/${award.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': key,
        },
        body: JSON.stringify(payload),
      });
      const json = await readJson(res);
      if (idStop.ask(json, { detail: `Pay $${Number(award.prize_value || 0).toLocaleString()} To ${awardWho}`, retry: (ov) => executeAwardAction(award, action, { idempotencyKey: key, approverPin, idOverride: ov, w9Resolution }) })) return;
      if (w9Gate.ask(json, { detail: `Pay $${Number(award.prize_value || 0).toLocaleString()} To ${awardWho}`, recipientName: awardWho, retry: (w9) => executeAwardAction(award, action, { idempotencyKey: key, approverPin, idOverride, w9Resolution: w9 }) })) return;
      if (isDualCustodyRequired(res, json)) {
        setDualCustodyChallenge({
          title: 'Approve Promotion Award Payout',
          detail: `Pay $${Number(award.prize_value || 0).toLocaleString()} To ${awardWho}`,
          amount: Number(award.prize_value || 0),
          threshold: extractDualCustodyThreshold(json),
          onApprove: (pin) => executeAwardAction(award, action, { idempotencyKey: key, approverPin: pin, idOverride, w9Resolution }),
        });
        return;
      }
      if (!res.ok) {
        const msg = extractError(json, `Award Update Failed (${res.status})`);
        if (approverPin) {
          setDualCustodyError(msg);
          return;
        }
        if (w9Gate.active && w9Resolution) {
          w9Gate.fail(msg);
          return;
        }
        if (idOverride) {
          idStop.fail(msg);
          return;
        }
        setToast({ type: 'error', text: msg });
        return;
      }
      setDualCustodyChallenge(null);
      idStop.close();
      w9Gate.close();
      setDualCustodyError('');
      setToast({ type: 'success', text: json?.message || 'Award Updated' });
      await loadPromoAwards(selectedPromoForAwards.id);
      fetchPromotions();
    } catch (err) {
      setToast({ type: 'error', text: err?.message || 'Award Update Failed' });
    } finally {
      setAwardBusyId(null);
      setDualCustodyBusy(false);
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
    await executeAwardAction(award, action, { idempotencyKey: makeIdempotencyKey() });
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

  async function executeJackpotPayout({ idempotencyKey, approverPin, idOverride, w9Resolution } = {}) {
    if (!payoutJackpot || jackpotBusy) return;
    const plan = jackpotPayoutPlan(payoutForm, payoutJackpot.current_amount);
    if (plan.error) {
      setToast({ type: 'error', text: plan.error });
      return;
    }
    const key = idempotencyKey || makeIdempotencyKey();
    setJackpotBusy(true);
    if (approverPin) setDualCustodyBusy(true);
    setDualCustodyError('');
    try {
      const bodyPayload = {
        resource: 'jackpot',
        action: 'payout_jackpot',
        venue_id: venueId,
        jackpot_id: payoutJackpot.id,
        promotion_id: activeBadBeatPromo?.id || null,
        payout_amount: plan.total,
        loser_name: payoutForm.loser_name,
        loser_member_id: payoutForm.loser_member_id || undefined,
        winner_name: payoutForm.winner_name,
        winner_member_id: payoutForm.winner_member_id || undefined,
        table_number: payoutForm.table_number,
        table_seats: plan.seats,
        loser_pct: plan.loserPct,
        winner_pct: plan.winnerPct,
        table_pct: plan.tablePct,
        photo_data_url: payoutForm.photo_data_url?.trim() || undefined,
      };
      if (approverPin) bodyPayload.approver_pin = approverPin;
      Object.assign(bodyPayload, idOverridePayload(idOverride), w9GatePayload(w9Resolution));
      const res = await commanderFetch('/api/commander/promotions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': key,
        },
        body: JSON.stringify(bodyPayload),
      });
      const json = await readJson(res);
      if (idStop.ask(json, { detail: `${payoutJackpot.name} - $${plan.total.toLocaleString()}`, retry: (ov) => executeJackpotPayout({ idempotencyKey: key, approverPin, idOverride: ov, w9Resolution }) })) return;
      if (w9Gate.ask(json, { detail: `${payoutJackpot.name} - $${plan.total.toLocaleString()}`, recipientName: json?.recipient_name || payoutForm.loser_name || payoutForm.winner_name || '', retry: (w9) => executeJackpotPayout({ idempotencyKey: key, approverPin, idOverride, w9Resolution: w9 }) })) return;
      if (isDualCustodyRequired(res, json)) {
        setDualCustodyChallenge({
          title: 'Approve Bad Beat Jackpot Payout',
          detail: `${payoutJackpot.name} - $${plan.total.toLocaleString()}`,
          amount: plan.total,
          threshold: extractDualCustodyThreshold(json),
          onApprove: (pin) => executeJackpotPayout({ idempotencyKey: key, approverPin: pin, idOverride, w9Resolution }),
        });
        return;
      }
      if (!res.ok) {
        const msg = extractError(json, `Jackpot Payout Failed (${res.status})`);
        if (approverPin) {
          setDualCustodyError(msg);
          return;
        }
        if (w9Gate.active && w9Resolution) {
          w9Gate.fail(msg);
          return;
        }
        if (idOverride) {
          idStop.fail(msg);
          return;
        }
        setToast({ type: 'error', text: msg });
        return;
      }
      setDualCustodyChallenge(null);
      idStop.close();
      w9Gate.close();
      setDualCustodyError('');
      jackpotResultToast(json, json?.message || 'Jackpot Paid Out And Reset!');
      busEmit.celebration('confetti');
      setPayoutJackpot(null);
      // The next jackpot starts with no people: names and member links never carry over.
      setPayoutForm((f) => ({ ...f, photo_data_url: '', loser_name: '', loser_member_id: '', winner_name: '', winner_member_id: '' }));
      fetchJackpots();
      fetchPromotions();
    } catch (err) {
      setToast({ type: 'error', text: err?.message || 'Jackpot Payout Failed' });
    } finally {
      setJackpotBusy(false);
      setDualCustodyBusy(false);
    }
  }

  async function handleConfirmJackpotPayout() {
    await executeJackpotPayout({ idempotencyKey: makeIdempotencyKey() });
  }

  // ── Splash Pot Quick-Trigger (PR-P1-3) ──
  async function executeSplashPot({ idempotencyKey, approverPin, idOverride, w9Resolution } = {}) {
    if (!splashPromo) return;
    const amt = Number(splashForm.amount || splashPromo.prize_value || 0);
    if (!Number.isFinite(amt) || amt <= 0) {
      setToast({ type: 'error', text: 'Valid Splash Pot Amount Required' });
      return;
    }
    const key = idempotencyKey || makeIdempotencyKey();
    setSplashBusy(true);
    if (approverPin) setDualCustodyBusy(true);
    setDualCustodyError('');
    try {
      const splashPlayer = splashForm.player_name.trim() || `Table ${splashForm.table_number || 'Floor'} Splash`;
      const payload = {
        player_name: splashPlayer,
        prize_value: amt,
        prize_description: `Splash Pot${splashForm.table_number ? ` - Table ${splashForm.table_number}` : ''}`,
        mark_paid: true,
      };
      if (approverPin) payload.approver_pin = approverPin;
      Object.assign(payload, idOverridePayload(idOverride), w9GatePayload(w9Resolution));
      const res = await commanderFetch(`/api/commander/promotions/${splashPromo.id}/awards`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': key,
        },
        body: JSON.stringify(payload),
      });
      const json = await readJson(res);
      if (idStop.ask(json, { detail: `$${amt.toLocaleString()} Splash Pot${splashForm.table_number ? ` At Table ${splashForm.table_number}` : ''}`, retry: (ov) => executeSplashPot({ idempotencyKey: key, approverPin, idOverride: ov, w9Resolution }) })) return;
      if (w9Gate.ask(json, { detail: `$${amt.toLocaleString()} Splash Pot${splashForm.table_number ? ` At Table ${splashForm.table_number}` : ''}`, recipientName: splashPlayer, retry: (w9) => executeSplashPot({ idempotencyKey: key, approverPin, idOverride, w9Resolution: w9 }) })) return;
      if (isDualCustodyRequired(res, json)) {
        setDualCustodyChallenge({
          title: 'Approve Splash Pot Payout',
          detail: `$${amt.toLocaleString()} Splash Pot${splashForm.table_number ? ` At Table ${splashForm.table_number}` : ''}`,
          amount: amt,
          threshold: extractDualCustodyThreshold(json),
          onApprove: (pin) => executeSplashPot({ idempotencyKey: key, approverPin: pin, idOverride, w9Resolution }),
        });
        return;
      }
      if (!res.ok) {
        const msg = extractError(json, `Splash Pot Failed (${res.status})`);
        if (approverPin) {
          setDualCustodyError(msg);
          return;
        }
        if (w9Gate.active && w9Resolution) {
          w9Gate.fail(msg);
          return;
        }
        if (idOverride) {
          idStop.fail(msg);
          return;
        }
        setToast({ type: 'error', text: msg });
        return;
      }
      setDualCustodyChallenge(null);
      idStop.close();
      w9Gate.close();
      setDualCustodyError('');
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
      setDualCustodyBusy(false);
    }
  }

  async function handleTriggerSplashPot() {
    await executeSplashPot({ idempotencyKey: makeIdempotencyKey() });
  }

  // ── High Hand Actions ──
  async function handleVerifyHighHand(highHand) {
    if (highHandBusyId) return;
    setHighHandBusyId(highHand.id);
    try {
      const res = await commanderFetch(`/api/commander/high-hands/${highHand.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': makeIdempotencyKey(),
        },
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

  async function executeDualVerifyHighHand(highHand, { approverPin } = {}) {
    if (!highHand?.id) return;
    setHighHandBusyId(highHand.id);
    if (approverPin) setDualCustodyBusy(true);
    setDualCustodyError('');
    try {
      const payload = {
        prize_amount: Number(highHand.prize_amount || highHandPromo?.prize_value || 0),
        table_number: highHand.table_number ?? null,
      };
      if (approverPin) payload.approver_pin = approverPin;
      const res = await commanderFetch(`/api/commander/high-hands/${highHand.id}/verify-jackpot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await readJson(res);
      if (isDualCustodyRequired(res, json)) {
        setDualCustodyChallenge({
          title: 'Dual-Verify High Hand & Celebrate On TVs',
          detail: `${highHand.player_name || 'Player'}${highHand.table_number ? ` · Table ${highHand.table_number}` : ''}`,
          amount: Number(highHand.prize_amount || highHandPromo?.prize_value || 0),
          threshold: extractDualCustodyThreshold(json),
          onApprove: (pin) => executeDualVerifyHighHand(highHand, { approverPin: pin }),
        });
        return;
      }
      if (!res.ok) {
        const msg = extractError(json, `Dual-Verify Failed (${res.status})`);
        if (approverPin) {
          setDualCustodyError(msg);
          return;
        }
        setToast({ type: 'error', text: msg });
        return;
      }
      setDualCustodyChallenge(null);
      setDualCustodyError('');
      setToast({ type: 'success', text: 'Dual-Verified And Celebrating On Room TVs!' });
      busEmit.celebration('confetti');
      broadcastChange('displays');
      broadcastChange('settings');
      fetchHighHands();
    } catch (err) {
      setToast({ type: 'error', text: err?.message || 'Dual-Verify Failed' });
    } finally {
      setHighHandBusyId(null);
      setDualCustodyBusy(false);
    }
  }

  async function handleDualVerifyHighHand(highHand) {
    if (!highHand?.id || highHandBusyId) return;
    await executeDualVerifyHighHand(highHand);
  }

  async function executePayHighHand(highHand, { idempotencyKey, approverPin, idOverride, w9Resolution } = {}) {
    const key = idempotencyKey || makeIdempotencyKey();
    const hhWho = highHand.player_name || highHand.profiles?.display_name || 'Player';
    setHighHandBusyId(highHand.id);
    if (approverPin) setDualCustodyBusy(true);
    setDualCustodyError('');
    try {
      const payload = { action: 'pay', promotion_id: highHandPromo?.id || null };
      if (approverPin) payload.approver_pin = approverPin;
      Object.assign(payload, idOverridePayload(idOverride), w9GatePayload(w9Resolution));
      const res = await commanderFetch(`/api/commander/high-hands/${highHand.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': key,
        },
        body: JSON.stringify(payload),
      });
      const json = await readJson(res);
      if (idStop.ask(json, { detail: `Pay ${hhWho} ($${Number(highHand.prize_amount || 0).toLocaleString()})`, retry: (ov) => executePayHighHand(highHand, { idempotencyKey: key, approverPin, idOverride: ov, w9Resolution }) })) return;
      if (w9Gate.ask(json, { detail: `Pay ${hhWho} ($${Number(highHand.prize_amount || 0).toLocaleString()})`, recipientName: hhWho, retry: (w9) => executePayHighHand(highHand, { idempotencyKey: key, approverPin, idOverride, w9Resolution: w9 }) })) return;
      if (isDualCustodyRequired(res, json)) {
        setDualCustodyChallenge({
          title: 'Approve High Hand Payout',
          detail: `Pay ${hhWho} ($${Number(highHand.prize_amount || 0).toLocaleString()})`,
          amount: Number(highHand.prize_amount || 0),
          threshold: extractDualCustodyThreshold(json),
          onApprove: (pin) => executePayHighHand(highHand, { idempotencyKey: key, approverPin: pin, idOverride, w9Resolution }),
        });
        return;
      }
      if (!res.ok) {
        const msg = extractError(json, `Payout Failed (${res.status})`);
        if (approverPin) {
          setDualCustodyError(msg);
          return;
        }
        if (w9Gate.active && w9Resolution) {
          w9Gate.fail(msg);
          return;
        }
        if (idOverride) {
          idStop.fail(msg);
          return;
        }
        setToast({ type: 'error', text: msg });
        return;
      }
      setDualCustodyChallenge(null);
      idStop.close();
      w9Gate.close();
      setDualCustodyError('');
      setToast({ type: 'success', text: 'High Hand Marked Paid!' });
      fetchHighHands();
      fetchPromotions();
    } catch (err) {
      setToast({ type: 'error', text: err?.message || 'Payout Failed' });
    } finally {
      setHighHandBusyId(null);
      setDualCustodyBusy(false);
    }
  }

  async function handlePayHighHand(highHand) {
    const ok = await requestConfirm({
      title: 'Mark High Hand Paid',
      message: `Mark ${highHand.player_name || 'Player'} As Paid?`,
      confirmLabel: 'Mark Paid',
    });
    if (!ok || highHandBusyId) return;
    await executePayHighHand(highHand, { idempotencyKey: makeIdempotencyKey() });
  }

  // ── Promotion CRUD Handlers ──
  async function handleToggle(promo) {
    const nextActive = !isPromoActive(promo);
    try {
      const res = await commanderFetch(`/api/commander/promotions/${promo.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: nextActive ? 'active' : 'paused',
          is_active: nextActive,
          ...(promo.updated_at ? { expected_updated_at: promo.updated_at } : {}),
        }),
      });
      const json = await readJson(res);
      if (isConcurrentModificationResponse(res, json)) {
        setToast({ type: 'error', text: concurrentModificationMessage('Promotion') });
        fetchPromotions();
        return;
      }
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
        settings: sanitizeDuplicatedPromoSettings(promo.settings),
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
    let hadConflict = false;
    const results = await Promise.allSettled(items.map(async (p, idx) => {
      const r = await commanderFetch(`/api/commander/promotions/${p.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          settings: { ...(p.settings || {}), display_order: idx },
          ...(p.updated_at ? { expected_updated_at: p.updated_at } : {}),
        }),
      });
      const json = await readJson(r);
      if (isConcurrentModificationResponse(r, json)) {
        hadConflict = true;
        throw new Error(concurrentModificationMessage('Promotion Order'));
      }
      if (!r.ok) throw new Error(extractError(json, `HTTP ${r.status}`));
      return r;
    }));
    if (results.some(r => r.status === 'rejected')) {
      setToast({
        type: 'error',
        text: hadConflict ? concurrentModificationMessage('Promotion Order') : 'Failed To Save Reorder. Reverting...',
      });
      fetchPromotions();
      return;
    }
    broadcastChange('settings');
    fetchPromotions();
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

  async function exportAnalyticsCsv() {
    const { downloadCsv } = await import('../../src/lib/commander/reportExport');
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
          <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
        </div>
      </CommanderLayout>
    );
  }

  const describeBackupPool = (backupId) => {
    if (!backupId) return '';
    if (backupId === 'backup_bbj') return 'Backup Seed Pool';
    if (backupId === 'high_hand_pool') return 'High Hand Fund';
    if (backupId === 'splash_pot_pool') return 'Splash Pot Fund';
    const found = jackpots.find((j) => String(j.id) === String(backupId));
    return found ? found.name : String(backupId);
  };

  // Everything the tab components read (src/components/commander/promotions/tabs).
  const tabCtx = {
    analytics, backupJackpotMap, bulkBusy, bulkDelete, bulkToggle, canAddJackpotDrop, canApproveAward,
    canCloseJackpot, canDeletePromos, canEditPromos, canManageJackpots, canManagePromos, canPayAward,
    canPayHighHand, canPayPromotions, canPayoutJackpot, canRecordAward, canVerifyHighHand, canVoidAward,
    clearSelection, currentHighHand, deletePromoCode, dragOverId, draggedId, dropInputs, fetchHighHands,
    fetchJackpots, filter, filteredPromos, handleAddJackpotDrop, handleCloseJackpot, handleCreateJackpot,
    handleDelete, handleDragEnd, handleDualVerifyHighHand, handleDuplicate, handleEdit, handleMoveOrder, handlePayHighHand,
    handleToggle, handleVerifyHighHand, handleViewAwards, highHandBusyId, highHandPromo, highHands,
    highHandsError, jackpotBusy, jackpots, jackpotsError, loading, newJackpotForm, nvrCameraMap,
    onPreviewPhoto: setLightboxPhoto, openComplianceSettings: () => setShowComplianceSettings(true),
    renderPromoCameraLink: (record, testId) => (
      <PromoNvrCameraBookmarkLink nvrCameraMap={nvrCameraMap} record={record} testId={testId} />
    ),
    openEditPromoCode, promoCodes, promoCodesLoading, searchQuery, seedPremadePromos, seedingPromos,
    selectAll, selectedIds, selectedVisibleIds, setDragOverId, setDraggedId, setDropInputs,
    setFilter, setNewJackpotForm, setPayoutJackpot, setSearchQuery, setShowCreateJackpot, setShowCreateModal,
    setShowHighHandModal, setSplashForm, setSplashPromo, setToast, setTypeFilter, setUseWizard,
    showCreateJackpot, staff, togglePromoCode, toggleSelect, typeFilter, venueId,
  };
  const headerStatusText = activeTab === 'promotions'
    ? `${promotions.length} Promotion${promotions.length !== 1 ? 's' : ''}`
    : activeTab === 'high-hands'
      ? `${todayHighHandsCount} High Hand${todayHighHandsCount !== 1 ? 's' : ''} Today`
      : activeTab === 'promo-codes'
        ? `${promoCodes.length} Promo Code${promoCodes.length !== 1 ? 's' : ''}`
        : activeTab === 'drawings'
          ? `${promotions.filter((p) => p.promotion_type === 'drawing').length} Drawing${promotions.filter((p) => p.promotion_type === 'drawing').length !== 1 ? 's' : ''}`
        : activeTab === 'calendar'
          ? 'Weekly Schedule'
        : activeTab === 'ledger'
          ? 'Promotions Ledger'
        : activeTab === 'milestones'
          ? 'Milestone Rewards'
        : `${analytics?.total || 0} Promotion${(analytics?.total || 0) !== 1 ? 's' : ''} Tracked`;

  return (
    <CommanderLayout title="Promotions | Commander" backHref="/commander/dashboard?card=displays">
      <SEOHead
        title="Commander - Promotions"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <CobaltWorkspace section="displays" className={cobaltStyles.workspace}>
        {/* Header */}
        <header className={cobaltStyles.promotionHeader}>
          <div className={cobaltStyles.promotionActions}>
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
                <Tv size={14} color="#1054AE" />
                Preview TV
              </a>

              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => setShowComplianceSettings(true)}
                data-testid="open-compliance-settings-btn"
                className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <ShieldCheck size={14} aria-hidden="true" />
                Compliance &amp; Backup
              </SatinButton>

              <SatinButton
                variant="secondary"
                size="sm"
                pressed={showRoomEconomics}
                onClick={() => setShowRoomEconomics((prev) => !prev)}
                className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[44px] sm:min-h-[38px] text-[13px] font-semibold"
              >
                <BarChart3 size={14} color="#1054AE" />
                Room Economics &amp; VIP Win-Back
              </SatinButton>

              <AutomationPauseBanner venueId={venueId} staff={staff} onNotify={setToast} />
              <PrintQueueAlertDrawer venueId={venueId} onNotify={setToast} />

              {activeTab === 'promotions' ? (
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    disabled={!canManagePromos}
                    title={canManagePromos ? undefined : reasonFor('promotion.create')}
                    onClick={() => { setUseWizard(true); setShowCreateModal(true); }}
                    className="flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] sm:min-h-[38px] text-[13px] font-semibold text-[#F2F7FF]"
                  >
                    <Zap size={15} />
                    Wizard
                  </SatinButton>
                  <SatinButton
                    variant="primary"
                    size="sm"
                    disabled={!canManagePromos}
                    title={canManagePromos ? undefined : reasonFor('promotion.create')}
                    onClick={() => { setUseWizard(false); setShowCreateModal(true); }}
                    className="flex items-center gap-1.5 px-4 py-2 min-h-[44px] sm:min-h-[38px] text-[13px] font-semibold"
                  >
                    <Plus size={15} />
                    New Promo
                  </SatinButton>
                </div>
              ) : activeTab === 'high-hands' ? (
                <SatinButton
                  variant="primary"
                  size="sm"
                  onClick={() => setShowHighHandModal(true)}
                  className="flex items-center gap-1.5 px-4 py-2 min-h-[44px] sm:min-h-[38px] text-[13px] font-bold"
                >
                  <Trophy size={15} />
                  Record High Hand
                </SatinButton>
              ) : activeTab === 'promo-codes' ? (
                <SatinButton
                  variant="primary"
                  size="sm"
                  onClick={seedPremadePromos}
                  disabled={seedingPromos || !canManagePromos}
                  title={canManagePromos ? undefined : reasonFor('promotion.create')}
                  className="flex items-center gap-1.5 px-4 py-2 min-h-[44px] sm:min-h-[38px] text-[13px] font-semibold"
                >
                  {seedingPromos ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
                  Load 25 Pre-Made
                </SatinButton>
              ) : activeTab === 'drawings' ? (
                <SatinButton
                  variant="primary"
                  size="sm"
                  disabled={!canManagePromos}
                  title={canManagePromos ? undefined : reasonFor('promotion.create')}
                  onClick={() => { setUseWizard(false); setShowCreateModal(true); }}
                  className="flex items-center gap-1.5 px-4 py-2 min-h-[44px] sm:min-h-[38px] text-[13px] font-semibold"
                >
                  <Plus size={15} />
                  New Drawing
                </SatinButton>
              ) : activeTab === 'ledger' || activeTab === 'calendar' || activeTab === 'milestones' ? null : (
                <SatinButton
                  variant="primary"
                  size="sm"
                  onClick={exportAnalyticsCsv}
                  className="flex items-center gap-1.5 px-4 py-2 min-h-[44px] sm:min-h-[38px] text-[13px] font-semibold"
                >
                  <Download size={15} />
                  Export CSV
                </SatinButton>
              )}
            </div>
            <PageHelp
              title="Promotions"
              summary="Run The Room's Promotions, Bad Beat Jackpots, High Hands, Promo Codes And Promo Analytics From One Place."
              steps={PROMO_STEPS}
            />
          </div>

          <DisplayWorkflowTabs
            label="Promotion Workflows"
            tour="promo-tabs"
            activeKey={activeTab}
            onSelect={setActiveTab}
            items={[
              { key: 'promotions', label: 'Promotions', icon: Gift, description: 'Create, Schedule & Manage Offers' },
              { key: 'high-hands', label: 'High Hands', icon: Trophy, description: 'Record, Verify & Pay Winners' },
              { key: 'promo-codes', label: 'Promo Codes', icon: Target, description: 'Create & Manage Redemption Codes' },
              { key: 'drawings', label: 'Drawings', icon: Shuffle, description: 'Manage Entries & Draw Winners' },
              { key: 'calendar', label: 'Calendar', icon: Calendar, description: 'Plan The Weekly Schedule' },
              { key: 'milestones', label: 'Milestones', icon: Award, description: 'Configure Player Rewards' },
              { key: 'ledger', label: 'Ledger', icon: DollarSign, description: 'Review Awards, Payouts & Reserves' },
              { key: 'analytics', label: 'Analytics', icon: BarChart3, description: 'Review Promotion Performance' },
            ]}
          />
        </header>

        {/* Main Content */}
        <main className={cobaltStyles.promotionMain}>
          <CobaltMetrics items={[
            { label: 'Active Promotions', value: loading ? 'Loading...' : loadError ? 'Unavailable' : (analytics?.activeCount ?? 0), icon: Gift },
            { label: 'Drafts', value: loading ? 'Loading...' : loadError ? 'Unavailable' : (analytics?.draftCount ?? 0), icon: Calendar },
            { label: 'High Hands Today', value: loading ? 'Loading...' : highHandsError ? 'Unavailable' : todayHighHandsCount, icon: Trophy },
            { label: 'Awards Recorded', value: loading ? 'Loading...' : loadError ? 'Unavailable' : (analytics?.totalAwarded ?? 0), icon: Award },
          ]} />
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
            <PromotionsTab ctx={tabCtx} />
          ) : activeTab === 'high-hands' ? (
            <HighHandsTab ctx={tabCtx} />
          ) : activeTab === 'drawings' ? (
            <DrawingPanel
              promotions={promotions}
              venueId={venueId}
              canDraw={canDo(staff, 'drawing.draw')}
              canPay={canDo(staff, 'drawing.pay')}
              onChanged={() => fetchPromotions()}
            />
          ) : activeTab === 'calendar' ? (
            <PromoWeeklyCalendarPanel
              venueId={venueId}
              promotions={promotions}
              staff={staff}
              onPromotionsChanged={() => fetchPromotions()}
              onNotify={setToast}
            />
          ) : activeTab === 'milestones' ? (
            <MilestoneRewardsPanel
              venueId={venueId}
              staff={staff}
              onNotify={setToast}
            />
          ) : activeTab === 'ledger' ? (
            <>
              {venueId && <PromoEscrowLedgerPanel venueId={venueId} onNotify={setToast} />}
              <PromoPhase4FinancePanel venueId={venueId} staff={staff} />
              <PromotionsLedgerTab venueId={venueId} today={today} />
            </>
          ) : activeTab === 'promo-codes' ? (
            <PromoCodesTab ctx={tabCtx} />
          ) : (
            <>
              <PromoPhase4FinancePanel venueId={venueId} staff={staff} />
              <AnalyticsTab ctx={tabCtx} />
            </>
          )}
        </main>
      </CobaltWorkspace>

      {/* BBJ Payout Split Calculator Modal (Lazy-Loaded) */}
      {payoutJackpot && payoutPreview && (
        <JackpotPayoutModal
          payoutJackpot={payoutJackpot}
          payoutPreview={payoutPreview}
          payoutForm={payoutForm}
          setPayoutForm={setPayoutForm}
          jackpotBusy={jackpotBusy}
          backupPoolLabel={describeBackupPool(backupJackpotMap[String(payoutJackpot.id)])}
          onClose={() => setPayoutJackpot(null)}
          onConfirm={handleConfirmJackpotPayout}
        />
      )}

      {/* Splash Pot & Edit Promo Code Modals (Lazy-Loaded) */}
      {(splashPromo || editingPromoCode) && (
        <PromoQuickModals
          splashPromo={splashPromo}
          splashForm={splashForm}
          setSplashForm={setSplashForm}
          splashBusy={splashBusy}
          onCloseSplash={() => setSplashPromo(null)}
          onTriggerSplash={handleTriggerSplashPot}
          editingPromoCode={editingPromoCode}
          editCodeForm={editCodeForm}
          setEditCodeForm={setEditCodeForm}
          onCloseEditCode={() => setEditingPromoCode(null)}
          onSaveCode={savePromoCode}
        />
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

      {showHighHandModal && (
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
          promotionId={highHandPromo?.id || null}
        />
      )}

      {/* Interactive Awards Modal (Lazy-Loaded) */}
      {showAwardsModal && selectedPromoForAwards && (
        <PromotionAwardsModal
          open={showAwardsModal}
          selectedPromoForAwards={selectedPromoForAwards}
          promoAwards={promoAwards}
          awardsLoading={awardsLoading}
          awardsError={awardsError}
          showNewAwardForm={showNewAwardForm}
          setShowNewAwardForm={setShowNewAwardForm}
          newAwardForm={newAwardForm}
          setNewAwardForm={setNewAwardForm}
          awardBusyId={awardBusyId}
          canPayPromotions={canPayPromotions}
          canRecordAward={canRecordAward}
          canApproveAward={canApproveAward}
          canPayAward={canPayAward}
          canVoidAward={canVoidAward}
          venueName={staff?.venue_name || 'Poker Room'}
          onClose={() => { setShowAwardsModal(false); setSelectedPromoForAwards(null); setPromoAwards([]); }}
          onRetry={() => loadPromoAwards(selectedPromoForAwards.id)}
          onCreateAward={handleCreateAward}
          onAwardAction={handleAwardAction}
          onPreviewPhoto={setLightboxPhoto}
          nvrCameraMap={nvrCameraMap}
          renderPromoCameraLink={(record, testId) => (
            <PromoNvrCameraBookmarkLink nvrCameraMap={nvrCameraMap} record={record} testId={testId} />
          )}
        />
      )}

      {/* Dual-Custody Second Staff PIN Modal (Lazy-Loaded) */}
      {idStop.modal}
      {w9Gate.modal}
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

      {/* Felt Photo Proof Lightbox (Lazy-Loaded) */}
      {lightboxPhoto && (
        <FeltPhotoLightboxModal
          open={Boolean(lightboxPhoto)}
          photoUrl={lightboxPhoto.url}
          title={lightboxPhoto.title}
          subtitle={lightboxPhoto.subtitle}
          onClose={() => setLightboxPhoto(null)}
        />
      )}

      {/* Compliance & Backup Auto-Seed Settings Modal (Lazy-Loaded) */}
      {showComplianceSettings && (
        <PromotionComplianceSettingsModal
          open={showComplianceSettings}
          venueId={venueId}
          jackpots={jackpots}
          canEdit={canDo(staff, 'promotion.settings')}
          onClose={() => setShowComplianceSettings(false)}
          onSaved={(saved) => {
            if (saved?.backup_jackpot_map) setBackupJackpotMap(saved.backup_jackpot_map);
            setToast({ type: 'success', text: 'Promotions Compliance Settings Saved' });
          }}
        />
      )}

      {/* Toast */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 100001,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#1054AE' : '#DC2626',
          color: '#fff',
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
