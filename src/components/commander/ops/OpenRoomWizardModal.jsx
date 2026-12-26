/**
 * Open Room Morning Pre-Flight Wizard Modal
 * 6-Step guided launch checklist for floor managers opening the poker room.
 * Lazy-loaded via next/dynamic from dashboard.js and room-presets.js.
 * NO EMOJIS - Lucide icons only. #SMARTERDESIGN compliant.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  DollarSign,
  Loader2,
  Monitor,
  Play,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Users,
  X,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import {
  apiData,
  apiError,
  apiFailed,
  asArray,
  asNumber,
  asObject,
  readJson,
} from '../../../lib/commander/apiShape';
import { SatinButton, SatinPanel } from '../shared/Satin';

const WIZARD_STEPS = [
  { id: 1, title: '1. Opening Cage Bank', shortTitle: '1. Cage Bank', Icon: DollarSign },
  { id: 2, title: '2. Apply Room Preset', shortTitle: '2. Room Preset', Icon: SlidersHorizontal },
  { id: 3, title: '3. Fleet Health Check', shortTitle: '3. Fleet Health', Icon: Monitor },
  { id: 4, title: '4. Promo And Jackpot Snapshot', shortTitle: '4. Promos', Icon: Tag },
  { id: 5, title: '5. Staff Clock-In Check', shortTitle: '5. Staff Check', Icon: Users },
  { id: 6, title: '6. Open Poker Room', shortTitle: '6. Open Room', Icon: Play },
];

const QUICK_BANK_AMOUNTS = [10000, 25000, 50000, 100000];

/**
 * Pure helper evaluating whether all mandatory morning pre-flight checks are complete.
 * Exported for unit testing.
 */
export function evaluateOpenReadiness(checks = {}) {
  const safe = checks && typeof checks === 'object' ? checks : {};
  const rawBank = safe.opening_bank !== undefined ? safe.opening_bank : safe.openingBank;
  const bankNumber = Number(rawBank);
  const bankValid =
    rawBank !== '' &&
    rawBank !== null &&
    rawBank !== undefined &&
    Number.isFinite(bankNumber) &&
    bankNumber >= 0;

  const presetSelected = Boolean(safe.preset_id ?? safe.presetId);
  const devicesVerified = Boolean(safe.verified_devices ?? safe.verifiedDevices);
  const promosVerified = Boolean(safe.verified_promos ?? safe.verifiedPromos);
  const staffVerified = Boolean(safe.verified_staff ?? safe.verifiedStaff);

  const missing = [];
  if (!bankValid) missing.push('Opening Cage Bank');
  if (!devicesVerified) missing.push('Fleet Health Check');
  if (!promosVerified) missing.push('Promo And Jackpot Snapshot');
  if (!staffVerified) missing.push('Staff Clock-In Check');

  const total = 4;
  const completed = total - missing.length;

  return {
    ready: missing.length === 0,
    completed,
    total,
    percent: Math.round((completed / total) * 100),
    missing,
    presetSelected,
    steps: {
      bank: bankValid,
      preset: presetSelected,
      devices: devicesVerified,
      promos: promosVerified,
      staff: staffVerified,
    },
  };
}

const DEALER_GAME_LABELS = {
  nlh: 'NLH',
  plo: 'PLO',
  plo8: 'PLO8',
  limit: 'Limit',
  big_o: 'Big O',
  mixed: 'Mixed',
  stud: 'Stud',
};

const INACTIVE_DEALER_STATUSES = new Set(['off_duty', 'clocked_out', 'off', 'inactive']);

export function normalizeDealerGameType(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return 'nlh';
  if (
    s === 'nlh'
    || s === 'nlhe'
    || s === 'holdem'
    || s === "hold'em"
    || s === "no limit hold'em"
    || s === "no-limit hold'em"
    || s === 'no limit holdem'
  ) {
    return 'nlh';
  }
  if (s === 'plo' || s === 'omaha' || s === 'pot limit omaha' || s === 'pot-limit omaha') return 'plo';
  if (s === 'plo8' || s === 'o8' || s === 'plo hi-lo' || s === 'omaha hi-lo') return 'plo8';
  if (s === 'limit' || s === 'lhe' || s === "limit hold'em" || s === 'limit holdem') return 'limit';
  if (s === 'big_o' || s === 'big o' || s === 'bigo') return 'big_o';
  if (s === 'mixed' || s === 'mixed game') return 'mixed';
  if (s === 'stud' || s === '7 card stud') return 'stud';
  return s.replace(/[\s-]+/g, '_');
}

export function formatDealerGameLabel(code) {
  const norm = normalizeDealerGameType(code);
  if (DEALER_GAME_LABELS[norm]) return DEALER_GAME_LABELS[norm];
  return norm
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ');
}

/**
 * Pure helper comparing available/clocked-in certified dealers against the
 * tables selected to open in the wizard. Exported for unit testing.
 */
