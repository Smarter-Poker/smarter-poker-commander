/**
 * Live Comp Rate & Happy Hour Payout Preview Calculator (Phase 4 Item #6)
 *
 * Uses the authoritative server math in src/lib/commander/compRateRules.js and
 * src/lib/commander/compRateEarning.js (zero duplicated rate math) so managers
 * can test any Game / Stakes / Hours / Day Type / VIP Tier combination and
 * inspect the exact audit reason and Auto Rake-Back floor behavior before saving.
 */
import { useMemo, useState } from 'react';
import { Calculator, Sparkles, ShieldCheck, ChevronDown, ChevronUp } from 'lucide-react';
import {
  hourlyRateComp,
  isInHappyHourWindow,
  normalizeHappyHourWindows,
  parseTimeHHMM,
  pickRate,
  sessionRateComp,
} from '../../../lib/commander/compRateRules';
import { chooseSeatAward } from '../../../lib/commander/compRateEarning';
import { DEFAULT_TIME_ZONE, zonedTimeToDate } from '../../../lib/commander/businessDate';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';

const REF_DAY_KEYS = Object.freeze([
  '2026-06-07', // Sun (0)
  '2026-06-08', // Mon (1)
  '2026-06-09', // Tue (2)
  '2026-06-10', // Wed (3)
  '2026-06-11', // Thu (4)
  '2026-06-12', // Fri (5)
  '2026-06-13', // Sat (6)
]);

export const SIMULATOR_GAMES = Object.freeze(['NLH', 'PLO', 'PLO5', 'Mixed', 'Stud']);
export const SIMULATOR_STAKES = Object.freeze(['1/2', '1/3', '2/5', '5/10']);
export const SIMULATOR_DAY_TYPES = Object.freeze([
  { key: 'weekday', label: 'Weekday' },
  { key: 'weekend', label: 'Weekend' },
  { key: 'happy_hour', label: 'Happy Hour' },
]);

const round2 = (n) => Math.round(n * 100) / 100;

function pickSampleWindowStart({ dayType, matchedRates, minutes, timeZone }) {
  const tz = timeZone || DEFAULT_TIME_ZONE;
  const windows = [];
  for (const r of matchedRates) {
    if (!r) continue;
    windows.push(...normalizeHappyHourWindows(r));
  }

  if (dayType === 'happy_hour') {
    if (windows.length > 0) {
      const w = windows[0];
      const dayKey = REF_DAY_KEYS[w.days[0]] || REF_DAY_KEYS[3];
      const sp = parseTimeHHMM(w.start_time) || { hour: 15, minute: 0 };
      const startedAt = zonedTimeToDate(dayKey, tz, sp.hour, sp.minute) || new Date('2026-06-10T20:00:00Z');
      return {
        startedAt,
        endedAt: new Date(startedAt.getTime() + minutes * 60000),
        happyHourConfigured: true,
      };
    }
    const fallback = zonedTimeToDate(REF_DAY_KEYS[3], tz, 15, 0) || new Date('2026-06-10T20:00:00Z');
    return {
      startedAt: fallback,
      endedAt: new Date(fallback.getTime() + minutes * 60000),
      happyHourConfigured: false,
    };
  }

  const candidateDays = dayType === 'weekend' ? [6, 0] : [3, 2, 4, 1, 5];
  const candidateHours = [10, 14, 8, 20, 6, 22, 1];
  for (const dow of candidateDays) {
    const dayKey = REF_DAY_KEYS[dow];
    for (const h of candidateHours) {
      const start = zonedTimeToDate(dayKey, tz, h, 0);
      if (!start) continue;
      const end = new Date(start.getTime() + minutes * 60000);
      const overlaps = matchedRates.some((r) => (
        r && isInHappyHourWindow(r, { startedAt: start, endedAt: end, minutes, timeZone: tz })
      ));
      if (!overlaps) {
        return { startedAt: start, endedAt: end, happyHourConfigured: windows.length > 0 };
      }
    }
  }

  const fallbackDay = dayType === 'weekend' ? REF_DAY_KEYS[6] : REF_DAY_KEYS[3];
  const fallback = zonedTimeToDate(fallbackDay, tz, 10, 0) || new Date('2026-06-10T15:00:00Z');
  return {
    startedAt: fallback,
    endedAt: new Date(fallback.getTime() + minutes * 60000),
    happyHourConfigured: windows.length > 0,
  };
}

/**
 * Pure simulation wrapper around compRateRules.js + compRateEarning.js.
 * Returns exact server-parity amounts, effective hourly rate, Auto Rake-Back
 * floor status, and audit log reason string.
 */
