/**
 * CreateTournamentModal - Industry-Standard 50-Template Library + Full Configuration
 * Step 1: Search & Filter By Tour (WSOP, WPT, MSPT, RunGood, Club), Category, Or Game Variant
 * Step 2: Customize Every Detail (Game Variant, Blinds, Breaks, Dinner, Multi-Day Flights & Receipts)
 * UI: #SMARTERDESIGN dark industrial gaming theme, Title Case labels, zero emoji, Inter font
 */
import { memo, useState, useEffect, useMemo } from 'react';
import {
  X, Trophy, Loader2, Search, Shield, Users, Shuffle, Utensils,
  ChevronLeft, Zap, Crown, Target, RefreshCw, Rocket, Crosshair,
  Gift, Flame, Award, Check, Settings, Layers, CalendarDays, ClipboardPaste
} from 'lucide-react';
import BlindStructureEditor from '../tournaments/BlindStructureEditor';
import {
  TOURNAMENT_TEMPLATES,
  TEMPLATE_TOURS,
  TEMPLATE_CATEGORIES,
  GAME_VARIANTS,
  TOURNAMENT_TYPES,
  filterTournamentTemplates,
  formatBuyin,
  formatChips,
  estimateDuration,
  analyzeBlindStructure,
} from '../tournaments/tournamentTemplates';
import {
  SUPPORTED_CURRENCIES,
  PAYOUT_CURVE_PRESETS,
  getDefaultTableMax,
  getDefaultRedrawLevels,
  getDefaultPayoutPreset,
  calculateTournamentEconomics,
  formatTournamentCurrency,
  generateMysteryEnvelopePool,
  buildShotClockSettingsPatch,
  normalizeShotClockConfig,
  validateStructurePreflight,
  computeFinancialProForma,
  JURISDICTION_COMPLIANCE_PRESETS,
  applyJurisdictionCompliancePreset,
} from '../../../lib/commander/tournamentAnalytics';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { toDateTimeLocalValue } from '../../../lib/commander/businessDate';
import { commanderFetch } from '../../../lib/commander/commanderFetch';

const ICON_MAP = { Trophy, Zap, Crown, Target, RefreshCw, Rocket, Crosshair, Gift, Flame, Layers, Award, Shield, Users, Shuffle };

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function apiData(json) {
  return isPlainObject(json) && isPlainObject(json.data) ? json.data : {};
}

