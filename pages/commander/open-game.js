/**
 * Open Cash Game - Table Captain 1:1+ Workflow
 * /commander/open-game
 *
 * 1. Select Game Type + Stakes from live /api/commander/game-types catalog with live Interest List / Waitlist counts
 * 2. Pick Available Cash Table (tournament tables excluded, Back navigation supported)
 * 3. Confirm, optional Must-Move Auto-Link when opening 2nd+ table of same game,
 *    and One-Tap "Open Game & Call Top Players" workflow.
 */
import { tableUnavailableReason } from '../../src/lib/commander/floorLabels';
import { openTableSuggestions, demandKey } from '../../src/lib/commander/waitlistSuggestions';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Check, ChevronRight, ChevronLeft, Loader2, Play, AlertTriangle,
  Users, Link2, PhoneCall, CheckSquare, Square, RefreshCw, X, Bookmark, Clock, Trash2, Search, QrCode, ShieldCheck,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip, SatinPanel } from '../../src/components/commander/shared/Satin';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession, getVenueId } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { floorOperationKey, finishFloorOperation } from '../../src/lib/commander/floorOperationKey';
import { normalizeSdColor } from '../../src/lib/commander/sdPalette';
import { apiData, asArray, apiError } from '../../src/lib/commander/apiShape';
import {
  useFloorWriteRecovery,
  FloorWriteRecoveryBanner,
  isNetworkInterruptionError,
} from '../../src/lib/commander/floorReconnectRecovery';
import {
  HARDWARE_SCAN_EVENT,
  isMemberCardScan,
  isStaffBadgeScan,
} from '../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../src/lib/commander/scanFeedback';

const InterestTriggerBanner = dynamic(
  () => import('../../src/components/commander/games/InterestTriggerBanner'),
  { ssr: false }
);
const FloorQuickJumpBar = dynamic(
  () => import('../../src/components/commander/floor/FloorQuickJumpBar'),
  { ssr: false }
);
const PrivateTableBookingModal = dynamic(
  () => import('../../src/components/commander/tables/PrivateTableBookingModal'),
  { ssr: false }
);

const FALLBACK_GAME_TYPES = [
  { type: 'NLH', name: "No Limit Hold'em", color: '#F2F7FF', stakesList: ['$1/$2', '$1/$3', '$2/$5', '$5/$10', '$10/$25'] },
  { type: 'PLO', name: 'Pot Limit Omaha', color: '#F2F7FF', stakesList: ['$1/$2', '$2/$5', '$5/$10', '$5/$25'] },
  { type: 'PLO8', name: 'Omaha Hi-Lo', color: '#EF4444', stakesList: ['$2/$4', '$4/$8', '$5/$10'] },
  { type: 'PLO5', name: '5-Card PLO', color: '#F2F7FF', stakesList: ['$1/$2', '$2/$5', '$5/$10'] },
  { type: 'LHE', name: "Limit Hold'em", color: '#F2F7FF', stakesList: ['$3/$6', '$4/$8', '$8/$16', '$20/$40'] },
  { type: 'MIXED', name: 'Mixed Game', color: '#F2F7FF', stakesList: ['$2/$4', '$4/$8', '$10/$20'] },
  { type: 'STUD', name: '7-Card Stud', color: '#F2F7FF', stakesList: ['$1/$3', '$2/$4', '$3/$6'] },
];

const OPEN_GAME_STEPS = [
  { title: 'Pick Game & Stakes', body: 'Choose From Your Room Catalog Or Tap A Live Interest List With Players Waiting.' },
  { title: 'Choose Available Table', body: 'Select Any Open Non-Tournament Table To Launch The New Game.' },
  { title: 'Must-Move & Call Players', body: 'Optionally Link As Must-Move To An Existing Main Table And Text Top Waiting Players In One Tap.' },
];

function normalizeCode(v) {
  return String(v || '').trim().toUpperCase();
}

