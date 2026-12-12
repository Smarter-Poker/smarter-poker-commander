/**
 * Comp rates applied (2026-12-11, lane comp-rates-applied): the pure rule in
 * src/lib/commander/compRateRules.js. Matching, tie-break, multipliers, the
 * venue-local day across DST, no match, and zero/negative guards.
 */
import { describe, it, expect } from 'vitest';
import {
  parseStakes,
  rateMatches,
  pickRate,
  startedOnWeekend,
  rateMultiplier,
  hourlyRateComp,
  sessionRateComp,
  tournamentRateComp,
  describeRate,
  gameLabel,
} from '../../src/lib/commander/compRateRules';

const CHI = 'America/Chicago';
// Wednesday 2026-12-09 14:00 Chicago; Saturday 2026-12-12 14:00 Chicago.
const WED = '2026-12-09T20:00:00.000Z';
const SAT = '2026-12-12T20:00:00.000Z';

const rate = (over = {}) => ({
  id: over.id || 'r1',
  venue_id: 12,
  name: 'NLH 1/2',
  rate_type: 'hourly',
  comp_value: 1,
  per_unit: 1,
  unit_label: 'hr',
  min_stakes: '1/2',
  game_types: ['NLH'],
  min_session_hours: null,
  weekday_multiplier: 1,
  weekend_multiplier: 1.5,
  happy_hour_multiplier: 3,
  vip_multiplier: 2,
  is_active: true,
  is_default: false,
  created_at: '2026-01-01T00:00:00Z',
  ...over,
});

const ctx = (over = {}) => ({ minutes: 210, gameType: 'nlh', stakes: '1/2', startedAt: WED, timeZone: CHI, memberTier: 'monthly', ...over });

describe('stakes', () => {
  it('reads the stakes formats rooms use', () => {
    expect(parseStakes('1/2')).toEqual({ sb: 1, bb: 2 });
    expect(parseStakes('$2/$5')).toEqual({ sb: 2, bb: 5 });
    expect(parseStakes('1/2 Test')).toEqual({ sb: 1, bb: 2 });
    expect(parseStakes('100/200 (200a)')).toEqual({ sb: 100, bb: 200 });
    expect(parseStakes('')).toBeNull();
    expect(parseStakes(null)).toBeNull();
  });
});

describe('matching', () => {
  it('matches game case-insensitively and stakes at or above the minimum', () => {
    expect(rateMatches(rate(), ctx())).toBe(true);
    expect(rateMatches(rate(), ctx({ stakes: '2/5' }))).toBe(true);
    expect(rateMatches(rate(), ctx({ stakes: '1/3' }))).toBe(true);
    expect(rateMatches(rate({ min_stakes: '2/5' }), ctx({ stakes: '1/3' }))).toBe(false);
    expect(rateMatches(rate(), ctx({ gameType: 'PLO' }))).toBe(false);
  });
  it('an empty game list matches every game; a rate with min stakes never matches unreadable stakes', () => {
    expect(rateMatches(rate({ game_types: [] }), ctx({ gameType: 'stud' }))).toBe(true);
    expect(rateMatches(rate(), ctx({ stakes: null }))).toBe(false);
    expect(rateMatches(rate({ min_stakes: null }), ctx({ stakes: null }))).toBe(true);
  });
  it('honours minimum session hours, inactive rates and bad values', () => {
    expect(rateMatches(rate({ min_session_hours: 4 }), { ...ctx(), hours: 3.5 })).toBe(false);
    expect(rateMatches(rate({ min_session_hours: 3 }), { ...ctx(), hours: 3.5 })).toBe(true);
    expect(rateMatches(rate({ is_active: false }), ctx())).toBe(false);
    expect(rateMatches(rate({ comp_value: -1 }), ctx())).toBe(false);
    expect(rateMatches(rate({ comp_value: 'abc' }), ctx())).toBe(false);
  });
});