function extractError(json, fallback) {
  if (!isPlainObject(json)) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (isPlainObject(json.error) && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

// Modern 20-Level Big Blind Ante fallback structure for "Start From Scratch".
// Every big blind is a whole multiple of its small blind and needs no chip
// smaller than 100 (2026-12-07 QA: level 3 used to be 200/300, which the
// structure check itself flags as "Not A Multiple Of Small Blind").
export const SCRATCH_BLINDS = [
  { level: 1, small_blind: 100, big_blind: 100, ante: 100, duration: 20 },
  { level: 2, small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
  { level: 3, small_blind: 200, big_blind: 400, ante: 400, duration: 20 },
  { level: 4, small_blind: 300, big_blind: 600, ante: 600, duration: 20 },
  { is_break: true, duration: 10, label: 'Break' },
  { level: 5, small_blind: 400, big_blind: 800, ante: 800, duration: 20 },
  { level: 6, small_blind: 500, big_blind: 1000, ante: 1000, duration: 20 },
  { level: 7, small_blind: 600, big_blind: 1200, ante: 1200, duration: 20 },
  { level: 8, small_blind: 800, big_blind: 1600, ante: 1600, duration: 20 },
  { is_break: true, duration: 15, label: 'Break + Color Up 100s', color_up: 100 },
  { level: 9, small_blind: 1000, big_blind: 2000, ante: 2000, duration: 15 },
  { level: 10, small_blind: 1500, big_blind: 3000, ante: 3000, duration: 15 },
  { level: 11, small_blind: 2000, big_blind: 4000, ante: 4000, duration: 15 },
  { level: 12, small_blind: 2500, big_blind: 5000, ante: 5000, duration: 15 },
  { is_break: true, duration: 10, label: 'Break + Color Up 500s', color_up: 500 },
  { level: 13, small_blind: 3000, big_blind: 6000, ante: 6000, duration: 15 },
  { level: 14, small_blind: 4000, big_blind: 8000, ante: 8000, duration: 15 },
  { level: 15, small_blind: 5000, big_blind: 10000, ante: 10000, duration: 15 },
  { level: 16, small_blind: 6000, big_blind: 12000, ante: 12000, duration: 15 },
  { is_break: true, duration: 10, label: 'Break + Color Up 1Ks', color_up: 1000 },
  { level: 17, small_blind: 8000, big_blind: 16000, ante: 16000, duration: 15 },
  { level: 18, small_blind: 10000, big_blind: 20000, ante: 20000, duration: 15 },
  { level: 19, small_blind: 15000, big_blind: 30000, ante: 30000, duration: 15 },
  { level: 20, small_blind: 20000, big_blind: 40000, ante: 40000, duration: 15 },
];

const BOUNTY_TYPES = new Set(['bounty', 'pko', 'mystery_bounty']);

/**
 * Why a rebuy/add-on event cannot be saved yet, or '' when it can. A switched-on
 * rebuy or add-on needs a price and a chip count above zero (2026-12-07 QA:
 * both used to default to 0 and save as a free rebuy).
 */
export function rebuyAddonProblem({ rebuyOn, rebuyAmount, rebuyChips, addonOn, addonAmount, addonChips }) {
  if (rebuyOn && !(Number(rebuyAmount) > 0)) return 'Enter A Rebuy Cost Above Zero.';
  if (rebuyOn && !(Number(rebuyChips) > 0)) return 'Enter The Chips A Rebuy Buys.';
  if (addonOn && !(Number(addonAmount) > 0)) return 'Enter An Add-On Cost Above Zero.';
  if (addonOn && !(Number(addonChips) > 0)) return 'Enter The Chips The Add-On Buys.';
  return '';
}

function CreateTournamentModal({ isOpen, onClose, onSubmit, venueId }) {
  const [step, setStep] = useState(1); // 1 = template picker, 2 = customize
  const [selectedTemplate, setSelectedTemplate] = useState(null);
  const [templateSearch, setTemplateSearch] = useState('');
  const [templateTour, setTemplateTour] = useState('all');
  const [templateCategory, setTemplateCategory] = useState('all');
  const [templateGameVariant, setTemplateGameVariant] = useState('all');

  // Form state
  const [name, setName] = useState('');
  const [tournamentType, setTournamentType] = useState('freezeout');
  const [gameVariant, setGameVariant] = useState('nlh');
  const [buyinAmount, setBuyinAmount] = useState(150);
  const [buyinFee, setBuyinFee] = useState(30);
  const [startingChips, setStartingChips] = useState(20000);
  const [scheduledStart, setScheduledStart] = useState('');
  const [maxEntries, setMaxEntries] = useState('');
  const [guaranteedPool, setGuaranteedPool] = useState('');
  const [lateRegLevels, setLateRegLevels] = useState(8);
  const [blindStructure, setBlindStructure] = useState(SCRATCH_BLINDS);
  const [showBlinds, setShowBlinds] = useState(false);

  // Rebuy/Addon/Bounty
  const [allowsRebuys, setAllowsRebuys] = useState(false);
  const [rebuyAmount, setRebuyAmount] = useState(0);
  const [rebuyChips, setRebuyChips] = useState(0);
  const [maxRebuys, setMaxRebuys] = useState(3);
  const [rebuyEndLevel, setRebuyEndLevel] = useState(6);
  const [allowsAddon, setAllowsAddon] = useState(false);
  const [addonAmount, setAddonAmount] = useState(0);
  const [addonChips, setAddonChips] = useState(0);
  const [bountyAmount, setBountyAmount] = useState(0);

  // Receipt settings
  const [printPlayerReceipt, setPrintPlayerReceipt] = useState(true);
  const [printDealerReceipt, setPrintDealerReceipt] = useState(true);
  const [printCageReceipt, setPrintCageReceipt] = useState(true);

  // Multi-day flight settings
  const [isMultiDay, setIsMultiDay] = useState(false);
  const [totalDays, setTotalDays] = useState(2);
  const [flightLabel, setFlightLabel] = useState('Day 1A');
  const [bagAndTagLevel, setBagAndTagLevel] = useState('');
  const [resumeTime, setResumeTime] = useState('');
  const [createFlightSeries, setCreateFlightSeries] = useState(false);
  const [selectedFlights, setSelectedFlights] = useState(['Day 1A', 'Day 1B', 'Day 1C']);

  // Cardroom rules, economics & payout preset
  const [currency, setCurrency] = useState('USD');
  const [tableMax, setTableMax] = useState(9);
  const [payoutPreset, setPayoutPreset] = useState('wsop_15');
  const [dealerBonusEnabled, setDealerBonusEnabled] = useState(false);
  const [dealerBonusCost, setDealerBonusCost] = useState(20);
  const [dealerBonusChips, setDealerBonusChips] = useState(5000);
  const [staffPoolPct, setStaffPoolPct] = useState(0);
  const [promoDropPct, setPromoDropPct] = useState(0);
  const [shotClockEnabled, setShotClockEnabled] = useState(false);
  const [shotClockSeconds, setShotClockSeconds] = useState(30);
  const [timeBankChips, setTimeBankChips] = useState(6);
  const [earlyBirdEnabled, setEarlyBirdEnabled] = useState(false);
  const [earlyBirdChips, setEarlyBirdChips] = useState(2000);
  const [earlyBirdCutoffLevel, setEarlyBirdCutoffLevel] = useState(1);
  const [repeatWeeks, setRepeatWeeks] = useState(1);
  const [targetEventName, setTargetEventName] = useState('');
  const [targetSeatCost, setTargetSeatCost] = useState('');
  const [milestoneChipTarget, setMilestoneChipTarget] = useState('');
  const [ftMinAvgBbRollback, setFtMinAvgBbRollback] = useState(0);
  const [headsUpHalveMinutes, setHeadsUpHalveMinutes] = useState(true);
  const [mysteryActivationMode, setMysteryActivationMode] = useState('itm');
  const [lowStackBbWarning, setLowStackBbWarning] = useState(10);
  const [jurisdictionPreset, setJurisdictionPreset] = useState('');
  const [bubbleProtectionEnabled, setBubbleProtectionEnabled] = useState(false);
  const [freerollMinCashHours, setFreerollMinCashHours] = useState(0);

  // Club Page sync
  const [postToClubPage, setPostToClubPage] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [openPasteTool, setOpenPasteTool] = useState(null);
  const [openPasteRequest, setOpenPasteRequest] = useState(0);

  const filteredTemplates = useMemo(
    () => filterTournamentTemplates(TOURNAMENT_TEMPLATES, {
      query: templateSearch,
      tour: templateTour,
      category: templateCategory,
      gameVariant: templateGameVariant,
    }),
    [templateSearch, templateTour, templateCategory, templateGameVariant]
  );

  const structurePreview = useMemo(
    () => analyzeBlindStructure(blindStructure, startingChips, lateRegLevels),
    [blindStructure, startingChips, lateRegLevels]
  );

  const economics = useMemo(
    () => calculateTournamentEconomics({
      buyinAmount,
      buyinFee,
      staffPoolPct,
      promoDropPct,
      bountyAmount: BOUNTY_TYPES.has(tournamentType) ? bountyAmount : 0,
      dealerBonusCost: dealerBonusEnabled ? dealerBonusCost : 0,
      guarantee: guaranteedPool ? parseInt(guaranteedPool, 10) : 0,
      expectedEntries: maxEntries ? Math.min(200, parseInt(maxEntries, 10) || 60) : 60,
    }),
    [buyinAmount, buyinFee, staffPoolPct, promoDropPct, tournamentType, bountyAmount, dealerBonusEnabled, dealerBonusCost, guaranteedPool, maxEntries]
  );

  const proForma = useMemo(
    () => computeFinancialProForma({
      buyinAmount,
      buyinFee,
      staffFee: Math.round(buyinAmount * (staffPoolPct / 100)),
      bountyAmount: BOUNTY_TYPES.has(tournamentType) ? bountyAmount : 0,
      guarantee: guaranteedPool ? parseInt(guaranteedPool, 10) : 0,
      expectedEntries: maxEntries ? Math.min(200, parseInt(maxEntries, 10) || 60) : 60,
      tableMax,
    }),
    [buyinAmount, buyinFee, staffPoolPct, tournamentType, bountyAmount, guaranteedPool, maxEntries, tableMax]
  );
  useEffect(() => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(19, 0, 0, 0);
    // datetime-local wants LOCAL wall time; the UTC ISO slice showed 1:00 AM
    // the day after (in Central) instead of tomorrow 7:00 PM.
    setScheduledStart(toDateTimeLocalValue(tomorrow));
  }, []);

  function applyTemplate(template) {
    setSelectedTemplate(template);
    setName(template.name);
    setTournamentType(template.tournament_type);
    setGameVariant(template.game_variant || template.variant || 'nlh');
    setBuyinAmount(template.buyin_amount);
    setBuyinFee(template.buyin_fee);
    setStartingChips(template.starting_chips);
    setLateRegLevels(template.late_registration_levels);
    setBlindStructure(template.blind_structure.map((lvl) => ({ ...lvl })));
    setAllowsRebuys(Boolean(template.allows_rebuys));
    setRebuyAmount(template.rebuy_amount || 0);
    setRebuyChips(template.rebuy_chips || 0);
    setMaxRebuys(template.max_rebuys || 3);
    setRebuyEndLevel(template.rebuy_end_level || 6);
    setAllowsAddon(Boolean(template.allows_addon));
    setAddonAmount(template.addon_amount || 0);
    setAddonChips(template.addon_chips || 0);
    setBountyAmount(template.bounty_amount || 0);
    setIsMultiDay(Boolean(template.is_multi_day));
    setTotalDays(template.total_days || 2);
    setFlightLabel(template.flight_label || 'Day 1A');
    setBagAndTagLevel(template.bag_and_tag_level ? String(template.bag_and_tag_level) : '');
    setCreateFlightSeries(false);
    setCurrency(template.currency || 'USD');
    setTableMax(template.table_max || getDefaultTableMax(template.game_variant || template.variant, template.tournament_type));
    setPayoutPreset(getDefaultPayoutPreset(template));
    setStaffPoolPct(template.fee_breakdown?.staff_pool_pct || 0);
    setPromoDropPct(template.fee_breakdown?.promo_drop_pct || 0);
    setDealerBonusEnabled(Boolean(template.dealer_bonus?.enabled));
    setDealerBonusCost(template.dealer_bonus?.cost || 20);
    setDealerBonusChips(template.dealer_bonus?.chips || 5000);
    const sc = normalizeShotClockConfig(template);
    setShotClockEnabled(sc.enabled);
    setShotClockSeconds(sc.seconds);
    setTimeBankChips(sc.time_bank_chips || 6);
    setEarlyBirdEnabled(Boolean(template.early_bird_bonus?.enabled));
    setEarlyBirdChips(template.early_bird_bonus?.chips || 2000);
    setEarlyBirdCutoffLevel(template.early_bird_bonus?.cutoff_level || 1);
    setRepeatWeeks(1);
    setTargetEventName(template.target_event_name || '');
    setTargetSeatCost(template.target_seat_cost ? String(template.target_seat_cost) : '');
    setMilestoneChipTarget(template.milestone_chip_target ? String(template.milestone_chip_target) : '');
    setFtMinAvgBbRollback(template.ft_min_avg_bb_rollback || 0);
    setHeadsUpHalveMinutes(template.heads_up_halve_minutes !== false);
    setMysteryActivationMode(template.mystery_activation_mode || 'itm');
    setLowStackBbWarning(template.low_stack_bb_warning || 10);
    setJurisdictionPreset(template.jurisdiction_preset || '');
    setBubbleProtectionEnabled(Boolean(template.bubble_protection_enabled));
    setFreerollMinCashHours(template.freeroll_min_cash_hours || 0);
    setStep(2);
  }

  function startFromScratch() {
    setSelectedTemplate(null);
    setName('');
    setTournamentType('freezeout');
    setGameVariant('nlh');
    setBuyinAmount(150);
    setBuyinFee(30);
    setStartingChips(20000);
    setLateRegLevels(8);
    setBlindStructure(SCRATCH_BLINDS.map((lvl) => ({ ...lvl })));
    setAllowsRebuys(false);
    setAllowsAddon(false);
    setBountyAmount(0);
    setIsMultiDay(false);
    setTotalDays(2);
    setFlightLabel('Day 1A');
    setBagAndTagLevel('');
    setCreateFlightSeries(false);
    setCurrency('USD');
    setTableMax(9);
    setPayoutPreset('flat_club_daily');
    setStaffPoolPct(0);
    setPromoDropPct(0);
    setDealerBonusEnabled(false);
    setShotClockEnabled(false);
    setEarlyBirdEnabled(false);
    setRepeatWeeks(1);
    setTargetEventName('');
    setMilestoneChipTarget('');
    setOpenPasteTool(null);
    setOpenPasteRequest(0);
    setStep(2);
  }

  function startFromPasteSheet() {
    startFromScratch();
    setShowBlinds(true);
    setOpenPasteTool('paste');
    setOpenPasteRequest((n) => n + 1);
  }

  function handleImportedSheetMetadata(meta) {
    if (!meta || typeof meta !== 'object') return;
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
    if (Number.isFinite(meta.lateRegLevels) && meta.lateRegLevels >= 1) {
      setLateRegLevels(meta.lateRegLevels);
    }
    if (Number.isFinite(meta.guarantee) && meta.guarantee > 0) {
      setGuaranteedPool(String(meta.guarantee));
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (!name.trim() || !scheduledStart) return;

    // A rebuy or add-on with no price (or no chips) used to save as 0, so the
    // cage sold free chips. Refuse it here; the toggles prefill the buy-in.
    const rebuyOn = tournamentType === 'rebuy' && allowsRebuys;
    const addonOn = tournamentType === 'rebuy' && allowsAddon;
    const priceProblem = rebuyAddonProblem({ rebuyOn, rebuyAmount, rebuyChips, addonOn, addonAmount, addonChips });
    if (priceProblem) {
      setError(priceProblem);
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const hasBounty = BOUNTY_TYPES.has(tournamentType);
      const payload = {
        venue_id: venueId,
        name: name.trim(),
        tournament_type: tournamentType,
        variant: gameVariant || 'nlh',
        buyin_amount: buyinAmount,
        buyin_fee: buyinFee,
        starting_chips: startingChips,
        scheduled_start: new Date(scheduledStart).toISOString(),
        max_entries: maxEntries ? parseInt(maxEntries, 10) : null,
        guaranteed_pool: guaranteedPool ? parseInt(guaranteedPool, 10) : null,
        blind_structure: blindStructure,
        late_registration_levels: lateRegLevels,
        allows_rebuys: rebuyOn,
        rebuy_amount: rebuyOn ? rebuyAmount : null,
        rebuy_chips: rebuyOn ? rebuyChips : null,
        max_rebuys: rebuyOn ? maxRebuys : null,
        rebuy_end_level: rebuyOn ? rebuyEndLevel : null,
        allows_addon: addonOn,
        addon_amount: addonOn ? addonAmount : null,
        addon_chips: addonOn ? addonChips : null,
        bounty_amount: hasBounty ? bountyAmount : null,
        status: 'scheduled',
        // The "Post To Club Page" switch is the director's choice to publish
        // this event on Smarter.Poker. It used to be ignored here (always true).
        broadcast_to_smarter: postToClubPage,
        is_multi_day: isMultiDay,
        total_days: isMultiDay ? totalDays : 1,
        current_day: 1,
        flight_label: isMultiDay ? flightLabel : null,
        bag_and_tag_level: isMultiDay && bagAndTagLevel ? parseInt(bagAndTagLevel, 10) : null,
        resume_time: isMultiDay && resumeTime ? new Date(resumeTime).toISOString() : null,
        settings: {
          ante_type: structurePreview.isBba ? 'big_blind_ante' : 'classic',
          template_id: selectedTemplate?.id || null,
          tour: selectedTemplate?.tour || null,
          game_variant: gameVariant || 'nlh',
          currency,
          table_max: tableMax,
          redraw_levels: getDefaultRedrawLevels(tableMax),
          payout_preset: payoutPreset,
          bag_and_tag_level: isMultiDay && bagAndTagLevel ? parseInt(bagAndTagLevel, 10) : null,
          fee_breakdown: {
            house_fee: buyinFee,
            staff_pool_pct: staffPoolPct,
            promo_drop_pct: promoDropPct,
          },
          dealer_bonus: dealerBonusEnabled
            ? { enabled: true, cost: dealerBonusCost, chips: dealerBonusChips }
            : { enabled: false, cost: 0, chips: 0 },
          early_bird_bonus: earlyBirdEnabled
            ? { enabled: true, chips: earlyBirdChips, cutoff_level: earlyBirdCutoffLevel }
            : { enabled: false, chips: 0, cutoff_level: 1 },
          ...buildShotClockSettingsPatch({
            enabled: shotClockEnabled,
            seconds: shotClockSeconds,
            time_bank_chips: timeBankChips,
          }),
          ...(tournamentType === 'satellite' && targetEventName.trim()
            ? { target_event_name: targetEventName.trim() }
            : {}),
          ...(tournamentType === 'satellite' && Number(targetSeatCost) > 0
            ? { target_seat_cost: parseInt(targetSeatCost, 10) }
            : {}),
          ...(tournamentType === 'satellite' && Number(milestoneChipTarget) > 0
            ? { milestone_chip_target: parseInt(milestoneChipTarget, 10) }
            : {}),
          final_table_rules: {
            min_avg_bb_rollback: Number(ftMinAvgBbRollback) || 0,
            heads_up_halve_minutes: Boolean(headsUpHalveMinutes),
          },
          low_stack_bb_warning: Number(lowStackBbWarning) || 10,
          bubble_protection_enabled: Boolean(bubbleProtectionEnabled),
          ...(Number(freerollMinCashHours) > 0
            ? { freeroll_qualification: { min_cash_hours: Number(freerollMinCashHours) } }
            : {}),
          ...(jurisdictionPreset ? applyJurisdictionCompliancePreset(jurisdictionPreset, {}) : {}),
          ...(tournamentType === 'mystery_bounty'
            ? { mystery_bounty_activation: mysteryActivationMode || 'itm' }
            : {}),
          mystery_bounty_envelopes: tournamentType === 'mystery_bounty' && bountyAmount > 0
            ? generateMysteryEnvelopePool(bountyAmount * 50, 15)
            : null,
          tda_rules: selectedTemplate?.tda_rules || null,
          reentry_policy: selectedTemplate?.reentry_policy || null,
          structure_notes: selectedTemplate?.structure_notes || null,
          receipts: {
            player: printPlayerReceipt,
            dealer: printDealerReceipt,
            cage: printCageReceipt
          }
        },
      };

      const isBatchMultiFlight = isMultiDay && createFlightSeries && selectedFlights.length > 0;
      const endpoint = isBatchMultiFlight
        ? '/api/commander/tournaments/multi-flight'
        : '/api/commander/tournaments';
      const requestBody = isBatchMultiFlight
        ? { ...payload, flights: selectedFlights, include_day2: true }
        : { ...payload, ...(repeatWeeks > 1 ? { repeat_weeks: repeatWeeks } : {}) };

      const res = await commanderFetch(endpoint, {
        method: 'POST',
        body: JSON.stringify(requestBody),
      });

      const data = await res.json().catch(() => null);

      if (!res.ok || !data?.success) {
        setError(extractError(data, `Failed To Create Tournament (${res.status})`));
        return;
      }

      const payloadData = apiData(data);
      const createdTournament = isPlainObject(payloadData.tournament)
        ? payloadData.tournament
        : (isPlainObject(payloadData.day2) ? payloadData.day2 : payloadData);

      // Sync to Club Page
      if (postToClubPage) {
        try {
          const syncPayload = {
            venue_id: venueId,
            tournament: {
              ...createdTournament,
              name: name.trim(),
              tournament_type: tournamentType,
              buyin_amount: buyinAmount,
              buyin_fee: buyinFee,
              starting_chips: startingChips,
              scheduled_start: new Date(scheduledStart).toISOString(),
              guaranteed_pool: guaranteedPool ? parseInt(guaranteedPool, 10) : null,
              bounty_amount: hasBounty ? bountyAmount : null,
            },
          };
          const r = await commanderFetch('/api/commander/sync-tournament-to-club', {
            method: 'POST',
            body: JSON.stringify(syncPayload),
          });
          if (!r.ok) console.warn('Club sync failed');
        } catch (syncErr) {
          console.warn('Club Page sync skipped:', syncErr);
        }
      }

      broadcastChange('tournaments');
      onSubmit(createdTournament);
      resetForm();
      onClose();
    } catch (err) {
      console.warn('Create tournament error:', err);
      setError('Connection Error. Please Try Again.');
    } finally {
      setSubmitting(false);
    }
  }

  function resetForm() {
    setStep(1);
    setSelectedTemplate(null);
    setTemplateSearch('');
    setTemplateTour('all');
    setTemplateCategory('all');
    setTemplateGameVariant('all');
    setName('');
    setTournamentType('freezeout');
    setGameVariant('nlh');
    setBuyinAmount(150);
    setBuyinFee(30);
    setStartingChips(20000);
    setLateRegLevels(8);
    setMaxEntries('');
    setGuaranteedPool('');
    setBlindStructure(SCRATCH_BLINDS.map((lvl) => ({ ...lvl })));
    setAllowsRebuys(false);
    setAllowsAddon(false);
    setBountyAmount(0);
    setIsMultiDay(false);
    setTotalDays(2);
    setFlightLabel('Day 1A');
    setBagAndTagLevel('');
    setResumeTime('');
    setPrintPlayerReceipt(true);
    setPrintDealerReceipt(true);
    setPrintCageReceipt(true);
    setError(null);
    setShowBlinds(false);
    setOpenPasteTool(null);
    setOpenPasteRequest(0);
  }

  if (!isOpen) return null;

  return (
    // The panel carries its own surface: `cmd-panel` has no styles, so the
    // form floated over the page behind it, its title row over the header art
    // (2026-12-07 QA UI pass). z-[1100] also clears the standalone header.
    <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-[1100] p-4" role="dialog" aria-modal="true">
      <div className="cmd-panel cmd-corner-lights w-full max-w-xl max-h-[90vh] overflow-y-auto bg-[#0A1829] border border-[#2A4560] rounded-2xl shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
          <div className="flex items-center gap-3">
            {step === 2 && (
              <button
                type="button"
                onClick={() => setStep(1)}
                className="p-1.5 hover:bg-[#132240] rounded-lg transition-colors"
                aria-label="Back To Templates"
              >
                <ChevronLeft className="w-5 h-5 text-[#9FB3C8]" />
              </button>
            )}
            <div className="w-10 h-10 bg-[#1054AE] rounded-lg flex items-center justify-center">
              <Trophy className="w-5 h-5 text-[#081322]" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-white">
                {step === 1 ? 'Choose Tournament Template' : 'Create Tournament'}
              </h2>
              {step === 1 && (
                <p className="text-xs text-[#9FB3C8]">
                  {TOURNAMENT_TEMPLATES.length} Pre-Selected BBA Structures Or Start From Scratch
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => { resetForm(); onClose(); }}
            className="p-2 hover:bg-[#132240] rounded-lg transition-colors"
            aria-label="Close Modal"
          >
            <X className="w-5 h-5 text-[#9FB3C8]" />
          </button>
        </div>

        {/* STEP 1: Template Picker */}
        {step === 1 && (
          <div className="p-4 space-y-3">
            {/* Start from Scratch & 15-Sec Paste Blind Sheet */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={startFromScratch}
                className="w-full p-3 bg-[#0D192E] hover:bg-[#132240] border border-[#1E3A5F] rounded-lg transition-colors flex items-center gap-3 text-left"
              >
                <div className="w-10 h-10 bg-[#1E3A5F] rounded-lg flex items-center justify-center shrink-0">
                  <Settings className="w-5 h-5 text-[#A9BDD1]" />
                </div>
                <div>
                  <p className="text-sm font-medium text-white">Start From Scratch</p>
                  <p className="text-xs text-[#9FB3C8]">Custom Event With 20-Level BBA Defaults</p>
                </div>
              </button>

              <button
                type="button"
                data-testid="create-tournament-paste-sheet-btn"
                onClick={startFromPasteSheet}
                className="w-full p-3 bg-[#1054AE]/20 hover:bg-[#1054AE]/30 border border-[#1054AE] rounded-lg transition-colors flex items-center gap-3 text-left"
              >
                <div className="w-10 h-10 bg-[#1054AE] rounded-lg flex items-center justify-center shrink-0">
                  <ClipboardPaste className="w-5 h-5 text-white" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-white">Paste Blind Sheet (15-Sec Import)</p>
                  <p className="text-xs text-[#F2F7FF]">Auto-Build Structure From Any Flyer Or Table</p>
                </div>
              </button>
            </div>

            {/* Search & Game Filter */}
            <div className="flex flex-col sm:flex-row gap-2 pt-1">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-[#9FB3C8] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={templateSearch}
                  onChange={(e) => setTemplateSearch(e.target.value)}
                  placeholder="Search WSOP, WPT, MSPT, RunGood, PLO, Mystery..."
                  className="cmd-input w-full h-9 pl-9 pr-3 text-xs"
                />
              </div>
              <select
                value={templateGameVariant}
                onChange={(e) => setTemplateGameVariant(e.target.value)}
                aria-label="Filter By Game Variant"
                className="h-9 px-2.5 bg-[#0D192E] border border-[#1E3A5F] rounded-lg text-xs text-white"
              >
                <option value="all">All Games</option>
                {GAME_VARIANTS.map((g) => (
                  <option key={g.value} value={g.value}>{g.label}</option>
                ))}
              </select>
            </div>

            {/* Tour Filter Pills */}
            <div className="flex items-center gap-1.5 flex-wrap">
              {TEMPLATE_TOURS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTemplateTour(t.id)}
                  className={`px-2.5 py-1 rounded-full text-xs font-semibold transition-colors ${templateTour === t.id
                    ? 'bg-[#0C55C0] text-white'
                    : 'bg-[#0A1829] text-[#A9BDD1] border border-[#1E3A5F] hover:border-[#1054AE]'
                    }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {/* Category Filter Pills */}
            <div className="flex items-center gap-1.5 flex-wrap">
              {TEMPLATE_CATEGORIES.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setTemplateCategory(cat.id)}
                  className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${templateCategory === cat.id
                    ? 'bg-[#1054AE] text-white'
                    : 'bg-[#0D192E] text-[#A9BDD1] border border-[#1E3A5F] hover:border-[#1054AE]'
                    }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>

            <p className="text-[11px] text-[#9FB3C8]">
              Showing {filteredTemplates.length} Of {TOURNAMENT_TEMPLATES.length} Pre-Built Editable Structures
            </p>

            {/* Template Cards */}
            <div className="space-y-2 max-h-[42vh] overflow-y-auto pr-1">
              {filteredTemplates.length === 0 ? (
                <div className="p-4 text-center bg-[#0D192E] border border-[#1E3A5F] rounded-lg">
                  <p className="text-sm text-[#BDD0E2]">No Matching Templates</p>
                  <button
                    type="button"
                    onClick={() => { setTemplateSearch(''); setTemplateTour('all'); setTemplateCategory('all'); setTemplateGameVariant('all'); }}
                    className="mt-2 px-3 py-1 rounded bg-[#1054AE] text-white text-xs font-semibold"
                  >
                    Reset Filters
                  </button>
                </div>
              ) : filteredTemplates.map((template) => {
                const IconComponent = ICON_MAP[template.icon] || Trophy;
                const info = analyzeBlindStructure(
                  template.blind_structure,
                  template.starting_chips,
                  template.late_registration_levels
                );
                return (
                  <button
                    key={template.id}
                    type="button"
                    onClick={() => applyTemplate(template)}
                    className="w-full p-3 bg-[#0D192E] hover:bg-[#132240] border border-[#1E3A5F] hover:border-[#1054AE]/60 rounded-lg transition-colors flex items-center gap-3 text-left"
                  >
                    <div
                      className="w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0"
                      style={{ backgroundColor: `${template.color}20` }}
                    >
                      <IconComponent className="w-5 h-5" style={{ color: template.color }} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <p className="text-sm font-semibold text-white">{template.name}</p>
                        {template.tour_label && (
                          <span className="px-1.5 py-0.5 rounded bg-[#0C55C0]/30 text-[#F2F7FF] text-[10px] font-bold">
                            {template.tour_label}
                          </span>
                        )}
                        {template.game_label && template.game_variant !== 'nlh' && (
                          <span className="px-1.5 py-0.5 rounded bg-[#1E3A5F] text-[#F2F7FF] text-[10px] font-semibold">
                            {template.game_label}
                          </span>
                        )}
                        <span className="px-1.5 py-0.5 rounded bg-[#1054AE]/15 text-[#F2F7FF] text-[10px] font-semibold">
                          {info.startingBB} BB
                        </span>
                        {template.is_multi_day && (
                          <span className="px-1.5 py-0.5 rounded bg-[#1054AE]/25 text-[#F2F7FF] text-[10px] font-semibold">
                            {template.flights && template.flights.length > 1 ? `${template.flights.length} Flights` : 'Multi-Day'}
                          </span>
                        )}
                        {template.dinner_break && (
                          <span className="px-1.5 py-0.5 rounded bg-[#0D192E] border border-[#1E3A5F] text-[#A9BDD1] text-[10px] font-medium flex items-center gap-0.5">
                            <Utensils className="w-2.5 h-2.5" /> Dinner
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[#9FB3C8] mt-0.5">
                        {formatBuyin(template.buyin_amount, template.buyin_fee, template.bounty_amount)} | {formatChips(template.starting_chips)} Chips | {info.playLevels} Lvls | {template.estimated_duration}
                      </p>
                    </div>
                    <ChevronLeft className="w-4 h-4 text-[#9FB3C8] rotate-180 flex-shrink-0" />
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* STEP 2: Customize */}
        {step === 2 && (
          <form onSubmit={handleSubmit} className="p-4 space-y-4">
            {error && (
              <div className="p-3 bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-lg">
                <p className="text-sm text-[#EF4444]">{error}</p>
              </div>
            )}

            {/* Template badge */}
            {selectedTemplate && (
              <div className="flex items-center justify-between gap-2 text-xs text-[#9FB3C8] px-3 py-2 bg-[#0A1829] border border-[#1E3A5F] rounded-lg">
                <div className="flex items-center gap-2">
                  <Check className="w-3.5 h-3.5 text-[#F2F7FF]" />
                  <span>Template: <strong className="text-white">{selectedTemplate.name}</strong></span>
                </div>
                <span className="text-[#F2F7FF] font-medium">
                  {structurePreview.startingBB} BB Start • {structurePreview.playLevels} Levels
                </span>
              </div>
            )}

            {/* Tournament Name */}
            <div>
              <label className="block text-sm font-medium text-white mb-1">Tournament Name</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Daily $150 NLH"
                className="cmd-input w-full h-12"
                required
              />
            </div>

            {/* Game Variant */}
            <div>
              <label className="block text-sm font-medium text-white mb-1">Game Variant</label>
              <select
                value={gameVariant}
                onChange={(e) => setGameVariant(e.target.value)}
                className="cmd-input w-full h-11 px-3"
              >
                {GAME_VARIANTS.map((g) => (
                  <option key={g.value} value={g.value}>{g.label}</option>
                ))}
              </select>
            </div>

            {/* Tournament Type */}
            <div>
              <label className="block text-sm font-medium text-white mb-1">Format</label>
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                {TOURNAMENT_TYPES.map((type) => (
                  <button
                    key={type.value}
                    type="button"
                    onClick={() => setTournamentType(type.value)}
                    className={`h-9 px-2 rounded-lg text-xs font-medium transition-colors ${tournamentType === type.value
                      ? 'bg-[#1054AE] text-white font-semibold'
                      : 'bg-[#0D192E] text-white hover:bg-[#132240]'
                      }`}
                  >
                    {type.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Start Time */}
            <div>
              <label className="block text-sm font-medium text-white mb-1">Start Time</label>
              <input
                type="datetime-local"
                value={scheduledStart}
                onChange={(e) => setScheduledStart(e.target.value)}
                className="cmd-input w-full h-12"
                required
              />
            </div>

            {/* Buy-in */}
            <div>
              <label className="block text-sm font-medium text-white mb-1">Buy-In Amount</label>
              <div className="grid grid-cols-6 gap-1.5 mb-2">
                {[0, 60, 100, 150, 250, 500].map((amount) => (
                  <button
                    key={amount}
                    type="button"
                    onClick={() => {
                      setBuyinAmount(amount);
                      setBuyinFee(amount === 0 ? 0 : Math.round(amount * 0.2));
                    }}
                    className={`h-9 rounded-lg text-xs font-medium transition-colors ${buyinAmount === amount
                      ? 'bg-[#1054AE] text-white font-semibold'
                      : 'bg-[#0D192E] text-white hover:bg-[#132240]'
                      }`}
                  >
                    {amount === 0 ? 'Free' : `$${amount}`}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <input
                    type="number"
                    value={buyinAmount}
                    onChange={(e) => setBuyinAmount(parseInt(e.target.value, 10) || 0)}
                    className="cmd-input w-full h-10 text-center"
                  />
                  <p className="text-xs text-[#9FB3C8] text-center mt-1">Buy-In</p>
                </div>
                <div>
                  <input
                    type="number"
                    value={buyinFee}
                    onChange={(e) => setBuyinFee(parseInt(e.target.value, 10) || 0)}
                    className="cmd-input w-full h-10 text-center"
                  />
                  <p className="text-xs text-[#9FB3C8] text-center mt-1">Entry Fee</p>
                </div>
              </div>
            </div>

            {/* Starting Chips */}
            <div>
              <label className="block text-sm font-medium text-white mb-1">
                Starting Chips {structurePreview.startingBB > 0 ? `(${structurePreview.startingBB} BB)` : ''}
              </label>
              <div className="flex gap-1.5 flex-wrap mb-2">
                {[10000, 15000, 20000, 25000, 30000, 40000, 50000, 60000].map((chips) => (
                  <button
                    key={chips}
                    type="button"
                    onClick={() => setStartingChips(chips)}
                    className={`flex-1 min-w-[52px] h-9 rounded-lg text-xs font-medium transition-colors ${startingChips === chips
                      ? 'bg-[#1054AE] text-white font-semibold'
                      : 'bg-[#0D192E] text-white hover:bg-[#132240]'
                      }`}
                  >
                    {formatChips(chips)}
                  </button>
                ))}
              </div>
              <input
                type="number"
                min="100"
                step="1000"
                value={startingChips}
                onChange={(e) => setStartingChips(parseInt(e.target.value, 10) || 0)}
                aria-label="Custom Starting Chips"
                className="cmd-input w-full h-10 text-center"
              />
            </div>

            {/* Bounty (if bounty, PKO, or Mystery Bounty) */}
            {BOUNTY_TYPES.has(tournamentType) && (
              <div>
                <label className="block text-sm font-medium text-white mb-1">
                  {tournamentType === 'pko'
                    ? 'Starting Bounty (Half Of Buy-In)'
                    : tournamentType === 'mystery_bounty'
                      ? 'Mystery Bounty Pool Per Entry'
                      : 'Bounty Amount'}
                </label>
                <div className="grid grid-cols-5 gap-2 mb-2">
                  {[25, 50, 100, 200, 500].map((b) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() => setBountyAmount(b)}
                      className={`h-9 rounded-lg text-sm font-medium transition-colors ${bountyAmount === b
                        ? 'bg-[#EF4444] text-white'
                        : 'bg-[#0D192E] text-white hover:bg-[#132240]'
                        }`}
                    >
                      ${b}
                    </button>
                  ))}
                </div>
                <input
                  type="number"
                  min="0"
                  value={bountyAmount}
                  onChange={(e) => setBountyAmount(parseInt(e.target.value, 10) || 0)}
                  aria-label="Custom Bounty Amount"
                  className="cmd-input w-full h-9 text-center text-sm"
                />
                {tournamentType === 'pko' && (
                  <p className="text-xs text-[#F2F7FF] mt-2">
                    Progressive KO: Eliminating A Player Awards Half Their Bounty In Cash And Adds The Other Half To Your Own Bounty.
                  </p>
                )}
                {tournamentType === 'mystery_bounty' && (
                  <p className="text-xs text-[#F2F7FF] mt-2">
                    Mystery Bounty: Bounty Envelopes Unlock Once Late Registration Closes And The Tournament Reaches The Money.
                  </p>
                )}
              </div>
            )}

            {/* Rebuy Settings (if rebuy type) */}
            {tournamentType === 'rebuy' && (
              <div className="space-y-3 p-3 bg-[#0D192E] rounded-lg border border-[#1E3A5F]">
                <div className="flex items-center justify-between">
                  <label className="text-sm font-medium text-white">Rebuys</label>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !allowsRebuys;
                      setAllowsRebuys(next);
                      if (next) {
                        if (!(rebuyAmount > 0)) setRebuyAmount(buyinAmount);
                        if (!(rebuyChips > 0)) setRebuyChips(startingChips);
                      }
                    }}
                    aria-pressed={allowsRebuys}
                    aria-label="Allow Rebuys"
                    className={`w-10 h-6 rounded-full transition-colors ${allowsRebuys ? 'bg-[#0C55C0]' : 'bg-[#1E3A5F]'}`}
                  >
                    <div className={`w-4 h-4 bg-white rounded-full transition-transform ${allowsRebuys ? 'translate-x-5' : 'translate-x-1'}`}></div>
                  </button>
                </div>
                {allowsRebuys && (
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-xs text-[#9FB3C8]">Rebuy Cost</label>
                      <input type="number" value={rebuyAmount} onChange={(e) => setRebuyAmount(parseInt(e.target.value, 10) || 0)} className="cmd-input w-full h-8 text-sm text-center" />
                    </div>
                    <div>
                      <label className="text-xs text-[#9FB3C8]">Rebuy Chips</label>
                      <input type="number" value={rebuyChips} onChange={(e) => setRebuyChips(parseInt(e.target.value, 10) || 0)} className="cmd-input w-full h-8 text-sm text-center" />
                    </div>
                    <div>
                      <label className="text-xs text-[#9FB3C8]">Max Rebuys</label>
                      <input type="number" value={maxRebuys} onChange={(e) => setMaxRebuys(parseInt(e.target.value, 10) || 0)} className="cmd-input w-full h-8 text-sm text-center" />
                    </div>
                    <div>
                      <label className="text-xs text-[#9FB3C8]">End Level</label>
                      <input type="number" value={rebuyEndLevel} onChange={(e) => setRebuyEndLevel(parseInt(e.target.value, 10) || 0)} className="cmd-input w-full h-8 text-sm text-center" />
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between pt-2 border-t border-[#1E3A5F]">
                  <label className="text-sm font-medium text-white">Add-On</label>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !allowsAddon;
                      setAllowsAddon(next);
                      if (next) {
                        if (!(addonAmount > 0)) setAddonAmount(buyinAmount);
                        if (!(addonChips > 0)) setAddonChips(startingChips);
                      }
                    }}
                    aria-pressed={allowsAddon}
                    aria-label="Allow Add-On"
                    className={`w-10 h-6 rounded-full transition-colors ${allowsAddon ? 'bg-[#1054AE]' : 'bg-[#1E3A5F]'}`}
                  >
                    <div className={`w-4 h-4 bg-white rounded-full transition-transform ${allowsAddon ? 'translate-x-5' : 'translate-x-1'}`}></div>
                  </button>
                </div>
                {allowsAddon && (
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-xs text-[#9FB3C8]">Add-On Cost</label>
                      <input type="number" value={addonAmount} onChange={(e) => setAddonAmount(parseInt(e.target.value, 10) || 0)} className="cmd-input w-full h-8 text-sm text-center" />
                    </div>
                    <div>
                      <label className="text-xs text-[#9FB3C8]">Add-On Chips</label>
                      <input type="number" value={addonChips} onChange={(e) => setAddonChips(parseInt(e.target.value, 10) || 0)} className="cmd-input w-full h-8 text-sm text-center" />
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Optional Fields */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-white mb-1">Max Entries</label>
                <input
                  type="number"
                  value={maxEntries}
                  onChange={(e) => setMaxEntries(e.target.value)}
                  placeholder="No Limit"
                  className="cmd-input w-full h-10"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-white mb-1">Guaranteed Pool</label>
                <input
                  type="number"
                  value={guaranteedPool}
                  onChange={(e) => setGuaranteedPool(e.target.value)}
                  placeholder="Optional"
                  className="cmd-input w-full h-10"
                />
              </div>
            </div>

            {/* Late Registration */}
            <div>
              <label className="block text-sm font-medium text-white mb-1">Late Registration (Levels)</label>
              <div className="grid grid-cols-5 gap-2">
                {[4, 6, 8, 10, 12].map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => setLateRegLevels(lvl)}
                    className={`h-9 rounded-lg text-sm font-medium transition-colors ${lateRegLevels === lvl
                      ? 'bg-[#1054AE] text-white font-semibold'
                      : 'bg-[#0D192E] text-white hover:bg-[#132240]'
                      }`}
                  >
                    {lvl}
                  </button>
                ))}
              </div>
            </div>

            {/* Cardroom Rules, Payout Preset & Economics */}
            <div className="p-3 bg-[#0D192E] rounded-lg border border-[#1E3A5F] space-y-3">
              <p className="text-xs font-medium text-[#9FB3C8] uppercase tracking-wider">Table Rules, Payout Curve &amp; Economics</p>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="text-xs text-[#9FB3C8] block mb-1">Table Max</label>
                  <select
                    value={tableMax}
                    onChange={(e) => setTableMax(parseInt(e.target.value, 10) || 9)}
                    className="cmd-input w-full h-9 text-xs"
                  >
                    {[6, 7, 8, 9, 10].map((m) => (
                      <option key={m} value={m}>{m}-Max</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-xs text-[#9FB3C8] block mb-1">Currency</label>
                  <select
                    value={currency}
                    onChange={(e) => setCurrency(e.target.value)}
                    className="cmd-input w-full h-9 text-xs"
                  >
                    {SUPPORTED_CURRENCIES.map((c) => (
                      <option key={c.code} value={c.code}>{c.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-xs text-[#9FB3C8] block mb-1">Staff / Promo %</label>
                  <div className="grid grid-cols-2 gap-1">
                    <input
                      type="number"
                      min="0"
                      max="15"
                      value={staffPoolPct}
                      onChange={(e) => setStaffPoolPct(parseFloat(e.target.value) || 0)}
                      aria-label="Staff Pool Percent"
                      placeholder="Staff %"
                      className="cmd-input w-full h-9 text-xs text-center"
                    />
                    <input
                      type="number"
                      min="0"
                      max="15"
                      value={promoDropPct}
                      onChange={(e) => setPromoDropPct(parseFloat(e.target.value) || 0)}
                      aria-label="Promo Drop Percent"
                      placeholder="Promo %"
                      className="cmd-input w-full h-9 text-xs text-center"
                    />
                  </div>
                </div>
              </div>
              <div>
                <label className="text-xs text-[#9FB3C8] block mb-1">Payout Curve Preset</label>
                <select
                  value={payoutPreset}
                  onChange={(e) => setPayoutPreset(e.target.value)}
                  className="cmd-input w-full h-9 text-xs"
                >
                  {PAYOUT_CURVE_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>{p.label}</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2 pt-1 border-t border-[#1E3A5F]">
                <label className="flex items-center gap-2 text-xs text-white cursor-pointer">
                  <input
                    type="checkbox"
                    checked={dealerBonusEnabled}
                    onChange={(e) => setDealerBonusEnabled(e.target.checked)}
                  />
                  Dealer Bonus Add-On
                </label>
                <label className="flex items-center gap-2 text-xs text-white cursor-pointer">
                  <input
                    type="checkbox"
                    checked={shotClockEnabled}
                    onChange={(e) => setShotClockEnabled(e.target.checked)}
                  />
                  Table-Tablet Shot Clock
                </label>
                <label className="flex items-center gap-2 text-xs text-white cursor-pointer">
                  <input
                    type="checkbox"
                    checked={earlyBirdEnabled}
                    onChange={(e) => setEarlyBirdEnabled(e.target.checked)}
                  />
                  Early-Bird On-Time Bonus
                </label>
              </div>
              {dealerBonusEnabled && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-xs text-[#9FB3C8]">Bonus Cost ({currency})</label>
                    <input type="number" value={dealerBonusCost} onChange={(e) => setDealerBonusCost(parseInt(e.target.value, 10) || 0)} className="cmd-input w-full h-8 text-xs text-center" />
                  </div>
                  <div>
                    <label className="text-xs text-[#9FB3C8]">Bonus Chips</label>
                    <input type="number" step="500" value={dealerBonusChips} onChange={(e) => setDealerBonusChips(parseInt(e.target.value, 10) || 0)} className="cmd-input w-full h-8 text-xs text-center" />
                  </div>
                </div>
              )}
              {earlyBirdEnabled && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-xs text-[#9FB3C8]">Early-Bird Chips</label>
                    <input type="number" step="500" value={earlyBirdChips} onChange={(e) => setEarlyBirdChips(parseInt(e.target.value, 10) || 0)} className="cmd-input w-full h-8 text-xs text-center" />
                  </div>
                  <div>
                    <label className="text-xs text-[#9FB3C8]">Seated Before End Of Level</label>
                    <input type="number" min="1" max="4" value={earlyBirdCutoffLevel} onChange={(e) => setEarlyBirdCutoffLevel(parseInt(e.target.value, 10) || 1)} className="cmd-input w-full h-8 text-xs text-center" />
                  </div>
                </div>
              )}
              {shotClockEnabled && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-xs text-[#9FB3C8]">Table-Tablet Clock (Sec)</label>
                    <input type="number" min="15" max="60" value={shotClockSeconds} onChange={(e) => setShotClockSeconds(parseInt(e.target.value, 10) || 30)} className="cmd-input w-full h-8 text-xs text-center" />
                  </div>
                  <div>
                    <label className="text-xs text-[#9FB3C8]">Time Bank Chips</label>
                    <input type="number" min="0" max="12" value={timeBankChips} onChange={(e) => setTimeBankChips(parseInt(e.target.value, 10) || 0)} className="cmd-input w-full h-8 text-xs text-center" />
                  </div>
                </div>
              )}
              {tournamentType === 'satellite' && (
                <div className="grid grid-cols-2 gap-2 pt-1 border-t border-[#1E3A5F]">
                  <div>
                    <label className="text-xs text-[#9FB3C8]">Target Event Name</label>
                    <input type="text" value={targetEventName} onChange={(e) => setTargetEventName(e.target.value)} placeholder="e.g., Main Event Seat" className="cmd-input w-full h-8 text-xs" />
                  </div>
                  <div>
                    <label className="text-xs text-[#9FB3C8]">Milestone Chip Target (Optional)</label>
                    <input type="number" step="10000" value={milestoneChipTarget} onChange={(e) => setMilestoneChipTarget(e.target.value)} placeholder="e.g., 100000" className="cmd-input w-full h-8 text-xs text-center" />
                  </div>
                </div>
              )}
              {!isMultiDay && (
                <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#1E3A5F]">
                  <label className="text-xs text-[#9FB3C8]">Recurring Weekly Schedule</label>
                  <select
                    value={repeatWeeks}
                    onChange={(e) => setRepeatWeeks(parseInt(e.target.value, 10) || 1)}
                    className="cmd-input h-8 text-xs px-2 w-44"
                  >
                    <option value={1}>Single Event (1 Week)</option>
                    <option value={4}>Weekly × 4 Weeks</option>
                    <option value={8}>Weekly × 8 Weeks</option>
                    <option value={12}>Weekly × 12 Weeks</option>
                  </select>
                </div>
              )}
              {(() => {
                const pf = validateStructurePreflight({
                  blindStructure,
                  startingChips,
                  lateRegLevels,
                  gameVariant,
                  tournamentType,
                  bountyAmount: BOUNTY_TYPES.has(tournamentType) ? bountyAmount : 0,
                });
                if (pf.errors.length === 0) return null;
                return (
                  <p className="text-xs text-[#EF4444]">
                    Structure Preflight Error: {pf.errors[0].message}
                  </p>
                );
              })()}
              {economics.breakEvenEntries > 0 && (
                <p className="text-xs text-[#F2F7FF]">
                  Guarantee Break-Even: <strong>{economics.breakEvenEntries} Entries</strong> ({formatTournamentCurrency(economics.netPrizePerEntry, currency)} Net Prize / Entry)
                </p>
              )}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2 border-t border-[#1E3A5F]">
                <div>
                  <label className="text-[11px] text-[#9FB3C8]">FT Min Avg BB Rollback</label>
                  <input
                    type="number"
                    min="0"
                    max="60"
                    value={ftMinAvgBbRollback}
                    onChange={(e) => setFtMinAvgBbRollback(parseInt(e.target.value, 10) || 0)}
                    placeholder="0 (Off)"
                    className="cmd-input w-full h-8 text-xs text-center mt-0.5"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-[#9FB3C8]">Low-Stack Late-Reg Warn (BB)</label>
                  <input
                    type="number"
                    min="0"
                    max="40"
                    value={lowStackBbWarning}
                    onChange={(e) => setLowStackBbWarning(parseInt(e.target.value, 10) || 0)}
                    className="cmd-input w-full h-8 text-xs text-center mt-0.5"
                  />
                </div>
                <div className="flex items-end">
                  <label className="flex items-center gap-1.5 text-xs text-white cursor-pointer pb-1.5">
                    <input
                      type="checkbox"
                      checked={headsUpHalveMinutes}
                      onChange={(e) => setHeadsUpHalveMinutes(e.target.checked)}
                    />
                    Halve Level At Heads-Up
                  </label>
                </div>
              </div>
              {tournamentType === 'satellite' && (
                <div className="pt-1">
                  <label className="text-[11px] text-[#9FB3C8]">Target Event Seat Cost ({currency})</label>
                  <input
                    type="number"
                    min="0"
                    value={targetSeatCost}
                    onChange={(e) => setTargetSeatCost(e.target.value)}
                    placeholder="e.g., 1100"
                    className="cmd-input w-full h-8 text-xs text-center mt-0.5"
                  />
                </div>
              )}
              {tournamentType === 'mystery_bounty' && (
                <div className="flex items-center justify-between gap-2 pt-1">
                  <label className="text-xs text-[#9FB3C8]">Mystery Bounty Activation</label>
                  <select
                    value={mysteryActivationMode}
                    onChange={(e) => setMysteryActivationMode(e.target.value)}
                    className="cmd-input h-8 text-xs px-2 w-44"
                  >
                    <option value="itm">At In The Money (ITM)</option>
                    <option value="day2">At Day 2 Start</option>
                    <option value="immediate">From Level 1</option>
                  </select>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2 border-t border-[#1E3A5F]">
                <div>
                  <label className="text-[11px] text-[#9FB3C8]">Jurisdiction Compliance</label>
                  <select
                    value={jurisdictionPreset}
                    onChange={(e) => setJurisdictionPreset(e.target.value)}
                    className="cmd-input w-full h-8 text-xs px-2 mt-0.5"
                  >
                    <option value="">Standard TDA Rules</option>
                    {JURISDICTION_COMPLIANCE_PRESETS.map((jp) => (
                      <option key={jp.id} value={jp.id}>{jp.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[11px] text-[#9FB3C8]">Min Cash Hours Gate</label>
                  <input
                    type="number"
                    min="0"
                    max="200"
                    value={freerollMinCashHours}
                    onChange={(e) => setFreerollMinCashHours(parseInt(e.target.value, 10) || 0)}
                    placeholder="0 (Open)"
                    className="cmd-input w-full h-8 text-xs text-center mt-0.5"
                  />
                </div>
                <div className="flex items-end">
                  <label className="flex items-center gap-1.5 text-xs text-white cursor-pointer pb-1.5">
                    <input
                      type="checkbox"
                      checked={bubbleProtectionEnabled}
                      onChange={(e) => setBubbleProtectionEnabled(e.target.checked)}
                    />
                    Early-Bird Bubble Protection
                  </label>
                </div>
              </div>
              <div className="text-[11px] text-[#9FB3C8] flex flex-wrap gap-3 pt-1 border-t border-[#1E3A5F]">
                <span>Pro-Forma ({proForma.base.entries} Entries): <strong className="text-white">{formatTournamentCurrency(proForma.base.projectedNetHouseProfit, currency)} Net</strong></span>
                <span>Fee Revenue: <strong className="text-white">{formatTournamentCurrency(proForma.base.houseFeeRevenue, currency)}</strong></span>
                <span>Effective Rake: <strong className="text-white">{proForma.effectiveRakePct}%</strong></span>
              </div>
            </div>

            {/* Blind Structure Toggle */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowBlinds(!showBlinds)}
                  className="flex-1 min-w-[220px] p-3 bg-[#0D192E] rounded-lg flex items-center justify-between hover:bg-[#132240] transition-colors border border-[#1E3A5F]"
                >
                  <span className="text-sm font-medium text-white flex items-center gap-2">
                    <Layers className="w-4 h-4 text-[#F2F7FF]" />
                    Blind Structure ({structurePreview.playLevels} Levels - {structurePreview.isBba ? 'BBA' : 'Custom'})
                  </span>
                  <span className="text-xs text-[#F2F7FF]">{estimateDuration(blindStructure)}</span>
                </button>
                <button
                  type="button"
                  data-testid="step2-paste-blind-sheet-btn"
                  onClick={() => {
                    setShowBlinds(true);
                    setOpenPasteTool('paste');
                    setOpenPasteRequest((n) => n + 1);
                  }}
                  className="px-3 py-3 bg-[#1054AE]/25 hover:bg-[#1054AE]/40 border border-[#1054AE] rounded-lg text-xs font-bold text-[#F2F7FF] transition-colors flex items-center gap-1.5 whitespace-nowrap"
                >
                  <ClipboardPaste className="w-4 h-4" />
                  Paste Blind Sheet (15-Sec Import)
                </button>
              </div>
              {showBlinds && (
                <div className="mt-2 p-3 bg-[#0A1628] rounded-lg border border-[#1E3A5F]">
                  <BlindStructureEditor
                    structure={blindStructure}
                    onChange={setBlindStructure}
                    onImportMetadata={handleImportedSheetMetadata}
                    initialTool={openPasteTool}
                    openPasteRequest={openPasteRequest}
                    readOnly={false}
                    startingChips={startingChips}
                    lateRegLevels={lateRegLevels}
                    gameVariant={gameVariant}
                    dealerBonusChips={dealerBonusEnabled ? dealerBonusChips : 0}
                  />
                </div>
              )}
            </div>

            {/* Receipt Settings */}
            <div className="p-3 bg-[#0D192E] rounded-lg space-y-2">
              <p className="text-xs font-medium text-[#9FB3C8] uppercase tracking-wider mb-2">Registration Receipts</p>
              {[
                { label: 'Player Receipt', desc: 'Print Copy For The Player', value: printPlayerReceipt, setter: setPrintPlayerReceipt },
                { label: 'Dealer Receipt', desc: 'Print Copy For The Table Dealer', value: printDealerReceipt, setter: setPrintDealerReceipt },
                { label: 'Cashier Receipt', desc: 'Print Copy For The Cage', value: printCageReceipt, setter: setPrintCageReceipt },
              ].map((opt) => (
                <div key={opt.label} className="flex items-center justify-between py-1">
                  <div>
                    <p className="text-sm font-medium text-white">{opt.label}</p>
                    <p className="text-xs text-[#9FB3C8]">{opt.desc}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => opt.setter(!opt.value)}
                    className={`w-10 h-6 rounded-full transition-colors ${opt.value ? 'bg-[#0C55C0]' : 'bg-[#1E3A5F]'}`}
                  >
                    <div className={`w-4 h-4 bg-white rounded-full transition-transform ${opt.value ? 'translate-x-5' : 'translate-x-1'}`}></div>
                  </button>
                </div>
              ))}
            </div>

            {/* Multi-Day Event Toggle */}
            <div className="p-3 bg-[#0D192E] rounded-lg space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <CalendarDays className="w-4 h-4 text-[#F2F7FF]" />
                  <div>
                    <p className="text-sm font-medium text-white">Multi-Day Event</p>
                    <p className="text-xs text-[#9FB3C8]">Enable Flights And Bag-And-Tag</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsMultiDay(!isMultiDay)}
                  className={`w-10 h-6 rounded-full transition-colors ${isMultiDay ? 'bg-[#1054AE]' : 'bg-[#1E3A5F]'}`}
                >
                  <div className={`w-4 h-4 bg-white rounded-full transition-transform ${isMultiDay ? 'translate-x-5' : 'translate-x-1'}`}></div>
                </button>
              </div>
              {isMultiDay && (
                <div className="space-y-3 pt-2 border-t border-[#1E3A5F]">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs text-[#9FB3C8]">Total Days</label>
                      <div className="grid grid-cols-3 gap-1 mt-1">
                        {[2, 3, 4].map((d) => (
                          <button
                            key={d}
                            type="button"
                            onClick={() => setTotalDays(d)}
                            className={`h-8 rounded text-sm font-medium transition-colors ${totalDays === d
                              ? 'bg-[#1054AE] text-white font-semibold'
                              : 'bg-[#132240] text-white hover:bg-[#1E3A5F]'
                              }`}
                          >
                            {d} Days
                          </button>
                        ))}
                      </div>
                    </div>
                    <div>
                      <label className="text-xs text-[#9FB3C8]">Flight Label</label>
                      <input
                        type="text"
                        value={flightLabel}
                        onChange={(e) => setFlightLabel(e.target.value)}
                        placeholder="e.g., Day 1A"
                        className="cmd-input w-full h-8 text-sm mt-1"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs text-[#9FB3C8]">Bag &amp; Tag After Level</label>
                      <input
                        type="number"
                        min="1"
                        value={bagAndTagLevel}
                        onChange={(e) => setBagAndTagLevel(e.target.value)}
                        placeholder="e.g., 15"
                        className="cmd-input w-full h-9 text-sm mt-1"
                      />
                    </div>
                    <div>
                      <label className="text-xs text-[#9FB3C8]">Quick Flight Presets</label>
                      <div className="flex gap-1 flex-wrap mt-1">
                        {['Day 1A', 'Day 1B', 'Day 1C', 'Day 1D', 'Day 2'].map((fl) => (
                          <button
                            key={fl}
                            type="button"
                            onClick={() => setFlightLabel(fl)}
                            className={`px-2 py-1 rounded text-[11px] font-medium ${flightLabel === fl ? 'bg-[#1054AE] text-white' : 'bg-[#132240] text-[#A9BDD1] hover:bg-[#1E3A5F]'}`}
                          >
                            {fl}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div>
                    <label className="text-xs text-[#9FB3C8]">Day 2 Resume Time</label>
                    <input
                      type="datetime-local"
                      value={resumeTime}
                      onChange={(e) => setResumeTime(e.target.value)}
                      className="cmd-input w-full h-10 mt-1"
                    />
                  </div>
                  <div className="pt-2 border-t border-[#1E3A5F] space-y-2">
                    <label className="flex items-center gap-2 text-xs font-medium text-white cursor-pointer">
                      <input
                        type="checkbox"
                        checked={createFlightSeries}
                        onChange={(e) => setCreateFlightSeries(e.target.checked)}
                      />
                      Generate Linked Multi-Flight Series (Day 1 Flights + Day 2 Shell)
                    </label>
                    {createFlightSeries && (
                      <div className="flex flex-wrap gap-1.5">
                        {['Day 1A', 'Day 1B', 'Day 1C', 'Day 1D'].map((fl) => {
                          const active = selectedFlights.includes(fl);
                          return (
                            <button
                              key={fl}
                              type="button"
                              onClick={() => {
                                setSelectedFlights((prev) => (
                                  prev.includes(fl)
                                    ? (prev.length > 1 ? prev.filter((x) => x !== fl) : prev)
                                    : [...prev, fl]
                                ));
                              }}
                              className={`px-2.5 py-1 rounded text-xs font-medium ${active ? 'bg-[#1054AE] text-white' : 'bg-[#132240] text-[#9FB3C8]'}`}
                            >
                              {fl}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  <p className="text-xs text-[#F2F7FF]/80">
                    Players Are Notified When The Next Flight Resumes. Bag-And-Tag Chip Counts Are Managed From The Tournament Director Console.
                  </p>
                </div>
              )}
            </div>

            {/* Post to Club Page Toggle */}
            <div className="flex items-center justify-between p-3 bg-[#0D192E] rounded-lg">
              <div>
                <p className="text-sm font-medium text-white">Post To Club Page</p>
                <p className="text-xs text-[#9FB3C8]">List It On Smarter.Poker And Your Club Page Schedule</p>
              </div>
              <button
                type="button"
                onClick={() => setPostToClubPage(!postToClubPage)}
                className={`w-10 h-6 rounded-full transition-colors ${postToClubPage ? 'bg-[#1054AE]' : 'bg-[#1E3A5F]'}`}
              >
                <div className={`w-4 h-4 bg-white rounded-full transition-transform ${postToClubPage ? 'translate-x-5' : 'translate-x-1'}`}></div>
              </button>
            </div>

            {/* Submit */}
            <button
              type="submit"
              disabled={submitting || !name.trim() || !scheduledStart}
              className="w-full h-12 cmd-btn cmd-btn-primary flex items-center justify-center gap-2"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  Creating...
                </>
              ) : (
                <>
                  <Trophy className="w-5 h-5" />
                  Create Tournament
                </>
              )}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

export default memo(CreateTournamentModal);
