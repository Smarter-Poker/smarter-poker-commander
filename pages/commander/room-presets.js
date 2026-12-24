import CobaltWorkspace, { CobaltMetrics, CobaltDisclosure } from '../../src/components/commander/shared/CobaltWorkspace';
/**
 * Daily Presets Page
 * /commander/room-presets
 * One-click day launcher: opens tables (with optional physical table mapping),
 * activates promotions, creates tournaments, and configures Hard Stop & Hourly Comp Rate.
 */
import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Plus, Save, Trash2, Edit2, Play, X, Loader2, CheckCircle, AlertCircle,
  Layout, Clock, Calendar, Trophy, Gift, Copy, Camera, ExternalLink,
  StopCircle, AlertTriangle, DollarSign, Moon, Flame, Crown, Sun, Layers
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { hasFeature } from '../../src/lib/commander/tierConfig';
import { SUBSCRIPTION_UPDATED_EVENT } from '../../src/lib/commander/routeGate';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession, getStaffData } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import { apiData, asArray, apiFailed, apiError, readJson } from '../../src/lib/commander/apiShape';
import { SatinButton, SatinPanel } from '../../src/components/commander/shared/Satin';

const OpenRoomWizardModal = dynamic(
  () => import('../../src/components/commander/ops/OpenRoomWizardModal'),
  { ssr: false }
);

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const PRESET_STEPS = [
  {
    title: 'Capture Or Build A Preset',
    body: 'Use Capture Live Floor To Save Your Active Room Layout In One Click, Or Build A Custom Preset With Tables, Promos, And Tournaments.',
    target: '[data-tour="rp-actions"]',
  },
  {
    title: 'Pin Physical Tables',
    body: 'Optionally Pin Specific Table Numbers To Each Game Type, Or Leave Unpinned To Auto-Assign Available Tables.',
  },
  {
    title: 'Launch With Conflict Preview',
    body: 'Tap Launch Now To Preview Occupied Tables And Conflicts Before Opening Games, Activating Promotions, And Scheduling Tournaments.',
  },
];

const STARTER_TEMPLATES = [
  {
    name: 'Weeknight Cash',
    description: 'Standard Evening Session, 3 Tables For Regular Weeknight Traffic',
    Icon: Moon,
    color: '#F2F7FF',
    tables: [
      { game_type_name: 'No Limit Hold\'em', short_code: 'NLH', stakes: '1/3', count: 2, max_players: 9, table_numbers: [] },
      { game_type_name: 'No Limit Hold\'em', short_code: 'NLH', stakes: '2/5', count: 1, max_players: 9, table_numbers: [] },
    ],
    promotions: [],
    tournaments: [],
  },
  {
    name: 'Weekend Warriors',
    description: 'Peak Hours, 6 Tables Across NLH And PLO For Maximum Action',
    Icon: Flame,
    color: '#EF4444',
    tables: [
      { game_type_name: 'No Limit Hold\'em', short_code: 'NLH', stakes: '1/3', count: 3, max_players: 9, table_numbers: [] },
      { game_type_name: 'No Limit Hold\'em', short_code: 'NLH', stakes: '2/5', count: 2, max_players: 9, table_numbers: [] },
      { game_type_name: 'Pot Limit Omaha', short_code: 'PLO', stakes: '2/5', count: 1, max_players: 9, table_numbers: [] },
    ],
    promotions: [],
    tournaments: [],
  },
  {
    name: 'Tournament Thursday',
    description: 'Cash Game + Weekly Freezeout Tournament Combo',
    Icon: Trophy,
    color: '#F2F7FF',
    tables: [
      { game_type_name: 'No Limit Hold\'em', short_code: 'NLH', stakes: '1/2', count: 2, max_players: 9, table_numbers: [] },
    ],
    promotions: [],
    tournaments: [
      { name: '$100 NLH Freezeout', tournament_type: 'freezeout', buyin_amount: 100, buyin_fee: 20, starting_chips: 15000, start_time: '19:00', guaranteed_pool: 2000, max_entries: null, allows_rebuys: false, allows_addon: false },
    ],
  },
  {
    name: 'High Stakes Night',
    description: '3 Premium Tables For High-Roller Action',
    Icon: Crown,
    color: '#F2F7FF',
    tables: [
      { game_type_name: 'No Limit Hold\'em', short_code: 'NLH', stakes: '5/10', count: 2, max_players: 9, table_numbers: [] },
      { game_type_name: 'Pot Limit Omaha', short_code: 'PLO', stakes: '5/10', count: 1, max_players: 9, table_numbers: [] },
    ],
    promotions: [],
    tournaments: [],
  },
  {
    name: 'Sunday Special',
    description: 'Full Day, Cash Games + Bounty Tournament For The Sunday Crowd',
    Icon: Sun,
    color: '#F2F7FF',
    tables: [
      { game_type_name: 'No Limit Hold\'em', short_code: 'NLH', stakes: '1/3', count: 2, max_players: 9, table_numbers: [] },
      { game_type_name: 'No Limit Hold\'em', short_code: 'NLH', stakes: '2/5', count: 1, max_players: 9, table_numbers: [] },
    ],
    promotions: [],
    tournaments: [
      { name: '$200 Bounty Special', tournament_type: 'bounty', buyin_amount: 200, buyin_fee: 30, starting_chips: 20000, start_time: '14:00', guaranteed_pool: 5000, max_entries: null, allows_rebuys: false, allows_addon: false },
    ],
  },
  {
    name: 'Minimal Monday',
    description: 'Single Table For Slow Nights, Low Overhead, Easy To Manage',
    Icon: Layers,
    color: '#9FB3C8',
    tables: [
      { game_type_name: 'No Limit Hold\'em', short_code: 'NLH', stakes: '1/2', count: 1, max_players: 9, table_numbers: [] },
    ],
    promotions: [],
    tournaments: [],
  },
];

function extractErrorMessage(json, fallback) {
  if (!json || typeof json !== 'object') return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error === 'object' && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  return fallback;
}

function formatTime12h(hhmm) {
  if (!hhmm || !/^\d{1,2}:\d{2}/.test(String(hhmm))) return '';
  const [hRaw, mRaw] = String(hhmm).split(':').map(Number);
  const h = Number.isFinite(hRaw) ? hRaw : 0;
  const m = Number.isFinite(mRaw) ? mRaw : 0;
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return `${h12}:${String(m).padStart(2, '0')} ${period}`;
}

