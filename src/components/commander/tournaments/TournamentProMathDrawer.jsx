/**
 * Tournament Pro Math Drawer
 * Lazy-loaded via next/dynamic({ ssr: false }) in color-up.js and settings.js.
 *
 * Dual-tool #SMARTERDESIGN slide-over drawer:
 *  1. Guarantee Overlay Radar (live coverage %, entries needed, velocity/hr, projected final pool)
 *  2. Chip-Set Vault Inventory Planner (rack breakdown per denomination, color-up reserve, printable pull sheet)
 */
import { useState, useEffect, useMemo } from 'react';
import {
  X,
  Radar,
  Vault,
  Coins,
  Printer,
  RotateCcw,
  TrendingUp,
  AlertTriangle,
  CheckCircle2,
  ShieldCheck,
  Layers,
} from 'lucide-react';
import {
  calculateOverlayRadar,
  calculateChipInventory,
  DEFAULT_CHIP_DENOMINATIONS,
} from '../../../lib/commander/tournamentMath';
import { SatinDialog } from '../shared/Satin';

const STATUS_BADGES = {
  no_guarantee: {
    label: 'No Guarantee',
    classes: 'bg-[#132A42] text-[#BDD0E2] border border-[#445E77]',
    barColor: '#1054AE',
    Icon: ShieldCheck,
  },
  covered: {
    label: 'Guarantee Covered',
    classes: 'bg-[#0C55C0]/15 text-[#F2F7FF] border border-[#1054AE]/40',
    barColor: '#1054AE',
    Icon: CheckCircle2,
  },
  on_track: {
    label: 'On Track To Cover',
    classes: 'bg-[#0C55C0]/20 text-[#F2F7FF] border border-[#1054AE]/50',
    barColor: '#1054AE',
    Icon: TrendingUp,
  },
  at_risk: {
    label: 'At Risk Of Overlay',
    classes: 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/45',
    barColor: '#1054AE',
    Icon: AlertTriangle,
  },
  overlay_alert: {
    label: 'Overlay Alert',
    classes: 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/45',
    barColor: '#EF4444',
    Icon: AlertTriangle,
  },
};

