/**
 * CreateTournamentModal — Enhanced with 12 Pre-Selected BBA Templates + Full Configuration
 * Step 1: Filter & Choose Template or Start From Scratch
 * Step 2: Customize Tournament Details, Blind Structure Analytics, Multi-Day Flights & Receipts
 * UI: #SMARTERDESIGN dark industrial gaming theme, Title Case labels, zero emoji, Inter font
 */
import { memo, useState, useEffect, useMemo } from 'react';
import {
  X, Trophy, Loader2,
  ChevronLeft, Zap, Crown, Target, RefreshCw, Rocket, Crosshair,
  Gift, Flame, Award, Check, Settings, Layers, CalendarDays
} from 'lucide-react';
import BlindStructureEditor from '../tournaments/BlindStructureEditor';
import {
  TOURNAMENT_TEMPLATES,
  TEMPLATE_CATEGORIES,
  TOURNAMENT_TYPES,
  formatBuyin,
  formatChips,
  estimateDuration,
  analyzeBlindStructure,
} from '../tournaments/tournamentTemplates';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { toDateTimeLocalValue } from '../../../lib/commander/businessDate';
import { commanderFetch } from '../../../lib/commander/commanderFetch';

const ICON_MAP = { Trophy, Zap, Crown, Target, RefreshCw, Rocket, Crosshair, Gift, Flame, Layers, Award };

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
  const [templateCategory, setTemplateCategory] = useState('all');

  // Form state
  const [name, setName] = useState('');
  const [tournamentType, setTournamentType] = useState('freezeout');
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
  const [resumeTime, setResumeTime] = useState('');

  // Club Page sync
  const [postToClubPage, setPostToClubPage] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);

  const filteredTemplates = useMemo(() => {
    if (templateCategory === 'all') return TOURNAMENT_TEMPLATES;
    return TOURNAMENT_TEMPLATES.filter((t) => t.category === templateCategory);
  }, [templateCategory]);

  const structurePreview = useMemo(
    () => analyzeBlindStructure(blindStructure, startingChips, lateRegLevels),
    [blindStructure, startingChips, lateRegLevels]
  );

  // Set default scheduled start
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
    setStep(2);
  }

  function startFromScratch() {
    setSelectedTemplate(null);
    setName('');
    setTournamentType('freezeout');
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
    setStep(2);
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
        resume_time: isMultiDay && resumeTime ? new Date(resumeTime).toISOString() : null,
        settings: {
          ante_type: structurePreview.isBba ? 'big_blind_ante' : 'classic',
          template_id: selectedTemplate?.id || null,
          receipts: {
            player: printPlayerReceipt,
            dealer: printDealerReceipt,
            cage: printCageReceipt
          }
        },
      };

      const res = await commanderFetch('/api/commander/tournaments', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      const data = await res.json().catch(() => null);

      if (!res.ok || !data?.success) {
        setError(extractError(data, `Failed To Create Tournament (${res.status})`));
        return;
      }

      const payloadData = apiData(data);
      const createdTournament = isPlainObject(payloadData.tournament) ? payloadData.tournament : payloadData;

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
    setTemplateCategory('all');
    setName('');
    setTournamentType('freezeout');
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
    setResumeTime('');
    setPrintPlayerReceipt(true);
    setPrintDealerReceipt(true);
    setPrintCageReceipt(true);
    setError(null);
    setShowBlinds(false);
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
            <div className="w-10 h-10 bg-[#22D3EE] rounded-lg flex items-center justify-center">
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
            {/* Start from Scratch */}
            <button
              type="button"
              onClick={startFromScratch}
              className="w-full p-3 bg-[#0D192E] hover:bg-[#132240] border border-[#1E3A5F] rounded-lg transition-colors flex items-center gap-3 text-left"
            >
              <div className="w-10 h-10 bg-[#1E3A5F] rounded-lg flex items-center justify-center">
                <Settings className="w-5 h-5 text-[#A9BDD1]" />
              </div>
              <div>
                <p className="text-sm font-medium text-white">Start From Scratch</p>
                <p className="text-xs text-[#9FB3C8]">Build A Custom Tournament With 20-Level BBA Defaults</p>
              </div>
            </button>

            {/* Category Filter Pills */}
            <div className="flex items-center gap-1.5 flex-wrap pt-1">
              {TEMPLATE_CATEGORIES.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setTemplateCategory(cat.id)}
                  className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${templateCategory === cat.id
                    ? 'bg-[#22D3EE] text-[#081322]'
                    : 'bg-[#0D192E] text-[#A9BDD1] border border-[#1E3A5F] hover:border-[#22D3EE]'
                    }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>

            {/* Template Cards */}
            <div className="space-y-2">
              {filteredTemplates.map((template) => {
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
                    className="w-full p-3 bg-[#0D192E] hover:bg-[#132240] border border-[#1E3A5F] hover:border-[#22D3EE]/60 rounded-lg transition-colors flex items-center gap-3 text-left"
                  >
                    <div
                      className="w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0"
                      style={{ backgroundColor: `${template.color}20` }}
                    >
                      <IconComponent className="w-5 h-5" style={{ color: template.color }} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="text-sm font-semibold text-white">{template.name}</p>
                        <span className="px-1.5 py-0.5 rounded bg-[#22D3EE]/15 text-[#22D3EE] text-[10px] font-semibold">
                          {info.startingBB} BB
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-[#10B981]/15 text-[#10B981] text-[10px] font-semibold">
                          BBA
                        </span>
                        {template.is_multi_day && (
                          <span className="px-1.5 py-0.5 rounded bg-[#5AA9FF]/15 text-[#86DAFF] text-[10px] font-semibold">
                            Multi-Day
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
                  <Check className="w-3.5 h-3.5 text-[#10B981]" />
                  <span>Template: <strong className="text-white">{selectedTemplate.name}</strong></span>
                </div>
                <span className="text-[#22D3EE] font-medium">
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
                      ? 'bg-[#22D3EE] text-[#081322] font-semibold'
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
                      ? 'bg-[#22D3EE] text-[#081322] font-semibold'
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
              <div className="flex gap-1.5 flex-wrap">
                {[10000, 15000, 20000, 25000, 30000, 40000, 50000].map((chips) => (
                  <button
                    key={chips}
                    type="button"
                    onClick={() => setStartingChips(chips)}
                    className={`flex-1 min-w-[52px] h-9 rounded-lg text-xs font-medium transition-colors ${startingChips === chips
                      ? 'bg-[#22D3EE] text-[#081322] font-semibold'
                      : 'bg-[#0D192E] text-white hover:bg-[#132240]'
                      }`}
                  >
                    {formatChips(chips)}
                  </button>
                ))}
              </div>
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
                <div className="grid grid-cols-4 gap-2">
                  {[25, 50, 100, 200].map((b) => (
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
                {tournamentType === 'pko' && (
                  <p className="text-xs text-[#86DAFF] mt-2">
                    Progressive KO: Eliminating A Player Awards Half Their Bounty In Cash And Adds The Other Half To Your Own Bounty.
                  </p>
                )}
                {tournamentType === 'mystery_bounty' && (
                  <p className="text-xs text-[#86DAFF] mt-2">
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
                    className={`w-10 h-6 rounded-full transition-colors ${allowsRebuys ? 'bg-[#10B981]' : 'bg-[#1E3A5F]'}`}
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
                    className={`w-10 h-6 rounded-full transition-colors ${allowsAddon ? 'bg-[#5AA9FF]' : 'bg-[#1E3A5F]'}`}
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
                      ? 'bg-[#22D3EE] text-[#081322] font-semibold'
                      : 'bg-[#0D192E] text-white hover:bg-[#132240]'
                      }`}
                  >
                    {lvl}
                  </button>
                ))}
              </div>
            </div>

            {/* Blind Structure Toggle */}
            <div>
              <button
                type="button"
                onClick={() => setShowBlinds(!showBlinds)}
                className="w-full p-3 bg-[#0D192E] rounded-lg flex items-center justify-between hover:bg-[#132240] transition-colors border border-[#1E3A5F]"
              >
                <span className="text-sm font-medium text-white flex items-center gap-2">
                  <Layers className="w-4 h-4 text-[#22D3EE]" />
                  Blind Structure ({structurePreview.playLevels} Levels • {structurePreview.isBba ? 'BBA' : 'Custom'})
                </span>
                <span className="text-xs text-[#22D3EE]">{estimateDuration(blindStructure)}</span>
              </button>
              {showBlinds && (
                <div className="mt-2 p-3 bg-[#0A1628] rounded-lg border border-[#1E3A5F]">
                  <BlindStructureEditor
                    structure={blindStructure}
                    onChange={setBlindStructure}
                    readOnly={false}
                    startingChips={startingChips}
                    lateRegLevels={lateRegLevels}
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
                    className={`w-10 h-6 rounded-full transition-colors ${opt.value ? 'bg-[#10B981]' : 'bg-[#1E3A5F]'}`}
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
                  <CalendarDays className="w-4 h-4 text-[#22D3EE]" />
                  <div>
                    <p className="text-sm font-medium text-white">Multi-Day Event</p>
                    <p className="text-xs text-[#9FB3C8]">Enable Flights And Bag-And-Tag</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsMultiDay(!isMultiDay)}
                  className={`w-10 h-6 rounded-full transition-colors ${isMultiDay ? 'bg-[#22D3EE]' : 'bg-[#1E3A5F]'}`}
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
                              ? 'bg-[#22D3EE] text-[#081322] font-semibold'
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
                  <div>
                    <label className="text-xs text-[#9FB3C8]">Day 2 Resume Time</label>
                    <input
                      type="datetime-local"
                      value={resumeTime}
                      onChange={(e) => setResumeTime(e.target.value)}
                      className="cmd-input w-full h-10 mt-1"
                    />
                  </div>
                  <p className="text-xs text-[#22D3EE]/80">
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
                className={`w-10 h-6 rounded-full transition-colors ${postToClubPage ? 'bg-[#22D3EE]' : 'bg-[#1E3A5F]'}`}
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
