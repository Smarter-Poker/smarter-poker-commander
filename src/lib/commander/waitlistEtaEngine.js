/**
 * Empirical Waitlist Seat-Turnover & Confidence-Interval ETA Engine (Phase 3 - Item #6)
 *
 * Computes rolling seat-turnover rate (seats vacated per active table per hour)
 * from completed `commander_table_sessions` filtered by `(game_type, stakes)`
 * with Bayesian shrinkage toward equilibrium baseline priors when empirical
 * sample `< 8` sessions:
 *   - `1.35` seats/table/hour for NLH
 *   - `1.10` seats/table/hour for PLO / Mixed variants
 *
 * Prior Anchor Law:
 *   1. Zero-record prior is anchored to the equilibrium room turnover baseline
 *      (1.35 NLH, 1.10 PLO/Mixed), never an unanchored guess.
 *   2. Empirical room samples move the estimate proportionally via linear
 *      Bayesian shrinkage (`weight = min(1, sample_size / 8)`).
 *   3. Once `sample_size >= 8`, the venue's own rolling empirical turnover
 *      governs (clamped within realistic physical bounds `[0.35, 8.0]`).
 *
 * Rule 0: Zero U+2014 em-dashes anywhere.
 */
import { formatWaitlistEtaLabel } from '@smarter-poker/commander-shared/lib/commander/playerApiContracts';

export const EQUILIBRIUM_TURNOVER_PER_TABLE_HOUR = Object.freeze({
  NLH: 1.35,
  PLO: 1.10,
  MIXED: 1.10,
});

export const SHRINKAGE_SAMPLE_THRESHOLD = 8;
const DEFAULT_ACTIVE_SEATS_PER_TABLE = 8;
const MIN_TURNOVER_PER_TABLE_HOUR = 0.35;
const MAX_TURNOVER_PER_TABLE_HOUR = 8.0;

/**
 * @param {unknown} rawGameType
 * @returns {'NLH' | 'PLO' | 'MIXED'}
 */
export function normalizeEtaGameType(rawGameType) {
  const clean = String(rawGameType || 'NLH').trim().toUpperCase();
  if (!clean) return 'NLH';
  if (
    clean.includes('PLO')
    || clean.includes('OMAHA')
    || clean.includes('BIGO')
    || clean.includes('BIG O')
  ) {
    return 'PLO';
  }
  if (
    clean.includes('MIX')
    || clean.includes('HORSE')
    || clean.includes('H.O.R.S.E')
    || clean.includes('STUD')
    || clean.includes('RAZZ')
    || clean.includes('2-7')
    || clean.includes('BADUGI')
  ) {
    return 'MIXED';
  }
  return 'NLH';
}

/** @param {unknown} rawStakes */
export function normalizeEtaStakes(rawStakes) {
  return String(rawStakes || '')
    .trim()
    .toLowerCase()
    .replace(/\$/g, '')
    .replace(/\s+/g, '');
}

/** @param {string} [gameType] */
export function resolveBaselineTurnoverPerTableHour(gameType = 'NLH') {
  const category = normalizeEtaGameType(gameType);
  return EQUILIBRIUM_TURNOVER_PER_TABLE_HOUR[category] || EQUILIBRIUM_TURNOVER_PER_TABLE_HOUR.NLH;
}

/**
 * @param {any} session
 * @returns {number | null}
 */
function extractSessionDurationMinutes(session) {
  if (!session || typeof session !== 'object') return null;
  const direct = Number(session.duration_minutes);
  if (Number.isFinite(direct) && direct >= 5 && direct <= 1440) {
    return direct;
  }
  const startMs = session.started_at ? Date.parse(session.started_at) : NaN;
  const endMs = session.ended_at ? Date.parse(session.ended_at) : NaN;
  if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
    const mins = (endMs - startMs) / 60000;
    if (mins >= 5 && mins <= 1440) return mins;
  }
  return null;
}

/**
 * @param {any} session
 * @param {'NLH' | 'PLO' | 'MIXED'} targetCategory
 * @param {string} targetStakes
 */
function matchesGameAndStakes(session, targetCategory, targetStakes) {
  if (!session || typeof session !== 'object') return false;
  if (session.game_type) {
    if (normalizeEtaGameType(session.game_type) !== targetCategory) return false;
  }
  if (targetStakes && session.stakes) {
    if (normalizeEtaStakes(session.stakes) !== targetStakes) return false;
  }
  return true;
}

