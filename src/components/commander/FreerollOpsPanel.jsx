import { useState, useMemo, useCallback, useEffect } from 'react';
import Link from 'next/link';
import {
  CheckCircle2,
  AlertTriangle,
  Users,
  Send,
  Bell,
  UserMinus,
  Lock,
  History,
  Repeat,
  BookmarkPlus,
  Printer,
  Image as ImageIcon,
  Monitor,
  TrendingUp,
  Loader2,
  ChevronDown,
  ChevronUp,
  Trophy,
  FileText,
  GitMerge,
  Link2,
  Code2,
  HardDrive,
  RefreshCw,
  ExternalLink,
  BarChart3,
  DollarSign,
  Calculator,
  Scale,
  Download,
  Share2,
  Building2,
  Plus,
  Trash2,
  Copy,
  Check,
  X,
  Clock,
  Sparkles,
  Shield,
  Sliders,
} from 'lucide-react';
import * as freerollOpsLib from '../../lib/commander/freerollOperations';
import {
  computePayoutBreakdown,
  normalizeFreerollSettings,
} from '../../lib/commander/freerollTemplates';
import { playerStackSummary, qualificationReason, rosterStatus } from '../../lib/commander/freerollRoster';
import {
  loadOfflineFreerollRoster,
  getOfflineCheckInQueue,
  replayOfflineCheckInQueue,
} from '../../lib/commander/freerollOfflineCache';
import { commanderFetch } from '../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, readJson } from '../../lib/commander/apiShape';
import { broadcastChange } from '../../lib/commander/useCommanderSync';
import { SatinButton } from './shared/Satin';

const {
  computePreFlightReadiness,
  computeFreerollRoi,
  computeProgressivePool,
} = freerollOpsLib;

function extractError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  return fallback;
}

function formatSnapshotTime(iso) {
  if (!iso) return 'Recorded';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Recorded';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function broadcastFreerollSync(freerollId, action = 'ops_update') {
  if (typeof BroadcastChannel === 'undefined') return;
  const payload = { type: 'freeroll_updated', freeroll_id: freerollId, action, ts: Date.now() };
  for (const ch of ['commander_sync', 'commander-sync']) {
    try {
      const bc = new BroadcastChannel(ch);
      bc.postMessage(payload);
      bc.close();
    } catch {
      // Ignore BroadcastChannel errors
    }
  }
}

async function copyTextToClipboard(text) {
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    await navigator.clipboard.writeText(text);
    return true;
  }
  if (typeof document !== 'undefined') {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return Boolean(ok);
  }
  return false;
}

function popcount(mask) {
  let c = 0;
  let m = mask;
  while (m) {
    c += m & 1;
    m >>= 1;
  }
  return c;
}

/**
 * Exact Final-Table ICM (Malmuth-Harville bitmask DP), TDA Chip-Chop, and Even-Split calculator
 * for 2-9 finalists with automatic $600 (1099-MISC) / $5,000 (W-2G) IRS tax threshold flags.
 */
