import { readActiveReceiptVenueBrand } from '../../../../src/lib/commander/receiptVenueBrand';
/**
 * Tournament Director - Color-Up & Chip Race
 * /commander/td/[tournamentId]/color-up
 * Calculates chip races by denomination, lets the TD select TDA Rule 27
 * high-card odd-chip race winners per table, applies updated stacks back to
 * the tournament, and prints or queues floor chip race sheets.
 * UI: Dark theme, SmarterPoker colors, Inter font, 44px+ touch targets
 */
import useTournamentToolSwitches from '../../../../src/hooks/useTournamentToolSwitches';
import { useToolShown } from '../../../../src/hooks/useToolShown';
import { useState, useEffect, useCallback, useMemo } from 'react';
import { returnToPreviousPage } from '../../../../src/lib/commander/returnToPreviousPage';
import { useRouter } from 'next/router';
import dynamic from 'next/dynamic';
import SEOHead from '../../../../src/components/seo/SEOHead';
import CommanderLayout from '../../../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../../../src/components/commander/shared/LoadError';
import { apiData, apiError, apiFailed, asArray, asObject, isPlainObject, readJson } from '../../../../src/lib/commander/apiShape';
import useTournamentRealtime from '../../../../src/hooks/useTournamentRealtime';
import { busEmit } from '../../../../src/engine/EventBus';
import {
  Trophy, Users, DollarSign, LayoutGrid, Monitor, FileText,
  Loader2, RefreshCw, AlertTriangle, Layers, Printer, Plus, X, Coins,
  CheckCircle2, XCircle, Zap, Award, Sparkles, Calculator, Copy, Check, Vault
} from 'lucide-react';
import { commanderFetch } from '../../../../src/lib/commander/commanderFetch';
import { getStaffData, getVenueId } from '../../../../src/lib/commander/clientAuth';
import { HARDWARE_SCAN_EVENT, isMemberCardScan } from '../../../../src/lib/commander/hardwareWedge';
import { playScanTone } from '../../../../src/lib/commander/scanFeedback';
import { broadcastChange } from '../../../../src/lib/commander/useCommanderSync';
import { calculateChipInventory } from '../../../../src/lib/commander/tournamentMath';
import { calculateChipsetBreakdown } from '../../../../src/lib/commander/tournamentAnalytics';
import { computeColorUpRaceOff } from '../../../../src/lib/commander/tournamentOperationsWave3';
import {
  buildActionReceiptsHtml,
  buildThermalReceiptsForJob,
  autoPrintReceipt,
} from '../../../../src/lib/commander/receiptTemplates';
import PageBar from '../../../../src/components/commander/shared/PageBar';
import { SatinButton, SatinDialog } from '../../../../src/components/commander/shared/Satin';

const TournamentProMathDrawer = dynamic(
  () => import('../../../../src/components/commander/tournaments/TournamentProMathDrawer'),
  { ssr: false }
);
const TdaColorUpPlannerPanel = dynamic(
  () => import('../../../../src/components/commander/td/TdaColorUpPlannerPanel'),
  { ssr: false }
);

/** One shape for this screen's answer, whatever the server sent (2026-11-28). */
function normalise(d) {
  if (!isPlainObject(d)) return null;
  return {
    ...d,
    tournament: asObject(d.tournament),
    stats: asObject(d.stats),
    tables: asArray(d.tables),
    clock: asObject(d.clock),
  };
}

const NAV_ITEMS = [
  { key: 'control', icon: Trophy, label: 'Control', path: '' },
  { key: 'tables', icon: LayoutGrid, label: 'Tables', path: '/tables' },
  { key: 'players', icon: Users, label: 'Players', path: '/players' },
  { key: 'payouts', icon: DollarSign, label: 'Payouts', path: '/payouts' },
  { key: 'reports', icon: FileText, label: 'Reports', path: '/reports' },
  { key: 'clock', icon: Monitor, label: 'Clock', path: '/clock' },
];

const DEFAULT_DENOMS = [25, 100, 500, 1000, 5000];
const TDA_REMOVE_DENOMS = [25, 100, 500, 1000, 5000];
const TDA_REPLACE_DENOMS = [100, 500, 1000, 5000, 25000];
const MAX_CHIPS = 2000000000;

function digitsOnly(v) {
  return String(v == null ? '' : v).replace(/[^0-9]/g, '').slice(0, 10);
}