/**
 * Compute empirical + Bayesian-shrunk seat turnover per active table per hour.
 * @param {{
 *   completedSessions?: Array<Record<string, any>>,
 *   gameType?: string,
 *   stakes?: string,
 *   activeTableCount?: number,
 *   observationWindowHours?: number | null,
 *   seatsPerTable?: number
 * }} [params]
 */
export function computeSeatTurnoverEstimate({
  completedSessions = [],
  gameType = 'NLH',
  stakes = '',
  activeTableCount = 1,
  observationWindowHours = null,
  seatsPerTable = DEFAULT_ACTIVE_SEATS_PER_TABLE,
} = {}) {
  const baseline = resolveBaselineTurnoverPerTableHour(gameType);
  const targetCategory = normalizeEtaGameType(gameType);
  const targetStakes = normalizeEtaStakes(stakes);
  const safeList = Array.isArray(completedSessions) ? completedSessions : [];

  const matched = safeList.filter((s) => {
    if (!matchesGameAndStakes(s, targetCategory, targetStakes)) return false;
    const status = String(s?.status || 'completed').toLowerCase();
    if (status === 'active' || status === 'running' || status === 'cancelled' || status === 'voided') {
      return Boolean(s?.ended_at);
    }
    return true;
  });

  const sampleSize = matched.length;
  if (sampleSize === 0) {
    return {
      sample_size: 0,
      baseline_turnover_per_table_hour: baseline,
      empirical_turnover_per_table_hour: null,
      turnover_per_table_hour: baseline,
      shrinkage_weight: 0,
      confidence: 'baseline_prior',
    };
  }

  let empiricalRate = baseline;
  /** @type {number[]} */
  const validDurations = [];
  for (const s of matched) {
    const dur = extractSessionDurationMinutes(s);
    if (dur !== null && Number.isFinite(dur) && dur > 0) {
      validDurations.push(dur);
    }
  }

  const explicitWindowHrs = Number(observationWindowHours);
  if (Number.isFinite(explicitWindowHrs) && explicitWindowHrs > 0 && validDurations.length === 0) {
    const tables = Math.max(1, Number(activeTableCount) || 1);
    empiricalRate = sampleSize / (tables * explicitWindowHrs);
  } else if (validDurations.length > 0) {
    const avgMinutes = validDurations.reduce((acc, d) => acc + d, 0) / validDurations.length;
    const avgHours = Math.max(0.25, avgMinutes / 60);
    const effectiveSeats = Math.max(2, Math.min(10, Number(seatsPerTable) || DEFAULT_ACTIVE_SEATS_PER_TABLE));
    empiricalRate = effectiveSeats / avgHours;
  } else {
    const endTimestamps = matched
      .map((s) => (s?.ended_at ? Date.parse(s.ended_at) : NaN))
      .filter((ms) => Number.isFinite(ms))
      .sort((a, b) => a - b);
    if (endTimestamps.length >= 2) {
      const spanHours = Math.max(0.5, (endTimestamps[endTimestamps.length - 1] - endTimestamps[0]) / 3600000);
      const tables = Math.max(1, Number(activeTableCount) || 1);
      empiricalRate = sampleSize / (tables * spanHours);
    }
  }

  const clampedEmpirical = Math.min(
    MAX_TURNOVER_PER_TABLE_HOUR,
    Math.max(MIN_TURNOVER_PER_TABLE_HOUR, empiricalRate),
  );

  const shrinkageWeight = Math.min(1, sampleSize / SHRINKAGE_SAMPLE_THRESHOLD);
  const blended = shrinkageWeight * clampedEmpirical + (1 - shrinkageWeight) * baseline;
  const roundedTurnover = Math.round(blended * 1000) / 1000;

  const confidence = sampleSize >= SHRINKAGE_SAMPLE_THRESHOLD
    ? 'high'
    : 'medium';

  return {
    sample_size: sampleSize,
    baseline_turnover_per_table_hour: baseline,
    empirical_turnover_per_table_hour: Math.round(clampedEmpirical * 1000) / 1000,
    turnover_per_table_hour: roundedTurnover,
    shrinkage_weight: Math.round(shrinkageWeight * 1000) / 1000,
    confidence,
  };
}