export function simulateCompPayout({
  rates = [],
  autoCompRate = 0,
  gameType = 'NLH',
  stakes = '1/2',
  hours = 3,
  dayType = 'weekday',
  vipTier = 'standard',
  timeZone = DEFAULT_TIME_ZONE,
} = {}) {
  const safeHours = Math.min(12, Math.max(0.5, Number.isFinite(Number(hours)) && Number(hours) > 0 ? Number(hours) : 1));
  const minutes = Math.round(safeHours * 60);
  const safeAuto = Number.isFinite(Number(autoCompRate)) && Number(autoCompRate) > 0 ? Number(autoCompRate) : 0;
  const list = Array.isArray(rates) ? rates : [];

  const matchedHourly = pickRate(list, 'hourly', { gameType, stakes, hours: safeHours });
  const matchedSession = pickRate(list, 'session', { gameType, stakes, hours: safeHours });
  const { startedAt, endedAt, happyHourConfigured } = pickSampleWindowStart({
    dayType,
    matchedRates: [matchedHourly, matchedSession].filter(Boolean),
    minutes,
    timeZone,
  });

  const ctx = {
    minutes,
    gameType,
    stakes,
    startedAt,
    endedAt,
    timeZone: timeZone || DEFAULT_TIME_ZONE,
    memberTier: vipTier === 'vip' ? 'vip' : 'standard',
  };

  const hourly = hourlyRateComp(list, ctx);
  const session = sessionRateComp(list, ctx);
  const seatAward = chooseSeatAward({ error: null, hourly }, safeAuto, minutes);

  const floorApplied = Boolean(safeAuto > 0 && seatAward.hourlyRate === null && seatAward.amount > 0);
  const sessionAmount = session ? Number(session.amount || 0) : 0;
  const totalEarned = round2(Number(seatAward.amount || 0) + sessionAmount);
  const effectiveHourlyRate = safeHours > 0 ? round2(totalEarned / safeHours) : 0;

  let auditReason = 'No Matching Rate Or Auto Rake-Back Configured';
  if (seatAward.hourlyRate) {
    auditReason = seatAward.hourlyRate.reason;
  } else if (floorApplied) {
    auditReason = `Auto Rake-Back: ${round2(safeHours)} Hr × $${safeAuto.toFixed(2)}/hr`;
  }
  if (session && sessionAmount > 0) {
    auditReason = seatAward.amount > 0 ? `${auditReason} + ${session.reason}` : session.reason;
  }

  return {
    hours: round2(safeHours),
    minutes,
    totalEarned,
    effectiveHourlyRate,
    hourlyAmount: Number(seatAward.amount || 0),
    sessionAmount,
    matchedRate: seatAward.hourlyRate?.rate || null,
    matchedSessionRate: session?.rate || null,
    multiplier: seatAward.hourlyRate?.multiplier || session?.multiplier || { value: 1, label: dayType === 'weekend' ? 'Weekend' : 'Weekday' },
    floorApplied,
    happyHourConfigured,
    auditReason,
  };
}