export function evaluateDealerReadiness({
  dealers = [],
  rotationData = null,
  clockedInStaff = [],
  selectedPreset = null,
} = {}) {
  const safeClocked = asArray(clockedInStaff);
  const clockedDealerIds = new Set();
  const clockedDealerNames = new Set();
  for (const member of safeClocked) {
    if (!member || typeof member !== 'object') continue;
    const role = String(member.staff_role || member.role || '').trim().toLowerCase();
    if (role && role !== 'dealer' && role !== 'dualrate') continue;
    if (member.staff_id) clockedDealerIds.add(String(member.staff_id));
    if (member.id) clockedDealerIds.add(String(member.id));
    if (member.staff_name) clockedDealerNames.add(String(member.staff_name).trim().toLowerCase());
  }

  const rawDealers = asArray(dealers);
  const normalizedDealers = [];
  const seenIds = new Set();

  for (const d of rawDealers) {
    if (!d || typeof d !== 'object') continue;
    if (d.is_active === false || d.in_rotation_pool === false) continue;
    const status = String(d.current_status || 'available').trim().toLowerCase();
    if (INACTIVE_DEALER_STATUSES.has(status)) continue;
    const id = String(d.id || d.dealer_id || '').trim();
    const name = String(d.name || d.dealer_name || '').trim() || 'Dealer';
    const key = id || name.toLowerCase();
    if (seenIds.has(key)) continue;
    seenIds.add(key);
    const rawCerts = Array.isArray(d.certified_games) && d.certified_games.length > 0
      ? d.certified_games
      : ['nlh'];
    const certs = [...new Set(rawCerts.map(normalizeDealerGameType))];
    const clockedIn = Boolean(
      (id && clockedDealerIds.has(id))
      || (d.user_id && clockedDealerIds.has(String(d.user_id)))
      || clockedDealerNames.has(name.toLowerCase())
    );
    normalizedDealers.push({
      id: id || null,
      name,
      current_status: status,
      certified_games: certs,
      clocked_in: clockedIn,
    });
  }

  // Fallback to current_string slots if the dealer roster endpoint returned empty
  // while rotation data already has active dealers in the string.
  const rotationSlots = asArray(asObject(rotationData?.current_string).slots);
  if (normalizedDealers.length === 0 && rotationSlots.length > 0) {
    for (const slot of rotationSlots) {
      if (!slot?.dealer_id) continue;
      const id = String(slot.dealer_id);
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      const name = String(slot.dealer_name || 'Dealer').trim() || 'Dealer';
      const gameCert = slot.game_type ? [normalizeDealerGameType(slot.game_type)] : ['nlh'];
      normalizedDealers.push({
        id,
        name,
        current_status: 'available',
        certified_games: gameCert,
        clocked_in: clockedDealerIds.has(id) || clockedDealerNames.has(name.toLowerCase()),
      });
    }
  }

  // Count selected preset tables & required game types
  const requestedByGame = new Map();
  let selectedTablesCount = 0;
  const presetTables = asArray(selectedPreset?.tables);
  if (presetTables.length > 0) {
    for (const cfg of presetTables) {
      if (!cfg || typeof cfg !== 'object') continue;
      const pinned = Array.isArray(cfg.table_numbers)
        ? cfg.table_numbers.filter((n) => Number.isFinite(Number(n)) && Number(n) > 0).length
        : 0;
      const count = pinned > 0 ? pinned : Math.max(1, parseInt(cfg.count, 10) || 1);
      const gameType = normalizeDealerGameType(cfg.short_code || cfg.game_type || cfg.game_type_name || 'nlh');
      selectedTablesCount += count;
      requestedByGame.set(gameType, (requestedByGame.get(gameType) || 0) + count);
    }
  } else if (selectedPreset) {
    selectedTablesCount = Math.max(0, asNumber(selectedPreset.table_count, 0));
    if (selectedTablesCount > 0) requestedByGame.set('nlh', selectedTablesCount);
  }

  const allGameTypes = new Set(requestedByGame.keys());
  for (const d of normalizedDealers) {
    for (const g of d.certified_games) allGameTypes.add(g);
  }

  const certifiedByGame = [...allGameTypes]
    .sort((a, b) => {
      const aNeed = requestedByGame.get(a) || 0;
      const bNeed = requestedByGame.get(b) || 0;
      if (aNeed !== bNeed) return bNeed - aNeed;
      return a.localeCompare(b);
    })
    .map((gameType) => {
      const matching = normalizedDealers.filter((d) => d.certified_games.includes(gameType));
      const tablesNeeded = requestedByGame.get(gameType) || 0;
      return {
        gameType,
        label: formatDealerGameLabel(gameType),
        tablesNeeded,
        dealers: matching,
        count: matching.length,
        shortfall: Math.max(0, tablesNeeded - matching.length),
      };
    });

  const availableCount = normalizedDealers.length;
  const clockedInDealerCount = normalizedDealers.filter((d) => d.clocked_in).length;
  const isShort = selectedTablesCount > 0 && availableCount < selectedTablesCount;
  const certGaps = certifiedByGame.filter((g) => g.shortfall > 0);

  let status = 'ready';
  let summaryMessage = '';
  const dealerNoun = availableCount === 1 ? 'Dealer' : 'Dealers';
  const tableNoun = selectedTablesCount === 1 ? 'Table' : 'Tables';

  if (selectedTablesCount === 0) {
    status = availableCount > 0 ? 'ready' : 'none';
    summaryMessage = availableCount > 0
      ? `${availableCount} Available ${dealerNoun} Ready - No Preset Tables Selected`
      : 'No Available Dealers Ready On Roster';
  } else if (isShort) {
    status = 'short';
    summaryMessage = `Only ${availableCount} Available ${dealerNoun} For ${selectedTablesCount} Selected ${tableNoun} - Add Relief Before Opening`;
  } else if (certGaps.length > 0) {
    status = 'cert_gap';
    summaryMessage = `${availableCount} Available ${dealerNoun} For ${selectedTablesCount} Selected ${tableNoun} - Add ${certGaps.map((g) => g.label).join(', ')} Relief`;
  } else {
    status = 'ready';
    summaryMessage = `${availableCount} Available ${dealerNoun} For ${selectedTablesCount} Selected ${tableNoun}`;
  }

  return {
    status,
    isReady: status === 'ready',
    isShort,
    availableCount,
    clockedInDealerCount,
    selectedTablesCount,
    availableDealers: normalizedDealers,
    certifiedByGame,
    certGaps,
    summaryMessage,
  };
}

/**
 * Pure deterministic matcher pairing newly opened tables with available
 * certified dealers. Reports every unassigned table with its reason.
 */
export function matchDealersToOpenedTables({
  tables = [],
  dealers = [],
  activeTableNumbers = [],
} = {}) {
  const occupiedNumbers = new Set(
    asArray(activeTableNumbers).map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0)
  );
  const openTables = asArray(tables)
    .filter((t) => t && t.status === 'in_use' && Number.isFinite(Number(t.table_number)) && Number(t.table_number) > 0)
    .filter((t) => !occupiedNumbers.has(Number(t.table_number)))
    .slice()
    .sort((a, b) => Number(a.table_number) - Number(b.table_number));

  const pool = asArray(dealers)
    .filter((d) => d && d.id && !INACTIVE_DEALER_STATUSES.has(String(d.current_status || 'available').toLowerCase()))
    .slice()
    .sort((a, b) => {
      // Prefer clocked-in & available dealers before on-break dealers
      const rankOf = (d) => (d.current_status === 'on_break' ? 2 : d.clocked_in ? 0 : 1);
      return rankOf(a) - rankOf(b) || String(a.name || '').localeCompare(String(b.name || ''));
    });

  const usedDealerIds = new Set();
  const assignments = [];
  const unassigned = [];

  for (const table of openTables) {
    const tableNum = Number(table.table_number);
    const gameType = normalizeDealerGameType(table.game_type);
    const gameLabel = formatDealerGameLabel(gameType);
    const matched = pool.find((d) => {
      if (usedDealerIds.has(String(d.id))) return false;
      const certs = Array.isArray(d.certified_games) && d.certified_games.length > 0
        ? d.certified_games.map(normalizeDealerGameType)
        : ['nlh'];
      return certs.includes(gameType);
    });

    if (matched) {
      usedDealerIds.add(String(matched.id));
      assignments.push({
        table_id: table.id || null,
        table_number: tableNum,
        game_type: gameType,
        game_label: gameLabel,
        dealer_id: matched.id,
        dealer_name: matched.name || 'Dealer',
      });
    } else {
      unassigned.push({
        table_id: table.id || null,
        table_number: tableNum,
        game_type: gameType,
        game_label: gameLabel,
        reason: `No Certified ${gameLabel} Dealer Available`,
      });
    }
  }

  return { assignments, unassigned };
}

