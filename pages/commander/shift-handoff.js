import CobaltWorkspace, { CobaltMetrics, CobaltSection } from '../../src/components/commander/shared/CobaltWorkspace';
/**
 * Shift Handoff
 * /commander/shift-handoff
 * Outgoing floor passes live room context, cage counts, active promos, and open issues to incoming shift
 * with verified 4-digit PIN counter-signature on Acknowledge.
 */
import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  FileText,
  ListChecks,
  Loader2,
  RefreshCw,
  Send,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { PIN_PAD_KEYS, usePinPadKeys } from '../../src/lib/commander/usePinPadKeys';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import PageBar from '../../src/components/commander/shared/PageBar';
import useClientNow, { formatClientDateTime } from '../../src/hooks/useClientNow';
import useVisibilityPolling from '../../src/hooks/useVisibilityPolling';
import { apiData, apiError, apiFailed, asArray, asObject, asNumber, readJson } from '../../src/lib/commander/apiShape';
import FloorAttention from '../../src/components/commander/floor/FloorAttention';
import { currentClubOfflineActions, OFFLINE_QUEUE_EVENT } from '../../src/lib/commander/offlineQueue';
import { useConfirmationClub, CLUB_CHANGED } from '../../src/lib/commander/clubConfirmation';
import { SUBSCRIPTION_UPDATED_EVENT } from '../../src/lib/commander/routeGate';
import LostAnswerNotice, { useLostAnswer } from '../../src/components/commander/shared/LostAnswer';
import { createMoneyAttempts } from '../../src/lib/commander/moneyAttempt';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinDialog, SatinPanel } from '../../src/components/commander/shared/Satin';
import ShiftHandoffCageSummary from '../../src/components/commander/shift-handoff/ShiftHandoffCageSummary';
import ShiftHandoffCreateSection, { ShiftHandoffLiveRoomPreview } from '../../src/components/commander/shift-handoff/ShiftHandoffCreateSection';
import ShiftHandoffHistoryList from '../../src/components/commander/shift-handoff/ShiftHandoffHistoryList';
import {
  ShiftHandoffSeparationNotice,
  ShiftHandoffWebAuthnSignButton,
} from '../../src/components/commander/security/ShiftHandoffSeparationBadges';
import {
  buildShiftHandoffPrintHtml,
  describePausedTournamentStatus,
  extractErrorMessage,
  formatHandoffTime,
  formatSignedMinutes,
  formatSignedMoney,
  outstandingItems,
  savedItems,
} from '../../src/components/commander/shift-handoff/shiftHandoffUtils';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
const ShiftHardwareScanSummaryCard = dynamic(
  () => import('../../src/components/commander/shared/ShiftHardwareScanSummaryCard'),
  { ssr: false }
);
const EmergencyFloorPacketModal = dynamic(
  () => import('../../src/components/commander/shared/EmergencyFloorPacketModal'),
  { ssr: false }
);
const RoomIntegritySelfAuditPanel = dynamic(
  () => import('../../src/components/commander/shared/RoomIntegritySelfAuditPanel'),
  { ssr: false }
);
const ShiftSafetyCustodyChecklist = dynamic(
  () => import('../../src/components/commander/shift-handoff/ShiftSafetyCustodyChecklist'),
  { ssr: false }
);
const ShiftHandoverPanel = dynamic(
  () => import('../../src/components/commander/floor/ShiftHandoverPanel'),
  { ssr: false }
);

