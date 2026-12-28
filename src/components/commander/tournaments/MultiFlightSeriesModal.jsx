/**
 * Multi-Flight Series Spawner Wizard Modal (P6-07)
 *
 * Calls POST /api/commander/tournaments/multi-flight
 * Atomically spawns linked Day 1 flights (Day 1A, Day 1B, Day 1C, Day 1D, etc.)
 * plus an optional Day 2 Finale parent shell sharing `schedule_group_id` and
 * `parent_tournament_id` without multiplying the series guarantee across flights.
 */
import { useState, useEffect } from 'react';
import {
  Layers,
  Plus,
  Trash2,
  Calendar,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  X,
} from 'lucide-react';
import { SatinDialog, SatinPanel, SatinButton, SatinChip } from '../shared/Satin';
import { SatinInput, SatinSelect } from '../shared/SatinForms';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';

const DEFAULT_BLIND_LADDER = [
  { level: 1, small_blind: 100, big_blind: 200, ante: 200, duration: 30 },
  { level: 2, small_blind: 200, big_blind: 400, ante: 400, duration: 30 },
  { level: 3, small_blind: 300, big_blind: 600, ante: 600, duration: 30 },
  { level: 4, small_blind: 400, big_blind: 800, ante: 800, duration: 30 },
  { is_break: true, duration: 15, label: 'Break' },
  { level: 5, small_blind: 500, big_blind: 1000, ante: 1000, duration: 30 },
  { level: 6, small_blind: 600, big_blind: 1200, ante: 1200, duration: 30 },
  { level: 7, small_blind: 800, big_blind: 1600, ante: 1600, duration: 30 },
  { level: 8, small_blind: 1000, big_blind: 2000, ante: 2000, duration: 30 },
];

const BAG_POLICY_OPTIONS = [
  { value: 'best_stack_forward', label: 'Best Stack Forward (Multi-Bag Bonus Eligible)' },
  { value: 'freezeout_per_flight', label: 'Single Qualification (Stop Playing Once Bagged)' },
  { value: 'end_of_level_14', label: 'Bag At End Of Scheduled Day 1 Level' },
  { value: 'play_to_itm_percent', label: 'Play Down To In-The-Money Field Percentage' },
];

const FORMAT_OPTIONS = [
  { value: 'reentry', label: 'Re-Entry' },
  { value: 'freezeout', label: 'Freezeout' },
  { value: 'bounty', label: 'Bounty' },
  { value: 'pko', label: 'Progressive Knockout (PKO)' },
  { value: 'mystery_bounty', label: 'Mystery Bounty' },
];

const VARIANT_OPTIONS = [
  { value: 'nlh', label: 'No-Limit Holdem (NLH)' },
  { value: 'plo', label: 'Pot-Limit Omaha (PLO)' },
  { value: 'plo5', label: '5-Card PLO' },
  { value: 'mixed', label: 'Mixed Game' },
];