function formatMoney(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '$0';
  return `$${num.toLocaleString('en-US', {
    minimumFractionDigits: num % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatShortTime(iso) {
  if (!iso) return '--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--';
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

export default function OpenRoomWizardModal({
  venueId = null,
  initialPresetId = '',
  onClose,
  onOpened,
}) {
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [openingUnconfirmed, setOpeningUnconfirmed] = useState(false);
  const [checklist, setChecklist] = useState(null);

  // Form state
  const [openingBank, setOpeningBank] = useState('');
  const [presetId, setPresetId] = useState(initialPresetId);
  const [verifiedDevices, setVerifiedDevices] = useState(false);
  const [verifiedPromos, setVerifiedPromos] = useState(false);
  const [verifiedStaff, setVerifiedStaff] = useState(false);
  const [notes, setNotes] = useState('');
  const [launchResult, setLaunchResult] = useState(null);

  // Dealer readiness & optional auto-assignment state
  const [dealersLoading, setDealersLoading] = useState(true);
  const [dealersError, setDealersError] = useState('');
  const [rosterDealers, setRosterDealers] = useState([]);
  const [rotationData, setRotationData] = useState(null);
  const [autoAssignDealers, setAutoAssignDealers] = useState(false);
  const [assigningDealers, setAssigningDealers] = useState(false);
  const [dealerAssignReport, setDealerAssignReport] = useState(null);

  const fetchDealerReadiness = useCallback(async (signal) => {
    setDealersLoading(true);
    setDealersError('');
    try {
      const qsVenue = venueId ? `venue_id=${encodeURIComponent(venueId)}` : '';
      const dealersUrl = `/api/commander/dealers?active=true${qsVenue ? `&${qsVenue}` : ''}`;
      const rotationUrl = `/api/commander/dealers/rotation${qsVenue ? `?${qsVenue}` : ''}`;
      const opt = signal ? { signal } : {};

      const [dealersRes, rotationRes] = await Promise.allSettled([
        commanderFetch(dealersUrl, opt),
        commanderFetch(rotationUrl, opt),
      ]);
      if (signal?.aborted) return;

      let loadedAny = false;
      if (dealersRes.status === 'fulfilled' && dealersRes.value) {
        const json = await readJson(dealersRes.value);
        if (!apiFailed(dealersRes.value, json)) {
          const payload = apiData(json);
          setRosterDealers(asArray(payload.dealers));
          loadedAny = true;
        }
      }
      if (rotationRes.status === 'fulfilled' && rotationRes.value) {
        const json = await readJson(rotationRes.value);
        if (!apiFailed(rotationRes.value, json)) {
          setRotationData(apiData(json));
          loadedAny = true;
        }
      }
      if (!loadedAny) {
        setDealersError('Could Not Load Dealer Readiness');
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setDealersError('Could Not Load Dealer Readiness');
      }
    } finally {
      if (!signal?.aborted) setDealersLoading(false);
    }
  }, [venueId]);

  const fetchChecklist = useCallback(async (signal) => {
    setLoading(true);
    setLoadError('');
    try {
      const qs = venueId ? `?venue_id=${encodeURIComponent(venueId)}` : '';
      const res = await commanderFetch(
        `/api/commander/open-day${qs}`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted) return;

      if (apiFailed(res, json)) {
        setLoadError(apiError(res, json, 'Open Day Readiness'));
        return;
      }

      const data = apiData(json);
      const bankStatus = asObject(data.opening_bank_status);
      setChecklist(data);

      setOpeningBank((prev) => {
        if (prev !== '') return prev;
        if (bankStatus.recorded && bankStatus.amount !== null && bankStatus.amount !== undefined) {
          return String(bankStatus.amount);
        }
        if (bankStatus.suggested_amount !== null && bankStatus.suggested_amount !== undefined) {
          return String(bankStatus.suggested_amount);
        }
        return prev;
      });
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setLoadError('Could Not Load Open Day Readiness');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    const ctrl = new AbortController();
    fetchChecklist(ctrl.signal);
    fetchDealerReadiness(ctrl.signal);
    return () => ctrl.abort();
  }, [fetchChecklist, fetchDealerReadiness]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !submitting) {
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, submitting]);

  const readiness = useMemo(
    () =>
      evaluateOpenReadiness({
        opening_bank: openingBank,
        preset_id: presetId || null,
        verified_devices: verifiedDevices,
        verified_promos: verifiedPromos,
        verified_staff: verifiedStaff,
      }),
    [openingBank, presetId, verifiedDevices, verifiedPromos, verifiedStaff]
  );

  const presets = asArray(checklist?.active_presets);
  const devices = asArray(checklist?.devices);
  const activePromotions = asArray(checklist?.active_promotions);
  const clockedInStaff = asArray(checklist?.clocked_in_staff);
  const bankStatus = asObject(checklist?.opening_bank_status);
  const jackpotPools = asObject(checklist?.jackpot_pools);
  const jackpotEntries = Object.entries(jackpotPools).filter(
    ([, val]) => val !== null && val !== undefined && val !== ''
  );
  const devicesOnline = asNumber(checklist?.devices_online, 0);
  const devicesTotal = asNumber(checklist?.devices_total, devices.length);
  const activePromotionsCount = asNumber(checklist?.active_promotions_count, activePromotions.length);
  const clockedInStaffCount = asNumber(checklist?.clocked_in_staff_count, clockedInStaff.length);
  const alreadyOpenedToday = Boolean(checklist?.already_opened_today);
  const businessDate = checklist?.business_date || '--';
  const lastOpenDay = asObject(checklist?.last_open_day);
  const selectedPreset = presets.find((p) => String(p.id) === String(presetId)) || null;

  const dealerReadiness = useMemo(
    () => evaluateDealerReadiness({
      dealers: rosterDealers,
      rotationData,
      clockedInStaff,
      selectedPreset,
    }),
    [rosterDealers, rotationData, clockedInStaff, selectedPreset]
  );

  async function runAutoAssignDealers(resultData) {
    const summaryObj = asObject(resultData?.summary);
    if (summaryObj.preset_application_unconfirmed) {
      return {
        assigned: [],
        unassigned: [],
        failed: [],
        note: 'Preset Launch Unconfirmed - Assign Dealers From Dealer Rotation Once Tables Are Verified',
      };
    }

    const qsVenue = venueId ? `?venue_id=${encodeURIComponent(venueId)}` : '';
    let liveTables = [];
    let activeTableNumbers = [];
    try {
      const [tablesRes, rotRes] = await Promise.allSettled([
        commanderFetch(`/api/commander/tables${qsVenue}`),
        commanderFetch(`/api/commander/dealers/rotation${qsVenue}`),
      ]);
      if (tablesRes.status !== 'fulfilled' || !tablesRes.value) {
        return {
          assigned: [],
          unassigned: [],
          failed: [{ table_number: null, reason: 'Could Not Load Opened Tables For Dealer Assignment' }],
          note: 'Could Not Load Opened Tables - Assign Dealers Manually In Dealer Rotation',
        };
      }
      const tablesJson = await readJson(tablesRes.value);
      if (apiFailed(tablesRes.value, tablesJson)) {
        return {
          assigned: [],
          unassigned: [],
          failed: [{ table_number: null, reason: apiError(tablesJson, 'Could Not Load Opened Tables') }],
          note: 'Could Not Load Opened Tables - Assign Dealers Manually In Dealer Rotation',
        };
      }
      const tablesPayload = apiData(tablesJson);
      liveTables = Array.isArray(tablesJson?.data) ? tablesJson.data : asArray(tablesPayload.tables);

      if (rotRes.status === 'fulfilled' && rotRes.value) {
        const rotJson = await readJson(rotRes.value);
        if (!apiFailed(rotRes.value, rotJson)) {
          const rotPayload = apiData(rotJson);
          const activeSlots = asArray(asObject(rotPayload.current_string).slots);
          activeTableNumbers = activeSlots
            .filter((s) => s?.slot_type === 'table' && s?.dealer_id && s?.table_number != null)
            .map((s) => Number(s.table_number));
        }
      }
    } catch {
      return {
        assigned: [],
        unassigned: [],
        failed: [{ table_number: null, reason: 'Network Error Loading Opened Tables' }],
        note: 'Could Not Load Opened Tables - Assign Dealers Manually In Dealer Rotation',
      };
    }

    const { assignments, unassigned } = matchDealersToOpenedTables({
      tables: liveTables,
      dealers: dealerReadiness.availableDealers,
      activeTableNumbers,
    });

    if (assignments.length === 0 && unassigned.length === 0) {
      return {
        assigned: [],
        unassigned: [],
        failed: [],
        note: 'No Unassigned Open Tables Needed Automatic Dealer Assignment',
      };
    }

    const assigned = [];
    const failed = [];
    const tableIdByNumber = new Map(
      asArray(liveTables)
        .filter((t) => t?.id && t?.table_number != null)
        .map((t) => [Number(t.table_number), t.id])
    );
    for (const pair of assignments) {
      try {
        const resolvedTableId = pair.table_id || tableIdByNumber.get(Number(pair.table_number)) || null;
        const body = {
          action: 'assign',
          dealer_id: pair.dealer_id,
          dealer_name: pair.dealer_name,
          table_id: resolvedTableId,
          table_number: pair.table_number,
          request_id: typeof crypto !== 'undefined' && crypto.randomUUID
            ? crypto.randomUUID()
            : `open-room-${Date.now()}-${pair.table_number}-${pair.dealer_id}`,
        };
        if (venueId) body.venue_id = venueId;
        const res = await commanderFetch('/api/commander/dealers/rotations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const json = await readJson(res);
        if (apiFailed(res, json)) {
          failed.push({
            ...pair,
            reason: apiError(json, 'Failed To Assign Dealer'),
          });
        } else {
          assigned.push({ ...pair, table_id: resolvedTableId });
        }
      } catch {
        failed.push({
          ...pair,
          reason: 'Connection Error While Assigning Dealer',
        });
      }
    }

    if (assigned.length > 0) {
      broadcastChange('dealers');
    }

    return {
      assigned,
      unassigned,
      failed,
      note: '',
    };
  }

  async function handleFlipRoomOpen() {
    if (!readiness.ready || submitting || openingUnconfirmed) return;
    setSubmitting(true);
    setSubmitError('');
    setDealerAssignReport(null);
    try {
      const payload = {
        opening_bank: Math.round((Number(openingBank) + Number.EPSILON) * 100) / 100,
        preset_id: presetId || null,
        verified_devices: verifiedDevices,
        verified_promos: verifiedPromos,
        verified_staff: verifiedStaff,
        notes: notes.trim(),
      };
      if (venueId) payload.venue_id = venueId;

      const res = await commanderFetch('/api/commander/open-day', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        const failure = asObject(json?.error);
        const uncertain = failure.outcome === 'unconfirmed'
          || ((res.status >= 500 || res.ok === true) && failure.outcome !== 'rolled_back');
        setOpeningUnconfirmed(uncertain);
        setSubmitError(uncertain
          ? 'Opening Result Could Not Be Confirmed. Refresh Room State Before Trying Again.'
          : apiError(json, 'Failed To Open Poker Room'));
        return;
      }

      const resultData = apiData(json);
      if (json?.success !== true || asObject(resultData.summary).room_open !== true
        || resultData.opening_bank !== payload.opening_bank
        || typeof resultData.business_date !== 'string' || !resultData.business_date
        || !Number.isFinite(Date.parse(resultData.opened_at || ''))) {
        setOpeningUnconfirmed(true);
        setSubmitError('Opening Result Could Not Be Confirmed. Refresh Room State Before Trying Again.');
        return;
      }
      broadcastChange('settings');
      broadcastChange('tables');

      if (autoAssignDealers) {
        setAssigningDealers(true);
        try {
          const report = await runAutoAssignDealers(resultData);
          setDealerAssignReport(report);
        } finally {
          setAssigningDealers(false);
        }
      }

      setLaunchResult(resultData);
      onOpened?.(resultData);
    } catch {
      setOpeningUnconfirmed(true);
      setSubmitError('Opening Result Could Not Be Confirmed. Refresh Room State Before Trying Again.');
    } finally {
      setSubmitting(false);
    }
  }

  const currentStepMeta = WIZARD_STEPS[step - 1] || WIZARD_STEPS[0];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#040D18]/80 backdrop-blur-sm"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose?.();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="open-room-wizard-title"
        className="w-full max-w-2xl max-h-[92vh] flex flex-col rounded-2xl bg-[#0A1829] border border-[#445E77] text-[#F2F7FF] shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 bg-[#0D192E] border-b border-[#1E3A5F] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[#132240] border border-[#1054AE]/40 flex items-center justify-center flex-shrink-0">
              <Sparkles className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 id="open-room-wizard-title" className="text-base font-bold text-[#F2F7FF] truncate">
                Open Room Morning Pre-Flight Wizard
              </h2>
              <p className="text-xs text-[#9FB3C8] truncate">
                Business Date: {businessDate} | Readiness: {readiness.percent}%
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            {!launchResult && (
              <button
                type="button"
                onClick={() => {
                  fetchChecklist();
                  fetchDealerReadiness();
                }}
                disabled={loading || submitting}
                aria-label="Refresh Pre-Flight Checklist"
                title="Refresh Pre-Flight Checklist"
                className="p-2 rounded-lg bg-[#132240] border border-[#445E77] text-[#F2F7FF] hover:bg-[#1E3A5F] disabled:opacity-50"
              >
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              onClick={() => { if (!submitting) onClose?.(); }}
              disabled={submitting}
              aria-label="Close Open Room Wizard"
              className="p-2 rounded-lg bg-[#132240] border border-[#445E77] text-[#A9BDD1] hover:text-[#F2F7FF] hover:bg-[#1E3A5F] disabled:opacity-50"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Step Navigation Bar */}
        {!launchResult && (
          <div className="px-5 py-3 bg-[#0A1829] border-b border-[#1E3A5F] overflow-x-auto">
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5" role="tablist" aria-label="Pre-Flight Wizard Steps">
              {WIZARD_STEPS.map((item) => {
                const isActive = step === item.id;
                const isDone =
                  (item.id === 1 && readiness.steps.bank) ||
                  (item.id === 2 && readiness.steps.preset) ||
                  (item.id === 3 && readiness.steps.devices) ||
                  (item.id === 4 && readiness.steps.promos) ||
                  (item.id === 5 && readiness.steps.staff) ||
                  (item.id === 6 && readiness.ready);

                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => setStep(item.id)}
                    className={`px-2 py-2 rounded-lg border text-left transition-colors flex items-center gap-1.5 text-xs font-semibold ${
                      isActive
                        ? 'bg-[#1054AE]/20 border-[#1054AE] text-[#F2F7FF]'
                        : isDone
                          ? 'bg-[#0C55C0]/10 border-[#1054AE]/40 text-[#F2F7FF]'
                          : 'bg-[#0D192E] border-[#1E3A5F] text-[#9FB3C8] hover:border-[#445E77]'
                    }`}
                  >
                    {isDone ? (
                      <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0 text-[#F2F7FF]" aria-hidden="true" />
                    ) : (
                      <item.Icon className="w-3.5 h-3.5 flex-shrink-0" aria-hidden="true" />
                    )}
                    <span className="truncate">{item.shortTitle}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-4">
          {loading && !checklist ? (
            <div className="py-12 flex flex-col items-center justify-center gap-3 text-[#A9BDD1]">
              <Loader2 className="w-7 h-7 animate-spin text-[#F2F7FF]" aria-hidden="true" />
              <span className="text-sm font-medium">Loading Morning Readiness Checklist...</span>
            </div>
          ) : launchResult ? (
            <div className="space-y-4">
              <div className="p-5 rounded-2xl bg-[#0C55C0]/10 border border-[#1054AE]/40 flex items-start gap-3">
                <CheckCircle2 className="w-6 h-6 text-[#F2F7FF] flex-shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1">
                  <h3 className="text-base font-bold text-[#F2F7FF]">Poker Room Is Open</h3>
                  <p className="text-sm text-[#A9BDD1]">
                    Business Date {launchResult.business_date || businessDate} Launched At {formatShortTime(launchResult.opened_at)}.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F]">
                  <p className="text-xs text-[#9FB3C8] font-medium">Opening Cage Bank</p>
                  <p className="text-lg font-bold text-[#F2F7FF] mt-1">
                    {formatMoney(launchResult.opening_bank)}
                  </p>
                </div>
                <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F]">
                  <p className="text-xs text-[#9FB3C8] font-medium">Tables Opened</p>
                  <p className="text-lg font-bold text-[#F2F7FF] mt-1">
                    {asObject(launchResult.summary).preset_application_unconfirmed ? 'Not Confirmed' : asNumber(asObject(launchResult.summary).games_opened, 0)}
                  </p>
                </div>
                <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F]">
                  <p className="text-xs text-[#9FB3C8] font-medium">Preset Applied</p>
                  <p className="text-sm font-bold text-[#F2F7FF] mt-1 truncate">
                    {asObject(launchResult.preset_applied).name || 'Manual Launch'}
                  </p>
                </div>
              </div>

              {asArray(asObject(launchResult.summary).warnings).length > 0 && (
                <div className="p-3.5 rounded-xl bg-[#132240] border border-[#1054AE]/40 space-y-1.5">
                  <p className="text-xs font-semibold text-[#F2F7FF]">Launch Notices</p>
                  <ul className="list-disc pl-5 text-xs text-[#A9BDD1] space-y-1">
                    {asArray(asObject(launchResult.summary).warnings).map((warn, idx) => (
                      <li key={idx}>{warn}</li>
                    ))}
                  </ul>
                </div>
              )}

              {dealerAssignReport && (
                <SatinPanel depth="inset" className="p-4 rounded-xl border border-[#1E3A5F] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-bold text-[#F2F7FF]">Dealer Auto-Assignment Summary</p>
                    <span className="text-xs font-semibold text-[#F2F7FF]">
                      {dealerAssignReport.assigned.length} Assigned
                    </span>
                  </div>
                  {dealerAssignReport.note && (
                    <p className="text-xs text-[#A9BDD1]">{dealerAssignReport.note}</p>
                  )}
                  {dealerAssignReport.assigned.length > 0 && (
                    <ul className="space-y-1 text-xs text-[#F2F7FF]">
                      {dealerAssignReport.assigned.map((item) => (
                        <li key={`${item.table_number}-${item.dealer_id}`} className="flex items-center justify-between gap-2">
                          <span>Table {item.table_number} ({item.game_label})</span>
                          <span className="font-semibold text-[#F2F7FF]">{item.dealer_name}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {dealerAssignReport.unassigned.length > 0 && (
                    <div className="p-2.5 rounded-lg border border-[#1054AE]/50 bg-[#132240] space-y-1">
                      <p className="text-xs font-bold text-[#F2F7FF]">Unassigned Tables</p>
                      <ul className="list-disc pl-4 text-xs text-[#A9BDD1] space-y-0.5">
                        {dealerAssignReport.unassigned.map((item) => (
                          <li key={`unassigned-${item.table_number}`}>
                            Table {item.table_number} ({item.game_label}): {item.reason}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {dealerAssignReport.failed.length > 0 && (
                    <div className="p-2.5 rounded-lg border border-[#EF4444]/50 bg-[#EF4444]/10 space-y-1">
                      <p className="text-xs font-bold text-[#EF4444]">Dealer Assignment Errors</p>
                      <ul className="list-disc pl-4 text-xs text-[#FCA5A5] space-y-0.5">
                        {dealerAssignReport.failed.map((item, idx) => (
                          <li key={`failed-${item.table_number ?? idx}`}>
                            {item.table_number ? `Table ${item.table_number}: ` : ''}{item.reason}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </SatinPanel>
              )}
            </div>
          ) : (
            <>
              {loadError && (
                <div className="p-3 rounded-xl bg-[#EF4444]/10 border border-[#EF4444]/40 text-sm text-[#EF4444] flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
                  <span>{loadError}</span>
                </div>
              )}

              {alreadyOpenedToday && (
                <div className="p-3 rounded-xl bg-[#1054AE]/10 border border-[#1054AE]/40 text-xs text-[#F2F7FF] flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 font-semibold">
                    <ShieldCheck className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" aria-hidden="true" />
                    <span>
                      Room Already Opened Today At {formatShortTime(lastOpenDay.opened_at)}
                    </span>
                  </div>
                  {lastOpenDay.opening_bank !== undefined && lastOpenDay.opening_bank !== null && (
                    <span className="font-bold text-[#F2F7FF]">
                      Recorded Bank: {formatMoney(lastOpenDay.opening_bank)}
                    </span>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <h3 className="text-base font-bold text-[#F2F7FF]">{currentStepMeta.title}</h3>
                <span className="text-xs font-semibold text-[#9FB3C8]">
                  Step {step} / {WIZARD_STEPS.length}
                </span>
              </div>

              {/* STEP 1: OPENING CAGE BANK */}
              {step === 1 && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F]">
                      <p className="text-xs text-[#9FB3C8] font-medium">Bank Status</p>
                      <p className="text-sm font-bold mt-1 text-[#F2F7FF]">
                        {bankStatus.recorded ? 'Recorded Today' : 'Pending Opening Count'}
                      </p>
                    </div>
                    <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F]">
                      <p className="text-xs text-[#9FB3C8] font-medium">Previous Close Carryover</p>
                      <p className="text-sm font-bold mt-1 text-[#F2F7FF]">
                        {bankStatus.suggested_amount !== null && bankStatus.suggested_amount !== undefined
                          ? formatMoney(bankStatus.suggested_amount)
                          : 'No Prior Close Recorded'}
                      </p>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="open-room-bank-input"
                      className="block text-xs font-semibold text-[#A9BDD1] mb-1.5"
                    >
                      Opening Cage Bank Amount (USD)
                    </label>
                    <div className="relative">
                      <DollarSign
                        className="w-4 h-4 text-[#F2F7FF] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                        aria-hidden="true"
                      />
                      <input
                        id="open-room-bank-input"
                        type="number"
                        min="0"
                        step="1"
                        value={openingBank}
                        onChange={(e) => setOpeningBank(e.target.value)}
                        placeholder="Enter Opening Cage Bank"
                        className="w-full pl-9 pr-4 py-2.5 rounded-xl bg-[#0D192E] border border-[#445E77] text-[#F2F7FF] text-base font-bold placeholder-[#9FB3C8] focus:outline-none focus:border-[#1054AE]"
                      />
                    </div>
                    <div className="flex flex-wrap gap-2 mt-2.5">
                      {bankStatus.suggested_amount !== null && bankStatus.suggested_amount !== undefined && (
                        <button
                          type="button"
                          onClick={() => setOpeningBank(String(bankStatus.suggested_amount))}
                          className="px-3 py-1.5 rounded-lg bg-[#1054AE]/20 border border-[#1054AE]/50 text-xs font-semibold text-[#F2F7FF] hover:bg-[#1054AE]/30"
                        >
                          Use Suggested ({formatMoney(bankStatus.suggested_amount)})
                        </button>
                      )}
                      {QUICK_BANK_AMOUNTS.map((amt) => (
                        <button
                          key={amt}
                          type="button"
                          onClick={() => setOpeningBank(String(amt))}
                          className="px-3 py-1.5 rounded-lg bg-[#132240] border border-[#1E3A5F] text-xs font-semibold text-[#A9BDD1] hover:border-[#445E77] hover:text-[#F2F7FF]"
                        >
                          {formatMoney(amt)}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="open-room-notes-input"
                      className="block text-xs font-semibold text-[#A9BDD1] mb-1.5"
                    >
                      Opening Shift Notes (Optional)
                    </label>
                    <textarea
                      id="open-room-notes-input"
                      rows={2}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Add Cage Verification Or Floor Opening Notes"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[#0D192E] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:outline-none focus:border-[#1054AE]"
                    />
                  </div>
                </div>
              )}

              {/* STEP 2: APPLY ROOM PRESET */}
              {step === 2 && (
                <div className="space-y-3">
                  <button
                    type="button"
                    onClick={() => setPresetId('')}
                    className={`w-full p-3.5 rounded-xl border text-left transition-colors flex items-center justify-between gap-3 ${
                      presetId === ''
                        ? 'bg-[#1054AE]/15 border-[#1054AE] text-[#F2F7FF]'
                        : 'bg-[#0D192E] border-[#1E3A5F] text-[#A9BDD1] hover:border-[#445E77]'
                    }`}
                  >
                    <div>
                      <p className="text-sm font-bold">Skip Preset Launch</p>
                      <p className="text-xs text-[#9FB3C8] mt-0.5">
                        Open Room Status Only Without Auto-Opening Tables
                      </p>
                    </div>
                    {presetId === '' && <Check className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />}
                  </button>

                  {presets.length === 0 ? (
                    <div className="p-4 rounded-xl bg-[#0D192E] border border-[#1E3A5F] text-sm text-[#9FB3C8]">
                      No Saved Room Presets Found. Configure Daily Presets To Auto-Open Cash Games And Promotions.
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                      {presets.map((preset) => {
                        const selected = String(presetId) === String(preset.id);
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => setPresetId(String(preset.id))}
                            className={`w-full p-3.5 rounded-xl border text-left transition-colors flex items-start justify-between gap-3 ${
                              selected
                                ? 'bg-[#1054AE]/15 border-[#1054AE] text-[#F2F7FF]'
                                : 'bg-[#0D192E] border-[#1E3A5F] text-[#A9BDD1] hover:border-[#445E77]'
                            }`}
                          >
                            <div className="min-w-0">
                              <p className="text-sm font-bold text-[#F2F7FF] truncate">{preset.name}</p>
                              {preset.description && (
                                <p className="text-xs text-[#9FB3C8] mt-0.5 line-clamp-2">
                                  {preset.description}
                                </p>
                              )}
                              <div className="flex flex-wrap gap-2 mt-2 text-xs font-semibold">
                                <span className="px-2 py-0.5 rounded bg-[#132240] text-[#F2F7FF]">
                                  {asNumber(preset.table_count, 0)} Tables
                                </span>
                                <span className="px-2 py-0.5 rounded bg-[#132240] text-[#F2F7FF]">
                                  {asNumber(preset.promotion_count, 0)} Promos
                                </span>
                                <span className="px-2 py-0.5 rounded bg-[#132240] text-[#F2F7FF]">
                                  {asNumber(preset.tournament_count, 0)} Tournaments
                                </span>
                              </div>
                            </div>
                            {selected && (
                              <Check className="w-5 h-5 text-[#F2F7FF] flex-shrink-0 mt-0.5" aria-hidden="true" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* STEP 3: FLEET HEALTH CHECK */}
              {step === 3 && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F]">
                      <p className="text-xs text-[#9FB3C8] font-medium">Devices Online</p>
                      <p
                        className="text-xl font-bold mt-1"
                        style={{
                          color:
                            devicesTotal === 0
                              ? '#1054AE'
                              : devicesOnline === devicesTotal
                                ? '#1054AE'
                                : devicesOnline > 0
                                  ? '#1054AE'
                                  : '#EF4444',
                        }}
                      >
                        {devicesOnline} / {devicesTotal}
                      </p>
                    </div>
                    <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F]">
                      <p className="text-xs text-[#9FB3C8] font-medium">Fleet Status</p>
                      <p className="text-sm font-bold mt-1.5 text-[#F2F7FF]">
                        {devicesTotal === 0
                          ? 'No Registered Displays'
                          : devicesOnline === devicesTotal
                            ? 'All Displays Online'
                            : 'Check Offline Screens'}
                      </p>
                    </div>
                  </div>

                  {devices.length > 0 && (
                    <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                      {devices.map((dev, idx) => (
                        <div
                          key={dev.device_id || idx}
                          className="px-3.5 py-2.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-[#F2F7FF] truncate">
                              {dev.device_name || 'Display Device'}
                            </p>
                            <p className="text-xs text-[#9FB3C8] capitalize">
                              {dev.device_type || 'Tablet'} | Last Heartbeat: {formatShortTime(dev.last_heartbeat)}
                            </p>
                          </div>
                          <span
                            className={`px-2.5 py-1 rounded-full text-xs font-bold flex-shrink-0 ${
                              dev.is_online
                                ? 'bg-[#0C55C0]/15 text-[#F2F7FF] border border-[#1054AE]/40'
                                : 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40'
                            }`}
                          >
                            {dev.is_online ? 'Online' : 'Offline'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={verifiedDevices}
                    onClick={() => setVerifiedDevices((v) => !v)}
                    className={`w-full p-3.5 rounded-xl border text-left flex items-center gap-3 transition-colors ${
                      verifiedDevices
                        ? 'bg-[#0C55C0]/15 border-[#1054AE]/50 text-[#F2F7FF]'
                        : 'bg-[#132240] border-[#445E77] text-[#F2F7FF] hover:border-[#1054AE]'
                    }`}
                  >
                    <span
                      className={`w-5 h-5 rounded-md border flex items-center justify-center flex-shrink-0 ${
                        verifiedDevices
                          ? 'bg-[#0C55C0] border-[#1054AE] text-[#F2F7FF]'
                          : 'border-[#445E77] bg-[#0A1829]'
                      }`}
                    >
                      {verifiedDevices && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                    </span>
                    <span className="text-sm font-semibold">
                      Confirm Floor Displays And Tablets Checked
                    </span>
                  </button>
                </div>
              )}

              {/* STEP 4: PROMO AND JACKPOT SNAPSHOT */}
              {step === 4 && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F]">
                      <p className="text-xs text-[#9FB3C8] font-medium">Active Promotions</p>
                      <p className="text-xl font-bold text-[#F2F7FF] mt-1">{activePromotionsCount}</p>
                    </div>
                    <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F]">
                      <p className="text-xs text-[#9FB3C8] font-medium">Jackpot Pools</p>
                      <p className="text-xl font-bold text-[#F2F7FF] mt-1">{jackpotEntries.length}</p>
                    </div>
                  </div>

                  {activePromotions.length > 0 ? (
                    <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                      {activePromotions.map((promo) => (
                        <div
                          key={promo.id}
                          className="px-3.5 py-2.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-[#F2F7FF] truncate">{promo.name}</p>
                            <p className="text-xs text-[#9FB3C8]">
                              {promo.prize_description || 'Active Venue Promotion'}
                            </p>
                          </div>
                          {promo.prize_value !== null && promo.prize_value !== undefined && (
                            <span className="px-2.5 py-1 rounded-lg bg-[#132240] text-xs font-bold text-[#F2F7FF] flex-shrink-0">
                              {formatMoney(promo.prize_value)}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#9FB3C8]">
                      No Active Promotions Scheduled Right Now.
                    </div>
                  )}

                  {jackpotEntries.length > 0 && (
                    <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2">
                      <p className="text-xs font-semibold text-[#F2F7FF]">Jackpot Pool Snapshot</p>
                      <div className="grid grid-cols-2 gap-2">
                        {jackpotEntries.map(([key, val]) => (
                          <div
                            key={key}
                            className="px-3 py-2 rounded-lg bg-[#132240] flex items-center justify-between gap-2 text-xs"
                          >
                            <span className="text-[#A9BDD1] truncate capitalize">
                              {key.replace(/_/g, ' ')}
                            </span>
                            <span className="font-bold text-[#F2F7FF]">
                              {Number.isFinite(Number(val)) ? formatMoney(val) : String(val)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={verifiedPromos}
                    onClick={() => setVerifiedPromos((v) => !v)}
                    className={`w-full p-3.5 rounded-xl border text-left flex items-center gap-3 transition-colors ${
                      verifiedPromos
                        ? 'bg-[#0C55C0]/15 border-[#1054AE]/50 text-[#F2F7FF]'
                        : 'bg-[#132240] border-[#445E77] text-[#F2F7FF] hover:border-[#1054AE]'
                    }`}
                  >
                    <span
                      className={`w-5 h-5 rounded-md border flex items-center justify-center flex-shrink-0 ${
                        verifiedPromos
                          ? 'bg-[#0C55C0] border-[#1054AE] text-[#F2F7FF]'
                          : 'border-[#445E77] bg-[#0A1829]'
                      }`}
                    >
                      {verifiedPromos && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                    </span>
                    <span className="text-sm font-semibold">
                      Confirm Promotions And Jackpots Verified
                    </span>
                  </button>
                </div>
              )}

              {/* STEP 5: STAFF CLOCK-IN CHECK */}
              {step === 5 && (
                <div className="space-y-4">
                  <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] flex items-center justify-between">
                    <div>
                      <p className="text-xs text-[#9FB3C8] font-medium">Clocked-In Opening Staff</p>
                      <p className="text-xl font-bold text-[#F2F7FF] mt-1">{clockedInStaffCount}</p>
                    </div>
                    <Clock className="w-6 h-6 text-[#F2F7FF]" aria-hidden="true" />
                  </div>

                  {clockedInStaff.length > 0 ? (
                    <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                      {clockedInStaff.map((member) => (
                        <div
                          key={member.id || member.staff_id}
                          className="px-3.5 py-2.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-[#F2F7FF] truncate">
                              {member.staff_name || 'Staff Member'}
                            </p>
                            <p className="text-xs text-[#9FB3C8] capitalize">
                              {member.staff_role || 'Staff'}
                            </p>
                          </div>
                          <span className="text-xs font-semibold text-[#F2F7FF] flex-shrink-0">
                            In At {formatShortTime(member.clock_in)}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#9FB3C8]">
                      No Active Time-Clock Entries Detected Yet. Verify Floor And Cage Coverage Before Launch.
                    </div>
                  )}

                  {/* Dealer Readiness Panel */}
                  <SatinPanel depth="inset" className="p-4 rounded-xl border border-[#1E3A5F] space-y-3" aria-label="Dealer Readiness">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-bold text-[#F2F7FF]">Dealer Readiness</p>
                        <p className="text-xs text-[#9FB3C8] mt-0.5">
                          Active Certified Dealers Compared Against Selected Opening Tables
                        </p>
                      </div>
                      <span
                        data-dealer-readiness-status={dealerReadiness.status}
                        className={`px-2.5 py-1 rounded-full text-xs font-bold border ${
                          dealerReadiness.status === 'ready'
                            ? 'bg-[#0C55C0]/15 border-[#1054AE]/50 text-[#F2F7FF]'
                            : dealerReadiness.status === 'short' || dealerReadiness.status === 'none'
                              ? 'bg-[#EF4444]/15 border-[#EF4444]/50 text-[#FCA5A5]'
                              : 'bg-[#1054AE]/15 border-[#1054AE]/50 text-[#F2F7FF]'
                        }`}
                      >
                        {dealersLoading
                          ? 'Checking Dealers...'
                          : dealerReadiness.status === 'ready'
                            ? 'Ready'
                            : dealerReadiness.status === 'short'
                              ? 'Short Staffed'
                              : dealerReadiness.status === 'cert_gap'
                                ? 'Check Certifications'
                                : 'No Dealers'}
                      </span>
                    </div>

                    {dealersError ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/40 text-xs text-[#FCA5A5]">
                        <span>{dealersError}</span>
                        <SatinButton
                          variant="ghost"
                          size="sm"
                          className="min-h-[44px] px-3 text-xs font-semibold"
                          onClick={() => fetchDealerReadiness()}
                        >
                          Retry
                        </SatinButton>
                      </div>
                    ) : (
                      <>
                        <div
                          role="status"
                          className={`p-3 rounded-xl border flex items-center gap-2.5 text-xs font-semibold ${
                            dealerReadiness.status === 'ready'
                              ? 'bg-[#0C55C0]/10 border-[#1054AE]/40 text-[#F2F7FF]'
                              : dealerReadiness.status === 'short' || dealerReadiness.status === 'none'
                                ? 'bg-[#1054AE]/10 border-[#1054AE]/50 text-[#F2F7FF]'
                                : 'bg-[#1054AE]/10 border-[#1054AE]/40 text-[#F2F7FF]'
                          }`}
                        >
                          {dealerReadiness.status === 'ready' ? (
                            <CheckCircle2 className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" aria-hidden="true" />
                          ) : (
                            <AlertCircle className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" aria-hidden="true" />
                          )}
                          <span>{dealerReadiness.summaryMessage}</span>
                        </div>

                        {dealerReadiness.certifiedByGame.length > 0 && (
                          <div className="space-y-1.5">
                            <p className="text-xs font-semibold text-[#A9BDD1]">Certified Dealers By Game Type</p>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              {dealerReadiness.certifiedByGame.map((group) => (
                                <div
                                  key={group.gameType}
                                  className={`px-3 py-2 rounded-lg border bg-[#0D192E] ${
                                    group.shortfall > 0 ? 'border-[#1054AE]/60' : 'border-[#1E3A5F]'
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2 text-xs">
                                    <span className="font-bold text-[#F2F7FF]">{group.label}</span>
                                    <span className={group.shortfall > 0 ? 'font-bold text-[#F2F7FF]' : 'font-semibold text-[#F2F7FF]'}>
                                      {group.count} Certified{group.tablesNeeded > 0 ? ` / ${group.tablesNeeded} ${group.tablesNeeded === 1 ? 'Table' : 'Tables'}` : ''}
                                    </span>
                                  </div>
                                  <p className="text-xs text-[#9FB3C8] mt-1 truncate">
                                    {group.dealers.length > 0
                                      ? group.dealers.map((d) => d.name).join(', ')
                                      : 'No Certified Dealers Available'}
                                  </p>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        <SatinButton
                          variant="card"
                          role="switch"
                          aria-checked={autoAssignDealers}
                          onClick={() => setAutoAssignDealers((v) => !v)}
                          className="w-full min-h-[44px] p-3 rounded-xl text-left flex items-center gap-3"
                        >
                          <span
                            className={`w-5 h-5 rounded-md border flex items-center justify-center flex-shrink-0 ${
                              autoAssignDealers
                                ? 'bg-[#0C55C0] border-[#1054AE] text-[#F2F7FF]'
                                : 'border-[#445E77] bg-[#0A1829]'
                            }`}
                          >
                            {autoAssignDealers && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                          </span>
                          <span className="min-w-0">
                            <span className="block text-sm font-semibold text-[#F2F7FF]">
                              Auto-Assign Available Dealers After Opening
                            </span>
                            <span className="block text-xs text-[#9FB3C8]">
                              Matches Certified Dealers To Newly Opened Tables Via Rotation
                            </span>
                          </span>
                        </SatinButton>
                      </>
                    )}
                  </SatinPanel>

                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={verifiedStaff}
                    onClick={() => setVerifiedStaff((v) => !v)}
                    className={`w-full p-3.5 rounded-xl border text-left flex items-center gap-3 transition-colors ${
                      verifiedStaff
                        ? 'bg-[#0C55C0]/15 border-[#1054AE]/50 text-[#F2F7FF]'
                        : 'bg-[#132240] border-[#445E77] text-[#F2F7FF] hover:border-[#1054AE]'
                    }`}
                  >
                    <span
                      className={`w-5 h-5 rounded-md border flex items-center justify-center flex-shrink-0 ${
                        verifiedStaff
                          ? 'bg-[#0C55C0] border-[#1054AE] text-[#F2F7FF]'
                          : 'border-[#445E77] bg-[#0A1829]'
                      }`}
                    >
                      {verifiedStaff && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                    </span>
                    <span className="text-sm font-semibold">
                      Confirm Opening Shift Staff Clocked In
                    </span>
                  </button>
                </div>
              )}

              {/* STEP 6: OPEN POKER ROOM */}
              {step === 6 && (
                <div className="space-y-4">
                  <div className="p-4 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2.5">
                    <div className="flex items-center justify-between text-xs font-semibold">
                      <span className="text-[#A9BDD1]">Pre-Flight Readiness Progress</span>
                      <span className={readiness.ready ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}>
                        {readiness.completed} / {readiness.total} Complete ({readiness.percent}%)
                      </span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-[#132240] overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${readiness.percent}%`,
                          background: readiness.ready ? '#1054AE' : '#1054AE',
                        }}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {[
                      {
                        stepNum: 1,
                        label: 'Opening Cage Bank',
                        value: readiness.steps.bank ? formatMoney(openingBank) : 'Missing Amount',
                        ok: readiness.steps.bank,
                      },
                      {
                        stepNum: 2,
                        label: 'Room Preset',
                        value: selectedPreset ? selectedPreset.name : 'Skip Preset Launch',
                        ok: true,
                      },
                      {
                        stepNum: 3,
                        label: 'Fleet Health Check',
                        value: readiness.steps.devices
                          ? `Verified (${devicesOnline}/${devicesTotal} Online)`
                          : 'Not Verified',
                        ok: readiness.steps.devices,
                      },
                      {
                        stepNum: 4,
                        label: 'Promo And Jackpot Snapshot',
                        value: readiness.steps.promos
                          ? `Verified (${activePromotionsCount} Active)`
                          : 'Not Verified',
                        ok: readiness.steps.promos,
                      },
                      {
                        stepNum: 5,
                        label: 'Staff Clock-In Check',
                        value: readiness.steps.staff
                          ? `Verified (${clockedInStaffCount} Clocked In)`
                          : 'Not Verified',
                        ok: readiness.steps.staff,
                      },
                    ].map((row) => (
                      <button
                        key={row.stepNum}
                        type="button"
                        onClick={() => setStep(row.stepNum)}
                        className={`p-3 rounded-xl border text-left flex items-center justify-between gap-2 transition-colors ${
                          row.ok
                            ? 'bg-[#0D192E] border-[#1054AE]/40'
                            : 'bg-[#EF4444]/10 border-[#EF4444]/40'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="text-xs text-[#9FB3C8] font-medium">{row.label}</p>
                          <p className="text-sm font-bold text-[#F2F7FF] truncate mt-0.5">{row.value}</p>
                        </div>
                        {row.ok ? (
                          <CheckCircle2 className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" aria-hidden="true" />
                        ) : (
                          <AlertCircle className="w-4 h-4 text-[#EF4444] flex-shrink-0" aria-hidden="true" />
                        )}
                      </button>
                    ))}
                  </div>

                  {/* Step 6 Dealer Readiness Summary & Auto-Assign Toggle */}
                  <SatinPanel depth="inset" className="p-3.5 rounded-xl border border-[#1E3A5F] space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[#F2F7FF]">Dealer Readiness</span>
                      <span className={`text-xs font-semibold ${dealerReadiness.status === 'ready' ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`}>
                        {dealerReadiness.summaryMessage}
                      </span>
                    </div>
                    <SatinButton
                      variant="card"
                      role="switch"
                      aria-checked={autoAssignDealers}
                      onClick={() => setAutoAssignDealers((v) => !v)}
                      className="w-full min-h-[44px] p-2.5 rounded-xl text-left flex items-center gap-3"
                    >
                      <span
                        className={`w-5 h-5 rounded-md border flex items-center justify-center flex-shrink-0 ${
                          autoAssignDealers
                            ? 'bg-[#0C55C0] border-[#1054AE] text-[#F2F7FF]'
                            : 'border-[#445E77] bg-[#0A1829]'
                        }`}
                      >
                        {autoAssignDealers && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                      </span>
                      <span className="text-xs font-semibold text-[#F2F7FF]">
                        Auto-Assign Available Dealers After Opening
                      </span>
                    </SatinButton>
                  </SatinPanel>

                  {!readiness.ready && (
                    <div className="p-3 rounded-xl bg-[#132240] border border-[#1054AE]/40 text-xs text-[#F2F7FF]">
                      Complete All Required Checks Before Opening: {readiness.missing.join(', ')}.
                    </div>
                  )}

                  {submitError && (
                    <div className="p-3 rounded-xl bg-[#EF4444]/10 border border-[#EF4444]/40 text-sm text-[#EF4444] flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
                      <span>{submitError}</span>
                    </div>
                  )}
                  {openingUnconfirmed && (
                    <button type="button" onClick={() => window.location.reload()}
                      className="px-4 py-2 rounded-xl bg-[#1054AE] text-[#F2F7FF] text-sm font-bold">
                      Refresh Room State
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 bg-[#0D192E] border-t border-[#1E3A5F] flex items-center justify-between gap-3">
          {launchResult ? (
            <button
              type="button"
              onClick={() => onClose?.()}
              className="ml-auto px-5 py-2.5 rounded-xl bg-[#1054AE] hover:bg-[#1054AE] text-[#F2F7FF] text-sm font-bold transition-colors"
            >
              Done
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setStep((s) => Math.max(1, s - 1))}
                disabled={step === 1 || submitting}
                className="px-4 py-2 rounded-xl bg-[#132240] border border-[#445E77] text-xs font-semibold text-[#A9BDD1] hover:text-[#F2F7FF] disabled:opacity-40 flex items-center gap-1.5"
              >
                <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                <span>Previous Step</span>
              </button>

              {step < WIZARD_STEPS.length ? (
                <button
                  type="button"
                  onClick={() => setStep((s) => Math.min(WIZARD_STEPS.length, s + 1))}
                  className="px-5 py-2 rounded-xl bg-[#1054AE] hover:bg-[#1054AE] text-[#F2F7FF] text-xs font-bold flex items-center gap-1.5 transition-colors"
                >
                  <span>Next Step</span>
                  <ChevronRight className="w-4 h-4" aria-hidden="true" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleFlipRoomOpen}
                  disabled={!readiness.ready || submitting || openingUnconfirmed}
                  className="px-5 py-2.5 rounded-xl bg-[#0C55C0] hover:bg-[#0C55C0] text-[#F2F7FF] text-sm font-bold flex items-center gap-2 disabled:opacity-40 transition-colors"
                >
                  {submitting ? (
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Play className="w-4 h-4" aria-hidden="true" />
                  )}
                  <span>
                    {assigningDealers
                      ? 'Assigning Dealers...'
                      : submitting
                        ? 'Opening Room...'
                        : 'Flip Room Open'}
                  </span>
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
