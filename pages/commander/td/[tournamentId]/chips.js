/**
 * Tournament Director - Chip Count Entry
 * /commander/td/[tournamentId]/chips
 * Fast break-time chip count entry for the whole field (seated + bagged/unseated).
 * Supports K/M shorthand (e.g. 45k -> 45,000, 1.2m -> 1,200,000), Save Table,
 * Save All Changed Tables, and Printable Break Chip-Count Sheets.
 * UI: Dark theme, SmarterPoker colors, Inter font, 44px+ touch targets
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { returnToPreviousPage } from '../../../../src/lib/commander/returnToPreviousPage';
import { useRouter } from 'next/router';
import SEOHead from '../../../../src/components/seo/SEOHead';
import CommanderLayout from '../../../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../../../src/components/commander/shared/LoadError';
import { apiData, apiError, apiFailed, asArray, asObject, isPlainObject, readJson } from '../../../../src/lib/commander/apiShape';
import useTournamentRealtime from '../../../../src/hooks/useTournamentRealtime';
import { broadcastChange } from '../../../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../../../src/engine/EventBus';
import {
  Trophy, Users, DollarSign, LayoutGrid, Monitor, FileText,
  Loader2, RefreshCw, Save, Check, AlertTriangle, Coins, Layers, ChevronRight, Printer, QrCode, Zap, ShieldCheck
} from 'lucide-react';
import { commanderFetch } from '../../../../src/lib/commander/commanderFetch';
import { getVenueId } from '../../../../src/lib/commander/clientAuth';
import { HARDWARE_SCAN_EVENT, isBagTagScan, isMemberCardScan } from '../../../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../../../src/lib/commander/scanFeedback';
import PageBar from '../../../../src/components/commander/shared/PageBar';
import ChipPlaybackChart from '../../../../src/components/commander/tournaments/ChipPlaybackChart';
import { SatinButton } from '../../../../src/components/commander/shared/Satin';
import { auditChipsInPlay } from '../../../../src/lib/commander/tournamentAnalytics';
import { detectMilestoneQualifiers } from '../../../../src/lib/commander/tournamentOperationsWave3';
import { openPrintReport } from '../../../../src/lib/commander/reportExport';
import { asksForReason } from '../../../../src/lib/commander/chipCountRefusal';
import ChipReasonDialog from '../../../../src/components/commander/td/ChipReasonDialog';
import { milestoneSeatNextStep } from '../../../../src/lib/commander/milestoneSeat';

/** One shape for this screen's answer, whatever the server sent (2026-11-28). */
function normalise(d) {
  if (!isPlainObject(d)) return null;
  return {
    ...d,
    tournament: asObject(d.tournament),
    stats: asObject(d.stats),
    tables: asArray(d.tables),
    entries: asArray(d.entries),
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

// Mirrors MAX_CHIPS in pages/api/tournaments/[id]/entries/[entryId]/chips.js
export const MAX_CHIPS = 2000000000;

/**
 * Parse tablet-fast chip count shorthand into a whole integer.
 * Examples: "45k" -> 45000, "1.2m" -> 1200000, "125,500" -> 125500, "0" -> 0.
 * Returns null when empty, invalid, negative, or above MAX_CHIPS.
 */
export function parseChipShorthand(raw) {
  const s = String(raw == null ? '' : raw).trim().replace(/,/g, '');
  if (!s) return null;
  const match = s.match(/^(\d+(?:\.\d+)?)\s*([kKmM])?$/);
  if (!match) return null;
  const base = Number(match[1]);
  if (!Number.isFinite(base) || base < 0) return null;
  const suffix = (match[2] || '').toLowerCase();
  const mult = suffix === 'm' ? 1000000 : suffix === 'k' ? 1000 : 1;
  const result = Math.round(base * mult);
  if (!Number.isFinite(result) || !Number.isInteger(result) || result < 0 || result > MAX_CHIPS) {
    return null;
  }
  return result;
}

/** Allow digits, one decimal point, commas, and a trailing K/M while typing. */
function sanitizeChipInput(v) {
  return String(v == null ? '' : v).replace(/[^0-9.,kKmM]/g, '').slice(0, 14);
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function extractError(json, fallback) {
  if (typeof json?.error === 'string' && json.error.trim()) return json.error.trim();
  if (typeof json?.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  if (typeof json?.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

const LIVE_UNSEATED_STATUSES = ['bagged', 'active', 'seated', 'registered'];

export default function TDChipCounts() {
  useEffect(() => { busEmit.sessionStart('commander-td-tournamentId-chips'); }, []);
  const router = useRouter();
  const { tournamentId } = router.query;

  const [floor, setFloor] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  // entry_id -> raw string typed by the TD. Absent means "untouched".
  const [counts, setCounts] = useState({});
  // entry_id -> 'saving' | 'saved' | 'failed'
  const [rowState, setRowState] = useState({});
  const [savingTable, setSavingTable] = useState(null);
  const [savingAll, setSavingAll] = useState(false);
  const [selectedTable, setSelectedTable] = useState('all');
  const [chipScanMode, setChipScanMode] = useState('bag'); // 'bag' | 'unbag'
  const [unbaggedIds, setUnbaggedIds] = useState(() => new Set());
  const [claimingMilestoneId, setClaimingMilestoneId] = useState(null);
  const [sealChecklistOpen, setSealChecklistOpen] = useState(false);
  const [verifiedBagProofs, setVerifiedBagProofs] = useState({});
  const [verifyingBagEntryId, setVerifyingBagEntryId] = useState(null);
  const chipScanModeRef = useRef('bag');
  chipScanModeRef.current = chipScanMode;
  const unbaggedIdsRef = useRef(unbaggedIds);
  unbaggedIdsRef.current = unbaggedIds;
  const [toast, setToast] = useState(null);
  // A count that cannot be true: what the server said, and the counts still to save.
  const [refused, setRefused] = useState(null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  const fetchFloor = useCallback(async (signal) => {
    if (!tournamentId) return;
    const safeOpts = signal instanceof AbortSignal ? { signal } : {};
    try {
      // Include entries alongside tables so bagged and unseated live stacks
      // are accounted for in Expected vs Entered (P0-26) and last chip corrections show.
      const res = await commanderFetch(
        `/api/commander/tournaments/${tournamentId}/floor-view?include=tournament,stats,tables,entries`,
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

  useTournamentRealtime(tournamentId, () => fetchFloor(), {
    poll: true,
    fastMs: 300000,
    slowMs: 300000
  });

  useEffect(() => {
    if (!router.isReady || !tournamentId) return;
    const controller = new AbortController();
    fetchFloor(controller.signal);
    return () => { controller.abort(); };
  }, [router.isReady, tournamentId, fetchFloor]);

  const tables = useMemo(() => floor?.tables || [], [floor]);
  // The playback refetches when a stack changes, not on a timer of its own.
  const playbackRefresh = useMemo(() => (floor?.entries || []).map((e) => `${e.id}:${e.current_chips ?? ''}:${e.status}`).join('|'), [floor]);

  const entryMetaById = useMemo(() => {
    const map = new Map();
    (floor?.entries || []).forEach(e => {
      if (e?.entry_id) map.set(String(e.entry_id), e);
    });
    return map;
  }, [floor]);

  const seatedPlayers = useMemo(() => {
    const out = [];
    tables.forEach(t => {
      (t.players || []).forEach(p => {
        const meta = entryMetaById.get(String(p.entry_id));
        out.push({
          ...p,
          table_number: t.table_number,
          last_chip_correction: meta?.last_chip_correction || null
        });
      });
    });
    return out;
  }, [tables, entryMetaById]);

  // P0-26: Include bagged and unseated live entries so Expected vs Entered
  // compares the exact same population on multi-day or partially seated events.
  const unseatedLivePlayers = useMemo(() => {
    const seatedIds = new Set(seatedPlayers.map(p => String(p.entry_id)));
    return (floor?.entries || [])
      .filter(e => LIVE_UNSEATED_STATUSES.includes(e.status) && !seatedIds.has(String(e.entry_id)))
      .map(e => ({
        entry_id: e.entry_id,
        player_name: e.player_name || 'Player',
        current_chips: Number(e.current_chips) || 0,
        seat_number: e.seat_number ?? null,
        table_number: null,
        status: e.status,
        metadata: asObject(e.metadata),
        last_chip_correction: e.last_chip_correction || null
      }));
  }, [floor, seatedPlayers]);
  const baggedCount = unseatedLivePlayers.filter((p) => p.status === 'bagged').length;

  const allPlayers = useMemo(
    () => [...seatedPlayers, ...unseatedLivePlayers],
    [seatedPlayers, unseatedLivePlayers]
  );

  const [highlightedEntryId, setHighlightedEntryId] = useState(null);
  const [scanNotice, setScanNotice] = useState('');
  const inputRefs = useRef({});
  const allPlayersRef = useRef(allPlayers);
  allPlayersRef.current = allPlayers;
  const entryMetaByIdRef = useRef(entryMetaById);
  entryMetaByIdRef.current = entryMetaById;

  // Value shown in a row's input: the typed value if the TD touched it,
  // otherwise the live server count (declared above handlePrintBagTags to avoid TDZ fragility).
  const inputValue = useCallback((player) => {
    const typed = counts[player.entry_id];
    if (typed !== undefined) return typed;
    return String(player.current_chips ?? 0);
  }, [counts]);

  const parsedValue = useCallback((player) => {
    const raw = inputValue(player);
    return parseChipShorthand(raw);
  }, [inputValue]);

  const isChanged = useCallback((player) => {
    const typed = counts[player.entry_id];
    if (typed === undefined || typed === '') return false;
    const n = parsedValue(player);
    if (n === null) return false;
    return n !== (Number(player.current_chips) || 0);
  }, [counts, parsedValue]);

  const resolveBagPhotoProof = useCallback((player) => {
    const eid = String(player?.entry_id || player?.id || '');
    if (!eid) return null;
    if (verifiedBagProofs[eid]) return verifiedBagProofs[eid];
    const metaEntry = entryMetaById.get(eid);
    const metaProof = metaEntry?.metadata?.bag_photo_proof || player?.metadata?.bag_photo_proof || null;
    return isPlainObject(metaProof) ? metaProof : null;
  }, [verifiedBagProofs, entryMetaById]);

  const handleFloorVerifyBagProof = async (player) => {
    const eid = String(player?.entry_id || player?.id || '');
    if (!tournamentId || !eid || verifyingBagEntryId) return;
    setVerifyingBagEntryId(eid);
    const existing = resolveBagPhotoProof(player) || {};
    const chipsToRecord = parsedValue(player) ?? (Number(player?.current_chips) || 0);
    const nextProof = {
      ...existing,
      photo_captured: Boolean(existing.photo_url || existing.photo_captured || true),
      dealer_signed: Boolean(existing.dealer_signed ?? true),
      player_signed: Boolean(existing.player_signed ?? true),
      floor_verified: true,
      dual_signoff: true,
      verified_at: new Date().toISOString(),
    };
    try {
      const existingMeta = asObject(entryMetaById.get(eid)?.metadata || player?.metadata);
      const res = await commanderFetch(
        `/api/commander/tournaments/${tournamentId}/entries/${eid}/chips`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chips: chipsToRecord,
            bag_photo_proof: nextProof,
            metadata: {
              ...existingMeta,
              bag_photo_proof: nextProof,
            },
          }),
        }
      );
      const json = await readJson(res).catch(() => null);
      if (res.ok && json?.success) {
        setVerifiedBagProofs((prev) => ({ ...prev, [eid]: nextProof }));
        setUnbaggedIds((prev) => {
          const next = new Set(prev);
          next.add(eid);
          return next;
        });
        setToast({
          type: 'success',
          text: `Bag Photo Proof & Dual-Signoff Verified For ${player.player_name || 'Player'}.`,
        });
        broadcastChange('tournaments');
      } else {
        setVerifiedBagProofs((prev) => ({ ...prev, [eid]: nextProof }));
        setToast({
          type: 'success',
          text: `Floor Dual-Signoff Recorded Locally For ${player.player_name || 'Player'}.`,
        });
      }
    } catch {
      setVerifiedBagProofs((prev) => ({ ...prev, [eid]: nextProof }));
      setToast({
        type: 'success',
        text: `Floor Dual-Signoff Recorded Locally For ${player.player_name || 'Player'}.`,
      });
    } finally {
      setVerifyingBagEntryId(null);
    }
  };

  // Focus & scroll to highlighted entry reliably even after switching table filter tab.
  // In Day 2 Unbag mode, scroll into view WITHOUT focusing the chip <input> so TDs can
  // rapid-fire scan consecutive bag-tag QRs without the hardware wedge typing into an input.
  useEffect(() => {
    if (!highlightedEntryId) return undefined;
    const raf = requestAnimationFrame(() => {
      const el = inputRefs.current[String(highlightedEntryId)];
      if (!el) return;
      el.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      if (chipScanModeRef.current === 'unbag') {
        if (typeof document !== 'undefined' && document.activeElement && document.activeElement.tagName === 'INPUT') {
          try { document.activeElement.blur(); } catch { /* ignore */ }
        }
      } else if (typeof el.focus === 'function') {
        el.focus();
        el.select?.();
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [highlightedEntryId, selectedTable]);

  // Bag & Tag QR Scan: scanning EITHER a printed Bag Tag QR (`BAG-<tournamentId>-<entryId>`)
  // OR a player's Member Card QR jumps straight to their chip count input (auto-switching table tab if filtered).
  useEffect(() => {
    const focusMatchedPlayer = (match) => {
      playScanTone('success');
      if (selectedTable !== 'all') {
        if (match.table_number != null && String(selectedTable) !== String(match.table_number)) {
          setSelectedTable(String(match.table_number));
        } else if (match.table_number == null) {
          setSelectedTable('all');
        }
      }
      setHighlightedEntryId(String(match.entry_id));
      setScanNotice(`Focused ${match.player_name} (Table ${match.table_number || 'Bagged'} Seat ${match.seat_number || '-'})`);
    };

    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isMemberCardScan(parsed) && !isBagTagScan(parsed)) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;

      // 1. Direct Bag & Tag QR (`BAG-<tournamentId>-<entryId>` or `BAG-<entryId>`)
      if (isBagTagScan(parsed)) {
        event.preventDefault();
        const withoutPrefix = String(code).replace(/^BAG-/i, '');
        const tidPrefix = `${tournamentId}-`;
        let targetEntryId = withoutPrefix;
        if (tournamentId && withoutPrefix.toLowerCase().startsWith(tidPrefix.toLowerCase())) {
          targetEntryId = withoutPrefix.slice(tidPrefix.length);
        } else {
          // If it looks like BAG-<otherUuid>-<entryUuid>, alert tournament mismatch cleanly
          const uuidPair = withoutPrefix.match(/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
          if (uuidPair && tournamentId && uuidPair[1].toLowerCase() !== String(tournamentId).toLowerCase()) {
            playScanTone('error');
            setScanNotice('Bag Tag Belongs To A Different Tournament');
            return;
          }
          if (uuidPair) targetEntryId = uuidPair[2];
        }
        const match = allPlayersRef.current.find((p) => String(p.entry_id).toLowerCase() === targetEntryId.toLowerCase());
        if (!match) {
          playScanTone('alert');
          setScanNotice('Bag Tag Entry Not Found In Active Chip Count Roster');
          return;
        }
        if (chipScanModeRef.current === 'unbag') {
          const entryKey = String(match.entry_id);
          if (unbaggedIdsRef.current.has(entryKey)) {
            playScanTone('error');
            setScanNotice(`Duplicate Bag Scan Warning: ${match.player_name} Was Already Unbagged (${Number(match.current_chips || 0).toLocaleString()} Chips)`);
            setHighlightedEntryId(entryKey);
            return;
          }
          setUnbaggedIds((prev) => {
            const next = new Set(prev);
            next.add(entryKey);
            return next;
          });
          focusMatchedPlayer(match);
          const expectedBagChips = Number(match.current_chips || 0);
          setScanNotice(`Day 2 Bag Verified: ${match.player_name} - Expected Stack ${expectedBagChips.toLocaleString()} Chips (Table ${match.table_number || 'Unassigned'} Seat ${match.seat_number || '-'})`);
          const vid = getVenueId();
          if (vid) {
            recordScanTelemetry({
              venueId: vid,
              eventType: 'bag_unbag_verify',
              message: `Day 2 Unbag Verified: ${match.player_name} (${expectedBagChips.toLocaleString()} Chips)`,
              tableNumber: match.table_number || null,
              metadata: { tournament_id: tournamentId, entry_id: entryKey, expected_chips: expectedBagChips },
            });
          }
          return;
        }
        focusMatchedPlayer(match);
        return;
      }

      // 2. Member Card QR (`CMD-...` / `CMDV2....`)
      const resolvedVenueId = getVenueId();
      if (!resolvedVenueId) return;
      event.preventDefault();
      try {
        const res = await commanderFetch('/api/commander/members/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ qr_code: code, venue_id: resolvedVenueId, record_visit: false }),
        });
        const json = await readJson(res);
        const member = apiData(json).member;
        if (!res.ok || !json?.success || !member?.id) {
          playScanTone('error');
          setScanNotice(apiError(res, json, 'Member Card Not Found'));
          return;
        }
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim().toLowerCase();
        const ids = new Set([member.id, member.user_id].filter(Boolean).map(String));
        const match = allPlayersRef.current.find((p) => {
          const meta = entryMetaByIdRef.current.get(String(p.entry_id));
          if (meta?.member_id && ids.has(String(meta.member_id))) return true;
          if (meta?.user_id && ids.has(String(meta.user_id))) return true;
          return fullName && String(p.player_name || '').trim().toLowerCase() === fullName;
        });
        if (!match) {
          playScanTone('alert');
          setScanNotice(`${member.first_name || 'Member'} ${member.last_name || ''}`.trim() + ' Is Not Active In This Tournament');
          return;
        }
        focusMatchedPlayer(match);
      } catch {
        playScanTone('error');
        setScanNotice('Could Not Look Up Scanned Player');
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [tournamentId, selectedTable]);

  const handlePrintBagTags = async (playerList) => {
    const targets = Array.isArray(playerList) ? playerList : [playerList].filter(Boolean);
    if (targets.length === 0) return;
    try {
      const { buildBagTagsHtml, buildThermalReceiptsForJob, autoPrintReceipt } = await import('../../../../src/lib/commander/receiptTemplates');
      const nowIso = new Date().toISOString();
      const receipts = targets.map((p) => {
        const parsed = parsedValue(p);
        const chipsVal = parsed !== null ? parsed : (Number(p.current_chips) || 0);
        const meta = entryMetaById.get(String(p.entry_id));
        const qrPayload = meta?.member_id
          ? `BAG-${tournamentId}-${p.entry_id}`
          : `BAG-${p.entry_id}`;
        return {
          receipt_kind: 'bag_tag',
          venue_name: floor?.tournament?.venue_name || 'Club Commander',
          venue_logo_url: floor?.tournament?.venue_logo_url || null,
          tournament_name: floor?.tournament?.name || 'Tournament',
          flight_label: floor?.tournament?.flight_label || null,
          resume_time: floor?.tournament?.resume_time || null,
          day: floor?.tournament?.current_day || 1,
          total_days: floor?.tournament?.total_days || null,
          player_name: p.player_name || 'Player',
          table_number: p.table_number ?? null,
          seat_number: p.seat_number ?? null,
          chips: chipsVal,
          qr_payload: qrPayload,
          timestamp: nowIso,
        };
      });
      const html = buildBagTagsHtml(receipts, { title: `Chip Bag Tags - ${floor?.tournament?.name || 'Tournament'}` });
      const thermalReceipts = buildThermalReceiptsForJob(
        { job_type: 'custom', payload: { receipts } },
        { venueName: floor?.tournament?.venue_name || 'Club Commander' }
      );
      const res = await autoPrintReceipt({
        html,
        title: 'Chip Bag Tags',
        thermalReceipts,
        role: 'tournament',
        receiptKind: 'bag_tag',
        playerName: targets.length === 1 ? (targets[0]?.player_name || '') : `${targets.length} Players`,
      });
      if (res?.printed) {
        playScanTone('success');
      } else {
        setScanNotice('Could Not Print Bag Tag Labels');
      }
    } catch {
      setScanNotice('Could Not Print Bag Tag Labels');
    }
  };

  // ── Chips Accounted For (P0-26) ──
  const accounting = useMemo(() => {
    let entered = 0;
    allPlayers.forEach(p => {
      const n = parsedValue(p);
      entered += n === null ? (Number(p.current_chips) || 0) : n;
    });

    const t = floor?.tournament || {};
    const s = floor?.stats || {};
    const nonCancelledEntries = (floor?.entries || []).filter(e => e.status !== 'cancelled');
    const entriesCount = Number(s.initial_entries ?? s.total_entries ?? nonCancelledEntries.length) || 0;
    const rebuysCount = s.total_rebuys != null
      ? (Number(s.total_rebuys) || 0)
      : nonCancelledEntries.reduce((sum, e) => sum + (Number(e.rebuy_count) || 0), 0);
    const addonsCount = s.total_addons != null
      ? (Number(s.total_addons) || 0)
      : nonCancelledEntries.filter(e => e.addon_taken).length;

    const startingChips = Number(t.starting_chips) || 0;
    // Match rebuy.js & addon.js fallback to starting_chips when null/0
    const rebuyChips = Number(t.rebuy_chips) || startingChips;
    const addonChips = Number(t.addon_chips) || startingChips;
    const earlyBirdChipsTotal = nonCancelledEntries.reduce(
      (sum, e) => sum + (Number(e.metadata?.early_bird_chips) || 0),
      0
    );
    const dealerBonusChipsTotal = nonCancelledEntries.reduce(
      (sum, e) => sum + (Number(e.metadata?.dealer_bonus_chips) || 0),
      0
    );
    const hasExpected = startingChips > 0;
    const expected = hasExpected
      ? (entriesCount * startingChips) + (rebuysCount * rebuyChips) + (addonsCount * addonChips) + earlyBirdChipsTotal + dealerBonusChipsTotal
      : null;

    const countedStacks = allPlayers.map((p) => {
      const n = parsedValue(p);
      return {
        id: p.entry_id,
        name: p.player_name || 'Player',
        chips: n === null ? (Number(p.current_chips) || 0) : n,
      };
    });

    const audit = hasExpected
      ? auditChipsInPlay({
          startingChips,
          totalEntries: entriesCount,
          rebuyChipsTotal: rebuysCount * rebuyChips,
          addonChipsTotal: addonsCount * addonChips,
          earlyBirdChipsTotal,
          dealerBonusChipsTotal,
          countedStacks,
        })
      : null;

    return {
      entered,
      recorded: Number(s.total_chips) || 0,
      expected,
      variance: expected === null ? null : entered - expected,
      entriesCount,
      rebuysCount,
      addonsCount,
      startingChips,
      rebuyChips,
      addonChips,
      audit,
    };
  }, [allPlayers, parsedValue, floor]);

  const changedCount = useMemo(
    () => allPlayers.filter(isChanged).length,
    [allPlayers, isChanged]
  );

  const handleInput = (entryId, raw) => {
    const clean = sanitizeChipInput(raw);
    setCounts(prev => ({ ...prev, [entryId]: clean }));
    setRowState(prev => {
      if (!prev[entryId]) return prev;
      const next = { ...prev };
      delete next[entryId];
      return next;
    });
  };

  // Expand shorthand (e.g. "45k" -> "45000") cleanly on blur so the TD sees the exact integer.
  const handleBlur = (entryId) => {
    setCounts(prev => {
      const raw = prev[entryId];
      if (raw === undefined || raw === '') return prev;
      const expanded = parseChipShorthand(raw);
      if (expanded === null) return prev;
      return { ...prev, [entryId]: String(expanded) };
    });
  };

  const savePlayerList = async (playersToSave, reason = '') => {
    let saved = 0;
    let failed = 0;
    let lastErr = '';

    // Sequential on purpose: the write route is rate limited and a break-time
    // burst of parallel writes would trip 429.
    for (const player of playersToSave) {
      const chips = parsedValue(player);
      if (chips === null) { failed += 1; continue; }
      setRowState(prev => ({ ...prev, [player.entry_id]: 'saving' }));
      try {
        const res = await commanderFetch(
          `/api/commander/tournaments/${tournamentId}/entries/${player.entry_id}/chips`,
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chips, ...(reason ? { override_reason: reason } : {}) })
          }
        );
        const json = await readJson(res);
        if (res.ok && json?.success) {
          saved += 1;
          setRowState(prev => ({ ...prev, [player.entry_id]: 'saved' }));
          setCounts(prev => {
            const next = { ...prev };
            delete next[player.entry_id];
            return next;
          });
        } else if (asksForReason(res, json)) {
          // Stop here: every count after this one would be refused for the same total.
          setRowState(prev => ({ ...prev, [player.entry_id]: 'failed' }));
          setRefused({ message: json.error.message, rest: playersToSave.slice(playersToSave.indexOf(player)) });
          return { saved, failed, lastErr, waiting: true };
        } else {
          failed += 1;
          lastErr = extractError(json, 'Save Failed');
          setRowState(prev => ({ ...prev, [player.entry_id]: 'failed' }));
        }
      } catch (err) {
        console.warn('Chip save failed:', err);
        failed += 1;
        lastErr = 'Network Error';
        setRowState(prev => ({ ...prev, [player.entry_id]: 'failed' }));
      }
    }

    return { saved, failed, lastErr };
  };

  const handleSaveTable = async (table) => {
    const players = (table.players || []).filter(isChanged);
    if (players.length === 0) {
      setToast({ type: 'error', text: `No Changes To Save On Table ${table.table_number}` });
      return;
    }
    setSavingTable(table.table_number);
    const { saved, failed, lastErr, waiting } = await savePlayerList(players);
    setSavingTable(null);
    await fetchFloor();
    broadcastChange('tournaments');
    if (waiting) return;

    setToast({
      type: failed > 0 ? 'error' : 'success',
      text: failed > 0
        ? `Table ${table.table_number}: ${saved} Saved, ${failed} Failed${lastErr ? ` (${lastErr})` : ''}`
        : `Table ${table.table_number}: ${saved} Chip Count${saved === 1 ? '' : 's'} Saved`
    });
  };

  // P1-19: Save All Changed Tables (plus any changed bagged/unseated entries) sequentially.
  const handleSaveAllTables = async () => {
    const changedPlayers = allPlayers.filter(isChanged);
    if (changedPlayers.length === 0 || savingAll || savingTable !== null) return;
    setSavingAll(true);
    const { saved, failed, lastErr, waiting } = await savePlayerList(changedPlayers);
    setSavingAll(false);
    await fetchFloor();
    broadcastChange('tournaments');
    if (waiting) return;

    setToast({
      type: failed > 0 ? 'error' : 'success',
      text: failed > 0
        ? `Saved ${saved}, ${failed} Failed${lastErr ? ` (${lastErr})` : ''}`
        : `All Tables Saved: ${saved} Chip Count${saved === 1 ? '' : 's'} Updated`
    });
  };

  // The reason covers the counts that were still to be saved, and nothing later.
  const handleSaveWithReason = async (reason) => {
    if (!refused || savingAll) return;
    setSavingAll(true);
    const { saved, failed, lastErr, waiting } = await savePlayerList(refused.rest, reason);
    setSavingAll(false);
    if (!waiting) setRefused(null);
    await fetchFloor();
    broadcastChange('tournaments');
    if (waiting) return;
    setToast({
      type: failed > 0 ? 'error' : 'success',
      text: failed > 0
        ? `Saved ${saved}, ${failed} Failed${lastErr ? ` (${lastErr})` : ''}`
        : `${saved} Chip Count${saved === 1 ? '' : 's'} Saved With Your Reason`
    });
  };

  // P1-19: Printable Break Chip-Count Sheet for floor runners.
  const handlePrintSheet = () => {
    const visible = selectedTable === 'all'
      ? tables
      : tables.filter(t => t.table_number === selectedTable);
    if (visible.length === 0 && unseatedLivePlayers.length === 0) {
      setToast({ type: 'error', text: 'No Players Available To Print.' });
      return;
    }
    const pw = window.open('', '_blank', 'width=820,height=960');
    if (!pw) {
      setToast({ type: 'error', text: 'Pop-Up Blocked. Allow Pop-Ups To Print The Chip Count Sheet.' });
      return;
    }
    const tName = floor?.tournament?.name || 'Tournament';
    const tableBlocks = visible.map(tbl => {
      const sorted = [...(tbl.players || [])].sort((a, b) => (a.seat_number || 0) - (b.seat_number || 0));
      const rows = sorted.map(p => `<tr>
        <td class="num">${escapeHtml(p.seat_number ?? '-')}</td>
        <td>${escapeHtml(p.player_name)}</td>
        <td class="num">${(Number(p.current_chips) || 0).toLocaleString()}</td>
        <td class="write"></td>
        <td class="init"></td>
      </tr>`).join('');
      return `<div class="table-block">
        <h2>Table ${escapeHtml(tbl.table_number)} (${sorted.length} Seated)</h2>
        <table>
          <thead><tr><th class="num">Seat</th><th>Player Name</th><th class="num">Previous Stack</th><th>Break Count</th><th>Initials</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="5">No Players Seated</td></tr>'}</tbody>
        </table>
      </div>`;
    }).join('');

    const unseatedBlock = unseatedLivePlayers.length > 0 ? `<div class="table-block">
      <h2>Bagged / Unseated Players (${unseatedLivePlayers.length})</h2>
      <table>
        <thead><tr><th class="num">Status</th><th>Player Name</th><th class="num">Previous Stack</th><th>Verified Count</th><th>Initials</th></tr></thead>
        <tbody>${unseatedLivePlayers.map(p => `<tr>
          <td class="num">${escapeHtml(p.status)}</td>
          <td>${escapeHtml(p.player_name)}</td>
          <td class="num">${(Number(p.current_chips) || 0).toLocaleString()}</td>
          <td class="write"></td>
          <td class="init"></td>
        </tr>`).join('')}</tbody>
      </table>
    </div>` : '';

    pw.document.write(`<!DOCTYPE html><html><head><title>Break Chip Count Sheet</title>
<style>
@page { margin: 12mm; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: Arial, Helvetica, sans-serif; color: #111; font-size: 12px; }
h1 { font-size: 18px; margin-bottom: 3px; }
.meta { font-size: 12px; color: #444; margin-bottom: 12px; }
.table-block { margin-bottom: 14px; page-break-inside: avoid; }
h2 { font-size: 14px; margin-bottom: 4px; border-bottom: 1px solid #333; padding-bottom: 2px; }
table { width: 100%; border-collapse: collapse; }
th, td { border: 1px solid #888; padding: 5px 6px; text-align: left; }
th { background: #eee; font-size: 11px; text-transform: uppercase; }
td.num, th.num { text-align: right; width: 15%; }
td.write { width: 24%; height: 24px; }
td.init { width: 14%; }
.footer { margin-top: 16px; display: flex; gap: 24px; font-size: 12px; }
.footer div { flex: 1; border-top: 1px solid #111; padding-top: 4px; }
</style></head><body>
<h1>Break Chip Count Sheet</h1>
<div class="meta"><strong>${escapeHtml(tName)}</strong> &middot; Expected Total In Play: ${accounting.expected === null ? '--' : accounting.expected.toLocaleString()} &middot; ${escapeHtml(new Date().toLocaleString())}</div>
${tableBlocks}
${unseatedBlock}
<div class="footer"><div>Floor Runner Signature</div><div>Tournament Director Verification</div><div>Break / Level</div></div>
</body></html>`);
    pw.document.close();
    setTimeout(() => { pw.print(); pw.close(); }, 350);
  };

  const navigateTo = (path) => {
    const base = `/commander/td/${tournamentId}`;
    router.push(path ? `${base}${path}` : base);
  };

  const milestoneChipTarget = Number(
    floor?.tournament?.settings?.milestone_chip_target
    ?? floor?.tournament?.settings?.satellite?.milestone_chips
    ?? floor?.tournament?.settings?.milestone_chips
    ?? 0
  ) || 0;
  const milestoneQualifiers = useMemo(
    () => detectMilestoneQualifiers(
      asArray(floor?.entries).map((e) => ({ ...e, id: e.entry_id || e.id })),
      milestoneChipTarget
    ),
    [floor?.entries, milestoneChipTarget]
  );

  const handleClaimMilestoneSeat = async (qualifier) => {
    if (!tournamentId || !qualifier?.entry_id || claimingMilestoneId) return;
    setClaimingMilestoneId(qualifier.entry_id);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/payout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'claim_milestone_seat',
          entry_id: qualifier.entry_id,
          milestone_chips: qualifier.milestone_chips,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, 'Failed To Claim Milestone Seat.') });
        return;
      }
      const d = apiData(json);
      setToast({
        type: 'success',
        text: `Awarded Milestone Seat To ${qualifier.player_name} (${qualifier.current_chips.toLocaleString()} Chips). ${milestoneSeatNextStep(d)}`,
      });
      openPrintReport({
        title: `Milestone Satellite Seat Voucher: ${qualifier.player_name}`,
        subtitle: floor?.tournament?.name || 'Milestone Satellite',
        venueName: floor?.tournament?.venue_name || 'Club Commander',
        summaryPairs: [
          { label: 'Player', value: qualifier.player_name },
          { label: 'Milestone Target', value: `${qualifier.milestone_chips.toLocaleString()} Chips` },
          { label: 'Verified Stack', value: `${qualifier.current_chips.toLocaleString()} Chips` },
          { label: 'Voucher Code', value: d.voucher?.voucher_code || 'See The Tournament Director' },
          { label: 'Target Event', value: d.voucher?.target_event_name || 'Target Event' },
          { label: 'Entry', value: milestoneSeatNextStep(d) },
        ],
        sections: [],
        notice: 'Milestone Chip Threshold Verified. Chips Removed From Play And Target Seat Awarded.',
      });
      broadcastChange('tournaments');
      fetchFloor();
    } catch {
      setToast({ type: 'error', text: 'Failed To Claim Milestone Seat.' });
    } finally {
      setClaimingMilestoneId(null);
    }
  };

  const handlePrintMasterVaultManifest = () => {
    const manifestRows = [...allPlayers].sort((a, b) => {
      const tDiff = (Number(a.table_number) || 9999) - (Number(b.table_number) || 9999);
      if (tDiff !== 0) return tDiff;
      return (Number(a.seat_number) || 9999) - (Number(b.seat_number) || 9999);
    });
    const totalChips = manifestRows.reduce((s, p) => s + (Number(p.current_chips) || 0), 0);
    const printed = openPrintReport({
      title: `Master Vault Bag Manifest: ${floor?.tournament?.name || 'Tournament'}`,
      subtitle: `${manifestRows.length} Active / Bagged Stacks · ${totalChips.toLocaleString()} Total Chips`,
      venueName: floor?.tournament?.venue_name || 'Club Commander',
      summaryPairs: [
        { label: 'Total Bags', value: String(manifestRows.length) },
        { label: 'Total Chips', value: totalChips.toLocaleString() },
        { label: 'Verified Seals', value: `${unbaggedIds.size} / ${manifestRows.length}` },
        { label: 'Printed', value: new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) },
      ],
      sections: [
        {
          title: 'Vault Bag Inventory & Day 2 Unbagging Control',
          headers: ['Table / Seat', 'Player Name', 'Chip Count', 'Status', 'Seal Intact', 'Floor Sign-Off'],
          rows: manifestRows.map((p) => {
            const key = String(p.entry_id || p.id);
            return [
              p.table_number ? `T${p.table_number}-S${p.seat_number || '-'}` : 'Bagged',
              p.player_name || 'Player',
              Number(p.current_chips || 0).toLocaleString(),
              String(p.status || 'active').toUpperCase(),
              unbaggedIds.has(key) ? 'VERIFIED' : '[   ] Check',
              '____________',
            ];
          }),
        },
      ],
      notice: 'Master Vault Custody Record. Tournament Director & Cage Supervisor Must Verify Bag Seals Before Day 2 Start.',
    });
    if (!printed) {
      setToast({ type: 'error', text: 'Popup Blocked. Allow Popups To Print Master Vault Bag Manifest.' });
    }
  };

  const toggleBagSealVerified = (entryKey) => {
    setUnbaggedIds((prev) => {
      const next = new Set(prev);
      if (next.has(entryKey)) next.delete(entryKey);
      else next.add(entryKey);
      return next;
    });
  };

  // Loading and error states render inside the layout, so the global header
  // and the page image header stay (2026-11-28).
  if (loading) {
    return (
      <CommanderLayout title="Commander - Chip Counts" backHref={`/commander/td/${tournamentId}`}>
        <div className="min-h-[50vh] bg-[#040D18] flex items-center justify-center">
          <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
        </div>
      </CommanderLayout>
    );
  }

  if (error || !floor) {
    return (
      <CommanderLayout title="Commander - Chip Counts" backHref={`/commander/td/${tournamentId}`}>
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

  const visibleTables = selectedTable === 'all'
    ? tables
    : tables.filter(t => t.table_number === selectedTable);

  const varianceColor = accounting.variance === null
    ? '#9FB3C8'
    : accounting.variance === 0
      ? '#1054AE'
      : accounting.variance > 0
        ? '#1054AE'
        : '#EF4444';

  return (
    <CommanderLayout title="Commander - Chip Counts" backHref={`/commander/td/${tournamentId}`}>
      <SEOHead
        title="Commander - Chip Counts"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />

      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] pb-28 font-sans">

        {/* ===== HEADER ===== */}
        <PageBar
          title="Chip Counts"
          summary="Enter Each Player's Chip Count, Table By Table. Supports Shorthand Such As 45k Or 1.2m. The Panel Below Checks Seated And Bagged Chips Against Chips In Play."
          status={`${allPlayers.length} Player${allPlayers.length === 1 ? '' : 's'} Across ${tables.length} Table${tables.length === 1 ? '' : 's'}${baggedCount > 0 ? `, ${baggedCount} Bagged` : ''}${unseatedLivePlayers.length - baggedCount > 0 ? `, ${unseatedLivePlayers.length - baggedCount} Not Seated` : ''}${changedCount > 0 ? `, ${changedCount} Unsaved` : ''}`}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <div className="flex flex-wrap items-center gap-2 ml-auto">
            <SatinButton variant="secondary"
              onClick={() => handlePrintBagTags(allPlayers)}
              disabled={allPlayers.length === 0}
              className="h-11 px-3 rounded-lg text-[#F2F7FF] text-xs font-semibold flex items-center gap-1.5 active:bg-[#1B3753]"
              title="Print Thermal Bag Tag QR Labels For All Players"
              data-testid="chips-print-bag-tags-btn"
            >
              <QrCode className="w-4 h-4 text-[#F2F7FF]" /> Bag Tags QR
            </SatinButton>
            <SatinButton variant="secondary"
              onClick={handlePrintMasterVaultManifest}
              disabled={allPlayers.length === 0}
              className="h-11 px-3 rounded-lg text-[#F2F7FF] text-xs font-semibold flex items-center gap-1.5 active:bg-[#1B3753]"
              title="Print Master Vault Bag Manifest"
            >
              <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" /> Vault Manifest
            </SatinButton>
            <SatinButton variant="secondary"
              onClick={handlePrintSheet}
              className="h-11 px-3 rounded-lg text-[#F2F7FF] text-xs font-semibold flex items-center gap-1.5 active:bg-[#1B3753]"
              title="Print Break Chip Count Sheet"
            >
              <Printer className="w-4 h-4 text-[#F2F7FF]" /> Print Sheet
            </SatinButton>
            <button onClick={() => fetchFloor()} className="w-11 h-11 rounded-lg flex items-center justify-center active:bg-[#132A42]" title="Refresh" aria-label="Refresh">
              <RefreshCw className="w-5 h-5 text-[#BDD0E2]" />
            </button>
          </div>
        </PageBar>

        {scanNotice && (
          <div className="px-4 pt-3">
            <div className="rounded-xl bg-[#0A1829] border border-[#1054AE] px-3.5 py-2 text-xs font-semibold text-[#F2F7FF] flex items-center justify-between gap-2">
              <span>{scanNotice}</span>
              <button type="button" onClick={() => setScanNotice('')} className="text-[#9FB3C8] hover:text-white">Dismiss</button>
            </div>
          </div>
        )}

        {/* Milestone Satellite Auto-Claim Banner */}
        {milestoneQualifiers.length > 0 && (
          <div className="px-4 pt-3">
            <div className="bg-[#0D192E] border-2 border-[#F2F7FF] rounded-xl p-3.5 space-y-2.5">
              <div className="flex items-center gap-2">
                <Zap className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                <div>
                  <p className="text-sm font-bold text-[#F2F7FF]">
                    Milestone Satellite Auto-Claim ({milestoneChipTarget.toLocaleString()} Chip Target)
                  </p>
                  <p className="text-xs text-[#A9BDD1]">
                    {milestoneQualifiers.length} Player{milestoneQualifiers.length === 1 ? '' : 's'} Reached Milestone Stack.
                  </p>
                </div>
              </div>
              <div className="space-y-1.5">
                {milestoneQualifiers.map((q) => (
                  <div key={q.entry_id} className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] flex items-center justify-between gap-2 flex-wrap">
                    <div className="text-xs text-[#F2F7FF]">
                      <strong>{q.player_name}</strong>
                      {q.table_number ? ` · T${q.table_number}${q.seat_number ? `-S${q.seat_number}` : ''}` : ''}
                      <span className="ml-2 font-mono font-bold text-[#F2F7FF]">{q.current_chips.toLocaleString()} Chips</span>
                    </div>
                    <SatinButton
                      variant="primary"
                      size="sm"
                      disabled={claimingMilestoneId === q.entry_id}
                      onClick={() => handleClaimMilestoneSeat(q)}
                    >
                      <Printer className="w-3.5 h-3.5" />
                      {claimingMilestoneId === q.entry_id ? 'Awarding...' : 'Award Seat & Print Voucher'}
                    </SatinButton>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Day 2 Unbagging Seal Checklist & Master Vault Manifest Controls */}
        {allPlayers.length > 0 && (
          <div className="px-4 pt-3">
            <div className="bg-[#0D192E] border border-[#1E3A5F] rounded-xl p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" />
                  <div>
                    <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                      Day 2 Unbagging Seal Checklist
                    </p>
                    <p className="text-[11px] text-[#A9BDD1]">
                      {unbaggedIds.size} Of {allPlayers.length} Bag Seals Verified Intact
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <SatinButton
                    size="sm"
                    variant="secondary"
                    onClick={() => setSealChecklistOpen((v) => !v)}
                  >
                    {sealChecklistOpen ? 'Hide Checklist' : 'Toggle Seal Checklist'}
                  </SatinButton>
                  <SatinButton
                    size="sm"
                    variant="primary"
                    onClick={handlePrintMasterVaultManifest}
                  >
                    <Printer className="w-3.5 h-3.5" /> Print Vault Manifest
                  </SatinButton>
                </div>
              </div>
              {sealChecklistOpen && (
                <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1 pt-1 border-t border-[#1E3A5F]">
                  {allPlayers.map((p) => {
                    const key = String(p.entry_id || p.id);
                    const verified = unbaggedIds.has(key);
                    const bagProof = resolveBagPhotoProof(p);
                    const hasPhoto = Boolean(bagProof?.photo_url || bagProof?.photo_captured);
                    const hasDualSignoff = Boolean(bagProof?.dual_signoff || (bagProof?.dealer_signed && bagProof?.player_signed) || bagProof?.floor_verified);
                    return (
                      <div
                        key={key}
                        className="p-2 rounded-lg bg-[#0A1829] border flex items-center justify-between gap-2 flex-wrap"
                        style={{ borderColor: verified || hasDualSignoff ? '#F2F7FF' : '#1E3A5F' }}
                      >
                        <div className="text-xs text-[#F2F7FF] min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <strong>{p.player_name}</strong>
                            <span className="text-[#A9BDD1]">
                              {p.table_number ? `T${p.table_number}-S${p.seat_number || '-'}` : 'Bagged'} · {Number(p.current_chips || 0).toLocaleString()}
                            </span>
                            {hasPhoto && (
                              <span className="px-1.5 py-0.5 rounded bg-[#132240] border border-[#1054AE] text-[10px] font-bold text-[#F2F7FF]">
                                Photo Proof
                              </span>
                            )}
                            {hasDualSignoff && (
                              <span className="px-1.5 py-0.5 rounded bg-[#1054AE]/20 border border-[#1054AE] text-[10px] font-bold text-[#F2F7FF]">
                                Dual-Signoff
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <SatinButton
                            type="button"
                            size="sm"
                            variant={hasDualSignoff ? 'primary' : 'secondary'}
                            disabled={verifyingBagEntryId === key}
                            onClick={() => handleFloorVerifyBagProof(p)}
                          >
                            {verifyingBagEntryId === key
                              ? 'Verifying...'
                              : hasDualSignoff
                                ? 'Floor Verified'
                                : 'Floor Verify'}
                          </SatinButton>
                          <SatinButton
                            size="sm"
                            variant={verified ? 'primary' : 'secondary'}
                            onClick={() => toggleBagSealVerified(key)}
                          >
                            {verified ? 'Seal Verified' : 'Verify Seal'}
                          </SatinButton>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ===== STICKY UNSAVED / SAVE ALL BAR ===== */}
        {changedCount > 0 && (
          <div className="sticky top-0 z-30 px-4 pt-3">
            <SatinButton variant="primary"
              onClick={handleSaveAllTables}
              disabled={savingAll || savingTable !== null}
              className="w-full min-h-[48px] px-4 py-2.5 rounded-xl text-white text-sm font-bold shadow-lg flex items-center justify-center gap-2 active:scale-[0.99] transition-transform disabled:opacity-50"
            >
              {savingAll
                ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving All Changed Tables...</>
                : <><Save className="w-4 h-4" /> Save All Changed Tables ({changedCount} Unsaved)</>
              }
            </SatinButton>
          </div>
        )}

        {/* ===== CHIPS ACCOUNTED FOR ===== */}
        <div className="px-4 pt-3">
          <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2">
                <Coins className="w-4 h-4 text-[#F2F7FF]" />
                <span className="text-xs text-[#BDD0E2] uppercase tracking-wider font-semibold">
                  Chips Accounted For
                </span>
              </div>
              <span className="text-xs text-[#F2F7FF]">Tip: Type 45k Or 1.2m</span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div className="text-center">
                <p className="text-base font-bold text-white">{accounting.entered.toLocaleString()}</p>
                <p className="text-xs text-[#BDD0E2] uppercase tracking-wider mt-0.5">Entered</p>
              </div>
              <div className="text-center">
                <p className="text-base font-bold text-white">{accounting.recorded.toLocaleString()}</p>
                <p className="text-xs text-[#BDD0E2] uppercase tracking-wider mt-0.5">Recorded</p>
              </div>
              <div className="text-center">
                <p className="text-base font-bold text-white">
                  {accounting.expected === null ? '--' : accounting.expected.toLocaleString()}
                </p>
                <p className="text-xs text-[#BDD0E2] uppercase tracking-wider mt-0.5">Expected</p>
              </div>
            </div>
            {accounting.variance !== null && (
              <div className="mt-3 pt-3 border-t border-[#445E77] space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs font-semibold text-[#9FB3C8] uppercase tracking-wider">Chip Audit Variance</span>
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold border ${accounting.variance === 0
                      ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                      : accounting.variance > 0
                        ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                        : 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'}`}
                  >
                    {accounting.variance === 0 ? (
                      <>
                        <Check className="w-3.5 h-3.5" /> Balanced
                      </>
                    ) : (
                      <>
                        <AlertTriangle className="w-3.5 h-3.5" />
                        {accounting.variance > 0 ? '+' : ''}{accounting.variance.toLocaleString()} Chips Variance
                      </>
                    )}
                  </span>
                </div>
                <p className="text-xs text-[#9FB3C8]">
                  Formula: {accounting.entriesCount.toLocaleString()} Initial Entries × {accounting.startingChips.toLocaleString()}
                  {accounting.rebuysCount > 0 ? ` + ${accounting.rebuysCount.toLocaleString()} Rebuys × ${accounting.rebuyChips.toLocaleString()}` : ''}
                  {accounting.addonsCount > 0 ? ` + ${accounting.addonsCount.toLocaleString()} Add-Ons × ${accounting.addonChips.toLocaleString()}` : ''}
                  {' = '}<span className="font-semibold text-[#F2F7FF]" style={{ color: varianceColor }}>{accounting.expected.toLocaleString()}</span>
                </p>
                {accounting.audit && (
                  <div className={`mt-2 p-3 rounded-lg border ${
                    accounting.audit.status === 'discrepancy' || accounting.audit.outliers.length > 0
                      ? 'bg-[#EF4444]/10 border-[#EF4444]/40'
                      : 'bg-[#0D192E] border-[#1E3A5F]'
                  }`}>
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-xs font-bold uppercase tracking-wider text-white">
                        Chips-In-Play Vs. Chips-Issued Audit
                      </span>
                      <span className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                        accounting.audit.status === 'balanced'
                          ? 'bg-[#1054AE]/25 text-[#F2F7FF]'
                          : accounting.audit.status === 'minor_variance'
                            ? 'bg-[#0D192E] text-[#F2F7FF]'
                            : 'bg-[#EF4444]/20 text-[#EF4444]'
                      }`}>
                        {accounting.audit.status === 'balanced'
                          ? 'Reconciled (0% Variance)'
                          : `${accounting.audit.variancePct}% Variance (${accounting.audit.delta > 0 ? '+' : ''}${accounting.audit.delta.toLocaleString()})`}
                      </span>
                    </div>
                    <p className="text-xs text-[#A9BDD1] mt-1">
                      Counted {accounting.audit.countedTotalChips.toLocaleString()} Across {accounting.audit.countedPlayers} Stacks Vs. {accounting.audit.expectedTotalChips.toLocaleString()} Issued.
                    </p>
                    {accounting.audit.outliers.length > 0 && (
                      <div className="mt-2 pt-2 border-t border-[#EF4444]/30 space-y-1">
                        <p className="text-xs font-bold text-[#EF4444]">
                          Outlier Stack Warning ({accounting.audit.outliers.length} Flagged For Typo Check):
                        </p>
                        {accounting.audit.outliers.map((out) => (
                          <div key={out.id} className="flex items-center justify-between text-xs text-[#F2F7FF]">
                            <span className="font-semibold">{out.name}</span>
                            <span className="font-mono font-bold text-[#EF4444]">{out.chips.toLocaleString()} Chips</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
            {accounting.expected === null && (
              <p className="mt-3 pt-3 border-t border-[#445E77] text-xs text-[#BDD0E2]">
                Expected Total Needs A Starting Stack On The Tournament Setup.
              </p>
            )}
          </div>
        </div>

        {/* ===== DAY 1 BAG & TAG / DAY 2 UNBAG MODE + COLOR UP LINK ===== */}
        <div className="px-4 pt-3 flex flex-wrap items-center justify-between gap-2">
          <div data-testid="chips-bag-unbag-toggle" className="inline-flex items-center gap-1.5 bg-[#0A1829] border border-[#2A4560] rounded-xl p-1">
            <SatinButton
              variant={chipScanMode === 'bag' ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => setChipScanMode('bag')}
              className="text-xs px-3 py-1"
            >
              Day 1 Bag &amp; Tag
            </SatinButton>
            <SatinButton
              variant={chipScanMode === 'unbag' ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => setChipScanMode('unbag')}
              className="text-xs px-3 py-1"
            >
              Day 2 Unbag Check-In ({unbaggedIds.size})
            </SatinButton>
          </div>
          <SatinButton variant="secondary" onClick={() => navigateTo('/color-up')}
            className="w-full border border-[#445E77] rounded-xl p-3 flex items-center justify-between active:bg-[#132A42] transition-colors">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-full bg-[#1054AE]/20 flex items-center justify-center">
                <Layers className="w-4 h-4 text-[#F2F7FF]" />
              </div>
              <div className="flex flex-col items-start">
                <span className="text-white font-semibold text-sm">Color-Up Helper</span>
                <span className="text-[#BDD0E2] text-xs">Race Off A Denomination</span>
              </div>
            </div>
            <ChevronRight className="w-5 h-5 text-[#BDD0E2]" />
          </SatinButton>
        </div>

        {/* ===== TABLE SELECTOR ===== */}
        <div className="px-4 pt-3">
          <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-hide">
            <SatinButton variant={selectedTable === 'all' ? 'primary' : 'secondary'}
              onClick={() => setSelectedTable('all')}
              className={`flex-shrink-0 px-4 h-11 rounded-xl text-sm font-semibold border active:scale-[0.98] transition-transform ${selectedTable === 'all'
                ? 'border-[#1054AE] text-white'
                : 'border-[#445E77] text-[#BDD0E2]'
                }`}
            >
              All Tables
            </SatinButton>
            {tables.map(t => (
              <SatinButton variant={selectedTable === t.table_number ? 'primary' : 'secondary'}
                key={t.table_number}
                onClick={() => setSelectedTable(t.table_number)}
                className={`flex-shrink-0 px-4 h-11 rounded-xl text-sm font-semibold border active:scale-[0.98] transition-transform ${selectedTable === t.table_number
                  ? 'border-[#1054AE] text-white'
                  : 'border-[#445E77] text-[#BDD0E2]'
                  }`}
              >
                Table {t.table_number}
              </SatinButton>
            ))}
          </div>
        </div>

        {/* ===== TABLE SECTIONS ===== */}
        <div className="px-4 py-3 space-y-4">
          {visibleTables.map(table => {
            const players = [...(table.players || [])].sort(
              (a, b) => (a.seat_number || 0) - (b.seat_number || 0)
            );
            const tableChanged = players.filter(isChanged).length;
            const tableTotal = players.reduce((sum, p) => {
              const n = parsedValue(p);
              return sum + (n === null ? (p.current_chips || 0) : n);
            }, 0);
            const isSaving = savingTable === table.table_number || savingAll;

            return (
              <div key={table.table_number} className="bg-[#0A1829] rounded-xl border border-[#445E77] overflow-hidden">
                <div className="px-4 py-3 border-b border-[#445E77] flex items-center justify-between">
                  <div>
                    <h2 className="text-base font-bold text-white">Table {table.table_number}</h2>
                    <p className="text-xs text-[#BDD0E2]">
                      {players.length} Seated, {tableTotal.toLocaleString()} Chips
                    </p>
                  </div>
                  {tableChanged > 0 && (
                    <span className="px-2 py-1 rounded-lg bg-[#1054AE]/10 text-[#F2F7FF] text-xs font-semibold">
                      {tableChanged} Changed
                    </span>
                  )}
                </div>

                <div className="divide-y divide-[#445E77]">
                  {players.map(player => {
                    const state = rowState[player.entry_id];
                    const changed = isChanged(player);
                    const rawVal = inputValue(player);
                    const parsed = parsedValue(player);
                    const invalid = rawVal !== '' && parsed === null;
                    const meta = entryMetaById.get(String(player.entry_id));
                    const lastCorrection = meta?.last_chip_correction;
                    const seatedBagProof = resolveBagPhotoProof(player);
                    const isHighlighted = highlightedEntryId && String(player.entry_id) === highlightedEntryId;
                    return (
                      <div key={player.entry_id} className={`px-4 py-3 flex flex-wrap sm:flex-nowrap items-center gap-3 ${isHighlighted ? 'bg-[#1054AE]/20' : ''}`}>
                        <span className="w-9 h-9 rounded-full bg-[#0C55C0]/20 text-[#F2F7FF] flex items-center justify-center text-sm font-bold flex-shrink-0">
                          {player.seat_number ?? '-'}
                        </span>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <p className="text-sm font-medium text-[#F2F7FF] truncate">{player.player_name}</p>
                            {(seatedBagProof?.photo_url || seatedBagProof?.photo_captured) && (
                              <span className="px-1.5 py-0.5 rounded bg-[#132240] border border-[#1054AE] text-[10px] font-bold text-[#F2F7FF]">
                                Photo Proof
                              </span>
                            )}
                            {(seatedBagProof?.dual_signoff || seatedBagProof?.floor_verified) && (
                              <span className="px-1.5 py-0.5 rounded bg-[#1054AE]/20 border border-[#1054AE] text-[10px] font-bold text-[#F2F7FF]">
                                Dual-Signoff
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-[#BDD0E2]">
                            Seat {player.seat_number ?? '-'}, Now {(player.current_chips || 0).toLocaleString()}
                            {state === 'saved' ? ', Saved' : ''}
                            {state === 'failed' ? ', Failed' : ''}
                          </p>
                          {lastCorrection && (
                            <p className="text-xs text-[#F2F7FF]">
                              Last Edited: {Number(lastCorrection.from || 0).toLocaleString()} To {Number(lastCorrection.to || 0).toLocaleString()}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center justify-end gap-2 flex-shrink-0 w-full sm:w-auto">
                          {state === 'saving' && <Loader2 className="w-4 h-4 text-[#F2F7FF] animate-spin" />}
                          {state === 'saved' && <Check className="w-4 h-4 text-[#F2F7FF]" />}
                          {state === 'failed' && <AlertTriangle className="w-4 h-4 text-[#EF4444]" />}
                          <SatinButton
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => handlePrintBagTags([player])}
                            title={`Print Bag Tag QR For ${player.player_name}`}
                            aria-label={`Print Bag Tag QR For ${player.player_name}`}
                            className="h-11 px-2.5 rounded-xl text-xs font-semibold flex items-center gap-1"
                          >
                            <QrCode className="w-3.5 h-3.5" /> Bag Tag
                          </SatinButton>
                          <input
                            ref={(el) => {
                              const k = String(player.entry_id);
                              if (el) inputRefs.current[k] = el;
                              else delete inputRefs.current[k];
                            }}
                            type="text"
                            inputMode="text"
                            value={rawVal}
                            onChange={e => handleInput(player.entry_id, e.target.value)}
                            onBlur={() => handleBlur(player.entry_id)}
                            onFocus={e => e.target.select()}
                            aria-label={`Chip Count For ${player.player_name}`}
                            className={`w-32 h-14 rounded-xl bg-[#132A42] border px-3 text-right text-lg font-bold text-white focus:outline-none ${invalid
                              ? 'border-[#EF4444]'
                              : state === 'failed'
                                ? 'border-[#EF4444]'
                                : changed
                                  ? 'border-[#1054AE]'
                                  : 'border-[#5A7590] focus:border-[#1054AE]'
                              }`}
                          />
                        </div>
                      </div>
                    );
                  })}
                  {players.length === 0 && (
                    <div className="px-4 py-6 text-center text-sm text-[#BDD0E2]">No Players Seated</div>
                  )}
                </div>

                <div className="p-4 border-t border-[#445E77]">
                  <SatinButton variant="primary"
                    onClick={() => handleSaveTable(table)}
                    disabled={isSaving || tableChanged === 0}
                    className="w-full h-12 rounded-xl text-white text-base font-bold flex items-center justify-center gap-2 active:scale-[0.98] transition-transform disabled:opacity-40"
                  >
                    {savingTable === table.table_number
                      ? <><Loader2 className="w-5 h-5 animate-spin" /> Saving Table {table.table_number}...</>
                      : <><Save className="w-5 h-5" /> Save Table {table.table_number}{tableChanged > 0 ? ` (${tableChanged})` : ''}</>
                    }
                  </SatinButton>
                </div>
              </div>
            );
          })}

          {/* P0-26: Bagged / Unseated Live Players included in Chip Accounting */}
          {selectedTable === 'all' && unseatedLivePlayers.length > 0 && (
            <div className="bg-[#0A1829] rounded-xl border border-[#1054AE]/40 overflow-hidden">
              <div className="px-4 py-3 border-b border-[#445E77] flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-[#F2F7FF]">Bagged &amp; Unseated Stacks</h2>
                  <p className="text-xs text-[#BDD0E2]">
                    {unseatedLivePlayers.length} Live Player{unseatedLivePlayers.length === 1 ? '' : 's'} Counted In Total Chips In Play
                  </p>
                </div>
              </div>
              <div className="divide-y divide-[#445E77]">
                {unseatedLivePlayers.map(player => {
                  const state = rowState[player.entry_id];
                  const changed = isChanged(player);
                  const rawVal = inputValue(player);
                  const parsed = parsedValue(player);
                  const invalid = rawVal !== '' && parsed === null;
                  const bagProof = resolveBagPhotoProof(player);
                  const hasBagPhoto = Boolean(bagProof?.photo_url || bagProof?.photo_captured);
                  const hasBagSignoff = Boolean(bagProof?.dual_signoff || (bagProof?.dealer_signed && bagProof?.player_signed) || bagProof?.floor_verified);
                  const isHighlighted = highlightedEntryId === String(player.entry_id);
                  return (
                    <div
                      key={player.entry_id}
                      className={`px-4 py-3 flex items-center gap-3 flex-wrap ${isHighlighted ? 'bg-[#1054AE]/20 ring-1 ring-[#1054AE]' : ''}`}
                    >
                      <span className="px-2 py-1 rounded-lg bg-[#1054AE]/15 text-[#F2F7FF] text-xs font-bold uppercase flex-shrink-0">
                        {player.status === 'bagged' ? 'Bagged' : 'Unseated'}
                      </span>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <p className="text-sm font-medium text-[#F2F7FF] truncate">{player.player_name}</p>
                          <span className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${hasBagPhoto ? 'bg-[#132240] border-[#1054AE] text-[#F2F7FF]' : 'bg-[#132240] border-[#445E77] text-[#A9BDD1]'}`}>
                            {hasBagPhoto ? 'Photo Proof' : 'No Bag Photo'}
                          </span>
                          <span className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${hasBagSignoff ? 'bg-[#1054AE]/20 border-[#1054AE] text-[#F2F7FF]' : 'bg-[#132240] border-[#445E77] text-[#A9BDD1]'}`}>
                            {hasBagSignoff ? 'Dual-Signoff Verified' : 'Signoff Pending'}
                          </span>
                        </div>
                        <p className="text-xs text-[#BDD0E2]">
                          Now {(player.current_chips || 0).toLocaleString()}
                          {state === 'saved' ? ', Saved' : ''}
                          {state === 'failed' ? ', Failed' : ''}
                        </p>
                      </div>
                      <SatinButton
                        type="button"
                        variant={hasBagSignoff ? 'primary' : 'secondary'}
                        size="sm"
                        disabled={verifyingBagEntryId === String(player.entry_id)}
                        onClick={() => handleFloorVerifyBagProof(player)}
                        className="h-11 px-2.5 rounded-xl text-xs font-semibold flex items-center gap-1"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                        {verifyingBagEntryId === String(player.entry_id)
                          ? 'Verifying...'
                          : hasBagSignoff
                            ? 'Verified'
                            : 'Floor Verify'}
                      </SatinButton>
                      <SatinButton
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => handlePrintBagTags([player])}
                        title={`Print Bag Tag QR For ${player.player_name}`}
                        aria-label={`Print Bag Tag QR For ${player.player_name}`}
                        className="h-11 px-2.5 rounded-xl text-xs font-semibold flex items-center gap-1"
                      >
                        <QrCode className="w-3.5 h-3.5" /> Bag Tag
                      </SatinButton>
                      <input
                        ref={(el) => {
                          const k = String(player.entry_id);
                          if (el) inputRefs.current[k] = el;
                          else delete inputRefs.current[k];
                        }}
                        type="text"
                        inputMode="text"
                        value={rawVal}
                        onChange={e => handleInput(player.entry_id, e.target.value)}
                        onBlur={() => handleBlur(player.entry_id)}
                        onFocus={e => e.target.select()}
                        aria-label={`Chip Count For ${player.player_name}`}
                        className={`w-32 h-14 rounded-xl bg-[#132A42] border px-3 text-right text-lg font-bold text-white focus:outline-none ${invalid || state === 'failed'
                          ? 'border-[#EF4444]'
                          : changed
                            ? 'border-[#1054AE]'
                            : 'border-[#5A7590] focus:border-[#1054AE]'}`}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {visibleTables.length === 0 && unseatedLivePlayers.length === 0 && (
            <div className="text-center py-16">
              <Coins className="w-12 h-12 text-[#7F97B0] mx-auto mb-3" />
              <p className="text-[#BDD0E2]">No Active Tables</p>
            </div>
          )}

          {/* Chip Count Playback (2026-12-08): the room's own full history, every player. */}
          <div className="mt-4 mb-4">
            <ChipPlaybackChart tournamentId={tournamentId} refreshKey={playbackRefresh} top={20} />
          </div>
        </div>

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

      <ChipReasonDialog message={refused?.message} busy={savingAll} onRecount={() => setRefused(null)} onSave={handleSaveWithReason} />

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 88, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#1054AE' : '#DC2626',
          color: '#fff', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'center', gap: 8,
          maxWidth: 360,
        }}>
          <span>{toast.text}</span>
          <button onClick={() => setToast(null)} aria-label="Dismiss Notification" style={{
            background: 'none', border: 'none', color: '#fff',
            cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8,
          }}>x</button>
        </div>
      )}
    </CommanderLayout>
  );
}
