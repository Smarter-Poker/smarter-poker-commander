/**
 * Promotions operations (2026-12-11, lane 3): the pure rules.
 * Schedule ("running now"), high-hand period boundaries, Promotions Now,
 * the ledger, the drawing record and promotion results.
 */
import { describe, it, expect } from 'vitest';
import { promotionWindowState, annotateRunningNow, onlyRunningWindowed, hasTimeWindow } from '../../src/lib/commander/promotionSchedule';
import { periodBoundaries, highHandPeriodState, leaderBefore } from '../../src/lib/commander/highHandPeriod';
import { buildPromotionsNow, drawingDue } from '../../src/lib/commander/promotionsNow';
import { buildPromotionsLedger, payoutSource, ledgerCsvRows } from '../../src/lib/commander/promotionsLedger';
import { drawingRecordFor, verifyDrawingRecord, trimDrawRecords } from '../../src/lib/commander/drawingRecord';
import { pickWinner, eligibleEntries } from '../../src/lib/commander/drawing';
import { comparisonWindows, promotionResult, resultSentence, waitIntervals, sessionIntervals } from '../../src/lib/commander/promotionResults';
import { bigWinsEnabledIn, bigWinTakeoverBody } from '../../src/lib/commander/bigWinTakeover';

const TZ = 'America/Chicago';
// 2026-12-09 is a Wednesday. 16:30 Central = 22:30 UTC (CST, UTC-6).
const WED_1630 = new Date('2026-12-09T22:30:00Z');
const WED_1900 = new Date('2026-12-10T01:00:00Z');
const SAT_1630 = new Date('2026-12-12T22:30:00Z');

const happyHour = {
  id: 'hh1', name: 'Happy Hour', promotion_type: 'happy_hour', status: 'active', is_active: true,
  start_time: '16:00', end_time: '18:00', days_of_week: [1, 2, 3, 4, 5],
};

describe('promotion schedule (running now, evaluated on read)', () => {
  it('runs inside its hours on its weekdays, in the venue zone', () => {
    const w = promotionWindowState(happyHour, WED_1630, TZ);
    expect(w.running).toBe(true);
    expect(w.endsAt).toBe('2026-12-10T00:00:00.000Z');
  });

  it('is off after its hours and on a day it does not run, with the next start', () => {
    const late = promotionWindowState(happyHour, WED_1900, TZ);
    expect(late.running).toBe(false);
    expect(late.reason).toBe('off_hours');
    expect(late.startsAt).toBe('2026-12-10T22:00:00.000Z');
    expect(promotionWindowState(happyHour, SAT_1630, TZ).reason).toBe('off_day');
  });

  it('handles a window that runs past midnight', () => {
    const late = { ...happyHour, start_time: '22:00', end_time: '02:00', days_of_week: [] };
    expect(promotionWindowState(late, new Date('2026-12-10T07:30:00Z'), TZ).running).toBe(true); // 01:30
    expect(promotionWindowState(late, new Date('2026-12-10T09:00:00Z'), TZ).running).toBe(false); // 03:00
  });

  it('a paused promotion is never running, and dates bound the window', () => {
    expect(promotionWindowState({ ...happyHour, status: 'paused' }, WED_1630, TZ).running).toBe(false);
    expect(promotionWindowState({ ...happyHour, end_date: '2026-12-08' }, WED_1630, TZ).reason).toBe('ended');
    expect(promotionWindowState({ ...happyHour, start_date: '2026-12-20' }, WED_1630, TZ).reason).toBe('not_started');
  });

  it('the TV list leaves out a windowed promotion outside its hours, but never a high hand or bad beat', () => {
    const list = annotateRunningNow([
      happyHour,
      { id: 'all-day', name: 'Splash', promotion_type: 'splash_pot', status: 'active' },
      { id: 'hhand', name: 'HH', promotion_type: 'high_hand', status: 'active', start_time: '10:00', end_time: '11:00' },
    ], WED_1900, TZ);
    expect(onlyRunningWindowed(list).map((p) => p.id)).toEqual(['all-day', 'hhand']);
    expect(hasTimeWindow({ promotion_type: 'other' })).toBe(false);
  });
});