describe('tie-break', () => {
  const r12 = rate({ id: 'a', name: '1/2', min_stakes: '1/2', is_default: true });
  const r25 = rate({ id: 'b', name: '2/5', min_stakes: '2/5', comp_value: 2 });
  const r510 = rate({ id: 'c', name: '5/10', min_stakes: '5/10', comp_value: 4 });
  const any = rate({ id: 'd', name: 'Any', min_stakes: null, game_types: [] });

  it('the highest minimum stakes the table meets wins', () => {
    const all = [r12, r25, r510, any];
    expect(pickRate(all, 'hourly', { ...ctx(), stakes: '5/10' }).id).toBe('c');
    expect(pickRate(all, 'hourly', { ...ctx(), stakes: '2/5' }).id).toBe('b');
    expect(pickRate(all, 'hourly', { ...ctx(), stakes: '1/2' }).id).toBe('a');
    expect(pickRate(all, 'hourly', { ...ctx(), gameType: 'stud', stakes: '1/2' }).id).toBe('d');
  });
  it('a rate naming games beats one for every game at equal stakes', () => {
    const anyGame = rate({ id: 'e', game_types: [] });
    expect(pickRate([anyGame, rate({ id: 'f' })], 'hourly', ctx()).id).toBe('f');
  });
  it('then the default for type, then the oldest, then the lowest id, whatever the read order', () => {
    const older = rate({ id: 'z', created_at: '2025-01-01T00:00:00Z' });
    const def = rate({ id: 'y', is_default: true, created_at: '2026-06-01T00:00:00Z' });
    expect(pickRate([older, def], 'hourly', ctx()).id).toBe('y');
    expect(pickRate([def, older], 'hourly', ctx()).id).toBe('y');
    expect(pickRate([rate({ id: 'n' }), older], 'hourly', ctx()).id).toBe('z');
    expect(pickRate([rate({ id: 'q' }), rate({ id: 'p' })], 'hourly', ctx()).id).toBe('p');
  });
  it('only rates of the asked type count', () => {
    expect(pickRate([rate({ rate_type: 'session' })], 'hourly', ctx())).toBeNull();
  });
});

describe('multipliers', () => {
  it('weekday and weekend by the venue-local day the session started', () => {
    expect(startedOnWeekend(WED, CHI)).toBe(false);
    expect(startedOnWeekend(SAT, CHI)).toBe(true);
    // Friday 21:00 in Chicago is already Saturday in UTC: still a weekday.
    expect(startedOnWeekend('2026-12-12T03:00:00.000Z', CHI)).toBe(false);
    // Sunday 23:30 CDT, the first day of daylight time, is Monday in UTC: weekend.
    expect(startedOnWeekend('2026-03-09T04:30:00.000Z', CHI)).toBe(true);
    // Sunday 00:30 on the fall-back day.
    expect(startedOnWeekend('2026-11-01T05:30:00.000Z', CHI)).toBe(true);
    // The same instant is Saturday evening in Los Angeles.
    expect(startedOnWeekend('2026-12-13T03:00:00.000Z', 'America/Los_Angeles')).toBe(true);
    expect(startedOnWeekend('2026-12-14T07:30:00.000Z', 'America/Los_Angeles')).toBe(true);
    expect(startedOnWeekend('2026-12-14T08:30:00.000Z', 'America/Los_Angeles')).toBe(false);
  });
  it('one multiplier, never stacked: the largest of day and VIP; happy hour is never used', () => {
    expect(rateMultiplier(rate(), ctx())).toEqual({ value: 1, label: 'Weekday' });
    expect(rateMultiplier(rate(), ctx({ startedAt: SAT }))).toEqual({ value: 1.5, label: 'Weekend' });
    expect(rateMultiplier(rate(), ctx({ startedAt: SAT, memberTier: 'vip' }))).toEqual({ value: 2, label: 'VIP' });
    expect(rateMultiplier(rate({ vip_multiplier: 1.2 }), ctx({ startedAt: SAT, memberTier: 'VIP' }))).toEqual({ value: 1.5, label: 'Weekend' });
    // Yearly is a plan, not the VIP tier.
    expect(rateMultiplier(rate(), ctx({ memberTier: 'yearly' }))).toEqual({ value: 1, label: 'Weekday' });
  });
  it('a missing, zero or negative multiplier counts as 1', () => {
    expect(rateMultiplier(rate({ weekday_multiplier: null }), ctx()).value).toBe(1);
    expect(rateMultiplier(rate({ weekday_multiplier: 0 }), ctx()).value).toBe(1);
    expect(rateMultiplier(rate({ weekday_multiplier: -2 }), ctx()).value).toBe(1);
  });
});