function extractError(json, fallback) {
  if (typeof json?.error === 'string' && json.error.trim()) return json.error.trim();
  if (typeof json?.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  if (typeof json?.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

export default function TDColorUp() {
  useEffect(() => { busEmit.sessionStart('commander-td-tournamentId-color-up'); }, []);
  const router = useRouter();
  const { tournamentId } = router.query;

  const [floor, setFloor] = useState(null);

  // Scan Player QR Card to Jump Straight to Their Odd-Chip Race Count Input
  useEffect(() => {
    if (!tournamentId) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isMemberCardScan(parsed)) return;
      const code = parsed.code || parsed.raw;
      const vid = floor?.tournament?.venue_id || getVenueId();
      if (!code || !vid) return;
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
          setToast({ type: 'error', text: extractError(json, 'Member Card Not Recognized') });
          return;
        }
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim();
        const normName = fullName.toLowerCase();
        const targetIds = new Set([member.id, member.user_id].filter(Boolean).map(String));
        let foundEntry = null;
        for (const t of asArray(floor?.tables)) {
          for (const p of asArray(t?.players)) {
            const pUid = p.user_id || p.player_id;
            if ((pUid && targetIds.has(String(pUid))) || (p.member_id && targetIds.has(String(p.member_id)))
              || (normName && String(p.player_name || '').trim().toLowerCase() === normName)) {
              foundEntry = { ...p, table_number: t.table_number };
              break;
            }
          }
          if (foundEntry) break;
        }
        if (!foundEntry?.entry_id) {
          playScanTone('alert');
          setToast({ type: 'error', text: `${fullName} Is Not Active On Any Tournament Table` });
          return;
        }
        playScanTone('success');
        setToast({
          type: 'success',
          text: `Focused Chip Race Count For ${foundEntry.player_name} (Table ${foundEntry.table_number})`,
        });
        if (typeof document !== 'undefined') {
          const el = document.querySelector(`[data-colorup-entry="${CSS?.escape ? CSS.escape(foundEntry.entry_id) : foundEntry.entry_id}"]`);
          if (el) {
            el.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
            el.focus?.();
            el.select?.();
          }
        }
      } catch {
        playScanTone('error');
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [tournamentId, floor]);
  const toolSwitches = useTournamentToolSwitches();
  // Tool usage for Tournament Settings (once per device per day while the tool is on).
  useToolShown('color_up_raceoff', toolSwitches.isOn('color_up_raceoff'));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [raceDenomRaw, setRaceDenomRaw] = useState('25');
  const [denomsRaw, setDenomsRaw] = useState(DEFAULT_DENOMS.map(String));
  // entry_id -> raw count string of raced-off chips held
  const [held, setHeld] = useState({});
  // TDA Rule 27 per-table winner overrides: { [tableNumber]: entry_id[] }
  // When absent for a table, defaults to highest-remainder order; TD can tap
  // any odd-chip player on that table to record actual high-card draw winners.
  const [tableWinnerOverrides, setTableWinnerOverrides] = useState({});

  // ── Apply Chip Race ──
  const [showApplyConfirm, setShowApplyConfirm] = useState(false);
  const [applying, setApplying] = useState(false);
  const [queueingPrint, setQueueingPrint] = useState(false);
  const [applyProgress, setApplyProgress] = useState({ done: 0, total: 0 });
  const [applyResults, setApplyResults] = useState({});
  const [appliedSignature, setAppliedSignature] = useState({});
  const [toast, setToast] = useState(null);

  // ── TDA Rule 27 Odd-Chip Race Calculator ──
  const [calcRemoveDenom, setCalcRemoveDenom] = useState(25);
  const [calcReplaceDenom, setCalcReplaceDenom] = useState(100);
  const [calcInputMode, setCalcInputMode] = useState('count');
  const [calcOddInput, setCalcOddInput] = useState('');
  const [calcCopied, setCalcCopied] = useState(false);
  const [showMathDrawer, setShowMathDrawer] = useState(false);

  // Wave 3: TDA Rule #24 Color-Up Race-Off Assistant state
  const [tda24FromDenom, setTda24FromDenom] = useState(25);
  const [tda24ToDenom, setTda24ToDenom] = useState(100);
  const [tda24Seats, setTda24Seats] = useState(() =>
    Array.from({ length: 9 }, (_, i) => ({
      seat_number: i + 1,
      player_name: `Seat ${i + 1}`,
      small_chips_count: '',
      has_larger_chips: true,
    }))
  );

  const tda24Result = useMemo(
    () =>
      computeColorUpRaceOff(
        tda24Seats.map((s) => ({
          seat_number: s.seat_number,
          player_name: s.player_name,
          small_chips_count: Number(s.small_chips_count) || 0,
          has_larger_chips: s.has_larger_chips,
        })),
        { fromDenom: tda24FromDenom, toDenom: tda24ToDenom }
      ),
    [tda24Seats, tda24FromDenom, tda24ToDenom]
  );

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  // Restore persisted custom denominations for this tournament if saved
  useEffect(() => {
    if (!tournamentId || typeof window === 'undefined') return;
    try {
      const saved = localStorage.getItem(`commander_colorup_denoms_${tournamentId}`);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setDenomsRaw(parsed.map(String));
        }
      }
    } catch { /* ignore storage errors */ }
  }, [tournamentId]);

  const persistDenoms = useCallback((nextRaw) => {
    if (!tournamentId || typeof window === 'undefined') return;
    try {
      localStorage.setItem(`commander_colorup_denoms_${tournamentId}`, JSON.stringify(nextRaw));
    } catch { /* ignore storage errors */ }
  }, [tournamentId]);

  const fetchFloor = useCallback(async (signal) => {
    if (!tournamentId) return;
    const safeOpts = signal instanceof AbortSignal ? { signal } : {};
    try {
      // Include clock so we can auto-suggest the next denomination to race off from blind_structure.
      const res = await commanderFetch(
        `/api/commander/tournaments/${tournamentId}/floor-view?include=tournament,tables,clock`,
        safeOpts
      );
      const json = await readJson(res);
      const payload = apiData(json);
      const next = apiFailed(res, json) || Object.keys(payload).length === 0 ? null : normalise(payload);
      if (next) {
        setFloor(next);
        setError(null);
      } else {
        setError(apiFailed(res, json) ? apiError(res, json, 'Tournament Data') : 'Tournament Not Found');
      }
    } catch (err) {
      if (err?.name !== 'AbortError') setError('Could Not Load Tournament Data');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [tournamentId]);

  useTournamentRealtime(tournamentId, () => fetchFloor());
  useEffect(() => {
    if (!router.isReady || !tournamentId) return;
    const controller = new AbortController();
    fetchFloor(controller.signal);
    return () => controller.abort();
  }, [router.isReady, tournamentId, fetchFloor]);

  const denoms = useMemo(
    () => denomsRaw.map(d => Number(d)).filter(d => Number.isFinite(d) && d > 0).sort((a, b) => a - b),
    [denomsRaw]
  );

  const raceDenom = useMemo(() => {
    const n = Number(raceDenomRaw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }, [raceDenomRaw]);

  const nextDenom = useMemo(
    () => denoms.find(d => d > raceDenom) || 0,
    [denoms, raceDenom]
  );

  // TDA Rule 27 Odd-Chip Race Calculator
  const tdaCalc = useMemo(() => {
    const raw = Number(calcOddInput) || 0;
    const safeRaw = Number.isFinite(raw) && raw > 0 ? raw : 0;
    const oddTotalValue = calcInputMode === 'count' ? safeRaw * calcRemoveDenom : safeRaw;
    const oddCount = calcInputMode === 'count'
      ? safeRaw
      : (calcRemoveDenom > 0 ? Math.floor(safeRaw / calcRemoveDenom) : 0);
    const raceChipsAwarded = oddTotalValue > 0 && calcReplaceDenom > 0
      ? Math.ceil(oddTotalValue / calcReplaceDenom)
      : 0;
    const totalAwardedValue = raceChipsAwarded * calcReplaceDenom;
    const hasRemainderWarning = calcInputMode === 'value' && safeRaw > 0 && calcRemoveDenom > 0 && (safeRaw % calcRemoveDenom !== 0);
    return { oddTotalValue, oddCount, raceChipsAwarded, totalAwardedValue, hasRemainderWarning };
  }, [calcOddInput, calcInputMode, calcRemoveDenom, calcReplaceDenom]);

  const handleSelectRemoveDenom = (denom) => {
    setCalcRemoveDenom(denom);
    if (calcReplaceDenom <= denom) {
      const next = TDA_REPLACE_DENOMS.find(d => d > denom) || 25000;
      setCalcReplaceDenom(next);
    }
  };

  const handleCopyRaceInstructions = async () => {
    const tName = floor?.tournament?.name || 'Tournament';
    const text = [
      `TDA Rule 27 Odd-Chip Race Instructions - ${tName}`,
      `Denomination Removed: ${calcRemoveDenom.toLocaleString()} -> Replacement Chip: ${calcReplaceDenom.toLocaleString()}`,
      `Table Odd Chips: ${tdaCalc.oddCount.toLocaleString()} (${tdaCalc.oddTotalValue.toLocaleString()} Total Odd Value)`,
      `Race-Up Chips Awarded: ${tdaCalc.raceChipsAwarded.toLocaleString()} x ${calcReplaceDenom.toLocaleString()} (${tdaCalc.totalAwardedValue.toLocaleString()} Total Value)`,
      'Rule 27 Procedure: Round Up To The Next Whole Higher-Denomination Chip; One Card Per Odd Chip, Highest Card Wins, Max One Chip Won Per Player (Suit Order: Spades, Hearts, Diamonds, Clubs).'
    ].join('\n');
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else if (typeof document !== 'undefined') {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCalcCopied(true);
      setTimeout(() => setCalcCopied(false), 2500);
      setToast({ type: 'success', text: 'Race Instructions Copied To Clipboard.' });
    } catch {
      setToast({ type: 'error', text: 'Could Not Copy Race Instructions.' });
    }
  };

  // P1-20: Auto-suggest next color-up denomination from blind_structure
  const suggestedColorUp = useMemo(() => {
    const levels = asArray(floor?.tournament?.blind_structure);
    if (levels.length === 0 || denoms.length < 2) return null;
    const currentIdx = Math.max(0, Number(floor?.clock?.current_level) || 0);
    // Look at the next non-break playing level (or current if at end)
    let nextPlaying = null;
    for (let i = currentIdx + 1; i < levels.length; i++) {
      const lvl = levels[i];
      if (!lvl?.is_break && !lvl?.break) {
        nextPlaying = lvl;
        break;
      }
    }
    if (!nextPlaying) return null;
    const nextSb = Number(nextPlaying.small_blind ?? nextPlaying.sb ?? 0) || 0;
    const nextAnte = Number(nextPlaying.ante ?? 0) || 0;
    const minRequired = nextAnte > 0 ? Math.min(nextSb || nextAnte, nextAnte) : nextSb;
    if (minRequired <= 0) return null;

    // Smallest denomination strictly below the next level's smallest forced bet
    const candidate = denoms.find(d => d < minRequired);
    if (!candidate) return null;
    const target = denoms.find(d => d > candidate) || 0;
    if (!target) return null;
    return {
      raceDenom: candidate,
      nextDenom: target,
      nextSmallBlind: nextSb,
      nextLevel: nextPlaying.level || (currentIdx + 2)
    };
  }, [floor, denoms]);

  const players = useMemo(() => {
    const out = [];
    (floor?.tables || []).forEach(t => {
      (t.players || []).forEach(p => out.push({ ...p, table_number: t.table_number }));
    });
    return out.sort((a, b) =>
      (a.table_number - b.table_number) || ((a.seat_number || 0) - (b.seat_number || 0))
    );
  }, [floor]);

  const vaultInventory = useMemo(() => {
    const startingChips = Number(floor?.tournament?.starting_chips) || 20000;
    const expectedEntries = Math.max(
      players.length,
      Number(floor?.stats?.initial_entries ?? floor?.stats?.total_entries) || Number(floor?.tournament?.max_entries) || 50
    );
    const expectedReentries = Number(floor?.stats?.total_rebuys) || 15;
    return calculateChipInventory({
      expectedEntries,
      expectedReentries,
      startingChips,
      denominations: denoms.length >= 2 ? denoms : null,
      bufferPercent: 15,
    });
  }, [floor, players.length, denoms]);

  const cageBarrelPrep = useMemo(() => {
    const startingChips = Number(floor?.tournament?.starting_chips) || 20000;
    const expectedEntries = Math.max(
      players.length,
      Number(floor?.stats?.total_entries) || Number(floor?.tournament?.max_entries) || 50
    );
    const blindStructure = asArray(floor?.tournament?.blind_structure);
    const breakdown = calculateChipsetBreakdown({
      startingChips,
      expectedEntries,
      blindStructure,
      availableDenominations: denoms.length >= 2 ? denoms : [25, 100, 500, 1000, 5000, 25000, 100000],
    });
    const currentIdx = Math.max(0, Number(floor?.clock?.current_level) || 0);
    const upcomingBreak = blindStructure.slice(currentIdx).find((r) => r?.is_break && Number(r.color_up) > 0) || null;
    const scheduledColorUps = breakdown.colorUps || [];
    const nextColorUpPrep = upcomingBreak
      ? scheduledColorUps.find((c) => Number(c.retiredDenomination) === Number(upcomingBreak.color_up)) || scheduledColorUps[0] || null
      : (scheduledColorUps[0] || null);
    return {
      breakdown,
      nextColorUpPrep,
      allColorUps: scheduledColorUps,
    };
  }, [floor, players.length, denoms]);

  const rows = useMemo(() => {
    return players.map(p => {
      const raw = held[p.entry_id];
      const count = raw ? Number(raw) : 0;
      const safeCount = Number.isFinite(count) && count > 0 ? count : 0;
      const value = safeCount * raceDenom;
      const received = nextDenom > 0 ? Math.floor(value / nextDenom) : 0;
      const remainderValue = value - (received * nextDenom);
      const remainderChips = raceDenom > 0 ? Math.round(remainderValue / raceDenom) : 0;
      return { ...p, count: safeCount, value, received, remainderValue, remainderChips };
    });
  }, [players, held, raceDenom, nextDenom]);

  // TDA Rule 27: Per-table odd-chip race buckets with interactive card-draw winner selection.
  const tableRaces = useMemo(() => {
    const map = new Map();
    rows.forEach(r => {
      if (r.remainderChips <= 0) return;
      if (!map.has(r.table_number)) map.set(r.table_number, []);
      map.get(r.table_number).push(r);
    });

    const out = [];
    for (const [tableNumber, oddPlayers] of [...map.entries()].sort((a, b) => a[0] - b[0])) {
      const sorted = [...oddPlayers].sort((a, b) =>
        (b.remainderChips - a.remainderChips) ||
        (b.remainderValue - a.remainderValue) ||
        ((a.seat_number || 0) - (b.seat_number || 0))
      );
      const remainderValue = sorted.reduce((s, r) => s + r.remainderValue, 0);
      // TDA Rule 27: one higher chip per full multiple of nextDenom, plus 1 if remainder >= half nextDenom, capped at oddPlayers.length.
      const chipsToAward = nextDenom > 0
        ? Math.min(sorted.length, Math.round(remainderValue / nextDenom))
        : 0;
      const validIds = new Set(sorted.map(r => r.entry_id));
      const overrideList = tableWinnerOverrides[tableNumber];
      const defaultWinners = sorted.slice(0, chipsToAward).map(r => r.entry_id);
      const selectedWinners = Array.isArray(overrideList)
        ? overrideList.filter(id => validIds.has(id)).slice(0, chipsToAward)
        : defaultWinners;
      const isCustomized = Array.isArray(overrideList);

      out.push({
        table_number: tableNumber,
        oddPlayers: sorted,
        remainderValue,
        chipsToAward,
        selectedWinners,
        isCustomized
      });
    }
    return out;
  }, [rows, nextDenom, tableWinnerOverrides]);

  const winnerIdSet = useMemo(() => {
    const set = new Set();
    tableRaces.forEach(tr => tr.selectedWinners.forEach(id => set.add(id)));
    return set;
  }, [tableRaces]);

  const totals = useMemo(() => {
    const totalChips = rows.reduce((s, r) => s + r.count, 0);
    const totalValue = rows.reduce((s, r) => s + r.value, 0);
    const totalReceived = rows.reduce((s, r) => s + r.received, 0);
    const totalRemainderValue = rows.reduce((s, r) => s + r.remainderValue, 0);
    const chipsToAward = tableRaces.reduce((s, tr) => s + tr.chipsToAward, 0);
    const winnersSelected = winnerIdSet.size;
    return { totalChips, totalValue, totalReceived, totalRemainderValue, chipsToAward, winnersSelected };
  }, [rows, tableRaces, winnerIdSet]);

  const raceOrder = useMemo(
    () => rows
      .filter(r => r.remainderChips > 0)
      .sort((a, b) =>
        (a.table_number - b.table_number) ||
        (b.remainderChips - a.remainderChips) ||
        ((a.seat_number || 0) - (b.seat_number || 0))
      ),
    [rows]
  );

  const summaryRows = useMemo(() => rows.filter(r => r.count > 0), [rows]);

  // Post-race stacks using the TD-selected TDA Rule 27 winners.
  const raceRows = useMemo(() => {
    return rows.map(r => {
      const wonRaceChip = winnerIdSet.has(r.entry_id);
      const delta = (r.received * nextDenom) + (wonRaceChip ? nextDenom : 0) - r.value;
      const current = Number(r.current_chips) || 0;
      return { ...r, wonRaceChip, chipDelta: delta, postRaceChips: current + delta };
    });
  }, [rows, winnerIdSet, nextDenom]);

  const toggleTableWinner = (tableRace, entryId) => {
    const { table_number: tbl, chipsToAward, selectedWinners } = tableRace;
    if (chipsToAward <= 0) return;

    const exists = selectedWinners.includes(entryId);
    if (exists) {
      const next = selectedWinners.filter(id => id !== entryId);
      setTableWinnerOverrides(prev => ({ ...prev, [tbl]: next }));
      return;
    }

    if (selectedWinners.length >= chipsToAward) {
      setToast({
        type: 'error',
        text: `Table ${tbl} Only Awards ${chipsToAward} Race Chip${chipsToAward === 1 ? '' : 's'}. Tap An Existing Winner To Deselect First.`
      });
      return;
    }

    setTableWinnerOverrides(prev => ({ ...prev, [tbl]: [...selectedWinners, entryId] }));
  };

  const resetTableWinners = (tableNumber) => {
    setTableWinnerOverrides(prev => {
      const next = { ...prev };
      delete next[tableNumber];
      return next;
    });
  };

  const raceSignature = useCallback(
    (r) => `${raceDenom}:${nextDenom}:${r.count}:${r.wonRaceChip ? 1 : 0}`,
    [raceDenom, nextDenom]
  );

  const applyRows = useMemo(
    () => raceRows.filter(r => r.count > 0 && appliedSignature[r.entry_id] !== raceSignature(r)),
    [raceRows, appliedSignature, raceSignature]
  );

  const applyBlockers = useMemo(() => {
    const blockers = [];
    if (raceDenom <= 0) blockers.push('Enter The Denomination Being Raced Off.');
    if (nextDenom <= 0) blockers.push('Add A Higher Denomination Before Applying.');

    const seen = new Set();
    let duplicate = false;
    denoms.forEach(d => { if (seen.has(d)) duplicate = true; seen.add(d); });
    if (duplicate) blockers.push('Remove Duplicate Denominations.');

    if (raceDenom > 0 && !denoms.includes(raceDenom)) {
      blockers.push('The Raced Denomination Is Not In The Denominations In Play List.');
    }
    if (raceDenom > 0 && nextDenom > 0 && nextDenom % raceDenom !== 0) {
      blockers.push(`Denominations Are Inconsistent: ${raceDenom.toLocaleString()} Does Not Divide Evenly Into ${nextDenom.toLocaleString()}.`);
    }

    // Require exact TDA Rule 27 winner count per table before applying
    tableRaces.forEach(tr => {
      if (tr.chipsToAward > 0 && tr.selectedWinners.length !== tr.chipsToAward) {
        blockers.push(
          `Table ${tr.table_number} Needs ${tr.chipsToAward} Card-Draw Winner${tr.chipsToAward === 1 ? '' : 's'} Selected (${tr.selectedWinners.length} Selected).`
        );
      }
    });

    if (applyRows.length === 0) {
      blockers.push(summaryRows.length > 0
        ? 'This Race Has Already Been Applied. Change A Count Or Press Clear All To Start A New Race.'
        : 'Enter Chip Counts Before Applying.');
    }

    const negative = applyRows.filter(r => r.postRaceChips < 0);
    if (negative.length > 0) {
      blockers.push(
        `${negative.length} Player${negative.length === 1 ? '' : 's'} Would Finish With A Negative Stack: ` +
        negative.slice(0, 4).map(r => r.player_name || 'Player').join(', ') +
        (negative.length > 4 ? ', And More' : '') +
        '. Update Their Chip Counts First.'
      );
    }
    const tooBig = applyRows.filter(r => r.postRaceChips > MAX_CHIPS);
    if (tooBig.length > 0) {
      blockers.push(`${tooBig.length} Player Stack(s) Exceed The Maximum Of ${MAX_CHIPS.toLocaleString()}.`);
    }
    const notWhole = applyRows.filter(r => !Number.isInteger(r.postRaceChips));
    if (notWhole.length > 0) {
      blockers.push('Computed Stacks Must Be Whole Numbers. Check The Denominations.');
    }
    return blockers;
  }, [raceDenom, nextDenom, denoms, tableRaces, applyRows, summaryRows]);

  const canApply = applyBlockers.length === 0;

  const queueChipRaceReceipt = async (targetRows) => {
    let staff = {};
    try { staff = getStaffData() || {}; } catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
    let venue = {};
    try { venue = JSON.parse(localStorage.getItem('commander_venue') || '{}') || {}; }
    catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
    const brand = await readActiveReceiptVenueBrand(floor?.tournament?.venue_id ?? staff.venue_id);
    const venueName = brand.venueName || staff.venue_name || venue.name || '';
    const tournamentName = floor?.tournament?.name || 'Tournament';
    const timestamp = new Date().toISOString();

    const receipts = [{
      action_type: 'Chip Race',
      tournament_name: tournamentName,
      venue_name: venueName,
      venue_logo_url: brand.venueLogoUrl,
      player_name: 'Floor Summary',
      timestamp,
      lines: [
        { label: 'Venue', value: venueName || 'Poker Room' },
        { label: 'Raced Off', value: raceDenom.toLocaleString() },
        { label: 'Into', value: nextDenom.toLocaleString() },
        { label: 'Chips Raced', value: totals.totalChips.toLocaleString() },
        { label: 'Total Value', value: totals.totalValue.toLocaleString() },
        { label: 'Chips Handed Out', value: totals.totalReceived.toLocaleString() },
        { label: 'Race Chips Awarded', value: totals.chipsToAward.toLocaleString() },
        { label: 'Players Updated', value: String(targetRows.length) }
      ]
    }];

    targetRows.forEach(r => {
      receipts.push({
        action_type: 'Chip Race',
        tournament_name: tournamentName,
        venue_name: venueName,
        venue_logo_url: brand.venueLogoUrl,
        player_name: r.player_name || 'Player',
        chips: (r.received * nextDenom) + (r.wonRaceChip ? nextDenom : 0),
        timestamp,
        lines: [
          { label: 'Seat', value: `T${r.table_number}-S${r.seat_number ?? '-'}` },
          { label: `${raceDenom.toLocaleString()} Chips In`, value: r.count.toLocaleString() },
          { label: 'Value Raced', value: r.value.toLocaleString() },
          { label: `${nextDenom.toLocaleString()} Chips Out`, value: r.received.toLocaleString() },
          { label: 'Odd Chips', value: r.remainderChips.toLocaleString() },
          { label: 'Won Race Chip', value: r.wonRaceChip ? 'Yes' : 'No' },
          { label: 'New Stack', value: r.postRaceChips.toLocaleString() }
        ]
      });
    });

    try {
      const title = `Chip Race, ${raceDenom.toLocaleString()} Into ${nextDenom.toLocaleString()}`;
      const html = buildActionReceiptsHtml(receipts, { title });
      const thermalReceipts = buildThermalReceiptsForJob({ job_type: 'chip_race', payload: { receipts } });
      const localRes = await autoPrintReceipt({ html, thermalReceipts, title });
      if (localRes.printed) {
        return true;
      }
      const res = await commanderFetch('/api/commander/print-jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          job_type: 'chip_race',
          tournament_id: tournamentId,
          receipts,
          title,
          source: 'td_color_up'
        })
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        console.warn('[td/color-up] chip race print job failed:', extractError(json, 'Print Queue Failed'));
        return false;
      }
      return true;
    } catch (err) {
      console.warn('[td/color-up] chip race print job failed:', err?.message || err);
      return false;
    }
  };

  // P1-20: Standalone button to queue the chip race sheet to the Floor Print Station
  const handleSendToPrintStation = async () => {
    const activeRaceRows = raceRows.filter(r => r.count > 0);
    if (activeRaceRows.length === 0 || queueingPrint) return;
    setQueueingPrint(true);
    const ok = await queueChipRaceReceipt(activeRaceRows);
    setQueueingPrint(false);
    setToast({
      type: ok ? 'success' : 'error',
      text: ok
        ? 'Chip Race Sheet Queued At The Floor Print Station.'
        : 'Failed To Queue Chip Race Sheet At The Print Station.'
    });
  };

  const handleApplyRace = async () => {
    if (!canApply || applying) return;
    const targets = applyRows;
    setApplying(true);
    setApplyProgress({ done: 0, total: targets.length });

    const results = Object.fromEntries(
      Object.entries(applyResults).filter(([, v]) => v?.ok)
    );
    setApplyResults(results);
    const priorCount = Object.keys(results).length;
    const signatures = { ...appliedSignature };
    const applied = [];
    let failedCount = 0;

    for (const r of targets) {
      let settled = false;
      for (let attempt = 1; attempt <= 3 && !settled; attempt++) {
        try {
          const res = await commanderFetch(
            `/api/commander/tournaments/${tournamentId}/entries/${r.entry_id}/chips`,
            {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ chips: r.postRaceChips })
            }
          );

          if (res.status === 429 && attempt < 3) {
            const retryAfter = Number(res.headers.get('Retry-After'));
            await sleep(Math.min(15, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 2) * 1000);
            continue;
          }

          const json = await readJson(res);
          if (res.ok && json?.success) {
            results[r.entry_id] = { ok: true, message: `${r.postRaceChips.toLocaleString()} Chips` };
            signatures[r.entry_id] = raceSignature(r);
            applied.push(r);
          } else {
            results[r.entry_id] = {
              ok: false,
              message: extractError(json, `Failed (${res.status})`)
            };
            failedCount++;
          }
          settled = true;
        } catch (err) {
          if (attempt >= 3) {
            results[r.entry_id] = { ok: false, message: 'Network Error' };
            failedCount++;
            settled = true;
          } else {
            await sleep(500);
          }
        }
      }

      setApplyResults({ ...results });
      setAppliedSignature({ ...signatures });
      setApplyProgress({ done: Object.keys(results).length - priorCount, total: targets.length });
      await sleep(120);
    }

    let queued = false;
    if (applied.length > 0) {
      queued = await queueChipRaceReceipt(applied);
      broadcastChange('tournaments');
    }

    setApplying(false);
    setToast({
      type: failedCount === 0 ? 'success' : 'error',
      text: failedCount === 0
        ? `Chip Race Applied. ${applied.length} Stack${applied.length === 1 ? '' : 's'} Updated.${queued ? ' Receipt Queued At The Print Station.' : ''}`
        : `${applied.length} Updated, ${failedCount} Failed. Fix The Failed Rows And Re-Apply Them.`
    });

    await fetchFloor();
  };

  const handleHeld = (entryId, raw) => {
    setHeld(prev => ({ ...prev, [entryId]: digitsOnly(raw) }));
  };

  const handleDenom = (index, raw) => {
    setDenomsRaw(prev => {
      const next = prev.map((d, i) => (i === index ? digitsOnly(raw) : d));
      persistDenoms(next);
      return next;
    });
  };

  const handleRemoveDenom = (index) => {
    setDenomsRaw(prev => {
      const next = prev.filter((_, i) => i !== index);
      persistDenoms(next);
      return next;
    });
  };

  const handleAddDenom = () => {
    setDenomsRaw(prev => {
      const next = [...prev, ''];
      persistDenoms(next);
      return next;
    });
  };

  const handleResetDenoms = () => {
    const next = DEFAULT_DENOMS.map(String);
    setDenomsRaw(next);
    persistDenoms(next);
  };

  const handleClearCounts = () => {
    setHeld({});
    setTableWinnerOverrides({});
    setApplyResults({});
    setAppliedSignature({});
  };

  const handlePrint = () => {
    if (summaryRows.length === 0) return;
    const pw = window.open('', '_blank', 'width=760,height=900');
    // P0-19: Surface clear toast if browser popup blocker refuses the print window
    if (!pw) {
      setToast({
        type: 'error',
        text: 'Pop-Up Blocked. Allow Pop-Ups Or Tap Send To Print Station.'
      });
      return;
    }
    const tName = floor?.tournament?.name || 'Tournament';
    const esc = (s) => String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const summaryRaceRows = raceRows.filter(r => r.count > 0);
    pw.document.write(`<!DOCTYPE html><html><head><title>Color-Up Summary</title>
<style>
@page { margin: 12mm; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: Arial, Helvetica, sans-serif; color: #000; font-size: 13px; }
h1 { font-size: 20px; margin-bottom: 2mm; }
h2 { font-size: 14px; margin: 6mm 0 2mm; }
.meta { font-size: 12px; color: #444; margin-bottom: 4mm; }
table { width: 100%; border-collapse: collapse; }
th, td { border: 1px solid #999; padding: 2mm 3mm; text-align: left; }
th { background: #eee; font-size: 12px; text-transform: uppercase; letter-spacing: 0.5px; }
td.num, th.num { text-align: right; }
</style></head><body>
<h1>Color-Up Summary</h1>
<div class="meta">${esc(tName)}<br/>Racing Off ${raceDenom.toLocaleString()} Into ${nextDenom.toLocaleString()}<br/>${new Date().toLocaleString()}</div>
<table>
<thead><tr><th class="num">Table</th><th class="num">Seat</th><th>Player</th><th class="num">Chips Held</th><th class="num">Value</th><th class="num">Chips Received</th><th class="num">Odd Chips</th><th>Race Winner</th></tr></thead>
<tbody>
${summaryRaceRows.map(r => `<tr>
<td class="num">${esc(r.table_number)}</td>
<td class="num">${esc(r.seat_number ?? '')}</td>
<td>${esc(r.player_name)}</td>
<td class="num">${r.count.toLocaleString()}</td>
<td class="num">${r.value.toLocaleString()}</td>
<td class="num">${r.received.toLocaleString()}</td>
<td class="num">${r.remainderChips.toLocaleString()}</td>
<td>${r.wonRaceChip ? 'YES (+1)' : ''}</td>
</tr>`).join('')}
</tbody>
</table>
<h2>TDA Rule 27 Odd-Chip Race Results</h2>
<table>
<thead><tr><th class="num">Table</th><th class="num">Seat</th><th>Player</th><th class="num">Odd Chips</th><th class="num">Odd Value</th><th>Card-Draw Result</th></tr></thead>
<tbody>
${raceOrder.map(r => `<tr>
<td class="num">${esc(r.table_number)}</td>
<td class="num">${esc(r.seat_number ?? '')}</td>
<td>${esc(r.player_name)}</td>
<td class="num">${r.remainderChips.toLocaleString()}</td>
<td class="num">${r.remainderValue.toLocaleString()}</td>
<td>${winnerIdSet.has(r.entry_id) ? 'Won Race Chip' : '--'}</td>
</tr>`).join('')}
</tbody>
</table>
<h2>Total Race Chips Awarded: ${totals.chipsToAward.toLocaleString()} At ${nextDenom.toLocaleString()}</h2>
</body></html>`);
    pw.document.close();
    setTimeout(() => { pw.print(); pw.close(); }, 400);
  };

  const navigateTo = (path) => {
    const base = `/commander/td/${tournamentId}`;
    router.push(path ? `${base}${path}` : base);
  };

  // Loading and error states render inside the layout, so the global header
  // and the page image header stay (2026-11-28).
  if (loading) {
    return (
      <CommanderLayout title="Commander - Color-Up" backHref={`/commander/td/${tournamentId}`}>
        <div className="min-h-[50vh] bg-[#040D18] flex items-center justify-center">
          <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
        </div>
      </CommanderLayout>
    );
  }

  if (error || !floor) {
    return (
      <CommanderLayout title="Commander - Color-Up" backHref={`/commander/td/${tournamentId}`}>
        <div className="bg-[#040D18] p-4">
          <LoadError message={error || 'Tournament Not Found'} onRetry={() => { setLoading(true); fetchFloor(); }}>
            <SatinButton variant="secondary" onClick={() => returnToPreviousPage(router, `/commander/td/${tournamentId}`)}
              className="min-h-[44px] px-6 py-3 text-[#F2F7FF] rounded-lg text-base font-medium">
              Back
            </SatinButton>
          </LoadError>
        </div>
      </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title="Commander - Color-Up" backHref={`/commander/td/${tournamentId}`}>
      <SEOHead
        title="Commander - Color-Up"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />

      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] pb-24 font-sans">

        {/* ===== HEADER (P0-19 accurate summary) ===== */}
        <PageBar
          title="Color-Up & Chip Race"
          summary="Calculates Chip Races By Denomination, Lets You Pick TDA Rule 27 High-Card Winners Per Table, Applies Updated Stacks To The Tournament, And Prints Or Queues Floor Chip Race Sheets."
          status={`${players.length} Player${players.length === 1 ? '' : 's'} Live`}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <div className="flex items-center gap-2 ml-auto">
            <SatinButton variant="primary"
              type="button"
              onClick={() => setShowMathDrawer(true)}
              className="min-h-[44px] px-3 rounded-xl border border-[#1054AE]/50 text-[#F2F7FF] text-xs font-bold flex items-center gap-1.5 active:bg-[#0C55C0]/40"
            >
              <Vault className="w-4 h-4 text-[#F2F7FF]" />
              Vault Chip Planner
            </SatinButton>
            <button onClick={() => fetchFloor()} className="w-11 h-11 rounded-lg flex items-center justify-center active:bg-[#132A42]" title="Refresh" aria-label="Refresh">
              <RefreshCw className="w-5 h-5 text-[#BDD0E2]" />
            </button>
          </div>
        </PageBar>

        {/* ===== RACE SETUP ===== */}
        <div className="px-4 pt-3 space-y-3">
          {/* ===== TDA RULE 55 AUTOMATED COLOR-UP PLANNER & VAULT SWAP WORKSHEET ===== */}
          <TdaColorUpPlannerPanel
            tournamentId={tournamentId}
            onNotify={setToast}
          />

          {/* ===== PRE-BREAK CAGE BARREL PREP CARD ===== */}
          <div className="bg-[#0A1829] rounded-xl border border-[#1E3A5F] p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <Coins className="w-4 h-4 text-[#F2F7FF]" />
                <p className="text-xs font-bold text-white uppercase tracking-wider">
                  Pre-Break Cage Barrel Prep
                </p>
              </div>
              <span className="px-2 py-0.5 rounded bg-[#0D192E] text-[11px] font-semibold text-[#F2F7FF]">
                {cageBarrelPrep.breakdown.totalRacks} Total Cage Racks
              </span>
            </div>
            {cageBarrelPrep.allColorUps.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {cageBarrelPrep.allColorUps.map((cu, idx) => {
                  const racks = Math.max(1, Math.ceil((Number(cu.replacementChips) || 0) / 100));
                  const isNext = cageBarrelPrep.nextColorUpPrep?.retiredDenomination === cu.retiredDenomination;
                  return (
                    <div
                      key={`${cu.retiredDenomination}-${idx}`}
                      className={`p-3 rounded-lg border ${isNext ? 'bg-[#1054AE]/15 border-[#1054AE]/50' : 'bg-[#0D192E] border-[#1E3A5F]'}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-white">{cu.label}</span>
                        {isNext && (
                          <span className="px-1.5 py-0.5 rounded bg-[#1054AE] text-[10px] font-bold text-white">
                            Next Pull
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[#A9BDD1] mt-1">
                        Pull <strong className="text-white">{Number(cu.replacementChips || 0).toLocaleString()} × {Number(cu.replacementDenomination || 0).toLocaleString()}</strong> Chips ({racks} {racks === 1 ? 'Rack' : 'Racks'}) From Cage
                      </p>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-[#9FB3C8]">
                No Scheduled Color-Up Breaks Found In Blind Structure. Pull Replacement {nextDenom > 0 ? nextDenom.toLocaleString() : 'Higher'}-Denomination Barrels Based On Active Player Counts Below.
              </p>
            )}
          </div>

          {/* ===== VAULT CHIP INVENTORY SUMMARY STRIP ===== */}
          <div className="bg-[#0A1829] rounded-xl border border-[#445E77] px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-lg bg-[#0C55C0]/20 border border-[#1054AE]/40 flex items-center justify-center flex-shrink-0">
                <Vault className="w-4 h-4 text-[#F2F7FF]" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">
                  Vault Chip Inventory Summary
                </p>
                <p className="text-xs text-[#BDD0E2] mt-0.5">
                  {vaultInventory.totalRacks.toLocaleString()} Starting Rack{vaultInventory.totalRacks === 1 ? '' : 's'} ({vaultInventory.totalChipsRequired.toLocaleString()} Chips) + {vaultInventory.colorUpReserve.totalRacks.toLocaleString()} Color-Up Reserve Rack{vaultInventory.colorUpReserve.totalRacks === 1 ? '' : 's'} · {vaultInventory.startingChips.toLocaleString()} Stack
                </p>
              </div>
            </div>
            <SatinButton variant="primary"
              type="button"
              onClick={() => setShowMathDrawer(true)}
              className="min-h-[44px] px-3.5 rounded-xl border border-[#1054AE] text-white text-xs font-bold flex items-center gap-1.5 active:bg-[#0A4AA8] flex-shrink-0"
            >
              <Vault className="w-4 h-4" />
              Vault Chip Planner
            </SatinButton>
          </div>
          {/* ===== TDA RULE #24 COLOR-UP RACE-OFF ASSISTANT (PER-SEAT) ===== */}
          {toolSwitches.isOn('color_up_raceoff') && (
          <div className="bg-[#0D192E] rounded-xl border-2 border-[#1E3A5F] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#F2F7FF]" />
                <h2 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">
                  TDA Rule #24 Color-Up Race-Off Assistant
                </h2>
              </div>
              <span className="px-2 py-0.5 rounded-md bg-[#132240] border border-[#1E3A5F] text-[#A9BDD1] text-[11px] font-semibold">
                Cannot Eliminate Player In Chip Race
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-[11px] font-semibold uppercase text-[#A9BDD1]">Retiring Small Chip</span>
                <select
                  value={tda24FromDenom}
                  onChange={(e) => {
                    const nextFrom = Number(e.target.value) || 25;
                    setTda24FromDenom(nextFrom);
                    if (tda24ToDenom <= nextFrom) {
                      const nextValid = TDA_REPLACE_DENOMS.find((d) => d > nextFrom) || nextFrom * 4;
                      setTda24ToDenom(nextValid);
                    }
                  }}
                  className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                >
                  {TDA_REMOVE_DENOMS.map((d) => (
                    <option key={d} value={d}>{d.toLocaleString()}</option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-semibold uppercase text-[#A9BDD1]">Replacement Denomination</span>
                <select
                  value={tda24ToDenom}
                  onChange={(e) => setTda24ToDenom(Number(e.target.value) || 100)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                >
                  {TDA_REPLACE_DENOMS.filter((d) => d > tda24FromDenom).map((d) => (
                    <option key={d} value={d}>{d.toLocaleString()}</option>
                  ))}
                </select>
              </label>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
              <div className="p-2 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
                <div className="text-[10px] uppercase text-[#A9BDD1]">Small Chips</div>
                <div className="text-sm font-bold text-[#F2F7FF]">{tda24Result.totalSmallChips}</div>
              </div>
              <div className="p-2 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
                <div className="text-[10px] uppercase text-[#A9BDD1]">New {tda24ToDenom}s Needed</div>
                <div className="text-sm font-bold text-[#F2F7FF]">{tda24Result.totalNewChipsToIssue}</div>
              </div>
              <div className="p-2 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
                <div className="text-[10px] uppercase text-[#A9BDD1]">Race-Off Pool</div>
                <div className="text-sm font-bold text-[#F2F7FF]">{tda24Result.raceOffPoolChips} Chip{tda24Result.raceOffPoolChips === 1 ? '' : 's'}</div>
              </div>
              <div className="p-2 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
                <div className="text-[10px] uppercase text-[#A9BDD1]">Race Cards Dealt</div>
                <div className="text-sm font-bold text-[#F2F7FF]">{tda24Result.totalOddCards}</div>
              </div>
            </div>

            <div className="space-y-1.5">
              {tda24Seats.map((seat, idx) => {
                const resRow = tda24Result.seats[idx];
                return (
                  <div
                    key={seat.seat_number}
                    className="p-2 rounded-lg bg-[#0A1829] border flex items-center justify-between gap-2 flex-wrap text-xs"
                    style={{ borderColor: resRow?.protected_by_tda_24 ? '#F2F7FF' : '#1E3A5F' }}
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-[#F2F7FF] w-14">Seat {seat.seat_number}</span>
                      <input
                        type="number"
                        min="0"
                        value={seat.small_chips_count}
                        onChange={(e) => setTda24Seats((prev) => prev.map((r, i) => (i === idx ? { ...r, small_chips_count: e.target.value } : r)))}
                        placeholder={`# of ${tda24FromDenom}s`}
                        aria-label={`Seat ${seat.seat_number} Small Chip Count`}
                        className="w-24 px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF] text-center"
                      />
                      <SatinButton
                        size="sm"
                        variant={seat.has_larger_chips ? 'secondary' : 'danger'}
                        onClick={() => setTda24Seats((prev) => prev.map((r, i) => (i === idx ? { ...r, has_larger_chips: !r.has_larger_chips } : r)))}
                      >
                        {seat.has_larger_chips ? 'Has Larger' : 'Small Only'}
                      </SatinButton>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[#F2F7FF] font-semibold">
                        +{resRow?.guaranteed_new_chips || 0} New
                      </span>
                      <span className="text-[#A9BDD1]">
                        {resRow?.race_off_cards || 0} Race Card{resRow?.race_off_cards === 1 ? '' : 's'}
                      </span>
                      {resRow?.protected_by_tda_24 && (
                        <span className="px-2 py-0.5 rounded bg-[#132240] border border-[#F2F7FF] text-[#F2F7FF] font-bold text-[10px] uppercase">
                          TDA #24 Protected (Min 1 Chip)
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          )}

          {/* ===== TDA RULE 27 ODD-CHIP RACE CALCULATOR ===== */}
          <div className="bg-[#0A1829] rounded-xl border border-[#1E3A5F] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Calculator className="w-4 h-4 text-[#F2F7FF]" />
                <h2 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">
                  TDA Rule 27 Odd-Chip Race Calculator
                </h2>
              </div>
              <span className="px-2 py-0.5 rounded-md bg-[#1054AE]/15 border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-semibold">
                Round Up Rule
              </span>
            </div>

            <div>
              <p className="text-xs text-[#9FB3C8] font-semibold mb-1.5">Denomination Removed</p>
              <div className="grid grid-cols-5 gap-1.5">
                {TDA_REMOVE_DENOMS.map(d => (
                  <SatinButton variant={calcRemoveDenom === d ? 'primary' : 'secondary'}
                    key={d}
                    type="button"
                    onClick={() => handleSelectRemoveDenom(d)}
                    className={`px-1.5 min-h-[44px] rounded-lg text-xs font-bold border transition-colors ${calcRemoveDenom === d
                      ? 'border-[#1054AE] text-white'
                      : 'border-[#445E77] text-[#A9BDD1] active:bg-[#1E3A5F]'}`}
                  >
                    {d.toLocaleString()}
                  </SatinButton>
                ))}
              </div>
            </div>

            <div>
              <p className="text-xs text-[#9FB3C8] font-semibold mb-1.5">Replacement Chip</p>
              <div className="grid grid-cols-5 gap-1.5">
                {TDA_REPLACE_DENOMS.map(d => {
                  const invalid = d <= calcRemoveDenom;
                  return (
                    <SatinButton variant={calcReplaceDenom === d ? 'primary' : 'secondary'}
                      key={d}
                      type="button"
                      disabled={invalid}
                      onClick={() => setCalcReplaceDenom(d)}
                      className={`px-1.5 min-h-[44px] rounded-lg text-xs font-bold border transition-colors disabled:opacity-30 ${calcReplaceDenom === d
                        ? 'border-[#1054AE] text-[#040D18]'
                        : 'border-[#445E77] text-[#A9BDD1] active:bg-[#1E3A5F]'}`}
                    >
                      {d.toLocaleString()}
                    </SatinButton>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <span className="text-xs text-[#9FB3C8] font-semibold">
                  {calcInputMode === 'count' ? 'Table Odd-Chip Count' : 'Table Total Odd-Chip Value'}
                </span>
                <div className="flex rounded-lg overflow-hidden border border-[#445E77]">
                  <SatinButton variant={calcInputMode === 'count' ? 'primary' : 'secondary'}
                    type="button"
                    onClick={() => setCalcInputMode('count')}
                    className={`px-2.5 py-1 text-xs font-semibold ${calcInputMode === 'count' ? 'text-white' : 'text-[#9FB3C8]'}`}
                  >
                    By Count
                  </SatinButton>
                  <SatinButton variant={calcInputMode === 'value' ? 'primary' : 'secondary'}
                    type="button"
                    onClick={() => setCalcInputMode('value')}
                    className={`px-2.5 py-1 text-xs font-semibold ${calcInputMode === 'value' ? 'text-white' : 'text-[#9FB3C8]'}`}
                  >
                    By Value
                  </SatinButton>
                </div>
              </div>
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                value={calcOddInput}
                onChange={e => setCalcOddInput(digitsOnly(e.target.value))}
                onFocus={e => e.target.select()}
                placeholder={calcInputMode === 'count' ? 'Odd Chips (E.g. 7)' : 'Odd Value (E.g. 175)'}
                aria-label="Table Odd-Chip Count Or Value"
                className="w-full h-12 rounded-xl bg-[#132240] border border-[#445E77] px-4 text-lg font-bold text-white placeholder-[#9FB3C8]/50 focus:outline-none focus:border-[#1054AE]"
              />
              {tdaCalc.hasRemainderWarning && (
                <p className="mt-1 text-xs text-[#F2F7FF]">
                  Value Is Not An Exact Multiple Of {calcRemoveDenom.toLocaleString()}. Race Award Still Rounds Up Per TDA Rule 27.
                </p>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2 rounded-xl bg-[#0D192E] border border-[#1E3A5F] p-3 text-center">
              <div>
                <p className="text-base font-bold text-white">{tdaCalc.oddCount.toLocaleString()}</p>
                <p className="text-xs text-[#9FB3C8]">Odd Chips</p>
              </div>
              <div>
                <p className="text-base font-bold text-[#F2F7FF]">{tdaCalc.oddTotalValue.toLocaleString()}</p>
                <p className="text-xs text-[#9FB3C8]">Odd Value</p>
              </div>
              <div>
                <p className="text-base font-bold text-[#F2F7FF]">
                  {tdaCalc.raceChipsAwarded.toLocaleString()} × {calcReplaceDenom.toLocaleString()}
                </p>
                <p className="text-xs text-[#9FB3C8]">Race-Up Awarded</p>
              </div>
            </div>

            <p className="text-xs text-[#A9BDD1] leading-relaxed">
              TDA Rule 27: Round Up To The Next Whole Higher-Denomination Chip; One Card Per Odd Chip, Highest Card Wins, Max One Chip Won Per Player.
            </p>

            <SatinButton variant="primary"
              type="button"
              onClick={handleCopyRaceInstructions}
              className="w-full min-h-[44px] rounded-xl border border-[#1054AE]/50 text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-2 active:bg-[#1E3A5F]"
            >
              {calcCopied ? <Check className="w-4 h-4 text-[#F2F7FF]" /> : <Copy className="w-4 h-4" />}
              {calcCopied ? 'Race Instructions Copied' : 'Copy Race Instructions'}
            </SatinButton>
          </div>

          {/* P1-20: Auto-Suggest Next Color-Up from Blind Structure */}
          {suggestedColorUp && (
            <div className="bg-[#0C55C0]/15 border border-[#1054AE]/40 rounded-xl px-4 py-3 flex items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <Sparkles className="w-4 h-4 text-[#F2F7FF] flex-shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Suggested Next Color-Up</p>
                  <p className="text-xs text-[#F2F7FF] mt-0.5">
                    Level {suggestedColorUp.nextLevel} Small Blind Is {suggestedColorUp.nextSmallBlind.toLocaleString()}. Race Off {suggestedColorUp.raceDenom.toLocaleString()} Into {suggestedColorUp.nextDenom.toLocaleString()}.
                  </p>
                </div>
              </div>
              {raceDenom !== suggestedColorUp.raceDenom && (
                <SatinButton variant="primary"
                  onClick={() => setRaceDenomRaw(String(suggestedColorUp.raceDenom))}
                  className="min-h-[44px] sm:min-h-[36px] px-3 rounded-lg text-white text-xs font-bold flex-shrink-0 active:opacity-90"
                >
                  Use {suggestedColorUp.raceDenom.toLocaleString()}
                </SatinButton>
              )}
            </div>
          )}

          <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4">
            <div className="flex items-center gap-2 mb-3">
              <Layers className="w-4 h-4 text-[#F2F7FF]" />
              <span className="text-xs text-[#BDD0E2] uppercase tracking-wider font-semibold">
                Denomination Being Raced Off
              </span>
            </div>
            <input
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              value={raceDenomRaw}
              onChange={e => setRaceDenomRaw(digitsOnly(e.target.value))}
              onFocus={e => e.target.select()}
              aria-label="Denomination Being Raced Off"
              className="w-full h-14 rounded-xl bg-[#132A42] border border-[#5A7590] px-4 text-2xl font-bold text-white focus:outline-none focus:border-[#1054AE]"
            />
            <div className="mt-3 flex items-center justify-between">
              <span className="text-xs text-[#BDD0E2]">Next Denomination Up</span>
              <span className={`text-sm font-bold ${nextDenom > 0 ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}>
                {nextDenom > 0 ? nextDenom.toLocaleString() : 'None Available'}
              </span>
            </div>
            {nextDenom === 0 && (
              <p className="mt-2 text-xs text-[#EF4444]">
                Add A Higher Denomination To The List Below Before Racing.
              </p>
            )}
          </div>

          {/* ===== DENOMINATIONS IN PLAY ===== */}
          <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4">
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs text-[#BDD0E2] uppercase tracking-wider font-semibold">
                Denominations In Play
              </span>
              <button onClick={handleResetDenoms}
                className="min-h-11 text-xs text-[#F2F7FF] font-semibold px-2 py-1 rounded-lg active:bg-[#132A42]">
                Reset
              </button>
            </div>
            <div className="space-y-2">
              {denomsRaw.map((d, i) => (
                <div key={i} className="flex items-center gap-2">
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={d}
                    onChange={e => handleDenom(i, e.target.value)}
                    onFocus={e => e.target.select()}
                    aria-label={`Denomination ${i + 1}`}
                    className="min-w-0 flex-1 h-12 rounded-xl bg-[#132A42] border border-[#5A7590] px-4 text-base font-semibold text-white focus:outline-none focus:border-[#1054AE]"
                  />
                  <SatinButton variant="secondary" onClick={() => handleRemoveDenom(i)}
                    className="w-12 h-12 rounded-xl flex items-center justify-center active:bg-[#1B3753] flex-shrink-0"
                    title="Remove Denomination" aria-label={`Remove Denomination ${i + 1}`}>
                    <X className="w-4 h-4 text-[#EF4444]" />
                  </SatinButton>
                </div>
              ))}
            </div>
            <SatinButton variant="secondary" onClick={handleAddDenom}
              className="mt-3 w-full h-12 rounded-xl text-[#F2F7FF] text-sm font-semibold flex items-center justify-center gap-2 active:bg-[#1B3753]">
              <Plus className="w-4 h-4" /> Add Denomination
            </SatinButton>
          </div>

          {/* ===== RACE TOTALS ===== */}
          <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4">
            <div className="flex items-center gap-2 mb-3">
              <Coins className="w-4 h-4 text-[#F2F7FF]" />
              <span className="text-xs text-[#BDD0E2] uppercase tracking-wider font-semibold">
                Race Totals
              </span>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <p className="text-lg font-bold text-white">{totals.totalChips.toLocaleString()}</p>
                <p className="text-xs text-[#BDD0E2] uppercase tracking-wider">Chips Being Raced</p>
              </div>
              <div>
                <p className="text-lg font-bold text-white">{totals.totalValue.toLocaleString()}</p>
                <p className="text-xs text-[#BDD0E2] uppercase tracking-wider">Total Value Raced</p>
              </div>
              <div>
                <p className="text-lg font-bold text-[#F2F7FF]">{totals.totalReceived.toLocaleString()}</p>
                <p className="text-xs text-[#BDD0E2] uppercase tracking-wider">Chips Handed Out</p>
              </div>
              <div>
                <p className="text-lg font-bold text-[#F2F7FF]">{totals.chipsToAward.toLocaleString()}</p>
                <p className="text-xs text-[#BDD0E2] uppercase tracking-wider">Chips To Award By Race</p>
              </div>
            </div>
            <div className="mt-3 pt-3 border-t border-[#445E77] flex items-center justify-between">
              <span className="text-xs text-[#BDD0E2]">Total Odd Chip Value</span>
              <span className="text-sm font-bold text-white">{totals.totalRemainderValue.toLocaleString()}</span>
            </div>
          </div>
        </div>

        {/* ===== PLAYER ENTRY ===== */}
        <div className="px-4 pt-4">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-semibold text-[#BDD0E2] uppercase tracking-wider">
              Chips Held Per Player
            </h2>
            <button onClick={handleClearCounts}
              className="min-h-11 text-xs text-[#F2F7FF] font-semibold px-2 py-1 rounded-lg active:bg-[#132A42]">
              Clear All
            </button>
          </div>
          <div className="bg-[#0A1829] rounded-xl border border-[#445E77] divide-y divide-[#445E77] overflow-hidden">
            {raceRows.map(r => (
              <div key={r.entry_id} className="px-4 py-3 flex items-center gap-3">
                <span className="w-16 text-xs text-[#BDD0E2] font-mono flex-shrink-0">
                  T{r.table_number}-S{r.seat_number ?? '-'}
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-[#F2F7FF] truncate">{r.player_name}</p>
                  <p className="text-xs text-[#BDD0E2]">
                    Value {r.value.toLocaleString()}, Receives {r.received.toLocaleString()}, Odd {r.remainderChips.toLocaleString()}
                  </p>
                  {r.count > 0 && appliedSignature[r.entry_id] !== raceSignature(r) && (
                    <p className={`text-xs font-semibold ${r.postRaceChips < 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                      New Stack {r.postRaceChips.toLocaleString()}
                      {r.wonRaceChip ? ', Wins Race Chip' : ''}
                    </p>
                  )}
                  {applyResults[r.entry_id] && (
                    <p className={`text-xs font-semibold flex items-center gap-1 ${applyResults[r.entry_id].ok ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}>
                      {applyResults[r.entry_id].ok
                        ? <CheckCircle2 className="w-3.5 h-3.5" />
                        : <XCircle className="w-3.5 h-3.5" />}
                      {applyResults[r.entry_id].message}
                    </p>
                  )}
                </div>
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  data-colorup-entry={r.entry_id}
                  value={held[r.entry_id] ?? ''}
                  placeholder="0"
                  onChange={e => handleHeld(r.entry_id, e.target.value)}
                  onFocus={e => e.target.select()}
                  aria-label={`Raced Chips Held By ${r.player_name}`}
                  className="w-24 h-14 rounded-xl bg-[#132A42] border border-[#5A7590] px-3 text-right text-xl font-bold text-white placeholder-[#BDD0E2]/40 focus:outline-none focus:border-[#1054AE] flex-shrink-0"
                />
              </div>
            ))}
            {rows.length === 0 && (
              <div className="px-4 py-8 text-center text-sm text-[#BDD0E2]">No Live Players</div>
            )}
          </div>
        </div>

        {/* ===== TDA RULE 27 CARD-DRAW RACE WINNER PICKER (P0-19) ===== */}
        <div className="px-4 pt-4">
          <div className="flex items-center gap-2 mb-2">
            <Award className="w-4 h-4 text-[#F2F7FF]" />
            <h2 className="text-sm font-semibold text-[#BDD0E2] uppercase tracking-wider">
              TDA Rule 27 Odd-Chip Race Winners
            </h2>
          </div>
          <div className="space-y-3">
            {tableRaces.length === 0 ? (
              <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4">
                <p className="py-4 text-center text-sm text-[#BDD0E2]">No Odd Chips To Race</p>
              </div>
            ) : tableRaces.map(tr => {
              const complete = tr.selectedWinners.length === tr.chipsToAward;
              return (
                <div key={tr.table_number} className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div>
                      <h3 className="text-sm font-bold text-white">Table {tr.table_number}</h3>
                      <p className="text-xs text-[#BDD0E2]">
                        {tr.chipsToAward} Chip{tr.chipsToAward === 1 ? '' : 's'} At {nextDenom > 0 ? nextDenom.toLocaleString() : '--'} To Award · Tap High-Card Draw Winner{tr.chipsToAward === 1 ? '' : 's'}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      <span className={`px-2 py-1 rounded-lg text-xs font-bold ${complete ? 'bg-[#1054AE]/20 text-[#F2F7FF]' : 'bg-[#EF4444]/15 text-[#EF4444]'}`}>
                        {tr.selectedWinners.length} / {tr.chipsToAward}
                      </span>
                      {tr.isCustomized && (
                        <SatinButton variant="secondary"
                          onClick={() => resetTableWinners(tr.table_number)}
                          className="text-xs text-[#F2F7FF] font-semibold px-2 py-1 rounded-lg active:bg-[#1B3753]"
                        >
                          Reset
                        </SatinButton>
                      )}
                    </div>
                  </div>
                  <div className="divide-y divide-[#445E77]">
                    {tr.oddPlayers.map(r => {
                      const isWinner = tr.selectedWinners.includes(r.entry_id);
                      return (
                        <SatinButton variant={isWinner ? 'primary' : 'secondary'}
                          key={r.entry_id}
                          type="button"
                          onClick={() => toggleTableWinner(tr, r.entry_id)}
                          disabled={tr.chipsToAward === 0}
                          className={`w-full min-h-[52px] py-2.5 px-2 flex items-center gap-3 text-left rounded-lg transition-colors ${isWinner ? '' : 'active:bg-[#132A42]'} disabled:opacity-50`}
                        >
                          <span className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0 ${isWinner
                            ? 'bg-[#0C55C0] text-white'
                            : 'bg-[#132A42] text-[#BDD0E2]'
                            }`}>
                            {isWinner ? <CheckCircle2 className="w-4 h-4" /> : `S${r.seat_number ?? '-'}`}
                          </span>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium text-[#F2F7FF] truncate">{r.player_name}</p>
                            <p className="text-xs text-[#BDD0E2]">
                              Seat {r.seat_number ?? '-'} · {r.remainderChips.toLocaleString()} Card{r.remainderChips === 1 ? '' : 's'} ({r.remainderValue.toLocaleString()} Odd)
                            </p>
                          </div>
                          <span className={`px-2.5 py-1 rounded-lg text-xs font-bold flex-shrink-0 ${isWinner
                            ? 'bg-[#1054AE]/25 text-[#F2F7FF] border border-[#1054AE]/40'
                            : 'bg-[#132A42] text-[#BDD0E2]'}`}>
                            {isWinner ? 'Race Winner' : 'Select'}
                          </span>
                        </SatinButton>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* ===== APPLY CHIP RACE ===== */}
        <div className="px-4 pt-4">
          <h2 className="text-sm font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">
            Apply Chip Race
          </h2>
          <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4">
            <p className="text-xs text-[#BDD0E2] mb-3">
              Writes Each Player&apos;s Post-Race Stack Back To The Tournament And Queues A Paper Record At The Print Station.
            </p>

            {applyBlockers.length > 0 && (
              <div className="mb-3 space-y-1.5">
                {applyBlockers.map((b, i) => (
                  <div key={i} className="flex items-start gap-2 px-3 py-2 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/30">
                    <AlertTriangle className="w-4 h-4 text-[#EF4444] flex-shrink-0 mt-0.5" />
                    <span className="text-xs text-[#EF4444] leading-snug">{b}</span>
                  </div>
                ))}
              </div>
            )}

            {applying && (
              <div className="mb-3">
                <div className="flex items-center justify-between text-xs text-[#BDD0E2] mb-1.5">
                  <span>Updating Stacks</span>
                  <span className="font-mono">{applyProgress.done} / {applyProgress.total}</span>
                </div>
                <div className="h-2 rounded-full bg-[#132A42] overflow-hidden">
                  <div className="h-full bg-[#0C55C0] transition-all"
                    style={{ width: `${applyProgress.total > 0 ? Math.round((applyProgress.done / applyProgress.total) * 100) : 0}%` }} />
                </div>
              </div>
            )}

            <SatinButton variant="primary"
              onClick={() => setShowApplyConfirm(true)}
              disabled={!canApply || applying}
              className="w-full h-14 rounded-xl text-white text-base font-bold flex items-center justify-center gap-2 active:bg-[#22558D] disabled:opacity-40 disabled:active:bg-[#0C55C0]"
            >
              {applying
                ? <><Loader2 className="w-5 h-5 animate-spin" /> Applying Chip Race...</>
                : <><Zap className="w-5 h-5" /> Apply Chip Race ({applyRows.length} Player{applyRows.length === 1 ? '' : 's'})</>
              }
            </SatinButton>
          </div>
        </div>

        {/* ===== PRINT / FLOOR PRINT STATION SUMMARY (P1-20) ===== */}
        <div className="px-4 pt-4">
          <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
            <h2 className="text-sm font-semibold text-[#BDD0E2] uppercase tracking-wider">
              Print / Display Summary
            </h2>
            <div className="flex items-center gap-2">
              <SatinButton variant="primary"
                onClick={handleSendToPrintStation}
                disabled={summaryRows.length === 0 || queueingPrint}
                className="px-3 min-h-[44px] sm:min-h-[40px] rounded-lg border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-bold flex items-center gap-1.5 active:scale-[0.98] transition-transform disabled:opacity-40"
              >
                {queueingPrint ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Printer className="w-3.5 h-3.5" />}
                Send To Print Station
              </SatinButton>
              <SatinButton variant="primary" onClick={handlePrint} disabled={summaryRows.length === 0}
                className="px-3 min-h-[44px] sm:min-h-[40px] rounded-lg text-white text-xs font-bold flex items-center gap-1.5 active:scale-[0.98] transition-transform disabled:opacity-40">
                <Printer className="w-3.5 h-3.5" /> Print
              </SatinButton>
            </div>
          </div>
          <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4">
            <p className="text-sm font-bold text-white">{floor.tournament?.name}</p>
            <p className="text-xs text-[#BDD0E2] mb-3">
              Racing Off {raceDenom.toLocaleString()} Into {nextDenom > 0 ? nextDenom.toLocaleString() : '--'}
            </p>
            <div className="grid grid-cols-[3rem_2.5rem_1fr_4.5rem] gap-x-2 gap-y-1.5 text-xs">
              <span className="text-xs text-[#BDD0E2] uppercase tracking-wider">Table</span>
              <span className="text-xs text-[#BDD0E2] uppercase tracking-wider">Seat</span>
              <span className="text-xs text-[#BDD0E2] uppercase tracking-wider">Name</span>
              <span className="text-xs text-[#BDD0E2] uppercase tracking-wider text-right">Received</span>
              {raceRows.filter(r => r.count > 0).map(r => (
                <div key={r.entry_id} className="contents">
                  <span className="text-[#F2F7FF] font-mono">{r.table_number}</span>
                  <span className="text-[#F2F7FF] font-mono">{r.seat_number ?? '-'}</span>
                  <span className="text-[#F2F7FF] truncate">
                    {r.player_name}{r.wonRaceChip ? ' (+1 Race)' : ''}
                  </span>
                  <span className="text-[#F2F7FF] font-bold text-right">
                    {(r.received + (r.wonRaceChip ? 1 : 0)).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
            {summaryRows.length === 0 && (
              <p className="text-sm text-[#BDD0E2] text-center py-4">Enter Chip Counts To Build The Summary</p>
            )}
          </div>
        </div>

        {/* ===== APPLY CONFIRMATION ===== */}
        {showApplyConfirm && (
          <SatinDialog
            id="td-color-up-apply-confirm"
            open
            onDismiss={() => setShowApplyConfirm(false)}
            labelledBy="td-color-up-apply-title"
            sheetClassName="w-full max-w-sm p-6"
          >
            <div className="text-center mb-4">
              <div className="w-14 h-14 rounded-full mx-auto mb-3 flex items-center justify-center bg-[#1054AE]/20">
                <Zap className="w-7 h-7 text-[#F2F7FF]" />
              </div>
              <h3 id="td-color-up-apply-title" className="text-lg font-bold text-white">Apply Chip Race?</h3>
              <p className="text-sm text-[#BDD0E2] mt-1">
                {applyRows.length} Player{applyRows.length === 1 ? '' : 's'} Will Have Their Stack Overwritten With The Post-Race Total.
                Racing Off {raceDenom.toLocaleString()} Into {nextDenom.toLocaleString()}. This Cannot Be Undone Automatically.
              </p>
            </div>
            <div className="flex gap-3">
              <SatinButton variant="secondary" onClick={() => setShowApplyConfirm(false)}
                className="flex-1 h-12 rounded-xl text-[#F2F7FF] font-medium active:bg-[#1B3753]">
                Cancel
              </SatinButton>
              <SatinButton variant="primary"
                onClick={async () => { setShowApplyConfirm(false); await handleApplyRace(); }}
                className="flex-1 h-12 rounded-xl text-white font-bold active:opacity-80">
                Apply
              </SatinButton>
            </div>
          </SatinDialog>
        )}

        {/* ===== TOAST ===== */}
        {toast && (
          <div style={{
            position: 'fixed', bottom: 88, left: 16, right: 16, zIndex: 70,
            padding: '12px 16px', borderRadius: 12,
            background: toast.type === 'success' ? '#1054AE' : '#DC2626',
            color: '#fff', fontSize: 13, fontWeight: 600,
            boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
            display: 'flex', alignItems: 'center', gap: 8,
            maxWidth: 560, marginLeft: 'auto', marginRight: 'auto',
          }}>
            <span style={{ flex: 1 }}>{toast.text}</span>
            <button onClick={() => setToast(null)} style={{
              background: 'none', border: 'none', color: '#fff',
              cursor: 'pointer', fontSize: 18, lineHeight: 1, padding: 0,
            }} aria-label="Dismiss">&times;</button>
          </div>
        )}

        {/* ===== BOTTOM NAV BAR ===== */}
        <nav className="fixed bottom-0 left-0 right-0 bg-[#0A1829] border-t border-[#445E77] z-40">
          <div className="flex items-center justify-around h-16 max-w-2xl mx-auto">
            {NAV_ITEMS.map(item => {
              const Icon = item.icon;
              return (
                <button key={item.key} onClick={() => navigateTo(item.path)}
                  className="flex flex-col items-center justify-center gap-0.5 w-16 h-14 rounded-lg text-[#BDD0E2] active:text-[#F2F7FF]">
                  <Icon className="w-5 h-5" />
                  <span className="text-xs font-medium">{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>
      </div>

      {showMathDrawer && (
        <TournamentProMathDrawer
          isOpen={showMathDrawer}
          onClose={() => setShowMathDrawer(false)}
          initialTab="inventory"
          tournamentName={floor?.tournament?.name || 'Tournament'}
          guaranteedPool={Number(floor?.tournament?.guaranteed_pool) || 0}
          buyinAmount={Number(floor?.tournament?.buyin_amount) || 0}
          entriesCount={Number(floor?.stats?.initial_entries ?? floor?.stats?.total_entries) || players.length}
          reentriesCount={Number(floor?.stats?.total_rebuys) || 0}
          addonAmount={Number(floor?.tournament?.addon_cost) || 0}
          addonsCount={Number(floor?.stats?.total_addons) || 0}
          startingChips={Number(floor?.tournament?.starting_chips) || 20000}
          expectedEntries={vaultInventory.expectedEntries}
          expectedReentries={vaultInventory.expectedReentries}
          denominations={denoms.length >= 2 ? denoms : null}
        />
      )}
    </CommanderLayout>
  );
}