function parseNonNegInt(raw) {
  const cleaned = String(raw == null ? '' : raw).replace(/[^0-9]/g, '');
  if (!cleaned) return 0;
  const n = parseInt(cleaned, 10);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function formatMoney(n) {
  const safe = Number.isFinite(Number(n)) ? Number(n) : 0;
  return `$${Math.round(safe).toLocaleString()}`;
}

export default function TournamentProMathDrawer({
  isOpen = false,
  onClose,
  initialTab = 'overlay',
  tournamentName = 'Tournament',
  guaranteedPool = 0,
  buyinAmount = 0,
  entriesCount = 0,
  reentriesCount = 0,
  addonAmount = 0,
  addonsCount = 0,
  lateRegRemainingMinutes = 0,
  elapsedMinutes = 0,
  startingChips = 20000,
  expectedEntries = null,
  expectedReentries = null,
  denominations = null,
}) {
  const [activeTab, setActiveTab] = useState(initialTab === 'inventory' ? 'inventory' : 'overlay');

  // Overlay Radar interactive state
  const [gtdInput, setGtdInput] = useState(String(Math.max(0, Number(guaranteedPool) || 0)));
  const [buyinInput, setBuyinInput] = useState(String(Math.max(0, Number(buyinAmount) || 0)));
  const [entriesInput, setEntriesInput] = useState(String(Math.max(0, Number(entriesCount) || 0)));
  const [reentriesInput, setReentriesInput] = useState(String(Math.max(0, Number(reentriesCount) || 0)));
  const [addonAmtInput, setAddonAmtInput] = useState(String(Math.max(0, Number(addonAmount) || 0)));
  const [addonsCntInput, setAddonsCntInput] = useState(String(Math.max(0, Number(addonsCount) || 0)));
  const [elapsedInput, setElapsedInput] = useState(String(Math.max(0, Number(elapsedMinutes) || 0)));
  const [lateRegInput, setLateRegInput] = useState(String(Math.max(0, Number(lateRegRemainingMinutes) || 0)));

  // Chip-Set Vault Inventory interactive state
  const seededExpectedEntries = expectedEntries != null
    ? Math.max(1, Number(expectedEntries) || 50)
    : Math.max(1, Number(entriesCount) || 50);
  const seededExpectedReentries = expectedReentries != null
    ? Math.max(0, Number(expectedReentries) || 0)
    : Math.max(0, Number(reentriesCount) || 15);
  const seededStartingChips = Math.max(100, Number(startingChips) || 20000);

  const [invEntries, setInvEntries] = useState(String(seededExpectedEntries));
  const [invReentries, setInvReentries] = useState(String(seededExpectedReentries));
  const [invStartingStack, setInvStartingStack] = useState(String(seededStartingChips));
  const [invBufferPct, setInvBufferPct] = useState('15');
  const [enabledDenoms, setEnabledDenoms] = useState(() => {
    if (Array.isArray(denominations) && denominations.length > 0) {
      const nums = denominations
        .map((d) => (typeof d === 'object' ? Number(d?.denom) : Number(d)))
        .filter((n) => Number.isFinite(n) && n > 0);
      if (nums.length > 0) return nums;
    }
    return DEFAULT_CHIP_DENOMINATIONS.map((d) => d.denom);
  });

  // Sync tab and live defaults whenever the drawer opens.
  useEffect(() => {
    if (!isOpen) return;
    setActiveTab(initialTab === 'inventory' ? 'inventory' : 'overlay');
    setGtdInput(String(Math.max(0, Number(guaranteedPool) || 0)));
    setBuyinInput(String(Math.max(0, Number(buyinAmount) || 0)));
    setEntriesInput(String(Math.max(0, Number(entriesCount) || 0)));
    setReentriesInput(String(Math.max(0, Number(reentriesCount) || 0)));
    setAddonAmtInput(String(Math.max(0, Number(addonAmount) || 0)));
    setAddonsCntInput(String(Math.max(0, Number(addonsCount) || 0)));
    setElapsedInput(String(Math.max(0, Number(elapsedMinutes) || 0)));
    setLateRegInput(String(Math.max(0, Number(lateRegRemainingMinutes) || 0)));
    setInvEntries(String(seededExpectedEntries));
    setInvReentries(String(seededExpectedReentries));
    setInvStartingStack(String(seededStartingChips));
  }, [
    isOpen,
    initialTab,
    guaranteedPool,
    buyinAmount,
    entriesCount,
    reentriesCount,
    addonAmount,
    addonsCount,
    elapsedMinutes,
    lateRegRemainingMinutes,
    seededExpectedEntries,
    seededExpectedReentries,
    seededStartingChips,
  ]);

  // Escape key closes drawer cleanly.
  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && typeof onClose === 'function') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const radar = useMemo(
    () =>
      calculateOverlayRadar({
        guaranteedPool: parseNonNegInt(gtdInput),
        buyinAmount: parseNonNegInt(buyinInput),
        entriesCount: parseNonNegInt(entriesInput),
        reentriesCount: parseNonNegInt(reentriesInput),
        addonAmount: parseNonNegInt(addonAmtInput),
        addonsCount: parseNonNegInt(addonsCntInput),
        elapsedMinutes: parseNonNegInt(elapsedInput),
        lateRegRemainingMinutes: parseNonNegInt(lateRegInput),
      }),
    [
      gtdInput,
      buyinInput,
      entriesInput,
      reentriesInput,
      addonAmtInput,
      addonsCntInput,
      elapsedInput,
      lateRegInput,
    ]
  );

  const selectedDenomObjects = useMemo(() => {
    const activeSet = new Set(enabledDenoms);
    const filtered = DEFAULT_CHIP_DENOMINATIONS.filter((d) => activeSet.has(d.denom));
    const extras = enabledDenoms
      .filter((n) => !DEFAULT_CHIP_DENOMINATIONS.some((d) => d.denom === n))
      .map((n) => ({ denom: n, colorName: 'Custom' }));
    const merged = [...filtered, ...extras].sort((a, b) => a.denom - b.denom);
    return merged.length > 0 ? merged : DEFAULT_CHIP_DENOMINATIONS;
  }, [enabledDenoms]);

  const inventory = useMemo(
    () =>
      calculateChipInventory({
        expectedEntries: parseNonNegInt(invEntries),
        expectedReentries: parseNonNegInt(invReentries),
        startingChips: parseNonNegInt(invStartingStack),
        denominations: selectedDenomObjects,
        bufferPercent: parseNonNegInt(invBufferPct),
      }),
    [invEntries, invReentries, invStartingStack, selectedDenomObjects, invBufferPct]
  );

  const toggleDenom = (denom) => {
    setEnabledDenoms((prev) => {
      if (prev.includes(denom)) {
        if (prev.length <= 1) return prev;
        return prev.filter((d) => d !== denom);
      }
      return [...prev, denom].sort((a, b) => a - b);
    });
  };

  const resetOverlayToLive = () => {
    setGtdInput(String(Math.max(0, Number(guaranteedPool) || 0)));
    setBuyinInput(String(Math.max(0, Number(buyinAmount) || 0)));
    setEntriesInput(String(Math.max(0, Number(entriesCount) || 0)));
    setReentriesInput(String(Math.max(0, Number(reentriesCount) || 0)));
    setAddonAmtInput(String(Math.max(0, Number(addonAmount) || 0)));
    setAddonsCntInput(String(Math.max(0, Number(addonsCount) || 0)));
    setElapsedInput(String(Math.max(0, Number(elapsedMinutes) || 0)));
    setLateRegInput(String(Math.max(0, Number(lateRegRemainingMinutes) || 0)));
  };

  const resetInventoryDefaults = () => {
    setInvEntries(String(seededExpectedEntries));
    setInvReentries(String(seededExpectedReentries));
    setInvStartingStack(String(seededStartingChips));
    setInvBufferPct('15');
    setEnabledDenoms(DEFAULT_CHIP_DENOMINATIONS.map((d) => d.denom));
  };

  const handlePrintPullSheet = () => {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  };

  if (!isOpen) return null;

  const badge = STATUS_BADGES[radar.status] || STATUS_BADGES.no_guarantee;
  const BadgeIcon = badge.Icon;
  const barWidthPct = Math.min(100, Math.max(0, radar.coveragePercent));

  return (
    <SatinDialog
      id="tournaments-pro-math-drawer"
      open={isOpen}
      onDismiss={() => typeof onClose === 'function' && onClose()}
      label="Tournament Pro Math Drawer"
      className="!z-[70] !justify-end !items-stretch !p-0 print:!static print:!bg-white"
      sheetClassName="!w-full !max-w-2xl !h-full !max-h-full !rounded-none !border-l !border-[#445E77] !p-0 flex flex-col !overflow-hidden text-[#F2F7FF] print:!max-w-none print:!border-0 print:!bg-white print:!text-black"
    >
        {/* Drawer Header */}
        <div className="bg-[#0A1829] border-b border-[#445E77] px-5 py-4 flex items-center justify-between gap-3 flex-shrink-0 print:bg-white print:border-b print:border-black">
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-[#F2F7FF] truncate print:text-black">
              Tournament Math &amp; Vault Planner
            </h2>
            <p className="text-xs text-[#BDD0E2] truncate print:text-black">
              {tournamentName || 'Tournament'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => typeof onClose === 'function' && onClose()}
            aria-label="Close Tournament Math Drawer"
            className="w-11 h-11 rounded-xl bg-[#132A42] border border-[#445E77] flex items-center justify-center text-[#F2F7FF] active:bg-[#1B3753] flex-shrink-0 print:hidden"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="bg-[#0A1829] border-b border-[#445E77] px-5 py-2.5 flex gap-2 flex-shrink-0 print:hidden">
          <button
            type="button"
            onClick={() => setActiveTab('overlay')}
            className={`flex-1 min-h-[44px] px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-2 border transition-colors ${
              activeTab === 'overlay'
                ? 'bg-[#0C55C0] border-[#1054AE] text-[#FFFFFF]'
                : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2] active:bg-[#1B3753]'
            }`}
          >
            <Radar className="w-4 h-4" />
            Guarantee Overlay Radar
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('inventory')}
            className={`flex-1 min-h-[44px] px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-2 border transition-colors ${
              activeTab === 'inventory'
                ? 'bg-[#0C55C0] border-[#1054AE] text-[#FFFFFF]'
                : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2] active:bg-[#1B3753]'
            }`}
          >
            <Vault className="w-4 h-4" />
            Chip-Set Vault Planner
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* ===== TAB 1: GUARANTEE OVERLAY RADAR ===== */}
          {activeTab === 'overlay' && (
            <div className="space-y-4">
              {/* Status & Coverage Hero Card */}
              <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 space-y-4">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <Radar className="w-5 h-5 text-[#F2F7FF]" />
                    <h3 className="text-sm font-bold text-[#F2F7FF] uppercase tracking-wider">
                      Guarantee Overlay Radar
                    </h3>
                  </div>
                  <span
                    className={`px-3 py-1 rounded-full text-xs font-bold inline-flex items-center gap-1.5 ${badge.classes}`}
                  >
                    <BadgeIcon className="w-3.5 h-3.5" />
                    {badge.label}
                  </span>
                </div>

                {/* Coverage Bar */}
                <div>
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className="text-[#BDD0E2] font-semibold">
                      Current Pool Vs Guarantee
                    </span>
                    <span className="text-[#F2F7FF] font-bold">
                      {formatMoney(radar.currentPrizePool)} / {formatMoney(radar.guaranteedPool)} ({radar.coveragePercent}%)
                    </span>
                  </div>
                  <div className="h-3 rounded-full bg-[#132A42] border border-[#445E77] overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${barWidthPct}%`,
                        backgroundColor: badge.barColor,
                      }}
                    />
                  </div>
                </div>

                {/* Key Telemetry Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  <div className="bg-[#0D192E] border border-[#445E77] rounded-xl p-3">
                    <p className="text-xs text-[#BDD0E2]">Current Overlay</p>
                    <p
                      className={`text-lg font-bold mt-0.5 ${
                        radar.overlayAmount > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'
                      }`}
                    >
                      {formatMoney(radar.overlayAmount)}
                    </p>
                  </div>
                  <div className="bg-[#0D192E] border border-[#445E77] rounded-xl p-3">
                    <p className="text-xs text-[#BDD0E2]">Entries To Cover</p>
                    <p className="text-lg font-bold text-[#F2F7FF] mt-0.5">
                      {radar.entriesNeededToCover.toLocaleString()}
                    </p>
                  </div>
                  <div className="bg-[#0D192E] border border-[#445E77] rounded-xl p-3">
                    <p className="text-xs text-[#BDD0E2]">Entry Velocity / Hr</p>
                    <p className="text-lg font-bold text-[#F2F7FF] mt-0.5">
                      {radar.currentRunRatePerHour.toFixed(1)}/Hr
                    </p>
                  </div>
                  <div className="bg-[#0D192E] border border-[#445E77] rounded-xl p-3">
                    <p className="text-xs text-[#BDD0E2]">Projected Entries</p>
                    <p className="text-lg font-bold text-[#F2F7FF] mt-0.5">
                      +{radar.projectedAdditionalEntries.toLocaleString()}
                    </p>
                  </div>
                  <div className="bg-[#0D192E] border border-[#445E77] rounded-xl p-3">
                    <p className="text-xs text-[#BDD0E2]">Projected Final Pool</p>
                    <p className="text-lg font-bold text-[#F2F7FF] mt-0.5">
                      {formatMoney(radar.projectedFinalPrizePool)}
                    </p>
                  </div>
                  <div className="bg-[#0D192E] border border-[#445E77] rounded-xl p-3">
                    <p className="text-xs text-[#BDD0E2]">Projected Overlay</p>
                    <p
                      className={`text-lg font-bold mt-0.5 ${
                        radar.projectedOverlayAmount > 0 ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'
                      }`}
                    >
                      {formatMoney(radar.projectedOverlayAmount)}
                    </p>
                  </div>
                </div>
              </div>

              {/* Scenario Simulator Inputs */}
              <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">
                    Live Scenario Parameters
                  </h4>
                  <button
                    type="button"
                    onClick={resetOverlayToLive}
                    className="px-2.5 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] inline-flex items-center gap-1.5 active:bg-[#1B3753]"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Reset Live Values
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs text-[#BDD0E2] block mb-1">Guarantee ($)</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={gtdInput}
                      onChange={(e) => setGtdInput(e.target.value.replace(/[^0-9]/g, ''))}
                      aria-label="Guarantee Pool Dollars"
                      className="w-full min-h-[44px] rounded-xl bg-[#132A42] border border-[#5A7590] px-3 text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-[#BDD0E2] block mb-1">Buy-In To Pool ($)</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={buyinInput}
                      onChange={(e) => setBuyinInput(e.target.value.replace(/[^0-9]/g, ''))}
                      aria-label="Buy-In Amount Dollars"
                      className="w-full min-h-[44px] rounded-xl bg-[#132A42] border border-[#5A7590] px-3 text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-[#BDD0E2] block mb-1">Current Entries</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={entriesInput}
                      onChange={(e) => setEntriesInput(e.target.value.replace(/[^0-9]/g, ''))}
                      aria-label="Current Entries"
                      className="w-full min-h-[44px] rounded-xl bg-[#132A42] border border-[#5A7590] px-3 text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-[#BDD0E2] block mb-1">Re-Entries</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={reentriesInput}
                      onChange={(e) => setReentriesInput(e.target.value.replace(/[^0-9]/g, ''))}
                      aria-label="Current Re-Entries"
                      className="w-full min-h-[44px] rounded-xl bg-[#132A42] border border-[#5A7590] px-3 text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-[#BDD0E2] block mb-1">Add-On Amount ($)</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={addonAmtInput}
                      onChange={(e) => setAddonAmtInput(e.target.value.replace(/[^0-9]/g, ''))}
                      aria-label="Add-On Amount Dollars"
                      className="w-full min-h-[44px] rounded-xl bg-[#132A42] border border-[#5A7590] px-3 text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-[#BDD0E2] block mb-1">Add-Ons Sold</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={addonsCntInput}
                      onChange={(e) => setAddonsCntInput(e.target.value.replace(/[^0-9]/g, ''))}
                      aria-label="Add-Ons Sold"
                      className="w-full min-h-[44px] rounded-xl bg-[#132A42] border border-[#5A7590] px-3 text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-[#BDD0E2] block mb-1">Elapsed Minutes</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={elapsedInput}
                      onChange={(e) => setElapsedInput(e.target.value.replace(/[^0-9]/g, ''))}
                      aria-label="Elapsed Minutes"
                      className="w-full min-h-[44px] rounded-xl bg-[#132A42] border border-[#5A7590] px-3 text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-[#BDD0E2] block mb-1">Late Reg Remaining (Min)</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={lateRegInput}
                      onChange={(e) => setLateRegInput(e.target.value.replace(/[^0-9]/g, ''))}
                      aria-label="Late Registration Remaining Minutes"
                      className="w-full min-h-[44px] rounded-xl bg-[#132A42] border border-[#5A7590] px-3 text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ===== TAB 2: CHIP-SET VAULT INVENTORY PLANNER ===== */}
          {activeTab === 'inventory' && (
            <div className="space-y-4">
              {/* Planner Inputs */}
              <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 space-y-3 print:bg-white print:border print:border-black">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <Vault className="w-5 h-5 text-[#F2F7FF] print:text-black" />
                    <h3 className="text-sm font-bold text-[#F2F7FF] uppercase tracking-wider print:text-black">
                      Chip-Set Vault Inventory Planner
                    </h3>
                  </div>
                  <div className="flex items-center gap-2 print:hidden">
                    <button
                      type="button"
                      onClick={resetInventoryDefaults}
                      className="px-2.5 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] inline-flex items-center gap-1.5 active:bg-[#1B3753]"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Reset
                    </button>
                    <button
                      type="button"
                      onClick={handlePrintPullSheet}
                      className="px-3 py-1.5 rounded-lg bg-[#0C55C0] border border-[#1054AE] text-xs font-bold text-[#FFFFFF] inline-flex items-center gap-1.5 active:bg-[#0A4AA8]"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      Print Pull Sheet
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 print:hidden">
                  <div>
                    <label className="text-xs text-[#BDD0E2] block mb-1">Expected Entries</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={invEntries}
                      onChange={(e) => setInvEntries(e.target.value.replace(/[^0-9]/g, ''))}
                      aria-label="Expected Entries"
                      className="w-full min-h-[44px] rounded-xl bg-[#132A42] border border-[#5A7590] px-3 text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-[#BDD0E2] block mb-1">Expected Re-Entries</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={invReentries}
                      onChange={(e) => setInvReentries(e.target.value.replace(/[^0-9]/g, ''))}
                      aria-label="Expected Re-Entries"
                      className="w-full min-h-[44px] rounded-xl bg-[#132A42] border border-[#5A7590] px-3 text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-[#BDD0E2] block mb-1">Starting Stack</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={invStartingStack}
                      onChange={(e) => setInvStartingStack(e.target.value.replace(/[^0-9]/g, ''))}
                      aria-label="Starting Stack"
                      className="w-full min-h-[44px] rounded-xl bg-[#132A42] border border-[#5A7590] px-3 text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-[#BDD0E2] block mb-1">Safety Buffer (%)</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={invBufferPct}
                      onChange={(e) => setInvBufferPct(e.target.value.replace(/[^0-9]/g, ''))}
                      aria-label="Safety Buffer Percent"
                      className="w-full min-h-[44px] rounded-xl bg-[#132A42] border border-[#5A7590] px-3 text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                    />
                  </div>
                </div>

                {/* Active Denominations Toggle Strip */}
                <div className="print:hidden">
                  <p className="text-xs text-[#BDD0E2] font-semibold mb-1.5">
                    Chip Set Denominations
                  </p>
                  <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
                    {DEFAULT_CHIP_DENOMINATIONS.map((chip) => {
                      const active = enabledDenoms.includes(chip.denom);
                      return (
                        <button
                          key={chip.denom}
                          type="button"
                          onClick={() => toggleDenom(chip.denom)}
                          className={`min-h-[44px] px-2 py-1.5 rounded-lg border text-xs font-bold flex flex-col items-center justify-center transition-colors ${
                            active
                              ? 'bg-[#1054AE]/20 border-[#1054AE] text-[#F2F7FF]'
                              : 'bg-[#0D192E] border-[#445E77] text-[#7F97B0]'
                          }`}
                        >
                          <span>{chip.denom.toLocaleString()}</span>
                          <span className="text-[11px] font-medium text-[#BDD0E2]">
                            {chip.colorName}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Summary Strip */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
                  <div className="bg-[#0D192E] border border-[#445E77] rounded-xl p-3 print:bg-white print:border-black">
                    <p className="text-xs text-[#BDD0E2] print:text-black">Total Buy-Ins</p>
                    <p className="text-lg font-bold text-[#FFFFFF] print:text-black">
                      {inventory.totalEntries.toLocaleString()}
                    </p>
                  </div>
                  <div className="bg-[#0D192E] border border-[#445E77] rounded-xl p-3 print:bg-white print:border-black">
                    <p className="text-xs text-[#BDD0E2] print:text-black">Total Chips In Play</p>
                    <p className="text-lg font-bold text-[#F2F7FF] print:text-black">
                      {inventory.totalChipsInPlay.toLocaleString()}
                    </p>
                  </div>
                  <div className="bg-[#0D192E] border border-[#445E77] rounded-xl p-3 print:bg-white print:border-black">
                    <p className="text-xs text-[#BDD0E2] print:text-black">Total Chips Needed</p>
                    <p className="text-lg font-bold text-[#F2F7FF] print:text-black">
                      {inventory.totalChipsRequired.toLocaleString()}
                    </p>
                  </div>
                  <div className="bg-[#0D192E] border border-[#445E77] rounded-xl p-3 print:bg-white print:border-black">
                    <p className="text-xs text-[#BDD0E2] print:text-black">Starting Racks (100/Rack)</p>
                    <p className="text-lg font-bold text-[#F2F7FF] print:text-black">
                      {inventory.totalRacks.toLocaleString()}
                    </p>
                  </div>
                </div>
              </div>

              {/* Rack Breakdown Table */}
              <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl overflow-hidden print:bg-white print:border-black">
                <div className="px-4 py-3 border-b border-[#445E77] flex items-center justify-between gap-2 print:border-black">
                  <div className="flex items-center gap-2">
                    <Coins className="w-4 h-4 text-[#F2F7FF] print:text-black" />
                    <h4 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider print:text-black">
                      Vault Rack Pull Breakdown
                    </h4>
                  </div>
                  <span className="text-xs text-[#BDD0E2] print:text-black">
                    Stack Check: {inventory.perPlayerStackValue.toLocaleString()} ({inventory.perPlayerChipCount} Chips/Player)
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[#445E77] bg-[#0D192E] text-xs text-[#BDD0E2] uppercase print:bg-white print:text-black print:border-black">
                        <th className="py-2.5 px-3 font-semibold">Denom</th>
                        <th className="py-2.5 px-3 font-semibold">Color</th>
                        <th className="py-2.5 px-3 font-semibold text-right">Per Player</th>
                        <th className="py-2.5 px-3 font-semibold text-right">Base</th>
                        <th className="py-2.5 px-3 font-semibold text-right">Buffer</th>
                        <th className="py-2.5 px-3 font-semibold text-right">Total Chips</th>
                        <th className="py-2.5 px-3 font-semibold text-right">Racks</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#445E77]/60 text-xs print:divide-black">
                      {inventory.breakdown.map((row) => (
                        <tr key={row.denom} className="hover:bg-[#132A42]/40">
                          <td className="py-2.5 px-3 font-bold font-mono text-[#FFFFFF] print:text-black">
                            {row.denom.toLocaleString()}
                          </td>
                          <td className="py-2.5 px-3 text-[#BDD0E2] print:text-black">
                            {row.colorName}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono text-[#F2F7FF] print:text-black">
                            {row.chipsPerPlayer.toLocaleString()}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono text-[#BDD0E2] print:text-black">
                            {row.baseChipsNeeded.toLocaleString()}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono text-[#F2F7FF] print:text-black">
                            +{row.bufferChips.toLocaleString()}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono font-bold text-[#FFFFFF] print:text-black">
                            {row.totalChipsNeeded.toLocaleString()}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono font-bold text-[#F2F7FF] print:text-black">
                            {row.racksNeeded.toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Color-Up Reserve Card */}
              <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 space-y-3 print:bg-white print:border-black">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <Layers className="w-4 h-4 text-[#F2F7FF] print:text-black" />
                    <h4 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider print:text-black">
                      Color-Up Vault Reserve (25% Of Chips In Play)
                    </h4>
                  </div>
                  <span className="px-2.5 py-1 rounded-lg bg-[#1054AE]/15 border border-[#1054AE]/40 text-xs font-bold text-[#F2F7FF] print:text-black print:border-black">
                    {inventory.colorUpReserve.totalRacks.toLocaleString()} Reserve Rack{inventory.colorUpReserve.totalRacks === 1 ? '' : 's'}
                  </span>
                </div>
                <p className="text-xs text-[#BDD0E2] print:text-black">
                  Target Reserve Value: {inventory.colorUpReserve.targetValue.toLocaleString()} · Reserve Chips: {inventory.colorUpReserve.totalChips.toLocaleString()}
                </p>
                {inventory.colorUpReserve.denominations.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {inventory.colorUpReserve.denominations.map((res) => (
                      <div
                        key={res.denom}
                        className="bg-[#0D192E] border border-[#445E77] rounded-xl p-3 flex items-center justify-between gap-2 print:bg-white print:border-black"
                      >
                        <div>
                          <p className="text-sm font-bold text-[#FFFFFF] print:text-black">
                            {res.denom.toLocaleString()} ({res.colorName})
                          </p>
                          <p className="text-xs text-[#BDD0E2] print:text-black">
                            Value: {res.value.toLocaleString()}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="text-sm font-bold text-[#F2F7FF] print:text-black">
                            {res.chipsNeeded.toLocaleString()} Chips
                          </p>
                          <p className="text-xs text-[#F2F7FF] font-semibold print:text-black">
                            {res.racksNeeded.toLocaleString()} Rack{res.racksNeeded === 1 ? '' : 's'}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-[#7F97B0] print:text-black">
                    Enter Expected Entries And Starting Stack To Calculate Color-Up Reserve.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
    </SatinDialog>
  );
}