/**
 * Compute confidence-interval ETA band for a waitlist queue position.
 * @param {{
 *   queuePosition?: number,
 *   activeTableCount?: number,
 *   completedSessions?: Array<Record<string, any>>,
 *   gameType?: string,
 *   stakes?: string,
 *   observationWindowHours?: number | null,
 *   openSeatsNow?: number
 * }} [params]
 */
export function computeWaitlistEta({
  queuePosition = 1,
  activeTableCount = 1,
  completedSessions = [],
  gameType = 'NLH',
  stakes = '',
  observationWindowHours = null,
  openSeatsNow = 0,
} = {}) {
  const pos = Math.max(1, Math.round(Number(queuePosition) || 1));
  const openSeats = Math.max(0, Math.round(Number(openSeatsNow) || 0));
  const tables = Math.max(0, Math.round(Number(activeTableCount) || 0));

  const turnover = computeSeatTurnoverEstimate({
    completedSessions,
    gameType,
    stakes,
    activeTableCount: Math.max(1, tables),
    observationWindowHours,
  });

  // Immediate seat available for this queue position
  if (tables > 0 && openSeats >= pos) {
    const immediateBand = { min_minutes: 2, max_minutes: 5 };
    return {
      min_minutes: immediateBand.min_minutes,
      max_minutes: immediateBand.max_minutes,
      expected_minutes: 3,
      label: formatWaitlistEtaLabel(immediateBand),
      confidence: turnover.confidence,
      sample_size: turnover.sample_size,
      turnover_per_table_hour: turnover.turnover_per_table_hour,
      baseline_turnover_per_table_hour: turnover.baseline_turnover_per_table_hour,
      active_table_count: tables,
      effective_queue_depth: 0,
    };
  }

  const effectiveQueueDepth = Math.max(1, pos - openSeats);
  const effectiveTables = Math.max(1, tables);
  const roomTurnoverPerHour = effectiveTables * turnover.turnover_per_table_hour;
  const expectedMinutesRaw = (effectiveQueueDepth / roomTurnoverPerHour) * 60;

  // Confidence band widens when sample_size is small or zero active tables are spread yet
  const uncertaintySpread = tables === 0
    ? 0.45
    : turnover.confidence === 'high'
      ? 0.20
      : turnover.confidence === 'medium'
        ? 0.30
        : 0.38;

  // Erlang arrival standard deviation scales as 1 / sqrt(k) relative to mean
  const relativeHalfWidth = Math.min(
    0.55,
    Math.max(0.15, uncertaintySpread / Math.pow(effectiveQueueDepth, 0.25)),
  );

  const penaltyMinutes = tables === 0 ? 15 : 0;
  const centerMinutes = expectedMinutesRaw + penaltyMinutes;
  let minMinutes = Math.max(2, Math.round(centerMinutes * (1 - relativeHalfWidth)));
  let maxMinutes = Math.max(minMinutes + 3, Math.round(centerMinutes * (1 + relativeHalfWidth)));

  if (minMinutes <= 3 && maxMinutes <= 5) {
    minMinutes = 2;
    maxMinutes = 5;
  }

  const label = formatWaitlistEtaLabel({
    min_minutes: minMinutes,
    max_minutes: maxMinutes,
  });

  return {
    min_minutes: minMinutes,
    max_minutes: maxMinutes,
    expected_minutes: Math.max(minMinutes, Math.round(centerMinutes)),
    label,
    confidence: turnover.confidence,
    sample_size: turnover.sample_size,
    turnover_per_table_hour: turnover.turnover_per_table_hour,
    baseline_turnover_per_table_hour: turnover.baseline_turnover_per_table_hour,
    active_table_count: tables,
    effective_queue_depth: effectiveQueueDepth,
  };
}

export default {
  EQUILIBRIUM_TURNOVER_PER_TABLE_HOUR,
  SHRINKAGE_SAMPLE_THRESHOLD,
  normalizeEtaGameType,
  normalizeEtaStakes,
  resolveBaselineTurnoverPerTableHour,
  computeSeatTurnoverEstimate,
  computeWaitlistEta,
};
