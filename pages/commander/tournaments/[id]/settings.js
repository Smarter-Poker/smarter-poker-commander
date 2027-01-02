import { rebuySetupText } from '../../../../src/lib/commander/rebuySetupText';
import styles from '../../../../styles/Director.module.css';
import { DirectorNav, PhotoKey, money } from '../../../../src/components/commander/td/DirectorUI';
/**
 * Tournament Settings & Structure Editor
 * /commander/tournaments/[id]/settings
 *
 * - Edit blind structure (add/remove/reorder levels + breaks + "Add Break Every N Levels")
 * - Payout calculator (auto-compute based on entries, bounty carve-out, guarantee floor, live sum-to-100% validator)
 * - Full tournament configuration (freeroll-safe $0 buy-in/fee, scheduled start, multi-day, clock preset, shot clock, rebuys/add-on)
 * - Save As Venue Template / Load / Delete Venue Templates
 */
import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { clockPresetOptions } from '../../../../src/lib/commander/clockPresetOptions';
import { useRouter } from 'next/router';
import dynamic from 'next/dynamic';
import SEOHead from '../../../../src/components/seo/SEOHead';
import CommanderLayout from '../../../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../../../src/components/commander/shared/LoadError';
import { useConfirmAction } from '../../../../src/components/commander/shared/ConfirmModal';
import { Save, Plus, Trash2, Clock, DollarSign, Coffee, Loader2, Settings, Check, ArrowLeft, AlertTriangle, AlertCircle, ShieldCheck, BookmarkPlus, Vault } from 'lucide-react';
import { validateBlindStructure, normalizeStructure } from '../../../../src/lib/commander/structureValidation';
import { broadcastChange } from '../../../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../../../src/engine/EventBus';
import { getStaffSession } from '../../../../src/lib/commander/clientAuth';
import { commanderFetch, commanderFetchJSON } from '../../../../src/lib/commander/commanderFetch';
import PageHelp from '../../../../src/components/commander/shared/PageHelp';
import { apiData, asArray, asObject, readJson } from '../../../../src/lib/commander/apiShape';

import useVenueTimeZone from '../../../../src/hooks/useVenueTimeZone';
import { tournamentStartLabel } from '../../../../src/lib/commander/tournamentSchedule';
import { SatinPanel, SatinButton } from '../../../../src/components/commander/shared/Satin';
import { tournamentShotClockEnableLocked } from '../../../../src/lib/commander/tournamentShotClock';
import {
  normalizeShotClockConfig,
  buildShotClockSettingsPatch,
  validateStructurePreflight,
  SUPPORTED_CURRENCIES,
  PAYOUT_CURVE_PRESETS,
  getDefaultRedrawLevels,
  getDefaultPayoutPreset,
  JURISDICTION_COMPLIANCE_PRESETS,
  applyJurisdictionCompliancePreset,
} from '../../../../src/lib/commander/tournamentAnalytics';

function parseKeepApartGroupsInput(raw) {
  return String(raw || '')
    .split(/\r?\n|;/)
    .map((line) => line.split(',').map((m) => m.trim()).filter(Boolean))
    .filter((group) => group.length >= 2);
}

function formatKeepApartGroupsInput(groups) {
  if (!Array.isArray(groups) || groups.length === 0) return '';
  return groups
    .map((g) => (Array.isArray(g) ? g : (Array.isArray(g?.members) ? g.members : [])))
    .filter((g) => g.length > 0)
    .map((g) => g.join(', '))
    .join('\n');
}

function parseRedrawLevelsInput(raw, fallbackTableMax = 9) {
  const parsed = String(raw || '')
    .split(/[,\s/]+/)
    .map((v) => parseInt(v.trim(), 10))
    .filter((n) => Number.isFinite(n) && n >= 2 && n <= 200);
  if (parsed.length === 0) return getDefaultRedrawLevels(fallbackTableMax);
  return [...new Set(parsed)].sort((a, b) => b - a);
}

const BlindStructureEditor = dynamic(
  () => import('../../../../src/components/commander/tournaments/BlindStructureEditor'),
  { ssr: false }
);
const MysteryChestThemePicker = dynamic(
  () => import('../../../../src/components/commander/MysteryChestThemePicker'),
  { ssr: false }
);
const TournamentScheduleDialog = dynamic(() => import('../../../../src/components/commander/tournaments/TournamentScheduleDialog'), { ssr: false });
const TournamentProMathDrawer = dynamic(
  () => import('../../../../src/components/commander/tournaments/TournamentProMathDrawer'),
  { ssr: false }
);

const parseBlinds = (raw) => {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.length > 0) {
    try {
      const p = JSON.parse(raw);
      if (Array.isArray(p)) return p;
    } catch (e) {
      console.warn('[App] Handled exception:', e);
    }
  }
  return [];
};

function withSequentialLevels(rawLevels) {
  let lvl = 0;
  return (Array.isArray(rawLevels) ? rawLevels : []).map((row) => {
    if (!row || typeof row !== 'object') return row;
    const duration = row.duration ?? row.duration_minutes ?? (row.is_break ? 10 : 20);
    if (row.is_break) {
      return { ...row, duration };
    }
    lvl += 1;
    return { ...row, level: lvl, duration };
  });
}

function toLocalDateTimeInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function hydrateTournamentNumericFields(t = {}) {
  return {
    buyinAmount: t.buyin_amount ?? 100,
    buyinFee: t.buyin_fee ?? 0,
    startingChips: t.starting_chips ?? 15000,
    maxEntries: t.max_entries != null ? String(t.max_entries) : '',
    guaranteedPool: t.guaranteed_pool != null ? String(t.guaranteed_pool) : '',
    rebuyLevels: t.rebuy_end_level ?? 4,
    rebuyCost: t.rebuy_amount ?? 100,
    rebuyChips: t.rebuy_chips ?? 10000,
    maxRebuys: t.max_rebuys != null ? String(t.max_rebuys) : '',
    addonCost: t.addon_amount ?? 100,
    addonChips: t.addon_chips ?? 15000,
    addonAtBreak: t.addon_at_break != null ? String(t.addon_at_break) : '',
    lateRegLevels: t.late_registration_levels ?? 6,
  };
}

export function computeSettingsPrizePool({
  estimatedEntries = 0,
  buyinAmount = 0,
  tournamentType = 'freezeout',
  bountyAmount = 0,
  guaranteedPool = 0,
}) {
  const entries = Math.max(0, Number(estimatedEntries) || 0);
  const buyin = Math.max(0, Number(buyinAmount) || 0);
  const bounty = ['bounty', 'pko', 'mystery_bounty'].includes(tournamentType)
    ? Math.min(buyin, Math.max(0, Number(bountyAmount) || 0))
    : 0;
  const netBuyin = Math.max(0, buyin - bounty);
  const collectedPool = entries * netBuyin;
  const bountyPool = entries * bounty;
  const guarantee = Math.max(0, Number(guaranteedPool) || 0);
  const totalPool = Math.max(collectedPool, guarantee);
  const overlay = Math.max(0, guarantee - collectedPool);
  return { netBuyin, collectedPool, bountyPool, totalPool, overlay };
}

export function isPayoutSumValid(customPayouts, tournamentType = 'freezeout') {
  if (tournamentType === 'satellite') return true;
  if (!Array.isArray(customPayouts) || customPayouts.length === 0) return false;
  const sum = customPayouts.reduce((s, p) => s + (Number(p?.pct ?? p?.percentage) || 0), 0);
  return Math.abs(sum - 100) <= 0.5;
}