export default function ShiftHandoff() {
  const [now, setNow] = useClientNow();
  const router = useRouter();
  useEffect(() => { busEmit.sessionStart('commander-shift-handoff'); }, []);

  const club = useConfirmationClub();
  const [devicePending, setDevicePending] = useState(null);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      const actions = await currentClubOfflineActions();
      if (active) setDevicePending(actions.filter((row) => row.outcome === 'Pending').length);
    };
    refresh();
    window.addEventListener(OFFLINE_QUEUE_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      active = false;
      window.removeEventListener(OFFLINE_QUEUE_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  const [staff, setStaff] = useState(null);
  const [tier, setTier] = useState('club');
  const [mode, setMode] = useState('menu');
  const [handoffs, setHandoffs] = useState([]);
  const [livePreview, setLivePreview] = useState(null);
  const [cardTimeAdjustments, setCardTimeAdjustments] = useState(null);
  const [staffRoster, setStaffRoster] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [acknowledgingId, setAcknowledgingId] = useState(null);
  const [toast, setToast] = useState(null);
  const [expandedId, setExpandedId] = useState(null);

  const [historyFilter, setHistoryFilter] = useState('all');
  const [historySearch, setHistorySearch] = useState('');

  const [notes, setNotes] = useState('');
  const [issues, setIssues] = useState('');
  const [vipAlerts, setVipAlerts] = useState('');
  const [pendingActions, setPendingActions] = useState('');
  const [selectedIncomingId, setSelectedIncomingId] = useState('');
  const [customIncomingName, setCustomIncomingName] = useState('');
  const [cashDrawerCount, setCashDrawerCount] = useState('');
  const [chipRackCount, setChipRackCount] = useState('');

  const [ackModalHandoff, setAckModalHandoff] = useState(null);
  const [ackPin, setAckPin] = useState('');
  const [ackPinError, setAckPinError] = useState('');

  // The key of a press is the id of the handoff it files, kept until its answer is known.
  // On a clock 24 times slower: four hours, not ten minutes, so a slow retry is still the
  // same handoff and the same words on the next shift are a new one.
  const attempts = useRef(null);
  if (!attempts.current) attempts.current = createMoneyAttempts(() => crypto.randomUUID(), () => Date.now() / 24);
  const lostFiling = useLostAnswer();
  const lostSigning = useLostAnswer();
  const { ask: askSigning, clear: clearSigning } = lostSigning;
  const attemptUrl = (id) => `/api/commander/shift-handoff?venue_id=${encodeURIComponent(staff.venue_id)}&attempt_key=${encodeURIComponent(id)}`;

  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const syncTier = useCallback((expectedVenueId) => {
    try {
      const subscription = JSON.parse(localStorage.getItem('commander_subscription') || '{}') || {};
      const matches = !expectedVenueId || !subscription.venue_id || String(subscription.venue_id) === String(expectedVenueId);
      setTier(matches && subscription.tier ? subscription.tier : 'club');
    } catch { setTier('club'); }
  }, []);

  useIsomorphicLayoutEffect(() => {
    const stored = getStaffSession();
    if (!stored) {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
      return undefined;
    }
    try {
      const s = JSON.parse(stored);
      if (!s.venue_id) {
        router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
        return undefined;
      }
      syncTier(s.venue_id);
      setStaff(s);
    } catch {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
    return undefined;
  }, [router, syncTier]);

  useEffect(() => {
    const onSubChange = (e) => {
      if (e?.type === 'storage' && e.key !== null && e.key !== 'commander_subscription') return;
      syncTier(staff?.venue_id);
    };
    window.addEventListener('storage', onSubChange);
    window.addEventListener(SUBSCRIPTION_UPDATED_EVENT, onSubChange);
    return () => {
      window.removeEventListener('storage', onSubChange);
      window.removeEventListener(SUBSCRIPTION_UPDATED_EVENT, onSubChange);
    };
  }, [staff?.venue_id, syncTier]);

  const latestRead = useRef(0);
  const fetchHandoffs = useCallback(async (signal, silent = false) => {
    if (!staff?.venue_id) return;
    const request = ++latestRead.current;
    if (!silent) setLoading(true);
    try {
      const opts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch(
        `/api/commander/shift-handoff?venue_id=${staff.venue_id}&limit=30&include_live=1`,
        opts
      );
      const json = await readJson(res);
      if (request !== latestRead.current || signal?.aborted) return;
      if (apiFailed(res, json)) {
        setLoadError(apiError(res, json, 'Shift Handoffs'));
        return;
      }
      setLoadError('');
      const d = apiData(json);
      setHandoffs(asArray(d.handoffs));
      if (d.live_preview && typeof d.live_preview === 'object') {
        setLivePreview(d.live_preview);
      }
      const nextCardTime = d.live_preview?.card_time_adjustments || d.card_time_adjustments || null;
      setCardTimeAdjustments(nextCardTime && typeof nextCardTime === 'object' ? nextCardTime : null);
      if (Array.isArray(d.staff_roster)) {
        setStaffRoster(d.staff_roster);
      }
    } catch (err) {
      if (request !== latestRead.current || err?.name === 'AbortError') return;
      console.warn('[ShiftHandoff] Fetch error:', err);
      setLoadError('Could Not Load Shift Handoffs');
    } finally {
      if (request === latestRead.current) setLoading(false);
    }
  }, [staff]);

  useEffect(() => {
    if (!staff?.venue_id) return undefined;
    const ctrl = new AbortController();
    fetchHandoffs(ctrl.signal);
    return () => ctrl.abort();
  }, [staff, fetchHandoffs]);

  useCommanderSync(staff?.venue_id || '', () => fetchHandoffs(undefined, true), {
    entities: ['staff', 'cashier', 'tables', 'tournaments', 'floor_calls', 'settings'],
  });
  useVisibilityPolling(() => { fetchHandoffs(undefined, true); }, 30000, { enabled: Boolean(staff?.venue_id) });
  useVisibilityPolling(() => setNow(new Date()), 30000);

  const liveCage = asObject(livePreview?.cage_summary);
  const liveCardTime = cardTimeAdjustments || livePreview?.card_time_adjustments || null;
  const expectedDrawer = asNumber(liveCage.expected_cash_drawer, 0);
  const parsedCashCount = cashDrawerCount.trim() === '' ? null : Number(cashDrawerCount);
  const hasCashCount = parsedCashCount !== null && Number.isFinite(parsedCashCount);
  const liveCashVariance = hasCashCount ? Math.round((parsedCashCount - expectedDrawer) * 100) / 100 : null;

  const handleCopyLiveIssues = () => {
    const lines = outstandingItems(livePreview?.open_incidents, livePreview?.pending_floor_calls);
    const tvFleet = livePreview?.tv_fleet;
    if (tvFleet && Number(tvFleet.offline) > 0) {
      const names = asArray(tvFleet.offline_names).join(', ');
      lines.push(`[TV Fleet Offline] ${tvFleet.offline} Of ${tvFleet.total} TVs Offline${names ? ` (${names})` : ''}`);
    }
    if (tvFleet && Number(tvFleet.degraded) > 0) {
      const names = asArray(tvFleet.degraded_names).join(', ');
      lines.push(`[TV Fleet Degraded] ${tvFleet.degraded} TVs Degraded${Number(tvFleet.hdmi_off) > 0 ? ` (${tvFleet.hdmi_off} HDMI Off)` : ''}${names ? ` (${names})` : ''}`);
    }
    for (const pt of asArray(livePreview?.paused_tournaments)) {
      lines.push(`[Paused Tournament] ${pt.name || 'Tournament'}: ${describePausedTournamentStatus(pt)} (${pt.pause_reason || 'No Reason Recorded'}, ${asNumber(pt.paused_minutes, 0)}m)`);
    }
    if (lines.length === 0) {
      setToast({ type: 'error', msg: 'No Open Incidents Or Floor Calls To Copy' });
      return;
    }
    const combined = [issues.trim(), ...lines].filter(Boolean).join('\n');
    if (combined.length > 4000) {
      setToast({ type: 'error', msg: 'Too Many Items To Copy. The Full List Is Saved With The Handoff.' });
      return;
    }
    setIssues(combined);
    setToast({ type: 'success', msg: `Copied ${lines.length} Open Item(s) Into Active Issues` });
  };

  const handleSubmit = async () => {
    if (!club.current()) { setToast({ type: 'error', msg: CLUB_CHANGED }); return; }
    if (submitting) return;
    if (!notes.trim() && !issues.trim()) {
      setToast({ type: 'error', msg: 'Add Notes Or Issues Before Submitting' });
      return;
    }
    setSubmitting(true);
    lostFiling.clear();
    let key = null;
    const filed = () => {
      setToast({ type: 'success', msg: 'Shift Handoff Submitted' });
      setNotes('');
      setIssues('');
      setVipAlerts('');
      setPendingActions('');
      setSelectedIncomingId('');
      setCustomIncomingName('');
      setCashDrawerCount('');
      setChipRackCount('');
      setMode('history');
      fetchHandoffs();
      broadcastChange('staff');
    };
    const answerLost = () => lostFiling.ask({
      label: 'Submit Handoff', url: attemptUrl(key),
      onRecorded: () => { attempts.current.confirm(key); filed(); },
    });
    try {
      const selectedStaff = staffRoster.find((s) => String(s.id) === String(selectedIncomingId));
      const resolvedIncomingName = selectedIncomingId === '__custom__'
        ? customIncomingName.trim()
        : (selectedStaff?.display_name || customIncomingName.trim() || null);
      const resolvedIncomingId = selectedStaff?.id || null;

      key = attempts.current.key([
        staff.venue_id, notes.trim(), issues.trim(), vipAlerts.trim(), pendingActions.trim(),
        resolvedIncomingId, resolvedIncomingName, cashDrawerCount.trim(), chipRackCount.trim(),
      ]);
      const res = await commanderFetch('/api/commander/shift-handoff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': key },
        body: JSON.stringify({
          venue_id: staff.venue_id,
          staff_name: staff.name || staff.display_name || 'Floor Staff',
          notes: notes.trim() || null,
          issues: issues.trim() || null,
          vip_alerts: vipAlerts.trim() || null,
          pending_actions: pendingActions.trim() || null,
          incoming_staff_id: resolvedIncomingId,
          incoming_staff_name: resolvedIncomingName,
          device_pending_count: devicePending,
          cash_drawer_count: hasCashCount ? parsedCashCount : null,
          chip_rack_count: chipRackCount.trim() !== '' && Number.isFinite(Number(chipRackCount))
            ? Number(chipRackCount)
            : null,
        }),
      });
      const json = await readJson(res);
      const refused = apiFailed(res, json);
      if (!attempts.current.settle(res.status, !refused, key)) { answerLost(); return; }
      if (refused) {
        setToast({ type: 'error', msg: extractErrorMessage(json, `Failed To Submit Handoff (${res.status})`) });
        return;
      }

      filed();
    } catch (err) {
      console.warn('[ShiftHandoff] Submit error:', err);
      if (key) { attempts.current.unanswered(key); answerLost(); }
      else setToast({ type: 'error', msg: 'Could Not Submit The Handoff. Please Try Again.' });
    } finally {
      setSubmitting(false);
    }
  };

  const submitAcknowledgeWithPin = useCallback(async () => {
    if (!ackModalHandoff || ackPin.length !== 4 || acknowledgingId) return;
    setAcknowledgingId(ackModalHandoff.id);
    setAckPinError('');
    clearSigning();
    const signed = (handoff) => {
      setAckModalHandoff(null);
      setAckPin('');
      setToast({ type: 'success', msg: `Handoff Acknowledged By ${handoff?.incoming_staff_name || 'Incoming Floor'}` });
      fetchHandoffs();
      broadcastChange('staff');
    };
    const answerLost = () => askSigning({
      label: 'Acknowledge Handoff', url: attemptUrl(ackModalHandoff.id),
      recorded: (found) => found.handoff?.status === 'acknowledged',
      onRecorded: (found) => signed(found.handoff),
    });
    try {
      const res = await commanderFetch('/api/commander/shift-handoff', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          handoff_id: ackModalHandoff.id,
          pin_code: ackPin,
          staff_name: staff?.name || staff?.display_name || 'Floor Staff',
        }),
      });
      const json = await readJson(res);
      if (res.status >= 500 || res.status === 408 || (res.ok && apiFailed(res, json))) { answerLost(); return; }
      if (apiFailed(res, json)) {
        const msg = extractErrorMessage(json, res.status === 409 ? 'Handoff Already Acknowledged' : 'Could Not Acknowledge Handoff');
        setAckPinError(msg);
        setToast({ type: 'error', msg });
        setAckPin('');
        if (res.status === 409) {
          setAckModalHandoff(null);
          fetchHandoffs();
        }
        return;
      }

      signed(apiData(json).handoff);
    } catch (err) {
      console.warn('[ShiftHandoff] Acknowledge error:', err);
      answerLost();
    } finally {
      setAcknowledgingId(null);
    }
  }, [ackModalHandoff, ackPin, acknowledgingId, staff, fetchHandoffs, askSigning, clearSigning]);

  usePinPadKeys({
    active: Boolean(ackModalHandoff),
    busy: Boolean(acknowledgingId),
    digits: ackPin,
    onDigits: (next) => { setAckPinError(''); setAckPin(next); },
    onSubmit: () => submitAcknowledgeWithPin(),
  });

  const closeAck = () => { clearSigning(); setAckModalHandoff(null); setAckPin(''); setAckPinError(''); };

  const handlePrintHandoff = (h) => {
    const html = buildShiftHandoffPrintHtml(h);
    const win = window.open('', '_blank', 'width=800,height=900');
    if (!win) { setToast({ type: 'error', msg: 'Pop-Up Blocked. Allow Pop-Ups To Print The Handoff.' }); return; }
    win.document.write(html);
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 250);
  };

  const handlePrintThermalZTape = async (h = null) => {
    try {
      const { buildCageZReportHtml, buildCageZReportThermalPayload, autoPrintReceipt } = await import('../../src/lib/commander/receiptTemplates');
      const cage = h ? asObject(h.cage_snapshot) : liveCage;
      const expected = asNumber(cage.expected_cash_drawer, 0);
      const actual = h
        ? (cage.cash_drawer_count != null ? Number(cage.cash_drawer_count) : expected)
        : (hasCashCount ? parsedCashCount : expected);
      const variance = h
        ? (cage.cash_variance != null ? Number(cage.cash_variance) : actual - expected)
        : (hasCashCount ? liveCashVariance : 0);
      const summary = {
        venueName: staff?.venue_name || 'Poker Room',
        shiftLabel: h ? `Shift Handoff (${formatHandoffTime(h.handoff_time || h.created_at) || 'Saved'})` : 'Active Shift Handoff',
        staffName: h?.outgoing_staff_name || staff?.display_name || staff?.name || 'Floor Staff',
        chipBuyIns: asNumber(cage.total_buy_ins, 0),
        chipCashOuts: asNumber(cage.total_cash_outs, 0),
        expectedDrawer: expected,
        counted: h ? cage.cash_drawer_count != null : hasCashCount,
        actualDrawer: actual,
        variance,
        notes: h?.notes || notes || '',
      };
      const res = await autoPrintReceipt({
        html: buildCageZReportHtml(summary),
        thermalReceipts: [buildCageZReportThermalPayload(summary)],
        title: 'Shift Cage Z-Tape',
        role: 'cage',
        receiptKind: 'z_tape',
        auditActionType: 'z_tape',
        openDrawer: false,
      });
      setToast({
        type: res?.printed ? 'success' : 'error',
        msg: res?.printed ? '80mm Cage Z-Tape Sent To Thermal Printer' : 'Could Not Print Cage Z-Tape',
      });
    } catch {
      setToast({ type: 'error', msg: 'Could Not Print Cage Z-Tape' });
    }
  };

  const pendingHandoffs = handoffs.filter((h) => h.status === 'pending');

  const filteredHandoffs = handoffs
    .filter((h) => {
      if (historyFilter === 'pending') return h.status === 'pending';
      if (historyFilter === 'acknowledged') return h.status === 'acknowledged';
      return true;
    })
    .filter((h) => {
      const q = historySearch.trim().toLowerCase();
      if (!q) return true;
      return (
        String(h.outgoing_staff_name || '').toLowerCase().includes(q) ||
        String(h.incoming_staff_name || '').toLowerCase().includes(q) ||
        String(h.notes || '').toLowerCase().includes(q) ||
        String(h.issues || '').toLowerCase().includes(q) ||
        String(h.vip_alerts || '').toLowerCase().includes(q) ||
        String(h.pending_actions || '').toLowerCase().includes(q) ||
        savedItems(h).some((line) => line.toLowerCase().includes(q))
      );
    });

  return (
    <CommanderLayout title="Shift Handoff" backHref="/commander/dashboard?card=staff">
      <CobaltWorkspace section="staff">
        <SEOHead
          title="Commander - Shift Handoff"
          description="Club Commander Poker Room Management Tool."
          noindex={true}
        />
        <div className="min-h-screen bg-[#040D18]" style={{ fontFamily: 'Inter, system-ui, sans-serif' }}>
          <PageBar
            title="Shift Handoff"
            summary="Pass Floor Context, Cage Bankroll Counts, Active Promotions, And Open Issues To The Incoming Shift, And Counter-Sign Handoffs With A 4-Digit Staff PIN."
            className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
          >
            <div className="flex items-center gap-2">
              {staff?.venue_id && (
                <EmergencyFloorPacketModal
                  venueId={staff.venue_id}
                  venueName={staff.venue_name || 'Poker Room'}
                  triggerLabel="Emergency Paper Packet"
                />
              )}
              {pendingHandoffs.length > 0 && (
                <div className="bg-[#EF4444] text-white rounded-full px-3 py-0.5 text-xs font-bold">
                  {pendingHandoffs.length} Pending
                </div>
              )}
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => fetchHandoffs()}
                aria-label="Refresh Handoffs"
                className="p-2 min-h-[44px] min-w-[44px] justify-center"
              >
                <RefreshCw size={15} />
              </SatinButton>
            </div>
          </PageBar>

          {toast && (
            <div
              className={`mx-4 mt-3 px-4 py-2.5 rounded-lg text-sm font-semibold ${
                toast.type === 'success'
                  ? 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/30'
                  : 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/30'
              }`}
            >
              {toast.msg}
            </div>
          )}

          <div className="p-4 max-w-6xl mx-auto space-y-4">
            {loadError && (
              <LoadError message={loadError} onRetry={() => fetchHandoffs()} />
            )}

            {mode !== 'create' && <LostAnswerNotice lost={lostFiling} />}

            {mode !== 'menu' && (
              <SatinButton
                variant="ghost"
                size="sm"
                onClick={() => setMode('menu')}
                className="inline-flex items-center gap-2 text-sm font-semibold"
              >
                <ArrowLeft size={16} /> Back To Menu
              </SatinButton>
            )}

            {mode === 'menu' && !loading && !loadError && (
              <CobaltMetrics
                items={[
                  { label: 'Pending Handoffs', value: pendingHandoffs.length, icon: Clock, tone: pendingHandoffs.length > 0 ? 'danger' : undefined },
                  { label: 'Recorded Handoffs', value: handoffs.length, icon: FileText },
                  { label: 'Acknowledged', value: handoffs.filter((handoff) => handoff.status === 'acknowledged').length, icon: CheckCircle2 },
                ]}
              />
            )}

            {mode === 'menu' && !loadError && (
              <ShiftHandoffCageSummary
                livePreview={livePreview}
                liveCage={liveCage}
                expectedDrawer={expectedDrawer}
                devicePending={devicePending}
                onOpenCashier={() => router.push('/commander/cashier')}
                onPrintThermalZTape={handlePrintThermalZTape}
              />
            )}

            {staff?.venue_id && !loadError && (mode === 'menu' || mode === 'create') && (
              <ShiftSafetyCustodyChecklist
                venueId={staff.venue_id}
                onAppendSummary={(summaryText) => {
                  setNotes((prev) => [prev.trim(), summaryText].filter(Boolean).join('\n\n'));
                  if (mode !== 'create') setMode('create');
                  setToast({ type: 'success', msg: 'Custody Summary Appended To Handoff Notes' });
                }}
              />
            )}

            {staff?.venue_id && !loadError && (mode === 'menu' || mode === 'create') && (
              <ShiftHandoverPanel />
            )}

            {mode === 'menu' && staff?.venue_id && !loadError && (
              <RoomIntegritySelfAuditPanel
                venueId={staff.venue_id}
                onNotify={(n) => setToast({ type: n.type || 'success', msg: n.msg || n.text || '' })}
              />
            )}

            {mode === 'menu' && <FloorAttention staff={staff} tier={tier} handoff />}

            {mode === 'menu' && (
              <CobaltSection title="Shift Desk" icon={ListChecks} data-cobalt-shift-desk="">
                {loading && (
                  <SatinPanel depth="raised" className="rounded-xl p-4 flex items-center gap-3 text-sm text-[#BDD0E2]">
                    <Loader2 size={18} className="text-[#F2F7FF] animate-spin" />
                    <span>Checking Pending Shift Handoffs...</span>
                  </SatinPanel>
                )}

                {!loading && pendingHandoffs.length > 0 && (
                  <div className="bg-[#1054AE]/10 border-2 border-[#1054AE]/40 rounded-xl p-4">
                    <div className="flex items-center gap-2 mb-3">
                      <AlertTriangle size={18} className="text-[#F2F7FF]" />
                      <span className="text-[#F2F7FF] font-bold text-sm">Incoming Handoff Waiting</span>
                    </div>
                    {pendingHandoffs.map((h) => (
                      <SatinPanel key={h.id} depth="inset" className="rounded-lg p-3 mt-2">
                        <div className="text-white font-semibold text-sm">
                          From: {h.outgoing_staff_name}
                          {h.incoming_staff_name ? ` To ${h.incoming_staff_name}` : ''}
                        </div>
                        <div className="text-[#BDD0E2] text-xs mt-0.5">{formatHandoffTime(h.handoff_time || h.created_at)}</div>
                        <div className="text-[#BDD0E2] text-xs mt-1">
                          {h.open_tables_count} Tables, {h.active_players_count} Players, {h.waitlist_count} Waiting, {h.open_incidents_count} Open Incidents
                        </div>
                        <SatinButton
                          variant="primary"
                          onClick={() => { setExpandedId(h.id); setMode('history'); }}
                          className="mt-3 w-full py-2.5 text-sm font-bold justify-center"
                        >
                          Review &amp; Acknowledge With PIN
                        </SatinButton>
                      </SatinPanel>
                    ))}
                  </div>
                )}

                <SatinButton
                  variant="card"
                  onClick={() => setMode('create')}
                  className="p-5 flex items-center gap-4 text-left w-full"
                >
                  <div className="w-12 h-12 rounded-xl bg-[#1054AE]/20 flex items-center justify-center flex-shrink-0">
                    <Send size={22} className="text-[#F2F7FF]" />
                  </div>
                  <div>
                    <div className="text-white font-bold text-base">Create Handoff</div>
                    <div className="text-[#BDD0E2] text-sm">Document Floor State, Cage Bankroll, And Open Issues For Next Shift</div>
                  </div>
                </SatinButton>

                <SatinButton
                  variant="card"
                  onClick={() => setMode('history')}
                  className="p-5 flex items-center gap-4 text-left w-full"
                >
                  <div className="w-12 h-12 rounded-xl bg-[#132A42] flex items-center justify-center flex-shrink-0">
                    <FileText size={22} className="text-[#BDD0E2]" />
                  </div>
                  <div>
                    <div className="text-white font-bold text-base">Handoff History</div>
                    <div className="text-[#BDD0E2] text-sm">Review, Counter-Sign, And Print Past Shift Handoffs</div>
                  </div>
                </SatinButton>
              </CobaltSection>
            )}

            {mode === 'create' && (
              <div className="flex flex-col gap-3">
                <SatinPanel depth="raised" className="rounded-xl p-4">
                  <div className="text-white font-bold text-sm">Outgoing Floor: {staff?.name || staff?.display_name || 'Floor Staff'}</div>
                  <div className="text-[#BDD0E2] text-xs mt-1">{formatClientDateTime(now)}</div>
                </SatinPanel>

                <ShiftHandoffLiveRoomPreview
                  livePreview={livePreview}
                  copyIssuesLabel="Copy Open Issues Into Form"
                  onCopyLiveIssues={handleCopyLiveIssues}
                  onOpenTournaments={() => router.push('/commander/tournaments')}
                />

                <ShiftHardwareScanSummaryCard venueId={staff?.venue_id || ''} />

                {liveCardTime && (
                  <SatinPanel
                    as="section"
                    depth="raised"
                    aria-label="Manual Card Time Adjustments"
                    data-testid="shift-handoff-card-time-reconciliation"
                    className="rounded-xl p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Clock size={16} className="text-[#F2F7FF]" />
                        <span className="text-xs font-bold uppercase tracking-wider text-white">
                          Manual Card Time Adjustments
                        </span>
                        <span className="text-xs px-2 py-0.5 rounded bg-[#132A42] border border-[#445E77] text-[#F2F7FF] font-semibold">
                          {asNumber(liveCardTime.count, 0)}
                        </span>
                        {asNumber(liveCardTime.high_value_count, 0) > 0 && (
                          <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded bg-[#EF4444]/15 border border-[#EF4444]/50 text-[#FCA5A5] font-semibold">
                            <AlertTriangle size={12} className="text-[#EF4444]" />
                            {asNumber(liveCardTime.high_value_count, 0)} High Value
                          </span>
                        )}
                      </div>
                      <Link
                        href="/commander/reports/daily-summary?section=card-time"
                        className="min-h-[44px] inline-flex items-center text-xs font-semibold text-[#F2F7FF] underline decoration-[#445E77] hover:decoration-[#F2F7FF]"
                      >
                        Inspect Full Report
                      </Link>
                    </div>

                    {asNumber(liveCardTime.count, 0) === 0 ? (
                      <p className="text-xs text-[#BDD0E2]">
                        0 Manual Card Time Adjustments Recorded For This Business Day.
                      </p>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                          <SatinPanel depth="inset" className="rounded-lg p-2">
                            <div className="text-xs text-[#9FB3C8]">Added</div>
                            <div className="text-sm font-bold text-[#F2F7FF]">
                              {asNumber(liveCardTime.added_minutes, 0) > 0 ? `+${asNumber(liveCardTime.added_minutes, 0)}m` : '0m'}
                            </div>
                          </SatinPanel>
                          <SatinPanel depth="inset" className="rounded-lg p-2">
                            <div className="text-xs text-[#9FB3C8]">Deducted</div>
                            <div className={`text-sm font-bold ${asNumber(liveCardTime.deducted_minutes, 0) > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                              {asNumber(liveCardTime.deducted_minutes, 0) > 0 ? `-${asNumber(liveCardTime.deducted_minutes, 0)}m` : '0m'}
                            </div>
                          </SatinPanel>
                          <SatinPanel depth="inset" className="rounded-lg p-2">
                            <div className="text-xs text-[#9FB3C8]">Reversals</div>
                            <div className={`text-sm font-bold ${asNumber(liveCardTime.reversal_count, 0) > 0 ? 'text-[#FCA5A5]' : 'text-[#F2F7FF]'}`}>
                              {asNumber(liveCardTime.reversal_count, 0)} ({asNumber(liveCardTime.reversed_minutes, 0)}m)
                            </div>
                          </SatinPanel>
                          <SatinPanel depth="inset" className="rounded-lg p-2">
                            <div className="text-xs text-[#9FB3C8]">Net Time</div>
                            <div className={`text-sm font-bold ${asNumber(liveCardTime.net_minutes, 0) < 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                              {formatSignedMinutes(liveCardTime.net_minutes)}
                            </div>
                            {Number(liveCardTime.hourly_rate) > 0 && liveCardTime.estimated_value_net !== null && liveCardTime.estimated_value_net !== undefined && (
                              <div className="text-xs text-[#9FB3C8]">
                                {formatSignedMoney(liveCardTime.estimated_value_net)}
                              </div>
                            )}
                          </SatinPanel>
                        </div>
                        {(asNumber(liveCardTime.high_value_count, 0) > 0 || asNumber(liveCardTime.reversal_count, 0) > 0) && (
                          <div className="px-3 py-2 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/40 text-xs text-[#F2F7FF] flex flex-wrap items-center justify-between gap-2">
                            <span>
                              Review {asNumber(liveCardTime.reversal_count, 0)} {asNumber(liveCardTime.reversal_count, 0) === 1 ? 'Reversal' : 'Reversals'} And {asNumber(liveCardTime.high_value_count, 0)} High-Value {asNumber(liveCardTime.high_value_count, 0) === 1 ? 'Adjustment' : 'Adjustments'} Before Shift Sign-Off.
                            </span>
                          </div>
                        )}
                      </>
                    )}
                  </SatinPanel>
                )}

                <ShiftHandoffCageSummary
                  livePreview={livePreview}
                  liveCage={liveCage}
                  expectedDrawer={expectedDrawer}
                  devicePending={devicePending}
                  showCountInputs
                  cashDrawerCount={cashDrawerCount}
                  setCashDrawerCount={setCashDrawerCount}
                  chipRackCount={chipRackCount}
                  setChipRackCount={setChipRackCount}
                  hasCashCount={hasCashCount}
                  liveCashVariance={liveCashVariance}
                  cashDrawerLabel="Cash Drawer Count ($ Optional)"
                  chipRackLabel="Chip Rack Count ($ Optional)"
                  onOpenCashier={() => router.push('/commander/cashier')}
                  onPrintThermalZTape={handlePrintThermalZTape}
                />

                <ShiftHandoffCreateSection
                  staffRoster={staffRoster}
                  selectedIncomingId={selectedIncomingId}
                  setSelectedIncomingId={setSelectedIncomingId}
                  customIncomingName={customIncomingName}
                  setCustomIncomingName={setCustomIncomingName}
                  notes={notes}
                  setNotes={setNotes}
                  issues={issues}
                  setIssues={setIssues}
                  vipAlerts={vipAlerts}
                  setVipAlerts={setVipAlerts}
                  pendingActions={pendingActions}
                  setPendingActions={setPendingActions}
                  lostFiling={lostFiling}
                  submitting={submitting}
                  onSubmit={handleSubmit}
                />
              </div>
            )}

            {mode === 'history' && (
              <ShiftHandoffHistoryList
                loading={loading}
                loadError={loadError}
                filteredHandoffs={filteredHandoffs}
                historySearch={historySearch}
                setHistorySearch={setHistorySearch}
                historyFilter={historyFilter}
                setHistoryFilter={setHistoryFilter}
                expandedId={expandedId}
                setExpandedId={setExpandedId}
                acknowledgingId={acknowledgingId}
                printHandoffLabel="Print Handoff"
                onPrintThermalZTape={handlePrintThermalZTape}
                onPrintHandoff={handlePrintHandoff}
                onOpenAckModal={(h) => {
                  setAckModalHandoff(h);
                  setAckPin('');
                  setAckPinError('');
                }}
              />
            )}
          </div>
        </div>

        {ackModalHandoff && (
          <SatinDialog
            id="shift-handoff-pin"
            open
            onDismiss={() => { if (!acknowledgingId) closeAck(); }}
            disableEscape={Boolean(acknowledgingId)}
            focusSheet
            labelledBy="shift-handoff-pin-title"
            sheetClassName="w-full max-w-sm p-6 space-y-4 text-center"
          >
            <h3 id="shift-handoff-pin-title" className="text-lg font-bold text-white">Incoming Shift PIN Sign-Off</h3>
            <p className="text-xs text-[#BDD0E2]">
              Enter Incoming Staff 4-Digit PIN To Counter-Sign Custody Transfer From {ackModalHandoff.outgoing_staff_name}
            </p>

            <ShiftHandoffSeparationNotice outgoingStaffName={ackModalHandoff.outgoing_staff_name} />
            <LostAnswerNotice lost={lostSigning} />
            {ackPinError && (
              <div className="p-2.5 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#EF4444] font-semibold">
                {ackPinError}
              </div>
            )}

            <div className="flex justify-center gap-3 my-3">
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className={`w-12 h-12 rounded-xl border-2 flex items-center justify-center text-xl font-bold ${
                    ackPin.length > i
                      ? 'border-[#1054AE] bg-[#1054AE]/20 text-white'
                      : 'border-[#445E77] bg-[#040D18] text-[#7F97B0]'
                  }`}
                >
                  {ackPin[i] ? '*' : ''}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-3 gap-2 max-w-[240px] mx-auto" {...PIN_PAD_KEYS}>
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, null, 0, 'del'].map((key, idx) => {
                if (key === null) return <div key={idx} />;
                return (
                  <SatinButton
                    key={idx}
                    variant={key === 'del' ? 'ghost' : 'secondary'}
                    onClick={() => {
                      setAckPinError('');
                      if (key === 'del') setAckPin((p) => p.slice(0, -1));
                      else if (ackPin.length < 4) setAckPin((p) => p + key);
                    }}
                    className="py-3 text-lg font-semibold justify-center"
                  >
                    {key === 'del' ? 'Del' : key}
                  </SatinButton>
                );
              })}
            </div>

            <div className="flex gap-2 pt-2">
              <SatinButton
                variant="secondary"
                disabled={Boolean(acknowledgingId)}
                onClick={closeAck}
                className="flex-1 py-2.5 text-sm font-semibold justify-center"
              >
                Cancel
              </SatinButton>
              <SatinButton
                variant="primary"
                disabled={ackPin.length !== 4 || Boolean(acknowledgingId)}
                onClick={submitAcknowledgeWithPin}
                className="flex-1 py-2.5 text-sm font-bold flex items-center justify-center gap-1.5"
              >
                {acknowledgingId ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />}
                Confirm PIN
              </SatinButton>
            </div>
            <ShiftHandoffWebAuthnSignButton
              venueId={staff?.venue_id}
              handoffId={ackModalHandoff.id}
              disabled={Boolean(acknowledgingId)}
              onSigned={(_h, msg) => {
                closeAck();
                setToast({ type: 'success', msg });
                fetchHandoffs();
                broadcastChange('staff');
              }}
              onError={setAckPinError}
            />
          </SatinDialog>
        )}
      </CobaltWorkspace>
    </CommanderLayout>
  );
}
