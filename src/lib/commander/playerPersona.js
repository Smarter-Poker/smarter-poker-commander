/**
 * Player Persona simulator (2026-12-14, Phase 4): which earned tier a player
 * with a steady weekly routine reaches, and after how many weeks, under the
 * rules being edited (saved or not). Pure and client-side.
 *
 * Weekly points = hours x points per hour x promo multiplier
 *               + tournaments per month x 12 / 52 x points per tournament.
 * Bonus windows, game multipliers and streaks are left out: they depend on
 * when and where the player sits, so the result is the base routine.
 * A season that resets (monthly, quarterly, annual) caps how many weeks of
 * points can count, so a tier past that point is never reached.
 */
import { getActiveRewardTierFields } from './venueRewards';

export const SEASON_WEEKS = Object.freeze({ monthly: 52 / 12, quarterly: 13, annual: 52, lifetime: Infinity });
export const PERSONA_LIMITS = Object.freeze({ maxHoursPerWeek: 80, maxTournamentsPerMonth: 60 });

export function weeklyPersonaPoints(rules, hoursPerWeek, tournamentsPerMonth) {
  if (!rules || rules.enabled === false) return 0;
  const hours = Math.max(0, Number(hoursPerWeek) || 0);
  const events = Math.max(0, Number(tournamentsPerMonth) || 0);
  const pph = Math.max(0, Number(rules.points_per_hour) || 0);
  const mult = Math.max(1, Number(rules.promo_multiplier) || 1);
  const perEvent = Math.max(0, Number(rules.points_per_tournament) || 0);
  return hours * pph * mult + (events * 12 / 52) * perEvent;
}

/**
 * @returns {{ weeklyPoints: number, seasonWeeks: number, reached: object, next: object|null, ladder: object[] }}
 *   ladder: one entry per tier { tier, label, points, weeks (null = never this season) }.
 *   reached: the highest tier reachable inside one season; next: the tier after it.
 */
export function simulatePersona(rules, hoursPerWeek, tournamentsPerMonth) {
  const weeklyPoints = weeklyPersonaPoints(rules, hoursPerWeek, tournamentsPerMonth);
  const seasonWeeks = SEASON_WEEKS[rules?.reset_cadence] ?? Infinity;
  const fields = getActiveRewardTierFields(rules?.tier_count || 4);
  const ladder = fields.map((f) => {
    const points = f.pointsKey ? Math.max(0, Number(rules?.[f.pointsKey]) || 0) : 0;
    let weeks = 0;
    if (points > 0) {
      weeks = weeklyPoints > 0 ? Math.ceil(points / weeklyPoints) : null;
      if (weeks !== null && weeks > seasonWeeks) weeks = null;
    }
    return { tier: f.tier, label: String(rules?.[f.labelKey] || '').trim() || f.defaultLabel, points, weeks };
  });
  let reachedIdx = 0;
  ladder.forEach((step, i) => { if (step.weeks !== null) reachedIdx = i; });
  return {
    weeklyPoints: Math.round(weeklyPoints * 10) / 10,
    seasonWeeks,
    reached: ladder[reachedIdx],
    next: ladder[reachedIdx + 1] || null,
    ladder,
  };
}
