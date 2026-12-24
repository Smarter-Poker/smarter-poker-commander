/**
 * Wave 5 Tournament Governance, Chip Vault Audit & POTS / Last-Call Modals:
 *  1. Wave5ChipVaultInventoryModal (id="tournament-chip-vault-audit")
 *     - Physical Chip-Set Inventory & Denomination Shortfall Guard
 *  2. Wave5MasterTourGovernanceModal (id="tournament-master-tour-governance")
 *     - Multi-Venue / Tour Master Template Governance Validator
 *  3. Wave5PotsAndLastCallModal (id="tournament-pots-last-call")
 *     - Configurable POTS / POY Leaderboard Formula & Automated Last-Call Late-Reg Campaign Builder
 *
 * Loaded lazily via next/dynamic({ ssr: false }).
 */
import { copyText } from '../../../lib/commander/copyText';
import { useState, useMemo, useEffect } from 'react';
import {
  AlertTriangle,
  Award,
  Bell,
  CheckCircle2,
  Coins,
  Copy,
  ShieldCheck,
  Trophy,
  X,
} from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';
import {
  auditPhysicalChipInventory,
  validateMasterTourTemplateOverride,
  buildLateRegLastCallCampaign,
} from '../../../lib/commander/tournamentOperationsWave5';

function extractErr(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (typeof json.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  return fallback;
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 1. PHYSICAL CHIP-SET INVENTORY & DENOMINATION SHORTFALL GUARD
 * ═══════════════════════════════════════════════════════════════════════════ */
export function Wave5ChipVaultInventoryModal({
  open = false,
  onClose,
  venueId = null,
  onToast,
}) {
  const [projectedEntries, setProjectedEntries] = useState(120);
  const [projectedReentries, setProjectedReentries] = useState(35);
  const [colorUpBufferPct, setColorUpBufferPct] = useState(15);
  const [vaultT100, setVaultT100] = useState(2000);
  const [vaultT500, setVaultT500] = useState(1200);
  const [vaultT1000, setVaultT1000] = useState(2000);
  const [vaultT5000, setVaultT5000] = useState(600);
  const [submitting, setSubmitting] = useState(false);

  const audit = useMemo(
    () => auditPhysicalChipInventory({
      projectedEntries,
      projectedReentries,
      projectedAddons: 0,
      startingStackBreakdown: { 100: 10, 500: 6, 1000: 11, 5000: 3 },
      vaultInventory: { 100: vaultT100, 500: vaultT500, 1000: vaultT1000, 5000: vaultT5000 },
      colorUpBufferPct,
    }),
    [projectedEntries, projectedReentries, colorUpBufferPct, vaultT100, vaultT500, vaultT1000, vaultT5000]
  );

  const denoms = ['100', '500', '1000', '5000'];

  return (
    <SatinDialog
      id="tournament-chip-vault-audit"
      open={Boolean(open)}
      onDismiss={onClose}
      labelledBy="chip-vault-audit-title"
      className="items-center justify-center p-4"
      sheetClassName="w-full max-w-xl max-h-[85vh] overflow-y-auto p-5 space-y-4 rounded-2xl"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Coins className="w-5 h-5 text-[#F2F7FF]" />
          <h2 id="chip-vault-audit-title" className="text-base font-bold text-[#F2F7FF]">
            Physical Chip-Set Vault Inventory Audit
          </h2>
        </div>
        <SatinButton size="sm" variant="secondary" onClick={onClose} aria-label="Close Chip Vault Audit">
          <X className="w-4 h-4" />
        </SatinButton>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <label className="text-xs text-[#A9BDD1]">
          Projected Entries
          <input
            type="number"
            min="1"
            value={projectedEntries}
            onChange={(e) => setProjectedEntries(Number(e.target.value) || 0)}
            className="mt-1 w-full px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
          />
        </label>
        <label className="text-xs text-[#A9BDD1]">
          Projected Re-Entries
          <input
            type="number"
            min="0"
            value={projectedReentries}
            onChange={(e) => setProjectedReentries(Number(e.target.value) || 0)}
            className="mt-1 w-full px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
          />
        </label>
        <label className="text-xs text-[#A9BDD1]">
          Color-Up Buffer (%)
          <input
            type="number"
            min="0"
            max="50"
            value={colorUpBufferPct}
            onChange={(e) => setColorUpBufferPct(Number(e.target.value) || 0)}
            className="mt-1 w-full px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
          />
        </label>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {[
          { label: 'Vault T100', val: vaultT100, set: setVaultT100 },
          { label: 'Vault T500', val: vaultT500, set: setVaultT500 },
          { label: 'Vault T1000', val: vaultT1000, set: setVaultT1000 },
          { label: 'Vault T5000', val: vaultT5000, set: setVaultT5000 },
        ].map((item) => (
          <label key={item.label} className="text-xs text-[#A9BDD1]">
            {item.label}
            <input
              type="number"
              min="0"
              value={item.val}
              onChange={(e) => item.set(Number(e.target.value) || 0)}
              className="mt-1 w-full px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
            />
          </label>
        ))}
      </div>

      <div
        className="p-3 rounded-xl space-y-2"
        style={{
          background: '#0D192E',
          border: `1px solid ${audit.sufficient ? '#1054AE' : '#EF4444'}`,
        }}
      >
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5">
            {audit.sufficient ? <CheckCircle2 className="w-4 h-4 text-[#F2F7FF]" /> : <AlertTriangle className="w-4 h-4 text-[#EF4444]" />}
            {audit.sufficient ? 'Vault Inventory Sufficient For Projected Field' : 'Denomination Shortfall Detected'}
          </span>
          <span
            className="px-2 py-0.5 rounded text-[11px] font-bold"
            style={{ background: '#0D192E', border: '1px solid #1E3A5F', color: '#F2F7FF' }}
          >
            {audit.total_stacks_projected} Total Stacks
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
          {denoms.map((d) => (
            <div key={d} className="p-2 rounded bg-[#0A1829] border border-[#1E3A5F]">
              <p className="text-[#A9BDD1] font-bold">T{d}</p>
              <p className="text-[#F2F7FF] font-mono">Need: {(audit.required_by_denom[d] || 0).toLocaleString()}</p>
              <p className={`font-mono font-bold ${(audit.shortfall_by_denom[d] || 0) > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                Short: {(audit.shortfall_by_denom[d] || 0).toLocaleString()}
              </p>
            </div>
          ))}
        </div>

        {audit.recommended_adjustments.length > 0 && (
          <ul className="space-y-1 text-xs text-[#F2F7FF] pt-1">
            {audit.recommended_adjustments.map((adj, idx) => (
              <li key={idx}>• {adj}</li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex justify-end gap-2">
        <SatinButton
          size="sm"
          variant="primary"
          disabled={submitting}
          onClick={async () => {
            if (submitting) return;
            setSubmitting(true);
            try {
              const res = await commanderFetch('/api/commander/tournaments/templates', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  action: 'audit_chip_inventory',
                  ...(venueId ? { venue_id: venueId } : {}),
                  projected_entries: projectedEntries,
                  projected_reentries: projectedReentries,
                  projected_addons: 0,
                  starting_stack_breakdown: { 100: 10, 500: 6, 1000: 11, 5000: 3 },
                  vault_inventory: { 100: vaultT100, 500: vaultT500, 1000: vaultT1000, 5000: vaultT5000 },
                  color_up_buffer_pct: colorUpBufferPct,
                }),
              });
              const json = await readJson(res);
              if (apiFailed(res, json)) {
                onToast?.({ type: 'error', text: extractErr(json, 'Could Not Complete Chip Vault Audit.') });
                return;
              }
              const d = apiData(json);
              const serverAudit = d.chip_inventory_audit || d.wave5_chip_inventory || audit;
              onToast?.({
                type: serverAudit.sufficient ? 'success' : 'error',
                text: serverAudit.sufficient
                  ? 'Chip Vault Audit Passed For Projected Field.'
                  : `Chip Vault Audit Flagged ${asArray(serverAudit.recommended_adjustments).length} Denomination Shortfall(s).`,
              });
              onClose?.();
            } catch {
              onToast?.({ type: 'error', text: 'Could Not Complete Chip Vault Audit.' });
            } finally {
              setSubmitting(false);
            }
          }}
        >
          {submitting ? 'Auditing Vault...' : 'Confirm Vault Audit'}
        </SatinButton>
      </div>
    </SatinDialog>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 2. MULTI-VENUE / TOUR MASTER TEMPLATE GOVERNANCE VALIDATOR
 * ═══════════════════════════════════════════════════════════════════════════ */
export function Wave5MasterTourGovernanceModal({
  open = false,
  onClose,
  venueId = null,
  templates = [],
  onToast,
}) {
  const firstTpl = asArray(templates)[0] || {};
  const [masterStartingChips, setMasterStartingChips] = useState(Number(firstTpl.starting_chips) || 30000);
  const [masterLevelMins, setMasterLevelMins] = useState(Number(firstTpl.level_duration_minutes) || 30);
  const [minHouseFee, setMinHouseFee] = useState(20);
  const [maxHouseFee, setMaxHouseFee] = useState(75);

  const [overrideStartingChips, setOverrideStartingChips] = useState(Number(firstTpl.starting_chips) || 30000);
  const [overrideLevelMins, setOverrideLevelMins] = useState(Number(firstTpl.level_duration_minutes) || 30);
  const [overrideHouseFee, setOverrideHouseFee] = useState(35);
  const [submitting, setSubmitting] = useState(false);

  // Sync defaults when venue templates finish loading asynchronously
  useEffect(() => {
    const tpl = asArray(templates)[0];
    if (!tpl) return;
    const chips = Number(tpl.starting_chips);
    const mins = Number(tpl.level_duration_minutes);
    if (Number.isFinite(chips) && chips > 0) {
      setMasterStartingChips(chips);
      setOverrideStartingChips(chips);
    }
    if (Number.isFinite(mins) && mins > 0) {
      setMasterLevelMins(mins);
      setOverrideLevelMins(mins);
    }
  }, [templates]);

  const governanceResult = useMemo(
    () => validateMasterTourTemplateOverride(
      {
        version_tag: 'TOUR-2026-V1',
        locked_fields: ['starting_chips', 'level_duration_minutes'],
        starting_chips: masterStartingChips,
        level_duration_minutes: masterLevelMins,
        min_house_fee: minHouseFee,
        max_house_fee: maxHouseFee,
        house_fee: minHouseFee,
      },
      {
        starting_chips: overrideStartingChips,
        level_duration_minutes: overrideLevelMins,
        house_fee: overrideHouseFee,
      }
    ),
    [masterStartingChips, masterLevelMins, minHouseFee, maxHouseFee, overrideStartingChips, overrideLevelMins, overrideHouseFee]
  );

  return (
    <SatinDialog
      id="tournament-master-tour-governance"
      open={Boolean(open)}
      onDismiss={onClose}
      labelledBy="master-tour-gov-title"
      className="items-center justify-center p-4"
      sheetClassName="w-full max-w-xl max-h-[85vh] overflow-y-auto p-5 space-y-4 rounded-2xl"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-[#F2F7FF]" />
          <h2 id="master-tour-gov-title" className="text-base font-bold text-[#F2F7FF]">
            Master Tour Template Governance Validator
          </h2>
        </div>
        <SatinButton size="sm" variant="secondary" onClick={onClose} aria-label="Close Master Tour Governance">
          <X className="w-4 h-4" />
        </SatinButton>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="p-3 rounded-lg bg-[#0A1829] border border-[#1E3A5F] space-y-2">
          <p className="text-xs font-bold text-[#F2F7FF]">Master Tour Locked Standards</p>
          <label className="block text-xs text-[#A9BDD1]">
            Locked Starting Chips
            <input type="number" value={masterStartingChips} onChange={(e) => setMasterStartingChips(Number(e.target.value) || 0)} className="mt-1 w-full px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
          </label>
          <label className="block text-xs text-[#A9BDD1]">
            Locked Level Duration (Min)
            <input type="number" value={masterLevelMins} onChange={(e) => setMasterLevelMins(Number(e.target.value) || 0)} className="mt-1 w-full px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs text-[#A9BDD1]">
              Min Fee ($)
              <input type="number" value={minHouseFee} onChange={(e) => setMinHouseFee(Number(e.target.value) || 0)} className="mt-1 w-full px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
            </label>
            <label className="text-xs text-[#A9BDD1]">
              Max Fee ($)
              <input type="number" value={maxHouseFee} onChange={(e) => setMaxHouseFee(Number(e.target.value) || 0)} className="mt-1 w-full px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
            </label>
          </div>
        </div>

        <div className="p-3 rounded-lg bg-[#0A1829] border border-[#1E3A5F] space-y-2">
          <p className="text-xs font-bold text-[#F2F7FF]">Local Venue Override Proposal</p>
          <label className="block text-xs text-[#A9BDD1]">
            Venue Starting Chips
            <input type="number" value={overrideStartingChips} onChange={(e) => setOverrideStartingChips(Number(e.target.value) || 0)} className="mt-1 w-full px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
          </label>
          <label className="block text-xs text-[#A9BDD1]">
            Venue Level Duration (Min)
            <input type="number" value={overrideLevelMins} onChange={(e) => setOverrideLevelMins(Number(e.target.value) || 0)} className="mt-1 w-full px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
          </label>
          <label className="block text-xs text-[#A9BDD1]">
            Venue House Fee ($)
            <input type="number" value={overrideHouseFee} onChange={(e) => setOverrideHouseFee(Number(e.target.value) || 0)} className="mt-1 w-full px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
          </label>
        </div>
      </div>

      <div
        className="p-3 rounded-xl space-y-1.5"
        style={{
          background: '#0D192E',
          border: `1px solid ${governanceResult.allowed ? '#1054AE' : '#EF4444'}`,
        }}
      >
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-[#F2F7FF]">
            {governanceResult.allowed ? 'Override Compliant With Tour Governance' : 'Governance Policy Violation Detected'}
          </span>
          <span
            className="px-2 py-0.5 rounded text-[11px] font-bold"
            style={{ background: '#0D192E', border: '1px solid #1E3A5F', color: '#F2F7FF' }}
          >
            {governanceResult.version_tag}
          </span>
        </div>
        <p className="text-xs text-[#A9BDD1]">
          Fee Bounds: {governanceResult.fee_within_bounds ? 'Approved' : 'Out Of Bounds'} · Locked Fields Violated:{' '}
          {governanceResult.locked_fields_violated.length > 0 ? governanceResult.locked_fields_violated.join(', ') : 'None'}
        </p>
      </div>

      <div className="flex justify-end gap-2">
        <SatinButton
          size="sm"
          variant="primary"
          disabled={submitting}
          onClick={async () => {
            if (submitting) return;
            setSubmitting(true);
            try {
              const res = await commanderFetch('/api/commander/tournaments/templates', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  action: 'validate_master_tour_override',
                  ...(venueId ? { venue_id: venueId } : {}),
                  ...(firstTpl?.id ? { master_template_id: firstTpl.id } : {}),
                  master_template: {
                    version_tag: 'TOUR-2026-V1',
                    locked_fields: ['starting_chips', 'level_duration_minutes'],
                    starting_chips: masterStartingChips,
                    level_duration_minutes: masterLevelMins,
                    min_house_fee: minHouseFee,
                    max_house_fee: maxHouseFee,
                    house_fee: minHouseFee,
                  },
                  venue_override: {
                    starting_chips: overrideStartingChips,
                    level_duration_minutes: overrideLevelMins,
                    house_fee: overrideHouseFee,
                  },
                }),
              });
              const json = await readJson(res);
              if (apiFailed(res, json)) {
                onToast?.({ type: 'error', text: extractErr(json, 'Could Not Validate Tour Governance Override.') });
                return;
              }
              const d = apiData(json);
              const serverRes = d.validation || d.wave5_master_tour_override || governanceResult;
              onToast?.({
                type: serverRes.allowed ? 'success' : 'error',
                text: serverRes.allowed
                  ? `Validated Venue Override Against ${serverRes.version_tag || governanceResult.version_tag}.`
                  : 'Blocked Non-Compliant Tour Override.',
              });
              onClose?.();
            } catch {
              onToast?.({ type: 'error', text: 'Could Not Validate Tour Governance Override.' });
            } finally {
              setSubmitting(false);
            }
          }}
        >
          {submitting ? 'Validating...' : 'Apply Governance Check'}
        </SatinButton>
      </div>
    </SatinDialog>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 3. POTS / POY LEADERBOARD FORMULA & LAST-CALL LATE-REG CAMPAIGN MODAL
 * ═══════════════════════════════════════════════════════════════════════════ */
export function Wave5PotsAndLastCallModal({
  open = false,
  onClose,
  onToast,
}) {
  const [formula, setFormula] = useState('wsop_weighted');
  const [bountyPointsEach, setBountyPointsEach] = useState(5);
  const [day2BagBonus, setDay2BagBonus] = useState(10);
  const [loadingStandings, setLoadingStandings] = useState(false);
  const [leaderboard, setLeaderboard] = useState({ total_players: 0, standings: [] });

  const [minutesRemaining, setMinutesRemaining] = useState(25);
  const [guaranteedPool, setGuaranteedPool] = useState(25000);
  const [currentPrizePool, setCurrentPrizePool] = useState(19500);
  const [startingStack, setStartingStack] = useState(25000);
  const [currentBigBlind, setCurrentBigBlind] = useState(500);

  useEffect(() => {
    if (!open) return undefined;
    const ctrl = new AbortController();
    setLoadingStandings(true);
    commanderFetch(`/api/commander/tournaments/leaderboards?formula=${encodeURIComponent(formula)}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? readJson(r) : null))
      .then((json) => {
        if (ctrl.signal.aborted) return;
        if (!json?.success) {
          setLeaderboard({ total_players: 0, standings: [] });
          return;
        }
        const d = apiData(json);
        const pots = d.wave5_pots_standings || asArray(d.leaderboards)[0]?.wave5_pots_standings || null;
        if (pots && Array.isArray(pots.standings)) {
          setLeaderboard({
            total_players: Number(pots.total_players) || pots.standings.length,
            standings: pots.standings,
          });
        } else {
          setLeaderboard({ total_players: 0, standings: [] });
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) {
          setLeaderboard({ total_players: 0, standings: [] });
        }
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoadingStandings(false);
      });
    return () => ctrl.abort();
  }, [open, formula]);

  const lastCall = useMemo(
    () => buildLateRegLastCallCampaign({
      minutesRemaining,
      guaranteedPool,
      currentPrizePool,
      startingStack,
      currentBigBlind,
      eligibleRegularIds: [],
      alreadyEnteredIds: [],
    }),
    [minutesRemaining, guaranteedPool, currentPrizePool, startingStack, currentBigBlind]
  );

  const handleCopyCampaignBanner = async () => {
    const ok = await copyText(lastCall.lobby_banner_text);
    onToast?.(ok
      ? { type: 'success', text: 'Copied Last-Call Late-Reg Campaign Banner.' }
      : { type: 'error', text: 'Could Not Copy Campaign Banner' });
  };

  return (
    <SatinDialog
      id="tournament-pots-last-call"
      open={Boolean(open)}
      onDismiss={onClose}
      labelledBy="pots-last-call-title"
      className="items-center justify-center p-4"
      sheetClassName="w-full max-w-2xl max-h-[85vh] overflow-y-auto p-5 space-y-4 rounded-2xl"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Trophy className="w-5 h-5 text-[#F2F7FF]" />
          <h2 id="pots-last-call-title" className="text-base font-bold text-[#F2F7FF]">
            POTS / POY Leaderboard &amp; Last-Call Late-Reg Campaign
          </h2>
        </div>
        <SatinButton size="sm" variant="secondary" onClick={onClose} aria-label="Close POTS And Last-Call Modal">
          <X className="w-4 h-4" />
        </SatinButton>
      </div>

      {/* POTS Formula Config */}
      <div className="p-3 rounded-xl bg-[#0A1829] border border-[#1E3A5F] space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5">
            <Award className="w-4 h-4" /> Configurable POTS / POY Points Engine
          </span>
          <span
            className="px-2 py-0.5 rounded text-[11px] font-bold"
            style={{ background: '#0D192E', border: '1px solid #1E3A5F', color: '#F2F7FF' }}
          >
            {leaderboard.total_players} Ranked Players
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <label className="text-xs text-[#A9BDD1]">
            Scoring Formula
            <select
              value={formula}
              onChange={(e) => setFormula(e.target.value)}
              className="mt-1 w-full px-2 py-1.5 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
            >
              <option value="wsop_weighted">WSOP / GPI Weighted</option>
              <option value="bounty_bonus">Bounty Bonus Weighted</option>
              <option value="flat_finish">Flat Finish Points</option>
            </select>
          </label>
          <label className="text-xs text-[#A9BDD1]">
            Bounty Points Each
            <input type="number" min="0" value={bountyPointsEach} onChange={(e) => setBountyPointsEach(Number(e.target.value) || 0)} className="mt-1 w-full px-2 py-1.5 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
          </label>
          <label className="text-xs text-[#A9BDD1]">
            Day 2 Bag Bonus
            <input type="number" min="0" value={day2BagBonus} onChange={(e) => setDay2BagBonus(Number(e.target.value) || 0)} className="mt-1 w-full px-2 py-1.5 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
          </label>
        </div>

        <div className="space-y-1">
          {loadingStandings ? (
            <p className="text-xs text-[#A9BDD1] py-1">Loading Series Leaderboard Standings...</p>
          ) : asArray(leaderboard.standings).length === 0 ? (
            <p className="text-xs text-[#A9BDD1] py-1">No Series Leaderboard Entries Yet</p>
          ) : (
            asArray(leaderboard.standings).slice(0, 5).map((row) => (
              <div key={row.player_id} className="px-2.5 py-1.5 rounded bg-[#0D192E] border border-[#1E3A5F] flex items-center justify-between text-xs text-[#F2F7FF]">
                <span className="font-semibold">#{row.rank} {row.player_name}</span>
                <span className="font-mono font-bold">{row.points} Pts · {row.wins}W · {row.final_tables} FT</span>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Automated Last-Call Late-Reg Campaign */}
      <div className="p-3 rounded-xl bg-[#0A1829] border border-[#1E3A5F] space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5">
            <Bell className="w-4 h-4" /> Automated Last-Call Late-Reg Nudge Builder
          </span>
          <span
            className="px-2 py-0.5 rounded text-[11px] font-bold"
            style={{ background: '#0D192E', border: '1px solid #1E3A5F', color: '#F2F7FF' }}
          >
            {lastCall.starting_bb_depth} BB Stack · {lastCall.targeted_player_ids.length} Targeted Regulars
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          <label className="text-xs text-[#A9BDD1]">
            Mins Left
            <input type="number" min="0" value={minutesRemaining} onChange={(e) => setMinutesRemaining(Number(e.target.value) || 0)} className="mt-1 w-full px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
          </label>
          <label className="text-xs text-[#A9BDD1]">
            GTD Pool ($)
            <input type="number" min="0" value={guaranteedPool} onChange={(e) => setGuaranteedPool(Number(e.target.value) || 0)} className="mt-1 w-full px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
          </label>
          <label className="text-xs text-[#A9BDD1]">
            Current Pool ($)
            <input type="number" min="0" value={currentPrizePool} onChange={(e) => setCurrentPrizePool(Number(e.target.value) || 0)} className="mt-1 w-full px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
          </label>
          <label className="text-xs text-[#A9BDD1]">
            Start Stack
            <input type="number" min="100" value={startingStack} onChange={(e) => setStartingStack(Number(e.target.value) || 0)} className="mt-1 w-full px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
          </label>
          <label className="text-xs text-[#A9BDD1]">
            Current BB
            <input type="number" min="1" value={currentBigBlind} onChange={(e) => setCurrentBigBlind(Number(e.target.value) || 1)} className="mt-1 w-full px-2 py-1 rounded bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#F2F7FF]" />
          </label>
        </div>

        <div className="p-2.5 rounded bg-[#0D192E] border border-[#1E3A5F] flex items-center justify-between gap-2 flex-wrap">
          <p className="text-xs font-semibold text-[#F2F7FF]">{lastCall.lobby_banner_text}</p>
          <SatinButton size="sm" variant="primary" onClick={handleCopyCampaignBanner}>
            <Copy className="w-3.5 h-3.5" /> Copy Campaign Banner
          </SatinButton>
        </div>
      </div>
    </SatinDialog>
  );
}

export default function Wave5GovernanceModals(props) {
  if (props.mode === 'tournaments-dialog') {
    return (
      <Wave5PotsAndLastCallModal
        open={Boolean(props.potsOpen)}
        onClose={props.onClosePots}
        onToast={props.onToast}
      />
    );
  }
  return (
    <>
      <Wave5ChipVaultInventoryModal
        open={Boolean(props.chipVaultOpen)}
        onClose={props.onCloseChipVault}
        venueId={props.venueId}
        onToast={props.onToast}
      />
      <Wave5MasterTourGovernanceModal
        open={Boolean(props.masterTourOpen)}
        onClose={props.onCloseMasterTour}
        venueId={props.venueId}
        templates={props.templates}
        onToast={props.onToast}
      />
    </>
  );
}
