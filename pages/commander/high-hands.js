/**
 * High Hands Tracker
 * /commander/high-hands
 *
 * Slim controller page with lazy-loaded HighHandsLiveBoard, HighHandsHistoryPanel,
 * and HighHandsPayoutModal (next/dynamic, ssr: false). Preserves Idempotency-Key
 * headers, promotionRoles locks, felt-photo proof, dual-custody PIN approval, and
 * explicit weak-Wi-Fi PendingSyncBanner queueing.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/router';
import dynamic from 'next/dynamic';
import SEOHead from '../../src/components/seo/SEOHead';
import { Plus, Loader2, RefreshCw, Tv, Download, Vault, ChevronDown, ChevronUp, Trophy, Coins, RotateCw } from 'lucide-react';
import { readDisplayHighHand } from '../../src/lib/commander/displayHighHand';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffData, getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch, commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import PageBar from '../../src/components/commander/shared/PageBar';
import CobaltWorkspace, { CobaltMetrics } from '../../src/components/commander/shared/CobaltWorkspace';
import cobaltStyles from '../../src/components/commander/displays/CobaltDisplayControls.module.css';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton } from '../../src/components/commander/shared/Satin';
import { businessDateKey } from '../../src/lib/commander/businessDate';
import { computeIntervalCountdown } from '../../src/lib/commander/highHandCountdown';
import { useBusinessDate } from '../../src/hooks/useVenueTimeZone';
import { minimumReportingAmount } from '../../src/lib/commander/w2gRules';
import useClientNow from '../../src/hooks/useClientNow';
import useVisibilityPolling from '../../src/hooks/useVisibilityPolling';
import { apiData, asArray, readJson, apiFailed, apiError } from '../../src/lib/commander/apiShape';
import { HARDWARE_SCAN_EVENT, isMemberCardScan, isStaffBadgeScan } from '../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../src/lib/commander/scanFeedback';
import { verifyHighHandSupervisorBadge } from '../../src/components/commander/high-hands/useHighHandQrScan';
import { canDo } from '../../src/lib/commander/promotionRoles';
import { isConcurrentModificationResponse, concurrentModificationMessage } from '../../src/lib/commander/optimisticConcurrencyClient';
import { extractDualCustodyThreshold, isDualCustodyRequired, makeIdempotencyKey } from '../../src/lib/commander/promoPayoutSlip';
import { evaluateFiveCardHandDetails } from '../../src/components/commander/promotions/VisualFiveCardPicker';
import { enqueuePendingAction, isNetworkWriteError, listPendingActions, removePendingAction } from '../../src/lib/commander/offlineActionQueue';
import { RANK_SCORES, evaluatePokerHand, extractError, formatRankBadge, normalizeCardsList, toDbHandRank } from '../../src/components/commander/high-hands/highHandsShared';
import usePromoIdExpiredStop, { idOverridePayload } from '../../src/components/commander/promotions/usePromoIdExpiredStop';
import usePromoW9TinGate, { w9GatePayload } from '../../src/lib/commander/usePromoW9TinGate';

export { evaluatePokerHand };

const PanelLoadingFallback = () => (
  <div className="py-10 flex justify-center"><Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin" aria-hidden="true" /></div>
);

const HighHandsLiveBoard = dynamic(() => import('../../src/components/commander/high-hands/HighHandsLiveBoard'), { ssr: false, loading: PanelLoadingFallback });
const HighHandsHistoryPanel = dynamic(() => import('../../src/components/commander/high-hands/HighHandsHistoryPanel'), { ssr: false, loading: PanelLoadingFallback });
const HighHandsPayoutModal = dynamic(() => import('../../src/components/commander/high-hands/HighHandsPayoutModal'), { ssr: false });
const JackpotPoolLedgerPanel = dynamic(() => import('../../src/components/commander/promotions/JackpotPoolLedgerPanel'), { ssr: false });
const PromoEscrowLedgerPanel = dynamic(() => import('../../src/components/commander/promotions/PromoEscrowLedgerPanel'), { ssr: false });
const PromoDualCustodyModal = dynamic(() => import('../../src/components/commander/promotions/PromoDualCustodyModal'), { ssr: false });
const FeltPhotoLightboxModal = dynamic(() => import('../../src/components/commander/promotions/FeltPhotoLightboxModal'), { ssr: false });
const SignedPromoPassModal = dynamic(() => import('../../src/components/commander/promotions/SignedPromoPassModal'), { ssr: false });
const PendingSyncBanner = dynamic(() => import('../../src/components/commander/shared/PendingSyncBanner'), { ssr: false });
const AutomationPauseBanner = dynamic(() => import('../../src/components/commander/shared/AutomationPauseBanner'), { ssr: false });

function w2gThresholdFor(when) {
  return minimumReportingAmount(when || new Date()).amount;
}

const EMPTY_FORM = {
  player_name: '', member_id: null, player_id: null, selected_seat_number: null,
  selected_excluded: false, selected_unlinked: false, hand_description: '', hand_rank: '',
  table_number: '', prize_amount: '', auto_verify: false, photo_data_url: '',
};

export default function HighHands() {
  const router = useRouter();
  const { timeZone: venueTimeZone, today } = useBusinessDate();
  const [now, setNow] = useClientNow();
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => { busEmit.sessionStart('commander-high-hands'); }, []);

  const [highHands, setHighHands] = useState([]);
  const [currentHigh, setCurrentHigh] = useState(null);
  const [periodWinner, setPeriodWinner] = useState(null);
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
  const [promoPassHand, setPromoPassHand] = useState(null);
  const [lightboxPhoto, setLightboxPhoto] = useState(null);
  const [dualCustodyChallenge, setDualCustodyChallenge] = useState(null);
  const [dualCustodyError, setDualCustodyError] = useState('');
  const [dualCustodyBusy, setDualCustodyBusy] = useState(false);
  const [selectedDate, setSelectedDate] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [fourColorDeck, setFourColorDeck] = useState(true);
  const [requireBothHole, setRequireBothHole] = useState(true);
  const [pickerMode, setPickerMode] = useState('five_card');
  const [fiveCards, setFiveCards] = useState([]);
  const [publishingTv, setPublishingTv] = useState(false);
  const [pickTarget, setPickTarget] = useState('hole');
  const [holeCards, setHoleCards] = useState([]);
  const [boardCards, setBoardCards] = useState([]);
  const [form, setForm] = useState(EMPTY_FORM);
  const idStop = usePromoIdExpiredStop();
  const w9Gate = usePromoW9TinGate();
  const canSupervise = canDo(staffRole, 'highhand.prize');
  const canPayOut = canDo(staffRole, 'highhand.pay');
  const canPublishTv = canDo(staffRole, 'highhand.tv_publish');

  useEffect(() => {
    const rawSession = getStaffSession();
    const redirectLogin = () => { setLoading(false); router.push('/commander/login').catch(e => console.warn('[HighHands] Redirect failed:', e?.message || e)); };
    if (!rawSession) { redirectLogin(); return; }
    try {
      const s = getStaffData();
      if (!s || !s.venue_id) { redirectLogin(); return; }
      setVenueId(s.venue_id);
      if (s.venue_name) setVenueName(s.venue_name);
      const role = String(s.role || '').toLowerCase();
      setStaffRole(role);
      setForm(prev => ({ ...prev, auto_verify: canDo(role, 'highhand.auto_verify') }));
    } catch (e) { console.warn('[HighHands] Session read failed:', e?.message || e); redirectLogin(); }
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
        setHighHands(list);
        setCurrentHigh(readDisplayHighHand(hhJson)?.current ?? null);
        const awarded = Boolean(hhJson.period_awarded ?? hhData.period_awarded);
        setPeriodWinner(awarded ? (hhJson.period_winner || hhData.period_winner || {}) : null);
        setPeriodState(hhJson.period || hhData.period || null);
      }

      if (promoJson) {
        const pData = apiData(promoJson);
        const promos = asArray(pData.promotions).length > 0 ? asArray(pData.promotions) : asArray(promoJson.promotions);
        setActivePromo(promos.find(p => p.status === 'active' || p.is_active) || promos[0] || null);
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

  useCommanderSync(venueId, () => fetchData(), { tables: ['commander_high_hands', 'commander_promotions'] });
  useVisibilityPolling(() => fetchData(), 15000, { enabled: Boolean(venueId) });
  useVisibilityPolling(() => setNow(new Date()), 1000, { enabled: Boolean(venueId) });

  // 2-Scan High Hand Qualification: Player QR pre-fills name + active table/seat; Supervisor STAFF- badge attaches verification sign-off
  useEffect(() => {
    if (!venueId) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented || !event?.detail) return;
      const parsed = event.detail;
      if (isStaffBadgeScan(parsed) && (parsed.code || parsed.raw)) {
        event.preventDefault();
        await verifyHighHandSupervisorBadge({ venueId, badgeCode: parsed.code || parsed.raw, setForm, setShowForm, setMessage });
        return;
      }
      if (!isMemberCardScan(parsed) || !(parsed.code || parsed.raw)) return;
      event.preventDefault();
      try {
        const res = await commanderFetch('/api/commander/members/scan', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ qr_code: parsed.code || parsed.raw, venue_id: venueId, record_visit: false }),
        });
        const json = await readJson(res);
        const scanPayload = apiData(json);
        const member = scanPayload.member;
        if (res.ok && json?.success && member?.id) {
          const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member';
          const activeTable = scanPayload.active_table_number ?? member.active_table_number ?? null;
          const activeSeat = scanPayload.active_seat_number ?? member.active_seat_number ?? null;
          setForm((prev) => ({
            ...prev, player_name: fullName, member_id: member.id, player_id: member.user_id || null,
            ...(activeTable != null ? { table_number: String(activeTable) } : {}),
            selected_seat_number: activeSeat ?? null, selected_excluded: false, selected_unlinked: false,
          }));
          setShowForm(true);
          playScanTone(activeTable != null ? 'success' : 'alert');
          recordScanTelemetry({ venueId, eventType: 'high_hand_qr_scan', message: `High Hand Winner QR Pre-Fill: ${fullName}${activeTable != null ? ` (T${activeTable}${activeSeat ? ` S${activeSeat}` : ''})` : ''}`, memberId: member.id, tableNumber: activeTable });
          setMessage({ type: 'success', text: activeTable != null ? `Loaded ${fullName} (Verified Seated At Table ${activeTable}${activeSeat ? ` Seat ${activeSeat}` : ''})` : `Loaded ${fullName} For High Hand Entry (No Active Table Session Found)` });
        } else {
          playScanTone('error');
          setMessage({ type: 'error', text: apiError(json, 'Member Card Not Found') });
        }
      } catch { playScanTone('error'); setMessage({ type: 'error', text: 'Could Not Verify Member Card' }); }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [venueId]);

  useEffect(() => {
    if (!message) return undefined;
    const t = setTimeout(() => setMessage(null), 4000);
    return () => clearTimeout(t);
  }, [message]);

  const fiveCardEvaluation = useMemo(() => evaluateFiveCardHandDetails(fiveCards), [fiveCards]);
  const holdemEvaluatedHand = useMemo(() => evaluatePokerHand(holeCards, boardCards, requireBothHole), [holeCards, boardCards, requireBothHole]);
  const evaluatedHand = pickerMode === 'five_card' ? fiveCardEvaluation : holdemEvaluatedHand;

  useEffect(() => {
    if (!evaluatedHand) return;
    setForm(prev => ({ ...prev, hand_rank: toDbHandRank(evaluatedHand.rankName), hand_description: evaluatedHand.description }));
  }, [evaluatedHand]);

  const promoSettings = useMemo(() => (activePromo?.settings && typeof activePromo.settings === 'object' ? activePromo.settings : {}), [activePromo]);
  const basePrize = Number(activePromo?.prize_value || 0);
  const currentRollover = Number(promoSettings.current_rollover || 0);
  const activePrizePool = basePrize + currentRollover;
  const rolloverStep = Number(promoSettings.rollover_amount || basePrize || 100);
  const countdown = useMemo(() => (activePromo && now ? computeIntervalCountdown(activePromo, now, venueTimeZone) : null), [activePromo, now, venueTimeZone]);

  const openForm = () => {
    setPickerMode('five_card'); setFiveCards([]); setHoleCards([]); setBoardCards([]); setPickTarget('hole');
    setForm({
      ...EMPTY_FORM,
      prize_amount: canSupervise && activePrizePool > 0 ? String(activePrizePool) : '',
      auto_verify: canDo(staffRole, 'highhand.auto_verify'),
    });
    setShowForm(true);
  };

  const closeForm = () => {
    setShowForm(false); setFiveCards([]); setHoleCards([]); setBoardCards([]);
    setForm({ ...EMPTY_FORM, auto_verify: canDo(staffRole, 'highhand.auto_verify') });
  };

  const handleSelectSeatedPlayer = (player) => setForm((prev) => ({
    ...prev, player_name: player.display_name || '', member_id: player.member_id || player.id || null,
    player_id: player.user_id || null, selected_seat_number: player.seat_number ?? null,
    selected_excluded: Boolean(player.excluded), selected_unlinked: !player.linked,
  }));

  const handlePickCard = (cardCode) => {
    if (holeCards.includes(cardCode) || boardCards.includes(cardCode)) return;
    if (pickTarget === 'hole') {
      if (holeCards.length >= 2) return;
      const next = [...holeCards, cardCode];
      setHoleCards(next); if (next.length >= 2) setPickTarget('board');
    } else if (boardCards.length < 5) { setBoardCards([...boardCards, cardCode]); }
  };

  const triggerHighHandTvTakeover = async ({ headline, subtext, amount }) => {
    const tvRes = await commanderFetch('/api/commander/displays/takeover', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venue_id: venueId, action: 'trigger', kind: 'high_hand',
        headline: String(headline || 'New High Hand Leader').slice(0, 120),
        subtext: String(subtext || '').slice(0, 240), amount: amount || '', duration_seconds: 20,
      }),
    });
    const tvJson = await readJson(tvRes);
    if (!tvRes.ok || !tvJson?.success) return { ok: false, error: extractError(tvJson, `TV Takeover Failed (${tvRes.status})`) };
    broadcastChange('displays');
    return { ok: true };
  };

  const submitHighHandEntry = async ({ publishToAllTvs = false } = {}) => {
    if (!form.player_name.trim() || (!form.hand_rank && !evaluatedHand) || form.selected_excluded) return;
    setSubmitting(true);
    if (publishToAllTvs) setPublishingTv(true);
    const rankScore = evaluatedHand ? evaluatedHand.exactScore : (RANK_SCORES[form.hand_rank] || 0);
    const descriptionText = evaluatedHand
      ? `${evaluatedHand.rankName} - ${form.hand_description.trim() || evaluatedHand.description}`
      : `${form.hand_rank}${form.hand_description.trim() ? `, ${form.hand_description.trim()}` : ''}`;
    const resolvedHandCards = pickerMode === 'five_card' ? (fiveCards.length > 0 ? fiveCards.slice(0, 2) : null) : (holeCards.length > 0 ? holeCards : null);
    const resolvedBoardCards = pickerMode === 'five_card' ? (fiveCards.length > 2 ? fiveCards.slice(2, 5) : null) : (boardCards.length > 0 ? boardCards : null);
    const parsedPrize = form.prize_amount !== '' ? parseFloat(form.prize_amount) : null;
    const idempotencyKey = makeIdempotencyKey();
    const bodyPayload = {
      venue_id: venueId, promotion_id: activePromo?.id || null,
      player_name: form.player_name.trim(), member_id: form.member_id || null, player_id: form.player_id || null,
      hand_description: descriptionText, hand_rank: rankScore, hand_cards: resolvedHandCards, board_cards: resolvedBoardCards,
      table_number: form.table_number ? parseInt(form.table_number, 10) : null,
      prize_amount: canSupervise && Number.isFinite(parsedPrize) ? parsedPrize : null,
      auto_verify: canSupervise && (publishToAllTvs ? true : Boolean(form.auto_verify)),
      photo_data_url: form.photo_data_url?.trim() || undefined,
    };
    try {
      const res = await commanderFetch('/api/commander/high-hands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(bodyPayload),
      });
      const json = await readJson(res);
      if (!res.ok) { setMessage({ type: 'error', text: extractError(json, `Request Failed (${res.status})`) }); return; }
      const created = json?.high_hand || apiData(json).high_hand;
      if (!created) { setMessage({ type: 'error', text: extractError(json, 'Failed To Record High Hand') }); return; }

      if (publishToAllTvs) {
        const tablePart = form.table_number ? ` · Table ${form.table_number}` : '';
        const cardsList = pickerMode === 'five_card' ? fiveCards : [...holeCards, ...boardCards];
        const cardsPart = cardsList.length > 0 ? ` · ${cardsList.join(' ')}` : '';
        const prizeFormatted = Number.isFinite(parsedPrize) && parsedPrize > 0 ? `$${parsedPrize.toLocaleString('en-US')}` : (activePrizePool > 0 ? `$${activePrizePool.toLocaleString('en-US')}` : '');
        const tvResult = await triggerHighHandTvTakeover({ headline: `New High Hand: ${descriptionText}`, subtext: `${form.player_name.trim()}${tablePart}${cardsPart}`, amount: prizeFormatted });
        setMessage(tvResult.ok ? { type: 'success', text: 'High Hand Verified And Published To All TVs!' } : { type: 'error', text: `High Hand Saved, But TV Takeover Failed: ${tvResult.error}` });
      } else {
        setMessage({ type: 'success', text: 'High Hand Recorded!' });
      }
      busEmit.celebration('confetti'); closeForm(); broadcastChange('settings'); fetchData();
    } catch (err) {
      if (venueId && isNetworkWriteError(err)) {
        enqueuePendingAction(venueId, {
          url: '/api/commander/high-hands',
          method: 'POST',
          body: bodyPayload,
          idempotencyKey,
          label: `Record High Hand: ${form.player_name.trim()} (${descriptionText})`,
        });
        setMessage({ type: 'error', text: 'Connection Failed. Saved Offline. Tap Retry Now Or Try Again.' });
        closeForm();
      } else {
        setMessage({ type: 'error', text: err?.message || 'Network Error' });
      }
    } finally { setSubmitting(false); setPublishingTv(false); }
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
      const tvResult = await triggerHighHandTvTakeover({ headline: `High Hand Leader: ${handLabel}`, subtext: `${playerLabel}${tablePart}${cardsPart}`, amount: prizeVal > 0 ? `$${prizeVal.toLocaleString('en-US')}` : '' });
      setMessage(tvResult.ok ? { type: 'success', text: 'Current High Hand Published To All Room TVs!' } : { type: 'error', text: tvResult.error });
    } catch (err) { setMessage({ type: 'error', text: err?.message || 'Failed To Publish To Room TVs' }); }
    finally { setPublishingTv(false); }
  };

  const handleVerify = async (id) => {
    setBusyId(id);
    try {
      const res = await commanderFetch(`/api/commander/high-hands/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': makeIdempotencyKey() },
        body: JSON.stringify({ action: 'verify' }),
      });
      const json = await readJson(res);
      if (!res.ok) { setMessage({ type: 'error', text: extractError(json, `Verify Failed (${res.status})`) }); return; }
      setMessage({ type: 'success', text: 'High Hand Verified!' });
      broadcastChange('settings'); fetchData();
    } catch (err) { setMessage({ type: 'error', text: err?.message || 'Action Failed. Please Check Your Connection And Try Again.' }); }
    finally { setBusyId(null); }
  };

  const executeDualVerifyJackpot = async (hand, { approverPin } = {}) => {
    if (!hand?.id) return;
    setBusyId(hand.id); if (approverPin) setDualCustodyBusy(true); setDualCustodyError('');
    try {
      const prizeVal = Number(hand.prize_amount || activePrizePool || 0);
      const payload = { prize_amount: prizeVal, table_number: hand.table_number ?? null, ...(approverPin ? { approver_pin: approverPin } : {}) };
      const res = await commanderFetch(`/api/commander/high-hands/${hand.id}/verify-jackpot`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const json = await readJson(res);
      if (isDualCustodyRequired(res, json)) {
        setDualCustodyChallenge({
          title: 'Dual-Verify High Hand & Celebrate On TVs', detail: `${hand.player_name || 'Winner'}${hand.table_number ? ` · Table ${hand.table_number}` : ''}`,
          amount: prizeVal, threshold: extractDualCustodyThreshold(json),
          onApprove: (pin) => executeDualVerifyJackpot(hand, { approverPin: pin }),
        });
        return;
      }
      if (!res.ok) {
        const errMsg = extractError(json, `Dual-Verify Failed (${res.status})`);
        if (approverPin) { setDualCustodyError(errMsg); return; }
        setMessage({ type: 'error', text: errMsg }); return;
      }
      setDualCustodyChallenge(null); setDualCustodyError('');
      setMessage({ type: 'success', text: 'High Hand Dual-Verified And Celebrating On Room TVs!' });
      busEmit.celebration('confetti'); broadcastChange('displays'); broadcastChange('settings'); fetchData();
    } catch (err) { setMessage({ type: 'error', text: err?.message || 'Dual-Verify Failed. Please Try Again.' }); }
    finally { setBusyId(null); setDualCustodyBusy(false); }
  };

  const handleDualVerifyJackpot = async (hand) => { const target = hand || currentHigh; if (target?.id && !busyId) await executeDualVerifyJackpot(target); };

  const executePayHand = async (hand, payoutAmt, { idempotencyKey, approverPin, idOverride, w9Resolution } = {}) => {
    const payUrl = `/api/commander/high-hands/${hand.id}`;
    const existingPending = venueId
      ? listPendingActions(venueId).find(
        (item) => item.url === payUrl && item.method === 'PUT' && item.body?.action === 'pay'
      )
      : null;
    const key = idempotencyKey || existingPending?.idempotencyKey || makeIdempotencyKey();
    const handWho = hand.player_name || hand.profiles?.display_name || 'Winner';
    setBusyId(hand.id);
    if (approverPin) setDualCustodyBusy(true);
    setDualCustodyError('');
    const payload = { action: 'pay', prize_amount: payoutAmt > 0 ? payoutAmt : undefined, promotion_id: hand.promotion_id || activePromo?.id || null, ...idOverridePayload(idOverride), ...w9GatePayload(w9Resolution) };
    if (approverPin) payload.approver_pin = approverPin;
    try {
      const res = await commanderFetch(payUrl, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(payload),
      });
      const json = await readJson(res);
      if (idStop.ask(json, { detail: `Pay ${handWho} ($${payoutAmt.toLocaleString()})`, retry: (ov) => executePayHand(hand, payoutAmt, { idempotencyKey: key, approverPin, idOverride: ov, w9Resolution }) })) return;
      if (w9Gate.ask(json, { detail: `Pay ${handWho} ($${payoutAmt.toLocaleString()})`, recipientName: handWho, retry: (w9) => executePayHand(hand, payoutAmt, { idempotencyKey: key, approverPin, idOverride, w9Resolution: w9 }) })) return;
      if (isDualCustodyRequired(res, json)) {
        setDualCustodyChallenge({
          title: 'Approve High Hand Payout', detail: `Pay ${handWho} ($${payoutAmt.toLocaleString()})`,
          amount: payoutAmt, threshold: extractDualCustodyThreshold(json),
          onApprove: (pin) => executePayHand(hand, payoutAmt, { idempotencyKey: key, approverPin: pin, idOverride, w9Resolution }),
        });
        return;
      }
      if (!res.ok) {
        const errMsg = extractError(json, `Payout Failed (${res.status})`);
        if (approverPin) { setDualCustodyError(errMsg); return; }
        if (w9Gate.active && w9Resolution) { w9Gate.fail(errMsg); return; }
        if (idOverride) { idStop.fail(errMsg); return; }
        setMessage({ type: 'error', text: errMsg }); return;
      }
      if (venueId && existingPending) {
        removePendingAction(venueId, existingPending.id);
      }
      setDualCustodyChallenge(null); setDualCustodyError(''); idStop.close(); w9Gate.close();
      setMessage({ type: 'success', text: 'Payout Logged Successfully!' });
      broadcastChange('settings'); fetchData();
    } catch (err) {
      if (venueId && !approverPin && !idOverride && !w9Resolution && isNetworkWriteError(err)) {
        enqueuePendingAction(venueId, { url: payUrl, method: 'PUT', body: payload, idempotencyKey: key, label: `Pay High Hand: ${handWho}${payoutAmt > 0 ? ` ($${payoutAmt.toLocaleString()})` : ''}` });
        setMessage({ type: 'error', text: 'Connection Failed. Saved Offline. Tap Retry Now Or Try Again.' });
      } else { setMessage({ type: 'error', text: err?.message || 'Payout Failed. Please Try Again.' }); }
    } finally { setBusyId(null); setDualCustodyBusy(false); }
  };

  const handlePay = async (hand) => {
    const payoutAmt = Number(hand.prize_amount || activePrizePool || 0);
    const ok = await requestConfirm({
      title: 'Mark High Hand Paid',
      message: `Mark ${hand.player_name || 'Winner'} As Paid${payoutAmt > 0 ? ` ($${payoutAmt.toLocaleString()})` : ''}?${payoutAmt >= w2gThresholdFor() ? ` W-2G Tax Form Required ($${w2gThresholdFor().toLocaleString()}+).` : ''}`,
      confirmLabel: 'Mark Paid',
    });
    if (!ok) return;
    await executePayHand(hand, payoutAmt);
  };

  const handleVoid = async (hand) => {
    const ok = await requestConfirm({
      title: 'Void High Hand',
      message: `Void The Verified Hand For ${hand.player_name || 'This Player'}? It Comes Off The Board And Every TV. A Voided Hand Cannot Be Paid Or Verified Again.`,
      confirmLabel: 'Void Hand', destructive: true,
    });
    if (!ok) return;
    setBusyId(hand.id);
    try {
      const res = await commanderFetch(`/api/commander/high-hands/${hand.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': makeIdempotencyKey() },
        body: JSON.stringify({ action: 'void' }),
      });
      const json = await readJson(res);
      if (!res.ok) { setMessage({ type: 'error', text: extractError(json, `Void Failed (${res.status})`) }); return; }
      setMessage({ type: 'success', text: 'High Hand Voided' });
      broadcastChange('settings'); fetchData();
    } catch (err) { setMessage({ type: 'error', text: err?.message || 'Action Failed. Please Check Your Connection And Try Again.' }); }
    finally { setBusyId(null); }
  };

  const handleDelete = async (id) => {
    const ok = await requestConfirm({ title: 'Delete High Hand', message: 'Delete This Unverified High Hand Entry?', confirmLabel: 'Delete', destructive: true });
    if (!ok) return;
    setBusyId(id);
    try {
      const res = await commanderFetch(`/api/commander/high-hands/${id}`, { method: 'DELETE' });
      const json = await readJson(res);
      if (!res.ok) { setMessage({ type: 'error', text: extractError(json, `Delete Failed (${res.status})`) }); return; }
      setMessage({ type: 'success', text: 'High Hand Deleted' });
      broadcastChange('settings'); fetchData();
    } catch (err) { setMessage({ type: 'error', text: err?.message || 'Action Failed. Please Check Your Connection And Try Again.' }); }
    finally { setBusyId(null); }
  };

  const executeClosePeriodAward = async (awardAmount, { idempotencyKey, approverPin, idOverride, w9Resolution } = {}) => {
    if (!activePromo || !currentHigh) return;
    const key = idempotencyKey || makeIdempotencyKey();
    const leaderWho = currentHigh.player_name || currentHigh.profiles?.display_name || 'Current Leader';
    setPeriodBusy(true); if (approverPin) setDualCustodyBusy(true); setDualCustodyError('');
    try {
      const payload = { action: 'pay', prize_amount: awardAmount > 0 ? awardAmount : undefined, promotion_id: activePromo.id, close_period: true, ...idOverridePayload(idOverride), ...w9GatePayload(w9Resolution) };
      if (approverPin) payload.approver_pin = approverPin;
      const payRes = await commanderFetch(`/api/commander/high-hands/${currentHigh.id}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(payload),
      });
      const payJson = await readJson(payRes);
      if (idStop.ask(payJson, { detail: `Award $${awardAmount.toLocaleString()} To ${leaderWho}`, retry: (ov) => executeClosePeriodAward(awardAmount, { idempotencyKey: key, approverPin, idOverride: ov, w9Resolution }) })) return;
      if (w9Gate.ask(payJson, { detail: `Award $${awardAmount.toLocaleString()} To ${leaderWho}`, recipientName: leaderWho, retry: (w9) => executeClosePeriodAward(awardAmount, { idempotencyKey: key, approverPin, idOverride, w9Resolution: w9 }) })) return;
      if (isDualCustodyRequired(payRes, payJson)) {
        setDualCustodyChallenge({
          title: 'Approve Period High Hand Payout', detail: `Award $${awardAmount.toLocaleString()} To ${leaderWho}`,
          amount: awardAmount, threshold: extractDualCustodyThreshold(payJson),
          onApprove: (pin) => executeClosePeriodAward(awardAmount, { idempotencyKey: key, approverPin: pin, idOverride, w9Resolution }),
        });
        return;
      }
      if (!payRes.ok) {
        const errMsg = extractError(payJson, `Award Failed (${payRes.status})`);
        if (approverPin) { setDualCustodyError(errMsg); return; }
        if (w9Gate.active && w9Resolution) { w9Gate.fail(errMsg); return; }
        if (idOverride) { idStop.fail(errMsg); return; }
        setMessage({ type: 'error', text: errMsg }); return;
      }
      setDualCustodyChallenge(null); setDualCustodyError(''); idStop.close(); w9Gate.close();
      const closedAt = new Date().toISOString();
      const promoRes = await commanderFetch(`/api/commander/promotions/${activePromo.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(activePromo.updated_at ? { expected_updated_at: activePromo.updated_at } : {}), settings: { ...promoSettings, current_rollover: 0, last_period_closed_at: closedAt, period_started_at: closedAt } }),
      });
      if (!promoRes.ok) {
        const pj = await readJson(promoRes);
        setMessage({ type: 'error', text: isConcurrentModificationResponse(promoRes, pj) ? concurrentModificationMessage('High Hand Period') : extractError(pj, 'Winner Paid, But Failed To Reset Period Cutoff') });
        broadcastChange('settings'); fetchData(); return;
      }
      setMessage({ type: 'success', text: `Period Closed! Awarded $${awardAmount.toLocaleString()} To ${currentHigh.player_name || 'Winner'}.` });
      busEmit.celebration('confetti'); broadcastChange('settings'); fetchData();
    } catch (err) { setMessage({ type: 'error', text: err?.message || 'Failed To Close Period' }); }
    finally { setPeriodBusy(false); setDualCustodyBusy(false); }
  };

  const handleClosePeriodAward = async () => {
    if (!activePromo) return;
    if (periodWinner) {
      const ok = await requestConfirm({ title: 'Close Period', message: `${periodWinner.player_name || 'The Winner'} Was Already Paid For This Period. Close It And Start The Next Interval?`, confirmLabel: 'Close Period' });
      if (!ok) return;
      setPeriodBusy(true);
      try {
        const closedAt = new Date().toISOString();
        const promoRes = await commanderFetch(`/api/commander/promotions/${activePromo.id}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...(activePromo.updated_at ? { expected_updated_at: activePromo.updated_at } : {}), settings: { ...promoSettings, current_rollover: 0, last_period_closed_at: closedAt, period_started_at: closedAt } }),
        });
        if (!promoRes.ok) {
          const pj = await readJson(promoRes);
          setMessage({ type: 'error', text: isConcurrentModificationResponse(promoRes, pj) ? concurrentModificationMessage('High Hand Period') : extractError(pj, 'Failed To Close Period') });
          if (isConcurrentModificationResponse(promoRes, pj)) fetchData();
          return;
        }
        setMessage({ type: 'success', text: 'Period Closed. No Second Payout Was Made.' });
        broadcastChange('settings'); fetchData();
      } catch (err) { setMessage({ type: 'error', text: err?.message || 'Failed To Close Period' }); }
      finally { setPeriodBusy(false); }
      return;
    }
    if (!currentHigh) return;
    const awardAmount = activePrizePool > 0 ? activePrizePool : Number(currentHigh.prize_amount || 0);
    const ok = await requestConfirm({ title: 'Close Period And Award Winner', message: `Award $${awardAmount.toLocaleString()} To ${currentHigh.player_name || 'Current Leader'} And Reset Interval?`, confirmLabel: 'Award Winner' });
    if (!ok) return;
    await executeClosePeriodAward(awardAmount, { idempotencyKey: makeIdempotencyKey() });
  };

  const handleRolloverPeriod = async () => {
    if (!activePromo) return;
    const nextRollover = currentRollover + rolloverStep;
    const ok = await requestConfirm({ title: 'Rollover High Hand Prize', message: `No Qualifying Hand This Interval? Add $${rolloverStep.toLocaleString()} To Next Period (New Pool: $${(basePrize + nextRollover).toLocaleString()}).`, confirmLabel: 'Rollover Prize' });
    if (!ok) return;
    setPeriodBusy(true);
    try {
      const res = await commanderFetch(`/api/commander/promotions/${activePromo.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(activePromo.updated_at ? { expected_updated_at: activePromo.updated_at } : {}), settings: { ...promoSettings, current_rollover: nextRollover, last_rollover_at: new Date().toISOString() } }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        setMessage({ type: 'error', text: isConcurrentModificationResponse(res, json) ? concurrentModificationMessage('High Hand Period') : extractError(json, `Rollover Failed (${res.status})`) });
        if (isConcurrentModificationResponse(res, json)) fetchData();
        return;
      }
      setMessage({ type: 'success', text: `Prize Rolled Over! New Pool: $${(basePrize + nextRollover).toLocaleString()}` });
      broadcastChange('settings'); fetchData();
    } catch (err) { setMessage({ type: 'error', text: err?.message || 'Failed To Rollover Prize' }); }
    finally { setPeriodBusy(false); }
  };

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

  const activeDateKey = selectedDate || today;
  const todayHands = useMemo(() => {
    if (!activeDateKey) return [];
    return filteredHands.filter(h => h.created_at && businessDateKey(new Date(h.created_at), venueTimeZone) === activeDateKey);
  }, [filteredHands, activeDateKey, venueTimeZone]);
  const previousHands = useMemo(() => {
    if (!activeDateKey || selectedDate) return [];
    return filteredHands.filter(h => h.created_at && businessDateKey(new Date(h.created_at), venueTimeZone) !== activeDateKey);
  }, [filteredHands, activeDateKey, selectedDate, venueTimeZone]);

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
        h.table_number || '', h.prize_amount || 0, h.verified_at ? 'Yes' : 'No', h.is_paid ? 'Yes' : 'No',
        Number(h.prize_amount || 0) >= w2gThresholdFor(h.paid_at || h.created_at) ? 'Required' : 'No',
      ]),
    });
  };

  const pickedSet = useMemo(() => new Set([...holeCards, ...boardCards]), [holeCards, boardCards]);
  const currentHole = normalizeCardsList(currentHigh?.hand_cards || currentHigh?.cards);
  const currentBoard = normalizeCardsList(currentHigh?.board_cards);

  const panelCtx = {
    activePromo, countdown, activePrizePool, currentRollover, currentHigh, periodWinner, handleClosePeriodAward,
    periodBusy, canPayOut, handleRolloverPeriod, periodState, currentHole, currentBoard, fourColorDeck,
    handleBlastCurrentHighToTvs, handleDualVerifyJackpot, publishingTv, canPublishTv, searchQuery, setSearchQuery, selectedDate, setSelectedDate,
    todayHands, previousHands, venueTimeZone, busyId, setLightboxPhoto, canSupervise, handleVerify, handlePay, venueName,
    handleVoid, handleDelete, showForm, closeForm, venueId, form, setForm, pickerMode, setPickerMode, fiveCards,
    setFiveCards, setFourColorDeck, submitting, pickTarget, setPickTarget, holeCards, setHoleCards, boardCards,
    setBoardCards, requireBothHole, setRequireBothHole, evaluatedHand, pickedSet, handlePickCard, message, handleSubmit,
    handlePublishToAllTvs, handleSelectSeatedPlayer,
  };

  return (
    <CommanderLayout title="High Hands" backHref="/commander/dashboard?card=displays">
      <SEOHead title="Commander - High Hands" description="Club Commander Poker Room Management Tool." noindex={true} />
      <CobaltWorkspace section="displays" className={cobaltStyles.workspace}>
        <PageBar title="High Hands" summary="Record A Hand, Verify It, And Review The Current Period Before Paying A Winner." status={`${todayHands.length} Today`} className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5">
          {venueId && <AutomationPauseBanner venueId={venueId} staff={staffRole} onNotify={setMessage} />}
          <a href="/commander/displays/promotions?preview=1&screen=high_hand" aria-label="Preview High Hand Display" target="_blank" rel="noopener noreferrer" className="px-3 min-h-[44px] rounded-lg bg-[#132A42] border border-[#445E77] text-[#BDD0E2] text-sm font-medium flex items-center gap-1.5 hover:text-white ml-auto">
            <Tv className="w-4 h-4 text-[#F2F7FF]" /><span className="hidden sm:inline">TV Display</span>
          </a>
          <SatinButton variant="secondary" size="sm" onClick={exportCsv} disabled={filteredHands.length === 0} title={filteredHands.length === 0 ? 'No Hands To Export' : undefined} className="px-3 min-h-[44px] text-sm font-medium flex items-center gap-1.5" aria-label="Export CSV">
            <Download className="w-4 h-4 text-[#F2F7FF]" /><span className="hidden sm:inline">Export CSV</span>
          </SatinButton>
          <SatinButton onClick={() => fetchData()} className="min-w-[44px] min-h-[44px] flex items-center justify-center" aria-label="Refresh High Hands">
            <RefreshCw className="w-5 h-5 text-[#BDD0E2]" />
          </SatinButton>
          <SatinButton variant="primary" size="sm" onClick={openForm} className="px-3.5 min-h-[44px] text-sm font-semibold flex items-center gap-1.5">
            <Plus className="w-4 h-4" /> Record Hand
          </SatinButton>
        </PageBar>

        {message && (
          <div className={`mx-4 mt-3 px-4 py-2.5 rounded-xl text-sm font-medium border ${message.type === 'success' ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]' : 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'}`}>
            {message.text}
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" /></div>
        ) : (
          <div className={`${cobaltStyles.content} space-y-4`}>
            {venueId && <PendingSyncBanner venueId={venueId} onSynced={() => fetchData()} onNotify={setMessage} />}
            {loadError && <LoadError message={loadError} onRetry={() => fetchData()} />}

            <CobaltMetrics items={[{ label: 'Hands Today', value: loadError ? 'Unavailable' : todayHands.length, icon: Trophy },
              { label: 'Current Period Prize', value: loadError ? 'Unavailable' : `$${activePrizePool.toLocaleString('en-US')}`, icon: Coins },
              { label: 'Current Rollover', value: loadError ? 'Unavailable' : `$${currentRollover.toLocaleString('en-US')}`, icon: RotateCw }]} />
            {currentHigh && <div className="flex justify-end"><SatinButton type="button" variant="secondary" size="sm" data-testid="open-high-hand-signed-pass-btn" onClick={() => setPromoPassHand(currentHigh)}>Open Signed Verification Pass QR</SatinButton></div>}
            <HighHandsLiveBoard ctx={panelCtx} />
            <HighHandsHistoryPanel ctx={panelCtx} />

            <div className="bg-[#0A1829] border border-[#2A4560] rounded-2xl overflow-hidden">
              <button type="button" onClick={() => setShowLedger(prev => !prev)} aria-expanded={showLedger} className="w-full min-h-[52px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[#132A42]/60 transition-colors">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-[#1054AE]/15 border border-[#1054AE]/40 flex items-center justify-center shrink-0">
                    <Vault className="w-5 h-5 text-[#F2F7FF]" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-[#F2F7FF]">Promo &amp; BBJ Pool Ledger</h3>
                    <p className="text-xs text-[#9FB3C8]">Track Bad Beat, Backup Seed, High Hand, And Splash Pot Reserves</p>
                  </div>
                </div>
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] shrink-0">
                  {showLedger ? 'Hide Ledger' : 'Open Ledger'}
                  {showLedger ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                </span>
              </button>
              {showLedger && venueId && (
                <div className="border-t border-[#2A4560] p-4"><JackpotPoolLedgerPanel venueId={venueId} staffRole={staffRole} /></div>
              )}
            </div>
            {venueId && <PromoEscrowLedgerPanel venueId={venueId} onNotify={setMessage} />}
          </div>
        )}

        {showForm && <HighHandsPayoutModal ctx={panelCtx} />}
      </CobaltWorkspace>

      {idStop.modal}
      {w9Gate.modal}
      {dualCustodyChallenge && <PromoDualCustodyModal open={Boolean(dualCustodyChallenge)} title={dualCustodyChallenge.title} detail={dualCustodyChallenge.detail} amount={dualCustodyChallenge.amount} threshold={dualCustodyChallenge.threshold} busy={dualCustodyBusy} error={dualCustodyError} onSubmitPin={(pin) => dualCustodyChallenge.onApprove?.(pin)} onCancel={() => { setDualCustodyChallenge(null); setDualCustodyError(''); }} />}
      {lightboxPhoto && <FeltPhotoLightboxModal open={Boolean(lightboxPhoto)} photoUrl={lightboxPhoto.url} title={lightboxPhoto.title} subtitle={lightboxPhoto.subtitle} onClose={() => setLightboxPhoto(null)} />}
      {promoPassHand && <SignedPromoPassModal open={Boolean(promoPassHand)} onClose={() => setPromoPassHand(null)} title="Signed High-Hand Verification Pass" playerName={promoPassHand.player_name} handLabel={promoPassHand.hand_description || promoPassHand.hand_rank || ''} tableNumber={promoPassHand.table_number} seatNumber={promoPassHand.seat_number} prizeAmount={promoPassHand.prize_amount || activePrizePool} supervisorBadge={promoPassHand.verified_by_name || promoPassHand.verified_by || ''} verifyUrl={promoPassHand.verification_url || promoPassHand.receipt_verification?.url || promoPassHand.verify_url || ''} verifyQrDataUrl={promoPassHand.verification_qr_data_url || promoPassHand.receipt_verification?.verification_qr_data_url || ''} recordId={promoPassHand.id} />}
      <ConfirmDialog />
    </CommanderLayout>
  );
}