export default function CompRateSimulatorPanel({
  rates = [],
  autoCompRate = 0,
  timeZone = DEFAULT_TIME_ZONE,
  defaultOpen = false,
}) {
  const [open, setOpen] = useState(Boolean(defaultOpen));
  const [gameType, setGameType] = useState('NLH');
  const [stakes, setStakes] = useState('1/2');
  const [hoursInput, setHoursInput] = useState('3');
  const [dayType, setDayType] = useState('weekday');
  const [vipTier, setVipTier] = useState('standard');

  const parsedHours = useMemo(() => {
    const n = parseFloat(hoursInput);
    if (!Number.isFinite(n)) return 3;
    return Math.min(12, Math.max(0.5, n));
  }, [hoursInput]);

  const preview = useMemo(() => simulateCompPayout({
    rates,
    autoCompRate,
    gameType,
    stakes,
    hours: parsedHours,
    dayType,
    vipTier,
    timeZone,
  }), [rates, autoCompRate, gameType, stakes, parsedHours, dayType, vipTier, timeZone]);

  return (
    <SatinPanel className="rounded-xl p-4 space-y-4" data-testid="comp-rate-simulator">
      <SatinButton
        variant="ghost"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        data-testid="comp-rate-simulator-toggle"
        className="w-full min-h-[44px] px-1 py-1 flex items-center justify-between gap-2.5 text-left"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-[#1054AE]/15 flex items-center justify-center shrink-0">
            <Calculator className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-white">Comp Rate &amp; Happy Hour Payout Simulator</h3>
            <p className="text-xs text-[#BDD0E2]">
              Preview Live Server Comp Earnings And Audit Reason Before Saving Rates
            </p>
          </div>
        </div>
        {open ? (
          <ChevronUp className="w-5 h-5 text-[#BDD0E2] shrink-0" aria-hidden="true" />
        ) : (
          <ChevronDown className="w-5 h-5 text-[#BDD0E2] shrink-0" aria-hidden="true" />
        )}
      </SatinButton>

      {open && (
      <>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <p className="text-xs text-[#BDD0E2] font-semibold mb-1.5">Game Type</p>
          <div className="flex flex-wrap gap-1.5">
            {SIMULATOR_GAMES.map((g) => (
              <SatinChip
                key={g}
                selected={gameType === g}
                onClick={() => setGameType(g)}
                className="min-h-[44px] px-3 text-xs font-semibold"
              >
                {g}
              </SatinChip>
            ))}
          </div>
        </div>

        <div>
          <p className="text-xs text-[#BDD0E2] font-semibold mb-1.5">Stakes</p>
          <div className="flex flex-wrap gap-1.5">
            {SIMULATOR_STAKES.map((s) => (
              <SatinChip
                key={s}
                selected={stakes === s}
                onClick={() => setStakes(s)}
                className="min-h-[44px] px-3 text-xs font-semibold"
              >
                {s}
              </SatinChip>
            ))}
            <input
              type="text"
              aria-label="Custom Stakes"
              value={stakes}
              onChange={(e) => setStakes(e.target.value)}
              placeholder="2/5"
              className="w-20 min-h-[44px] px-2.5 py-1.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-xs font-mono"
            />
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label htmlFor="sim-hours-input" className="text-xs text-[#BDD0E2] font-semibold block mb-1.5">
            Hours Played (0.5 - 12h)
          </label>
          <input
            id="sim-hours-input"
            type="number"
            min="0.5"
            max="12"
            step="0.5"
            value={hoursInput}
            onChange={(e) => setHoursInput(e.target.value)}
            className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm font-mono"
          />
        </div>

        <div>
          <p className="text-xs text-[#BDD0E2] font-semibold mb-1.5">Day Type</p>
          <div className="flex flex-wrap gap-1.5">
            {SIMULATOR_DAY_TYPES.map((opt) => (
              <SatinChip
                key={opt.key}
                selected={dayType === opt.key}
                onClick={() => setDayType(opt.key)}
                className="min-h-[44px] px-2.5 text-xs font-semibold"
              >
                {opt.label}
              </SatinChip>
            ))}
          </div>
        </div>

        <div>
          <p className="text-xs text-[#BDD0E2] font-semibold mb-1.5">VIP Tier</p>
          <div className="flex gap-1.5">
            <SatinChip
              selected={vipTier === 'standard'}
              onClick={() => setVipTier('standard')}
              className="flex-1 min-h-[44px] justify-center text-xs font-semibold"
            >
              Standard
            </SatinChip>
            <SatinChip
              selected={vipTier === 'vip'}
              onClick={() => setVipTier('vip')}
              className="flex-1 min-h-[44px] justify-center text-xs font-semibold"
            >
              VIP
            </SatinChip>
          </div>
        </div>
      </div>

      <SatinPanel depth="inset" className="rounded-xl p-3.5 space-y-2.5">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div>
            <p className="text-xs text-[#93A9C0]">Effective Hourly Rate</p>
            <p className="text-xl font-bold text-[#F2F7FF] font-mono" data-testid="comp-simulator-hourly">
              ${preview.effectiveHourlyRate.toFixed(2)}/hr
            </p>
          </div>
          <div>
            <p className="text-xs text-[#93A9C0]">Total Comp Earned ({preview.hours}h)</p>
            <p className="text-xl font-bold text-[#F2F7FF] font-mono" data-testid="comp-simulator-total">
              ${preview.totalEarned.toFixed(2)}
            </p>
          </div>
          <div>
            <p className="text-xs text-[#93A9C0]">Applied Multiplier</p>
            <p className="text-base font-bold text-[#F2F7FF]" data-testid="comp-simulator-multiplier">
              {preview.multiplier.value}x ({preview.multiplier.label})
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          {preview.floorApplied ? (
            <span
              data-testid="comp-simulator-floor-badge"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#1054AE]/20 border border-[#1054AE]/45 text-xs font-semibold text-[#F2F7FF]"
            >
              <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
              Auto Rake-Back Floor Applied (${Number(autoCompRate || 0).toFixed(2)}/hr)
            </span>
          ) : preview.matchedRate ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF]">
              <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              Matched Rule: {preview.matchedRate.name}
            </span>
          ) : null}

          {dayType === 'happy_hour' && !preview.happyHourConfigured && (
            <span className="text-xs text-[#FCA5A5] font-medium">
              No Happy Hour Schedule Window Configured On Matching Rates
            </span>
          )}
        </div>

        <div className="pt-2 border-t border-[#445E77]/60">
          <p className="text-xs text-[#93A9C0] font-semibold">Audit Log Reason Preview</p>
          <p className="text-[13px] text-[#F2F7FF] font-mono mt-0.5 break-words" data-testid="comp-simulator-reason">
            {preview.auditReason}
          </p>
        </div>
      </SatinPanel>
      </>
      )}
    </SatinPanel>
  );
}