export default function DailyPresetsPage() {
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => { busEmit.sessionStart('commander-room-presets'); }, []);
  const router = useRouter();
  const [presets, setPresets] = useState([]);
  const [gameTypes, setGameTypes] = useState([]);
  const [promotions, setPromotions] = useState([]);
  const [venueTables, setVenueTables] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [applying, setApplying] = useState(null);
  const [saving, setSaving] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const editorHeading = useRef(null);
  function focusPresetEditor() {
    const heading = editorHeading.current;
    if (!heading) return;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: 'center' });
  }
  function openPresetEditor() {
    if (showForm) focusPresetEditor();
    else setShowForm(true);
  }
  useEffect(() => {
    if (showForm) focusPresetEditor();
  }, [showForm]);

  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);
  const [launchNotice, setLaunchNotice] = useState(null);
  const [showOpenRoomWizard, setShowOpenRoomWizard] = useState(false);
  const [openingPresetId, setOpeningPresetId] = useState('');
  const [staff, setStaff] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [currentTier, setCurrentTier] = useState('home_game');
  const [tierKnown, setTierKnown] = useState(false);

  // Hard Stop state
  const [hardStopEnabled, setHardStopEnabled] = useState(false);
  const [hardStopTime, setHardStopTime] = useState('23:00');
  const [hardStopSaving, setHardStopSaving] = useState(false);
  const [hardStopSuccess, setHardStopSuccess] = useState(null);
  const [hardStopDirty, setHardStopDirty] = useState(false);

  // Auto Comp state
  const [autoCompRate, setAutoCompRate] = useState(0);
  const [autoCompSaving, setAutoCompSaving] = useState(false);
  const [autoCompSuccess, setAutoCompSuccess] = useState(null);
  const [autoCompDirty, setAutoCompDirty] = useState(false);

  // Form state
  const [form, setForm] = useState({
    name: '',
    description: '',
    tables: [],
    promotions: [],
    tournaments: [],
    start_time: '',
    day_of_week: [],
  });

  const syncTier = useCallback((expectedVenueId) => {
    try {
      const sub = JSON.parse(localStorage.getItem('commander_subscription') || '{}') || {};
      const matches = !expectedVenueId || !sub.venue_id || String(sub.venue_id) === String(expectedVenueId);
      if (matches && sub.tier) {
        setCurrentTier(sub.tier);
        setTierKnown(true);
      } else {
        setTierKnown(false);
      }
    } catch (e) {
      console.warn('[room-presets.js]', e);
      setTierKnown(false);
    }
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
      setVenueName(s.venue_name || '');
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

  // Fetch hard stop & hourly comp settings
  useEffect(() => {
    if (!staff) return undefined;
    const ctrl = new AbortController();
    commanderFetch('/api/commander/settings', { signal: ctrl.signal })
      .then((r) => readJson(r))
      .then((data) => {
        const d = apiData(data);
        if (Object.keys(d).length > 0) {
          setHardStopEnabled(Boolean(d.hard_stop_enabled));
          setHardStopTime(d.hard_stop_time || '23:00');
          setAutoCompRate(parseFloat(d.auto_comp_rate) || 0);
        }
      })
      .catch((e) => { if (e?.name !== 'AbortError') console.warn('[room-presets.js]', e?.message || e); });
    return () => ctrl.abort();
  }, [staff]);

  // RP-P0-2: Works on both PIN-terminal and owner sessions (manager/owner role required by PUT /api/commander/settings)
  async function handleHardStopSave() {
    if (staff?.role !== 'owner' && staff?.role !== 'manager') {
      setError('Manager Or Owner Role Required To Save Settings');
      return;
    }
    setHardStopSaving(true);
    setError(null);
    try {
      const res = await commanderFetch('/api/commander/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hard_stop_enabled: hardStopEnabled, hard_stop_time: hardStopTime }),
      });
      const data = await readJson(res);
      if (apiFailed(res, data)) {
        setError(extractErrorMessage(data, 'Failed To Save Hard Stop Settings'));
        return;
      }
      setHardStopDirty(false);
      setHardStopSuccess('Hard Stop Reminder Saved');
      broadcastChange('settings');
      setTimeout(() => setHardStopSuccess(null), 3500);
    } catch (e) {
      console.warn('[room-presets.js]', e);
      setError('Action Failed. Please Check Your Connection And Try Again.');
    } finally {
      setHardStopSaving(false);
    }
  }

  // RP-P0-2: Works on both PIN-terminal and owner sessions (manager/owner role required by PUT /api/commander/settings)
  async function handleAutoCompSave() {
    if (staff?.role !== 'owner' && staff?.role !== 'manager') {
      setError('Manager Or Owner Role Required To Save Settings');
      return;
    }
    setAutoCompSaving(true);
    setError(null);
    try {
      const res = await commanderFetch('/api/commander/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ auto_comp_rate: autoCompRate }),
      });
      const data = await readJson(res);
      if (apiFailed(res, data)) {
        setError(extractErrorMessage(data, 'Failed To Save Hourly Comp Rate'));
        return;
      }
      setAutoCompDirty(false);
      setAutoCompSuccess('Hourly Comp Rate Saved');
      broadcastChange('settings');
      setTimeout(() => setAutoCompSuccess(null), 3500);
    } catch (e) {
      console.warn('[room-presets.js]', e);
      setError('Action Failed. Please Check Your Connection And Try Again.');
    } finally {
      setAutoCompSaving(false);
    }
  }

  const fetchData = useCallback(async (signal) => {
    try {
      const stored = getStaffData();
      const vId = stored?.venue_id || staff?.venue_id;
      if (!vId) return;
      const opts = signal instanceof AbortSignal ? { signal } : {};
      const [presetsRes, typesRes, promosRes, tablesRes] = await Promise.all([
        commanderFetch(`/api/commander/room-presets?venue_id=${vId}`, opts),
        commanderFetch(`/api/commander/game-types?venue_id=${vId}`, opts).catch(() => null),
        commanderFetch(`/api/commander/promotions?venue_id=${vId}&status=all`, opts).catch(() => null),
        commanderFetch(`/api/commander/tables?venue_id=${vId}`, opts).catch(() => null),
      ]);

      const [presetsJson, typesJson, promosJson, tablesJson] = await Promise.all([
        readJson(presetsRes),
        typesRes ? readJson(typesRes) : Promise.resolve(null),
        promosRes ? readJson(promosRes) : Promise.resolve(null),
        tablesRes ? readJson(tablesRes) : Promise.resolve(null),
      ]);

      if (apiFailed(presetsRes, presetsJson)) {
        setLoadError(apiError(presetsRes, presetsJson, 'Daily Presets'));
      } else {
        setLoadError('');
        setPresets(asArray(presetsJson?.data));
      }

      if (typesJson?.success) {
        const gtList = Array.isArray(typesJson.data)
          ? asArray(typesJson.data)
          : asArray(apiData(typesJson).game_types);
        setGameTypes(gtList);
      }

      if (promosJson?.success) {
        const pList = Array.isArray(promosJson.data)
          ? asArray(promosJson.data)
          : asArray(apiData(promosJson).promotions);
        setPromotions(pList);
      }

      if (tablesJson?.success) {
        const tList = Array.isArray(tablesJson.data)
          ? asArray(tablesJson.data)
          : asArray(apiData(tablesJson).tables);
        setVenueTables(tList.sort((a, b) => Number(a.table_number) - Number(b.table_number)));
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      console.warn('[room-presets.js]', err);
      setLoadError('Could Not Load Daily Presets');
    } finally {
      setLoading(false);
    }
  }, [staff]);

  useEffect(() => {
    if (!staff) return undefined;
    const ctrl = new AbortController();
    fetchData(ctrl.signal);
    return () => ctrl.abort();
  }, [staff, fetchData]);

  // Commander Data Bus - wrap callback to avoid passing entity string as AbortSignal
  const venueId = staff?.venue_id || '';
  useCommanderSync(venueId, () => fetchData(), { entities: ['settings', 'tables', 'tournaments'] });

  // Compute live pre-launch conflict diff against current venueTables (RP-P1-1)
  function computePreLaunchDiff(preset) {
    const availSet = new Set(venueTables.filter((t) => t.status === 'available').map((t) => Number(t.table_number)));
    const occupiedSet = new Set(venueTables.filter((t) => t.status !== 'available').map((t) => Number(t.table_number)));
    let requested = 0;
    let willOpen = 0;
    const conflicts = [];
    const claimed = new Set();

    for (const row of (preset.tables || [])) {
      const pinned = asArray(row.table_numbers).map(Number).filter((n) => Number.isFinite(n) && n > 0);
      if (pinned.length > 0) {
        requested += pinned.length;
        for (const num of pinned) {
          if (availSet.has(num) && !claimed.has(num)) {
            claimed.add(num);
            willOpen++;
          } else {
            conflicts.push(`T${num} (${occupiedSet.has(num) ? 'In Use' : 'Unavailable'})`);
          }
        }
      } else {
        const cnt = Math.max(1, parseInt(row.count, 10) || 1);
        requested += cnt;
        for (let i = 0; i < cnt; i++) {
          const nextNum = [...availSet].find((n) => !claimed.has(n));
          if (nextNum !== undefined) {
            claimed.add(nextNum);
            willOpen++;
          }
        }
      }
    }

    return {
      requested,
      willOpen,
      availableTotal: availSet.size,
      occupiedTotal: occupiedSet.size,
      conflicts,
      shortfall: Math.max(0, requested - willOpen),
    };
  }

  async function handleApply(preset) {
    const tableCount = getTotalTables(preset.tables);
    const promoCount = (preset.promotions || []).length;
    const tourneyCount = (preset.tournaments || []).length;
    const parts = [];
    if (tableCount > 0) parts.push(`${tableCount} Table${tableCount !== 1 ? 's' : ''}`);
    if (promoCount > 0) parts.push(`${promoCount} Promotion${promoCount !== 1 ? 's' : ''}`);
    if (tourneyCount > 0) parts.push(`${tourneyCount} Tournament${tourneyCount !== 1 ? 's' : ''}`);

    const diff = computePreLaunchDiff(preset);
    let diffSummary = '';
    if (tableCount > 0 && venueTables.length > 0) {
      diffSummary = ` Live Floor: ${diff.availableTotal} Available, ${diff.occupiedTotal} Occupied - Will Open ${diff.willOpen} Of ${diff.requested} Requested Tables.`;
      if (diff.conflicts.length > 0) {
        diffSummary += ` Pinned Conflicts: ${diff.conflicts.join(', ')}.`;
      }
    }

    // RP-P0-6: Use non-blocking ConfirmModal instead of blocking browser dialog
    const confirmed = await requestConfirm({
      title: `Launch "${preset.name}"?`,
      message: `This Will Activate: ${parts.join(', ') || 'Nothing Configured'}.${diffSummary}`,
      confirmLabel: 'Launch Now',
      variant: diff.shortfall > 0 ? 'danger' : 'primary',
    });
    if (!confirmed) return;

    setApplying(preset.id);
    setError(null);
    setLaunchNotice(null);
    try {
      const res = await commanderFetch(`/api/commander/room-presets?id=${preset.id}&action=apply`, {
        method: 'POST',
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        if (res.status === 409 && json.error?.code === 'OPEN_DAY_REQUIRED') {
          setOpeningPresetId(String(preset.id));
          setShowOpenRoomWizard(true);
          return;
        }
        setError(extractErrorMessage(json, 'Failed To Apply Preset'));
        return;
      }

      const d = apiData(json);
      const results = [];
      if (d.games_opened > 0) results.push(`${d.games_opened} Games Opened`);
      if (d.promotions_activated > 0) results.push(`${d.promotions_activated} Promotions Activated`);
      if (d.tournaments_created > 0) results.push(`${d.tournaments_created} Tournaments Created`);
      const warnings = asArray(d.warnings);

      setLaunchNotice({
        presetName: preset.name,
        summary: results.join(', ') || 'No New Games Or Promos Activated',
        warnings,
        gamesOpened: Number(d.games_opened) || 0,
      });
      fetchData();
      broadcastChange('tables');
      broadcastChange('games');
      broadcastChange('tournaments');
      broadcastChange('settings');
    } catch (err) {
      console.warn('[room-presets.js] Apply error:', err);
      setError('Failed To Apply Preset. Please Check Your Connection And Try Again.');
    } finally {
      setApplying(null);
    }
  }

  // RP-P1-2: 1-Click "Capture Live Floor As Preset"
  function handleCaptureLiveFloor() {
    const activeTables = venueTables.filter((t) => t.status === 'in_use' && t.mode !== 'inactive');
    const activePromoIds = promotions.filter((p) => p.is_active).map((p) => p.id);

    if (activeTables.length === 0 && activePromoIds.length === 0) {
      setError('No Live Tables Or Active Promotions On The Floor Right Now To Capture');
      return;
    }

    const grouped = new Map();
    for (const t of activeTables) {
      const code = String(t.game_type || 'NLH').toUpperCase();
      const stakes = String(t.stakes || '').trim();
      const key = `${code}|${stakes}`;
      const matchedGt = gameTypes.find(
        (g) => String(g.short_code || '').toUpperCase() === code && String(g.stakes || '').trim() === stakes
      );
      if (!grouped.has(key)) {
        grouped.set(key, {
          game_type_id: matchedGt?.id || '',
          game_type_name: matchedGt?.name || code,
          short_code: code,
          stakes,
          count: 0,
          min_buyin: matchedGt?.min_buyin || 100,
          max_buyin: matchedGt?.max_buyin || 0,
          max_players: matchedGt?.max_players || t.max_seats || 9,
          table_numbers: [],
        });
      }
      const entry = grouped.get(key);
      entry.count += 1;
      if (t.table_number != null) entry.table_numbers.push(Number(t.table_number));
    }

    const capturedRows = [...grouped.values()].map((row) => ({
      ...row,
      table_numbers: row.table_numbers.sort((a, b) => a - b),
    }));

    setForm({
      name: 'Captured Floor Layout',
      description: `Captured ${activeTables.length} Active Table${activeTables.length !== 1 ? 's' : ''}${activePromoIds.length > 0 ? ` And ${activePromoIds.length} Active Promo${activePromoIds.length !== 1 ? 's' : ''}` : ''}`,
      tables: capturedRows,
      promotions: activePromoIds,
      tournaments: [],
      start_time: '',
      day_of_week: [],
    });
    setEditingId(null);
    setError(null);
    openPresetEditor();
    setSuccess('Live Floor Captured Into Preset Builder. Review And Save Below.');
    setTimeout(() => setSuccess(null), 4000);
  }

  // RP-P1-3: Clone Preset
  function handleClonePreset(preset) {
    setForm({
      name: `Copy Of ${preset.name}`,
      description: preset.description || '',
      tables: asArray(preset.tables).map((t) => ({ ...t, table_numbers: asArray(t.table_numbers) })),
      promotions: [...asArray(preset.promotions)],
      tournaments: asArray(preset.tournaments).map((t) => ({ ...t })),
      start_time: preset.auto_apply_schedule?.start_time || '',
      day_of_week: [...asArray(preset.auto_apply_schedule?.day_of_week)],
    });
    setEditingId(null);
    setError(null);
    openPresetEditor();
  }

  // ── Table row helpers ──
  function addTableRow() {
    setForm((prev) => ({
      ...prev,
      tables: [
        ...prev.tables,
        { game_type_id: '', game_type_name: '', short_code: '', stakes: '', count: 1, min_buyin: 100, max_buyin: 0, max_players: 9, table_numbers: [] },
      ],
    }));
  }

  function updateTableRow(idx, field, value) {
    setForm((prev) => {
      const tables = [...prev.tables];
      tables[idx] = { ...tables[idx], [field]: value };
      if (field === 'game_type_id' && value) {
        const gt = gameTypes.find((g) => String(g.id) === String(value));
        if (gt) {
          tables[idx] = {
            ...tables[idx],
            game_type_id: gt.id,
            game_type_name: gt.name,
            short_code: gt.short_code,
            stakes: gt.stakes,
            min_buyin: gt.min_buyin,
            max_buyin: gt.max_buyin,
            max_players: gt.max_players,
          };
        }
      }
      return { ...prev, tables };
    });
  }

  function togglePinnedTableNumber(idx, tableNumber) {
    setForm((prev) => {
      const tables = [...prev.tables];
      const row = { ...tables[idx] };
      const current = asArray(row.table_numbers).map(Number);
      const next = current.includes(tableNumber)
        ? current.filter((n) => n !== tableNumber)
        : [...current, tableNumber].sort((a, b) => a - b);
      row.table_numbers = next;
      if (next.length > 0) row.count = next.length;
      tables[idx] = row;
      return { ...prev, tables };
    });
  }

  function removeTableRow(idx) {
    setForm((prev) => ({ ...prev, tables: prev.tables.filter((_, i) => i !== idx) }));
  }

  // ── Tournament template helpers ──
  function addTournament() {
    setForm((prev) => ({
      ...prev,
      tournaments: [
        ...prev.tournaments,
        {
          name: '',
          tournament_type: 'freezeout',
          buyin_amount: 0,
          buyin_fee: 0,
          starting_chips: 10000,
          start_time: '',
          guaranteed_pool: 0,
          max_entries: null,
          allows_rebuys: false,
          allows_addon: false,
        },
      ],
    }));
  }

  function updateTournament(idx, field, value) {
    setForm((prev) => {
      const tournaments = [...prev.tournaments];
      tournaments[idx] = { ...tournaments[idx], [field]: value };
      return { ...prev, tournaments };
    });
  }

  function removeTournament(idx) {
    setForm((prev) => ({ ...prev, tournaments: prev.tournaments.filter((_, i) => i !== idx) }));
  }

  // ── Promotion toggle ──
  function togglePromotion(promoId) {
    setForm((prev) => ({
      ...prev,
      promotions: prev.promotions.includes(promoId)
        ? prev.promotions.filter((id) => id !== promoId)
        : [...prev.promotions, promoId],
    }));
  }

  // ── Day toggle ──
  function toggleDay(dayNum) {
    setForm((prev) => ({
      ...prev,
      day_of_week: prev.day_of_week.includes(dayNum)
        ? prev.day_of_week.filter((d) => d !== dayNum)
        : [...prev.day_of_week, dayNum].sort(),
    }));
  }

  // ── Save (with double-submit lock RP-P0-7) ──
  async function handleSave() {
    if (saving) return;
    if (!form.name.trim()) { setError('Preset Name Required'); return; }
    if (form.tables.length === 0 && form.promotions.length === 0 && form.tournaments.length === 0) {
      setError('Add At Least One Table, Promotion, Or Tournament Configuration');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const url = editingId ? `/api/commander/room-presets?id=${editingId}` : '/api/commander/room-presets';
      const res = await commanderFetch(url, {
        method: editingId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, name: form.name.trim(), description: form.description.trim() }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setError(extractErrorMessage(json, 'Failed To Save Preset'));
        return;
      }
      setSuccess(editingId ? 'Preset Updated' : 'Preset Created');
      setTimeout(() => setSuccess(null), 3500);
      setShowForm(false);
      setEditingId(null);
      resetForm();
      fetchData();
      broadcastChange('settings');
    } catch {
      setError('Failed To Save Preset. Please Check Your Connection And Try Again.');
    } finally {
      setSaving(false);
    }
  }

  // RP-P0-6 + RP-P0-7: ConfirmModal + surface delete errors
  async function handleDelete(preset) {
    const confirmed = await requestConfirm({
      title: `Delete "${preset.name}"?`,
      message: 'This Preset Will Be Permanently Removed. This Cannot Be Undone.',
      confirmLabel: 'Delete Preset',
      variant: 'danger',
    });
    if (!confirmed) return;

    setError(null);
    try {
      const res = await commanderFetch(`/api/commander/room-presets?id=${preset.id}`, {
        method: 'DELETE',
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setError(extractErrorMessage(json, 'Failed To Delete Preset'));
        return;
      }
      setSuccess(`"${preset.name}" Deleted`);
      setTimeout(() => setSuccess(null), 3000);
      fetchData();
      broadcastChange('settings');
    } catch (err) {
      console.warn(err);
      setError('Action Failed. Please Check Your Connection And Try Again.');
    }
  }

  function startEdit(preset) {
    setForm({
      name: preset.name,
      description: preset.description || '',
      tables: asArray(preset.tables).map((t) => ({ ...t, table_numbers: asArray(t.table_numbers) })),
      promotions: [...asArray(preset.promotions)],
      tournaments: asArray(preset.tournaments).map((t) => ({ ...t })),
      start_time: preset.auto_apply_schedule?.start_time || '',
      day_of_week: [...asArray(preset.auto_apply_schedule?.day_of_week)],
    });
    setEditingId(preset.id);
    setError(null);
    openPresetEditor();
  }

  function resetForm() {
    setForm({ name: '', description: '', tables: [], promotions: [], tournaments: [], start_time: '', day_of_week: [] });
  }

  function getTotalTables(tables) {
    return asArray(tables).reduce((sum, t) => {
      const pinned = asArray(t.table_numbers);
      return sum + (pinned.length > 0 ? pinned.length : (t.count || 1));
    }, 0);
  }

  function getPromoName(id) {
    const p = promotions.find((pr) => String(pr.id) === String(id));
    return p ? p.name : 'Unknown';
  }

  const canManage = ['owner', 'manager', 'admin'].includes(String(staff?.role || '').toLowerCase());
  const canOpenRoom = ['owner', 'manager', 'dualrate', 'floor', 'admin'].includes(String(staff?.role || '').toLowerCase());
  const canHardStop = tierKnown && hasFeature(currentTier, 'hard_stop');
  const availableTablesCount = venueTables.filter((t) => t.status === 'available').length;
  const openTablesCount = venueTables.filter((t) => t.status === 'in_use').length;

  return (
    <CommanderLayout title={`Daily Presets | ${venueName || 'Commander'}`} backHref="/commander/dashboard?card=staff">
      <CobaltWorkspace section="staff">
      <>
        <SEOHead
          title="Commander - Room Presets"
          description="Club Commander Poker Room Management Tool."
          noindex={true}
        />
        <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
          <PageBar
            title="Daily Presets"
            summary={canHardStop
              ? 'Launch Tables, Promotions, And Daily Tournaments In One Click, Capture Your Live Floor Layout, And Configure Hard Stop And Comp Rate Controls.'
              : 'Launch Tables, Promotions, And Daily Tournaments In One Click, Capture Your Live Floor Layout, And Configure Comp Rate Controls.'}
            steps={PRESET_STEPS}
            className="bg-[#0A1829] border-b border-[#445E77] px-4 py-2"
          >
            <div className="flex items-center gap-2 flex-wrap" data-tour="rp-actions">
              {venueTables.length > 0 && (
                <span className="text-xs px-2.5 py-1 rounded-lg bg-[#132A42] border border-[#445E77] text-[#BDD0E2] font-medium">
                  {openTablesCount} Open / {availableTablesCount} Available
                </span>
              )}
              {canOpenRoom && !showForm && (
                <SatinButton variant="primary"
                  type="button"
                  onClick={() => { setOpeningPresetId(''); setShowOpenRoomWizard(true); }}
                  className="flex items-center gap-1.5 px-3 py-2 border border-[#1054AE]/60 text-[#F2F7FF] rounded-xl text-xs font-semibold hover:bg-[#132240]"
                >
                  <Sun className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" /> Open Room Wizard
                </SatinButton>
              )}
              {canManage && !showForm && (
                <>
                  <SatinButton variant="secondary"
                    onClick={handleCaptureLiveFloor}
                    className="flex items-center gap-1.5 px-3 py-2 border border-[#5A7590] text-[#F2F7FF] rounded-xl text-xs font-semibold hover:bg-[#1B3753]"
                  >
                    <Camera className="w-4 h-4" /> Capture Live Floor
                  </SatinButton>
                  <SatinButton variant="primary"
                    onClick={() => { resetForm(); setEditingId(null); openPresetEditor(); }}
                    className="flex items-center gap-1.5 px-4 py-2 text-white rounded-xl text-xs font-semibold hover:bg-[#0A4AA8]"
                  >
                    <Plus className="w-4 h-4" /> New Preset
                  </SatinButton>
                </>
              )}
            </div>
          </PageBar>

          <main className="max-w-7xl mx-auto px-4 py-4 space-y-5">
            {!loading && !loadError && <CobaltMetrics items={[
              { label: 'Saved Presets', value: presets.length, icon: Layers },
              { label: 'Open Tables', value: openTablesCount, icon: Layout },
              { label: 'Available Tables', value: availableTablesCount, icon: CheckCircle },
            ]} />}
            {loadError && <LoadError message={loadError} onRetry={() => fetchData()} />}

            {success && (
              <div className="p-3 bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl text-sm text-[#F2F7FF] font-medium flex items-center gap-2">
                <CheckCircle className="w-4 h-4 flex-shrink-0" />
                <span>{success}</span>
              </div>
            )}

            {launchNotice && (
              <div className={`p-4 rounded-xl border space-y-2 ${
                launchNotice.warnings.length > 0 && launchNotice.gamesOpened === 0
                  ? 'bg-[#1054AE]/10 border-[#1054AE]/40 text-[#F2F7FF]'
                  : 'bg-[#1054AE]/10 border-[#1054AE]/40 text-[#F2F7FF]'
              }`}>
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    {launchNotice.warnings.length > 0 && launchNotice.gamesOpened === 0
                      ? <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                      : <CheckCircle className="w-4 h-4 flex-shrink-0" />}
                    <span>&ldquo;{launchNotice.presetName}&rdquo; - {launchNotice.summary}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <SatinButton variant="primary"
                      onClick={() => router.push('/commander/tables')}
                      className="px-3 py-1.5 rounded-lg text-white text-xs font-semibold flex items-center gap-1.5 hover:bg-[#0A4AA8]"
                    >
                      View Open Tables <ExternalLink className="w-3.5 h-3.5" />
                    </SatinButton>
                    <button
                      onClick={() => setLaunchNotice(null)}
                      aria-label="Dismiss Launch Notice"
                      className="p-1 rounded hover:bg-white/10"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                {launchNotice.warnings.length > 0 && (
                  <ul className="text-xs text-[#BDD0E2] list-disc pl-5 space-y-0.5">
                    {launchNotice.warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {hardStopSuccess && (
              <div className="p-3 bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl text-sm text-[#F2F7FF] font-medium flex items-center gap-2">
                <CheckCircle className="w-4 h-4 flex-shrink-0" />
                <span>{hardStopSuccess}</span>
              </div>
            )}
            {error && (
              <div className="p-3 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-xl text-sm text-[#EF4444] flex items-center gap-2">
                <AlertCircle className="w-4 h-4 flex-shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <CobaltDisclosure title="Room Operating Settings" defaultOpen>
            {/* Hard Stop Countdown Reminder - Charity accounts only (RP-P0-4 honest UI copy) */}
            {canHardStop && canManage && (
              <div className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
                <div className="p-4 border-b border-[#445E77] flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 bg-[#EF4444]/10 rounded-lg flex items-center justify-center">
                      <StopCircle className="w-5 h-5 text-[#EF4444]" />
                    </div>
                    <div>
                      <h2 className="font-semibold text-white">Hard Stop Reminder &amp; Countdown</h2>
                      <p className="text-xs text-[#BDD0E2]">Displays Dashboard Countdown Alert For Scheduled Closing Time (Manual Close Day Required)</p>
                    </div>
                  </div>
                  {hardStopDirty && (
                    <SatinButton variant="primary"
                      onClick={handleHardStopSave}
                      disabled={hardStopSaving}
                      className="px-4 py-2 text-white rounded-xl text-sm font-medium flex items-center gap-2 disabled:opacity-50 hover:bg-[#0A4AA8]"
                    >
                      {hardStopSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Save
                    </SatinButton>
                  )}
                </div>
                <div className="p-4 space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="font-medium text-white">Enable Hard Stop Reminder</p>
                      <p className="text-sm text-[#BDD0E2]">Alert Floor Staff On Dashboard Before Target Closing Time</p>
                    </div>
                    <SatinButton variant={hardStopEnabled ? 'primary' : 'secondary'}
                      type="button"
                      role="switch"
                      aria-checked={hardStopEnabled}
                      aria-label="Toggle Hard Stop Reminder"
                      onClick={() => { setHardStopEnabled(!hardStopEnabled); setHardStopDirty(true); }}
                      className={`w-12 h-7 rounded-full border transition-colors relative ${
                        hardStopEnabled ? 'border-[#1054AE]' : 'border-[#5A7590]'
                      }`}
                    >
                      <span className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${hardStopEnabled ? 'right-1' : 'left-1'}`} />
                    </SatinButton>
                  </div>
                  {hardStopEnabled && (
                    <>
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="font-medium text-white">Target Stop Time</p>
                          <p className="text-sm text-[#BDD0E2]">Dashboard Countdown Triggers 30 Minutes Prior</p>
                        </div>
                        <input
                          type="time"
                          value={hardStopTime}
                          onChange={(e) => { setHardStopTime(e.target.value); setHardStopDirty(true); }}
                          className="h-10 px-3 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white text-center focus:outline-none focus:border-[#1054AE]"
                          style={{ colorScheme: 'dark' }}
                        />
                      </div>
                      <div className="p-3 bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-lg flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 text-[#F2F7FF] mt-0.5 flex-shrink-0" />
                        <p className="text-xs text-[#F2F7FF]">
                          Reminder Only: At {formatTime12h(hardStopTime) || 'The Set Time'}, Floor Staff Must Open Close Day To Force Close Open Tables And Lock The Room.
                        </p>
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}

            {/* Hourly Comp Rate */}
            {(!tierKnown || hasFeature(currentTier, 'comps')) && canManage && (
              <div className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
                <div className="p-4 border-b border-[#445E77] flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-[#1054AE]/15 flex items-center justify-center">
                      <DollarSign className="w-5 h-5 text-[#F2F7FF]" />
                    </div>
                    <div>
                      <h2 className="font-semibold text-white">Hourly Comp Rate</h2>
                      <p className="text-xs text-[#BDD0E2]">Auto-Award Comps To Seated Cash Players Per Hour</p>
                    </div>
                  </div>
                  {autoCompDirty && (
                    <SatinButton variant="primary"
                      onClick={handleAutoCompSave}
                      disabled={autoCompSaving}
                      className="px-4 py-2 text-white rounded-xl text-sm font-medium flex items-center gap-2 disabled:opacity-50"
                    >
                      {autoCompSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Save
                    </SatinButton>
                  )}
                </div>
                <div className="p-4 space-y-4">
                  <div>
                    <p className="text-sm text-[#BDD0E2] mb-2">Select Rate Per Hour Of Play</p>
                    <div className="flex flex-wrap gap-2">
                      {[0, 0.5, 1, 1.5, 2].map((rate) => (
                        <SatinButton variant="primary"
                          key={rate}
                          onClick={() => { setAutoCompRate(rate); setAutoCompDirty(true); }}
                          className={`px-4 py-2.5 rounded-xl text-sm font-medium border transition-all ${
                            autoCompRate === rate
                              ? 'border-[#1054AE] text-[#F2F7FF]'
                              : 'border-[#5A7590] text-[#BDD0E2] hover:border-[#1054AE]/50'
                          }`}
                        >
                          {rate === 0 ? 'Off' : `$${rate.toFixed(2)}/hr`}
                        </SatinButton>
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <p className="text-sm text-[#BDD0E2]">Custom:</p>
                    <div data-search-shell="" className="flex items-center bg-[#071420] border border-[#5A7590] rounded-xl overflow-hidden">
                      <span className="pl-3 text-sm text-[#BDD0E2]">$</span>
                      <input
                        type="number"
                        value={autoCompRate || ''}
                        onChange={(e) => { setAutoCompRate(parseFloat(e.target.value) || 0); setAutoCompDirty(true); }}
                        step="0.25"
                        min="0"
                        max="50"
                        placeholder="0.00"
                        className="w-20 px-2 py-2 bg-transparent text-sm text-white focus:outline-none"
                      />
                      <span className="pr-3 text-sm text-[#BDD0E2]">/hr</span>
                    </div>
                  </div>
                  {autoCompRate > 0 && (
                    <div className="p-3 bg-[#1054AE]/10 rounded-lg flex items-start gap-2">
                      <DollarSign className="w-4 h-4 text-[#F2F7FF] mt-0.5 flex-shrink-0" />
                      <p className="text-xs text-[#F2F7FF]">
                        Players Automatically Earn <strong>${autoCompRate.toFixed(2)}</strong> In Comps For Every Hour Seated At A Cash Game Table.
                      </p>
                    </div>
                  )}
                  {autoCompSuccess && (
                    <div className="p-3 bg-[#1054AE]/10 rounded-lg flex items-center gap-2">
                      <CheckCircle className="w-4 h-4 text-[#F2F7FF]" />
                      <p className="text-xs text-[#F2F7FF]">{autoCompSuccess}</p>
                    </div>
                  )}
                </div>
              </div>
            )}

            </CobaltDisclosure>

            {/* CREATE / EDIT DAILY PRESET FORM */}
            {showForm && canManage && (
              <div className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
                <div className="p-4 border-b border-[#445E77] flex items-center justify-between">
                  <h2 ref={editorHeading} tabIndex={-1} className="font-semibold text-white">{editingId ? 'Edit Daily Preset' : 'Create Daily Preset'}</h2>
                  <button
                    onClick={() => { setShowForm(false); setEditingId(null); }}
                    aria-label="Close Preset Form"
                    className="p-1.5 hover:bg-[#132A42] rounded-lg"
                  >
                    <X className="w-5 h-5 text-[#BDD0E2]" />
                  </button>
                </div>
                <div className="p-4 space-y-6">
                  {/* Name + Description */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs text-[#BDD0E2] uppercase font-semibold">Preset Name *</label>
                      <input
                        value={form.name}
                        onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                        placeholder="Friday Night"
                        className="w-full mt-1 px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE]"
                      />
                    </div>
                    <div>
                      <label className="text-xs text-[#BDD0E2] uppercase font-semibold">Description</label>
                      <input
                        value={form.description}
                        onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
                        placeholder="Peak Hours Config"
                        className="w-full mt-1 px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE]"
                      />
                    </div>
                  </div>

                  {/* SECTION 1: TABLE CONFIGURATION (with optional Physical Table-Number Mapping RP-P1-1) */}
                  <div className="border border-[#445E77] rounded-xl overflow-hidden">
                    <div className="p-3 bg-[#0C55C0]/5 border-b border-[#445E77] flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Layout className="w-4 h-4 text-[#F2F7FF]" />
                        <span className="text-sm font-semibold text-white">Tables</span>
                        {form.tables.length > 0 && <span className="text-xs text-[#BDD0E2]">({getTotalTables(form.tables)} Total)</span>}
                      </div>
                      <button
                        onClick={addTableRow}
                        className="text-xs text-[#F2F7FF] hover:text-[#F2F7FF]/80 font-semibold flex items-center gap-1"
                      >
                        <Plus className="w-3.5 h-3.5" /> Add Game Row
                      </button>
                    </div>
                    <div className="p-3">
                      {form.tables.length === 0 ? (
                        <p className="text-center text-sm text-[#BDD0E2] py-4">No Tables Configured</p>
                      ) : (
                        <div className="space-y-3">
                          {form.tables.map((row, idx) => {
                            const pinned = asArray(row.table_numbers).map(Number);
                            return (
                              <div key={idx} className="bg-[#132A42]/40 border border-[#2A4560] rounded-xl p-3 space-y-2.5">
                                <div className="flex items-center gap-2">
                                  {gameTypes.length > 0 ? (
                                    <select
                                      value={row.game_type_id || ''}
                                      onChange={(e) => updateTableRow(idx, 'game_type_id', e.target.value)}
                                      className="flex-1 px-2.5 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-sm text-white"
                                    >
                                      <option value="">{row.short_code ? `${row.short_code} ${row.stakes || ''}`.trim() : 'Select Game Type...'}</option>
                                      {gameTypes.map((gt) => (
                                        <option key={gt.id} value={gt.id}>{gt.short_code} - {gt.name} {gt.stakes}</option>
                                      ))}
                                    </select>
                                  ) : (
                                    <div className="flex-1 flex gap-2">
                                      <input
                                        value={row.short_code || ''}
                                        onChange={(e) => updateTableRow(idx, 'short_code', e.target.value.toUpperCase())}
                                        placeholder="NLH"
                                        className="w-20 px-2 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-sm text-white text-center placeholder-[#93A9C0]"
                                      />
                                      <input
                                        value={row.stakes || ''}
                                        onChange={(e) => updateTableRow(idx, 'stakes', e.target.value)}
                                        placeholder="1/3"
                                        className="flex-1 px-2 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-sm text-white placeholder-[#93A9C0]"
                                      />
                                    </div>
                                  )}
                                  <div className="w-20">
                                    <input
                                      type="number"
                                      value={pinned.length > 0 ? pinned.length : (row.count || 1)}
                                      min={1}
                                      max={20}
                                      disabled={pinned.length > 0}
                                      onChange={(e) => updateTableRow(idx, 'count', parseInt(e.target.value, 10) || 1)}
                                      className="w-full px-2 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-sm text-white text-center disabled:opacity-60"
                                    />
                                    <p className="text-xs text-[#BDD0E2] text-center mt-0.5">Tables</p>
                                  </div>
                                  <button
                                    onClick={() => removeTableRow(idx)}
                                    aria-label="Remove Table Row"
                                    className="p-2 hover:bg-[#EF4444]/10 rounded-lg"
                                  >
                                    <X className="w-4 h-4 text-[#EF4444]" />
                                  </button>
                                </div>

                                {!row.game_type_id && row.short_code && gameTypes.length > 0 && (
                                  <div className="flex flex-wrap gap-2 pl-1">
                                    <div className="flex items-center gap-1.5">
                                      <span className="text-xs text-[#BDD0E2] uppercase">Game:</span>
                                      <input
                                        value={row.short_code || ''}
                                        onChange={(e) => updateTableRow(idx, 'short_code', e.target.value.toUpperCase())}
                                        className="w-16 px-2 py-1 bg-[#132A42] border border-[#5A7590] rounded text-xs text-white text-center"
                                      />
                                    </div>
                                    <div className="flex items-center gap-1.5">
                                      <span className="text-xs text-[#BDD0E2] uppercase">Stakes:</span>
                                      <input
                                        value={row.stakes || ''}
                                        onChange={(e) => updateTableRow(idx, 'stakes', e.target.value)}
                                        className="w-20 px-2 py-1 bg-[#132A42] border border-[#5A7590] rounded text-xs text-white text-center"
                                      />
                                    </div>
                                    <div className="flex items-center gap-1.5 flex-1">
                                      <span className="text-xs text-[#BDD0E2] uppercase">Name:</span>
                                      <input
                                        value={row.game_type_name || ''}
                                        onChange={(e) => updateTableRow(idx, 'game_type_name', e.target.value)}
                                        placeholder="No Limit Hold'em"
                                        className="flex-1 px-2 py-1 bg-[#132A42] border border-[#5A7590] rounded text-xs text-white placeholder-[#93A9C0]"
                                      />
                                    </div>
                                  </div>
                                )}

                                {/* Physical Table Mapping Selector (RP-P1-1) */}
                                {venueTables.length > 0 && (
                                  <div className="pt-1 border-t border-[#2A4560]">
                                    <p className="text-xs text-[#9FB3C8] mb-1.5">
                                      Pin Physical Tables (Optional - Leave Unselected To Auto-Assign Available):
                                    </p>
                                    <div className="flex flex-wrap gap-1.5">
                                      {venueTables.map((vt) => {
                                        const tNum = Number(vt.table_number);
                                        const isPinned = pinned.includes(tNum);
                                        return (
                                          <SatinButton variant="primary"
                                            key={vt.id}
                                            type="button"
                                            onClick={() => togglePinnedTableNumber(idx, tNum)}
                                            className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors ${
                                              isPinned
                                                ? 'border-[#1054AE] text-[#F2F7FF]'
                                                : 'border-[#445E77] text-[#BDD0E2] hover:border-[#1054AE]/60'
                                            }`}
                                          >
                                            T{tNum}
                                          </SatinButton>
                                        );
                                      })}
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* SECTION 2: PROMOTIONS */}
                  <div className="border border-[#445E77] rounded-xl overflow-hidden">
                    <div className="p-3 bg-[#1054AE]/5 border-b border-[#445E77] flex items-center gap-2">
                      <Gift className="w-4 h-4 text-[#F2F7FF]" />
                      <span className="text-sm font-semibold text-white">Promotions To Activate</span>
                      {form.promotions.length > 0 && <span className="text-xs text-[#BDD0E2]">({form.promotions.length} Selected)</span>}
                    </div>
                    <div className="p-3">
                      {promotions.length === 0 ? (
                        <p className="text-center text-sm text-[#BDD0E2] py-4">No Promotions Created Yet. Create Promotions First On The Promotions Page.</p>
                      ) : (
                        <div className="space-y-1.5">
                          {promotions.map((promo) => (
                            <SatinButton variant={form.promotions.includes(promo.id) ? 'primary' : 'secondary'}
                              key={promo.id}
                              type="button"
                              onClick={() => togglePromotion(promo.id)}
                              className={`w-full flex items-center justify-between p-3 rounded-xl transition-all ${
                                form.promotions.includes(promo.id)
                                  ? 'border border-[#1054AE]'
                                  : 'border border-transparent hover:border-[#5A7590]'
                              }`}
                            >
                              <div className="flex items-center gap-3 text-left">
                                <div className={`w-5 h-5 rounded border-2 flex items-center justify-center ${
                                  form.promotions.includes(promo.id)
                                    ? 'bg-[#0C55C0] border-[#1054AE]'
                                    : 'border-[#5A7590]'
                                }`}>
                                  {form.promotions.includes(promo.id) && <CheckCircle className="w-3 h-3 text-white" />}
                                </div>
                                <div>
                                  <p className="text-sm font-medium text-white">{promo.name}</p>
                                  <p className="text-xs text-[#BDD0E2]">{promo.promotion_type?.replace(/_/g, ' ')}</p>
                                </div>
                              </div>
                              {promo.is_active && <span className="text-xs text-[#F2F7FF] font-medium">Active</span>}
                            </SatinButton>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* SECTION 3: TOURNAMENTS */}
                  <div className="border border-[#445E77] rounded-xl overflow-hidden">
                    <div className="p-3 bg-[#1054AE]/5 border-b border-[#445E77] flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Trophy className="w-4 h-4 text-[#F2F7FF]" />
                        <span className="text-sm font-semibold text-white">Tournaments To Create</span>
                        {form.tournaments.length > 0 && <span className="text-xs text-[#BDD0E2]">({form.tournaments.length})</span>}
                      </div>
                      <button
                        type="button"
                        onClick={addTournament}
                        className="text-xs text-[#F2F7FF] hover:text-[#F2F7FF]/80 font-semibold flex items-center gap-1"
                      >
                        <Plus className="w-3.5 h-3.5" /> Add
                      </button>
                    </div>
                    <div className="p-3">
                      {form.tournaments.length === 0 ? (
                        <p className="text-center text-sm text-[#BDD0E2] py-4">No Tournaments Configured</p>
                      ) : (
                        <div className="space-y-3">
                          {form.tournaments.map((tmpl, idx) => (
                            <div key={idx} className="bg-[#132A42]/30 rounded-xl p-3 space-y-3">
                              <div className="flex items-center justify-between">
                                <span className="text-xs text-[#F2F7FF] font-bold uppercase">Tournament {idx + 1}</span>
                                <button
                                  type="button"
                                  onClick={() => removeTournament(idx)}
                                  aria-label="Remove Tournament"
                                  className="p-1 hover:bg-[#EF4444]/10 rounded"
                                >
                                  <X className="w-4 h-4 text-[#EF4444]" />
                                </button>
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <div>
                                  <label className="text-xs text-[#BDD0E2] uppercase">Name *</label>
                                  <input
                                    value={tmpl.name}
                                    onChange={(e) => updateTournament(idx, 'name', e.target.value)}
                                    placeholder="$200 NLH Freezeout"
                                    className="w-full mt-0.5 px-2.5 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-sm text-white placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE]"
                                  />
                                </div>
                                <div>
                                  <label className="text-xs text-[#BDD0E2] uppercase">Start Time (Venue Local)</label>
                                  <input
                                    type="time"
                                    value={tmpl.start_time}
                                    onChange={(e) => updateTournament(idx, 'start_time', e.target.value)}
                                    className="w-full mt-0.5 px-2.5 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-sm text-white focus:outline-none focus:border-[#1054AE]"
                                    style={{ colorScheme: 'dark' }}
                                  />
                                </div>
                              </div>
                              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                                <div>
                                  <label className="text-xs text-[#BDD0E2] uppercase">Type</label>
                                  <select
                                    value={tmpl.tournament_type}
                                    onChange={(e) => updateTournament(idx, 'tournament_type', e.target.value)}
                                    className="w-full mt-0.5 px-2 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white"
                                  >
                                    <option value="freezeout">Freezeout</option>
                                    <option value="rebuy">Rebuy</option>
                                    <option value="bounty">Bounty</option>
                                    <option value="shootout">Shootout</option>
                                    <option value="sit_n_go">Sit &amp; Go</option>
                                  </select>
                                </div>
                                <div>
                                  <label className="text-xs text-[#BDD0E2] uppercase">Buy-In $</label>
                                  <input
                                    type="number"
                                    value={tmpl.buyin_amount || ''}
                                    onChange={(e) => updateTournament(idx, 'buyin_amount', parseInt(e.target.value, 10) || 0)}
                                    className="w-full mt-0.5 px-2 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-sm text-white text-center focus:outline-none focus:border-[#1054AE]"
                                  />
                                </div>
                                <div>
                                  <label className="text-xs text-[#BDD0E2] uppercase">Starting Chips</label>
                                  <input
                                    type="number"
                                    value={tmpl.starting_chips || ''}
                                    onChange={(e) => updateTournament(idx, 'starting_chips', parseInt(e.target.value, 10) || 10000)}
                                    className="w-full mt-0.5 px-2 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-sm text-white text-center focus:outline-none focus:border-[#1054AE]"
                                  />
                                </div>
                                <div>
                                  <label className="text-xs text-[#BDD0E2] uppercase">GTD Pool $</label>
                                  <input
                                    type="number"
                                    value={tmpl.guaranteed_pool || ''}
                                    onChange={(e) => updateTournament(idx, 'guaranteed_pool', parseInt(e.target.value, 10) || 0)}
                                    className="w-full mt-0.5 px-2 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-sm text-white text-center focus:outline-none focus:border-[#1054AE]"
                                  />
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* TARGET LAUNCH SCHEDULE REMINDER (RP-P0-4 honest UI copy) */}
                  <div className="border border-[#445E77] rounded-xl overflow-hidden">
                    <div className="p-3 bg-[#1054AE]/5 border-b border-[#445E77] flex items-center gap-2">
                      <Calendar className="w-4 h-4 text-[#F2F7FF]" />
                      <span className="text-sm font-semibold text-white">Target Launch Schedule (Reminder Badge)</span>
                      <span className="text-xs text-[#BDD0E2]">(Optional)</span>
                    </div>
                    <div className="p-3 space-y-3">
                      <div className="flex items-center gap-3">
                        <div className="flex-1">
                          <label className="text-xs text-[#BDD0E2] uppercase">Target Time</label>
                          <input
                            type="time"
                            value={form.start_time}
                            onChange={(e) => setForm((p) => ({ ...p, start_time: e.target.value }))}
                            className="w-full mt-0.5 px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:outline-none focus:border-[#1054AE]"
                            style={{ colorScheme: 'dark' }}
                          />
                        </div>
                      </div>
                      <div>
                        <label className="text-xs text-[#BDD0E2] uppercase mb-1.5 block">Target Days</label>
                        <div className="flex gap-1.5">
                          {DAY_LABELS.map((label, idx) => (
                            <SatinButton variant="primary"
                              key={idx}
                              type="button"
                              onClick={() => toggleDay(idx)}
                              className={`flex-1 px-0.5 py-2 rounded-lg text-xs font-bold transition-all ${
                                form.day_of_week.includes(idx)
                                  ? 'border border-[#1054AE] text-[#F2F7FF]'
                                  : 'border border-[#5A7590] text-[#BDD0E2] hover:border-[#1054AE]/50'
                              }`}
                            >
                              {label}
                            </SatinButton>
                          ))}
                        </div>
                      </div>
                      {form.start_time && form.day_of_week.length > 0 && (
                        <div className="p-3 bg-[#1054AE]/10 rounded-lg flex items-start gap-2">
                          <Clock className="w-4 h-4 text-[#F2F7FF] mt-0.5 flex-shrink-0" />
                          <p className="text-xs text-[#F2F7FF]">
                            Schedule Reminder Badge Only: Target Launch Is <strong>{formatTime12h(form.start_time)}</strong> On {form.day_of_week.map((d) => DAY_LABELS[d]).join(', ')} (Manual One-Click Launch Required).
                          </p>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Save / Cancel */}
                  <div className="flex gap-3 pt-2">
                    <SatinButton variant="primary"
                      onClick={handleSave}
                      disabled={saving}
                      className="flex-1 py-3 text-white rounded-xl font-semibold text-sm flex items-center justify-center gap-2 hover:bg-[#0A4AA8] disabled:opacity-50"
                    >
                      {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                      {editingId ? 'Update Preset' : 'Save Preset'}
                    </SatinButton>
                    <SatinButton variant="secondary"
                      onClick={() => { setShowForm(false); setEditingId(null); }}
                      className="px-6 py-3 text-[#BDD0E2] rounded-xl text-sm font-medium"
                    >
                      Cancel
                    </SatinButton>
                  </div>
                </div>
              </div>
            )}

            {/* PRESETS LIST */}
            {loading ? (
              <div className="py-16 text-center"><Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF] mx-auto" /></div>
            ) : loadError ? null : presets.length === 0 && !showForm ? (
              <div className="bg-[#0A1829] rounded-2xl border border-[#445E77] p-12 text-center">
                <Layout className="w-12 h-12 text-[#7F97B0] mx-auto mb-3" />
                <h3 className="text-lg font-medium text-white mb-1">No Daily Presets Yet</h3>
                <p className="text-sm text-[#BDD0E2] mb-4">Create Presets To Launch Your Entire Room With One Click</p>
                {canManage && (
                  <SatinButton variant="primary"
                    onClick={() => { resetForm(); openPresetEditor(); }}
                    className="px-6 py-2.5 text-white rounded-xl text-sm font-medium inline-flex items-center gap-2"
                  >
                    <Plus className="w-4 h-4" /> Create First Preset
                  </SatinButton>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4" data-cobalt-preset-library="">
                {presets.map((preset) => {
                  const tableCount = getTotalTables(preset.tables);
                  const promoCount = asArray(preset.promotions).length;
                  const tourneyCount = asArray(preset.tournaments).length;
                  const schedule = preset.auto_apply_schedule;
                  const hasSchedule = Boolean(schedule?.start_time && asArray(schedule?.day_of_week).length > 0);
                  const diff = tableCount > 0 && venueTables.length > 0 ? computePreLaunchDiff(preset) : null;

                  return (
                    <SatinPanel key={preset.id} className="overflow-hidden flex flex-col">
                      <div className="p-4 flex-1 flex flex-col">
                        <div className="flex items-start justify-between mb-3">
                          <div>
                            <h3 className="font-semibold text-white text-lg">{preset.name}</h3>
                            {preset.description && <p className="text-xs text-[#BDD0E2] mt-0.5">{preset.description}</p>}
                          </div>
                        </div>

                        {/* Summary badges */}
                        <div className="flex flex-wrap gap-1.5 mb-3">
                          {tableCount > 0 && (
                            <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#0C55C0]/15 text-[#F2F7FF] text-xs font-medium">
                              <Layout className="w-3.5 h-3.5" /> {tableCount} Table{tableCount !== 1 ? 's' : ''}
                            </span>
                          )}
                          {promoCount > 0 && (
                            <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#1054AE]/15 text-[#F2F7FF] text-xs font-medium">
                              <Gift className="w-3.5 h-3.5" /> {promoCount} Promo{promoCount !== 1 ? 's' : ''}
                            </span>
                          )}
                          {tourneyCount > 0 && (
                            <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#1054AE]/15 text-[#F2F7FF] text-xs font-medium">
                              <Trophy className="w-3.5 h-3.5" /> {tourneyCount} Tourney{tourneyCount !== 1 ? 's' : ''}
                            </span>
                          )}
                          {hasSchedule && (
                            <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#1054AE]/15 text-[#F2F7FF] text-xs font-medium">
                              <Clock className="w-3.5 h-3.5" /> Target: {formatTime12h(schedule.start_time)}{' '}
                              {schedule.day_of_week.map((d) => DAY_LABELS[d]).join(', ')}
                            </span>
                          )}
                        </div>

                        {/* Table details (including pinned physical tables) */}
                        {tableCount > 0 && (
                          <div className="space-y-1 mb-3">
                            {asArray(preset.tables).map((t, i) => {
                              const pinned = asArray(t.table_numbers);
                              return (
                                <div key={i} className="flex items-center justify-between text-sm gap-2">
                                  <span className="text-[#F2F7FF]">
                                    {t.short_code || t.game_type_name} {t.stakes}
                                    {pinned.length > 0 && (
                                      <span className="text-xs text-[#F2F7FF] ml-1.5">
                                        ({pinned.map((n) => `T${n}`).join(', ')})
                                      </span>
                                    )}
                                  </span>
                                  <span className="text-[#BDD0E2]">x{pinned.length > 0 ? pinned.length : (t.count || 1)}</span>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {/* Live pre-launch conflict diff pill */}
                        {diff && (diff.conflicts.length > 0 || diff.shortfall > 0) && (
                          <div className="mb-3 px-2.5 py-1.5 rounded-lg bg-[#1054AE]/10 border border-[#1054AE]/30 text-xs text-[#F2F7FF] flex items-center gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
                            <span>
                              {diff.willOpen}/{diff.requested} Tables Ready
                              {diff.conflicts.length > 0 ? ` • Conflicts: ${diff.conflicts.slice(0, 3).join(', ')}` : ''}
                            </span>
                          </div>
                        )}

                        {/* Tournament details */}
                        {tourneyCount > 0 && (
                          <div className="space-y-1 mb-3">
                            {asArray(preset.tournaments).map((t, i) => (
                              <div key={i} className="flex items-center justify-between text-sm">
                                <span className="text-[#F2F7FF]">{t.name || 'Tournament'}</span>
                                <span className="text-[#BDD0E2]">
                                  ${t.buyin_amount || 0}{t.start_time ? ` @ ${formatTime12h(t.start_time)}` : ''}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}

                        {/* Promotion names */}
                        {promoCount > 0 && (
                          <div className="mb-3">
                            <p className="text-xs text-[#BDD0E2]">
                              Promos: {asArray(preset.promotions).map((id) => getPromoName(id)).join(', ')}
                            </p>
                          </div>
                        )}

                        {preset.last_applied_at && (
                          <p className="text-xs text-[#9FB3C8] mb-3">
                            Last Launched: {new Date(preset.last_applied_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                          </p>
                        )}

                        {/* Actions */}
                        <div className="flex gap-2 mt-auto pt-2">
                          <SatinButton variant="primary"
                            onClick={() => handleApply(preset)}
                            disabled={applying === preset.id}
                            className="flex-1 py-2.5 text-white rounded-xl text-sm font-bold flex items-center justify-center gap-2 hover:bg-[#1054AE]/85 disabled:opacity-50"
                          >
                            {applying === preset.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                            Launch Now
                          </SatinButton>
                          {canManage && (
                            <>
                              <SatinButton variant="secondary"
                                onClick={() => handleClonePreset(preset)}
                                title="Clone Preset"
                                aria-label="Clone Preset"
                                className="p-2.5 rounded-xl hover:bg-[#1B3753]"
                              >
                                <Copy className="w-4 h-4 text-[#F2F7FF]" />
                              </SatinButton>
                              <SatinButton variant="secondary"
                                onClick={() => startEdit(preset)}
                                title="Edit Preset"
                                aria-label="Edit Preset"
                                className="p-2.5 rounded-xl hover:bg-[#1B3753]"
                              >
                                <Edit2 className="w-4 h-4 text-[#BDD0E2]" />
                              </SatinButton>
                              <SatinButton variant="danger"
                                onClick={() => handleDelete(preset)}
                                title="Delete Preset"
                                aria-label="Delete Preset"
                                className="p-2.5 rounded-xl hover:bg-[#EF4444]/15"
                              >
                                <Trash2 className="w-4 h-4 text-[#EF4444]" />
                              </SatinButton>
                            </>
                          )}
                        </div>
                      </div>
                    </SatinPanel>
                  );
                })}
              </div>
            )}

            {/* STARTER PRESET TEMPLATES - Manager-only Use This Template (RP-P0-7) + Lucide Icons */}
            {canManage && (
              <div className="mt-8">
                <div className="flex items-center gap-3 mb-4">
                  <div className="flex-1 h-px bg-[#2A4560]" />
                  <span className="text-xs text-[#BDD0E2] font-semibold uppercase tracking-wider">Starter Templates</span>
                  <div className="flex-1 h-px bg-[#2A4560]" />
                </div>
                <p className="text-sm text-[#BDD0E2] text-center mb-4">Quick-Start Configurations, Click To Use As A Starting Point</p>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {STARTER_TEMPLATES.map((tmpl, idx) => {
                    const TemplateIcon = tmpl.Icon;
                    return (
                      <div key={idx} className="bg-[#0A1829] rounded-2xl border border-[#445E77] p-4 flex flex-col">
                        <div className="flex items-start gap-3 mb-3">
                          <div className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: `${tmpl.color}18` }}>
                            <TemplateIcon className="w-5 h-5" style={{ color: tmpl.color }} />
                          </div>
                          <div className="flex-1 min-w-0">
                            <h4 className="font-semibold text-white text-sm">{tmpl.name}</h4>
                            <p className="text-xs text-[#BDD0E2] mt-0.5 line-clamp-2">{tmpl.description}</p>
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-1.5 mb-3">
                          {tmpl.tables.map((t, i) => (
                            <span key={i} className="text-xs px-2 py-0.5 rounded-md font-medium" style={{ background: `${tmpl.color}15`, color: tmpl.color }}>
                              {t.count}x {t.short_code} {t.stakes}
                            </span>
                          ))}
                          {tmpl.tournaments.map((t, i) => (
                            <span key={`t${i}`} className="text-xs px-2 py-0.5 rounded-md bg-[#1054AE]/15 text-[#F2F7FF] font-medium">
                              Tournament: {t.name}
                            </span>
                          ))}
                        </div>
                        <SatinButton variant="secondary"
                          onClick={() => {
                            setForm({
                              name: tmpl.name,
                              description: tmpl.description,
                              tables: tmpl.tables.map((t) => ({ ...t })),
                              promotions: [],
                              tournaments: tmpl.tournaments.map((t) => ({ ...t })),
                              start_time: '',
                              day_of_week: [],
                            });
                            setEditingId(null);
                            openPresetEditor();
                          }}
                          className="mt-auto w-full py-2 rounded-xl text-xs font-semibold border transition-all hover:opacity-85"
                          style={{ borderColor: `${tmpl.color}66`, color: tmpl.color }}
                        >
                          Use This Template
                        </SatinButton>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </main>
        </div>
      </>

      <ConfirmDialog />
      {showOpenRoomWizard && (
        <OpenRoomWizardModal
          venueId={staff?.venue_id || null}
          initialPresetId={openingPresetId}
          onClose={() => setShowOpenRoomWizard(false)}
          onOpened={() => {
            fetchData();
            setSuccess('Poker Room Opened');
            setTimeout(() => setSuccess(null), 4000);
          }}
        />
      )}

      </CobaltWorkspace>
    </CommanderLayout>
  );
}