describe('amounts and reasons', () => {
  it('hours times value times multiplier, with the reason staff see', () => {
    const out = hourlyRateComp([rate()], ctx({ startedAt: SAT }));
    expect(out.amount).toBe(5.25);
    expect(out.reason).toBe('Hourly Rate: NLH 1/2 · 3.5 Hr × $1.00 × 1.5 Weekend');
    const weekday = hourlyRateComp([rate()], ctx());
    expect(weekday.amount).toBe(3.5);
    expect(weekday.reason).toBe('Hourly Rate: NLH 1/2 · 3.5 Hr × $1.00');
  });
  it('per unit divides the hours', () => {
    const out = hourlyRateComp([rate({ per_unit: 2, comp_value: 3 })], ctx({ minutes: 240 }));
    expect(out.amount).toBe(6);
    expect(out.reason).toContain('Per 2 Hr');
  });
  it('no match returns null so the caller pays the Auto Rake-Back Rate', () => {
    expect(hourlyRateComp([rate()], ctx({ gameType: 'stud' }))).toBeNull();
    expect(hourlyRateComp([], ctx())).toBeNull();
  });
  it('zero minutes, negative minutes and a $0 rate pay nothing', () => {
    expect(hourlyRateComp([rate()], ctx({ minutes: 0 }))).toBeNull();
    expect(hourlyRateComp([rate()], ctx({ minutes: -30 }))).toBeNull();
    const zero = hourlyRateComp([rate({ comp_value: 0 })], ctx());
    expect(zero.amount).toBe(0);
  });
  it('a Per Session rate pays its value once, times one multiplier', () => {
    const out = sessionRateComp([rate({ rate_type: 'session', comp_value: 3, name: 'Session Bonus' })], ctx({ startedAt: SAT }));
    expect(out.amount).toBe(4.5);
    expect(out.reason).toBe('Session Rate: Session Bonus · 1 Session × $3.00 × 1.5 Weekend');
    expect(sessionRateComp([rate({ rate_type: 'session', min_session_hours: 4 })], ctx())).toBeNull();
  });
  it('a Tournament rate pays per entry for the event game or the word tournament', () => {
    const t = rate({ rate_type: 'tournament', comp_value: 5, game_types: ['tournament'], min_stakes: null, name: 'Tourney' });
    const out = tournamentRateComp([t], { gameType: 'nlh', startedAt: WED, timeZone: CHI, memberTier: 'vip' });
    expect(out.amount).toBe(10);
    expect(out.reason).toBe('Tournament Rate: Tourney · 1 Entry × $5.00 × 2 VIP');
    expect(tournamentRateComp([t], { gameType: 'nlh', startedAt: WED, timeZone: CHI }).amount).toBe(5);
    expect(tournamentRateComp([], { gameType: 'nlh', startedAt: WED, timeZone: CHI })).toBeNull();
  });
});

describe('Rates tab wording', () => {
  it('says what a rate is used for, and when another identical rate always wins', () => {
    const a = rate({ id: 'a', is_default: true });
    const b = rate({ id: 'b', name: 'Copy' });
    const da = describeRate(a, [a, b], { autoCompRate: 1.5 });
    expect(da.applied).toBe(true);
    expect(da.usedFor).toBe('NLH At 1/2 And Up');
    expect(da.example).toBe('Example: 3 Hr On A Weekday Earns $4.50, On A Weekend $4.50, Up To 2x For VIP. Never Less Than The Auto Rake-Back Rate');
    const db = describeRate(b, [a, b]);
    expect(db.applied).toBe(false);
    expect(db.shadowedBy.id).toBe('a');
  });
  it('game codes read in capitals, words in Title Case', () => {
    expect(['nlh', 'PLO', 'mixed', 'tournament', 'big o'].map(gameLabel)).toEqual(['NLH', 'PLO', 'Mixed', 'Tournament', 'Big O']);
  });
  it('tournament rates are marked in use; inactive and manual rates are marked not in use', () => {
    const tRate = rate({ rate_type: 'tournament', comp_value: 5, game_types: ['tournament'], min_stakes: null });
    const dt = describeRate(tRate, [tRate]);
    expect(dt.applied).toBe(true);
    expect(dt.example).toContain('Each Tournament Entry Earns $5.00 On A Weekday');
    expect(describeRate(rate({ rate_type: 'manual' }), []).applied).toBe(false);
    expect(describeRate(rate({ is_active: false }), []).applied).toBe(false);
  });
});

describe('chooseSeatAward: the rake-back is the floor', async () => {
  const { chooseSeatAward } = await import('../../src/lib/commander/compRateEarning.js');
  const rate = (amount) => ({ hourly: { amount, reason: 'Hourly Rate: X', rate: { id: 'r' } }, error: null });
  it('a higher rate pays the rate', () => {
    expect(chooseSeatAward(rate(9), 1.5, 210)).toEqual({ amount: 9, hourlyRate: rate(9).hourly });
  });
  it('a lower rate pays the rake-back, never less than before', () => {
    expect(chooseSeatAward(rate(3.5), 1.5, 210)).toEqual({ amount: 5.25, hourlyRate: null });
  });
  it('a tie pays the rate so its reason shows', () => {
    expect(chooseSeatAward(rate(5.25), 1.5, 210).hourlyRate).not.toBeNull();
  });
  it('no matching rate or unreadable rates pay the rake-back', () => {
    expect(chooseSeatAward({ hourly: null, error: null }, 1.5, 60)).toEqual({ amount: 1.5, hourlyRate: null });
    expect(chooseSeatAward({ hourly: { amount: 99 }, error: new Error('down') }, 1.5, 60)).toEqual({ amount: 1.5, hourlyRate: null });
  });
  it('no rake-back and no rate pays nothing', () => {
    expect(chooseSeatAward({ hourly: null, error: null }, 0, 60)).toEqual({ amount: 0, hourlyRate: null });
    expect(chooseSeatAward(rate(0), 0, 0)).toEqual({ amount: 0, hourlyRate: rate(0).hourly });
  });
});

