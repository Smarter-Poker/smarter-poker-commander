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

function outstandingItems(incidents, calls) {
  return [
    ...asArray(incidents).map(inc => `[${String(inc.severity || 'medium').toUpperCase()} Incident] ${inc.description || inc.incident_type || 'Incident'}`),
    ...asArray(calls).map(fc => `[Floor Call T${fc.table_number || '?'}] ${fc.reason || 'Assistance'} (${fc.status || 'pending'})`),
  ];
}

function savedItems(handoff) {
  return outstandingItems(handoff.open_incidents_snapshot, handoff.pending_floor_calls_snapshot);
}
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
const ShiftHardwareScanSummaryCard = dynamic(
  () => import('../../src/components/commander/shared/ShiftHardwareScanSummaryCard'),
  { ssr: false }
);
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  CheckCircle2, Clock, Users, AlertTriangle, Loader2, Send, FileText,
  Star, ListChecks, MessageSquare, LayoutGrid, ChevronDown, ChevronUp,
  ArrowLeft, DollarSign, Gift, Bell, Copy, Printer, Lock, RefreshCw, Search, Tv, Pause
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { PIN_PAD_KEYS, usePinPadKeys } from '../../src/lib/commander/usePinPadKeys';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import PageBar from '../../src/components/commander/shared/PageBar';
import useClientNow, { formatClientDateTime } from '../../src/hooks/useClientNow';
import { apiData, apiError, apiFailed, asArray, asObject, asNumber, readJson } from '../../src/lib/commander/apiShape';
import FloorAttention from '../../src/components/commander/floor/FloorAttention';
import { currentClubOfflineActions, OFFLINE_QUEUE_EVENT } from '../../src/lib/commander/offlineQueue';
import { useConfirmationClub, CLUB_CHANGED } from '../../src/lib/commander/clubConfirmation';
import { SUBSCRIPTION_UPDATED_EVENT } from '../../src/lib/commander/routeGate';
import LostAnswerNotice, { useLostAnswer } from '../../src/components/commander/shared/LostAnswer';
import { createMoneyAttempts } from '../../src/lib/commander/moneyAttempt';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../../src/components/commander/shared/Satin';

function describePausedTournamentStatus(pt) {
  if (!pt || typeof pt !== 'object') return 'Paused';
  if (pt.final_hands?.active) {
    if (pt.final_hands.completed) return 'Final Hands Complete';
    return `Final Hands (${asNumber(pt.final_hands.current, 1)}/${asNumber(pt.final_hands.total, 5)})`;
  }
  if (pt.hand_for_hand) return 'Hand-For-Hand';
  if (pt.on_break) return 'On Break';
  return 'Paused';
}

function extractErrorMessage(json, fallback) {
  if (!json || typeof json !== 'object') return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error === 'object' && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  return fallback;
}

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatMoney(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '$0.00';
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatSignedMoney(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '$0.00';
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n > 0) return `+$${abs}`;
  if (n < 0) return `-$${abs}`;
  return '$0.00';
}

function formatSignedMinutes(val) {
  const n = Math.round(Number(val) || 0);
  if (n > 0) return `+${n}m`;
  if (n < 0) return `${n}m`;
  return '0m';
}

/** Whose cash it is. An open drawer says only what it opened with: its count is still to come, blind. */
function drawerLine(d) {
  return d.status === 'closed'
    ? `Drawer Closed, ${formatMoney(d.counted_cash)} Counted, ${formatMoney(d.variance)} Difference`
    : `Drawer Open, ${formatMoney(d.opening_cash)} Opening Cash`;
}

