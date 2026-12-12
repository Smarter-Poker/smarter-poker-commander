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
  Users, Link2, PhoneCall, CheckSquare, Square, RefreshCw, X,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import FloorDataStatus from '../../src/components/commander/shared/FloorDataStatus';
import useLastGoodData from '../../src/lib/commander/useLastGoodData';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession, getVenueId } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { floorOperationKey, finishFloorOperation } from '../../src/lib/commander/floorOperationKey';
import { normalizeSdColor } from '../../src/lib/commander/sdPalette';
import { apiData, asArray, apiError } from '../../src/lib/commander/apiShape';

const InterestTriggerBanner = dynamic(
  () => import('../../src/components/commander/games/InterestTriggerBanner'),
  { ssr: false }
);

const FALLBACK_GAME_TYPES = [
  { type: 'NLH', name: "No Limit Hold'em", color: '#1981EC', stakesList: ['$1/$2', '$1/$3', '$2/$5', '$5/$10', '$10/$25'] },
  { type: 'PLO', name: 'Pot Limit Omaha', color: '#5AA9FF', stakesList: ['$1/$2', '$2/$5', '$5/$10', '$5/$25'] },
  { type: 'PLO8', name: 'Omaha Hi-Lo', color: '#EF4444', stakesList: ['$2/$4', '$4/$8', '$5/$10'] },
  { type: 'PLO5', name: '5-Card PLO', color: '#5AA9FF', stakesList: ['$1/$2', '$2/$5', '$5/$10'] },
  { type: 'LHE', name: "Limit Hold'em", color: '#38BDF8', stakesList: ['$3/$6', '$4/$8', '$8/$16', '$20/$40'] },
  { type: 'MIXED', name: 'Mixed Game', color: '#22D3EE', stakesList: ['$2/$4', '$4/$8', '$10/$20'] },
  { type: 'STUD', name: '7-Card Stud', color: '#86DAFF', stakesList: ['$1/$3', '$2/$4', '$3/$6'] },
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

  // Step 3 Waitlist selection state
  const [selectedWaitlistIds, setSelectedWaitlistIds] = useState([]);
  const [showAnyStakes, setShowAnyStakes] = useState(false);

  const openingRef = useRef(false);
  const [opening, setOpening] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const lastGood = useLastGoodData();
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
        if (lastGood.fail()) return;
        setLoadError(apiError(responses[failed], bodies[failed], labels[failed]));
        return;
      }
      const [cat, tab, wl, games] = bodies.map(body => body.data);
      setCatalog(asArray(cat).map(gt => ({ ...gt, color: normalizeSdColor(gt.color, '#1981EC') })));
      setAllTables(Array.isArray(tab) ? tab : asArray(tab.tables));
      setAllWaitlist((Array.isArray(wl) ? wl : asArray(wl.entries || wl.waitlist)).filter(w => w?.status === 'waiting'));
      setActiveGames((Array.isArray(games) ? games : asArray(games.games)).filter(g => ['waiting', 'running', 'active', 'breaking'].includes(g?.status)));
      setLoadError(null);
      lastGood.succeed();
    } catch (err) {
      if (read === roomRead.current && !fetchOpts.signal?.aborted && err?.name !== 'AbortError') {
        console.warn(err);
        if (lastGood.fail()) return;
        setLoadError('Could Not Load Room Tables');
      }
    } finally {
      if (read === roomRead.current && !fetchOpts.signal?.aborted) setLoading(false);
    }
  }, [venueId, lastGood]);

  useEffect(() => {
    const controller = new AbortController();
    fetchRoomState(controller.signal);
    return () => controller.abort();
  }, [fetchRoomState]);

  useCommanderSync(venueId, () => fetchRoomState(), { entities: ['games', 'tables', 'waitlist'] });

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
          color: normalizeSdColor(catMatch?.color || fbMatch?.color, '#1981EC'),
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
            color: normalizeSdColor(gt.color, '#1981EC'),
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

  const matchedCatalogEntry = selectedGame && catalog.find(c =>
    normalizeCode(c.short_code) === normalizeCode(selectedGame.type) && normalizeStakesKey(c.stakes) === normalizeStakesKey(stakes));
  const gameSeatLimit = Math.min(10, selectedTable?.max_seats || selectedTable?.seats || 9,
    matchedCatalogEntry?.max_players || selectedGame?.max_players || 10);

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
    setLinkMustMove(Boolean(parent));
    setSelectedWaitlistIds(matchingWaitlist.slice(0, gameSeatLimit).map(player => player.id).filter(Boolean));
    setStep(3);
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
    setSelectedWaitlistIds(prev => {
      const kept = prev.filter(id => eligible.has(id)).slice(0, gameSeatLimit);
      return kept.length === prev.length ? prev : kept;
    });
  }, [step, loadError, opening, availableTables, selectedTable, parentGameId, matchingActiveGames, matchingWaitlist, gameSeatLimit]);

  const toggleWaitlistPlayer = (id) => {
    setSelectedWaitlistIds(prev => prev.includes(id) ? prev.filter(selected => selected !== id) :
      (prev.length < gameSeatLimit ? [...prev, id] : prev));
  };

  const quickPickInterestList = (item) => {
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

  // A game and stakes whose waitlist reached the room threshold: suggest another table (staff confirm).
  const tableSuggestions = useMemo(() => openTableSuggestions({ waitlist: allWaitlist, games: activeGames })
    .map(row => ({ ...row, item: interestLists.find(item => demandKey(item.type, item.stakes) === row.key) || null })),
  [allWaitlist, activeGames, interestLists]);

  // Arriving from a Tables/Advisor suggestion (?game_type=&stakes=&must_move=1) picks that game once; staff still choose the table and confirm.
  const suggestedLink = useRef(null);
  useEffect(() => {
    const { game_type: linkGame, stakes: linkStakes, must_move: linkMm } = router.query || {};
    if (typeof linkGame !== 'string' || loading || suggestedLink.current) return;
    suggestedLink.current = true;
    if (linkMm === '1' || linkMm === 'true') setLinkMustMove(true);
    const item = interestLists.find(i => demandKey(i.type, i.stakes) === demandKey(linkGame, linkStakes));
    if (item) {
      quickPickInterestList(item);
      return;
    }
    const code = normalizeCode(linkGame);
    const grp = gameGroups.find(g => g.type === code) || { type: code, name: code, color: '#1981EC', stakesList: linkStakes ? [String(linkStakes)] : [] };
    setSelectedGame(grp);
    if (typeof linkStakes === 'string' && linkStakes.trim()) {
      const match = (grp.stakesList || []).find(st => normalizeStakesKey(st) === normalizeStakesKey(linkStakes));
      if (match) { setSelectedStakes(match); setCustomStakes(''); }
      else { setSelectedStakes(''); setCustomStakes(linkStakes.trim()); }
      setStep(2);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router.query, loading, interestLists, gameGroups]);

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
          min_buyin: matchedCatalogEntry?.min_buyin || selectedGame.min_buyin || null,
          max_buyin: matchedCatalogEntry?.max_buyin || selectedGame.max_buyin || null,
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
      if (callSelectedPlayers && selectedWaitlistIds.length > 0) {
        const callResults = await Promise.all(
          selectedWaitlistIds.map(wlId =>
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
      if (callSelectedPlayers && calledCount < selectedWaitlistIds.length) {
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
      setToast({ type: 'error', text: 'Action Failed. Please Check Your Connection And Try Again.' });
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
          <button
            type="button"
            onClick={() => fetchRoomState()}
            className="w-11 h-11 rounded-lg flex items-center justify-center active:bg-[#132A42]"
            aria-label="Refresh Room Data"
          >
            <RefreshCw className="w-5 h-5 text-[#BDD0E2]" />
          </button>
        </PageBar>

        {/* Step Indicator + Back Navigation */}
        <div className="bg-[#0A1829] border-b border-[#445E77]/60 px-4 py-2.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {step > 1 && (
              <button
                type="button"
                onClick={() => setStep(s => Math.max(1, s - 1))}
                className="px-3 py-1.5 min-h-[36px] rounded-lg bg-[#132A42] text-[#86DAFF] text-xs font-semibold flex items-center gap-1 hover:bg-[#1B3753]"
              >
                <ChevronLeft className="w-4 h-4" /> Back
              </button>
            )}
            <span className="text-xs text-[#BDD0E2] font-medium">
              Step {step} Of 3: {step === 1 ? 'Game & Stakes' : step === 2 ? 'Select Table' : 'Confirm & Call Players'}
            </span>
          </div>
          <div className="flex gap-1.5">
            {[1, 2, 3].map(s => (
              <div
                key={s}
                className={`w-2.5 h-2.5 rounded-full ${s <= step ? 'bg-[#1981EC]' : 'bg-[#132A42]'}`}
              />
            ))}
          </div>
        </div>

        <div className="p-4 space-y-5" style={{ maxWidth: 880, margin: '16px auto', fontFamily: 'var(--font-inter), sans-serif' }}>
          <FloorDataStatus lastGood={lastGood} onRetry={() => fetchRoomState()} />
          {loadError && (
            <LoadError message={loadError} onRetry={() => fetchRoomState()} />
          )}
          {/* STEP 1: Select Game + Stakes */}
          {!loadError && step === 1 && (
            <>
              <InterestTriggerBanner onGameLaunched={() => fetchRoomState()} />
              {tableSuggestions.length > 0 && (
                <section aria-label="Open Table Suggestions" className="bg-[#0A1829] border border-[#22D3EE]/60 rounded-2xl p-4 space-y-2">
                  <h2 className="text-sm font-bold text-[#22D3EE]">Suggested By The Waitlist</h2>
                  {tableSuggestions.map(row => (
                    <div key={row.key} className="flex items-center justify-between gap-3 flex-wrap">
                      <span className="text-sm font-bold text-white">{row.label}</span>
                      {row.item && (
                        <button
                          type="button"
                          onClick={() => quickPickInterestList(row.item)}
                          className="min-h-11 px-3 rounded-lg bg-[#132A42] border border-[#5AA9FF]/40 text-[#86DAFF] text-xs font-bold"
                        >
                          Choose This Game
                        </button>
                      )}
                    </div>
                  ))}
                </section>
              )}
              {/* Live Interest Lists Quick-Pick Strip */}
              {interestLists.length > 0 && (
                <div className="bg-[#0A1829] border border-[#5AA9FF]/40 rounded-2xl p-4 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Users className="w-4 h-4 text-[#5AA9FF]" />
                      <h2 className="text-sm font-bold text-white">Live Interest Lists & Waitlists</h2>
                    </div>
                    <span className="text-xs text-[#5AA9FF] font-semibold">Tap To Open</span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {interestLists.map(item => (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => quickPickInterestList(item)}
                        className="px-3.5 py-2.5 rounded-xl bg-[#132A42] border border-[#5AA9FF]/40 hover:border-[#5AA9FF] text-left flex items-center gap-2.5 transition-colors"
                      >
                        <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: item.color }} />
                        <span className="text-sm font-bold text-white">{item.type} {item.stakes}</span>
                        <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-[#5AA9FF]/20 text-[#5AA9FF]">
                          {item.count} Waiting
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between">
                <h2 className="text-lg font-bold text-white">Select Game Type</h2>
                {catalog.length > 0 && (
                  <span className="text-xs text-[#86DAFF] font-medium">From Room Catalog</span>
                )}
              </div>

              {loading ? (
                <div className="py-10 flex justify-center">
                  <Loader2 className="w-8 h-8 text-[#86DAFF] animate-spin" />
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {gameGroups.map(game => {
                    const isSelected = selectedGame?.type === game.type;
                    const waitingTotal = waitlistCountByCode[game.type] || 0;
                    return (
                      <button
                        key={game.type}
                        aria-pressed={isSelected}
                        type="button"
                        onClick={() => { setSelectedGame(game); setSelectedStakes(game.stakesList?.length === 1 ? game.stakesList[0] : null); setCustomStakes(''); }}
                        className="w-full px-4 py-3.5 rounded-xl text-left flex items-center justify-between gap-3 border-2 transition-colors bg-[#0A1829]"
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
                          <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-[#5AA9FF]/15 text-[#5AA9FF] border border-[#5AA9FF]/30 flex-shrink-0">
                            {waitingTotal} Waiting
                          </span>
                        )}
                      </button>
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
                        <button
                          key={s}
                          aria-pressed={picked}
                          type="button"
                          onClick={() => { setSelectedStakes(s); setCustomStakes(''); }}
                          className={`py-3 px-3 rounded-xl text-sm font-semibold border transition-colors flex flex-col items-center gap-0.5 ${
                            picked
                              ? 'bg-[#0C55C0] border-[#86DAFF] text-white'
                              : 'bg-[#132A42] border-[#445E77] text-[#F2F7FF] hover:border-[#86DAFF]'
                          }`}
                        >
                          <span>{s}</span>
                          {count > 0 && (
                            <span className={`text-xs ${picked ? 'text-[#86DAFF]' : 'text-[#5AA9FF]'}`}>
                              {count} Waiting
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  <input
                    type="text" aria-label="Custom Stakes"
                    value={customStakes}
                    onChange={e => { setCustomStakes(e.target.value); setSelectedStakes(null); }}
                    placeholder="Custom Stakes (E.g. $5/$10/$25)"
                    className="w-full px-4 py-3 bg-[#132A42] border border-[#5A7590] rounded-xl text-[#F2F7FF] placeholder-[#93A9C0] focus:outline-none focus:border-[#1981EC]"
                  />
                </div>
              )}

              {selectedGame && stakes && (
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="w-full py-4 min-h-[52px] rounded-xl bg-[#0C55C0] text-white text-base font-semibold flex items-center justify-center gap-2 active:bg-[#0A4AA8]"
                >
                  Choose Table <ChevronRight className="w-5 h-5" />
                </button>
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
                  className="text-xs font-semibold text-[#86DAFF]"
                >
                  Change Game
                </button>
              </div>

              {availableTables.length === 0 ? (
                <div className="bg-[#22D3EE]/10 border border-[#22D3EE]/30 rounded-xl p-5 text-center space-y-2">
                  <AlertTriangle className="w-8 h-8 text-[#22D3EE] mx-auto" />
                  <p className="text-[#22D3EE] font-semibold">No Available Cash Tables</p>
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
                      <button
                        key={t.id || tNum}
                        type="button"
                        onClick={() => setSelectedTable(t)}
                        className={`w-full px-4 py-4 rounded-xl text-left flex items-center justify-between border-2 transition-colors ${
                          isSelected
                            ? 'border-[#1981EC] bg-[#0C55C0]/15'
                            : 'border-[#445E77] bg-[#0A1829] hover:border-[#86DAFF]'
                        }`}
                      >
                        <div>
                          <p className="text-lg font-bold text-white">Table {tNum}</p>
                          <p className="text-xs text-[#BDD0E2]">
                            {t.table_name && t.table_name !== `Table ${tNum}` ? `${t.table_name} · ` : ''}
                            {t.max_seats || t.seats || 9} Seats
                          </p>
                        </div>
                        {isSelected && <Check className="w-6 h-6 text-[#86DAFF]" />}
                      </button>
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
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="px-5 py-4 min-h-[52px] rounded-xl bg-[#132A42] text-[#F2F7FF] font-semibold flex items-center gap-1.5"
                >
                  <ChevronLeft className="w-5 h-5" /> Back
                </button>
                <button
                  type="button"
                  disabled={!selectedTable}
                  onClick={reviewGame}
                  className="flex-1 py-4 min-h-[52px] rounded-xl bg-[#0C55C0] text-white text-base font-semibold flex items-center justify-center gap-2 active:bg-[#0A4AA8] disabled:opacity-40"
                >
                  Review & Confirm <ChevronRight className="w-5 h-5" />
                </button>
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
                  <span className="text-base font-bold text-[#5AA9FF]">{stakes}</span>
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
                <div className="bg-[#0A1829] border border-[#22D3EE]/40 rounded-2xl p-4 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <Link2 className="w-5 h-5 text-[#22D3EE] flex-shrink-0" />
                      <div>
                        <p className="text-sm font-bold text-white">Must-Move Auto-Link</p>
                        <p className="text-xs text-[#BDD0E2]">
                          {matchingActiveGames.length} Active {selectedGame?.type} {stakes} Table{matchingActiveGames.length !== 1 ? 's' : ''} Already Running
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setLinkMustMove(v => !v)}
                      className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-colors ${
                        linkMustMove
                          ? 'bg-[#22D3EE]/20 border-[#22D3EE] text-[#22D3EE]'
                          : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'
                      }`}
                    >
                      {linkMustMove ? 'Linked' : 'Off'}
                    </button>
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

              {/* Waitlist / Interest List Players with One-Tap Call Selection */}
              <div className="bg-[#0A1829] border border-[#5AA9FF]/40 rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-bold text-[#5AA9FF]">
                      {matchingWaitlist.length} Player{matchingWaitlist.length !== 1 ? 's' : ''} Waiting For {selectedGame?.type} {showAnyStakes ? '(All Stakes)' : stakes}
                    </p>
                    <p className="text-xs text-[#BDD0E2]">
                      Select Up To {gameSeatLimit} Players To Call When The Table Opens
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowAnyStakes(v => !v)}
                      className="px-2.5 py-1.5 rounded-lg bg-[#132A42] text-xs font-semibold text-[#86DAFF]"
                    >
                      {showAnyStakes ? 'Exact Stakes Only' : 'Show All Stakes'}
                    </button>
                    {matchingWaitlist.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedWaitlistIds(prev =>
                            prev.length > 0 ? [] : matchingWaitlist.slice(0, gameSeatLimit).map(p => p.id).filter(Boolean)
                          );
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-[#132A42] text-xs font-semibold text-[#BDD0E2]"
                      >
                        {selectedWaitlistIds.length > 0 ? 'Clear' : 'Select Top'}
                      </button>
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
                        <button
                          key={p.id || i}
                          type="button"
                          disabled={!checked && selectedWaitlistIds.length >= gameSeatLimit}
                          onClick={() => p.id && toggleWaitlistPlayer(p.id)}
                          className={`w-full px-3 py-2.5 rounded-xl border flex items-center justify-between gap-2 text-left transition-colors ${
                            checked
                              ? 'bg-[#5AA9FF]/15 border-[#5AA9FF]/50'
                              : 'bg-[#132A42]/40 border-[#445E77]/40'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            {checked
                              ? <CheckSquare className="w-4 h-4 text-[#5AA9FF] flex-shrink-0" />
                              : <Square className="w-4 h-4 text-[#93A9C0] flex-shrink-0" />}
                            <span className="text-xs text-[#93A9C0] w-5">{i + 1}.</span>
                            <span className="text-sm font-medium text-white truncate">
                              {p.player_name || p.name || 'Player'}
                            </span>
                          </div>
                          <span className="text-xs text-[#BDD0E2] flex-shrink-0">{p.stakes || stakes}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Action Buttons */}
              <div className="space-y-2.5 pt-1">
                {selectedWaitlistIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => openTable({ callSelectedPlayers: true })}
                    disabled={opening}
                    className="w-full py-4 min-h-[56px] rounded-2xl bg-[#0C55C0] text-white text-lg font-bold flex items-center justify-center gap-2.5 active:bg-[#22558D] disabled:opacity-50"
                  >
                    {opening ? <Loader2 className="w-5 h-5 animate-spin" /> : <PhoneCall className="w-5 h-5" />}
                    Open Game & Call Top {selectedWaitlistIds.length} Player{selectedWaitlistIds.length !== 1 ? 's' : ''}
                  </button>
                )}

                <div className="flex gap-3">
                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    disabled={opening}
                    className="px-5 py-4 min-h-[52px] rounded-xl bg-[#132A42] text-[#F2F7FF] font-semibold flex items-center gap-1.5"
                  >
                    <ChevronLeft className="w-5 h-5" /> Back
                  </button>
                  <button
                    type="button"
                    onClick={() => openTable({ callSelectedPlayers: false })}
                    disabled={opening}
                    className={`flex-1 py-4 min-h-[52px] rounded-xl text-white text-base font-semibold flex items-center justify-center gap-2 disabled:opacity-50 ${
                      selectedWaitlistIds.length > 0
                        ? 'bg-[#0C55C0] active:bg-[#0A4AA8]'
                        : 'bg-[#0C55C0] active:bg-[#22558D]'
                    }`}
                  >
                    {opening ? <Loader2 className="w-5 h-5 animate-spin" /> : <Play className="w-5 h-5" />}
                    {selectedWaitlistIds.length > 0 ? 'Open Table Only' : 'Open Table'}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Fixed Toast */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl shadow-2xl flex items-center gap-2.5 max-w-sm border ${
            toast.type === 'success'
              ? 'bg-[#0A1829] border-[#5AA9FF] text-[#5AA9FF]'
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