function normalizeStakesKey(v) {
  return String(v || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

function extractError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error === 'object' && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  return fallback;
}

export default function OpenGame() {
  useEffect(() => { busEmit.sessionStart('commander-open-game'); }, []);
  const router = useRouter();

  const [venueId, setVenueId] = useState(null);
  const [step, setStep] = useState(1); // 1: game+stakes, 2: table, 3: confirm+call
  const [catalog, setCatalog] = useState([]);
  const [allTables, setAllTables] = useState([]);
  const [activeGames, setActiveGames] = useState([]);
  const [allWaitlist, setAllWaitlist] = useState([]);

  const [selectedGame, setSelectedGame] = useState(null); // { type, name, color, min_buyin, max_buyin, max_players }
  const [selectedStakes, setSelectedStakes] = useState(null);
  const [customStakes, setCustomStakes] = useState('');
  const [selectedTable, setSelectedTable] = useState(null);

  // Must-Move Auto-Link state
  const [linkMustMove, setLinkMustMove] = useState(false);
  const [parentGameId, setParentGameId] = useState('');

  // Step 3 Waitlist selection & Auto-Notify switch state
  const [selectedWaitlistIds, setSelectedWaitlistIds] = useState([]);
  const [showAnyStakes, setShowAnyStakes] = useState(false);
  const [notifyOnOpen, setNotifyOnOpen] = useState(true);
  const [notifyTopCount, setNotifyTopCount] = useState(9);
  const [openedFromWaitlist, setOpenedFromWaitlist] = useState(false);
  const [showQuickJump, setShowQuickJump] = useState(false);
  const [showPrivateBookingModal, setShowPrivateBookingModal] = useState(false);
  const [scannedLineup, setScannedLineup] = useState([]); // [{ id, name, qr_code }]
  const [scannedDealerBadge, setScannedDealerBadge] = useState('');

  // Rapid 9-Player Opening Lineup & Dealer STAFF- Badge QR Scanner
  useEffect(() => {
    if (!venueId) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!parsed) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;

      if (isStaffBadgeScan(parsed)) {
        event.preventDefault();
        playScanTone('success');
        setScannedDealerBadge(code);
        setToast({ type: 'success', text: `Queued Opening Dealer Badge: ${code}` });
        return;
      }

      if (!isMemberCardScan(parsed)) return;
      event.preventDefault();
      try {
        const res = await commanderFetch('/api/commander/members/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ qr_code: code, venue_id: venueId, record_visit: false }),
        });
        const json = await res.json().catch(() => null);
        const member = apiData(json).member;
        if (!res.ok || !json?.success || !member?.id) {
          playScanTone('error');
          setToast({ type: 'error', text: extractError(json, 'Member Card Not Recognized') });
          return;
        }
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Player';
        playScanTone('success');
        setScannedLineup((prev) => {
          if (prev.some((p) => String(p.id) === String(member.id))) return prev;
          if (prev.length >= 9) return prev;
          return [...prev, { id: member.id, name: fullName, qr_code: member.qr_code || code }];
        });
        // Auto-select matching waitlist entry if waiting
        const norm = fullName.toLowerCase();
        const wlMatch = (allWaitlist || []).find(
          (w) => (w?.member_id && String(w.member_id) === String(member.id))
            || String(w?.player_name || '').trim().toLowerCase() === norm
        );
        if (wlMatch?.id) {
          setSelectedWaitlistIds((prev) => (prev.includes(wlMatch.id) ? prev : [...prev, wlMatch.id]));
        }
        recordScanTelemetry({
          venueId,
          eventType: 'open_game_qr_lineup',
          message: `Queued ${fullName} In Opening Game Lineup`,
          memberId: member.id,
        });
        setToast({ type: 'success', text: `Added ${fullName} To Opening Table Lineup` });
      } catch {
        playScanTone('error');
        setToast({ type: 'error', text: 'Could Not Verify Scanned Player Card' });
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [venueId, allWaitlist]);

  // Quick-Open Presets & Recent Games state
  const [savedPresets, setSavedPresets] = useState([]);
  const [recentGames, setRecentGames] = useState([]);
  const [interestPools, setInterestPools] = useState([]);
  const [poolTableById, setPoolTableById] = useState({});
  const [launchingPoolId, setLaunchingPoolId] = useState(null);
  const [launchingInterestKey, setLaunchingInterestKey] = useState(null);
  const [interestTableByKey, setInterestTableByKey] = useState({});
  const [interestMinPlayers, setInterestMinPlayers] = useState(6);
  const [showSavePresetForm, setShowSavePresetForm] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [presetMinBuyin, setPresetMinBuyin] = useState('');
  const [presetMaxBuyin, setPresetMaxBuyin] = useState('');
  const [presetMaxPlayers, setPresetMaxPlayers] = useState(9);
  const [presetMustMove, setPresetMustMove] = useState(false);
  const [savingPreset, setSavingPreset] = useState(false);
  const [deletingPresetId, setDeletingPresetId] = useState(null);
  const [appliedPresetMeta, setAppliedPresetMeta] = useState(null);

  const openingRef = useRef(false);
  const [opening, setOpening] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [toast, setToast] = useState(null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  // Auth guard on mount
  useEffect(() => {
    const stored = getStaffSession();
    if (!stored) {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      return;
    }
    const vid = getVenueId();
    if (!vid) {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      return;
    }
    setVenueId(vid);
  }, [router]);

  const roomRead = useRef(0);
  const fetchRoomState = useCallback(async (signal) => {
    if (!venueId) return;
    const read = ++roomRead.current;
    const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
    try {
      const [catRes, tabRes, wlRes, gamesRes] = await Promise.all([
        commanderFetch('/api/commander/game-types', fetchOpts).catch(() => null),
        commanderFetch(`/api/commander/tables?venue_id=${venueId}`, fetchOpts).catch(() => null),
        commanderFetch(`/api/commander/waitlist?venue_id=${venueId}`, fetchOpts).catch(() => null),
        commanderFetch(`/api/commander/games/venue/${venueId}`, fetchOpts).catch(() => null),
      ]);

      const responses = [catRes, tabRes, wlRes, gamesRes];
      const labels = ['Game Catalog', 'Room Tables', 'Waitlist', 'Active Games'];
      const bodies = await Promise.all(responses.map(res => res?.json().catch(() => null)));
      if (read !== roomRead.current || fetchOpts.signal?.aborted) return;
      const failed = responses.findIndex((res, i) => !res?.ok || !bodies[i]?.success || bodies[i].data == null);
      if (failed >= 0) {
        setLoadError(apiError(responses[failed], bodies[failed], labels[failed]));
        return;
      }
      const [cat, tab, wl, games] = bodies.map(body => body.data);
      setCatalog(asArray(cat).map(gt => ({ ...gt, color: normalizeSdColor(gt.color, '#1054AE') })));
      setAllTables(Array.isArray(tab) ? tab : asArray(tab.tables));
      setAllWaitlist((Array.isArray(wl) ? wl : asArray(wl.entries || wl.waitlist)).filter(w => w?.status === 'waiting'));
      setActiveGames((Array.isArray(games) ? games : asArray(games.games)).filter(g => ['waiting', 'running', 'active', 'breaking'].includes(g?.status)));
      setLoadError(null);
    } catch (err) {
      if (read === roomRead.current && !fetchOpts.signal?.aborted && err?.name !== 'AbortError') {
        console.warn(err);
        setLoadError('Could Not Load Room Tables');
      }
    } finally {
      if (read === roomRead.current && !fetchOpts.signal?.aborted) setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    const controller = new AbortController();
    fetchRoomState(controller.signal);
    return () => controller.abort();
  }, [fetchRoomState]);

  useCommanderSync(venueId, () => {
    fetchRoomState();
    fetchInterestPools();
  }, { entities: ['games', 'tables', 'waitlist'] });

  const writeRecovery = useFloorWriteRecovery({
    onReconcile: async () => {
      await fetchRoomState();
      return { confirmed: false, message: 'Room Refreshed - Verify Table Status Or Tap Retry Action' };
    },
  });

  const fetchInterestPools = useCallback(async (signal) => {
    if (!venueId) return;
    try {
      const opts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch(
        `/api/commander/games/interest-pools?venue_id=${encodeURIComponent(venueId)}`,
        opts
      );
      if (!res || !res.ok) return;
      const json = await res.json().catch(() => null);
      if (signal?.aborted || !json?.success) return;
      const d = apiData(json);
      setInterestPools(asArray(d.pools));
    } catch {
      // Advisory pool strip; never overrides fail-closed room reads.
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    fetchInterestPools(ctrl.signal);
    return () => ctrl.abort();
  }, [venueId, fetchInterestPools]);

  const handleLaunchInterestPool = async (pool) => {
    if (!pool?.id || !venueId || launchingPoolId) return;
    setLaunchingPoolId(pool.id);
    try {
      const chosenTableId = poolTableById[pool.id] || availableTables[0]?.id || null;
      const chosenTable = availableTables.find((tbl) => String(tbl.id) === String(chosenTableId)) || null;
      const res = await commanderFetch('/api/commander/games/interest-pools', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'launch_table',
          venue_id: venueId,
          pool_id: pool.id,
          table_id: chosenTable?.id || null,
          table_number: chosenTable ? (chosenTable.table_number ?? chosenTable.number ?? null) : null,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, 'Could Not Launch Interest Pool Table') });
        return;
      }
      broadcastChange('games');
      broadcastChange('tables');
      broadcastChange('waitlist');
      setToast({
        type: 'success',
        text: `Launched ${pool.stakes || ''} ${String(pool.game_type || '').toUpperCase()} Table From Interest Pool`,
      });
      await Promise.all([fetchRoomState(), fetchInterestPools()]);
    } catch {
      setToast({ type: 'error', text: 'Connection Error Launching Interest Pool Table' });
    } finally {
      setLaunchingPoolId(null);
    }
  };

  const handleOneTapLaunchInterestList = async (item) => {
    if (!item?.type || !venueId || launchingInterestKey) return;
    setLaunchingInterestKey(item.key);
    try {
      const chosenTableId = interestTableByKey[item.key] || availableTables[0]?.id || null;
      const chosenTable = availableTables.find((tbl) => String(tbl.id) === String(chosenTableId)) || null;
      const chosenTableNum = chosenTable ? (chosenTable.table_number ?? chosenTable.number ?? null) : null;
      const res = await commanderFetch('/api/commander/waitlist/launch-interest-list', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          game_type: item.type,
          stakes: item.stakes || '',
          min_players: Math.max(2, Math.min(20, Number(interestMinPlayers) || 6)),
          table_id: chosenTable?.id || null,
          table_number: chosenTableNum != null ? Number(chosenTableNum) : null,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({
          type: 'error',
          text: extractError(json, 'Could Not Launch Game From Interest List'),
        });
        return;
      }
      const d = apiData(json);
      broadcastChange('games');
      broadcastChange('tables');
      broadcastChange('waitlist');
      setToast({
        type: 'success',
        text: `Launched ${item.type} ${item.stakes} Table${d.table_number ? ` ${d.table_number}` : ''} - Called Top ${d.called_count || 0} Patron(s) With ${d.hold_minutes || 15}m Hold`,
      });
      await Promise.all([fetchRoomState(), fetchInterestPools()]);
    } catch {
      setToast({ type: 'error', text: 'Connection Error Launching Interest List Table' });
    } finally {
      setLaunchingInterestKey(null);
    }
  };

  const fetchPresets = useCallback(async (signal) => {
    if (!venueId) return;
    try {
      const opts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch(`/api/commander/floor/presets?kind=open_game&venue_id=${venueId}`, opts);
      if (!res.ok) return;
      const json = await res.json().catch(() => null);
      if (signal?.aborted || !json?.success) return;
      const d = apiData(json);
      setSavedPresets(asArray(d.open_game_presets));
      setRecentGames(asArray(d.recent_games));
    } catch {
      // Presets are advisory helpers; never override fail-closed room reads.
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    fetchPresets(ctrl.signal);
    return () => ctrl.abort();
  }, [venueId, fetchPresets]);

  // Group configured / fallback game types with live waitlist counts
  const waitlistCountByKey = useMemo(() => {
    const map = {};
    for (const w of allWaitlist) {
      const key = `${normalizeCode(w.game_type)}|${normalizeStakesKey(w.stakes)}`;
      map[key] = (map[key] || 0) + 1;
    }
    return map;
  }, [allWaitlist]);

  const waitlistCountByCode = useMemo(() => {
    const map = {};
    for (const w of allWaitlist) {
      const code = normalizeCode(w.game_type);
      map[code] = (map[code] || 0) + 1;
    }
    return map;
  }, [allWaitlist]);

  // Interest list quick picks: distinct (game_type, stakes) from active waitlist
  const interestLists = useMemo(() => {
    const groups = new Map();
    for (const w of allWaitlist) {
      const code = normalizeCode(w.game_type);
      const rawStakes = String(w.stakes || '').trim();
      if (!code || !rawStakes) continue;
      const key = `${code}|${normalizeStakesKey(rawStakes)}`;
      if (!groups.has(key)) {
        const catMatch = catalog.find(
          c => normalizeCode(c.short_code) === code && normalizeStakesKey(c.stakes) === normalizeStakesKey(rawStakes)
        );
        const fbMatch = FALLBACK_GAME_TYPES.find(f => f.type === code);
        groups.set(key, {
          key,
          type: code,
          name: catMatch?.name || fbMatch?.name || code,
          stakes: catMatch?.stakes || rawStakes,
          color: normalizeSdColor(catMatch?.color || fbMatch?.color, '#1054AE'),
          min_buyin: catMatch?.min_buyin || null,
          max_buyin: catMatch?.max_buyin || null,
          max_players: catMatch?.max_players || 9,
          count: 0,
        });
      }
      groups.get(key).count += 1;
    }
    return Array.from(groups.values()).sort((a, b) => b.count - a.count);
  }, [allWaitlist, catalog]);

  // Build grouped game cards from live catalog (or fallback)
  const gameGroups = useMemo(() => {
    if (catalog.length > 0) {
      const byCode = new Map();
      for (const gt of catalog) {
        const code = normalizeCode(gt.short_code || gt.name);
        if (!byCode.has(code)) {
          byCode.set(code, {
            type: code,
            name: gt.name || code,
            color: normalizeSdColor(gt.color, '#1054AE'),
            entries: [],
            stakesList: [],
          });
        }
        const grp = byCode.get(code);
        grp.entries.push(gt);
        if (gt.stakes && !grp.stakesList.includes(gt.stakes)) {
          grp.stakesList.push(gt.stakes);
        }
      }
      return Array.from(byCode.values());
    }
    return FALLBACK_GAME_TYPES.map(g => ({ ...g, entries: [] }));
  }, [catalog]);

  // Settings > Default Game Type / Default Stakes are preselected on step 1
  // (once, and never over a choice the floor already made) - wave-2 QA D-8.
  const [roomDefaultGame, setRoomDefaultGame] = useState(null);
  const appliedDefaultRef = useRef(false);
  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    commanderFetch('/api/commander/settings', { signal: ctrl.signal })
      .then(async (res) => {
        if (!res.ok) return;
        const json = await res.json().catch(() => ({}));
        const d = apiData(json);
        if (d.default_game_type) setRoomDefaultGame({ type: normalizeCode(d.default_game_type), stakes: String(d.default_stakes || '').trim() });
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [venueId]);
  useEffect(() => {
    if (appliedDefaultRef.current || !roomDefaultGame || selectedGame || gameGroups.length === 0) return;
    const grp = gameGroups.find((g) => g.type === roomDefaultGame.type);
    appliedDefaultRef.current = true;
    if (!grp) return;
    setSelectedGame(grp);
    if (roomDefaultGame.stakes) {
      const match = (grp.stakesList || []).find((st) => normalizeStakesKey(st) === normalizeStakesKey(roomDefaultGame.stakes));
      if (match) setSelectedStakes(match);
      else setCustomStakes(roomDefaultGame.stakes);
    }
  }, [roomDefaultGame, gameGroups, selectedGame]);

  const stakes = (selectedStakes || customStakes || '').trim();

  const unavailableReasons = useMemo(() => {
    const gamesAt = new Set(activeGames.map(game => game.table_id));
    const reasons = new Map();
    for (const t of allTables) {
      const reason = tableUnavailableReason(t, gamesAt);
      if (reason) reasons.set(t.id, reason);
    }
    return reasons;
  }, [allTables, activeGames]);

  const availableTables = useMemo(() => allTables.filter(t => !unavailableReasons.has(t.id))
    .sort((a, b) => (a.table_number || a.number || 0) - (b.table_number || b.number || 0)), [allTables, unavailableReasons]);

  const requestedTableId = typeof router.query?.tableId === 'string' ? router.query.tableId : null;
  const requestedTableNum = typeof router.query?.table === 'string' ? router.query.table.trim() : null;
  const loadedTableLink = useRef(null);
  useEffect(() => {
    const linkTarget = requestedTableId || (requestedTableNum ? `num:${requestedTableNum}` : null);
    if (!linkTarget || loading || loadError || !venueId) return;
    const key = venueId + '/' + linkTarget;
    if (loadedTableLink.current === key) return;
    loadedTableLink.current = key;
    const table = requestedTableId
      ? availableTables.find(t => String(t.id) === requestedTableId)
      : availableTables.find(t => String(t.table_number ?? t.number ?? '') === requestedTableNum);
    setSelectedTable(table || null);
    if (!table) setToast({ type: 'error', text: 'This Table Is Unavailable. Choose Another Available Table.' });
  }, [requestedTableId, requestedTableNum, loading, loadError, venueId, availableTables]);

  // Existing running/waiting games of the same type + stakes (for Must-Move Auto-Link)
  const matchingActiveGames = useMemo(() => {
    if (!selectedGame || !stakes) return [];
    const targetCode = normalizeCode(selectedGame.type);
    const targetStakes = normalizeStakesKey(stakes);
    return activeGames.filter(g =>
      g.status !== 'breaking' && normalizeCode(g.game_type) === targetCode &&
      normalizeStakesKey(g.stakes) === targetStakes
    ).map(g => {
      const tbl = allTables.find(t => t.id === g.table_id);
      return {
        ...g,
        table_number: tbl?.table_number || g.table_number || '?',
      };
    });
  }, [activeGames, allTables, selectedGame, stakes]);

  const resolveTableSeatCount = (tbl, fallback = 9) => {
    const maxSeats = Number(tbl?.max_seats);
    if (Number.isInteger(maxSeats) && maxSeats > 0) return maxSeats;
    if (typeof tbl?.seats === 'number' && Number.isInteger(tbl.seats) && tbl.seats > 0) return tbl.seats;
    if (Array.isArray(tbl?.seats) && tbl.seats.length > 0) return tbl.seats.length;
    return fallback;
  };
  const matchedCatalogEntry = selectedGame && catalog.find(c =>
    normalizeCode(c.short_code) === normalizeCode(selectedGame.type) && normalizeStakesKey(c.stakes) === normalizeStakesKey(stakes));
  const gameSeatLimit = Math.min(10, resolveTableSeatCount(selectedTable, 9),
    appliedPresetMeta?.max_players || matchedCatalogEntry?.max_players || selectedGame?.max_players || 10);

  // Matching waitlist players for Step 3 (normalized game_type + stakes)
  const matchingWaitlist = useMemo(() => {
    if (!selectedGame) return [];
    const targetCode = normalizeCode(selectedGame.type);
    const targetStakes = normalizeStakesKey(stakes);
    return allWaitlist.filter(w => {
      if (normalizeCode(w.game_type) !== targetCode) return false;
      if (!showAnyStakes && targetStakes) {
        return normalizeStakesKey(w.stakes) === targetStakes;
      }
      return true;
    });
  }, [allWaitlist, selectedGame, stakes, showAnyStakes]);

  const reviewGame = () => {
    const parent = matchingActiveGames.find(game => !game.is_must_move) || matchingActiveGames[0];
    setParentGameId(parent?.id || '');
    setLinkMustMove(Boolean(parent) && (appliedPresetMeta ? Boolean(appliedPresetMeta.is_must_move) : true));
    const defaultCount = Math.min(10, Math.max(1, gameSeatLimit));
    setNotifyTopCount(defaultCount);
    const shouldNotify = openedFromWaitlist || matchingWaitlist.length > 0;
    setNotifyOnOpen(shouldNotify);
    setSelectedWaitlistIds(
      shouldNotify
        ? matchingWaitlist.slice(0, defaultCount).map(player => player.id).filter(Boolean)
        : []
    );
    setStep(3);
  };

  const handleToggleNotifyOnOpen = () => {
    setNotifyOnOpen((prev) => {
      const next = !prev;
      if (next) {
        const cap = Math.min(10, Math.max(1, Number(notifyTopCount) || gameSeatLimit));
        setSelectedWaitlistIds(matchingWaitlist.slice(0, cap).map((p) => p.id).filter(Boolean));
      } else {
        setSelectedWaitlistIds([]);
      }
      return next;
    });
  };

  const handleNotifyTopCountChange = (rawCount) => {
    const nextCount = Math.min(10, Math.max(1, Number(rawCount) || 1));
    setNotifyTopCount(nextCount);
    if (notifyOnOpen) {
      setSelectedWaitlistIds(matchingWaitlist.slice(0, nextCount).map((p) => p.id).filter(Boolean));
    }
  };

  // A room refresh can remove a choice but must never select new people or re-enable a declined feeder link.
  useEffect(() => {
    if (step !== 3 || loadError || opening) return;
    if (!availableTables.some(t => t.id === selectedTable?.id)) {
      setSelectedTable(null);
      setStep(2);
      setToast({ type: 'error', text: 'This Table Changed. Choose An Available Table.' });
      return;
    }
    if (parentGameId && !matchingActiveGames.some(game => game.id === parentGameId)) {
      setParentGameId('');
      setLinkMustMove(false);
    }
    const eligible = new Set(matchingWaitlist.map(player => player.id));
    const notifyCap = Math.min(10, Math.max(gameSeatLimit, notifyTopCount));
    setSelectedWaitlistIds(prev => {
      const kept = prev.filter(id => eligible.has(id)).slice(0, notifyCap);
      return kept.length === prev.length ? prev : kept;
    });
  }, [step, loadError, opening, availableTables, selectedTable, parentGameId, matchingActiveGames, matchingWaitlist, gameSeatLimit, notifyTopCount]);

  const notifySelectionLimit = Math.min(10, Math.max(gameSeatLimit, notifyTopCount));
  const toggleWaitlistPlayer = (id) => {
    setSelectedWaitlistIds((prev) => {
      if (prev.includes(id)) {
        const next = prev.filter((selected) => selected !== id);
        if (next.length === 0) setNotifyOnOpen(false);
        return next;
      }
      if (prev.length >= notifySelectionLimit) return prev;
      setNotifyOnOpen(true);
      return [...prev, id];
    });
  };

  const quickPickInterestList = (item) => {
    setAppliedPresetMeta(null);
    setSelectedGame({
      type: item.type,
      name: item.name,
      color: item.color,
      min_buyin: item.min_buyin,
      max_buyin: item.max_buyin,
      max_players: item.max_players,
      stakesList: [item.stakes],
    });
    setSelectedStakes(item.stakes);
    setCustomStakes('');
    setStep(2);
  };

  const applyGamePreset = (item) => {
    const code = normalizeCode(item.game_type || item.type);
    const grp = gameGroups.find((g) => g.type === code) || {
      type: code,
      name: item.name || code,
      color: '#F2F7FF',
      stakesList: item.stakes ? [item.stakes] : [],
    };
    const nextMin = item.min_buyin ?? null;
    const nextMax = item.max_buyin ?? null;
    const nextSeats = Number.isInteger(Number(item.max_players)) ? Number(item.max_players) : 9;
    setSelectedGame({
      ...grp,
      min_buyin: nextMin ?? grp.min_buyin ?? null,
      max_buyin: nextMax ?? grp.max_buyin ?? null,
      max_players: nextSeats,
    });
    const match = (grp.stakesList || []).find((st) => normalizeStakesKey(st) === normalizeStakesKey(item.stakes));
    if (match) {
      setSelectedStakes(match);
      setCustomStakes('');
    } else {
      setSelectedStakes(null);
      setCustomStakes(String(item.stakes || '').trim());
    }
    setAppliedPresetMeta({
      min_buyin: nextMin,
      max_buyin: nextMax,
      max_players: nextSeats,
      is_must_move: Boolean(item.is_must_move),
    });
    if (item.is_must_move) setLinkMustMove(true);
    setShowSavePresetForm(false);
    setStep(2);
  };

  const openSavePresetPanel = () => {
    if (!selectedGame || !stakes) return;
    setPresetName(`${selectedGame.type} ${stakes}`);
    setPresetMinBuyin(matchedCatalogEntry?.min_buyin ?? selectedGame.min_buyin ?? '');
    setPresetMaxBuyin(matchedCatalogEntry?.max_buyin ?? selectedGame.max_buyin ?? '');
    setPresetMaxPlayers(matchedCatalogEntry?.max_players ?? selectedGame.max_players ?? 9);
    setPresetMustMove(Boolean(linkMustMove));
    setShowSavePresetForm(true);
  };

  const handleSavePreset = async (e, overridePayload = null) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (savingPreset || !venueId) return;
    if (!overridePayload && (!selectedGame || !stakes)) return;
    const cleanName = String(overridePayload?.name ?? presetName).trim();
    if (!cleanName) {
      setToast({ type: 'error', text: 'Enter A Preset Name Before Saving' });
      return;
    }
    const payload = overridePayload || {
      venue_id: venueId,
      kind: 'open_game',
      name: cleanName,
      game_type: selectedGame.type,
      stakes,
      min_buyin: presetMinBuyin === '' ? null : Number(presetMinBuyin),
      max_buyin: presetMaxBuyin === '' ? null : Number(presetMaxBuyin),
      max_players: Number(presetMaxPlayers) || 9,
      is_must_move: Boolean(presetMustMove),
    };
    setSavingPreset(true);
    try {
      const res = await commanderFetch('/api/commander/floor/presets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setToast({ type: 'error', text: extractError(json, 'Could Not Save Game Preset') });
        return;
      }
      const d = apiData(json);
      setSavedPresets(asArray(d.open_game_presets));
      setShowSavePresetForm(false);
      setToast({ type: 'success', text: `Saved Preset "${cleanName}"` });
    } catch (err) {
      if (isNetworkInterruptionError(err)) {
        writeRecovery.recordInterrupted({
          actionLabel: `Save Preset ${cleanName}`,
          operationKey: `preset-save:${venueId}:${cleanName}`,
          meta: { kind: 'save_preset', payload },
        });
      } else {
        setToast({ type: 'error', text: 'Could Not Save Game Preset. Please Try Again.' });
      }
    } finally {
      setSavingPreset(false);
    }
  };

  const handleDeletePreset = async (presetId, name) => {
    if (!presetId || deletingPresetId) return;
    setDeletingPresetId(presetId);
    try {
      const res = await commanderFetch(`/api/commander/floor/presets?kind=open_game&id=${encodeURIComponent(presetId)}&venue_id=${venueId}`, {
        method: 'DELETE',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setToast({ type: 'error', text: extractError(json, 'Could Not Delete Game Preset') });
        return;
      }
      const d = apiData(json);
      setSavedPresets(asArray(d.open_game_presets));
      setToast({ type: 'success', text: `Removed Preset "${name}"` });
    } catch {
      setToast({ type: 'error', text: 'Could Not Delete Game Preset. Please Try Again.' });
    } finally {
      setDeletingPresetId(null);
    }
  };

  // A game and stakes whose waitlist reached the room threshold: suggest another table (staff confirm).
  const tableSuggestions = useMemo(() => openTableSuggestions({ waitlist: allWaitlist, games: activeGames })
    .map(row => ({ ...row, item: interestLists.find(item => demandKey(item.type, item.stakes) === row.key) || null })),
  [allWaitlist, activeGames, interestLists]);

  // Arriving from a Tables/Advisor suggestion (?game_type=&stakes=&must_move=1&from_waitlist=1) picks that game once;
  // when a table is also pre-matched it advances straight to Confirm Review, otherwise to Table Selection.
  const suggestedLink = useRef(null);
  useEffect(() => {
    const {
      game_type: linkGame,
      stakes: linkStakes,
      must_move: linkMm,
      from_waitlist: linkFromWaitlist,
    } = router.query || {};
    if (typeof linkGame !== 'string' || loading || suggestedLink.current) return;
    suggestedLink.current = true;
    const isFromWaitlist = linkFromWaitlist === '1' || linkFromWaitlist === 'true';
    if (isFromWaitlist) {
      setOpenedFromWaitlist(true);
      setNotifyOnOpen(true);
    }
    if (linkMm === '1' || linkMm === 'true') setLinkMustMove(true);

    const matchedTable = requestedTableId
      ? availableTables.find((t) => String(t.id) === requestedTableId)
      : requestedTableNum
        ? availableTables.find((t) => String(t.table_number ?? t.number ?? '') === requestedTableNum)
        : null;

    const item = interestLists.find((i) => demandKey(i.type, i.stakes) === demandKey(linkGame, linkStakes));
    const code = normalizeCode(linkGame);
    const resolvedGame = item
      ? {
          type: item.type,
          name: item.name,
          color: item.color,
          min_buyin: item.min_buyin,
          max_buyin: item.max_buyin,
          max_players: item.max_players,
          stakesList: [item.stakes],
        }
      : (gameGroups.find((g) => g.type === code) || {
          type: code,
          name: code,
          color: '#F2F7FF',
          stakesList: linkStakes ? [String(linkStakes)] : [],
        });

    setAppliedPresetMeta(null);
    setSelectedGame(resolvedGame);

    let resolvedStakes = '';
    if (item) {
      resolvedStakes = item.stakes;
      setSelectedStakes(item.stakes);
      setCustomStakes('');
    } else if (typeof linkStakes === 'string' && linkStakes.trim()) {
      resolvedStakes = linkStakes.trim();
      const match = (resolvedGame.stakesList || []).find((st) => normalizeStakesKey(st) === normalizeStakesKey(resolvedStakes));
      if (match) {
        setSelectedStakes(match);
        setCustomStakes('');
      } else {
        setSelectedStakes('');
        setCustomStakes(resolvedStakes);
      }
    }

    if (resolvedStakes) {
      if (linkMm === '1' || linkMm === 'true') {
        const matchingMains = activeGames.filter((g) => (
          normalizeCode(g.game_type) === code
          && normalizeStakesKey(g.stakes) === normalizeStakesKey(resolvedStakes)
        ));
        const defaultParent = matchingMains.find((g) => !g.is_must_move) || matchingMains[0];
        if (defaultParent?.id) setParentGameId(defaultParent.id);
      }
      if (matchedTable) {
        setSelectedTable(matchedTable);
        const cap = Math.min(10, Math.max(1, resolveTableSeatCount(matchedTable, resolvedGame.max_players || 9)));
        setNotifyTopCount(cap);
        const matchingIds = allWaitlist
          .filter((w) => normalizeCode(w.game_type) === code && normalizeStakesKey(w.stakes) === normalizeStakesKey(resolvedStakes))
          .slice(0, cap)
          .map((w) => w.id)
          .filter(Boolean);
        setSelectedWaitlistIds(matchingIds);
        setStep(3);
      } else {
        setStep(2);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router.query, loading, interestLists, gameGroups, availableTables, allWaitlist]);

  const openTable = async ({ callSelectedPlayers = false } = {}) => {
    if (openingRef.current || !selectedGame || !stakes || !selectedTable || !venueId) return;
    openingRef.current = true;
    setOpening(true);
    try {
      const headers = { 'Content-Type': 'application/json' };
      const gameTypeLower = String(selectedGame.type).trim().toLowerCase();
      const gameIntent = {
          venue_id: venueId,
          table_id: selectedTable.id,
          game_type: gameTypeLower,
          stakes,
          min_buyin: appliedPresetMeta?.min_buyin ?? matchedCatalogEntry?.min_buyin ?? selectedGame.min_buyin ?? null,
          max_buyin: appliedPresetMeta?.max_buyin ?? matchedCatalogEntry?.max_buyin ?? selectedGame.max_buyin ?? null,
          max_players: gameSeatLimit,
          is_must_move: Boolean(linkMustMove && parentGameId),
          parent_game_id: linkMustMove && parentGameId ? parentGameId : null,
        };
      const requestId = floorOperationKey(venueId, 'open', gameIntent);
      if (callSelectedPlayers && !linkMustMove && !showAnyStakes && selectedWaitlistIds.length) {
        const launchIntent = { ...gameIntent, waitlist_ids: [...selectedWaitlistIds].sort() };
        const launchKey = floorOperationKey(venueId, 'launch-interest', launchIntent);
        const response = await commanderFetch('/api/commander/games/launch-interest', {
          method: 'POST', headers: { ...headers, 'X-Idempotency-Key': launchKey }, body: JSON.stringify(launchIntent),
        });
        const reply = await response.json().catch(() => ({}));
        if (!response.ok || !reply.success) {
          setToast({ type: 'error', text: extractError(reply, 'Could Not Confirm The Game. Refresh Or Retry This Selection.') });
          return;
        }
        const result = apiData(reply);
        const openedTableNum = result.table_number || selectedTable?.table_number || selectedTable?.number;
        if (openedTableNum && scannedDealerBadge) {
          await commanderFetch('/api/commander/tables/dealer-scan', {
            method: 'POST',
            headers,
            body: JSON.stringify({ qr_code: scannedDealerBadge, table_number: Number(openedTableNum), venue_id: venueId }),
          }).catch(() => {});
        }
        if (openedTableNum && scannedLineup.length > 0) {
          for (const lp of scannedLineup) {
            await commanderFetch('/api/commander/dealer/player-scan-in', {
              method: 'POST',
              headers,
              body: JSON.stringify({ qr_code: lp.qr_code, table_number: Number(openedTableNum), venue_id: venueId }),
            }).catch(() => {});
          }
        }
        setScannedLineup([]);
        setScannedDealerBadge('');
        finishFloorOperation(venueId, 'launch-interest');
        finishFloorOperation(venueId, 'open');
        broadcastChange('games'); broadcastChange('tables'); broadcastChange('waitlist');
        const deliveryNote = result.replayed ? 'Check Notification Delivery On The Waitlist.' :
          `${result.players_notified || 0} With A Confirmed Notification.`;
        setToast({ type: 'success', text: `Table ${result.table_number} Opened. ${result.called_count} Of ${selectedWaitlistIds.length} Marked Called. ${deliveryNote}` });
        setStep(1);
        setSelectedTable(null);
        await fetchRoomState();
        return;
      }
      const gameRes = await commanderFetch('/api/commander/games', {
        method: 'POST', headers,
        body: JSON.stringify({ ...gameIntent, request_id: requestId }),
      });
      const gameJson = await gameRes.json().catch(() => ({ success: false }));

      if (!gameRes.ok || !gameJson.success) {
        setToast({
          type: 'error',
          text: extractError(gameJson, `Failed To Create Game (${gameRes.status})`),
        });
        return;
      }

      // 3. Optional one-tap Call Top Players from Interest List / Waitlist
      let calledCount = 0;
      const targetTableNumber = selectedTable.table_number || selectedTable.number;
      if (targetTableNumber && scannedDealerBadge) {
        await commanderFetch('/api/commander/tables/dealer-scan', {
          method: 'POST',
          headers,
          body: JSON.stringify({ qr_code: scannedDealerBadge, table_number: Number(targetTableNumber), venue_id: venueId }),
        }).catch(() => {});
      }
      if (targetTableNumber && scannedLineup.length > 0) {
        for (const lp of scannedLineup) {
          await commanderFetch('/api/commander/dealer/player-scan-in', {
            method: 'POST',
            headers,
            body: JSON.stringify({ qr_code: lp.qr_code, table_number: Number(targetTableNumber), venue_id: venueId }),
          }).catch(() => {});
        }
      }
      const seatedMemberIds = new Set(scannedLineup.map((lp) => String(lp.id || '')).filter(Boolean));
      const seatedNames = new Set(scannedLineup.map((lp) => String(lp.name || '').trim().toLowerCase()).filter(Boolean));
      const remainingWaitlistIds = selectedWaitlistIds.filter((wlId) => {
        const w = (allWaitlist || []).find((entry) => entry?.id === wlId);
        if (!w) return true;
        if (w.member_id && seatedMemberIds.has(String(w.member_id))) return false;
        if (w.player_name && seatedNames.has(String(w.player_name).trim().toLowerCase())) return false;
        return true;
      });
      setScannedLineup([]);
      setScannedDealerBadge('');
      if (callSelectedPlayers && remainingWaitlistIds.length > 0) {
        const callResults = await Promise.all(
          remainingWaitlistIds.map(wlId =>
            commanderFetch(`/api/commander/waitlist/${wlId}/call`, {
              method: 'POST',
              headers,
              body: JSON.stringify({
                table_number: targetTableNumber,
                expected_status: 'waiting',
              }),
            })
              .then(async r => {
                const j = await r.json().catch(() => ({}));
                return r.ok && j.success !== false;
              })
              .catch(() => false)
          )
        );
        calledCount = callResults.filter(Boolean).length;
        broadcastChange('waitlist');
      }

      broadcastChange('games');
      broadcastChange('tables');

      if (calledCount > 0) {
        setToast({ type: 'success', text: `Table Opened And ${calledCount} Player${calledCount !== 1 ? 's' : ''} Called` });
      }

      finishFloorOperation(venueId, 'open');
      if (callSelectedPlayers && calledCount < remainingWaitlistIds.length) {
        setStep(1);
        setSelectedTable(null);
        setToast({ type: 'error', text: `Table Opened. ${calledCount} Of ${selectedWaitlistIds.length} Calls Were Confirmed. Check The Waitlist Before Calling Again.` });
        await fetchRoomState();
        return;
      }
      const tNum = selectedTable.table_number || selectedTable.number;
      router.push(`/commander/dealer/${tNum}`);
    } catch (err) {
      console.warn(err);
      if (isNetworkInterruptionError(err)) {
        writeRecovery.recordInterrupted({
          actionLabel: `Open Table ${selectedTable?.table_number || selectedTable?.number || ''}`.trim(),
          operationKey: `open:${venueId}:${selectedTable?.id || ''}:${selectedGame?.type || ''}`,
          meta: { kind: 'open', callSelectedPlayers },
        });
      } else {
        setToast({ type: 'error', text: 'Action Failed. Please Check Your Connection And Try Again.' });
      }
    } finally {
      openingRef.current = false;
      setOpening(false);
    }
  };

  return (
    <CommanderLayout title="Open Cash Game" backHref="/commander/dashboard?card=floor">
      <SEOHead
        title="Commander - Open Cash Game"
        description="Open A New Cash Game From Your Venue Catalog And Call Waiting Players."
        noindex={true}
      />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title="Open Cash Game"
          summary="Launch A New Cash Table From Your Venue Game Catalog, Link As Must-Move When Opening A Second Table, And Call Top Interest-List Players In One Tap."
          steps={OPEN_GAME_STEPS}
          status={selectedGame?.name || 'Choose A Cash Game'}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <div className="flex items-center gap-2">
            <SatinButton
              variant="secondary"
              data-testid="open-private-table-booking-btn"
              onClick={() => setShowPrivateBookingModal(true)}
              style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}
            >
              <Bookmark className="w-4 h-4" aria-hidden="true" /> Private Bookings
            </SatinButton>
            <SatinButton
              variant="secondary"
              onClick={() => setShowQuickJump(true)}
              aria-label="Quick Jump Bar"
              style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}
            >
              <Search className="w-4 h-4" aria-hidden="true" /> Quick Jump
            </SatinButton>
            <button
              type="button"
              onClick={() => fetchRoomState()}
              className="w-11 h-11 rounded-lg flex items-center justify-center active:bg-[#132A42]"
              aria-label="Refresh Room Data"
            >
              <RefreshCw className="w-5 h-5 text-[#BDD0E2]" />
            </button>
          </div>
        </PageBar>

        {/* Step Indicator + Back Navigation */}
        <div className="bg-[#0A1829] border-b border-[#445E77]/60 px-4 py-2.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {step > 1 && (
              <SatinButton variant="secondary"
                type="button"
                onClick={() => setStep(s => Math.max(1, s - 1))}
                className="px-3 py-1.5 min-h-[44px] sm:min-h-[36px] rounded-lg text-[#F2F7FF] text-xs font-semibold flex items-center gap-1 hover:bg-[#1B3753]"
              >
                <ChevronLeft className="w-4 h-4" /> Back
              </SatinButton>
            )}
            <span className="text-xs text-[#BDD0E2] font-medium">
              Step {step} Of 3: {step === 1 ? 'Game & Stakes' : step === 2 ? 'Select Table' : 'Confirm & Call Players'}
            </span>
          </div>
          <div className="flex gap-1.5">
            {[1, 2, 3].map(s => (
              <div
                key={s}
                className={`w-2.5 h-2.5 rounded-full ${s <= step ? 'bg-[#1054AE]' : 'bg-[#132A42]'}`}
              />
            ))}
          </div>
        </div>

        <div className="p-4 space-y-5" style={{ maxWidth: 880, margin: '16px auto', fontFamily: 'var(--font-inter), sans-serif' }}>
          <FloorWriteRecoveryBanner
            state={writeRecovery.state}
            onRetry={(st) => {
              writeRecovery.clear();
              if (st?.meta?.kind === 'open') {
                openTable({ callSelectedPlayers: Boolean(st.meta.callSelectedPlayers) });
              } else if (st?.meta?.kind === 'save_preset') {
                handleSavePreset(null, st.meta.payload || null);
              } else {
                fetchRoomState();
              }
            }}
            onDismiss={writeRecovery.dismiss}
          />
          {loadError && (
            <LoadError message={loadError} onRetry={() => fetchRoomState()} />
          )}
          {/* STEP 1: Select Game + Stakes */}
          {!loadError && step === 1 && (
            <>
              <InterestTriggerBanner onGameLaunched={() => fetchRoomState()} />

              {/* Live Player Game-Starter Pools Panel */}
              <SatinPanel
                as="section"
                depth="raised"
                aria-label="Player Game-Starter Pools"
                data-testid="player-game-starter-pools"
                className="rounded-2xl border border-[#445E77] p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Users className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                    <h2 className="text-sm font-bold text-white">Player Game-Starter Pools</h2>
                    <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-[#132A42] border border-[#445E77] text-[#F2F7FF]">
                      {interestPools.length}
                    </span>
                  </div>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => fetchInterestPools()}
                    className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                    Refresh Pools
                  </SatinButton>
                </div>

                {interestPools.length === 0 ? (
                  <p className="text-xs text-[#BDD0E2]">
                    No Active Player Game-Starter Pools Gathering Right Now.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {interestPools.map((pool) => {
                      const chosenTableId = poolTableById[pool.id] ?? (availableTables[0]?.id || '');
                      const isLaunching = launchingPoolId === pool.id;
                      const isReady = pool.status === 'launching' || Number(pool.committed_count || 0) >= Number(pool.target_players || 8);
                      return (
                        <SatinPanel
                          key={pool.id}
                          depth="row"
                          className="p-3.5 rounded-xl flex flex-wrap items-center justify-between gap-3"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-bold text-[#F2F7FF]">
                                {pool.title || `${pool.stakes} ${String(pool.game_type || '').toUpperCase()}`}
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded-full text-xs font-bold ${
                                  isReady
                                    ? 'bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF]'
                                    : 'bg-[#132A42] border border-[#445E77] text-[#BDD0E2]'
                                }`}
                              >
                                {pool.committed_count ?? 0}/{pool.target_players ?? 8} Committed
                              </span>
                              {Number(pool.locked_count || 0) > 0 && (
                                <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-[#1054AE]/20 text-[#F2F7FF]">
                                  {pool.locked_count} Seat Locked
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-[#BDD0E2]">
                              Status: {pool.status === 'launching' ? 'Ready To Launch' : 'Gathering Interest'}
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            {availableTables.length > 0 && (
                              <select
                                aria-label={`Assign Table For ${pool.title || pool.game_type}`}
                                value={chosenTableId}
                                onChange={(e) => setPoolTableById((prev) => ({ ...prev, [pool.id]: e.target.value }))}
                                className="min-h-[44px] rounded-xl border border-[#445E77] bg-[#040D18] px-3 text-xs font-semibold text-[#F2F7FF]"
                              >
                                {availableTables.map((tbl) => {
                                  const tNum = tbl.table_number ?? tbl.number;
                                  return (
                                    <option key={tbl.id} value={tbl.id}>
                                      Table {tNum}
                                    </option>
                                  );
                                })}
                              </select>
                            )}
                            <SatinButton
                              variant="primary"
                              size="sm"
                              disabled={isLaunching}
                              data-testid={`launch-interest-pool-${pool.id}`}
                              onClick={() => handleLaunchInterestPool(pool)}
                              className="min-h-[44px] px-3.5 text-xs font-bold flex items-center gap-1.5"
                            >
                              {isLaunching ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Play className="w-3.5 h-3.5" aria-hidden="true" />}
                              Launch Table
                            </SatinButton>
                          </div>
                        </SatinPanel>
                      );
                    })}
                  </div>
                )}
              </SatinPanel>

              {/* Quick-Open Presets & Recent Games Bar */}
              {(savedPresets.length > 0 || recentGames.length > 0) && (
                <SatinPanel
                  as="section"
                  depth="raised"
                  aria-label="Quick-Open Presets And Recent Games"
                  data-quick-open-presets=""
                  className="rounded-2xl border border-[#445E77] p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Bookmark className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                      <h2 className="text-sm font-bold text-white">Quick-Open Presets &amp; Recent Games</h2>
                    </div>
                    <span className="text-xs font-semibold text-[#F2F7FF]">One-Tap Prefill To Table Selection</span>
                  </div>

                  {savedPresets.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-xs font-semibold uppercase tracking-wider text-[#9FB3C8]">Saved Room Presets</p>
                      <div className="flex flex-wrap gap-2">
                        {savedPresets.map((preset) => (
                          <div key={preset.id} className="inline-flex items-center gap-1">
                            <SatinButton
                              variant="secondary"
                              onClick={() => applyGamePreset(preset)}
                              style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 13, fontWeight: 700, color: '#F2F7FF' }}
                            >
                              <span>{preset.name}</span>
                              <span className="text-xs font-semibold text-[#F2F7FF]">
                                {preset.game_type} {preset.stakes}
                              </span>
                              {(preset.min_buyin || preset.max_buyin) && (
                                <span className="text-xs text-[#BDD0E2]">
                                  ${preset.min_buyin ?? 0}{preset.max_buyin ? `-$${preset.max_buyin}` : '+'}
                                </span>
                              )}
                            </SatinButton>
                            <SatinButton
                              variant="ghost"
                              disabled={deletingPresetId === preset.id}
                              onClick={() => handleDeletePreset(preset.id, preset.name)}
                              aria-label={`Delete Preset ${preset.name}`}
                              style={{ minWidth: 44, minHeight: 44, padding: 0 }}
                            >
                              <Trash2 className="w-4 h-4 text-[#9FB3C8]" aria-hidden="true" />
                            </SatinButton>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {recentGames.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#9FB3C8]">
                        <Clock className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                        Recently Opened Games
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {recentGames.map((recent) => (
                          <SatinChip
                            key={recent.key}
                            onClick={() => applyGamePreset(recent)}
                            style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700 }}
                          >
                            <span>{recent.game_type} {recent.stakes}</span>
                            <span className="text-[#F2F7FF]">{recent.max_players || 9}-Max</span>
                          </SatinChip>
                        ))}
                      </div>
                    </div>
                  )}
                </SatinPanel>
              )}
              {tableSuggestions.length > 0 && (
                <section aria-label="Open Table Suggestions" className="bg-[#0A1829] border border-[#1054AE]/60 rounded-2xl p-4 space-y-2">
                  <h2 className="text-sm font-bold text-[#F2F7FF]">Suggested By The Waitlist</h2>
                  {tableSuggestions.map(row => (
                    <div key={row.key} className="flex items-center justify-between gap-3 flex-wrap">
                      <span className="text-sm font-bold text-white">{row.label}</span>
                      {row.item && (
                        <SatinButton variant="primary"
                          type="button"
                          onClick={() => quickPickInterestList(row.item)}
                          className="min-h-11 px-3 rounded-lg border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-bold"
                        >
                          Choose This Game
                        </SatinButton>
                      )}
                    </div>
                  ))}
                </section>
              )}
              {/* Live Interest Lists Quick-Pick & 1-Tap Threshold Launch Strip */}
              {interestLists.length > 0 && (
                <div className="bg-[#0A1829] border border-[#1054AE]/40 rounded-2xl p-4 space-y-3" data-testid="live-interest-lists-panel">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Users className="w-4 h-4 text-[#F2F7FF]" />
                      <h2 className="text-sm font-bold text-white">Live Interest Lists &amp; 1-Tap Table Launch</h2>
                    </div>
                    <label className="flex items-center gap-1.5 text-xs font-semibold text-[#BDD0E2]">
                      <span>Min Threshold</span>
                      <input
                        type="number"
                        min={2}
                        max={20}
                        aria-label="Interest List Minimum Players"
                        value={interestMinPlayers}
                        onChange={(e) => setInterestMinPlayers(Math.max(2, Math.min(20, Number(e.target.value) || 6)))}
                        className="w-14 min-h-[36px] rounded-lg border border-[#445E77] bg-[#040D18] px-2 text-xs text-[#F2F7FF]"
                      />
                    </label>
                  </div>
                  <div className="space-y-2">
                    {interestLists.map((item) => {
                      const chosenTableId = interestTableByKey[item.key] ?? (availableTables[0]?.id || '');
                      const thresholdMet = item.count >= Math.max(2, Number(interestMinPlayers) || 6);
                      const isLaunchingList = launchingInterestKey === item.key;
                      return (
                        <div
                          key={item.key}
                          className="rounded-xl border border-[#2A4560] bg-[#040D18] p-3 flex flex-wrap items-center justify-between gap-2.5"
                        >
                          <SatinButton
                            variant="secondary"
                            type="button"
                            onClick={() => quickPickInterestList(item)}
                            className="min-h-[44px] px-3.5 py-2.5 rounded-xl border border-[#1054AE]/40 hover:border-[#1054AE] text-left flex items-center gap-2.5 transition-colors"
                          >
                            <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: item.color }} />
                            <span className="text-sm font-bold text-white">{item.type} {item.stakes}</span>
                            <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-[#1054AE]/20 text-[#F2F7FF]">
                              {item.count} Waiting
                            </span>
                          </SatinButton>
                          <div className="flex flex-wrap items-center gap-2">
                            {availableTables.length > 0 && (
                              <select
                                aria-label={`Table For ${item.type} ${item.stakes}`}
                                value={chosenTableId}
                                onChange={(e) => setInterestTableByKey((prev) => ({ ...prev, [item.key]: e.target.value }))}
                                className="min-h-[44px] rounded-xl border border-[#445E77] bg-[#0A1829] px-2.5 text-xs font-semibold text-[#F2F7FF]"
                              >
                                {availableTables.map((tbl) => {
                                  const tNum = tbl.table_number ?? tbl.number;
                                  return (
                                    <option key={tbl.id} value={tbl.id}>
                                      Table {tNum}
                                    </option>
                                  );
                                })}
                              </select>
                            )}
                            <SatinButton
                              variant="primary"
                              size="sm"
                              type="button"
                              disabled={isLaunchingList || !thresholdMet}
                              data-testid={`one-tap-launch-interest-${item.key}`}
                              onClick={() => handleOneTapLaunchInterestList(item)}
                              className="min-h-[44px] px-3.5 text-xs font-bold flex items-center gap-1.5"
                            >
                              {isLaunchingList ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                              {thresholdMet ? '1-Tap Launch From Interest List' : `Need ${Math.max(0, interestMinPlayers - item.count)} More`}
                            </SatinButton>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between">
                <h2 className="text-lg font-bold text-white">Select Game Type</h2>
                {catalog.length > 0 && (
                  <span className="text-xs text-[#F2F7FF] font-medium">From Room Catalog</span>
                )}
              </div>

              {loading ? (
                <div className="py-10 flex justify-center">
                  <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {gameGroups.map(game => {
                    const isSelected = selectedGame?.type === game.type;
                    const waitingTotal = waitlistCountByCode[game.type] || 0;
                    return (
                      <SatinButton variant="secondary"
                        key={game.type}
                        aria-pressed={isSelected}
                        type="button"
                        onClick={() => { setAppliedPresetMeta(null); setSelectedGame(game); setSelectedStakes(game.stakesList?.length === 1 ? game.stakesList[0] : null); setCustomStakes(''); }}
                        className="w-full px-4 py-3.5 rounded-xl text-left flex items-center justify-between gap-3 border-2 transition-colors"
                        style={isSelected
                          ? { borderColor: game.color, backgroundColor: `${game.color}18` }
                          : { borderColor: '#445E77' }}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-3 h-3 rounded-full flex-shrink-0" style={{ backgroundColor: game.color }} />
                          <div className="min-w-0">
                            <p className="text-base font-semibold text-white truncate">{game.name}</p>
                            <p className="text-xs text-[#BDD0E2]">{game.type}</p>
                          </div>
                        </div>
                        {waitingTotal > 0 && (
                          <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/30 flex-shrink-0">
                            {waitingTotal} Waiting
                          </span>
                        )}
                      </SatinButton>
                    );
                  })}
                </div>
              )}

              {selectedGame && (
                <div className="space-y-3 pt-2">
                  <h2 className="text-lg font-bold text-white">Select Stakes</h2>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {(selectedGame.stakesList || []).map(s => {
                      const count = waitlistCountByKey[`${selectedGame.type}|${normalizeStakesKey(s)}`] || 0;
                      const picked = selectedStakes === s;
                      return (
                        <SatinButton variant="primary"
                          key={s}
                          aria-pressed={picked}
                          type="button"
                          onClick={() => { setSelectedStakes(s); setCustomStakes(''); }}
                          className={`py-3 px-3 rounded-xl text-sm font-semibold border transition-colors flex flex-col items-center gap-0.5 ${
                            picked
                              ? 'border-[#1054AE] text-white'
                              : 'border-[#445E77] text-[#F2F7FF] hover:border-[#1054AE]'
                          }`}
                        >
                          <span>{s}</span>
                          {count > 0 && (
                            <span className={`text-xs ${picked ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`}>
                              {count} Waiting
                            </span>
                          )}
                        </SatinButton>
                      );
                    })}
                  </div>
                  <input
                    type="text" aria-label="Custom Stakes"
                    value={customStakes}
                    onChange={e => { setCustomStakes(e.target.value); setSelectedStakes(null); }}
                    placeholder="Custom Stakes (E.g. $5/$10/$25)"
                    className="w-full px-4 py-3 bg-[#132A42] border border-[#5A7590] rounded-xl text-[#F2F7FF] placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE]"
                  />
                </div>
              )}

              {selectedGame && stakes && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <SatinButton variant="primary"
                      type="button"
                      onClick={() => setStep(2)}
                      className="flex-1 py-4 min-h-[52px] rounded-xl text-white text-base font-semibold flex items-center justify-center gap-2 active:bg-[#0A4AA8]"
                    >
                      Choose Table <ChevronRight className="w-5 h-5" />
                    </SatinButton>
                    <SatinButton
                      variant="secondary"
                      onClick={openSavePresetPanel}
                      style={{ minHeight: 52, padding: '0 16px', gap: 6, fontSize: 13, fontWeight: 700, color: '#F2F7FF' }}
                    >
                      <Bookmark className="w-4 h-4" aria-hidden="true" /> Save As Preset
                    </SatinButton>
                  </div>

                  {showSavePresetForm && (
                    <SatinPanel depth="inset" className="rounded-2xl border border-[#445E77] p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-bold text-white">Save Quick-Open Preset</h3>
                        <SatinButton
                          variant="ghost"
                          onClick={() => setShowSavePresetForm(false)}
                          aria-label="Close Save Preset Form"
                          style={{ minWidth: 44, minHeight: 44, padding: 0 }}
                        >
                          <X className="w-4 h-4 text-[#BDD0E2]" aria-hidden="true" />
                        </SatinButton>
                      </div>
                      <form onSubmit={handleSavePreset} className="space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <label className="flex flex-col text-xs font-semibold text-[#BDD0E2] gap-1">
                            Preset Name
                            <input
                              type="text"
                              maxLength={80}
                              required
                              value={presetName}
                              onChange={(e) => setPresetName(e.target.value)}
                              placeholder="Friday Night $2/$5 NLH"
                              className="min-h-11 rounded-xl border border-[#445E77] bg-[#040D18] px-3 text-sm text-white"
                            />
                          </label>
                          <label className="flex flex-col text-xs font-semibold text-[#BDD0E2] gap-1">
                            Max Seats
                            <select
                              value={presetMaxPlayers}
                              onChange={(e) => setPresetMaxPlayers(Number(e.target.value))}
                              className="min-h-11 rounded-xl border border-[#445E77] bg-[#040D18] px-3 text-sm text-white"
                            >
                              {[6, 7, 8, 9, 10].map((n) => (
                                <option key={n} value={n}>{n} Seats</option>
                              ))}
                            </select>
                          </label>
                          <label className="flex flex-col text-xs font-semibold text-[#BDD0E2] gap-1">
                            Min Buy-In (Optional)
                            <input
                              type="number"
                              min="0"
                              value={presetMinBuyin}
                              onChange={(e) => setPresetMinBuyin(e.target.value)}
                              placeholder="100"
                              className="min-h-11 rounded-xl border border-[#445E77] bg-[#040D18] px-3 text-sm text-white"
                            />
                          </label>
                          <label className="flex flex-col text-xs font-semibold text-[#BDD0E2] gap-1">
                            Max Buy-In (Optional)
                            <input
                              type="number"
                              min="0"
                              value={presetMaxBuyin}
                              onChange={(e) => setPresetMaxBuyin(e.target.value)}
                              placeholder="500"
                              className="min-h-11 rounded-xl border border-[#445E77] bg-[#040D18] px-3 text-sm text-white"
                            />
                          </label>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <SatinChip
                            selected={presetMustMove}
                            onClick={() => setPresetMustMove((v) => !v)}
                            style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700 }}
                          >
                            {presetMustMove ? 'Must-Move Default On' : 'Must-Move Default Off'}
                          </SatinChip>
                          <div className="flex items-center gap-2">
                            <SatinButton
                              variant="secondary"
                              onClick={() => setShowSavePresetForm(false)}
                              style={{ minHeight: 44, padding: '0 14px', fontSize: 13, fontWeight: 600 }}
                            >
                              Cancel
                            </SatinButton>
                            <SatinButton
                              type="submit"
                              variant="primary"
                              disabled={savingPreset}
                              style={{ minHeight: 44, padding: '0 18px', fontSize: 13, fontWeight: 700 }}
                            >
                              {savingPreset ? 'Saving...' : 'Save Preset'}
                            </SatinButton>
                          </div>
                        </div>
                      </form>
                    </SatinPanel>
                  )}
                </div>
              )}
            </>
          )}

          {/* STEP 2: Select Available Cash Table */}
          {!loadError && step === 2 && (
            <>
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-bold text-white">
                  Select Table For {selectedGame?.name} {stakes}
                </h2>
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="text-xs font-semibold text-[#F2F7FF]"
                >
                  Change Game
                </button>
              </div>

              {openedFromWaitlist && (
                <SatinPanel depth="inset" className="rounded-xl border border-[#1054AE]/60 px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#F2F7FF]">
                    Opened From Waitlist: {matchingWaitlist.length} {matchingWaitlist.length === 1 ? 'Player' : 'Players'} Waiting - Pick A Table To Review &amp; Auto-Notify
                  </span>
                </SatinPanel>
              )}

              {availableTables.length === 0 ? (
                <div className="bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl p-5 text-center space-y-2">
                  <AlertTriangle className="w-8 h-8 text-[#F2F7FF] mx-auto" />
                  <p className="text-[#F2F7FF] font-semibold">No Available Cash Tables</p>
                  <p className="text-xs text-[#BDD0E2]">
                    {allTables.length ? 'Check The Table Statuses Below.' : 'Add A Table In Tables To Open A Game.'}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {availableTables.map(t => {
                    const tNum = t.table_number || t.number;
                    const isSelected = selectedTable?.id === t.id;
                    return (
                      <SatinButton variant="primary"
                        key={t.id || tNum}
                        type="button"
                        onClick={() => setSelectedTable(t)}
                        className={`w-full px-4 py-4 rounded-xl text-left flex items-center justify-between border-2 transition-colors ${
                          isSelected
                            ? 'border-[#1054AE]'
                            : 'border-[#445E77] hover:border-[#1054AE]'
                        }`}
                      >
                        <div>
                          <p className="text-lg font-bold text-white">Table {tNum}</p>
                          <p className="text-xs text-[#BDD0E2]">
                            {t.table_name && t.table_name !== `Table ${tNum}` ? `${t.table_name} · ` : ''}
                            {resolveTableSeatCount(t, 9)} Seats
                          </p>
                        </div>
                        {isSelected && <Check className="w-6 h-6 text-[#F2F7FF]" />}
                      </SatinButton>
                    );
                  })}
                </div>
              )}

              {unavailableReasons.size > 0 && <section aria-labelledby="open-game-unavailable-heading" className="space-y-2">
                <h3 id="open-game-unavailable-heading" className="pt-2 text-sm font-semibold text-[#BDD0E2]">Unavailable Tables ({unavailableReasons.size})</h3>
                <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">{allTables.filter(t => unavailableReasons.has(t.id))
                  .sort((a, b) => (a.table_number || a.number || 0) - (b.table_number || b.number || 0)).map(t =>
                  <li key={t.id} data-unavailable-table="" className="flex min-w-0 items-center justify-between gap-3 rounded-xl border border-[#2A4560] bg-[#0A1829]/60 px-4 py-3">
                    <span className="shrink-0 text-base font-bold text-[#BDD0E2]">Table {t.table_number || t.number}</span>
                    <span className="min-w-0 text-right text-xs font-semibold text-[#9FB3C8]">{unavailableReasons.get(t.id)}</span>
                  </li>)}</ul>
              </section>}
              {!selectedTable && availableTables.length > 0 && <p className="text-sm">Select A Table To Review The Game.</p>}
              <div className="flex gap-3 pt-2">
                <SatinButton variant="secondary"
                  type="button"
                  onClick={() => setStep(1)}
                  className="px-5 py-4 min-h-[52px] rounded-xl text-[#F2F7FF] font-semibold flex items-center gap-1.5"
                >
                  <ChevronLeft className="w-5 h-5" /> Back
                </SatinButton>
                <SatinButton variant="primary"
                  type="button"
                  disabled={!selectedTable}
                  onClick={reviewGame}
                  className="flex-1 py-4 min-h-[52px] rounded-xl text-white text-base font-semibold flex items-center justify-center gap-2 active:bg-[#0A4AA8] disabled:opacity-40"
                >
                  Review & Confirm <ChevronRight className="w-5 h-5" />
                </SatinButton>
              </div>
            </>
          )}

          {/* STEP 3: Confirm + Must-Move Auto-Link + Call Top Players */}
          {!loadError && step === 3 && (
            <>
              <h2 className="text-lg font-bold text-white">Confirm & Open Table</h2>

              {/* Summary Card */}
              <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-[#BDD0E2]">Game</span>
                  <span className="text-base font-bold text-white">{selectedGame?.name} ({selectedGame?.type})</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-[#BDD0E2]">Stakes</span>
                  <span className="text-base font-bold text-[#F2F7FF]">{stakes}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-[#BDD0E2]">Table</span>
                  <span className="text-base font-bold text-white">Table {selectedTable?.table_number || selectedTable?.number}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-[#BDD0E2]">Max Seats</span>
                  <span className="text-base font-bold text-white">{gameSeatLimit}</span>
                </div>
              </div>

              {/* Must-Move Auto-Link Toggle when opening 2nd+ table of same game */}
              {matchingActiveGames.length > 0 && (
                <div className="bg-[#0A1829] border border-[#1054AE]/40 rounded-2xl p-4 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <Link2 className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                      <div>
                        <p className="text-sm font-bold text-white">Must-Move Auto-Link</p>
                        <p className="text-xs text-[#BDD0E2]">
                          {matchingActiveGames.length} Active {selectedGame?.type} {stakes} Table{matchingActiveGames.length !== 1 ? 's' : ''} Already Running
                        </p>
                      </div>
                    </div>
                    <SatinButton variant={linkMustMove ? 'primary' : 'secondary'}
                      type="button"
                      onClick={() => setLinkMustMove(v => !v)}
                      className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-colors ${
                        linkMustMove
                          ? 'border-[#1054AE] text-[#F2F7FF]'
                          : 'border-[#445E77] text-[#BDD0E2]'
                      }`}
                    >
                      {linkMustMove ? 'Linked' : 'Off'}
                    </SatinButton>
                  </div>

                  {linkMustMove && (
                    <div>
                      <label className="text-xs text-[#BDD0E2] block mb-1">Feed Main Table</label>
                      <select
                        value={parentGameId}
                        onChange={e => setParentGameId(e.target.value)}
                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white"
                      >
                        {matchingActiveGames.map(g => (
                          <option key={g.id} value={g.id}>
                            Table {g.table_number} ({g.current_players || 0}/{g.max_players || 9} Players)
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}

              {/* Waitlist / Interest List Players with Single Auto-Notify Switch & Adjustable Count */}
              <div className="bg-[#0A1829] border border-[#1054AE]/40 rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-bold text-[#F2F7FF]">
                      {matchingWaitlist.length} Player{matchingWaitlist.length !== 1 ? 's' : ''} Waiting For {selectedGame?.type} {showAnyStakes ? '(All Stakes)' : stakes}
                    </p>
                    <p className="text-xs text-[#BDD0E2]">
                      Auto-Notify Top Waiting Players Immediately After Opening (SMS Failures Never Block Opening)
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <SatinButton
                      role="switch"
                      aria-checked={notifyOnOpen}
                      variant={notifyOnOpen ? 'primary' : 'secondary'}
                      onClick={handleToggleNotifyOnOpen}
                      style={{ minHeight: 44, padding: '0 14px', gap: 6, fontSize: 12, fontWeight: 700 }}
                    >
                      <PhoneCall className="w-4 h-4" aria-hidden="true" />
                      Notify Top {notifyTopCount} Waitlist Players On Open: {notifyOnOpen ? 'On' : 'Off'}
                    </SatinButton>
                    <label className="flex items-center gap-1.5 text-xs font-semibold text-[#BDD0E2]">
                      <span>Count</span>
                      <select
                        aria-label="Number Of Waitlist Players To Notify"
                        value={notifyTopCount}
                        onChange={(e) => handleNotifyTopCountChange(Number(e.target.value))}
                        className="min-h-11 rounded-xl border border-[#445E77] bg-[#040D18] px-2.5 text-sm text-white"
                      >
                        {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                          <option key={n} value={n}>{n}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-[#9FB3C8]">
                    {notifyOnOpen
                      ? `${selectedWaitlistIds.length} Of ${matchingWaitlist.length} Selected For Auto-Notification`
                      : 'Auto-Notification Turned Off - Table Will Open Without Calling Players'}
                  </span>
                  <div className="flex items-center gap-2">
                    <SatinButton variant="secondary"
                      type="button"
                      onClick={() => setShowAnyStakes(v => !v)}
                      className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-[#F2F7FF]"
                    >
                      {showAnyStakes ? 'Exact Stakes Only' : 'Show All Stakes'}
                    </SatinButton>
                    {matchingWaitlist.length > 0 && (
                      <SatinButton variant="secondary"
                        type="button"
                        onClick={() => {
                          setSelectedWaitlistIds(prev => {
                            if (prev.length > 0) {
                              setNotifyOnOpen(false);
                              return [];
                            }
                            setNotifyOnOpen(true);
                            return matchingWaitlist.slice(0, notifyTopCount).map(p => p.id).filter(Boolean);
                          });
                        }}
                        className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-[#BDD0E2]"
                      >
                        {selectedWaitlistIds.length > 0 ? 'Clear' : 'Select Top'}
                      </SatinButton>
                    )}
                  </div>
                </div>

                {matchingWaitlist.length === 0 ? (
                  <p className="text-xs text-[#93A9C0]">No Players Currently Waiting For This Exact Game And Stakes.</p>
                ) : (
                  <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                    {matchingWaitlist.slice(0, 15).map((p, i) => {
                      const checked = selectedWaitlistIds.includes(p.id);
                      return (
                        <SatinButton variant={checked ? 'primary' : 'secondary'}
                          key={p.id || i}
                          type="button"
                          disabled={!checked && selectedWaitlistIds.length >= notifySelectionLimit}
                          onClick={() => p.id && toggleWaitlistPlayer(p.id)}
                          className={`w-full px-3 py-2.5 rounded-xl border flex items-center justify-between gap-2 text-left transition-colors ${
                            checked
                              ? 'border-[#1054AE]/50'
                              : 'border-[#445E77]/40'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            {checked
                              ? <CheckSquare className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                              : <Square className="w-4 h-4 text-[#93A9C0] flex-shrink-0" />}
                            <span className="text-xs text-[#93A9C0] w-5">{i + 1}.</span>
                            <span className="text-sm font-medium text-white truncate">
                              {p.player_name || p.name || 'Player'}
                            </span>
                          </div>
                          <span className="text-xs text-[#BDD0E2] flex-shrink-0">{p.stakes || stakes}</span>
                        </SatinButton>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Scanned QR Opening Lineup & Dealer Badge Strip */}
              {(scannedLineup.length > 0 || scannedDealerBadge) && (
                <div
                  data-testid="open-game-qr-lineup-card"
                  className="bg-[#0A1829] border border-[#1054AE] rounded-2xl p-4 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5">
                      <QrCode className="w-4 h-4 text-[#F2F7FF]" />
                      <span>QR Opening Lineup ({scannedLineup.length}/9 Seated Automatically On Open)</span>
                    </p>
                    <SatinButton
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => { setScannedLineup([]); setScannedDealerBadge(''); }}
                      className="text-xs"
                    >
                      Clear Lineup
                    </SatinButton>
                  </div>
                  {scannedDealerBadge && (
                    <div className="flex items-center gap-2 text-xs text-[#BDD0E2]">
                      <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" />
                      <span>Opening Dealer Badge Ready: <strong className="text-[#F2F7FF] font-mono">{scannedDealerBadge}</strong></span>
                    </div>
                  )}
                  {scannedLineup.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {scannedLineup.map((lp, idx) => (
                        <span
                          key={lp.id}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#132A42] border border-[#2A4560] text-xs font-semibold text-[#F2F7FF]"
                        >
                          <span>Seat {idx + 1}: {lp.name}</span>
                          <button
                            type="button"
                            aria-label={`Remove ${lp.name}`}
                            onClick={() => setScannedLineup((prev) => prev.filter((x) => x.id !== lp.id))}
                            className="text-[#BDD0E2] hover:text-white"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Action Buttons */}
              <div className="space-y-2.5 pt-1">
                {notifyOnOpen && selectedWaitlistIds.length > 0 && (
                  <SatinButton variant="primary"
                    type="button"
                    onClick={() => openTable({ callSelectedPlayers: true })}
                    disabled={opening}
                    className="w-full py-4 min-h-[56px] rounded-2xl text-white text-lg font-bold flex items-center justify-center gap-2.5 active:bg-[#22558D] disabled:opacity-50"
                  >
                    {opening ? <Loader2 className="w-5 h-5 animate-spin" /> : <PhoneCall className="w-5 h-5" />}
                    Open Game &amp; Call Top {selectedWaitlistIds.length} Player{selectedWaitlistIds.length !== 1 ? 's' : ''}
                  </SatinButton>
                )}

                <div className="flex gap-3">
                  <SatinButton variant="secondary"
                    type="button"
                    onClick={() => setStep(2)}
                    disabled={opening}
                    className="px-5 py-4 min-h-[52px] rounded-xl text-[#F2F7FF] font-semibold flex items-center gap-1.5"
                  >
                    <ChevronLeft className="w-5 h-5" /> Back
                  </SatinButton>
                  <SatinButton variant="primary"
                    type="button"
                    onClick={() => openTable({ callSelectedPlayers: false })}
                    disabled={opening}
                    className={`flex-1 py-4 min-h-[52px] rounded-xl text-white text-base font-semibold flex items-center justify-center gap-2 disabled:opacity-50 ${
                      selectedWaitlistIds.length > 0
                        ? 'active:bg-[#0A4AA8]'
                        : 'active:bg-[#22558D]'
                    }`}
                  >
                    {opening ? <Loader2 className="w-5 h-5 animate-spin" /> : <Play className="w-5 h-5" />}
                    {selectedWaitlistIds.length > 0 ? 'Open Table Only' : 'Open Table'}
                  </SatinButton>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      <FloorQuickJumpBar
        open={showQuickJump}
        onOpenChange={setShowQuickJump}
        tables={allTables}
      />

      {showPrivateBookingModal && (
        <PrivateTableBookingModal
          venueId={venueId}
          tables={allTables}
          selectedTable={selectedTable}
          onClose={() => setShowPrivateBookingModal(false)}
          onToast={(t) => setToast(t)}
          onBookingChange={() => {
            fetchRoomState();
            broadcastChange('tables');
          }}
        />
      )}

      {/* Fixed Toast */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl shadow-2xl flex items-center gap-2.5 max-w-sm border ${
            toast.type === 'success'
              ? 'bg-[#0A1829] border-[#1054AE] text-[#F2F7FF]'
              : 'bg-[#0A1829] border-[#EF4444] text-[#EF4444]'
          }`}
        >
          {toast.type === 'success'
            ? <Check className="w-4 h-4 flex-shrink-0" />
            : <AlertTriangle className="w-4 h-4 flex-shrink-0" />}
          <span className="text-xs font-semibold text-[#F2F7FF] flex-1">{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss Notification"
            className="p-1 rounded hover:bg-[#132A42] text-[#BDD0E2]"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </CommanderLayout>
  );
}