describe('high hand period (Ready To Award, never paid on read)', () => {
  const hhPromo = { id: 'p1', promotion_type: 'high_hand', status: 'active', start_time: '12:00', end_time: '23:00', settings: { interval_minutes: 60 } };
  const now = new Date('2026-12-09T22:05:00Z'); // 16:05 Central

  it('finds the last and next boundary on the hour from noon', () => {
    const b = periodBoundaries(hhPromo, now, TZ);
    expect(b.last).toBe('2026-12-09T22:00:00.000Z');
    expect(b.next).toBe('2026-12-09T23:00:00.000Z');
  });

  const hand = (id, rank, created, extra = {}) => ({ id, hand_rank: String(rank), verified_at: created, created_at: created, player_name: id, notes: '', ...extra });

  it('a period still running reports its leader and minutes left', () => {
    const s = highHandPeriodState({ promo: hhPromo, now, timeZone: TZ, intervalStart: '2026-12-09T22:00:00.000Z', hands: [hand('a', 8, '2026-12-09T22:01:00Z')] });
    expect(s.state).toBe('running');
    expect(s.winner.id).toBe('a');
    expect(s.minutes_left).toBe(55);
  });

  it('an ended period is ready to award, to the best hand recorded BEFORE the boundary', () => {
    const s = highHandPeriodState({
      promo: hhPromo, now, timeZone: TZ, intervalStart: '2026-12-09T21:00:00.000Z',
      hands: [hand('before', 7, '2026-12-09T21:30:00Z'), hand('after', 9, '2026-12-09T22:02:00Z')],
    });
    expect(s.state).toBe('ready_to_award');
    expect(s.winner.id).toBe('before');
    expect(s.ended_at).toBe('2026-12-09T22:00:00.000Z');
  });

  it('an ended period already paid only needs closing; one with no hand offers a rollover', () => {
    const paid = highHandPeriodState({ promo: hhPromo, now, timeZone: TZ, intervalStart: '2026-12-09T21:00:00.000Z', hands: [hand('p', 7, '2026-12-09T21:30:00Z', { status: 'paid' })] });
    expect(paid.state).toBe('ready_to_close');
    const none = highHandPeriodState({ promo: hhPromo, now, timeZone: TZ, intervalStart: '2026-12-09T21:00:00.000Z', hands: [] });
    expect(none.state).toBe('ended_no_hand');
  });

  it('a voided or paid hand is never the leader', () => {
    expect(leaderBefore([hand('v', 9, '2026-12-09T21:00:00Z', { status: 'rejected' }), hand('ok', 3, '2026-12-09T21:00:00Z')]).id).toBe('ok');
  });
});

describe('Promotions Now', () => {
  const base = {
    now: WED_1630,
    today: '2026-12-09',
    promotions: annotateRunningNow([happyHour, { id: 'd1', name: 'Friday Drawing', promotion_type: 'drawing', status: 'active', end_date: '2026-12-09', start_date: '2026-12-01', settings: {} }], WED_1630, TZ),
    jackpots: [{ id: 'j1', name: 'Bad Beat Jackpot', current_amount: 12000, status: 'active' }, { id: 'j2', name: 'Old', current_amount: 5, status: 'closed' }],
    drawingOf: (p) => ({ draws: p.settings?.drawing?.draws || [] }),
    isPaid: (h) => h.status === 'paid',
  };

  it('says Nothing Needs Attention through an empty list', () => {
    const out = buildPromotionsNow({ ...base, promotions: [], jackpots: [] });
    expect(out.attention).toEqual([]);
    expect(out.running).toEqual([]);
  });

  it('lists running promotions, live jackpots and each thing that needs a person with its action rule', () => {
    const out = buildPromotionsNow({
      ...base,
      hands: [
        { id: 'h1', player_name: 'Ana', verified_at: null, status: null, notes: 'Quads' },
        { id: 'h2', player_name: 'Bo', verified_at: '2026-12-09T20:00:00Z', prize_amount: 100, status: 'verified' },
        { id: 'h3', player_name: 'Voided', verified_at: null, status: 'rejected' },
      ],
      awards: [
        { id: 'a1', status: 'pending', player_name: 'Cy', prize_value: 50, promotion_id: 'hh1' },
        { id: 'a2', status: 'approved', player_name: 'Di', prize_value: 75, promotion_id: 'hh1' },
      ],
      period: { state: 'running', minutes_left: 6, ends_at: '2026-12-09T23:00:00Z', winner: null, prize_pool: 500 },
    });
    // The drawing has no hours, so it runs all day.
    expect(out.running.map((p) => p.id)).toEqual(['hh1', 'd1']);
    expect(out.jackpots).toEqual([{ id: 'j1', name: 'Bad Beat Jackpot', current_amount: 12000 }]);
    const kinds = out.attention.map((a) => `${a.kind}:${a.action}`);
    expect(kinds).toEqual([
      'period_ending:highhand.verify',
      'verify_hand:highhand.verify',
      'pay_hand:highhand.pay',
      'approve_award:award.approve',
      'pay_award:award.pay',
      'drawing_due:drawing.draw',
    ]);
    expect(out.attention[0].title).toBe('High Hand Period Ends In 6 Minutes');
  });

  it('an ended period is Ready To Award with the winner and amount', () => {
    const out = buildPromotionsNow({ ...base, promotions: [], period: { state: 'ready_to_award', ended_at: 'X', promotion_id: 'p1', prize_pool: 500, winner: { id: 'h9', player_name: 'Eve' } } });
    expect(out.attention[0]).toMatchObject({ kind: 'ready_to_award', action: 'highhand.close_period', hand_id: 'h9', amount: 500, button: 'Award Winner' });
  });

  it('a drawing drawn since it started is not due', () => {
    const p = { id: 'd', promotion_type: 'drawing', status: 'active', start_date: '2026-12-01', end_date: '2026-12-09' };
    expect(drawingDue(p, { draws: [] }, '2026-12-09')).toBe(true);
    expect(drawingDue(p, { draws: [{ drawn_at: '2026-12-05T00:00:00Z' }] }, '2026-12-09')).toBe(false);
    expect(drawingDue(p, { draws: [] }, '2026-12-08')).toBe(false);
  });
});