export default function ShiftHandoff() {
  // The handoff timestamp is read in the browser only (SSR and first render must match).
  const [now] = useClientNow({ intervalMs: 30000 });
  const router = useRouter();
  useEffect(() => { busEmit.sessionStart('commander-shift-handoff'); }, []);

  const club = useConfirmationClub();
  const [devicePending, setDevicePending] = useState(null);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      const actions = await currentClubOfflineActions();
      if (active) setDevicePending(actions.filter(row => row.outcome === 'Pending').length);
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
  const [mode, setMode] = useState('menu'); // menu | create | history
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

  // History filters
  const [historyFilter, setHistoryFilter] = useState('all'); // all | pending | acknowledged
  const [historySearch, setHistorySearch] = useState('');

  // Create form state
  const [notes, setNotes] = useState('');
  const [issues, setIssues] = useState('');
  const [vipAlerts, setVipAlerts] = useState('');
  const [pendingActions, setPendingActions] = useState('');
  const [selectedIncomingId, setSelectedIncomingId] = useState('');
  const [customIncomingName, setCustomIncomingName] = useState('');
  const [cashDrawerCount, setCashDrawerCount] = useState('');
  const [chipRackCount, setChipRackCount] = useState('');

  // PIN Counter-Signature Acknowledge Modal state (SH-P1-2)
  const [ackModalHandoff, setAckModalHandoff] = useState(null);
  const [ackPin, setAckPin] = useState('');
  const [ackPinError, setAckPinError] = useState('');

  // The key of a press is the id of the handoff it files, kept until its answer is known.
  const attempts = useRef(null);
  if (!attempts.current) attempts.current = createMoneyAttempts(() => crypto.randomUUID(), () => 0);
  const lostFiling = useLostAnswer();
  const lostSigning = useLostAnswer();
  const { ask: askSigning, clear: clearSigning } = lostSigning;
  const attemptUrl = (id) => `/api/commander/shift-handoff?venue_id=${encodeURIComponent(staff.venue_id)}&attempt_key=${encodeURIComponent(id)}`;

  // Single Toast auto-dismiss (SH-P0-6: removed competing manual setTimeouts)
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

  // Auth guard on mount (pre-paint tier hydration prevents home_game lock flash)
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

  // SH-P0-2: Memoized fetchHandoffs guarded by staff?.venue_id, ignoring AbortError BEFORE setLoadError
  const latestRead = useRef(0);
  const fetchHandoffs = useCallback(async (signal) => {
    if (!staff?.venue_id) return;
    const request = ++latestRead.current;
    setLoading(true);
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

  // Commander Data Bus - wrap callback to avoid passing entity string as AbortSignal
  useCommanderSync(staff?.venue_id || '', () => fetchHandoffs(), { entities: ['staff'] });

  // Live cage variance calculation in Create mode
  const liveCage = asObject(livePreview?.cage_summary);
  const liveCardTime = cardTimeAdjustments || livePreview?.card_time_adjustments || null;
  const expectedDrawer = asNumber(liveCage.expected_cash_drawer, 0);
  const parsedCashCount = cashDrawerCount.trim() === '' ? null : Number(cashDrawerCount);
  const hasCashCount = parsedCashCount !== null && Number.isFinite(parsedCashCount);
  const liveCashVariance = hasCashCount ? Math.round((parsedCashCount - expectedDrawer) * 100) / 100 : null;

  // SH-P1-3: 1-click Copy Open Incidents, Pending Floor Calls & Offline/Degraded TVs into Issues field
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
      // SH-P0-6: Parse JSON before checking !res.ok
      const json = await readJson(res);
      const refused = apiFailed(res, json);
      if (!attempts.current.settle(res.status, !refused)) { answerLost(); return; }
      if (refused) {
        setToast({ type: 'error', msg: extractErrorMessage(json, `Failed To Submit Handoff (${res.status})`) });
        return;
      }
      filed();
    } catch (err) {
      console.warn('[ShiftHandoff] Submit error:', err);
      if (key) answerLost();
      else setToast({ type: 'error', msg: 'Could Not Submit The Handoff. Please Try Again.' });
    } finally {
      setSubmitting(false);
    }
  };

  // SH-P0-4 + SH-P1-2: Acknowledge Handoff with 4-digit PIN Counter-Signature + 409 handling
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

  // Keyboard digit/enter support for PIN Counter-Signature Modal (Escape handled by SatinDialog)
  usePinPadKeys({
    active: Boolean(ackModalHandoff),
    busy: Boolean(acknowledgingId),
    digits: ackPin,
    onDigits: (next) => { setAckPinError(''); setAckPin(next); },
    onSubmit: () => submitAcknowledgeWithPin(),
  });

  const closeAck = () => { clearSigning(); setAckModalHandoff(null); setAckPin(''); setAckPinError(''); };

  const handlePrintHandoff = (h) => {
    const cage = asObject(h.cage_snapshot);
    const tables = asArray(h.table_snapshot);
    const promos = asArray(h.active_promotions);
    const pausedTourneys = asArray(h.paused_tournaments_snapshot);
    const outstanding = savedItems(h);
    const html = `<!DOCTYPE html>
<html>
<head>
  <title>Shift Handoff Report</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #111; max-width: 720px; margin: 24px auto; padding: 0 16px; }
    h1 { font-size: 20px; margin: 0 0 6px; }
    .meta { border-bottom: 2px solid #111; padding-bottom: 10px; margin-bottom: 16px; font-size: 13px; }
    h2 { font-size: 14px; text-transform: uppercase; border-bottom: 1px solid #ccc; padding-bottom: 4px; margin: 16px 0 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 12px; }
    td { padding: 6px 4px; border-bottom: 1px solid #eee; }
    td.val { text-align: right; font-weight: 600; }
    .box { background: #f5f5f5; padding: 10px; border-radius: 6px; white-space: pre-wrap; font-size: 13px; }
  </style>
</head>
<body>
  <h1>Shift Handoff Report</h1>
  <div class="meta">
    <div><strong>Outgoing Floor:</strong> ${escapeHtml(h.outgoing_staff_name || 'Floor Staff')}</div>
    <div><strong>Incoming Floor:</strong> ${escapeHtml(h.incoming_staff_name || 'Pending')}</div>
    <div><strong>Status:</strong> ${escapeHtml(h.status === 'acknowledged' ? 'Acknowledged' : 'Pending')}</div>
    <div><strong>Submitted:</strong> ${escapeHtml(formatTime(h.handoff_time || h.created_at))}</div>
    ${h.acknowledged_at ? `<div><strong>Acknowledged At:</strong> ${escapeHtml(formatTime(h.acknowledged_at))}</div>` : ''}
  </div>
  <h2>Floor &amp; Cage Snapshot</h2>
  <table>
    <tr><td>Open Tables / Seated Players / Waitlist / Open Incidents</td><td class="val">${escapeHtml(h.open_tables_count)} / ${escapeHtml(h.active_players_count)} / ${escapeHtml(h.waitlist_count)} / ${escapeHtml(h.open_incidents_count)}</td></tr>
    ${h.cage_snapshot ? `
    <tr><td>Cage Buy-Ins / Cash-Outs / Net Drop</td><td class="val">${escapeHtml(formatMoney(cage.total_buy_ins))} / ${escapeHtml(formatMoney(cage.total_cash_outs))} / ${escapeHtml(formatMoney(cage.net_drop))}</td></tr>
    <tr><td>Cash Drawer Count / Expected / Variance</td><td class="val">${cage.cash_drawer_count != null ? escapeHtml(formatMoney(cage.cash_drawer_count)) : 'N/A'} / ${escapeHtml(formatMoney(cage.expected_cash_drawer))} / ${cage.cash_variance != null ? escapeHtml(formatMoney(cage.cash_variance)) : 'N/A'}</td></tr>
    <tr><td>Opening Bank</td><td class="val">${cage.opening_bank_recorded ? escapeHtml(formatMoney(cage.opening_bank)) : 'Unrecorded'}</td></tr>
    <tr><td>Outstanding Card Minutes / Reported Pending Device Actions</td><td class="val">${escapeHtml(cage.outstanding_card_minutes ?? 'Unknown')} / ${escapeHtml(cage.device_pending_count ?? 'Unknown')}</td></tr>
    <tr><td>Chip Rack Count</td><td class="val">${cage.chip_rack_count != null ? escapeHtml(formatMoney(cage.chip_rack_count)) : 'N/A'}</td></tr>
    ` : ''}
    ${h.tv_fleet_snapshot && Number(h.tv_fleet_snapshot.total) > 0 ? `
    <tr><td>TV Fleet Health (Online / Offline / Degraded / HDMI Off)</td><td class="val">${escapeHtml(h.tv_fleet_snapshot.online)} / ${escapeHtml(h.tv_fleet_snapshot.offline)} / ${escapeHtml(h.tv_fleet_snapshot.degraded)} / ${escapeHtml(h.tv_fleet_snapshot.hdmi_off ?? 0)}</td></tr>
    ` : ''}
    ${h.card_time_adjustments_snapshot ? `
    <tr><td>Manual Card Time Adjustments (Count / Added / Deducted / Reversed / Net)</td><td class="val">${escapeHtml(h.card_time_adjustments_snapshot.count ?? 0)} / +${escapeHtml(h.card_time_adjustments_snapshot.added_minutes ?? 0)}m / -${escapeHtml(h.card_time_adjustments_snapshot.deducted_minutes ?? 0)}m / ${escapeHtml(h.card_time_adjustments_snapshot.reversed_minutes ?? 0)}m / ${escapeHtml(formatSignedMinutes(h.card_time_adjustments_snapshot.net_minutes))}</td></tr>
    ` : ''}
  </table>
  ${asArray(cage.drawers).length > 0 ? `<h2>Cashier Drawers</h2><table>${asArray(cage.drawers).map((d) => `<tr><td>${escapeHtml(d.staff_name)}</td><td class="val">${escapeHtml(drawerLine(d))}</td></tr>`).join('')}</table>` : ''}
  ${tables.length > 0 ? `<h2>Tables (${tables.length})</h2><table>${tables.map((t) => `<tr><td>T${escapeHtml(t.table_number)} - ${escapeHtml(t.game)}</td><td class="val">${escapeHtml(t.players)}/${escapeHtml(t.max_seats)}</td></tr>`).join('')}</table>` : ''}
  ${pausedTourneys.length > 0 ? `<h2>Paused Tournaments (${pausedTourneys.length})</h2><table>${pausedTourneys.map((pt) => `<tr><td>${escapeHtml(pt.name)} (${escapeHtml(describePausedTournamentStatus(pt))}) - ${escapeHtml(pt.pause_reason || 'No Reason Recorded')}</td><td class="val">${escapeHtml(asNumber(pt.paused_minutes, 0))}m</td></tr>`).join('')}</table>` : ''}
  ${promos.length > 0 ? `<h2>Active Promotions</h2><div class="box">${escapeHtml(promos.map((p) => p.name).join(', '))}</div>` : ''}
  ${outstanding.length ? `<h2>Open Items At Handoff</h2><ul>${outstanding.map(line => `<li>${escapeHtml(line)}</li>`).join('')}</ul>` : ''}
  ${h.notes ? `<h2>Floor Notes</h2><div class="box">${escapeHtml(h.notes)}</div>` : ''}
  ${h.issues ? `<h2>Active Issues</h2><div class="box">${escapeHtml(h.issues)}</div>` : ''}
  ${h.vip_alerts ? `<h2>VIP / Player Alerts</h2><div class="box">${escapeHtml(h.vip_alerts)}</div>` : ''}
  ${h.pending_actions ? `<h2>Pending Actions</h2><div class="box">${escapeHtml(h.pending_actions)}</div>` : ''}
</body>
</html>`;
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
        shiftLabel: h ? `Shift Handoff (${formatTime(h.handoff_time || h.created_at) || 'Saved'})` : 'Active Shift Handoff',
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
        savedItems(h).some(line => line.toLowerCase().includes(q))
      );
    });

  const formatTime = (ts) => {
    if (!ts) return '';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
  };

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

        {/* Toast */}
        {toast && (
          <div className={`mx-4 mt-3 px-4 py-2.5 rounded-lg text-sm font-semibold ${
            toast.type === 'success'
              ? 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/30'
              : 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/30'
          }`}>
            {toast.msg}
          </div>
        )}

        <div className="p-4 max-w-6xl mx-auto space-y-4">
          {/* SH-P0-3: LoadError visible in ALL modes (menu, create, history)! */}
          {loadError && (
            <LoadError message={loadError} onRetry={() => fetchHandoffs()} />
          )}

          {mode !== 'create' && <LostAnswerNotice lost={lostFiling} />}

          {/* Back to Menu button in create/history modes */}
          {mode !== 'menu' && (
            <button
              onClick={() => setMode('menu')}
              className="min-h-[44px] flex items-center gap-2 text-[#BDD0E2] hover:text-white text-sm font-medium transition-colors"
            >
              <ArrowLeft size={16} /> Back To Menu
            </button>
          )}

          {mode === 'menu' && !loading && !loadError && <CobaltMetrics items={[
            { label: 'Pending Handoffs', value: pendingHandoffs.length, icon: Clock, tone: pendingHandoffs.length > 0 ? 'danger' : undefined },
            { label: 'Recorded Handoffs', value: handoffs.length, icon: FileText },
            { label: 'Acknowledged', value: handoffs.filter((handoff) => handoff.status === 'acknowledged').length, icon: CheckCircle2 },
          ]} />}
          {mode === 'menu' && <FloorAttention staff={staff} tier={tier} handoff />}

          {/* Menu Mode */}
          {mode === 'menu' && (
            <CobaltSection title="Shift Desk" icon={ListChecks} data-cobalt-shift-desk="">
              {loading && (
                <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 flex items-center gap-3 text-sm text-[#BDD0E2]">
                  <Loader2 size={18} className="text-[#F2F7FF] animate-spin" />
                  <span>Checking Pending Shift Handoffs...</span>
                </div>
              )}

              {/* Pending alert */}
              {!loading && pendingHandoffs.length > 0 && (
                <div className="bg-[#1054AE]/10 border-2 border-[#1054AE]/40 rounded-xl p-4">
                  <div className="flex items-center gap-2 mb-3">
                    <AlertTriangle size={18} className="text-[#F2F7FF]" />
                    <span className="text-[#F2F7FF] font-bold text-sm">Incoming Handoff Waiting</span>
                  </div>
                  {pendingHandoffs.map((h) => (
                    <div key={h.id} className="bg-[#0A1829] rounded-lg p-3 mt-2 border border-[#445E77]">
                      <div className="text-white font-semibold text-sm">
                        From: {h.outgoing_staff_name}
                        {h.incoming_staff_name ? ` To ${h.incoming_staff_name}` : ''}
                      </div>
                      <div className="text-[#BDD0E2] text-xs mt-0.5">{formatTime(h.handoff_time || h.created_at)}</div>
                      <div className="text-[#BDD0E2] text-xs mt-1">
                        {h.open_tables_count} Tables, {h.active_players_count} Players, {h.waitlist_count} Waiting, {h.open_incidents_count} Open Incidents
                      </div>
                      <SatinButton
                        variant="primary"
                        onClick={() => { setExpandedId(h.id); setMode('history'); }}
                        className="min-h-[44px] mt-3 w-full py-2.5 text-sm font-bold justify-center"
                      >
                        Review &amp; Acknowledge With PIN
                      </SatinButton>
                    </div>
                  ))}
                </div>
              )}

              <SatinButton
                variant="card"
                onClick={() => setMode('create')}
                className="p-5 flex items-center gap-4 text-left w-full"
              >
                <div className="w-12 h-12 rounded-xl bg-[#0C55C0]/15 flex items-center justify-center flex-shrink-0">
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

          {/* Create Mode */}
          {mode === 'create' && (
            <div className="flex flex-col gap-3">
              <div className="bg-[#0A1829] rounded-xl p-4 border border-[#445E77]">
                <div className="text-white font-bold text-sm">Outgoing Floor: {staff?.name || staff?.display_name || 'Floor Staff'}</div>
                <div className="text-[#BDD0E2] text-xs mt-1">{formatClientDateTime(now)}</div>
              </div>

              {/* SH-P1-3: Live Pre-Submit Room Preview Card */}
              {livePreview && (
                <div className="bg-[#0A1829] rounded-xl p-4 border border-[#445E77] space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">Live Snapshot Preview (Attached Automatically)</span>
                    {(asArray(livePreview.open_incidents).length > 0 || asArray(livePreview.pending_floor_calls).length > 0 || Number(livePreview.tv_fleet?.offline) > 0 || Number(livePreview.tv_fleet?.degraded) > 0 || asArray(livePreview.paused_tournaments).length > 0) && (
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        onClick={handleCopyLiveIssues}
                        className="min-h-[44px] px-2.5 py-1 text-xs font-semibold text-[#F2F7FF] flex items-center gap-1"
                      >
                        <Copy size={12} /> Copy Open Issues Into Form
                      </SatinButton>
                    )}
                  </div>

                  <div className="grid grid-cols-4 gap-2">
                    {[
                      { label: 'Tables', val: livePreview.tables_count ?? 0, icon: LayoutGrid, color: '#F2F7FF' },
                      { label: 'Players', val: livePreview.total_players ?? 0, icon: Users, color: '#F2F7FF' },
                      { label: 'Waiting', val: livePreview.waitlist_count ?? 0, icon: Clock, color: '#F2F7FF' },
                      { label: 'Incidents', val: livePreview.incidents_count ?? 0, icon: AlertTriangle, color: '#EF4444' },
                    ].map((s) => (
                      <div key={s.label} className="text-center py-2 px-1 bg-[#040D18] rounded-lg border border-[#2A4560]">
                        <s.icon size={14} color={s.color} style={{ margin: '0 auto 2px' }} />
                        <div className="text-white text-lg font-extrabold">{s.val}</div>
                        <div className="text-[#9FB3C8] text-xs">{s.label}</div>
                      </div>
                    ))}
                  </div>

                  {/* Auto-pulled active promos & floor calls */}
                  {asArray(livePreview.active_promotions).length > 0 && (
                    <div className="flex items-center gap-2 flex-wrap text-xs text-[#F2F7FF]">
                      <Gift size={13} />
                      <span className="font-semibold">Active Promos:</span>
                      <span className="text-[#BDD0E2]">
                        {asArray(livePreview.active_promotions).map((p) => p.name).join(', ')}
                      </span>
                    </div>
                  )}
                  {asArray(livePreview.pending_floor_calls).length > 0 && (
                    <div className="flex items-center gap-2 flex-wrap text-xs text-[#F2F7FF]">
                      <Bell size={13} />
                      <span className="font-semibold">Pending Floor Calls:</span>
                      <span className="text-[#BDD0E2]">
                        {asArray(livePreview.pending_floor_calls).map((fc) => `T${fc.table_number || '?'} (${fc.reason})`).join(', ')}
                      </span>
                    </div>
                  )}
                  {livePreview.tv_fleet && Number(livePreview.tv_fleet.total) > 0 && (
                    <div
                      data-testid="shift-handoff-tv-fleet-live"
                      className={`flex items-center justify-between gap-2 flex-wrap px-3 py-2 rounded-lg border text-xs ${
                        Number(livePreview.tv_fleet.offline) > 0 || Number(livePreview.tv_fleet.hdmi_off) > 0
                          ? 'bg-[#EF4444]/10 border-[#EF4444]/40 text-[#F2F7FF]'
                          : 'bg-[#040D18] border-[#2A4560] text-[#BDD0E2]'
                      }`}
                    >
                      <div className="flex items-center gap-2 flex-wrap">
                        <Tv size={13} className="text-[#F2F7FF]" />
                        <span className="font-bold text-[#F2F7FF]">TV Fleet Health:</span>
                        <span>
                          {livePreview.tv_fleet.online}/{livePreview.tv_fleet.total} Online
                          {Number(livePreview.tv_fleet.offline) > 0 ? ` · ${livePreview.tv_fleet.offline} Offline` : ''}
                          {Number(livePreview.tv_fleet.degraded) > 0 ? ` · ${livePreview.tv_fleet.degraded} Degraded` : ''}
                          {Number(livePreview.tv_fleet.hdmi_off) > 0 ? ` · ${livePreview.tv_fleet.hdmi_off} HDMI Off` : ''}
                        </span>
                      </div>
                      <a href="/commander/displays" className="min-h-[44px] inline-flex items-center underline text-[#F2F7FF] font-semibold">
                        Manage TVs
                      </a>
                    </div>
                  )}
                  {asArray(livePreview.paused_tournaments).length > 0 && (
                    <SatinPanel
                      as="section"
                      depth="row"
                      data-testid="shift-handoff-paused-tournaments-live"
                      className="p-3 rounded-lg space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                          <Pause size={13} className="text-[#F2F7FF]" />
                          <span>Paused Tournaments ({asArray(livePreview.paused_tournaments).length})</span>
                        </div>
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          onClick={() => router.push('/commander/tournaments')}
                          className="min-h-[44px] px-2.5 py-1 text-xs font-semibold"
                        >
                          Open Tournaments
                        </SatinButton>
                      </div>
                      <div className="space-y-1.5">
                        {asArray(livePreview.paused_tournaments).map((pt) => (
                          <div
                            key={pt.id || pt.name}
                            className="flex items-center justify-between gap-2 flex-wrap px-2.5 py-2 rounded bg-[#040D18] border border-[#2A4560] text-xs"
                          >
                            <div className="min-w-0">
                              <div className="font-bold text-white truncate">{pt.name || 'Tournament'}</div>
                              <div className="text-[#BDD0E2]">
                                {describePausedTournamentStatus(pt)} · {pt.pause_reason || 'No Reason Recorded'}
                              </div>
                            </div>
                            <span className={`px-2 py-0.5 rounded font-bold ${
                              asNumber(pt.paused_minutes, 0) >= 45
                                ? 'bg-[#EF4444]/15 text-[#FCA5A5] border border-[#EF4444]/40'
                                : 'bg-[#132A42] text-[#F2F7FF] border border-[#445E77]'
                            }`}>
                              {asNumber(pt.paused_minutes, 0)}m
                            </span>
                          </div>
                        ))}
                      </div>
                    </SatinPanel>
                  )}
                </div>
              )}

              {livePreview && (
                <section className="space-y-2" aria-label="Handoff Reconciliation">
                  <p>Opening Bank {liveCage.opening_bank_recorded ? formatMoney(liveCage.opening_bank) : 'unrecorded'} · Cash In {formatMoney(liveCage.cash_in)} · Cash Paid Out {formatMoney(liveCage.cash_out_cash)} · Promotions Paid In Cash {formatMoney(liveCage.promo_payout_cash)}</p>
                  {asArray(liveCage.drawers).map((d, i) => (
                    <p key={`${d.staff_name}-${i}`} data-testid="handoff-drawer">{d.staff_name}: {drawerLine(d)}</p>
                  ))}
                  <p>{liveCage.outstanding_card_minutes} Outstanding Card Minutes · {livePreview.tables_count} Open Tables · {devicePending ?? 'Unknown'} Pending Actions On This Device</p>
                  <nav aria-label="Review Handoff Details" className="flex flex-wrap gap-4 underline">
                    <a href="/commander/cashier" className="min-h-[44px] inline-flex items-center">Cash Transactions</a>
                    <a href="/commander/members" className="min-h-[44px] inline-flex items-center">Member Cards</a>
                    <a href="/commander/tables" className="min-h-[44px] inline-flex items-center">Tables</a>
                    <a href="/commander/system-info#offline-actions" className="min-h-[44px] inline-flex items-center">This Device’s Offline Actions</a>
                  </nav>
                </section>
              )}
              <ShiftHardwareScanSummaryCard venueId={staff?.venue_id || ''} />

              {/* Manual Card Time Adjustments Reconciliation Card */}
              {liveCardTime && (
                <section
                  aria-label="Manual Card Time Adjustments"
                  data-testid="shift-handoff-card-time-reconciliation"
                  className={`bg-[#0A1829] rounded-xl p-4 border space-y-3 ${
                    asNumber(liveCardTime.high_value_count, 0) > 0 || asNumber(liveCardTime.reversal_count, 0) > 0
                      ? 'border-[#EF4444]/60'
                      : 'border-[#445E77]'
                  }`}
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
                        <div className="bg-[#040D18] rounded-lg p-2 border border-[#2A4560]">
                          <div className="text-xs text-[#9FB3C8]">Added</div>
                          <div className="text-sm font-bold text-[#F2F7FF]">
                            {asNumber(liveCardTime.added_minutes, 0) > 0 ? `+${asNumber(liveCardTime.added_minutes, 0)}m` : '0m'}
                          </div>
                        </div>
                        <div className="bg-[#040D18] rounded-lg p-2 border border-[#2A4560]">
                          <div className="text-xs text-[#9FB3C8]">Deducted</div>
                          <div className={`text-sm font-bold ${asNumber(liveCardTime.deducted_minutes, 0) > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                            {asNumber(liveCardTime.deducted_minutes, 0) > 0 ? `-${asNumber(liveCardTime.deducted_minutes, 0)}m` : '0m'}
                          </div>
                        </div>
                        <div className="bg-[#040D18] rounded-lg p-2 border border-[#2A4560]">
                          <div className="text-xs text-[#9FB3C8]">Reversals</div>
                          <div className={`text-sm font-bold ${asNumber(liveCardTime.reversal_count, 0) > 0 ? 'text-[#FCA5A5]' : 'text-[#F2F7FF]'}`}>
                            {asNumber(liveCardTime.reversal_count, 0)} ({asNumber(liveCardTime.reversed_minutes, 0)}m)
                          </div>
                        </div>
                        <div className="bg-[#040D18] rounded-lg p-2 border border-[#2A4560]">
                          <div className="text-xs text-[#9FB3C8]">Net Time</div>
                          <div className={`text-sm font-bold ${asNumber(liveCardTime.net_minutes, 0) < 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                            {formatSignedMinutes(liveCardTime.net_minutes)}
                          </div>
                          {Number(liveCardTime.hourly_rate) > 0 && liveCardTime.estimated_value_net !== null && liveCardTime.estimated_value_net !== undefined && (
                            <div className="text-xs text-[#9FB3C8]">
                              {formatSignedMoney(liveCardTime.estimated_value_net)}
                            </div>
                          )}
                        </div>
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
                </section>
              )}

              {/* SH-P1-1: Cage Bankroll / Chip Drawer Count & Variance Snapshot */}
              <div className="bg-[#0A1829] rounded-xl p-4 border border-[#445E77] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <DollarSign size={16} className="text-[#F2F7FF]" />
                    <span className="text-xs font-bold uppercase tracking-wider text-white">Cage Bankroll &amp; Drawer Snapshot</span>
                  </div>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    data-testid="shift-handoff-print-ztape-btn"
                    onClick={() => handlePrintThermalZTape(null)}
                    className="min-h-[44px] px-2.5 py-1 text-xs font-semibold text-[#F2F7FF] flex items-center gap-1"
                  >
                    <Printer size={12} /> Print Cage Z-Tape
                  </SatinButton>
                </div>

                {livePreview && (
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="bg-[#040D18] rounded-lg p-2 border border-[#2A4560]">
                      <div className="text-xs text-[#9FB3C8]">Buy-Ins</div>
                      <div className="text-sm font-bold text-[#F2F7FF]">{formatMoney(liveCage.total_buy_ins)}</div>
                    </div>
                    <div className="bg-[#040D18] rounded-lg p-2 border border-[#2A4560]">
                      <div className="text-xs text-[#9FB3C8]">Cash-Outs</div>
                      <div className="text-sm font-bold text-[#EF4444]">{formatMoney(liveCage.total_cash_outs)}</div>
                    </div>
                    <div className="bg-[#040D18] rounded-lg p-2 border border-[#2A4560]">
                      <div className="text-xs text-[#9FB3C8]">Expected Cash</div>
                      <div className="text-sm font-bold text-[#F2F7FF]">{formatMoney(expectedDrawer)}</div>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="handoff-cash-count" className="text-xs text-[#BDD0E2] font-semibold block mb-1">Cash Drawer Count ($ Optional)</label>
                    <input
                      type="number"
                      step="0.01"
                      id="handoff-cash-count"
                      value={cashDrawerCount}
                      onChange={(e) => setCashDrawerCount(e.target.value)}
                      placeholder="Physical Cash Count..."
                      className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm focus:outline-none focus:border-[#1054AE] placeholder-[#93A9C0]"
                    />
                  </div>
                  <div>
                    <label htmlFor="handoff-chip-count" className="text-xs text-[#BDD0E2] font-semibold block mb-1">Chip Rack Count ($ Optional)</label>
                    <input
                      type="number"
                      step="0.01"
                      id="handoff-chip-count"
                      value={chipRackCount}
                      onChange={(e) => setChipRackCount(e.target.value)}
                      placeholder="Cage Chip Rack Value..."
                      className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm focus:outline-none focus:border-[#1054AE] placeholder-[#93A9C0]"
                    />
                  </div>
                </div>

                {hasCashCount && (
                  <div className={`flex items-center justify-between px-3 py-2 rounded-lg border text-xs font-bold ${
                    liveCashVariance === 0
                      ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                      : liveCashVariance > 0
                        ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                        : 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
                  }`}>
                    <span>{liveCashVariance === 0 ? 'Cash Drawer Balanced' : liveCashVariance > 0 ? 'Drawer Over' : 'Drawer Short'}</span>
                    <span>{liveCashVariance > 0 ? '+' : ''}{formatMoney(liveCashVariance)}</span>
                  </div>
                )}
              </div>

              {/* SH-P1-2: Incoming Manager / Floor Dropdown (with free-text fallback) */}
              <div className="bg-[#0A1829] rounded-xl p-4 border border-[#445E77] space-y-2">
                <label htmlFor="handoff-incoming" className="text-[#BDD0E2] font-semibold text-xs flex items-center gap-1.5">
                  <Users size={14} /> Incoming Manager / Floor (Optional)
                </label>
                {staffRoster.length > 0 ? (
                  <>
                    <select
                      id="handoff-incoming"
                      value={selectedIncomingId}
                      onChange={(e) => setSelectedIncomingId(e.target.value)}
                      className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm focus:outline-none focus:border-[#1054AE]"
                    >
                      <option value="">Any Incoming Manager / Floor...</option>
                      {staffRoster.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.display_name} ({String(s.role || 'floor').toUpperCase()})
                        </option>
                      ))}
                      <option value="__custom__">Other (Enter Name Manually)...</option>
                    </select>
                    {selectedIncomingId === '__custom__' && (
                      <input
                        aria-label="Incoming Manager Name"
                        value={customIncomingName}
                        onChange={(e) => setCustomIncomingName(e.target.value)}
                        placeholder="Enter Incoming Manager Name..."
                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm focus:outline-none focus:border-[#1054AE] placeholder-[#93A9C0]"
                      />
                    )}
                  </>
                ) : (
                  <input
                    id="handoff-incoming"
                    value={customIncomingName}
                    onChange={(e) => setCustomIncomingName(e.target.value)}
                    placeholder="Who Is Taking Over?"
                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm focus:outline-none focus:border-[#1054AE] placeholder-[#93A9C0]"
                  />
                )}
              </div>

              {/* General notes */}
              <div className="bg-[#0A1829] rounded-xl p-4 border border-[#445E77]">
                <label htmlFor="handoff-notes" className="text-[#BDD0E2] font-semibold text-xs flex items-center gap-1.5 mb-2">
                  <MessageSquare size={14} /> Floor Notes *
                </label>
                <textarea
                  id="handoff-notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  rows={4}
                  placeholder="General Floor State - How The Room Is Running, Player Mood, Game Quality, Upcoming Events..."
                  className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm resize-y focus:outline-none focus:border-[#1054AE] placeholder-[#93A9C0]"
                  style={{ fontFamily: 'inherit' }}
                />
              </div>

              {/* Active issues */}
              <div className="bg-[#0A1829] rounded-xl p-4 border border-[#445E77]">
                <label htmlFor="handoff-issues" className="text-[#EF4444] font-semibold text-xs flex items-center gap-1.5 mb-2">
                  <AlertTriangle size={14} /> Active Issues
                </label>
                <textarea
                  id="handoff-issues"
                  value={issues}
                  onChange={(e) => setIssues(e.target.value)}
                  rows={3}
                  placeholder="Player Disputes, Equipment Problems, Short-Staffed, Anything Needing Attention..."
                  className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm resize-y focus:outline-none focus:border-[#EF4444]/60 placeholder-[#93A9C0]"
                  style={{ fontFamily: 'inherit' }}
                />
              </div>

              {/* VIP alerts */}
              <div className="bg-[#0A1829] rounded-xl p-4 border border-[#445E77]">
                <label htmlFor="handoff-vip" className="text-[#F2F7FF] font-semibold text-xs flex items-center gap-1.5 mb-2">
                  <Star size={14} /> VIP / Player Alerts
                </label>
                <textarea
                  id="handoff-vip"
                  value={vipAlerts}
                  onChange={(e) => setVipAlerts(e.target.value)}
                  rows={2}
                  placeholder="VIPs In The Room, Player To Watch, High Rollers Expected..."
                  className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm resize-y focus:outline-none focus:border-[#1054AE]/60 placeholder-[#93A9C0]"
                  style={{ fontFamily: 'inherit' }}
                />
              </div>

              {/* Pending actions */}
              <div className="bg-[#0A1829] rounded-xl p-4 border border-[#445E77]">
                <label htmlFor="handoff-actions" className="text-[#F2F7FF] font-semibold text-xs flex items-center gap-1.5 mb-2">
                  <ListChecks size={14} /> Pending Actions
                </label>
                <textarea
                  id="handoff-actions"
                  value={pendingActions}
                  onChange={(e) => setPendingActions(e.target.value)}
                  rows={2}
                  placeholder="Table Changes Planned, Games To Open/Close, Promotions To Run..."
                  className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm resize-y focus:outline-none focus:border-[#1054AE]/60 placeholder-[#93A9C0]"
                  style={{ fontFamily: 'inherit' }}
                />
              </div>

              <LostAnswerNotice lost={lostFiling} />
              <SatinButton
                variant="primary"
                size="lg"
                onClick={handleSubmit}
                disabled={submitting}
                className="min-h-[44px] w-full py-3.5 text-base font-bold flex items-center justify-center gap-2"
              >
                {submitting ? <Loader2 size={18} className="animate-spin" /> : <Send size={18} />}
                Submit Handoff
              </SatinButton>

              <div className="text-[#9FB3C8] text-xs text-center">
                Floor, Cage, Active Promotions, And Open Incidents Snapshots Are Captured Automatically
              </div>
            </div>
          )}

          {/* History Mode */}
          {mode === 'history' && (
            <div className="flex flex-col gap-3">
              {/* History search + status filter */}
              <div className="flex flex-wrap gap-2 items-center">
                <div className="relative flex-1 min-w-[180px]">
                  <Search size={15} className="text-[#9FB3C8] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    aria-label="Search Handoffs"
                    value={historySearch}
                    onChange={(e) => setHistorySearch(e.target.value)}
                    placeholder="Search Handoffs By Staff Or Notes..."
                    className="w-full pl-9 pr-3 py-2 bg-[#0A1829] border border-[#445E77] rounded-lg text-sm text-white placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE]"
                  />
                </div>
                <div className="flex gap-1">
                  {[
                    { value: 'all', label: 'All' },
                    { value: 'pending', label: 'Pending' },
                    { value: 'acknowledged', label: 'Acknowledged' },
                  ].map((tab) => (
                    <SatinChip
                      key={tab.value}
                      selected={historyFilter === tab.value}
                      onClick={() => setHistoryFilter(tab.value)}
                      className="min-h-[44px] px-3 py-2 text-xs font-semibold"
                    >
                      {tab.label}
                    </SatinChip>
                  ))}
                </div>
              </div>

              {loading ? (
                <div className="text-center py-12"><Loader2 size={28} className="text-[#F2F7FF] animate-spin mx-auto" /></div>
              ) : loadError ? null : filteredHandoffs.length === 0 ? (
                <div className="text-center py-12 bg-[#0A1829] border border-[#445E77] rounded-xl">
                  <FileText size={32} className="text-[#7F97B0] mx-auto mb-2" />
                  <p className="text-[#9FB3C8] text-sm">
                    {historySearch || historyFilter !== 'all' ? 'No Handoffs Match Your Filter' : 'No Handoffs Recorded Yet'}
                  </p>
                </div>
              ) : filteredHandoffs.map((h) => {
                const isExpanded = expandedId === h.id;
                const outstanding = isExpanded ? savedItems(h) : [];
                const tables = asArray(h.table_snapshot);
                const cage = h.cage_snapshot ? asObject(h.cage_snapshot) : null;
                const promos = asArray(h.active_promotions);
                return (
                  <div
                    key={h.id}
                    className={`bg-[#0A1829] rounded-xl border-2 overflow-hidden ${
                      h.status === 'pending' ? 'border-[#1054AE]/40' : 'border-[#445E77]'
                    }`}
                  >
                    <button
                      onClick={() => setExpandedId(isExpanded ? null : h.id)}
                      className="w-full px-4 py-3 flex items-center gap-3 text-left bg-transparent border-none cursor-pointer"
                    >
                      <div className={`w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 ${
                        h.status === 'acknowledged' ? 'bg-[#1054AE]/15' : 'bg-[#1054AE]/15'
                      }`}>
                        {h.status === 'acknowledged'
                          ? <CheckCircle2 size={18} className="text-[#F2F7FF]" />
                          : <Clock size={18} className="text-[#F2F7FF]" />}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-white font-bold text-sm truncate">
                          {h.outgoing_staff_name} {h.incoming_staff_name ? ` -> ${h.incoming_staff_name}` : ''}
                        </div>
                        <div className="text-[#BDD0E2] text-xs">{formatTime(h.handoff_time || h.created_at)}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={`text-xs font-bold px-2 py-0.5 rounded ${
                          h.status === 'acknowledged' ? 'bg-[#1054AE]/15 text-[#F2F7FF]' : 'bg-[#1054AE]/15 text-[#F2F7FF]'
                        }`}>
                          {h.status === 'acknowledged' ? 'ACK' : 'PENDING'}
                        </span>
                        {isExpanded ? <ChevronUp size={16} className="text-[#9FB3C8]" /> : <ChevronDown size={16} className="text-[#9FB3C8]" />}
                      </div>
                    </button>

                    {isExpanded && (
                      <div className="px-4 pb-4 border-t border-[#445E77] space-y-3">
                        <div className="flex flex-wrap justify-end gap-2 pt-3">
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            onClick={() => handlePrintThermalZTape(h)}
                            className="min-h-[44px] px-3 py-1.5 text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5"
                          >
                            <Printer size={13} /> Print Cage Z-Tape
                          </SatinButton>
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            onClick={() => handlePrintHandoff(h)}
                            className="min-h-[44px] px-3 py-1.5 text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5"
                          >
                            <Printer size={13} /> Print Handoff
                          </SatinButton>
                        </div>

                        {/* Floor snapshot */}
                        <div className="grid grid-cols-4 gap-2">
                          {[
                            { label: 'Tables', val: h.open_tables_count, icon: LayoutGrid, color: '#F2F7FF' },
                            { label: 'Players', val: h.active_players_count, icon: Users, color: '#F2F7FF' },
                            { label: 'Waiting', val: h.waitlist_count, icon: Clock, color: '#F2F7FF' },
                            { label: 'Incidents', val: h.open_incidents_count, icon: AlertTriangle, color: '#EF4444' },
                          ].map((s) => (
                            <div key={s.label} className="text-center py-2 px-1 bg-[#040D18] rounded-lg">
                              <s.icon size={14} color={s.color} style={{ margin: '0 auto 2px' }} />
                              <div className="text-white text-lg font-extrabold">{s.val}</div>
                              <div className="text-[#9FB3C8] text-xs">{s.label}</div>
                            </div>
                          ))}
                        </div>

                        {/* Cage bankroll snapshot (SH-P1-1) */}
                        {cage && (
                          <div className="bg-[#040D18] border border-[#2A4560] rounded-lg p-3 space-y-1.5">
                            <div className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">Cage Snapshot</div>
                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                              <div className="text-[#BDD0E2]">Net Drop: <strong className="text-[#F2F7FF]">{formatMoney(cage.net_drop)}</strong></div>
                              <div className="text-[#BDD0E2]">Opening Bank: {cage.opening_bank_recorded ? formatMoney(cage.opening_bank) : 'Unrecorded'}</div>
                              <div className="text-[#BDD0E2]">Outstanding Card Minutes: {cage.outstanding_card_minutes ?? 'Unknown'} · Reported Device Queue: {cage.device_pending_count ?? 'Unknown'}</div>
                              <div className="text-[#BDD0E2]">Expected Cash: <strong className="text-white">{formatMoney(cage.expected_cash_drawer)}</strong></div>
                              {cage.cash_drawer_count != null && (
                                <div className="text-[#BDD0E2]">Cash Count: <strong className="text-white">{formatMoney(cage.cash_drawer_count)}</strong></div>
                              )}
                              {cage.chip_rack_count != null && (
                                <div className="text-[#BDD0E2]">Chip Rack: <strong className="text-white">{formatMoney(cage.chip_rack_count)}</strong></div>
                              )}
                              {asArray(cage.drawers).map((d, i) => (
                                <div key={`${d.staff_name}-${i}`} data-testid="saved-handoff-drawer" className="text-[#BDD0E2] col-span-full">{d.staff_name}: {drawerLine(d)}</div>
                              ))}
                              {cage.cash_variance != null && (
                                <div className={Number(cage.cash_variance) === 0 ? 'text-[#F2F7FF]' : Number(cage.cash_variance) < 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}>
                                  Variance: <strong>{Number(cage.cash_variance) > 0 ? '+' : ''}{formatMoney(cage.cash_variance)}</strong>
                                </div>
                              )}
                            </div>
                          </div>
                        )}

                        {/* Manual Card Time Adjustments snapshot */}
                        {h.card_time_adjustments_snapshot && (
                          <div
                            data-testid="shift-handoff-card-time-saved"
                            className="bg-[#040D18] border border-[#2A4560] rounded-lg p-3 space-y-1 text-xs"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-[#F2F7FF]">
                                <Clock size={13} /> Manual Card Time Snapshot
                              </div>
                              <Link
                                href="/commander/reports/daily-summary?section=card-time"
                                className="min-h-[44px] inline-flex items-center underline text-[#F2F7FF] font-semibold"
                              >
                                Inspect Full Report
                              </Link>
                            </div>
                            <div className="text-[#BDD0E2]">
                              {asNumber(h.card_time_adjustments_snapshot.count, 0)} Entries · Added +{asNumber(h.card_time_adjustments_snapshot.added_minutes, 0)}m · Deducted -{asNumber(h.card_time_adjustments_snapshot.deducted_minutes, 0)}m · Reversed {asNumber(h.card_time_adjustments_snapshot.reversed_minutes, 0)}m ({asNumber(h.card_time_adjustments_snapshot.reversal_count, 0)}) · Net {formatSignedMinutes(h.card_time_adjustments_snapshot.net_minutes)}
                              {Number(h.card_time_adjustments_snapshot.hourly_rate) > 0 && h.card_time_adjustments_snapshot.estimated_value_net !== null && h.card_time_adjustments_snapshot.estimated_value_net !== undefined
                                ? ` (${formatSignedMoney(h.card_time_adjustments_snapshot.estimated_value_net)})`
                                : ''}
                              {asNumber(h.card_time_adjustments_snapshot.high_value_count, 0) > 0
                                ? ` · ${asNumber(h.card_time_adjustments_snapshot.high_value_count, 0)} High Value`
                                : ''}
                            </div>
                          </div>
                        )}

                        {/* TV Fleet Health snapshot */}
                        {h.tv_fleet_snapshot && Number(h.tv_fleet_snapshot.total) > 0 && (
                          <div
                            data-testid="shift-handoff-tv-fleet-saved"
                            className="bg-[#040D18] border border-[#2A4560] rounded-lg p-3 space-y-1 text-xs"
                          >
                            <div className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-[#F2F7FF]">
                              <Tv size={13} /> TV Fleet Snapshot
                            </div>
                            <div className="text-[#BDD0E2]">
                              {h.tv_fleet_snapshot.online}/{h.tv_fleet_snapshot.total} Online
                              {Number(h.tv_fleet_snapshot.offline) > 0 ? ` · ${h.tv_fleet_snapshot.offline} Offline` : ''}
                              {Number(h.tv_fleet_snapshot.degraded) > 0 ? ` · ${h.tv_fleet_snapshot.degraded} Degraded` : ''}
                              {Number(h.tv_fleet_snapshot.hdmi_off) > 0 ? ` · ${h.tv_fleet_snapshot.hdmi_off} HDMI Off` : ''}
                            </div>
                            {asArray(h.tv_fleet_snapshot.offline_names).length > 0 && (
                              <div className="text-[#EF4444]">
                                Offline TVs: {asArray(h.tv_fleet_snapshot.offline_names).join(', ')}
                              </div>
                            )}
                          </div>
                        )}

                        {/* Active promotions snapshot */}
                        {asArray(h.paused_tournaments_snapshot).length > 0 && (
                          <SatinPanel
                            as="section"
                            depth="row"
                            data-testid="shift-handoff-paused-tournaments-saved"
                            className="p-3 rounded-lg space-y-1.5 text-xs"
                          >
                            <div className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-[#F2F7FF]">
                              <Pause size={13} /> Paused Tournaments Snapshot ({asArray(h.paused_tournaments_snapshot).length})
                            </div>
                            <div className="space-y-1">
                              {asArray(h.paused_tournaments_snapshot).map((pt, idx) => (
                                <div
                                  key={pt.id || idx}
                                  className="flex items-center justify-between gap-2 flex-wrap px-2.5 py-1.5 rounded bg-[#040D18] border border-[#2A4560]"
                                >
                                  <div className="text-[#F2F7FF]">
                                    <strong>{pt.name || 'Tournament'}</strong> · {describePausedTournamentStatus(pt)} · <span className="text-[#BDD0E2]">{pt.pause_reason || 'No Reason Recorded'}</span>
                                  </div>
                                  <span className="font-bold text-[#F2F7FF]">{asNumber(pt.paused_minutes, 0)}m</span>
                                </div>
                              ))}
                            </div>
                          </SatinPanel>
                        )}
                        {promos.length > 0 && (
                          <div>
                            <div className="text-[#F2F7FF] text-xs font-bold mb-1 tracking-wider uppercase">Active Promotions</div>
                            <div className="flex flex-wrap gap-1.5">
                              {promos.map((p, i) => (
                                <span key={p.id || i} className="text-xs px-2 py-0.5 rounded bg-[#1054AE]/15 text-[#F2F7FF] font-medium">
                                  {p.name}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Table detail */}
                        {tables.length > 0 && (
                          <div>
                            <div className="text-[#9FB3C8] text-xs font-bold mb-2 tracking-wider uppercase">Table Snapshot</div>
                            <div className="flex flex-col gap-1">
                              {tables.map((t, i) => (
                                <div key={i} className="flex items-center gap-2 px-3 py-2 bg-[#040D18] rounded-lg text-xs">
                                  <span className="text-[#F2F7FF] font-bold min-w-[28px]">T{t.table_number}</span>
                                  <span className="flex-1 text-[#BDD0E2]">{t.game}</span>
                                  <span className={`font-bold ${t.players >= t.max_seats ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                                    {t.players}/{t.max_seats}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {outstanding.length > 0 && (
                          <section>
                            <h3 className="text-sm font-bold text-white">Open Items At Handoff</h3>
                            <ul className="text-sm text-[#BDD0E2] list-disc pl-5 break-words">
                              {outstanding.map((line, index) => <li key={index}>{line}</li>)}
                            </ul>
                          </section>
                        )}
                        {/* Notes sections */}
                        {h.notes && (
                          <div>
                            <div className="text-[#9FB3C8] text-xs font-bold mb-1 tracking-wider uppercase">Floor Notes</div>
                            <div className="text-[#F2F7FF] text-sm whitespace-pre-wrap leading-relaxed">{h.notes}</div>
                          </div>
                        )}
                        {h.issues && (
                          <div>
                            <div className="text-[#EF4444] text-xs font-bold mb-1 tracking-wider uppercase">Active Issues</div>
                            <div className="text-[#F2F7FF] text-sm whitespace-pre-wrap leading-relaxed bg-[#EF4444]/10 p-3 rounded-lg border border-[#EF4444]/25">{h.issues}</div>
                          </div>
                        )}
                        {h.vip_alerts && (
                          <div>
                            <div className="text-[#F2F7FF] text-xs font-bold mb-1 tracking-wider uppercase">VIP / Player Alerts</div>
                            <div className="text-[#F2F7FF] text-sm whitespace-pre-wrap leading-relaxed">{h.vip_alerts}</div>
                          </div>
                        )}
                        {h.pending_actions && (
                          <div>
                            <div className="text-[#F2F7FF] text-xs font-bold mb-1 tracking-wider uppercase">Pending Actions</div>
                            <div className="text-[#F2F7FF] text-sm whitespace-pre-wrap leading-relaxed">{h.pending_actions}</div>
                          </div>
                        )}

                        {/* Acknowledge button -> opens 4-digit PIN Counter-Signature Modal */}
                        {h.status === 'pending' && (
                          <SatinButton
                            variant="primary"
                            disabled={acknowledgingId === h.id}
                            onClick={() => { setAckModalHandoff(h); setAckPin(''); setAckPinError(''); }}
                            className="min-h-[44px] w-full py-3 text-sm font-bold flex items-center justify-center gap-2"
                          >
                            {acknowledgingId === h.id ? <Loader2 size={18} className="animate-spin" /> : <Lock size={16} />}
                            Acknowledge Handoff (PIN Sign-Off)
                          </SatinButton>
                        )}

                        {h.acknowledged_at && (
                          <div className="text-xs text-[#F2F7FF] font-semibold text-center pt-1">
                            Acknowledged By {h.incoming_staff_name} At {formatTime(h.acknowledged_at)}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 4-Digit PIN Counter-Signature Modal (SH-P1-2) */}
      {ackModalHandoff && (
        <SatinDialog
          id="shift-handoff-pin"
          open
          onDismiss={() => { if (!acknowledgingId) { closeAck(); } }}
          disableEscape={Boolean(acknowledgingId)}
          focusSheet
          labelledBy="shift-handoff-pin-title"
          sheetClassName="w-full max-w-sm p-6 space-y-4 text-center"
        >
          <h3 id="shift-handoff-pin-title" className="text-lg font-bold text-white">Incoming Shift PIN Sign-Off</h3>
          <p className="text-xs text-[#BDD0E2]">
            Enter Incoming Staff 4-Digit PIN To Counter-Sign Custody Transfer From {ackModalHandoff.outgoing_staff_name}
          </p>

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
                    ? 'border-[#1054AE] bg-[#0C55C0]/20 text-white'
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
                  className="min-h-[44px] py-3 text-lg font-semibold justify-center"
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
              onClick={() => { closeAck(); }}
              className="min-h-[44px] flex-1 py-2.5 text-sm font-semibold justify-center"
            >
              Cancel
            </SatinButton>
            <SatinButton
              variant="primary"
              disabled={ackPin.length !== 4 || Boolean(acknowledgingId)}
              onClick={submitAcknowledgeWithPin}
              className="min-h-[44px] flex-1 py-2.5 text-sm font-bold flex items-center justify-center gap-1.5"
            >
              {acknowledgingId ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />}
              Confirm PIN
            </SatinButton>
          </div>
        </SatinDialog>
      )}

      </CobaltWorkspace>
    </CommanderLayout>
  );
}
