import { leaderboardDateError } from '../../src/lib/commander/leaderboardDateRange';
/**
 * Leaderboard Builder - Staff Management Page
 * /commander/leaderboard-builder
 * Full Leaderboard CRUD, Qualification Rules, Structured Prize Payouts,
 * Auto-Calculate (Hours, Sessions, High Hands, Tournament Points),
 * Searchable Member Picker, Inline +/- Adjustments, Finalize & CSV Export.
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import {
  Trophy, Clock, Award, Users, Star, ListOrdered, Plus, Minus, Edit3, Trash2,
  Download, Search, Calculator, CheckCircle2, Tv, ChevronDown, X, Loader2,
  RefreshCw, ShieldCheck
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { busEmit } from '../../src/engine/EventBus';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import SEOHead from '../../src/components/seo/SEOHead';
import { getStaffData, getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch, commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import PageBar from '../../src/components/commander/shared/PageBar';
import CobaltWorkspace, { CobaltMetrics, CobaltSection } from '../../src/components/commander/shared/CobaltWorkspace';
import cobaltStyles from '../../src/components/commander/displays/CobaltDisplayControls.module.css';
import LoadError from '../../src/components/commander/shared/LoadError';
import { browserTimeZone, businessDateKey, endOfMonthKey } from '../../src/lib/commander/businessDate';
import useVenueTimeZone from '../../src/hooks/useVenueTimeZone';
import { apiData, asArray, readJson, apiError } from '../../src/lib/commander/apiShape';
import { downloadCsv } from '../../src/lib/commander/reportExport';
import { prizesToFormRows, serializePrizes } from '../../src/lib/commander/leaderboardPrizes';
import { canChangeLeaderboardEntries, LEADERBOARD_ENTRY_ROLE_REASON } from '../../src/lib/commander/leaderboardRoles';
import { SatinButton, SatinDialog } from '../../src/components/commander/shared/Satin';

const SeriesPoyPanel = dynamic(
  () => import('../../src/components/commander/tournaments/SeriesPoyPanel'),
  { ssr: false }
);

const BOARD_TYPES = [
  { value: 'custom', label: 'Custom Points', Icon: Star, desc: 'Manually Assign Points To Players' },
  { value: 'hours_played', label: 'Hours Played', Icon: Clock, desc: 'Auto-Calculated From Table And Player Sessions' },
  { value: 'sessions', label: 'Session Count', Icon: ListOrdered, desc: 'Number Of Qualifying Play Sessions' },
  { value: 'high_hand', label: 'High Hand', Icon: Award, desc: 'Auto-Calculated From Verified High Hands' },
  { value: 'tournament_points', label: 'Tournament Points', Icon: Trophy, desc: 'Auto-Calculated From Tournament Finishes' },
  { value: 'referrals', label: 'Referral Count', Icon: Users, desc: 'Player Referral Leaderboard' },
];

const AUTO_CALC_TYPES = ['hours_played', 'sessions', 'high_hand', 'tournament_points'];

const PERIOD_TYPES = [
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'quarterly', label: 'Quarterly' },
  { value: 'yearly', label: 'Annual' },
  { value: 'custom', label: 'Custom Dates' },
];

const ELIGIBLE_GAME_OPTIONS = ['NLH', 'PLO', 'Limit', 'Mixed', 'Stud', 'Tournament'];

const BUILDER_STEPS = [
  {
    title: 'Create Or Preview',
    body: 'Create Board Starts A New Leaderboard With Qualification Rules And Prize Tiers. Preview Display Opens The TV Screen.',
    target: '[data-tour="lb-actions"]',
  },
  {
    title: 'Your Boards',
    body: 'Tap A Board To Expand It, Search Any Club Member, Adjust Points, Export CSV, Or Switch It Active For The TV.',
  },
  {
    title: 'How Boards Score',
    body: 'Hours, Sessions, High Hand, And Tournament Boards Auto-Calculate Directly From Live Venue Records.',
    target: '[data-tour="lb-info"]',
  },
  {
    title: 'When A Player Stops Qualifying',
    body: 'Auto-Calculate Removes A Row It Wrote Itself When That Player No Longer Meets The Board Rules. Rows You Added Or Adjusted By Hand Are Never Removed, And Rows From Before December 11, 2026 Stay Until You Remove Them.',
  },
];

function extractError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error;
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message;
  if (typeof json.message === 'string' && json.message.trim()) return json.message;
  return fallback;
}

function emptyBoardForm() {
  return {
    name: '',
    description: '',
    leaderboard_type: 'custom',
    period_type: 'monthly',
    start_date: '',
    end_date: '',
    min_hours: '',
    min_sessions: '',
    eligible_games: [],
    prizes: [{ place: '1st Place', amount: '' }],
    rules_description: '',
    status: 'active',
  };
}

function boardToForm(board) {
  const mappedPrizes = prizesToFormRows(asArray(board?.prizes));
  return {
    name: board?.name || '',
    description: board?.description || '',
    leaderboard_type: board?.leaderboard_type || 'custom',
    period_type: board?.period_type || 'monthly',
    start_date: board?.start_date ? String(board.start_date).slice(0, 10) : '',
    end_date: board?.end_date ? String(board.end_date).slice(0, 10) : '',
    min_hours: board?.min_hours !== null && board?.min_hours !== undefined ? String(board.min_hours) : '',
    min_sessions: board?.min_sessions !== null && board?.min_sessions !== undefined ? String(board.min_sessions) : '',
    eligible_games: asArray(board?.eligible_games),
    prizes: mappedPrizes,
    rules_description: board?.rules_description || '',
    status: board?.status || 'active',
  };
}

export default function LeaderboardBuilder() {
  const router = useRouter();
  const venueTimeZone = useVenueTimeZone();
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => { busEmit.sessionStart('commander-leaderboard-builder'); }, []);

  const [venueId, setVenueId] = useState(null);
  // Entries, finalize and delete are owner and manager only on the server.
  const [canEditEntries, setCanEditEntries] = useState(false);
  const [boards, setBoards] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [expandedId, setExpandedId] = useState(null);
  const [entries, setEntries] = useState({});
  // Per board: 'loading', an error message, or absent once its entries are in.
  const [entriesState, setEntriesState] = useState({});
  const [toast, setToast] = useState(null);

  // Filters
  const [statusFilter, setStatusFilter] = useState('all');
  const [boardSearch, setBoardSearch] = useState('');

  // Create / Edit Board state
  const [showBoardForm, setShowBoardForm] = useState(false);
  const [showPoyEngine, setShowPoyEngine] = useState(false);
  const [editingBoardId, setEditingBoardId] = useState(null);
  const [boardForm, setBoardForm] = useState(emptyBoardForm);
  const [savingBoard, setSavingBoard] = useState(false);

  // Action busy locks (LB-P0-3 double-submit protection)
  const entriesReqRef = useRef({});
  const [busyBoardId, setBusyBoardId] = useState(null);
  const [calculatingId, setCalculatingId] = useState(null);
  const [busyEntryId, setBusyEntryId] = useState(null);
  const [addingEntry, setAddingEntry] = useState(false);

  // Searchable Player Picker state (LB-P0-7 + LB-P1-3)
  const [memberQuery, setMemberQuery] = useState('');
  const [memberResults, setMemberResults] = useState([]);
  const [membersSearching, setMembersSearching] = useState(false);
  const [selectedMember, setSelectedMember] = useState(null);
  const [addEntry, setAddEntry] = useState({ player_id: '', score: '', hours_played: '', sessions_count: '' });

  // Single cleaned toast auto-dismiss (LB-P0-5: no competing setTimeout in flash)
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const flash = useCallback((type, msg) => {
    setToast({ type, msg });
  }, []);

  // Auth guard + hydration-safe venueId (LB-P0-5)
  useEffect(() => {
    const raw = getStaffSession();
    if (!raw) {
      setLoading(false);
      router.push('/commander/login').catch(e => console.warn('[LeaderboardBuilder] Redirect:', e?.message || e));
      return;
    }
    try {
      const s = getStaffData();
      if (!s || !s.venue_id) {
        setLoading(false);
        router.push('/commander/login').catch(() => {});
        return;
      }
      setVenueId(s.venue_id);
      setCanEditEntries(canChangeLeaderboardEntries(s.role));
    } catch {
      setLoading(false);
      router.push('/commander/login').catch(() => {});
    }
  }, [router]);

  const fetchBoards = useCallback(async (signal) => {
    if (!venueId) return;
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    try {
      const res = await commanderFetch(
        `/api/commander/leaderboards?status=all&venue_id=${encodeURIComponent(venueId)}`,
        validSignal ? { signal: validSignal } : {}
      );
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setLoadError(apiError(res, json, 'Leaderboards'));
        flash('error', extractError(json, `Failed To Load Boards (${res.status})`));
        return;
      }
      setLoadError(null);
      const d = apiData(json);
      const list = asArray(json?.leaderboards).length > 0 ? asArray(json?.leaderboards) : asArray(d.leaderboards);
      setBoards(list);
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('[LeaderboardBuilder] Fetch boards error:', err);
        setLoadError('Could Not Load Leaderboards');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId, flash]);

  const fetchEntries = useCallback(async (boardId, signal) => {
    if (!boardId) return;
    const reqSeq = (entriesReqRef.current[boardId] || 0) + 1;
    entriesReqRef.current[boardId] = reqSeq;
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    try {
      const json = await commanderFetchJSON(
        `/api/commander/leaderboards/${encodeURIComponent(boardId)}/entries`,
        validSignal ? { signal: validSignal } : {}
      );
      if (!json || entriesReqRef.current[boardId] !== reqSeq) return;
      const d = apiData(json);
      const rawList = asArray(json.entries).length > 0 ? asArray(json.entries) : asArray(d.entries);
      const sorted = [...rawList].sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));
      setEntries(prev => ({ ...prev, [boardId]: sorted }));
      setEntriesState(prev => ({ ...prev, [boardId]: null }));
    } catch (err) {
      if (err?.name !== 'AbortError' && entriesReqRef.current[boardId] === reqSeq) {
        console.warn('[LeaderboardBuilder] Fetch entries error:', err);
        // A list that did not load is not an empty board.
        setEntriesState(prev => ({ ...prev, [boardId]: err?.message || 'Could Not Load Entries' }));
      }
    }
  }, []);

  // Debounced server-side member search (removes 200-member cap!)
  useEffect(() => {
    if (!venueId) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setMembersSearching(true);
      try {
        const qParam = memberQuery.trim() ? `&search=${encodeURIComponent(memberQuery.trim())}` : '';
        const res = await commanderFetch(
          `/api/commander/members?venue_id=${encodeURIComponent(venueId)}&status=active&limit=30${qParam}`,
          { signal: controller.signal }
        );
        const json = await readJson(res);
        if (res.ok && json) {
          const d = apiData(json);
          const list = asArray(d.members).length > 0 ? asArray(d.members) : asArray(json.members);
          setMemberResults(list);
        }
      } catch (err) {
        if (err?.name !== 'AbortError') {
          console.warn('[LeaderboardBuilder] Member search failed:', err);
        }
      } finally {
        setMembersSearching(false);
      }
    }, memberQuery.trim() ? 250 : 0);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [venueId, memberQuery]);

  useEffect(() => {
    if (!venueId) return undefined;
    const c = new AbortController();
    fetchBoards(c.signal);
    return () => c.abort();
  }, [venueId, fetchBoards]);

  // LB-P0-4: Subscribe to cross-tab & cross-device sync (only tables with venue_id!)
  useCommanderSync(
    venueId,
    () => {
      fetchBoards();
      if (expandedId) fetchEntries(expandedId);
    },
    { entities: ['leaderboards', 'commander_leaderboards'], tables: ['commander_leaderboards'], poll: { fastMs: 20000 } }
  );

  // Open Create or Edit Board modal
  const openCreateForm = () => {
    setEditingBoardId(null);
    setBoardForm(emptyBoardForm());
    setShowBoardForm(true);
  };

  const openEditForm = (board) => {
    setEditingBoardId(board.id);
    setBoardForm(boardToForm(board));
    setShowBoardForm(true);
  };

  const toggleEligibleGame = (game) => {
    setBoardForm(prev => {
      const exists = prev.eligible_games.includes(game);
      return {
        ...prev,
        eligible_games: exists
          ? prev.eligible_games.filter(g => g !== game)
          : [...prev.eligible_games, game],
      };
    });
  };

  const handleSaveBoard = async () => {
    if (!boardForm.name.trim()) {
      flash('error', 'Board Name Required');
      return;
    }
    setSavingBoard(true);
    try {
      const todayKey = businessDateKey(new Date(), venueTimeZone || browserTimeZone());
      const endOfMonth = endOfMonthKey(boardForm.start_date || todayKey);

      const payload = {
        venue_id: venueId,
        name: boardForm.name.trim(),
        description: boardForm.description.trim() || null,
        leaderboard_type: boardForm.leaderboard_type,
        period_type: boardForm.period_type,
        start_date: boardForm.start_date || todayKey,
        end_date: boardForm.end_date || endOfMonth,
        min_hours: boardForm.min_hours !== '' ? Number(boardForm.min_hours) : null,
        min_sessions: boardForm.min_sessions !== '' ? parseInt(boardForm.min_sessions, 10) : null,
        eligible_games: boardForm.eligible_games.length > 0 ? boardForm.eligible_games : null,
        prizes: serializePrizes(boardForm.prizes),
        rules_description: boardForm.rules_description.trim() || null,
        status: boardForm.status,
      };

      const dateError = leaderboardDateError(payload.start_date, payload.end_date);
      if (dateError) { flash('error', dateError); return; }

      const url = editingBoardId
        ? `/api/commander/leaderboards/${encodeURIComponent(editingBoardId)}`
        : '/api/commander/leaderboards';
      const method = editingBoardId ? 'PUT' : 'POST';

      const res = await commanderFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await readJson(res);
      if (!res.ok) {
        flash('error', extractError(json, `Failed To Save Board (${res.status})`));
        return;
      }

      flash('success', editingBoardId ? `Board "${payload.name}" Updated!` : `Board "${payload.name}" Created!`);
      setShowBoardForm(false);
      setEditingBoardId(null);
      setBoardForm(emptyBoardForm());
      fetchBoards();
      broadcastChange('leaderboards');
    } catch (err) {
      flash('error', err?.message || 'Network Error');
    } finally {
      setSavingBoard(false);
    }
  };

  const handleDeleteBoard = async (board) => {
    const ok = await requestConfirm({
      title: 'Delete Leaderboard',
      message: `Delete "${board.name}" And All Its Entries? This Action Cannot Be Undone.`,
      confirmLabel: 'Delete Board',
      destructive: true,
    });
    if (!ok) return;

    setBusyBoardId(board.id);
    try {
      const res = await commanderFetch(`/api/commander/leaderboards/${encodeURIComponent(board.id)}`, {
        method: 'DELETE',
      });
      const json = await readJson(res);
      if (!res.ok) {
        flash('error', extractError(json, `Failed To Delete Board (${res.status})`));
        return;
      }
      flash('success', `Board "${board.name}" Deleted`);
      if (expandedId === board.id) setExpandedId(null);
      fetchBoards();
      broadcastChange('leaderboards');
    } catch (err) {
      flash('error', err?.message || 'Failed To Delete Board');
    } finally {
      setBusyBoardId(null);
    }
  };

  const toggleStatus = async (board) => {
    const newStatus = board.status === 'active' ? 'completed' : 'active';
    setBusyBoardId(board.id);
    try {
      const res = await commanderFetch(`/api/commander/leaderboards/${encodeURIComponent(board.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        flash('error', extractError(json, `Failed To Update (${res.status})`));
        return;
      }
      flash('success', `Board ${newStatus === 'active' ? 'Activated' : 'Completed'}`);
      fetchBoards();
      broadcastChange('leaderboards');
    } catch (err) {
      flash('error', err?.message || 'Failed To Update Board');
    } finally {
      setBusyBoardId(null);
    }
  };

  const handleFinalizeBoard = async (board) => {
    const ok = await requestConfirm({
      title: 'Finalize And Mark Prizes Paid',
      message: `Finalize "${board.name}" And Mark All Leaderboard Prizes As Paid?`,
      confirmLabel: 'Finalize Board',
    });
    if (!ok) return;

    setBusyBoardId(board.id);
    try {
      const res = await commanderFetch(`/api/commander/leaderboards/${encodeURIComponent(board.id)}/entries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'finalize' }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        flash('error', extractError(json, `Finalize Failed (${res.status})`));
        return;
      }
      flash('success', json?.message || 'Leaderboard Finalized And Prizes Marked Paid');
      fetchBoards();
      broadcastChange('leaderboards');
    } catch (err) {
      flash('error', err?.message || 'Finalize Failed');
    } finally {
      setBusyBoardId(null);
    }
  };

  const autoCalculate = async (boardId) => {
    setCalculatingId(boardId);
    try {
      const res = await commanderFetch(`/api/commander/leaderboards/${encodeURIComponent(boardId)}/entries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'calculate' }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        flash('error', extractError(json, `Calculation Failed (${res.status})`));
        return;
      }
      const updated = json?.entries_updated ?? apiData(json).entries_updated ?? 0;
      const removed = Number(json?.entries_removed ?? apiData(json).entries_removed ?? 0) || 0;
      flash('success', `Calculated ${updated} Qualifying Entries${removed > 0 ? `, Removed ${removed} No Longer Qualifying` : ''}`);
      broadcastChange('leaderboards');
      fetchBoards();
      fetchEntries(boardId);
    } catch (err) {
      flash('error', err?.message || 'Calculation Failed');
    } finally {
      setCalculatingId(null);
    }
  };

  const handleAddEntry = async (boardId) => {
    if (!addEntry.player_id) {
      flash('error', 'Select A Player');
      return;
    }
    setAddingEntry(true);
    try {
      const res = await commanderFetch(`/api/commander/leaderboards/${encodeURIComponent(boardId)}/entries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          player_id: addEntry.player_id,
          score: Number(addEntry.score) || 0,
          hours_played: Number(addEntry.hours_played) || 0,
          sessions_count: parseInt(addEntry.sessions_count, 10) || 0,
          points_earned: Number(addEntry.score) || 0,
        }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        flash('error', extractError(json, `Failed To Save Entry (${res.status})`));
        return;
      }
      flash('success', 'Entry Saved!');
      setAddEntry({ player_id: '', score: '', hours_played: '', sessions_count: '' });
      setSelectedMember(null);
      setMemberQuery('');
      await fetchEntries(boardId);
      broadcastChange('leaderboards');
    } catch (err) {
      flash('error', err?.message || 'Network Error');
    } finally {
      setAddingEntry(false);
    }
  };

  const handleAdjustEntry = async (boardId, entry, delta) => {
    setBusyEntryId(entry.id || entry.player_id);
    try {
      const res = await commanderFetch(`/api/commander/leaderboards/${encodeURIComponent(boardId)}/entries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'adjust',
          player_key: entry.player_key || undefined,
          player_id: entry.player_id || entry.member_id || undefined,
          score_delta: delta,
        }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        flash('error', extractError(json, `Adjustment Failed (${res.status})`));
        return;
      }
      await fetchEntries(boardId);
      broadcastChange('leaderboards');
    } catch (err) {
      flash('error', err?.message || 'Adjustment Failed');
    } finally {
      setBusyEntryId(null);
    }
  };

  const handleDeleteEntry = async (boardId, entry) => {
    const ok = await requestConfirm({
      title: 'Remove Player Entry',
      message: `Remove ${entry.player_name || entry.profiles?.display_name || 'Player'} From This Leaderboard?`,
      confirmLabel: 'Remove Entry',
      destructive: true,
    });
    if (!ok) return;

    setBusyEntryId(entry.id || entry.player_id);
    try {
      const queryParam = entry.id
        ? `entry_id=${encodeURIComponent(entry.id)}`
        : `player_id=${encodeURIComponent(entry.player_id)}`;
      const res = await commanderFetch(`/api/commander/leaderboards/${encodeURIComponent(boardId)}/entries?${queryParam}`, {
        method: 'DELETE',
      });
      const json = await readJson(res);
      if (!res.ok) {
        flash('error', extractError(json, `Remove Failed (${res.status})`));
        return;
      }
      flash('success', 'Entry Removed');
      await fetchEntries(boardId);
      broadcastChange('leaderboards');
    } catch (err) {
      flash('error', err?.message || 'Remove Failed');
    } finally {
      setBusyEntryId(null);
    }
  };

  const exportBoardCsv = (board) => {
    const list = entries[board.id] || [];
    const prizes = asArray(board.prizes);
    downloadCsv({
      filename: `leaderboard-${String(board.name || board.id).toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`,
      headers: ['Rank', 'Player', 'Score', 'Hours Played', 'Sessions', 'Qualifying Events', 'Projected Prize'],
      rows: list.map((e, i) => [
        e.rank || i + 1,
        e.player_name || e.profiles?.display_name || 'Player',
        e.score || 0,
        e.hours_played ? Number(e.hours_played).toFixed(1) : '0',
        e.sessions_count || 0,
        e.qualifying_events || 0,
        prizes[i]?.description || '',
      ]),
    });
  };

  const expandBoard = (id) => {
    if (expandedId === id) { setExpandedId(null); return; }
    setExpandedId(id);
    if (!entries[id]) setEntriesState(prev => ({ ...prev, [id]: 'loading' }));
    fetchEntries(id);
  };

  const filteredBoards = useMemo(() => {
    const q = boardSearch.trim().toLowerCase();
    return boards.filter(b => {
      if (statusFilter !== 'all' && b.status !== statusFilter) return false;
      if (q) {
        const hay = `${b.name || ''} ${b.description || ''} ${b.leaderboard_type || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [boards, statusFilter, boardSearch]);

  return (
    <CommanderLayout title="Leaderboard Builder" backHref="/commander/dashboard?card=displays">
      <SEOHead
        title="Commander - Leaderboard Builder"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <CobaltWorkspace section="displays" className={cobaltStyles.workspace}>
        {/* Toast */}
        {toast && (
          <div className={`fixed top-20 right-5 z-50 px-5 py-3 rounded-xl font-semibold text-sm shadow-2xl border ${
            toast.type === 'error'
              ? 'bg-[#EF4444] text-white border-[#EF4444]'
              : 'bg-[#0C55C0] text-white border-[#1054AE]'
          }`}>
            {toast.msg}
          </div>
        )}

        <div className={`${cobaltStyles.content} space-y-5`}>
          <PageBar
            title="Leaderboard Builder"
            summary="Create A Board, Review Its Rankings, Then Activate It For The TV Rotation."
            steps={BUILDER_STEPS}
            status={`${boards.length} Board${boards.length !== 1 ? 's' : ''}`}
            className="bg-[#0A1829] border border-[#2A4560] rounded-2xl px-4 py-2"
          >
            <div className="grid grid-cols-2 w-full gap-2 sm:w-auto sm:flex sm:flex-wrap sm:items-center sm:ml-auto" data-tour="lb-actions">
              <SatinButton variant="secondary"
                type="button"
                onClick={() => fetchBoards()}
                className="min-w-[44px] min-h-[44px] rounded-xl border border-[#2A4560] flex items-center justify-center text-[#BDD0E2] hover:text-white"
                aria-label="Refresh Leaderboards"
              >
                <RefreshCw className="w-4 h-4" />
                <span className="ml-1.5 text-sm sm:hidden">Refresh</span>
              </SatinButton>
              <a
                href="/commander/displays/leaderboard?preview=1"
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[44px] px-3.5 rounded-xl bg-[#132A42] border border-[#2A4560] text-[#BDD0E2] hover:text-white text-sm font-semibold flex items-center gap-1.5"
              >
                <Tv className="w-4 h-4 text-[#F2F7FF]" />
                Preview Display
              </a>
              <SatinButton variant={showPoyEngine ? 'primary' : 'secondary'}
                type="button"
                onClick={() => setShowPoyEngine(prev => !prev)}
                className={`min-h-[44px] px-3.5 rounded-xl border text-sm font-bold flex items-center gap-1.5 ${
                  showPoyEngine
                    ? 'border-[#1054AE] text-[#FFFFFF]'
                    : 'border-[#2A4560] text-[#F2F7FF] hover:text-[#FFFFFF]'
                }`}
              >
                <Trophy className="w-4 h-4 text-[#F2F7FF]" />
                Series POY Engine
              </SatinButton>
              <SatinButton variant="primary"
                type="button"
                onClick={openCreateForm}
                className="min-h-[44px] px-4 rounded-xl text-white text-sm font-bold flex items-center gap-1.5 hover:bg-[#0C55C0]"
              >
                <Plus className="w-4 h-4" />
                Create Board
              </SatinButton>
            </div>
          </PageBar>

          <CobaltMetrics items={[
            { label: 'Total Boards', value: loading ? 'Loading...' : boards.length, icon: Trophy },
            { label: 'Active', value: loading ? 'Loading...' : boards.filter((board) => board.status === 'active').length, icon: Tv },
            { label: 'Upcoming', value: loading ? 'Loading...' : boards.filter((board) => board.status === 'upcoming').length, icon: Clock },
            { label: 'Completed', value: loading ? 'Loading...' : boards.filter((board) => board.status === 'completed').length, icon: CheckCircle2 },
          ]} />

          {showPoyEngine && (
            <SeriesPoyPanel
              venueId={venueId}
              onClose={() => setShowPoyEngine(false)}
            />
          )}

          {loadError && (
            <LoadError message={loadError} onRetry={() => fetchBoards()} />
          )}

          {/* Status Filter Pills & Search */}
          <CobaltSection title="Find A Leaderboard" icon={Search}>
          <div className={cobaltStyles.filters}>
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 text-[#9FB3C8] absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={boardSearch}
                onChange={e => setBoardSearch(e.target.value)}
                placeholder="Search Leaderboards..."
                aria-label="Search Leaderboards"
                className="w-full min-h-[44px] pl-10 pr-3 rounded-xl bg-[#0A1829] border border-[#2A4560] text-sm text-white placeholder-[#93A9C0] focus:border-[#1054AE] focus:outline-none"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              {[
                { key: 'all', label: 'All' },
                { key: 'active', label: 'Active' },
                { key: 'upcoming', label: 'Upcoming' },
                { key: 'completed', label: 'Completed' },
              ].map(pill => (
                <SatinButton variant={statusFilter === pill.key ? 'primary' : 'secondary'}
                  key={pill.key}
                  type="button"
                  onClick={() => setStatusFilter(pill.key)}
                  className={`min-h-[44px] sm:min-h-[40px] px-4 rounded-xl text-xs font-bold border transition-colors ${
                    statusFilter === pill.key
                      ? 'text-white border-[#1054AE]'
                      : 'text-[#BDD0E2] border-[#2A4560] hover:border-[#445E77]'
                  }`}
                >
                  {pill.label}
                </SatinButton>
              ))}
            </div>
          </div>
          </CobaltSection>

          {/* CREATE / EDIT BOARD MODAL */}
          {showBoardForm && (
            <SatinDialog
              id="leaderboard-board-form"
              open
              onDismiss={() => { if (!savingBoard) setShowBoardForm(false); }}
              disableEscape={savingBoard}
              labelledBy="leaderboard-board-form-title"
              className="items-end sm:items-center p-0 sm:p-4"
              sheetClassName="w-full sm:max-w-2xl rounded-t-3xl sm:rounded-2xl max-h-[92vh] overflow-y-auto p-0"
            >
              <div className="px-5 py-4 border-b border-[#2A4560] flex items-center justify-between sticky top-0 bg-[#0A1829] z-10">
                <h2 id="leaderboard-board-form-title" className="text-lg font-bold text-white">
                  {editingBoardId ? 'Edit Leaderboard' : 'Create New Leaderboard'}
                </h2>
                <button
                  type="button"
                  disabled={savingBoard}
                  onClick={() => setShowBoardForm(false)}
                  className="min-w-[44px] min-h-[44px] rounded-lg flex items-center justify-center hover:bg-[#132A42] disabled:opacity-50"
                  aria-label="Close Modal"
                >
                  <X className="w-5 h-5 text-[#BDD0E2]" />
                </button>
              </div>

                <div className="p-5 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-1.5">Board Name *</label>
                      <input
                        type="text"
                        value={boardForm.name}
                        onChange={e => setBoardForm({ ...boardForm, name: e.target.value })}
                        placeholder="E.g., Monthly Hours Race"
                        className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#040D18] border border-[#2A4560] text-sm text-white focus:border-[#1054AE] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-1.5">Board Type</label>
                      <select
                        value={boardForm.leaderboard_type}
                        onChange={e => setBoardForm({ ...boardForm, leaderboard_type: e.target.value })}
                        className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#040D18] border border-[#2A4560] text-sm text-white focus:border-[#1054AE] focus:outline-none"
                      >
                        {BOARD_TYPES.map(t => (
                          <option key={t.value} value={t.value}>{t.label}</option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-1.5">Description</label>
                      <input
                        type="text"
                        value={boardForm.description}
                        onChange={e => setBoardForm({ ...boardForm, description: e.target.value })}
                        placeholder="What Does This Leaderboard Track?"
                        className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#040D18] border border-[#2A4560] text-sm text-white focus:border-[#1054AE] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-1.5">Period</label>
                      <select
                        value={boardForm.period_type}
                        onChange={e => setBoardForm({ ...boardForm, period_type: e.target.value })}
                        className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#040D18] border border-[#2A4560] text-sm text-white focus:border-[#1054AE] focus:outline-none"
                      >
                        {PERIOD_TYPES.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-1.5">Status</label>
                      <select
                        value={boardForm.status}
                        onChange={e => setBoardForm({ ...boardForm, status: e.target.value })}
                        className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#040D18] border border-[#2A4560] text-sm text-white focus:border-[#1054AE] focus:outline-none"
                      >
                        <option value="active">Active (Shows On Display)</option>
                        <option value="upcoming">Upcoming (Hidden)</option>
                        <option value="completed">Completed (Archived)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-1.5">Start Date</label>
                      <input
                        type="date"
                        value={boardForm.start_date}
                        onChange={e => setBoardForm({ ...boardForm, start_date: e.target.value })}
                        className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#040D18] border border-[#2A4560] text-sm text-white focus:border-[#1054AE] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-1.5">End Date</label>
                      <input
                        type="date"
                        value={boardForm.end_date}
                        onChange={e => setBoardForm({ ...boardForm, end_date: e.target.value })}
                        className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#040D18] border border-[#2A4560] text-sm text-white focus:border-[#1054AE] focus:outline-none"
                      />
                    </div>
                  </div>

                  {/* LB-P1-1: Qualification Rules */}
                  <div className="p-4 rounded-xl bg-[#040D18] border border-[#2A4560] space-y-3">
                    <h3 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Qualification Rules</h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs text-[#BDD0E2] mb-1">Minimum Hours Played</label>
                        <input
                          type="number"
                          step="0.5"
                          min="0"
                          value={boardForm.min_hours}
                          onChange={e => setBoardForm({ ...boardForm, min_hours: e.target.value })}
                          placeholder="E.g., 10"
                          className="w-full min-h-[40px] px-3 rounded-lg bg-[#0A1829] border border-[#2A4560] text-sm text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[#BDD0E2] mb-1">Minimum Sessions</label>
                        <input
                          type="number"
                          min="0"
                          value={boardForm.min_sessions}
                          onChange={e => setBoardForm({ ...boardForm, min_sessions: e.target.value })}
                          placeholder="E.g., 3"
                          className="w-full min-h-[40px] px-3 rounded-lg bg-[#0A1829] border border-[#2A4560] text-sm text-white"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs text-[#BDD0E2] mb-1.5">Eligible Games (Leave Unselected For All Games)</label>
                      <div className="flex flex-wrap gap-2">
                        {ELIGIBLE_GAME_OPTIONS.map(game => {
                          const selected = boardForm.eligible_games.includes(game);
                          return (
                            <SatinButton variant={selected ? 'primary' : 'secondary'}
                              key={game}
                              type="button"
                              onClick={() => toggleEligibleGame(game)}
                              className={`min-h-[44px] sm:min-h-[36px] px-3 rounded-lg text-xs font-bold border ${
                                selected
                                  ? 'text-white border-[#1054AE]'
                                  : 'text-[#BDD0E2] border-[#2A4560]'
                              }`}
                            >
                              {game}
                            </SatinButton>
                          );
                        })}
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs text-[#BDD0E2] mb-1">Rules Summary</label>
                      <input
                        type="text"
                        value={boardForm.rules_description}
                        onChange={e => setBoardForm({ ...boardForm, rules_description: e.target.value })}
                        placeholder="E.g., Min 10 Hours In NLH Or PLO Cash Games To Qualify"
                        className="w-full min-h-[40px] px-3 rounded-lg bg-[#0A1829] border border-[#2A4560] text-sm text-white"
                      />
                    </div>
                  </div>

                  {/* LB-P1-1: Structured Prize Payout Table */}
                  <div className="p-4 rounded-xl bg-[#040D18] border border-[#2A4560] space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Prize Payout Structure</h3>
                      <SatinButton variant="secondary"
                        type="button"
                        onClick={() => setBoardForm(prev => ({
                          ...prev,
                          prizes: [...prev.prizes, { place: `Place ${prev.prizes.length + 1}`, amount: '' }],
                        }))}
                        className="px-2.5 py-1 rounded-lg border border-[#2A4560] text-[#F2F7FF] text-xs font-bold flex items-center gap-1"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add Place
                      </SatinButton>
                    </div>
                    <div className="space-y-2">
                      {boardForm.prizes.map((row, idx) => (
                        <div key={idx} className="flex items-center gap-2">
                          <input
                            type="text"
                            value={row.place}
                            onChange={e => {
                              const next = [...boardForm.prizes];
                              next[idx] = { ...next[idx], place: e.target.value };
                              setBoardForm({ ...boardForm, prizes: next });
                            }}
                            placeholder="1st Place"
                            className="w-32 min-h-[40px] px-3 rounded-lg bg-[#0A1829] border border-[#2A4560] text-sm text-white"
                          />
                          <input
                            type="text"
                            value={row.amount}
                            onChange={e => {
                              const next = [...boardForm.prizes];
                              next[idx] = { ...next[idx], amount: e.target.value };
                              setBoardForm({ ...boardForm, prizes: next });
                            }}
                            placeholder="$500 Or Seat Entry"
                            className="min-w-0 flex-1 min-h-[40px] px-3 rounded-lg bg-[#0A1829] border border-[#2A4560] text-sm text-white"
                          />
                          {boardForm.prizes.length > 1 && (
                            <SatinButton variant="danger"
                              type="button"
                              onClick={() => setBoardForm(prev => ({
                                ...prev,
                                prizes: prev.prizes.filter((_, i) => i !== idx),
                              }))}
                              className="min-w-[40px] min-h-[44px] sm:min-h-[40px] rounded-lg text-[#EF4444] flex items-center justify-center"
                              aria-label="Remove Prize Tier"
                            >
                              <Trash2 className="w-4 h-4" />
                            </SatinButton>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="flex justify-end gap-3 pt-2">
                    <SatinButton variant="secondary"
                      type="button"
                      onClick={() => setShowBoardForm(false)}
                      className="min-h-[44px] px-5 rounded-xl border border-[#2A4560] text-[#BDD0E2] text-sm font-semibold"
                    >
                      Cancel
                    </SatinButton>
                    <SatinButton variant="primary"
                      type="button"
                      disabled={savingBoard}
                      onClick={handleSaveBoard}
                      className="min-h-[44px] px-6 rounded-xl text-white text-sm font-bold flex items-center gap-2 disabled:opacity-50"
                    >
                      {savingBoard && <Loader2 className="w-4 h-4 animate-spin" />}
                      {editingBoardId ? 'Save Changes' : 'Create Board'}
                    </SatinButton>
                  </div>
                </div>
            </SatinDialog>
          )}

          {/* BOARD LIST */}
          {loading ? (
            <div className="flex items-center justify-center py-20">
              <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
            </div>
          ) : filteredBoards.length === 0 ? (
            <div className="bg-[#0A1829] border border-[#2A4560] rounded-2xl text-center p-12 space-y-3">
              <Trophy className="w-12 h-12 text-[#F2F7FF] mx-auto opacity-60" />
              <p className="text-lg font-bold text-[#F2F7FF]">
                {boards.length === 0 ? 'No Custom Boards Yet' : 'No Matching Leaderboards Found'}
              </p>
              <p className="text-sm text-[#9FB3C8] max-w-md mx-auto">
                Click &quot;Create Board&quot; To Build Your First Custom Leaderboard. Active Boards Automatically Appear On The TV Display.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredBoards.map(board => {
                const isExpanded = expandedId === board.id;
                const boardEntries = entries[board.id] || [];
                const typeInfo = BOARD_TYPES.find(t => t.value === board.leaderboard_type) || BOARD_TYPES[0];
                const TypeIcon = typeInfo.Icon;
                const isActive = board.status === 'active';
                const isCompleted = board.status === 'completed';
                const canAutoCalc = AUTO_CALC_TYPES.includes(board.leaderboard_type);
                const prizesList = asArray(board.prizes);
                const isBusy = busyBoardId === board.id;
                const lastCalc = board.settings?.last_calculated_at;
                const prizesPaidAt = board.settings?.prizes_paid_at;

                return (
                  <div
                    key={board.id}
                    className={`bg-[#0A1829] border border-[#2A4560] rounded-2xl overflow-hidden border-l-4 ${
                      isActive ? 'border-l-[#1054AE]' : isCompleted ? 'border-l-[#1054AE]' : 'border-l-[#9FB3C8]'
                    }`}
                  >
                    {/* Board Header */}
                    <div
                      className="p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3 cursor-pointer"
                      onClick={() => expandBoard(board.id)}
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className="w-11 h-11 rounded-xl bg-[#132A42] border border-[#2A4560] flex items-center justify-center shrink-0">
                          <TypeIcon className="w-5 h-5 text-[#F2F7FF]" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h3 className="text-base font-bold text-white break-words">{board.name}</h3>
                            <span className={`text-xs font-bold px-2.5 py-0.5 rounded-full ${
                              isActive
                                ? 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/30'
                                : 'bg-[#132A42] text-[#9FB3C8] border border-[#2A4560]'
                            }`}>
                              {isActive ? 'On Display' : (board.status ? board.status.charAt(0).toUpperCase() + board.status.slice(1) : 'Draft')}
                            </span>
                            {prizesPaidAt && (
                              <span className="inline-flex items-center gap-1 text-xs font-bold px-2.5 py-0.5 rounded-full bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/30">
                                <ShieldCheck className="w-3.5 h-3.5" />
                                Prizes Paid
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-[#9FB3C8] mt-1">
                            {typeInfo.label} · {board.period_type}
                            {board.start_date && board.end_date ? ` · ${String(board.start_date).slice(0, 10)} To ${String(board.end_date).slice(0, 10)}` : ''}
                            {board.min_hours ? ` · Min ${board.min_hours}h` : ''}
                            {board.min_sessions ? ` · Min ${board.min_sessions} Sessions` : ''}
                          </p>
                        </div>
                      </div>

                      <div className="flex basis-full flex-wrap items-center justify-end gap-2 border-t border-[#445E77]/40 pt-2 sm:basis-auto sm:shrink-0 sm:border-0 sm:pt-0" onClick={e => e.stopPropagation()}>
                        <SatinButton variant="primary"
                          type="button"
                          disabled={isBusy}
                          onClick={() => openEditForm(board)}
                          className="min-w-[44px] min-h-[44px] rounded-xl border border-[#2A4560] text-[#F2F7FF] flex items-center justify-center hover:border-[#1054AE] disabled:opacity-50"
                          aria-label={`Edit ${board.name}`}
                        >
                          <Edit3 className="w-4 h-4" />
                        </SatinButton>
                        <SatinButton variant={isActive ? 'danger' : 'primary'}
                          type="button"
                          disabled={isBusy}
                          onClick={() => toggleStatus(board)}
                          className={`min-h-[44px] px-3.5 rounded-xl text-xs font-bold border disabled:opacity-50 ${
                            isActive
                              ? 'text-[#EF4444] border-[#EF4444]/35'
                              : 'text-[#F2F7FF] border-[#1054AE]/35'
                          }`}
                        >
                          {isActive ? 'Complete' : 'Activate'}
                        </SatinButton>
                        <SatinButton variant="danger"
                          type="button"
                          disabled={isBusy || !canEditEntries}
                          title={canEditEntries ? undefined : LEADERBOARD_ENTRY_ROLE_REASON}
                          onClick={() => handleDeleteBoard(board)}
                          className="min-w-[44px] min-h-[44px] rounded-xl border border-[#EF4444]/35 text-[#EF4444] flex items-center justify-center disabled:opacity-50"
                          aria-label={`Delete ${board.name}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </SatinButton>
                        <button
                          type="button"
                          onClick={() => expandBoard(board.id)}
                          aria-label={isExpanded ? 'Collapse Board' : 'Expand Board'}
                          className="min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center text-[#9FB3C8]"
                        >
                          <ChevronDown className={`w-5 h-5 transition-transform ${isExpanded ? 'rotate-180' : ''}`} />
                        </button>
                      </div>
                    </div>

                    {/* Expanded Entries & Controls */}
                    {isExpanded && (
                      <div className="px-4 sm:px-5 pb-5 pt-4 border-t border-[#2A4560] space-y-4">
                        {/* Rules & Prizes Summary */}
                        {(prizesList.length > 0 || board.rules_description || asArray(board.eligible_games).length > 0) && (
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            {asArray(board.eligible_games).map(g => (
                              <span key={g} className="px-2.5 py-1 rounded-full bg-[#132A42] border border-[#2A4560] text-[#F2F7FF] font-semibold">
                                {g}
                              </span>
                            ))}
                            {prizesList.map((p, i) => (
                              <span key={i} className="px-2.5 py-1 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/30 text-[#F2F7FF] font-semibold">
                                {p.description || `${p.place || `Place ${i + 1}`}: $${p.amount}`}
                              </span>
                            ))}
                            {board.rules_description && (
                              <span className="text-[#9FB3C8]">{board.rules_description}</span>
                            )}
                          </div>
                        )}

                        {/* Action Bar: Auto-Calculate, Export CSV, Finalize */}
                        <div className="flex flex-wrap items-center gap-2">
                          {canAutoCalc && !isCompleted && (
                            <SatinButton variant="primary"
                              type="button"
                              disabled={calculatingId === board.id}
                              onClick={() => autoCalculate(board.id)}
                              className="min-h-[44px] px-4 rounded-xl border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-bold flex items-center gap-2 disabled:opacity-50"
                            >
                              {calculatingId === board.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Calculator className="w-4 h-4" />}
                              Auto-Calculate Standings
                            </SatinButton>
                          )}
                          <SatinButton variant="secondary"
                            type="button"
                            disabled={boardEntries.length === 0}
                            title={boardEntries.length === 0 ? 'No Entries To Export Yet' : undefined}
                            onClick={() => exportBoardCsv(board)}
                            className="min-h-[44px] px-3.5 rounded-xl border border-[#2A4560] text-[#BDD0E2] hover:text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
                          >
                            <Download className="w-4 h-4 text-[#F2F7FF]" />
                            Export CSV
                          </SatinButton>
                          {!prizesPaidAt && (
                            <SatinButton variant="primary"
                              type="button"
                              disabled={isBusy || !canEditEntries}
                              title={canEditEntries ? undefined : LEADERBOARD_ENTRY_ROLE_REASON}
                              onClick={() => handleFinalizeBoard(board)}
                              className="min-h-[44px] px-3.5 rounded-xl border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-bold flex items-center gap-1.5 ml-auto disabled:opacity-50"
                            >
                              <CheckCircle2 className="w-4 h-4" />
                              Finalize And Mark Prizes Paid
                            </SatinButton>
                          )}
                          {!canEditEntries && !isCompleted && (
                            <p role="note" className="basis-full text-xs text-[#9FB3C8]">{LEADERBOARD_ENTRY_ROLE_REASON}.</p>
                          )}
                          {lastCalc && (
                            <span className="text-xs text-[#9FB3C8]">
                              Last Calculated: {new Date(lastCalc).toLocaleString()}
                            </span>
                          )}
                        </div>

                        {/* Entries Table */}
                        {boardEntries.length > 0 ? (
                          <div className="overflow-x-auto rounded-xl border border-[#2A4560]">
                            <table className="w-full border-collapse text-sm">
                              <thead>
                                <tr className="bg-[#040D18] border-b border-[#2A4560] text-xs text-[#9FB3C8] uppercase">
                                  <th className="text-left py-2.5 px-3 font-semibold">Rank</th>
                                  <th className="text-left py-2.5 px-3 font-semibold">Player</th>
                                  <th className="text-right py-2.5 px-3 font-semibold">Score</th>
                                  <th className="text-right py-2.5 px-3 font-semibold">Hours</th>
                                  <th className="text-right py-2.5 px-3 font-semibold">Sessions</th>
                                  {!isCompleted && <th className="text-right py-2.5 px-3 font-semibold">Actions</th>}
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[#132A42]">
                                {boardEntries.map((entry, idx) => {
                                  const rowBusy = busyEntryId === (entry.id || entry.player_id);
                                  return (
                                    <tr key={entry.id || entry.player_id || idx} className="hover:bg-[#132A42]/40">
                                      <td className={`py-2.5 px-3 font-bold ${idx < 3 ? 'text-[#F2F7FF]' : 'text-[#9FB3C8]'}`}>
                                        #{entry.rank || idx + 1}
                                      </td>
                                      <td className="py-2.5 px-3 font-semibold text-white">
                                        {entry.player_name || entry.profiles?.display_name || 'Player'}
                                      </td>
                                      <td className="py-2.5 px-3 text-right font-mono font-bold text-[#F2F7FF]">
                                        {Number(entry.score || 0).toLocaleString()}
                                      </td>
                                      <td className="py-2.5 px-3 text-right font-mono text-[#BDD0E2]">
                                        {entry.hours_played ? `${Number(entry.hours_played).toFixed(1)}h` : '-'}
                                      </td>
                                      <td className="py-2.5 px-3 text-right font-mono text-[#BDD0E2]">
                                        {entry.sessions_count || '-'}
                                      </td>
                                      {!isCompleted && (
                                        <td className="py-2.5 px-3 text-right">
                                          <div className="inline-flex items-center gap-1.5">
                                            <SatinButton variant="primary"
                                              type="button"
                                              disabled={rowBusy || !canEditEntries}
                                              title={canEditEntries ? undefined : LEADERBOARD_ENTRY_ROLE_REASON}
                                              onClick={() => handleAdjustEntry(board.id, entry, 10)}
                                              className="min-w-[36px] min-h-[44px] sm:min-h-[36px] px-2 rounded-lg border border-[#1054AE]/35 text-[#F2F7FF] text-xs font-bold inline-flex items-center justify-center disabled:opacity-50"
                                              aria-label="Add 10 Points"
                                            >
                                              <Plus className="w-3.5 h-3.5" />10
                                            </SatinButton>
                                            <SatinButton variant="secondary"
                                              type="button"
                                              disabled={rowBusy || !canEditEntries}
                                              title={canEditEntries ? undefined : LEADERBOARD_ENTRY_ROLE_REASON}
                                              onClick={() => handleAdjustEntry(board.id, entry, -10)}
                                              className="min-w-[36px] min-h-[44px] sm:min-h-[36px] px-2 rounded-lg border border-[#2A4560] text-[#BDD0E2] text-xs font-bold inline-flex items-center justify-center disabled:opacity-50"
                                              aria-label="Subtract 10 Points"
                                            >
                                              <Minus className="w-3.5 h-3.5" />10
                                            </SatinButton>
                                            <SatinButton variant="danger"
                                              type="button"
                                              disabled={rowBusy || !canEditEntries}
                                              title={canEditEntries ? undefined : LEADERBOARD_ENTRY_ROLE_REASON}
                                              onClick={() => handleDeleteEntry(board.id, entry)}
                                              className="min-w-[36px] min-h-[44px] sm:min-h-[36px] rounded-lg border border-[#EF4444]/35 text-[#EF4444] inline-flex items-center justify-center disabled:opacity-50"
                                              aria-label="Remove Entry"
                                            >
                                              <Trash2 className="w-3.5 h-3.5" />
                                            </SatinButton>
                                          </div>
                                        </td>
                                      )}
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        ) : entriesState[board.id] === 'loading' ? (
                          <p role="status" className="text-sm text-[#9FB3C8] flex items-center gap-2">
                            <Loader2 className="w-4 h-4 animate-spin" /> Loading Entries
                          </p>
                        ) : entriesState[board.id] ? (
                          <LoadError message={`Entries Did Not Load: ${entriesState[board.id]}`} onRetry={() => fetchEntries(board.id)} />
                        ) : (
                          <p className="text-sm text-[#9FB3C8]">
                            {canAutoCalc ? 'No Entries Yet. Add Players Below Or Run Auto-Calculate.' : 'No Entries Yet. Add Players Below.'}
                          </p>
                        )}

                        {/* Searchable Add / Update Player Entry Panel (LB-P0-7 + LB-P1-3) */}
                        {!isCompleted && (
                          <div className="p-4 rounded-xl bg-[#040D18] border border-[#2A4560] space-y-3">
                            <p className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">
                              Add Or Update Player Entry
                            </p>
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
                              <div className="sm:col-span-2 relative">
                                <label className="block text-xs text-[#BDD0E2] mb-1">Search Club Member *</label>
                                <div className="relative">
                                  <Search className="w-4 h-4 text-[#9FB3C8] absolute left-3 top-1/2 -translate-y-1/2" />
                                  <input
                                    type="text"
                                    value={selectedMember ? `${selectedMember.first_name || ''} ${selectedMember.last_name || ''}`.trim() : memberQuery}
                                    onChange={e => {
                                      setSelectedMember(null);
                                      setAddEntry(prev => ({ ...prev, player_id: '' }));
                                      setMemberQuery(e.target.value);
                                    }}
                                    placeholder="Type Player Name Or Member #..."
                                    className="w-full min-h-[44px] pl-9 pr-8 rounded-xl bg-[#0A1829] border border-[#2A4560] text-sm text-white focus:border-[#1054AE] focus:outline-none"
                                  />
                                  {(selectedMember || memberQuery) && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setSelectedMember(null);
                                        setMemberQuery('');
                                        setAddEntry(prev => ({ ...prev, player_id: '' }));
                                      }}
                                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#9FB3C8] hover:text-white"
                                      aria-label="Clear Player Search"
                                    >
                                      <X className="w-4 h-4" />
                                    </button>
                                  )}
                                </div>
                                {!selectedMember && (memberQuery.trim().length > 0 || memberResults.length > 0) && (
                                  <div className="mt-1.5 max-h-40 overflow-y-auto rounded-xl bg-[#0A1829] border border-[#2A4560] divide-y divide-[#132A42]">
                                    {membersSearching ? (
                                      <div className="p-2.5 text-xs text-[#9FB3C8]">Searching Members...</div>
                                    ) : memberResults.length === 0 ? (
                                      <div className="p-2.5 text-xs text-[#9FB3C8]">No Matching Active Members</div>
                                    ) : (
                                      memberResults.slice(0, 15).map(m => (
                                        <button
                                          key={m.id}
                                          type="button"
                                          onClick={() => {
                                            setSelectedMember(m);
                                            setAddEntry(prev => ({ ...prev, player_id: m.id }));
                                          }}
                                          className="w-full text-left px-3 py-2 text-xs text-white hover:bg-[#132A42] flex items-center justify-between"
                                        >
                                          <span className="font-semibold">{m.first_name} {m.last_name}</span>
                                          {m.member_number && <span className="text-[#9FB3C8] font-mono">#{m.member_number}</span>}
                                        </button>
                                      ))
                                    )}
                                  </div>
                                )}
                              </div>

                              <div>
                                <label className="block text-xs text-[#BDD0E2] mb-1">Score / Points</label>
                                <input
                                  type="number"
                                  value={addEntry.score}
                                  onChange={e => setAddEntry({ ...addEntry, score: e.target.value })}
                                  placeholder="0"
                                  className="w-full min-h-[44px] px-3 rounded-xl bg-[#0A1829] border border-[#2A4560] text-sm text-white"
                                />
                              </div>

                              <div>
                                <label className="block text-xs text-[#BDD0E2] mb-1">Hours</label>
                                <input
                                  type="number"
                                  step="0.1"
                                  value={addEntry.hours_played}
                                  onChange={e => setAddEntry({ ...addEntry, hours_played: e.target.value })}
                                  placeholder="0"
                                  className="w-full min-h-[44px] px-3 rounded-xl bg-[#0A1829] border border-[#2A4560] text-sm text-white"
                                />
                              </div>

                              <div>
                                <label className="block text-xs text-[#BDD0E2] mb-1">Sessions</label>
                                <div className="flex gap-2">
                                  <input
                                    type="number"
                                    value={addEntry.sessions_count}
                                    onChange={e => setAddEntry({ ...addEntry, sessions_count: e.target.value })}
                                    placeholder="0"
                                    className="w-full min-h-[44px] px-3 rounded-xl bg-[#0A1829] border border-[#2A4560] text-sm text-white"
                                  />
                                  <SatinButton variant="primary"
                                    type="button"
                                    disabled={addingEntry || !addEntry.player_id || !canEditEntries}
                                    title={canEditEntries ? undefined : LEADERBOARD_ENTRY_ROLE_REASON}
                                    onClick={() => handleAddEntry(board.id)}
                                    className="min-h-[44px] px-4 rounded-xl text-white text-sm font-bold whitespace-nowrap disabled:opacity-50"
                                  >
                                    {addingEntry ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Add'}
                                  </SatinButton>
                                </div>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* INFO SECTION */}
          <div data-tour="lb-info" className="bg-[#0A1829] border border-[#2A4560] rounded-2xl p-5">
            <h3 className="text-sm font-bold text-white mb-3">How Leaderboards Work</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs text-[#9FB3C8]">
              <div>
                <p className="font-semibold text-[#F2F7FF] mb-1">Custom Boards</p>
                <p>Boards Set To Active Automatically Appear On The TV Display. Search Any Club Member And Adjust Points Inline.</p>
              </div>
              <div>
                <p className="font-semibold text-[#F2F7FF] mb-1">Auto-Calculate</p>
                <p>Hours, Sessions, High Hand, And Tournament Points Boards Pull Directly From Live Venue Records With Qualification Filters.</p>
              </div>
              <div>
                <p className="font-semibold text-[#F2F7FF] mb-1">League Boards</p>
                <p>League Standings From Commander Leagues Also Appear Automatically In The TV Rotation.</p>
              </div>
              <div>
                <p className="font-semibold text-[#F2F7FF] mb-1">Payout Export</p>
                <p>Export Any Board To CSV For Cage Accounting And Finalize Completed Boards Once Prizes Are Paid.</p>
              </div>
            </div>
          </div>
        </div>
      </CobaltWorkspace>
      <ConfirmDialog />
    </CommanderLayout>
  );
}