describe('promotions ledger and daily report', () => {
  const startIso = '2026-12-09T06:00:00.000Z';
  const endIso = '2026-12-10T06:00:00.000Z';
  const built = buildPromotionsLedger({
    startIso,
    endIso,
    awards: [
      { id: 'a1', promotion_id: 'p', player_name: 'Ana', prize_value: 100, status: 'paid', created_at: '2026-12-09T15:00:00Z', approved_at: '2026-12-09T15:00:00Z', paid_at: '2026-12-09T16:00:00Z', approved_by: 's1' },
      { id: 'a2', promotion_id: 'p', player_name: 'Bo', prize_value: 40, status: 'void', created_at: '2026-12-08T15:00:00Z', metadata: { updated_at: '2026-12-09T17:00:00Z', updated_by: 's1' } },
    ],
    payouts: [
      { id: 'c1', idempotency_key: 'promo-payout:bbj:j1:1', amount: 5000, created_at: '2026-12-09T18:00:00Z', notes: '[PROMO PAYOUT] Bad Beat Jackpot Table 4', processed_by: 's1' },
      { id: 'c2', idempotency_key: 'promo-payout:high-hand:h1', amount: 300, created_at: '2026-12-09T19:00:00Z' },
      { id: 'c3', idempotency_key: 'promo-payout:award:a1', amount: 100, created_at: '2026-12-09T16:00:00Z', voided_at: '2026-12-09T20:00:00Z' },
    ],
    poolEntries: [
      { id: 'e1', at: '2026-12-09T12:00:00Z', pool: 'primary_bbj', pool_label: 'Primary Bad Beat', entry_type: 'drop', amount: 200, actor: 'Mgr' },
      { id: 'e0', at: '2026-12-01T12:00:00Z', pool: 'primary_bbj', entry_type: 'drop', amount: 999 },
    ],
    jackpots: [{ status: 'active', current_amount: 7000 }, { status: 'closed', current_amount: 99 }],
    pools: { primary_bbj: 1000 },
    staffNames: new Map([['s1', 'Manager One']]),
    promoNames: new Map([['p', 'Monday Madness']]),
  });

  it('lists every event in range, newest first, with who and the source', () => {
    expect(built.rows.map((r) => r.event)).toEqual([
      'Cage Payout Voided', 'Cage Payout', 'Cage Payout', 'Award Voided', 'Award Paid', 'Cage Payout', 'Award Recorded', 'Jackpot Drop',
    ]);
    expect(built.rows.find((r) => r.event === 'Award Paid')).toMatchObject({ by: 'Manager One', source: 'Award: Monday Madness' });
  });

  it('reports held vs paid out from the cage rows, without counting a voided payout', () => {
    expect(built.report).toMatchObject({
      jackpot_held: 8000,
      jackpot_paid_out: 5000,
      jackpot_drops: 200,
      high_hand_paid: 300,
      awards_paid_count: 1,
      awards_paid_amount: 100,
      awards_voided_count: 1,
      awards_voided_amount: 40,
      cage_paid_out: 5300,
      cage_voided: 100,
    });
  });

  it('names the payout source from its cage key and exports CSV rows', () => {
    expect(payoutSource('promo-payout:bbj:x')).toBe('bad_beat');
    expect(payoutSource('promo-payout:award:x')).toBe('award');
    expect(ledgerCsvRows([{ at: 'T', event: 'E', source: 'S', player: 'P', amount: 5, by: 'B', ref: 'R' }])).toEqual([['T', 'E', 'S', 'P', '5.00', 'B', 'R']]);
  });
});