export function computeFinalTableChopSplit({
  method = 'icm',
  prizePool = 0,
  payouts = [],
  players = [],
} = {}) {
  const pool = Math.max(0, Math.round(Number(prizePool) || 0));
  const cleanPlayers = (Array.isArray(players) ? players : [])
    .slice(0, 9)
    .map((p, idx) => ({
      key: String(p?.key || p?.qualification_id || p?.id || `ft-${idx + 1}`),
      qualification_id: p?.qualification_id || p?.id || null,
      player_id: p?.player_id || null,
      player_name: String(p?.player_name || `Finalist ${idx + 1}`).trim() || `Finalist ${idx + 1}`,
      chips: Math.max(0, Number(p?.chips) || 0),
    }));

  const n = cleanPlayers.length;
  if (n === 0) return [];

  // Sort descending by chip stack for place assignment
  const indexed = cleanPlayers
    .map((p, origIdx) => ({ ...p, origIdx }))
    .sort((a, b) => b.chips - a.chips || a.origIdx - b.origIdx);

  const totalChips = indexed.reduce((s, p) => s + p.chips, 0);
  const rawShares = new Array(n).fill(0);

  if (pool <= 0) {
    return indexed.map((p, idx) => ({
      ...p,
      place: idx + 1,
      amount: 0,
      sharePct: 0,
      taxForm: null,
    }));
  }

  if (method === 'even' || totalChips <= 0) {
    for (let i = 0; i < n; i += 1) rawShares[i] = pool / n;
  } else if (method === 'chip_chop') {
    const rawPayoutAmounts = (Array.isArray(payouts) ? payouts : [])
      .slice(0, n)
      .map((r) => Math.max(0, Number(r?.amount ?? r) || 0));
    const payoutSum = rawPayoutAmounts.reduce((s, v) => s + v, 0);
    const scaledPayouts =
      payoutSum > 0
        ? rawPayoutAmounts.map((v) => (v / payoutSum) * pool)
        : [];
    const floorGuarantee =
      scaledPayouts.length >= n && scaledPayouts[n - 1] * n < pool
        ? scaledPayouts[n - 1]
        : 0;
    const remainderPool = Math.max(0, pool - floorGuarantee * n);
    for (let i = 0; i < n; i += 1) {
      rawShares[i] = floorGuarantee + (indexed[i].chips / totalChips) * remainderPool;
    }
  } else {
    // Malmuth-Harville ICM via O(N * 2^N) bitmask DP
    const rawPayoutAmounts = (Array.isArray(payouts) ? payouts : [])
      .slice(0, n)
      .map((r) => Math.max(0, Number(r?.amount ?? r) || 0))
      .filter((v) => v > 0);
    const effectivePayouts =
      rawPayoutAmounts.length > 0
        ? (() => {
            const pSum = rawPayoutAmounts.reduce((s, v) => s + v, 0);
            return rawPayoutAmounts.map((v) => (v / pSum) * pool);
          })()
        : [pool];

    const kMax = Math.min(n, effectivePayouts.length);
    const totalMasks = 1 << n;
    const maskProb = new Float64Array(totalMasks);
    maskProb[0] = 1.0;

    for (let mask = 0; mask < totalMasks; mask += 1) {
      const prob = maskProb[mask];
      if (prob <= 0) continue;
      const placed = popcount(mask);
      if (placed >= kMax) continue;

      let remChips = 0;
      for (let i = 0; i < n; i += 1) {
        if ((mask & (1 << i)) === 0) remChips += indexed[i].chips;
      }

      if (remChips <= 0) {
        const remCount = n - placed;
        const uniformP = prob / Math.max(1, remCount);
        for (let i = 0; i < n; i += 1) {
          if ((mask & (1 << i)) === 0) {
            rawShares[i] += uniformP * effectivePayouts[placed];
            maskProb[mask | (1 << i)] += uniformP;
          }
        }
        continue;
      }

      for (let i = 0; i < n; i += 1) {
        if ((mask & (1 << i)) === 0 && indexed[i].chips > 0) {
          const pFinishHere = prob * (indexed[i].chips / remChips);
          rawShares[i] += pFinishHere * effectivePayouts[placed];
          maskProb[mask | (1 << i)] += pFinishHere;
        }
      }
    }
  }

  // Round cleanly to whole dollars summing exactly to pool
  const floored = rawShares.map((v) => Math.floor(v));
  let remainder = pool - floored.reduce((s, v) => s + v, 0);
  const byFraction = rawShares
    .map((v, i) => ({ i, frac: v - floored[i] }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);

  for (let r = 0; r < byFraction.length && remainder > 0; r += 1) {
    floored[byFraction[r].i] += 1;
    remainder -= 1;
  }

  return indexed.map((p, idx) => {
    const amount = Math.max(0, floored[idx]);
    const sharePct = pool > 0 ? Math.round((amount / pool) * 1000) / 10 : 0;
    const taxForm = amount >= 5000 ? 'W-2G' : amount >= 600 ? '1099-MISC' : null;
    return {
      ...p,
      place: idx + 1,
      amount,
      sharePct,
      taxForm,
    };
  });
}

function buildSocialBubbleCaption(freeroll, rows, progressivePool, venueName) {
  const club = String(venueName || freeroll?.venue_name || 'Club Commander Poker Room').trim();
  const name = String(freeroll?.name || 'Club Free Roll').trim();
  const pool = Math.round(Number(progressivePool?.effectivePrizePool || freeroll?.prize_pool) || 0);
  const poolText = pool > 0 ? `$${pool.toLocaleString('en-US')} GTD` : 'Free Entry';
  const list = Array.isArray(rows) ? rows : [];
  const qualCount = list.filter((r) => r?.is_qualified && !r?.is_alternate).length || Number(freeroll?.qualified_count) || 0;
  const bubbleCount = list.filter((r) => !r?.is_qualified && !r?.is_alternate).length;
  const threshold = Number(freeroll?.qualification_threshold) || 0;
  const qType = freeroll?.qualification_type || 'cash_hours';
  const unit = qType === 'tournament_points' ? 'Points' : qType === 'high_hand' ? 'High-Hand Hits' : 'Cash Hours';

  const parts = [
    `${club}: ${name} (${poolText})`,
    `${qualCount} Seats Locked In${bubbleCount > 0 ? ` | ${bubbleCount} Players Chasing On The Bubble` : ''}.`,
    threshold > 0 ? `Qualification Target: ${threshold} ${unit}.` : 'Open Qualification Race Live Now.',
    'Track Your Live Hours & Confirm Your Seat In Smarter.Poker Club Commander. #SmarterPoker #PokerFreeroll',
  ];
  return parts.join(' ');
}

function downloadSocialStory9x16Fallback(freeroll, rows, progressivePool, venueName) {
  if (typeof document === 'undefined') return { ok: false };
  const W = 1080;
  const H = 1920;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { ok: false };

  const club = String(venueName || freeroll?.venue_name || 'POKER ROOM').trim().toUpperCase();
  const eventName = String(freeroll?.name || 'Club Free Roll').trim();
  const pool = Math.round(Number(progressivePool?.effectivePrizePool || freeroll?.prize_pool) || 0);
  const poolCallout = pool > 0 ? `$${pool.toLocaleString('en-US')} GTD` : 'FREE ENTRY';
  const list = Array.isArray(rows) ? rows : [];
  const qualCount = list.filter((r) => r?.is_qualified && !r?.is_alternate).length || Number(freeroll?.qualified_count) || 0;
  const bubbleRows = list
    .filter((r) => !r?.is_qualified && !r?.is_alternate)
    .sort((a, b) => (Number(b.hours_logged) || 0) - (Number(a.hours_logged) || 0))
    .slice(0, 4);

  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#0D192E');
  bg.addColorStop(0.5, '#132240');
  bg.addColorStop(1, '#0D192E');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = '#1054AE';
  ctx.lineWidth = 6;
  ctx.strokeRect(44, 44, W - 88, H - 88);

  ctx.fillStyle = '#1054AE';
  ctx.fillRect(80, 110, W - 160, 96);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 36px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(club.slice(0, 34), W / 2, 158);

  ctx.fillStyle = '#BDD0E2';
  ctx.font = '800 28px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText('LIVE FREE ROLL RACE & BUBBLE WATCH', W / 2, 275);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '900 58px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(eventName.slice(0, 28), W / 2, 365);

  ctx.fillStyle = '#1054AE';
  ctx.fillRect(100, 450, W - 200, 220);
  ctx.strokeStyle = '#BDD0E2';
  ctx.lineWidth = 3;
  ctx.strokeRect(100, 450, W - 200, 220);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '900 104px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(poolCallout, W / 2, 545);
  ctx.fillStyle = '#F2F7FF';
  ctx.font = '700 30px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(`${qualCount} QUALIFIED SEATS LOCKED IN`, W / 2, 625);

  ctx.fillStyle = '#F2F7FF';
  ctx.font = '800 34px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText('ON THE BUBBLE SPOTLIGHT', W / 2, 770);

  if (bubbleRows.length === 0) {
    ctx.fillStyle = '#BDD0E2';
    ctx.font = '700 30px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText('Swipe In At Any Cash Table To Join The Race', W / 2, 920);
  } else {
    bubbleRows.forEach((b, idx) => {
      const y = 835 + idx * 140;
      ctx.fillStyle = '#132240';
      ctx.fillRect(110, y, W - 220, 112);
      ctx.strokeStyle = '#445E77';
      ctx.lineWidth = 2;
      ctx.strokeRect(110, y, W - 220, 112);

      const rawName = String(b.player_name || 'Member').trim();
      const parts = rawName.split(/\s+/);
      const masked = parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : rawName;
      const hrs = Number(b.hours_logged) || 0;

      ctx.textAlign = 'left';
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '800 34px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.fillText(`#${idx + 1}  ${masked}`, 150, y + 56);

      ctx.textAlign = 'right';
      ctx.fillStyle = '#BDD0E2';
      ctx.font = '700 30px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.fillText(`${hrs.toFixed(1)} Hrs Logged`, W - 150, y + 56);
    });
  }

  ctx.textAlign = 'center';
  ctx.fillStyle = '#BDD0E2';
  ctx.font = '700 28px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText('Powered By Smarter.Poker Club Commander', W / 2, H - 110);

  const slug =
    eventName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'freeroll';
  const filename = `${slug}-story-9x16.png`;
  try {
    const dataUrl = canvas.toDataURL('image/png');
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    return { ok: true, filename };
  } catch {
    return { ok: false, filename };
  }
}

export default function FreerollOpsPanel({
  freeroll,
  rows = [],
  venueName = 'Poker Room',
  onRefresh,
  onToast,
  onOpenTv,
  onSaveVenueTemplate,
  onRequestConfirm,
}) {
  const settings = useMemo(() => normalizeFreerollSettings(freeroll?.settings), [freeroll?.settings]);

  const [busyAction, setBusyAction] = useState(null);
  const [showSnapshots, setShowSnapshots] = useState(false);
  const [snapshots, setSnapshots] = useState([]);
  const [snapshotsLoading, setSnapshotsLoading] = useState(false);
  const [snapshotsLoaded, setSnapshotsLoaded] = useState(false);

  const [seriesTrend, setSeriesTrend] = useState(null);
  const [sameVenueFlights, setSameVenueFlights] = useState([]);
  const [syncedWinners, setSyncedWinners] = useState(() =>
    Array.isArray(freeroll?.completed_winners) ? freeroll.completed_winners : []
  );

  // Inline Expandable Drawers
  const [showTaxDrawer, setShowTaxDrawer] = useState(false);
  const [taxForm, setTaxForm] = useState({
    player_id: '',
    gross_amount: '',
    notes: '',
  });

  const [showMergeDrawer, setShowMergeDrawer] = useState(false);
  const [selectedFlightIds, setSelectedFlightIds] = useState([]);

  // Phase 4: Final-Table ICM / Chip-Chop Calculator Drawer
  const [showChopDrawer, setShowChopDrawer] = useState(false);
  const [chopMethod, setChopMethod] = useState('icm');
  const [chopPoolInput, setChopPoolInput] = useState('');
  const [chopPlayers, setChopPlayers] = useState([]);
  const [chopEdited, setChopEdited] = useState(false);

  // Phase 4: Missing-Hours Dispute Review Queue
  const [showDisputesDrawer, setShowDisputesDrawer] = useState(false);
  const [disputes, setDisputes] = useState([]);
  const [disputesLoading, setDisputesLoading] = useState(false);
  const [approvedMinutesById, setApprovedMinutesById] = useState({});
  const [reviewingDisputeId, setReviewingDisputeId] = useState(null);

  // Phase 4: Social Story & Caption Drawer
  const [showSocialDrawer, setShowSocialDrawer] = useState(false);

  // Phase 4: Multi-Venue Enterprise ROI Rollup
  const [showEnterpriseRoi, setShowEnterpriseRoi] = useState(false);
  const [enterpriseRoi, setEnterpriseRoi] = useState(null);
  const [enterpriseRoiLoading, setEnterpriseRoiLoading] = useState(false);

  // Phase 5: Alternate Call-Up 5-Minute Countdown
  const [activeCallup, setActiveCallup] = useState(() =>
    freeroll?.alternate_call_state?.active ? freeroll.alternate_call_state : null
  );
  const [callupNowMs, setCallupNowMs] = useState(0);

  // Phase 5: Safe "Simulate Event Day" Dry-Run Drawer
  const [showDryRunDrawer, setShowDryRunDrawer] = useState(false);
  const [dryRunForm, setDryRunForm] = useState(() => ({
    qualification_threshold: String(freeroll?.qualification_threshold ?? 20),
    prize_pool: String(freeroll?.prize_pool ?? 5000),
    seats_per_table: String(settings.rsvp?.seats_per_table ?? settings.podium?.max_seats_per_table ?? 9),
  }));
  const [dryRunResult, setDryRunResult] = useState(null);
  const [dryRunLoading, setDryRunLoading] = useState(false);

  // Phase 5: Historical Turnout & Threshold Optimizer Drawer
  const [showOptimizerDrawer, setShowOptimizerDrawer] = useState(false);
  const [optimizerData, setOptimizerData] = useState(null);
  const [optimizerLoading, setOptimizerLoading] = useState(false);

  // Phase 5: Winner Spotlight Recap & Sponsor ROI
  const [winnerRecap, setWinnerRecap] = useState(() => freeroll?.winner_recap_payload || null);
  const [sponsorStats, setSponsorStats] = useState(() => ({
    impressions: Number(freeroll?.sponsor_impressions ?? freeroll?.settings?.sponsor?.impressions ?? 0) || 0,
    clicks: Number(freeroll?.sponsor_clicks ?? freeroll?.settings?.sponsor?.clicks ?? 0) || 0,
  }));

  // Offline cache status & pending check-in queue
  const [offlineMeta, setOfflineMeta] = useState(null);
  const [pendingOfflineCount, setPendingOfflineCount] = useState(0);

  const readiness = useMemo(() => computePreFlightReadiness(freeroll, rows), [freeroll, rows]);
  const roi = useMemo(() => computeFreerollRoi(freeroll, rows), [freeroll, rows]);
  const progressivePool = useMemo(() => {
    const computed = computeProgressivePool(freeroll, roi.totalHoursLogged);
    const storedAccrued = Math.max(0, Number(freeroll?.progressive_pool_accrued) || 0);
    const accruedAmount = Math.max(computed.accruedAmount, storedAccrued);
    return {
      ...computed,
      accruedAmount,
      effectivePrizePool: Math.round((computed.basePool + accruedAmount) * 100) / 100,
    };
  }, [freeroll, roi.totalHoursLogged]);

  const notify = useCallback(
    (type, msg) => {
      if (onToast) onToast(type, msg);
    },
    [onToast]
  );

  // Seed Chop finalists from checked-in or top qualified roster rows
  useEffect(() => {
    if (chopEdited) return;
    const defaultPool = Math.round(progressivePool.effectivePrizePool || Number(freeroll?.prize_pool) || 0);
    setChopPoolInput(String(defaultPool));

    const checkedIn = rows.filter((r) => Boolean(r?.attendance?.checked_in_at || r?.checked_in_at));
    const qualified = rows.filter((r) => Boolean(r?.is_qualified && !r?.is_alternate));
    const source = checkedIn.length >= 2 ? checkedIn : qualified;

    if (source.length >= 2) {
      const seeded = source.slice(0, 9).map((r, idx) => {
        const stack = playerStackSummary(freeroll, r);
        return {
          key: String(r.id || `ft-${idx + 1}`),
          qualification_id: r.id || null,
          player_id: r.player_id || null,
          player_name: r.player_name || `Finalist ${idx + 1}`,
          chips: String(Number(r.bagged_chips) > 0 ? Number(r.bagged_chips) : stack.totalChips || 15000),
        };
      });
      setChopPlayers(seeded);
    } else {
      setChopPlayers([
        { key: 'ft-1', qualification_id: null, player_id: null, player_name: 'Finalist 1', chips: '50000' },
        { key: 'ft-2', qualification_id: null, player_id: null, player_name: 'Finalist 2', chips: '30000' },
        { key: 'ft-3', qualification_id: null, player_id: null, player_name: 'Finalist 3', chips: '20000' },
      ]);
    }
  }, [rows, freeroll, progressivePool.effectivePrizePool, chopEdited]);

  const scheduledPayouts = useMemo(
    () =>
      computePayoutBreakdown(
        Number(chopPoolInput) || progressivePool.effectivePrizePool || Number(freeroll?.prize_pool) || 0,
        settings.payout_config
      ),
    [chopPoolInput, progressivePool.effectivePrizePool, freeroll?.prize_pool, settings.payout_config]
  );

  const chopPreview = useMemo(() => {
    const pool = Math.max(
      0,
      Number(chopPoolInput) || progressivePool.effectivePrizePool || Number(freeroll?.prize_pool) || 0
    );
    return computeFinalTableChopSplit({
      method: chopMethod,
      prizePool: pool,
      payouts: scheduledPayouts,
      players: chopPlayers,
    });
  }, [chopMethod, chopPoolInput, progressivePool.effectivePrizePool, freeroll?.prize_pool, scheduledPayouts, chopPlayers]);

  const refreshOfflineStatus = useCallback(() => {
    if (!freeroll?.id) {
      setOfflineMeta(null);
      setPendingOfflineCount(0);
      return;
    }
    const cached = loadOfflineFreerollRoster(freeroll.id);
    setOfflineMeta(cached ? { savedAt: cached.savedAt, count: cached.rows.length } : null);
    setPendingOfflineCount(getOfflineCheckInQueue(freeroll.id).length);
  }, [freeroll?.id]);

  useEffect(() => {
    refreshOfflineStatus();
  }, [refreshOfflineStatus, rows.length]);

  useEffect(() => {
    if (Array.isArray(freeroll?.completed_winners) && freeroll.completed_winners.length > 0) {
      setSyncedWinners(freeroll.completed_winners);
    }
  }, [freeroll?.completed_winners]);

  const fetchOperations = useCallback(
    async (silent = false) => {
      if (!freeroll?.id) return;
      setSnapshotsLoading(true);
      try {
        const res = await commanderFetch(`/api/commander/freerolls/${freeroll.id}/operations`);
        const json = await readJson(res);
        if (apiFailed(res, json)) {
          if (!silent) notify('error', extractError(json, 'Could Not Load Operations Data'));
          return;
        }
        const d = apiData(json);
        setSnapshots(asArray(d.snapshots));
        if (d.series_trend && typeof d.series_trend === 'object') {
          setSeriesTrend(d.series_trend);
        }
        setSameVenueFlights(asArray(d.same_venue_flights));
        if (Array.isArray(d.completed_winners) && d.completed_winners.length > 0) {
          setSyncedWinners(d.completed_winners);
        }
        const callupObj =
          (d.alternate_call_state?.active ? d.alternate_call_state : null) ||
          d.active_alternate_callup ||
          d.alternate_callup ||
          d.active_callup ||
          null;
        if (callupObj && typeof callupObj === 'object' && (callupObj.player_name || callupObj.qualification_id)) {
          setActiveCallup(callupObj);
        } else if (d.alternate_call_state?.active === false || d.active_alternate_callup === null) {
          setActiveCallup(null);
        }
        if (d.winner_recap_payload && typeof d.winner_recap_payload === 'object') {
          setWinnerRecap(d.winner_recap_payload);
        }
        if (d.sponsor_impressions !== undefined || d.sponsor_clicks !== undefined) {
          setSponsorStats({
            impressions: Number(d.sponsor_impressions) || 0,
            clicks: Number(d.sponsor_clicks) || 0,
          });
        }
        setSnapshotsLoaded(true);
      } catch {
        if (!silent) notify('error', 'Network Error Loading Operations Data');
      } finally {
        setSnapshotsLoading(false);
      }
    },
    [freeroll?.id, notify]
  );

  const fetchDisputes = useCallback(
    async (silent = true) => {
      if (!freeroll?.id) return;
      setDisputesLoading(true);
      try {
        const res = await commanderFetch(
          `/api/commander/freerolls/disputes?freeroll_id=${encodeURIComponent(freeroll.id)}`
        );
        if (res?.status === 404) {
          setDisputes([]);
          return;
        }
        const json = await readJson(res);
        if (apiFailed(res, json)) {
          if (!silent) notify('error', extractError(json, 'Could Not Load Missing-Hours Disputes'));
          return;
        }
        const d = apiData(json);
        const list =
          asArray(d.disputes).length > 0
            ? asArray(d.disputes)
            : asArray(d.claims).length > 0
              ? asArray(d.claims)
              : asArray(json?.data);
        setDisputes(list);
        setApprovedMinutesById((prev) => {
          const next = { ...prev };
          for (const item of list) {
            if (item?.id && next[item.id] === undefined) {
              next[item.id] = String(item.claimed_minutes ?? 60);
            }
          }
          return next;
        });
      } catch {
        if (!silent) notify('error', 'Network Error Loading Disputes');
      } finally {
        setDisputesLoading(false);
      }
    },
    [freeroll?.id, notify]
  );

  const fetchEnterpriseRoi = useCallback(async () => {
    setEnterpriseRoiLoading(true);
    try {
      const res = await commanderFetch('/api/commander/freerolls/enterprise-roi');
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        notify('error', extractError(json, 'Could Not Load Enterprise Network ROI'));
        return;
      }
      setEnterpriseRoi(apiData(json));
    } catch {
      notify('error', 'Network Error Loading Enterprise Network ROI');
    } finally {
      setEnterpriseRoiLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    fetchOperations(true);
    fetchDisputes(true);
  }, [fetchOperations, fetchDisputes]);

  // Sync Alternate Call-Up & Winner Recap when freeroll prop updates
  useEffect(() => {
    if (freeroll?.alternate_call_state?.active) {
      setActiveCallup(freeroll.alternate_call_state);
    } else if (freeroll?.alternate_call_state && freeroll.alternate_call_state.active === false) {
      setActiveCallup(null);
    }
  }, [freeroll?.alternate_call_state]);

  useEffect(() => {
    if (freeroll?.winner_recap_payload) {
      setWinnerRecap(freeroll.winner_recap_payload);
    }
  }, [freeroll?.winner_recap_payload]);

  // Live 1-second tick for Alternate Call-Up countdown
  useEffect(() => {
    if (!activeCallup?.expires_at) return undefined;
    setCallupNowMs(Date.now());
    const id = setInterval(() => setCallupNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [activeCallup?.expires_at]);

  // Sync sponsor ROI metrics when freeroll prop updates
  useEffect(() => {
    const imp = Number(freeroll?.sponsor_impressions ?? freeroll?.settings?.sponsor?.impressions ?? 0) || 0;
    const clk = Number(freeroll?.sponsor_clicks ?? freeroll?.settings?.sponsor?.clicks ?? 0) || 0;
    if (imp > 0 || clk > 0) {
      setSponsorStats({ impressions: imp, clicks: clk });
    }
  }, [freeroll?.sponsor_impressions, freeroll?.sponsor_clicks, freeroll?.settings?.sponsor?.impressions, freeroll?.settings?.sponsor?.clicks]);

  const callupCountdownText = useMemo(() => {
    if (!activeCallup?.expires_at) return '';
    const diffSec = Math.max(0, Math.floor((new Date(activeCallup.expires_at).getTime() - callupNowMs) / 1000));
    const mins = Math.floor(diffSec / 60);
    const secs = diffSec % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }, [activeCallup?.expires_at, callupNowMs]);

  const handleCallNextAlternate = async () => {
    const d = await runOperation('call_next_alternate', 'Next Alternate Paged With Live Claim Countdown');
    if (!d) return;
    const called =
      (d.alternate_call_state?.active ? d.alternate_call_state : null) ||
      d.called ||
      d.called_alternate ||
      d.active_alternate_callup ||
      d.alternate_callup ||
      d.callup ||
      d.alternate ||
      null;
    if (called && typeof called === 'object') {
      setActiveCallup(called);
    } else if (d.player_name) {
      setActiveCallup({
        qualification_id: d.qualification_id || null,
        player_name: d.player_name,
        expires_at: d.expires_at || new Date(Date.now() + 5 * 60 * 1000).toISOString(),
        countdown_minutes: d.countdown_minutes || settings.alternate_callup?.claim_countdown_minutes || 5,
      });
    }
  };

  const handleClaimCalledAlternate = async () => {
    const d = await runOperation('claim_called_alternate', 'Alternate Seat Marked Claimed', {
      qualification_id: activeCallup?.qualification_id || undefined,
    });
    if (d) {
      setActiveCallup(null);
    }
  };

  const handleExpireCalledAlternate = async () => {
    const d = await runOperation('expire_called_alternate', 'Alternate Call-Up Expired & Next Alternate Checked', {
      qualification_id: activeCallup?.qualification_id || undefined,
    });
    if (!d) return;
    const nextCalled =
      (d.alternate_call_state?.active ? d.alternate_call_state : null) ||
      d.called ||
      d.next_alternate ||
      d.called_alternate ||
      d.active_alternate_callup ||
      d.callup ||
      null;
    setActiveCallup(nextCalled && typeof nextCalled === 'object' ? nextCalled : null);
  };

  const handleRunDryRunSimulation = async () => {
    if (!freeroll?.id || dryRunLoading) return;
    setDryRunLoading(true);
    try {
      const res = await commanderFetch(`/api/commander/freerolls/${freeroll.id}/simulate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          qualification_threshold: Number(dryRunForm.qualification_threshold) || 0,
          prize_pool: Number(dryRunForm.prize_pool) || 0,
          seats_per_table: Math.max(6, Math.min(10, Number(dryRunForm.seats_per_table) || 9)),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        notify('error', extractError(json, 'Could Not Run Dry-Run Simulation'));
        return;
      }
      setDryRunResult(apiData(json));
      notify('success', 'Read-Only Event-Day Dry-Run Simulation Complete');
    } catch {
      notify('error', 'Network Error Running Dry-Run Simulation');
    } finally {
      setDryRunLoading(false);
    }
  };

  const fetchOptimizerData = useCallback(async () => {
    if (!freeroll?.id) return;
    setOptimizerLoading(true);
    try {
      const res = await commanderFetch(`/api/commander/freerolls/${freeroll.id}/optimizer`);
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        notify('error', extractError(json, 'Could Not Load Turnout & Threshold Optimizer'));
        return;
      }
      setOptimizerData(apiData(json));
    } catch {
      notify('error', 'Network Error Loading Turnout Optimizer');
    } finally {
      setOptimizerLoading(false);
    }
  }, [freeroll?.id, notify]);

  const handleToggleOptimizer = async () => {
    const next = !showOptimizerDrawer;
    setShowOptimizerDrawer(next);
    if (next && !optimizerData) {
      await fetchOptimizerData();
    }
  };

  const handleOpenComplianceUrl = async (url, label) => {
    if (typeof window === 'undefined' || !url || busyAction) return;
    const isCsv = /[?&]format=(iris_csv|csv)\b/i.test(url);
    const isHtml = /[?&]format=(html|tax_form_html)\b/i.test(url);
    setBusyAction(`compliance_${label}`);
    try {
      const res = await commanderFetch(url);
      if (!res || !res.ok) {
        const json = await readJson(res).catch(() => null);
        notify('error', extractError(json, `Could Not Load ${label}`));
        return;
      }
      const text = await res.text();
      const slug =
        String(freeroll?.name || 'freeroll')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'freeroll';

      if (isCsv) {
        const disposition = res.headers?.get?.('content-disposition') || '';
        const matchName = disposition.match(/filename="?([^";]+)"?/i);
        const defaultName = url.includes('iris_csv')
          ? `${slug}-irs-iris-tax-batch.csv`
          : `${slug}-dealer-toke-pool.csv`;
        const filename = matchName?.[1] || defaultName;
        const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
        const blobUrl = URL.createObjectURL(blob);
        try {
          const link = document.createElement('a');
          link.href = blobUrl;
          link.download = filename;
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
        } finally {
          URL.revokeObjectURL(blobUrl);
        }
        notify('success', `${label} Downloaded`);
        return;
      }

      if (isHtml || !isCsv) {
        const blob = new Blob([text], { type: 'text/html;charset=utf-8' });
        const blobUrl = URL.createObjectURL(blob);
        const opened = window.open(blobUrl, '_blank', 'noopener,noreferrer');
        if (!opened) {
          URL.revokeObjectURL(blobUrl);
          notify('error', `Pop-Up Blocked While Opening ${label}`);
          return;
        }
        setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
        notify('success', `${label} Opened`);
      }
    } catch {
      notify('error', `Network Error Loading ${label}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateWinnerRecap = async () => {
    const d = await runOperation('generate_winner_recap', 'Winner Spotlight Recap Generated');
    if (d) {
      setWinnerRecap(d.winner_recap_payload || d.recap || d.winner_recap || d);
    }
  };

  const handleToggleSnapshots = async () => {
    const next = !showSnapshots;
    setShowSnapshots(next);
    if (next && !snapshotsLoaded) {
      await fetchOperations(false);
    }
  };

  const handleToggleDisputes = async () => {
    const next = !showDisputesDrawer;
    setShowDisputesDrawer(next);
    if (next) {
      await fetchDisputes(false);
    }
  };

  const handleToggleEnterpriseRoi = async () => {
    const next = !showEnterpriseRoi;
    setShowEnterpriseRoi(next);
    if (next && !enterpriseRoi) {
      await fetchEnterpriseRoi();
    }
  };

  const runOperation = async (action, successFallback, extraBody = {}) => {
    if (busyAction || !freeroll?.id) return null;
    setBusyAction(action);
    try {
      const res = await commanderFetch(`/api/commander/freerolls/${freeroll.id}/operations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extraBody }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        notify('error', extractError(json, 'Operation Failed'));
        return null;
      }
      const d = apiData(json);
      notify('success', json?.message || d?.message || successFallback);
      broadcastChange('freeroll-attendance');
      broadcastFreerollSync(freeroll.id, action);
      if (action === 'freeze_snapshot' && showSnapshots) {
        await fetchOperations(true);
      }
      if (onRefresh) await onRefresh();
      return d;
    } catch {
      notify('error', 'Network Error Running Operation');
      return null;
    } finally {
      setBusyAction(null);
    }
  };

  const handleRecordOfficialChop = async () => {
    if (chopPlayers.length < 2 || chopPlayers.length > 9) {
      notify('error', 'Final-Table Chop Requires Between 2 And 9 Remaining Players');
      return;
    }
    const pool = Math.max(
      0,
      Number(chopPoolInput) || progressivePool.effectivePrizePool || Number(freeroll?.prize_pool) || 0
    );
    const d = await runOperation(
      'record_final_table_chop',
      `Official ${chopMethod.toUpperCase()} Chop Recorded For ${chopPreview.length} Finalists`,
      {
        chop_method: chopMethod,
        method: chopMethod,
        prize_pool: pool,
        payouts: chopPreview.map((row) => ({
          place: row.place,
          qualification_id: row.qualification_id || null,
          player_id: row.player_id || null,
          player_name: row.player_name,
          chips: row.chips,
          amount: row.amount,
          payout_amount: row.amount,
          tax_form: row.taxForm,
        })),
      }
    );
    if (d) {
      setSyncedWinners(
        chopPreview.map((r) => ({
          place: r.place,
          finish_position: r.place,
          player_id: r.player_id,
          player_name: r.player_name,
          payout_amount: r.amount,
        }))
      );
      await fetchOperations(true);
    }
  };

  const handleReviewDispute = async (dispute, decision) => {
    if (reviewingDisputeId || !dispute?.id) return;
    setReviewingDisputeId(dispute.id);
    try {
      const approvedMins =
        decision === 'approved'
          ? Math.max(0, Number(approvedMinutesById[dispute.id] ?? dispute.claimed_minutes ?? 0) || 0)
          : 0;
      const res = await commanderFetch('/api/commander/freerolls/disputes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'review',
          dispute_id: dispute.id,
          id: dispute.id,
          freeroll_id: freeroll.id,
          decision,
          status: decision,
          approved_minutes: approvedMins,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        notify('error', extractError(json, 'Could Not Update Dispute Status'));
        return;
      }
      notify(
        'success',
        decision === 'approved'
          ? `Approved +${approvedMins} Minutes For ${dispute.player_name || 'Player'}`
          : `Rejected Missing-Hours Claim For ${dispute.player_name || 'Player'}`
      );
      await fetchDisputes(true);
      broadcastChange('freeroll-attendance');
      broadcastFreerollSync(freeroll.id, 'dispute_reviewed');
      if (onRefresh) await onRefresh();
    } catch {
      notify('error', 'Network Error Reviewing Dispute');
    } finally {
      setReviewingDisputeId(null);
    }
  };

  const handleCpaCsvExport = async (kind) => {
    if (busyAction) return;
    setBusyAction(`csv_${kind}`);
    try {
      const exportsMod = await import('../../lib/commander/freerollExports');
      const { downloadCsv } = await import('../../lib/commander/reportExport');
      const slug =
        String(freeroll?.name || 'freeroll')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'freeroll';

      if (kind === 'qualifiers') {
        if (typeof exportsMod.downloadQualifiersAuditCsv === 'function') {
          await exportsMod.downloadQualifiersAuditCsv(freeroll, rows, venueName);
        } else {
          downloadCsv({
            filename: `${slug}-qualifiers-audit.csv`,
            headers: [
              'Rank',
              'Player Name',
              'Player ID',
              'Status',
              'Tier',
              'Hours Logged',
              'Dispute Adjusted Minutes',
              'Points Earned',
              'Starting Chips',
              'Bonus Chips',
              'Total Stack',
              'Seat Assignment',
              'Integrity Score',
              'Integrity Flags',
              'Qualification Reason',
            ],
            rows: rows.map((r, idx) => {
              const stack = playerStackSummary(freeroll, r);
              const flags = Array.isArray(r.integrity_flags) ? r.integrity_flags.join('; ') : r.audit_flag || '';
              const seat =
                r.seat_draw_table && r.seat_draw_seat ? `T${r.seat_draw_table}-S${r.seat_draw_seat}` : '';
              return [
                r.seat_priority ?? idx + 1,
                r.player_name || 'Player',
                r.player_id || 'Walk-In',
                rosterStatus(r),
                stack.tierLabel,
                Number(r.hours_logged) || 0,
                Number(r.dispute_adjusted_minutes) || 0,
                Number(r.points_earned) || 0,
                stack.startingChips,
                stack.bonusChips,
                stack.totalChips,
                seat,
                r.integrity_score ?? 100,
                flags,
                qualificationReason(freeroll, r),
              ];
            }),
          });
        }
        notify('success', 'Qualifiers Audit CSV Exported');
      } else if (kind === 'financial') {
        if (typeof exportsMod.downloadFinancialReconciliationCsv === 'function') {
          await exportsMod.downloadFinancialReconciliationCsv(freeroll, rows, venueName);
        } else {
          downloadCsv({
            filename: `${slug}-financial-reconciliation.csv`,
            headers: [
              'Venue',
              'Event Name',
              'Funding Source',
              'Base Guarantee ($)',
              'Progressive Accrued ($)',
              'Effective Prize Pool ($)',
              'Sponsor Offset ($)',
              'Net House Cost ($)',
              'Dealer Add-On Count',
              'Dealer Add-On Collected ($)',
              'Total Cash Hours Logged',
              'Estimated Room Revenue ($)',
              'ROI Ratio',
            ],
            rows: [
              [
                venueName,
                freeroll?.name || 'Club Free Roll',
                settings.funding_source || 'promo_fund',
                progressivePool.basePool,
                progressivePool.accruedAmount,
                progressivePool.effectivePrizePool,
                roi.sponsorContribution,
                roi.netHouseCost,
                roi.dealerAddonCount,
                roi.dealerAddonRevenue,
                roi.totalHoursLogged,
                roi.estimatedRoomRevenue,
                roi.roiRatio !== null ? `${roi.roiRatio}x` : 'N/A',
              ],
            ],
          });
        }
        notify('success', 'Financial Reconciliation CSV Exported');
      } else if (kind === 'tax') {
        if (typeof exportsMod.downloadIrsTaxEventsCsv === 'function') {
          await exportsMod.downloadIrsTaxEventsCsv(freeroll, syncedWinners, venueName);
        } else {
          const sourceWinners =
            syncedWinners.length > 0
              ? syncedWinners.map((w, idx) => ({
                  place: w.finish_position ?? w.place ?? idx + 1,
                  player_name: w.player_name || `Finish #${idx + 1}`,
                  player_id: w.player_id || '',
                  amount: Math.max(0, Number(w.payout_amount ?? w.amount ?? w.gross_amount) || 0),
                }))
              : scheduledPayouts.map((p) => ({
                  place: p.place,
                  player_name: `Projected Place #${p.place}`,
                  player_id: '',
                  amount: p.amount,
                }));
          downloadCsv({
            filename: `${slug}-irs-tax-events.csv`,
            headers: [
              'Event Name',
              'Finish Place',
              'Player Name',
              'Player ID',
              'Gross Payout ($)',
              'IRS Form Required',
              'Reporting Threshold Flag',
            ],
            rows: sourceWinners.map((w) => {
              const form = w.amount >= 5000 ? 'W-2G' : w.amount >= 600 ? '1099-MISC' : 'Exempt';
              return [
                freeroll?.name || 'Club Free Roll',
                w.place,
                w.player_name,
                w.player_id,
                w.amount,
                form,
                w.amount >= 600 ? 'Collect W-9 & Gov ID' : 'Below $600 Threshold',
              ];
            }),
          });
        }
        notify('success', 'IRS Tax Events CSV Exported');
      }
    } catch (err) {
      notify('error', err?.message || 'Could Not Export CSV Report');
    } finally {
      setBusyAction(null);
    }
  };

  const socialCaption = useMemo(
    () => buildSocialBubbleCaption(freeroll, rows, progressivePool, venueName),
    [freeroll, rows, progressivePool, venueName]
  );

  const handleCopySocialCaption = async () => {
    try {
      await copyTextToClipboard(socialCaption);
      notify('success', 'Social Media Bubble Caption Copied To Clipboard');
    } catch {
      notify('error', 'Could Not Copy Social Caption');
    }
  };

  const handleDownloadSocialStory = async () => {
    if (busyAction) return;
    setBusyAction('social_story');
    try {
      const exportsMod = await import('../../lib/commander/freerollExports');
      if (typeof exportsMod.downloadFreerollSocialStory === 'function') {
        await exportsMod.downloadFreerollSocialStory(freeroll, rows, venueName);
      } else {
        downloadSocialStory9x16Fallback(freeroll, rows, progressivePool, venueName);
      }
      notify('success', '9:16 Social Story Graphic Downloaded');
    } catch (err) {
      notify('error', err?.message || 'Could Not Generate 9:16 Social Story');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncTournamentResults = async () => {
    const d = await runOperation(
      'sync_tournament_results',
      'Tournament Results Synced And Freeroll Marked Completed'
    );
    if (!d) return;
    const winners = asArray(d.winners || d.completed_winners || d.tax_flagged_winners);
    if (winners.length > 0) {
      setSyncedWinners(winners);
      const flaggedWinner = winners.find((w) => Number(w.payout_amount ?? w.amount ?? w.gross_amount ?? 0) >= 600);
      if (flaggedWinner) {
        const amt = Number(flaggedWinner.payout_amount ?? flaggedWinner.amount ?? flaggedWinner.gross_amount ?? 0);
        const formKind = amt >= 5000 ? 'W-2G' : '1099-MISC';
        setTaxForm({
          player_id: flaggedWinner.player_id || '',
          gross_amount: String(amt),
          notes: `${formKind} Freeroll Prize Payout - ${flaggedWinner.player_name || 'Winner'} (#${flaggedWinner.finish_position ?? flaggedWinner.place ?? 1} In ${freeroll.name})`,
        });
        setShowTaxDrawer(true);
      }
    }
    await fetchOperations(true);
  };

  const handleSubmitTaxEvent = async () => {
    const amt = Number(taxForm.gross_amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      notify('error', 'Enter A Valid Gross Prize Amount Greater Than $0');
      return;
    }
    const payload = {
      gross_amount: amt,
      ...(taxForm.player_id.trim() ? { player_id: taxForm.player_id.trim() } : {}),
      ...(taxForm.notes.trim() ? { notes: taxForm.notes.trim() } : {}),
    };
    const d = await runOperation('record_tax_event', 'Promotional Tax Event Recorded', payload);
    if (d) {
      setTaxForm({ player_id: '', gross_amount: '', notes: '' });
    }
  };

  const handleToggleFlight = (flightId) => {
    setSelectedFlightIds((prev) =>
      prev.includes(flightId) ? prev.filter((id) => id !== flightId) : [...prev, flightId]
    );
  };

  const handleMergeFlights = async () => {
    if (selectedFlightIds.length === 0) {
      notify('error', 'Select At Least One Source Day 1 Flight To Merge');
      return;
    }
    const d = await runOperation('merge_flights', 'Day 1 Flights Merged Into Finale Roster', {
      source_flight_ids: selectedFlightIds,
    });
    if (d) {
      setSelectedFlightIds([]);
      setShowMergeDrawer(false);
      await fetchOperations(true);
    }
  };

  const handleSeedTournament = async () => {
    if (busyAction || !freeroll?.id) return;
    setBusyAction('seed_tournament');
    try {
      const res = await commanderFetch(`/api/commander/freerolls/${freeroll.id}/seed-tournament`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        notify('error', extractError(json, 'Failed To Seed Roster Into Tournament'));
        return;
      }
      const d = apiData(json);
      const count = d?.seeded_count ?? d?.inserted_count ?? 0;
      notify('success', json?.message || `Seeded ${count} Checked-In Players Into Linked Tournament`);
      broadcastChange('tournaments');
      broadcastChange('freeroll-attendance');
      broadcastFreerollSync(freeroll.id, 'seed_tournament');
      if (onRefresh) await onRefresh();
    } catch {
      notify('error', 'Network Error Seeding Tournament Roster');
    } finally {
      setBusyAction(null);
    }
  };

  const handleReleaseUnclaimed = () => {
    const execute = () =>
      runOperation('release_unclaimed', 'Unclaimed Seats Released And Alternates Promoted');
    if (onRequestConfirm) {
      onRequestConfirm(
        'Release All Unclaimed Seats And Promote Standby Alternates? Checked-In Players Will Not Be Affected.',
        execute,
        { confirmLabel: 'Release Unclaimed Seats', variant: 'danger' }
      );
    } else {
      execute();
    }
  };

  const handleLinkPromoFund = () => {
    const execute = () =>
      runOperation('link_promo_fund', 'Promo Fund Linked & Progressive Pool Synced', {
        promo_fund_pool_key: settings.progressive_pool?.promo_fund_pool_key || undefined,
      });
    if (onRequestConfirm) {
      onRequestConfirm(
        'Link Venue Promo Fund Ledger And Sync Progressive Prize Pool Accrual For This Free Roll?',
        execute,
        { confirmLabel: 'Link Promo Fund', variant: 'primary' }
      );
    } else {
      execute();
    }
  };

  const handleAdvanceFeederSeats = () => {
    const execute = () =>
      runOperation('advance_feeder_seats', 'Top Feeder Seats Advanced To Championship Roster', {
        target_freeroll_id: settings.feeder_ladder?.target_freeroll_id || undefined,
        top_n: settings.feeder_ladder?.top_n_advance || undefined,
      });
    if (onRequestConfirm) {
      onRequestConfirm(
        'Advance Top Finishing Qualifiers From This Feeder Into The Target Championship Free Roll?',
        execute,
        { confirmLabel: 'Advance Feeder Seats', variant: 'primary' }
      );
    } else {
      execute();
    }
  };

  const handleSaveTemplate = async () => {
    if (!onSaveVenueTemplate || busyAction) return;
    setBusyAction('save_template');
    try {
      await onSaveVenueTemplate(freeroll);
    } finally {
      setBusyAction(null);
    }
  };

  const handlePrintChipSheet = async () => {
    if (busyAction) return;
    setBusyAction('print_chips');
    try {
      const { openPrintableChipWorksheet } = await import('../../lib/commander/freerollExports');
      openPrintableChipWorksheet(freeroll, rows, venueName);
      notify('success', 'Printable Chip Worksheet Opened');
    } catch (err) {
      notify('error', err?.message || 'Could Not Open Chip Worksheet');
    } finally {
      setBusyAction(null);
    }
  };

  const handlePrintOfficialRules = async () => {
    if (busyAction) return;
    setBusyAction('print_rules');
    try {
      const { openOfficialHouseRulesSheet } = await import('../../lib/commander/freerollExports');
      openOfficialHouseRulesSheet(freeroll, venueName);
      notify('success', 'Official House Rules Sheet Opened');
    } catch (err) {
      notify('error', err?.message || 'Could Not Open Official House Rules Sheet');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadFlyer = async () => {
    if (busyAction) return;
    setBusyAction('download_flyer');
    try {
      const { downloadBrandedFreerollFlyer } = await import('../../lib/commander/freerollExports');
      await downloadBrandedFreerollFlyer(freeroll, venueName);
      notify('success', 'Branded Freeroll Flyer Downloaded');
    } catch (err) {
      notify('error', err?.message || 'Could Not Generate Freeroll Flyer');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyPublicLink = async () => {
    if (typeof window === 'undefined' || !freeroll?.id) return;
    const url = `${window.location.origin}/commander/freerolls/public/${freeroll.id}`;
    try {
      await copyTextToClipboard(url);
      notify('success', 'Public Freeroll Link Copied To Clipboard');
    } catch {
      notify('error', 'Could Not Copy Public Link');
    }
  };

  const handleCopyEmbedCode = async () => {
    if (typeof window === 'undefined' || !freeroll?.id) return;
    const iframe = `<iframe src="${window.location.origin}/commander/freerolls/public/${freeroll.id}?embed=1" width="100%" height="680" frameborder="0"></iframe>`;
    try {
      await copyTextToClipboard(iframe);
      notify('success', 'Public Embed Code Copied To Clipboard');
    } catch {
      notify('error', 'Could Not Copy Embed Code');
    }
  };

  const handleReplayOfflineQueue = async () => {
    if (!freeroll?.id || busyAction) return;
    setBusyAction('replay_offline');
    try {
      const res = await replayOfflineCheckInQueue(freeroll.id, commanderFetch);
      refreshOfflineStatus();
      if (res.replayed > 0) {
        broadcastChange('freeroll-attendance');
        broadcastFreerollSync(freeroll.id, 'replay_offline');
        if (onRefresh) await onRefresh();
      }
      if (res.failed > 0) {
        notify('error', `Replayed ${res.replayed} Offline Check-Ins; ${res.failed} Still Pending`);
      } else {
        notify('success', `Replayed ${res.replayed} Queued Offline Check-Ins`);
      }
    } catch {
      notify('error', 'Could Not Replay Offline Queue Yet');
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenRoomTv = () => {
    if (onOpenTv) {
      onOpenTv(freeroll);
      return;
    }
    if (typeof window !== 'undefined' && freeroll?.id) {
      window.open(
        `/commander/displays/freerolls?freeroll_id=${encodeURIComponent(freeroll.id)}`,
        '_blank',
        'noopener,noreferrer'
      );
    }
  };

  const pendingDisputes = useMemo(
    () =>
      disputes.filter(
        (d) => !d?.status || String(d.status).toLowerCase() === 'pending'
      ),
    [disputes]
  );

  const taxBadge = readiness.taxFlags.hasW2g
    ? {
        label: `W-2G Flag (${readiness.taxFlags.placesW2gCount})`,
        tone: 'bg-[#EF4444]/10 border-[#EF4444]/40 text-[#EF4444]',
      }
    : readiness.taxFlags.has1099
      ? {
          label: `1099-MISC Flag (${readiness.taxFlags.places1099Count})`,
          tone: 'bg-[#1054AE]/20 border-[#1054AE]/50 text-[#F2F7FF]',
        }
      : {
          label: 'No Tax Forms Due',
          tone: 'bg-[#0D192E] border-[#1E3A5F] text-[#9FB3C8]',
        };

  const taxGrossNum = Number(taxForm.gross_amount) || 0;
  const taxFormBadgeText =
    taxGrossNum >= 5000 ? 'W-2G Required ($5,000+)' : taxGrossNum >= 600 ? '1099-MISC Required ($600+)' : 'Below $600 Threshold';

  const enterpriseClubs = useMemo(() => {
    if (!enterpriseRoi || typeof enterpriseRoi !== 'object') return [];
    return asArray(
      enterpriseRoi.venues ||
        enterpriseRoi.clubs ||
        enterpriseRoi.sister_venues ||
        enterpriseRoi.rollups
    );
  }, [enterpriseRoi]);

  const enterpriseTotals = useMemo(() => {
    const t =
      (enterpriseRoi?.totals && typeof enterpriseRoi.totals === 'object' && enterpriseRoi.totals) ||
      enterpriseRoi ||
      {};
    return {
      totalHours:
        Number(
          t.total_qualifying_cash_hours ??
            t.total_cash_hours ??
            t.total_hours_logged ??
            roi.totalHoursLogged
        ) || 0,
      promoSpend:
        Number(
          t.net_house_promo_spend ??
            t.total_promo_spend ??
            t.net_house_cost ??
            roi.netHouseCost
        ) || 0,
      addonRevenue:
        Number(
          t.dealer_addon_revenue ??
            t.total_addon_revenue ??
            roi.dealerAddonRevenue
        ) || 0,
      estRoomRevenue:
        Number(
          t.estimated_incremental_room_revenue ??
            t.estimated_room_revenue ??
            roi.estimatedRoomRevenue
        ) || 0,
      roiRatio: t.net_roi_ratio ?? t.roi_ratio ?? roi.roiRatio ?? null,
    };
  }, [enterpriseRoi, roi]);

  return (
    <div className="space-y-3" data-testid="freeroll-ops-panel">
      {/* 1. Event-Day Pre-Flight Readiness Bar */}
      <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#F2F7FF]" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-white">
              Event-Day Pre-Flight Readiness
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`text-[11px] font-bold uppercase px-2 py-0.5 rounded border ${
                readiness.readyToDeal
                  ? 'bg-[#2D53D3]/25 border-[#2D53D3]/60 text-[#FFFFFF]'
                  : 'bg-[#132240] border-[#1E3A5F] text-[#A9BDD1]'
              }`}
            >
              {readiness.readyToDeal ? 'Ready To Deal' : 'Pre-Flight Pending'}
            </span>
            <span className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${taxBadge.tone}`}>
              {taxBadge.label}
            </span>
            <span
              data-testid="offline-cache-status-pill"
              className="text-[11px] font-semibold px-2 py-0.5 rounded border bg-[#132240] border-[#1E3A5F] text-[#BDD0E2] inline-flex items-center gap-1"
            >
              <HardDrive className="w-3 h-3" />
              {offlineMeta
                ? `Offline Roster Cache: ${formatSnapshotTime(offlineMeta.savedAt)}`
                : 'Offline Roster Cache: Ready'}
            </span>
            {pendingOfflineCount > 0 && (
              <SatinButton
                variant="danger"
                size="sm"
                disabled={Boolean(busyAction)}
                onClick={handleReplayOfflineQueue}
                className="px-2 py-0.5 rounded text-[11px] font-semibold flex items-center gap-1"
              >
                <RefreshCw className={`w-3 h-3 ${busyAction === 'replay_offline' ? 'animate-spin' : ''}`} />
                Replay Offline Queue ({pendingOfflineCount})
              </SatinButton>
            )}
            {readiness.flaggedCount > 0 && (
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded border bg-[#EF4444]/10 border-[#EF4444]/40 text-[#EF4444] inline-flex items-center gap-1">
                <AlertTriangle className="w-3 h-3" />
                {readiness.flaggedCount} Audit {readiness.flaggedCount === 1 ? 'Flag' : 'Flags'}
              </span>
            )}
          </div>
        </div>

        {/* Progressive Live Prize Pool Indicator */}
        {progressivePool.enabled && (
          <div
            data-testid="progressive-live-pool-strip"
            className="p-2.5 rounded-lg bg-[#132240] border border-[#1054AE]/60 flex flex-wrap items-center justify-between gap-2 text-xs"
          >
            <div className="flex items-center gap-1.5 font-bold text-[#F2F7FF]">
              <DollarSign className="w-4 h-4 text-[#F2F7FF]" />
              <span>Progressive Live Pool</span>
              {settings.progressive_pool?.promo_fund_pool_key ? (
                <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[#0D192E] border border-[#1E3A5F] text-[#A9BDD1]">
                  Fund: {settings.progressive_pool.promo_fund_pool_key}
                </span>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[#BDD0E2]">
              <span>
                Base <strong className="text-white">${progressivePool.basePool.toLocaleString()} GTD</strong>
              </span>
              <span>+</span>
              <span>
                Accrued <strong className="text-[#F2F7FF]">${progressivePool.accruedAmount.toLocaleString()}</strong>
              </span>
              <span>=</span>
              <span className="px-2 py-0.5 rounded bg-[#2D53D3]/30 border border-[#2D53D3]/60 text-white font-bold">
                Live Pool ${progressivePool.effectivePrizePool.toLocaleString()}
              </span>
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] font-semibold uppercase text-[#9FB3C8]">Qualified / RSVP</p>
            <p className="text-xs font-bold text-white mt-0.5">
              {readiness.qualifiedCount} Qualified · {readiness.staffing.confirmedRsvpCount} Confirmed
            </p>
          </div>
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] font-semibold uppercase text-[#9FB3C8]">Expected Turnout</p>
            <p className="text-xs font-bold text-white mt-0.5">
              {readiness.staffing.expectedPlayers} Players ({readiness.checkedInCount} Checked In)
            </p>
          </div>
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] font-semibold uppercase text-[#9FB3C8]">Tables & Dealers</p>
            <p className="text-xs font-bold text-white mt-0.5">
              {readiness.staffing.tablesNeeded} {readiness.staffing.tablesNeeded === 1 ? 'Table' : 'Tables'} ·{' '}
              {readiness.staffing.dealersRecommended} Dealers
            </p>
          </div>
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] font-semibold uppercase text-[#9FB3C8]">Checklist Status</p>
            <div className="flex flex-wrap gap-1 mt-0.5 text-[10px] font-semibold">
              <span
                className={`px-1.5 py-0.5 rounded ${
                  readiness.tournamentLinked
                    ? 'bg-[#2D53D3]/25 text-[#F2F7FF]'
                    : 'bg-[#0D192E] text-[#9FB3C8]'
                }`}
              >
                {readiness.tournamentLinked ? 'Tournament Linked' : 'No Tournament'}
              </span>
              <span
                className={`px-1.5 py-0.5 rounded ${
                  readiness.payoutsVerified
                    ? 'bg-[#1054AE]/25 text-[#F2F7FF]'
                    : 'bg-[#EF4444]/15 text-[#EF4444]'
                }`}
              >
                {readiness.payoutsVerified ? 'Payouts Verified' : 'Check Payouts'}
              </span>
              <span
                className={`px-1.5 py-0.5 rounded ${
                  readiness.snapshotFrozen
                    ? 'bg-[#1054AE]/25 text-[#F2F7FF]'
                    : 'bg-[#0D192E] text-[#9FB3C8]'
                }`}
              >
                {readiness.snapshotFrozen ? 'Snapshot Frozen' : 'Unfrozen'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* 2. Operations Control Deck */}
      <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-white">
            Operations Control Deck
          </h3>
          <SatinButton
            variant="ghost"
            size="sm"
            onClick={handleToggleSnapshots}
            className="px-2 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1"
          >
            <History className="w-3.5 h-3.5" />
            Snapshot History
            {showSnapshots ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </SatinButton>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <SatinButton
            variant="primary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={handleSeedTournament}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            {busyAction === 'seed_tournament' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Users className="w-3.5 h-3.5" />
            )}
            Seed Roster Into Tournament
          </SatinButton>

          <SatinButton
            variant="primary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={handleSyncTournamentResults}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            {busyAction === 'sync_tournament_results' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Trophy className="w-3.5 h-3.5" />
            )}
            Sync Tournament Results & Close
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            data-testid="toggle-chop-drawer-btn"
            onClick={() => setShowChopDrawer((v) => !v)}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            <Calculator className="w-3.5 h-3.5" />
            Final-Table Chop Calculator
            {showChopDrawer ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            data-testid="sync-day1-bags-btn"
            onClick={() => runOperation('sync_day1_bags', 'Day 1 Flight Bags Synced Into Roster')}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            {busyAction === 'sync_day1_bags' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            Sync Day 1 Flight Bags
          </SatinButton>

          <SatinButton
            variant={pendingDisputes.length > 0 ? 'primary' : 'secondary'}
            size="sm"
            disabled={Boolean(busyAction)}
            data-testid="toggle-disputes-drawer-btn"
            onClick={handleToggleDisputes}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            <Scale className="w-3.5 h-3.5" />
            Missing-Hours Disputes ({pendingDisputes.length})
            {showDisputesDrawer ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={() => setShowTaxDrawer((v) => !v)}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            <FileText className="w-3.5 h-3.5" />
            Record Tax Event
            {showTaxDrawer ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={() => setShowMergeDrawer((v) => !v)}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            <GitMerge className="w-3.5 h-3.5" />
            Merge Day 1 Flights
            {showMergeDrawer ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            data-testid="link-promo-fund-btn"
            onClick={handleLinkPromoFund}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            {busyAction === 'link_promo_fund' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <DollarSign className="w-3.5 h-3.5" />
            )}
            Link Promo Fund
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            data-testid="advance-feeder-seats-btn"
            onClick={handleAdvanceFeederSeats}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            {busyAction === 'advance_feeder_seats' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <GitMerge className="w-3.5 h-3.5" />
            )}
            Advance Feeder Seats
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={() => runOperation('send_rsvp_blast', '24-Hr RSVP Blast Sent To Qualifiers')}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            {busyAction === 'send_rsvp_blast' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5" />
            )}
            Send 24-Hr RSVP Blast
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={() => runOperation('send_bubble_nudges', 'Bubble Nudges Sent To Near-Qualifiers')}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            {busyAction === 'send_bubble_nudges' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Bell className="w-3.5 h-3.5" />
            )}
            Send Bubble Nudges
          </SatinButton>

          <SatinButton
            variant="danger"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={handleReleaseUnclaimed}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            {busyAction === 'release_unclaimed' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <UserMinus className="w-3.5 h-3.5" />
            )}
            Release Unclaimed Seats
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={() => runOperation('freeze_snapshot', 'Qualification Roster Snapshot Frozen')}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            {busyAction === 'freeze_snapshot' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Lock className="w-3.5 h-3.5" />
            )}
            Freeze Snapshot
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={() => runOperation('rollover_next', 'Next Recurring Freeroll Series Event Created')}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            {busyAction === 'rollover_next' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Repeat className="w-3.5 h-3.5" />
            )}
            Rollover Next Event
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={handleSaveTemplate}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            {busyAction === 'save_template' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <BookmarkPlus className="w-3.5 h-3.5" />
            )}
            Save As Venue Template
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={handlePrintChipSheet}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            <Printer className="w-3.5 h-3.5" />
            Print Chip Sheet
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={handlePrintOfficialRules}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            <FileText className="w-3.5 h-3.5" />
            Print Official Rules
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={handleDownloadFlyer}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            <ImageIcon className="w-3.5 h-3.5" />
            Download Flyer
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            data-testid="toggle-social-story-btn"
            onClick={() => setShowSocialDrawer((v) => !v)}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            <Share2 className="w-3.5 h-3.5" />
            Social Story & Caption
            {showSocialDrawer ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            onClick={handleOpenRoomTv}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            <Monitor className="w-3.5 h-3.5" />
            Room TV Display
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            onClick={handleCopyPublicLink}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            <Link2 className="w-3.5 h-3.5" />
            Copy Public Link
          </SatinButton>

          <SatinButton
            variant="secondary"
            size="sm"
            onClick={handleCopyEmbedCode}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            <Code2 className="w-3.5 h-3.5" />
            Copy Embed Code
          </SatinButton>

          <SatinButton
            variant={showDryRunDrawer ? 'primary' : 'secondary'}
            size="sm"
            data-testid="toggle-dry-run-drawer-btn"
            onClick={() => setShowDryRunDrawer((v) => !v)}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            <Sliders className="w-3.5 h-3.5" />
            Simulate Event Day
            {showDryRunDrawer ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </SatinButton>

          <SatinButton
            variant={showOptimizerDrawer ? 'primary' : 'secondary'}
            size="sm"
            data-testid="toggle-optimizer-drawer-btn"
            onClick={handleToggleOptimizer}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          >
            <TrendingUp className="w-3.5 h-3.5" />
            Turnout &amp; Threshold Optimizer
            {showOptimizerDrawer ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </SatinButton>
        </div>

        {/* Phase 5: Alternate Call-Up 5-Minute Countdown Controls */}
        <div
          data-testid="alternate-callup-panel"
          className="pt-2.5 border-t border-[#445E77]/60 space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock className="w-3.5 h-3.5 text-[#F2F7FF]" />
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#FFFFFF]">
                Alternate Call-Up Countdown ({settings.alternate_callup?.claim_countdown_minutes ?? 5} Min Window)
              </span>
              {activeCallup?.player_name && (
                <span
                  data-testid="active-alternate-callup-badge"
                  className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#1054AE] border border-[#BDD0E2]/60 text-[#FFFFFF] inline-flex items-center gap-1.5"
                >
                  <span>Now Calling: {activeCallup.player_name}</span>
                  {callupCountdownText && (
                    <span data-testid="alternate-callup-timer" className="font-mono">
                      ({callupCountdownText})
                    </span>
                  )}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <SatinButton
                variant="primary"
                size="sm"
                disabled={Boolean(busyAction)}
                data-testid="call-next-alternate-btn"
                onClick={handleCallNextAlternate}
                className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
              >
                {busyAction === 'call_next_alternate' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Bell className="w-3.5 h-3.5" />
                )}
                Call Next Alternate
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={Boolean(busyAction)}
                data-testid="claim-called-alternate-btn"
                onClick={handleClaimCalledAlternate}
                className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
              >
                {busyAction === 'claim_called_alternate' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Check className="w-3.5 h-3.5" />
                )}
                Mark Seat Claimed
              </SatinButton>
              <SatinButton
                variant="danger"
                size="sm"
                disabled={Boolean(busyAction)}
                data-testid="expire-called-alternate-btn"
                onClick={handleExpireCalledAlternate}
                className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
              >
                {busyAction === 'expire_called_alternate' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Clock className="w-3.5 h-3.5" />
                )}
                Expire &amp; Call Next
              </SatinButton>
            </div>
          </div>
        </div>

        {/* Phase 5: Regulatory Compliance, Tax PDF/IRIS, Dealer Toke Pool & Winner Spotlight */}
        <div
          data-testid="compliance-closeout-section"
          className="pt-2.5 border-t border-[#445E77]/60 space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Shield className="w-3.5 h-3.5 text-[#F2F7FF]" />
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#FFFFFF]">
                Regulatory Closeout, IRS IRIS, Toke Pool &amp; Winner Spotlight
              </span>
              {(sponsorStats.impressions > 0 || sponsorStats.clicks > 0) && (
                <span
                  data-testid="sponsor-roi-pill"
                  className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#132240] border border-[#1054AE] text-[#F2F7FF]"
                >
                  Sponsor ROI: {sponsorStats.impressions.toLocaleString()} Impressions · {sponsorStats.clicks.toLocaleString()} Clicks
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={Boolean(busyAction)}
                data-testid="open-closeout-packet-btn"
                onClick={() =>
                  handleOpenComplianceUrl(
                    `/api/commander/freerolls/${freeroll.id}/closeout-packet?format=html`,
                    'Regulatory Closeout Packet'
                  )
                }
                className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
              >
                <FileText className="w-3.5 h-3.5" />
                1-Click Regulatory Closeout Packet
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={Boolean(busyAction)}
                data-testid="download-iris-csv-btn"
                onClick={() =>
                  handleOpenComplianceUrl(
                    `/api/commander/freerolls/${freeroll.id}/closeout-packet?format=iris_csv`,
                    'IRS IRIS Tax Batch CSV'
                  )
                }
                className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
              >
                <Download className="w-3.5 h-3.5" />
                IRS IRIS Tax Batch CSV
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={Boolean(busyAction)}
                data-testid="open-tax-form-html-btn"
                onClick={() =>
                  handleOpenComplianceUrl(
                    `/api/commander/freerolls/${freeroll.id}/closeout-packet?format=tax_form_html&winner_index=0`,
                    'Printable W-2G / 1099-MISC Copy'
                  )
                }
                className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
              >
                <Printer className="w-3.5 h-3.5" />
                Printable W-2G / 1099-MISC Copy
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={Boolean(busyAction)}
                data-testid="open-toke-report-html-btn"
                onClick={() =>
                  handleOpenComplianceUrl(
                    `/api/commander/freerolls/${freeroll.id}/toke-report?format=html`,
                    'Dealer Add-On Toke Pool Sheet'
                  )
                }
                className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
              >
                <DollarSign className="w-3.5 h-3.5" />
                Dealer Toke Pool Sheet
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={Boolean(busyAction)}
                data-testid="download-toke-report-csv-btn"
                onClick={() =>
                  handleOpenComplianceUrl(
                    `/api/commander/freerolls/${freeroll.id}/toke-report?format=csv`,
                    'Dealer Toke Pool CSV'
                  )
                }
                className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
              >
                <Download className="w-3.5 h-3.5" />
                Toke Pool CSV
              </SatinButton>
              <SatinButton
                variant="primary"
                size="sm"
                disabled={Boolean(busyAction)}
                data-testid="generate-winner-recap-btn"
                onClick={handleGenerateWinnerRecap}
                className="px-2.5 py-1 rounded-lg text-xs font-bold flex items-center gap-1"
              >
                {busyAction === 'generate_winner_recap' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                Generate Winner Spotlight Recap
              </SatinButton>
            </div>
          </div>
          {winnerRecap && (
            <div
              data-testid="winner-recap-preview"
              className="p-2.5 rounded-lg bg-[#132240] border border-[#1054AE] text-xs text-[#F2F7FF] space-y-1"
            >
              <p className="font-bold text-[#FFFFFF]">
                {winnerRecap.headline || winnerRecap.title || 'Winner Spotlight Recap Ready'}
              </p>
              <p className="text-[#BDD0E2]">
                {winnerRecap.caption || winnerRecap.summary || winnerRecap.body || 'Official Post-Event Winner Recap Generated.'}
              </p>
            </div>
          )}
        </div>

        {/* Phase 5: Safe "Simulate Event Day" Dry-Run Drawer */}
        {showDryRunDrawer && (
          <div
            data-testid="dry-run-simulator-drawer"
            className="pt-3 mt-1 border-t border-[#445E77] space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#FFFFFF]">
                  Event-Day Dry-Run Simulator
                </p>
                <span
                  data-testid="dry-run-readonly-badge"
                  className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#1054AE] border border-[#BDD0E2]/50 text-[#FFFFFF]"
                >
                  Read-Only Dry Run · Zero Data Changed
                </span>
              </div>
              <SatinButton
                variant="ghost"
                size="sm"
                onClick={() => setShowDryRunDrawer(false)}
                className="px-2 py-0.5 rounded text-[11px] font-semibold"
              >
                Close
              </SatinButton>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
              <div>
                <label className="block text-[11px] text-[#BDD0E2] mb-1">Hypothetical Threshold</label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  aria-label="Dry Run Threshold"
                  value={dryRunForm.qualification_threshold}
                  onChange={(e) =>
                    setDryRunForm((prev) => ({ ...prev, qualification_threshold: e.target.value }))
                  }
                  className="w-full px-2.5 py-1.5 bg-[#132240] border border-[#445E77] rounded-lg text-[#FFFFFF] text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#BDD0E2] mb-1">Hypothetical Prize Pool ($)</label>
                <input
                  type="number"
                  min="0"
                  step="100"
                  aria-label="Dry Run Prize Pool"
                  value={dryRunForm.prize_pool}
                  onChange={(e) =>
                    setDryRunForm((prev) => ({ ...prev, prize_pool: e.target.value }))
                  }
                  className="w-full px-2.5 py-1.5 bg-[#132240] border border-[#445E77] rounded-lg text-[#FFFFFF] text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#BDD0E2] mb-1">Seats Per Table</label>
                <input
                  type="number"
                  min="6"
                  max="10"
                  aria-label="Dry Run Seats Per Table"
                  value={dryRunForm.seats_per_table}
                  onChange={(e) =>
                    setDryRunForm((prev) => ({ ...prev, seats_per_table: e.target.value }))
                  }
                  className="w-full px-2.5 py-1.5 bg-[#132240] border border-[#445E77] rounded-lg text-[#FFFFFF] text-xs"
                />
              </div>
              <SatinButton
                variant="primary"
                size="sm"
                disabled={dryRunLoading}
                data-testid="run-dry-run-sim-btn"
                onClick={handleRunDryRunSimulation}
                className="px-3 py-1.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5"
              >
                {dryRunLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sliders className="w-3.5 h-3.5" />
                )}
                Run Dry-Run Simulation
              </SatinButton>
            </div>

            {dryRunResult && (
              <div data-testid="dry-run-sim-results" className="space-y-2.5">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                  <div className="p-2 rounded-lg bg-[#132240] border border-[#445E77]">
                    <p className="text-[10px] uppercase font-semibold text-[#BDD0E2]">Projected Qualifiers</p>
                    <p className="text-xs font-bold text-[#FFFFFF] mt-0.5">
                      {Number(dryRunResult.projected_qualifiers ?? dryRunResult.qualified_count ?? 0).toLocaleString()}
                    </p>
                  </div>
                  <div className="p-2 rounded-lg bg-[#132240] border border-[#445E77]">
                    <p className="text-[10px] uppercase font-semibold text-[#BDD0E2]">Tables &amp; Dealers</p>
                    <p className="text-xs font-bold text-[#FFFFFF] mt-0.5">
                      {Number(dryRunResult.staffing_forecast?.tablesNeeded ?? dryRunResult.tables_needed ?? 0)} Tables ·{' '}
                      {Number(
                        dryRunResult.staffing_forecast?.dealersRecommended ??
                          dryRunResult.dealers_needed ??
                          dryRunResult.dealers_recommended ??
                          0
                      )}{' '}
                      Dealers
                    </p>
                  </div>
                  <div className="p-2 rounded-lg bg-[#132240] border border-[#445E77]">
                    <p className="text-[10px] uppercase font-semibold text-[#BDD0E2]">Total Chips In Play</p>
                    <p className="text-xs font-bold text-[#F2F7FF] mt-0.5">
                      {Number(dryRunResult.total_chips ?? dryRunResult.total_chips_in_play ?? 0).toLocaleString()}
                    </p>
                  </div>
                  <div className="p-2 rounded-lg bg-[#132240] border border-[#445E77]">
                    <p className="text-[10px] uppercase font-semibold text-[#BDD0E2]">IRS Tax Flags</p>
                    <p className="text-xs font-bold text-[#FFFFFF] mt-0.5">
                      {(dryRunResult.tax_flags?.placesW2gCount ?? dryRunResult.w2g_count ?? 0)} W-2G ($5,000+) ·{' '}
                      {(dryRunResult.tax_flags?.places1099Count ?? dryRunResult.form_1099_count ?? 0)} 1099-MISC ($600+)
                    </p>
                  </div>
                </div>
                {asArray(dryRunResult.payout_breakdown || dryRunResult.payout_splits || dryRunResult.payouts).length > 0 && (
                  <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
                    {asArray(dryRunResult.payout_breakdown || dryRunResult.payout_splits || dryRunResult.payouts).slice(0, 6).map((p, idx) => {
                      const amt = Number(p.amount ?? p.payout_amount ?? 0);
                      const taxLabel = amt >= 5000 ? 'W-2G' : amt >= 600 ? '1099-MISC' : null;
                      return (
                        <div
                          key={p.place || idx}
                          className="p-2 rounded-lg bg-[#132240] border border-[#445E77] text-center text-xs"
                        >
                          <p className="text-[10px] text-[#BDD0E2]">#{p.place ?? idx + 1}</p>
                          <p className="font-bold text-[#FFFFFF]">${amt.toLocaleString()}</p>
                          {taxLabel && (
                            <span
                              className={`inline-block mt-0.5 text-[10px] font-bold px-1.5 py-0.2 rounded ${
                                taxLabel === 'W-2G'
                                  ? 'bg-[#C62828] text-[#FFFFFF]'
                                  : 'bg-[#1054AE] text-[#FFFFFF]'
                              }`}
                            >
                              {taxLabel}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Phase 5: Historical Turnout & Threshold Optimizer Drawer */}
        {showOptimizerDrawer && (
          <div
            data-testid="turnout-optimizer-drawer"
            className="pt-3 mt-1 border-t border-[#445E77] space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#FFFFFF]">
                  Historical Turnout &amp; Threshold Optimizer
                </p>
                {optimizerData && (
                  <span
                    data-testid="optimizer-showup-rate-badge"
                    className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#1054AE] text-[#FFFFFF]"
                  >
                    Calibrated Show-Up Rate:{' '}
                    {Number(
                      optimizerData.calibration?.overall_show_rate_pct ??
                        optimizerData.calibrated_show_up_rate_pct ??
                        optimizerData.historical_show_up_rate_pct ??
                        optimizerData.show_up_rate_pct ??
                        78
                    )}%
                  </span>
                )}
              </div>
              <SatinButton
                variant="ghost"
                size="sm"
                disabled={optimizerLoading}
                onClick={fetchOptimizerData}
                className="px-2 py-0.5 rounded text-[11px] font-semibold"
              >
                {optimizerLoading ? 'Recalculating...' : 'Refresh Model'}
              </SatinButton>
            </div>

            {optimizerLoading && !optimizerData ? (
              <div className="py-3 flex items-center justify-center">
                <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" />
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {(asArray(
                  optimizerData?.scenarios ||
                    optimizerData?.comparisons ||
                    optimizerData?.threshold_scenarios
                ).length > 0
                  ? asArray(
                      optimizerData?.scenarios ||
                        optimizerData?.comparisons ||
                        optimizerData?.threshold_scenarios
                    )
                  : [
                      {
                        key: 'minus_20',
                        label: '-20% Threshold',
                        threshold: Math.max(1, Math.round((Number(freeroll?.qualification_threshold) || 20) * 0.8)),
                        projected_qualifiers: Math.round((readiness.qualifiedCount || 10) * 1.25),
                        projected_tables: Math.max(1, Math.ceil(((readiness.qualifiedCount || 10) * 1.25) / 9)),
                        roi_ratio: roi.roiRatio ?? 1.8,
                      },
                      {
                        key: 'current',
                        label: 'Current Threshold',
                        threshold: Number(freeroll?.qualification_threshold) || 20,
                        projected_qualifiers: readiness.qualifiedCount || 10,
                        projected_tables: readiness.staffing.tablesNeeded || 2,
                        roi_ratio: roi.roiRatio ?? 2.1,
                      },
                      {
                        key: 'plus_20',
                        label: '+20% Threshold',
                        threshold: Math.round((Number(freeroll?.qualification_threshold) || 20) * 1.2),
                        projected_qualifiers: Math.max(1, Math.round((readiness.qualifiedCount || 10) * 0.8)),
                        projected_tables: Math.max(1, Math.ceil(((readiness.qualifiedCount || 10) * 0.8) / 9)),
                        roi_ratio: roi.roiRatio ?? 2.3,
                      },
                    ]
                ).map((sc, idx) => {
                  const isCurrent =
                    String(sc.key || sc.label || '').toLowerCase().includes('current') || idx === 1;
                  return (
                    <div
                      key={sc.key || sc.label || idx}
                      data-testid={`optimizer-card-${sc.key || idx}`}
                      className={`p-3 rounded-lg border text-xs space-y-1 ${
                        isCurrent
                          ? 'bg-[#1054AE]/25 border-[#1054AE]'
                          : 'bg-[#132240] border-[#445E77]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-bold text-[#FFFFFF]">{sc.label || `Scenario ${idx + 1}`}</span>
                        <span className="text-[11px] font-mono text-[#F2F7FF]">
                          {sc.threshold} Hrs/Pts
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-1 text-[11px] text-[#BDD0E2] pt-1">
                        <span>
                          Qualifiers: <strong className="text-[#FFFFFF]">{sc.projected_qualifiers ?? sc.qualifiers ?? 0}</strong>
                        </span>
                        <span>
                          Tables:{' '}
                          <strong className="text-[#FFFFFF]">
                            {sc.projected_tables_needed ?? sc.projected_tables ?? sc.tables_needed ?? 0}
                          </strong>
                        </span>
                        <span>
                          Expected:{' '}
                          <strong className="text-[#FFFFFF]">
                            {sc.projected_expected_turnout ??
                              sc.expected_turnout ??
                              sc.projected_turnout ??
                              sc.projected_qualifiers ??
                              0}
                          </strong>
                        </span>
                        <span>
                          Est. ROI:{' '}
                          <strong className="text-[#F2F7FF]">
                            {(sc.projected_roi_ratio ?? sc.roi_ratio) != null
                              ? `${sc.projected_roi_ratio ?? sc.roi_ratio}x`
                              : 'N/A'}
                          </strong>
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Bookkeeper / CPA 1-Click CSV Export Pack */}
        <div
          data-testid="cpa-csv-export-pack"
          className="pt-2.5 border-t border-[#1E3A5F] flex flex-wrap items-center justify-between gap-2"
        >
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#9FB3C8]">
            Bookkeeper & CPA 1-Click CSV Pack:
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={Boolean(busyAction)}
              data-testid="export-qualifiers-audit-csv"
              onClick={() => handleCpaCsvExport('qualifiers')}
              className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
            >
              <Download className="w-3.5 h-3.5" />
              Qualifiers Audit CSV
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={Boolean(busyAction)}
              data-testid="export-financial-recon-csv"
              onClick={() => handleCpaCsvExport('financial')}
              className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
            >
              <Download className="w-3.5 h-3.5" />
              Financial Reconciliation CSV
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={Boolean(busyAction)}
              data-testid="export-irs-tax-csv"
              onClick={() => handleCpaCsvExport('tax')}
              className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
            >
              <Download className="w-3.5 h-3.5" />
              IRS Tax Events CSV
            </SatinButton>
          </div>
        </div>

        {/* Inline Expandable Drawer: Final-Table ICM / Chip-Chop Calculator */}
        {showChopDrawer && (
          <div
            data-testid="final-table-chop-drawer"
            className="pt-3 mt-1 border-t border-[#1E3A5F] space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-white">
                  Final-Table ICM / Chip-Chop Deal Calculator (2-9 Players)
                </p>
                <p className="text-[11px] text-[#9FB3C8]">
                  Exact Dollar Splits With Automatic IRS $600 (1099-MISC) And $5,000 (W-2G) Compliance Flags.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Chop Method"
                  value={chopMethod}
                  onChange={(e) => setChopMethod(e.target.value)}
                  className="px-2.5 py-1.5 bg-[#132240] border border-[#1E3A5F] rounded-lg text-white text-xs font-semibold"
                >
                  <option value="icm">ICM Chop</option>
                  <option value="chip_chop">Chip Chop</option>
                  <option value="even">Even Split</option>
                </select>
                <input
                  type="number"
                  min="0"
                  step="50"
                  aria-label="Chop Remaining Prize Pool"
                  value={chopPoolInput}
                  onChange={(e) => {
                    setChopEdited(true);
                    setChopPoolInput(e.target.value);
                  }}
                  placeholder="Prize Pool ($)"
                  className="w-28 px-2.5 py-1.5 bg-[#132240] border border-[#1E3A5F] rounded-lg text-white text-xs"
                />
                {chopPlayers.length < 9 && (
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setChopEdited(true);
                      setChopPlayers((prev) => [
                        ...prev,
                        {
                          key: `ft-${Date.now()}-${prev.length + 1}`,
                          qualification_id: null,
                          player_id: null,
                          player_name: `Finalist ${prev.length + 1}`,
                          chips: '15000',
                        },
                      ]);
                    }}
                    className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Finalist
                  </SatinButton>
                )}
              </div>
            </div>

            <div className="space-y-2">
              {chopPlayers.map((fp, idx) => {
                const preview = chopPreview.find((p) => p.key === fp.key);
                return (
                  <div
                    key={fp.key}
                    className="grid grid-cols-12 gap-2 items-center p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]"
                  >
                    <input
                      type="text"
                      aria-label={`Finalist ${idx + 1} Name`}
                      value={fp.player_name}
                      onChange={(e) => {
                        setChopEdited(true);
                        const val = e.target.value;
                        setChopPlayers((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, player_name: val } : item))
                        );
                      }}
                      className="col-span-4 px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs"
                    />
                    <input
                      type="number"
                      min="0"
                      step="500"
                      aria-label={`Finalist ${idx + 1} Chips`}
                      value={fp.chips}
                      onChange={(e) => {
                        setChopEdited(true);
                        const val = e.target.value;
                        setChopPlayers((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, chips: val } : item))
                        );
                      }}
                      placeholder="Chips"
                      className="col-span-3 px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs font-mono"
                    />
                    <div className="col-span-4 flex flex-wrap items-center justify-end gap-1.5">
                      <span className="text-xs font-extrabold font-mono text-white">
                        ${(preview?.amount ?? 0).toLocaleString()}
                      </span>
                      <span className="text-[10px] font-mono text-[#9FB3C8]">
                        ({preview?.sharePct ?? 0}%)
                      </span>
                      {preview?.taxForm && (
                        <span
                          data-testid={`chop-tax-badge-${idx + 1}`}
                          className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${
                            preview.taxForm === 'W-2G'
                              ? 'bg-[#EF4444]/10 border-[#EF4444]/40 text-[#EF4444]'
                              : 'bg-[#1054AE]/25 border-[#1054AE]/60 text-[#F2F7FF]'
                          }`}
                        >
                          {preview.taxForm}
                        </span>
                      )}
                    </div>
                    <div className="col-span-1 flex justify-end">
                      <button
                        type="button"
                        disabled={chopPlayers.length <= 2}
                        aria-label={`Remove Finalist ${idx + 1}`}
                        onClick={() => {
                          setChopEdited(true);
                          setChopPlayers((prev) => prev.filter((_, i) => i !== idx));
                        }}
                        className="p-1 text-[#9FB3C8] hover:text-[#EF4444] disabled:opacity-30"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex justify-end gap-2">
              <SatinButton
                variant="ghost"
                size="sm"
                onClick={() => setShowChopDrawer(false)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold"
              >
                Close
              </SatinButton>
              <SatinButton
                variant="primary"
                size="sm"
                disabled={Boolean(busyAction)}
                data-testid="record-official-chop-btn"
                onClick={handleRecordOfficialChop}
                className="px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5"
              >
                {busyAction === 'record_final_table_chop' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Check className="w-3.5 h-3.5" />
                )}
                Record Official Chop
              </SatinButton>
            </div>
          </div>
        )}

        {/* Inline Expandable Drawer: Missing-Hours Dispute Review Queue */}
        {showDisputesDrawer && (
          <div
            data-testid="disputes-review-section"
            className="pt-3 mt-1 border-t border-[#1E3A5F] space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-white">
                Missing-Hours Dispute Review Queue ({pendingDisputes.length} Pending)
              </p>
              <SatinButton
                variant="ghost"
                size="sm"
                disabled={disputesLoading}
                onClick={() => fetchDisputes(false)}
                className="px-2 py-0.5 rounded text-[11px] font-semibold"
              >
                {disputesLoading ? 'Refreshing...' : 'Refresh Queue'}
              </SatinButton>
            </div>

            {disputesLoading && disputes.length === 0 ? (
              <div className="py-3 flex items-center justify-center">
                <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" />
              </div>
            ) : disputes.length === 0 ? (
              <p className="text-xs text-[#9FB3C8]">
                No Missing-Hours Dispute Claims Submitted For This Free Roll.
              </p>
            ) : (
              <div className="space-y-2 max-h-64 overflow-y-auto">
                {disputes.map((d) => {
                  const status = String(d.status || 'pending').toLowerCase();
                  const isPending = status === 'pending';
                  const isBusy = reviewingDisputeId === d.id;
                  return (
                    <div
                      key={d.id}
                      data-testid={`dispute-row-${d.id}`}
                      className="p-2.5 rounded-lg bg-[#132240] border border-[#1E3A5F] flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div className="space-y-0.5 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <strong className="text-white">{d.player_name || 'Club Member'}</strong>
                          <span className="text-[11px] text-[#BDD0E2]">
                            {d.session_date || 'Session'} ·{' '}
                            {d.table_number ? `Table ${d.table_number}` : 'Cash Table'} ·{' '}
                            <strong>{d.claimed_minutes || 0} Min Claimed</strong>
                          </span>
                          <span
                            className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded border ${
                              status === 'approved'
                                ? 'bg-[#1054AE]/25 border-[#1054AE]/60 text-[#F2F7FF]'
                                : status === 'rejected'
                                  ? 'bg-[#EF4444]/10 border-[#EF4444]/40 text-[#EF4444]'
                                  : 'bg-[#0D192E] border-[#1E3A5F] text-[#BDD0E2]'
                            }`}
                          >
                            {status}
                          </span>
                        </div>
                        {(d.player_notes || d.notes) && (
                          <p className="text-[11px] text-[#9FB3C8]">
                            Note: {d.player_notes || d.notes}
                          </p>
                        )}
                      </div>

                      {isPending && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <input
                            type="number"
                            min="1"
                            max="720"
                            aria-label={`Approved Minutes For ${d.player_name || d.id}`}
                            value={approvedMinutesById[d.id] ?? String(d.claimed_minutes ?? 60)}
                            onChange={(e) =>
                              setApprovedMinutesById((prev) => ({
                                ...prev,
                                [d.id]: e.target.value,
                              }))
                            }
                            className="w-20 px-2 py-1 bg-[#0D192E] border border-[#1E3A5F] rounded text-white text-xs font-mono"
                          />
                          <SatinButton
                            variant="primary"
                            size="sm"
                            disabled={isBusy}
                            data-testid={`approve-dispute-${d.id}`}
                            onClick={() => handleReviewDispute(d, 'approved')}
                            className="px-2.5 py-1 rounded-lg text-xs font-bold flex items-center gap-1"
                          >
                            <Check className="w-3 h-3" />
                            Approve
                          </SatinButton>
                          <SatinButton
                            variant="danger"
                            size="sm"
                            disabled={isBusy}
                            data-testid={`reject-dispute-${d.id}`}
                            onClick={() => handleReviewDispute(d, 'rejected')}
                            className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
                          >
                            <X className="w-3 h-3" />
                            Reject
                          </SatinButton>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Inline Expandable Drawer: 1-Click Social Story & Bubble Caption */}
        {showSocialDrawer && (
          <div
            data-testid="social-story-section"
            className="pt-3 mt-1 border-t border-[#1E3A5F] space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-white">
                1-Click 9:16 Social Story & Live Bubble Caption
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <SatinButton
                  variant="secondary"
                  size="sm"
                  data-testid="copy-social-caption-btn"
                  onClick={handleCopySocialCaption}
                  className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1"
                >
                  <Copy className="w-3.5 h-3.5" />
                  Copy Social Caption
                </SatinButton>
                <SatinButton
                  variant="primary"
                  size="sm"
                  disabled={Boolean(busyAction)}
                  data-testid="download-social-story-btn"
                  onClick={handleDownloadSocialStory}
                  className="px-2.5 py-1 rounded-lg text-xs font-bold flex items-center gap-1"
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  Download 9:16 Social Story
                </SatinButton>
              </div>
            </div>
            <p className="p-2.5 rounded-lg bg-[#132240] border border-[#1E3A5F] text-xs text-[#BDD0E2] leading-relaxed">
              {socialCaption}
            </p>
          </div>
        )}

        {/* Inline Expandable Drawer: Record Winner Tax Events (1099-MISC / W-2G) */}
        {showTaxDrawer && (
          <div
            data-testid="record-tax-event-drawer"
            className="pt-3 mt-1 border-t border-[#1E3A5F] space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-white">
                  Record Winner Tax Events (1099-MISC / W-2G)
                </p>
                <span
                  className={`text-[10px] font-bold px-2 py-0.5 rounded border ${
                    taxGrossNum >= 5000
                      ? 'bg-[#EF4444]/10 border-[#EF4444]/40 text-[#EF4444]'
                      : taxGrossNum >= 600
                        ? 'bg-[#1054AE]/20 border-[#1054AE]/50 text-[#F2F7FF]'
                        : 'bg-[#132240] border-[#1E3A5F] text-[#9FB3C8]'
                  }`}
                >
                  {taxFormBadgeText}
                </span>
              </div>
              <Link
                href="/commander/reports/tax-compliance"
                className="text-[11px] font-semibold text-[#F2F7FF] hover:underline inline-flex items-center gap-1"
              >
                Tax Compliance Reports
                <ExternalLink className="w-3 h-3" />
              </Link>
            </div>

            {syncedWinners.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[11px] text-[#9FB3C8]">
                  Tap Any Synced Winner To Pre-Fill Tax Event Form:
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {syncedWinners.map((w, idx) => {
                    const amt = Number(w.payout_amount ?? w.amount ?? w.gross_amount ?? 0);
                    const place = w.finish_position ?? w.place ?? idx + 1;
                    const formKind = amt >= 5000 ? 'W-2G' : amt >= 600 ? '1099-MISC' : 'Exempt';
                    return (
                      <SatinButton
                        key={`${w.player_id || w.player_name || idx}-${place}`}
                        variant={amt >= 600 ? 'primary' : 'secondary'}
                        size="sm"
                        onClick={() =>
                          setTaxForm({
                            player_id: w.player_id || '',
                            gross_amount: String(amt),
                            notes: `${formKind} Freeroll Prize Payout - ${w.player_name || 'Winner'} (#${place} In ${freeroll.name})`,
                          })
                        }
                        className="px-2.5 py-1 rounded-lg text-[11px] font-semibold"
                      >
                        #{place} {w.player_name || 'Winner'} (${amt.toLocaleString()} - {formKind})
                      </SatinButton>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] text-[#9FB3C8] mb-1">Player (Linked Roster Or UUID)</label>
                <select
                  aria-label="Select Player For Tax Event"
                  value={taxForm.player_id}
                  onChange={(e) => setTaxForm((prev) => ({ ...prev, player_id: e.target.value }))}
                  className="w-full px-2.5 py-1.5 bg-[#132240] border border-[#1E3A5F] rounded-lg text-white text-xs"
                >
                  <option value="">Manual / Unlinked Player</option>
                  {rows
                    .filter((r) => Boolean(r.player_id))
                    .map((r) => (
                      <option key={r.id} value={r.player_id}>
                        {r.player_name || 'Player'}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-[#9FB3C8] mb-1">Gross Prize Amount ($)</label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  aria-label="Gross Prize Amount"
                  value={taxForm.gross_amount}
                  onChange={(e) => setTaxForm((prev) => ({ ...prev, gross_amount: e.target.value }))}
                  placeholder="e.g. 1200"
                  className="w-full px-2.5 py-1.5 bg-[#132240] border border-[#1E3A5F] rounded-lg text-white text-xs placeholder-[#8FA6BE]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#9FB3C8] mb-1">Notes (1099-MISC / W-2G)</label>
                <input
                  type="text"
                  aria-label="Tax Event Notes"
                  value={taxForm.notes}
                  onChange={(e) => setTaxForm((prev) => ({ ...prev, notes: e.target.value }))}
                  placeholder="e.g. 1st Place Promotional Payout"
                  className="w-full px-2.5 py-1.5 bg-[#132240] border border-[#1E3A5F] rounded-lg text-white text-xs placeholder-[#8FA6BE]"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <SatinButton
                variant="ghost"
                size="sm"
                onClick={() => setShowTaxDrawer(false)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold"
              >
                Close
              </SatinButton>
              <SatinButton
                variant="primary"
                size="sm"
                disabled={Boolean(busyAction)}
                onClick={handleSubmitTaxEvent}
                className="px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5"
              >
                {busyAction === 'record_tax_event' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <FileText className="w-3.5 h-3.5" />
                )}
                Submit Tax Event
              </SatinButton>
            </div>
          </div>
        )}

        {/* Inline Expandable Drawer: Merge Day 1 Flights */}
        {showMergeDrawer && (
          <div
            data-testid="merge-flights-drawer"
            className="pt-3 mt-1 border-t border-[#1E3A5F] space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-white">
                Merge Day 1 Flights Into Finale Roster
              </p>
              <span className="text-[11px] text-[#9FB3C8]">
                {selectedFlightIds.length} Selected
              </span>
            </div>

            {sameVenueFlights.length === 0 ? (
              <p className="text-xs text-[#9FB3C8]">
                No Other Venue Flights Available To Merge Yet.
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto">
                {sameVenueFlights.map((fl) => {
                  const checked = selectedFlightIds.includes(fl.id);
                  return (
                    <label
                      key={fl.id}
                      className={`p-2.5 rounded-lg border flex items-center justify-between gap-2 cursor-pointer text-xs ${
                        checked
                          ? 'bg-[#1054AE]/20 border-[#2D53D3] text-white'
                          : 'bg-[#132240] border-[#1E3A5F] text-[#BDD0E2]'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => handleToggleFlight(fl.id)}
                        />
                        <span className="truncate font-semibold">{fl.name || 'Day 1 Flight'}</span>
                      </span>
                      <span className="text-[10px] uppercase text-[#9FB3C8] flex-shrink-0">
                        {fl.status || 'qualifying'}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <SatinButton
                variant="ghost"
                size="sm"
                onClick={() => setShowMergeDrawer(false)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold"
              >
                Close
              </SatinButton>
              <SatinButton
                variant="primary"
                size="sm"
                disabled={Boolean(busyAction) || selectedFlightIds.length === 0}
                onClick={handleMergeFlights}
                className="px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5"
              >
                {busyAction === 'merge_flights' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <GitMerge className="w-3.5 h-3.5" />
                )}
                Merge Selected Flights
              </SatinButton>
            </div>
          </div>
        )}

        {/* Toggleable Frozen Snapshots History Viewer */}
        {showSnapshots && (
          <div className="pt-2.5 mt-1 border-t border-[#1E3A5F] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#A9BDD1]">
                Immutable Frozen Snapshots ({snapshots.length})
              </p>
              <SatinButton
                variant="ghost"
                size="sm"
                disabled={snapshotsLoading}
                onClick={() => fetchOperations(false)}
                className="px-2 py-0.5 rounded text-[11px] font-semibold"
              >
                {snapshotsLoading ? 'Refreshing...' : 'Refresh'}
              </SatinButton>
            </div>
            {snapshotsLoading ? (
              <div className="py-3 flex items-center justify-center">
                <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" />
              </div>
            ) : snapshots.length === 0 ? (
              <p className="text-xs text-[#9FB3C8]">
                No Frozen Snapshots Recorded Yet. Tap Freeze Snapshot To Lock An Audit Copy Of The Roster.
              </p>
            ) : (
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {snapshots.map((snap) => (
                  <div
                    key={snap.id}
                    className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F] flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="space-y-0.5">
                      <p className="font-semibold text-white">
                        {formatSnapshotTime(snap.created_at)}
                        {snap.frozen_by_name ? ` · By ${snap.frozen_by_name}` : ''}
                      </p>
                      {snap.reason && <p className="text-[11px] text-[#9FB3C8]">{snap.reason}</p>}
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-[#BDD0E2]">
                      <span>{snap.qualified_count ?? 0} Qualified</span>
                      <span>{snap.alternate_count ?? 0} Alternates</span>
                      <span>{snap.total_tracked ?? 0} Total</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 3. Promo ROI & Lift Summary Strip + Multi-Venue Enterprise ROI Rollup */}
      <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <TrendingUp className="w-4 h-4 text-[#F2F7FF]" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-white">
              Promo ROI & Lift Summary
            </h3>
          </div>
          <SatinButton
            variant="ghost"
            size="sm"
            data-testid="toggle-enterprise-roi-btn"
            onClick={handleToggleEnterpriseRoi}
            className="px-2.5 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1"
          >
            <Building2 className="w-3.5 h-3.5" />
            Enterprise Network ROI Rollup
            {showEnterpriseRoi ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </SatinButton>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 text-center">
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Net House Cost</p>
            <p className="text-xs font-bold text-white mt-0.5">${roi.netHouseCost.toLocaleString()}</p>
          </div>
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Sponsor Offset</p>
            <p className="text-xs font-bold text-[#F2F7FF] mt-0.5">${roi.sponsorContribution.toLocaleString()}</p>
          </div>
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Cash Hours</p>
            <p className="text-xs font-bold text-white mt-0.5">{roi.totalHoursLogged.toLocaleString()} Hrs</p>
          </div>
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Show-Up Rate</p>
            <p className="text-xs font-bold text-white mt-0.5">{roi.showUpRatePct}%</p>
          </div>
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Dealer Add-Ons</p>
            <p className="text-xs font-bold text-white mt-0.5">
              ${roi.dealerAddonRevenue.toLocaleString()} ({roi.dealerAddonCount})
            </p>
          </div>
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Est. Room Rev</p>
            <p className="text-xs font-bold text-[#F2F7FF] mt-0.5">${roi.estimatedRoomRevenue.toLocaleString()}</p>
          </div>
          <div className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F]">
            <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">ROI Ratio</p>
            <p className="text-xs font-bold text-white mt-0.5">
              {roi.roiRatio !== null ? `${roi.roiRatio}x` : 'N/A'}
            </p>
          </div>
        </div>

        {/* Multi-Venue Enterprise ROI Rollup */}
        {showEnterpriseRoi && (
          <div
            data-testid="enterprise-roi-section"
            className="pt-3 mt-1 border-t border-[#1E3A5F] space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-white">
                Multi-Venue Enterprise ROI Rollup Across Sister Clubs
              </p>
              <SatinButton
                variant="ghost"
                size="sm"
                disabled={enterpriseRoiLoading}
                onClick={fetchEnterpriseRoi}
                className="px-2 py-0.5 rounded text-[11px] font-semibold"
              >
                {enterpriseRoiLoading ? 'Refreshing...' : 'Refresh Network'}
              </SatinButton>
            </div>

            {enterpriseRoiLoading && !enterpriseRoi ? (
              <div className="py-3 flex items-center justify-center">
                <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" />
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
                  <div className="p-2 rounded-lg bg-[#132240] border border-[#1054AE]/50">
                    <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Network Cash Hours</p>
                    <p className="text-xs font-bold text-white mt-0.5">
                      {enterpriseTotals.totalHours.toLocaleString()} Hrs
                    </p>
                  </div>
                  <div className="p-2 rounded-lg bg-[#132240] border border-[#1054AE]/50">
                    <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Network Promo Spend</p>
                    <p className="text-xs font-bold text-white mt-0.5">
                      ${enterpriseTotals.promoSpend.toLocaleString()}
                    </p>
                  </div>
                  <div className="p-2 rounded-lg bg-[#132240] border border-[#1054AE]/50">
                    <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Add-On Revenue</p>
                    <p className="text-xs font-bold text-[#F2F7FF] mt-0.5">
                      ${enterpriseTotals.addonRevenue.toLocaleString()}
                    </p>
                  </div>
                  <div className="p-2 rounded-lg bg-[#132240] border border-[#1054AE]/50">
                    <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Network Room Rev</p>
                    <p className="text-xs font-bold text-[#F2F7FF] mt-0.5">
                      ${enterpriseTotals.estRoomRevenue.toLocaleString()}
                    </p>
                  </div>
                  <div className="p-2 rounded-lg bg-[#132240] border border-[#1054AE]/50">
                    <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Network ROI</p>
                    <p className="text-xs font-bold text-white mt-0.5">
                      {enterpriseTotals.roiRatio !== null ? `${enterpriseTotals.roiRatio}x` : 'N/A'}
                    </p>
                  </div>
                </div>

                {enterpriseClubs.length > 0 && (
                  <div className="space-y-1.5">
                    {enterpriseClubs.map((club, idx) => (
                      <div
                        key={club.venue_id || club.id || idx}
                        className="p-2 rounded-lg bg-[#132240] border border-[#1E3A5F] flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <strong className="text-white">{club.venue_name || club.name || `Sister Club #${idx + 1}`}</strong>
                        <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#BDD0E2]">
                          <span>
                            Hours:{' '}
                            <strong className="text-white">
                              {Number(
                                club.total_qualifying_cash_hours ??
                                  club.total_hours_logged ??
                                  club.cash_hours ??
                                  0
                              ).toLocaleString()}
                            </strong>
                          </span>
                          <span>
                            Spend:{' '}
                            <strong className="text-white">
                              ${Number(
                                club.net_house_promo_spend ??
                                  club.promo_spend ??
                                  club.net_house_cost ??
                                  0
                              ).toLocaleString()}
                            </strong>
                          </span>
                          <span>
                            Add-Ons:{' '}
                            <strong className="text-[#F2F7FF]">
                              ${Number(
                                club.dealer_addon_revenue ??
                                  club.addon_revenue ??
                                  0
                              ).toLocaleString()}
                            </strong>
                          </span>
                          <span>
                            Room Rev:{' '}
                            <strong className="text-[#F2F7FF]">
                              ${Number(
                                club.estimated_incremental_room_revenue ??
                                  club.estimated_room_revenue ??
                                  0
                              ).toLocaleString()}
                            </strong>
                          </span>
                          <span>
                            ROI:{' '}
                            <strong className="text-white">
                              {(club.net_roi_ratio ?? club.roi_ratio) != null
                                ? `${club.net_roi_ratio ?? club.roi_ratio}x`
                                : 'N/A'}
                            </strong>
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* 4. Series-Over-Series Lift & Benchmark Strip */}
      {seriesTrend && Number(seriesTrend.eventCount) > 1 && Array.isArray(seriesTrend.points) && (
        <div
          data-testid="series-trend-strip"
          className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <BarChart3 className="w-4 h-4 text-[#F2F7FF]" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-white">
                Series-Over-Series Lift & Benchmarks ({seriesTrend.eventCount} Events)
              </h3>
            </div>
            {seriesTrend.hoursDeltaPct !== null && seriesTrend.hoursDeltaPct !== undefined && (
              <span
                className={`text-[11px] font-bold px-2 py-0.5 rounded border ${
                  Number(seriesTrend.hoursDeltaPct) < 0
                    ? 'bg-[#EF4444]/10 border-[#EF4444]/40 text-[#EF4444]'
                    : 'bg-[#2D53D3]/25 border-[#2D53D3]/60 text-[#FFFFFF]'
                }`}
              >
                Week-Over-Week Hours Lift: {Number(seriesTrend.hoursDeltaPct) > 0 ? '+' : ''}
                {seriesTrend.hoursDeltaPct}%
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            {seriesTrend.points.slice(-4).map((pt) => (
              <div
                key={pt.id || pt.index}
                className={`p-2.5 rounded-lg border text-xs space-y-1 ${
                  pt.id === freeroll?.id
                    ? 'bg-[#1054AE]/20 border-[#2D53D3]'
                    : 'bg-[#132240] border-[#1E3A5F]'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="font-bold text-white truncate">
                    Event #{pt.index}
                  </span>
                  <span className="text-[10px] text-[#9FB3C8] truncate max-w-[120px]">
                    {pt.name}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1 text-[11px] text-[#BDD0E2]">
                  <span>Hours: <strong className="text-white">{pt.total_hours_logged}</strong></span>
                  <span>Show-Up: <strong className="text-white">{pt.show_up_rate_pct}%</strong></span>
                  <span>Hrs / $1: <strong className="text-[#F2F7FF]">{pt.hours_per_dollar}</strong></span>
                  <span>Add-Ons: <strong className="text-white">${Number(pt.addon_collected || 0).toLocaleString()}</strong></span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