function buildDefaultLocalStart(daysAhead, hour = 14) {
  const d = new Date(Date.now() + daysAhead * 86400000);
  d.setHours(hour, 0, 0, 0);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:00`;
}

const FLIGHT_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

export default function MultiFlightSeriesModal({
  open = false,
  onClose,
  venueId,
  onCreated,
}) {
  const [seriesName, setSeriesName] = useState('');
  const [tournamentType, setTournamentType] = useState('reentry');
  const [gameVariant, setGameVariant] = useState('nlh');
  const [buyinAmount, setBuyinAmount] = useState('400');
  const [buyinFee, setBuyinFee] = useState('60');
  const [bountyAmount, setBountyAmount] = useState('');
  const [startingChips, setStartingChips] = useState('30000');
  const [guaranteedPool, setGuaranteedPool] = useState('100000');
  const [lateRegLevels, setLateRegLevels] = useState('8');
  const [bagPolicy, setBagPolicy] = useState('best_stack_forward');
  const [bagTargetPercent, setBagTargetPercent] = useState('12.5');
  const [includeDay2, setIncludeDay2] = useState(true);
  const [day2Start, setDay2Start] = useState(() => buildDefaultLocalStart(4, 12));
  const [flights, setFlights] = useState(() => [
    { label: 'Day 1A', start: buildDefaultLocalStart(1, 14) },
    { label: 'Day 1B', start: buildDefaultLocalStart(2, 14) },
    { label: 'Day 1C', start: buildDefaultLocalStart(3, 14) },
  ]);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [createdSeries, setCreatedSeries] = useState(null);

  useEffect(() => {
    if (!open) return undefined;
    setErrorMsg('');
    setCreatedSeries(null);
    return undefined;
  }, [open]);

  if (!open) return null;

  const isBounty = ['bounty', 'pko', 'mystery_bounty'].includes(tournamentType);

  const handleAddFlight = () => {
    if (flights.length >= 8) return;
    const nextLetter = FLIGHT_LETTERS[flights.length] || String(flights.length + 1);
    setFlights((prev) => [
      ...prev,
      {
        label: `Day 1${nextLetter}`,
        start: buildDefaultLocalStart(prev.length + 1, 14),
      },
    ]);
  };

  const handleRemoveFlight = (index) => {
    if (flights.length <= 1) return;
    setFlights((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleUpdateFlight = (index, patch) => {
    setFlights((prev) => prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item)));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;
    const cleanName = seriesName.trim();
    if (!venueId || !cleanName) {
      setErrorMsg('Enter A Series Name Before Spawning Flights');
      return;
    }
    const buyinNum = Number(buyinAmount);
    const chipsNum = Number(startingChips);
    if (!Number.isFinite(buyinNum) || buyinNum < 0 || !Number.isFinite(chipsNum) || chipsNum <= 0) {
      setErrorMsg('Enter A Valid Non-Negative Buy-In And Positive Starting Chip Stack');
      return;
    }

    const validFlights = flights
      .map((f) => ({ label: String(f.label || '').trim(), start: String(f.start || '').trim() }))
      .filter((f) => f.label && f.start && Number.isFinite(Date.parse(f.start)));

    if (validFlights.length === 0) {
      setErrorMsg('Configure At Least One Day 1 Flight With A Valid Start Date And Time');
      return;
    }

    const flightStartsMap = {};
    for (const f of validFlights) {
      flightStartsMap[f.label] = new Date(f.start).toISOString();
    }

    const day2Iso = includeDay2 && day2Start && Number.isFinite(Date.parse(day2Start))
      ? new Date(day2Start).toISOString()
      : undefined;

    setSubmitting(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch('/api/commander/tournaments/multi-flight', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: Number(venueId),
          name: cleanName,
          tournament_type: tournamentType,
          game_variant: gameVariant,
          buyin_amount: buyinNum,
          buyin_fee: Math.max(0, Number(buyinFee) || 0),
          ...(isBounty && Number(bountyAmount) > 0 ? { bounty_amount: Number(bountyAmount) } : {}),
          starting_chips: chipsNum,
          guaranteed_pool: Number(guaranteedPool) > 0 ? Number(guaranteedPool) : null,
          late_registration_levels: Math.max(1, Number(lateRegLevels) || 8),
          scheduled_start: flightStartsMap[validFlights[0].label],
          ...(day2Iso ? { resume_time: day2Iso } : {}),
          total_days: includeDay2 ? 2 : 1,
          flights: validFlights.map((f) => f.label),
          flight_starts: flightStartsMap,
          include_day2: includeDay2,
          blind_structure: DEFAULT_BLIND_LADDER,
          settings: {
            bag_policy: bagPolicy,
            bag_target_percent: Number(bagTargetPercent) > 0 ? Number(bagTargetPercent) : 12.5,
          },
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Spawn Multi-Flight Series'));
        return;
      }
      const data = apiData(json);
      setCreatedSeries(data);
      if (typeof onCreated === 'function') {
        onCreated(data);
      }
    } catch {
      setErrorMsg('Network Error Spawning Multi-Flight Series');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SatinDialog
      id="tournaments-multi-flight-series-modal"
      open={open}
      disableEscape={submitting}
      onDismiss={submitting ? undefined : onClose}
      labelledBy="multi-flight-series-title"
      sheetClassName="w-full max-w-2xl max-h-[90dvh] overflow-y-auto p-5 space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="multi-flight-series-title" className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
            <Layers className="w-5 h-5 text-[#0C55C0]" aria-hidden="true" />
            Multi-Flight Series Spawner Wizard
          </h2>
          <p className="text-xs text-[#BDD0E2] mt-0.5">
            Spawn Linked Day 1A / 1B / 1C Flights And A Unified Day 2 Finale Shell Sharing One Guarantee Pool.
          </p>
        </div>
        <SatinButton
          variant="ghost"
          size="sm"
          disabled={submitting}
          onClick={onClose}
          aria-label="Close Multi-Flight Wizard"
          className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
        >
          <X className="w-5 h-5" aria-hidden="true" />
        </SatinButton>
      </div>

      {createdSeries ? (
        <div className="space-y-3 text-xs" data-testid="multi-flight-created-summary">
          <SatinPanel depth="inset" className="p-4 border border-[#1054AE] space-y-2">
            <div className="font-bold text-[#F2F7FF] flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
              Linked Multi-Flight Series Created ({asArray(createdSeries.flights).length} Day 1 Flights{createdSeries.day2 ? ' + Day 2 Finale' : ''})
            </div>
            <div className="text-[#BDD0E2]">
              Schedule Group ID: <code className="font-mono text-[#F2F7FF]">{createdSeries.schedule_group_id}</code>
            </div>
            <div className="space-y-1">
              {asArray(createdSeries.flights).map((fl) => (
                <div key={fl.id} className="text-[#F2F7FF] font-semibold">
                  {fl.name} ({fl.flight_label})
                </div>
              ))}
              {createdSeries.day2 && (
                <div className="text-[#F2F7FF] font-bold">
                  {createdSeries.day2.name} (Finale Shell)
                </div>
              )}
            </div>
          </SatinPanel>
          <div className="flex justify-end">
            <SatinButton
              variant="primary"
              size="sm"
              onClick={onClose}
              className="min-h-[44px] px-4 text-xs font-semibold"
            >
              Done
            </SatinButton>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
          {errorMsg && (
            <SatinPanel depth="inset" role="alert" className="p-3 border border-[#EF4444] text-[#F2F7FF] flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
              <span>{errorMsg}</span>
            </SatinPanel>
          )}

          <div className="space-y-1">
            <label htmlFor="mf-series-name" className="block font-semibold text-[#BDD0E2]">
              Series Event Name
            </label>
            <SatinInput
              id="mf-series-name"
              type="text"
              value={seriesName}
              onChange={(e) => setSeriesName(e.target.value)}
              placeholder="Weekend $100K Guaranteed Main Event"
              data-testid="multi-flight-name-input"
              className="w-full min-h-[44px] px-3 py-2 text-xs"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label htmlFor="mf-format" className="block font-semibold text-[#BDD0E2]">Format</label>
              <SatinSelect
                id="mf-format"
                value={tournamentType}
                onChange={(e) => setTournamentType(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 text-xs"
              >
                {FORMAT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </SatinSelect>
            </div>

            <div className="space-y-1">
              <label htmlFor="mf-variant" className="block font-semibold text-[#BDD0E2]">Game Variant</label>
              <SatinSelect
                id="mf-variant"
                value={gameVariant}
                onChange={(e) => setGameVariant(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 text-xs"
              >
                {VARIANT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </SatinSelect>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="space-y-1">
              <label htmlFor="mf-buyin" className="block font-semibold text-[#BDD0E2]">Buy-In ($)</label>
              <SatinInput
                id="mf-buyin"
                type="number"
                min="0"
                value={buyinAmount}
                onChange={(e) => setBuyinAmount(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 text-xs"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="mf-fee" className="block font-semibold text-[#BDD0E2]">House Fee ($)</label>
              <SatinInput
                id="mf-fee"
                type="number"
                min="0"
                value={buyinFee}
                onChange={(e) => setBuyinFee(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 text-xs"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="mf-chips" className="block font-semibold text-[#BDD0E2]">Starting Chips</label>
              <SatinInput
                id="mf-chips"
                type="number"
                min="100"
                step="500"
                value={startingChips}
                onChange={(e) => setStartingChips(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 text-xs"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="mf-gtd" className="block font-semibold text-[#BDD0E2]">Series Guarantee ($)</label>
              <SatinInput
                id="mf-gtd"
                type="number"
                min="0"
                value={guaranteedPool}
                onChange={(e) => setGuaranteedPool(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 text-xs"
              />
            </div>
          </div>

          {isBounty && (
            <div className="space-y-1">
              <label htmlFor="mf-bounty" className="block font-semibold text-[#BDD0E2]">Bounty Amount ($)</label>
              <SatinInput
                id="mf-bounty"
                type="number"
                min="0"
                value={bountyAmount}
                onChange={(e) => setBountyAmount(e.target.value)}
                placeholder="100"
                className="w-full min-h-[44px] px-3 py-2 text-xs"
              />
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="sm:col-span-2 space-y-1">
              <label htmlFor="mf-bag-policy" className="block font-semibold text-[#BDD0E2]">Bagging &amp; Qualification Policy</label>
              <SatinSelect
                id="mf-bag-policy"
                value={bagPolicy}
                onChange={(e) => setBagPolicy(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 text-xs"
              >
                {BAG_POLICY_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </SatinSelect>
            </div>

            <div className="space-y-1">
              <label htmlFor="mf-late-reg" className="block font-semibold text-[#BDD0E2]">Late-Reg Levels</label>
              <SatinInput
                id="mf-late-reg"
                type="number"
                min="1"
                max="30"
                value={lateRegLevels}
                onChange={(e) => setLateRegLevels(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 text-xs"
              />
            </div>
          </div>

          {bagPolicy === 'play_to_itm_percent' && (
            <div className="space-y-1">
              <label htmlFor="mf-bag-pct" className="block font-semibold text-[#BDD0E2]">Day 1 Survivor Bagging Percentage (%)</label>
              <SatinInput
                id="mf-bag-pct"
                type="number"
                min="1"
                max="50"
                step="0.5"
                value={bagTargetPercent}
                onChange={(e) => setBagTargetPercent(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 text-xs"
              />
            </div>
          )}

          <SatinPanel depth="inset" className="p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
                <Calendar className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
                Day 1 Flight Schedule ({flights.length} Flights)
              </span>
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={flights.length >= 8}
                onClick={handleAddFlight}
                className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                Add Flight
              </SatinButton>
            </div>

            <div className="space-y-2">
              {flights.map((fl, idx) => (
                <div key={`flight-${idx}`} className="flex flex-wrap items-center gap-2">
                  <SatinInput
                    type="text"
                    value={fl.label}
                    onChange={(e) => handleUpdateFlight(idx, { label: e.target.value })}
                    aria-label={`Flight ${idx + 1} Label`}
                    className="w-32 min-h-[44px] px-3 py-2 text-xs font-semibold"
                  />
                  <SatinInput
                    type="datetime-local"
                    value={fl.start}
                    onChange={(e) => handleUpdateFlight(idx, { start: e.target.value })}
                    aria-label={`Flight ${idx + 1} Start Time`}
                    className="flex-1 min-w-[200px] min-h-[44px] px-3 py-2 text-xs"
                  />
                  {flights.length > 1 && (
                    <SatinButton
                      variant="ghost"
                      size="sm"
                      onClick={() => handleRemoveFlight(idx)}
                      aria-label={`Remove ${fl.label}`}
                      className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
                    >
                      <Trash2 className="w-4 h-4 text-[#EF4444]" aria-hidden="true" />
                    </SatinButton>
                  )}
                </div>
              ))}
            </div>
          </SatinPanel>

          <SatinPanel depth="inset" className="p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-[#F2F7FF]">Day 2 Finale Shell</span>
              <div className="flex items-center gap-2">
                <SatinChip
                  selected={includeDay2}
                  onClick={() => setIncludeDay2(true)}
                  className="min-h-[44px] px-3 text-xs font-semibold"
                >
                  Spawn Day 2 Shell
                </SatinChip>
                <SatinChip
                  selected={!includeDay2}
                  onClick={() => setIncludeDay2(false)}
                  className="min-h-[44px] px-3 text-xs font-semibold"
                >
                  Day 1 Flights Only
                </SatinChip>
              </div>
            </div>
            {includeDay2 && (
              <div className="space-y-1">
                <label htmlFor="mf-day2-start" className="block font-semibold text-[#BDD0E2]">
                  Day 2 Finale Restart Date &amp; Time
                </label>
                <SatinInput
                  id="mf-day2-start"
                  type="datetime-local"
                  value={day2Start}
                  onChange={(e) => setDay2Start(e.target.value)}
                  className="w-full min-h-[44px] px-3 py-2 text-xs"
                />
              </div>
            )}
          </SatinPanel>

          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={submitting}
              onClick={onClose}
              className="min-h-[44px] px-4 text-xs font-semibold"
            >
              Cancel
            </SatinButton>
            <SatinButton
              type="submit"
              variant="primary"
              size="sm"
              disabled={submitting}
              data-testid="multi-flight-submit-btn"
              className="min-h-[44px] px-4 text-xs font-bold flex items-center gap-1.5"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Layers className="w-4 h-4" aria-hidden="true" />}
              Spawn Linked Series
            </SatinButton>
          </div>
        </form>
      )}
    </SatinDialog>
  );
}