describe('drawing dispute record', () => {
  const drawing = {
    entries: [
      { key: 'm:2', player_name: 'Bo', manual_tickets: 2, qualifying_tickets: 1 },
      { key: 'm:1', player_name: 'Ana', manual_tickets: 1, qualifying_tickets: 0 },
      { key: 'n:zed', player_name: 'Zed', manual_tickets: 0, qualifying_tickets: 0 },
    ],
    draws: [],
    exclude_previous_winners: true,
  };
  const pool = eligibleEntries(drawing);
  const seed = 'a'.repeat(64);
  const pick = pickWinner(pool, seed);
  const record = drawingRecordFor(pool, seed, pick);

  it('keeps each entrant in ticket order with their tickets and ranges', () => {
    expect(record.entrants.map((e) => [e.player_name, e.tickets, e.first_ticket, e.last_ticket])).toEqual([['Ana', 1, 0, 0], ['Bo', 3, 1, 3]]);
    expect(record.total_tickets).toBe(4);
    expect(record.method).toMatch(/modulo the total ticket count/);
  });

  it('re-derives the same winner and the receipt matches; a changed list does not', () => {
    const check = verifyDrawingRecord(record);
    expect(check.ok).toBe(true);
    expect(check.winnerKey).toBe(pick.entry.key);
    const tampered = { ...record, entrants: record.entrants.map((e) => (e.key === 'm:1' ? { ...e, tickets: 2 } : e)) };
    expect(verifyDrawingRecord(tampered).receiptOk).toBe(false);
  });

  it('older draws keep their receipt but not the list', () => {
    const draws = Array.from({ length: 52 }, (_, i) => ({ id: i, record }));
    const trimmed = trimDrawRecords(draws);
    expect(trimmed[0].record.entrants).toHaveLength(2);
    expect(trimmed[51].record.entrants).toBeUndefined();
    expect(trimmed[51].record.receipt).toBe(record.receipt);
  });
});

describe('promotion results', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const promo = { id: 'hh', name: 'Happy Hour', promotion_type: 'happy_hour', start_time: '16:00', end_time: '18:00', days_of_week: [3], created_at: '2026-11-20T00:00:00Z' };

  it('compares Wednesdays it ran with Wednesdays before it existed', () => {
    const w = comparisonWindows(promo, { now, timeZone: TZ, weeks: 4 });
    expect(w.baseline).toBe('same_weekday');
    expect(w.with.length).toBe(3); // Nov 25, Dec 2, Dec 9
    expect(w.without.length).toBe(1); // Nov 18 (the lookback starts Nov 12)
  });

  it('measures hours played and the waitlist during the windows', () => {
    const win = comparisonWindows(promo, { now, timeZone: TZ, weeks: 4 });
    // Two players for the full two hours in every "with" window, one in every "without".
    const sessions = [...win.with.flatMap((w) => [w, w]), ...win.without];
    const waits = win.with.map((w) => w);
    const r = promotionResult(promo, { sessions, waits, now, timeZone: TZ, weeks: 4 });
    expect(r.with.hours_played).toBe(4);
    expect(r.without.hours_played).toBe(2);
    expect(r.hours_change_pct).toBe(100);
    expect(r.with.avg_waitlist).toBe(1);
    expect(r.waitlist_change_pct).toBe(null);
    expect(resultSentence('Hours Played', 12, 'Happy Hour')).toBe('Hours Played +12% During Happy Hour');
    expect(resultSentence('Hours Played', null, 'Happy Hour')).toBe('Hours Played: No Comparison Yet For Happy Hour');
  });

  it('turns rows into intervals', () => {
    expect(sessionIntervals([{ started_at: '2026-12-09T00:00:00Z', ended_at: '2026-12-09T02:00:00Z', total_paused_minutes: 30 }])).toEqual([[Date.parse('2026-12-09T00:00:00Z'), Date.parse('2026-12-09T01:30:00Z')]]);
    expect(waitIntervals([{ created_at: '2026-12-09T01:00:00Z', wait_time_minutes: 30 }], [])).toEqual([[Date.parse('2026-12-09T00:30:00Z'), Date.parse('2026-12-09T01:00:00Z')]]);
  });
});

describe('big wins on the TVs', () => {
  it('is on unless the room turned it off', () => {
    expect(bigWinsEnabledIn(null)).toBe(true);
    expect(bigWinsEnabledIn({ promotions: {} })).toBe(true);
    expect(bigWinsEnabledIn({ promotions: { tv_big_wins: false } })).toBe(false);
  });

  it('builds the takeover the existing route takes', () => {
    expect(bigWinTakeoverBody({ venueId: 12, kind: 'bbj', winnerName: 'Ana', amount: 5000, detail: 'Table 4' })).toEqual({
      venue_id: 12, action: 'trigger', kind: 'bbj', headline: 'Bad Beat Jackpot Hit', subtext: 'Ana - Table 4', amount: 5000, duration_seconds: 20,
    });
  });
});