// ===== PRESET TEMPLATES =====
const STRUCTURE_TEMPLATES = {
  turbo: {
    name: 'Turbo',
    description: '10-Min Levels, BB Ante, Fast Action (40 Levels)',
    starting_chips: 10000,
    levels: [
      { small_blind: 25, big_blind: 50, ante: 0, duration: 10 },
      { small_blind: 50, big_blind: 100, ante: 0, duration: 10 },
      { small_blind: 75, big_blind: 150, ante: 150, duration: 10 },
      { small_blind: 100, big_blind: 200, ante: 200, duration: 10 },
      { small_blind: 150, big_blind: 300, ante: 300, duration: 10 },
      { small_blind: 200, big_blind: 400, ante: 400, duration: 10 },
      { is_break: true, duration: 10 },
      { small_blind: 300, big_blind: 600, ante: 600, duration: 10 },
      { small_blind: 400, big_blind: 800, ante: 800, duration: 10 },
      { small_blind: 500, big_blind: 1000, ante: 1000, duration: 10 },
      { small_blind: 700, big_blind: 1400, ante: 1400, duration: 10 },
      { small_blind: 1000, big_blind: 2000, ante: 2000, duration: 10 },
      { small_blind: 1500, big_blind: 3000, ante: 3000, duration: 10 },
      { is_break: true, duration: 10 },
      { small_blind: 2000, big_blind: 4000, ante: 4000, duration: 10 },
      { small_blind: 3000, big_blind: 6000, ante: 6000, duration: 10 },
      { small_blind: 4000, big_blind: 8000, ante: 8000, duration: 10 },
      { small_blind: 5000, big_blind: 10000, ante: 10000, duration: 10 },
      { small_blind: 6000, big_blind: 12000, ante: 12000, duration: 10 },
      { small_blind: 8000, big_blind: 16000, ante: 16000, duration: 10 },
      { is_break: true, duration: 10 },
      { small_blind: 10000, big_blind: 20000, ante: 20000, duration: 10 },
      { small_blind: 12000, big_blind: 25000, ante: 25000, duration: 10 },
      { small_blind: 15000, big_blind: 30000, ante: 30000, duration: 10 },
      { small_blind: 20000, big_blind: 40000, ante: 40000, duration: 10 },
      { small_blind: 25000, big_blind: 50000, ante: 50000, duration: 10 },
      { small_blind: 30000, big_blind: 60000, ante: 60000, duration: 10 },
      { is_break: true, duration: 10 },
      { small_blind: 40000, big_blind: 80000, ante: 80000, duration: 10 },
      { small_blind: 50000, big_blind: 100000, ante: 100000, duration: 10 },
      { small_blind: 60000, big_blind: 120000, ante: 120000, duration: 10 },
      { small_blind: 80000, big_blind: 160000, ante: 160000, duration: 10 },
      { small_blind: 100000, big_blind: 200000, ante: 200000, duration: 10 },
      { small_blind: 150000, big_blind: 300000, ante: 300000, duration: 10 },
      { is_break: true, duration: 10 },
      { small_blind: 200000, big_blind: 400000, ante: 400000, duration: 10 },
      { small_blind: 250000, big_blind: 500000, ante: 500000, duration: 10 },
      { small_blind: 300000, big_blind: 600000, ante: 600000, duration: 10 },
      { small_blind: 400000, big_blind: 800000, ante: 800000, duration: 10 },
      { small_blind: 500000, big_blind: 1000000, ante: 1000000, duration: 10 },
    ],
  },
  standard: {
    name: 'Standard',
    description: '20-Min Levels, BB Ante, Balanced Pace (40 Levels)',
    starting_chips: 15000,
    levels: [
      { small_blind: 25, big_blind: 50, ante: 0, duration: 20 },
      { small_blind: 50, big_blind: 100, ante: 0, duration: 20 },
      { small_blind: 75, big_blind: 150, ante: 150, duration: 20 },
      { small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
      { small_blind: 150, big_blind: 300, ante: 300, duration: 20 },
      { small_blind: 200, big_blind: 400, ante: 400, duration: 20 },
      { is_break: true, duration: 15 },
      { small_blind: 300, big_blind: 600, ante: 600, duration: 20 },
      { small_blind: 400, big_blind: 800, ante: 800, duration: 20 },
      { small_blind: 500, big_blind: 1000, ante: 1000, duration: 20 },
      { small_blind: 600, big_blind: 1200, ante: 1200, duration: 20 },
      { small_blind: 800, big_blind: 1600, ante: 1600, duration: 20 },
      { small_blind: 1000, big_blind: 2000, ante: 2000, duration: 20 },
      { is_break: true, duration: 15 },
      { small_blind: 1500, big_blind: 3000, ante: 3000, duration: 20 },
      { small_blind: 2000, big_blind: 4000, ante: 4000, duration: 20 },
      { small_blind: 3000, big_blind: 6000, ante: 6000, duration: 20 },
      { small_blind: 4000, big_blind: 8000, ante: 8000, duration: 20 },
      { small_blind: 5000, big_blind: 10000, ante: 10000, duration: 20 },
      { small_blind: 6000, big_blind: 12000, ante: 12000, duration: 20 },
      { is_break: true, duration: 15 },
      { small_blind: 8000, big_blind: 16000, ante: 16000, duration: 20 },
      { small_blind: 10000, big_blind: 20000, ante: 20000, duration: 20 },
      { small_blind: 12000, big_blind: 25000, ante: 25000, duration: 20 },
      { small_blind: 15000, big_blind: 30000, ante: 30000, duration: 20 },
      { small_blind: 20000, big_blind: 40000, ante: 40000, duration: 20 },
      { small_blind: 25000, big_blind: 50000, ante: 50000, duration: 20 },
      { is_break: true, duration: 15 },
      { small_blind: 30000, big_blind: 60000, ante: 60000, duration: 20 },
      { small_blind: 40000, big_blind: 80000, ante: 80000, duration: 20 },
      { small_blind: 50000, big_blind: 100000, ante: 100000, duration: 20 },
      { small_blind: 60000, big_blind: 120000, ante: 120000, duration: 20 },
      { small_blind: 80000, big_blind: 160000, ante: 160000, duration: 20 },
      { small_blind: 100000, big_blind: 200000, ante: 200000, duration: 20 },
      { is_break: true, duration: 15 },
      { small_blind: 150000, big_blind: 300000, ante: 300000, duration: 20 },
      { small_blind: 200000, big_blind: 400000, ante: 400000, duration: 20 },
      { small_blind: 250000, big_blind: 500000, ante: 500000, duration: 20 },
      { small_blind: 300000, big_blind: 600000, ante: 600000, duration: 20 },
      { small_blind: 400000, big_blind: 800000, ante: 800000, duration: 20 },
      { small_blind: 500000, big_blind: 1000000, ante: 1000000, duration: 20 },
    ],
  },
  deep_stack: {
    name: 'Deep Stack',
    description: '30-Min Levels, BB Ante, Lots Of Play (40 Levels)',
    starting_chips: 25000,
    levels: [
      { small_blind: 25, big_blind: 50, ante: 0, duration: 30 },
      { small_blind: 50, big_blind: 100, ante: 0, duration: 30 },
      { small_blind: 75, big_blind: 150, ante: 150, duration: 30 },
      { small_blind: 100, big_blind: 200, ante: 200, duration: 30 },
      { is_break: true, duration: 20 },
      { small_blind: 150, big_blind: 300, ante: 300, duration: 30 },
      { small_blind: 200, big_blind: 400, ante: 400, duration: 30 },
      { small_blind: 300, big_blind: 600, ante: 600, duration: 30 },
      { small_blind: 400, big_blind: 800, ante: 800, duration: 30 },
      { is_break: true, duration: 20 },
      { small_blind: 500, big_blind: 1000, ante: 1000, duration: 30 },
      { small_blind: 600, big_blind: 1200, ante: 1200, duration: 30 },
      { small_blind: 800, big_blind: 1600, ante: 1600, duration: 30 },
      { small_blind: 1000, big_blind: 2000, ante: 2000, duration: 30 },
      { is_break: true, duration: 20 },
      { small_blind: 1500, big_blind: 3000, ante: 3000, duration: 30 },
      { small_blind: 2000, big_blind: 4000, ante: 4000, duration: 30 },
      { small_blind: 3000, big_blind: 6000, ante: 6000, duration: 30 },
      { small_blind: 4000, big_blind: 8000, ante: 8000, duration: 30 },
      { is_break: true, duration: 20 },
      { small_blind: 5000, big_blind: 10000, ante: 10000, duration: 30 },
      { small_blind: 6000, big_blind: 12000, ante: 12000, duration: 30 },
      { small_blind: 8000, big_blind: 16000, ante: 16000, duration: 30 },
      { small_blind: 10000, big_blind: 20000, ante: 20000, duration: 30 },
      { is_break: true, duration: 20 },
      { small_blind: 12000, big_blind: 25000, ante: 25000, duration: 30 },
      { small_blind: 15000, big_blind: 30000, ante: 30000, duration: 30 },
      { small_blind: 20000, big_blind: 40000, ante: 40000, duration: 30 },
      { small_blind: 25000, big_blind: 50000, ante: 50000, duration: 30 },
      { is_break: true, duration: 20 },
      { small_blind: 30000, big_blind: 60000, ante: 60000, duration: 30 },
      { small_blind: 40000, big_blind: 80000, ante: 80000, duration: 30 },
      { small_blind: 50000, big_blind: 100000, ante: 100000, duration: 30 },
      { small_blind: 60000, big_blind: 120000, ante: 120000, duration: 30 },
      { is_break: true, duration: 20 },
      { small_blind: 80000, big_blind: 160000, ante: 160000, duration: 30 },
      { small_blind: 100000, big_blind: 200000, ante: 200000, duration: 30 },
      { small_blind: 150000, big_blind: 300000, ante: 300000, duration: 30 },
      { small_blind: 200000, big_blind: 400000, ante: 400000, duration: 30 },
      { is_break: true, duration: 20 },
      { small_blind: 250000, big_blind: 500000, ante: 500000, duration: 30 },
      { small_blind: 300000, big_blind: 600000, ante: 600000, duration: 30 },
    ],
  },
};

// ===== PAYOUT STRUCTURES =====
const PAYOUT_STRUCTURES = {
  conservative: {
    name: 'Conservative (Top 10%)',
    getPlaces: (entries) => Math.max(3, Math.ceil(entries * 0.10)),
    percentages: {
      3: [50, 30, 20],
      4: [45, 25, 18, 12],
      5: [40, 23, 16, 12, 9],
      6: [38, 22, 15, 11, 8, 6],
      7: [35, 20, 14, 11, 8, 7, 5],
      8: [33, 19, 13, 10, 8, 7, 5.5, 4.5],
      9: [31, 18, 12.5, 10, 8, 7, 5.5, 4.5, 3.5],
      10: [30, 17, 12, 9.5, 7.5, 6.5, 5.5, 4.5, 4, 3.5],
    },
  },
  standard: {
    name: 'Standard (Top 15%)',
    getPlaces: (entries) => Math.max(3, Math.ceil(entries * 0.15)),
    percentages: {
      3: [50, 30, 20],
      4: [43, 25, 18, 14],
      5: [38, 23, 16, 13, 10],
      6: [35, 21, 15, 12, 9.5, 7.5],
      7: [33, 20, 14, 11, 9, 7, 6],
      8: [30, 18, 13, 10, 8.5, 7.5, 7, 6],
      9: [28, 17, 12.5, 10, 8.5, 7.5, 6.5, 5.5, 4.5],
      10: [27, 16, 12, 9.5, 8, 7, 6, 5.5, 5, 4],
    },
  },
  flat: {
    name: 'Flat (Top 20%)',
    getPlaces: (entries) => Math.max(3, Math.ceil(entries * 0.20)),
    percentages: {
      3: [45, 30, 25],
      4: [40, 27, 19, 14],
      5: [35, 24, 17, 14, 10],
      6: [32, 22, 16, 13, 10, 7],
      7: [30, 20, 15, 12, 10, 7.5, 5.5],
      8: [28, 19, 14, 11, 9, 8, 6, 5],
      9: [26, 18, 13, 10.5, 9, 7.5, 6.5, 5.5, 4],
      10: [25, 17, 12.5, 10, 8.5, 7.5, 6.5, 5.5, 4.5, 3.5],
    },
  },
};

function calculatePayouts(entries, pool, structure) {
  const safeEntries = Math.max(3, Number(entries) || 3);
  const places = Math.min(structure.getPlaces(safeEntries), 10);
  const pcts = structure.percentages[places] || structure.percentages[3];
  const safePool = Math.max(0, Number(pool) || 0);
  return pcts.map((pct, i) => ({
    place: i + 1,
    percentage: pct,
    amount: Math.round((safePool * pct) / 100),
  }));
}

export default function TournamentSettings() {
  useEffect(() => { busEmit.sessionStart('commander-tournaments-id-settings'); }, []);
  const router = useRouter();
  const { id } = router.query;
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  const [tournament, setTournament] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [activeTab, setActiveTab] = useState('structure');
  useEffect(() => {
    if (router.isReady) setActiveTab(['config', 'payouts'].includes(router.query.tab) ? router.query.tab : 'structure');
  }, [id, router.isReady, router.query.tab]);

  // Config
  const [name, setName] = useState('');
  const [tournamentType, setTournamentType] = useState('freezeout');
  const [buyinAmount, setBuyinAmount] = useState(100);
  const [buyinFee, setBuyinFee] = useState(0);
  const [startingChips, setStartingChips] = useState(15000);
  const [maxEntries, setMaxEntries] = useState('');
  const [guaranteedPool, setGuaranteedPool] = useState('');
  const venueZone = useVenueTimeZone();
  const [editSchedule, setEditSchedule] = useState(false);
  const [scheduledStart, setScheduledStart] = useState('');
  const [isMultiDay, setIsMultiDay] = useState(false);
  const [totalDays, setTotalDays] = useState(2);
  const [flightLabel, setFlightLabel] = useState('');
  const [resumeTime, setResumeTime] = useState('');
  const [rebuyAllowed, setRebuyAllowed] = useState(false);
  const [rebuyLevels, setRebuyLevels] = useState(4);
  const [rebuyCost, setRebuyCost] = useState(100);
  const [rebuyChips, setRebuyChips] = useState(10000);
  const [maxRebuys, setMaxRebuys] = useState('');
  const [addonAllowed, setAddonAllowed] = useState(false);
  const [addonCost, setAddonCost] = useState(100);
  const [addonChips, setAddonChips] = useState(15000);
  const [addonAtBreak, setAddonAtBreak] = useState('');
  const [lateRegLevels, setLateRegLevels] = useState(6);
  const [clockColor, setClockColor] = useState('navy');
  const [clockPresetId, setClockPresetId] = useState('');
  const [clockPresets, setClockPresets] = useState(() => clockPresetOptions());
  const [shotClockEnabled, setShotClockEnabled] = useState(false);
  const [shotClockSeconds, setShotClockSeconds] = useState(30);
  const [shotClockTimeBanks, setShotClockTimeBanks] = useState(6);
  const [shotClockTimeBankSeconds, setShotClockTimeBankSeconds] = useState(30);
  const [tableMax, setTableMax] = useState(9);
  const [currency, setCurrency] = useState('USD');
  const [payoutPreset, setPayoutPreset] = useState('flat_club_daily');
  const [redrawLevelsInput, setRedrawLevelsInput] = useState('27, 18, 9');
  const [staffPoolPct, setStaffPoolPct] = useState('0');
  const [promoDropPct, setPromoDropPct] = useState('0');
  const [dealerBonusEnabled, setDealerBonusEnabled] = useState(false);
  const [dealerBonusCost, setDealerBonusCost] = useState('10');
  const [dealerBonusChips, setDealerBonusChips] = useState('5000');
  const [earlyBirdEnabled, setEarlyBirdEnabled] = useState(false);
  const [earlyBirdChips, setEarlyBirdChips] = useState('2000');
  const [earlyBirdCutoffLevel, setEarlyBirdCutoffLevel] = useState('1');
  const [bbaPrecedence, setBbaPrecedence] = useState('bb_first');
  const [ftMinAvgBb, setFtMinAvgBb] = useState('25');
  const [headsUpHalveMinutes, setHeadsUpHalveMinutes] = useState(true);
  const [mysteryBountyActivationGate, setMysteryBountyActivationGate] = useState('itm');
  const [mysteryBountyActivationLevel, setMysteryBountyActivationLevel] = useState('10');
  const [lowStackBbWarning, setLowStackBbWarning] = useState('10');
  const [satelliteTargetSeatCost, setSatelliteTargetSeatCost] = useState('');
  const [keepApartGroupsInput, setKeepApartGroupsInput] = useState('');
  const [jurisdictionPreset, setJurisdictionPreset] = useState('');
  const [freerollMinCashHours, setFreerollMinCashHours] = useState('0');
  const [freerollDiscountTierHours, setFreerollDiscountTierHours] = useState('0');
  const [freerollStrictOnly, setFreerollStrictOnly] = useState(false);
  const [bubbleProtectionEnabled, setBubbleProtectionEnabled] = useState(false);
  const [settingsBlob, setSettingsBlob] = useState({});
  const [payoutDenomination, setPayoutDenomination] = useState(5);
  const [bountyAmount, setBountyAmount] = useState('');
  const [seatValue, setSeatValue] = useState('');
  const [seatsAwarded, setSeatsAwarded] = useState('');
  const [leaderboardId, setLeaderboardId] = useState('');
  const [leaderboards, setLeaderboards] = useState([]);

  // Structure
  const [levels, setLevels] = useState([]);
  const [breakEveryN, setBreakEveryN] = useState(4);
  const [breakDurationMin, setBreakDurationMin] = useState(15);
  const [payoutStructure, setPayoutStructure] = useState('standard');
  const [estimatedEntries, setEstimatedEntries] = useState(30);
  const [customPayouts, setCustomPayouts] = useState([]);

  // Saved (venue-scoped) templates
  const [templates, setTemplates] = useState([]);
  const [showTemplatePicker, setShowTemplatePicker] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [templateBusy, setTemplateBusy] = useState(false);
  const [templateNotice, setTemplateNotice] = useState(null);
  const savingRef = useRef(false);
  const templateBusyRef = useRef(false);
  const deletingTplRef = useRef(false);

  const [ackedWarnings, setAckedWarnings] = useState('');
  const [toast, setToast] = useState(null);
  const [showMathDrawer, setShowMathDrawer] = useState(false);
  const [mathDrawerTab, setMathDrawerTab] = useState('inventory');

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    if (!templateNotice) return;
    const t = setTimeout(() => setTemplateNotice(null), 5000);
    return () => clearTimeout(t);
  }, [templateNotice]);

  // Auth guard
  useEffect(() => {
    const stored = getStaffSession();
    if (!stored) {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      return;
    }
    try {
      const s = JSON.parse(stored);
      if (!s?.venue_id) {
        router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      }
    } catch {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
  }, [router]);

  // Fetch tournament
  const loadTournament = useCallback(async (signal) => {
    if (!router.isReady || !id) return;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${id}`, signal ? { signal } : {});
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || `Could Not Load Tournament Settings (${res.status})`);
        setLoadError(msg);
        return;
      }

      const t = asObject(apiData(json).tournament);
      if (!t.id) {
        setLoadError('Tournament Not Found');
        return;
      }

      setTournament(t);
      setName(t.name || '');
      setTournamentType(t.tournament_type || 'freezeout');

      // P0-06 fix: nullish coalescing preserves $0 freerolls & $0 house fees
      const nums = hydrateTournamentNumericFields(t);
      setBuyinAmount(nums.buyinAmount);
      setBuyinFee(nums.buyinFee);
      setStartingChips(nums.startingChips);
      setMaxEntries(nums.maxEntries);
      setGuaranteedPool(nums.guaranteedPool);
      setRebuyAllowed(Boolean(t.allows_rebuys || t.rebuy_allowed));
      setRebuyLevels(nums.rebuyLevels);
      setRebuyCost(nums.rebuyCost);
      setRebuyChips(nums.rebuyChips);
      setMaxRebuys(nums.maxRebuys);
      setAddonAllowed(Boolean(t.allows_addon || t.addon_allowed));
      setAddonCost(nums.addonCost);
      setAddonChips(nums.addonChips);
      setAddonAtBreak(nums.addonAtBreak);
      setLateRegLevels(nums.lateRegLevels);
      setScheduledStart(toLocalDateTimeInput(t.scheduled_start));
      setIsMultiDay(Boolean(t.is_multi_day));
      setTotalDays(t.total_days ?? 2);
      setFlightLabel(t.flight_label || '');
      setResumeTime(toLocalDateTimeInput(t.resume_time));

      const blob = (t.settings && typeof t.settings === 'object') ? t.settings : {};
      setSettingsBlob(blob);
      setClockColor(blob.clock_color || t.clock_color || 'navy');
      setClockPresetId(blob.clock_preset_id || t.clock_preset_id || '');
      const normSc = normalizeShotClockConfig(blob);
      setShotClockEnabled(normSc.enabled);
      setShotClockSeconds(normSc.seconds);
      setShotClockTimeBanks(normSc.time_bank_chips);
      setShotClockTimeBankSeconds(normSc.time_bank_seconds);
      const hydratedTableMax = Number(blob.table_max) || 9;
      setTableMax(hydratedTableMax);
      setCurrency(blob.currency || 'USD');
      setPayoutPreset(blob.payout_preset || getDefaultPayoutPreset(t));
      const hydratedRedraws = Array.isArray(blob.redraw_levels) && blob.redraw_levels.length > 0
        ? blob.redraw_levels
        : getDefaultRedrawLevels(hydratedTableMax);
      setRedrawLevelsInput(hydratedRedraws.join(', '));
      setStaffPoolPct(blob.fee_breakdown?.staff_pool_pct != null ? String(blob.fee_breakdown.staff_pool_pct) : '0');
      setPromoDropPct(blob.fee_breakdown?.promo_drop_pct != null ? String(blob.fee_breakdown.promo_drop_pct) : '0');
      setDealerBonusEnabled(Boolean(blob.dealer_bonus?.enabled));
      setDealerBonusCost(blob.dealer_bonus?.cost != null ? String(blob.dealer_bonus.cost) : '10');
      setDealerBonusChips(blob.dealer_bonus?.chips != null ? String(blob.dealer_bonus.chips) : '5000');
      setEarlyBirdEnabled(Boolean(blob.early_bird_bonus?.enabled));
      setEarlyBirdChips(blob.early_bird_bonus?.chips != null ? String(blob.early_bird_bonus.chips) : '2000');
      setEarlyBirdCutoffLevel(blob.early_bird_bonus?.cutoff_level != null ? String(blob.early_bird_bonus.cutoff_level) : '1');
      setBbaPrecedence(blob.tda_rules?.bba_precedence === 'ante_first' ? 'ante_first' : 'bb_first');
      const resolvedFtMinBb = blob.ft_min_avg_bb ?? blob.final_table_rules?.min_avg_bb_rollback;
      setFtMinAvgBb(resolvedFtMinBb != null ? String(resolvedFtMinBb) : '25');
      const resolvedHuHalve = blob.heads_up_halve_minutes ?? blob.final_table_rules?.heads_up_halve_minutes;
      setHeadsUpHalveMinutes(resolvedHuHalve !== undefined ? Boolean(resolvedHuHalve) : true);
      const resolvedMbGate = blob.mystery_bounty_activation_mode
        ?? blob.mystery_bounty_activation_gate
        ?? blob.mystery_bounty_activation
        ?? blob.mystery_bounty?.activation_mode;
      setMysteryBountyActivationGate(
        ['itm', 'day2', 'level', 'immediate'].includes(resolvedMbGate)
          ? resolvedMbGate
          : 'itm'
      );
      const resolvedMbLevel = blob.mystery_bounty_activation_level ?? blob.mystery_bounty?.active_from_level;
      setMysteryBountyActivationLevel(
        resolvedMbLevel != null ? String(resolvedMbLevel) : '10'
      );
      setLowStackBbWarning(blob.low_stack_bb_warning != null ? String(blob.low_stack_bb_warning) : '10');
      const satSeatCost = blob.target_seat_cost ?? blob.satellite_target_seat_cost ?? blob.satellite?.seat_value;
      setSatelliteTargetSeatCost(satSeatCost != null ? String(satSeatCost) : '');
      setKeepApartGroupsInput(formatKeepApartGroupsInput(blob.keep_apart_groups));
      setJurisdictionPreset(blob.jurisdiction_preset || '');
      setFreerollMinCashHours(
        blob.freeroll_qualification?.min_cash_hours != null
          ? String(blob.freeroll_qualification.min_cash_hours)
          : '0'
      );
      setFreerollDiscountTierHours(
        blob.freeroll_qualification?.discount_tier_hours != null
          ? String(blob.freeroll_qualification.discount_tier_hours)
          : '0'
      );
      setFreerollStrictOnly(Boolean(blob.freeroll_qualification?.strict_qualification_only));
      setBubbleProtectionEnabled(Boolean(blob.bubble_protection_enabled));
      setPayoutDenomination(
        blob.payout_denomination === undefined || blob.payout_denomination === null
          ? 5
          : (Number(blob.payout_denomination) || 1)
      );
      setBountyAmount(t.bounty_amount != null ? String(t.bounty_amount) : '');
      setSeatValue(blob.satellite?.seat_value != null ? String(blob.satellite.seat_value) : '');
      setSeatsAwarded(
        blob.satellite?.seats_awarded === undefined || blob.satellite?.seats_awarded === null
          ? ''
          : String(blob.satellite.seats_awarded)
      );
      setLeaderboardId(t.leaderboard_id || '');

      const storedLevels = withSequentialLevels(normalizeStructure(parseBlinds(t.blind_structure)));
      setLevels(storedLevels.length > 0 ? storedLevels : withSequentialLevels(STRUCTURE_TEMPLATES.standard.levels));
      const seedEntries = t.entry_count || t.current_entries || 30;
      if (t.entry_count) setEstimatedEntries(t.entry_count);
      else if (t.current_entries) setEstimatedEntries(t.current_entries);

      const savedPayouts = Array.isArray(t.payout_structure)
        ? t.payout_structure
        : (Array.isArray(t.custom_payouts) ? t.custom_payouts : null);
      if (savedPayouts && savedPayouts.length > 0) {
        setCustomPayouts(savedPayouts.map((p, i) => ({
          place: p.place || i + 1,
          pct: Number(p.pct != null ? p.pct : p.percentage) || 0,
        })));
        if (typeof t.payout_structure === 'string' && t.payout_structure) setPayoutStructure(t.payout_structure);
      } else {
        if (typeof t.payout_structure === 'string' && t.payout_structure) setPayoutStructure(t.payout_structure);
        const seedKey = (typeof t.payout_structure === 'string' && t.payout_structure) || 'standard';
        const seedStruct = PAYOUT_STRUCTURES[seedKey] || PAYOUT_STRUCTURES.standard;
        const poolPreview = computeSettingsPrizePool({
          estimatedEntries: seedEntries,
          buyinAmount: nums.buyinAmount,
          tournamentType: t.tournament_type || 'freezeout',
          bountyAmount: t.bounty_amount || 0,
          guaranteedPool: t.guaranteed_pool || 0,
        }).totalPool;
        setCustomPayouts(calculatePayouts(seedEntries, poolPreview, seedStruct).map(p => ({ place: p.place, pct: p.percentage })));
      }
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.warn(err);
        setLoadError('Connection Error Loading Tournament Settings.');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [id, router.isReady]);

  useEffect(() => {
    if (!router.isReady || !id) return;
    const controller = new AbortController();
    loadTournament(controller.signal);
    return () => { controller.abort(); };
  }, [id, router.isReady, loadTournament]);

  // ===== LEVEL MANAGEMENT =====
  const addBreakEveryNLevels = () => {
    const interval = Math.max(1, parseInt(breakEveryN, 10) || 4);
    const dur = Math.max(1, parseInt(breakDurationMin, 10) || 15);
    const playingOnly = levels.filter(l => !l.is_break);
    if (playingOnly.length <= interval) {
      setToast({ type: 'error', text: `Need More Than ${interval} Playing Levels To Insert Breaks.` });
      return;
    }
    const rebuilt = [];
    playingOnly.forEach((lvl, idx) => {
      rebuilt.push(lvl);
      const num = idx + 1;
      if (num % interval === 0 && num < playingOnly.length) {
        rebuilt.push({ is_break: true, duration: dur, label: 'Break' });
      }
    });
    setLevels(withSequentialLevels(rebuilt));
    setToast({ type: 'success', text: `Inserted ${dur}-Minute Breaks After Every ${interval} Levels.` });
  };

  const loadTemplate = (key) => {
    const template = STRUCTURE_TEMPLATES[key];
    setLevels(withSequentialLevels(template.levels));
    setStartingChips(template.starting_chips);
  };

  const handleImportedSheetMetadata = useCallback((meta) => {
    if (!meta || typeof meta !== 'object') return;
    const isCompletedOrCanceled = ['completed', 'cancelled', 'canceled'].includes(
      String(tournament?.status || '').toLowerCase(),
    );
    if (isCompletedOrCanceled) return;
    if (!((tournament?.current_entries || 0) > 0)) {
      if (Number.isFinite(meta.buyinAmount) && meta.buyinAmount > 0) {
        setBuyinAmount(meta.buyinAmount);
        setBuyinFee(Number.isFinite(meta.buyinFee) && meta.buyinFee >= 0 ? meta.buyinFee : 0);
      } else if (Number.isFinite(meta.buyIn) && meta.buyIn > 0) {
        setBuyinAmount(meta.buyIn);
        setBuyinFee(0);
      }
      if (Number.isFinite(meta.startingStack) && meta.startingStack >= 100) {
        setStartingChips(meta.startingStack);
      }
    }
    if (Number.isFinite(meta.lateRegLevels) && meta.lateRegLevels >= 1) {
      setLateRegLevels(meta.lateRegLevels);
    }
    if (Number.isFinite(meta.guarantee) && meta.guarantee > 0) {
      setGuaranteedPool(String(meta.guarantee));
    }
  }, [tournament?.status, tournament?.current_entries]);

  // ===== PAYOUT MANAGEMENT =====
  const poolMetrics = computeSettingsPrizePool({
    estimatedEntries,
    buyinAmount,
    tournamentType,
    bountyAmount: bountyAmount === '' ? 0 : parseInt(bountyAmount, 10) || 0,
    guaranteedPool: guaranteedPool === '' ? 0 : parseInt(guaranteedPool, 10) || 0,
  });
  const totalPool = poolMetrics.totalPool;

  const genPayoutsFromPreset = (key) => {
    setPayoutStructure(key);
    const struct = PAYOUT_STRUCTURES[key] || PAYOUT_STRUCTURES.standard;
    setCustomPayouts(calculatePayouts(estimatedEntries, totalPool, struct).map(p => ({ place: p.place, pct: p.percentage })));
  };

  const updatePayoutPct = (index, value) => {
    const updated = [...customPayouts];
    updated[index] = { ...updated[index], pct: parseFloat(value) || 0 };
    setCustomPayouts(updated);
  };

  const addPayoutPlace = () => {
    setCustomPayouts([...customPayouts, { place: customPayouts.length + 1, pct: 0 }]);
  };

  const removePayoutPlace = (index) => {
    setCustomPayouts(customPayouts.filter((_, i) => i !== index).map((p, i) => ({ ...p, place: i + 1 })));
  };

  const autoBalanceFirstPlace = () => {
    if (customPayouts.length === 0) return;
    const otherSum = customPayouts.slice(1).reduce((s, p) => s + (Number(p.pct) || 0), 0);
    const remainder = Math.max(0, Number((100 - otherSum).toFixed(2)));
    const updated = [...customPayouts];
    updated[0] = { ...updated[0], pct: remainder };
    setCustomPayouts(updated);
  };

  // ===== SEASON LEADERBOARDS & CLOCK PRESETS (venue-scoped) =====
  useEffect(() => {
    if (!tournament?.venue_id) return;
    let cancelled = false;
    (async () => {
      try {
        const [lbJson, cpJson] = await Promise.all([
          commanderFetchJSON('/api/commander/tournaments/leaderboards', {}).catch(() => null),
          commanderFetchJSON('/api/commander/clock-presets', {}).catch(() => null),
        ]);
        if (!cancelled && lbJson?.success) setLeaderboards(asArray(apiData(lbJson).leaderboards));
        if (!cancelled && cpJson?.success) {
          const cpList = Array.isArray(cpJson?.data) ? cpJson.data : asArray(apiData(cpJson).presets);
          setClockPresets(clockPresetOptions(cpList));
        }
      } catch (err) {
        console.warn('Fetch venue lookups error:', err);
      }
    })();
    return () => { cancelled = true; };
  }, [tournament?.venue_id]);

  // ===== SAVED TEMPLATES (venue-scoped) =====
  const fetchTemplates = useCallback(async () => {
    if (!tournament?.venue_id) return;
    try {
      const json = await commanderFetchJSON(`/api/commander/tournaments/templates?venue_id=${tournament.venue_id}`);
      if (json?.success) setTemplates(asArray(apiData(json).templates));
    } catch (err) {
      console.warn(err);
    }
  }, [tournament?.venue_id]);

  const openTemplatePicker = () => {
    const next = !showTemplatePicker;
    setShowTemplatePicker(next);
    if (next) fetchTemplates();
  };

  const buildSettings = () => {
    const next = { ...(settingsBlob || {}), clock_color: clockColor };
    next.clock_preset_id = clockPresetId || null;
    Object.assign(next, buildShotClockSettingsPatch({
      enabled: shotClockEnabled,
      seconds: shotClockSeconds,
      time_bank_chips: shotClockTimeBanks,
      time_bank_seconds: shotClockTimeBankSeconds,
    }));

    const safeTableMax = Math.max(6, Math.min(10, parseInt(tableMax, 10) || 9));
    next.table_max = safeTableMax;
    next.currency = currency || 'USD';
    next.payout_preset = payoutPreset || 'flat_club_daily';
    next.redraw_levels = parseRedrawLevelsInput(redrawLevelsInput, safeTableMax);
    next.fee_breakdown = {
      ...(next.fee_breakdown || {}),
      staff_pool_pct: Math.max(0, Math.min(25, parseFloat(staffPoolPct) || 0)),
      promo_drop_pct: Math.max(0, Math.min(25, parseFloat(promoDropPct) || 0)),
    };
    next.dealer_bonus = {
      enabled: Boolean(dealerBonusEnabled),
      cost: Math.max(0, parseInt(dealerBonusCost, 10) || 0),
      chips: Math.max(0, parseInt(dealerBonusChips, 10) || 0),
    };
    next.early_bird_bonus = {
      enabled: Boolean(earlyBirdEnabled),
      chips: Math.max(0, parseInt(earlyBirdChips, 10) || 0),
      cutoff_level: Math.max(1, parseInt(earlyBirdCutoffLevel, 10) || 1),
    };
    next.tda_rules = {
      tda_version: '2024',
      ...(next.tda_rules || {}),
      bba_precedence: bbaPrecedence === 'ante_first' ? 'ante_first' : 'bb_first',
    };
    const parsedFtMinBb = Math.max(0, parseInt(ftMinAvgBb, 10) || 0);
    next.ft_min_avg_bb = parsedFtMinBb;
    next.heads_up_halve_minutes = Boolean(headsUpHalveMinutes);
    next.final_table_rules = {
      ...(next.final_table_rules || {}),
      min_avg_bb_rollback: parsedFtMinBb,
      heads_up_halve_minutes: Boolean(headsUpHalveMinutes),
    };
    const resolvedGate = ['itm', 'day2', 'level', 'immediate'].includes(mysteryBountyActivationGate)
      ? mysteryBountyActivationGate
      : 'itm';
    next.mystery_bounty_activation_mode = resolvedGate;
    next.mystery_bounty_activation_gate = resolvedGate;
    next.mystery_bounty_activation = resolvedGate;
    if (resolvedGate === 'level') {
      next.mystery_bounty_activation_level = Math.max(1, parseInt(mysteryBountyActivationLevel, 10) || 1);
    } else if (next.mystery_bounty_activation_level !== undefined) {
      delete next.mystery_bounty_activation_level;
    }
    next.low_stack_bb_warning = Math.max(0, parseInt(lowStackBbWarning, 10) || 0);
    const parsedTargetSeatCost = satelliteTargetSeatCost === '' ? null : Math.max(0, parseInt(satelliteTargetSeatCost, 10) || 0);
    if (parsedTargetSeatCost != null && parsedTargetSeatCost > 0) {
      next.target_seat_cost = parsedTargetSeatCost;
      next.satellite_target_seat_cost = parsedTargetSeatCost;
    } else {
      if (next.target_seat_cost !== undefined) delete next.target_seat_cost;
      if (next.satellite_target_seat_cost !== undefined) delete next.satellite_target_seat_cost;
    }
    next.keep_apart_groups = parseKeepApartGroupsInput(keepApartGroupsInput);

    if (jurisdictionPreset) {
      Object.assign(next, applyJurisdictionCompliancePreset(jurisdictionPreset, {}));
    } else if (next.jurisdiction_preset !== undefined) {
      delete next.jurisdiction_preset;
    }
    next.freeroll_qualification = {
      ...(next.freeroll_qualification || {}),
      min_cash_hours: Math.max(0, parseFloat(freerollMinCashHours) || 0),
      discount_tier_hours: Math.max(0, parseFloat(freerollDiscountTierHours) || 0),
      strict_qualification_only: Boolean(freerollStrictOnly),
    };
    next.bubble_protection_enabled = Boolean(bubbleProtectionEnabled);

    const denom = Number(payoutDenomination) || 1;
    next.payout_denomination = denom > 1 ? denom : 1;

    if (['bounty', 'pko', 'mystery_bounty'].includes(tournamentType) && bountyAmount !== '') {
      next.bounty_amount = parseInt(bountyAmount, 10) || 0;
    } else if (next.bounty_amount !== undefined) {
      delete next.bounty_amount;
    }

    if (addonAllowed && addonAtBreak !== '') {
      next.addon_at_break = parseInt(addonAtBreak, 10) || null;
    } else if (next.addon_at_break !== undefined) {
      delete next.addon_at_break;
    }

    if (tournamentType === 'satellite') {
      const value = seatValue !== ''
        ? (parseInt(seatValue, 10) || 0)
        : (satelliteTargetSeatCost !== '' ? (parseInt(satelliteTargetSeatCost, 10) || 0) : 0);
      next.satellite = {
        seat_value: value,
        seats_awarded: seatsAwarded === '' ? null : Math.max(0, parseInt(seatsAwarded, 10) || 0),
      };
    } else if (next.satellite) {
      delete next.satellite;
    }

    return next;
  };

  const payoutSum = customPayouts.reduce((s, p) => s + (Number(p.pct) || 0), 0);
  const payoutSumOk = isPayoutSumValid(customPayouts, tournamentType);

  const saveAsTemplate = async () => {
    if (!tournament?.venue_id || templateBusy || templateBusyRef.current) return;
    const resolvedName = templateName.trim() || `${(name || 'Tournament').trim()} Template`;
    const templateCheck = validateBlindStructure(levels);
    const templateErrors = templateCheck.errors.filter(e => e.severity === 'error');
    if (templateErrors.length > 0) {
      setActiveTab('structure');
      const msg = `Cannot Save Template: ${templateErrors.length.toLocaleString()} Blind Structure Error${templateErrors.length === 1 ? '' : 's'}.`;
      setTemplateNotice({ type: 'error', text: msg });
      setToast({ type: 'error', text: msg });
      return;
    }
    if (!payoutSumOk) {
      setActiveTab('payouts');
      const msg = `Cannot Save Template: Payouts Total ${payoutSum.toFixed(2)}% (Must Total 100%).`;
      setTemplateNotice({ type: 'error', text: msg });
      setToast({ type: 'error', text: msg });
      return;
    }
    templateBusyRef.current = true;
    setTemplateBusy(true);
    setTemplateNotice(null);
    const payoutPayload = customPayouts.map((p, i) => ({ place: p.place || i + 1, pct: Number(p.pct) || 0 }));
    const { clock_state: _droppedClock, ...cleanTemplateSettings } = buildSettings();
    try {
      const res = await commanderFetch('/api/commander/tournaments/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: tournament.venue_id,
          name: resolvedName,
          tournament_type: tournamentType,
          buyin_amount: buyinAmount,
          buyin_fee: buyinFee,
          starting_chips: startingChips,
          blind_structure: levels,
          payout_structure: payoutPayload,
          late_registration_levels: lateRegLevels,
          allows_rebuys: rebuyAllowed,
          rebuy_amount: rebuyCost,
          rebuy_chips: rebuyChips,
          max_rebuys: maxRebuys !== '' ? parseInt(maxRebuys, 10) : null,
          rebuy_end_level: rebuyLevels,
          allows_addon: addonAllowed,
          addon_amount: addonCost,
          addon_chips: addonChips,
          max_entries: maxEntries !== '' ? parseInt(maxEntries, 10) : null,
          bounty_amount: ['bounty', 'pko', 'mystery_bounty'].includes(tournamentType)
            ? (bountyAmount === '' ? null : parseInt(bountyAmount, 10))
            : null,
          leaderboard_id: leaderboardId || null,
          settings: cleanTemplateSettings,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const errMsg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || `Failed To Save Template (${res.status}).`);
        setTemplateNotice({ type: 'error', text: errMsg });
        setToast({ type: 'error', text: errMsg });
        return;
      }
      setTemplateName('');
      const okMsg = `Saved Venue Template "${resolvedName}".`;
      setTemplateNotice({ type: 'success', text: okMsg });
      setToast({ type: 'success', text: okMsg });
      fetchTemplates();
    } catch (err) {
      console.warn(err);
      const errMsg = 'Failed To Save Venue Template.';
      setTemplateNotice({ type: 'error', text: errMsg });
      setToast({ type: 'error', text: errMsg });
    } finally {
      templateBusyRef.current = false;
      setTemplateBusy(false);
    }
  };

  const deleteSavedTemplate = (tpl) => {
    if (!tpl?.id || deletingTplRef.current) return;
    requestConfirm(
      `Delete "${tpl.name}" From Saved Venue Templates? Existing Tournaments Will Not Be Affected.`,
      async () => {
        if (deletingTplRef.current) return;
        deletingTplRef.current = true;
        try {
          const res = await commanderFetch(`/api/commander/tournaments/templates/${tpl.id}`, { method: 'DELETE' });
          const json = await readJson(res);
          if (!res.ok || !json?.success) {
            const msg = typeof json?.error === 'string'
              ? json.error
              : (json?.error?.message || `Failed To Delete Template (${res.status}).`);
            setToast({ type: 'error', text: msg });
            return;
          }
          setTemplates((prev) => prev.filter((item) => item.id !== tpl.id));
          setToast({ type: 'success', text: `Deleted Template "${tpl.name}".` });
        } catch (err) {
          console.warn(err);
          setToast({ type: 'error', text: 'Failed To Delete Template.' });
        } finally {
          deletingTplRef.current = false;
        }
      },
      { confirmLabel: 'Delete Template', variant: 'danger' }
    );
  };

  const loadSavedTemplate = (tpl) => {
    if (!tpl) return;
    setName(tpl.name || name);
    if (tpl.tournament_type) setTournamentType(tpl.tournament_type);
    if (tpl.buyin_amount != null) setBuyinAmount(tpl.buyin_amount);
    if (tpl.buyin_fee != null) setBuyinFee(tpl.buyin_fee);
    if (tpl.starting_chips != null) setStartingChips(tpl.starting_chips);
    const tplLevels = withSequentialLevels(normalizeStructure(parseBlinds(tpl.blind_structure)));
    if (tplLevels.length > 0) setLevels(tplLevels);
    if (tpl.late_registration_levels != null) setLateRegLevels(tpl.late_registration_levels);
    setRebuyAllowed(Boolean(tpl.allows_rebuys));
    if (tpl.rebuy_amount != null) setRebuyCost(tpl.rebuy_amount);
    if (tpl.rebuy_chips != null) setRebuyChips(tpl.rebuy_chips);
    if (tpl.rebuy_end_level != null) setRebuyLevels(tpl.rebuy_end_level);
    setMaxRebuys(tpl.max_rebuys != null ? String(tpl.max_rebuys) : '');
    setAddonAllowed(Boolean(tpl.allows_addon));
    if (tpl.addon_amount != null) setAddonCost(tpl.addon_amount);
    if (tpl.addon_chips != null) setAddonChips(tpl.addon_chips);
    if (tpl.max_entries != null) setMaxEntries(String(tpl.max_entries));
    if (tpl.leaderboard_id != null) setLeaderboardId(tpl.leaderboard_id || '');

    // Hydrate bounty_amount + tpl.settings.* (clock_color, payout_denomination, satellite, preset, shot clock)
    const tplSettings = (tpl.settings && typeof tpl.settings === 'object') ? tpl.settings : {};
    const { clock_state: _dropClock, ...safeTplSettings } = tplSettings;
    setSettingsBlob((prev) => ({ ...(prev || {}), ...safeTplSettings }));

    const tplBounty = tpl.bounty_amount ?? tplSettings.bounty_amount;
    setBountyAmount(tplBounty != null ? String(tplBounty) : '');

    if (tplSettings.clock_color) setClockColor(tplSettings.clock_color);
    if (tplSettings.clock_preset_id !== undefined) setClockPresetId(tplSettings.clock_preset_id || '');
    const tplSc = normalizeShotClockConfig(tpl.shot_clock ? { shot_clock: tpl.shot_clock } : tplSettings);
    setShotClockEnabled(tplSc.enabled);
    setShotClockSeconds(tplSc.seconds);
    setShotClockTimeBanks(tplSc.time_bank_chips);
    setShotClockTimeBankSeconds(tplSc.time_bank_seconds);

    const nextTableMax = Number(tpl.table_max ?? tplSettings.table_max ?? 9) || 9;
    setTableMax(nextTableMax);
    setCurrency(tpl.currency || tplSettings.currency || 'USD');
    setPayoutPreset(tpl.payout_preset || tplSettings.payout_preset || getDefaultPayoutPreset(tpl));
    const nextRedraws = Array.isArray(tpl.redraw_levels) && tpl.redraw_levels.length > 0
      ? tpl.redraw_levels
      : (Array.isArray(tplSettings.redraw_levels) && tplSettings.redraw_levels.length > 0
        ? tplSettings.redraw_levels
        : getDefaultRedrawLevels(nextTableMax));
    setRedrawLevelsInput(nextRedraws.join(', '));
    const fb = tpl.fee_breakdown || tplSettings.fee_breakdown || null;
    setStaffPoolPct(fb?.staff_pool_pct != null ? String(fb.staff_pool_pct) : '0');
    setPromoDropPct(fb?.promo_drop_pct != null ? String(fb.promo_drop_pct) : '0');
    const db = tpl.dealer_bonus || tplSettings.dealer_bonus || null;
    setDealerBonusEnabled(Boolean(db?.enabled));
    setDealerBonusCost(db?.cost != null ? String(db.cost) : '10');
    setDealerBonusChips(db?.chips != null ? String(db.chips) : '5000');
    const eb = tpl.early_bird_bonus || tplSettings.early_bird_bonus || null;
    setEarlyBirdEnabled(Boolean(eb?.enabled));
    setEarlyBirdChips(eb?.chips != null ? String(eb.chips) : '2000');
    setEarlyBirdCutoffLevel(eb?.cutoff_level != null ? String(eb.cutoff_level) : '1');
    const tr = tpl.tda_rules || tplSettings.tda_rules || null;
    setBbaPrecedence(tr?.bba_precedence === 'ante_first' ? 'ante_first' : 'bb_first');
    setJurisdictionPreset(tplSettings.jurisdiction_preset || '');
    setFreerollMinCashHours(
      tplSettings.freeroll_qualification?.min_cash_hours != null
        ? String(tplSettings.freeroll_qualification.min_cash_hours)
        : '0'
    );
    setFreerollDiscountTierHours(
      tplSettings.freeroll_qualification?.discount_tier_hours != null
        ? String(tplSettings.freeroll_qualification.discount_tier_hours)
        : '0'
    );
    setFreerollStrictOnly(Boolean(tplSettings.freeroll_qualification?.strict_qualification_only));
    setBubbleProtectionEnabled(Boolean(tplSettings.bubble_protection_enabled));
    if (tplSettings.payout_denomination != null) {
      setPayoutDenomination(Number(tplSettings.payout_denomination) || 1);
    }
    if (tplSettings.addon_at_break !== undefined) {
      setAddonAtBreak(tplSettings.addon_at_break != null ? String(tplSettings.addon_at_break) : '');
    }
    if (tplSettings.satellite) {
      setSeatValue(tplSettings.satellite.seat_value != null ? String(tplSettings.satellite.seat_value) : '');
      setSeatsAwarded(tplSettings.satellite.seats_awarded != null ? String(tplSettings.satellite.seats_awarded) : '');
    } else {
      setSeatValue('');
      setSeatsAwarded('');
    }

    if (Array.isArray(tpl.payout_structure) && tpl.payout_structure.length > 0) {
      setCustomPayouts(tpl.payout_structure.map((p, i) => ({
        place: p.place || i + 1,
        pct: Number(p.pct != null ? p.pct : p.percentage) || 0,
      })));
    }
    setShowTemplatePicker(false);
    setToast({ type: 'success', text: `Loaded Template "${tpl.name}".` });
  };

  // ===== BLIND STRUCTURE & PAYOUT VALIDATION =====
  const structureCheck = validateBlindStructure(levels);
  const structureErrorList = structureCheck.errors.filter(e => e.severity === 'error');
  const structureWarningList = structureCheck.errors.filter(e => e.severity === 'warning');
  const warningSignature = structureWarningList.map(w => `${w.level_index}:${w.code}`).join('|');
  const warningsAcknowledged = structureWarningList.length === 0 || ackedWarnings === warningSignature;
  const payoutBlocked = !payoutSumOk;
  const saveBlocked = structureErrorList.length > 0 || !warningsAcknowledged || payoutBlocked;

  const preflightReport = useMemo(() => validateStructurePreflight({
    blindStructure: levels,
    startingChips: Number(startingChips) || 0,
    lateRegLevels: Number(lateRegLevels) || 0,
    gameVariant: settingsBlob?.game_variant || tournament?.variant || 'nlh',
    tournamentType,
    bountyAmount: bountyAmount === '' ? 0 : parseInt(bountyAmount, 10) || 0,
    expectedEntries: Number(estimatedEntries) || 50,
    mysteryBountyEnvelopes: settingsBlob?.mystery_bounty?.tiers || settingsBlob?.mystery_bounty_envelopes || null,
  }), [levels, startingChips, lateRegLevels, settingsBlob, tournament?.variant, tournamentType, bountyAmount, estimatedEntries]);

  // ===== SAVE =====
  const saveSettings = async () => {
    if (saving || savingRef.current) return;
    if (structureErrorList.length > 0) {
      setActiveTab('structure');
      setToast({
        type: 'error',
        text: `Cannot Save: ${structureErrorList.length.toLocaleString()} Blind Structure Error${structureErrorList.length === 1 ? '' : 's'}. Fix Them In The Blind Structure Tab.`,
      });
      return;
    }
    if (!warningsAcknowledged) {
      setActiveTab('structure');
      setToast({ type: 'error', text: 'Review The Blind Structure Warnings And Acknowledge Them Before Saving.' });
      return;
    }
    if (payoutBlocked) {
      setActiveTab('payouts');
      setToast({
        type: 'error',
        text: `Cannot Save: Payouts Total ${payoutSum.toFixed(2)}% (Must Total 100%).`,
      });
      return;
    }
    savingRef.current = true;
    setSaving(true);
    const payoutPayload = customPayouts.map((p, i) => ({ place: p.place || i + 1, pct: Number(p.pct) || 0 }));
    try {
      const payload = {
        name,
        tournament_type: tournamentType,
        buyin_amount: Number(buyinAmount) || 0,
        buyin_fee: Number(buyinFee) || 0,
        starting_chips: Number(startingChips) || 0,
        max_entries: maxEntries !== '' ? parseInt(maxEntries, 10) : null,
        guaranteed_pool: guaranteedPool !== '' ? parseInt(guaranteedPool, 10) : null,
        allows_rebuys: rebuyAllowed,
        rebuy_end_level: rebuyLevels,
        rebuy_amount: rebuyCost,
        rebuy_chips: rebuyChips,
        max_rebuys: maxRebuys !== '' ? parseInt(maxRebuys, 10) : null,
        allows_addon: addonAllowed,
        addon_amount: addonCost,
        addon_chips: addonChips,
        addon_at_break: addonAtBreak !== '' ? parseInt(addonAtBreak, 10) : null,
        late_registration_levels: lateRegLevels,
        is_multi_day: isMultiDay,
        total_days: isMultiDay ? Math.max(2, parseInt(totalDays, 10) || 2) : 1,
        flight_label: isMultiDay && flightLabel.trim() ? flightLabel.trim() : null,
        ...(isMultiDay !== Boolean(tournament.is_multi_day) || resumeTime !== toLocalDateTimeInput(tournament.resume_time)
          ? { resume_time: isMultiDay && resumeTime ? new Date(resumeTime).toISOString() : null } : {}),
        blind_structure: levels,
        payout_structure: payoutPayload,
        paying_places: payoutPayload.length,
        leaderboard_id: leaderboardId || null,
        bounty_amount: ['bounty', 'pko', 'mystery_bounty'].includes(tournamentType)
          ? (bountyAmount === '' ? null : parseInt(bountyAmount, 10))
          : null,
        settings: buildSettings(),
      };
      if (scheduledStart && scheduledStart !== toLocalDateTimeInput(tournament.scheduled_start)) {
        const parsedStart = new Date(scheduledStart);
        if (!isNaN(parsedStart.getTime())) payload.scheduled_start = parsedStart.toISOString();
      }

      const res = await commanderFetch(`/api/commander/tournaments/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const serverMsg = typeof json?.error === 'string' ? json.error : json?.error?.message;
        setToast({ type: 'error', text: serverMsg || `Save Failed (${res.status}). Please Try Again.` });
        return;
      }
      setSaved(true);
      setToast({ type: 'success', text: 'Tournament Settings Saved.' });
      setTimeout(() => setSaved(false), 2000);
      broadcastChange('tournaments');
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Save Failed. Please Check Your Connection And Try Again.' });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const payoutRows = customPayouts.map((p, i) => ({
    place: p.place || i + 1,
    pct: Number(p.pct) || 0,
    amount: Math.round((totalPool * (Number(p.pct) || 0)) / 100),
  }));
  const totalMinutes = levels.reduce((sum, l) => sum + (l.duration ?? l.duration_minutes ?? 0), 0);
  const totalHours = (totalMinutes / 60).toFixed(1);
  const levelCount = levels.filter(l => !l.is_break).length;
  const breakCount = levels.filter(l => l.is_break).length;
  const hasPaidEntries = (tournament?.current_entries || 0) > 0;
  const shotClockEnableLocked = tournamentShotClockEnableLocked(tournament);
  const backHref = id ? `/commander/td/${id}` : '/commander/tournaments';

  if (loading) {
    return (
      <CommanderLayout title="Tournament Settings" backHref={backHref}>
        <div className="min-h-[60vh] flex items-center justify-center">
          <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
        </div>
      </CommanderLayout>
    );
  }

  if (loadError || !tournament) {
    return (
      <CommanderLayout title="Tournament Settings" backHref={backHref}>
        <LoadError message={loadError || 'Could Not Load Tournament Settings'} onRetry={() => loadTournament()} />
      </CommanderLayout>
    );
  }

  const TABS = [
    { key: 'structure', label: 'Blind Structure', icon: Clock },
    { key: 'config', label: 'Configuration', icon: Settings },
    { key: 'payouts', label: 'Payouts', icon: DollarSign },
  ];

  const payoutDiff = Number((100 - payoutSum).toFixed(2));

  return (
    <CommanderLayout title="Tournament Settings" backHref={backHref}>
      <SEOHead
        title="Commander - Settings"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <div className={styles.root}>
        <DirectorNav id={id} active="settings" />

        {/* Header */}
        <div className={styles.eventBar} data-page-bar="">
          <div className="flex items-center gap-3 min-w-0">
            <SatinButton variant="secondary" type="button" onClick={() => router.back()} aria-label="Back"
              className="w-11 h-11 flex items-center justify-center rounded-lg transition-colors flex-shrink-0" style={{ border: '1px solid #3A5873' }}>
              <ArrowLeft className="w-5 h-5 text-white" />
            </SatinButton>
            <p className="text-lg font-bold text-white break-words" role="status">{name}</p>
          </div>
          <SatinButton variant="primary"
            type="button"
            onClick={saveSettings}
            disabled={saving || saveBlocked}
            title={saveBlocked
              ? (structureErrorList.length > 0
                ? 'Fix The Blind Structure Errors First'
                : !warningsAcknowledged
                  ? 'Acknowledge The Blind Structure Warnings First'
                  : 'Payout Percentages Must Total 100%')
              : 'Save'}
            className={`ml-auto px-4 min-h-[44px] rounded-lg text-sm font-semibold flex items-center gap-2 ${saved ? 'text-white' : 'text-white active:bg-[#0A4AA8]'
              } disabled:opacity-50`}
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> :
              saved ? <Check className="w-4 h-4" /> :
                saveBlocked ? <AlertTriangle className="w-4 h-4" /> :
                  <Save className="w-4 h-4" />}
            {saved ? 'Saved' : 'Save'}
          </SatinButton>
          <PageHelp
            title="Tournament Settings"
            summary="Edit This Tournament In Three Tabs: Blind Structure For The Levels, Configuration For Buy-In, Stacks And Format, And Payouts For The Prize Split. Save Stays Locked Until Every Blind Structure Error Is Fixed, Every Warning Acknowledged, And Payouts Total 100%."
          />
        </div>

        {saveBlocked && <SatinButton onClick={() => setActiveTab(structureErrorList.length || !warningsAcknowledged ? 'structure' : 'payouts')}>
          <AlertTriangle size={18}/>{structureErrorList.length ? 'Review Blind Structure Errors' : !warningsAcknowledged ? 'Review Structure Warnings' : 'Review Payout Percentages'}
        </SatinButton>}
        {/* Paid Entries Warning Banner */}
        {hasPaidEntries && (
          <div className="bg-[#1054AE]/10 border-b border-[#1054AE]/35 px-4 py-2 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
            <p className="text-xs text-[#F2F7FF]">
              This Tournament Already Has {tournament.current_entries} Paid Entr{tournament.current_entries === 1 ? 'y' : 'ies'}. Changing Buy-In, Bounty, Or Starting Chips Affects Live Accounting.
            </p>
          </div>
        )}

        {/* Tabs */}
        <div className="px-4 flex gap-1 overflow-x-auto" data-settings-tabs="">
          {TABS.map(tab => (
            <PhotoKey key={tab.key} onClick={() => setActiveTab(tab.key)} pressed={activeTab === tab.key}
              title={tab.label} art={{structure:'tournament-calendar', config:'commander-tables', payouts:'cashier'}[tab.key]}
              detail={tab.key === 'structure' ? levelCount + ' Levels · ' + breakCount + ' Breaks'
                : tab.key === 'config' ? money(buyinAmount) + ' Buy-In' : payoutSumOk ? 'Prize Distribution' : 'Review Total'} />
          ))}
        </div>
        {/* Saved Venue Templates toolbar */}
        <div className="bg-[#0A1829] border-b border-[#445E77] px-4 py-2 flex items-center gap-2 flex-wrap">
          <SatinButton variant="secondary" type="button" onClick={openTemplatePicker}
            className="px-3 py-2 rounded-lg text-xs font-semibold border border-[#445E77] text-[#F2F7FF] active:bg-[#1B3753]">
            {showTemplatePicker ? 'Hide Venue Templates' : 'Load Venue Template'}
          </SatinButton>
          <div className="flex items-center gap-2 ml-auto flex-wrap">
            <input type="text" value={templateName} onChange={e => setTemplateName(e.target.value)}
              placeholder={name ? `${name} Template` : 'Venue Template Name'}
              aria-label="Venue Template Name"
              className="px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none w-52 placeholder-[#93A9C0]" />
            <SatinButton variant="primary" type="button" onClick={saveAsTemplate} disabled={templateBusy}
              className="px-3 py-2 rounded-lg text-xs font-semibold text-white inline-flex items-center gap-1.5 disabled:opacity-50">
              {templateBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <BookmarkPlus className="w-3.5 h-3.5" />}
              {templateBusy ? 'Saving...' : 'Save As Venue Template'}
            </SatinButton>
          </div>
          {templateNotice && (
            <div
              role="status"
              className={`w-full mt-2 px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-between gap-2 ${
                templateNotice.type === 'success'
                  ? 'bg-[#1054AE]/15 border border-[#1054AE]/40 text-[#F2F7FF]'
                  : 'bg-[#EF4444]/15 border border-[#EF4444]/40 text-[#EF4444]'
              }`}
            >
              <span className="inline-flex items-center gap-1.5">
                {templateNotice.type === 'success' ? <Check className="w-3.5 h-3.5" /> : <AlertCircle className="w-3.5 h-3.5" />}
                {templateNotice.text}
              </span>
              <button
                type="button"
                onClick={() => setTemplateNotice(null)}
                aria-label="Dismiss Template Notice"
                className="opacity-80 hover:opacity-100"
              >
                ×
              </button>
            </div>
          )}
          {showTemplatePicker && (
            <div className="w-full mt-2 border-t border-[#445E77] pt-2">
              {templates.length === 0 ? (
                <p className="text-xs text-[#9FB3C8]">No Saved Venue Templates Yet.</p>
              ) : (
                <div className="flex flex-col gap-1.5 max-h-56 overflow-y-auto">
                  {templates.map(tpl => (
                    <div key={tpl.id} className="flex items-center gap-2 px-3 py-2 rounded-lg bg-[#0D192E] border border-[#445E77]/60">
                      <button
                        type="button"
                        onClick={() => loadSavedTemplate(tpl)}
                        className="flex-1 flex items-center justify-between text-left hover:text-[#F2F7FF]"
                      >
                        <span className="text-sm font-semibold text-[#F2F7FF]">{tpl.name}</span>
                        <span className="text-xs text-[#9FB3C8]">
                          ${tpl.buyin_amount ?? 0}+${tpl.buyin_fee ?? 0} · {parseBlinds(tpl.blind_structure).filter(l => !l.is_break).length} Levels
                        </span>
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete Template ${tpl.name}`}
                        onClick={() => deleteSavedTemplate(tpl)}
                        className="p-1.5 rounded-lg text-[#EF4444] hover:bg-[#EF4444]/15"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Content */}
        <SatinPanel className={styles.editor}>

          {/* ===== BLIND STRUCTURE TAB ===== */}
          {activeTab === 'structure' && (
            <div className="p-4 space-y-4">

              {/* Stats bar */}
              <div className="grid grid-cols-4 gap-2">
                <div className="bg-[#0A1829] rounded-xl p-3 text-center border border-[#445E77]">
                  <p className="text-lg font-bold text-white">{levelCount}</p>
                  <p className="text-xs text-[#BDD0E2]">Levels</p>
                </div>
                <div className="bg-[#0A1829] rounded-xl p-3 text-center border border-[#445E77]">
                  <p className="text-lg font-bold text-white">{breakCount}</p>
                  <p className="text-xs text-[#BDD0E2]">Breaks</p>
                </div>
                <div className="bg-[#0A1829] rounded-xl p-3 text-center border border-[#445E77]">
                  <p className="text-lg font-bold text-white">{totalMinutes}m</p>
                  <p className="text-xs text-[#BDD0E2]">Total</p>
                </div>
                <div className="bg-[#0A1829] rounded-xl p-3 text-center border border-[#445E77]">
                  <p className="text-lg font-bold text-white">{totalHours}h</p>
                  <p className="text-xs text-[#BDD0E2]">Hours</p>
                </div>
              </div>

              {/* TD Structure Preflight Validator Banner */}
              <div className={`rounded-xl p-3.5 border ${
                !preflightReport.ok
                  ? 'bg-[#EF4444]/10 border-[#EF4444]/40'
                  : preflightReport.warnings.length > 0
                    ? 'bg-[#1054AE]/15 border-[#1054AE]/40'
                    : 'bg-[#0A1829] border-[#1E3A5F]'
              }`}>
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    {!preflightReport.ok ? (
                      <AlertCircle className="w-4 h-4 text-[#EF4444] flex-shrink-0" />
                    ) : preflightReport.warnings.length > 0 ? (
                      <AlertTriangle className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                    ) : (
                      <ShieldCheck className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                    )}
                    <span className="text-xs font-bold uppercase tracking-wider text-white">
                      TD Structure Preflight Validator
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`px-2 py-0.5 rounded text-xs font-mono font-bold ${
                      !preflightReport.ok
                        ? 'bg-[#EF4444]/20 text-[#EF4444]'
                        : 'bg-[#1054AE]/25 text-[#F2F7FF]'
                    }`}>
                      Score {preflightReport.score}/100
                    </span>
                    <span className="text-xs text-[#9FB3C8]">
                      {preflightReport.errors.length} {preflightReport.errors.length === 1 ? 'Error' : 'Errors'} · {preflightReport.warnings.length} {preflightReport.warnings.length === 1 ? 'Warning' : 'Warnings'}
                    </span>
                  </div>
                </div>
                {(preflightReport.errors.length > 0 || preflightReport.warnings.length > 0) ? (
                  <ul className="mt-2 space-y-1">
                    {preflightReport.errors.map((err, idx) => (
                      <li key={`pf-e-${idx}`} className="text-xs text-[#EF4444] flex items-start gap-1.5">
                        <span className="font-mono font-semibold flex-shrink-0">[Error]</span>
                        <span>{err.message}</span>
                      </li>
                    ))}
                    {preflightReport.warnings.map((warn, idx) => (
                      <li key={`pf-w-${idx}`} className="text-xs text-[#A9BDD1] flex items-start gap-1.5">
                        <span className="font-mono font-semibold text-[#F2F7FF] flex-shrink-0">[Warn]</span>
                        <span>{warn.message}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-[#9FB3C8] mt-1">
                    All TDA 2024 Preflight Checks Clear: Color-Up Consistency, Blind Progression, And Late-Reg Stack Depth Verified.
                  </p>
                )}
              </div>

              {/* Validation panel */}
              {structureErrorList.length > 0 && (
                <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-xl p-3">
                  <div className="flex items-center gap-2 mb-2">
                    <AlertCircle className="w-4 h-4 text-[#EF4444]" />
                    <p className="text-sm font-semibold text-[#EF4444]">
                      {structureErrorList.length.toLocaleString()} Structure Error{structureErrorList.length === 1 ? '' : 's'}, Saving Is Blocked
                    </p>
                  </div>
                  <ul className="space-y-1">
                    {structureErrorList.map((e, i) => (
                      <li key={`err-${i}`} className="text-xs text-[#F2F7FF] flex gap-2">
                        <span className="text-[#EF4444] font-mono flex-shrink-0">
                          {e.level_index == null ? '--' : `#${e.level_index + 1}`}
                        </span>
                        <span>{e.message}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {structureWarningList.length > 0 && (
                <div className="bg-[#1054AE]/10 border border-[#1054AE]/40 rounded-xl p-3">
                  <div className="flex items-center gap-2 mb-2">
                    <AlertTriangle className="w-4 h-4 text-[#F2F7FF]" />
                    <p className="text-sm font-semibold text-[#F2F7FF]">
                      {structureWarningList.length.toLocaleString()} Warning{structureWarningList.length === 1 ? '' : 's'}
                    </p>
                  </div>
                  <ul className="space-y-1 mb-3">
                    {structureWarningList.map((w, i) => (
                      <li key={`warn-${i}`} className="text-xs text-[#F2F7FF] flex gap-2">
                        <span className="text-[#F2F7FF] font-mono flex-shrink-0">
                          {w.level_index == null ? '--' : `#${w.level_index + 1}`}
                        </span>
                        <span>{w.message}</span>
                      </li>
                    ))}
                  </ul>
                  <SatinButton variant="primary"
                    type="button"
                    onClick={() => setAckedWarnings(warningsAcknowledged ? '' : warningSignature)}
                    className={`w-full min-h-[44px] rounded-lg text-sm font-semibold flex items-center justify-center gap-2 ${warningsAcknowledged
                      ? 'text-[#F2F7FF] border border-[#1054AE]/40'
                      : 'text-white'}`}>
                    {warningsAcknowledged ? <ShieldCheck className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
                    {warningsAcknowledged ? 'Warnings Acknowledged' : 'Acknowledge Warnings And Allow Saving'}
                  </SatinButton>
                </div>
              )}

              {structureErrorList.length === 0 && structureWarningList.length === 0 && levels.length > 0 && (
                <div className="bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl px-3 py-2 flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" />
                  <p className="text-xs text-[#F2F7FF] font-medium">
                    Structure Checks Passed, {structureCheck.summary.playing_levels.toLocaleString()} Level{structureCheck.summary.playing_levels === 1 ? '' : 's'}
                    {structureCheck.summary.first_break_after != null
                      ? `, First Break After Level ${structureCheck.summary.first_break_after.toLocaleString()}`
                      : ''}
                  </p>
                </div>
              )}

              {/* Built-in Templates + Auto Break Helper */}
              <div className="space-y-3">
                <div>
                  <p className="text-xs text-[#BDD0E2] mb-2 uppercase tracking-wider">Quick Structure Presets</p>
                  <div className="flex gap-2">
                    {Object.entries(STRUCTURE_TEMPLATES).map(([key, template]) => (
                      <SatinButton variant="secondary" type="button" key={key} onClick={() => loadTemplate(key)}
                        className="flex-1 py-2.5 rounded-lg border border-[#445E77] text-sm text-[#F2F7FF] font-medium active:bg-[#1B3753]">
                        {template.name}
                      </SatinButton>
                    ))}
                  </div>
                </div>

                {/* Add Break Every N Levels Generator */}
                <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3 flex items-center gap-2 flex-wrap">
                  <Coffee className="w-4 h-4 text-[#F2F7FF]" />
                  <span className="text-xs font-semibold text-[#BDD0E2]">Insert</span>
                  <input
                    type="number"
                    min="1"
                    max="60"
                    value={breakDurationMin}
                    onChange={(e) => setBreakDurationMin(e.target.value)}
                    aria-label="Break Duration Minutes"
                    className="w-14 px-2 py-1 bg-[#132A42] border border-[#5A7590] rounded text-center text-xs text-white"
                  />
                  <span className="text-xs text-[#BDD0E2]">Min Break Every</span>
                  <input
                    type="number"
                    min="1"
                    max="20"
                    value={breakEveryN}
                    onChange={(e) => setBreakEveryN(e.target.value)}
                    aria-label="Levels Between Breaks"
                    className="w-14 px-2 py-1 bg-[#132A42] border border-[#5A7590] rounded text-center text-xs text-white"
                  />
                  <span className="text-xs text-[#BDD0E2]">Levels</span>
                  <SatinButton variant="primary"
                    type="button"
                    onClick={addBreakEveryNLevels}
                    className="ml-auto px-3 py-1.5 rounded-lg border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-semibold"
                  >
                    Apply Breaks
                  </SatinButton>
                </div>

                {/* Chip Vault Inventory Planner Launcher */}
                <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3 flex items-center justify-between gap-3 flex-wrap">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Vault className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">
                        Chip Vault Inventory Planner
                      </p>
                      <p className="text-xs text-[#BDD0E2]">
                        Preview Exact Chip Racks And Color-Up Reserve For {Number(startingChips || 0).toLocaleString()} Starting Chips.
                      </p>
                    </div>
                  </div>
                  <SatinButton variant="primary"
                    type="button"
                    onClick={() => {
                      setMathDrawerTab('inventory');
                      setShowMathDrawer(true);
                    }}
                    className="min-h-[44px] sm:min-h-[40px] px-3.5 rounded-lg border border-[#1054AE] text-[#FFFFFF] text-xs font-bold inline-flex items-center gap-1.5 active:bg-[#0A4AA8] flex-shrink-0"
                  >
                    <Vault className="w-3.5 h-3.5" />
                    Chip Vault Inventory Planner
                  </SatinButton>
                </div>
              </div>

              {/* Visual Blind Structure Editor (Structure Analytics Bar + Apply BBA + +5 Auto-Extend + Duration Scaler + Color-Up Tags) */}
              <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3 max-md:[&_button]:min-h-11 max-md:[&_td_button]:min-w-11 max-md:[&_td_button]:shrink-0">
                <BlindStructureEditor
                  structure={levels}
                  onChange={(next) => setLevels(withSequentialLevels(next))}
                  onImportMetadata={handleImportedSheetMetadata}
                  startingChips={Number(startingChips) || 0}
                  lateRegLevels={Number(lateRegLevels) || 0}
                  gameVariant={settingsBlob?.game_variant || tournament?.variant || 'nlh'}
                  expectedEntries={Number(estimatedEntries) || 50}
                />
              </div>
            </div>
          )}

          {/* ===== CONFIGURATION TAB ===== */}
          {activeTab === 'config' && (
            <div className={styles.config}>
              {/* Tournament Name + Scheduled Start */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-[#BDD0E2] uppercase tracking-wider block mb-1">Tournament Name</label>
                  <input type="text" value={name} onChange={e => setName(e.target.value)}
                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none" />
                </div>
                <div>
                  <label className="text-xs text-[#BDD0E2] uppercase tracking-wider block mb-1">Scheduled Start</label>
                  {['scheduled', 'registration', 'registering'].includes(tournament.status) && Date.parse(tournament.scheduled_start) > Date.now()
                    ? <SatinButton variant="secondary" type="button" disabled={!venueZone} onClick={() => setEditSchedule(true)}
                        className="w-full rounded-lg border border-[#5A7590] p-2 text-left">
                        Edit Schedule · {tournamentStartLabel(tournament.scheduled_start, venueZone)}
                      </SatinButton>
                    : <input type="datetime-local" value={scheduledStart} onChange={e => setScheduledStart(e.target.value)}
                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none" />}
                </div>
              </div>

              {/* Type */}
              <div>
                <label className="text-xs text-[#BDD0E2] uppercase tracking-wider block mb-1">Tournament Type</label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { key: 'freezeout', label: 'Freezeout' },
                    { key: 'rebuy', label: 'Rebuy' },
                    { key: 'bounty', label: 'Bounty' },
                    { key: 'pko', label: 'PKO' },
                    { key: 'mystery_bounty', label: 'Mystery Bounty' },
                    { key: 'satellite', label: 'Satellite' },
                    { key: 'turbo', label: 'Turbo' },
                  ].map(type => (
                    <SatinButton variant={tournamentType === type.key ? 'primary' : 'secondary'} type="button" key={type.key} onClick={() => setTournamentType(type.key)}
                      className={`h-11 rounded-lg text-sm font-medium ${tournamentType === type.key ? 'text-white' : 'text-[#BDD0E2]'
                        }`}>{type.label}</SatinButton>
                  ))}
                </div>
              </div>

              {/* Payout Rounding */}
              <div>
                <label className="text-xs text-[#BDD0E2] uppercase tracking-wider block mb-1">Round Payouts To</label>
                <p className="text-xs text-[#9FB3C8] mb-2">
                  Every Place Is Floored To This Denomination And The Remainder Goes To 1st Place, So The Total Still Equals The Prize Pool
                </p>
                <div className="grid grid-cols-4 gap-2">
                  {[
                    { value: 1, label: 'Exact' },
                    { value: 5, label: '$5' },
                    { value: 25, label: '$25' },
                    { value: 100, label: '$100' },
                  ].map(d => (
                    <SatinButton variant={Number(payoutDenomination) === d.value ? 'primary' : 'secondary'} type="button" key={d.value} onClick={() => setPayoutDenomination(d.value)}
                      className={`px-1.5 h-11 rounded-lg text-sm font-medium ${Number(payoutDenomination) === d.value ? 'text-white' : 'text-[#BDD0E2]'
                        }`}>{d.label}</SatinButton>
                  ))}
                </div>
              </div>

              {/* Bounty / PKO */}
              {['bounty', 'pko', 'mystery_bounty'].includes(tournamentType) && (
                <div>
                  <label className="text-xs text-[#BDD0E2] uppercase tracking-wider block mb-1">
                    {tournamentType === 'pko' ? 'Starting Bounty' : 'Bounty Per Knockout'}
                  </label>
                  <p className="text-xs text-[#9FB3C8] mb-2">
                    Taken Out Of The Buy-In, Not Added On Top. A ${Number(buyinAmount || 0).toLocaleString()} Buy-In
                    With A ${Number(bountyAmount || 0).toLocaleString()} Bounty Puts
                    ${Math.max(0, Number(buyinAmount || 0) - Number(bountyAmount || 0)).toLocaleString()} Into The Prize Pool.
                  </p>
                  <input type="number" inputMode="numeric" value={bountyAmount}
                    onChange={e => setBountyAmount(e.target.value)}
                    placeholder={tournamentType === 'pko' ? String(Math.floor(Number(buyinAmount || 0) / 2)) : '25'}
                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none" />
                </div>
              )}

              {tournament.tournament_type === 'mystery_bounty' && tournament.id === id && (
                <MysteryChestThemePicker
                  key={id}
                  tournamentId={id}
                  value={tournament.settings?.mystery_chest_theme}
                  disabled={saving}
                  onSaved={(theme) => {
                    setTournament((prev) => prev?.id === id
                      ? { ...prev, settings: { ...prev.settings, mystery_chest_theme: theme } }
                      : prev);
                    broadcastChange('tournaments');
                  }}
                />
              )}

              {/* Satellite */}
              {tournamentType === 'satellite' && (
                <div className="space-y-3">
                  <div>
                    <label className="text-xs text-[#BDD0E2] uppercase tracking-wider block mb-1">Seat Value</label>
                    <p className="text-xs text-[#9FB3C8] mb-2">
                      What One Seat Is Worth. Leave At 0 To Pay A Normal Cash Ladder Instead Of Seats.
                    </p>
                    <input type="number" inputMode="numeric" value={seatValue}
                      onChange={e => setSeatValue(e.target.value)} placeholder="500"
                      className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none" />
                  </div>
                  <div>
                    <label className="text-xs text-[#BDD0E2] uppercase tracking-wider block mb-1">Seats Awarded</label>
                    <p className="text-xs text-[#9FB3C8] mb-2">
                      Leave Blank To Award As Many Seats As The Prize Pool Funds. Remainder Pays As A Cash Bubble Prize.
                    </p>
                    <input type="number" inputMode="numeric" value={seatsAwarded}
                      onChange={e => setSeatsAwarded(e.target.value)} placeholder="Auto"
                      className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none" />
                  </div>
                </div>
              )}

              {/* Clock Color + Clock Preset + Shot Clock */}
              <div className="space-y-3">
                <div>
                  <label className="text-xs text-[#BDD0E2] uppercase tracking-wider block mb-1">Clock Color</label>
                  <p className="text-xs text-[#9FB3C8] mb-2">Assign A Unique Color To Distinguish This Tournament&apos;s Clock Display</p>
                  <div className="grid grid-cols-6 gap-2">
                    {[
                      { key: 'navy', label: 'Navy', from: '#2C3E6B', to: '#1E2D52' },
                      { key: 'red', label: 'Red', from: '#6B2C2C', to: '#521E1E' },
                      { key: 'green', label: 'Steel Blue', from: '#22558D', to: '#122B46' },
                      { key: 'royal', label: 'Royal', from: '#17325A', to: '#10264A' },
                      { key: 'ice', label: 'Ice', from: '#2C4A66', to: '#1E3A52' },
                      { key: 'teal', label: 'Teal', from: '#2C5F6B', to: '#1E4852' },
                    ].map(c => {
                      const selected = clockColor === c.key || (c.key === 'royal' && clockColor === 'purple') || (c.key === 'ice' && clockColor === 'gold');
                      return (
                        <button type="button" key={c.key} onClick={() => setClockColor(c.key)}
                          className={`py-3 rounded-lg text-xs font-bold uppercase tracking-wider transition-all ${selected ? 'ring-2 ring-white ring-offset-2 ring-offset-[#040D18] scale-105' : 'opacity-70 hover:opacity-100'
                            }`}
                          style={{ background: `linear-gradient(180deg, ${c.from} 0%, ${c.to} 14%, ${c.to} 86%, #040C18 100%)`, color: '#FFFFFF' }}>
                          {c.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs text-[#BDD0E2] uppercase tracking-wider block mb-1">TV Clock Preset</label>
                    <select value={clockPresetId} onChange={e => setClockPresetId(e.target.value)}
                      className="w-full h-11 px-3 bg-[#132A42] border border-[#5A7590] rounded-lg text-sm text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none">
                      {/* Scheduled Layouts: no preset of its own follows the room schedule, then the room default. */}
                      {clockPresets.map(cp => (
                        <option key={cp.id} value={cp.id}>{cp.id ? cp.name : 'Follow Room Schedule'}</option>
                      ))}
                    </select>
                  </div>
                  <div className="bg-[#0A1829] rounded-xl px-4 py-3 border border-[#445E77] space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <span className="text-sm font-medium text-white block">Table-Tablet Shot Clock</span>
                        <span className="text-xs text-[#9FB3C8]">{shotClockEnableLocked ? 'Shot Clock Must Be Enabled Before The Tournament Starts' : 'Per-Hand Decision Timer On Table Tablets'}</span>
                      </div>
                      <SatinButton variant={shotClockEnabled ? 'primary' : 'secondary'} type="button" onClick={() => setShotClockEnabled(!shotClockEnabled)}
                        aria-label="Toggle Table-Tablet Shot Clock"
                        pressed={shotClockEnabled}
                        disabled={shotClockEnableLocked}
                        className="w-12 h-6 rounded-full transition-colors flex-shrink-0">
                        <div className={`w-5 h-5 rounded-full bg-white transition-transform ${shotClockEnabled ? 'translate-x-6' : 'translate-x-0.5'}`} />
                      </SatinButton>
                    </div>
                    {shotClockEnabled && (
                      <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#1E3A5F]">
                        <div>
                          <label className="text-[11px] text-[#9FB3C8] block mb-1">Action Seconds</label>
                          <select
                            value={shotClockSeconds}
                            onChange={(e) => setShotClockSeconds(parseInt(e.target.value, 10) || 30)}
                            className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-white"
                          >
                            {[...new Set([10, 15, 20, 30, 45, 60, 90, 120, shotClockSeconds])].sort((a, b) => a - b).map((s) => (
                              <option key={s} value={s}>{s} Seconds</option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="text-[11px] text-[#9FB3C8] block mb-1">Time Bank Chips</label>
                          <input
                            type="number"
                            min="0"
                            max="20"
                            value={shotClockTimeBanks}
                            onChange={(e) => setShotClockTimeBanks(Math.max(0, Math.min(20, parseInt(e.target.value, 10) || 0)))}
                            className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-white text-center"
                          />
                        </div>
                        <div className="col-span-2">
                          <label className="text-[11px] text-[#9FB3C8] block mb-1" htmlFor="shot-clock-time-bank-seconds">Seconds Per Time Bank</label>
                          <select
                            id="shot-clock-time-bank-seconds"
                            value={shotClockTimeBankSeconds}
                            onChange={(e) => setShotClockTimeBankSeconds(Number(e.target.value))}
                            className="w-full px-2.5 py-1.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-white"
                          >
                            {[...new Set([10, 15, 20, 30, 45, 60, 90, 120, shotClockTimeBankSeconds])].sort((a, b) => a - b).map((s) => (
                              <option key={s} value={s}>{s} Seconds</option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Table Max, Currency, Payout Curve, Redraws & TDA 2024 Rules */}
              <div className="bg-[#0A1829] rounded-xl p-4 border border-[#445E77] space-y-3">
                <span className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider block">Format, Table Cap, Redraws &amp; TDA 2024 Rules</span>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label className="text-xs text-[#9FB3C8] block mb-1">Table Max</label>
                    <div className="grid grid-cols-5 gap-1">
                      {[6, 7, 8, 9, 10].map((n) => (
                        <SatinButton
                          key={n}
                          variant={Number(tableMax) === n ? 'primary' : 'secondary'}
                          type="button"
                          onClick={() => setTableMax(n)}
                          className="px-1.5 h-11 sm:h-9 rounded-lg text-xs font-semibold text-white"
                        >
                          {n}
                        </SatinButton>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="text-xs text-[#9FB3C8] block mb-1">Currency</label>
                    <select
                      value={currency}
                      onChange={(e) => setCurrency(e.target.value)}
                      className="w-full h-9 px-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-[#F2F7FF]"
                    >
                      {SUPPORTED_CURRENCIES.map((c) => (
                        <option key={c.code} value={c.code}>{c.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-xs text-[#9FB3C8] block mb-1">Payout Curve Preset</label>
                    <select
                      value={payoutPreset}
                      onChange={(e) => setPayoutPreset(e.target.value)}
                      className="w-full h-9 px-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-[#F2F7FF]"
                    >
                      {PAYOUT_CURVE_PRESETS.map((p) => (
                        <option key={p.id} value={p.id}>{p.label}</option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs text-[#9FB3C8] block mb-1">Scheduled Redraw Levels (Comma-Separated)</label>
                    <input
                      type="text"
                      value={redrawLevelsInput}
                      onChange={(e) => setRedrawLevelsInput(e.target.value)}
                      placeholder="27, 18, 9"
                      className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-[#F2F7FF]"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-[#9FB3C8] block mb-1">TDA 2024 BBA Precedence</label>
                    <div className="grid grid-cols-2 gap-2">
                      <SatinButton
                        variant={bbaPrecedence === 'bb_first' ? 'primary' : 'secondary'}
                        type="button"
                        onClick={() => setBbaPrecedence('bb_first')}
                        className="h-11 sm:h-9 rounded-lg text-xs font-semibold text-white"
                      >
                        BB First (TDA 2024)
                      </SatinButton>
                      <SatinButton
                        variant={bbaPrecedence === 'ante_first' ? 'primary' : 'secondary'}
                        type="button"
                        onClick={() => setBbaPrecedence('ante_first')}
                        className="h-11 sm:h-9 rounded-lg text-xs font-semibold text-white"
                      >
                        Ante First
                      </SatinButton>
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div>
                    <label className="text-xs text-[#9FB3C8] block mb-1">Staff Pool Deduction (%)</label>
                    <input
                      type="number"
                      min="0"
                      max="25"
                      step="0.5"
                      value={staffPoolPct}
                      onChange={(e) => setStaffPoolPct(e.target.value)}
                      className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-[#F2F7FF]"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-[#9FB3C8] block mb-1">Promo Drop Deduction (%)</label>
                    <input
                      type="number"
                      min="0"
                      max="25"
                      step="0.5"
                      value={promoDropPct}
                      onChange={(e) => setPromoDropPct(e.target.value)}
                      className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-[#F2F7FF]"
                    />
                  </div>
                </div>
              </div>

              {/* Dealer Bonus & Early-Bird Bonus */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="bg-[#0A1829] rounded-xl p-4 border border-[#445E77] space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="text-sm font-medium text-white block">Dealer Bonus Add-On</span>
                      <span className="text-xs text-[#9FB3C8]">Optional Staff Appreciation Chips At Reg</span>
                    </div>
                    <SatinButton
                      variant={dealerBonusEnabled ? 'primary' : 'secondary'}
                      type="button"
                      onClick={() => setDealerBonusEnabled((v) => !v)}
                      aria-label="Toggle Dealer Bonus Add-On"
                      className="w-12 h-6 rounded-full transition-colors flex-shrink-0"
                    >
                      <div className={`w-5 h-5 rounded-full bg-white transition-transform ${dealerBonusEnabled ? 'translate-x-6' : 'translate-x-0.5'}`} />
                    </SatinButton>
                  </div>
                  {dealerBonusEnabled && (
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-xs text-[#9FB3C8] block mb-1">Bonus Cost ($)</label>
                        <input
                          type="number"
                          min="0"
                          value={dealerBonusCost}
                          onChange={(e) => setDealerBonusCost(e.target.value)}
                          className="w-full px-2.5 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-white text-center"
                        />
                      </div>
                      <div>
                        <label className="text-xs text-[#9FB3C8] block mb-1">Bonus Chips</label>
                        <input
                          type="number"
                          min="0"
                          step="500"
                          value={dealerBonusChips}
                          onChange={(e) => setDealerBonusChips(e.target.value)}
                          className="w-full px-2.5 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-white text-center"
                        />
                      </div>
                    </div>
                  )}
                </div>

                <div className="bg-[#0A1829] rounded-xl p-4 border border-[#445E77] space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="text-sm font-medium text-white block">Early-Bird Bonus</span>
                      <span className="text-xs text-[#9FB3C8]">Extra Chips For On-Time Seating</span>
                    </div>
                    <SatinButton
                      variant={earlyBirdEnabled ? 'primary' : 'secondary'}
                      type="button"
                      onClick={() => setEarlyBirdEnabled((v) => !v)}
                      aria-label="Toggle Early-Bird Bonus"
                      className="w-12 h-6 rounded-full transition-colors flex-shrink-0"
                    >
                      <div className={`w-5 h-5 rounded-full bg-white transition-transform ${earlyBirdEnabled ? 'translate-x-6' : 'translate-x-0.5'}`} />
                    </SatinButton>
                  </div>
                  {earlyBirdEnabled && (
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-xs text-[#9FB3C8] block mb-1">Bonus Chips</label>
                        <input
                          type="number"
                          min="0"
                          step="500"
                          value={earlyBirdChips}
                          onChange={(e) => setEarlyBirdChips(e.target.value)}
                          className="w-full px-2.5 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-white text-center"
                        />
                      </div>
                      <div>
                        <label className="text-xs text-[#9FB3C8] block mb-1">Cutoff Level</label>
                        <input
                          type="number"
                          min="1"
                          value={earlyBirdCutoffLevel}
                          onChange={(e) => setEarlyBirdCutoffLevel(e.target.value)}
                          className="w-full px-2.5 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-white text-center"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Wave 3 TD Guardrails, Mystery Bounty Gate, Satellite Seat Cost & Keep-Apart Groups */}
              <div className="bg-[#0A1829] rounded-xl p-4 border border-[#1E3A5F] space-y-4">
                <div>
                  <span className="text-sm font-semibold text-[#F2F7FF] block">Final Table, Bounty, Late-Reg &amp; Seating Guardrails</span>
                  <span className="text-xs text-[#A9BDD1]">Controls Automatic TD Clock Prompts, Cage Late-Reg Warnings, Satellite Odd-Chip Payouts, And Keep-Apart Balancing.</span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label htmlFor="ft-min-avg-bb" className="text-xs text-[#A9BDD1] block mb-1">Final Table Min Avg BB Rollback</label>
                    <input
                      id="ft-min-avg-bb"
                      type="number"
                      min="0"
                      max="100"
                      value={ftMinAvgBb}
                      onChange={(e) => setFtMinAvgBb(e.target.value)}
                      className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-[#F2F7FF]"
                    />
                  </div>
                  <div>
                    <label htmlFor="low-stack-bb-warning" className="text-xs text-[#A9BDD1] block mb-1">Low-Stack Late-Reg Warning (BB)</label>
                    <input
                      id="low-stack-bb-warning"
                      type="number"
                      min="0"
                      max="100"
                      value={lowStackBbWarning}
                      onChange={(e) => setLowStackBbWarning(e.target.value)}
                      className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-[#F2F7FF]"
                    />
                  </div>
                  <div>
                    <label htmlFor="sat-target-seat-cost" className="text-xs text-[#A9BDD1] block mb-1">Satellite Target Seat Cost ($)</label>
                    <input
                      id="sat-target-seat-cost"
                      type="number"
                      min="0"
                      value={satelliteTargetSeatCost}
                      onChange={(e) => setSatelliteTargetSeatCost(e.target.value)}
                      placeholder="e.g. 1100"
                      className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-[#F2F7FF]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-start">
                  <div className="p-3 rounded-lg bg-[#0D192E] border border-[#1E3A5F] flex items-center justify-between gap-3">
                    <div>
                      <span className="text-xs font-semibold text-[#F2F7FF] block">Halve Level Duration At Heads-Up</span>
                      <span className="text-[11px] text-[#A9BDD1]">Prompt TD To Cut Level Clock In Half When 2 Players Remain</span>
                    </div>
                    <SatinButton
                      variant={headsUpHalveMinutes ? 'primary' : 'secondary'}
                      size="sm"
                      type="button"
                      onClick={() => setHeadsUpHalveMinutes((v) => !v)}
                      aria-pressed={headsUpHalveMinutes}
                    >
                      {headsUpHalveMinutes ? 'Enabled' : 'Disabled'}
                    </SatinButton>
                  </div>

                  <div className="p-3 rounded-lg bg-[#0D192E] border border-[#1E3A5F] space-y-2">
                    <label htmlFor="mb-activation-gate" className="text-xs font-semibold text-[#F2F7FF] block">Mystery Bounty Activation Gate</label>
                    <div className="flex gap-2">
                      <select
                        id="mb-activation-gate"
                        value={mysteryBountyActivationGate}
                        onChange={(e) => setMysteryBountyActivationGate(e.target.value)}
                        className="flex-1 px-2.5 py-2 bg-[#0A1829] border border-[#1E3A5F] rounded-lg text-xs text-[#F2F7FF]"
                      >
                        <option value="itm">In The Money (ITM)</option>
                        <option value="day2">Day 2 Start</option>
                        <option value="level">Specific Level</option>
                        <option value="immediate">Immediate (Level 1)</option>
                      </select>
                      {mysteryBountyActivationGate === 'level' && (
                        <input
                          type="number"
                          min="1"
                          value={mysteryBountyActivationLevel}
                          onChange={(e) => setMysteryBountyActivationLevel(e.target.value)}
                          aria-label="Mystery Bounty Activation Level"
                          className="w-20 px-2 py-2 bg-[#0A1829] border border-[#1E3A5F] rounded-lg text-xs text-[#F2F7FF] text-center"
                        />
                      )}
                    </div>
                  </div>
                </div>

                <div>
                  <label htmlFor="keep-apart-groups" className="text-xs text-[#A9BDD1] block mb-1">
                    Keep-Apart Seating Groups (One Pair/Group Per Line, Comma-Separated Names Or Player IDs)
                  </label>
                  <textarea
                    id="keep-apart-groups"
                    rows={3}
                    value={keepApartGroupsInput}
                    onChange={(e) => setKeepApartGroupsInput(e.target.value)}
                    placeholder={"Alex Smith, Jamie Smith\nChris Lee, Pat Lee"}
                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-[#F2F7FF]"
                  />
                </div>
              </div>

              {/* Wave 4 Compliance Profile, Freeroll Cash-Hours Qualification & Bubble Protection */}
              <div className="bg-[#0A1829] rounded-xl p-4 border border-[#1E3A5F] space-y-4">
                <div>
                  <span className="text-sm font-semibold text-[#F2F7FF] block">
                    Jurisdiction Compliance, Freeroll Cash-Hours Gate &amp; Stone-Bubble Protection
                  </span>
                  <span className="text-xs text-[#A9BDD1]">
                    Configure Regulatory Receipt Disclosures, Automated Cash-Hours Qualification For Freerolls, And Early-Bird Bubble Protection.
                  </span>
                </div>

                <div>
                  <label htmlFor="jurisdiction-compliance-profile" className="text-xs text-[#A9BDD1] block mb-1">
                    Jurisdiction Compliance Profile
                  </label>
                  <select
                    id="jurisdiction-compliance-profile"
                    value={jurisdictionPreset}
                    onChange={(e) => setJurisdictionPreset(e.target.value)}
                    className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-[#F2F7FF]"
                  >
                    <option value="">Standard House Rules (Default)</option>
                    {JURISDICTION_COMPLIANCE_PRESETS.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.name} ({preset.jurisdiction}) · {preset.feeLabel}
                      </option>
                    ))}
                  </select>
                  {jurisdictionPreset && (() => {
                    const found = JURISDICTION_COMPLIANCE_PRESETS.find((p) => p.id === jurisdictionPreset);
                    return found ? (
                      <p className="text-[11px] text-[#A9BDD1] mt-1.5">
                        {found.receiptDisclosure}
                      </p>
                    ) : null;
                  })()}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
                  <div>
                    <label htmlFor="freeroll-min-cash-hours" className="text-xs text-[#A9BDD1] block mb-1">
                      Freeroll Min Cash Hours (Full Tier)
                    </label>
                    <input
                      id="freeroll-min-cash-hours"
                      type="number"
                      min="0"
                      step="0.5"
                      value={freerollMinCashHours}
                      onChange={(e) => setFreerollMinCashHours(e.target.value)}
                      className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-[#F2F7FF]"
                    />
                  </div>
                  <div>
                    <label htmlFor="freeroll-discount-hours" className="text-xs text-[#A9BDD1] block mb-1">
                      Discount Tier Cash Hours (Partial)
                    </label>
                    <input
                      id="freeroll-discount-hours"
                      type="number"
                      min="0"
                      step="0.5"
                      value={freerollDiscountTierHours}
                      onChange={(e) => setFreerollDiscountTierHours(e.target.value)}
                      className="w-full px-3 py-2 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-[#F2F7FF]"
                    />
                  </div>
                  <div className="p-2.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F] flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#F2F7FF]">Strict Qualification Only</span>
                    <SatinButton
                      variant={freerollStrictOnly ? 'primary' : 'secondary'}
                      size="sm"
                      type="button"
                      onClick={() => setFreerollStrictOnly((v) => !v)}
                      aria-pressed={freerollStrictOnly}
                    >
                      {freerollStrictOnly ? 'Strict' : 'Fallback Paid'}
                    </SatinButton>
                  </div>
                </div>

                <div className="p-3 rounded-lg bg-[#0D192E] border border-[#1E3A5F] flex items-center justify-between gap-3">
                  <div>
                    <span className="text-xs font-semibold text-[#F2F7FF] block">Early-Bird Stone-Bubble Protection</span>
                    <span className="text-[11px] text-[#A9BDD1]">
                      Refunds Buy-In Seat Voucher If An Early-Bird Or Online Pre-Registered Entrant Busts On The Exact Stone Bubble.
                    </span>
                  </div>
                  <SatinButton
                    variant={bubbleProtectionEnabled ? 'primary' : 'secondary'}
                    size="sm"
                    type="button"
                    onClick={() => setBubbleProtectionEnabled((v) => !v)}
                    aria-pressed={bubbleProtectionEnabled}
                  >
                    {bubbleProtectionEnabled ? 'Enabled' : 'Disabled'}
                  </SatinButton>
                </div>
              </div>

              {/* Season Leaderboard */}
              <div>
                <label className="text-xs text-[#BDD0E2] uppercase tracking-wider block mb-1">Season Leaderboard</label>
                <p className="text-xs text-[#9FB3C8] mb-2">
                  Points Are Awarded When This Tournament Is Finalized. Leave On Automatic To Score Into Whichever Season Is Active.
                </p>
                <select value={leaderboardId} onChange={e => setLeaderboardId(e.target.value)}
                  className="w-full h-12 px-3 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none">
                  <option value="">Automatic (Venue&apos;s Active Season)</option>
                  {leaderboards.map(lb => (
                    <option key={lb.id} value={lb.id}>
                      {lb.name}{lb.is_active ? ' (Active)' : ''}
                    </option>
                  ))}
                </select>
                {leaderboards.length === 0 && (
                  <p className="text-xs text-[#F2F7FF] mt-1">
                    No Seasons Exist Yet. Create One At Commander, Tournament Leaderboards.
                  </p>
                )}
              </div>

              {/* Buy-in ($0 freeroll safe) */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-[#BDD0E2] uppercase tracking-wider block mb-1">Buy-In ($)</label>
                  <input type="number" min="0" value={buyinAmount} onChange={e => setBuyinAmount(e.target.value === '' ? 0 : Math.max(0, parseInt(e.target.value, 10) || 0))}
                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none" />
                </div>
                <div>
                  <label className="text-xs text-[#BDD0E2] uppercase tracking-wider block mb-1">House Fee ($)</label>
                  <input type="number" min="0" value={buyinFee} onChange={e => setBuyinFee(e.target.value === '' ? 0 : Math.max(0, parseInt(e.target.value, 10) || 0))}
                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none" />
                </div>
              </div>

              {/* Starting Chips + Late Reg */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-[#BDD0E2] uppercase tracking-wider block mb-1">Starting Chips</label>
                  <input type="number" min="0" value={startingChips} onChange={e => setStartingChips(parseInt(e.target.value, 10) || 0)}
                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none" />
                </div>
                <div>
                  <label htmlFor="registration-cutoff" className="text-xs text-[#BDD0E2] uppercase tracking-wider block mb-1">Registration Cutoff (Levels)</label>
                  <input id="registration-cutoff" type="number" min="0" value={lateRegLevels} onChange={e => setLateRegLevels(parseInt(e.target.value, 10) || 0)}
                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none" />
                </div>
              </div>

              <SatinButton variant="primary"
                type="button"
                onClick={() => {
                  setMathDrawerTab('inventory');
                  setShowMathDrawer(true);
                }}
                className="w-full min-h-[44px] px-4 py-2.5 rounded-xl border border-[#1054AE]/50 text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-2 active:bg-[#132A42]"
              >
                <Vault className="w-4 h-4 text-[#F2F7FF]" />
                Chip Vault Inventory Planner ({Number(startingChips || 0).toLocaleString()} Starting Stack)
              </SatinButton>

              {/* Max Entries + Guarantee */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-[#BDD0E2] uppercase tracking-wider block mb-1">Max Entries</label>
                  <input type="number" min="0" value={maxEntries} onChange={e => setMaxEntries(e.target.value)}
                    placeholder="Unlimited"
                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none placeholder-[#93A9C0]" />
                </div>
                <div>
                  <label className="text-xs text-[#BDD0E2] uppercase tracking-wider block mb-1">Guarantee ($)</label>
                  <input type="number" min="0" value={guaranteedPool} onChange={e => setGuaranteedPool(e.target.value)}
                    placeholder="None"
                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none placeholder-[#93A9C0]" />
                </div>
              </div>

              {/* Multi-Day Settings */}
              <div className="bg-[#0A1829] rounded-xl p-4 border border-[#445E77] space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-white">Multi-Day Event</span>
                  <SatinButton variant={isMultiDay ? 'primary' : 'secondary'} type="button" onClick={() => setIsMultiDay(!isMultiDay)}
                    aria-label="Toggle Multi-Day Event"
                    className={`w-12 h-6 rounded-full transition-colors ${isMultiDay ? '' : ''}`}>
                    <div className={`w-5 h-5 rounded-full bg-white transition-transform ${isMultiDay ? 'translate-x-6' : 'translate-x-0.5'}`} />
                  </SatinButton>
                </div>
                {isMultiDay && (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                    <div>
                      <label className="text-xs text-[#BDD0E2] block mb-1">Total Days</label>
                      <input type="number" min="2" max="10" value={totalDays} onChange={e => setTotalDays(parseInt(e.target.value, 10) || 2)}
                        className="w-full px-2 py-2 bg-[#132A42] rounded-lg text-sm text-white text-center" />
                    </div>
                    <div>
                      <label className="text-xs text-[#BDD0E2] block mb-1">Flight Label</label>
                      <input type="text" value={flightLabel} onChange={e => setFlightLabel(e.target.value)} placeholder="Day 1A"
                        className="w-full px-2 py-2 bg-[#132A42] rounded-lg text-sm text-white" />
                    </div>
                    <div>
                      <label className="text-xs text-[#BDD0E2] block mb-1">Day 2 Resume Time</label>
                      <input type="datetime-local" value={resumeTime} onChange={e => setResumeTime(e.target.value)}
                        className="w-full px-2 py-2 bg-[#132A42] rounded-lg text-sm text-white" />
                    </div>
                  </div>
                )}
              </div>

              {/* Rebuys */}
              <div className="bg-[#0A1829] rounded-xl p-4 border border-[#445E77] space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-white">Rebuys</span>
                  <SatinButton variant={rebuyAllowed ? 'primary' : 'secondary'} type="button" onClick={() => setRebuyAllowed(!rebuyAllowed)}
                    aria-label="Toggle Rebuys"
                    className={`w-12 h-6 rounded-full transition-colors ${rebuyAllowed ? '' : ''}`}>
                    <div className={`w-5 h-5 rounded-full bg-white transition-transform ${rebuyAllowed ? 'translate-x-6' : 'translate-x-0.5'}`} />
                  </SatinButton>
                </div>
                {rebuyAllowed && (
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                    <div>
                      <label className="text-xs text-[#BDD0E2]">Thru Level</label>
                      <input type="number" value={rebuyLevels} onChange={e => setRebuyLevels(parseInt(e.target.value, 10) || 0)}
                        className="w-full px-2 py-2 bg-[#132A42] rounded-lg text-sm text-white text-center" />
                    </div>
                    <div>
                      <label className="text-xs text-[#BDD0E2]">Before Fee ($)</label>
                      <input type="number" value={rebuyCost} onChange={e => setRebuyCost(parseInt(e.target.value, 10) || 0)}
                        className="w-full px-2 py-2 bg-[#132A42] rounded-lg text-sm text-white text-center" />
                    </div>
                    <div>
                      <label className="text-xs text-[#BDD0E2]">Chips</label>
                      <input type="number" value={rebuyChips} onChange={e => setRebuyChips(parseInt(e.target.value, 10) || 0)}
                        className="w-full px-2 py-2 bg-[#132A42] rounded-lg text-sm text-white text-center" />
                    </div>
                    <div>
                      <label className="text-xs text-[#BDD0E2]">Max Rebuys</label>
                      <input type="number" value={maxRebuys} onChange={e => setMaxRebuys(e.target.value)} placeholder="Unlimited"
                        className="w-full px-2 py-2 bg-[#132A42] rounded-lg text-sm text-white text-center placeholder-[#93A9C0]" />
                    </div>
                  </div>
                )}
              </div>

              <p role="status" data-testid="rebuy-setup-summary" className="text-sm text-[#F2F7FF] px-1">
                {rebuySetupText({ tournament_type: tournamentType, buyin_amount: buyinAmount, buyin_fee: buyinFee, starting_chips: startingChips, allows_rebuys: rebuyAllowed, rebuy_amount: rebuyCost, rebuy_chips: rebuyChips, rebuy_end_level: rebuyLevels, max_rebuys: maxRebuys !== '' ? parseInt(maxRebuys, 10) : null, late_registration_levels: lateRegLevels, allows_reentry: tournament?.settings?.allows_reentry })}
              </p>

              {/* Add-ons */}
              <div className="bg-[#0A1829] rounded-xl p-4 border border-[#445E77] space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-white">Add-On</span>
                  <SatinButton variant={addonAllowed ? 'primary' : 'secondary'} type="button" onClick={() => setAddonAllowed(!addonAllowed)}
                    aria-label="Toggle Add-On"
                    className={`w-12 h-6 rounded-full transition-colors ${addonAllowed ? '' : ''}`}>
                    <div className={`w-5 h-5 rounded-full bg-white transition-transform ${addonAllowed ? 'translate-x-6' : 'translate-x-0.5'}`} />
                  </SatinButton>
                </div>
                {addonAllowed && (
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="text-xs text-[#BDD0E2]">Cost ($)</label>
                      <input type="number" value={addonCost} onChange={e => setAddonCost(parseInt(e.target.value, 10) || 0)}
                        className="w-full px-2 py-2 bg-[#132A42] rounded-lg text-sm text-white text-center" />
                    </div>
                    <div>
                      <label className="text-xs text-[#BDD0E2]">Chips</label>
                      <input type="number" value={addonChips} onChange={e => setAddonChips(parseInt(e.target.value, 10) || 0)}
                        className="w-full px-2 py-2 bg-[#132A42] rounded-lg text-sm text-white text-center" />
                    </div>
                    <div>
                      <label className="text-xs text-[#BDD0E2]">At Break #</label>
                      <input type="number" value={addonAtBreak} onChange={e => setAddonAtBreak(e.target.value)} placeholder="1"
                        className="w-full px-2 py-2 bg-[#132A42] rounded-lg text-sm text-white text-center placeholder-[#93A9C0]" />
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ===== PAYOUTS TAB ===== */}
          {activeTab === 'payouts' && (
            <div className="p-4 space-y-4">

              {/* Entries slider */}
              <div className="bg-[#0A1829] rounded-xl p-4 border border-[#445E77]">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs text-[#BDD0E2] uppercase tracking-wider">Estimated Entries</span>
                  <span className="text-lg font-bold text-white">{estimatedEntries}</span>
                </div>
                <input type="range" min="6" max="200" value={estimatedEntries}
                  onChange={e => setEstimatedEntries(parseInt(e.target.value, 10))}
                  className="w-full accent-[#1054AE]" />
                <div className="flex justify-between text-xs text-[#BDD0E2]">
                  <span>6</span><span>50</span><span>100</span><span>150</span><span>200</span>
                </div>
              </div>

              {/* Pool summary (accounts for bounty carve-out & guarantee floor) */}
              <div className={`grid gap-2 ${poolMetrics.bountyPool > 0 ? 'grid-cols-2 md:grid-cols-4' : 'grid-cols-3'}`}>
                <div className="bg-[#0A1829] rounded-xl p-3 text-center border border-[#445E77]">
                  <p className="text-xs text-[#BDD0E2]">Prize Pool</p>
                  <p className="text-lg font-bold text-[#F2F7FF]">${totalPool.toLocaleString()}</p>
                </div>
                {poolMetrics.bountyPool > 0 && (
                  <div className="bg-[#0A1829] rounded-xl p-3 text-center border border-[#445E77]">
                    <p className="text-xs text-[#BDD0E2]">Bounty Pool</p>
                    <p className="text-lg font-bold text-[#F2F7FF]">${poolMetrics.bountyPool.toLocaleString()}</p>
                  </div>
                )}
                <div className="bg-[#0A1829] rounded-xl p-3 text-center border border-[#445E77]">
                  <p className="text-xs text-[#BDD0E2]">House Revenue</p>
                  <p className="text-lg font-bold text-[#F2F7FF]">${(estimatedEntries * buyinFee).toLocaleString()}</p>
                </div>
                <div className="bg-[#0A1829] rounded-xl p-3 text-center border border-[#445E77]">
                  <p className="text-xs text-[#BDD0E2]">Paid Places</p>
                  <p className="text-lg font-bold text-white">{payoutRows.length}</p>
                </div>
              </div>

              {/* Generate from preset */}
              <div>
                <p className="text-xs text-[#BDD0E2] uppercase tracking-wider mb-2">Generate From Preset</p>
                <div className="grid grid-cols-3 gap-2">
                  {Object.entries(PAYOUT_STRUCTURES).map(([key, struct]) => (
                    <SatinButton variant={payoutStructure === key ? 'primary' : 'secondary'} type="button" key={key} onClick={() => genPayoutsFromPreset(key)}
                      className={`py-2.5 rounded-lg text-xs font-medium ${payoutStructure === key ? 'text-white' : 'text-[#BDD0E2]'
                        }`}>{struct.name.split('(')[0].trim()}</SatinButton>
                  ))}
                </div>
                <p className="text-xs text-[#9FB3C8] mt-2">Presets Seed The Table Below From Your Estimated Entries. Every Place And Percentage Stays Editable Afterwards.</p>
              </div>

              {/* Live Payout Sum-To-100% Validator */}
              <div className={`flex items-center justify-between gap-3 flex-wrap px-4 py-3 rounded-xl border ${payoutSumOk
                ? 'bg-[#1054AE]/10 border-[#1054AE]/35'
                : 'bg-[#EF4444]/10 border-[#EF4444]/40'}`}>
                <div>
                  <span className="text-xs text-[#BDD0E2] uppercase tracking-wider block">Total Allocation Validator</span>
                  <span className={`text-sm font-bold ${payoutSumOk ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}>
                    {payoutSum.toFixed(2)}%
                    {payoutSumOk
                      ? ' · Valid (Totals 100%)'
                      : payoutDiff > 0
                        ? ` · ${payoutDiff.toFixed(2)}% Remaining`
                        : ` · ${Math.abs(payoutDiff).toFixed(2)}% Over 100%`}
                  </span>
                </div>
                {!payoutSumOk && customPayouts.length > 0 && (
                  <SatinButton variant="primary"
                    type="button"
                    onClick={autoBalanceFirstPlace}
                    className="px-3 py-1.5 rounded-lg text-white text-xs font-semibold"
                  >
                    Auto-Balance 1st Place
                  </SatinButton>
                )}
              </div>

              {/* Editable payout table */}
              <div className="space-y-1">
                <div className="grid grid-cols-[52px_1fr_1fr_40px] gap-2 px-2 text-xs text-[#BDD0E2] uppercase tracking-wider">
                  <span>Place</span><span>Percent</span><span className="text-right">Payout</span><span></span>
                </div>
                {payoutRows.map((p, i) => (
                  <div key={i}
                    className={`grid grid-cols-[52px_1fr_1fr_40px] gap-2 items-center px-2 py-1.5 rounded-lg ${p.place === 1 ? 'bg-[#1054AE]/10 border border-[#1054AE]/30' :
                      p.place === 2 ? 'bg-white/5 border border-white/10' :
                        p.place === 3 ? 'bg-[#1054AE]/10 border border-[#1054AE]/25' :
                          'bg-[#0A1829] border border-[#445E77]'
                      }`}>
                    <span className="text-sm font-bold text-white pl-1">{p.place}</span>
                    <div className="flex items-center gap-1">
                      <input type="number" step="0.01" min="0" value={p.pct}
                        onChange={e => updatePayoutPct(i, e.target.value)}
                        className="w-20 px-2 py-1.5 bg-[#132A42] rounded text-sm text-white text-center" />
                      <span className="text-xs text-[#BDD0E2]">%</span>
                    </div>
                    <span className="text-sm font-bold text-[#F2F7FF] text-right">${p.amount.toLocaleString()}</span>
                    <button type="button" aria-label={`Remove Place ${p.place}`} onClick={() => removePayoutPlace(i)} className="p-1 justify-self-end"><Trash2 className="w-3.5 h-3.5 text-[#EF4444]" /></button>
                  </div>
                ))}
              </div>

              {/* Add place */}
              <SatinButton variant="primary" type="button" onClick={addPayoutPlace}
                className="w-full py-3 rounded-xl border border-[#1054AE]/30 text-[#F2F7FF] text-sm font-medium flex items-center justify-center gap-2 active:bg-[#0C55C0]/20">
                <Plus className="w-4 h-4" /> Add Place
              </SatinButton>

              {/* Guarantee check */}
              {poolMetrics.overlay > 0 && (
                <div className="bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-xl p-4">
                  <p className="text-sm text-[#EF4444] font-medium">
                    Collected Pool (${poolMetrics.collectedPool.toLocaleString()}) Is Below Guarantee (${parseInt(guaranteedPool, 10).toLocaleString()}).
                    House Covers ${poolMetrics.overlay.toLocaleString()} Overlay.
                  </p>
                </div>
              )}
            </div>
          )}
        </SatinPanel>
      </div>

      {showMathDrawer && (
        <TournamentProMathDrawer
          isOpen={showMathDrawer}
          onClose={() => setShowMathDrawer(false)}
          initialTab={mathDrawerTab}
          tournamentName={name || tournament?.name || 'Tournament'}
          guaranteedPool={guaranteedPool === '' ? 0 : parseInt(guaranteedPool, 10) || 0}
          buyinAmount={Number(buyinAmount) || 0}
          entriesCount={Number(estimatedEntries) || 0}
          reentriesCount={rebuyAllowed ? Math.round((Number(estimatedEntries) || 0) * 0.25) : 0}
          addonAmount={addonAllowed ? Number(addonCost) || 0 : 0}
          addonsCount={addonAllowed ? Math.round((Number(estimatedEntries) || 0) * 0.4) : 0}
          startingChips={Number(startingChips) || 15000}
          expectedEntries={Number(estimatedEntries) || 50}
          expectedReentries={rebuyAllowed ? Math.round((Number(estimatedEntries) || 0) * 0.3) : 0}
        />
      )}

      <ConfirmDialog />

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', top: 18, right: 16, left: 'auto', width: 'calc(100% - 32px)', zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#1054AE' : '#DC2626',
          color: '#FFFFFF', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'center', gap: 8,
          maxWidth: 380,
        }}>
          <span>{toast.text}</span>
          <button
            type="button"
            aria-label="Dismiss Notification"
            onClick={() => setToast(null)}
            style={{
              background: 'none', border: 'none', color: '#FFFFFF',
              cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8,
            }}
          >
            ×
          </button>
        </div>
      )}
      {editSchedule && <TournamentScheduleDialog event={tournament} zone={venueZone}
        onClose={() => setEditSchedule(false)} onDone={(count, changes) => {
          const moved = changes.find(row => row.id === tournament.id);
          if (moved) {
            const nextResume = tournament.resume_time
              ? new Date(Date.parse(tournament.resume_time) + Date.parse(moved.after) - Date.parse(moved.before)).toISOString()
              : null;
            if (resumeTime === toLocalDateTimeInput(tournament.resume_time)) setResumeTime(toLocalDateTimeInput(nextResume));
            setTournament(t => ({ ...t, scheduled_start: moved.after, resume_time: nextResume }));
            setScheduledStart(toLocalDateTimeInput(moved.after));
          }
          setEditSchedule(false);
          setToast({ type: 'success', text: `Updated ${count} Scheduled Event${count === 1 ? '' : 's'}.` });
          broadcastChange('tournaments');
        }} />}
    </CommanderLayout>
  );
}
